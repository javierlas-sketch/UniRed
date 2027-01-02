import { auth } from "../firebase";
import type { QuestionType, SourceFileRole } from "../types";

export interface AiAttachmentPayload {
  mimeType: string;
  base64: string;
  name?: string;
}

export interface DetectedBlock {
  name: string;
  colorHex: string;
  topics: Array<{ name: string; desc: string }>;
}

export interface DetectedFigureApiItem {
  pageNumber: number;
  box2d: [number, number, number, number];
  title: string;
  caption: string;
  kind: "chart" | "table" | "clinical" | "diagram" | "image";
  keywords: string[];
  blockId: string;
  topicId: string;
  questionHint: string;
}

export interface AiClientError extends Error {
  raw?: string;
  code?: string;
  status?: number;
}

export interface AiQuotaWindow {
  used: number;
  limit: number;
  remaining: number;
  resetInSec: number;
}

export interface AiQuotaSnapshot {
  hour: AiQuotaWindow;
  day: AiQuotaWindow & { dateKey?: string };
  updatedAt: number;
}

type AiQuotaListener = (snapshot: AiQuotaSnapshot) => void;
let lastQuotaSnapshot: AiQuotaSnapshot | null = null;
const quotaListeners = new Set<AiQuotaListener>();

function emitQuota(snapshot: AiQuotaSnapshot) {
  lastQuotaSnapshot = snapshot;
  for (const listener of quotaListeners) {
    try {
      listener(snapshot);
    } catch {
      // ignore listener errors
    }
  }
}

export function getLastAiQuota(): AiQuotaSnapshot | null {
  return lastQuotaSnapshot;
}

export function subscribeAiQuota(listener: AiQuotaListener): () => void {
  quotaListeners.add(listener);
  return () => {
    quotaListeners.delete(listener);
  };
}

function updateQuotaFromHeaders(headers: Headers) {
  const hourLimit = Number(headers.get("X-RateLimit-Hour-Limit"));
  const hourRem = Number(headers.get("X-RateLimit-Hour-Remaining"));
  const hourReset = Number(headers.get("X-RateLimit-Hour-Reset"));
  const dayLimit = Number(headers.get("X-RateLimit-Day-Limit"));
  const dayRem = Number(headers.get("X-RateLimit-Day-Remaining"));
  const dayReset = Number(headers.get("X-RateLimit-Day-Reset"));

  if (
    !Number.isFinite(hourLimit) ||
    hourLimit <= 0 ||
    !Number.isFinite(hourRem) ||
    !Number.isFinite(dayLimit) ||
    dayLimit <= 0 ||
    !Number.isFinite(dayRem)
  ) {
    return;
  }

  emitQuota({
    hour: {
      limit: hourLimit,
      remaining: Math.max(0, hourRem),
      used: Math.max(0, hourLimit - hourRem),
      resetInSec: Number.isFinite(hourReset) ? Math.max(0, hourReset) : 0,
    },
    day: {
      limit: dayLimit,
      remaining: Math.max(0, dayRem),
      used: Math.max(0, dayLimit - dayRem),
      resetInSec: Number.isFinite(dayReset) ? Math.max(0, dayReset) : 0,
      dateKey: lastQuotaSnapshot?.day.dateKey,
    },
    updatedAt: Date.now(),
  });
}

export async function fetchAiQuotaApi(
  signal?: AbortSignal
): Promise<AiQuotaSnapshot | null> {
  if (!auth.currentUser) return null;
  const authHeaders = await getIdTokenHeader();
  const res = await fetch("/api/ai/quota", {
    method: "GET",
    headers: { ...authHeaders },
    signal,
  });
  updateQuotaFromHeaders(res.headers);
  if (!res.ok) return null;
  const data = (await res.json()) as {
    hour?: AiQuotaWindow;
    day?: AiQuotaWindow & { dateKey?: string };
  };
  if (!data?.hour || !data?.day) return lastQuotaSnapshot;
  const snapshot: AiQuotaSnapshot = {
    hour: data.hour,
    day: data.day,
    updatedAt: Date.now(),
  };
  emitQuota(snapshot);
  return snapshot;
}

export interface AdminCapacityAlert {
  ts: string;
  kind: "quota_error" | "rate_limit" | "ip_limit";
  message: string;
}

export interface AdminErrorDiagnosis {
  category: string;
  severity: "alta" | "media" | "baja";
  summary: string;
  steps: string[];
}

export interface AdminErrorEntry {
  ts: string;
  source: "server" | "client" | "user_report";
  area: string;
  code: string;
  message: string;
  diagnosis?: AdminErrorDiagnosis;
}

export interface AdminCapacityReport {
  status: "ok" | "watch" | "upgrade";
  reasons: string[];
  startedAt: string;
  dateKey: string;
  requestsToday: number;
  requestsLastHour: number;
  uniqueUsersToday: number;
  uniqueUsersLastHour: number;
  peakRequestsPerMinute: number;
  geminiQuotaErrorsToday: number;
  rateLimitBlocksToday: number;
  ipBlocksToday: number;
  errorsToday: number;
  userReportsToday: number;
  recentAlerts: AdminCapacityAlert[];
  recentErrors: AdminErrorEntry[];
}

export async function fetchAdminCapacityApi(
  signal?: AbortSignal
): Promise<AdminCapacityReport | null> {
  if (!auth.currentUser) return null;
  const authHeaders = await getIdTokenHeader();
  const res = await fetch("/api/admin/capacity", {
    method: "GET",
    headers: { ...authHeaders },
    signal,
  });
  if (!res.ok) return null;
  return (await res.json()) as AdminCapacityReport;
}

export async function clearAdminErrorsApi(): Promise<AdminCapacityReport | null> {
  if (!auth.currentUser) return null;
  const authHeaders = await getIdTokenHeader();
  const res = await fetch("/api/admin/capacity/errors", {
    method: "DELETE",
    headers: { ...authHeaders },
  });
  if (!res.ok) return null;
  return (await res.json()) as AdminCapacityReport;
}

const recentErrorSentMap = new Map<string, number>();

export async function reportClientErrorApi(payload: {
  source: "client" | "user_report";
  area: string;
  code?: string;
  message: string;
}): Promise<boolean> {
  try {
    if (!auth.currentUser) return false;
    const cleanMsg = String(payload.message || "").trim().slice(0, 240);
    if (!cleanMsg) return false;

    if (payload.source === "client") {
      const dedupeKey = `${payload.area}:${payload.code || ""}:${cleanMsg.slice(0, 80)}`;
      const now = Date.now();
      const prev = recentErrorSentMap.get(dedupeKey) || 0;
      if (now - prev < 30_000) return false;
      recentErrorSentMap.set(dedupeKey, now);
      if (recentErrorSentMap.size > 40) {
        const oldest = recentErrorSentMap.keys().next().value;
        if (oldest) recentErrorSentMap.delete(oldest);
      }
    }

    const authHeaders = await getIdTokenHeader();
    const res = await fetch("/api/client-error", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...authHeaders,
      },
      body: JSON.stringify({
        source: payload.source,
        area: payload.area.slice(0, 50),
        code: (payload.code || "").slice(0, 40),
        message: cleanMsg,
      }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export function isAbortedError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as { name?: string; code?: string };
  return e.code === "ABORTED" || e.name === "AbortError";
}

function makeAbortError(message = "Operación cancelada."): AiClientError {
  const err = new Error(message) as AiClientError;
  err.name = "AbortError";
  err.code = "ABORTED";
  return err;
}

function makeTimeoutError(): AiClientError {
  const err = new Error(
    "La conexión con la IA ha tardado demasiado y se ha cancelado. Reintenta o usa un archivo más ligero."
  ) as AiClientError;
  err.code = "TIMEOUT";
  err.status = 504;
  return err;
}

async function getIdTokenHeader(): Promise<Record<string, string>> {
  const user = auth.currentUser;
  if (!user) {
    const err = new Error(
      "Debes iniciar sesión con Google para analizar archivos con IA."
    ) as AiClientError;
    err.code = "AUTH_REQUIRED";
    err.status = 401;
    throw err;
  }
  const token = await user.getIdToken();
  return { Authorization: `Bearer ${token}` };
}

interface PostOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
  maxRetries?: number;
}

async function postJson<T>(
  url: string,
  body: unknown,
  opts: PostOptions = {}
): Promise<T> {
  const timeoutMs = opts.timeoutMs ?? 90_000;
  const maxRetries = opts.maxRetries ?? 1;
  let lastErr: unknown;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (opts.signal?.aborted) {
      throw makeAbortError();
    }

    const authHeaders = await getIdTokenHeader();
    const controller = new AbortController();
    let timedOut = false;

    const onExternalAbort = () => controller.abort();
    opts.signal?.addEventListener("abort", onExternalAbort, { once: true });

    const timer = window.setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);

    try {
      let res: Response;
      try {
        res = await fetch(url, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...authHeaders,
          },
          body: JSON.stringify(body),
          signal: controller.signal,
        });
      } catch (err) {
        if (opts.signal?.aborted) throw makeAbortError();
        if (timedOut) throw makeTimeoutError();
        const netErr = new Error(
          typeof navigator !== "undefined" && !navigator.onLine
            ? "Parece que no tienes conexión a internet. Reconéctate e inténtalo de nuevo."
            : `Error de red al conectar con el servidor de IA: ${
                err instanceof Error ? err.message : String(err)
              }`
        ) as AiClientError;
        netErr.code = "NETWORK_ERROR";
        throw netErr;
      }

      updateQuotaFromHeaders(res.headers);
      const rawText = await res.text();
      let parsed: Record<string, unknown> = {};
      try {
        parsed = rawText ? (JSON.parse(rawText) as Record<string, unknown>) : {};
      } catch {
        if (!res.ok) {
          const httpErr = new Error(
            res.status === 413
              ? "El archivo enviado supera el límite de tamaño permitido."
              : `Error HTTP ${res.status} del servidor de IA.`
          ) as AiClientError;
          httpErr.status = res.status;
          httpErr.code = `HTTP_${res.status}`;
          throw httpErr;
        }
        const badJson = new Error(
          "El servidor de IA devolvió una respuesta no válida."
        ) as AiClientError;
        badJson.code = "INVALID_RESPONSE";
        throw badJson;
      }

      if (!res.ok) {
        const errMsg = String(
          parsed.error || `Error HTTP ${res.status} en el servidor de IA.`
        );
        const err = new Error(errMsg) as AiClientError;
        err.status = res.status;
        if (typeof parsed.raw === "string") err.raw = parsed.raw;
        if (typeof parsed.code === "string") err.code = parsed.code;
        throw err;
      }

      return parsed as T;
    } catch (err) {
      lastErr = err;
      if (isAbortedError(err)) throw err;

      const typed = err as AiClientError;
      const canRetry =
        attempt < maxRetries &&
        (typed.code === "NETWORK_ERROR" ||
          typed.status === 503 ||
          typed.status === 504) &&
        (typeof navigator === "undefined" || navigator.onLine);

      if (!canRetry) throw err;
      await new Promise((r) => window.setTimeout(r, 1500));
    } finally {
      window.clearTimeout(timer);
      opts.signal?.removeEventListener("abort", onExternalAbort);
    }
  }

  throw lastErr;
}

const CLIENT_STRUCT_CACHE_TTL_MS = 20 * 60 * 1000;
const CLIENT_STRUCT_CACHE_MAX = 15;
const clientStructureCache = new Map<
  string,
  { blocks: DetectedBlock[]; batchCount?: number; cachedAt: number }
>();

const CONTENT_LANG_PREFIX = "reduni_content_lang_";

export function getSubjectContentLanguage(subjectId: string): "es" | "en" {
  if (!subjectId) return "es";
  try {
    return window.localStorage.getItem(`${CONTENT_LANG_PREFIX}${subjectId}`) === "en"
      ? "en"
      : "es";
  } catch {
    return "es";
  }
}

export function setSubjectContentLanguage(
  subjectId: string,
  lang: "es" | "en"
): void {
  if (!subjectId) return;
  try {
    window.localStorage.setItem(`${CONTENT_LANG_PREFIX}${subjectId}`, lang);
  } catch {
    // Ignorar errores de almacenamiento privado
  }
}

function fingerprintStructureRequest(params: {
  subjectName: string;
  text?: string;
  attachments?: AiAttachmentPayload[];
  contentLanguage?: "es" | "en";
}): string {
  const txt = params.text || "";
  const atts = params.attachments || [];
  let hash = 2166136261;
  const feed = (s: string) => {
    for (let i = 0; i < s.length; i++) {
      hash ^= s.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
  };
  feed(params.contentLanguage || "es");
  feed("\0");
  feed(params.subjectName.toLowerCase());
  feed("\0");
  feed(String(txt.length));
  feed(txt.slice(0, 1024));
  feed(txt.slice(-1024));
  for (const a of atts) {
    feed("\0");
    feed(a.mimeType);
    feed(String(a.base64.length));
    feed(a.base64.slice(0, 256));
    feed(a.base64.slice(-256));
  }
  return (hash >>> 0).toString(36) + `_${txt.length}_${atts.length}`;
}

export async function detectStructureApi(
  params: {
    subjectName: string;
    text?: string;
    attachments?: AiAttachmentPayload[];
    contentLanguage?: "es" | "en";
  },
  signal?: AbortSignal
): Promise<{ blocks: DetectedBlock[]; cached?: boolean; batchCount?: number }> {
  const key = fingerprintStructureRequest(params);
  const hit = clientStructureCache.get(key);
  if (hit && Date.now() - hit.cachedAt < CLIENT_STRUCT_CACHE_TTL_MS) {
    clientStructureCache.delete(key);
    clientStructureCache.set(key, hit);
    return { blocks: hit.blocks, cached: true, batchCount: hit.batchCount };
  }

  const res = await postJson<{
    blocks: DetectedBlock[];
    cached?: boolean;
    batchCount?: number;
  }>("/api/ai/detect-structure", params, {
    signal,
    timeoutMs: 120_000,
    maxRetries: 1,
  });

  if (Array.isArray(res.blocks) && res.blocks.length > 0) {
    clientStructureCache.delete(key);
    clientStructureCache.set(key, {
      blocks: res.blocks,
      batchCount: res.batchCount,
      cachedAt: Date.now(),
    });
    while (clientStructureCache.size > CLIENT_STRUCT_CACHE_MAX) {
      const oldest = clientStructureCache.keys().next().value;
      if (!oldest) break;
      clientStructureCache.delete(oldest);
    }
  }
  return res;
}

export function clearStructureAnalysisCache(): void {
  clientStructureCache.clear();
}

export async function runParallelBatches<T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
  onProgress?: (done: number, total: number) => void
): Promise<{ results: R[]; failedCount: number; firstError: unknown }> {
  const results: R[] = [];
  let failedCount = 0;
  let firstError: unknown = null;
  let done = 0;
  let nextIdx = 0;

  const runners = Array.from(
    { length: Math.min(Math.max(1, concurrency), items.length) },
    async () => {
      while (nextIdx < items.length) {
        const idx = nextIdx++;
        try {
          const val = await worker(items[idx], idx);
          results.push(val);
        } catch (err) {
          if (isAbortedError(err)) throw err;
          failedCount += 1;
          if (!firstError) firstError = err;
        } finally {
          done += 1;
          onProgress?.(done, items.length);
        }
      }
    }
  );

  await Promise.all(runners);
  return { results, failedCount, firstError };
}

export async function summarizeStyleApi(
  params: {
    subjectName: string;
    text?: string;
    attachments?: AiAttachmentPayload[];
    contentLanguage?: "es" | "en";
  },
  signal?: AbortSignal
): Promise<{ styleSummary: string }> {
  return postJson<{ styleSummary: string }>(
    "/api/ai/summarize-style",
    params,
    { signal, timeoutMs: 60_000, maxRetries: 1 }
  );
}

export async function detectFiguresApi(
  params: {
    subjectName: string;
    role: SourceFileRole;
    pages: Array<{ pageNumber: number; mimeType: string; base64: string }>;
    treeSchema?: string;
    contentLanguage?: "es" | "en";
  },
  signal?: AbortSignal
): Promise<{ figures: DetectedFigureApiItem[] }> {
  return postJson<{ figures: DetectedFigureApiItem[] }>(
    "/api/ai/detect-figures",
    params,
    { signal, timeoutMs: 120_000, maxRetries: 1 }
  );
}

export async function generateQuestionsApi(
  params: {
    subjectName: string;
    role: SourceFileRole;
    mode: "official" | "variant" | "mixed";
    count?: number;
    officialPct: number;
    types: QuestionType[];
    difficulty: string;
    styleSummary?: string;
    includeStyleSummary?: boolean;
    treeSchema: string;
    chunksText?: string;
    avoidList?: string;
    excludePrompts?: string[];
    figureCatalog?: string;
    examFiguresCatalog?: string;
    attachments?: AiAttachmentPayload[];
    contentLanguage?: "es" | "en";
  },
  signal?: AbortSignal
): Promise<{
  questions: unknown[];
  styleSummary?: string;
  mayBeTruncated?: boolean;
}> {
  return postJson<{
    questions: unknown[];
    styleSummary?: string;
    mayBeTruncated?: boolean;
  }>("/api/ai/generate-questions", params, {
    signal,
    timeoutMs: 95_000,
    maxRetries: 1,
  });
}

export function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () =>
      reject(new Error(`No se pudo leer el archivo «${file.name}».`));
    reader.onload = () => {
      const result = String(reader.result || "");
      const idx = result.indexOf(",");
      resolve(idx >= 0 ? result.slice(idx + 1) : result);
    };
    reader.readAsDataURL(file);
  });
}

export async function prepareAttachmentPayload(
  file: File
): Promise<AiAttachmentPayload> {
  const isPdf =
    file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf");
  if (!isPdf) {
    throw new Error(
      `Solo se admiten archivos PDF («${file.name}» no es un PDF).`
    );
  }
  const base64 = await readFileAsBase64(file);
  return { mimeType: "application/pdf", base64, name: file.name };
}
