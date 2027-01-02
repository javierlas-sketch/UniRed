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
  fetchAiQuotaApi,
  generateQuestionsApi,
  getLastAiQuota,
  getSubjectContentLanguage,
  isAbortedError,
  prepareAttachmentPayload,
  runParallelBatches,
  setSubjectContentLanguage,
  subscribeAiQuota,
  type AiAttachmentPayload,
  type AiQuotaSnapshot,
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
  findDuplicateSourceFile,
  formatBytes,
  jaccardSimilarity,
  makeId,
  normText,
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
import { useLanguage, type UiLanguage } from "../i18n";
import type {
  Block,
  BlockDoc,
  CandidateQuestion,
  ContentLanguage,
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
  existingBlockId?: string;
  topics: Array<{
    name: string;
    desc: string;
    keep: boolean;
    alreadyExists?: boolean;
  }>;
};

const LETTERS = ["A", "B", "C", "D", "E", "F"];
const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;
const MAX_PDF_TEXT_PAGES = 500;
const MAX_FIGURE_SCAN_PAGES = 32;

function revokeCropUrls(crops: ReviewableFigureCrop[]) {
  for (const c of crops) {
    if (c.previewUrl) URL.revokeObjectURL(c.previewUrl);
  }
}

function buildAvoidList(
  items: Array<{ concept?: string; prompt: string }>,
  maxItems: number,
  maxPromptLen = 110
): string {
  const seen = new Set<string>();
  const picked: string[] = [];
  for (let i = items.length - 1; i >= 0 && picked.length < maxItems; i--) {
    const item = items[i];
    const cleanPrompt = String(item.prompt || "").replace(/\s+/g, " ").trim();
    if (!cleanPrompt) continue;
    const key = normText(cleanPrompt).slice(0, 90);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const concept = String(item.concept || "").trim().slice(0, 48);
    picked.push(
      concept
        ? `- [${concept}] ${cleanPrompt.slice(0, maxPromptLen)}`
        : `- ${cleanPrompt.slice(0, maxPromptLen)}`
    );
  }
  return picked.reverse().join("\n");
}

function formatQuotaReset(sec: number, lang: UiLanguage = "es"): string {
  if (!Number.isFinite(sec) || sec <= 0) {
    return lang === "en" ? "shortly" : "en breve";
  }
  if (sec < 60) {
    return lang === "en" ? "in less than 1 min" : "en menos de 1 min";
  }
  const mins = Math.ceil(sec / 60);
  if (mins < 60) {
    return lang === "en" ? `in approx. ${mins} min` : `en aprox. ${mins} min`;
  }
  const hrs = Math.floor(mins / 60);
  const remMins = mins % 60;
  if (lang === "en") {
    return remMins > 0 ? `in approx. ${hrs}h ${remMins}m` : `in approx. ${hrs}h`;
  }
  return remMins > 0 ? `en aprox. ${hrs} h ${remMins} min` : `en aprox. ${hrs} h`;
}

export function SubjectsFilesTab(props: SubjectsFilesTabProps) {
  const { uid, subject, blocks, topics, questions, sourceFiles, figures } = props;
  const { lang, tr } = useLanguage();
  const inputRef = useRef<HTMLInputElement | null>(null);

  const [step, setStep] = useState<FlowStep>("upload");
  const [dragOver, setDragOver] = useState(false);
  const [upload, setUpload] = useState<PreparedUpload | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [contentLanguage, setContentLanguage] = useState<ContentLanguage>(() =>
    getSubjectContentLanguage(subject.id)
  );

  useEffect(() => {
    setContentLanguage(getSubjectContentLanguage(subject.id));
  }, [subject.id]);

  const handleChangeLanguage = (next: ContentLanguage) => {
    setContentLanguage(next);
    setSubjectContentLanguage(subject.id, next);
  };

  // Flujo Teoría
  const [scanTheoryFigures, setScanTheoryFigures] = useState(false);
  const [detectedTree, setDetectedTree] = useState<EditableDetectedBlock[] | null>(null);
  const [theoryCrops, setTheoryCrops] = useState<ReviewableFigureCrop[]>([]);
  const [theoryCandidates, setTheoryCandidates] = useState<CandidateQuestion[] | null>(null);
  const [theoryWarnings, setTheoryWarnings] = useState<string[]>([]);
  const [theoryChunkCursor, setTheoryChunkCursor] = useState(0);
  const [theoryChunkTotal, setTheoryChunkTotal] = useState(0);

  // Flujo Preguntas tipo test
  const [scanOfficialFigures, setScanOfficialFigures] = useState(false);
  const [examCrops, setExamCrops] = useState<ReviewableFigureCrop[]>([]);
  const [officialCandidates, setOfficialCandidates] = useState<CandidateQuestion[]>([]);
  const [extraCandidates, setExtraCandidates] = useState<CandidateQuestion[]>([]);
  const [officialWarnings, setOfficialWarnings] = useState<string[]>([]);
  const [truncatedNotice, setTruncatedNotice] = useState<string | null>(null);
  const [canContinueOfficial, setCanContinueOfficial] = useState(false);
  const [canRetry, setCanRetry] = useState(false);
  const [quota, setQuota] = useState<AiQuotaSnapshot | null>(() =>
    getLastAiQuota()
  );
  const warnedQuotaKeyRef = useRef<string | null>(null);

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

  useEffect(() => {
    const unsub = subscribeAiQuota((snap) => setQuota(snap));
    const ctrl = new AbortController();
    void fetchAiQuotaApi(ctrl.signal).catch(() => {
      // Silenciar si no hay conexión o sesión activa todavía
    });
    return () => {
      unsub();
      ctrl.abort();
    };
  }, [uid]);

  const quotaAlert = useMemo(() => {
    if (!quota) return null;
    const hourWarnThreshold = Math.max(5, Math.ceil(quota.hour.limit * 0.2));
    const dayWarnThreshold = Math.max(10, Math.ceil(quota.day.limit * 0.2));

    if (quota.day.remaining <= 0) {
      return {
        level: "error" as const,
        key: "day-0",
        text: tr(
          `Has alcanzado tu cupo diario de ${quota.day.limit} solicitudes de IA. Se restablece ${formatQuotaReset(quota.day.resetInSec, lang)}.`,
          `You have reached your daily quota of ${quota.day.limit} AI requests. Resets ${formatQuotaReset(quota.day.resetInSec, lang)}.`
        ),
      };
    }
    if (quota.hour.remaining <= 0) {
      return {
        level: "error" as const,
        key: "hour-0",
        text: tr(
          `Has alcanzado tu límite horario de ${quota.hour.limit} solicitudes de IA. Podrás continuar ${formatQuotaReset(quota.hour.resetInSec, lang)}.`,
          `You have reached your hourly limit of ${quota.hour.limit} AI requests. You can continue ${formatQuotaReset(quota.hour.resetInSec, lang)}.`
        ),
      };
    }
    if (quota.day.remaining <= dayWarnThreshold) {
      return {
        level: "warn" as const,
        key: `day-low`,
        text: tr(
          `Atención: te quedan ${quota.day.remaining} de ${quota.day.limit} solicitudes de IA hoy (se restablece ${formatQuotaReset(quota.day.resetInSec, lang)}).`,
          `Heads up: you have ${quota.day.remaining} of ${quota.day.limit} AI requests left today (resets ${formatQuotaReset(quota.day.resetInSec, lang)}).`
        ),
      };
    }
    if (quota.hour.remaining <= hourWarnThreshold) {
      return {
        level: "warn" as const,
        key: `hour-low`,
        text: tr(
          `Atención: te quedan ${quota.hour.remaining} de ${quota.hour.limit} solicitudes de IA esta hora (se restablece ${formatQuotaReset(quota.hour.resetInSec, lang)}).`,
          `Heads up: you have ${quota.hour.remaining} of ${quota.hour.limit} AI requests left this hour (resets ${formatQuotaReset(quota.hour.resetInSec, lang)}).`
        ),
      };
    }
    return null;
  }, [quota, lang, tr]);

  useEffect(() => {
    if (!quotaAlert) {
      warnedQuotaKeyRef.current = null;
      return;
    }
    if (warnedQuotaKeyRef.current === quotaAlert.key) return;
    warnedQuotaKeyRef.current = quotaAlert.key;
    props.onNotify(
      quotaAlert.text,
      quotaAlert.level === "error" ? "bad" : "warn"
    );
  }, [quotaAlert]);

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
    setTheoryChunkCursor(0);
    setTheoryChunkTotal(0);
    setOfficialCandidates([]);
    setExtraCandidates([]);
    setOfficialWarnings([]);
    setTruncatedNotice(null);
    setCanContinueOfficial(false);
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
        tr(
          `Solo se admiten archivos PDF («${file.name}» no es un PDF). Si tienes una presentación o documento, expórtalo a PDF antes de subirlo.`,
          `Only PDF files are supported ("${file.name}" is not a PDF). If you have slides or a document, export it to PDF before uploading.`
        )
      );
      return;
    }

    if (file.size > MAX_UPLOAD_BYTES) {
      setErrorMsg(
        tr(
          `El PDF «${file.name}» (${formatBytes(file.size)}) supera el límite de 20 MB. Divide el documento en partes más pequeñas.`,
          `The PDF "${file.name}" (${formatBytes(file.size)}) exceeds the 20 MB limit. Split the document into smaller parts.`
        )
      );
      return;
    }

    const dupFile = findDuplicateSourceFile(file.name, file.size, sourceFiles);
    if (dupFile) {
      const roleLabel =
        dupFile.file.role === "official"
          ? tr("Preguntas tipo test", "Multiple-choice exam")
          : tr("Teoría", "Theory");
      const msg =
        dupFile.reason === "same_copy_and_size"
          ? tr(
              `Este PDF parece una copia idéntica de «${dupFile.file.name}» (ya guardado como ${roleLabel}, mismo tamaño). No se permiten archivos duplicados; si quieres reemplazarlo, elimínalo primero en «Archivos registrados».`,
              `This PDF appears to be an identical copy of "${dupFile.file.name}" (already saved as ${roleLabel}, same size). Duplicate files are not allowed; to replace it, delete it first under "Registered files".`
            )
          : tr(
              `El archivo «${dupFile.file.name}» ya está subido en esta asignatura como ${roleLabel}. No se permiten archivos duplicados; si quieres subir una versión nueva, elimínalo primero en «Archivos registrados».`,
              `The file "${dupFile.file.name}" is already uploaded in this subject as ${roleLabel}. Duplicate files are not allowed; to upload a new version, delete it first under "Registered files".`
            );
      setErrorMsg(msg);
      props.onNotify(
        tr(
          "Archivo duplicado: ya está registrado en esta asignatura.",
          "Duplicate file: already registered in this subject."
        ),
        "warn"
      );
      return;
    }

    try {
      setBusy(
        tr(
          "Leyendo PDF y preparando texto por páginas…",
          "Reading PDF and preparing page text…"
        )
      );
      const [att, pdfData] = await Promise.all([
        prepareAttachmentPayload(file),
        extractPdfText(file, MAX_PDF_TEXT_PAGES, (p, total) => {
          setBusy(
            tr(
              `Extrayendo texto del PDF (pág. ${p}/${total})…`,
              `Extracting PDF text (page ${p}/${total})…`
            )
          );
        }).catch((err: unknown) => {
          const msg = err instanceof Error ? err.message : String(err || "");
          const name = err instanceof Error ? err.name : "";
          const lower = `${name} ${msg}`.toLowerCase();
          if (lower.includes("password") || lower.includes("encrypted")) {
            throw new Error(
              tr(
                `El PDF «${file.name}» está protegido con contraseña. Quítale la contraseña antes de subirlo.`,
                `The PDF "${file.name}" is password-protected. Remove the password before uploading.`
              )
            );
          }
          if (
            lower.includes("invalidpdf") ||
            lower.includes("invalid pdf") ||
            lower.includes("corrupt") ||
            lower.includes("format error")
          ) {
            throw new Error(
              tr(
                `El archivo «${file.name}» parece estar dañado o no es un PDF válido.`,
                `The file "${file.name}" appears corrupted or is not a valid PDF.`
              )
            );
          }
          return {
            pageCount: 1,
            fullText: "",
            pageTexts: [],
            scannedOrSparse: true,
          };
        }),
      ]);

      revokeCropUrls(theoryCropsRef.current);
      revokeCropUrls(examCropsRef.current);
      setTheoryCrops([]);
      setExamCrops([]);
      setDetectedTree(null);
      setTheoryCandidates(null);
      setTheoryChunkCursor(0);
      setTheoryChunkTotal(0);
      setOfficialCandidates([]);
      setExtraCandidates([]);
      setTruncatedNotice(null);
      setCanContinueOfficial(false);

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
    const dupExisting = findDuplicateSourceFile(
      current.name,
      current.sizeBytes,
      sourceFiles
    );
    if (dupExisting) {
      throw new Error(
        tr(
          `El archivo «${dupExisting.file.name}» ya está registrado en esta asignatura. Elimínalo primero en «Archivos registrados» si quieres sustituirlo.`,
          `The file "${dupExisting.file.name}" is already registered in this subject. Delete it first under "Registered files" if you want to replace it.`
        )
      );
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

  const getLatestOfficialStyle = (): string =>
    [...sourceFiles]
      .reverse()
      .find((f) => f.role === "official" && f.styleSummary)?.styleSummary || "";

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
        title: c.title.trim() || tr(`Figura pág. ${c.pageNumber}`, `Figure p. ${c.pageNumber}`),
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
    setBusy(
      tr(
        `Escaneando páginas del PDF en busca de gráficas e imágenes (0/${scanCount})…`,
        `Scanning PDF pages for charts and images (0/${scanCount})…`
      )
    );
    const previews = await renderPdfPagePreviews(current.file, {
      maxPages: MAX_FIGURE_SCAN_PAGES,
      maxDimension: 1024,
      quality: 0.72,
      onProgress: (done, total) => {
        setBusy(
          tr(
            `Preparando páginas para detectar figuras (${done}/${total})…`,
            `Preparing pages to detect figures (${done}/${total})…`
          )
        );
      },
    });
    if (signal.aborted) return [];
    if (previews.length === 0) return [];

    setBusy(
      tr(
        `Detectando figuras, tablas y casos clínicos en ${previews.length} página(s)…`,
        `Detecting figures, tables, and clinical cases on ${previews.length} page(s)…`
      )
    );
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
        contentLanguage,
      },
      signal
    );
    if (signal.aborted) return [];
    if (!res.figures || res.figures.length === 0) return [];

    setBusy(
      tr(
        `Recortando ${res.figures.length} figura(s) detectada(s) en alta calidad…`,
        `Cropping ${res.figures.length} detected figure(s) in high quality…`
      )
    );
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
      setBusy(
        tr(
          "Detectando bloques y temas de teoría…",
          "Detecting theory blocks and topics…"
        )
      );
      const useTextOnlyForStruct = !upload.scannedOrSparse && upload.text.length > 300;
      const structPromise = detectStructureApi(
        {
          subjectName: subject.name,
          text: upload.text,
          attachments: useTextOnlyForStruct ? [] : upload.attachments,
          contentLanguage,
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
          figWarning = tr(
            "No se pudieron detectar las imágenes en esta pasada, pero los bloques sí se analizaron.",
            "Images could not be detected in this pass, but blocks were analyzed."
          );
        }
      }

      setBusy(tr("Consolidando bloques y temas…", "Consolidating blocks and topics…"));
      const res = await structPromise;

      if ((!res.blocks || res.blocks.length === 0) && figCrops.length === 0) {
        setErrorMsg(
          tr(
            "No se detectaron bloques ni figuras claras en este PDF. Puedes guardarlo directamente como teoría.",
            "No clear blocks or figures were detected in this PDF. You can save it directly as theory."
          )
        );
        return;
      }

      const seenDetectedBlockKeys = new Set<string>();
      let dupBlockCount = 0;
      let dupTopicCount = 0;

      const annotated: EditableDetectedBlock[] = (res.blocks || [])
        .filter((b) => {
          const bk = normText(b.name);
          if (!bk || seenDetectedBlockKeys.has(bk)) {
            if (bk) dupBlockCount += 1;
            return false;
          }
          seenDetectedBlockKeys.add(bk);
          return true;
        })
        .map((b) => {
          const bNorm = normText(b.name);
          const matchedExisting = blocks.find(
            (ex) =>
              normText(ex.name) === bNorm ||
              (bNorm.length >= 8 && jaccardSimilarity(ex.name, b.name) >= 0.85)
          );
          if (matchedExisting) dupBlockCount += 1;
          const existingTopicNorms = new Set(
            topics
              .filter((t) =>
                matchedExisting ? t.blockId === matchedExisting.id : false
              )
              .map((t) => normText(t.name))
          );
          const seenTopicKeys = new Set<string>();
          const cleanTopics = (b.topics || [])
            .filter((t) => {
              const tk = normText(t.name);
              if (!tk || seenTopicKeys.has(tk)) return false;
              seenTopicKeys.add(tk);
              return true;
            })
            .map((t) => {
              const alreadyExists = existingTopicNorms.has(normText(t.name));
              if (alreadyExists) dupTopicCount += 1;
              return { ...t, keep: !alreadyExists, alreadyExists };
            });

          return {
            ...b,
            name: matchedExisting ? matchedExisting.name : b.name,
            existingBlockId: matchedExisting?.id,
            keep: !matchedExisting,
            topics: cleanTopics,
          };
        });

      lastRetryRef.current = null;
      setDetectedTree(annotated);
      revokeCropUrls(theoryCropsRef.current);
      setTheoryCrops(figCrops);

      const notes: string[] = [];
      if (res.cached) {
        notes.push(tr("Bloques recuperados desde caché.", "Blocks restored from cache."));
      }
      if (dupBlockCount > 0 || dupTopicCount > 0) {
        notes.push(
          tr(
            `Se detectaron elementos ya existentes (${dupBlockCount} bloque(s), ${dupTopicCount} tema(s)) y se han desmarcado para evitar duplicados.`,
            `Existing items detected (${dupBlockCount} block(s), ${dupTopicCount} topic(s)) and unchecked to avoid duplicates.`
          )
        );
      }
      if (figCrops.length > 0) {
        notes.push(
          tr(
            `${figCrops.length} figura(s) recortada(s) listas para revisar y guardar en tu biblioteca.`,
            `${figCrops.length} cropped figure(s) ready to review and save to your library.`
          )
        );
      } else if (scanTheoryFigures && !figWarning) {
        notes.push(
          tr(
            "No se detectaron gráficas ni imágenes académicas en las primeras páginas.",
            "No charts or academic images were detected on the first pages."
          )
        );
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
          tr(
            "No se detectaron gráficas, tablas ni imágenes académicas relevantes en este PDF.",
            "No relevant charts, tables, or academic images were detected in this PDF."
          )
        );
      } else {
        setStatusMsg(
          tr(
            `Se detectaron ${crops.length} figura(s). Desmarca las que no quieras guardar.`,
            `${crops.length} figure(s) detected. Uncheck any you don't want to save.`
          )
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
      setBusy(
        tr(
          "Guardando teoría y figuras seleccionadas…",
          "Saving theory and selected figures…"
        )
      );
      const saved = await persistSourceFileIfNeeded(upload, "theory");
      const savedMap = await persistKeptCrops(theoryCrops, saved, "theory");
      setUpload({ ...upload, savedFile: saved });
      revokeCropUrls(theoryCropsRef.current);
      setTheoryCrops([]);
      const msgParts: string[] = [];
      msgParts.push(
        saved.chunkCount > 0
          ? tr(
              `Teoría guardada (${saved.chunkCount} fragmento${
                saved.chunkCount === 1 ? "" : "s"
              } de texto)`,
              `Theory saved (${saved.chunkCount} text chunk${
                saved.chunkCount === 1 ? "" : "s"
              })`
            )
          : tr(
              `Archivo «${saved.name}» registrado`,
              `File "${saved.name}" registered`
            )
      );
      if (savedMap.size > 0) {
        msgParts.push(
          tr(
            `${savedMap.size} figura${savedMap.size === 1 ? "" : "s"} añadida${
              savedMap.size === 1 ? "" : "s"
            } a tu biblioteca visual`,
            `${savedMap.size} figure${savedMap.size === 1 ? "" : "s"} added to your visual library`
          )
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
      .filter(
        (b) =>
          b.name.trim() &&
          (b.keep ||
            (Boolean(b.existingBlockId) &&
              b.topics.some((t) => t.keep && !t.alreadyExists && t.name.trim())))
      )
      .map((b, idx) => ({
        data: {
          name: b.name.trim(),
          colorHex: b.colorHex || "#38BDF8",
          orderIndex:
            blocks.reduce((m, x) => Math.max(m, x.orderIndex), 0) + idx + 1,
        },
        topics: b.topics
          .filter((t) => t.keep && !t.alreadyExists && t.name.trim())
          .map((t) => ({ name: t.name.trim(), desc: t.desc.trim() })),
      }));

    try {
      setBusy(
        tr(
          "Guardando bloques, temas, teoría y figuras…",
          "Saving blocks, topics, theory, and figures…"
        )
      );
      const [treeRes, savedFile] = await Promise.all([
        keptBlocks.length > 0
          ? props.onApplyDetectedTree(keptBlocks)
          : Promise.resolve({ blocks, topics }),
        persistSourceFileIfNeeded(upload, "theory"),
      ]);
      const savedMap = await persistKeptCrops(
        (() => {
          if (keptBlocks.length === 0 || theoryCrops.length === 0) return theoryCrops;
          const prevBlockIds = new Set(blocks.map((b) => b.id));
          const createdBlocks = treeRes.blocks.filter((b) => !prevBlockIds.has(b.id));
          if (createdBlocks.length === 0) return theoryCrops;
          const byName = new Map(
            createdBlocks.map((b) => [normText(b.name), b.id])
          );
          return theoryCrops.map((crop) => {
            if (crop.blockId && treeRes.blocks.some((b) => b.id === crop.blockId)) {
              return crop;
            }
            const hay = normText(`${crop.title} ${crop.caption} ${crop.keywords.join(" ")}`);
            for (const [nameNorm, id] of byName.entries()) {
              if (nameNorm.length >= 4 && hay.includes(nameNorm)) {
                return { ...crop, blockId: id };
              }
            }
            // Si el PDF solo creó un bloque nuevo, asigna la figura a ese bloque automáticamente
            if (createdBlocks.length === 1) {
              return { ...crop, blockId: createdBlocks[0].id };
            }
            return crop;
          });
        })(),
        savedFile,
        "theory"
      );
      revokeCropUrls(theoryCropsRef.current);
      setTheoryCrops([]);
      setUpload({ ...upload, savedFile });
      setDetectedTree(null);
      setStatusMsg(
        tr(
          `Guardados ${keptBlocks.length} bloque(s) (${treeRes.topics.length} temas en total), teoría «${savedFile.name}»${
            savedMap.size > 0
              ? ` y ${savedMap.size} figura(s) en tu biblioteca visual`
              : ""
          }.`,
          `Saved ${keptBlocks.length} block(s) (${treeRes.topics.length} total topics), theory "${savedFile.name}"${
            savedMap.size > 0
              ? `, and ${savedMap.size} figure(s) to your visual library`
              : ""
          }.`
        )
      );
      props.onNotify(
        tr(
          "Bloques, teoría y biblioteca visual guardados.",
          "Blocks, theory, and visual library saved."
        ),
        "ok"
      );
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

  const handleGenerateFromCurrentTheory = async (fromNextTranche = false) => {
    if (!upload) return;
    setErrorMsg(null);
    setStatusMsg(null);
    setCanRetry(false);
    lastRetryRef.current = () => handleGenerateFromCurrentTheory(fromNextTranche);
    const controller = startRequest();
    try {
      const savedOfficialStyle = getLatestOfficialStyle();
      const avoidList = buildAvoidList(questions, 80, 110);
      const treeSchema = buildTreeSchemaText(blocks, topics);
      const figureCatalog = buildFigureCatalogText(figures);

      const allChunks =
        !upload.scannedOrSparse && upload.text.length > 300
          ? splitTextIntoChunks(upload.text, upload.name)
          : [];
      const TRANCHE_SIZE = 3;
      const startIdx = fromNextTranche ? theoryChunkCursor : 0;
      const trancheChunks =
        allChunks.length > 0
          ? allChunks.slice(startIdx, startIdx + TRANCHE_SIZE)
          : [];
      const textBatches =
        trancheChunks.length > 0
          ? trancheChunks.map((c) => c.content.slice(0, 14000))
          : !upload.scannedOrSparse && upload.text.length > 300
            ? splitTextForParallelGeneration(upload.text, 3)
            : [];
      const nextCursor =
        allChunks.length > 0
          ? Math.min(allChunks.length, startIdx + trancheChunks.length)
          : 0;

      let rawCombined: unknown[] = [];
      let partialFailures = 0;

      if (textBatches.length <= 1) {
        setBusy(
          allChunks.length > TRANCHE_SIZE
            ? tr(
                `Generando preguntas (tramo ${Math.min(startIdx + 1, allChunks.length)}–${nextCursor} de ${allChunks.length})…`,
                `Generating questions (batch ${Math.min(startIdx + 1, allChunks.length)}–${nextCursor} of ${allChunks.length})…`
              )
            : tr(
                "Generando preguntas desde tu teoría…",
                "Generating questions from your theory…"
              )
        );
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
            contentLanguage,
          },
          controller.signal
        );
        rawCombined = res.questions || [];
      } else {
        setBusy(
          tr(
            `Generando preguntas en paralelo (0/${textBatches.length} lotes)…`,
            `Generating questions in parallel (0/${textBatches.length} batches)…`
          )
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
                contentLanguage,
              },
              controller.signal
            ),
          (done, total) => {
            setBusy(
              tr(
                `Generando preguntas en paralelo (${done}/${total} lotes)…`,
                `Generating questions in parallel (${done}/${total} batches)…`
              )
            );
          }
        );
        if (batchOut.results.length === 0) {
          throw (
            batchOut.firstError ||
            new Error(
              tr(
                "No se pudieron completar los lotes de generación.",
                "Could not complete generation batches."
              )
            )
          );
        }
        partialFailures = batchOut.failedCount;
        rawCombined = batchOut.results.flatMap((r) => r.questions || []);
      }

      const { candidates, warnings } = validateAiQuestions(
        rawCombined,
        blocks,
        topics,
        [...questions, ...(fromNextTranche && theoryCandidates ? theoryCandidates : [])],
        "variant",
        "",
        "unclassified",
        buildFigureLookupList(),
        contentLanguage
      );

      if (candidates.length === 0) {
        setErrorMsg(
          tr(
            `No se obtuvieron preguntas válidas. ${warnings.join(" · ")}`,
            `No valid questions were produced. ${warnings.join(" · ")}`
          )
        );
        setCanRetry(true);
        return;
      }

      // Actualizar progreso real de fragmentos del PDF de teoría recién guardado
      if (upload.savedFile && trancheChunks.length > 0) {
        try {
          const savedChunks = await props.onLoadFileChunks(upload.savedFile.id);
          const trancheOrders = new Set(trancheChunks.map((c) => c.orderIndex));
          const usedSaved = savedChunks.filter((sc) =>
            trancheOrders.has(sc.orderIndex)
          );
          if (usedSaved.length > 0) {
            const coveredSet = new Set(
              savedChunks
                .filter((c) => (c.askedCount || 0) > 0)
                .map((c) => c.id)
            );
            usedSaved.forEach((u) => coveredSet.add(u.id));
            await props.onMarkChunksUsed(
              upload.savedFile.id,
              usedSaved,
              coveredSet.size
            );
          }
        } catch {
          // No bloquea la revisión de preguntas si falla el marcado secundario
        }
      }

      lastRetryRef.current = null;
      setTheoryChunkCursor(nextCursor);
      setTheoryChunkTotal(allChunks.length);
      setTheoryCandidates((prev) =>
        fromNextTranche && prev ? [...prev, ...candidates] : candidates
      );
      setTheoryWarnings(
        partialFailures > 0
          ? [
              ...warnings,
              tr(
                `Se omitieron ${partialFailures} lote(s) por fallo temporal; puedes generar más después.`,
                `${partialFailures} batch(es) were skipped due to a temporary error; you can generate more later.`
              ),
            ]
          : warnings
      );
      setStatusMsg(
        allChunks.length > TRANCHE_SIZE
          ? tr(
              `${candidates.length} pregunta(s) creadas del tramo ${startIdx + 1}–${nextCursor} de ${allChunks.length}.`,
              `${candidates.length} question(s) created from range ${startIdx + 1}–${nextCursor} of ${allChunks.length}.`
            )
          : tr(
              `${candidates.length} pregunta(s) creadas a partir de tu teoría${
                textBatches.length > 1 ? ` en ${textBatches.length} lotes paralelos` : ""
              }.`,
              `${candidates.length} question(s) created from your theory${
                textBatches.length > 1 ? ` in ${textBatches.length} parallel batches` : ""
              }.`
            )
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
      setBusy(tr("Cargando fragmentos de teoría…", "Loading theory chunks…"));
      const { chunksText, pickedChunks, usedByFile } =
        await loadTheoryChunksText(6);
      if (controller.signal.aborted) return;
      if (!chunksText) {
        throw new Error(
          tr(
            "Aún no hay apuntes de teoría con texto guardado. Sube un PDF de teoría primero.",
            "There are no saved theory notes with text yet. Upload a theory PDF first."
          )
        );
      }
      const savedOfficialStyle = getLatestOfficialStyle();
      const avoidList = buildAvoidList(questions, 80, 110);
      const treeSchema = buildTreeSchemaText(blocks, topics);
      const figureCatalog = buildFigureCatalogText(figures);

      const shouldParallelize =
        pickedChunks.length >= 2 && chunksText.length > 10000;
      let rawCombined: unknown[] = [];
      let batchTotal = 1;
      let partialFailures = 0;

      if (!shouldParallelize) {
        setBusy(
          tr(
            "Generando preguntas desde tus bloques y biblioteca visual…",
            "Generating questions from your blocks and visual library…"
          )
        );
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
            contentLanguage,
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

        setBusy(
          tr(
            `Generando preguntas en paralelo (0/${batchTotal} lotes)…`,
            `Generating questions in parallel (0/${batchTotal} batches)…`
          )
        );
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
                contentLanguage,
              },
              controller.signal
            ),
          (done, total) => {
            setBusy(
              tr(
                `Generando preguntas en paralelo (${done}/${total} lotes)…`,
                `Generating questions in parallel (${done}/${total} batches)…`
              )
            );
          }
        );

        if (batchOut.results.length === 0) {
          throw (
            batchOut.firstError ||
            new Error(
              tr(
                "No se pudieron completar los lotes de generación.",
                "Could not complete generation batches."
              )
            )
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
        buildFigureLookupList(),
        contentLanguage
      );

      if (candidates.length === 0) {
        setErrorMsg(
          tr(
            `No se obtuvieron preguntas válidas. ${warnings.join(" · ")}`,
            `No valid questions were produced. ${warnings.join(" · ")}`
          )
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
              tr(
                `Se omitieron ${partialFailures} lote(s) por fallo temporal.`,
                `${partialFailures} batch(es) were skipped due to a temporary error.`
              ),
            ]
          : warnings
      );
      setStatusMsg(
        batchTotal > 1
          ? tr(
              `${candidates.length} pregunta(s) listas en paralelo (${batchTotal} lotes).`,
              `${candidates.length} question(s) ready in parallel (${batchTotal} batches).`
            )
          : tr(
              `${candidates.length} pregunta(s) listas desde tus bloques de teoría.`,
              `${candidates.length} question(s) ready from your theory blocks.`
            )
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

  const handleChooseOfficialExam = async (isContinuation = false) => {
    if (!upload) return;
    setErrorMsg(null);
    setStatusMsg(null);
    setCanRetry(false);
    if (!isContinuation) {
      setTruncatedNotice(null);
      setCanContinueOfficial(false);
      setOfficialCandidates([]);
      setExtraCandidates([]);
      setOfficialWarnings([]);
      revokeCropUrls(examCropsRef.current);
      setExamCrops([]);
    }
    lastRetryRef.current = () => handleChooseOfficialExam(isContinuation);
    const controller = startRequest();

    try {
      const treeSchema = buildTreeSchemaText(blocks, topics);
      let detectedExamCrops: ReviewableFigureCrop[] = isContinuation
        ? examCropsRef.current
        : [];
      let figWarning = "";

      if (scanOfficialFigures && !isContinuation) {
        try {
          detectedExamCrops = await detectAndCropPdfFigures(
            upload,
            "official",
            controller.signal,
            treeSchema
          );
        } catch (err) {
          if (isAbortedError(err)) throw err;
          figWarning = tr(
            "No se pudieron recortar las imágenes del examen en esta pasada; se ha continuado analizando las preguntas.",
            "Exam images could not be cropped in this pass; continued analyzing questions."
          );
        }
        if (controller.signal.aborted) return;
        setExamCrops(detectedExamCrops);
      }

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
        isContinuation
          ? tr(
              `Extrayendo siguientes preguntas del examen (llevas ${officialCandidates.length})…`,
              `Extracting next exam questions (${officialCandidates.length} so far)…`
            )
          : scanOfficialFigures
            ? tr(
                "Analizando preguntas, vinculando imágenes de examen/teoría y clasificando por bloques…",
                "Analyzing questions, linking exam/theory images, and classifying by block…"
              )
            : tr(
                "Extrayendo preguntas tipo test y clasificando por bloques…",
                "Extracting multiple-choice questions and classifying by block…"
              )
      );
      const avoidList = buildAvoidList(questions, 80, 110);
      const excludePrompts = isContinuation
        ? Array.from(
            new Set(
              officialCandidates
                .map((q) => q.prompt.replace(/\s+/g, " ").trim().slice(0, 160))
                .filter(Boolean)
            )
          ).slice(-250)
        : undefined;

      const extractRes = await generateQuestionsApi(
        {
          subjectName: subject.name,
          role: "official",
          mode: "official",
          officialPct: 100,
          types: ["single", "tf", "multi"],
          difficulty: "exam",
          includeStyleSummary: !isContinuation,
          treeSchema,
          chunksText: upload.text,
          avoidList,
          excludePrompts,
          figureCatalog: theoryFigureCatalog,
          examFiguresCatalog,
          attachments: upload.attachments,
          contentLanguage,
        },
        controller.signal
      );

      const extractedStyle =
        String(extractRes.styleSummary || "").trim() || upload.styleSummary;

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

      const existingForDup = isContinuation
        ? [...questions, ...officialCandidates]
        : questions;

      const { candidates, warnings } = validateAiQuestions(
        extractRes.questions,
        blocks,
        topics,
        existingForDup,
        "official",
        "",
        "unclassified",
        lookup,
        contentLanguage
      );

      if (candidates.length === 0) {
        if (isContinuation) {
          setCanContinueOfficial(false);
          setTruncatedNotice(null);
          setStatusMsg(
            tr(
              "No se encontraron más preguntas nuevas en el PDF.",
              "No more new questions were found in the PDF."
            )
          );
          lastRetryRef.current = null;
          return;
        }
        setErrorMsg(
          tr(
            `No se encontraron preguntas tipo test claras en este PDF. ${warnings.join(" · ")}`,
            `No clear multiple-choice questions were found in this PDF. ${warnings.join(" · ")}`
          )
        );
        setCanRetry(true);
        return;
      }

      // Evita registrar archivos vacíos (0 preguntas) si la extracción falla
      const savedFile = await persistSourceFileIfNeeded(
        upload,
        "official",
        extractedStyle
      );

      setUpload({
        ...upload,
        savedFile,
        styleSummary: extractedStyle,
      });

      const nextOfficial = isContinuation
        ? [...officialCandidates, ...candidates]
        : candidates;

      if (extractRes.mayBeTruncated) {
        setCanContinueOfficial(true);
        setTruncatedNotice(
          tr(
            `Este examen es largo (llevas ${nextOfficial.length} preguntas extraídas). Pulsa «Extraer siguientes 25 preguntas» para continuar sin repetirlas.`,
            `This exam is long (${nextOfficial.length} questions extracted so far). Click "Extract next 25 questions" to continue without duplicates.`
          )
        );
      } else {
        setCanContinueOfficial(false);
        setTruncatedNotice(null);
      }

      lastRetryRef.current = null;
      setOfficialCandidates(nextOfficial);
      setOfficialWarnings((prev) =>
        isContinuation
          ? [...prev, ...warnings]
          : figWarning
            ? [figWarning, ...warnings]
            : warnings
      );
      if (isContinuation) {
        setStatusMsg(
          tr(
            `Se han añadido ${candidates.length} pregunta(s) oficial(es) más (total: ${nextOfficial.length}).`,
            `Added ${candidates.length} more official question(s) (total: ${nextOfficial.length}).`
          )
        );
      } else {
        setStep("official_choice");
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

  const handleAddExtraAiQuestions = async () => {
    if (!upload) return;
    setErrorMsg(null);
    setStatusMsg(null);
    setCanRetry(false);
    lastRetryRef.current = () => handleAddExtraAiQuestions();
    const controller = startRequest();
    try {
      setBusy(
        tr(
          "Generando preguntas extra con IA (con gráficas/tablas y figuras de teoría)…",
          "Generating extra AI questions (with charts/tables and theory figures)…"
        )
      );
      const { chunksText: theoryText } = await loadTheoryChunksText(5);
      if (controller.signal.aborted) return;
      const combinedContext = [
        theoryText ? `BLOQUES DE TEORÍA GUARDADOS:\n${theoryText}` : "",
        upload.text ? `PREGUNTAS OFICIALES DE REFERENCIA:\n${upload.text}` : "",
      ]
        .filter(Boolean)
        .join("\n\n");

      const avoidList = buildAvoidList(
        [...questions, ...officialCandidates],
        100,
        110
      );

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
          // Evita reenviar el PDF binario completo cuando ya disponemos del texto extraído
          attachments:
            !upload.scannedOrSparse && upload.text.length > 300
              ? []
              : upload.attachments,
          contentLanguage,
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
        buildFigureLookupList(),
        contentLanguage
      );

      if (candidates.length === 0) {
        setErrorMsg(
          tr(
            `No se pudieron generar preguntas extra válidas. ${warnings.join(" · ")}`,
            `Could not generate valid extra questions. ${warnings.join(" · ")}`
          )
        );
        setCanRetry(true);
        return;
      }

      lastRetryRef.current = null;
      setExtraCandidates(candidates);
      setOfficialWarnings((prev) => [...prev, ...warnings]);
      setStep("official_with_extra");
      setStatusMsg(
        tr(
          `Añadidas ${candidates.length} pregunta(s) extra con IA para practicar junto a las oficiales.`,
          `Added ${candidates.length} extra AI question(s) to practice alongside the official ones.`
        )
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
      props.onNotify(
        tr(
          "Marca al menos una pregunta para guardar.",
          "Select at least one question to save."
        ),
        "warn"
      );
      return;
    }
    setErrorMsg(null);
    try {
      setBusy(
        tr(
          "Guardando preguntas y figuras vinculadas…",
          "Saving questions and linked figures…"
        )
      );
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
          tr(
            `${docs.length} pregunta(s) guardadas en tu banco${
              tempToSaved.size > 0
                ? ` junto a ${tempToSaved.size} imagen(es) recortada(s)`
                : ""
            }. Ya puedes empezar a hacer test.`,
            `${docs.length} question(s) saved to your bank${
              tempToSaved.size > 0
                ? ` along with ${tempToSaved.size} cropped image(s)`
                : ""
            }. You can start practicing now.`
          )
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
    const examTag = tr("Examen", "Exam");
    const theoryTag = tr("Teoría", "Theory");
    const examOpts = examCrops
      .filter((c) => c.keep)
      .map((c) => ({
        id: c.tempId,
        label: `[${examTag} p.${c.pageNumber}] ${c.title}`,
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
      label: `[${f.role === "theory" ? theoryTag : examTag} p.${f.pageNumber}] ${f.title}`,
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
  }, [examCrops, figures, upload?.name, tr]);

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
              {isExtra ? tr("Extra IA", "AI Extra") : tr("Oficial", "Official")}
            </span>
            <span className="text-[var(--text-muted)]">
              {it.type === "tf"
                ? tr("V/F", "T/F")
                : it.type === "multi"
                  ? tr("Múltiple", "Multiple")
                  : tr("Única", "Single")}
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
              <option value="">{tr("Sin bloque", "No block")}</option>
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
              <option value="unclassified">{tr("Sin tema", "No topic")}</option>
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
            {isExtra
              ? tr("Pregunta muy similar", "Very similar question")
              : tr("Duplicado exacto", "Exact duplicate")}
            : {it.duplicateReason}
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
              {tr("Apoyo visual:", "Visual aid:")}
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
              <option value="">
                {tr("Sin imagen ni gráfica", "No image or chart")}
              </option>
              {currentFigId === "__generated__" && (
                <option value="__generated__">
                  {tr("Gráfica / tabla generada por IA", "AI-generated chart / table")}
                </option>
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
          {it.options.map((opt, oi) => {
            const isCorrect = it.correctIndices.includes(oi);
            return (
              <div key={oi} className="flex items-center gap-1.5 text-xs">
                <button
                  type="button"
                  aria-pressed={isCorrect}
                  title={
                    isCorrect
                      ? tr(
                          "Marcada como correcta (pulsa para cambiar)",
                          "Marked as correct (click to change)"
                        )
                      : tr(
                          "Pulsa para marcar como respuesta correcta",
                          "Click to mark as correct answer"
                        )
                  }
                  onClick={() =>
                    updateCandidate(it.tempId, (q) => {
                      if (q.type === "multi") {
                        const set = new Set(q.correctIndices);
                        if (set.has(oi)) {
                          if (set.size > 1) set.delete(oi);
                        } else {
                          set.add(oi);
                        }
                        return {
                          ...q,
                          correctIndices: Array.from(set).sort((a, b) => a - b),
                        };
                      }
                      return { ...q, correctIndices: [oi] };
                    })
                  }
                  className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border font-mono text-xs font-bold transition-colors ${
                    isCorrect
                      ? "border-[var(--accent-ok)] bg-[var(--accent-ok)] text-[#0b1120]"
                      : "border-[var(--border)] bg-[var(--surface2)] text-[var(--text-muted)] hover:border-[var(--accent-ok)] hover:text-[var(--text)]"
                  }`}
                >
                  {it.type === "tf"
                    ? /^true$/i.test(String(it.options[0] || "").trim())
                      ? oi === 0
                        ? "T"
                        : "F"
                      : oi === 0
                        ? "V"
                        : "F"
                    : LETTERS[oi]}
                </button>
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
                    isCorrect
                      ? "border-[var(--accent-ok)] bg-[var(--accent-ok)]/10"
                      : "border-[var(--border)] bg-[var(--surface2)]"
                  }`}
                />
              </div>
            );
          })}
        </div>

        <details className="mt-2.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface2)]/60 px-2.5 py-1.5 text-xs">
          <summary className="cursor-pointer font-semibold text-[var(--text-muted)] hover:text-[var(--text)]">
            {tr("Explicación y cita fuente", "Explanation and source quote")}
            {it.sourceSection ? ` · ${it.sourceSection}` : ""}
          </summary>
          <div className="mt-2 space-y-2 pb-1">
            <textarea
              rows={2}
              placeholder={tr(
                "Explicación de la respuesta correcta…",
                "Explanation of the correct answer…"
              )}
              value={it.explanation}
              onChange={(e) =>
                updateCandidate(it.tempId, (q) => ({
                  ...q,
                  explanation: e.target.value,
                }))
              }
              className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] p-2 text-xs"
            />
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <input
                type="text"
                placeholder={tr(
                  "Artículo, apartado o página",
                  "Article, section, or page"
                )}
                value={it.sourceSection || ""}
                onChange={(e) =>
                  updateCandidate(it.tempId, (q) => ({
                    ...q,
                    sourceSection: e.target.value,
                  }))
                }
                className="min-h-[32px] rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 text-xs"
              />
              <input
                type="text"
                placeholder={tr(
                  "Cita literal breve (opcional)",
                  "Brief verbatim quote (optional)"
                )}
                value={it.sourceQuote || ""}
                onChange={(e) =>
                  updateCandidate(it.tempId, (q) => ({
                    ...q,
                    sourceQuote: e.target.value,
                  }))
                }
                className="min-h-[32px] rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 text-xs"
              />
            </div>
          </div>
        </details>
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
                aria-label={tr("Volver a subir PDF", "Back to PDF upload")}
              >
                <ArrowLeft className="h-4 w-4" />
              </button>
            )}
            <div>
              <h2 className="text-base font-bold sm:text-lg">
                {step === "upload"
                  ? tr("Subir archivos PDF", "Upload PDF files")
                  : step === "choose_role"
                    ? tr("¿Qué contiene este PDF?", "What does this PDF contain?")
                    : step === "theory"
                      ? tr("PDF de teoría", "Theory PDF")
                      : step === "theory_done"
                        ? tr("Teoría guardada", "Theory saved")
                        : step === "official_choice"
                          ? tr("Preguntas tipo test analizadas", "Multiple-choice questions analyzed")
                          : tr("Oficiales + preguntas extra con IA", "Official + extra AI questions")}
              </h2>
              {step === "upload" && (
                <p className="mt-0.5 text-xs text-[var(--text-muted)]">
                  {tr(
                    "Arrastra o elige un archivo PDF. Extraemos automáticamente su texto y sus gráficas, tablas o casos clínicos.",
                    "Drag or choose a PDF file. We automatically extract its text along with charts, tables, or clinical cases."
                  )}
                </p>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1.5">
              <span className="text-[11px] font-semibold text-[var(--text-muted)] whitespace-nowrap">
                {tr("Idioma PDF", "PDF language")}
              </span>
              <div
                role="group"
                aria-label={tr(
                  "Idioma del PDF y de las preguntas generadas",
                  "PDF content and question generation language"
                )}
                title={tr(
                  "Idioma en el que se analiza este PDF y se generan sus preguntas (independiente del idioma de la web).",
                  "Language used to analyze this PDF and generate its questions (independent from the interface language)."
                )}
                className="inline-flex items-center rounded-xl border border-[var(--border)] bg-[var(--surface2)] p-0.5 text-xs"
              >
                {(
                  [
                    { id: "es", label: "Español" },
                    { id: "en", label: "English" },
                  ] as const
                ).map((cl) => {
                  const active = contentLanguage === cl.id;
                  return (
                    <button
                      key={cl.id}
                      type="button"
                      disabled={Boolean(busy)}
                      onClick={() => handleChangeLanguage(cl.id)}
                      aria-pressed={active}
                      className={`min-h-[32px] rounded-[10px] px-2.5 font-semibold transition-colors whitespace-nowrap disabled:opacity-60 ${
                        active
                          ? "bg-[var(--surface)] text-[var(--text)] shadow-xs"
                          : "text-[var(--text-muted)] hover:text-[var(--text)]"
                      }`}
                    >
                      {cl.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {questions.length > 0 && props.onGoToQuiz && (
              <button
                type="button"
                onClick={props.onGoToQuiz}
                className="inline-flex min-h-[36px] items-center gap-1.5 rounded-xl bg-[var(--accent-ok)] px-3.5 text-xs font-bold text-white hover:opacity-90 whitespace-nowrap"
              >
                <span>{tr(`Hacer test (${questions.length})`, `Take quiz (${questions.length})`)}</span>
              </button>
            )}
          </div>
        </div>

        {/* Cupo de IA por hora y por día */}
        {quota && (
          <div className="mt-3 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface2)]/70 px-3 py-2 text-[11px] text-[var(--text-muted)] tabular-nums">
              <span>
                {tr("Cupo de IA:", "AI quota:")}{" "}
                <strong className="text-[var(--text)]">
                  {quota.hour.remaining}/{quota.hour.limit}
                </strong>{" "}
                {tr("disponibles esta hora ·", "left this hour ·")}{" "}
                <strong className="text-[var(--text)]">
                  {quota.day.remaining}/{quota.day.limit}
                </strong>{" "}
                {tr("hoy", "today")}
              </span>
              <span>
                {tr(
                  `Reinicio diario ${formatQuotaReset(quota.day.resetInSec, lang)}`,
                  `Daily reset ${formatQuotaReset(quota.day.resetInSec, lang)}`
                )}
              </span>
            </div>
            {quotaAlert && (
              <div
                role={quotaAlert.level === "error" ? "alert" : "status"}
                className={`flex items-start gap-2 rounded-xl border px-3.5 py-2.5 text-xs ${
                  quotaAlert.level === "error"
                    ? "border-[var(--accent-bad)] bg-[var(--accent-bad)]/10 text-[var(--accent-bad)]"
                    : "border-[var(--accent-amber)]/60 bg-[var(--accent-amber)]/10 text-[var(--accent-amber)]"
                }`}
              >
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{quotaAlert.text}</span>
              </div>
            )}
          </div>
        )}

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
                {tr("Arrastra tu PDF aquí", "Drag your PDF here")}
              </p>
              <p className="mt-1 text-sm text-[var(--text-muted)]">
                {tr(
                  "o pulsa para seleccionarlo desde tu dispositivo",
                  "or click to choose it from your device"
                )}
              </p>
              <p className="mt-3 text-xs text-[var(--text-muted)]">
                {tr(
                  `Solo archivos PDF · Máx. 20 MB · Hasta ${MAX_PDF_TEXT_PAGES} páginas de texto`,
                  `PDF files only · Max. 20 MB · Up to ${MAX_PDF_TEXT_PAGES} text pages`
                )}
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
                  <span>
                    {tr(
                      "Generar preguntas desde mi teoría guardada",
                      "Generate questions from my saved theory"
                    )}
                  </span>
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
                  {formatBytes(upload.sizeBytes)} · {upload.pageCount}{" "}
                  {tr("pág.", "p.")}
                </span>
              </div>
              <button
                type="button"
                onClick={resetFlow}
                className="text-xs font-semibold text-[var(--text-muted)] hover:text-[var(--text)]"
              >
                {busy
                  ? tr("Cancelar y cambiar", "Cancel and change")
                  : tr("Cambiar PDF", "Change PDF")}
              </button>
            </div>
            {upload.sizeBytes > 5 * 1024 * 1024 && (
              <p className="text-xs text-[var(--accent-amber)]">
                {tr(
                  "Este PDF pesa más de 5 MB: en conexión móvil puede tardar un poco más en analizarse.",
                  "This PDF is larger than 5 MB: analysis may take a bit longer on a mobile connection."
                )}
              </p>
            )}
            {upload.pageCount > MAX_PDF_TEXT_PAGES && (
              <p className="text-xs text-[var(--accent-amber)]">
                {tr(
                  `Este PDF tiene ${upload.pageCount} páginas; se han leído las primeras ${MAX_PDF_TEXT_PAGES} para mantener fluidez. Si necesitas trabajar con las páginas restantes, divide el PDF.`,
                  `This PDF has ${upload.pageCount} pages; only the first ${MAX_PDF_TEXT_PAGES} were read to keep performance smooth. Split the PDF if you need the remaining pages.`
                )}
              </p>
            )}
            {upload.scannedOrSparse && (
              <p className="text-xs text-[var(--accent-amber)]">
                {tr(
                  "Este PDF parece escaneado o con poco texto seleccionable; se enviará completo a la IA para su lectura visual.",
                  "This PDF appears scanned or has little selectable text; the full file will be sent for visual reading."
                )}
              </p>
            )}
          </div>
        )}

        {/* PASO 2: Elegir rol del PDF */}
        {step === "choose_role" && upload && (
          <div className="mt-5 space-y-4">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <button
                type="button"
                disabled={Boolean(busy)}
                onClick={handleChooseTheory}
                className="group flex flex-col items-start rounded-2xl border-2 border-[var(--border)] bg-[var(--surface2)] p-5 text-left transition-colors hover:border-[var(--accent-cyan)] hover:bg-[var(--accent-cyan)]/5 disabled:opacity-50"
              >
                <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-[var(--accent-cyan)]/15 text-[var(--accent-cyan)]">
                  <BookOpen className="h-5 w-5" />
                </div>
                <h3 className="mt-3.5 text-base font-bold">
                  {tr("Es teoría / apuntes", "It's theory / notes")}
                </h3>
                <p className="mt-1.5 text-xs leading-relaxed text-[var(--text-muted)]">
                  {tr(
                    "Detecta los bloques y temas, guarda el texto y (si lo activas) recorta sus gráficas, tablas o casos clínicos para tu biblioteca visual.",
                    "Detects blocks and topics, saves the text, and (if enabled) crops charts, tables, or clinical cases for your visual library."
                  )}
                </p>
              </button>

              <button
                type="button"
                disabled={Boolean(busy)}
                onClick={() => void handleChooseOfficialExam(false)}
                className="group flex flex-col items-start rounded-2xl border-2 border-[var(--border)] bg-[var(--surface2)] p-5 text-left transition-colors hover:border-[var(--accent-violet)] hover:bg-[var(--accent-violet)]/5 disabled:opacity-50"
              >
                <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-[var(--accent-violet)]/15 text-[var(--accent-violet)]">
                  <ClipboardCheck className="h-5 w-5" />
                </div>
                <h3 className="mt-3.5 text-base font-bold">
                  {tr("Son preguntas tipo test", "It's a multiple-choice exam")}
                </h3>
                <p className="mt-1.5 text-xs leading-relaxed text-[var(--text-muted)]">
                  {tr(
                    "Extrae las preguntas oficiales, permite corregir su clave antes de guardar y vincula imágenes si activas el escaneo opcional.",
                    "Extracts official questions, lets you fix the answer key before saving, and links images if you enable optional scanning."
                  )}
                </p>
              </button>
            </div>

            <label className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-[var(--border)] bg-[var(--surface2)] px-3.5 py-2.5 text-xs sm:items-center">
              <input
                type="checkbox"
                className="mt-0.5 sm:mt-0"
                checked={scanOfficialFigures}
                onChange={(e) => setScanOfficialFigures(e.target.checked)}
              />
              <span className="leading-relaxed">
                <strong>{tr("Opcional (exámenes):", "Optional (exams):")}</strong>{" "}
                {tr(
                  "escanear y recortar gráficas, tablas o imágenes del PDF tipo test. Déjala desmarcada en PDFs de solo texto (leyes, Derecho, apuntes) para ir mucho más rápido.",
                  "scan and crop charts, tables, or images from the exam PDF. Leave unchecked for text-only PDFs (law, essays, notes) for much faster processing."
                )}
              </span>
            </label>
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
                    {tr(
                      `Detectar y guardar también gráficas, tablas e imágenes del PDF en mi biblioteca visual (primeras ${Math.min(upload.pageCount, MAX_FIGURE_SCAN_PAGES)} pág.)`,
                      `Also detect and save charts, tables, and images from this PDF to my visual library (first ${Math.min(upload.pageCount, MAX_FIGURE_SCAN_PAGES)} pages)`
                    )}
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
                        ? tr(
                            "Detectar bloques, figuras y guardar",
                            "Detect blocks, figures, and save"
                          )
                        : tr(
                            "Detectar bloques y guardar teoría",
                            "Detect blocks and save theory"
                          )}
                    </span>
                  </button>
                  <button
                    type="button"
                    disabled={Boolean(busy)}
                    onClick={() => void handleSaveTheoryOnly()}
                    className="inline-flex min-h-[46px] items-center justify-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface2)] px-4 text-sm font-semibold hover:border-[var(--accent-cyan)] disabled:opacity-50"
                  >
                    <span>
                      {tr(
                        `Guardar teoría${selectedTheoryCropCount > 0 ? ` y figuras (${selectedTheoryCropCount})` : ""} sin detectar bloques`,
                        `Save theory${selectedTheoryCropCount > 0 ? ` and figures (${selectedTheoryCropCount})` : ""} without detecting blocks`
                      )}
                    </span>
                  </button>
                  {theoryCrops.length === 0 && (
                    <button
                      type="button"
                      disabled={Boolean(busy)}
                      onClick={() => void handleScanTheoryFiguresOnly()}
                      className="inline-flex min-h-[46px] items-center justify-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface2)] px-4 text-xs font-semibold hover:border-[var(--primary)] disabled:opacity-50"
                    >
                      <span>{tr("Solo detectar figuras", "Detect figures only")}</span>
                    </button>
                  )}
                </div>

                {theoryCrops.length > 0 && (
                  <FigureCropReviewGrid
                    crops={theoryCrops}
                    blocks={blocks}
                    heading={tr("Figuras detectadas en teoría", "Figures detected in theory")}
                    subtitle={tr(
                      "Se guardarán en tu biblioteca para vincularlas automáticamente con exámenes futuros.",
                      "They will be saved to your library to link automatically with future exams."
                    )}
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
                        {tr(
                          `Bloques y temas detectados (${detectedTree.filter((b) => b.keep).length})`,
                          `Detected blocks and topics (${detectedTree.filter((b) => b.keep).length})`
                        )}
                      </h3>
                      <span className="text-xs text-[var(--text-muted)]">
                        {tr(
                          "Desmarca o edita los que no quieras guardar.",
                          "Uncheck or edit any you don't want to save."
                        )}
                      </span>
                    </div>
                    <div className="max-h-[380px] space-y-2.5 overflow-y-auto pr-1">
                      {detectedTree.map((b, bi) => {
                        const isExistingBlock = Boolean(b.existingBlockId);
                        return (
                          <div
                            key={bi}
                            className={`rounded-xl border p-3 ${
                              isExistingBlock
                                ? "border-[var(--accent-amber)]/60 bg-[var(--accent-amber)]/5"
                                : "border-[var(--border)] bg-[var(--surface)]"
                            } ${b.keep || isExistingBlock ? "" : "opacity-50"}`}
                          >
                            <div className="flex flex-wrap items-center gap-2">
                              <input
                                type="checkbox"
                                checked={b.keep}
                                disabled={isExistingBlock}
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
                                disabled={isExistingBlock}
                                onChange={(e) => {
                                  const next = [...detectedTree];
                                  next[bi] = { ...b, name: e.target.value };
                                  setDetectedTree(next);
                                }}
                                className="min-h-[36px] flex-1 rounded-lg border border-[var(--border)] bg-[var(--surface2)] px-2.5 text-sm font-semibold disabled:opacity-75"
                              />
                                {isExistingBlock && (
                                  <span className="rounded-md bg-[var(--accent-amber)]/15 px-2 py-0.5 text-[11px] font-bold text-[var(--accent-amber)] whitespace-nowrap">
                                    {tr("Ya existe (sin duplicar)", "Already exists (skipped)")}
                                  </span>
                                )}
                            </div>
                            <div className="mt-2 space-y-1.5 pl-6">
                              {b.topics.map((t, ti) => (
                                <div key={ti} className="flex flex-wrap items-center gap-2">
                                  <input
                                    type="checkbox"
                                    checked={t.keep}
                                    disabled={Boolean(t.alreadyExists)}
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
                                    disabled={Boolean(t.alreadyExists)}
                                    onChange={(e) => {
                                      const next = [...detectedTree];
                                      const nextT = [...b.topics];
                                      nextT[ti] = { ...t, name: e.target.value };
                                      next[bi] = { ...b, topics: nextT };
                                      setDetectedTree(next);
                                    }}
                                    className={`min-h-[32px] flex-1 rounded-lg border border-[var(--border)] bg-[var(--surface2)] px-2.5 text-xs ${
                                      t.alreadyExists ? "opacity-60 line-through" : ""
                                    }`}
                                  />
                                  {t.alreadyExists && (
                                    <span className="text-[11px] font-semibold text-[var(--accent-amber)] whitespace-nowrap">
                                      {tr("Ya existe", "Already exists")}
                                    </span>
                                  )}
                                </div>
                              ))}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {theoryCrops.length > 0 && (
                  <FigureCropReviewGrid
                    crops={theoryCrops}
                    blocks={blocks}
                    heading={tr("Figuras detectadas en teoría", "Figures detected in theory")}
                    subtitle={tr(
                      "Desmarca portadas o iconos y edita el título para mejorar la vinculación con tus exámenes.",
                      "Uncheck covers or icons and edit titles to improve matching with your exams."
                    )}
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
                    {tr("Cancelar", "Cancel")}
                  </button>
                  <button
                    type="button"
                    disabled={Boolean(busy)}
                    onClick={() => void handleSaveDetectedAndTheory()}
                    className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl bg-[var(--accent-ok)] px-4 text-xs font-bold text-[#0b1120] hover:opacity-90 disabled:opacity-50"
                  >
                    <Check className="h-4 w-4" />
                    <span>
                      {tr(
                        `Guardar bloques, teoría${
                          selectedTheoryCropCount > 0
                            ? ` y ${selectedTheoryCropCount} figura(s)`
                            : ""
                        }`,
                        `Save blocks, theory${
                          selectedTheoryCropCount > 0
                            ? `, and ${selectedTheoryCropCount} figure(s)`
                            : ""
                        }`
                      )}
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
                <p className="font-bold">
                  {tr(
                    "¡Listo! Tu teoría ya forma parte de la asignatura.",
                    "All set! Your theory is now part of this subject."
                  )}
                </p>
                <p className="mt-0.5 text-xs text-[var(--text-muted)]">
                  {tr(
                    "Puedes generar preguntas ahora (incluyendo gráficas/tablas y figuras guardadas) o subir un examen en PDF.",
                    "You can generate questions now (including charts/tables and saved figures) or upload an exam PDF."
                  )}
                </p>
              </div>
            </div>
            <div className="flex flex-wrap gap-2.5">
              <button
                type="button"
                disabled={Boolean(busy)}
                onClick={() => void handleGenerateFromCurrentTheory(false)}
                className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-[var(--primary)] px-4 text-xs font-bold text-white hover:bg-[var(--primary-hover)] disabled:opacity-50"
              >
                <Sparkles className="h-4 w-4" />
                <span>
                  {tr(
                    "Generar preguntas desde esta teoría",
                    "Generate questions from this theory"
                  )}
                </span>
              </button>
              {theoryChunkTotal > theoryChunkCursor && (
                <button
                  type="button"
                  disabled={Boolean(busy)}
                  onClick={() => void handleGenerateFromCurrentTheory(true)}
                  className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-[var(--accent-cyan)]/50 bg-[var(--accent-cyan)]/10 px-4 text-xs font-bold text-[var(--accent-cyan)] hover:bg-[var(--accent-cyan)]/20 disabled:opacity-50"
                >
                  <Sparkles className="h-4 w-4" />
                  <span>
                    {tr(
                      `Generar del siguiente tramo (${theoryChunkTotal - theoryChunkCursor} rest.)`,
                      `Generate next batch (${theoryChunkTotal - theoryChunkCursor} left)`
                    )}
                  </span>
                </button>
              )}
              <button
                type="button"
                disabled={Boolean(busy)}
                onClick={resetFlow}
                className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface2)] px-4 text-xs font-semibold hover:border-[var(--primary)]"
              >
                <Upload className="h-4 w-4" />
                <span>{tr("Subir otro PDF", "Upload another PDF")}</span>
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
                  {tr("Estilo detectado:", "Detected style:")}{" "}
                </span>
                <span className="text-[var(--text)]/90">{upload.styleSummary}</span>
              </div>
            )}

            {examCrops.length > 0 && (
              <FigureCropReviewGrid
                crops={examCrops}
                blocks={blocks}
                heading={tr(
                  "Imágenes recortadas de este examen",
                  "Cropped images from this exam"
                )}
                subtitle={tr(
                  "Las figuras marcadas se guardarán al confirmar tus preguntas y quedarán vinculadas.",
                  "Checked figures will be saved and linked when you confirm your questions."
                )}
                onChange={setExamCrops}
              />
            )}

            {step === "official_choice" && (
              <div className="rounded-2xl border border-[var(--primary)]/50 bg-[var(--primary)]/10 p-4">
                <p className="text-sm font-bold">
                  {tr(
                    `Hemos extraído ${officialCandidates.length} pregunta${
                      officialCandidates.length === 1 ? "" : "s"
                    } oficiales divididas en ${groupedCandidates.length} bloque${
                      groupedCandidates.length === 1 ? "" : "s"
                    }.`,
                    `We extracted ${officialCandidates.length} official question${
                      officialCandidates.length === 1 ? "" : "s"
                    } grouped into ${groupedCandidates.length} block${
                      groupedCandidates.length === 1 ? "" : "s"
                    }.`
                  )}
                </p>
                <p className="mt-1 text-xs text-[var(--text-muted)]">
                  {tr(
                    "¿Deseas añadir preguntas extra con IA para practicar (con gráficas/tablas nuevas y figuras de tu teoría) o guardar únicamente las oficiales?",
                    "Would you like to add extra AI questions for practice (with new charts/tables and figures from your theory) or save only the official ones?"
                  )}
                </p>
                <div className="mt-3.5 flex flex-wrap gap-2.5">
                  <button
                    type="button"
                    disabled={Boolean(busy)}
                    onClick={() => void handleAddExtraAiQuestions()}
                    className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-[var(--primary)] px-4 text-xs font-bold text-white hover:bg-[var(--primary-hover)] disabled:opacity-50"
                  >
                    <Sparkles className="h-4 w-4" />
                    <span>
                      {tr(
                        "Añadir preguntas extra con IA",
                        "Add extra AI questions"
                      )}
                    </span>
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
                    <span>
                      {tr(
                        `Guardar solo oficiales (${selectedOfficialCount})`,
                        `Save official only (${selectedOfficialCount})`
                      )}
                    </span>
                  </button>
                </div>
              </div>
            )}

            {step === "official_with_extra" && (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[var(--accent-ok)]/50 bg-[var(--accent-ok)]/10 p-4">
                <div className="text-xs sm:text-sm">
                  <strong className="text-[var(--accent-ok)]">
                    {tr(
                      `${selectedOfficialCount} oficiales + ${selectedExtraCount} extra con IA`,
                      `${selectedOfficialCount} official + ${selectedExtraCount} AI extra`
                    )}
                  </strong>{" "}
                  <span className="text-[var(--text-muted)]">
                    {tr(
                      "listas para guardar en tu banco.",
                      "ready to save to your bank."
                    )}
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
                    <span>{tr("Guardar en banco", "Save to bank")}</span>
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
                    <span>{tr("Guardar e ir a Test", "Save and go to Quiz")}</span>
                  </button>
                </div>
              </div>
            )}

            {truncatedNotice && (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--accent-amber)]/60 bg-[var(--accent-amber)]/10 px-3.5 py-2.5 text-xs text-[var(--accent-amber)]">
                <span className="min-w-0 flex-1">{truncatedNotice}</span>
                {canContinueOfficial && upload && (
                  <button
                    type="button"
                    disabled={Boolean(busy)}
                    onClick={() => void handleChooseOfficialExam(true)}
                    className="inline-flex min-h-[34px] shrink-0 items-center gap-1.5 rounded-lg border border-[var(--accent-amber)] bg-[var(--surface)] px-3 text-xs font-bold text-[var(--text)] hover:border-[var(--primary)] disabled:opacity-50"
                  >
                    <Sparkles className="h-3.5 w-3.5 text-[var(--accent-amber)]" />
                    <span>
                      {tr(
                        "Extraer siguientes 25 preguntas",
                        "Extract next 25 questions"
                      )}
                    </span>
                  </button>
                )}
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
                          {block
                            ? block.name
                            : tr("Sin bloque asignado", "Unassigned block")}
                        </h3>
                      </div>
                      <span className="font-mono text-xs text-[var(--text-muted)] tabular-nums">
                        {tr(
                          `${offCount} oficial${offCount === 1 ? "" : "es"}`,
                          `${offCount} official`
                        )}
                        {extCount > 0
                          ? tr(` · ${extCount} extra IA`, ` · ${extCount} AI extra`)
                          : ""}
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
                  setStatusMsg(tr("Análisis cancelado.", "Analysis canceled."));
                }}
                className="rounded-lg border border-[var(--accent-cyan)]/40 bg-[var(--surface)] px-2.5 py-1 text-xs font-semibold text-[var(--text)] hover:border-[var(--accent-bad)] hover:text-[var(--accent-bad)]"
              >
                {tr("Cancelar", "Cancel")}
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
                <span>{tr("Reintentar", "Retry")}</span>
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
            {tr(
              `Archivos registrados (${sourceFiles.length})`,
              `Registered files (${sourceFiles.length})`
            )}
          </h2>
          {hasSavedTheoryChunks && step === "upload" && (
            <button
              type="button"
              disabled={Boolean(busy)}
              onClick={() => void handleGenerateFromSavedTheory()}
              className="inline-flex min-h-[36px] items-center gap-1.5 rounded-xl bg-[var(--primary)]/15 px-3 text-xs font-bold text-[var(--primary)] hover:bg-[var(--primary)]/25 disabled:opacity-50 whitespace-nowrap"
            >
              <Sparkles className="h-3.5 w-3.5" />
              <span>{tr("Generar desde teoría", "Generate from theory")}</span>
            </button>
          )}
        </div>

        {sourceFiles.length === 0 ? (
          <p className="mt-2 text-sm text-[var(--text-muted)]">
            {tr(
              `Todavía no hay archivos PDF registrados en ${subject.name}.`,
              `No PDF files registered in ${subject.name} yet.`
            )}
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
                          {f.role === "official"
                            ? tr("Preguntas tipo test", "Multiple-choice exam")
                            : tr("Teoría", "Theory")}
                        </span>
                        {figCount > 0 && (
                          <span className="rounded-md bg-[var(--primary)]/15 px-2 py-0.5 text-[11px] font-semibold text-[var(--primary)]">
                            {tr(
                              `${figCount} figura${figCount === 1 ? "" : "s"}`,
                              `${figCount} figure${figCount === 1 ? "" : "s"}`
                            )}
                          </span>
                        )}
                      </div>
                      <p className="mt-1 text-xs text-[var(--text-muted)] tabular-nums">
                        {formatBytes(f.sizeBytes)}
                        {f.chunkCount > 0
                          ? tr(
                              ` · ${f.coveredChunkCount}/${f.chunkCount} fragmentos cubiertos (${covPct}%)`,
                              ` · ${f.coveredChunkCount}/${f.chunkCount} chunks covered (${covPct}%)`
                            )
                          : tr(
                              " · Solo metadatos (texto no disponible)",
                              " · Metadata only (text unavailable)"
                            )}
                      </p>
                      {f.styleSummary && (
                        <p className="mt-1 text-xs text-[var(--accent-violet)]">
                          {tr("Estilo:", "Style:")} {f.styleSummary}
                        </p>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => void props.onDeleteSourceFile(f.id)}
                      className="inline-flex min-h-[34px] items-center rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 text-xs font-semibold text-[var(--accent-bad)] hover:border-[var(--accent-bad)]"
                      aria-label={tr(`Eliminar ${f.name}`, `Delete ${f.name}`)}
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
                  {tr(
                    `Preguntas generadas desde teoría (${theoryCandidates.filter((x) => x.selected).length}/${theoryCandidates.length})`,
                    `Questions generated from theory (${theoryCandidates.filter((x) => x.selected).length}/${theoryCandidates.length})`
                  )}
                </h2>
                <p className="text-xs text-[var(--text-muted)]">
                  {tr(
                    "Revisa las preguntas, gráficas y figuras vinculadas antes de guardar.",
                    "Review questions, charts, and linked figures before saving."
                  )}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setTheoryCandidates(null)}
                className="flex h-9 w-9 items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--surface2)]"
                aria-label={tr("Cerrar vista previa", "Close preview")}
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {theoryWarnings.length > 0 && (
              <div className="mt-3 rounded-xl border border-[var(--accent-amber)]/50 bg-[var(--accent-amber)]/10 px-3 py-2 text-xs text-[var(--accent-amber)]">
                {theoryWarnings.slice(0, 3).join(" · ")}
              </div>
            )}

            {theoryChunkTotal > theoryChunkCursor && upload && (
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--accent-cyan)]/40 bg-[var(--accent-cyan)]/10 px-3.5 py-2 text-xs">
                <span className="text-[var(--text)]">
                  {tr("Procesados", "Processed")}{" "}
                  <strong>{theoryChunkCursor}</strong> {tr("de", "of")}{" "}
                  <strong>{theoryChunkTotal}</strong>{" "}
                  {tr("fragmentos de teoría.", "theory chunks.")}
                </span>
                <button
                  type="button"
                  disabled={Boolean(busy)}
                  onClick={() => void handleGenerateFromCurrentTheory(true)}
                  className="inline-flex min-h-[32px] items-center gap-1.5 rounded-lg bg-[var(--primary)] px-3 text-xs font-bold text-white hover:bg-[var(--primary-hover)] disabled:opacity-50"
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  <span>
                    {tr("Generar del siguiente tramo", "Generate next batch")}
                  </span>
                </button>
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
                {tr("Descartar", "Discard")}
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
                <span>{tr("Guardar en banco", "Save to bank")}</span>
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
                  <span>{tr("Guardar e ir a Test", "Save and go to Quiz")}</span>
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
