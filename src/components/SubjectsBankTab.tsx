import { useEffect, useState } from "react";
import {
  AlertTriangle,
  Edit3,
  Plus,
  Search,
  Star,
  Trash2,
  X,
} from "lucide-react";
import { isQuestionUnclassified, normText } from "../lib/quizEngine";
import {
  getVisualBadgeLabel,
  hasRichVisual,
  parseVisualText,
  serializeVisualSpec,
  type VisualFigureMeta,
} from "../lib/visualTypes";
import { useLanguage } from "../i18n";
import { QuestionVisual } from "./QuestionVisual";
import type {
  Block,
  ConfidenceLevel,
  Question,
  QuestionDoc,
  QuestionOrigin,
  QuestionType,
  Topic,
} from "../types";

interface SubjectsBankTabProps {
  blocks: Block[];
  topics: Topic[];
  questions: Question[];
  figures?: VisualFigureMeta[];
  onCreateQuestion: (data: QuestionDoc) => Promise<void>;
  onUpdateQuestion: (id: string, patch: Partial<QuestionDoc>) => Promise<void>;
  onDeleteQuestion: (id: string) => Promise<void>;
  askDialog: (cfg: {
    title: string;
    message: string;
    confirmLabel?: string;
    danger?: boolean;
  }) => Promise<{ action: "confirm" | "secondary" | "cancel" }>;
}

const LETTERS = ["A", "B", "C", "D", "E", "F"];

export function SubjectsBankTab({
  blocks,
  topics,
  questions,
  figures = [],
  onCreateQuestion,
  onUpdateQuestion,
  onDeleteQuestion,
  askDialog,
}: SubjectsBankTabProps) {
  const { lang, tr } = useLanguage();
  const [search, setSearch] = useState("");
  const [fBlock, setFBlock] = useState("");
  const [fTopic, setFTopic] = useState("");
  const [fType, setFType] = useState("");
  const [fOrigin, setFOrigin] = useState("");
  const [fState, setFState] = useState("");
  const [visibleLimit, setVisibleLimit] = useState(80);

  useEffect(() => {
    setVisibleLimit(80);
  }, [search, fBlock, fTopic, fType, fOrigin, fState]);

  // Quick classify drafts
  const [drafts, setDrafts] = useState<
    Record<string, { blockId: string; topicId: string }>
  >({});

  // Manual editor modal
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [qType, setQType] = useState<QuestionType>("single");
  const [qOrigin, setQOrigin] = useState<QuestionOrigin>("official");
  const [qBlock, setQBlock] = useState("");
  const [qTopic, setQTopic] = useState("unclassified");
  const [qConf, setQConf] = useState<ConfidenceLevel>("high");
  const [qConcept, setQConcept] = useState("");
  const [qPrompt, setQPrompt] = useState("");
  const [qVisual, setQVisual] = useState("");
  const [qOpts, setQOpts] = useState<string[]>(["", "", "", ""]);
  const [qCorrect, setQCorrect] = useState<number[]>([0]);
  const [qExp, setQExp] = useState("");
  const [editorErr, setEditorErr] = useState<string | null>(null);

  const openEditor = (q: Question | null) => {
    setEditorErr(null);
    if (q) {
      setEditingId(q.id);
      setQType(q.type);
      setQOrigin(q.origin);
      setQBlock(q.blockId);
      setQTopic(q.topicId || "unclassified");
      setQConf(q.classificationConfidence);
      setQConcept(q.concept);
      setQPrompt(q.prompt);
      setQVisual(q.visualText);
      setQOpts([...q.options]);
      setQCorrect([...q.correctIndices]);
      setQExp(q.explanation);
    } else {
      setEditingId(null);
      setQType("single");
      setQOrigin("official");
      setQBlock(blocks[0]?.id || "");
      setQTopic("unclassified");
      setQConf("high");
      setQConcept("");
      setQPrompt("");
      setQVisual("");
      setQOpts(["", "", "", ""]);
      setQCorrect([0]);
      setQExp("");
    }
    setEditorOpen(true);
  };

  const handleSaveEditor = async () => {
    if (!qPrompt.trim()) {
      setEditorErr(tr("El enunciado es obligatorio.", "The question prompt is required."));
      return;
    }
    const isEnglishTf =
      /^true$/i.test(String(qOpts[0] || "").trim()) &&
      /^false$/i.test(String(qOpts[1] || "").trim());
    const cleanOpts =
      qType === "tf"
        ? isEnglishTf
          ? ["True", "False"]
          : ["Verdadero", "Falso"]
        : qOpts.map((o) => o.trim()).filter(Boolean);
    if (cleanOpts.length < 2 || cleanOpts.length > 6) {
      setEditorErr(
        tr(
          "Debes indicar entre 2 y 6 opciones no vacías.",
          "Provide between 2 and 6 non-empty options."
        )
      );
      return;
    }
    const cleanCorrect = Array.from(
      new Set(qCorrect.filter((i) => i >= 0 && i < cleanOpts.length))
    ).sort((a, b) => a - b);
    if (cleanCorrect.length === 0) {
      setEditorErr(
        tr("Marca al menos una respuesta correcta.", "Select at least one correct answer.")
      );
      return;
    }

    const baseData: QuestionDoc = {
      type: qType,
      origin: qOrigin,
      blockId: qBlock,
      topicId: qTopic || "unclassified",
      family: normText(qConcept || qPrompt).replace(/\s+/g, "-").slice(0, 32),
      concept: qConcept.trim() || qPrompt.trim().slice(0, 40),
      classificationConfidence: qBlock ? qConf : "low",
      sourceSection: "",
      sourceQuote: "",
      prompt: qPrompt.trim(),
      visualText: qVisual.trim(),
      options: cleanOpts,
      correctIndices: qType === "multi" ? cleanCorrect : [cleanCorrect[0]],
      explanation:
        qExp.trim() ||
        tr("Revisar con la teoría de referencia.", "Review with the reference notes."),
      seenCount: 0,
      correctCount: 0,
      wrongCount: 0,
      partialCount: 0,
      lastSeenMs: 0,
      mastered: false,
    };

    if (editingId) {
      await onUpdateQuestion(editingId, {
        type: baseData.type,
        origin: baseData.origin,
        blockId: baseData.blockId,
        topicId: baseData.topicId,
        family: baseData.family,
        concept: baseData.concept,
        classificationConfidence: baseData.classificationConfidence,
        prompt: baseData.prompt,
        visualText: baseData.visualText,
        options: baseData.options,
        correctIndices: baseData.correctIndices,
        explanation: baseData.explanation,
      });
    } else {
      await onCreateQuestion(baseData);
    }
    setEditorOpen(false);
  };

  const unclassified = questions.filter((q) =>
    isQuestionUnclassified(q, blocks, topics)
  );
  const normSearch = normText(search);
  const filtered = questions.filter((q) => {
    if (fBlock && q.blockId !== fBlock) return false;
    if (fTopic && q.topicId !== fTopic) return false;
    if (fType && q.type !== fType) return false;
    if (fOrigin && q.origin !== fOrigin) return false;
    if (fState === "unseen" && q.seenCount > 0) return false;
    if (fState === "wrong" && q.wrongCount === 0 && q.partialCount === 0)
      return false;
    if (fState === "mastered" && !q.mastered) return false;
    if (fState === "unclassified" && !isQuestionUnclassified(q, blocks, topics))
      return false;
    if (fState === "visual" && !q.visualText.trim()) return false;
    if (
      normSearch &&
      !normText(`${q.prompt} ${q.concept} ${q.explanation}`).includes(normSearch)
    ) {
      return false;
    }
    return true;
  });

  return (
    <div className="space-y-5">
      {/* Bandeja rápida de clasificación */}
      {unclassified.length > 0 && (
        <section className="rounded-2xl border border-[var(--accent-amber)]/60 bg-[var(--accent-amber)]/10 p-4">
          <div className="flex items-center gap-2 text-sm font-bold text-[var(--accent-amber)]">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>
              {tr("Pendientes de clasificar", "Unclassified")} ({unclassified.length})
            </span>
          </div>
          <div className="mt-3 space-y-2">
            {unclassified.slice(0, 10).map((q) => {
              const draft = drafts[q.id] || {
                blockId: q.blockId || blocks[0]?.id || "",
                topicId: q.topicId || "unclassified",
              };
              return (
                <div
                  key={q.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3 text-xs"
                >
                  <p className="min-w-[200px] flex-1 font-medium">
                    {q.prompt.slice(0, 120)}
                    {q.prompt.length > 120 ? "…" : ""}
                  </p>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <select
                      value={draft.blockId}
                      onChange={(e) =>
                        setDrafts({
                          ...drafts,
                          [q.id]: {
                            blockId: e.target.value,
                            topicId: "unclassified",
                          },
                        })
                      }
                      className="min-h-[34px] rounded-lg border border-[var(--border)] bg-[var(--surface2)] px-2 text-xs"
                    >
                      <option value="">{tr("Bloque…", "Block…")}</option>
                      {blocks.map((b) => (
                        <option key={b.id} value={b.id}>
                          {b.name}
                        </option>
                      ))}
                    </select>
                    <select
                      value={draft.topicId}
                      onChange={(e) => {
                        const t = topics.find((x) => x.id === e.target.value);
                        setDrafts({
                          ...drafts,
                          [q.id]: {
                            blockId: t ? t.blockId : draft.blockId,
                            topicId: e.target.value,
                          },
                        });
                      }}
                      className="min-h-[34px] rounded-lg border border-[var(--border)] bg-[var(--surface2)] px-2 text-xs"
                    >
                      <option value="unclassified">{tr("Tema…", "Topic…")}</option>
                      {topics
                        .filter((t) => !draft.blockId || t.blockId === draft.blockId)
                        .map((t) => (
                          <option key={t.id} value={t.id}>
                            {t.name}
                          </option>
                        ))}
                    </select>
                    <button
                      type="button"
                      disabled={!draft.blockId}
                      onClick={() =>
                        void onUpdateQuestion(q.id, {
                          blockId: draft.blockId,
                          topicId: draft.topicId || "unclassified",
                          classificationConfidence: "high",
                        })
                      }
                      className="min-h-[34px] rounded-lg bg-[var(--accent-ok)] px-3 text-xs font-bold text-[#0b1120] disabled:opacity-40"
                    >
                      {tr("Asignar", "Assign")}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Filtros y listado */}
      <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-base font-bold">
            {tr("Banco de preguntas", "Question bank")} ({filtered.length})
          </h2>
          <button
            type="button"
            onClick={() => openEditor(null)}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-[var(--primary)] px-3.5 text-xs font-bold text-white hover:bg-[var(--primary-hover)] whitespace-nowrap"
          >
            <Plus className="h-4 w-4" />
            <span>{tr("Nueva pregunta", "New question")}</span>
          </button>
        </div>

        <div className="mt-4 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-6">
          <div className="relative lg:col-span-2">
            <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-[var(--text-muted)]" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={tr("Buscar enunciado o concepto…", "Search prompt or concept…")}
              className="min-h-[40px] w-full rounded-xl border border-[var(--border)] bg-[var(--surface2)] pr-3 pl-9 text-xs outline-none focus:border-[var(--primary)] sm:text-sm"
            />
          </div>
          <select
            value={fBlock}
            onChange={(e) => {
              setFBlock(e.target.value);
              setFTopic("");
            }}
            className="min-h-[40px] rounded-xl border border-[var(--border)] bg-[var(--surface2)] px-2.5 text-xs"
          >
            <option value="">{tr("Todos los bloques", "All blocks")}</option>
            {blocks.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </select>
          <select
            value={fTopic}
            onChange={(e) => setFTopic(e.target.value)}
            className="min-h-[40px] rounded-xl border border-[var(--border)] bg-[var(--surface2)] px-2.5 text-xs"
          >
            <option value="">{tr("Todos los temas", "All topics")}</option>
            {topics
              .filter((t) => !fBlock || t.blockId === fBlock)
              .map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
          </select>
          <select
            value={fType}
            onChange={(e) => setFType(e.target.value)}
            className="min-h-[40px] rounded-xl border border-[var(--border)] bg-[var(--surface2)] px-2.5 text-xs"
          >
            <option value="">{tr("Todos los tipos", "All types")}</option>
            <option value="single">{tr("Opción única", "Single choice")}</option>
            <option value="tf">{tr("Verdadero / Falso", "True / False")}</option>
            <option value="multi">{tr("Selección múltiple", "Multiple choice")}</option>
          </select>
          <div className="flex gap-2">
            <select
              value={fOrigin}
              onChange={(e) => setFOrigin(e.target.value)}
              className="min-h-[40px] flex-1 rounded-xl border border-[var(--border)] bg-[var(--surface2)] px-2 text-xs"
            >
              <option value="">{tr("Origen", "Origin")}</option>
              <option value="official">{tr("Oficial", "Official")}</option>
              <option value="variant">{tr("Variante", "Variant")}</option>
              <option value="extra">Extra</option>
            </select>
            <select
              value={fState}
              onChange={(e) => setFState(e.target.value)}
              className="min-h-[40px] flex-1 rounded-xl border border-[var(--border)] bg-[var(--surface2)] px-2 text-xs"
            >
              <option value="">{tr("Estado", "Status")}</option>
              <option value="unseen">{tr("Inéditas", "Unseen")}</option>
              <option value="wrong">{tr("Falladas", "Wrong")}</option>
              <option value="mastered">{tr("Dominadas", "Mastered")}</option>
              <option value="unclassified">{tr("Sin clasificar", "Unclassified")}</option>
              <option value="visual">{tr("Con visual", "With visual")}</option>
            </select>
          </div>
        </div>

        <div className="mt-4 divide-y divide-[var(--border-subtle)]">
          {filtered.length === 0 ? (
            <p className="py-6 text-center text-sm text-[var(--text-muted)]">
              {tr("No hay preguntas que coincidan con los filtros.", "No questions match these filters.")}
            </p>
          ) : (
            filtered.slice(0, visibleLimit).map((q) => {
              const blk = blocks.find((b) => b.id === q.blockId);
              const top = topics.find((t) => t.id === q.topicId);
              return (
                <article
                  key={q.id}
                  className="flex flex-col gap-2 py-3.5 sm:flex-row sm:items-start sm:justify-between"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
                      <span
                        className="font-semibold"
                        style={{ color: blk?.colorHex || "var(--accent-amber)" }}
                      >
                        {blk ? blk.name : tr("Sin clasificar", "Unclassified")}
                      </span>
                      {top && (
                        <>
                          <span aria-hidden="true" className="text-[var(--text-muted)]">·</span>
                          <span className="text-[var(--text-muted)]">{top.name}</span>
                        </>
                      )}
                      <span aria-hidden="true" className="text-[var(--text-muted)]">·</span>
                      <span className="text-[var(--text-muted)]">
                        {q.type === "tf"
                          ? tr("V/F", "T/F")
                          : q.type === "multi"
                            ? tr("Múltiple", "Multiple")
                            : tr("Única", "Single")}
                      </span>
                      <span aria-hidden="true" className="text-[var(--text-muted)]">·</span>
                      <span className="text-[var(--text-muted)]">
                        {q.origin === "official"
                          ? tr("Oficial", "Official")
                          : q.origin === "extra"
                            ? "Extra"
                            : tr("Variante", "Variant")}
                      </span>
                      {q.mastered && (
                        <span className="font-semibold text-[var(--accent-ok)]">
                          · {tr("Dominada", "Mastered")}
                        </span>
                      )}
                      {q.wrongCount > 0 && (
                        <span className="font-mono text-[var(--accent-bad)] tabular-nums">
                          · {tr("Fallos", "Wrong")} ×{q.wrongCount}
                        </span>
                      )}
                      {getVisualBadgeLabel(q.visualText, lang) && (
                        <span className="rounded-md bg-[var(--primary)]/15 px-1.5 py-0.5 text-[10px] font-bold text-[var(--primary)]">
                          {getVisualBadgeLabel(q.visualText, lang)}
                        </span>
                      )}
                      {!hasRichVisual(q.visualText) && q.visualText.trim() && (
                        <span className="rounded-md bg-[var(--surface2)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--text-muted)]">
                          {tr("Texto visual", "Visual text")}
                        </span>
                      )}
                    </div>
                    <p className="mt-1 text-sm font-medium">{q.prompt}</p>
                  </div>

                  <div className="flex shrink-0 items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() =>
                        void onUpdateQuestion(q.id, { mastered: !q.mastered })
                      }
                      aria-label={
                        q.mastered
                          ? tr("Desmarcar dominada", "Unmark mastered")
                          : tr("Marcar dominada", "Mark mastered")
                      }
                      className={`flex h-9 w-9 items-center justify-center rounded-lg border ${
                        q.mastered
                          ? "border-[var(--accent-ok)] bg-[var(--accent-ok)]/15 text-[var(--accent-ok)]"
                          : "border-[var(--border)] bg-[var(--surface2)] text-[var(--text-muted)]"
                      }`}
                    >
                      <Star className={`h-4 w-4 ${q.mastered ? "fill-current" : ""}`} />
                    </button>
                    <button
                      type="button"
                      onClick={() => openEditor(q)}
                      aria-label={tr("Editar pregunta", "Edit question")}
                      className="flex h-9 w-9 items-center justify-center rounded-lg border border-[var(--border)] bg-[var(--surface2)] text-[var(--text)] hover:border-[var(--primary)]"
                    >
                      <Edit3 className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        const res = await askDialog({
                          title: tr("Eliminar pregunta", "Delete question"),
                          message: tr(
                            "¿Seguro que deseas eliminar esta pregunta del banco?",
                            "Are you sure you want to delete this question from the bank?"
                          ),
                          confirmLabel: tr("Eliminar", "Delete"),
                          danger: true,
                        });
                        if (res.action === "confirm") {
                          await onDeleteQuestion(q.id);
                        }
                      }}
                      aria-label={tr("Eliminar pregunta", "Delete question")}
                      className="flex h-9 w-9 items-center justify-center rounded-lg border border-[var(--border)] bg-[var(--surface2)] text-[var(--accent-bad)] hover:border-[var(--accent-bad)]"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                </article>
              );
            })
          )}
        </div>
        {filtered.length > visibleLimit && (
          <div className="mt-4 flex flex-col items-center gap-2 border-t border-[var(--border-subtle)] pt-4">
            <p className="text-xs text-[var(--text-muted)] tabular-nums">
              {tr(
                `Mostrando ${visibleLimit} de ${filtered.length} preguntas`,
                `Showing ${visibleLimit} of ${filtered.length} questions`
              )}
            </p>
            <button
              type="button"
              onClick={() => setVisibleLimit((prev) => prev + 80)}
              className="inline-flex min-h-[40px] items-center justify-center rounded-xl border border-[var(--border)] bg-[var(--surface2)] px-4 text-xs font-semibold text-[var(--text)] transition-colors hover:border-[var(--primary)]"
            >
              {tr(
                `Mostrar más (${Math.min(80, filtered.length - visibleLimit)} más)`,
                `Show more (${Math.min(80, filtered.length - visibleLimit)} more)`
              )}
            </button>
          </div>
        )}
      </section>

      {/* Editor manual de pregunta */}
      {editorOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-3 sm:p-5 backdrop-blur-[2px]"
          role="dialog"
          aria-modal="true"
        >
          <div className="flex max-h-[92dvh] w-full max-w-2xl flex-col rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold">
                {editingId
                  ? tr("Editar pregunta", "Edit question")
                  : tr("Nueva pregunta", "New question")}
              </h2>
              <button
                type="button"
                onClick={() => setEditorOpen(false)}
                className="flex h-9 w-9 items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--surface2)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 flex-1 space-y-3 overflow-y-auto pr-1">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div>
                  <label className="mb-1 block text-xs font-semibold text-[var(--text-muted)]">
                    {tr("Tipo", "Type")}
                  </label>
                  <select
                    value={qType}
                    onChange={(e) => {
                      const t = e.target.value as QuestionType;
                      setQType(t);
                      if (t === "tf") {
                        setQOpts(
                          editingId &&
                            /^true$/i.test(String(qOpts[0] || "").trim())
                            ? ["True", "False"]
                            : editingId &&
                                /^verdadero$/i.test(String(qOpts[0] || "").trim())
                              ? ["Verdadero", "Falso"]
                              : lang === "en"
                                ? ["True", "False"]
                                : ["Verdadero", "Falso"]
                        );
                        setQCorrect([0]);
                      } else if (qOpts.length < 3) {
                        setQOpts(["", "", "", ""]);
                        setQCorrect([0]);
                      }
                    }}
                    className="min-h-[40px] w-full rounded-xl border border-[var(--border)] bg-[var(--surface2)] px-2.5 text-sm"
                  >
                    <option value="single">{tr("Opción única", "Single choice")}</option>
                    <option value="tf">{tr("Verdadero / Falso", "True / False")}</option>
                    <option value="multi">{tr("Selección múltiple", "Multiple choice")}</option>
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-[var(--text-muted)]">
                    {tr("Origen", "Origin")}
                  </label>
                  <select
                    value={qOrigin}
                    onChange={(e) => setQOrigin(e.target.value as QuestionOrigin)}
                    className="min-h-[40px] w-full rounded-xl border border-[var(--border)] bg-[var(--surface2)] px-2.5 text-sm"
                  >
                    <option value="official">{tr("Oficial", "Official")}</option>
                    <option value="variant">{tr("Variante", "Variant")}</option>
                    <option value="extra">Extra</option>
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-[var(--text-muted)]">
                    {tr("Confianza", "Confidence")}
                  </label>
                  <select
                    value={qConf}
                    onChange={(e) => setQConf(e.target.value as ConfidenceLevel)}
                    className="min-h-[40px] w-full rounded-xl border border-[var(--border)] bg-[var(--surface2)] px-2.5 text-sm"
                  >
                    <option value="high">{tr("Alta", "High")}</option>
                    <option value="low">{tr("Dudosa", "Low")}</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div>
                  <label className="mb-1 block text-xs font-semibold text-[var(--text-muted)]">
                    {tr("Bloque", "Block")}
                  </label>
                  <select
                    value={qBlock}
                    onChange={(e) => {
                      setQBlock(e.target.value);
                      setQTopic("unclassified");
                    }}
                    className="min-h-[40px] w-full rounded-xl border border-[var(--border)] bg-[var(--surface2)] px-2.5 text-sm"
                  >
                    <option value="">{tr("Sin clasificar", "Unclassified")}</option>
                    {blocks.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-[var(--text-muted)]">
                    {tr("Tema", "Topic")}
                  </label>
                  <select
                    value={qTopic}
                    onChange={(e) => setQTopic(e.target.value)}
                    className="min-h-[40px] w-full rounded-xl border border-[var(--border)] bg-[var(--surface2)] px-2.5 text-sm"
                  >
                    <option value="unclassified">{tr("Sin tema", "No topic")}</option>
                    {topics
                      .filter((t) => !qBlock || t.blockId === qBlock)
                      .map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.name}
                        </option>
                      ))}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-[var(--text-muted)]">
                    {tr("Concepto clave", "Key concept")}
                  </label>
                  <input
                    type="text"
                    value={qConcept}
                    onChange={(e) => setQConcept(e.target.value)}
                    placeholder={tr("Ej: Regla de Shannon", "E.g. Shannon's law")}
                    className="min-h-[40px] w-full rounded-xl border border-[var(--border)] bg-[var(--surface2)] px-3 text-sm"
                  />
                </div>
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-[var(--text-muted)]">
                  {tr("Enunciado", "Prompt")}
                </label>
                <textarea
                  rows={3}
                  value={qPrompt}
                  onChange={(e) => setQPrompt(e.target.value)}
                  className="w-full rounded-xl border border-[var(--border)] bg-[var(--surface2)] p-3 text-sm"
                />
              </div>

              <div>
                <div className="mb-1.5 flex items-center justify-between">
                  <span className="text-xs font-semibold text-[var(--text-muted)]">
                    {tr("Opciones (marca la correcta)", "Options (mark the correct one)")}
                  </span>
                  {qType !== "tf" && (
                    <div className="flex gap-1.5">
                      <button
                        type="button"
                        disabled={qOpts.length >= 6}
                        onClick={() => setQOpts([...qOpts, ""])}
                        className="rounded-md border border-[var(--border)] bg-[var(--surface2)] px-2 py-1 text-xs font-semibold disabled:opacity-40"
                      >
                        {tr("+ Opción", "+ Option")}
                      </button>
                      <button
                        type="button"
                        disabled={qOpts.length <= 2}
                        onClick={() => {
                          const next = qOpts.slice(0, -1);
                          setQOpts(next);
                          setQCorrect(qCorrect.filter((i) => i < next.length));
                        }}
                        className="rounded-md border border-[var(--border)] bg-[var(--surface2)] px-2 py-1 text-xs font-semibold disabled:opacity-40"
                      >
                        {tr("− Opción", "− Option")}
                      </button>
                    </div>
                  )}
                </div>

                {qType === "tf" ? (
                  <div className="flex gap-3">
                    {[0, 1].map((idx) => (
                      <label
                        key={idx}
                        className="flex min-h-[42px] flex-1 cursor-pointer items-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface2)] px-3 text-sm font-medium"
                      >
                        <input
                          type="radio"
                          checked={qCorrect[0] === idx}
                          onChange={() => setQCorrect([idx])}
                        />
                        <span>
                          {/^true$/i.test(String(qOpts[0] || "").trim()) &&
                          /^false$/i.test(String(qOpts[1] || "").trim())
                            ? idx === 0
                              ? "True"
                              : "False"
                            : idx === 0
                              ? "Verdadero"
                              : "Falso"}
                        </span>
                      </label>
                    ))}
                  </div>
                ) : (
                  <div className="space-y-2">
                    {qOpts.map((opt, i) => (
                      <div key={i} className="flex items-center gap-2">
                        <input
                          type={qType === "multi" ? "checkbox" : "radio"}
                          name="qe-correct"
                          checked={qCorrect.includes(i)}
                          onChange={() => {
                            if (qType === "multi") {
                              setQCorrect((prev) =>
                                prev.includes(i)
                                  ? prev.filter((x) => x !== i)
                                  : [...prev, i]
                              );
                            } else {
                              setQCorrect([i]);
                            }
                          }}
                        />
                        <span className="w-5 font-mono text-xs font-bold text-[var(--text-muted)]">
                          {LETTERS[i]}
                        </span>
                        <input
                          type="text"
                          value={opt}
                          onChange={(e) => {
                            const next = [...qOpts];
                            next[i] = e.target.value;
                            setQOpts(next);
                          }}
                          className="min-h-[38px] flex-1 rounded-xl border border-[var(--border)] bg-[var(--surface2)] px-3 text-sm"
                        />
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="space-y-2">
                <label className="block text-xs font-semibold text-[var(--text-muted)]">
                  {tr(
                    "Imagen de la biblioteca, gráfica o texto visual (opcional)",
                    "Library image, chart, or visual text (optional)"
                  )}
                </label>
                {figures.length > 0 && (
                  <select
                    value={(() => {
                      const p = parseVisualText(qVisual);
                      if (p.mode === "structured" && p.spec.type === "figure") {
                        return p.spec.figureId;
                      }
                      if (p.mode === "structured") return "__generated__";
                      return "";
                    })()}
                    onChange={(e) => {
                      const val = e.target.value;
                      if (val === "__generated__") return;
                      if (!val) {
                        setQVisual("");
                        return;
                      }
                      const fig = figures.find((f) => f.id === val);
                      if (fig) {
                        setQVisual(
                          serializeVisualSpec({
                            type: "figure",
                            figureId: fig.id,
                            title: fig.title,
                            ...(fig.caption ? { caption: fig.caption } : {}),
                            kind: fig.kind,
                            role: fig.role,
                            pageNumber: fig.pageNumber,
                            sourceFileName: fig.sourceFileName,
                          })
                        );
                      }
                    }}
                    className="min-h-[38px] w-full rounded-xl border border-[var(--border)] bg-[var(--surface2)] px-2.5 text-xs"
                  >
                    <option value="">{tr("Sin figura vinculada", "No linked figure")}</option>
                    {parseVisualText(qVisual).mode === "structured" &&
                      (parseVisualText(qVisual) as { mode: "structured"; spec: { type: string } }).spec.type !== "figure" && (
                        <option value="__generated__">
                          {tr(
                            "Gráfica / tabla generada por IA (se conserva)",
                            "AI-generated chart / table (kept)"
                          )}
                        </option>
                      )}
                    {figures.map((f) => (
                      <option key={f.id} value={f.id}>
                        [{f.role === "theory" ? tr("Teoría", "Theory") : tr("Examen", "Exam")} p.{f.pageNumber}]{" "}
                        {f.title}
                      </option>
                    ))}
                  </select>
                )}
                {qVisual.trim() && (
                  <QuestionVisual visualText={qVisual} compact />
                )}
                {parseVisualText(qVisual).mode !== "structured" && (
                  <textarea
                    rows={2}
                    value={qVisual}
                    onChange={(e) => setQVisual(e.target.value)}
                    placeholder={tr(
                      "Texto plano, tabla ASCII o código opcional…",
                      "Optional plain text, ASCII table, or code…"
                    )}
                    className="w-full rounded-xl border border-[var(--border)] bg-[var(--surface2)] p-2.5 font-mono text-xs"
                  />
                )}
                {parseVisualText(qVisual).mode === "structured" && (
                  <div className="flex justify-end">
                    <button
                      type="button"
                      onClick={() => setQVisual("")}
                      className="text-xs font-semibold text-[var(--accent-bad)] hover:underline"
                    >
                      {tr("Quitar apoyo visual", "Remove visual")}
                    </button>
                  </div>
                )}
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-[var(--text-muted)]">
                  {tr("Explicación", "Explanation")}
                </label>
                <textarea
                  rows={2}
                  value={qExp}
                  onChange={(e) => setQExp(e.target.value)}
                  className="w-full rounded-xl border border-[var(--border)] bg-[var(--surface2)] p-2.5 text-sm"
                />
              </div>

              {editorErr && (
                <p className="text-xs font-semibold text-[var(--accent-bad)]">
                  {editorErr}
                </p>
              )}
            </div>

            <div className="mt-4 flex justify-end gap-2 border-t border-[var(--border-subtle)] pt-3">
              <button
                type="button"
                onClick={() => setEditorOpen(false)}
                className="min-h-[42px] rounded-xl border border-[var(--border)] bg-[var(--surface2)] px-4 text-xs font-semibold"
              >
                {tr("Cancelar", "Cancel")}
              </button>
              <button
                type="button"
                onClick={() => void handleSaveEditor()}
                className="min-h-[42px] rounded-xl bg-[var(--primary)] px-4 text-xs font-bold text-white hover:bg-[var(--primary-hover)]"
              >
                {tr("Guardar pregunta", "Save question")}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
