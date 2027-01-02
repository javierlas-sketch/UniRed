import { useState, useEffect, useMemo } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  BookOpen,
  History,
  Play,
  Target,
  Trash2,
  TrendingUp,
} from "lucide-react";
import {
  buildEvLines,
  formatPenalty,
  getScopedPools,
} from "../lib/quizEngine";
import { formatDecimal, useLanguage, type UiLanguage } from "../i18n";
import type {
  Block,
  ExamHistory,
  MultiCriterion,
  OriginFilter,
  PartialFloor,
  Question,
  QuestionType,
  ScopeMode,
  ScopeSelection,
  Subject,
  Topic,
} from "../types";

export interface LaunchRequest {
  mode: "exam" | "study";
  scope: ScopeSelection;
  count: number;
  infinite: boolean;
  timeMin: number;
  penalty: number;
  originFilter: OriginFilter;
  officialPct: number;
  types: QuestionType[];
  multiCriterion: MultiCriterion | null;
  partialFloor: PartialFloor;
  includeMastered: boolean;
}

interface QuizConfigViewProps {
  subject: Subject;
  blocks: Block[];
  topics: Topic[];
  questions: Question[];
  examHistory: ExamHistory[];
  onStart: (req: LaunchRequest) => void;
  onClearHistory: () => void;
  onGoToFiles?: () => void;
  onNotify: (msg: string, tone?: "info" | "warn" | "bad" | "ok") => void;
}

function getPenaltyPresets(lang: UiLanguage) {
  return lang === "en"
    ? [
        { value: "0", label: "No penalty (0)" },
        { value: "0.25", label: "−1/4 (−0.25)" },
        { value: "0.333333", label: "−1/3 (−0.33)" },
        { value: "0.5", label: "−1/2 (−0.50)" },
        { value: "1", label: "−1.00" },
        { value: "custom", label: "Custom…" },
      ]
    : [
        { value: "0", label: "Sin penalización (0)" },
        { value: "0.25", label: "−1/4 (−0,25)" },
        { value: "0.333333", label: "−1/3 (−0,33)" },
        { value: "0.5", label: "−1/2 (−0,50)" },
        { value: "1", label: "−1,00" },
        { value: "custom", label: "Personalizada…" },
      ];
}

function matchPenaltyPreset(val: number): { preset: string; custom: string } {
  const presets = [0, 0.25, 0.333333, 0.5, 1];
  const hit = presets.find((p) => Math.abs(p - val) < 0.006);
  if (hit !== undefined) return { preset: String(hit), custom: "" };
  return { preset: "custom", custom: val.toFixed(2) };
}

function ScopeSelector({
  scope,
  onChange,
  blocks,
  topics,
  questions,
  hasProceduralBank,
  types,
}: {
  scope: ScopeSelection;
  onChange: (next: ScopeSelection) => void;
  blocks: Block[];
  topics: Topic[];
  questions: Question[];
  hasProceduralBank: boolean;
  types: QuestionType[];
}) {
  const { tr } = useLanguage();
  const modes: Array<{ id: ScopeMode; label: string }> = [
    { id: "all", label: tr("Asignatura", "Subject") },
    { id: "block", label: tr("Bloque", "Block") },
    { id: "topic", label: tr("Tema", "Topic") },
    { id: "custom", label: tr("Varios", "Multiple") },
  ];

  const sortedBlocks = [...blocks].sort((a, b) => a.orderIndex - b.orderIndex);

  const toggleBlock = (bId: string, checked: boolean) => {
    const bTopics = topics.filter((t) => t.blockId === bId).map((t) => t.id);
    const blockIds = checked
      ? Array.from(new Set([...scope.blockIds, bId]))
      : scope.blockIds.filter((id) => id !== bId);
    const topicIds = checked
      ? Array.from(new Set([...scope.topicIds, ...bTopics]))
      : scope.topicIds.filter((id) => !bTopics.includes(id));
    onChange({ ...scope, blockIds, topicIds });
  };

  const toggleTopic = (tId: string, checked: boolean) => {
    const topicIds = checked
      ? Array.from(new Set([...scope.topicIds, tId]))
      : scope.topicIds.filter((id) => id !== tId);
    onChange({ ...scope, topicIds });
  };

  return (
    <div>
      <div className="flex flex-wrap gap-1.5 rounded-xl bg-[var(--surface2)] p-1">
        {modes.map((m) => (
          <button
            key={m.id}
            type="button"
            onClick={() => {
              onChange({
                mode: m.id,
                blockId:
                  m.id === "block"
                    ? scope.blockId || sortedBlocks[0]?.id || null
                    : scope.blockId,
                topicId:
                  m.id === "topic"
                    ? scope.topicId || topics[0]?.id || null
                    : scope.topicId,
                blockIds: scope.blockIds,
                topicIds: scope.topicIds,
              });
            }}
            className={`min-h-[34px] flex-1 rounded-lg px-2.5 text-xs font-semibold transition-colors whitespace-nowrap ${
              scope.mode === m.id
                ? "bg-[var(--surface)] text-[var(--text)] shadow-sm"
                : "text-[var(--text-muted)] hover:text-[var(--text)]"
            }`}
          >
            {m.label}
          </button>
        ))}
      </div>

      {scope.mode === "block" && (
        <select
          value={scope.blockId || ""}
          onChange={(e) => onChange({ ...scope, blockId: e.target.value })}
          className="mt-2 min-h-[42px] w-full rounded-xl border border-[var(--border)] bg-[var(--surface2)] px-3 text-xs font-medium text-[var(--text)] outline-none focus:border-[var(--primary)]"
        >
          {sortedBlocks.map((b) => {
            const p = getScopedPools(
              questions,
              hasProceduralBank,
              { mode: "block", blockId: b.id, topicId: null, blockIds: [], topicIds: [] },
              types,
              true
            );
            return (
              <option key={b.id} value={b.id}>
                {b.name} ({p.allStatic.length} {tr("preg.", "q.")} · {p.totalOfficialInScope}{" "}
                {tr("of.", "off.")}
                {p.hasInfiniteVariants ? " · ∞" : ""})
              </option>
            );
          })}
        </select>
      )}

      {scope.mode === "topic" && (
        <select
          value={scope.topicId || ""}
          onChange={(e) => {
            const t = topics.find((x) => x.id === e.target.value);
            onChange({
              ...scope,
              topicId: e.target.value,
              blockId: t?.blockId || null,
            });
          }}
          className="mt-2 min-h-[42px] w-full rounded-xl border border-[var(--border)] bg-[var(--surface2)] px-3 text-xs font-medium text-[var(--text)] outline-none focus:border-[var(--primary)]"
        >
          {sortedBlocks.map((b) => {
            const bTopics = topics.filter((t) => t.blockId === b.id);
            if (!bTopics.length) return null;
            return (
              <optgroup key={b.id} label={b.name}>
                {bTopics.map((t) => {
                  const p = getScopedPools(
                    questions,
                    hasProceduralBank,
                    {
                      mode: "topic",
                      blockId: b.id,
                      topicId: t.id,
                      blockIds: [],
                      topicIds: [],
                    },
                    types,
                    true
                  );
                  return (
                    <option key={t.id} value={t.id}>
                      {t.name} ({p.allStatic.length} {tr("preg.", "q.")} · {p.totalOfficialInScope}{" "}
                      {tr("of.", "off.")}
                      {p.hasInfiniteVariants ? " · ∞" : ""})
                    </option>
                  );
                })}
              </optgroup>
            );
          })}
        </select>
      )}

      {scope.mode === "custom" && (
        <div className="mt-2 max-h-48 space-y-2 overflow-y-auto rounded-xl border border-[var(--border)] bg-[var(--surface2)] p-3">
          {sortedBlocks.map((b) => {
            const bTopics = topics.filter((t) => t.blockId === b.id);
            const allChecked =
              scope.blockIds.includes(b.id) ||
              (bTopics.length > 0 &&
                bTopics.every((t) => scope.topicIds.includes(t.id)));
            return (
              <div key={b.id} className="space-y-1">
                <label className="flex min-h-[32px] cursor-pointer items-center gap-2 text-xs font-bold">
                  <input
                    type="checkbox"
                    checked={allChecked}
                    onChange={(e) => toggleBlock(b.id, e.target.checked)}
                  />
                  <span style={{ color: b.colorHex }}>{b.name}</span>
                </label>
                <div className="space-y-1 pl-5">
                  {bTopics.map((t) => (
                    <label
                      key={t.id}
                      className="flex min-h-[28px] cursor-pointer items-center gap-2 text-xs text-[var(--text-muted)]"
                    >
                      <input
                        type="checkbox"
                        checked={scope.topicIds.includes(t.id)}
                        onChange={(e) => toggleTopic(t.id, e.target.checked)}
                      />
                      <span>{t.name}</span>
                    </label>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function MultiCriterionBox({
  criterion,
  floor,
  penalty,
  highlightError,
  onChangeCriterion,
  onChangeFloor,
}: {
  criterion: MultiCriterion | null;
  floor: PartialFloor;
  penalty: number;
  highlightError: boolean;
  onChangeCriterion: (c: MultiCriterion) => void;
  onChangeFloor: (f: PartialFloor) => void;
}) {
  const { lang, tr } = useLanguage();
  return (
    <div
      className={`rounded-xl border p-3 text-xs ${
        highlightError
          ? "border-[var(--accent-bad)] bg-[var(--accent-bad)]/10"
          : "border-[var(--accent-amber)]/60 bg-[var(--accent-amber)]/10"
      }`}
    >
      <div className="flex items-center gap-1.5 font-bold text-[var(--accent-amber)]">
        <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
        <span>
          {tr(
            "Elige el criterio obligatorio para selección múltiple",
            "Choose the required grading rule for multiple choice"
          )}
        </span>
      </div>
      <div className="mt-2 space-y-1.5">
        <label className="flex min-h-[38px] cursor-pointer items-start gap-2 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-2">
          <input
            type="radio"
            className="mt-0.5"
            checked={criterion === "all_or_nothing"}
            onChange={() => onChangeCriterion("all_or_nothing")}
          />
          <span>
            <strong className="text-[var(--text)]">
              {tr("Todo o nada:", "All or nothing:")}
            </strong>{" "}
            {tr(
              "+1 solo con el conjunto exacto; otro intento puntúa",
              "+1 only for the exact set; any other attempt scores"
            )}{" "}
            <span className="font-mono">{formatPenalty(penalty, lang)}</span>.
          </span>
        </label>
        <label className="flex min-h-[38px] cursor-pointer items-start gap-2 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-2">
          <input
            type="radio"
            className="mt-0.5"
            checked={criterion === "partial"}
            onChange={() => onChangeCriterion("partial")}
          />
          <span>
            <strong className="text-[var(--text)]">
              {tr("Parcial proporcional:", "Proportional partial:")}
            </strong>{" "}
            {tr(
              "+1/k por correcta y −1/k por incorrecta marcada.",
              "+1/k per right option and −1/k per wrong option selected."
            )}
          </span>
        </label>
      </div>
      {criterion === "partial" && (
        <div className="mt-2 flex flex-wrap items-center gap-3 pl-1 text-[11px] text-[var(--text-muted)]">
          <span>{tr("Suelo mínimo:", "Minimum floor:")}</span>
          <label className="inline-flex cursor-pointer items-center gap-1.5">
            <input
              type="radio"
              checked={floor === "zero"}
              onChange={() => onChangeFloor("zero")}
            />
            <span>{tr("0 puntos", "0 points")}</span>
          </label>
          <label className="inline-flex cursor-pointer items-center gap-1.5">
            <input
              type="radio"
              checked={floor === "penalty"}
              onChange={() => onChangeFloor("penalty")}
            />
            <span className="font-mono">{formatPenalty(penalty, lang)}</span>
          </label>
        </div>
      )}
    </div>
  );
}

export function QuizConfigView({
  subject,
  blocks,
  topics,
  questions,
  examHistory,
  onStart,
  onClearHistory,
  onGoToFiles,
  onNotify,
}: QuizConfigViewProps) {
  const { lang, tr } = useLanguage();
  const penaltyPresets = useMemo(() => getPenaltyPresets(lang), [lang]);
  const [selectedMode, setSelectedMode] = useState<"exam" | "study" | null>(null);

  // Estado Examen
  const [exScope, setExScope] = useState<ScopeSelection>({
    mode: "all",
    blockId: null,
    topicId: null,
    blockIds: [],
    topicIds: [],
  });
  const [exCount, setExCount] = useState(subject.examCount || 10);
  const [exTime, setExTime] = useState(subject.examTimeMin ?? 15);
  const [exPenPreset, setExPenPreset] = useState(
    () => matchPenaltyPreset(subject.penalty).preset
  );
  const [exPenCustom, setExPenCustom] = useState(
    () => matchPenaltyPreset(subject.penalty).custom
  );
  const [exOrigin, setExOrigin] = useState<OriginFilter>("mixed");
  const [exPct, setExPct] = useState(subject.officialPct ?? 50);
  const [exTypes, setExTypes] = useState<QuestionType[]>(["single", "tf"]);
  const [exCrit, setExCrit] = useState<MultiCriterion | null>(null);
  const [exFloor, setExFloor] = useState<PartialFloor>("zero");
  const [exCritErr, setExCritErr] = useState(false);

  // Estado Estudio
  const [stScope, setStScope] = useState<ScopeSelection>({
    mode: "all",
    blockId: null,
    topicId: null,
    blockIds: [],
    topicIds: [],
  });
  const [stLen, setStLen] = useState(subject.studyLen ?? 10);
  const [stPenPreset, setStPenPreset] = useState(
    () => matchPenaltyPreset(subject.studyPenalty).preset
  );
  const [stPenCustom, setStPenCustom] = useState(
    () => matchPenaltyPreset(subject.studyPenalty).custom
  );
  const [stOrigin, setStOrigin] = useState<OriginFilter>("mixed");
  const [stPct, setStPct] = useState(subject.officialPct ?? 50);
  const [stTypes, setStTypes] = useState<QuestionType[]>(["single", "tf"]);
  const [stCrit, setStCrit] = useState<MultiCriterion | null>(null);
  const [stFloor, setStFloor] = useState<PartialFloor>("zero");
  const [stCritErr, setStCritErr] = useState(false);
  const [stIncludeMastered, setStIncludeMastered] = useState(false);

  useEffect(() => {
    setExScope({ mode: "all", blockId: null, topicId: null, blockIds: [], topicIds: [] });
    setStScope({ mode: "all", blockId: null, topicId: null, blockIds: [], topicIds: [] });
    setExCount(subject.examCount || 10);
    setExTime(subject.examTimeMin ?? 15);
    const ep = matchPenaltyPreset(subject.penalty);
    setExPenPreset(ep.preset);
    setExPenCustom(ep.custom);
    setExPct(subject.officialPct ?? 50);
    setStLen(subject.studyLen ?? 10);
    const sp = matchPenaltyPreset(subject.studyPenalty);
    setStPenPreset(sp.preset);
    setStPenCustom(sp.custom);
    setStPct(subject.officialPct ?? 50);
    setExCrit(null);
    setStCrit(null);
    setExCritErr(false);
    setStCritErr(false);
  }, [subject.id, subject.examCount, subject.examTimeMin, subject.penalty, subject.officialPct, subject.studyLen, subject.studyPenalty]);

  const exPenalty =
    exPenPreset === "custom"
      ? Math.max(0, parseFloat(exPenCustom) || 0)
      : Math.max(0, parseFloat(exPenPreset) || 0);
  const stPenalty =
    stPenPreset === "custom"
      ? Math.max(0, parseFloat(stPenCustom) || 0)
      : Math.max(0, parseFloat(stPenPreset) || 0);

  const exPools = getScopedPools(questions, subject.hasProceduralBank, exScope, exTypes, true);
  const stPools = getScopedPools(
    questions,
    subject.hasProceduralBank,
    stScope,
    stTypes,
    stIncludeMastered
  );

  const effectiveExOrigin =
    exOrigin === "official" && exPools.totalOfficialInScope === 0
      ? "variant"
      : exOrigin;
  const effectiveStOrigin =
    stOrigin === "official" && stPools.totalOfficialInScope === 0
      ? "variant"
      : stOrigin;

  const toggleType = (
    list: QuestionType[],
    setList: (n: QuestionType[]) => void,
    t: QuestionType
  ) => {
    setList(list.includes(t) ? list.filter((x) => x !== t) : [...list, t]);
  };

  const handleLaunchExam = () => {
    if (exTypes.length === 0) {
      onNotify(
        tr(
          "Selecciona al menos un tipo de pregunta para el examen.",
          "Select at least one question type for the exam."
        ),
        "warn"
      );
      return;
    }
    if (exTypes.includes("multi") && !exCrit) {
      setExCritErr(true);
      onNotify(
        tr(
          "Elige el criterio de corrección para Selección Múltiple antes de empezar.",
          "Choose the grading rule for Multiple Choice before starting."
        ),
        "warn"
      );
      return;
    }
    onStart({
      mode: "exam",
      scope: exScope,
      count: Math.max(1, exCount),
      infinite: false,
      timeMin: exTime,
      penalty: exPenalty,
      originFilter: effectiveExOrigin,
      officialPct: exPct,
      types: exTypes,
      multiCriterion: exCrit,
      partialFloor: exFloor,
      includeMastered: true,
    });
  };

  const handleLaunchStudy = () => {
    if (stTypes.length === 0) {
      onNotify(
        tr(
          "Selecciona al menos un tipo de pregunta para estudiar.",
          "Select at least one question type to study."
        ),
        "warn"
      );
      return;
    }
    if (stTypes.includes("multi") && !stCrit) {
      setStCritErr(true);
      onNotify(
        tr(
          "Elige el criterio de corrección para Selección Múltiple antes de empezar.",
          "Choose the grading rule for Multiple Choice before starting."
        ),
        "warn"
      );
      return;
    }
    onStart({
      mode: "study",
      scope: stScope,
      count: stLen === 0 ? 10 : stLen,
      infinite: stLen === 0,
      timeMin: 0,
      penalty: stPenalty,
      originFilter: effectiveStOrigin,
      officialPct: stPct,
      types: stTypes,
      multiCriterion: stCrit,
      partialFloor: stFloor,
      includeMastered: stIncludeMastered,
    });
  };

  const exOffCount = Math.round((exCount * exPct) / 100);
  const stTargetCount = stLen === 0 ? 10 : stLen;
  const stOffCount = Math.round((stTargetCount * stPct) / 100);

  const exAvailTotal =
    exPools.officialPool.length + exPools.variantPool.length + exPools.procFams.length;
  const stAvailTotal =
    stPools.officialPool.length + stPools.variantPool.length + stPools.procFams.length;
  const hasNoBankQuestions = questions.length === 0 && !subject.hasProceduralBank;

  const dashboard = useMemo(() => {
    const total = questions.length;
    const mastered = questions.filter((q) => q.mastered).length;
    const unseen = questions.filter((q) => q.seenCount === 0).length;
    const reviewNeeded = questions.filter(
      (q) => !q.mastered && q.wrongCount > q.correctCount
    ).length;
    const masteredPct = total > 0 ? Math.round((mastered / total) * 100) : 0;

    // examHistory comes newest-first; take up to 10 most recent and order chronologically
    const recentChrono = [...examHistory].slice(0, 10).reverse();
    const avgScore =
      examHistory.length > 0
        ? examHistory.reduce((acc, h) => acc + h.score10, 0) / examHistory.length
        : null;
    const passScore = subject.passScore ?? 5;

    const sortedBlocks = [...blocks].sort((a, b) => a.orderIndex - b.orderIndex);
    const blockRows = sortedBlocks.map((b) => {
      const qs = questions.filter((q) => q.blockId === b.id);
      const bMastered = qs.filter((q) => q.mastered).length;
      const bSeen = qs.filter((q) => q.seenCount > 0).length;
      const pct = qs.length > 0 ? Math.round((bMastered / qs.length) * 100) : 0;
      const topicCount = topics.filter((t) => t.blockId === b.id).length;
      return {
        block: b,
        total: qs.length,
        mastered: bMastered,
        seen: bSeen,
        pct,
        topicCount,
      };
    });

    const suggestedTopics = topics
      .map((t) => {
        const qs = questions.filter((q) => q.topicId === t.id && !q.mastered);
        if (qs.length === 0) return null;
        const wrongSum = qs.reduce((acc, q) => acc + q.wrongCount, 0);
        const unseenCount = qs.filter((q) => q.seenCount === 0).length;
        const attempts = qs.reduce(
          (acc, q) => acc + q.correctCount + q.wrongCount + q.partialCount,
          0
        );
        const block = blocks.find((b) => b.id === t.blockId);
        // Priority score favors errors first, then unseen coverage
        const priority = wrongSum * 3 + unseenCount;
        const reason =
          wrongSum > 0
            ? tr(
                `${wrongSum} fallo${wrongSum === 1 ? "" : "s"} por afianzar`,
                `${wrongSum} mistake${wrongSum === 1 ? "" : "s"} to review`
              )
            : unseenCount > 0
              ? tr(
                  `${unseenCount} inédita${unseenCount === 1 ? "" : "s"}`,
                  `${unseenCount} unseen`
                )
              : tr(`${qs.length} en repaso`, `${qs.length} to practice`);
        return {
          topic: t,
          blockName: block?.name || tr("Sin bloque", "No block"),
          colorHex: block?.colorHex || "var(--primary)",
          pendingCount: qs.length,
          wrongSum,
          unseenCount,
          attempts,
          priority,
          reason,
        };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null)
      .sort((a, b) => b.priority - a.priority)
      .slice(0, 4);

    return {
      total,
      mastered,
      unseen,
      reviewNeeded,
      masteredPct,
      recentChrono,
      avgScore,
      passScore,
      blockRows,
      suggestedTopics,
    };
  }, [questions, examHistory, blocks, topics, subject.passScore, tr]);

  const openStudyWithScope = (scope: ScopeSelection) => {
    setStScope(scope);
    setStIncludeMastered(false);
    setSelectedMode("study");
  };

  // Sparkline geometry
  const sparkW = 280;
  const sparkH = 92;
  const padX = 10;
  const padY = 12;
  const plotW = sparkW - padX * 2;
  const plotH = sparkH - padY * 2;
  const sparkPoints = dashboard.recentChrono.map((h, i, arr) => {
    const x =
      arr.length === 1
        ? sparkW / 2
        : padX + (i / (arr.length - 1)) * plotW;
    const clamped = Math.max(0, Math.min(10, h.score10));
    const y = padY + (1 - clamped / 10) * plotH;
    return { x, y, item: h };
  });
  const linePath = sparkPoints
    .map((p, i) => `${i === 0 ? "M" : "L"}${p.x.toFixed(1)},${p.y.toFixed(1)}`)
    .join(" ");
  const areaPath =
    sparkPoints.length >= 2
      ? `${linePath} L${sparkPoints[sparkPoints.length - 1].x.toFixed(1)},${(sparkH - padY).toFixed(1)} L${sparkPoints[0].x.toFixed(1)},${(sparkH - padY).toFixed(1)} Z`
      : "";
  const passY =
    padY + (1 - Math.max(0, Math.min(10, dashboard.passScore)) / 10) * plotH;

  return (
    <div className="space-y-5">
      {hasNoBankQuestions && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[var(--accent-amber)]/50 bg-[var(--accent-amber)]/10 p-4">
          <div className="min-w-0 flex-1">
            <p className="text-sm font-bold text-[var(--accent-amber)]">
              {tr(
                "Esta asignatura todavía no tiene preguntas para hacer test",
                "This subject has no questions yet"
              )}
            </p>
            <p className="mt-1 text-xs leading-relaxed text-[var(--text)]/90">
              {tr(
                "Subir un archivo de teoría o examen guarda el documento como base; para empezar a practicar ve a ",
                "Uploading a theory or exam file saves the source document; to start practicing go to "
              )}
              <strong>{tr("Archivos e IA", "Files & AI")}</strong>
              {tr(
                ", genera preguntas desde tus bloques de teoría y pulsa ",
                ", generate questions from your theory blocks and click "
              )}
              <strong>{tr("Guardar e ir a Test", "Save & go to Quiz")}</strong>.
            </p>
          </div>
          {onGoToFiles && (
            <button
              type="button"
              onClick={onGoToFiles}
              className="inline-flex min-h-[40px] shrink-0 items-center gap-2 rounded-xl bg-[var(--primary)] px-4 text-xs font-bold text-white transition-colors hover:bg-[var(--primary-hover)] whitespace-nowrap"
            >
              <span>{tr("Ir a Archivos e IA", "Go to Files & AI")}</span>
            </button>
          )}
        </div>
      )}

      {selectedMode === null ? (
        <div className="space-y-4">
          {/* Fila superior Bento Editorial: Héroe serif + modos / Evolución */}
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
            <section className="bento-card flex flex-col justify-between rounded-2xl p-5 sm:p-6 lg:col-span-8">
              <div>
                <h1 className="font-display text-[26px] font-semibold leading-tight tracking-tight sm:text-[32px]">
                  {subject.name}
                </h1>
                <p className="mt-1.5 text-xs text-[var(--text-muted)] tabular-nums sm:text-sm">
                  {blocks.length} {tr("bloques", "blocks")} · {topics.length}{" "}
                  {tr("temas", "topics")} · {questions.length}{" "}
                  {tr("preguntas", "questions")}
                  {subject.hasProceduralBank ? tr(" + 3 generadores ∞", " + 3 generators ∞") : ""}
                </p>
              </div>

              <div className="mt-5 grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="flex flex-col justify-between rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 transition-colors hover:border-[var(--primary)]/40">
                  <div>
                    <div className="flex items-center gap-2">
                      <Target className="h-4 w-4 text-[var(--primary)]" />
                      <h2 className="text-[15px] font-bold text-[var(--text)]">
                        {tr("Modo Examen Real", "Real Exam Mode")}
                      </h2>
                    </div>
                    <p className="mt-1.5 text-xs leading-relaxed text-[var(--text-muted)]">
                      {tr(
                        "Corrección diferida, cronómetro, banderas de revisión y nota sobre 10.",
                        "Deferred grading, timer, review flags, and score out of 10."
                      )}
                    </p>
                    <p className="mt-2.5 font-mono text-[11px] text-[var(--text-muted)] tabular-nums">
                      {exCount} {tr("preg.", "q.")} ·{" "}
                      {exTime === 0 ? tr("Sin lím.", "No limit") : `${exTime} min`} ·{" "}
                      {formatPenalty(exPenalty, lang)}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setSelectedMode("exam")}
                    className="mt-4 inline-flex min-h-[38px] w-full items-center justify-center rounded-lg border border-[var(--primary)]/50 bg-transparent px-3 text-xs font-semibold text-[var(--primary)] transition-colors hover:bg-[var(--primary)]/8"
                  >
                    {tr("Empezar examen", "Start exam")}
                  </button>
                </div>

                <div className="flex flex-col justify-between rounded-xl border border-[var(--border)] border-t-2 border-t-[var(--accent-teal)] bg-[var(--surface)] p-4 transition-colors hover:border-[var(--accent-teal)]/70">
                  <div>
                    <div className="flex items-center gap-2">
                      <BookOpen className="h-4 w-4 text-[var(--accent-teal)]" />
                      <h2 className="text-[15px] font-bold text-[var(--text)]">
                        {tr("Modo Estudio", "Study Mode")}
                      </h2>
                    </div>
                    <p className="mt-1.5 text-xs leading-relaxed text-[var(--text-muted)]">
                      {tr(
                        "Feedback inmediato, explicación con cita teórica y opción de reintentar.",
                        "Instant feedback, explanations with source citations, and retry option."
                      )}
                    </p>
                    <p className="mt-2.5 font-mono text-[11px] text-[var(--text-muted)] tabular-nums">
                      {stLen === 0 ? tr("Continuo (∞)", "Continuous (∞)") : `${stLen} ${tr("preg.", "q.")}`} ·{" "}
                      {formatPenalty(stPenalty, lang)}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setSelectedMode("study")}
                    className="mt-4 inline-flex min-h-[38px] w-full items-center justify-center rounded-lg bg-[var(--primary)] px-3 text-xs font-semibold text-white transition-colors hover:bg-[var(--primary-hover)]"
                  >
                    {tr("Empezar estudio", "Start study")}
                  </button>
                </div>
              </div>
            </section>

            {/* Tarjeta de evolución con sparkline SVG emerald → navy */}
            <section className="bento-card flex flex-col justify-between rounded-2xl p-5 lg:col-span-4">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <p className="text-xs font-semibold text-[var(--text)]">
                    {tr("Evolución · Últimos exámenes", "Progress · Recent exams")}
                  </p>
                  {dashboard.avgScore !== null ? (
                    <p className="mt-1.5 text-3xl font-bold tracking-tight tabular-nums">
                      <span
                        className={
                          dashboard.avgScore >= dashboard.passScore
                            ? "text-[var(--text)]"
                            : "text-[var(--accent-bad)]"
                        }
                      >
                        {formatDecimal(dashboard.avgScore, 1, lang)}
                      </span>
                      <span className="ml-1.5 text-sm font-medium text-[var(--text-muted)]">
                        / 10
                      </span>
                    </p>
                  ) : (
                    <p className="mt-1.5 text-2xl font-semibold text-[var(--text-muted)] tabular-nums">
                      —
                    </p>
                  )}
                </div>
                <TrendingUp className="h-4 w-4 text-[var(--accent-teal)]" />
              </div>

              {sparkPoints.length > 0 ? (
                <div className="mt-3">
                  <svg
                    viewBox={`0 0 ${sparkW} ${sparkH}`}
                    className="h-24 w-full overflow-visible"
                    role="img"
                    aria-label={tr(
                      "Evolución de notas en los últimos exámenes",
                      "Score trend over recent exams"
                    )}
                  >
                    <defs>
                      <linearGradient id="uniredSparkFill" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor="var(--accent-teal)" stopOpacity="0.22" />
                        <stop offset="100%" stopColor="var(--accent-teal)" stopOpacity="0.0" />
                      </linearGradient>
                      <linearGradient id="uniredSparkStroke" x1="0" y1="0" x2="1" y2="0">
                        <stop offset="0%" stopColor="var(--accent-teal)" />
                        <stop offset="100%" stopColor="var(--primary)" />
                      </linearGradient>
                    </defs>
                    <line
                      x1={padX}
                      x2={sparkW - padX}
                      y1={passY}
                      y2={passY}
                      stroke="var(--border)"
                      strokeDasharray="4 4"
                      strokeWidth="1"
                    />
                    {areaPath && (
                      <path d={areaPath} fill="url(#uniredSparkFill)" />
                    )}
                    {sparkPoints.length >= 2 && (
                      <path
                        d={linePath}
                        fill="none"
                        stroke="url(#uniredSparkStroke)"
                        strokeWidth="2.3"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    )}
                    {sparkPoints.map((p, idx) => {
                      const passed = p.item.score10 >= dashboard.passScore;
                      return (
                        <circle
                          key={p.item.id || idx}
                          cx={p.x}
                          cy={p.y}
                          r={idx === sparkPoints.length - 1 ? 4 : 2.8}
                          fill={passed ? "var(--accent-teal)" : "var(--accent-bad)"}
                          stroke="var(--surface)"
                          strokeWidth="1.5"
                        >
                          <title>
                            {p.item.dateLabel}:{" "}
                            {formatDecimal(p.item.score10, 2, lang)} / 10
                          </title>
                        </circle>
                      );
                    })}
                  </svg>
                  <div className="mt-1 flex items-center justify-between text-[11px] text-[var(--text-muted)] tabular-nums">
                    <span>
                      {tr(
                        `Últimos ${sparkPoints.length} examen${sparkPoints.length === 1 ? "" : "es"}`,
                        `Last ${sparkPoints.length} exam${sparkPoints.length === 1 ? "" : "s"}`
                      )}
                    </span>
                    <span>
                      {tr("Aprobado:", "Pass:")} {formatDecimal(dashboard.passScore, 1, lang)}
                    </span>
                  </div>
                </div>
              ) : (
                <div className="mt-4 flex flex-1 flex-col justify-end border-t border-[var(--border-subtle)] pt-3">
                  <p className="text-xs leading-relaxed text-[var(--text-muted)]">
                    {tr(
                      "Completa tu primer examen real para ver tu curva de evolución y nota media aquí.",
                      "Complete your first real exam to see your score curve and average here."
                    )}
                  </p>
                </div>
              )}
            </section>
          </div>

          {/* Tira de 4 KPIs editoriales */}
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <div className="bento-card flex flex-col items-center justify-center rounded-2xl px-4 py-4 text-center">
              <p className="text-2xl font-bold tracking-tight tabular-nums">
                {dashboard.total}
                {subject.hasProceduralBank ? (
                  <span className="ml-1 text-base font-semibold text-[var(--accent-teal)]">
                    +∞
                  </span>
                ) : null}
              </p>
              <p className="mt-0.5 text-xs font-medium text-[var(--text-muted)]">
                {tr("Preguntas", "Questions")}
              </p>
              <p className="mt-0.5 text-[11px] text-[var(--text-muted)]/80 tabular-nums">
                {dashboard.unseen} {tr("inéditas", "unseen")}
              </p>
            </div>

            <div className="bento-card flex flex-col items-center justify-center rounded-2xl px-4 py-4 text-center">
              <p className="text-2xl font-bold tracking-tight text-[var(--accent-teal)] tabular-nums">
                {dashboard.masteredPct}%
              </p>
              <p className="mt-0.5 text-xs font-medium text-[var(--text-muted)]">
                {tr("Dominadas", "Mastered")}
              </p>
              <div className="mt-2 h-1 w-20 overflow-hidden rounded-full bg-[var(--surface3)]">
                <div
                  className="h-full rounded-full bg-[var(--accent-teal)] transition-all duration-200"
                  style={{ width: `${dashboard.masteredPct}%` }}
                />
              </div>
            </div>

            <div className="bento-card flex flex-col items-center justify-center rounded-2xl px-4 py-4 text-center">
              <p className="text-2xl font-bold tracking-tight tabular-nums">
                {subject.streak}
              </p>
              <p className="mt-0.5 text-xs font-medium text-[var(--text-muted)]">
                {tr("Racha actual", "Current streak")}
              </p>
              <p className="mt-0.5 text-[11px] text-[var(--text-muted)]/80 tabular-nums">
                {tr("Mejor:", "Best:")} {subject.bestStreak}
              </p>
            </div>

            <div className="bento-card flex flex-col items-center justify-center rounded-2xl px-4 py-4 text-center">
              <p className="text-2xl font-bold tracking-tight tabular-nums">
                {dashboard.reviewNeeded}
              </p>
              <p className="mt-0.5 text-xs font-medium text-[var(--text-muted)]">
                {tr("Para repasar", "To review")}
              </p>
              <p className="mt-0.5 text-[11px] text-[var(--text-muted)]/80 tabular-nums">
                {tr(
                  `${examHistory.length} examen${examHistory.length === 1 ? "" : "es"}`,
                  `${examHistory.length} exam${examHistory.length === 1 ? "" : "s"}`
                )}
              </p>
            </div>
          </div>

          {/* Fila inferior Bento: Bloques del temario + Próxima acción sugerida */}
          {blocks.length > 0 && (
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              <section className="bento-card rounded-2xl p-5">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-sm font-bold text-[var(--text)]">
                    {tr("Bloques del temario", "Syllabus blocks")}
                  </h2>
                  <span className="text-[11px] text-[var(--text-muted)] tabular-nums">
                    {tr(
                      `${blocks.length} bloque${blocks.length === 1 ? "" : "s"}`,
                      `${blocks.length} block${blocks.length === 1 ? "" : "s"}`
                    )}
                  </span>
                </div>

                <div className="mt-3 divide-y divide-[var(--border-subtle)]">
                  {dashboard.blockRows.slice(0, 6).map((row) => (
                    <button
                      key={row.block.id}
                      type="button"
                      onClick={() =>
                        openStudyWithScope({
                          mode: "block",
                          blockId: row.block.id,
                          topicId: null,
                          blockIds: [],
                          topicIds: [],
                        })
                      }
                      className="group flex w-full items-center gap-3 py-2.5 text-left transition-colors"
                    >
                      <span className="min-w-0 flex-1 truncate text-xs font-medium text-[var(--text)] group-hover:text-[var(--primary)]">
                        {row.block.name}
                      </span>
                      <div className="flex w-32 shrink-0 items-center gap-2.5 sm:w-40">
                        <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-[var(--surface3)]">
                          <div
                            className="h-full rounded-full bg-gradient-to-r from-[var(--primary)] to-[var(--accent-teal)] transition-all duration-200"
                            style={{ width: `${row.pct}%` }}
                          />
                        </div>
                        <span className="w-8 text-right font-mono text-[11px] text-[var(--text-muted)] tabular-nums">
                          {row.total > 0 ? `${row.pct}%` : `${row.topicCount}t`}
                        </span>
                      </div>
                    </button>
                  ))}
                </div>
              </section>

              <section className="bento-card flex flex-col rounded-2xl p-5">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-sm font-bold text-[var(--text)]">
                    {tr("Próxima acción sugerida", "Suggested next step")}
                  </h2>
                  <span className="text-[11px] text-[var(--text-muted)]">
                    {tr("Prioridad de estudio", "Study priority")}
                  </span>
                </div>

                {dashboard.suggestedTopics.length > 0 ? (
                  <div className="mt-3 divide-y divide-[var(--border-subtle)]">
                    {dashboard.suggestedTopics.map((item) => (
                      <button
                        key={item.topic.id}
                        type="button"
                        onClick={() =>
                          openStudyWithScope({
                            mode: "topic",
                            blockId: item.topic.blockId,
                            topicId: item.topic.id,
                            blockIds: [],
                            topicIds: [],
                          })
                        }
                        className="group flex w-full items-center justify-between gap-3 py-2.5 text-left transition-colors"
                      >
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-xs font-medium text-[var(--text)] group-hover:text-[var(--primary)]">
                            {item.topic.name}
                          </p>
                          <p className="mt-0.5 truncate text-[11px] text-[var(--text-muted)]">
                            {item.blockName} · {item.reason}
                          </p>
                        </div>
                        <span className="inline-flex shrink-0 items-center gap-1 text-xs font-semibold text-[var(--primary)] whitespace-nowrap">
                          <span>{tr("Estudiar", "Study")}</span>
                          <ArrowRight className="h-3.5 w-3.5 transition-transform group-hover:translate-x-0.5" />
                        </span>
                      </button>
                    ))}
                  </div>
                ) : (
                  <div className="mt-4 flex flex-1 flex-col items-start justify-center gap-3 text-xs text-[var(--text-muted)]">
                    <p className="leading-relaxed">
                      {dashboard.total === 0
                        ? tr(
                            "Genera preguntas desde tus apuntes en Archivos e IA para recibir recomendaciones personalizadas por tema.",
                            "Generate questions from your notes in Files & AI to get personalized topic recommendations."
                          )
                        : tr(
                            "¡Has dominado todas las preguntas del banco actual! Puedes activar «Incluir dominadas» o generar nuevas variantes.",
                            "You have mastered every question in the current bank! Enable “Include mastered” or generate new variants."
                          )}
                    </p>
                    {dashboard.total === 0 && onGoToFiles && (
                      <button
                        type="button"
                        onClick={onGoToFiles}
                        className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg bg-[var(--primary)] px-3.5 text-xs font-semibold text-white transition-colors hover:bg-[var(--primary-hover)]"
                      >
                        <span>{tr("Ir a Archivos e IA", "Go to Files & AI")}</span>
                        <ArrowRight className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                )}
              </section>
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => setSelectedMode(null)}
                className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 text-xs font-semibold text-[var(--text-muted)] transition-colors hover:border-[var(--primary)]/60 hover:text-[var(--text)]"
              >
                <ArrowLeft className="h-4 w-4" />
                <span>{tr("Volver al resumen", "Back to overview")}</span>
              </button>
              <span className="hidden truncate text-sm font-bold text-[var(--text)] sm:inline">
                {subject.name}
              </span>
            </div>

            <div className="inline-flex rounded-xl border border-[var(--border)] bg-[var(--surface)] p-1 text-xs">
              <button
                type="button"
                onClick={() => setSelectedMode("exam")}
                className={`inline-flex min-h-[32px] items-center gap-1.5 rounded-lg px-3 font-semibold transition-colors ${
                  selectedMode === "exam"
                    ? "bg-[var(--accent-amber)]/15 text-[var(--accent-amber)]"
                    : "text-[var(--text-muted)] hover:text-[var(--text)]"
                }`}
              >
                <Target className="h-3.5 w-3.5" />
                <span>{tr("Examen Real", "Real Exam")}</span>
              </button>
              <button
                type="button"
                onClick={() => setSelectedMode("study")}
                className={`inline-flex min-h-[32px] items-center gap-1.5 rounded-lg px-3 font-semibold transition-colors ${
                  selectedMode === "study"
                    ? "bg-[var(--accent-cyan)]/15 text-[var(--accent-cyan)]"
                    : "text-[var(--text-muted)] hover:text-[var(--text)]"
                }`}
              >
                <BookOpen className="h-3.5 w-3.5" />
                <span>{tr("Modo Estudio", "Study Mode")}</span>
              </button>
            </div>
          </div>

          <div className="mx-auto w-full max-w-3xl">
            {/* MODO EXAMEN REAL */}
            {selectedMode === "exam" && (
              <section className="bento-card flex flex-col justify-between rounded-2xl p-5">
                <div className="space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <div className="flex items-center gap-2">
                  <Target className="h-5 w-5 text-[var(--accent-amber)]" />
                  <h2 className="text-lg font-bold">{tr("Modo Examen Real", "Real Exam Mode")}</h2>
                </div>
                <p className="mt-1 text-xs leading-relaxed text-[var(--text-muted)]">
                  {tr(
                    "Corrección diferida, cronómetro, paleta con banderas de revisión y nota sobre 10.",
                    "Deferred grading, timer, review flag palette, and score out of 10."
                  )}
                </p>
              </div>
              <span className="font-mono text-xs font-semibold text-[var(--accent-amber)] tabular-nums whitespace-nowrap">
                {exCount} {tr("preg.", "q.")} · {formatPenalty(exPenalty, lang)}
              </span>
            </div>

            <div>
              <span className="mb-1.5 block text-xs font-semibold text-[var(--text-muted)]">
                {tr("Alcance", "Scope")}
              </span>
              <ScopeSelector
                scope={exScope}
                onChange={setExScope}
                blocks={blocks}
                topics={topics}
                questions={questions}
                hasProceduralBank={subject.hasProceduralBank}
                types={exTypes}
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1.5 block text-xs font-semibold text-[var(--text-muted)]">
                  {tr("Nº de preguntas", "Questions")}
                </label>
                <input
                  type="number"
                  min={1}
                  max={100}
                  value={exCount}
                  onChange={(e) =>
                    setExCount(Math.max(1, parseInt(e.target.value, 10) || 1))
                  }
                  className="min-h-[42px] w-full rounded-xl border border-[var(--border)] bg-[var(--surface2)] px-3 font-mono text-sm text-[var(--text)] outline-none focus:border-[var(--primary)] tabular-nums"
                />
              </div>
              <div>
                <label className="mb-1.5 block text-xs font-semibold text-[var(--text-muted)]">
                  {tr("Cronómetro", "Timer")}
                </label>
                <select
                  value={exTime}
                  onChange={(e) => setExTime(Number(e.target.value))}
                  className="min-h-[42px] w-full rounded-xl border border-[var(--border)] bg-[var(--surface2)] px-3 text-sm text-[var(--text)] outline-none focus:border-[var(--primary)]"
                >
                  {[10, 15, 20, 30, 45, 60].map((m) => (
                    <option key={m} value={m}>
                      {m} min
                    </option>
                  ))}
                  <option value={0}>{tr("Sin límite", "No limit")}</option>
                </select>
              </div>
            </div>

            <div>
              <label className="mb-1.5 block text-xs font-semibold text-[var(--text-muted)]">
                {tr("Penalización por fallo", "Wrong-answer penalty")}
              </label>
              <div className="flex gap-2">
                <select
                  value={exPenPreset}
                  onChange={(e) => setExPenPreset(e.target.value)}
                  className="min-h-[42px] flex-1 rounded-xl border border-[var(--border)] bg-[var(--surface2)] px-3 text-sm text-[var(--text)] outline-none focus:border-[var(--primary)]"
                >
                  {penaltyPresets.map((p) => (
                    <option key={p.value} value={p.value}>
                      {p.label}
                    </option>
                  ))}
                </select>
                {exPenPreset === "custom" && (
                  <input
                    type="number"
                    step="0.05"
                    min="0"
                    max="5"
                    placeholder="0.20"
                    value={exPenCustom}
                    onChange={(e) => setExPenCustom(e.target.value)}
                    className="min-h-[42px] w-24 rounded-xl border border-[var(--border)] bg-[var(--surface2)] px-3 font-mono text-sm text-[var(--text)] outline-none focus:border-[var(--primary)] tabular-nums"
                  />
                )}
              </div>
            </div>

            <div>
              <span className="mb-1.5 block text-xs font-semibold text-[var(--text-muted)]">
                {tr("Origen y mezcla", "Source mix")}
              </span>
              <div className="flex flex-wrap gap-1.5 rounded-xl bg-[var(--surface2)] p-1">
                {(
                  [
                    { id: "mixed", label: tr("Mezcla", "Mixed") },
                    { id: "official", label: tr("Solo oficiales", "Official only") },
                    { id: "variant", label: tr("Solo variantes", "Variants only") },
                  ] as const
                ).map((o) => {
                  const disabled =
                    o.id === "official" && exPools.totalOfficialInScope === 0;
                  return (
                    <button
                      key={o.id}
                      type="button"
                      disabled={disabled}
                      onClick={() => setExOrigin(o.id)}
                      className={`min-h-[34px] flex-1 rounded-lg px-2.5 text-xs font-semibold transition-colors whitespace-nowrap disabled:cursor-not-allowed disabled:opacity-40 ${
                        effectiveExOrigin === o.id
                          ? "bg-[var(--surface)] text-[var(--text)] shadow-sm"
                          : "text-[var(--text-muted)] hover:text-[var(--text)]"
                      }`}
                    >
                      {o.label}
                    </button>
                  );
                })}
              </div>

              {effectiveExOrigin === "mixed" && (
                <div className="mt-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface2)] px-3 py-2.5">
                  <div className="flex items-center justify-between text-xs tabular-nums">
                    <span className="text-[var(--text-muted)]">
                      {tr("Oficiales en la mezcla", "Official questions in mix")}
                    </span>
                    <strong className="font-mono text-[var(--text)]">
                      {exPct}%
                    </strong>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={100}
                    step={5}
                    value={exPct}
                    onChange={(e) => setExPct(Number(e.target.value))}
                    className="mt-1.5 w-full cursor-pointer"
                  />
                  <div className="mt-1 flex justify-between text-[11px] font-medium tabular-nums">
                    <span className="text-[var(--accent-cyan)]">
                      {exOffCount} {tr("oficiales", "official")}
                    </span>
                    <span className="text-[var(--accent-violet)]">
                      {exCount - exOffCount} {tr("variantes", "variants")}
                    </span>
                  </div>
                </div>
              )}
            </div>

            <div>
              <span className="mb-1.5 block text-xs font-semibold text-[var(--text-muted)]">
                {tr("Tipos de pregunta", "Question types")}
              </span>
              <div className="flex flex-wrap gap-2">
                {(
                  [
                    { id: "single", label: tr("Opción única", "Single choice") },
                    { id: "tf", label: tr("Verdadero / Falso", "True / False") },
                    { id: "multi", label: tr("Selección múltiple", "Multiple choice") },
                  ] as const
                ).map((t) => {
                  const checked = exTypes.includes(t.id);
                  return (
                    <label
                      key={t.id}
                      className={`flex min-h-[38px] cursor-pointer items-center gap-2 rounded-xl border px-3 text-xs font-semibold transition-colors whitespace-nowrap ${
                        checked
                          ? "border-[var(--primary)] bg-[var(--primary)]/10 text-[var(--text)]"
                          : "border-[var(--border)] bg-[var(--surface2)] text-[var(--text-muted)]"
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() =>
                          toggleType(exTypes, setExTypes, t.id)
                        }
                      />
                      <span>{t.label}</span>
                    </label>
                  );
                })}
              </div>
            </div>

            {exTypes.includes("multi") && (
              <MultiCriterionBox
                criterion={exCrit}
                floor={exFloor}
                penalty={exPenalty}
                highlightError={exCritErr}
                onChangeCriterion={(c) => {
                  setExCrit(c);
                  setExCritErr(false);
                }}
                onChangeFloor={setExFloor}
              />
            )}

            <div className="rounded-xl bg-[var(--surface2)] px-3 py-2.5 text-xs leading-relaxed text-[var(--text-muted)]">
              <div className="space-y-1 font-mono text-[11px] text-[var(--text)]/90">
                {buildEvLines(
                  exTypes,
                  exPenalty,
                  subject.defaultOptsCount || 4,
                  exCrit,
                  exFloor,
                  lang
                ).map((line, i) => (
                  <p key={i}>{line}</p>
                ))}
              </div>
              <p className="mt-2 border-t border-[var(--border-subtle)] pt-1.5 text-[11px] tabular-nums">
                {tr("Disponibles:", "Available:")} {exPools.officialPool.length}{" "}
                {tr("of.", "off.")} · {exPools.variantPool.length} {tr("var./extra", "var./extra")} ·{" "}
                {exPools.unseenStatic.length} {tr("inéditas", "unseen")}
                {exPools.hasInfiniteVariants
                  ? ` · ${exPools.procFams.length} gen. ∞`
                  : ""}
              </p>
              {exAvailTotal === 0 && !hasNoBankQuestions && (
                <p className="mt-1.5 text-[11px] font-semibold text-[var(--accent-amber)]">
                  {tr(
                    "No hay preguntas con este filtro. Prueba a marcar todos los tipos de pregunta o cambiar el alcance.",
                    "No questions match this filter. Try enabling all question types or changing the scope."
                  )}
                </p>
              )}
            </div>
          </div>

          <button
            type="button"
            onClick={handleLaunchExam}
            className="mt-5 inline-flex min-h-[46px] w-full items-center justify-center gap-2 rounded-xl bg-[var(--primary)] px-4 text-sm font-semibold text-white transition-colors hover:bg-[var(--primary-hover)]"
          >
            <Play className="h-4 w-4 fill-current" />
            <span>{tr("Empezar Examen Real", "Start Real Exam")}</span>
          </button>
        </section>
            )}

        {/* MODO ESTUDIO */}
        {selectedMode === "study" && (
        <section className="bento-card flex flex-col justify-between rounded-2xl p-5">
          <div className="space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <div className="flex items-center gap-2">
                  <BookOpen className="h-5 w-5 text-[var(--accent-cyan)]" />
                  <h2 className="text-lg font-bold">{tr("Modo Estudio", "Study Mode")}</h2>
                </div>
                <p className="mt-1 text-xs leading-relaxed text-[var(--text-muted)]">
                  {tr(
                    "Feedback inmediato, anclaje teórico, dominadas y variantes procedurales infinitas.",
                    "Instant feedback, source references, mastered tracking, and infinite procedural variants."
                  )}
                </p>
              </div>
              <span className="font-mono text-xs font-semibold text-[var(--accent-cyan)] tabular-nums whitespace-nowrap">
                {stLen === 0 ? "∞" : `${stLen} ${tr("preg.", "q.")}`} · {formatPenalty(stPenalty, lang)}
              </span>
            </div>

            <div>
              <span className="mb-1.5 block text-xs font-semibold text-[var(--text-muted)]">
                {tr("Alcance", "Scope")}
              </span>
              <ScopeSelector
                scope={stScope}
                onChange={setStScope}
                blocks={blocks}
                topics={topics}
                questions={questions}
                hasProceduralBank={subject.hasProceduralBank}
                types={stTypes}
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1.5 block text-xs font-semibold text-[var(--text-muted)]">
                  {tr("Longitud de sesión", "Session length")}
                </label>
                <select
                  value={stLen}
                  onChange={(e) => setStLen(Number(e.target.value))}
                  className="min-h-[42px] w-full rounded-xl border border-[var(--border)] bg-[var(--surface2)] px-3 text-sm text-[var(--text)] outline-none focus:border-[var(--primary)]"
                >
                  <option value={8}>{tr("8 preguntas", "8 questions")}</option>
                  <option value={10}>{tr("10 preguntas", "10 questions")}</option>
                  <option value={15}>{tr("15 preguntas", "15 questions")}</option>
                  <option value={20}>{tr("20 preguntas", "20 questions")}</option>
                  <option value={0}>{tr("Continuo (∞)", "Continuous (∞)")}</option>
                </select>
              </div>
              <div>
                <label className="mb-1.5 block text-xs font-semibold text-[var(--text-muted)]">
                  {tr("Penalización", "Penalty")}
                </label>
                <div className="flex gap-1.5">
                  <select
                    value={stPenPreset}
                    onChange={(e) => setStPenPreset(e.target.value)}
                    className="min-h-[42px] w-full rounded-xl border border-[var(--border)] bg-[var(--surface2)] px-2.5 text-xs text-[var(--text)] outline-none focus:border-[var(--primary)] sm:text-sm"
                  >
                    {penaltyPresets.map((p) => (
                      <option key={p.value} value={p.value}>
                        {p.label}
                      </option>
                    ))}
                  </select>
                  {stPenPreset === "custom" && (
                    <input
                      type="number"
                      step="0.05"
                      min="0"
                      max="5"
                      placeholder="0.2"
                      value={stPenCustom}
                      onChange={(e) => setStPenCustom(e.target.value)}
                      className="min-h-[42px] w-20 rounded-xl border border-[var(--border)] bg-[var(--surface2)] px-2 font-mono text-xs text-[var(--text)] outline-none focus:border-[var(--primary)] tabular-nums"
                    />
                  )}
                </div>
              </div>
            </div>

            <div>
              <span className="mb-1.5 block text-xs font-semibold text-[var(--text-muted)]">
                {tr("Origen y mezcla", "Source mix")}
              </span>
              <div className="flex flex-wrap gap-1.5 rounded-xl bg-[var(--surface2)] p-1">
                {(
                  [
                    { id: "mixed", label: tr("Mezcla", "Mixed") },
                    { id: "official", label: tr("Solo oficiales", "Official only") },
                    { id: "variant", label: tr("Solo variantes", "Variants only") },
                  ] as const
                ).map((o) => {
                  const disabled =
                    o.id === "official" && stPools.totalOfficialInScope === 0;
                  return (
                    <button
                      key={o.id}
                      type="button"
                      disabled={disabled}
                      onClick={() => setStOrigin(o.id)}
                      className={`min-h-[34px] flex-1 rounded-lg px-2.5 text-xs font-semibold transition-colors whitespace-nowrap disabled:cursor-not-allowed disabled:opacity-40 ${
                        effectiveStOrigin === o.id
                          ? "bg-[var(--surface)] text-[var(--text)] shadow-sm"
                          : "text-[var(--text-muted)] hover:text-[var(--text)]"
                      }`}
                    >
                      {o.label}
                    </button>
                  );
                })}
              </div>

              {effectiveStOrigin === "mixed" && (
                <div className="mt-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface2)] px-3 py-2.5">
                  <div className="flex items-center justify-between text-xs tabular-nums">
                    <span className="text-[var(--text-muted)]">
                      {tr("Oficiales en la mezcla", "Official questions in mix")}
                    </span>
                    <strong className="font-mono text-[var(--text)]">
                      {stPct}%
                    </strong>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={100}
                    step={5}
                    value={stPct}
                    onChange={(e) => setStPct(Number(e.target.value))}
                    className="mt-1.5 w-full cursor-pointer"
                  />
                  <div className="mt-1 flex justify-between text-[11px] font-medium tabular-nums">
                    <span className="text-[var(--accent-cyan)]">
                      {stOffCount} {tr("oficiales", "official")}
                    </span>
                    <span className="text-[var(--accent-violet)]">
                      {stTargetCount - stOffCount} {tr("variantes", "variants")}
                    </span>
                  </div>
                </div>
              )}
            </div>

            <div>
              <span className="mb-1.5 block text-xs font-semibold text-[var(--text-muted)]">
                {tr("Tipos de pregunta", "Question types")}
              </span>
              <div className="flex flex-wrap gap-2">
                {(
                  [
                    { id: "single", label: tr("Opción única", "Single choice") },
                    { id: "tf", label: tr("Verdadero / Falso", "True / False") },
                    { id: "multi", label: tr("Selección múltiple", "Multiple choice") },
                  ] as const
                ).map((t) => {
                  const checked = stTypes.includes(t.id);
                  return (
                    <label
                      key={t.id}
                      className={`flex min-h-[38px] cursor-pointer items-center gap-2 rounded-xl border px-3 text-xs font-semibold transition-colors whitespace-nowrap ${
                        checked
                          ? "border-[var(--primary)] bg-[var(--primary)]/10 text-[var(--text)]"
                          : "border-[var(--border)] bg-[var(--surface2)] text-[var(--text-muted)]"
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() =>
                          toggleType(stTypes, setStTypes, t.id)
                        }
                      />
                      <span>{t.label}</span>
                    </label>
                  );
                })}
              </div>
            </div>

            {stTypes.includes("multi") && (
              <MultiCriterionBox
                criterion={stCrit}
                floor={stFloor}
                penalty={stPenalty}
                highlightError={stCritErr}
                onChangeCriterion={(c) => {
                  setStCrit(c);
                  setStCritErr(false);
                }}
                onChangeFloor={setStFloor}
              />
            )}

            <label className="flex min-h-[36px] cursor-pointer items-center gap-2 text-xs text-[var(--text-muted)]">
              <input
                type="checkbox"
                checked={stIncludeMastered}
                onChange={(e) => setStIncludeMastered(e.target.checked)}
              />
              <span>
                {tr(
                  "Incluir preguntas marcadas como dominadas",
                  "Include questions marked as mastered"
                )}
              </span>
            </label>

            <div className="rounded-xl bg-[var(--surface2)] px-3 py-2.5 text-xs leading-relaxed text-[var(--text-muted)]">
              <div className="space-y-1 font-mono text-[11px] text-[var(--text)]/90">
                {buildEvLines(
                  stTypes,
                  stPenalty,
                  subject.defaultOptsCount || 4,
                  stCrit,
                  stFloor,
                  lang
                ).map((line, i) => (
                  <p key={i}>{line}</p>
                ))}
              </div>
              <p className="mt-2 border-t border-[var(--border-subtle)] pt-1.5 text-[11px] tabular-nums">
                {tr("Disponibles:", "Available:")} {stPools.officialPool.length}{" "}
                {tr("of.", "off.")} · {stPools.variantPool.length} {tr("var./extra", "var./extra")} ·{" "}
                {stPools.unseenStatic.length} {tr("inéditas", "unseen")}
                {stPools.hasInfiniteVariants
                  ? ` · ${stPools.procFams.length} gen. ∞`
                  : ""}
              </p>
              {stAvailTotal === 0 && !hasNoBankQuestions && (
                <p className="mt-1.5 text-[11px] font-semibold text-[var(--accent-amber)]">
                  {tr(
                    "No hay preguntas con este filtro. Marca todos los tipos, amplía el alcance o incluye las dominadas.",
                    "No questions match this filter. Enable all types, widen the scope, or include mastered questions."
                  )}
                </p>
              )}
            </div>
          </div>

          <button
            type="button"
            onClick={handleLaunchStudy}
            className="mt-5 inline-flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl bg-[var(--primary)] px-4 text-sm font-bold text-white transition-colors hover:bg-[var(--primary-hover)]"
          >
            <Play className="h-4 w-4 fill-current" />
            <span>{tr("Empezar Modo Estudio", "Start Study Mode")}</span>
          </button>
        </section>
        )}
          </div>
        </div>
      )}

      {/* Historial de exámenes */}
      <section className="bento-card rounded-2xl p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <History className="h-4 w-4 text-[var(--text-muted)]" />
            <h2 className="font-display text-base font-bold">
              {tr("Historial de exámenes", "Exam history")}
            </h2>
          </div>
          {examHistory.length > 0 && (
            <button
              type="button"
              onClick={onClearHistory}
              className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--surface2)] px-3 text-xs font-semibold text-[var(--accent-bad)] transition-colors hover:border-[var(--accent-bad)] whitespace-nowrap"
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span>{tr("Borrar historial", "Clear history")}</span>
            </button>
          )}
        </div>

        {examHistory.length === 0 ? (
          <p className="mt-3 text-sm text-[var(--text-muted)]">
            {tr(
              `Aún no has completado ningún examen en ${subject.name}.`,
              `You haven't completed any exams in ${subject.name} yet.`
            )}
          </p>
        ) : (
          <div className="mt-4 overflow-x-auto">
            <table className="w-full min-w-[520px] border-collapse text-left text-xs sm:text-sm">
              <thead>
                <tr className="border-b border-[var(--border)] text-[var(--text-muted)]">
                  <th className="py-2 pr-3 font-semibold">{tr("Fecha", "Date")}</th>
                  <th className="py-2 px-3 font-semibold">{tr("Nota", "Score")}</th>
                  <th className="py-2 px-3 font-semibold">{tr("A / P / F / B", "C / P / W / B")}</th>
                  <th className="py-2 px-3 font-semibold">{tr("Tiempo", "Time")}</th>
                  <th className="py-2 px-3 font-semibold">{tr("Variedad", "Mix")}</th>
                  <th className="py-2 pl-3 font-semibold">{tr("Criterio múltiple", "Multiple rule")}</th>
                </tr>
              </thead>
              <tbody>
                {examHistory.map((h) => {
                  const pass = h.score10 >= (subject.passScore ?? 5);
                  return (
                    <tr
                      key={h.id}
                      className="border-b border-[var(--border-subtle)] last:border-0"
                    >
                      <td className="py-2.5 pr-3 tabular-nums">{h.dateLabel}</td>
                      <td className="py-2.5 px-3 font-mono font-bold tabular-nums">
                        <span
                          className={
                            pass
                              ? "text-[var(--accent-ok)]"
                              : "text-[var(--accent-bad)]"
                          }
                        >
                          {formatDecimal(h.score10, 2, lang)}
                        </span>{" "}
                        <span className="font-normal text-[var(--text-muted)]">
                          / 10
                        </span>
                      </td>
                      <td className="py-2.5 px-3 font-mono text-xs tabular-nums">
                        {h.okCount}/{h.partialCount}/{h.badCount}/{h.blankCount} (
                        {h.totalCount})
                      </td>
                      <td className="py-2.5 px-3 font-mono text-xs tabular-nums">
                        {h.timeLabel}
                      </td>
                      <td className="py-2.5 px-3 font-mono text-xs tabular-nums text-[var(--text-muted)]">
                        {h.varietyLabel}
                      </td>
                      <td className="py-2.5 pl-3 text-xs text-[var(--text-muted)]">
                        {h.multiCriterion === "all_or_nothing" || h.multiCriterion === "Todo o nada"
                          ? tr("Todo o nada", "All or nothing")
                          : h.multiCriterion === "partial" || h.multiCriterion?.startsWith("Parcial")
                            ? tr("Parcial", "Partial")
                            : "—"}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
