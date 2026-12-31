import type { VisualFigureMeta, VisualFigureRecord } from "./visualTypes";

const DB_NAME = "unired_figures_db";
const DB_VERSION = 1;
const STORE_NAME = "figures";

let dbPromise: Promise<IDBDatabase | null> | null = null;
const objectUrlCache = new Map<string, string>();

function isIdbAvailable(): boolean {
  return typeof indexedDB !== "undefined";
}

function openDb(): Promise<IDBDatabase | null> {
  if (!isIdbAvailable()) return Promise.resolve(null);
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          const store = db.createObjectStore(STORE_NAME, { keyPath: "id" });
          store.createIndex("by_subject", ["uid", "subjectId"], { unique: false });
          store.createIndex("by_file", ["uid", "subjectId", "sourceFileId"], {
            unique: false,
          });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return dbPromise;
}

function toMeta(rec: VisualFigureRecord): VisualFigureMeta {
  const { blob: _blob, ...meta } = rec;
  void _blob;
  return meta;
}

export async function saveFigureRecord(record: VisualFigureRecord): Promise<void> {
  const db = await openDb();
  if (!db) {
    throw new Error("El almacenamiento local de imágenes no está disponible en este navegador.");
  }
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readwrite");
    tx.objectStore(STORE_NAME).put(record);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error("No se pudo guardar la imagen."));
  });
  const prevUrl = objectUrlCache.get(record.id);
  if (prevUrl) {
    URL.revokeObjectURL(prevUrl);
    objectUrlCache.delete(record.id);
  }
}

export async function saveFigureRecordsBatch(
  records: VisualFigureRecord[]
): Promise<void> {
  if (records.length === 0) return;
  const db = await openDb();
  if (!db) {
    throw new Error("El almacenamiento local de imágenes no está disponible en este navegador.");
  }
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readwrite");
    const store = tx.objectStore(STORE_NAME);
    for (const rec of records) {
      store.put(rec);
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error("No se pudieron guardar las imágenes."));
  });
  for (const rec of records) {
    const prevUrl = objectUrlCache.get(rec.id);
    if (prevUrl) {
      URL.revokeObjectURL(prevUrl);
      objectUrlCache.delete(rec.id);
    }
  }
}

export async function getFigureRecord(
  figureId: string
): Promise<VisualFigureRecord | null> {
  if (!figureId) return null;
  const db = await openDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readonly");
      const req = tx.objectStore(STORE_NAME).get(figureId);
      req.onsuccess = () => resolve((req.result as VisualFigureRecord) || null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function getFigureObjectUrl(figureId: string): Promise<string | null> {
  if (!figureId) return null;
  const cached = objectUrlCache.get(figureId);
  if (cached) return cached;
  const rec = await getFigureRecord(figureId);
  if (!rec || !rec.blob) return null;
  const url = URL.createObjectURL(rec.blob);
  objectUrlCache.set(figureId, url);
  return url;
}

export async function listFiguresBySubject(
  uid: string,
  subjectId: string
): Promise<VisualFigureMeta[]> {
  if (!uid || !subjectId) return [];
  const db = await openDb();
  if (!db) return [];
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readonly");
      const idx = tx.objectStore(STORE_NAME).index("by_subject");
      const req = idx.getAll([uid, subjectId]);
      req.onsuccess = () => {
        const list = ((req.result as VisualFigureRecord[]) || []).map(toMeta);
        list.sort((a, b) => {
          if (a.role !== b.role) return a.role === "theory" ? -1 : 1;
          if (a.sourceFileName !== b.sourceFileName) {
            return a.sourceFileName.localeCompare(b.sourceFileName, "es");
          }
          if (a.pageNumber !== b.pageNumber) return a.pageNumber - b.pageNumber;
          return a.createdAtMs - b.createdAtMs;
        });
        resolve(list);
      };
      req.onerror = () => resolve([]);
    } catch {
      resolve([]);
    }
  });
}

export async function updateFigureMeta(
  figureId: string,
  patch: Partial<Pick<VisualFigureMeta, "title" | "caption" | "kind" | "keywords" | "blockId" | "topicId">>
): Promise<VisualFigureMeta | null> {
  const rec = await getFigureRecord(figureId);
  if (!rec) return null;
  const updated: VisualFigureRecord = { ...rec, ...patch };
  await saveFigureRecord(updated);
  return toMeta(updated);
}

export async function deleteFigureById(figureId: string): Promise<void> {
  const db = await openDb();
  if (!db) return;
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readwrite");
    tx.objectStore(STORE_NAME).delete(figureId);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error("No se pudo eliminar la figura."));
  });
  const url = objectUrlCache.get(figureId);
  if (url) {
    URL.revokeObjectURL(url);
    objectUrlCache.delete(figureId);
  }
}

export async function deleteFiguresByFile(
  uid: string,
  subjectId: string,
  sourceFileId: string
): Promise<void> {
  const db = await openDb();
  if (!db) return;
  const ids: string[] = [];
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readwrite");
      const store = tx.objectStore(STORE_NAME);
      const idx = store.index("by_file");
      const req = idx.openCursor([uid, subjectId, sourceFileId]);
      req.onsuccess = () => {
        const cursor = req.result;
        if (!cursor) return;
        ids.push(String(cursor.primaryKey));
        cursor.delete();
        cursor.continue();
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
  for (const id of ids) {
    const url = objectUrlCache.get(id);
    if (url) {
      URL.revokeObjectURL(url);
      objectUrlCache.delete(id);
    }
  }
}

export async function deleteFiguresBySubject(
  uid: string,
  subjectId: string
): Promise<void> {
  const db = await openDb();
  if (!db) return;
  const ids: string[] = [];
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readwrite");
      const store = tx.objectStore(STORE_NAME);
      const idx = store.index("by_subject");
      const req = idx.openCursor([uid, subjectId]);
      req.onsuccess = () => {
        const cursor = req.result;
        if (!cursor) return;
        ids.push(String(cursor.primaryKey));
        cursor.delete();
        cursor.continue();
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
  for (const id of ids) {
    const url = objectUrlCache.get(id);
    if (url) {
      URL.revokeObjectURL(url);
      objectUrlCache.delete(id);
    }
  }
}

export function clearFigureUrlCache(): void {
  for (const url of objectUrlCache.values()) {
    URL.revokeObjectURL(url);
  }
  objectUrlCache.clear();
}

export function buildFigureCatalogText(
  figures: VisualFigureMeta[],
  filterBlockIds?: string[],
  maxItems = 60
): string {
  const pool = figures.filter((f) => {
    if (f.role !== "theory") return false;
    if (filterBlockIds && filterBlockIds.length > 0 && f.blockId) {
      return filterBlockIds.includes(f.blockId);
    }
    return true;
  });
  const selected = (pool.length > 0 ? pool : figures.filter((f) => f.role === "theory")).slice(
    0,
    maxItems
  );
  if (selected.length === 0) return "";
  return selected
    .map((f) => {
      const kw = f.keywords.length ? ` | claves: ${f.keywords.slice(0, 6).join(", ")}` : "";
      const cap = f.caption ? ` | desc: ${f.caption.slice(0, 110)}` : "";
      return `- figureId="${f.id}" | tipo="${f.kind}" | título="${f.title}" | pág=${f.pageNumber} | blockId="${f.blockId}" | topicId="${f.topicId}"${kw}${cap}`;
    })
    .join("\n");
}
