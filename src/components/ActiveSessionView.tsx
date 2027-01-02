import { useEffect } from "react";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  Clock,
  Flag,
  LogOut,
  RefreshCw,
  RotateCcw,
  Star,
  X,
} from "lucide-react";
import {
  buildEvLines,
  formatScoreResultLabel,
  formatScoreSigned,
  getProceduralByFamily,
  scoreQuestion,
} from "../lib/quizEngine";
import { formatDecimal, useLanguage } from "../i18n";
import { QuestionVisual } from "./QuestionVisual";
import type { Block, QuizSession, Topic } from "../types";

interface ActiveSessionViewProps {
  session: QuizSession;
  blocks: Block[];
  topics: Topic[];
  hasProceduralBank: boolean;
  defaultOptsCount: number;
  streak: number;
  onSelectOption: (optIdx: number) => void;
  onConfirmStudy: () => void;
  onBlank: () => void;
  onRetryStudy?: () => void;
  onToggleFlag: () => void;
  onToggleMastered: () => void;
  onRegenProcedural: () => void;
  onJump: (index: number) => void;
  onPrev: () => void;
  onNext: () => void;
  onFinish: () => void;
  onQuit: () => void;
}

const LETTERS = ["A", "B", "C", "D", "E", "F"];

export function ActiveSessionView({
  session,
  blocks,
  topics,
  hasProceduralBank,
  defaultOptsCount,
  streak,
  onSelectOption,
  onConfirmStudy,
  onBlank,
  onRetryStudy,
  onToggleFlag,
  onToggleMastered,
  onRegenProcedural,
  onJump,
  onPrev,
  onNext,
  onFinish,
  onQuit,
}: ActiveSessionViewProps) {
  const { lang, tr } = useLanguage();
  const q = session.items[session.index];
  const isExam = session.mode === "exam";
  const isStudy = !isExam;
  const checked = session.checked[session.index];
  const selected = session.answers[session.index] || [];
  const block = blocks.find((b) => b.id === q.blockId) || null;
  const topic = topics.find((t) => t.id === q.topicId) || null;
  const canRegen =
    isStudy && q.isProcedural && Boolean(getProceduralByFamily(hasProceduralBank, q.family));

  // Atajos de teclado en escritorio
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName)) {
        return;
      }
      if (document.querySelector('[role="dialog"]')) return;
      const k = e.key.toLowerCase();
      if (k === "arrowright") {
        e.preventDefault();
        onNext();
      } else if (k === "arrowleft") {
        e.preventDefault();
        onPrev();
      } else if (k === " ") {
        e.preventDefault();
        onBlank();
      } else if (k === "m" && isExam) {
        onToggleFlag();
      } else if (k === "g" && canRegen) {
        onRegenProcedural();
      } else if (k === "enter" && isStudy && q.type === "multi") {
        e.preventDefault();
        if (!checked && selected.length > 0) onConfirmStudy();
        else if (checked) onNext();
      } else if (q.type === "tf") {
        if (k === "1" || k === "v" || k === "t") onSelectOption(0);
        else if (k === "2" || k === "f") onSelectOption(1);
      } else {
        const num = Number(k);
        if (num >= 1 && num <= q.options.length) {
          onSelectOption(num - 1);
        } else if (["a", "b", "c", "d", "e", "f"].includes(k)) {
          const idx = k.charCodeAt(0) - 97;
          if (idx < q.options.length) onSelectOption(idx);
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [
    q,
    isExam,
    isStudy,
    checked,
    selected.length,
    canRegen,
    onNext,
    onPrev,
    onBlank,
    onToggleFlag,
    onRegenProcedural,
    onConfirmStudy,
    onSelectOption,
  ]);

  const mins = Math.floor(Math.max(0, session.timeLeftSec) / 60);
  const secs = Math.max(0, session.timeLeftSec) % 60;
  const timerWarn = session.timeLeftSec <= 180 && session.timeLeftSec > 60;
  const timerDanger = session.timeLeftSec <= 60;

  let studyOk = 0;
  let studyPart = 0;
  let studyBad = 0;
  let studyPts = 0;
  if (isStudy) {
    session.items.forEach((it, idx) => {
      if (!session.checked[idx]) return;
      const r = scoreQuestion(
        it,
        session.answers[idx] || [],
        session.penalty,
        session.multiCriterion,
        session.partialFloor
      );
      if (r.status === "ok") studyOk++;
      else if (r.status === "partial") studyPart++;
      else if (r.status === "bad") studyBad++;
      studyPts += r.score;
    });
  }

  const currentScore =
    isStudy && checked
      ? scoreQuestion(
          q,
          selected,
          session.penalty,
          session.multiCriterion,
          session.partialFloor
        )
      : null;

  return (
    <div className="space-y-4">
      <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-6">
        {/* Cabecera de sesión */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-subtle)] pb-4">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
            <span
              className={`font-bold ${
                isExam ? "text-[var(--accent-amber)]" : "text-[var(--accent-cyan)]"
              }`}
            >
              {isExam ? tr("Examen Real", "Real Exam") : tr("Modo Estudio", "Study Mode")}
            </span>
            <span aria-hidden="true" className="text-[var(--text-muted)]">·</span>
            <span className="font-mono font-semibold tabular-nums text-[var(--text)]">
              {session.index + 1} / {session.infinite ? "∞" : session.items.length}
            </span>
            <span aria-hidden="true" className="text-[var(--text-muted)]">·</span>
            <span style={{ color: block?.colorHex || "var(--accent-amber)" }} className="font-semibold">
              {block ? block.name : tr("Sin clasificar", "Unclassified")}
            </span>
            {topic && (
              <>
                <span aria-hidden="true" className="text-[var(--text-muted)]">·</span>
                <span className="text-[var(--text-muted)]">{topic.name}</span>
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
              {q.isProcedural
                ? "Procedural ∞"
                : q.origin === "official"
                  ? tr("Oficial", "Official")
                  : q.origin === "extra"
                    ? "Extra"
                    : tr("Variante", "Variant")}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {session.hasTimer && (
              <span
                className={`inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border px-2.5 font-mono text-sm font-bold tabular-nums ${
                  timerDanger
                    ? "border-[var(--accent-bad)] bg-[var(--accent-bad)]/15 text-[var(--accent-bad)]"
                    : timerWarn
                      ? "border-[var(--accent-amber)] bg-[var(--accent-amber)]/15 text-[var(--accent-amber)]"
                      : "border-[var(--border)] bg-[var(--surface2)] text-[var(--text)]"
                }`}
              >
                <Clock className="h-4 w-4" />
                {String(mins).padStart(2, "0")}:{String(secs).padStart(2, "0")}
              </span>
            )}

            {isExam && (
              <button
                type="button"
                onClick={onToggleFlag}
                className={`inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border px-2.5 text-xs font-semibold transition-colors whitespace-nowrap ${
                  session.flagged[session.index]
                    ? "border-[var(--accent-amber)] bg-[var(--accent-amber)]/15 text-[var(--accent-amber)]"
                    : "border-[var(--border)] bg-[var(--surface2)] text-[var(--text-muted)] hover:text-[var(--text)]"
                }`}
              >
                <Flag className="h-3.5 w-3.5" />
                <span>
                  {session.flagged[session.index]
                    ? tr("Marcada", "Flagged")
                    : tr("Revisar", "Flag")}
                </span>
              </button>
            )}

            {isStudy && !q.isProcedural && (
              <button
                type="button"
                onClick={onToggleMastered}
                className={`inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border px-2.5 text-xs font-semibold transition-colors whitespace-nowrap ${
                  q.mastered
                    ? "border-[var(--accent-ok)] bg-[var(--accent-ok)]/15 text-[var(--accent-ok)]"
                    : "border-[var(--border)] bg-[var(--surface2)] text-[var(--text-muted)] hover:text-[var(--text)]"
                }`}
              >
                <Star className={`h-3.5 w-3.5 ${q.mastered ? "fill-current" : ""}`} />
                <span>{q.mastered ? tr("Dominada", "Mastered") : tr("Dominar", "Master")}</span>
              </button>
            )}

            {canRegen && (
              <button
                type="button"
                onClick={onRegenProcedural}
                className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--surface2)] px-2.5 text-xs font-semibold text-[var(--text)] transition-colors hover:border-[var(--primary)] whitespace-nowrap"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                <span>{tr("Otra variante", "New variant")}</span>
              </button>
            )}

            <button
              type="button"
              onClick={onFinish}
              className="inline-flex min-h-[36px] items-center rounded-lg bg-[var(--accent-amber)] px-3 text-xs font-bold text-[#0b1120] transition-opacity hover:opacity-90 whitespace-nowrap"
            >
              {isExam ? tr("Entregar", "Submit") : tr("Finalizar", "Finish")}
            </button>

            <button
              type="button"
              onClick={onQuit}
              aria-label={tr("Salir de la sesión", "Exit session")}
              className="inline-flex min-h-[36px] min-w-[36px] items-center justify-center rounded-lg border border-[var(--border)] bg-[var(--surface2)] text-[var(--text-muted)] transition-colors hover:text-[var(--text)]"
            >
              <LogOut className="h-4 w-4" />
            </button>
          </div>
        </div>

        {session.mixNotice && (
          <p className="mt-3 rounded-xl border border-[var(--accent-cyan)]/40 bg-[var(--accent-cyan)]/10 px-3 py-2 text-xs text-[var(--accent-cyan)]">
            {session.mixNotice}
          </p>
        )}

        {/* Métricas de Estudio o Paleta de Examen */}
        {isStudy ? (
          <div className="mt-4 grid grid-cols-5 gap-2 text-center">
            <div className="rounded-xl bg-[var(--surface2)] px-2 py-2">
              <div className="text-[11px] text-[var(--text-muted)]">Ok</div>
              <div className="font-mono text-base font-bold text-[var(--accent-ok)] tabular-nums">
                {studyOk}
              </div>
            </div>
            <div className="rounded-xl bg-[var(--surface2)] px-2 py-2">
              <div className="text-[11px] text-[var(--text-muted)]">{tr("Parcial", "Partial")}</div>
              <div className="font-mono text-base font-bold text-[var(--accent-amber)] tabular-nums">
                {studyPart}
              </div>
            </div>
            <div className="rounded-xl bg-[var(--surface2)] px-2 py-2">
              <div className="text-[11px] text-[var(--text-muted)]">{tr("Fallo", "Wrong")}</div>
              <div className="font-mono text-base font-bold text-[var(--accent-bad)] tabular-nums">
                {studyBad}
              </div>
            </div>
            <div className="rounded-xl bg-[var(--surface2)] px-2 py-2">
              <div className="text-[11px] text-[var(--text-muted)]">{tr("Puntos", "Score")}</div>
              <div className="font-mono text-base font-bold tabular-nums">
                {formatScoreSigned(studyPts, lang)}
              </div>
            </div>
            <div className="rounded-xl bg-[var(--surface2)] px-2 py-2">
              <div className="text-[11px] text-[var(--text-muted)]">{tr("Racha", "Streak")}</div>
              <div className="font-mono text-base font-bold text-[var(--accent-cyan)] tabular-nums">
                {streak}
              </div>
            </div>
          </div>
        ) : (
          <div className="mt-4 flex flex-wrap gap-1.5">
            {session.items.map((_, i) => {
              const ans = (session.answers[i] || []).length > 0;
              const fl = session.flagged[i];
              const cur = i === session.index;
              return (
                <button
                  key={i}
                  type="button"
                  onClick={() => onJump(i)}
                  className={`relative flex h-9 w-9 items-center justify-center rounded-lg border font-mono text-xs font-bold tabular-nums transition-colors ${
                    cur
                      ? "border-[var(--primary)] bg-[var(--primary)] text-white"
                      : ans
                        ? "border-[var(--accent-cyan)]/60 bg-[var(--accent-cyan)]/15 text-[var(--accent-cyan)]"
                        : "border-[var(--border)] bg-[var(--surface2)] text-[var(--text-muted)]"
                  }`}
                >
                  {i + 1}
                  {fl && (
                    <span
                      aria-label={tr("Marcada para revisar", "Flagged for review")}
                      className="absolute -top-1 -right-1 h-2.5 w-2.5 rounded-full bg-[var(--accent-amber)]"
                    />
                  )}
                </button>
              );
            })}
          </div>
        )}

        {/* Enunciado */}
        <div className="mt-5">
          {q.type === "multi" && (
            <p className="mb-2.5 rounded-xl border border-[var(--accent-amber)]/50 bg-[var(--accent-amber)]/10 px-3 py-2 text-xs font-semibold text-[var(--accent-amber)]">
              {tr(
                "Varias respuestas posibles: marca todas las correctas y confirma tu selección.",
                "Multiple answers possible: select all correct options and confirm your choice."
              )}
            </p>
          )}
          <h2 className="text-base font-semibold leading-relaxed sm:text-lg whitespace-pre-wrap">
            {q.prompt}
          </h2>
          {q.visualText && <QuestionVisual visualText={q.visualText} />}
        </div>

        {/* Opciones */}
        <div className="mt-5 space-y-2.5">
          {q.options.map((opt, idx) => {
            const isSelected = selected.includes(idx);
            const isRight = q.correctIndices.includes(idx);
            const locked = isStudy && checked;

            let classes =
              "border-[var(--border)] bg-[var(--surface2)] hover:border-[var(--primary)]";
            let keyClasses =
              "border-[var(--border)] bg-[var(--surface)] text-[var(--text)]";

            if (locked) {
              if (isRight && isSelected) {
                classes =
                  "border-[var(--accent-ok)] bg-[var(--accent-ok)]/15 text-[var(--text)]";
                keyClasses =
                  "border-[var(--accent-ok)] bg-[var(--accent-ok)] text-white";
              } else if (isRight && !isSelected) {
                classes =
                  q.type === "multi"
                    ? "border-[var(--accent-amber)] bg-[var(--accent-amber)]/12 border-dashed"
                    : "border-[var(--accent-ok)] bg-[var(--accent-ok)]/12";
                keyClasses =
                  q.type === "multi"
                    ? "border-[var(--accent-amber)] bg-[var(--accent-amber)] text-[#0b1120]"
                    : "border-[var(--accent-ok)] bg-[var(--accent-ok)] text-white";
              } else if (!isRight && isSelected) {
                classes =
                  "border-[var(--accent-bad)] bg-[var(--accent-bad)]/15 text-[var(--text)]";
                keyClasses =
                  "border-[var(--accent-bad)] bg-[var(--accent-bad)] text-white";
              }
            } else if (isSelected) {
              classes =
                "border-[var(--primary)] bg-[var(--primary)]/15 text-[var(--text)]";
              keyClasses =
                "border-[var(--primary)] bg-[var(--primary)] text-white";
            }

            const isEnTf = /^true$/i.test((q.options[0] || "").trim());
            const keyLabel =
              q.type === "multi"
                ? isSelected
                  ? "✓"
                  : ""
                : q.type === "tf"
                  ? idx === 0
                    ? isEnTf || lang === "en"
                      ? "T"
                      : "V"
                    : "F"
                  : LETTERS[idx];

            return (
              <button
                key={idx}
                type="button"
                disabled={locked}
                onClick={() => onSelectOption(idx)}
                className={`flex min-h-[46px] w-full items-start gap-2.5 rounded-xl border px-3 py-2.5 text-left text-[13px] transition-colors disabled:cursor-default sm:min-h-[52px] sm:gap-3 sm:px-3.5 sm:py-3 sm:text-sm ${classes}`}
              >
                <span
                  className={`mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-md border font-mono text-xs font-bold ${keyClasses}`}
                >
                  {keyLabel}
                </span>
                <span className="flex-1 leading-snug sm:leading-relaxed">{opt}</span>
                {locked && isRight && (
                  <Check className="mt-0.5 h-4 w-4 shrink-0 text-[var(--accent-ok)]" />
                )}
                {locked && !isRight && isSelected && (
                  <X className="mt-0.5 h-4 w-4 shrink-0 text-[var(--accent-bad)]" />
                )}
              </button>
            );
          })}
        </div>

        {/* Confirmar en múltiple (Estudio) */}
        {isStudy && q.type === "multi" && !checked && (
          <div className="mt-4 flex flex-wrap items-center gap-3">
            <button
              type="button"
              disabled={selected.length === 0}
              onClick={onConfirmStudy}
              className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl bg-[var(--primary)] px-4 text-sm font-semibold text-white transition-colors hover:bg-[var(--primary-hover)] disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Check className="h-4 w-4" />
              <span>{tr("Confirmar respuesta", "Confirm answer")}</span>
            </button>
            <span className="text-xs text-[var(--text-muted)] tabular-nums">
              {tr(
                `${selected.length} seleccionada${selected.length === 1 ? "" : "s"}`,
                `${selected.length} selected`
              )}
            </span>
          </div>
        )}

        {/* Explicación en Estudio */}
        {isStudy && checked && currentScore && (
          <div
            className={`mt-5 rounded-xl border p-4 text-sm ${
              currentScore.status === "ok"
                ? "border-[var(--accent-ok)]/60 bg-[var(--accent-ok)]/10"
                : currentScore.status === "partial"
                  ? "border-[var(--accent-amber)]/60 bg-[var(--accent-amber)]/10"
                  : "border-[var(--accent-bad)]/60 bg-[var(--accent-bad)]/10"
            }`}
          >
            <div className="font-bold">
              {formatScoreResultLabel(currentScore, lang)}{" "}
              <span className="font-mono text-xs tabular-nums">
                ({formatScoreSigned(currentScore.score, lang)} / {formatDecimal(1, 2, lang)})
              </span>
            </div>
            <p className="mt-1.5 leading-relaxed text-[var(--text)]/90">
              {q.explanation}
            </p>
            {(q.sourceSection || q.sourceQuote) && (
              <p className="mt-2 border-t border-[var(--border-subtle)] pt-2 text-xs text-[var(--text-muted)]">
                <strong>{tr("Fuente:", "Source:")}</strong> {q.sourceSection}
                {q.sourceQuote ? ` — «${q.sourceQuote}»` : ""}
              </p>
            )}
          </div>
        )}

        {/* Navegación inferior de la tarjeta */}
        <div className="mt-6 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-4">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={session.index === 0}
              onClick={onPrev}
              className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface2)] px-3.5 text-xs font-semibold text-[var(--text)] transition-colors hover:border-[var(--primary)] disabled:cursor-not-allowed disabled:opacity-40 whitespace-nowrap"
            >
              <ArrowLeft className="h-4 w-4" />
              <span>{tr("Anterior", "Previous")}</span>
            </button>

            <button
              type="button"
              onClick={onBlank}
              disabled={isStudy && checked}
              className="inline-flex min-h-[42px] items-center rounded-xl border border-[var(--border)] bg-[var(--surface2)] px-3.5 text-xs font-semibold text-[var(--text-muted)] transition-colors hover:text-[var(--text)] disabled:cursor-not-allowed disabled:opacity-40 whitespace-nowrap"
            >
              {tr("En blanco", "Skip")}
            </button>

            {isStudy && !checked && (
              <button
                type="button"
                onClick={onConfirmStudy}
                className="inline-flex min-h-[42px] items-center rounded-xl border border-[var(--border)] bg-[var(--surface2)] px-3.5 text-xs font-semibold text-[var(--accent-cyan)] transition-colors hover:border-[var(--accent-cyan)] whitespace-nowrap"
              >
                {tr("Ver solución", "Show answer")}
              </button>
            )}

            {isStudy && checked && onRetryStudy && (
              <button
                type="button"
                onClick={onRetryStudy}
                className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface2)] px-3.5 text-xs font-semibold text-[var(--accent-amber)] transition-colors hover:border-[var(--accent-amber)] whitespace-nowrap"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                <span>{tr("Reintentar", "Retry")}</span>
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={onNext}
            className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl bg-[var(--primary)] px-4 text-xs font-bold text-white transition-colors hover:bg-[var(--primary-hover)] whitespace-nowrap"
          >
            <span>
              {!session.infinite && session.index === session.items.length - 1
                ? isExam
                  ? tr("Revisar / Entregar", "Review / Submit")
                  : tr("Ver resumen", "View summary")
                : tr("Siguiente", "Next")}
            </span>
            <ArrowRight className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* EV en estudio */}
      {isStudy && (
        <details className="rounded-xl border border-[var(--border)] bg-[var(--surface)] px-4 py-3 text-xs">
          <summary className="cursor-pointer font-semibold text-[var(--accent-amber)]">
            {tr(
              "Estrategia y Valor Esperado (EV) actual",
              "Current strategy and Expected Value (EV)"
            )}
          </summary>
          <div className="mt-2 space-y-1 font-mono text-[11px] text-[var(--text-muted)]">
            {buildEvLines(
              session.types,
              session.penalty,
              q.type === "tf" ? defaultOptsCount : q.options.length,
              session.multiCriterion,
              session.partialFloor,
              lang
            ).map((line, i) => (
              <p key={i}>{line}</p>
            ))}
          </div>
        </details>
      )}
    </div>
  );
}
