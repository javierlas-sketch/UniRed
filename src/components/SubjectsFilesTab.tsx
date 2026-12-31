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
  detectStructureApi,
  generateQuestionsApi,
  isAbortedError,
  prepareAttachmentPayload,
  runParallelBatches,
  type AiAttachmentPayload,
  type DetectedBlock,
} from "../lib/aiClient";
import {
  buildTreeSchemaText,
  formatBytes,
  splitTextIntoChunks,
  validateAiQuestions,
} from "../lib/quizEngine";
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
  subject: Subject;
  blocks: Block[];
  topics: Topic[];
  questions: Question[];
  sourceFiles: SourceFile[];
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
  name: string;
  mimeType: string;
  sizeBytes: number;
  text: string;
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

export function SubjectsFilesTab(props: SubjectsFilesTabProps) {
  const { subject, blocks, topics, questions, sourceFiles } = props;
  const inputRef = useRef<HTMLInputElement | null>(null);

  const [step, setStep] = useState<FlowStep>("upload");
  const [dragOver, setDragOver] = useState(false);
  const [showPasteBox, setShowPasteBox] = useState(false);
  const [pasteText, setPasteText] = useState("");

  const [upload, setUpload] = useState<PreparedUpload | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  // Flujo Teoría
  const [detectedTree, setDetectedTree] = useState<EditableDetectedBlock[] | null>(null);
  const [theoryCandidates, setTheoryCandidates] = useState<CandidateQuestion[] | null>(null);
  const [theoryWarnings, setTheoryWarnings] = useState<string[]>([]);

  // Flujo Preguntas tipo test
  const [officialCandidates, setOfficialCandidates] = useState<CandidateQuestion[]>([]);
  const [extraCandidates, setExtraCandidates] = useState<CandidateQuestion[]>([]);
  const [officialWarnings, setOfficialWarnings] = useState<string[]>([]);
  const [truncatedNotice, setTruncatedNotice] = useState<string | null>(null);
  const [canRetry, setCanRetry] = useState(false);

  const activeAbortRef = useRef<AbortController | null>(null);
  const lastRetryRef = useRef<(() => Promise<void>) | null>(null);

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
    };
  }, []);

  const isTextFile = (file: File) =>
    /\.(txt|md|csv)$/i.test(file.name) || file.type.startsWith("text/");

  const resetFlow = () => {
    cancelActiveRequest();
    lastRetryRef.current = null;
    setCanRetry(false);
    setBusy(null);
    setStep("upload");
    setUpload(null);
    setDetectedTree(null);
    setTheoryCandidates(null);
    setTheoryWarnings([]);
    setOfficialCandidates([]);
    setExtraCandidates([]);
    setOfficialWarnings([]);
    setTruncatedNotice(null);
    setErrorMsg(null);
    setStatusMsg(null);
  };

  const handleIncomingFile = async (file: File | null) => {
    setErrorMsg(null);
    setStatusMsg(null);
    if (!file) return;
    if (file.size > MAX_UPLOAD_BYTES) {
      setErrorMsg(
        `El archivo «${file.name}» (${formatBytes(file.size)}) supera el límite de 12 MB. Divide el documento o pega el texto.`
      );
      return;
    }

    try {
      setBusy("Preparando archivo…");
      if (isTextFile(file)) {
        const text = await file.text();
        if (!text.trim()) {
          throw new Error(`El archivo «${file.name}» está vacío.`);
        }
        setUpload({
          name: file.name,
          mimeType: file.type || "text/plain",
          sizeBytes: file.size,
          text,
          attachments: [],
          savedFile: null,
          styleSummary: "",
        });
      } else {
        const att = await prepareAttachmentPayload(file);
        setUpload({
          name: file.name,
          mimeType: att.mimeType,
          sizeBytes: file.size,
          text: "",
          attachments: [att],
          savedFile: null,
          styleSummary: "",
        });
      }
      setDetectedTree(null);
      setTheoryCandidates(null);
      setOfficialCandidates([]);
      setExtraCandidates([]);
      setStep("choose_role");
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const handleUsePastedText = () => {
    setErrorMsg(null);
    setStatusMsg(null);
    const trimmed = pasteText.trim();
    if (!trimmed) {
      setErrorMsg("Pega algo de texto de teoría o preguntas tipo test primero.");
      return;
    }
    const name = `Apuntes_${new Date().toLocaleDateString("es-ES").replace(/\//g, "-")}.txt`;
    setUpload({
      name,
      mimeType: "text/plain",
      sizeBytes: trimmed.length,
      text: trimmed,
      attachments: [],
      savedFile: null,
      styleSummary: "",
    });
    setPasteText("");
    setShowPasteBox(false);
    setDetectedTree(null);
    setTheoryCandidates(null);
    setOfficialCandidates([]);
    setExtraCandidates([]);
    setStep("choose_role");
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
    const saved = await props.onSaveSourceFile(
      {
        name: current.name,
        mimeType: current.mimeType,
        role,
        sizeBytes: current.sizeBytes,
        chunkCount: chunks.length,
        coveredChunkCount: 0,
        styleSummary,
      },
      chunks
    );
    return saved;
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
  // FLUJO 1: TEORÍA
  // =========================================================================

  const handleChooseTheory = () => {
    setErrorMsg(null);
    setStatusMsg(null);
    setDetectedTree(null);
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
      const res = await detectStructureApi(
        {
          subjectName: subject.name,
          text: upload.text,
          attachments: upload.attachments,
        },
        controller.signal
      );
      if (!res.blocks || res.blocks.length === 0) {
        setErrorMsg(
          "No se detectaron bloques claros en este archivo. Puedes guardarlo directamente como teoría."
        );
        return;
      }
      lastRetryRef.current = null;
      setDetectedTree(
        res.blocks.map((b) => ({
          ...b,
          keep: true,
          topics: (b.topics || []).map((t) => ({ ...t, keep: true })),
        }))
      );
      if (res.cached) {
        setStatusMsg("Bloques recuperados al instante desde caché.");
      } else if (res.batchCount && res.batchCount > 1) {
        setStatusMsg(
          `Estructura detectada más rápido procesando ${res.batchCount} lotes en paralelo.`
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
      setBusy("Guardando teoría…");
      const saved = await persistSourceFileIfNeeded(upload, "theory");
      setUpload({ ...upload, savedFile: saved });
      setStatusMsg(
        saved.chunkCount > 0
          ? `Teoría guardada (${saved.chunkCount} fragmento${
              saved.chunkCount === 1 ? "" : "s"
            } de texto listo para generar preguntas).`
          : `Archivo «${saved.name}» registrado en la asignatura.`
      );
      setStep("theory_done");
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const handleSaveDetectedAndTheory = async () => {
    if (!upload || !detectedTree) return;
    setErrorMsg(null);
    setStatusMsg(null);
    const kept = detectedTree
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
      setBusy("Guardando bloques, temas y teoría…");
      const [treeRes, savedFile] = await Promise.all([
        kept.length > 0
          ? props.onApplyDetectedTree(kept)
          : Promise.resolve({ blocks, topics }),
        persistSourceFileIfNeeded(upload, "theory"),
      ]);
      setUpload({ ...upload, savedFile });
      setDetectedTree(null);
      setStatusMsg(
        `Guardados ${kept.length} bloque${kept.length === 1 ? "" : "s"} (${treeRes.topics.length} temas en total) y tu archivo de teoría «${savedFile.name}».`
      );
      props.onNotify("Bloques y teoría guardados.", "ok");
      setStep("theory_done");
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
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

      const textBatches =
        upload.attachments.length === 0
          ? splitTextForParallelGeneration(upload.text, 3)
          : [upload.text];

      let rawCombined: unknown[] = [];
      let partialFailures = 0;

      if (textBatches.length <= 1) {
        setBusy("Generando preguntas a partir de esta teoría…");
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
            chunksText: textBatches[0] || "",
            avoidList,
            attachments: upload.attachments,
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
        "unclassified"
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
              `Se omitieron ${partialFailures} lote(s) por fallo temporal; puedes volver a generar más después.`,
            ]
          : warnings
      );
      setStatusMsg(
        textBatches.length > 1
          ? `${candidates.length} pregunta(s) creadas en paralelo (${textBatches.length} lotes).`
          : `${candidates.length} pregunta(s) creadas a partir de tu teoría.`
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
          "Aún no hay apuntes de teoría con texto guardado. Sube un archivo de teoría primero."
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

      // Si hay varios fragmentos extensos, repartir en 2-3 lotes paralelos para reducir latencia
      const shouldParallelize =
        pickedChunks.length >= 2 && chunksText.length > 10000;
      let rawCombined: unknown[] = [];
      let batchTotal = 1;
      let partialFailures = 0;

      if (!shouldParallelize) {
        setBusy("Generando preguntas desde tus bloques de teoría…");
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
        "unclassified"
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
  // FLUJO 2: PREGUNTAS TIPO TEST (Una sola llamada IA: extraer + estilo)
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
    lastRetryRef.current = () => handleChooseOfficialExam();
    const controller = startRequest();

    try {
      setBusy("Analizando preguntas y clasificándolas por tus bloques de teoría…");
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
          treeSchema: buildTreeSchemaText(blocks, topics),
          chunksText: upload.text,
          avoidList,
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

      const { candidates, warnings } = validateAiQuestions(
        extractRes.questions,
        blocks,
        topics,
        questions,
        "official",
        "",
        "unclassified"
      );

      setUpload({
        ...upload,
        savedFile,
        styleSummary: extractedStyle,
      });

      if (candidates.length === 0) {
        setErrorMsg(
          `No se encontraron preguntas tipo test claras en este archivo. ${warnings.join(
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
      setOfficialWarnings(warnings);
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
      setBusy("Generando preguntas extra con IA basadas en tu teoría y examen…");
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
        "unclassified"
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
  // Guardado de preguntas candidatas (oficiales, extras o de teoría)
  // =========================================================================

  const toQuestionDocs = (list: CandidateQuestion[]): QuestionDoc[] =>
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
        visualText: c.visualText.trim(),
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
    clearAfter: () => void
  ) => {
    const docs = toQuestionDocs(list);
    if (docs.length === 0) {
      props.onNotify("Marca al menos una pregunta para guardar.", "warn");
      return;
    }
    setErrorMsg(null);
    try {
      setBusy("Guardando preguntas en tu banco…");
      await props.onSaveQuestions(docs);
      clearAfter();
      if (goToQuiz && props.onGoToQuiz) {
        props.onGoToQuiz();
      } else {
        setStatusMsg(
          `${docs.length} pregunta(s) guardadas en tu banco. Ya puedes empezar a hacer test.`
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

  const renderCandidateCard = (it: CandidateQuestion) => {
    const isExtra = it.origin !== "official";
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
            Posible duplicado: {it.duplicateReason}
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

  return (
    <div className="space-y-6">
      {/* Ventana principal de subida y flujo guiado */}
      <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            {step !== "upload" && (
              <button
                type="button"
                onClick={resetFlow}
                className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-[var(--border)] bg-[var(--surface2)] text-[var(--text-muted)] hover:text-[var(--text)]"
                aria-label="Volver a subir archivo"
              >
                <ArrowLeft className="h-4 w-4" />
              </button>
            )}
            <div>
              <h2 className="text-base font-bold sm:text-lg">
                {step === "upload"
                  ? "Subir archivos"
                  : step === "choose_role"
                    ? "¿Qué contiene este archivo?"
                    : step === "theory"
                      ? "Archivo de teoría"
                      : step === "theory_done"
                        ? "Teoría guardada"
                        : step === "official_choice"
                          ? "Preguntas tipo test analizadas"
                          : "Oficiales + preguntas extra con IA"}
              </h2>
              {step === "upload" && (
                <p className="mt-0.5 text-xs text-[var(--text-muted)]">
                  Arrastra o selecciona un archivo y te guiaremos según sea teoría o preguntas tipo test.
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

        {/* PASO 1: Ventana principal para subir o arrastrar */}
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
                Arrastra tu archivo aquí
              </p>
              <p className="mt-1 text-sm text-[var(--text-muted)]">
                o pulsa para elegir desde tu dispositivo
              </p>
              <p className="mt-3 text-xs text-[var(--text-muted)]">
                PDF, imágenes (PNG/JPG/WEBP), TXT, MD o CSV · Máx. 12 MB
              </p>
              <input
                ref={inputRef}
                type="file"
                accept=".pdf,.txt,.md,.csv,image/*"
                className="hidden"
                onChange={(e) => {
                  void handleIncomingFile(e.target.files?.[0] || null);
                  e.target.value = "";
                }}
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => setShowPasteBox((v) => !v)}
                className="text-xs font-semibold text-[var(--accent-cyan)] hover:underline"
              >
                {showPasteBox
                  ? "Ocultar cuadro de texto"
                  : "¿Prefieres pegar texto directamente?"}
              </button>
              {hasSavedTheoryChunks && (
                <button
                  type="button"
                  disabled={Boolean(busy)}
                  onClick={() => void handleGenerateFromSavedTheory()}
                  className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface2)] px-3.5 text-xs font-semibold hover:border-[var(--primary)] disabled:opacity-50"
                >
                  <Sparkles className="h-3.5 w-3.5 text-[var(--accent-cyan)]" />
                  <span>Generar preguntas desde mi teoría guardada</span>
                </button>
              )}
            </div>

            {showPasteBox && (
              <div className="space-y-2.5 rounded-xl border border-[var(--border)] bg-[var(--surface2)] p-4">
                <textarea
                  rows={5}
                  value={pasteText}
                  onChange={(e) => setPasteText(e.target.value)}
                  placeholder="Pega aquí los apuntes de teoría o las preguntas tipo test…"
                  className="w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3 text-sm outline-none focus:border-[var(--primary)]"
                />
                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={handleUsePastedText}
                    className="min-h-[40px] rounded-xl bg-[var(--primary)] px-4 text-xs font-bold text-white hover:bg-[var(--primary-hover)]"
                  >
                    Continuar con este texto
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Archivo activo (cabecera compacta en pasos 2..4) */}
        {step !== "upload" && upload && (
          <div className="mt-4 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface2)] px-3.5 py-2.5">
              <div className="flex min-w-0 items-center gap-2.5">
                <FileText className="h-4 w-4 shrink-0 text-[var(--accent-cyan)]" />
                <span className="truncate text-sm font-semibold">{upload.name}</span>
                <span className="shrink-0 font-mono text-xs text-[var(--text-muted)] tabular-nums">
                  {formatBytes(upload.sizeBytes)}
                </span>
              </div>
              <button
                type="button"
                onClick={resetFlow}
                className="text-xs font-semibold text-[var(--text-muted)] hover:text-[var(--text)]"
              >
                {busy ? "Cancelar y cambiar" : "Cambiar archivo"}
              </button>
            </div>
            {upload.mimeType === "application/pdf" && upload.sizeBytes > 5 * 1024 * 1024 && (
              <p className="text-xs text-[var(--accent-amber)]">
                Este PDF pesa más de 5 MB: en conexión móvil puede tardar un poco más en subirse y analizarse.
              </p>
            )}
          </div>
        )}

        {/* PASO 2: Preguntar entre Teoría o Preguntas tipo test */}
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
                Detecta los bloques y temas del temario automáticamente y guarda la teoría como base para generar preguntas.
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
                Analiza el archivo, divide las preguntas por tus bloques de teoría y elige si guardar solo las oficiales o añadir extra con IA.
              </p>
            </button>
          </div>
        )}

        {/* PASO 3A: Teoría -> Detectar bloques y guardar la teoría */}
        {step === "theory" && upload && (
          <div className="mt-5 space-y-4">
            {!detectedTree ? (
              <div className="flex flex-wrap gap-3">
                <button
                  type="button"
                  disabled={Boolean(busy)}
                  onClick={() => void handleDetectTheoryBlocks()}
                  className="inline-flex min-h-[46px] flex-1 items-center justify-center gap-2 rounded-xl bg-[var(--primary)] px-5 text-sm font-bold text-white hover:bg-[var(--primary-hover)] disabled:opacity-50 sm:flex-none"
                >
                  <Layers className="h-4 w-4" />
                  <span>Detectar bloques y guardar teoría</span>
                </button>
                <button
                  type="button"
                  disabled={Boolean(busy)}
                  onClick={() => void handleSaveTheoryOnly()}
                  className="inline-flex min-h-[46px] items-center justify-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface2)] px-4 text-sm font-semibold hover:border-[var(--accent-cyan)] disabled:opacity-50"
                >
                  <span>Guardar teoría sin detectar bloques</span>
                </button>
              </div>
            ) : (
              <div className="space-y-3 rounded-2xl border border-[var(--border)] bg-[var(--surface2)] p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-sm font-bold">
                    Bloques y temas detectados ({detectedTree.filter((b) => b.keep).length})
                  </h3>
                  <span className="text-xs text-[var(--text-muted)]">
                    Desmarca o edita los que no quieras guardar.
                  </span>
                </div>
                <div className="max-h-[420px] space-y-2.5 overflow-y-auto pr-1">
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
                <div className="flex flex-wrap justify-end gap-2 pt-2">
                  <button
                    type="button"
                    disabled={Boolean(busy)}
                    onClick={() => setDetectedTree(null)}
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
                    <span>Guardar bloques y teoría</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* PASO 3A-bis: Teoría guardada -> ofrecer generar preguntas */}
        {step === "theory_done" && upload && (
          <div className="mt-5 space-y-4">
            <div className="flex items-start gap-2.5 rounded-xl border border-[var(--accent-ok)]/50 bg-[var(--accent-ok)]/10 p-4 text-sm text-[var(--accent-ok)]">
              <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0" />
              <div className="text-[var(--text)]">
                <p className="font-bold">¡Listo! Tu teoría ya forma parte de la asignatura.</p>
                <p className="mt-0.5 text-xs text-[var(--text-muted)]">
                  Puedes generar preguntas ahora a partir de este archivo o subir más teoría o exámenes tipo test.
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
                <span>Subir otro archivo</span>
              </button>
            </div>
          </div>
        )}

        {/* PASO 3B: Preguntas tipo test analizadas -> divididas por bloques + pregunta clave */}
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

            {/* Pregunta principal al usuario tras analizar el examen */}
            {step === "official_choice" && (
              <div className="rounded-2xl border border-[var(--primary)]/50 bg-[var(--primary)]/10 p-4">
                <p className="text-sm font-bold">
                  Hemos extraído {officialCandidates.length} pregunta
                  {officialCandidates.length === 1 ? "" : "s"} oficiales
                  divididas en {groupedCandidates.length} bloque
                  {groupedCandidates.length === 1 ? "" : "s"}.
                </p>
                <p className="mt-1 text-xs text-[var(--text-muted)]">
                  ¿Deseas añadir preguntas extra con IA para practicar (usando tu teoría y el estilo de este examen) o guardar únicamente las oficiales?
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
                        resetFlow
                      )
                    }
                    className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-[var(--accent-ok)] px-4 text-xs font-bold text-[#0b1120] hover:opacity-90 disabled:opacity-50"
                  >
                    <Check className="h-4 w-4" />
                    <span>
                      Guardar solo oficiales ({selectedOfficialCount})
                    </span>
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
                        resetFlow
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
                        resetFlow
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

            {/* Desglose visual agrupado por bloques de teoría */}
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
                          style={{
                            backgroundColor: block?.colorHex || "#F59E0B",
                          }}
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
            Todavía no hay archivos registrados en {subject.name}.
          </p>
        ) : (
          <div className="mt-4 space-y-2.5">
            {sourceFiles.map((f) => {
              const covPct = f.chunkCount
                ? Math.round((f.coveredChunkCount / f.chunkCount) * 100)
                : 0;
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
                      </div>
                      <p className="mt-1 text-xs text-[var(--text-muted)] tabular-nums">
                        {formatBytes(f.sizeBytes)}
                        {f.chunkCount > 0
                          ? ` · ${f.coveredChunkCount}/${f.chunkCount} fragmentos cubiertos (${covPct}%)`
                          : " · Solo metadatos (binario no guardado en la nube)"}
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
                  Revisa, edita o desmarca antes de guardar en tu banco.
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
