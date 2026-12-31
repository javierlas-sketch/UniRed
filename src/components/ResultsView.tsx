import { useState } from "react";
import { ArrowLeft, RotateCcw, Target } from "lucide-react";
import { formatPenalty, formatScoreSigned } from "../lib/quizEngine";
import { QuestionVisual } from "./QuestionVisual";
import type { Block, SessionSummary, Topic } from "../types";

interface ResultsViewProps {
  summary: SessionSummary;
  blocks: Block[];
  topics: Topic[];
  passScore: number;
  onPracticeTopic: (topicId: string) => void;
  onRetryWrong: () => void;
  onNewExam: () => void;
  onHome: () => void;
}

const LETTERS = ["A", "B", "C", "D", "E", "F"];

export function ResultsView({
  summary,
  blocks,
  topics,
  passScore,
  onPracticeTopic,
  onRetryWrong,
  onNewExam,
  onHome,
}: ResultsViewProps) {
  const [filter, setFilter] = useState<"all" | "bad" | "blank" | "ok">("all");
  const passed = summary.score10 >= passScore;
  const pct = (v: number) => (v / Math.max(1, summary.totalCount)) * 100;

  const filteredRecords = summary.records.filter((rec) => {
    if (filter === "all") return true;
    if (filter === "ok") return rec.result.status === "ok";
    if (filter === "blank") return rec.result.status === "blank";
    return rec.result.status === "bad" || rec.result.status === "partial";
  });

  return (
    <div className="space-y-5">
      <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h1 className="text-xl font-bold">
            {summary.mode === "exam"
              ? "Resultado del Examen Real"
              : "Resumen de la sesión de Estudio"}
          </h1>
          <span className="font-mono text-xs text-[var(--text-muted)] tabular-nums">
            Variedad: {summary.varietyLabel} · {summary.timeLabel}
          </span>
        </div>

        <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-6">
          <div className="col-span-2 rounded-xl bg-[var(--surface2)] p-3 sm:col-span-1">
            <div className="text-[11px] text-[var(--text-muted)]">Nota / 10</div>
            <div
              className={`font-mono text-2xl font-bold tabular-nums ${
                passed ? "text-[var(--accent-ok)]" : "text-[var(--accent-bad)]"
              }`}
            >
              {summary.score10.toFixed(2).replace(".", ",")}
            </div>
          </div>
          <div className="rounded-xl bg-[var(--surface2)] p-3">
            <div className="text-[11px] text-[var(--text-muted)]">Aciertos</div>
            <div className="font-mono text-xl font-bold text-[var(--accent-ok)] tabular-nums">
              {summary.okCount}
            </div>
          </div>
          <div className="rounded-xl bg-[var(--surface2)] p-3">
            <div className="text-[11px] text-[var(--text-muted)]">Parciales</div>
            <div className="font-mono text-xl font-bold text-[var(--accent-amber)] tabular-nums">
              {summary.partialCount}
            </div>
          </div>
          <div className="rounded-xl bg-[var(--surface2)] p-3">
            <div className="text-[11px] text-[var(--text-muted)]">Fallos</div>
            <div className="font-mono text-xl font-bold text-[var(--accent-bad)] tabular-nums">
              {summary.badCount}
            </div>
          </div>
          <div className="rounded-xl bg-[var(--surface2)] p-3">
            <div className="text-[11px] text-[var(--text-muted)]">En blanco</div>
            <div className="font-mono text-xl font-bold tabular-nums">
              {summary.blankCount}
            </div>
          </div>
          <div className="rounded-xl bg-[var(--surface2)] p-3">
            <div className="text-[11px] text-[var(--text-muted)]">Neto</div>
            <div className="font-mono text-xl font-bold tabular-nums">
              {formatScoreSigned(summary.totalPts)}
            </div>
          </div>
        </div>

        <div className="mt-4 flex h-3 w-full overflow-hidden rounded-full bg-[var(--surface3)]">
          <div
            className="bg-[var(--accent-ok)]"
            style={{ width: `${pct(summary.okCount)}%` }}
          />
          <div
            className="bg-[var(--accent-amber)]"
            style={{ width: `${pct(summary.partialCount)}%` }}
          />
          <div
            className="bg-[var(--accent-bad)]"
            style={{ width: `${pct(summary.badCount)}%` }}
          />
        </div>

        <p className="mt-3 text-xs text-[var(--text-muted)]">
          Penalización aplicada:{" "}
          <span className="font-mono text-[var(--text)]">
            {formatPenalty(summary.penalty)}
          </span>{" "}
          · Aprobado en esta asignatura:{" "}
          <span className="font-mono text-[var(--text)]">{passScore}</span> ·{" "}
          <strong
            className={
              passed ? "text-[var(--accent-ok)]" : "text-[var(--accent-bad)]"
            }
          >
            {passed ? "Aprobado" : "No superado"}
          </strong>
          {summary.hasMulti && (
            <>
              {" "}
              · Múltiple:{" "}
              {summary.multiCriterion === "partial"
                ? `Parcial (suelo ${
                    summary.partialFloor === "penalty"
                      ? formatPenalty(summary.penalty)
                      : "0"
                  })`
                : "Todo o nada"}
            </>
          )}
        </p>

        {/* Desglose por bloque y tema */}
        <div className="mt-5 space-y-4 border-t border-[var(--border-subtle)] pt-4">
          <h2 className="text-sm font-bold">Desglose por bloque y tema</h2>
          {Object.entries(summary.blockStats).map(([bId, bs]) => {
            const blk = blocks.find((b) => b.id === bId);
            const bp = Math.round((bs.pts / Math.max(1, bs.n)) * 100);
            const childTopics = Object.entries(summary.topicStats).filter(
              ([, ts]) => ts.blockId === bId
            );
            return (
              <div key={bId} className="space-y-2">
                <div className="flex items-center justify-between text-sm">
                  <span
                    className="font-semibold"
                    style={{ color: blk?.colorHex || "var(--accent-amber)" }}
                  >
                    {blk ? blk.name : "Sin clasificar"}
                  </span>
                  <span className="font-mono text-xs tabular-nums text-[var(--text-muted)]">
                    {bp}% ({bs.ok}/{bs.n} exactas)
                  </span>
                </div>
                <div className="h-2 w-full overflow-hidden rounded-full bg-[var(--surface3)]">
                  <div
                    className={`h-full ${
                      bp >= 70
                        ? "bg-[var(--accent-ok)]"
                        : bp >= 50
                          ? "bg-[var(--accent-amber)]"
                          : "bg-[var(--accent-bad)]"
                    }`}
                    style={{ width: `${bp}%` }}
                  />
                </div>
                <div className="space-y-1.5 pl-4">
                  {childTopics.map(([key, ts]) => {
                    const top = topics.find((t) => t.id === ts.topicId);
                    const tp = Math.round((ts.pts / Math.max(1, ts.n)) * 100);
                    return (
                      <div
                        key={key}
                        className="flex flex-wrap items-center justify-between gap-2 text-xs"
                      >
                        <span className="text-[var(--text-muted)]">
                          {top ? top.name : "General / Sin tema"}{" "}
                          <span className="font-mono tabular-nums">
                            ({tp}% · {ts.ok}/{ts.n})
                          </span>
                        </span>
                        {top && (
                          <button
                            type="button"
                            onClick={() => onPracticeTopic(top.id)}
                            className="font-semibold text-[var(--primary)] hover:underline whitespace-nowrap"
                          >
                            Practicar tema
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>

        <div className="mt-6 flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border-subtle)] pt-4">
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={onNewExam}
              className="inline-flex min-h-[42px] items-center gap-2 rounded-xl bg-[var(--accent-amber)] px-4 text-xs font-bold text-[#0b1120] hover:opacity-90 whitespace-nowrap"
            >
              <Target className="h-4 w-4" />
              <span>Nuevo examen</span>
            </button>
            <button
              type="button"
              onClick={onRetryWrong}
              className="inline-flex min-h-[42px] items-center gap-2 rounded-xl bg-[var(--primary)] px-4 text-xs font-bold text-white hover:bg-[var(--primary-hover)] whitespace-nowrap"
            >
              <RotateCcw className="h-4 w-4" />
              <span>Repasar falladas / parciales</span>
            </button>
          </div>
          <button
            type="button"
            onClick={onHome}
            className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface2)] px-4 text-xs font-semibold hover:border-[var(--primary)] whitespace-nowrap"
          >
            <ArrowLeft className="h-4 w-4" />
            <span>Volver al inicio</span>
          </button>
        </div>
      </section>

      {/* Revisión detallada */}
      <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-base font-bold">Revisión detallada</h2>
          <div className="flex flex-wrap gap-1 rounded-xl bg-[var(--surface2)] p-1">
            {(
              [
                { id: "all", label: "Todas" },
                { id: "bad", label: "Falladas / Parciales" },
                { id: "blank", label: "En blanco" },
                { id: "ok", label: "Acertadas" },
              ] as const
            ).map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => setFilter(f.id)}
                className={`min-h-[34px] rounded-lg px-3 text-xs font-semibold transition-colors whitespace-nowrap ${
                  filter === f.id
                    ? "bg-[var(--surface)] text-[var(--text)] shadow-sm"
                    : "text-[var(--text-muted)] hover:text-[var(--text)]"
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>
        </div>

        <div className="mt-4 divide-y divide-[var(--border-subtle)]">
          {filteredRecords.length === 0 ? (
            <p className="py-4 text-sm text-[var(--text-muted)]">
              No hay preguntas en este filtro.
            </p>
          ) : (
            filteredRecords.map((rec, i) => {
              const q = rec.question;
              const uText =
                rec.selectedIndices.length === 0
                  ? "En blanco"
                  : rec.selectedIndices
                      .map((idx) => `${LETTERS[idx]}) ${q.options[idx]}`)
                      .join(" · ");
              const cText = q.correctIndices
                .map((idx) => `${LETTERS[idx]}) ${q.options[idx]}`)
                .join(" · ");
              return (
                <article key={`${q.id}-${i}`} className="py-4 first:pt-2 last:pb-0">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
                    <span
                      className={`font-bold ${
                        rec.result.status === "ok"
                          ? "text-[var(--accent-ok)]"
                          : rec.result.status === "partial"
                            ? "text-[var(--accent-amber)]"
                            : rec.result.status === "bad"
                              ? "text-[var(--accent-bad)]"
                              : "text-[var(--text-muted)]"
                      }`}
                    >
                      {rec.result.label} ({formatScoreSigned(rec.result.score)})
                    </span>
                    <span aria-hidden="true" className="text-[var(--text-muted)]">·</span>
                    <span className="text-[var(--text-muted)]">{q.concept}</span>
                  </div>
                  <p className="mt-1.5 text-sm font-semibold">{q.prompt}</p>
                  {q.visualText && <QuestionVisual visualText={q.visualText} compact />}
                  <p className="mt-1 text-xs text-[var(--text-muted)]">
                    Tu respuesta: <span className="text-[var(--text)]">{uText}</span>
                  </p>
                  <p className="mt-0.5 text-xs text-[var(--accent-ok)]">
                    Correcta: {cText}
                  </p>
                  <p className="mt-1.5 text-xs leading-relaxed text-[var(--text-muted)]">
                    {q.explanation}
                  </p>
                </article>
              );
            })
          )}
        </div>
      </section>
    </div>
  );
}
