import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  ArrowLeft,
  BookOpen,
  Check,
  CheckCircle2,
  ClipboardCheck,
  FileText,
  Layers,
  Loader2,
  RotateCcw,
  Sparkles,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import {
  detectFiguresApi,
  detectStructureApi,
  generateQuestionsApi,
  isAbortedError,
  prepareAttachmentPayload,
  runParallelBatches,
  type AiAttachmentPayload,
  type DetectedBlock,
} from "../lib/aiClient";
import {
  buildFigureCatalogText,
  saveFigureRecordsBatch,
} from "../lib/figureStore";
import {
  cropPdfRegions,
  extractPdfText,
  isPdfFile,
  renderPdfPagePreviews,
} from "../lib/pdfEngine";
import {
  buildTreeSchemaText,
  formatBytes,
  makeId,
  splitTextIntoChunks,
  validateAiQuestions,
  type FigureLookupEntry,
} from "../lib/quizEngine";
import {
  parseVisualText,
  serializeVisualSpec,
  type VisualFigureMeta,
  type VisualFigureRecord,
} from "../lib/visualTypes";
import { QuestionVisual } from "./QuestionVisual";
import {
  FigureCropReviewGrid,
  TheoryFigureLibrary,
  type ReviewableFigureCrop,
} from "./TheoryFigureLibrary";
import type {
  Block,
  BlockDoc,
  CandidateQuestion,
  Question,
  QuestionDoc,
  SourceChunk,
  SourceFile,
  SourceFileDoc,
  Subject,
  Topic,
} from "../types";

interface SubjectsFilesTabProps {
  uid: string;
  subject: Subject;
  blocks: Block[];
  topics: Topic[];
  questions: Question[];
  sourceFiles: SourceFile[];
  figures: VisualFigureMeta[];
  onRefreshFigures: () => Promise<void>;
  onUpdateFigure: (
    figureId: string,
    patch: Partial<Pick<VisualFigureMeta, "title" | "caption" | "kind" | "blockId">>
  ) => Promise<void>;
  onDeleteFigure: (figureId: string) => Promise<void>;
  onSaveSourceFile: (
    fileDoc: SourceFileDoc,
    chunks: Array<{
      title: string;
      blockId: string;
      topicId: string;
      content: string;
      orderIndex: number;
    }>
  ) => Promise<SourceFile>;
  onUpdateSourceFile: (
    fileId: string,
    patch: Partial<SourceFileDoc>
  ) => Promise<void>;
  onDeleteSourceFile: (fileId: string) => Promise<void>;
  onLoadFileChunks: (fileId: string) => Promise<SourceChunk[]>;
  onMarkChunksUsed: (
    fileId: string,
    chunks: SourceChunk[],
    totalCoveredCount: number
  ) => Promise<void>;
  onApplyDetectedTree: (
    blocksToAdd: Array<{
      data: BlockDoc;
      topics: Array<{ name: string; desc: string }>;
    }>
  ) => Promise<{ blocks: Block[]; topics: Topic[] }>;
  onSaveQuestions: (items: QuestionDoc[]) => Promise<void>;
  onGoToQuiz?: () => void;
  onNotify: (msg: string, tone?: "info" | "warn" | "bad" | "ok") => void;
}

type FlowStep =
  | "upload"
  | "choose_role"
  | "theory"
  | "theory_done"
  | "official_choice"
  | "official_with_extra";

interface PreparedUpload {
  file: File;
  name: string;
  mimeType: "application/pdf";
  sizeBytes: number;
  pageCount: number;
  text: string;
  scannedOrSparse: boolean;
  attachments: AiAttachmentPayload[];
  savedFile: SourceFile | null;
  styleSummary: string;
}

type EditableDetectedBlock = Omit<DetectedBlock, "topics"> & {
  keep: boolean;
  topics: Array<{ name: string; desc: string; keep: boolean }>;
};

const LETTERS = ["A", "B", "C", "D", "E", "F"];
const MAX_UPLOAD_BYTES = 12 * 1024 * 1024;
const MAX_FIGURE_SCAN_PAGES = 16;

function revokeCropUrls(crops: ReviewableFigureCrop[]) {
  for (const c of crops) {
    if (c.previewUrl) URL.revokeObjectURL(c.previewUrl);
  }
}

export function SubjectsFilesTab(props: SubjectsFilesTabProps) {
  const { uid, subject, blocks, topics, questions, sourceFiles, figures } = props;
  const inputRef = useRef<HTMLInputElement | null>(null);

  const [step, setStep] = useState<FlowStep>("upload");
  const [dragOver, setDragOver] = useState(false);
  const [upload, setUpload] = useState<PreparedUpload | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  // Flujo Teoría
  const [scanTheoryFigures, setScanTheoryFigures] = useState(true);
  const [detectedTree, setDetectedTree] = useState<EditableDetectedBlock[] | null>(null);
  const [theoryCrops, setTheoryCrops] = useState<ReviewableFigureCrop[]>([]);
  const [theoryCandidates, setTheoryCandidates] = useState<CandidateQuestion[] | null>(null);
  const [theoryWarnings, setTheoryWarnings] = useState<string[]>([]);

  // Flujo Preguntas tipo test
  const [examCrops, setExamCrops] = useState<ReviewableFigureCrop[]>([]);
  const [officialCandidates, setOfficialCandidates] = useState<CandidateQuestion[]>([]);
  const [extraCandidates, setExtraCandidates] = useState<CandidateQuestion[]>([]);
  const [officialWarnings, setOfficialWarnings] = useState<string[]>([]);
  const [truncatedNotice, setTruncatedNotice] = useState<string | null>(null);
  const [canRetry, setCanRetry] = useState(false);

  const activeAbortRef = useRef<AbortController | null>(null);
  const lastRetryRef = useRef<(() => Promise<void>) | null>(null);
  const theoryCropsRef = useRef<ReviewableFigureCrop[]>([]);
  const examCropsRef = useRef<ReviewableFigureCrop[]>([]);
  theoryCropsRef.current = theoryCrops;
  examCropsRef.current = examCrops;

  const cancelActiveRequest = () => {
    if (activeAbortRef.current) {
      activeAbortRef.current.abort();
      activeAbortRef.current = null;
    }
  };

  const startRequest = () => {
    cancelActiveRequest();
    const controller = new AbortController();
    activeAbortRef.current = controller;
    return controller;
  };

  useEffect(() => {
    return () => {
      cancelActiveRequest();
      revokeCropUrls(theoryCropsRef.current);
      revokeCropUrls(examCropsRef.current);
    };
  }, []);

  const resetFlow = () => {
    cancelActiveRequest();
    revokeCropUrls(theoryCropsRef.current);
    revokeCropUrls(examCropsRef.current);
    lastRetryRef.current = null;
    setCanRetry(false);
    setBusy(null);
    setStep("upload");
    setUpload(null);
    setDetectedTree(null);
    setTheoryCrops([]);
    setExamCrops([]);
    setTheoryCandidates(null);
    setTheoryWarnings([]);
    setOfficialCandidates([]);
    setExtraCandidates([]);
    setOfficialWarnings([]);
    setTruncatedNotice(null);
    setErrorMsg(null);
    setStatusMsg(null);
  };

  const previewUrlMap = useMemo(() => {
    const map: Record<string, string> = {};
    for (const c of theoryCrops) map[c.tempId] = c.previewUrl;
    for (const c of examCrops) map[c.tempId] = c.previewUrl;
    return map;
  }, [theoryCrops, examCrops]);

  const handleIncomingFile = async (file: File | null) => {
    setErrorMsg(null);
    setStatusMsg(null);
    if (!file) return;

    if (!isPdfFile(file)) {
      setErrorMsg(
        `Solo se admiten archivos PDF («${file.name}» no es un PDF). Si tienes una presentación o documento, expórtalo a PDF antes de subirlo.`
      );
      return;
    }

    if (file.size > MAX_UPLOAD_BYTES) {
      setErrorMsg(
        `El PDF «${file.name}» (${formatBytes(file.size)}) supera el límite de 12 MB. Divide el documento en partes más pequeñas.`
      );
      return;
    }

    try {
      setBusy("Leyendo PDF y preparando texto por páginas…");
      const [att, pdfData] = await Promise.all([
        prepareAttachmentPayload(file),
        extractPdfText(file, 120, (p, total) => {
          setBusy(`Extrayendo texto del PDF (pág. ${p}/${total})…`);
        }).catch(() => ({
          pageCount: 1,
          fullText: "",
          pageTexts: [],
          scannedOrSparse: true,
        })),
      ]);

      revokeCropUrls(theoryCropsRef.current);
      revokeCropUrls(examCropsRef.current);
      setTheoryCrops([]);
      setExamCrops([]);
      setDetectedTree(null);
      setTheoryCandidates(null);
      setOfficialCandidates([]);
      setExtraCandidates([]);

      setUpload({
        file,
        name: file.name,
        mimeType: "application/pdf",
        sizeBytes: file.size,
        pageCount: pdfData.pageCount,
        text: pdfData.fullText,
        scannedOrSparse: pdfData.scannedOrSparse,
        attachments: [att],
        savedFile: null,
        styleSummary: "",
      });
      setStep("choose_role");
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const persistSourceFileIfNeeded = async (
    current: PreparedUpload,
    role: "theory" | "official",
    styleSummary = ""
  ): Promise<SourceFile> => {
    if (current.savedFile) {
      if (styleSummary && styleSummary !== current.savedFile.styleSummary) {
        await props.onUpdateSourceFile(current.savedFile.id, { styleSummary });
        return { ...current.savedFile, styleSummary };
      }
      return current.savedFile;
    }
    const chunks = current.text
      ? splitTextIntoChunks(current.text, current.name)
      : [];
    return props.onSaveSourceFile(
      {
        name: current.name,
        mimeType: "application/pdf",
        role,
        sizeBytes: current.sizeBytes,
        chunkCount: chunks.length,
        coveredChunkCount: 0,
        styleSummary,
      },
      chunks
    );
  };

  const persistKeptCrops = async (
    crops: ReviewableFigureCrop[],
    sourceFile: SourceFile,
    role: "theory" | "official"
  ): Promise<Map<string, VisualFigureMeta>> => {
    const kept = crops.filter((c) => c.keep);
    const idMap = new Map<string, VisualFigureMeta>();
    if (kept.length === 0) return idMap;

    const now = Date.now();
    const records: VisualFigureRecord[] = kept.map((c) => {
      const figId = makeId("fig");
      const meta: VisualFigureMeta = {
        id: figId,
        uid,
        subjectId: subject.id,
        sourceFileId: sourceFile.id,
        sourceFileName: sourceFile.name,
        role,
        pageNumber: c.pageNumber,
        title: c.title.trim() || `Figura pág. ${c.pageNumber}`,
        caption: c.caption.trim(),
        kind: c.kind,
        keywords: c.keywords,
        blockId: c.blockId,
        topicId: c.topicId || "unclassified",
        width: c.width,
        height: c.height,
        mimeType: c.mimeType,
        sizeBytes: c.blob.size,
        createdAtMs: now,
      };
      idMap.set(c.tempId, meta);
      return { ...meta, blob: c.blob };
    });

    await saveFigureRecordsBatch(records);
    await props.onRefreshFigures();
    return idMap;
  };

  const detectAndCropPdfFigures = async (
    current: PreparedUpload,
    role: "theory" | "official",
    signal: AbortSignal,
    treeSchema: string
  ): Promise<ReviewableFigureCrop[]> => {
    const scanCount = Math.min(current.pageCount, MAX_FIGURE_SCAN_PAGES);
    setBusy(`Escaneando páginas del PDF en busca de gráficas e imágenes (0/${scanCount})…`);
    const previews = await renderPdfPagePreviews(current.file, {
      maxPages: MAX_FIGURE_SCAN_PAGES,
      maxDimension: 1024,
      quality: 0.72,
      onProgress: (done, total) => {
        setBusy(`Preparando páginas para detectar figuras (${done}/${total})…`);
      },
    });
    if (signal.aborted) return [];
    if (previews.length === 0) return [];

    setBusy(`Detectando figuras, tablas y casos clínicos en ${previews.length} página(s)…`);
    const res = await detectFiguresApi(
      {
        subjectName: subject.name,
        role,
        pages: previews.map((p) => ({
          pageNumber: p.pageNumber,
          mimeType: p.mimeType,
          base64: p.base64,
        })),
        treeSchema,
      },
      signal
    );
    if (signal.aborted) return [];
    if (!res.figures || res.figures.length === 0) return [];

    setBusy(`Recortando ${res.figures.length} figura(s) detectada(s) en alta calidad…`);
    const cropped = await cropPdfRegions(
      current.file,
      res.figures.map((f) => ({
        pageNumber: f.pageNumber,
        box2d: f.box2d,
        title: f.title,
        caption: f.caption,
        kind: f.kind,
        keywords: f.keywords,
        questionHint: f.questionHint,
      }))
    );

    const blockSet = new Set(blocks.map((b) => b.id));
    const topicMap = new Map(topics.map((t) => [t.id, t]));

    return cropped.map((c, idx) => {
      const apiMeta = res.figures[idx];
      let blockId = apiMeta?.blockId && blockSet.has(apiMeta.blockId) ? apiMeta.blockId : "";
      let topicId = "unclassified";
      if (apiMeta?.topicId && topicMap.has(apiMeta.topicId)) {
        topicId = apiMeta.topicId;
        blockId = topicMap.get(topicId)!.blockId;
      }
      return {
        tempId: makeId("tmpfig"),
        keep: true,
        pageNumber: c.pageNumber,
        title: c.title,
        caption: c.caption,
        kind: c.kind,
        keywords: c.keywords,
        blockId,
        topicId,
        questionHint: c.questionHint,
        blob: c.blob,
        previewUrl: c.previewUrl,
        width: c.width,
        height: c.height,
        mimeType: c.mimeType,
      };
    });
  };

  const loadTheoryChunksText = async (maxChunks = 6): Promise<{
    chunksText: string;
    pickedChunks: Array<{ file: SourceFile; chunk: SourceChunk }>;
    usedByFile: Array<{ file: SourceFile; allChunks: SourceChunk[]; used: SourceChunk[] }>;
  }> => {
    const theoryFiles = sourceFiles.filter(
      (f) => f.role === "theory" && f.chunkCount > 0
    );
    if (theoryFiles.length === 0) {
      return { chunksText: "", pickedChunks: [], usedByFile: [] };
    }
    const loaded = await Promise.all(
      theoryFiles.map(async (file) => ({
        file,
        allChunks: await props.onLoadFileChunks(file.id),
      }))
    );
    const flat = loaded.flatMap(({ file, allChunks }) =>
      allChunks.map((chunk) => ({ file, chunk }))
    );
    flat.sort((a, b) => (a.chunk.askedCount || 0) - (b.chunk.askedCount || 0));
    const picked = flat.slice(0, maxChunks);
    const chunksText = picked
      .map(
        ({ file, chunk }) =>
          `--- [${file.name}] ${chunk.title} ---\n${chunk.content}`
      )
      .join("\n\n");

    const mapByFile = new Map<string, SourceChunk[]>();
    for (const p of picked) {
      const list = mapByFile.get(p.file.id) || [];
      list.push(p.chunk);
      mapByFile.set(p.file.id, list);
    }

    const usedByFile = loaded
      .map(({ file, allChunks }) => ({
        file,
        allChunks,
        used: mapByFile.get(file.id) || [],
      }))
      .filter((entry) => entry.used.length > 0);

    return { chunksText, pickedChunks: picked, usedByFile };
  };

  const splitTextForParallelGeneration = (
    raw: string,
    maxBatches = 3
  ): string[] => {
    const clean = raw.trim();
    if (!clean) return [];
    if (clean.length <= 14000) return [clean];
    const parts = splitTextIntoChunks(clean, upload?.name || "teoria");
    if (parts.length <= 1) {
      const segLen = Math.ceil(clean.length / maxBatches);
      return Array.from({ length: maxBatches }, (_, i) =>
        clean.slice(i * segLen, (i + 1) * segLen).trim()
      ).filter(Boolean);
    }
    const bucketCount = Math.min(maxBatches, parts.length);
    const buckets: string[][] = Array.from({ length: bucketCount }, () => []);
    parts.forEach((p, idx) => {
      buckets[idx % bucketCount].push(p.content);
    });
    return buckets
      .map((arr) => arr.join("\n\n").slice(0, 14000))
      .filter((s) => s.trim().length > 0);
  };

  // =========================================================================
  // FLUJO 1: TEORÍA (Bloques + Figuras recortadas del PDF)
  // =========================================================================

  const handleChooseTheory = () => {
    setErrorMsg(null);
    setStatusMsg(null);
    setDetectedTree(null);
    revokeCropUrls(theoryCropsRef.current);
    setTheoryCrops([]);
    setTheoryCandidates(null);
    setStep("theory");
  };

  const handleDetectTheoryBlocks = async () => {
    if (!upload) return;
    setErrorMsg(null);
    setStatusMsg(null);
    setCanRetry(false);
    lastRetryRef.current = () => handleDetectTheoryBlocks();
    const controller = startRequest();

    try {
      setBusy("Detectando bloques y temas de teoría…");
      const useTextOnlyForStruct = !upload.scannedOrSparse && upload.text.length > 300;
      const structPromise = detectStructureApi(
        {
          subjectName: subject.name,
          text: upload.text,
          attachments: useTextOnlyForStruct ? [] : upload.attachments,
        },
        controller.signal
      );

      let figCrops: ReviewableFigureCrop[] = [];
      let figWarning = "";
      if (scanTheoryFigures) {
        try {
          figCrops = await detectAndCropPdfFigures(
            upload,
            "theory",
            controller.signal,
            buildTreeSchemaText(blocks, topics)
          );
        } catch (err) {
          if (isAbortedError(err)) throw err;
          figWarning = "No se pudieron detectar las imágenes en esta pasada, pero los bloques sí se analizaron.";
        }
      }

      setBusy("Consolidando bloques y temas…");
      const res = await structPromise;

      if ((!res.blocks || res.blocks.length === 0) && figCrops.length === 0) {
        setErrorMsg(
          "No se detectaron bloques ni figuras claras en este PDF. Puedes guardarlo directamente como teoría."
        );
        return;
      }

      lastRetryRef.current = null;
      setDetectedTree(
        (res.blocks || []).map((b) => ({
          ...b,
          keep: true,
          topics: (b.topics || []).map((t) => ({ ...t, keep: true })),
        }))
      );
      revokeCropUrls(theoryCropsRef.current);
      setTheoryCrops(figCrops);

      const notes: string[] = [];
      if (res.cached) notes.push("Bloques recuperados desde caché.");
      if (figCrops.length > 0) {
        notes.push(
          `${figCrops.length} figura(s) recortada(s) listas para revisar y guardar en tu biblioteca.`
        );
      } else if (scanTheoryFigures && !figWarning) {
        notes.push("No se detectaron gráficas ni imágenes académicas en las primeras páginas.");
      }
      if (figWarning) notes.push(figWarning);
      if (notes.length > 0) setStatusMsg(notes.join(" "));
    } catch (err) {
      if (isAbortedError(err)) return;
      setErrorMsg(err instanceof Error ? err.message : String(err));
      setCanRetry(true);
    } finally {
      if (activeAbortRef.current === controller) {
        activeAbortRef.current = null;
        setBusy(null);
      }
    }
  };

  const handleScanTheoryFiguresOnly = async () => {
    if (!upload) return;
    setErrorMsg(null);
    setStatusMsg(null);
    setCanRetry(false);
    lastRetryRef.current = () => handleScanTheoryFiguresOnly();
    const controller = startRequest();
    try {
      const crops = await detectAndCropPdfFigures(
        upload,
        "theory",
        controller.signal,
        buildTreeSchemaText(blocks, topics)
      );
      revokeCropUrls(theoryCropsRef.current);
      setTheoryCrops(crops);
      lastRetryRef.current = null;
      if (crops.length === 0) {
        setStatusMsg(
          "No se detectaron gráficas, tablas ni imágenes académicas relevantes en este PDF."
        );
      } else {
        setStatusMsg(
          `Se detectaron ${crops.length} figura(s). Desmarca las que no quieras guardar.`
        );
      }
    } catch (err) {
      if (isAbortedError(err)) return;
      setErrorMsg(err instanceof Error ? err.message : String(err));
      setCanRetry(true);
    } finally {
      if (activeAbortRef.current === controller) {
        activeAbortRef.current = null;
        setBusy(null);
      }
    }
  };

  const handleSaveTheoryOnly = async () => {
    if (!upload) return;
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      setBusy("Guardando teoría y figuras seleccionadas…");
      const saved = await persistSourceFileIfNeeded(upload, "theory");
      const savedMap = await persistKeptCrops(theoryCrops, saved, "theory");
      setUpload({ ...upload, savedFile: saved });
      revokeCropUrls(theoryCropsRef.current);
      setTheoryCrops([]);
      const msgParts: string[] = [];
      msgParts.push(
        saved.chunkCount > 0
          ? `Teoría guardada (${saved.chunkCount} fragmento${
              saved.chunkCount === 1 ? "" : "s"
            } de texto)`
          : `Archivo «${saved.name}» registrado`
      );
      if (savedMap.size > 0) {
        msgParts.push(
          `${savedMap.size} figura${savedMap.size === 1 ? "" : "s"} añadida${
            savedMap.size === 1 ? "" : "s"
          } a tu biblioteca visual`
        );
      }
      setStatusMsg(`${msgParts.join(" · ")}.`);
      setStep("theory_done");
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const handleSaveDetectedAndTheory = async () => {
    if (!upload) return;
    setErrorMsg(null);
    setStatusMsg(null);
    const keptBlocks = (detectedTree || [])
      .filter((b) => b.keep && b.name.trim())
      .map((b, idx) => ({
        data: {
          name: b.name.trim(),
          colorHex: b.colorHex || "#38BDF8",
          orderIndex:
            blocks.reduce((m, x) => Math.max(m, x.orderIndex), 0) + idx + 1,
        },
        topics: b.topics
          .filter((t) => t.keep && t.name.trim())
          .map((t) => ({ name: t.name.trim(), desc: t.desc.trim() })),
      }));

    try {
      setBusy("Guardando bloques, temas, teoría y figuras…");
      const [treeRes, savedFile] = await Promise.all([
        keptBlocks.length > 0
          ? props.onApplyDetectedTree(keptBlocks)
          : Promise.resolve({ blocks, topics }),
        persistSourceFileIfNeeded(upload, "theory"),
      ]);
      const savedMap = await persistKeptCrops(theoryCrops, savedFile, "theory");
      revokeCropUrls(theoryCropsRef.current);
      setTheoryCrops([]);
      setUpload({ ...upload, savedFile });
      setDetectedTree(null);
      setStatusMsg(
        `Guardados ${keptBlocks.length} bloque(s) (${treeRes.topics.length} temas en total), teoría «${savedFile.name}»${
          savedMap.size > 0
            ? ` y ${savedMap.size} figura(s) en tu biblioteca visual`
            : ""
        }.`
      );
      props.onNotify("Bloques, teoría y biblioteca visual guardados.", "ok");
      setStep("theory_done");
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const buildFigureLookupList = (): FigureLookupEntry[] => {
    const savedEntries: FigureLookupEntry[] = figures.map((f) => ({
      id: f.id,
      title: f.title,
      caption: f.caption,
      kind: f.kind,
      role: f.role,
      pageNumber: f.pageNumber,
      sourceFileName: f.sourceFileName,
    }));
    const tempEntries: FigureLookupEntry[] = examCrops
      .filter((c) => c.keep)
      .map((c) => ({
        id: c.tempId,
        title: c.title,
        caption: c.caption,
        kind: c.kind,
        role: "official" as const,
        pageNumber: c.pageNumber,
        sourceFileName: upload?.name,
      }));
    return [...tempEntries, ...savedEntries];
  };

  const handleGenerateFromCurrentTheory = async () => {
    if (!upload) return;
    setErrorMsg(null);
    setStatusMsg(null);
    setCanRetry(false);
    lastRetryRef.current = () => handleGenerateFromCurrentTheory();
    const controller = startRequest();
    try {
      const savedOfficialStyle =
        sourceFiles.find((f) => f.role === "official" && f.styleSummary)
          ?.styleSummary || "";
      const avoidList = questions
        .slice(-30)
        .map((q) => `- [${q.concept}] ${q.prompt.slice(0, 80)}`)
        .join("\n");
      const treeSchema = buildTreeSchemaText(blocks, topics);
      const figureCatalog = buildFigureCatalogText(figures);

      const textBatches =
        !upload.scannedOrSparse && upload.text.length > 300
          ? splitTextForParallelGeneration(upload.text, 3)
          : [];

      let rawCombined: unknown[] = [];
      let partialFailures = 0;

      if (textBatches.length <= 1) {
        setBusy("Generando preguntas (con gráficas y figuras de teoría)…");
        const res = await generateQuestionsApi(
          {
            subjectName: subject.name,
            role: "theory",
            mode: "variant",
            officialPct: 0,
            types: ["single", "tf", "multi"],
            difficulty: savedOfficialStyle ? "mimic" : "exam",
            styleSummary: savedOfficialStyle,
            treeSchema,
            chunksText: textBatches[0] || upload.text,
            avoidList,
            figureCatalog,
            attachments: textBatches.length === 0 ? upload.attachments : [],
          },
          controller.signal
        );
        rawCombined = res.questions || [];
      } else {
        setBusy(
          `Generando preguntas en paralelo (0/${textBatches.length} lotes)…`
        );
        const perBatchCount = Math.max(5, Math.ceil(16 / textBatches.length));
        const batchOut = await runParallelBatches(
          textBatches,
          3,
          (batchText) =>
            generateQuestionsApi(
              {
                subjectName: subject.name,
                role: "theory",
                mode: "variant",
                count: perBatchCount,
                officialPct: 0,
                types: ["single", "tf", "multi"],
                difficulty: savedOfficialStyle ? "mimic" : "exam",
                styleSummary: savedOfficialStyle,
                treeSchema,
                chunksText: batchText,
                avoidList,
                figureCatalog,
              },
              controller.signal
            ),
          (done, total) => {
            setBusy(
              `Generando preguntas en paralelo (${done}/${total} lotes)…`
            );
          }
        );
        if (batchOut.results.length === 0) {
          throw (
            batchOut.firstError ||
            new Error("No se pudieron completar los lotes de generación.")
          );
        }
        partialFailures = batchOut.failedCount;
        rawCombined = batchOut.results.flatMap((r) => r.questions || []);
      }

      const { candidates, warnings } = validateAiQuestions(
        rawCombined,
        blocks,
        topics,
        questions,
        "variant",
        "",
        "unclassified",
        buildFigureLookupList()
      );

      if (candidates.length === 0) {
        setErrorMsg(
          `No se obtuvieron preguntas válidas. ${warnings.join(" · ")}`
        );
        setCanRetry(true);
        return;
      }

      lastRetryRef.current = null;
      setTheoryCandidates(candidates);
      setTheoryWarnings(
        partialFailures > 0
          ? [
              ...warnings,
              `Se omitieron ${partialFailures} lote(s) por fallo temporal; puedes generar más después.`,
            ]
          : warnings
      );
      setStatusMsg(
        `${candidates.length} pregunta(s) creadas a partir de tu teoría${
          textBatches.length > 1 ? ` en ${textBatches.length} lotes paralelos` : ""
        }.`
      );
    } catch (err) {
      if (isAbortedError(err)) return;
      setErrorMsg(err instanceof Error ? err.message : String(err));
      setCanRetry(true);
    } finally {
      if (activeAbortRef.current === controller) {
        activeAbortRef.current = null;
        setBusy(null);
      }
    }
  };

  const handleGenerateFromSavedTheory = async () => {
    setErrorMsg(null);
    setStatusMsg(null);
    setCanRetry(false);
    lastRetryRef.current = () => handleGenerateFromSavedTheory();
    const controller = startRequest();
    try {
      setBusy("Cargando fragmentos de teoría…");
      const { chunksText, pickedChunks, usedByFile } =
        await loadTheoryChunksText(6);
      if (controller.signal.aborted) return;
      if (!chunksText) {
        throw new Error(
          "Aún no hay apuntes de teoría con texto guardado. Sube un PDF de teoría primero."
        );
      }
      const savedOfficialStyle =
        sourceFiles.find((f) => f.role === "official" && f.styleSummary)
          ?.styleSummary || "";
      const avoidList = questions
        .slice(-30)
        .map((q) => `- [${q.concept}] ${q.prompt.slice(0, 80)}`)
        .join("\n");
      const treeSchema = buildTreeSchemaText(blocks, topics);
      const figureCatalog = buildFigureCatalogText(figures);

      const shouldParallelize =
        pickedChunks.length >= 2 && chunksText.length > 10000;
      let rawCombined: unknown[] = [];
      let batchTotal = 1;
      let partialFailures = 0;

      if (!shouldParallelize) {
        setBusy("Generando preguntas desde tus bloques y biblioteca visual…");
        const res = await generateQuestionsApi(
          {
            subjectName: subject.name,
            role: "theory",
            mode: "variant",
            officialPct: 0,
            types: ["single", "tf", "multi"],
            difficulty: savedOfficialStyle ? "mimic" : "exam",
            styleSummary: savedOfficialStyle,
            treeSchema,
            chunksText,
            avoidList,
            figureCatalog,
          },
          controller.signal
        );
        rawCombined = res.questions || [];
      } else {
        const bucketCount = Math.min(3, pickedChunks.length);
        const buckets: string[][] = Array.from(
          { length: bucketCount },
          () => []
        );
        pickedChunks.forEach(({ file, chunk }, idx) => {
          buckets[idx % bucketCount].push(
            `--- [${file.name}] ${chunk.title} ---\n${chunk.content}`
          );
        });
        const chunkBatches = buckets
          .map((arr) => arr.join("\n\n").slice(0, 14000))
          .filter(Boolean);
        batchTotal = chunkBatches.length;
        const perBatchCount = Math.max(5, Math.ceil(16 / batchTotal));

        setBusy(`Generando preguntas en paralelo (0/${batchTotal} lotes)…`);
        const batchOut = await runParallelBatches(
          chunkBatches,
          3,
          (batchText) =>
            generateQuestionsApi(
              {
                subjectName: subject.name,
                role: "theory",
                mode: "variant",
                count: perBatchCount,
                officialPct: 0,
                types: ["single", "tf", "multi"],
                difficulty: savedOfficialStyle ? "mimic" : "exam",
                styleSummary: savedOfficialStyle,
                treeSchema,
                chunksText: batchText,
                avoidList,
                figureCatalog,
              },
              controller.signal
            ),
          (done, total) => {
            setBusy(`Generando preguntas en paralelo (${done}/${total} lotes)…`);
          }
        );

        if (batchOut.results.length === 0) {
          throw (
            batchOut.firstError ||
            new Error("No se pudieron completar los lotes de generación.")
          );
        }
        partialFailures = batchOut.failedCount;
        rawCombined = batchOut.results.flatMap((r) => r.questions || []);
      }

      const { candidates, warnings } = validateAiQuestions(
        rawCombined,
        blocks,
        topics,
        questions,
        "variant",
        "",
        "unclassified",
        buildFigureLookupList()
      );

      if (candidates.length === 0) {
        setErrorMsg(
          `No se obtuvieron preguntas válidas. ${warnings.join(" · ")}`
        );
        setCanRetry(true);
        return;
      }

      await Promise.all(
        usedByFile.map(async (entry) => {
          const coveredSet = new Set(
            entry.allChunks
              .filter((c) => (c.askedCount || 0) > 0)
              .map((c) => c.id)
          );
          entry.used.forEach((u) => coveredSet.add(u.id));
          await props.onMarkChunksUsed(
            entry.file.id,
            entry.used,
            coveredSet.size
          );
        })
      );

      lastRetryRef.current = null;
      setTheoryCandidates(candidates);
      setTheoryWarnings(
        partialFailures > 0
          ? [
              ...warnings,
              `Se omitieron ${partialFailures} lote(s) por fallo temporal.`,
            ]
          : warnings
      );
      setStatusMsg(
        batchTotal > 1
          ? `${candidates.length} pregunta(s) listas en paralelo (${batchTotal} lotes).`
          : `${candidates.length} pregunta(s) listas desde tus bloques de teoría.`
      );
    } catch (err) {
      if (isAbortedError(err)) return;
      setErrorMsg(err instanceof Error ? err.message : String(err));
      setCanRetry(true);
    } finally {
      if (activeAbortRef.current === controller) {
        activeAbortRef.current = null;
        setBusy(null);
      }
    }
  };

  // =========================================================================
  // FLUJO 2: PREGUNTAS TIPO TEST (Recortes del examen + Emparejar teoría)
  // =========================================================================

  const handleChooseOfficialExam = async () => {
    if (!upload) return;
    setErrorMsg(null);
    setStatusMsg(null);
    setTruncatedNotice(null);
    setCanRetry(false);
    setOfficialCandidates([]);
    setExtraCandidates([]);
    setOfficialWarnings([]);
    revokeCropUrls(examCropsRef.current);
    setExamCrops([]);
    lastRetryRef.current = () => handleChooseOfficialExam();
    const controller = startRequest();

    try {
      const treeSchema = buildTreeSchemaText(blocks, topics);
      let detectedExamCrops: ReviewableFigureCrop[] = [];
      let figWarning = "";

      try {
        detectedExamCrops = await detectAndCropPdfFigures(
          upload,
          "official",
          controller.signal,
          treeSchema
        );
      } catch (err) {
        if (isAbortedError(err)) throw err;
        figWarning =
          "No se pudieron recortar las imágenes del examen en esta pasada; se ha continuado analizando las preguntas.";
      }
      if (controller.signal.aborted) return;

      setExamCrops(detectedExamCrops);

      const examFiguresCatalog = detectedExamCrops
        .map(
          (c) =>
            `- figureId="${c.tempId}" | tipo="${c.kind}" | título="${c.title}" | pág=${c.pageNumber}${
              c.questionHint ? ` | pista="${c.questionHint}"` : ""
            }${c.caption ? ` | desc="${c.caption.slice(0, 110)}"` : ""}`
        )
        .join("\n");

      const theoryFigureCatalog = buildFigureCatalogText(figures);

      setBusy(
        "Analizando preguntas, vinculando imágenes de examen/teoría y clasificando por bloques…"
      );
      const avoidList = questions
        .slice(-30)
        .map((q) => `- [${q.concept}] ${q.prompt.slice(0, 80)}`)
        .join("\n");

      const extractRes = await generateQuestionsApi(
        {
          subjectName: subject.name,
          role: "official",
          mode: "official",
          officialPct: 100,
          types: ["single", "tf", "multi"],
          difficulty: "exam",
          includeStyleSummary: true,
          treeSchema,
          chunksText: upload.text,
          avoidList,
          figureCatalog: theoryFigureCatalog,
          examFiguresCatalog,
          attachments: upload.attachments,
        },
        controller.signal
      );

      const extractedStyle = String(extractRes.styleSummary || "").trim();
      const savedFile = await persistSourceFileIfNeeded(
        upload,
        "official",
        extractedStyle
      );

      const lookup: FigureLookupEntry[] = [
        ...detectedExamCrops.map((c) => ({
          id: c.tempId,
          title: c.title,
          caption: c.caption,
          kind: c.kind,
          role: "official" as const,
          pageNumber: c.pageNumber,
          sourceFileName: upload.name,
        })),
        ...figures.map((f) => ({
          id: f.id,
          title: f.title,
          caption: f.caption,
          kind: f.kind,
          role: f.role,
          pageNumber: f.pageNumber,
          sourceFileName: f.sourceFileName,
        })),
      ];

      const { candidates, warnings } = validateAiQuestions(
        extractRes.questions,
        blocks,
        topics,
        questions,
        "official",
        "",
        "unclassified",
        lookup
      );

      setUpload({
        ...upload,
        savedFile,
        styleSummary: extractedStyle,
      });

      if (candidates.length === 0) {
        setErrorMsg(
          `No se encontraron preguntas tipo test claras en este PDF. ${warnings.join(
            " · "
          )}`
        );
        setCanRetry(true);
        return;
      }

      if (extractRes.mayBeTruncated) {
        setTruncatedNotice(
          "Este examen es largo y se han extraído las primeras 25 preguntas en esta pasada para asegurar rapidez. Si tiene más, divide el PDF y súbelo en una segunda parte."
        );
      }

      lastRetryRef.current = null;
      setOfficialCandidates(candidates);
      setOfficialWarnings(figWarning ? [figWarning, ...warnings] : warnings);
      setStep("official_choice");
    } catch (err) {
      if (isAbortedError(err)) return;
      setErrorMsg(err instanceof Error ? err.message : String(err));
      setCanRetry(true);
    } finally {
      if (activeAbortRef.current === controller) {
        activeAbortRef.current = null;
        setBusy(null);
      }
    }
  };

  const handleAddExtraAiQuestions = async () => {
    if (!upload) return;
    setErrorMsg(null);
    setStatusMsg(null);
    setCanRetry(false);
    lastRetryRef.current = () => handleAddExtraAiQuestions();
    const controller = startRequest();
    try {
      setBusy(
        "Generando preguntas extra con IA (con gráficas/tablas y figuras de teoría)…"
      );
      const { chunksText: theoryText } = await loadTheoryChunksText(5);
      if (controller.signal.aborted) return;
      const combinedContext = [
        theoryText ? `BLOQUES DE TEORÍA GUARDADOS:\n${theoryText}` : "",
        upload.text ? `PREGUNTAS OFICIALES DE REFERENCIA:\n${upload.text}` : "",
      ]
        .filter(Boolean)
        .join("\n\n");

      const avoidList = [...questions, ...officialCandidates]
        .slice(-40)
        .map((q) => `- [${q.concept}] ${q.prompt.slice(0, 80)}`)
        .join("\n");

      const res = await generateQuestionsApi(
        {
          subjectName: subject.name,
          role: theoryText ? "theory" : "official",
          mode: "variant",
          officialPct: 0,
          types: ["single", "tf", "multi"],
          difficulty: upload.styleSummary ? "mimic" : "exam",
          styleSummary: upload.styleSummary,
          treeSchema: buildTreeSchemaText(blocks, topics),
          chunksText: combinedContext,
          avoidList,
          figureCatalog: buildFigureCatalogText(figures),
          attachments: upload.attachments,
        },
        controller.signal
      );

      const { candidates, warnings } = validateAiQuestions(
        res.questions,
        blocks,
        topics,
        [...questions, ...officialCandidates],
        "variant",
        "",
        "unclassified",
        buildFigureLookupList()
      );

      if (candidates.length === 0) {
        setErrorMsg(
          `No se pudieron generar preguntas extra válidas. ${warnings.join(" · ")}`
        );
        setCanRetry(true);
        return;
      }

      lastRetryRef.current = null;
      setExtraCandidates(candidates);
      setOfficialWarnings((prev) => [...prev, ...warnings]);
      setStep("official_with_extra");
      setStatusMsg(
        `Añadidas ${candidates.length} pregunta(s) extra con IA para practicar junto a las oficiales.`
      );
    } catch (err) {
      if (isAbortedError(err)) return;
      setErrorMsg(err instanceof Error ? err.message : String(err));
      setCanRetry(true);
    } finally {
      if (activeAbortRef.current === controller) {
        activeAbortRef.current = null;
        setBusy(null);
      }
    }
  };

  // =========================================================================
  // Guardado de preguntas candidatas (remapeando IDs temporales de recortes)
  // =========================================================================

  const remapVisualRef = (
    visualText: string,
    tempToSavedMap: Map<string, VisualFigureMeta>
  ): string => {
    const parsed = parseVisualText(visualText);
    if (parsed.mode !== "structured" || parsed.spec.type !== "figure") {
      return visualText.trim();
    }
    const saved = tempToSavedMap.get(parsed.spec.figureId);
    if (saved) {
      return serializeVisualSpec({
        type: "figure",
        figureId: saved.id,
        title: saved.title,
        ...(saved.caption ? { caption: saved.caption } : {}),
        kind: saved.kind,
        role: saved.role,
        pageNumber: saved.pageNumber,
        sourceFileName: saved.sourceFileName,
      });
    }
    // Si el recorte temporal fue desmarcado, no guardar una referencia rota
    const figId = parsed.spec.figureId;
    const wasTempUnkept = examCrops.some((c) => c.tempId === figId && !c.keep);
    return wasTempUnkept ? "" : visualText.trim();
  };

  const toQuestionDocs = (
    list: CandidateQuestion[],
    tempToSavedMap: Map<string, VisualFigureMeta>
  ): QuestionDoc[] =>
    list
      .filter((it) => it.selected)
      .map((c) => ({
        type: c.type,
        origin: c.origin,
        blockId: c.blockId,
        topicId: c.topicId || "unclassified",
        family: c.family,
        concept: c.concept,
        classificationConfidence: c.blockId
          ? c.classificationConfidence
          : "low",
        sourceSection: c.sourceSection,
        sourceQuote: c.sourceQuote,
        prompt: c.prompt.trim(),
        visualText: remapVisualRef(c.visualText, tempToSavedMap),
        options: c.options.map((o) => o.trim()).filter(Boolean),
        correctIndices: c.correctIndices,
        explanation: c.explanation.trim(),
        seenCount: 0,
        correctCount: 0,
        wrongCount: 0,
        partialCount: 0,
        lastSeenMs: 0,
        mastered: false,
      }));

  const saveCandidatesList = async (
    list: CandidateQuestion[],
    goToQuiz: boolean,
    clearAfter: () => void,
    saveExamCropsNow = false
  ) => {
    const selected = list.filter((it) => it.selected);
    if (selected.length === 0) {
      props.onNotify("Marca al menos una pregunta para guardar.", "warn");
      return;
    }
    setErrorMsg(null);
    try {
      setBusy("Guardando preguntas y figuras vinculadas…");
      let tempToSaved = new Map<string, VisualFigureMeta>();
      if (saveExamCropsNow && upload?.savedFile && examCrops.some((c) => c.keep)) {
        tempToSaved = await persistKeptCrops(
          examCrops,
          upload.savedFile,
          "official"
        );
      }
      const docs = toQuestionDocs(list, tempToSaved);
      await props.onSaveQuestions(docs);
      clearAfter();
      if (goToQuiz && props.onGoToQuiz) {
        props.onGoToQuiz();
      } else {
        setStatusMsg(
          `${docs.length} pregunta(s) guardadas en tu banco${
            tempToSaved.size > 0
              ? ` junto a ${tempToSaved.size} imagen(es) recortada(s)`
              : ""
          }. Ya puedes empezar a hacer test.`
        );
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  // Agrupar preguntas oficiales + extras por bloque de teoría
  const groupedCandidates = useMemo(() => {
    const all = [...officialCandidates, ...extraCandidates];
    const map = new Map<
      string,
      { block: Block | null; items: CandidateQuestion[] }
    >();
    const sortedBlocks = [...blocks].sort((a, b) => a.orderIndex - b.orderIndex);
    for (const b of sortedBlocks) {
      map.set(b.id, { block: b, items: [] });
    }
    map.set("__none__", { block: null, items: [] });

    for (const q of all) {
      const key = q.blockId && map.has(q.blockId) ? q.blockId : "__none__";
      map.get(key)!.items.push(q);
    }

    return Array.from(map.values()).filter((g) => g.items.length > 0);
  }, [officialCandidates, extraCandidates, blocks]);

  const updateCandidate = (
    tempId: string,
    updater: (prev: CandidateQuestion) => CandidateQuestion
  ) => {
    setOfficialCandidates((prev) =>
      prev.map((q) => (q.tempId === tempId ? updater(q) : q))
    );
    setExtraCandidates((prev) =>
      prev.map((q) => (q.tempId === tempId ? updater(q) : q))
    );
    setTheoryCandidates((prev) =>
      prev ? prev.map((q) => (q.tempId === tempId ? updater(q) : q)) : prev
    );
  };

  const linkableFigures = useMemo(() => {
    const examOpts = examCrops
      .filter((c) => c.keep)
      .map((c) => ({
        id: c.tempId,
        label: `[Examen p.${c.pageNumber}] ${c.title}`,
        spec: {
          type: "figure" as const,
          figureId: c.tempId,
          title: c.title,
          caption: c.caption,
          kind: c.kind,
          role: "official" as const,
          pageNumber: c.pageNumber,
          sourceFileName: upload?.name,
        },
      }));
    const savedOpts = figures.map((f) => ({
      id: f.id,
      label: `[${f.role === "theory" ? "Teoría" : "Examen"} p.${f.pageNumber}] ${f.title}`,
      spec: {
        type: "figure" as const,
        figureId: f.id,
        title: f.title,
        caption: f.caption,
        kind: f.kind,
        role: f.role,
        pageNumber: f.pageNumber,
        sourceFileName: f.sourceFileName,
      },
    }));
    return [...examOpts, ...savedOpts];
  }, [examCrops, figures, upload?.name]);

  const renderCandidateCard = (it: CandidateQuestion) => {
    const isExtra = it.origin !== "official";
    const parsedVis = parseVisualText(it.visualText);
    const currentFigId =
      parsedVis.mode === "structured" && parsedVis.spec.type === "figure"
        ? parsedVis.spec.figureId
        : parsedVis.mode === "structured"
          ? "__generated__"
          : "";

    return (
      <div
        key={it.tempId}
        className={`rounded-xl border p-3.5 transition-opacity ${
          it.duplicateReason
            ? "border-[var(--accent-amber)] bg-[var(--accent-amber)]/10"
            : "border-[var(--border)] bg-[var(--surface)]"
        } ${it.selected ? "" : "opacity-55"}`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <label className="flex cursor-pointer items-center gap-2 font-semibold">
            <input
              type="checkbox"
              checked={it.selected}
              onChange={(e) =>
                updateCandidate(it.tempId, (q) => ({
                  ...q,
                  selected: e.target.checked,
                }))
              }
            />
            <span
              className={`rounded-md px-2 py-0.5 text-[11px] font-bold ${
                isExtra
                  ? "bg-[var(--accent-violet)]/15 text-[var(--accent-violet)]"
                  : "bg-[var(--accent-cyan)]/15 text-[var(--accent-cyan)]"
              }`}
            >
              {isExtra ? "Extra IA" : "Oficial"}
            </span>
            <span className="text-[var(--text-muted)]">
              {it.type === "tf"
                ? "V/F"
                : it.type === "multi"
                  ? "Múltiple"
                  : "Única"}
            </span>
          </label>

          <div className="flex flex-wrap gap-1.5">
            <select
              value={it.blockId}
              onChange={(e) =>
                updateCandidate(it.tempId, (q) => ({
                  ...q,
                  blockId: e.target.value,
                  topicId: "unclassified",
                  classificationConfidence: e.target.value ? "high" : "low",
                }))
              }
              className="min-h-[32px] rounded-lg border border-[var(--border)] bg-[var(--surface2)] px-2 text-xs"
            >
              <option value="">Sin bloque</option>
              {blocks.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
            <select
              value={it.topicId}
              onChange={(e) => {
                const tid = e.target.value;
                const t = topics.find((x) => x.id === tid);
                updateCandidate(it.tempId, (q) => ({
                  ...q,
                  topicId: tid,
                  blockId: t ? t.blockId : q.blockId,
                  classificationConfidence: t ? "high" : q.classificationConfidence,
                }));
              }}
              className="min-h-[32px] rounded-lg border border-[var(--border)] bg-[var(--surface2)] px-2 text-xs"
            >
              <option value="unclassified">Sin tema</option>
              {topics
                .filter((t) => !it.blockId || t.blockId === it.blockId)
                .map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
            </select>
          </div>
        </div>

        {it.duplicateReason && (
          <p className="mt-2 text-xs font-medium text-[var(--accent-amber)]">
            Duplicado exacto: {it.duplicateReason}
          </p>
        )}

        <textarea
          rows={2}
          value={it.prompt}
          onChange={(e) =>
            updateCandidate(it.tempId, (q) => ({ ...q, prompt: e.target.value }))
          }
          className="mt-2 w-full rounded-lg border border-[var(--border)] bg-[var(--surface2)] p-2 text-xs sm:text-sm"
        />

        {it.visualText && (
          <QuestionVisual
            visualText={it.visualText}
            previewUrlMap={previewUrlMap}
            compact
          />
        )}

        {(linkableFigures.length > 0 || it.visualText) && (
          <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px]">
            <span className="font-semibold text-[var(--text-muted)]">
              Apoyo visual:
            </span>
            <select
              value={currentFigId}
              onChange={(e) => {
                const val = e.target.value;
                if (val === "__generated__") return;
                if (!val) {
                  updateCandidate(it.tempId, (q) => ({ ...q, visualText: "" }));
                  return;
                }
                const picked = linkableFigures.find((lf) => lf.id === val);
                if (picked) {
                  updateCandidate(it.tempId, (q) => ({
                    ...q,
                    visualText: serializeVisualSpec(picked.spec),
                  }));
                }
              }}
              className="min-h-[28px] max-w-full flex-1 rounded-lg border border-[var(--border)] bg-[var(--surface2)] px-2 text-[11px]"
            >
              <option value="">Sin imagen ni gráfica</option>
              {currentFigId === "__generated__" && (
                <option value="__generated__">Gráfica / tabla generada por IA</option>
              )}
              {linkableFigures.map((lf) => (
                <option key={lf.id} value={lf.id}>
                  {lf.label}
                </option>
              ))}
            </select>
          </div>
        )}

        <div className="mt-2 grid grid-cols-1 gap-1.5 sm:grid-cols-2">
          {it.options.map((opt, oi) => (
            <div key={oi} className="flex items-center gap-1.5 text-xs">
              <span className="w-5 shrink-0 font-mono font-bold text-[var(--text-muted)]">
                {it.type === "tf" ? (oi === 0 ? "V" : "F") : LETTERS[oi]}
              </span>
              <input
                type="text"
                value={opt}
                onChange={(e) =>
                  updateCandidate(it.tempId, (q) => {
                    const nextOpts = [...q.options];
                    nextOpts[oi] = e.target.value;
                    return { ...q, options: nextOpts };
                  })
                }
                className={`min-h-[32px] flex-1 rounded-lg border px-2 text-xs ${
                  it.correctIndices.includes(oi)
                    ? "border-[var(--accent-ok)] bg-[var(--accent-ok)]/10"
                    : "border-[var(--border)] bg-[var(--surface2)]"
                }`}
              />
            </div>
          ))}
        </div>
      </div>
    );
  };

  const hasSavedTheoryChunks = sourceFiles.some(
    (f) => f.role === "theory" && f.chunkCount > 0
  );
  const selectedOfficialCount = officialCandidates.filter((q) => q.selected).length;
  const selectedExtraCount = extraCandidates.filter((q) => q.selected).length;
  const selectedTheoryCropCount = theoryCrops.filter((c) => c.keep).length;

  return (
    <div className="space-y-6">
      {/* Ventana principal de subida exclusiva PDF y flujo guiado */}
      <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            {step !== "upload" && (
              <button
                type="button"
                onClick={resetFlow}
                className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-[var(--border)] bg-[var(--surface2)] text-[var(--text-muted)] hover:text-[var(--text)]"
                aria-label="Volver a subir PDF"
              >
                <ArrowLeft className="h-4 w-4" />
              </button>
            )}
            <div>
              <h2 className="text-base font-bold sm:text-lg">
                {step === "upload"
                  ? "Subir archivos PDF"
                  : step === "choose_role"
                    ? "¿Qué contiene este PDF?"
                    : step === "theory"
                      ? "PDF de teoría"
                      : step === "theory_done"
                        ? "Teoría guardada"
                        : step === "official_choice"
                          ? "Preguntas tipo test analizadas"
                          : "Oficiales + preguntas extra con IA"}
              </h2>
              {step === "upload" && (
                <p className="mt-0.5 text-xs text-[var(--text-muted)]">
                  Arrastra o elige un archivo PDF. Extraemos automáticamente su
                  texto y sus gráficas, tablas o casos clínicos.
                </p>
              )}
            </div>
          </div>

          {questions.length > 0 && props.onGoToQuiz && (
            <button
              type="button"
              onClick={props.onGoToQuiz}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl bg-[var(--accent-ok)] px-3.5 text-xs font-bold text-[#0b1120] hover:opacity-90 whitespace-nowrap"
            >
              <span>Hacer test ({questions.length})</span>
            </button>
          )}
        </div>

        {/* PASO 1: Subida exclusiva PDF */}
        {step === "upload" && (
          <div className="mt-5 space-y-4">
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setDragOver(true);
              }}
              onDragLeave={() => setDragOver(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragOver(false);
                void handleIncomingFile(e.dataTransfer.files?.[0] || null);
              }}
              onClick={() => inputRef.current?.click()}
              className={`flex min-h-[220px] cursor-pointer flex-col items-center justify-center rounded-2xl border-2 border-dashed px-6 py-10 text-center transition-colors ${
                dragOver
                  ? "border-[var(--primary)] bg-[var(--primary)]/10"
                  : "border-[var(--border)] bg-[var(--surface2)] hover:border-[var(--primary)] hover:bg-[var(--primary)]/5"
              }`}
            >
              <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-[var(--primary)]/15 text-[var(--accent-cyan)]">
                <Upload className="h-7 w-7" />
              </div>
              <p className="mt-4 text-base font-bold">
                Arrastra tu PDF aquí
              </p>
              <p className="mt-1 text-sm text-[var(--text-muted)]">
                o pulsa para seleccionarlo desde tu dispositivo
              </p>
              <p className="mt-3 text-xs text-[var(--text-muted)]">
                Solo archivos PDF · Máx. 12 MB
              </p>
              <input
                ref={inputRef}
                type="file"
                accept=".pdf,application/pdf"
                className="hidden"
                onChange={(e) => {
                  void handleIncomingFile(e.target.files?.[0] || null);
                  e.target.value = "";
                }}
              />
            </div>

            {hasSavedTheoryChunks && (
              <div className="flex justify-end">
                <button
                  type="button"
                  disabled={Boolean(busy)}
                  onClick={() => void handleGenerateFromSavedTheory()}
                  className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface2)] px-3.5 text-xs font-semibold hover:border-[var(--primary)] disabled:opacity-50"
                >
                  <Sparkles className="h-3.5 w-3.5 text-[var(--accent-cyan)]" />
                  <span>Generar preguntas desde mi teoría guardada</span>
                </button>
              </div>
            )}
          </div>
        )}

        {/* Archivo PDF activo */}
        {step !== "upload" && upload && (
          <div className="mt-4 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface2)] px-3.5 py-2.5">
              <div className="flex min-w-0 items-center gap-2.5">
                <FileText className="h-4 w-4 shrink-0 text-[var(--accent-cyan)]" />
                <span className="truncate text-sm font-semibold">{upload.name}</span>
                <span className="shrink-0 font-mono text-xs text-[var(--text-muted)] tabular-nums">
                  {formatBytes(upload.sizeBytes)} · {upload.pageCount} pág.
                </span>
              </div>
              <button
                type="button"
                onClick={resetFlow}
                className="text-xs font-semibold text-[var(--text-muted)] hover:text-[var(--text)]"
              >
                {busy ? "Cancelar y cambiar" : "Cambiar PDF"}
              </button>
            </div>
            {upload.sizeBytes > 5 * 1024 * 1024 && (
              <p className="text-xs text-[var(--accent-amber)]">
                Este PDF pesa más de 5 MB: en conexión móvil puede tardar un poco más en analizarse.
              </p>
            )}
            {upload.scannedOrSparse && (
              <p className="text-xs text-[var(--accent-amber)]">
                Este PDF parece escaneado o con poco texto seleccionable; se enviará completo a la IA para su lectura visual.
              </p>
            )}
          </div>
        )}

        {/* PASO 2: Elegir rol del PDF */}
        {step === "choose_role" && upload && (
          <div className="mt-5 grid grid-cols-1 gap-4 sm:grid-cols-2">
            <button
              type="button"
              disabled={Boolean(busy)}
              onClick={handleChooseTheory}
              className="group flex flex-col items-start rounded-2xl border-2 border-[var(--border)] bg-[var(--surface2)] p-5 text-left transition-colors hover:border-[var(--accent-cyan)] hover:bg-[var(--accent-cyan)]/5 disabled:opacity-50"
            >
              <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-[var(--accent-cyan)]/15 text-[var(--accent-cyan)]">
                <BookOpen className="h-5 w-5" />
              </div>
              <h3 className="mt-3.5 text-base font-bold">Es teoría / apuntes</h3>
              <p className="mt-1.5 text-xs leading-relaxed text-[var(--text-muted)]">
                Detecta los bloques y temas, guarda el texto y recorta sus
                gráficas, tablas o casos clínicos en tu biblioteca visual para
                reutilizarlos en exámenes.
              </p>
            </button>

            <button
              type="button"
              disabled={Boolean(busy)}
              onClick={() => void handleChooseOfficialExam()}
              className="group flex flex-col items-start rounded-2xl border-2 border-[var(--border)] bg-[var(--surface2)] p-5 text-left transition-colors hover:border-[var(--accent-violet)] hover:bg-[var(--accent-violet)]/5 disabled:opacity-50"
            >
              <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-[var(--accent-violet)]/15 text-[var(--accent-violet)]">
                <ClipboardCheck className="h-5 w-5" />
              </div>
              <h3 className="mt-3.5 text-base font-bold">
                Son preguntas tipo test
              </h3>
              <p className="mt-1.5 text-xs leading-relaxed text-[var(--text-muted)]">
                Extrae las preguntas oficiales, recorta sus imágenes propias,
                las vincula con figuras de tu teoría y añade gráficas con IA si
                quieres preguntas extra.
              </p>
            </button>
          </div>
        )}

        {/* PASO 3A: Teoría -> Bloques + Figuras */}
        {step === "theory" && upload && (
          <div className="mt-5 space-y-4">
            {!detectedTree ? (
              <div className="space-y-3">
                <label className="flex cursor-pointer items-center gap-2.5 rounded-xl border border-[var(--border)] bg-[var(--surface2)] px-3.5 py-2.5 text-xs sm:text-sm">
                  <input
                    type="checkbox"
                    checked={scanTheoryFigures}
                    onChange={(e) => setScanTheoryFigures(e.target.checked)}
                  />
                  <span>
                    Detectar y guardar también gráficas, tablas e imágenes del
                    PDF en mi biblioteca visual (primeras {Math.min(upload.pageCount, MAX_FIGURE_SCAN_PAGES)} pág.)
                  </span>
                </label>

                <div className="flex flex-wrap gap-3">
                  <button
                    type="button"
                    disabled={Boolean(busy)}
                    onClick={() => void handleDetectTheoryBlocks()}
                    className="inline-flex min-h-[46px] flex-1 items-center justify-center gap-2 rounded-xl bg-[var(--primary)] px-5 text-sm font-bold text-white hover:bg-[var(--primary-hover)] disabled:opacity-50 sm:flex-none"
                  >
                    <Layers className="h-4 w-4" />
                    <span>
                      {scanTheoryFigures
                        ? "Detectar bloques, figuras y guardar"
                        : "Detectar bloques y guardar teoría"}
                    </span>
                  </button>
                  <button
                    type="button"
                    disabled={Boolean(busy)}
                    onClick={() => void handleSaveTheoryOnly()}
                    className="inline-flex min-h-[46px] items-center justify-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface2)] px-4 text-sm font-semibold hover:border-[var(--accent-cyan)] disabled:opacity-50"
                  >
                    <span>
                      Guardar teoría{selectedTheoryCropCount > 0 ? ` y figuras (${selectedTheoryCropCount})` : ""} sin detectar bloques
                    </span>
                  </button>
                  {theoryCrops.length === 0 && (
                    <button
                      type="button"
                      disabled={Boolean(busy)}
                      onClick={() => void handleScanTheoryFiguresOnly()}
                      className="inline-flex min-h-[46px] items-center justify-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface2)] px-4 text-xs font-semibold hover:border-[var(--primary)] disabled:opacity-50"
                    >
                      <span>Solo detectar figuras</span>
                    </button>
                  )}
                </div>

                {theoryCrops.length > 0 && (
                  <FigureCropReviewGrid
                    crops={theoryCrops}
                    blocks={blocks}
                    heading="Figuras detectadas en teoría"
                    subtitle="Se guardarán en tu biblioteca para vincularlas automáticamente con exámenes futuros."
                    onChange={setTheoryCrops}
                  />
                )}
              </div>
            ) : (
              <div className="space-y-4">
                {detectedTree.length > 0 && (
                  <div className="space-y-3 rounded-2xl border border-[var(--border)] bg-[var(--surface2)] p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h3 className="text-sm font-bold">
                        Bloques y temas detectados ({detectedTree.filter((b) => b.keep).length})
                      </h3>
                      <span className="text-xs text-[var(--text-muted)]">
                        Desmarca o edita los que no quieras guardar.
                      </span>
                    </div>
                    <div className="max-h-[380px] space-y-2.5 overflow-y-auto pr-1">
                      {detectedTree.map((b, bi) => (
                        <div
                          key={bi}
                          className={`rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3 ${
                            b.keep ? "" : "opacity-50"
                          }`}
                        >
                          <div className="flex items-center gap-2">
                            <input
                              type="checkbox"
                              checked={b.keep}
                              onChange={(e) => {
                                const next = [...detectedTree];
                                next[bi] = { ...b, keep: e.target.checked };
                                setDetectedTree(next);
                              }}
                            />
                            <span
                              className="h-2.5 w-2.5 shrink-0 rounded-full"
                              style={{ backgroundColor: b.colorHex || "#38BDF8" }}
                            />
                            <input
                              type="text"
                              value={b.name}
                              onChange={(e) => {
                                const next = [...detectedTree];
                                next[bi] = { ...b, name: e.target.value };
                                setDetectedTree(next);
                              }}
                              className="min-h-[36px] flex-1 rounded-lg border border-[var(--border)] bg-[var(--surface2)] px-2.5 text-sm font-semibold"
                            />
                          </div>
                          <div className="mt-2 space-y-1.5 pl-6">
                            {b.topics.map((t, ti) => (
                              <div key={ti} className="flex items-center gap-2">
                                <input
                                  type="checkbox"
                                  checked={t.keep}
                                  onChange={(e) => {
                                    const next = [...detectedTree];
                                    const nextT = [...b.topics];
                                    nextT[ti] = { ...t, keep: e.target.checked };
                                    next[bi] = { ...b, topics: nextT };
                                    setDetectedTree(next);
                                  }}
                                />
                                <input
                                  type="text"
                                  value={t.name}
                                  onChange={(e) => {
                                    const next = [...detectedTree];
                                    const nextT = [...b.topics];
                                    nextT[ti] = { ...t, name: e.target.value };
                                    next[bi] = { ...b, topics: nextT };
                                    setDetectedTree(next);
                                  }}
                                  className="min-h-[32px] flex-1 rounded-lg border border-[var(--border)] bg-[var(--surface2)] px-2.5 text-xs"
                                />
                              </div>
                            ))}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {theoryCrops.length > 0 && (
                  <FigureCropReviewGrid
                    crops={theoryCrops}
                    blocks={blocks}
                    heading="Figuras detectadas en teoría"
                    subtitle="Desmarca portadas o iconos y edita el título para mejorar la vinculación con tus exámenes."
                    onChange={setTheoryCrops}
                  />
                )}

                <div className="flex flex-wrap justify-end gap-2 pt-1">
                  <button
                    type="button"
                    disabled={Boolean(busy)}
                    onClick={() => {
                      setDetectedTree(null);
                      revokeCropUrls(theoryCropsRef.current);
                      setTheoryCrops([]);
                    }}
                    className="min-h-[42px] rounded-xl border border-[var(--border)] bg-[var(--surface)] px-4 text-xs font-semibold"
                  >
                    Cancelar
                  </button>
                  <button
                    type="button"
                    disabled={Boolean(busy)}
                    onClick={() => void handleSaveDetectedAndTheory()}
                    className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl bg-[var(--accent-ok)] px-4 text-xs font-bold text-[#0b1120] hover:opacity-90 disabled:opacity-50"
                  >
                    <Check className="h-4 w-4" />
                    <span>
                      Guardar bloques, teoría
                      {selectedTheoryCropCount > 0
                        ? ` y ${selectedTheoryCropCount} figura(s)`
                        : ""}
                    </span>
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* PASO 3A-bis: Teoría guardada */}
        {step === "theory_done" && upload && (
          <div className="mt-5 space-y-4">
            <div className="flex items-start gap-2.5 rounded-xl border border-[var(--accent-ok)]/50 bg-[var(--accent-ok)]/10 p-4 text-sm text-[var(--accent-ok)]">
              <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0" />
              <div className="text-[var(--text)]">
                <p className="font-bold">¡Listo! Tu teoría ya forma parte de la asignatura.</p>
                <p className="mt-0.5 text-xs text-[var(--text-muted)]">
                  Puedes generar preguntas ahora (incluyendo gráficas/tablas y figuras guardadas) o subir un examen en PDF.
                </p>
              </div>
            </div>
            <div className="flex flex-wrap gap-2.5">
              <button
                type="button"
                disabled={Boolean(busy)}
                onClick={() => void handleGenerateFromCurrentTheory()}
                className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-[var(--primary)] px-4 text-xs font-bold text-white hover:bg-[var(--primary-hover)] disabled:opacity-50"
              >
                <Sparkles className="h-4 w-4" />
                <span>Generar preguntas desde esta teoría</span>
              </button>
              <button
                type="button"
                disabled={Boolean(busy)}
                onClick={resetFlow}
                className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface2)] px-4 text-xs font-semibold hover:border-[var(--primary)]"
              >
                <Upload className="h-4 w-4" />
                <span>Subir otro PDF</span>
              </button>
            </div>
          </div>
        )}

        {/* PASO 3B: Preguntas tipo test analizadas */}
        {(step === "official_choice" || step === "official_with_extra") && (
          <div className="mt-5 space-y-4">
            {upload?.styleSummary && (
              <div className="rounded-xl border border-[var(--accent-violet)]/40 bg-[var(--accent-violet)]/10 px-3.5 py-2.5 text-xs">
                <span className="font-bold text-[var(--accent-violet)]">
                  Estilo detectado:{" "}
                </span>
                <span className="text-[var(--text)]/90">{upload.styleSummary}</span>
              </div>
            )}

            {examCrops.length > 0 && (
              <FigureCropReviewGrid
                crops={examCrops}
                blocks={blocks}
                heading="Imágenes recortadas de este examen"
                subtitle="Las figuras marcadas se guardarán al confirmar tus preguntas y quedarán vinculadas."
                onChange={setExamCrops}
              />
            )}

            {step === "official_choice" && (
              <div className="rounded-2xl border border-[var(--primary)]/50 bg-[var(--primary)]/10 p-4">
                <p className="text-sm font-bold">
                  Hemos extraído {officialCandidates.length} pregunta
                  {officialCandidates.length === 1 ? "" : "s"} oficiales
                  divididas en {groupedCandidates.length} bloque
                  {groupedCandidates.length === 1 ? "" : "s"}.
                </p>
                <p className="mt-1 text-xs text-[var(--text-muted)]">
                  ¿Deseas añadir preguntas extra con IA para practicar (con gráficas/tablas nuevas y figuras de tu teoría) o guardar únicamente las oficiales?
                </p>
                <div className="mt-3.5 flex flex-wrap gap-2.5">
                  <button
                    type="button"
                    disabled={Boolean(busy)}
                    onClick={() => void handleAddExtraAiQuestions()}
                    className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-[var(--primary)] px-4 text-xs font-bold text-white hover:bg-[var(--primary-hover)] disabled:opacity-50"
                  >
                    <Sparkles className="h-4 w-4" />
                    <span>Añadir preguntas extra con IA</span>
                  </button>
                  <button
                    type="button"
                    disabled={Boolean(busy)}
                    onClick={() =>
                      void saveCandidatesList(
                        officialCandidates,
                        true,
                        resetFlow,
                        true
                      )
                    }
                    className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-[var(--accent-ok)] px-4 text-xs font-bold text-[#0b1120] hover:opacity-90 disabled:opacity-50"
                  >
                    <Check className="h-4 w-4" />
                    <span>Guardar solo oficiales ({selectedOfficialCount})</span>
                  </button>
                </div>
              </div>
            )}

            {step === "official_with_extra" && (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[var(--accent-ok)]/50 bg-[var(--accent-ok)]/10 p-4">
                <div className="text-xs sm:text-sm">
                  <strong className="text-[var(--accent-ok)]">
                    {selectedOfficialCount} oficiales + {selectedExtraCount} extra con IA
                  </strong>{" "}
                  <span className="text-[var(--text-muted)]">
                    listas para guardar en tu banco.
                  </span>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={Boolean(busy)}
                    onClick={() =>
                      void saveCandidatesList(
                        [...officialCandidates, ...extraCandidates],
                        false,
                        resetFlow,
                        true
                      )
                    }
                    className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3.5 text-xs font-bold hover:border-[var(--accent-ok)] disabled:opacity-50"
                  >
                    <span>Guardar en banco</span>
                  </button>
                  <button
                    type="button"
                    disabled={Boolean(busy)}
                    onClick={() =>
                      void saveCandidatesList(
                        [...officialCandidates, ...extraCandidates],
                        true,
                        resetFlow,
                        true
                      )
                    }
                    className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-[var(--accent-ok)] px-4 text-xs font-bold text-[#0b1120] hover:opacity-90 disabled:opacity-50"
                  >
                    <Check className="h-4 w-4" />
                    <span>Guardar e ir a Test</span>
                  </button>
                </div>
              </div>
            )}

            {truncatedNotice && (
              <div className="rounded-xl border border-[var(--accent-amber)]/60 bg-[var(--accent-amber)]/10 px-3.5 py-2.5 text-xs text-[var(--accent-amber)]">
                {truncatedNotice}
              </div>
            )}

            {officialWarnings.length > 0 && (
              <div className="rounded-xl border border-[var(--accent-amber)]/50 bg-[var(--accent-amber)]/10 px-3 py-2 text-xs text-[var(--accent-amber)]">
                {officialWarnings.slice(0, 3).join(" · ")}
              </div>
            )}

            <div className="space-y-4">
              {groupedCandidates.map(({ block, items }) => {
                const offCount = items.filter((q) => q.origin === "official").length;
                const extCount = items.length - offCount;
                return (
                  <div
                    key={block?.id || "__none__"}
                    className="rounded-2xl border border-[var(--border)] bg-[var(--surface2)] p-4"
                  >
                    <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span
                          className="h-3 w-3 rounded-full"
                          style={{ backgroundColor: block?.colorHex || "#F59E0B" }}
                        />
                        <h3 className="text-sm font-bold">
                          {block ? block.name : "Sin bloque asignado"}
                        </h3>
                      </div>
                      <span className="font-mono text-xs text-[var(--text-muted)] tabular-nums">
                        {offCount} oficial{offCount === 1 ? "" : "es"}
                        {extCount > 0 ? ` · ${extCount} extra IA` : ""}
                      </span>
                    </div>
                    <div className="space-y-2.5">
                      {items.map((it) => renderCandidateCard(it))}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Indicadores de carga, error y éxito */}
        {busy && (
          <div className="mt-4 flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-[var(--accent-cyan)]/40 bg-[var(--accent-cyan)]/10 px-4 py-3 text-xs font-semibold text-[var(--accent-cyan)] sm:text-sm">
            <div className="flex items-center gap-2.5">
              <Loader2 className="h-4 w-4 shrink-0 animate-spin" />
              <span>{busy}</span>
            </div>
            {activeAbortRef.current && (
              <button
                type="button"
                onClick={() => {
                  cancelActiveRequest();
                  setBusy(null);
                  setStatusMsg("Análisis cancelado.");
                }}
                className="rounded-lg border border-[var(--accent-cyan)]/40 bg-[var(--surface)] px-2.5 py-1 text-xs font-semibold text-[var(--text)] hover:border-[var(--accent-bad)] hover:text-[var(--accent-bad)]"
              >
                Cancelar
              </button>
            )}
          </div>
        )}

        {errorMsg && (
          <div
            role="alert"
            className="mt-4 flex flex-wrap items-start justify-between gap-3 rounded-xl border border-[var(--accent-bad)] bg-[var(--accent-bad)]/10 px-4 py-3 text-xs text-[var(--accent-bad)]"
          >
            <div className="flex min-w-0 flex-1 items-start gap-2">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span className="break-words">{errorMsg}</span>
            </div>
            {canRetry && lastRetryRef.current && !busy && (
              <button
                type="button"
                onClick={() => void lastRetryRef.current?.()}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-[var(--accent-bad)]/50 bg-[var(--surface)] px-2.5 py-1.5 text-xs font-bold text-[var(--text)] hover:border-[var(--primary)]"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                <span>Reintentar</span>
              </button>
            )}
          </div>
        )}

        {statusMsg && !errorMsg && (
          <div className="mt-4 rounded-xl border border-[var(--accent-ok)]/50 bg-[var(--accent-ok)]/10 px-4 py-3 text-xs text-[var(--accent-ok)]">
            {statusMsg}
          </div>
        )}
      </section>

      {/* Biblioteca de archivos registrados */}
      <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-bold">
            Archivos registrados ({sourceFiles.length})
          </h2>
          {hasSavedTheoryChunks && step === "upload" && (
            <button
              type="button"
              disabled={Boolean(busy)}
              onClick={() => void handleGenerateFromSavedTheory()}
              className="inline-flex min-h-[36px] items-center gap-1.5 rounded-xl bg-[var(--primary)]/15 px-3 text-xs font-bold text-[var(--primary)] hover:bg-[var(--primary)]/25 disabled:opacity-50 whitespace-nowrap"
            >
              <Sparkles className="h-3.5 w-3.5" />
              <span>Generar desde teoría</span>
            </button>
          )}
        </div>

        {sourceFiles.length === 0 ? (
          <p className="mt-2 text-sm text-[var(--text-muted)]">
            Todavía no hay archivos PDF registrados en {subject.name}.
          </p>
        ) : (
          <div className="mt-4 space-y-2.5">
            {sourceFiles.map((f) => {
              const covPct = f.chunkCount
                ? Math.round((f.coveredChunkCount / f.chunkCount) * 100)
                : 0;
              const figCount = figures.filter((fg) => fg.sourceFileId === f.id).length;
              return (
                <div
                  key={f.id}
                  className="rounded-xl border border-[var(--border)] bg-[var(--surface2)] p-3.5"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <FileText className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />
                        <span className="truncate text-sm font-bold">{f.name}</span>
                        <span
                          className={`rounded-md px-2 py-0.5 text-[11px] font-semibold ${
                            f.role === "official"
                              ? "bg-[var(--accent-violet)]/15 text-[var(--accent-violet)]"
                              : "bg-[var(--accent-cyan)]/15 text-[var(--accent-cyan)]"
                          }`}
                        >
                          {f.role === "official" ? "Preguntas tipo test" : "Teoría"}
                        </span>
                        {figCount > 0 && (
                          <span className="rounded-md bg-[var(--primary)]/15 px-2 py-0.5 text-[11px] font-semibold text-[var(--primary)]">
                            {figCount} figura{figCount === 1 ? "" : "s"}
                          </span>
                        )}
                      </div>
                      <p className="mt-1 text-xs text-[var(--text-muted)] tabular-nums">
                        {formatBytes(f.sizeBytes)}
                        {f.chunkCount > 0
                          ? ` · ${f.coveredChunkCount}/${f.chunkCount} fragmentos cubiertos (${covPct}%)`
                          : " · Solo metadatos (texto no disponible)"}
                      </p>
                      {f.styleSummary && (
                        <p className="mt-1 text-xs text-[var(--accent-violet)]">
                          Estilo: {f.styleSummary}
                        </p>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => void props.onDeleteSourceFile(f.id)}
                      className="inline-flex min-h-[34px] items-center rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 text-xs font-semibold text-[var(--accent-bad)] hover:border-[var(--accent-bad)]"
                      aria-label={`Eliminar ${f.name}`}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                  {f.chunkCount > 0 && (
                    <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface3)]">
                      <div
                        className="h-full bg-[var(--accent-ok)]"
                        style={{ width: `${covPct}%` }}
                      />
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Biblioteca visual de recortes de teoría y examen */}
      <TheoryFigureLibrary
        figures={figures}
        blocks={blocks}
        onUpdateFigure={props.onUpdateFigure}
        onDeleteFigure={props.onDeleteFigure}
      />

      {/* Modal de vista previa cuando se generan preguntas desde teoría */}
      {theoryCandidates && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-3 sm:p-5 backdrop-blur-[2px]"
          role="dialog"
          aria-modal="true"
        >
          <div className="flex max-h-[92dvh] w-full max-w-4xl flex-col rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-base font-bold">
                  Preguntas generadas desde teoría (
                  {theoryCandidates.filter((x) => x.selected).length}/
                  {theoryCandidates.length})
                </h2>
                <p className="text-xs text-[var(--text-muted)]">
                  Revisa las preguntas, gráficas y figuras vinculadas antes de guardar.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setTheoryCandidates(null)}
                className="flex h-9 w-9 items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--surface2)]"
                aria-label="Cerrar vista previa"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {theoryWarnings.length > 0 && (
              <div className="mt-3 rounded-xl border border-[var(--accent-amber)]/50 bg-[var(--accent-amber)]/10 px-3 py-2 text-xs text-[var(--accent-amber)]">
                {theoryWarnings.slice(0, 3).join(" · ")}
              </div>
            )}

            <div className="mt-4 flex-1 space-y-2.5 overflow-y-auto pr-1">
              {theoryCandidates.map((it) => renderCandidateCard(it))}
            </div>

            <div className="mt-4 flex flex-wrap justify-end gap-2 border-t border-[var(--border-subtle)] pt-3">
              <button
                type="button"
                onClick={() => setTheoryCandidates(null)}
                className="min-h-[42px] rounded-xl border border-[var(--border)] bg-[var(--surface2)] px-4 text-xs font-semibold"
              >
                Descartar
              </button>
              <button
                type="button"
                disabled={Boolean(busy)}
                onClick={() =>
                  void saveCandidatesList(theoryCandidates, false, () => {
                    setTheoryCandidates(null);
                    setTheoryWarnings([]);
                  })
                }
                className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface2)] px-4 text-xs font-bold hover:border-[var(--accent-ok)] disabled:opacity-50"
              >
                <Check className="h-4 w-4 text-[var(--accent-ok)]" />
                <span>Guardar en banco</span>
              </button>
              {props.onGoToQuiz && (
                <button
                  type="button"
                  disabled={Boolean(busy)}
                  onClick={() =>
                    void saveCandidatesList(theoryCandidates, true, () => {
                      setTheoryCandidates(null);
                      setTheoryWarnings([]);
                    })
                  }
                  className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl bg-[var(--accent-ok)] px-4 text-xs font-bold text-[#0b1120] hover:opacity-90 disabled:opacity-50"
                >
                  <Check className="h-4 w-4" />
                  <span>Guardar e ir a Test</span>
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
