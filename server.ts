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
}

async function verifyFirebaseIdToken(token: string): Promise<{ uid: string; email?: string }> {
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
          users?: Array<{ localId?: string; email?: string }>;
        };
        const u = data.users?.[0];
        if (u?.localId && u.localId === payload.sub) {
          return { uid: u.localId, email: u.email };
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

  return { uid: payload.sub, email: payload.email };
}

interface AuthedRequest extends express.Request {
  authUid?: string;
}

async function requireFirebaseAuth(
  req: AuthedRequest,
  res: express.Response,
  next: express.NextFunction
) {
  const authHeader = req.headers.authorization || "";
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
const AI_HOUR_LIMIT = parsePositiveIntEnv("AI_HOUR_LIMIT", 120, 10, 2000);
const AI_DAILY_LIMIT = parsePositiveIntEnv("AI_DAILY_LIMIT", 300, 20, 5000);

class SlidingWindowLimiter {
  private buckets = new Map<string, number[]>();
  private lastPruneMs = Date.now();

  constructor(
    private readonly maxRequests: number,
    private readonly windowMs: number
  ) {}

  peek(key: string): {
    allowed: boolean;
    used: number;
    limit: number;
    remaining: number;
    retryAfterSec: number;
  } {
    const now = Date.now();
    if (now - this.lastPruneMs > Math.max(this.windowMs, 60_000)) {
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

function rateLimitPreAuth(
  req: express.Request,
  res: express.Response,
  next: express.NextFunction
) {
  const ip = req.ip || req.socket.remoteAddress || "unknown";
  const chk = ipLimiter.check(ip);
  if (!chk.allowed) {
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

function makeStructureCacheKey(
  subjectName: string,
  text: string,
  attachments: AttachmentInput[]
): string {
  const h = crypto.createHash("sha256");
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

function formatAiError(err: unknown) {
  const anyErr = err as { status?: number; message?: string; code?: string } | null;
  const rawMessage = anyErr?.message || String(err);
  let status = anyErr?.status || 500;
  let code = anyErr?.code || "AI_ERROR";
  let message = rawMessage;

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
    if (att.base64.length === 0 || att.base64.length > MAX_ATTACHMENT_BASE64_LEN) {
      throw Object.assign(
        new Error("El archivo PDF supera el tamaño máximo permitido (máx. 20 MB)."),
        { status: 413, code: "PAYLOAD_TOO_LARGE" }
      );
    }
    valid.push({
      mimeType: mime,
      base64: att.base64,
      name: typeof att.name === "string" ? att.name.slice(0, 180) : undefined,
    });
  }
  return valid;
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
app.set("trust proxy", 1);

app.use((_req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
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

// Proteger todas las rutas de IA con autenticación Google/Firebase y límites de tráfico
app.use("/api/ai", rateLimitPreAuth, requireFirebaseAuth, rateLimitPostAuth);

app.post("/api/ai/detect-structure", async (req, res) => {
  try {
    const ai = getGeminiClient();
    const { subjectName, text, attachments } = req.body ?? {};
    const safeAttachments = sanitizeAttachments(attachments);
    const safeName = String(subjectName || "Asignatura").slice(0, 120);
    const fullText = typeof text === "string" ? text.trim() : "";

    if (!fullText && safeAttachments.length === 0) {
      res.status(400).json({
        error: "No hay contenido de texto ni archivo adjunto para analizar.",
        code: "EMPTY_INPUT",
      });
      return;
    }

    const cacheKey = makeStructureCacheKey(safeName, fullText, safeAttachments);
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
      const prompt = `Analiza el documento o temario de la asignatura "${safeName}"${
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
            system_instruction:
              "Eres un profesor universitario experto en estructurar temarios en español. Responde de forma concisa y estrictamente siguiendo el esquema JSON pedido.",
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
    const { status, code, message } = formatAiError(err);
    res.status(status).json({ error: message, code });
  }
});

app.post("/api/ai/summarize-style", async (req, res) => {
  try {
    const ai = getGeminiClient();
    const { subjectName, text, attachments } = req.body ?? {};
    const safeAttachments = sanitizeAttachments(attachments);
    const safeName = String(subjectName || "Asignatura").slice(0, 120);
    const safeText = typeof text === "string" ? text.slice(0, 18000) : "";

    if (!safeText && safeAttachments.length === 0) {
      res.status(400).json({
        error: "No hay contenido de texto ni archivo adjunto para analizar.",
        code: "EMPTY_INPUT",
      });
      return;
    }

    const prompt = `Analiza estas preguntas tipo examen de la asignatura "${safeName}" y resume en español (máximo 120 palabras) el estilo exacto de redacción: longitud habitual de los enunciados, tipo de trampas o distractores frecuentes, nivel de cálculo o aplicación práctica y tono académico, para poder imitar fielmente este estilo al crear nuevas preguntas.${
      safeText ? `\n\nPREGUNTAS DE REFERENCIA:\n${safeText}` : ""
    }`;

    const interaction = await callGeminiWithRetry(
      () =>
        ai.interactions.create({
          model: MODEL_NAME,
          system_instruction:
            "Eres un especialista en evaluación universitaria. Resume el estilo de examen de forma concisa y práctica en español.",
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
    const { status, code, message } = formatAiError(err);
    res.status(status).json({ error: message, code });
  }
});

app.post("/api/ai/detect-figures", async (req, res) => {
  try {
    const ai = getGeminiClient();
    const { subjectName, role, pages, treeSchema } = req.body ?? {};
    const safeName = String(subjectName || "Asignatura").slice(0, 120);
    const safeRole = role === "official" ? "official" : "theory";
    const safeTree = String(treeSchema || "").slice(0, 6000);

    if (!Array.isArray(pages) || pages.length === 0) {
      sendJsonGzipped(req, res, 200, { figures: [] });
      return;
    }

    const cleanPages: Array<{ pageNumber: number; mimeType: string; base64: string }> = [];
    for (const rawPage of pages.slice(0, 32)) {
      const p = rawPage as { pageNumber?: unknown; mimeType?: unknown; base64?: unknown };
      const pageNumber = Number(p?.pageNumber);
      const mimeType = String(p?.mimeType || "image/jpeg").trim().toLowerCase();
      const base64 = typeof p?.base64 === "string" ? p.base64 : "";
      if (
        !Number.isInteger(pageNumber) ||
        pageNumber < 1 ||
        !ALLOWED_PAGE_IMAGE_MIMES.has(mimeType) ||
        base64.length < 100 ||
        base64.length > 4 * 1024 * 1024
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
        text: `Examina las páginas ${pageListStr} de un PDF de ${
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
              "Eres un especialista en visión artificial académica. Detecta con precisión figuras, gráficas, tablas, diagramas e imágenes clínicas en páginas de PDF y devuelve estrictamente JSON conforme al esquema.",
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
    const { status, code, message } = formatAiError(err);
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
    } = req.body ?? {};

    const safeAttachments = sanitizeAttachments(attachments, true);
    const rawCount = Number(count);
    const hasExplicitCount = Number.isFinite(rawCount) && rawCount > 0;
    const safeCount = hasExplicitCount
      ? Math.max(1, Math.min(30, Math.round(rawCount)))
      : null;
    const safeTypes: string[] =
      Array.isArray(types) && types.length
        ? types.filter((t: string) => ["single", "tf", "multi"].includes(t))
        : ["single"];
    const safeName = String(subjectName || "Asignatura").slice(0, 120);
    const safeTree = String(treeSchema || "").slice(0, 10000);
    const safeChunks = String(chunksText || "").slice(0, 26000);
    const safeAvoid = String(avoidList || "").slice(0, 20000);
    const safeExcludePrompts: string[] = Array.isArray(excludePrompts)
      ? excludePrompts
          .map((p) => String(p || "").trim().slice(0, 160))
          .filter(Boolean)
          .slice(-250)
      : [];
    const safeStyle = String(styleSummary || "").slice(0, 1200);
    const safeFigCatalog = String(figureCatalog || "").slice(0, 6000);
    const safeExamFigs = String(examFiguresCatalog || "").slice(0, 4000);
    const wantStyleSummary = Boolean(includeStyleSummary);

    if (!safeChunks && safeAttachments.length === 0) {
      res.status(400).json({
        error: "No hay teoría, texto ni archivo PDF adjunto para generar preguntas.",
        code: "EMPTY_INPUT",
      });
      return;
    }

    const typesDesc = safeTypes
      .map((t) =>
        t === "single"
          ? '"single" (4 opciones distintas, correctIndices con 1 entero entre 0 y 3)'
          : t === "tf"
            ? '"tf" (options exactamente ["Verdadero","Falso"], correctIndices con [0] o [1])'
            : '"multi" (4 a 6 opciones distintas, correctIndices con 1..6 enteros únicos, idealmente 2 o más)'
      )
      .join(" | ");

    const diffMap: Record<string, string> = {
      basic: "básico (definiciones y conceptos clave directos)",
      exam: "nivel examen universitario (aplicación práctica y distractores plausibles)",
      hard: "difícil (casos límite, trampas sutiles y razonamiento profundo)",
      mimic: "imitando fielmente el estilo, dificultad y distractores del examen oficial",
    };

    let taskLine = "";
    if (role === "official") {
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
      ? `\n\nAdemás, rellena "styleSummary" con un resumen breve en español (máximo 110 palabras) del estilo exacto de redacción de este examen: longitud habitual, tipo de trampas o distractores frecuentes, nivel de cálculo o aplicación práctica y tono académico.`
      : "";

    const visualInstructions = `
CONTENIDO VISUAL (RECORTES DE PDF Y GRÁFICAS/TABLAS IA):
- Si una pregunta oficial o generada se refiere a una figura, gráfica, tabla o caso clínico del PDF de examen actual (listadas abajo) o de la Biblioteca visual de teoría, pon su ID exacto en "matchedFigureId".
- Si una pregunta nueva/variante (origin="variant" o "extra") exige realmente interpretar datos numéricos continuos, leer una curva/distribución o comparar un cuadro clínico/tabla multidimensional y NO hay una figura exacta que reutilizar, incluye "generatedVisual" con un gráfico ("chart": chartKind "bar"|"line"|"scatter") o tabla ("table") con valores coherentes, ejes etiquetados y unidades exactas.
- NO generes gráficas ni tablas artificiales para preguntas puramente textuales o jurídicas (por ejemplo: mayorías parlamentarias como 3/5 o 2/3, plazos legales simples o listas breves de requisitos).
- Si la pregunta NO necesita apoyo visual, deja "matchedFigureId" como "" y omite "generatedVisual".`;

    const excludeBlock =
      safeExcludePrompts.length > 0
        ? `\nYA EXTRAÍDAS EN TANDAS ANTERIORES (OMITIR Y CONTINUAR DESPUÉS DE ELLAS):\n${safeExcludePrompts
            .map((p, i) => `${i + 1}. ${p}`)
            .join("\n")}\n`
        : "";

    const prompt = `Eres un profesor universitario riguroso creando un banco de preguntas tipo test en español para "${safeName}".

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
          system_instruction:
            "Eres un profesor universitario que genera y extrae preguntas tipo test verificadas en español. Devuelve exclusivamente JSON conforme al esquema.",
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
    const { status, code, message } = formatAiError(err);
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
