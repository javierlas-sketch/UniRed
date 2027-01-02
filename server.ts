import "dotenv/config";
import crypto from "crypto";
import fs from "fs";
import zlib from "zlib";
import express from "express";
import path from "path";
import { fileURLToPath } from "url";
import { GoogleGenAI } from "@google/genai";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const MODEL_NAME = "gemini-helium";
const GOOGLE_CERTS_URL =
  "https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com";

const ALLOWED_PDF_MIMES = new Set(["application/pdf"]);
const ALLOWED_PAGE_IMAGE_MIMES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
]);
const MAX_ATTACHMENTS = 5;
const MAX_ATTACHMENT_BASE64_LEN = 28 * 1024 * 1024;
const OFFICIAL_EXTRACTION_CAP = 25;

// Cargar metadatos públicos del proyecto Firebase (sin secretos de servidor)
let firebaseProjectId = process.env.FIREBASE_PROJECT_ID || "";
let firebaseWebApiKey = process.env.FIREBASE_WEB_API_KEY || "";
try {
  const cfgPath = path.resolve(__dirname, "firebase-applet-config.json");
  if (fs.existsSync(cfgPath)) {
    const raw = JSON.parse(fs.readFileSync(cfgPath, "utf8")) as {
      projectId?: string;
      apiKey?: string;
    };
    if (!firebaseProjectId && raw.projectId) firebaseProjectId = raw.projectId;
    if (!firebaseWebApiKey && raw.apiKey) firebaseWebApiKey = raw.apiKey;
  }
} catch (err) {
  console.warn("No se pudo leer firebase-applet-config.json:", err);
}

// =========================================================================
// Verificación de tokens ID de Firebase Auth (sin dependencias extra)
// =========================================================================

let cachedCerts: Record<string, string> | null = null;
let cachedCertsExpiryMs = 0;

async function getGooglePublicCerts(): Promise<Record<string, string>> {
  const now = Date.now();
  if (cachedCerts && now < cachedCertsExpiryMs) return cachedCerts;

  const res = await fetch(GOOGLE_CERTS_URL, {
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) {
    throw new Error(`No se pudieron obtener los certificados públicos (${res.status}).`);
  }
  const certs = (await res.json()) as Record<string, string>;
  const cc = res.headers.get("cache-control") || "";
  const match = cc.match(/max-age=(\d+)/i);
  const ttlSec = match ? Math.max(60, Math.min(21600, Number(match[1]))) : 3600;
  cachedCerts = certs;
  cachedCertsExpiryMs = now + ttlSec * 1000;
  return certs;
}

function decodeBase64UrlJson<T>(segment: string): T {
  const json = Buffer.from(segment, "base64url").toString("utf8");
  return JSON.parse(json) as T;
}

interface JwtHeader {
  alg?: string;
  kid?: string;
}

interface FirebaseJwtPayload {
  iss?: string;
  aud?: string;
  sub?: string;
  exp?: number;
  iat?: number;
  email?: string;
  email_verified?: boolean;
}

async function verifyFirebaseIdToken(
  token: string
): Promise<{ uid: string; email?: string; emailVerified: boolean }> {
  if (!firebaseProjectId) {
    throw Object.assign(
      new Error("Configuración de autenticación no disponible en el servidor."),
      { status: 503, code: "AUTH_NOT_CONFIGURED" }
    );
  }

  const parts = token.split(".");
  if (parts.length !== 3) {
    throw Object.assign(new Error("Token de sesión inválido."), {
      status: 401,
      code: "INVALID_TOKEN",
    });
  }

  let header: JwtHeader;
  let payload: FirebaseJwtPayload;
  try {
    header = decodeBase64UrlJson<JwtHeader>(parts[0]);
    payload = decodeBase64UrlJson<FirebaseJwtPayload>(parts[1]);
  } catch {
    throw Object.assign(new Error("Token de sesión mal formado."), {
      status: 401,
      code: "INVALID_TOKEN",
    });
  }

  if (header.alg !== "RS256" || !header.kid) {
    throw Object.assign(new Error("Algoritmo de token no permitido."), {
      status: 401,
      code: "INVALID_TOKEN",
    });
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const skewSec = 30;
  const expectedIss = `https://securetoken.google.com/${firebaseProjectId}`;

  if (
    payload.iss !== expectedIss ||
    payload.aud !== firebaseProjectId ||
    !payload.sub ||
    typeof payload.sub !== "string" ||
    payload.sub.length > 128 ||
    typeof payload.exp !== "number" ||
    payload.exp + skewSec < nowSec ||
    typeof payload.iat !== "number" ||
    payload.iat - skewSec > nowSec
  ) {
    throw Object.assign(new Error("Tu sesión ha caducado o no es válida. Vuelve a iniciar sesión."), {
      status: 401,
      code: "TOKEN_EXPIRED_OR_INVALID",
    });
  }

  let verified = false;
  try {
    let certs = await getGooglePublicCerts();
    let cert = certs[header.kid];
    if (!cert) {
      // Refrescar caché por rotación de claves
      cachedCerts = null;
      cachedCertsExpiryMs = 0;
      certs = await getGooglePublicCerts();
      cert = certs[header.kid];
    }
    if (cert) {
      const verifier = crypto.createVerify("RSA-SHA256");
      verifier.update(`${parts[0]}.${parts[1]}`);
      verifier.end();
      verified = verifier.verify(cert, Buffer.from(parts[2], "base64url"));
    }
  } catch {
    // Respaldo con Identity Toolkit solo si falló la descarga de certificados
    if (firebaseWebApiKey) {
      const lookupRes = await fetch(
        `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(
          firebaseWebApiKey
        )}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ idToken: token }),
          signal: AbortSignal.timeout(8000),
        }
      );
      if (lookupRes.ok) {
        const data = (await lookupRes.json()) as {
          users?: Array<{
            localId?: string;
            email?: string;
            emailVerified?: boolean;
          }>;
        };
        const u = data.users?.[0];
        if (u?.localId && u.localId === payload.sub) {
          return {
            uid: u.localId,
            email: u.email,
            emailVerified: Boolean(u.emailVerified),
          };
        }
      }
    }
  }

  if (!verified) {
    throw Object.assign(
      new Error("No se pudo verificar tu sesión de Google. Vuelve a iniciar sesión."),
      { status: 401, code: "INVALID_SIGNATURE" }
    );
  }

  return {
    uid: payload.sub,
    email: payload.email,
    emailVerified: Boolean(payload.email_verified),
  };
}

interface AuthedRequest extends express.Request {
  authUid?: string;
  authEmail?: string;
  authEmailVerified?: boolean;
}

const OWNER_EMAIL = (process.env.OWNER_EMAIL || "javierlaszar@gmail.com")
  .trim()
  .toLowerCase();

async function requireFirebaseAuth(
  req: AuthedRequest,
  res: express.Response,
  next: express.NextFunction
) {
  const authHeader =
    typeof req.headers.authorization === "string"
      ? req.headers.authorization
      : "";
  if (!authHeader.startsWith("Bearer ")) {
    res.status(401).json({
      error: "Debes iniciar sesión con Google para usar las funciones de IA.",
      code: "AUTH_REQUIRED",
    });
    return;
  }
  const token = authHeader.slice(7).trim();
  if (!token) {
    res.status(401).json({
      error: "Token de sesión vacío.",
      code: "AUTH_REQUIRED",
    });
    return;
  }
  try {
    const info = await verifyFirebaseIdToken(token);
    req.authUid = info.uid;
    req.authEmail = info.email;
    req.authEmailVerified = info.emailVerified;
    next();
  } catch (err) {
    const anyErr = err as { status?: number; code?: string; message?: string };
    res.status(anyErr?.status || 401).json({
      error: anyErr?.message || "Sesión no válida.",
      code: anyErr?.code || "AUTH_INVALID",
    });
  }
}

// =========================================================================
// Límite de peticiones (en memoria, por IP y por usuario)
// =========================================================================

function parsePositiveIntEnv(
  name: string,
  fallback: number,
  min: number,
  max: number
): number {
  const raw = Number(process.env[name]);
  if (!Number.isFinite(raw)) return fallback;
  return Math.max(min, Math.min(max, Math.round(raw)));
}

const AI_MINUTE_LIMIT = parsePositiveIntEnv("AI_MINUTE_LIMIT", 18, 5, 120);
const AI_HOUR_LIMIT = parsePositiveIntEnv("AI_HOUR_LIMIT", 200, 10, 2000);
const AI_DAILY_LIMIT = parsePositiveIntEnv("AI_DAILY_LIMIT", 500, 20, 5000);

class SlidingWindowLimiter {
  private buckets = new Map<string, number[]>();
  private lastPruneMs = Date.now();

  constructor(
    private readonly maxRequests: number,
    private readonly windowMs: number,
    private readonly maxKeys = 10_000
  ) {}

  peek(key: string): {
    allowed: boolean;
    used: number;
    limit: number;
    remaining: number;
    retryAfterSec: number;
  } {
    const now = Date.now();
    if (
      now - this.lastPruneMs > Math.max(this.windowMs, 60_000) ||
      this.buckets.size > this.maxKeys
    ) {
      this.prune(now);
    }
    const cutoff = now - this.windowMs;
    const arr = (this.buckets.get(key) || []).filter((ts) => ts > cutoff);
    if (arr.length > 0) this.buckets.set(key, arr);
    else this.buckets.delete(key);

    const used = arr.length;
    const remaining = Math.max(0, this.maxRequests - used);
    const retryAfterSec =
      used > 0
        ? Math.max(1, Math.ceil((arr[0] + this.windowMs - now) / 1000))
        : 0;
    return {
      allowed: used < this.maxRequests,
      used,
      limit: this.maxRequests,
      remaining,
      retryAfterSec,
    };
  }

  record(key: string) {
    const now = Date.now();
    const cutoff = now - this.windowMs;
    const arr = (this.buckets.get(key) || []).filter((ts) => ts > cutoff);
    arr.push(now);
    if (!this.buckets.has(key) && this.buckets.size >= this.maxKeys) {
      this.prune(now);
      if (this.buckets.size >= this.maxKeys) {
        const oldestKey = this.buckets.keys().next().value;
        if (oldestKey !== undefined) this.buckets.delete(oldestKey);
      }
    }
    this.buckets.set(key, arr);
  }

  check(key: string): { allowed: boolean; retryAfterSec: number } {
    const state = this.peek(key);
    if (!state.allowed) {
      return { allowed: false, retryAfterSec: state.retryAfterSec };
    }
    this.record(key);
    return { allowed: true, retryAfterSec: 0 };
  }

  private prune(now: number) {
    this.lastPruneMs = now;
    const cutoff = now - this.windowMs;
    for (const [k, list] of this.buckets.entries()) {
      const filtered = list.filter((ts) => ts > cutoff);
      if (filtered.length === 0) this.buckets.delete(k);
      else this.buckets.set(k, filtered);
    }
  }
}

class DailyQuotaLimiter {
  private counts = new Map<string, number>();
  private lastDateKey = "";

  constructor(private readonly maxPerDay: number) {}

  private currentUtcWindow(): { dateKey: string; resetInSec: number } {
    const now = new Date();
    const dateKey = now.toISOString().slice(0, 10);
    const nextUtcMidnight = Date.UTC(
      now.getUTCFullYear(),
      now.getUTCMonth(),
      now.getUTCDate() + 1,
      0,
      0,
      0
    );
    const resetInSec = Math.max(
      1,
      Math.ceil((nextUtcMidnight - now.getTime()) / 1000)
    );
    if (this.lastDateKey && this.lastDateKey !== dateKey) {
      const prefix = `${dateKey}:`;
      for (const k of this.counts.keys()) {
        if (!k.startsWith(prefix)) this.counts.delete(k);
      }
    }
    this.lastDateKey = dateKey;
    return { dateKey, resetInSec };
  }

  peek(uid: string): {
    allowed: boolean;
    used: number;
    limit: number;
    remaining: number;
    resetInSec: number;
    dateKey: string;
  } {
    const { dateKey, resetInSec } = this.currentUtcWindow();
    const key = `${dateKey}:${uid}`;
    const used = this.counts.get(key) || 0;
    const remaining = Math.max(0, this.maxPerDay - used);
    return {
      allowed: used < this.maxPerDay,
      used,
      limit: this.maxPerDay,
      remaining,
      resetInSec,
      dateKey,
    };
  }

  record(uid: string) {
    const { dateKey } = this.currentUtcWindow();
    const key = `${dateKey}:${uid}`;
    this.counts.set(key, (this.counts.get(key) || 0) + 1);
  }
}

const ipLimiter = new SlidingWindowLimiter(50, 60_000); // 50 req/min por IP
const uidMinuteLimiter = new SlidingWindowLimiter(AI_MINUTE_LIMIT, 60_000);
const uidHourLimiter = new SlidingWindowLimiter(AI_HOUR_LIMIT, 60 * 60_000);
const uidDailyLimiter = new DailyQuotaLimiter(AI_DAILY_LIMIT);

function buildQuotaSnapshot(uid: string) {
  const minute = uidMinuteLimiter.peek(uid);
  const hour = uidHourLimiter.peek(uid);
  const day = uidDailyLimiter.peek(uid);
  return {
    minute: {
      used: minute.used,
      limit: minute.limit,
      remaining: minute.remaining,
      resetInSec: minute.retryAfterSec,
    },
    hour: {
      used: hour.used,
      limit: hour.limit,
      remaining: hour.remaining,
      resetInSec: hour.retryAfterSec,
    },
    day: {
      used: day.used,
      limit: day.limit,
      remaining: day.remaining,
      resetInSec: day.resetInSec,
      dateKey: day.dateKey,
    },
  };
}

function setQuotaHeaders(res: express.Response, uid: string) {
  const q = buildQuotaSnapshot(uid);
  res.setHeader("X-RateLimit-Hour-Limit", String(q.hour.limit));
  res.setHeader("X-RateLimit-Hour-Remaining", String(q.hour.remaining));
  res.setHeader("X-RateLimit-Hour-Reset", String(q.hour.resetInSec));
  res.setHeader("X-RateLimit-Day-Limit", String(q.day.limit));
  res.setHeader("X-RateLimit-Day-Remaining", String(q.day.remaining));
  res.setHeader("X-RateLimit-Day-Reset", String(q.day.resetInSec));
}

function sanitizeErrorText(raw: unknown, maxLen = 220): string {
  return String(raw || "")
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[correo]")
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, "Bearer [token]")
    .replace(/\bAIza[0-9A-Za-z_-]{20,}\b/g, "[clave]")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen);
}

interface ErrorDiagnosis {
  category: string;
  severity: "alta" | "media" | "baja";
  summary: string;
  steps: string[];
}

function diagnoseErrorEntry(entry: {
  source: "server" | "client" | "user_report";
  area: string;
  code: string;
  message: string;
}): ErrorDiagnosis {
  const hay = `${entry.area} ${entry.code} ${entry.message}`
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");

  if (/api_key_invalid|missing_api_key|permission_denied|clave de ia|permiso denegado/.test(hay)) {
    return {
      category: "Clave o permisos IA",
      severity: "alta",
      summary:
        "La clave de la API de IA no está configurada, es inválida o el proyecto no tiene permisos activos.",
      steps: [
        "Comprueba la variable GEMINI_API_KEY en el panel de secretos de tu app.",
        "Verifica en Google AI Studio / Cloud Console que la clave siga activa y no esté restringida por dominio o IP.",
        "Si activaste facturación, revisa que la cuenta de pago no tenga bloqueos pendientes.",
      ],
    };
  }

  if (/resource_exhausted|\b429\b|cuota|limite|quota|rate_limit/.test(hay)) {
    return {
      category: "Cuota / Límite",
      severity: "alta",
      summary:
        "Se alcanzó temporalmente el límite de peticiones de la API de IA o el tope de ritmo por usuario/IP.",
      steps: [
        "Si el error viene de la API de IA (429), valora activar el pago por uso para ampliar peticiones por minuto y día.",
        "Si ocurre con varios alumnos en el mismo Wi-Fi universitario, revisa el límite por IP (50 req/min).",
        "Comprueba el consumo actual en Google AI Studio o Cloud Console.",
      ],
    };
  }

  if (/model_not_found|\b404\b|no se encontro el modelo/.test(hay)) {
    return {
      category: "Modelo no disponible",
      severity: "alta",
      summary:
        "El nombre del modelo de IA configurado en el servidor no existe o ya no está disponible para esa clave.",
      steps: [
        "Revisa el modelo configurado en server.ts y confirma que está habilitado en tu proyecto.",
        "Reinicia el servidor tras actualizar el nombre del modelo.",
      ],
    };
  }

  if (/timeout|\b504\b|deadline_exceeded|tardado demasiado|se quedo cargando|colgado|no termina|infinito/.test(hay)) {
    return {
      category: "Tiempo de espera",
      severity: "alta",
      summary:
        "La operación tardó más del tiempo permitido, normalmente por un PDF muy extenso, escaneo de muchas páginas o conexión lenta.",
      steps: [
        "Pregunta o comprueba cuántas páginas y MB tenía el PDF y si el escaneo de figuras estaba activado.",
        "Prueba desactivando el escaneo de figuras o dividiendo el PDF si supera las 150–200 páginas.",
        "Si ocurre con archivos pequeños, revisa si el proveedor de IA presenta latencia alta.",
      ],
    };
  }

  if (/payload_too_large|\b413\b|demasiado grande|supera el limite|peso|pesado|20 mb|12 mb/.test(hay)) {
    return {
      category: "Tamaño de archivo",
      severity: "media",
      summary:
        "El archivo o la carga enviada supera el límite de tamaño del servidor (20 MB por PDF binario).",
      steps: [
        "Pide al usuario comprimir el PDF o dividirlo por bloques/temas.",
        "Recuerda que los PDFs de texto puro ocupan mucho menos que los escaneados como imagen.",
      ],
    };
  }

  if (/service_unavailable|\b503\b|\b502\b|saturado|overloaded/.test(hay)) {
    return {
      category: "Saturación temporal",
      severity: "media",
      summary:
        "El servicio externo de IA devolvió una sobrecarga puntual o fallo temporal de conexión.",
      steps: [
        "Suele resolverse solo en pocos segundos pulsando Reintentar.",
        "Si se repite muchas veces en un día, comprueba el estado del servicio de IA o los límites del plan gratuito.",
      ],
    };
  }

  if (/invalid_json|empty_response|respuesta vacia|no devolvio un json|formato|truncad/.test(hay)) {
    return {
      category: "Respuesta IA incompleta",
      severity: "media",
      summary:
        "La IA devolvió una salida vacía, cortada o con JSON inválido (habitual en fragmentos muy densos o texto mal extraído).",
      steps: [
        "Revisa si el PDF contiene texto legible o tablas desordenadas que puedan confundir la extracción.",
        "Intenta procesar el documento en tramos más pequeños o reintentar la generación.",
        "Si se repite en la misma ruta, conviene revisar el prompt y el esquema de salida.",
      ],
    };
  }

  if (/contrasena|encrypted|password|danado|corrupt|invalidpdf|escaneado|no es un pdf/.test(hay)) {
    return {
      category: "PDF protegido o dañado",
      severity: "baja",
      summary:
        "El archivo adjunto está cifrado con contraseña, dañado o es una imagen escaneada con poco texto seleccionable.",
      steps: [
        "Indica al usuario que quite la contraseña o vuelva a exportar el documento a PDF estándar.",
        "Si es un PDF escaneado, recuerda que requiere lectura visual y es más lento con archivos largos.",
      ],
    };
  }

  if (/duplicad|ya existe|bloque|tema|repetid/.test(hay)) {
    return {
      category: "Bloques / duplicados",
      severity: "baja",
      summary:
        "Incidencia relacionada con detección, organización o prevención de duplicados en bloques, temas o archivos.",
      steps: [
        "Comprueba si el archivo o bloque ya existía con un nombre muy parecido en la asignatura.",
        "Pide el nombre exacto del bloque o PDF si parece un falso positivo para afinar la comparación.",
      ],
    };
  }

  if (/firestore|firebase|guardar|guardado|sincroniz|sesion|caducad|auth|token|\b401\b|copia|json|export|import/.test(hay)) {
    return {
      category: "Datos / sesión",
      severity: "alta",
      summary:
        "Fallo al autenticar la sesión de Google, sincronizar con Firebase/Firestore o exportar/importar copias.",
      steps: [
        "Verifica la pestaña Uso de Firebase para descartar haber superado la cuota diaria gratuita.",
        "Si es error de sesión (401), suele resolverse cerrando y volviendo a iniciar sesión con Google.",
        "Si afecta a imágenes tras importar un JSON, recuerda que los recortes de PDF son locales en cada dispositivo.",
      ],
    };
  }

  if (/network|fetch failed|conexion|internet|offline/.test(hay)) {
    return {
      category: "Red / conexión",
      severity: "baja",
      summary:
        "La petición no pudo completarse por un corte de red o señal débil en el dispositivo del usuario.",
      steps: [
        "No requiere cambios de código si ocurre de forma aislada.",
        "Recomienda reintentar con Wi-Fi estable si el usuario estaba usando datos móviles.",
      ],
    };
  }

  if (/render_error|js_error|promise_rejection|typeerror|referenceerror|cannot read|undefined|is not a function|pantalla en blanco|se cierra/.test(hay)) {
    return {
      category: "Fallo de interfaz",
      severity: "alta",
      summary:
        "Error inesperado de JavaScript en pantalla que puede afectar a un flujo o botón concreto.",
      steps: [
        "Anota el código técnico y el apartado indicado para localizar el componente afectado.",
        "Intenta reproducir el paso exacto (navegador/móvil y acción realizada) y revisa la consola del navegador.",
        "Suele requerir una corrección rápida en la validación de datos o estado del componente.",
      ],
    };
  }

  if (/test|examen|estudio|pregunta|respuesta|correg|nota|puntuacion|opcion|imagen|grafica|tabla|figura|recorte/.test(hay)) {
    return {
      category: "Test / figuras",
      severity: "media",
      summary:
        "Incidencia en el funcionamiento del test, corrección/puntuación o visualización de gráficas y figuras.",
      steps: [
        "Revisa si la pregunta es de tipo opción única, múltiple o V/F y sus opciones/penalización.",
        "Si falta una imagen o gráfica, verifica si se guardó en este dispositivo o si la IA la generó en el modo correcto.",
        "Si el fallo viene de una pregunta oficial mal extraída, se puede corregir manualmente en el banco.",
      ],
    };
  }

  return {
    category: "Revisión manual",
    severity: entry.source === "server" ? "media" : "baja",
    summary:
      entry.source === "user_report"
        ? "Aviso enviado manualmente por un usuario sin una causa técnica exacta identificada."
        : "Error registrado sin un patrón conocido; conviene revisar el mensaje y el apartado afectado.",
    steps: [
      "Intenta reproducir el fallo entrando al mismo apartado indicado arriba.",
      "Si necesitas más detalle, pregunta al usuario qué PDF/acción usaba y si ocurría en móvil o ordenador.",
    ],
  };
}

class CapacityMonitor {
  private startedAt = new Date().toISOString();
  private dateKey = "";
  private requestsToday = 0;
  private uniqueUsersToday = new Set<string>();
  private recentRequests: Array<{ ts: number; uid: string }> = [];
  private minuteBuckets = new Map<number, number>();
  private peakRequestsPerMinute = 0;
  private geminiQuotaErrorsToday = 0;
  private rateLimitBlocksToday = 0;
  private ipBlocksToday = 0;
  private errorsToday = 0;
  private userReportsToday = 0;
  private recentAlerts: Array<{
    ts: string;
    kind: "quota_error" | "rate_limit" | "ip_limit";
    message: string;
  }> = [];
  private recentErrors: Array<{
    ts: string;
    source: "server" | "client" | "user_report";
    area: string;
    code: string;
    message: string;
    diagnosis: ErrorDiagnosis;
  }> = [];

  private ensureToday(now = new Date()) {
    const key = now.toISOString().slice(0, 10);
    if (this.dateKey !== key) {
      this.dateKey = key;
      this.requestsToday = 0;
      this.uniqueUsersToday.clear();
      this.minuteBuckets.clear();
      this.peakRequestsPerMinute = 0;
      this.geminiQuotaErrorsToday = 0;
      this.rateLimitBlocksToday = 0;
      this.ipBlocksToday = 0;
      this.errorsToday = 0;
      this.userReportsToday = 0;
    }
    const cutoffHour = now.getTime() - 60 * 60_000;
    this.recentRequests = this.recentRequests.filter((r) => r.ts > cutoffHour);
    const oldestMin = Math.floor(cutoffHour / 60_000);
    for (const mk of this.minuteBuckets.keys()) {
      if (mk < oldestMin) this.minuteBuckets.delete(mk);
    }
  }

  private pushAlert(
    kind: "quota_error" | "rate_limit" | "ip_limit",
    message: string
  ) {
    this.recentAlerts.unshift({ ts: new Date().toISOString(), kind, message });
    if (this.recentAlerts.length > 25) this.recentAlerts.length = 25;
  }

  recordError(entry: {
    source: "server" | "client" | "user_report";
    area: string;
    code: string;
    message: string;
  }) {
    this.ensureToday();
    if (entry.source === "user_report") this.userReportsToday += 1;
    else this.errorsToday += 1;

    const cleanArea = sanitizeErrorText(entry.area || "General", 50) || "General";
    const cleanCode = sanitizeErrorText(entry.code || "ERROR", 40) || "ERROR";
    const cleanMessage =
      sanitizeErrorText(entry.message || "Error sin detalle.", 240) ||
      "Error sin detalle.";

    const diagnosis = diagnoseErrorEntry({
      source: entry.source,
      area: cleanArea,
      code: cleanCode,
      message: cleanMessage,
    });

    this.recentErrors.unshift({
      ts: new Date().toISOString(),
      source: entry.source,
      area: cleanArea,
      code: cleanCode,
      message: cleanMessage,
      diagnosis,
    });
    if (this.recentErrors.length > 40) this.recentErrors.length = 40;
  }

  clearLogs() {
    this.ensureToday();
    this.recentAlerts = [];
    this.recentErrors = [];
    this.errorsToday = 0;
    this.userReportsToday = 0;
  }

  recordAiRequest(uid: string) {
    const now = new Date();
    this.ensureToday(now);
    const ts = now.getTime();
    this.requestsToday += 1;
    this.uniqueUsersToday.add(uid);
    this.recentRequests.push({ ts, uid });
    const minKey = Math.floor(ts / 60_000);
    const curMin = (this.minuteBuckets.get(minKey) || 0) + 1;
    this.minuteBuckets.set(minKey, curMin);
    if (curMin > this.peakRequestsPerMinute) {
      this.peakRequestsPerMinute = curMin;
    }
  }

  recordLimitBlock(kind: "ip" | "minute" | "hour" | "day") {
    this.ensureToday();
    this.rateLimitBlocksToday += 1;
    if (kind === "ip") {
      this.ipBlocksToday += 1;
      this.pushAlert(
        "ip_limit",
        "Una conexión IP alcanzó el límite de 50 peticiones/min (posible red compartida o uso muy intenso)."
      );
    } else if (kind === "day") {
      this.pushAlert(
        "rate_limit",
        "Un usuario alcanzó el cupo diario de solicitudes de IA."
      );
    } else if (kind === "hour") {
      this.pushAlert(
        "rate_limit",
        "Un usuario alcanzó el límite horario de solicitudes de IA."
      );
    } else {
      this.pushAlert(
        "rate_limit",
        "Un usuario alcanzó el límite de ritmo por minuto."
      );
    }
  }

  recordUpstreamQuotaError() {
    this.ensureToday();
    this.geminiQuotaErrorsToday += 1;
    this.pushAlert(
      "quota_error",
      "La API de IA devolvió un error de límite de cuota (429 / RESOURCE_EXHAUSTED)."
    );
  }

  getReport() {
    this.ensureToday();
    const usersLastHour = new Set(this.recentRequests.map((r) => r.uid)).size;
    const requestsLastHour = this.recentRequests.length;
    const usersToday = this.uniqueUsersToday.size;

    const reasons: string[] = [];
    let status: "ok" | "watch" | "upgrade" = "ok";

    if (this.geminiQuotaErrorsToday >= 1) {
      status = "upgrade";
      reasons.push(
        `La API de IA ha devuelto ${this.geminiQuotaErrorsToday} error(es) de cuota hoy.`
      );
    }
    if (usersToday >= 8) {
      status = "upgrade";
      reasons.push(
        `Ya hay ${usersToday} usuarios distintos usando la IA hoy.`
      );
    } else if (usersToday >= 4 && status === "ok") {
      status = "watch";
      reasons.push(
        `Hay ${usersToday} usuarios distintos usando la IA hoy; vigila los picos en exámenes.`
      );
    }
    if (this.requestsToday >= 200) {
      status = "upgrade";
      reasons.push(
        `Se han procesado ${this.requestsToday} solicitudes de IA hoy.`
      );
    } else if (this.requestsToday >= 80 && status === "ok") {
      status = "watch";
      reasons.push(
        `Se han procesado ${this.requestsToday} solicitudes de IA hoy.`
      );
    }
    if (this.peakRequestsPerMinute >= 12) {
      status = "upgrade";
      reasons.push(
        `Se alcanzó un pico de ${this.peakRequestsPerMinute} solicitudes en un solo minuto.`
      );
    }
    if (this.ipBlocksToday >= 1) {
      if (status === "ok") status = "watch";
      reasons.push(
        `Una red compartida alcanzó el límite por IP ${this.ipBlocksToday} vez/veces hoy.`
      );
    }
    if (this.rateLimitBlocksToday >= 3 && status === "ok") {
      status = "watch";
      reasons.push(
        `Se registraron ${this.rateLimitBlocksToday} bloqueos por límite de uso hoy.`
      );
    }
    if (reasons.length === 0) {
      reasons.push(
        "El uso actual es bajo y no se han detectado errores de cuota de la API."
      );
    }

    return {
      status,
      reasons,
      startedAt: this.startedAt,
      dateKey: this.dateKey,
      requestsToday: this.requestsToday,
      requestsLastHour,
      uniqueUsersToday: usersToday,
      uniqueUsersLastHour: usersLastHour,
      peakRequestsPerMinute: this.peakRequestsPerMinute,
      geminiQuotaErrorsToday: this.geminiQuotaErrorsToday,
      rateLimitBlocksToday: this.rateLimitBlocksToday,
      ipBlocksToday: this.ipBlocksToday,
      errorsToday: this.errorsToday,
      userReportsToday: this.userReportsToday,
      recentAlerts: this.recentAlerts,
      recentErrors: this.recentErrors,
    };
  }
}

const capacityMonitor = new CapacityMonitor();
const clientErrorLimiter = new SlidingWindowLimiter(10, 60_000);

function rateLimitPreAuth(
  req: express.Request,
  res: express.Response,
  next: express.NextFunction
) {
  const ip = req.ip || req.socket.remoteAddress || "unknown";
  const chk = ipLimiter.check(ip);
  if (!chk.allowed) {
    capacityMonitor.recordLimitBlock("ip");
    res.setHeader("Retry-After", String(chk.retryAfterSec));
    res.status(429).json({
      error: `Demasiadas peticiones desde tu conexión. Espera ${chk.retryAfterSec}s e inténtalo de nuevo.`,
      code: "RATE_LIMITED_IP",
    });
    return;
  }
  next();
}

function rateLimitPostAuth(
  req: AuthedRequest,
  res: express.Response,
  next: express.NextFunction
) {
  const uid = req.authUid || "unknown";
  const minChk = uidMinuteLimiter.peek(uid);
  if (!minChk.allowed) {
    capacityMonitor.recordLimitBlock("minute");
    setQuotaHeaders(res, uid);
    res.setHeader("Retry-After", String(minChk.retryAfterSec));
    res.status(429).json({
      error: `Has enviado varias solicitudes seguidas. Espera ${minChk.retryAfterSec}s antes de volver a analizar.`,
      code: "RATE_LIMITED_MINUTE",
    });
    return;
  }
  const hourChk = uidHourLimiter.peek(uid);
  if (!hourChk.allowed) {
    capacityMonitor.recordLimitBlock("hour");
    setQuotaHeaders(res, uid);
    res.setHeader("Retry-After", String(hourChk.retryAfterSec));
    const mins = Math.max(1, Math.ceil(hourChk.retryAfterSec / 60));
    res.status(429).json({
      error: `Has alcanzado el límite horario de ${hourChk.limit} solicitudes de IA. Podrás continuar en aprox. ${mins} min.`,
      code: "RATE_LIMITED_HOUR",
    });
    return;
  }
  const dayChk = uidDailyLimiter.peek(uid);
  if (!dayChk.allowed) {
    capacityMonitor.recordLimitBlock("day");
    setQuotaHeaders(res, uid);
    res.setHeader("Retry-After", String(dayChk.resetInSec));
    res.status(429).json({
      error: `Has alcanzado tu cupo diario de ${dayChk.limit} solicitudes de IA. Se restablecerá automáticamente mañana (medianoche UTC).`,
      code: "RATE_LIMITED_DAY",
    });
    return;
  }

  uidMinuteLimiter.record(uid);
  uidHourLimiter.record(uid);
  uidDailyLimiter.record(uid);
  capacityMonitor.recordAiRequest(uid);
  setQuotaHeaders(res, uid);
  next();
}

// =========================================================================
// Cliente Gemini con caché, timeout y reintentos con espera exponencial
// =========================================================================

let cachedAiClient: GoogleGenAI | null = null;
let cachedApiKey: string | null = null;

function getGeminiClient() {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw Object.assign(
      new Error(
        "El servicio de IA no está disponible porque falta la clave de servidor (GEMINI_API_KEY)."
      ),
      { status: 503, code: "MISSING_API_KEY" }
    );
  }
  if (!cachedAiClient || cachedApiKey !== apiKey) {
    cachedApiKey = apiKey;
    cachedAiClient = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { "User-Agent": "aistudio-build" } },
    });
  }
  return cachedAiClient;
}

function isRetryableAiError(err: unknown): boolean {
  const anyErr = err as { status?: number; message?: string; code?: string } | null;
  const status = anyErr?.status;
  const msg = String(anyErr?.message || err);
  if (status === 400 || status === 401 || status === 403 || status === 404 || status === 413) {
    return false;
  }
  if (/API_KEY_INVALID|invalid api key|PERMISSION_DENIED|INVALID_ARGUMENT|NOT_FOUND/i.test(msg)) {
    return false;
  }
  if (status === 429 || status === 500 || status === 502 || status === 503 || status === 504) {
    return true;
  }
  return /RESOURCE_EXHAUSTED|UNAVAILABLE|DEADLINE_EXCEEDED|TIMEOUT|ECONNRESET|ETIMEDOUT|fetch failed|overloaded|503|502|504/i.test(
    msg
  );
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          reject(
            Object.assign(
              new Error(
                "El análisis ha tardado demasiado y se ha cancelado. Prueba con un archivo más pequeño o reintenta."
              ),
              { status: 504, code: "TIMEOUT" }
            )
          );
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function callGeminiWithRetry<T>(
  fn: () => Promise<T>,
  options: { timeoutMs?: number; maxRetries?: number } = {}
): Promise<T> {
  const timeoutMs = options.timeoutMs ?? 65_000;
  const maxRetries = options.maxRetries ?? 2;
  let lastErr: unknown;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await withTimeout(fn(), timeoutMs);
    } catch (err) {
      lastErr = err;
      if (attempt === maxRetries || !isRetryableAiError(err)) {
        throw err;
      }
      const backoffMs = Math.min(8000, 1000 * Math.pow(2, attempt) + Math.floor(Math.random() * 450));
      await new Promise((r) => setTimeout(r, backoffMs));
    }
  }
  throw lastErr;
}

function condenseTextForStructure(raw: string, maxChars = 18000): string {
  const clean = String(raw || "").trim();
  if (clean.length <= maxChars) return clean;
  const lines = clean.split(/\r?\n/);
  const headingRe =
    /^\s*(#{1,4}\s+|(tema|unidad|bloque|m[oó]dulo|cap[ií]tulo|secci[oó]n|lecci[oó]n|parte|apartado)\b|\d+(\.\d+){0,2}[\.\)\-\s]+[A-ZÁÉÍÓÚÑ¿])/i;
  const picked: string[] = [];
  let total = 0;
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (headingRe.test(trimmed) || total < 4500) {
      picked.push(trimmed);
      total += trimmed.length + 1;
      if (total >= maxChars) break;
    }
  }
  if (total < maxChars * 0.6) {
    return `${clean.slice(0, Math.floor(maxChars * 0.55))}\n\n[...]\n\n${clean.slice(
      -Math.floor(maxChars * 0.4)
    )}`;
  }
  return picked.join("\n").slice(0, maxChars);
}

const STRUCTURE_PALETTE = [
  "#38BDF8",
  "#2DD4BF",
  "#C084FC",
  "#F59E0B",
  "#22C55E",
  "#6366F1",
];

function normKey(s: string): string {
  return String(s || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function splitTextIntoBatches(
  raw: string,
  batchSize = 12000,
  maxBatches = 4
): string[] {
  const clean = String(raw || "").trim();
  if (!clean) return [];
  if (clean.length <= 16000) return [clean];

  // Si es muy largo, repartir en <= maxBatches segmentos equilibrados y condensar cada uno si excede batchSize
  if (clean.length > batchSize * maxBatches) {
    const segLen = Math.ceil(clean.length / maxBatches);
    const out: string[] = [];
    for (let i = 0; i < maxBatches; i++) {
      const start = i * segLen;
      const slice = clean.slice(start, Math.min(clean.length, start + segLen)).trim();
      if (slice) out.push(condenseTextForStructure(slice, batchSize));
    }
    return out;
  }

  const paragraphs = clean.split(/\n{2,}/);
  const batches: string[] = [];
  let buf = "";

  for (let i = 0; i < paragraphs.length; i++) {
    const para = paragraphs[i];
    const candidate = buf ? `${buf}\n\n${para}` : para;
    if (candidate.length > batchSize && buf) {
      batches.push(buf.trim());
      buf = para;
      if (batches.length >= maxBatches - 1) {
        const rest = paragraphs.slice(i).join("\n\n");
        batches.push(condenseTextForStructure(rest, batchSize));
        return batches;
      }
    } else {
      buf = candidate;
    }
  }
  if (buf.trim()) batches.push(buf.trim());
  return batches.slice(0, maxBatches);
}

interface RawDetectedBlock {
  name?: string;
  colorHex?: string;
  topics?: Array<{ name?: string; desc?: string }>;
}

function mergeDetectedBlocks(results: RawDetectedBlock[][]): Array<{
  name: string;
  colorHex: string;
  topics: Array<{ name: string; desc: string }>;
}> {
  const map = new Map<
    string,
    {
      name: string;
      colorHex: string;
      topicsMap: Map<string, { name: string; desc: string }>;
    }
  >();

  for (const list of results) {
    for (const blk of list) {
      const name = String(blk?.name || "").trim();
      if (!name) continue;
      const bKey = normKey(name);
      if (!bKey) continue;

      let entry = map.get(bKey);
      if (!entry) {
        const fallbackColor = STRUCTURE_PALETTE[map.size % STRUCTURE_PALETTE.length];
        const rawColor = String(blk?.colorHex || "").trim();
        entry = {
          name,
          colorHex: /^#[0-9a-f]{6}$/i.test(rawColor) ? rawColor : fallbackColor,
          topicsMap: new Map(),
        };
        map.set(bKey, entry);
      }

      if (Array.isArray(blk?.topics)) {
        for (const t of blk.topics) {
          const tName = String(t?.name || "").trim();
          if (!tName) continue;
          const tKey = normKey(tName);
          if (!tKey) continue;
          const tDesc = String(t?.desc || "").trim();
          const prev = entry.topicsMap.get(tKey);
          if (!prev || tDesc.length > prev.desc.length) {
            entry.topicsMap.set(tKey, { name: tName, desc: tDesc });
          }
        }
      }
    }
  }

  return Array.from(map.values()).map((entry) => ({
    name: entry.name,
    colorHex: entry.colorHex,
    topics: Array.from(entry.topicsMap.values()),
  }));
}

async function runWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>
): Promise<PromiseSettledResult<R>[]> {
  const results = new Array<PromiseSettledResult<R>>(items.length);
  let nextIdx = 0;
  const runners = Array.from(
    { length: Math.min(concurrency, items.length) },
    async () => {
      while (nextIdx < items.length) {
        const idx = nextIdx++;
        try {
          const value = await worker(items[idx], idx);
          results[idx] = { status: "fulfilled", value };
        } catch (reason) {
          results[idx] = { status: "rejected", reason };
        }
      }
    }
  );
  await Promise.all(runners);
  return results;
}

const STRUCTURE_CACHE_TTL_MS = 20 * 60 * 1000;
const STRUCTURE_CACHE_MAX = 30;
const structureCache = new Map<
  string,
  { blocks: Array<{ name: string; colorHex: string; topics: Array<{ name: string; desc: string }> }>; cachedAt: number }
>();

function resolveContentLanguage(raw: unknown): "es" | "en" {
  return raw === "en" ? "en" : "es";
}

function makeStructureCacheKey(
  subjectName: string,
  text: string,
  attachments: AttachmentInput[],
  contentLanguage: "es" | "en" = "es"
): string {
  const h = crypto.createHash("sha256");
  h.update(contentLanguage);
  h.update("\0");
  h.update(normKey(subjectName));
  h.update("\0");
  h.update(text);
  for (const att of attachments) {
    h.update("\0");
    h.update(att.mimeType);
    h.update(":");
    h.update(String(att.base64.length));
    h.update(":");
    h.update(att.base64.slice(0, 512));
    h.update(att.base64.slice(-512));
  }
  return h.digest("hex");
}

function formatAiError(err: unknown, area = "IA") {
  const anyErr = err as { status?: number; message?: string; code?: string } | null;
  const rawMessage = anyErr?.message || String(err);
  let status = anyErr?.status || 500;
  let code = anyErr?.code || "AI_ERROR";
  let message = rawMessage;
  let isQuotaError = false;

  if (code === "TIMEOUT" || /DEADLINE_EXCEEDED/i.test(rawMessage)) {
    status = 504;
    code = "TIMEOUT";
    message =
      "El análisis ha tardado demasiado. Comprueba tu conexión, divide el documento si es muy largo o pulsa Reintentar.";
  } else if (/API_KEY_INVALID|invalid api key/i.test(rawMessage)) {
    status = 400;
    code = "API_KEY_INVALID";
    message = "La clave de IA del servidor no es válida. Revísala en Ajustes > Secrets.";
  } else if (/PERMISSION_DENIED/i.test(rawMessage)) {
    status = 403;
    code = "PERMISSION_DENIED";
    message = "Permiso denegado por el proveedor de IA. Revisa la configuración en Ajustes > Secrets.";
  } else if (/RESOURCE_EXHAUSTED|429|quota/i.test(rawMessage)) {
    isQuotaError = true;
    capacityMonitor.recordUpstreamQuotaError();
    status = 429;
    code = "RESOURCE_EXHAUSTED";
    message =
      "Se ha alcanzado temporalmente el límite de cuota del servicio de IA. Espera unos segundos e inténtalo de nuevo.";
  } else if (/NOT_FOUND|404/i.test(rawMessage)) {
    status = 404;
    code = "MODEL_NOT_FOUND";
    message = `No se encontró el modelo configurado (${MODEL_NAME}).`;
  } else if (/payload too large|413/i.test(rawMessage)) {
    status = 413;
    code = "PAYLOAD_TOO_LARGE";
    message = "El archivo enviado es demasiado grande. Prueba con un PDF más ligero o texto extraído.";
  } else if (/UNAVAILABLE|overloaded|503/i.test(rawMessage)) {
    status = 503;
    code = "SERVICE_UNAVAILABLE";
    message =
      "El servicio de IA está momentáneamente saturado. Espera unos segundos y pulsa Reintentar.";
  }

  if (!isQuotaError) {
    capacityMonitor.recordError({
      source: "server",
      area,
      code: `${status} ${code}`,
      message,
    });
  }
  return { status, code, message };
}

function cleanJsonString(raw: string): string {
  const trimmed = String(raw || "").trim();
  const fence = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence?.[1]) return fence[1].trim();
  const firstObj = trimmed.indexOf("{");
  const firstArr = trimmed.indexOf("[");
  const start =
    firstObj >= 0 && firstArr >= 0
      ? Math.min(firstObj, firstArr)
      : Math.max(firstObj, firstArr);
  const end = Math.max(trimmed.lastIndexOf("}"), trimmed.lastIndexOf("]"));
  if (start >= 0 && end > start) return trimmed.slice(start, end + 1);
  return trimmed;
}

type AttachmentInput = {
  mimeType: string;
  base64: string;
  name?: string;
};

const BASE64_CONTENT_RE = /^[A-Za-z0-9+/=]+$/;

function sanitizeAttachments(
  raw: unknown,
  pdfOnly = true
): AttachmentInput[] {
  if (!Array.isArray(raw)) return [];
  const valid: AttachmentInput[] = [];
  for (const item of raw.slice(0, MAX_ATTACHMENTS)) {
    const att = item as Partial<AttachmentInput> | null;
    if (!att || typeof att.mimeType !== "string" || typeof att.base64 !== "string") {
      continue;
    }
    const mime = att.mimeType.trim().toLowerCase();
    const allowed = pdfOnly
      ? ALLOWED_PDF_MIMES.has(mime)
      : ALLOWED_PDF_MIMES.has(mime) || ALLOWED_PAGE_IMAGE_MIMES.has(mime);
    if (!allowed) {
      throw Object.assign(
        new Error(
          pdfOnly
            ? `Solo se admiten archivos PDF (${mime}). Exporta el documento a PDF e inténtalo de nuevo.`
            : `Formato de página no compatible (${mime}).`
        ),
        { status: 400, code: "UNSUPPORTED_MEDIA_TYPE" }
      );
    }
    const cleanBase64 = /\s/.test(att.base64)
      ? att.base64.replace(/\s+/g, "")
      : att.base64;
    if (cleanBase64.length === 0 || cleanBase64.length > MAX_ATTACHMENT_BASE64_LEN) {
      throw Object.assign(
        new Error("El archivo PDF supera el tamaño máximo permitido (máx. 20 MB)."),
        { status: 413, code: "PAYLOAD_TOO_LARGE" }
      );
    }
    if (!BASE64_CONTENT_RE.test(cleanBase64)) {
      throw Object.assign(
        new Error("El contenido adjunto no tiene una codificación válida."),
        { status: 400, code: "INVALID_ATTACHMENT" }
      );
    }
    valid.push({
      mimeType: mime,
      base64: cleanBase64,
      name: typeof att.name === "string" ? att.name.slice(0, 180) : undefined,
    });
  }
  return valid;
}

function asBoundedString(raw: unknown, maxLen: number, fallback = ""): string {
  if (typeof raw !== "string") return fallback;
  return raw.slice(0, maxLen);
}

function buildContentBlocks(prompt: string, attachments?: AttachmentInput[]) {
  const blocks: Array<Record<string, unknown>> = [];
  if (Array.isArray(attachments)) {
    for (const att of attachments) {
      if (!att?.base64 || !att?.mimeType) continue;
      if (att.mimeType === "application/pdf") {
        blocks.push({
          type: "document",
          mime_type: "application/pdf",
          data: att.base64,
        });
      } else if (att.mimeType.startsWith("image/")) {
        blocks.push({
          type: "image",
          mime_type: att.mimeType,
          data: att.base64,
        });
      }
    }
  }
  blocks.push({ type: "text", text: prompt });
  return blocks;
}

function sendJsonGzipped(req: express.Request, res: express.Response, status: number, body: unknown) {
  const json = JSON.stringify(body);
  const acceptEncoding = String(req.headers["accept-encoding"] || "");
  if (json.length > 1024 && /\bgzip\b/i.test(acceptEncoding)) {
    zlib.gzip(Buffer.from(json, "utf8"), (err, compressed) => {
      if (err) {
        res.status(status).type("application/json").send(json);
        return;
      }
      res.setHeader("Content-Encoding", "gzip");
      res.setHeader("Vary", "Accept-Encoding");
      res.status(status).type("application/json").send(compressed);
    });
    return;
  }
  res.status(status).type("application/json").send(json);
}

// =========================================================================
// Aplicación Express
// =========================================================================

const app = express();
app.disable("x-powered-by");
app.set("trust proxy", 1);

app.use((_req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  next();
});

// Permitir adjuntos PDF/imagen en base64 (hasta ~20 MB de PDF binario)
app.use(express.json({ limit: "30mb" }));

// Manejador de payload demasiado grande / JSON inválido
app.use(
  (
    err: { type?: string; status?: number },
    _req: express.Request,
    res: express.Response,
    next: express.NextFunction
  ) => {
    if (err?.type === "entity.too.large" || err?.status === 413) {
      res.status(413).json({
        error:
          "El archivo supera el límite permitido por el servidor (máx. 20 MB aprox.). Divide el PDF en partes más pequeñas.",
        code: "PAYLOAD_TOO_LARGE",
      });
      return;
    }
    if (err?.type === "entity.parse.failed") {
      res.status(400).json({
        error: "La petición enviada al servidor no tiene un formato válido.",
        code: "BAD_JSON",
      });
      return;
    }
    next(err);
  }
);

app.get("/api/health", (_req, res) => {
  res.json({ ok: true, aiConfigured: Boolean(process.env.GEMINI_API_KEY) });
});

// Consulta de cupo de IA del usuario (sin descontar solicitudes)
app.get(
  "/api/ai/quota",
  rateLimitPreAuth,
  requireFirebaseAuth,
  (req: AuthedRequest, res) => {
    const uid = req.authUid || "unknown";
    setQuotaHeaders(res, uid);
    res.json(buildQuotaSnapshot(uid));
  }
);

// Registro de errores de interfaz o avisos enviados por usuarios autenticados (sin descontar cupo de IA)
app.post(
  "/api/client-error",
  rateLimitPreAuth,
  requireFirebaseAuth,
  (req: AuthedRequest, res) => {
    const uid = req.authUid || "unknown";
    const chk = clientErrorLimiter.check(uid);
    if (!chk.allowed) {
      res.status(429).json({
        error: "Has enviado varios avisos seguidos. Espera un minuto antes de enviar otro.",
        code: "RATE_LIMITED_REPORT",
      });
      return;
    }

    const body = (req.body ?? {}) as {
      source?: unknown;
      area?: unknown;
      code?: unknown;
      message?: unknown;
    };
    const source = body.source === "user_report" ? "user_report" : "client";
    const message = sanitizeErrorText(body.message, 240);
    if (!message) {
      res.status(400).json({
        error: "Describe brevemente el problema antes de enviarlo.",
        code: "EMPTY_MESSAGE",
      });
      return;
    }
    const area = sanitizeErrorText(
      body.area || (source === "user_report" ? "Informe de usuario" : "Interfaz"),
      50
    );
    const code = sanitizeErrorText(
      body.code || (source === "user_report" ? "USER_REPORT" : "CLIENT_ERROR"),
      40
    );

    capacityMonitor.recordError({ source, area, code, message });
    res.status(204).end();
  }
);

// Panel privado del propietario para saber cuándo activar el plan de pago por uso y revisar errores
app.get(
  "/api/admin/capacity",
  rateLimitPreAuth,
  requireFirebaseAuth,
  (req: AuthedRequest, res) => {
    const email = (req.authEmail || "").trim().toLowerCase();
    if (!req.authEmailVerified || !email || email !== OWNER_EMAIL) {
      res.status(403).json({
        error: "Acceso restringido al propietario de la aplicación.",
        code: "FORBIDDEN",
      });
      return;
    }
    res.json(capacityMonitor.getReport());
  }
);

app.delete(
  "/api/admin/capacity/errors",
  rateLimitPreAuth,
  requireFirebaseAuth,
  (req: AuthedRequest, res) => {
    const email = (req.authEmail || "").trim().toLowerCase();
    if (!req.authEmailVerified || !email || email !== OWNER_EMAIL) {
      res.status(403).json({
        error: "Acceso restringido al propietario de la aplicación.",
        code: "FORBIDDEN",
      });
      return;
    }
    capacityMonitor.clearLogs();
    res.json(capacityMonitor.getReport());
  }
);

// Proteger todas las rutas de IA con autenticación Google/Firebase y límites de tráfico
app.use("/api/ai", rateLimitPreAuth, requireFirebaseAuth, rateLimitPostAuth);

app.post("/api/ai/detect-structure", async (req, res) => {
  try {
    const ai = getGeminiClient();
    const { subjectName, text, attachments, contentLanguage } = req.body ?? {};
    const lang = resolveContentLanguage(contentLanguage);
    const isEn = lang === "en";
    const safeAttachments = sanitizeAttachments(attachments);
    const safeName = asBoundedString(subjectName, 120, isEn ? "Subject" : "Asignatura");
    const fullText = typeof text === "string" ? text.trim() : "";

    if (!fullText && safeAttachments.length === 0) {
      res.status(400).json({
        error: "No hay contenido de texto ni archivo adjunto para analizar.",
        code: "EMPTY_INPUT",
      });
      return;
    }

    const cacheKey = makeStructureCacheKey(safeName, fullText, safeAttachments, lang);
    const cached = structureCache.get(cacheKey);
    if (cached && Date.now() - cached.cachedAt < STRUCTURE_CACHE_TTL_MS) {
      structureCache.delete(cacheKey);
      structureCache.set(cacheKey, cached);
      sendJsonGzipped(req, res, 200, { blocks: cached.blocks, cached: true });
      return;
    }

    const structureSchema = {
      type: "text" as const,
      mime_type: "application/json" as const,
      schema: {
        type: "object",
        properties: {
          blocks: {
            type: "array",
            items: {
              type: "object",
              properties: {
                name: { type: "string" },
                colorHex: { type: "string" },
                topics: {
                  type: "array",
                  items: {
                    type: "object",
                    properties: {
                      name: { type: "string" },
                      desc: { type: "string" },
                    },
                    required: ["name", "desc"],
                  },
                },
              },
              required: ["name", "colorHex", "topics"],
            },
          },
        },
        required: ["blocks"],
      },
    };

    const runBatch = async (
      batchText: string,
      batchAttachments: AttachmentInput[],
      batchLabel?: string
    ): Promise<RawDetectedBlock[]> => {
      const prompt = isEn
        ? `Analyze the syllabus or document for the subject "${safeName}"${
            batchLabel ? ` (${batchLabel})` : ""
          }.
Identify the main blocks (units/modules) and their key topics in English.
Ignore cover pages, empty tables of contents, bibliographies, or credits.
Each block must have a clear name and colorHex (choose from #38BDF8, #2DD4BF, #C084FC, #F59E0B, #22C55E, #6366F1).
Each topic must include a concrete name and a brief description (1 sentence) in English.${
            batchText ? `\n\nTEXT CONTENT:\n${batchText}` : ""
          }`
        : `Analiza el documento o temario de la asignatura "${safeName}"${
            batchLabel ? ` (${batchLabel})` : ""
          }.
Identifica los bloques (unidades/módulos) y sus temas principales en español.
Ignora portadas, índices vacíos, bibliografía o créditos.
Cada bloque debe tener un nombre claro y colorHex (elige entre #38BDF8, #2DD4BF, #C084FC, #F59E0B, #22C55E, #6366F1).
Cada tema debe incluir un nombre concreto y una descripción breve (1 frase).${
            batchText ? `\n\nCONTENIDO DE TEXTO:\n${batchText}` : ""
          }`;

      const interaction = await callGeminiWithRetry(
        () =>
          ai.interactions.create({
            model: MODEL_NAME,
            system_instruction: isEn
              ? "You are a university professor experienced in structuring academic syllabi in English. Respond concisely and strictly follow the requested JSON schema."
              : "Eres un profesor universitario experto en estructurar temarios en español. Responde de forma concisa y estrictamente siguiendo el esquema JSON pedido.",
            input: buildContentBlocks(prompt, batchAttachments) as never,
            generation_config: { thinking_level: "minimal" },
            store: false,
            response_format: structureSchema,
          }),
        { timeoutMs: 60_000, maxRetries: 2 }
      );

      const rawText = interaction.output_text?.trim() || "";
      if (!rawText) {
        throw Object.assign(
          new Error("La IA devolvió una respuesta vacía al detectar la estructura."),
          { status: 502, code: "EMPTY_RESPONSE" }
        );
      }
      const parsed = JSON.parse(cleanJsonString(rawText)) as {
        blocks?: RawDetectedBlock[];
      };
      return Array.isArray(parsed?.blocks) ? parsed.blocks : [];
    };

    // Si hay adjunto binario o texto corto, una sola llamada rápida
    const textBatches =
      safeAttachments.length === 0 && fullText.length > 16000
        ? splitTextIntoBatches(fullText, 14000, 8)
        : [condenseTextForStructure(fullText, 18000)];

    let mergedBlocks: Array<{
      name: string;
      colorHex: string;
      topics: Array<{ name: string; desc: string }>;
    }>;

    if (textBatches.length <= 1) {
      let blocksRaw: RawDetectedBlock[];
      try {
        blocksRaw = await runBatch(textBatches[0] || "", safeAttachments);
      } catch (err) {
        if (err instanceof SyntaxError) {
          res.status(502).json({
            error: "La IA no devolvió un JSON válido al detectar bloques y temas.",
            code: "INVALID_JSON",
          });
          return;
        }
        throw err;
      }
      mergedBlocks = mergeDetectedBlocks([blocksRaw]);
    } else {
      // Procesamiento por lotes en paralelo (concurrencia máxima 4)
      const settled = await runWithConcurrency(
        textBatches,
        4,
        (chunkText, idx) =>
          runBatch(chunkText, [], `Parte ${idx + 1} de ${textBatches.length}`)
      );
      const successful = settled
        .filter((r): r is PromiseFulfilledResult<RawDetectedBlock[]> => r.status === "fulfilled")
        .map((r) => r.value);

      if (successful.length === 0) {
        const firstErr = settled.find((r) => r.status === "rejected") as
          | PromiseRejectedResult
          | undefined;
        throw firstErr?.reason || new Error("No se pudieron analizar los lotes del temario.");
      }

      mergedBlocks = mergeDetectedBlocks(successful);
    }

    if (mergedBlocks.length > 0) {
      structureCache.delete(cacheKey);
      structureCache.set(cacheKey, { blocks: mergedBlocks, cachedAt: Date.now() });
      while (structureCache.size > STRUCTURE_CACHE_MAX) {
        const oldest = structureCache.keys().next().value;
        if (!oldest) break;
        structureCache.delete(oldest);
      }
    }

    sendJsonGzipped(req, res, 200, {
      blocks: mergedBlocks,
      batchCount: textBatches.length,
    });
  } catch (err) {
    const { status, code, message } = formatAiError(err, "Detectar bloques");
    res.status(status).json({ error: message, code });
  }
});

app.post("/api/ai/summarize-style", async (req, res) => {
  try {
    const ai = getGeminiClient();
    const { subjectName, text, attachments, contentLanguage } = req.body ?? {};
    const isEn = resolveContentLanguage(contentLanguage) === "en";
    const safeAttachments = sanitizeAttachments(attachments);
    const safeName = asBoundedString(subjectName, 120, isEn ? "Subject" : "Asignatura");
    const safeText = typeof text === "string" ? text.slice(0, 18000) : "";

    if (!safeText && safeAttachments.length === 0) {
      res.status(400).json({
        error: "No hay contenido de texto ni archivo adjunto para analizar.",
        code: "EMPTY_INPUT",
      });
      return;
    }

    const prompt = isEn
      ? `Analyze these exam questions for the subject "${safeName}" and summarize in English (maximum 120 words) the exact writing style: typical stem length, frequent traps or distractors, level of calculation or practical application, and academic tone, so future questions can faithfully mimic this style.${
          safeText ? `\n\nREFERENCE QUESTIONS:\n${safeText}` : ""
        }`
      : `Analiza estas preguntas tipo examen de la asignatura "${safeName}" y resume en español (máximo 120 palabras) el estilo exacto de redacción: longitud habitual de los enunciados, tipo de trampas o distractores frecuentes, nivel de cálculo o aplicación práctica y tono académico, para poder imitar fielmente este estilo al crear nuevas preguntas.${
          safeText ? `\n\nPREGUNTAS DE REFERENCIA:\n${safeText}` : ""
        }`;

    const interaction = await callGeminiWithRetry(
      () =>
        ai.interactions.create({
          model: MODEL_NAME,
          system_instruction: isEn
            ? "You are a university assessment specialist. Summarize the exam style concisely and practically in English."
            : "Eres un especialista en evaluación universitaria. Resume el estilo de examen de forma concisa y práctica en español.",
          input: buildContentBlocks(prompt, safeAttachments) as never,
          generation_config: { thinking_level: "minimal" },
          store: false,
          response_format: {
            type: "text",
            mime_type: "application/json",
            schema: {
              type: "object",
              properties: {
                styleSummary: { type: "string" },
              },
              required: ["styleSummary"],
            },
          },
        }),
      { timeoutMs: 55_000, maxRetries: 2 }
    );

    const rawText = interaction.output_text?.trim() || "";
    if (!rawText) {
      res.status(502).json({
        error: "La IA no devolvió ningún resumen de estilo.",
        code: "EMPTY_RESPONSE",
      });
      return;
    }

    try {
      const parsed = JSON.parse(cleanJsonString(rawText)) as {
        styleSummary?: string;
      };
      sendJsonGzipped(req, res, 200, {
        styleSummary: String(parsed.styleSummary || "").trim(),
      });
    } catch {
      sendJsonGzipped(req, res, 200, { styleSummary: rawText.slice(0, 900) });
    }
  } catch (err) {
    const { status, code, message } = formatAiError(err, "Resumir estilo");
    res.status(status).json({ error: message, code });
  }
});

app.post("/api/ai/detect-figures", async (req, res) => {
  try {
    const ai = getGeminiClient();
    const { subjectName, role, pages, treeSchema } = req.body ?? {};
    const safeName = asBoundedString(subjectName, 120, "Asignatura");
    const safeRole = role === "official" ? "official" : "theory";
    const safeTree = asBoundedString(treeSchema, 6000);

    if (!Array.isArray(pages) || pages.length === 0) {
      sendJsonGzipped(req, res, 200, { figures: [] });
      return;
    }

    const cleanPages: Array<{ pageNumber: number; mimeType: string; base64: string }> = [];
    for (const rawPage of pages.slice(0, 32)) {
      const p = rawPage as { pageNumber?: unknown; mimeType?: unknown; base64?: unknown };
      const pageNumber = Number(p?.pageNumber);
      const mimeType =
        typeof p?.mimeType === "string"
          ? p.mimeType.trim().toLowerCase()
          : "image/jpeg";
      const base64 =
        typeof p?.base64 === "string" ? p.base64.replace(/\s+/g, "") : "";
      if (
        !Number.isInteger(pageNumber) ||
        pageNumber < 1 ||
        !ALLOWED_PAGE_IMAGE_MIMES.has(mimeType) ||
        base64.length < 100 ||
        base64.length > 4 * 1024 * 1024 ||
        !BASE64_CONTENT_RE.test(base64)
      ) {
        continue;
      }
      cleanPages.push({ pageNumber, mimeType, base64 });
    }

    if (cleanPages.length === 0) {
      sendJsonGzipped(req, res, 200, { figures: [] });
      return;
    }

    // Procesar hasta 4 páginas por lote, concurrencia 2
    const batches: Array<typeof cleanPages> = [];
    for (let i = 0; i < cleanPages.length; i += 4) {
      batches.push(cleanPages.slice(i, i + 4));
    }

    const figSchema = {
      type: "text" as const,
      mime_type: "application/json" as const,
      schema: {
        type: "object",
        properties: {
          figures: {
            type: "array",
            items: {
              type: "object",
              properties: {
                pageNumber: { type: "integer" },
                box_2d: {
                  type: "array",
                  items: { type: "number" },
                },
                title: { type: "string" },
                caption: { type: "string" },
                kind: {
                  type: "string",
                  enum: ["chart", "table", "clinical", "diagram", "image"],
                },
                keywords: {
                  type: "array",
                  items: { type: "string" },
                },
                blockId: { type: "string" },
                topicId: { type: "string" },
                questionHint: { type: "string" },
              },
              required: [
                "pageNumber",
                "box_2d",
                "title",
                "caption",
                "kind",
                "keywords",
              ],
            },
          },
        },
        required: ["figures"],
      },
    };

    const runPageBatch = async (batch: typeof cleanPages) => {
      const pageListStr = batch.map((p) => p.pageNumber).join(", ");
      const blocks: Array<Record<string, unknown>> = [];
      for (const p of batch) {
        blocks.push({
          type: "text",
          text: `[Página ${p.pageNumber} del PDF]`,
        });
        blocks.push({
          type: "image",
          mime_type: p.mimeType,
          data: p.base64,
        });
      }
      blocks.push({
        type: "text",
        text:
          req.body?.contentLanguage === "en"
            ? `Examine pages ${pageListStr} of a ${
                safeRole === "official" ? "multiple-choice exam" : "lecture notes/theory"
              } PDF for "${safeName}".
Locate ALL relevant academic figures useful for exam questions: charts, curves, data tables, medical images or clinical cases (X-rays, ECG, photos, microscopy), diagrams, schematics, circuits, or blueprints.
STRICTLY IGNORE: university logos, decorative icons, watermarks, page numbers, headers/footers, borders, and blocks containing only normal text paragraphs.

For each figure found return:
- pageNumber: exact page number indicated above.
- box_2d: [ymin, xmin, ymax, xmax] as normalized integer coordinates from 0 to 1000 tightly wrapping the full figure (including axes, legends, or figure titles attached to it).
- title: short descriptive title in English (e.g. "Oxygen-hemoglobin dissociation curve").
- caption: brief description (1 sentence) in English of what it shows or key values/structures.
- kind: "chart" | "table" | "clinical" | "diagram" | "image".
- keywords: 3 to 6 English keywords useful to match this figure with future exam questions.
${
  safeRole === "official"
    ? "- questionHint: question number or opening phrase associated with this image (if applicable)."
    : ""
}
${
  safeTree
    ? `- If it clearly matches a block/topic in this tree, use its exact IDs in blockId and topicId; otherwise leave them empty:\n${safeTree}`
    : ""
}

If a page contains no relevant academic figure, do not invent any.`
            : `Examina las páginas ${pageListStr} de un PDF de ${
                safeRole === "official" ? "examen tipo test" : "teoría/apuntes"
              } de "${safeName}".
Localiza TODAS las figuras académicas relevantes útiles para preguntas de examen: gráficas, curvas, tablas de datos, imágenes médicas o casos clínicos (radiografías, ECG, fotos, microscopía), diagramas, esquemas, circuitos o planos.
IGNORA estrictamente: logotipos universitarios, iconos decorativos, marcas de agua, números de página, encabezados/pies de página, bordes y bloques que solo contienen párrafos de texto normal.

Para cada figura encontrada devuelve:
- pageNumber: número exacto de página indicado arriba.
- box_2d: [ymin, xmin, ymax, xmax] en coordenadas enteras normalizadas de 0 a 1000 ajustadas con precisión alrededor de la figura completa (incluyendo ejes, leyendas o títulos propios de la figura si están pegados a ella).
- title: título corto y descriptivo en español (p. ej. "Curva de disociación de la hemoglobina").
- caption: descripción breve (1 frase) de qué muestra o qué valores/estructuras destacan.
- kind: "chart" | "table" | "clinical" | "diagram" | "image".
- keywords: 3 a 6 palabras clave en español útiles para emparejar esta figura con futuras preguntas de examen.
${
  safeRole === "official"
    ? '- questionHint: número o frase inicial de la pregunta asociada a esta imagen (si aplica).'
    : ""
}
${
  safeTree
    ? `- Si encaja claramente con un bloque/tema de este árbol, usa sus IDs exactos en blockId y topicId; si no, déjalos vacíos:\n${safeTree}`
    : ""
}

Si una página no contiene ninguna figura académica relevante, no inventes ninguna.`,
      });

      const interaction = await callGeminiWithRetry(
        () =>
          ai.interactions.create({
            model: MODEL_NAME,
            system_instruction:
              req.body?.contentLanguage === "en"
                ? "You are an academic computer vision specialist. Accurately detect figures, charts, tables, diagrams, and clinical images on PDF pages and return strictly JSON matching the schema."
                : "Eres un especialista en visión artificial académica. Detecta con precisión figuras, gráficas, tablas, diagramas e imágenes clínicas en páginas de PDF y devuelve estrictamente JSON conforme al esquema.",
            input: blocks as never,
            generation_config: { thinking_level: "minimal" },
            store: false,
            response_format: figSchema,
          }),
        { timeoutMs: 65_000, maxRetries: 2 }
      );

      const rawText = interaction.output_text?.trim() || "";
      if (!rawText) return [];
      const parsed = JSON.parse(cleanJsonString(rawText)) as {
        figures?: Array<Record<string, unknown>>;
      };
      return Array.isArray(parsed?.figures) ? parsed.figures : [];
    };

    const settled = await runWithConcurrency(batches, 2, runPageBatch);
    const validPages = new Set(cleanPages.map((p) => p.pageNumber));
    const out: Array<{
      pageNumber: number;
      box2d: [number, number, number, number];
      title: string;
      caption: string;
      kind: "chart" | "table" | "clinical" | "diagram" | "image";
      keywords: string[];
      blockId: string;
      topicId: string;
      questionHint: string;
    }> = [];

    for (const r of settled) {
      if (r.status !== "fulfilled") continue;
      for (const f of r.value) {
        const pageNumber = Number(f?.pageNumber);
        const box = Array.isArray(f?.box_2d) ? f.box_2d.map(Number) : [];
        if (!validPages.has(pageNumber) || box.length !== 4) continue;
        if (box.some((n) => !Number.isFinite(n))) continue;
        const y1 = Math.max(0, Math.min(1000, Math.round(Math.min(box[0], box[2]))));
        const x1 = Math.max(0, Math.min(1000, Math.round(Math.min(box[1], box[3]))));
        const y2 = Math.max(0, Math.min(1000, Math.round(Math.max(box[0], box[2]))));
        const x2 = Math.max(0, Math.min(1000, Math.round(Math.max(box[1], box[3]))));
        // Descartar recortes diminutos (posibles iconos/ruido)
        if (x2 - x1 < 70 || y2 - y1 < 60) continue;

        const rawKind = String(f?.kind || "image").toLowerCase();
        const kind = (
          ["chart", "table", "clinical", "diagram", "image"].includes(rawKind)
            ? rawKind
            : "image"
        ) as "chart" | "table" | "clinical" | "diagram" | "image";

        const keywords = Array.isArray(f?.keywords)
          ? f.keywords
              .map((k) => String(k || "").trim())
              .filter(Boolean)
              .slice(0, 8)
          : [];

        out.push({
          pageNumber,
          box2d: [y1, x1, y2, x2],
          title: String(f?.title || `Figura pág. ${pageNumber}`).trim().slice(0, 120),
          caption: String(f?.caption || "").trim().slice(0, 260),
          kind,
          keywords,
          blockId: String(f?.blockId || "").trim().slice(0, 80),
          topicId: String(f?.topicId || "").trim().slice(0, 80),
          questionHint: String(f?.questionHint || "").trim().slice(0, 160),
        });
      }
    }

    sendJsonGzipped(req, res, 200, { figures: out.slice(0, 64) });
  } catch (err) {
    const { status, code, message } = formatAiError(err, "Detectar figuras");
    res.status(status).json({ error: message, code });
  }
});

app.post("/api/ai/generate-questions", async (req, res) => {
  try {
    const ai = getGeminiClient();
    const {
      subjectName,
      role,
      mode,
      count,
      officialPct,
      types,
      difficulty,
      styleSummary,
      includeStyleSummary,
      treeSchema,
      chunksText,
      avoidList,
      excludePrompts,
      figureCatalog,
      examFiguresCatalog,
      attachments,
      contentLanguage,
    } = req.body ?? {};

    const isEn = resolveContentLanguage(contentLanguage) === "en";
    const safeAttachments = sanitizeAttachments(attachments, true);
    const rawCount = Number(count);
    const hasExplicitCount = Number.isFinite(rawCount) && rawCount > 0;
    const safeCount = hasExplicitCount
      ? Math.max(1, Math.min(30, Math.round(rawCount)))
      : null;
    const safeTypes: string[] =
      Array.isArray(types) && types.length
        ? types.filter(
            (t): t is string =>
              typeof t === "string" && ["single", "tf", "multi"].includes(t)
          )
        : ["single"];
    const safeName = asBoundedString(subjectName, 120, isEn ? "Subject" : "Asignatura");
    const safeTree = asBoundedString(treeSchema, 10000);
    const safeChunks = asBoundedString(chunksText, 26000);
    const safeAvoid = asBoundedString(avoidList, 20000);
    const safeExcludePrompts: string[] = Array.isArray(excludePrompts)
      ? excludePrompts
          .filter((p): p is string => typeof p === "string")
          .map((p) => p.trim().slice(0, 160))
          .filter(Boolean)
          .slice(-250)
      : [];
    const safeStyle = asBoundedString(styleSummary, 1200);
    const safeFigCatalog = asBoundedString(figureCatalog, 6000);
    const safeExamFigs = asBoundedString(examFiguresCatalog, 4000);
    const wantStyleSummary = Boolean(includeStyleSummary);

    if (!safeChunks && safeAttachments.length === 0) {
      res.status(400).json({
        error: "No hay teoría, texto ni archivo PDF adjunto para generar preguntas.",
        code: "EMPTY_INPUT",
      });
      return;
    }

    const typesDesc = isEn
      ? safeTypes
          .map((t) =>
            t === "single"
              ? '"single" (4 distinct options, correctIndices with 1 integer from 0 to 3)'
              : t === "tf"
                ? '"tf" (options strictly ["True","False"], correctIndices with [0] or [1])'
                : '"multi" (4 to 6 distinct options, correctIndices with 1..6 unique integers, ideally 2 or more)'
          )
          .join(" | ")
      : safeTypes
          .map((t) =>
            t === "single"
              ? '"single" (4 opciones distintas, correctIndices con 1 entero entre 0 y 3)'
              : t === "tf"
                ? '"tf" (options exactamente ["Verdadero","Falso"], correctIndices con [0] o [1])'
                : '"multi" (4 a 6 opciones distintas, correctIndices con 1..6 enteros únicos, idealmente 2 o más)'
          )
          .join(" | ");

    const diffMap: Record<string, string> = isEn
      ? {
          basic: "basic (core definitions and direct concepts)",
          exam: "university exam level (practical application and plausible distractors)",
          hard: "hard (edge cases, subtle traps, and deep reasoning)",
          mimic: "faithfully mimicking the style, difficulty, and distractors of the official exam",
        }
      : {
          basic: "básico (definiciones y conceptos clave directos)",
          exam: "nivel examen universitario (aplicación práctica y distractores plausibles)",
          hard: "difícil (casos límite, trampas sutiles y razonamiento profundo)",
          mimic: "imitando fielmente el estilo, dificultad y distractores del examen oficial",
        };

    let taskLine = "";
    if (isEn) {
      if (role === "official") {
        if (mode === "official") {
          const contClause =
            safeExcludePrompts.length > 0
              ? ` CONTINUATION: ${safeExcludePrompts.length} questions have already been extracted (listed below under ALREADY EXTRACTED). SKIP all of them and extract the NEXT questions appearing later in the document without repeating any.`
              : "";
          taskLine = safeCount
            ? `EXTRACT verbatim up to ${safeCount} multiple-choice questions from the attached PDF with verified correct answers and a clear explanation in English.${contClause} If two questions look similar but change data, numbers, scenarios, or options, KEEP BOTH; only skip 100% identical duplicates. Use origin="official".`
            : `EXTRACT verbatim all complete and clear multiple-choice questions from the attached PDF (up to ${OFFICIAL_EXTRACTION_CAP} per batch for fast response), with verified correct answers and a clear explanation in English.${contClause} If two questions look similar but change data, numbers, scenarios, or options, KEEP BOTH; only skip 100% identical duplicates. Use origin="official".`;
        } else if (mode === "mixed") {
          const pct = Math.max(0, Math.min(100, Number(officialPct) || 50));
          taskLine = safeCount
            ? `Return exactly ${safeCount} questions: approx. ${pct}% extracted verbatim (origin="official") and ${
                100 - pct
              }% new variants inspired by the document in English (origin="variant").`
            : `Use the document as a base: combine approx. ${pct}% verbatim extracted questions (origin="official") and ${
                100 - pct
              }% new variants covering its key concepts in English (10 to 18 questions total depending on length).`;
        } else {
          taskLine = safeCount
            ? `Create ${safeCount} NEW VARIANT questions in English (changing numbers, scenarios, and wording) based on the attached official questions. Use origin="variant".`
            : `Use the attached document to create NEW VARIANT questions in English (changing numbers, scenarios, and wording) covering its key concepts (10 to 16 questions depending on length). Use origin="variant".`;
        }
      } else {
        taskLine = safeCount
          ? `Generate exactly ${safeCount} NEW and diverse questions in English from the provided theory (level: ${
              diffMap[String(difficulty)] || diffMap.exam
            }). Use origin="variant".`
          : `Use the provided theory blocks and sections to generate a comprehensive, varied set of NEW questions in English covering the different concepts (10 to 18 questions balanced across the blocks/topics present, level: ${
              diffMap[String(difficulty)] || diffMap.exam
            }). Use origin="variant".`;
      }
    } else if (role === "official") {
      if (mode === "official") {
        const contClause =
          safeExcludePrompts.length > 0
            ? ` CONTINUACIÓN: ya se han extraído ${safeExcludePrompts.length} preguntas (listadas abajo en YA EXTRAÍDAS). OMÍTELAS todas y extrae las SIGUIENTES preguntas que aparezcan después en el documento sin repetir ninguna.`
            : "";
        taskLine = safeCount
          ? `EXTRAE literalmente hasta ${safeCount} preguntas tipo test del documento PDF adjunto con sus respuestas correctas verificadas y una explicación clara en español.${contClause} Si dos preguntas se parecen pero cambian datos, cifras, escenarios u opciones, CONSERVA AMBAS; solo omite duplicados 100% idénticos. Usa origin="official".`
          : `EXTRAE literalmente todas las preguntas tipo test completas y claras que aparezcan en el documento PDF adjunto (hasta un máximo de ${OFFICIAL_EXTRACTION_CAP} por tanda para mantener una respuesta rápida), con sus respuestas correctas verificadas y una explicación clara en español.${contClause} Si dos preguntas se parecen pero cambian datos, cifras, escenarios u opciones, CONSERVA AMBAS; solo omite duplicados 100% idénticos. Usa origin="official".`;
      } else if (mode === "mixed") {
        const pct = Math.max(0, Math.min(100, Number(officialPct) || 50));
        taskLine = safeCount
          ? `Devuelve exactamente ${safeCount} preguntas: aprox. ${pct}% extraídas literalmente (origin="official") y ${
              100 - pct
            }% variantes nuevas inspiradas en el documento (origin="variant").`
          : `Usa el documento como base: combina aprox. ${pct}% de preguntas extraídas literalmente (origin="official") y ${
              100 - pct
            }% de variantes nuevas que cubran sus conceptos clave (entre 10 y 18 preguntas en total según la extensión).`;
      } else {
        taskLine = safeCount
          ? `Crea ${safeCount} preguntas VARIANTES NUEVAS (cambiando cifras, escenarios y redacción) basadas en las preguntas oficiales adjuntas. Usa origin="variant".`
          : `Usa el documento adjunto como base para crear preguntas VARIANTES NUEVAS (cambiando cifras, escenarios y redacción) que cubran sus conceptos clave (entre 10 y 16 preguntas según la extensión del material). Usa origin="variant".`;
      }
    } else {
      taskLine = safeCount
        ? `Genera exactamente ${safeCount} preguntas NUEVAS y diversas en español a partir de la teoría proporcionada (nivel: ${
            diffMap[String(difficulty)] || diffMap.exam
          }). Usa origin="variant".`
        : `Usa los bloques y secciones de teoría proporcionados como base para generar un conjunto completo y variado de preguntas NUEVAS en español que cubra los distintos conceptos del material (entre 10 y 18 preguntas repartidas equilibradamente entre los bloques/temas presentes, nivel: ${
            diffMap[String(difficulty)] || diffMap.exam
          }). Usa origin="variant".`;
    }

    const styleTaskLine = wantStyleSummary
      ? isEn
        ? `\n\nAlso fill "styleSummary" with a brief summary in English (maximum 110 words) of the exact writing style of this exam: typical length, frequent traps or distractors, level of calculation or practical application, and academic tone.`
        : `\n\nAdemás, rellena "styleSummary" con un resumen breve en español (máximo 110 palabras) del estilo exacto de redacción de este examen: longitud habitual, tipo de trampas o distractores frecuentes, nivel de cálculo o aplicación práctica y tono académico.`
      : "";

    const visualInstructions = isEn
      ? `
VISUAL CONTENT (PDF CROPS & AI CHARTS/TABLES):
- If an official or generated question refers to a figure, chart, table, or clinical case from the current exam PDF (listed below) or the theory visual library, place its exact ID in "matchedFigureId".
- If a new/variant question (origin="variant" or "extra") truly requires interpreting continuous numerical data, reading a curve/distribution, or comparing a clinical/multidimensional table and NO exact figure can be reused, include "generatedVisual" with a chart ("chart": chartKind "bar"|"line"|"scatter") or "table" with coherent values, labeled axes, and exact units (in English).
- DO NOT generate artificial charts or tables for purely textual or legal questions (e.g., simple fractions, deadlines, or short lists of requirements).
- If the question does NOT need visual support, leave "matchedFigureId" as "" and omit "generatedVisual".`
      : `
CONTENIDO VISUAL (RECORTES DE PDF Y GRÁFICAS/TABLAS IA):
- Si una pregunta oficial o generada se refiere a una figura, gráfica, tabla o caso clínico del PDF de examen actual (listadas abajo) o de la Biblioteca visual de teoría, pon su ID exacto en "matchedFigureId".
- Si una pregunta nueva/variante (origin="variant" o "extra") exige realmente interpretar datos numéricos continuos, leer una curva/distribución o comparar un cuadro clínico/tabla multidimensional y NO hay una figura exacta que reutilizar, incluye "generatedVisual" con un gráfico ("chart": chartKind "bar"|"line"|"scatter") o tabla ("table") con valores coherentes, ejes etiquetados y unidades exactas.
- NO generes gráficas ni tablas artificiales para preguntas puramente textuales o jurídicas (por ejemplo: mayorías parlamentarias como 3/5 o 2/3, plazos legales simples o listas breves de requisitos).
- Si la pregunta NO necesita apoyo visual, deja "matchedFigureId" como "" y omite "generatedVisual".`;

    const excludeBlock =
      safeExcludePrompts.length > 0
        ? isEn
          ? `\nALREADY EXTRACTED IN PREVIOUS BATCHES (SKIP AND CONTINUE AFTER THEM):\n${safeExcludePrompts
              .map((p, i) => `${i + 1}. ${p}`)
              .join("\n")}\n`
          : `\nYA EXTRAÍDAS EN TANDAS ANTERIORES (OMITIR Y CONTINUAR DESPUÉS DE ELLAS):\n${safeExcludePrompts
              .map((p, i) => `${i + 1}. ${p}`)
              .join("\n")}\n`
        : "";

    const prompt = isEn
      ? `You are a rigorous university professor creating a multiple-choice question bank in English for "${safeName}".

TASK: ${taskLine}
ALLOWED TYPES (balance evenly): ${typesDesc}.${styleTaskLine}
${safeStyle ? `\nEXAM STYLE TO MIMIC:\n${safeStyle}\n` : ""}
CLOSED TREE OF BLOCKS AND TOPICS (use the EXACT IDs listed below; if unsure use topicId="unclassified" and classificationConfidence="low"):
${safeTree || 'No prior tree: use blockId="" and topicId="unclassified" and classificationConfidence="low".'}
${safeExamFigs ? `\nCROPPED FIGURES FROM THIS EXAM PDF (priority if the question belongs to them):\n${safeExamFigs}\n` : ""}
${safeFigCatalog ? `\nSAVED THEORY VISUAL LIBRARY (use matchedFigureId if the question asks about or references a theory figure/clinical case/chart):\n${safeFigCatalog}\n` : ""}
${visualInstructions}
${excludeBlock}${safeAvoid ? `\nANTI-REPETITION (DO NOT repeat or rephrase these concepts/prompts):\n${safeAvoid}\n` : ""}
${safeChunks ? `\nREFERENCE MATERIAL:\n${safeChunks}\n` : ""}

Strict rules:
- All questions, options, concepts, and explanations MUST be written in clear academic English.
- If a source PDF is in English or another language, keep the questions, options, and explanations strictly in English.
- Do not include any "id" field.
- "options" must contain between 2 and 6 non-empty, distinct strings.
- "correctIndices" must contain valid 0-based integer indices within "options".
- "sourceSection" indicates the section or page if known; "sourceQuote" a brief verbatim quote (<=15 words) if applicable.
- "visualText" only for plain text or short code; if using matchedFigureId or generatedVisual leave visualText empty.`
      : `Eres un profesor universitario riguroso creando un banco de preguntas tipo test en español para "${safeName}".

TAREA: ${taskLine}
TIPOS PERMITIDOS (reparte equilibradamente): ${typesDesc}.${styleTaskLine}
${safeStyle ? `\nESTILO DE EXAMEN A IMITAR:\n${safeStyle}\n` : ""}
ÁRBOL CERRADO DE BLOQUES Y TEMAS (usa EXACTAMENTE los IDs indicados; si dudas usa topicId="unclassified" y classificationConfidence="low"):
${safeTree || 'Sin árbol previo: usa blockId="" y topicId="unclassified" y classificationConfidence="low".'}
${safeExamFigs ? `\nFIGURAS RECORTADAS DE ESTE PDF DE EXAMEN (prioridad si la pregunta pertenece a ellas):\n${safeExamFigs}\n` : ""}
${safeFigCatalog ? `\nBIBLIOTECA VISUAL DE LA TEORÍA GUARDADA (usa matchedFigureId si la pregunta pide o referencia alguna figura/caso clínico/gráfica de la teoría):\n${safeFigCatalog}\n` : ""}
${visualInstructions}
${excludeBlock}${safeAvoid ? `\nANTI-REPETICIÓN (NO repetir ni reformular estos conceptos/enunciados):\n${safeAvoid}\n` : ""}
${safeChunks ? `\nMATERIAL DE REFERENCIA:\n${safeChunks}\n` : ""}

Reglas estrictas:
- Todas las preguntas, opciones y explicaciones deben estar en español claro.
- No incluyas ningún campo "id".
- "options" debe contener entre 2 y 6 cadenas no vacías y distintas.
- "correctIndices" debe contener índices enteros base 0 válidos dentro de "options".
- "sourceSection" indica el apartado o página si se conoce; "sourceQuote" una cita literal breve (<=15 palabras) si aplica.
- "visualText" solo si hay texto plano o código corto; si usas matchedFigureId o generatedVisual deja visualText vacío.`;

    const schemaProperties: Record<string, unknown> = {
      questions: {
        type: "array",
        items: {
          type: "object",
          properties: {
            type: { type: "string", enum: ["single", "tf", "multi"] },
            origin: {
              type: "string",
              enum: ["official", "variant", "extra"],
            },
            blockId: { type: "string" },
            topicId: { type: "string" },
            family: { type: "string" },
            concept: { type: "string" },
            classificationConfidence: {
              type: "string",
              enum: ["high", "low"],
            },
            sourceSection: { type: "string" },
            sourceQuote: { type: "string" },
            prompt: { type: "string" },
            visualText: { type: "string" },
            matchedFigureId: { type: "string" },
            generatedVisual: {
              type: "object",
              properties: {
                type: { type: "string", enum: ["chart", "table"] },
                chartKind: { type: "string", enum: ["bar", "line", "scatter"] },
                title: { type: "string" },
                caption: { type: "string" },
                xLabel: { type: "string" },
                yLabel: { type: "string" },
                yUnit: { type: "string" },
                series: {
                  type: "array",
                  items: {
                    type: "object",
                    properties: {
                      name: { type: "string" },
                      unit: { type: "string" },
                      points: {
                        type: "array",
                        items: {
                          type: "object",
                          properties: {
                            label: { type: "string" },
                            x: { type: "number" },
                            y: { type: "number" },
                          },
                          required: ["label", "y"],
                        },
                      },
                    },
                    required: ["name", "points"],
                  },
                },
                headers: {
                  type: "array",
                  items: { type: "string" },
                },
                rows: {
                  type: "array",
                  items: {
                    type: "array",
                    items: { type: "string" },
                  },
                },
              },
              required: ["type", "title"],
            },
            options: {
              type: "array",
              items: { type: "string" },
            },
            correctIndices: {
              type: "array",
              items: { type: "integer" },
            },
            explanation: { type: "string" },
          },
          required: [
            "type",
            "origin",
            "blockId",
            "topicId",
            "concept",
            "classificationConfidence",
            "prompt",
            "options",
            "correctIndices",
            "explanation",
          ],
        },
      },
    };
    const schemaRequired = ["questions"];
    if (wantStyleSummary) {
      schemaProperties.styleSummary = { type: "string" };
      schemaRequired.push("styleSummary");
    }

    const interaction = await callGeminiWithRetry(
      () =>
        ai.interactions.create({
          model: MODEL_NAME,
          system_instruction: isEn
            ? "You are a university professor who generates and extracts verified multiple-choice questions in English. Return exclusively JSON matching the schema."
            : "Eres un profesor universitario que genera y extrae preguntas tipo test verificadas en español. Devuelve exclusivamente JSON conforme al esquema.",
          input: buildContentBlocks(prompt, safeAttachments) as never,
          generation_config: { thinking_level: "low" },
          store: false,
          response_format: {
            type: "text",
            mime_type: "application/json",
            schema: {
              type: "object",
              properties: schemaProperties,
              required: schemaRequired,
            },
          },
        }),
      { timeoutMs: 85_000, maxRetries: 2 }
    );

    const rawText = interaction.output_text?.trim() || "";
    if (!rawText) {
      res.status(502).json({
        error: "La IA devolvió una respuesta vacía al generar preguntas.",
        code: "EMPTY_RESPONSE",
      });
      return;
    }

    let parsed: { questions?: unknown[]; styleSummary?: string };
    try {
      parsed = JSON.parse(cleanJsonString(rawText)) as {
        questions?: unknown[];
        styleSummary?: string;
      };
    } catch {
      res.status(502).json({
        error:
          "La IA devolvió una respuesta incompleta o no válida. Puedes pulsar Reintentar o dividir el archivo en partes más cortas.",
        code: "INVALID_JSON",
        raw: rawText.slice(0, 10000),
      });
      return;
    }

    const qList = Array.isArray(parsed?.questions) ? parsed.questions : [];
    const mayBeTruncated =
      role === "official" &&
      mode === "official" &&
      !hasExplicitCount &&
      qList.length >= OFFICIAL_EXTRACTION_CAP;

    sendJsonGzipped(req, res, 200, {
      questions: qList,
      ...(wantStyleSummary
        ? { styleSummary: String(parsed?.styleSummary || "").trim() }
        : {}),
      ...(mayBeTruncated ? { mayBeTruncated: true } : {}),
    });
  } catch (err) {
    const { status, code, message } = formatAiError(err, "Generar preguntas");
    res.status(status).json({ error: message, code });
  }
});

async function startServer() {
  const isProd = process.env.NODE_ENV === "production";
  if (!isProd) {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, "dist");
    app.use(express.static(distPath));
    app.get("*", (_req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`UniRed server listening on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error("Failed to start server:", err);
  process.exit(1);
});
