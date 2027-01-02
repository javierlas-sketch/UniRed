import { RotateCcw, StarOff } from "lucide-react";
import { computeCoverage } from "../lib/quizEngine";
import { useLanguage } from "../i18n";
import type { Block, Question, SourceFile, Topic } from "../types";

interface SubjectsCoverageTabProps {
  blocks: Block[];
  topics: Topic[];
  questions: Question[];
  sourceFiles: SourceFile[];
  onResetSeen: () => Promise<void>;
  onResetMastered: () => Promise<void>;
}

export function SubjectsCoverageTab({
  blocks,
  topics,
  questions,
  sourceFiles,
  onResetSeen,
  onResetMastered,
}: SubjectsCoverageTabProps) {
  const { tr } = useLanguage();
  const cov = computeCoverage(questions, sourceFiles);
  const sortedBlocks = [...blocks].sort((a, b) => a.orderIndex - b.orderIndex);
  const seenTotal = questions.filter((q) => q.seenCount > 0 || q.mastered).length;
  const globalSeenPct = questions.length
    ? Math.round((seenTotal / questions.length) * 100)
    : 0;
  const totalCorrect = questions.reduce((acc, q) => acc + (q.correctCount || 0), 0);
  const totalWrong = questions.reduce((acc, q) => acc + (q.wrongCount || 0), 0);
  const totalPartial = questions.reduce((acc, q) => acc + (q.partialCount || 0), 0);
  const totalAttempts = totalCorrect + totalWrong + totalPartial;
  const accuracyPct = totalAttempts
    ? Math.round((totalCorrect / totalAttempts) * 100)
    : 0;

  return (
    <div className="space-y-6">
      <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-base font-bold">{tr("Progreso", "Progress")}</h2>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => void onResetSeen()}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface2)] px-3 text-xs font-semibold hover:border-[var(--primary)] whitespace-nowrap"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>{tr("Reiniciar estadísticas", "Reset stats")}</span>
            </button>
            <button
              type="button"
              onClick={() => void onResetMastered()}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface2)] px-3 text-xs font-semibold hover:border-[var(--accent-amber)] whitespace-nowrap"
            >
              <StarOff className="h-3.5 w-3.5" />
              <span>{tr("Desmarcar dominadas", "Clear mastered")}</span>
            </button>
          </div>
        </div>

        <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-5">
          <div className="rounded-xl bg-[var(--surface2)] p-3">
            <div className="text-[11px] text-[var(--text-muted)]">{tr("Totales", "Total")}</div>
            <div className="font-mono text-xl font-bold tabular-nums">
              {cov.totalQuestions}
            </div>
          </div>
          <div className="rounded-xl bg-[var(--surface2)] p-3">
            <div className="text-[11px] text-[var(--text-muted)]">{tr("Completadas", "Completed")}</div>
            <div className="font-mono text-xl font-bold text-[var(--accent-cyan)] tabular-nums">
              {globalSeenPct}%
            </div>
          </div>
          <div className="rounded-xl bg-[var(--surface2)] p-3">
            <div className="text-[11px] text-[var(--text-muted)]">{tr("Acierto", "Accuracy")}</div>
            <div className="font-mono text-xl font-bold text-[var(--accent-ok)] tabular-nums">
              {totalAttempts > 0 ? `${accuracyPct}%` : "—"}
            </div>
          </div>
          <div className="rounded-xl bg-[var(--surface2)] p-3">
            <div className="text-[11px] text-[var(--text-muted)]">{tr("Dominadas", "Mastered")}</div>
            <div className="font-mono text-xl font-bold text-[var(--accent-teal)] tabular-nums">
              {cov.masteredCount}
            </div>
          </div>
          <div className="rounded-xl bg-[var(--surface2)] p-3">
            <div className="text-[11px] text-[var(--text-muted)]">{tr("Con fallos", "With mistakes")}</div>
            <div className="font-mono text-xl font-bold text-[var(--accent-bad)] tabular-nums">
              {cov.wrongCount}
            </div>
          </div>
        </div>

        {questions.length > 0 && (
          <div className="mt-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface2)] p-3">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="font-semibold">
                {tr("Progreso general de la asignatura", "Overall subject progress")}
              </span>
              <span className="font-mono text-[var(--text-muted)] tabular-nums">
                {seenTotal}/{questions.length} {tr("vistas", "seen")} · {cov.unseenCount}{" "}
                {tr("pendientes", "pending")}
              </span>
            </div>
            <div className="mt-2 h-2.5 w-full overflow-hidden rounded-full bg-[var(--surface3)]">
              <div
                className="h-full bg-[var(--primary)] transition-all"
                style={{ width: `${globalSeenPct}%` }}
              />
            </div>
          </div>
        )}

        <div className="mt-6 space-y-5">
          {sortedBlocks.map((b) => {
            const bTopics = topics.filter((t) => t.blockId === b.id);
            const topicIdSet = new Set(bTopics.map((t) => t.id));
            const bUnclassifiedTopicQs = questions.filter(
              (q) =>
                q.blockId === b.id &&
                (!q.topicId || q.topicId === "unclassified" || !topicIdSet.has(q.topicId))
            );
            return (
              <div key={b.id} className="space-y-2.5">
                <h3
                  className="text-sm font-bold"
                  style={{ color: b.colorHex }}
                >
                  {b.name}
                </h3>
                {bTopics.length === 0 && bUnclassifiedTopicQs.length === 0 ? (
                  <p className="text-xs text-[var(--text-muted)]">
                    {tr("Sin temas definidos.", "No topics defined.")}
                  </p>
                ) : (
                  <div className="space-y-2">
                    {bTopics.map((t) => {
                      const tQs = questions.filter((q) => q.topicId === t.id);
                      const seen = tQs.filter((q) => q.seenCount > 0 || q.mastered).length;
                      const mastered = tQs.filter((q) => q.mastered).length;
                      const pct = tQs.length
                        ? Math.round((seen / tQs.length) * 100)
                        : 0;
                      return (
                        <div
                          key={t.id}
                          className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface2)] p-3"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                            <span className="font-semibold">{t.name}</span>
                            <span className="font-mono text-[var(--text-muted)] tabular-nums">
                              {seen}/{tQs.length} {tr("vistas", "seen")} · {mastered}{" "}
                              {tr("dominadas", "mastered")} ({pct}%)
                            </span>
                          </div>
                          <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-[var(--surface3)]">
                            <div
                              className="h-full bg-[var(--accent-ok)]"
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                        </div>
                      );
                    })}
                    {bUnclassifiedTopicQs.length > 0 && (() => {
                      const seen = bUnclassifiedTopicQs.filter(
                        (q) => q.seenCount > 0 || q.mastered
                      ).length;
                      const mastered = bUnclassifiedTopicQs.filter(
                        (q) => q.mastered
                      ).length;
                      const pct = Math.round(
                        (seen / bUnclassifiedTopicQs.length) * 100
                      );
                      return (
                        <div className="rounded-xl border border-dashed border-[var(--border)] bg-[var(--surface2)] p-3">
                          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                            <span className="font-semibold text-[var(--text-muted)]">
                              {tr("Sin tema asignado", "No topic assigned")}
                            </span>
                            <span className="font-mono text-[var(--text-muted)] tabular-nums">
                              {seen}/{bUnclassifiedTopicQs.length} {tr("vistas", "seen")} · {mastered}{" "}
                              {tr("dominadas", "mastered")} ({pct}%)
                            </span>
                          </div>
                          <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-[var(--surface3)]">
                            <div
                              className="h-full bg-[var(--accent-amber)]"
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                        </div>
                      );
                    })()}
                  </div>
                )}
              </div>
            );
          })}

          {(() => {
            const validBlockIds = new Set(sortedBlocks.map((b) => b.id));
            const noBlockQs = questions.filter(
              (q) => !q.blockId || !validBlockIds.has(q.blockId)
            );
            if (noBlockQs.length === 0) return null;
            const seen = noBlockQs.filter(
              (q) => q.seenCount > 0 || q.mastered
            ).length;
            const mastered = noBlockQs.filter((q) => q.mastered).length;
            const pct = Math.round((seen / noBlockQs.length) * 100);
            return (
              <div className="space-y-2.5">
                <h3 className="text-sm font-bold text-[var(--accent-amber)]">
                  {tr("Sin bloque asignado", "No block assigned")}
                </h3>
                <div className="rounded-xl border border-dashed border-[var(--accent-amber)]/50 bg-[var(--surface2)] p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="font-semibold text-[var(--text-muted)]">
                      {tr("Preguntas por clasificar", "Questions to classify")}
                    </span>
                    <span className="font-mono text-[var(--text-muted)] tabular-nums">
                      {seen}/{noBlockQs.length} {tr("vistas", "seen")} · {mastered}{" "}
                      {tr("dominadas", "mastered")} ({pct}%)
                    </span>
                  </div>
                  <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-[var(--surface3)]">
                    <div
                      className="h-full bg-[var(--accent-amber)]"
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                </div>
              </div>
            );
          })()}
        </div>
      </section>

      {sourceFiles.length > 0 && (
        <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5">
          <h2 className="text-base font-bold">{tr("Progreso por archivo", "Progress by file")}</h2>
          <div className="mt-3 space-y-2.5">
            {sourceFiles.map((f) => {
              const pct = f.chunkCount
                ? Math.round((f.coveredChunkCount / f.chunkCount) * 100)
                : 0;
              return (
                <div
                  key={f.id}
                  className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface2)] p-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="font-semibold">{f.name}</span>
                    <span className="font-mono text-[var(--text-muted)] tabular-nums">
                      {f.coveredChunkCount}/{f.chunkCount}{" "}
                      {tr("fragmentos", "chunks")} ({pct}%)
                    </span>
                  </div>
                  <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface3)]">
                    <div
                      className="h-full bg-[var(--accent-cyan)]"
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}
    </div>
  );
}
