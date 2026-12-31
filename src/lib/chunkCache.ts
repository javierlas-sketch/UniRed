import type { SourceChunk } from "../types";

const CHUNK_CACHE_TTL_MS = 15 * 60 * 1000; // 15 min
const MAX_CACHED_FILES = 40;

interface CacheEntry {
  chunks: SourceChunk[];
  cachedAt: number;
}

const chunkStore = new Map<string, CacheEntry>();
const inFlightChunks = new Map<string, Promise<SourceChunk[]>>();

function makeKey(uid: string, subjectId: string, fileId: string): string {
  return `${uid}::${subjectId}::${fileId}`;
}

export function getCachedChunks(
  uid: string,
  subjectId: string,
  fileId: string
): SourceChunk[] | null {
  const key = makeKey(uid, subjectId, fileId);
  const entry = chunkStore.get(key);
  if (!entry) return null;
  if (Date.now() - entry.cachedAt > CHUNK_CACHE_TTL_MS) {
    chunkStore.delete(key);
    return null;
  }
  // Renovar posición LRU
  chunkStore.delete(key);
  chunkStore.set(key, entry);
  return entry.chunks.map((c) => ({ ...c }));
}

export function setCachedChunks(
  uid: string,
  subjectId: string,
  fileId: string,
  chunks: SourceChunk[]
): void {
  const key = makeKey(uid, subjectId, fileId);
  chunkStore.delete(key);
  chunkStore.set(key, {
    chunks: chunks.map((c) => ({ ...c })),
    cachedAt: Date.now(),
  });
  while (chunkStore.size > MAX_CACHED_FILES) {
    const oldestKey = chunkStore.keys().next().value;
    if (!oldestKey) break;
    chunkStore.delete(oldestKey);
  }
}

export function getInFlightChunksRequest(
  uid: string,
  subjectId: string,
  fileId: string
): Promise<SourceChunk[]> | null {
  return inFlightChunks.get(makeKey(uid, subjectId, fileId)) || null;
}

export function setInFlightChunksRequest(
  uid: string,
  subjectId: string,
  fileId: string,
  promise: Promise<SourceChunk[]>
): void {
  const key = makeKey(uid, subjectId, fileId);
  inFlightChunks.set(key, promise);
  promise.finally(() => {
    if (inFlightChunks.get(key) === promise) {
      inFlightChunks.delete(key);
    }
  });
}

export function patchCachedChunksUsage(
  uid: string,
  subjectId: string,
  fileId: string,
  updatedIds: Set<string>,
  nowMs: number
): void {
  const key = makeKey(uid, subjectId, fileId);
  const entry = chunkStore.get(key);
  if (!entry) return;
  entry.chunks = entry.chunks.map((c) =>
    updatedIds.has(c.id)
      ? { ...c, askedCount: (c.askedCount || 0) + 1, lastUsedMs: nowMs }
      : c
  );
  entry.cachedAt = nowMs;
}

export function resetCachedChunksUsage(
  uid: string,
  subjectId: string,
  fileId: string
): void {
  const key = makeKey(uid, subjectId, fileId);
  const entry = chunkStore.get(key);
  if (!entry) return;
  entry.chunks = entry.chunks.map((c) => ({
    ...c,
    askedCount: 0,
    lastUsedMs: 0,
  }));
  entry.cachedAt = Date.now();
}

export function invalidateFileChunks(
  uid: string,
  subjectId: string,
  fileId: string
): void {
  const key = makeKey(uid, subjectId, fileId);
  chunkStore.delete(key);
  inFlightChunks.delete(key);
}

export function invalidateSubjectChunks(uid: string, subjectId: string): void {
  const prefix = `${uid}::${subjectId}::`;
  for (const key of Array.from(chunkStore.keys())) {
    if (key.startsWith(prefix)) chunkStore.delete(key);
  }
  for (const key of Array.from(inFlightChunks.keys())) {
    if (key.startsWith(prefix)) inFlightChunks.delete(key);
  }
}

export function clearAllChunkCaches(): void {
  chunkStore.clear();
  inFlightChunks.clear();
}
