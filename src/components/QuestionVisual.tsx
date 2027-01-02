import React, { useEffect, useMemo, useState } from "react";
import {
  BarChart3,
  BookOpen,
  FileImage,
  ImageOff,
  Maximize2,
  Table2,
  X,
} from "lucide-react";
import { getFigureObjectUrl } from "../lib/figureStore";
import {
  getFigureKindLabel,
  parseVisualText,
  type ChartVisualSpec,
  type FigureRefVisualSpec,
  type TableVisualSpec,
} from "../lib/visualTypes";
import { useLanguage } from "../i18n";

interface QuestionVisualProps {
  visualText?: string | null;
  /** Permite mostrar una vista previa en memoria (p. ej. recortes aún no guardados) */
  previewUrlMap?: Record<string, string>;
  compact?: boolean;
}

const SERIES_COLORS = [
  "var(--primary)",
  "var(--accent-cyan)",
  "var(--accent-amber)",
  "var(--accent-ok)",
  "var(--accent-bad)",
];

const SERIES_DASHES = ["none", "6 3", "2 3", "10 4 2 4", "8 2"];

function formatTick(v: number): string {
  if (!Number.isFinite(v)) return "";
  const abs = Math.abs(v);
  if (abs === 0) return "0";
  if (abs >= 1000) return `${(v / 1000).toFixed(1).replace(/\.0$/, "")}k`;
  if (abs >= 100) return String(Math.round(v));
  if (abs >= 10) return v.toFixed(1).replace(/\.0$/, "");
  return v.toFixed(2).replace(/\.?0+$/, "");
}

function ChartRenderer({
  spec,
  large = false,
}: {
  spec: ChartVisualSpec;
  large?: boolean;
}) {
  const { tr } = useLanguage();
  const [activeTip, setActiveTip] = useState<{
    seriesName: string;
    label: string;
    value: string;
  } | null>(null);

  const width = large ? 680 : 560;
  const height = large ? 380 : 280;
  const padL = 56;
  const padR = 22;
  const padT = 22;
  const padB = spec.xLabel ? 56 : 42;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const { minY, maxY, yTicks, labels } = useMemo(() => {
    const ys: number[] = [];
    const lblSet: string[] = [];
    for (const s of spec.series) {
      for (const p of s.points) {
        ys.push(p.y);
        if (lblSet.length < 24 && !lblSet.includes(p.label)) {
          lblSet.push(p.label);
        }
      }
    }
    let lo = Math.min(...ys, spec.chartKind === "bar" ? 0 : Math.min(...ys));
    let hi = Math.max(...ys);
    if (lo === hi) {
      lo = lo === 0 ? 0 : lo * 0.8;
      hi = hi === 0 ? 1 : hi * 1.2;
    }
    const span = hi - lo;
    const paddedMin = spec.chartKind === "bar" && lo >= 0 ? 0 : lo - span * 0.1;
    const paddedMax = hi + span * 0.12;
    const ticks = Array.from({ length: 5 }, (_, i) =>
      paddedMin + ((paddedMax - paddedMin) * i) / 4
    );
    return { minY: paddedMin, maxY: paddedMax, yTicks: ticks, labels: lblSet };
  }, [spec]);

  const toY = (val: number) => {
    const ratio = (val - minY) / Math.max(1e-9, maxY - minY);
    return padT + plotH - ratio * plotH;
  };

  const renderBars = () => {
    const catCount = Math.max(1, labels.length);
    const sCount = spec.series.length;
    const groupW = plotW / catCount;
    const innerPad = Math.min(12, groupW * 0.16);
    const barW = Math.max(
      8,
      Math.min(48, (groupW - innerPad * 2) / Math.max(1, sCount) - 3)
    );
    const totalGroupBarsW = barW * sCount + Math.max(0, sCount - 1) * 3;
    const baseY = toY(Math.max(minY, 0));

    return labels.map((lbl, ci) => {
      const gx = padL + ci * groupW + (groupW - totalGroupBarsW) / 2;
      return (
        <g key={lbl}>
          {spec.series.map((s, si) => {
            const pt = s.points.find((p) => p.label === lbl) || s.points[ci];
            if (!pt) return null;
            const yVal = toY(pt.y);
            const top = Math.min(baseY, yVal);
            const h = Math.max(2, Math.abs(baseY - yVal));
            const x = gx + si * (barW + 3);
            const color = SERIES_COLORS[si % SERIES_COLORS.length];
            const valText = `${formatTick(pt.y)}${s.unit || spec.yUnit ? ` ${s.unit || spec.yUnit}` : ""}`;
            return (
              <g
                key={`${s.name}-${lbl}`}
                onMouseEnter={() =>
                  setActiveTip({ seriesName: s.name, label: lbl, value: valText })
                }
                onMouseLeave={() => setActiveTip(null)}
                onClick={() =>
                  setActiveTip({ seriesName: s.name, label: lbl, value: valText })
                }
                className="cursor-pointer"
              >
                <rect
                  x={x}
                  y={top}
                  width={barW}
                  height={h}
                  rx={3}
                  fill={color}
                  opacity={si % 2 === 0 ? 0.92 : 0.78}
                />
                {labels.length <= 8 && sCount <= 2 && (
                  <text
                    x={x + barW / 2}
                    y={top - 5}
                    textAnchor="middle"
                    fontSize="10"
                    className="fill-[var(--text)] font-mono"
                  >
                    {formatTick(pt.y)}
                  </text>
                )}
              </g>
            );
          })}
          <text
            x={padL + ci * groupW + groupW / 2}
            y={padT + plotH + 18}
            textAnchor="middle"
            fontSize="11"
            className="fill-[var(--text-muted)] font-mono"
          >
            {lbl.length > 12 ? `${lbl.slice(0, 11)}…` : lbl}
          </text>
        </g>
      );
    });
  };

  const renderLinesOrScatter = () => {
    const useNumericX =
      spec.chartKind === "scatter" &&
      spec.series.some((s) => s.points.every((p) => typeof p.x === "number"));

    let minX = 0;
    let maxX = 1;
    if (useNumericX) {
      const xs = spec.series.flatMap((s) =>
        s.points.map((p) => Number(p.x ?? 0))
      );
      minX = Math.min(...xs);
      maxX = Math.max(...xs);
      if (minX === maxX) {
        minX -= 1;
        maxX += 1;
      }
    }

    const toX = (pt: { label: string; x?: number }, idx: number, len: number) => {
      if (useNumericX && typeof pt.x === "number") {
        return padL + ((pt.x - minX) / Math.max(1e-9, maxX - minX)) * plotW;
      }
      if (len <= 1) return padL + plotW / 2;
      const catIdx = labels.indexOf(pt.label);
      const useIdx = catIdx >= 0 ? catIdx : idx;
      const denom = Math.max(1, labels.length - 1);
      return padL + (useIdx / denom) * plotW;
    };

    const maxLabels = Math.min(labels.length, 8);
    const labelStep = Math.max(1, Math.ceil(labels.length / maxLabels));

    return (
      <>
        {!useNumericX &&
          labels.map((lbl, idx) => {
            if (idx % labelStep !== 0 && idx !== labels.length - 1) return null;
            const x =
              labels.length <= 1
                ? padL + plotW / 2
                : padL + (idx / Math.max(1, labels.length - 1)) * plotW;
            return (
              <text
                key={`${lbl}-${idx}`}
                x={x}
                y={padT + plotH + 18}
                textAnchor="middle"
                fontSize="11"
                className="fill-[var(--text-muted)] font-mono"
              >
                {lbl.length > 10 ? `${lbl.slice(0, 9)}…` : lbl}
              </text>
            );
          })}
        {useNumericX &&
          Array.from({ length: 5 }, (_, i) => {
            const xv = minX + ((maxX - minX) * i) / 4;
            const x = padL + (i / 4) * plotW;
            return (
              <text
                key={`x-${i}`}
                x={x}
                y={padT + plotH + 18}
                textAnchor="middle"
                fontSize="11"
                className="fill-[var(--text-muted)] font-mono"
              >
                {formatTick(xv)}
              </text>
            );
          })}
        {spec.series.map((s, si) => {
          const color = SERIES_COLORS[si % SERIES_COLORS.length];
          const dash = SERIES_DASHES[si % SERIES_DASHES.length];
          const coords = s.points.map((pt, idx) => ({
            pt,
            cx: toX(pt, idx, s.points.length),
            cy: toY(pt.y),
          }));
          const pathD = coords
            .map((c, i) => `${i === 0 ? "M" : "L"}${c.cx.toFixed(1)},${c.cy.toFixed(1)}`)
            .join(" ");

          return (
            <g key={s.name}>
              {spec.chartKind === "line" && coords.length > 1 && (
                <path
                  d={pathD}
                  fill="none"
                  stroke={color}
                  strokeWidth={2.5}
                  strokeDasharray={dash === "none" ? undefined : dash}
                  strokeLinejoin="round"
                  strokeLinecap="round"
                />
              )}
              {coords.map((c, i) => {
                const valText = `${formatTick(c.pt.y)}${
                  s.unit || spec.yUnit ? ` ${s.unit || spec.yUnit}` : ""
                }`;
                return (
                  <g
                    key={`${s.name}-${i}`}
                    onMouseEnter={() =>
                      setActiveTip({
                        seriesName: s.name,
                        label: c.pt.label,
                        value: valText,
                      })
                    }
                    onMouseLeave={() => setActiveTip(null)}
                    onClick={() =>
                      setActiveTip({
                        seriesName: s.name,
                        label: c.pt.label,
                        value: valText,
                      })
                    }
                    className="cursor-pointer"
                  >
                    <circle cx={c.cx} cy={c.cy} r={10} fill="transparent" />
                    {si % 2 === 0 ? (
                      <circle
                        cx={c.cx}
                        cy={c.cy}
                        r={large ? 5 : 4}
                        fill={color}
                        stroke="var(--surface)"
                        strokeWidth={1.5}
                      />
                    ) : (
                      <rect
                        x={c.cx - (large ? 4.5 : 3.5)}
                        y={c.cy - (large ? 4.5 : 3.5)}
                        width={large ? 9 : 7}
                        height={large ? 9 : 7}
                        fill={color}
                        stroke="var(--surface)"
                        strokeWidth={1.5}
                        transform={`rotate(45 ${c.cx} ${c.cy})`}
                      />
                    )}
                  </g>
                );
              })}
            </g>
          );
        })}
      </>
    );
  };

  return (
    <div className="space-y-2">
      <div className="overflow-x-auto">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          className="h-auto w-full min-w-[300px] select-none"
          role="img"
          aria-label={spec.title}
        >
          {/* Rejilla y eje Y */}
          {yTicks.map((tv, i) => {
            const y = toY(tv);
            return (
              <g key={`y-${i}`}>
                <line
                  x1={padL}
                  y1={y}
                  x2={width - padR}
                  y2={y}
                  stroke="var(--border)"
                  strokeDasharray="3 3"
                  opacity={0.7}
                />
                <text
                  x={padL - 8}
                  y={y + 4}
                  textAnchor="end"
                  fontSize="11"
                  className="fill-[var(--text-muted)] font-mono"
                >
                  {formatTick(tv)}
                </text>
              </g>
            );
          })}

          {/* Ejes principales */}
          <line
            x1={padL}
            y1={padT}
            x2={padL}
            y2={padT + plotH}
            stroke="var(--border)"
            strokeWidth={1.5}
          />
          <line
            x1={padL}
            y1={padT + plotH}
            x2={width - padR}
            y2={padT + plotH}
            stroke="var(--border)"
            strokeWidth={1.5}
          />

          {spec.yLabel && (
            <text
              x={14}
              y={padT + plotH / 2}
              textAnchor="middle"
              fontSize="11"
              transform={`rotate(-90 14 ${padT + plotH / 2})`}
              className="fill-[var(--text-muted)] font-sans"
            >
              {spec.yLabel}
              {spec.yUnit ? ` (${spec.yUnit})` : ""}
            </text>
          )}
          {spec.xLabel && (
            <text
              x={padL + plotW / 2}
              y={height - 10}
              textAnchor="middle"
              fontSize="11"
              className="fill-[var(--text-muted)] font-sans"
            >
              {spec.xLabel}
            </text>
          )}

          {spec.chartKind === "bar" ? renderBars() : renderLinesOrScatter()}
        </svg>
      </div>

      {/* Leyenda + lectura exacta al pasar/tocar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-2 text-[11px]">
        <div className="flex flex-wrap items-center gap-3">
          {spec.series.map((s, si) => (
            <span
              key={s.name}
              className="inline-flex items-center gap-1.5 text-[var(--text)]"
            >
              <span
                className="inline-block h-2.5 w-2.5 shrink-0"
                style={{
                  backgroundColor: SERIES_COLORS[si % SERIES_COLORS.length],
                  borderRadius: si % 2 === 0 ? "9999px" : "2px",
                  transform: si % 2 === 0 ? "none" : "rotate(45deg)",
                }}
              />
              <span>
                {s.name}
                {s.unit ? ` (${s.unit})` : ""}
              </span>
            </span>
          ))}
        </div>
        {activeTip ? (
          <span className="font-mono font-semibold text-[var(--text)] tabular-nums">
            {activeTip.seriesName} · {activeTip.label}: {activeTip.value}
          </span>
        ) : (
          <span className="text-[var(--text-muted)]">
            {tr(
              "Toca o pasa por un punto para ver su valor exacto",
              "Hover or tap a point to see its exact value"
            )}
          </span>
        )}
      </div>
    </div>
  );
}

function TableRenderer({ spec }: { spec: TableVisualSpec }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse text-left text-xs">
        <thead>
          <tr className="border-b border-[var(--border)] bg-[var(--surface)]">
            {spec.headers.map((h, i) => (
              <th
                key={`${h}-${i}`}
                className="px-3 py-2 font-bold text-[var(--text)] whitespace-nowrap"
              >
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-[var(--border-subtle)]">
          {spec.rows.map((row, ri) => (
            <tr key={ri} className="hover:bg-[var(--surface)]/60">
              {row.map((cell, ci) => (
                <td
                  key={ci}
                  className="px-3 py-2 font-mono text-[var(--text)] tabular-nums whitespace-nowrap"
                >
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function FigureImageRenderer({
  spec,
  previewUrlMap,
  compact,
  onExpand,
}: {
  spec: FigureRefVisualSpec;
  previewUrlMap?: Record<string, string>;
  compact?: boolean;
  onExpand: (url: string) => void;
}) {
  const { tr } = useLanguage();
  const [url, setUrl] = useState<string | null>(
    previewUrlMap?.[spec.figureId] || null
  );
  const [loading, setLoading] = useState(!previewUrlMap?.[spec.figureId]);

  useEffect(() => {
    const direct = previewUrlMap?.[spec.figureId];
    if (direct) {
      setUrl(direct);
      setLoading(false);
      return;
    }
    let alive = true;
    setLoading(true);
    void getFigureObjectUrl(spec.figureId).then((res) => {
      if (!alive) return;
      setUrl(res);
      setLoading(false);
    });
    return () => {
      alive = false;
    };
  }, [spec.figureId, previewUrlMap]);

  if (loading) {
    return (
      <div className="flex h-28 items-center justify-center rounded-xl bg-[var(--surface)] text-xs text-[var(--text-muted)]">
        {tr("Cargando imagen…", "Loading image…")}
      </div>
    );
  }

  if (!url) {
    return (
      <div className="flex items-start gap-2.5 rounded-xl border border-dashed border-[var(--border)] bg-[var(--surface)] p-3 text-xs">
        <ImageOff className="mt-0.5 h-4 w-4 shrink-0 text-[var(--accent-amber)]" />
        <div className="min-w-0">
          <p className="font-semibold text-[var(--text)]">
            {spec.title || tr("Figura vinculada", "Linked figure")}
          </p>
          <p className="mt-0.5 text-[var(--text-muted)]">
            {tr(
              "Este recorte se guardó localmente en otro dispositivo o se eliminó de la biblioteca",
              "This crop was saved locally on another device or removed from the library"
            )}
            {spec.sourceFileName ? ` (${spec.sourceFileName}` : ""}
            {spec.pageNumber
              ? `${spec.sourceFileName ? ", " : " ("}${tr("pág.", "p.")} ${spec.pageNumber})`
              : spec.sourceFileName
                ? ")"
                : "."}
          </p>
        </div>
      </div>
    );
  }

  return (
    <button
      type="button"
      onClick={() => onExpand(url)}
      className="group relative block w-full overflow-hidden rounded-xl bg-white p-1.5 text-left transition hover:ring-2 hover:ring-[var(--primary)]/60"
      title={tr("Ampliar imagen", "Expand image")}
    >
      <img
        src={url}
        alt={spec.title || tr("Figura de la pregunta", "Question figure")}
        className={`mx-auto w-auto object-contain ${
          compact ? "max-h-40" : "max-h-72 sm:max-h-96"
        }`}
      />
      <span className="absolute right-2.5 bottom-2.5 inline-flex items-center gap-1 rounded-lg bg-black/70 px-2 py-1 text-[10px] font-semibold text-white opacity-90 transition group-hover:opacity-100">
        <Maximize2 className="h-3 w-3" />
        <span>{tr("Ampliar", "Expand")}</span>
      </span>
    </button>
  );
}

export function QuestionVisual({
  visualText,
  previewUrlMap,
  compact = false,
}: QuestionVisualProps) {
  const { lang, tr } = useLanguage();
  const parsed = useMemo(() => parseVisualText(visualText), [visualText]);
  const [zoomUrl, setZoomUrl] = useState<string | null>(null);
  const [zoomModalOpen, setZoomModalOpen] = useState(false);

  useEffect(() => {
    if (!zoomModalOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setZoomModalOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [zoomModalOpen]);

  if (parsed.mode === "none") return null;

  if (parsed.mode === "plain") {
    return (
      <pre className="mt-3 overflow-x-auto rounded-xl border border-[var(--border)] bg-[var(--surface2)] p-3 font-mono text-xs leading-relaxed text-[var(--text)]">
        {parsed.text}
      </pre>
    );
  }

  const { spec } = parsed;
  const originLabel =
    spec.type === "chart"
      ? tr("Gráfica generada", "Generated chart")
      : spec.type === "table"
        ? tr("Tabla generada", "Generated table")
        : spec.role === "theory"
          ? tr("Biblioteca de teoría", "Theory library")
          : tr("Figura del examen", "Exam figure");

  const HeaderIcon =
    spec.type === "chart"
      ? BarChart3
      : spec.type === "table"
        ? Table2
        : spec.role === "theory"
          ? BookOpen
          : FileImage;

  return (
    <>
      <figure className="mt-3 overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--surface2)] p-3">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex min-w-0 items-center gap-1.5 font-semibold text-[var(--text)]">
            <HeaderIcon className="h-3.5 w-3.5 shrink-0 text-[var(--primary)]" />
            <span className="truncate">{spec.title}</span>
          </div>
          <div className="flex items-center gap-2 text-[11px] text-[var(--text-muted)]">
            <span>
              {originLabel}
              {spec.type === "figure" && spec.kind
                ? ` · ${getFigureKindLabel(spec.kind, lang)}`
                : ""}
              {spec.type === "figure" && spec.pageNumber
                ? ` · ${tr("pág.", "p.")} ${spec.pageNumber}`
                : ""}
            </span>
            {(spec.type === "chart" || spec.type === "table") && (
              <button
                type="button"
                onClick={() => {
                  setZoomUrl(null);
                  setZoomModalOpen(true);
                }}
                className="inline-flex items-center gap-1 rounded-md border border-[var(--border)] bg-[var(--surface)] px-2 py-0.5 text-[10px] font-semibold text-[var(--text)] hover:border-[var(--primary)]"
              >
                <Maximize2 className="h-3 w-3" />
                <span>{tr("Ampliar", "Expand")}</span>
              </button>
            )}
          </div>
        </div>

        {spec.type === "figure" && (
          <FigureImageRenderer
            spec={spec}
            previewUrlMap={previewUrlMap}
            compact={compact}
            onExpand={(url) => {
              setZoomUrl(url);
              setZoomModalOpen(true);
            }}
          />
        )}
        {spec.type === "chart" && <ChartRenderer spec={spec} />}
        {spec.type === "table" && <TableRenderer spec={spec} />}

        {spec.caption && (
          <figcaption className="mt-2 text-[11px] leading-snug text-[var(--text-muted)]">
            {spec.caption}
          </figcaption>
        )}
      </figure>

      {zoomModalOpen && (
        <div
          className="fixed inset-0 z-[70] flex items-center justify-center bg-black/80 p-3 sm:p-6 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          onClick={() => setZoomModalOpen(false)}
        >
          <div
            className="flex max-h-[92dvh] w-full max-w-4xl flex-col rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-3 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <h3 className="truncate text-sm font-bold sm:text-base">
                  {spec.title}
                </h3>
                <p className="text-xs text-[var(--text-muted)]">
                  {originLabel}
                  {spec.type === "figure" && spec.pageNumber
                    ? ` · ${tr("pág.", "p.")} ${spec.pageNumber}`
                    : ""}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setZoomModalOpen(false)}
                aria-label={tr("Cerrar vista ampliada", "Close expanded view")}
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-[var(--border)] bg-[var(--surface2)] hover:border-[var(--primary)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="flex-1 overflow-auto rounded-xl bg-[var(--surface2)] p-3">
              {spec.type === "figure" && zoomUrl && (
                <img
                  src={zoomUrl}
                  alt={spec.title}
                  className="mx-auto max-h-[75dvh] w-auto rounded-lg bg-white object-contain p-1"
                />
              )}
              {spec.type === "chart" && <ChartRenderer spec={spec} large />}
              {spec.type === "table" && <TableRenderer spec={spec} />}
            </div>
            {spec.caption && (
              <p className="mt-2 text-xs text-[var(--text-muted)]">
                {spec.caption}
              </p>
            )}
          </div>
        </div>
      )}
    </>
  );
}
