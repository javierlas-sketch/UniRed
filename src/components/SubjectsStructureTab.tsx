import { useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  Copy,
  Edit3,
  FolderPlus,
  GitMerge,
  MoveRight,
  Plus,
  Trash2,
  X,
} from "lucide-react";
import { normText } from "../lib/quizEngine";
import { useLanguage } from "../i18n";
import type {
  Block,
  BlockDoc,
  Question,
  Subject,
  SubjectDoc,
  Topic,
} from "../types";

interface SubjectsStructureTabProps {
  subjects: Subject[];
  activeSubject: Subject;
  blocks: Block[];
  topics: Topic[];
  questions: Question[];
  onActivateSubject: (id: string) => void;
  onCreateSubject: (data: SubjectDoc) => Promise<void>;
  onUpdateSubject: (id: string, patch: Partial<SubjectDoc>) => Promise<void>;
  onDuplicateSubject: (id: string) => Promise<void>;
  onDeleteSubject: (id: string) => Promise<void>;
  onAddBlock: (data: BlockDoc) => Promise<void>;
  onUpdateBlock: (id: string, patch: Partial<BlockDoc>) => Promise<void>;
  onReorderBlocks: (reordered: Block[]) => Promise<void>;
  onDeleteBlock: (id: string) => Promise<void>;
  onAddTopic: (blockId: string, name: string) => Promise<void>;
  onRenameTopic: (id: string, name: string) => Promise<void>;
  onMoveTopic: (id: string, targetBlockId: string) => Promise<void>;
  onMergeTopic: (srcId: string, dstId: string) => Promise<void>;
  onDeleteTopic: (id: string) => Promise<void>;
  askDialog: (cfg: {
    title: string;
    message: string;
    confirmLabel?: string;
    danger?: boolean;
    inputLabel?: string;
    inputDefault?: string;
    inputPlaceholder?: string;
    selectLabel?: string;
    selectOptions?: Array<{ value: string; label: string }>;
    selectDefault?: string;
  }) => Promise<{ action: "confirm" | "secondary" | "cancel"; inputValue: string; selectValue: string }>;
}

const DEFAULT_COLORS = [
  "#38BDF8",
  "#2DD4BF",
  "#C084FC",
  "#F59E0B",
  "#22C55E",
  "#6366F1",
];

export function SubjectsStructureTab(props: SubjectsStructureTabProps) {
  const {
    subjects,
    activeSubject,
    blocks,
    topics,
    questions,
    askDialog,
  } = props;
  const { tr } = useLanguage();

  const [editingSubj, setEditingSubj] = useState<Subject | "new" | null>(null);
  const [formName, setFormName] = useState("");
  const [formDesc, setFormDesc] = useState("");
  const [formCount, setFormCount] = useState(10);
  const [formTime, setFormTime] = useState(15);
  const [formPass, setFormPass] = useState(5);
  const [formPen, setFormPen] = useState(0.3333);
  const [formOpts, setFormOpts] = useState(4);
  const [formMix, setFormMix] = useState(50);

  // Sección y bloques desplegables para ahorrar espacio vertical
  const [blocksSectionOpen, setBlocksSectionOpen] = useState(false);
  const [expandedBlockIds, setExpandedBlockIds] = useState<Set<string>>(
    () => new Set()
  );
  const [dupWarning, setDupWarning] = useState<string | null>(null);

  const toggleBlockOpen = (blockId: string) => {
    setExpandedBlockIds((prev) => {
      const next = new Set(prev);
      if (next.has(blockId)) next.delete(blockId);
      else next.add(blockId);
      return next;
    });
  };

  const openSubjectModal = (target: Subject | "new") => {
    setEditingSubj(target);
    if (target === "new") {
      setFormName("");
      setFormDesc("");
      setFormCount(10);
      setFormTime(15);
      setFormPass(5);
      setFormPen(0.3333);
      setFormOpts(4);
      setFormMix(50);
    } else {
      setFormName(target.name);
      setFormDesc(target.desc);
      setFormCount(target.examCount);
      setFormTime(target.examTimeMin);
      setFormPass(target.passScore);
      setFormPen(Number(target.penalty.toFixed(4)));
      setFormOpts(target.defaultOptsCount);
      setFormMix(target.officialPct);
    }
  };

  const submitSubjectModal = async () => {
    const name = formName.trim();
    if (!name) return;
    if (editingSubj === "new") {
      await props.onCreateSubject({
        name,
        desc: formDesc.trim(),
        examCount: Math.max(1, formCount),
        examTimeMin: Math.max(0, formTime),
        passScore: Math.max(0, Math.min(10, formPass)),
        penalty: Math.max(0, formPen),
        defaultOptsCount: formOpts,
        officialPct: Math.max(0, Math.min(100, formMix)),
        studyLen: 10,
        studyPenalty: 0,
        streak: 0,
        bestStreak: 0,
        totalSolved: 0,
        hasProceduralBank: false,
      });
    } else if (editingSubj) {
      await props.onUpdateSubject(editingSubj.id, {
        name,
        desc: formDesc.trim(),
        examCount: Math.max(1, formCount),
        examTimeMin: Math.max(0, formTime),
        passScore: Math.max(0, Math.min(10, formPass)),
        penalty: Math.max(0, formPen),
        defaultOptsCount: formOpts,
        officialPct: Math.max(0, Math.min(100, formMix)),
      });
    }
    setEditingSubj(null);
  };

  const sortedBlocks = [...blocks].sort((a, b) => a.orderIndex - b.orderIndex);

  const moveBlock = async (idx: number, dir: -1 | 1) => {
    const next = [...sortedBlocks];
    const target = idx + dir;
    if (target < 0 || target >= next.length) return;
    [next[idx], next[target]] = [next[target], next[idx]];
    const reindexed = next.map((b, i) => ({ ...b, orderIndex: i + 1 }));
    await props.onReorderBlocks(reindexed);
  };

  return (
    <div className="space-y-6">
      {/* Asignaturas */}
      <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-base font-bold">{tr("Asignaturas", "Subjects")}</h2>
          <button
            type="button"
            onClick={() => openSubjectModal("new")}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-[var(--primary)] px-3.5 text-xs font-bold text-white hover:bg-[var(--primary-hover)] whitespace-nowrap"
          >
            <Plus className="h-4 w-4" />
            <span>{tr("Nueva asignatura", "New subject")}</span>
          </button>
        </div>

        <div className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-2">
          {subjects.map((s) => {
            const isAct = s.id === activeSubject.id;
            return (
              <div
                key={s.id}
                className={`rounded-xl border p-4 ${
                  isAct
                    ? "border-[var(--primary)] bg-[var(--primary)]/5"
                    : "border-[var(--border)] bg-[var(--surface2)]"
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <h3 className="truncate text-sm font-bold">{s.name}</h3>
                    <p className="mt-0.5 text-xs text-[var(--text-muted)] line-clamp-2">
                      {s.desc || tr("Sin descripción", "No description")}
                    </p>
                  </div>
                  {isAct && (
                    <span className="shrink-0 text-xs font-bold text-[var(--primary)]">
                      {tr("Activa", "Active")}
                    </span>
                  )}
                </div>

                <p className="mt-2.5 text-xs text-[var(--text-muted)] tabular-nums">
                  {s.examCount} {tr("preg./ex.", "q./exam")} · {s.examTimeMin || "∞"} min ·{" "}
                  {tr("Aprobado", "Pass")} {s.passScore} · {tr("Racha", "Streak")} {s.streak}
                </p>

                <div className="mt-3 flex flex-wrap gap-1.5">
                  {!isAct && (
                    <button
                      type="button"
                      onClick={() => props.onActivateSubject(s.id)}
                      className="min-h-[34px] rounded-lg bg-[var(--primary)] px-3 text-xs font-semibold text-white whitespace-nowrap"
                    >
                      {tr("Activar", "Activate")}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => openSubjectModal(s)}
                    className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 text-xs font-semibold hover:border-[var(--primary)] whitespace-nowrap"
                  >
                    <Edit3 className="h-3.5 w-3.5" />
                    <span>{tr("Editar", "Edit")}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void props.onDuplicateSubject(s.id)}
                    className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 text-xs font-semibold hover:border-[var(--primary)] whitespace-nowrap"
                  >
                    <Copy className="h-3.5 w-3.5" />
                    <span>{tr("Duplicar", "Duplicate")}</span>
                  </button>
                  <button
                    type="button"
                    disabled={subjects.length <= 1}
                    onClick={async () => {
                      const res = await askDialog({
                        title: tr("Eliminar asignatura", "Delete subject"),
                        message: tr(
                          `¿Seguro que quieres eliminar «${s.name}» junto con todos sus bloques, temas, preguntas, archivos e historial?`,
                          `Are you sure you want to delete “${s.name}” along with all its blocks, topics, questions, files, and history?`
                        ),
                        confirmLabel: tr("Eliminar", "Delete"),
                        danger: true,
                      });
                      if (res.action === "confirm") {
                        await props.onDeleteSubject(s.id);
                      }
                    }}
                    className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 text-xs font-semibold text-[var(--accent-bad)] hover:border-[var(--accent-bad)] disabled:opacity-40 whitespace-nowrap"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    <span>{tr("Borrar", "Delete")}</span>
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* Bloques y Temas (desplegable) */}
      <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <button
            type="button"
            aria-expanded={blocksSectionOpen}
            onClick={() => setBlocksSectionOpen((prev) => !prev)}
            className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
          >
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-[var(--border)] bg-[var(--surface2)] text-[var(--text-muted)]">
              {blocksSectionOpen ? (
                <ChevronDown className="h-4 w-4" />
              ) : (
                <ChevronRight className="h-4 w-4" />
              )}
            </span>
            <div className="min-w-0">
              <h2 className="text-base font-bold">
                {tr("Bloques y temas", "Blocks & topics")}
              </h2>
              <p className="truncate text-xs text-[var(--text-muted)] tabular-nums">
                {activeSubject.name} ·{" "}
                {tr(
                  `${sortedBlocks.length} bloque${sortedBlocks.length === 1 ? "" : "s"}`,
                  `${sortedBlocks.length} block${sortedBlocks.length === 1 ? "" : "s"}`
                )}{" "}
                ·{" "}
                {tr(
                  `${topics.length} tema${topics.length === 1 ? "" : "s"}`,
                  `${topics.length} topic${topics.length === 1 ? "" : "s"}`
                )}
              </p>
            </div>
          </button>

          <div className="flex flex-wrap items-center gap-2">
            {blocksSectionOpen && sortedBlocks.length > 1 && (
              <button
                type="button"
                onClick={() => {
                  const allOpen = sortedBlocks.every((b) =>
                    expandedBlockIds.has(b.id)
                  );
                  setExpandedBlockIds(
                    allOpen ? new Set() : new Set(sortedBlocks.map((b) => b.id))
                  );
                }}
                className="min-h-[38px] rounded-xl border border-[var(--border)] bg-[var(--surface2)] px-3 text-xs font-semibold text-[var(--text-muted)] hover:border-[var(--primary)] hover:text-[var(--text)] whitespace-nowrap"
              >
                {sortedBlocks.every((b) => expandedBlockIds.has(b.id))
                  ? tr("Contraer todos", "Collapse all")
                  : tr("Expandir todos", "Expand all")}
              </button>
            )}
            <button
              type="button"
              onClick={async () => {
                const res = await askDialog({
                  title: tr("Nuevo bloque", "New block"),
                  message: tr(
                    "Escribe el nombre del bloque o unidad:",
                    "Enter the name of the block or unit:"
                  ),
                  inputLabel: tr("Nombre del bloque", "Block name"),
                  inputPlaceholder: tr(
                    "Ej: Bloque 1 · Fundamentos",
                    "E.g. Unit 1 · Fundamentals"
                  ),
                  confirmLabel: tr("Añadir bloque", "Add block"),
                });
                if (res.action === "confirm" && res.inputValue) {
                  const cleanName = res.inputValue.trim();
                  const key = normText(cleanName);
                  const exists = sortedBlocks.find(
                    (b) => normText(b.name) === key
                  );
                  if (exists) {
                    setDupWarning(
                      tr(
                        `Ya existe un bloque llamado «${exists.name}». Usa un nombre distinto.`,
                        `A block named “${exists.name}” already exists. Use a different name.`
                      )
                    );
                    setBlocksSectionOpen(true);
                    return;
                  }
                  setDupWarning(null);
                  const maxOrd = sortedBlocks.reduce(
                    (m, b) => Math.max(m, b.orderIndex),
                    0
                  );
                  await props.onAddBlock({
                    name: cleanName,
                    colorHex:
                      DEFAULT_COLORS[sortedBlocks.length % DEFAULT_COLORS.length],
                    orderIndex: maxOrd + 1,
                  });
                  setBlocksSectionOpen(true);
                }
              }}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl bg-[var(--primary)] px-3.5 text-xs font-bold text-white hover:bg-[var(--primary-hover)] whitespace-nowrap"
            >
              <FolderPlus className="h-4 w-4" />
              <span>{tr("Añadir bloque", "Add block")}</span>
            </button>
          </div>
        </div>

        {dupWarning && (
          <div className="mt-3 flex items-center justify-between gap-2 rounded-xl border border-[var(--accent-amber)]/60 bg-[var(--accent-amber)]/10 px-3.5 py-2 text-xs text-[var(--accent-amber)]">
            <span>{dupWarning}</span>
            <button
              type="button"
              onClick={() => setDupWarning(null)}
              className="shrink-0 p-1 hover:text-[var(--text)]"
              aria-label={tr("Cerrar aviso", "Dismiss warning")}
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {blocksSectionOpen && (
          sortedBlocks.length === 0 ? (
            <p className="mt-4 border-t border-[var(--border-subtle)] pt-4 text-sm text-[var(--text-muted)]">
              {tr(
                "No hay bloques creados. Añade uno manualmente o usa la subpestaña ",
                "No blocks created yet. Add one manually or use the "
              )}
              <strong>{tr("Archivos e IA", "Files & AI")}</strong>
              {tr(
                " para detectarlos desde tus apuntes.",
                " tab to detect them from your notes."
              )}
            </p>
          ) : (
            <div className="mt-4 space-y-2.5 border-t border-[var(--border-subtle)] pt-4">
              {sortedBlocks.map((blk, bi) => {
                const bTopics = topics.filter((t) => t.blockId === blk.id);
                const bCount = questions.filter((q) => q.blockId === blk.id).length;
                const isOpen = expandedBlockIds.has(blk.id);
                return (
                  <div
                    key={blk.id}
                    className="rounded-xl border border-[var(--border)] bg-[var(--surface2)]"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5">
                      <button
                        type="button"
                        aria-expanded={isOpen}
                        onClick={() => toggleBlockOpen(blk.id)}
                        className="flex min-w-0 flex-1 items-center gap-2 text-left"
                      >
                        <span className="text-[var(--text-muted)]">
                          {isOpen ? (
                            <ChevronDown className="h-4 w-4 shrink-0" />
                          ) : (
                            <ChevronRight className="h-4 w-4 shrink-0" />
                          )}
                        </span>
                        <span
                          className="h-3 w-3 shrink-0 rounded-full"
                          style={{ backgroundColor: blk.colorHex }}
                        />
                        <span className="truncate text-sm font-bold">
                          {blk.name}
                        </span>
                        <span className="shrink-0 text-xs text-[var(--text-muted)] tabular-nums">
                          {bTopics.length} t. · {bCount} {tr("preg.", "q.")}
                        </span>
                      </button>

                      {isOpen && (
                        <div className="flex flex-wrap items-center gap-1.5">
                          <input
                            type="color"
                            aria-label={tr(`Color de ${blk.name}`, `Color for ${blk.name}`)}
                            value={blk.colorHex}
                            onChange={(e) =>
                              void props.onUpdateBlock(blk.id, {
                                colorHex: e.target.value,
                              })
                            }
                            className="h-7 w-7 cursor-pointer rounded border-0 bg-transparent"
                          />
                      <button
                        type="button"
                        disabled={bi === 0}
                        onClick={() => void moveBlock(bi, -1)}
                        aria-label={tr("Subir bloque", "Move block up")}
                        className="flex h-8 w-8 items-center justify-center rounded-lg border border-[var(--border)] bg-[var(--surface)] disabled:opacity-40"
                      >
                        <ArrowUp className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={bi === sortedBlocks.length - 1}
                        onClick={() => void moveBlock(bi, 1)}
                        aria-label={tr("Bajar bloque", "Move block down")}
                        className="flex h-8 w-8 items-center justify-center rounded-lg border border-[var(--border)] bg-[var(--surface)] disabled:opacity-40"
                      >
                        <ArrowDown className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={async () => {
                          const res = await askDialog({
                            title: tr("Renombrar bloque", "Rename block"),
                            message: tr(
                              "Introduce el nuevo nombre del bloque:",
                              "Enter the new block name:"
                            ),
                            inputLabel: tr("Nombre", "Name"),
                            inputDefault: blk.name,
                            confirmLabel: tr("Guardar", "Save"),
                          });
                          if (res.action === "confirm" && res.inputValue) {
                            const cleanName = res.inputValue.trim();
                            const exists = sortedBlocks.find(
                              (b) =>
                                b.id !== blk.id &&
                                normText(b.name) === normText(cleanName)
                            );
                            if (exists) {
                              setDupWarning(
                                tr(
                                  `Ya existe otro bloque llamado «${exists.name}».`,
                                  `Another block named “${exists.name}” already exists.`
                                )
                              );
                              return;
                            }
                            setDupWarning(null);
                            await props.onUpdateBlock(blk.id, {
                              name: cleanName,
                            });
                          }
                        }}
                        className="min-h-[32px] rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 text-xs font-semibold whitespace-nowrap"
                      >
                        {tr("Renombrar", "Rename")}
                      </button>
                      <button
                        type="button"
                        onClick={async () => {
                          const res = await askDialog({
                            title: tr("Nuevo tema", "New topic"),
                            message: tr(
                              `Añadir un tema dentro de «${blk.name}»:`,
                              `Add a topic inside “${blk.name}”:`
                            ),
                            inputLabel: tr("Nombre del tema", "Topic name"),
                            inputPlaceholder: tr(
                              "Ej: Direccionamiento IPv6",
                              "E.g. IPv6 addressing"
                            ),
                            confirmLabel: tr("Crear tema", "Create topic"),
                          });
                          if (res.action === "confirm" && res.inputValue) {
                            const cleanName = res.inputValue.trim();
                            const exists = bTopics.find(
                              (tp) => normText(tp.name) === normText(cleanName)
                            );
                            if (exists) {
                              setDupWarning(
                                tr(
                                  `Ya existe un tema llamado «${exists.name}» dentro de «${blk.name}».`,
                                  `A topic named “${exists.name}” already exists in “${blk.name}”.`
                                )
                              );
                              return;
                            }
                            setDupWarning(null);
                            await props.onAddTopic(blk.id, cleanName);
                          }
                        }}
                        className="min-h-[32px] rounded-lg bg-[var(--primary)] px-2.5 text-xs font-semibold text-white whitespace-nowrap"
                      >
                        {tr("+ Tema", "+ Topic")}
                      </button>
                      <button
                        type="button"
                        onClick={async () => {
                          const res = await askDialog({
                            title: tr("Borrar bloque", "Delete block"),
                            message: bCount
                              ? tr(
                                  `Hay ${bCount} pregunta(s) en este bloque. Si lo eliminas pasarán a «Sin clasificar».`,
                                  `There are ${bCount} question(s) in this block. Deleting it moves them to “Unclassified”.`
                                )
                              : tr(
                                  "¿Eliminar este bloque y sus temas?",
                                  "Delete this block and its topics?"
                                ),
                            confirmLabel: tr("Borrar bloque", "Delete block"),
                            danger: true,
                          });
                          if (res.action === "confirm") {
                            await props.onDeleteBlock(blk.id);
                          }
                        }}
                        className="min-h-[32px] rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 text-xs font-semibold text-[var(--accent-bad)] hover:border-[var(--accent-bad)] whitespace-nowrap"
                      >
                        {tr("Borrar", "Delete")}
                      </button>
                    </div>
                      )}
                  </div>

                  {isOpen && (
                  <div className="divide-y divide-[var(--border-subtle)] border-t border-[var(--border-subtle)] px-3.5 pb-2 pt-1">
                    {bTopics.length === 0 ? (
                      <p className="py-2 text-xs text-[var(--text-muted)]">
                        {tr("Sin temas en este bloque.", "No topics in this block.")}
                      </p>
                    ) : (
                      bTopics.map((t) => {
                        const tCount = questions.filter(
                          (q) => q.topicId === t.id
                        ).length;
                        return (
                          <div
                            key={t.id}
                            className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-xs"
                          >
                            <div>
                              <span className="font-semibold text-[var(--text)]">
                                {t.name}
                              </span>
                              <span className="ml-2 text-[var(--text-muted)] tabular-nums">
                                {tCount} {tr("preg.", "q.")}
                              </span>
                            </div>
                            <div className="flex flex-wrap gap-1.5">
                              <button
                                type="button"
                                onClick={async () => {
                                  const res = await askDialog({
                                    title: tr("Renombrar tema", "Rename topic"),
                                    message: tr("Nuevo nombre del tema:", "New topic name:"),
                                    inputLabel: tr("Nombre", "Name"),
                                    inputDefault: t.name,
                                    confirmLabel: tr("Guardar", "Save"),
                                  });
                                  if (res.action === "confirm" && res.inputValue) {
                                    const cleanName = res.inputValue.trim();
                                    const exists = bTopics.find(
                                      (tp) =>
                                        tp.id !== t.id &&
                                        normText(tp.name) === normText(cleanName)
                                    );
                                    if (exists) {
                                      setDupWarning(
                                        tr(
                                          `Ya existe otro tema llamado «${exists.name}» en «${blk.name}».`,
                                          `Another topic named “${exists.name}” already exists in “${blk.name}”.`
                                        )
                                      );
                                      return;
                                    }
                                    setDupWarning(null);
                                    await props.onRenameTopic(t.id, cleanName);
                                  }
                                }}
                                className="min-h-[30px] rounded-md border border-[var(--border)] bg-[var(--surface)] px-2 font-medium hover:border-[var(--primary)] whitespace-nowrap"
                              >
                                {tr("Renombrar", "Rename")}
                              </button>
                              <button
                                type="button"
                                disabled={sortedBlocks.length < 2}
                                onClick={async () => {
                                  const res = await askDialog({
                                    title: tr(`Mover «${t.name}»`, `Move “${t.name}”`),
                                    message: tr(
                                      "Sus preguntas se moverán también al bloque destino:",
                                      "Its questions will also move to the destination block:"
                                    ),
                                    selectLabel: tr("Bloque destino", "Destination block"),
                                    selectOptions: sortedBlocks.map((b) => ({
                                      value: b.id,
                                      label: b.name,
                                    })),
                                    selectDefault: t.blockId,
                                    confirmLabel: tr("Mover", "Move"),
                                  });
                                  if (
                                    res.action === "confirm" &&
                                    res.selectValue &&
                                    res.selectValue !== t.blockId
                                  ) {
                                    await props.onMoveTopic(
                                      t.id,
                                      res.selectValue
                                    );
                                  }
                                }}
                                className="inline-flex min-h-[30px] items-center gap-1 rounded-md border border-[var(--border)] bg-[var(--surface)] px-2 font-medium hover:border-[var(--primary)] disabled:opacity-40 whitespace-nowrap"
                              >
                                <MoveRight className="h-3 w-3" />
                                <span>{tr("Mover", "Move")}</span>
                              </button>
                              <button
                                type="button"
                                disabled={topics.length < 2}
                                onClick={async () => {
                                  const others = topics.filter(
                                    (x) => x.id !== t.id
                                  );
                                  const res = await askDialog({
                                    title: tr(`Fusionar «${t.name}»`, `Merge “${t.name}”`),
                                    message: tr(
                                      "Todas sus preguntas pasarán al tema elegido y este se eliminará.",
                                      "All its questions will move to the chosen topic and this one will be deleted."
                                    ),
                                    selectLabel: tr("Tema destino", "Destination topic"),
                                    selectOptions: others.map((o) => ({
                                      value: o.id,
                                      label: o.name,
                                    })),
                                    confirmLabel: tr("Fusionar", "Merge"),
                                  });
                                  if (
                                    res.action === "confirm" &&
                                    res.selectValue
                                  ) {
                                    await props.onMergeTopic(
                                      t.id,
                                      res.selectValue
                                    );
                                  }
                                }}
                                className="inline-flex min-h-[30px] items-center gap-1 rounded-md border border-[var(--border)] bg-[var(--surface)] px-2 font-medium hover:border-[var(--primary)] disabled:opacity-40 whitespace-nowrap"
                              >
                                <GitMerge className="h-3 w-3" />
                                <span>{tr("Fusionar", "Merge")}</span>
                              </button>
                              <button
                                type="button"
                                onClick={async () => {
                                  const res = await askDialog({
                                    title: tr("Eliminar tema", "Delete topic"),
                                    message: tr(
                                      `¿Eliminar «${t.name}»? Sus preguntas pasarán a «Sin clasificar» dentro de su bloque.`,
                                      `Delete “${t.name}”? Its questions will become unclassified within this block.`
                                    ),
                                    confirmLabel: tr("Eliminar", "Delete"),
                                    danger: true,
                                  });
                                  if (res.action === "confirm") {
                                    await props.onDeleteTopic(t.id);
                                  }
                                }}
                                className="min-h-[30px] rounded-md border border-[var(--border)] bg-[var(--surface)] px-2 font-medium text-[var(--accent-bad)] hover:border-[var(--accent-bad)] whitespace-nowrap"
                              >
                                {tr("Borrar", "Delete")}
                              </button>
                            </div>
                          </div>
                        );
                      })
                    )}
                  </div>
                  )}
                </div>
              );
            })}
            </div>
          )
        )}
      </section>

      {/* Modal crear / editar asignatura */}
      {editingSubj && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-[2px]"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-lg rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold">
                {editingSubj === "new"
                  ? tr("Nueva asignatura", "New subject")
                  : tr("Editar asignatura", "Edit subject")}
              </h2>
              <button
                type="button"
                onClick={() => setEditingSubj(null)}
                className="flex h-9 w-9 items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--surface2)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 space-y-3">
              <div>
                <label className="mb-1 block text-xs font-semibold text-[var(--text-muted)]">
                  {tr("Nombre", "Name")}
                </label>
                <input
                  type="text"
                  value={formName}
                  onChange={(e) => setFormName(e.target.value)}
                  placeholder={tr("Ej: Sistemas Operativos", "E.g. Operating Systems")}
                  className="min-h-[42px] w-full rounded-xl border border-[var(--border)] bg-[var(--surface2)] px-3 text-sm outline-none focus:border-[var(--primary)]"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-[var(--text-muted)]">
                  {tr("Descripción (opcional)", "Description (optional)")}
                </label>
                <input
                  type="text"
                  value={formDesc}
                  onChange={(e) => setFormDesc(e.target.value)}
                  placeholder={tr("Ej: 2.º Ingeniería Informática", "E.g. Computer Science · Year 2")}
                  className="min-h-[42px] w-full rounded-xl border border-[var(--border)] bg-[var(--surface2)] px-3 text-sm outline-none focus:border-[var(--primary)]"
                />
              </div>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                <div>
                  <label className="mb-1 block text-xs font-semibold text-[var(--text-muted)]">
                    {tr("Preguntas/ex.", "Questions/exam")}
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={100}
                    value={formCount}
                    onChange={(e) => setFormCount(Number(e.target.value) || 10)}
                    className="min-h-[40px] w-full rounded-xl border border-[var(--border)] bg-[var(--surface2)] px-3 font-mono text-sm tabular-nums"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-[var(--text-muted)]">
                    {tr("Tiempo (min)", "Time (min)")}
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={240}
                    value={formTime}
                    onChange={(e) => setFormTime(Number(e.target.value) || 0)}
                    className="min-h-[40px] w-full rounded-xl border border-[var(--border)] bg-[var(--surface2)] px-3 font-mono text-sm tabular-nums"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-[var(--text-muted)]">
                    {tr("Aprobado", "Pass mark")}
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={10}
                    step={0.1}
                    value={formPass}
                    onChange={(e) => setFormPass(Number(e.target.value) || 5)}
                    className="min-h-[40px] w-full rounded-xl border border-[var(--border)] bg-[var(--surface2)] px-3 font-mono text-sm tabular-nums"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-[var(--text-muted)]">
                    {tr("Penalización", "Penalty")}
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={5}
                    step={0.01}
                    value={formPen}
                    onChange={(e) => setFormPen(Number(e.target.value) || 0)}
                    className="min-h-[40px] w-full rounded-xl border border-[var(--border)] bg-[var(--surface2)] px-3 font-mono text-sm tabular-nums"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-[var(--text-muted)]">
                    {tr("Opciones", "Options")}
                  </label>
                  <select
                    value={formOpts}
                    onChange={(e) => setFormOpts(Number(e.target.value))}
                    className="min-h-[40px] w-full rounded-xl border border-[var(--border)] bg-[var(--surface2)] px-2 text-sm"
                  >
                    <option value={3}>3</option>
                    <option value={4}>4</option>
                    <option value={5}>5</option>
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-[var(--text-muted)]">
                    {tr("% Oficiales", "% Official")}
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={100}
                    step={5}
                    value={formMix}
                    onChange={(e) => setFormMix(Number(e.target.value) || 0)}
                    className="min-h-[40px] w-full rounded-xl border border-[var(--border)] bg-[var(--surface2)] px-3 font-mono text-sm tabular-nums"
                  />
                </div>
              </div>
            </div>

            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setEditingSubj(null)}
                className="min-h-[42px] rounded-xl border border-[var(--border)] bg-[var(--surface2)] px-4 text-sm font-semibold"
              >
                {tr("Cancelar", "Cancel")}
              </button>
              <button
                type="button"
                onClick={() => void submitSubjectModal()}
                className="min-h-[42px] rounded-xl bg-[var(--primary)] px-4 text-sm font-bold text-white hover:bg-[var(--primary-hover)]"
              >
                {tr("Guardar", "Save")}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
