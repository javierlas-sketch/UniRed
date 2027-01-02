export type VisualFigureKind =
  | "chart"
  | "table"
  | "clinical"
  | "diagram"
  | "image";

export type VisualFigureRole = "theory" | "official";

export interface VisualFigureMeta {
  id: string;
  uid: string;
  subjectId: string;
  sourceFileId: string;
  sourceFileName: string;
  role: VisualFigureRole;
  pageNumber: number;
  title: string;
  caption: string;
  kind: VisualFigureKind;
  keywords: string[];
  blockId: string;
  topicId: string;
  width: number;
  height: number;
  mimeType: string;
  sizeBytes: number;
  createdAtMs: number;
}

export interface VisualFigureRecord extends VisualFigureMeta {
  blob: Blob;
}

export interface ChartSeries {
  name: string;
  unit?: string;
  points: Array<{ label: string; x?: number; y: number }>;
}

export interface ChartVisualSpec {
  type: "chart";
  chartKind: "bar" | "line" | "scatter";
  title: string;
  caption?: string;
  xLabel?: string;
  yLabel?: string;
  yUnit?: string;
  series: ChartSeries[];
}

export interface TableVisualSpec {
  type: "table";
  title: string;
  caption?: string;
  headers: string[];
  rows: string[][];
}

export interface FigureRefVisualSpec {
  type: "figure";
  figureId: string;
  title: string;
  caption?: string;
  kind?: VisualFigureKind;
  role?: VisualFigureRole;
  pageNumber?: number;
  sourceFileName?: string;
}

export type StructuredVisualSpec =
  | ChartVisualSpec
  | TableVisualSpec
  | FigureRefVisualSpec;

export type ParsedVisual =
  | { mode: "none" }
  | { mode: "plain"; text: string }
  | { mode: "structured"; spec: StructuredVisualSpec };

export const VISUAL_PREFIX = "[[UNIRED_VISUAL_V1]]";

export const FIGURE_KIND_LABELS: Record<VisualFigureKind, string> = {
  chart: "Gráfica",
  table: "Tabla",
  clinical: "Caso clínico",
  diagram: "Diagrama",
  image: "Imagen",
};

export const FIGURE_KIND_LABELS_EN: Record<VisualFigureKind, string> = {
  chart: "Chart",
  table: "Table",
  clinical: "Clinical case",
  diagram: "Diagram",
  image: "Image",
};

export function getFigureKindLabel(
  kind: VisualFigureKind,
  lang: "es" | "en" = "es"
): string {
  return lang === "en" ? FIGURE_KIND_LABELS_EN[kind] : FIGURE_KIND_LABELS[kind];
}

export function serializeVisualSpec(spec: StructuredVisualSpec): string {
  return `${VISUAL_PREFIX}${JSON.stringify(spec)}`;
}

export function isValidChartSpec(raw: unknown): raw is ChartVisualSpec {
  if (!raw || typeof raw !== "object") return false;
  const o = raw as Partial<ChartVisualSpec>;
  if (o.type !== "chart") return false;
  if (!["bar", "line", "scatter"].includes(String(o.chartKind))) return false;
  if (!Array.isArray(o.series) || o.series.length === 0) return false;
  const hasValidPoints = o.series.every(
    (s) =>
      s &&
      typeof s.name === "string" &&
      Array.isArray(s.points) &&
      s.points.length > 0 &&
      s.points.every(
        (p) => p && typeof p.y === "number" && Number.isFinite(p.y)
      )
  );
  return hasValidPoints;
}

export function isValidTableSpec(raw: unknown): raw is TableVisualSpec {
  if (!raw || typeof raw !== "object") return false;
  const o = raw as Partial<TableVisualSpec>;
  if (o.type !== "table") return false;
  if (!Array.isArray(o.headers) || o.headers.length < 2) return false;
  if (!Array.isArray(o.rows) || o.rows.length === 0) return false;
  return o.rows.every((r) => Array.isArray(r));
}

export function isValidFigureRefSpec(raw: unknown): raw is FigureRefVisualSpec {
  if (!raw || typeof raw !== "object") return false;
  const o = raw as Partial<FigureRefVisualSpec>;
  return (
    o.type === "figure" &&
    typeof o.figureId === "string" &&
    o.figureId.trim().length > 0
  );
}

export function parseVisualText(visualText?: string | null): ParsedVisual {
  const raw = String(visualText || "").trim();
  if (!raw) return { mode: "none" };
  if (!raw.startsWith(VISUAL_PREFIX)) {
    return { mode: "plain", text: raw };
  }
  const jsonPart = raw.slice(VISUAL_PREFIX.length).trim();
  try {
    const parsed = JSON.parse(jsonPart) as unknown;
    if (isValidChartSpec(parsed)) return { mode: "structured", spec: parsed };
    if (isValidTableSpec(parsed)) return { mode: "structured", spec: parsed };
    if (isValidFigureRefSpec(parsed)) return { mode: "structured", spec: parsed };
  } catch {
    // Si el JSON se corrompió al editar manualmente, mostrar como texto plano sin romper la vista
  }
  return { mode: "plain", text: raw };
}

export function normalizeChartSpec(raw: unknown): ChartVisualSpec | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  const rawKind = String(o.chartKind || "line").toLowerCase();
  const chartKind: "bar" | "line" | "scatter" =
    rawKind === "bar" || rawKind === "scatter" ? rawKind : "line";
  const title = String(o.title || "Gráfica").trim().slice(0, 140);
  const caption = String(o.caption || "").trim().slice(0, 260) || undefined;
  const xLabel = String(o.xLabel || "").trim().slice(0, 60) || undefined;
  const yLabel = String(o.yLabel || "").trim().slice(0, 60) || undefined;
  const yUnit = String(o.yUnit || "").trim().slice(0, 24) || undefined;

  if (!Array.isArray(o.series)) return null;
  const series: ChartSeries[] = [];
  for (const sRaw of o.series.slice(0, 5)) {
    if (!sRaw || typeof sRaw !== "object") continue;
    const s = sRaw as Record<string, unknown>;
    const name = String(s.name || `Serie ${series.length + 1}`).trim().slice(0, 50);
    const unit = String(s.unit || "").trim().slice(0, 24) || undefined;
    if (!Array.isArray(s.points)) continue;
    const points: Array<{ label: string; x?: number; y: number }> = [];
    for (const pRaw of s.points.slice(0, 24)) {
      if (!pRaw || typeof pRaw !== "object") continue;
      const p = pRaw as Record<string, unknown>;
      const y = Number(p.y);
      if (!Number.isFinite(y)) continue;
      const xRaw = p.x !== undefined ? Number(p.x) : NaN;
      const label = String(
        p.label ?? (Number.isFinite(xRaw) ? String(xRaw) : points.length + 1)
      )
        .trim()
        .slice(0, 32);
      points.push({
        label,
        ...(Number.isFinite(xRaw) ? { x: xRaw } : {}),
        y,
      });
    }
    if (points.length > 0) {
      series.push({ name, ...(unit ? { unit } : {}), points });
    }
  }
  if (series.length === 0) return null;
  return {
    type: "chart",
    chartKind,
    title,
    ...(caption ? { caption } : {}),
    ...(xLabel ? { xLabel } : {}),
    ...(yLabel ? { yLabel } : {}),
    ...(yUnit ? { yUnit } : {}),
    series,
  };
}

export function normalizeTableSpec(raw: unknown): TableVisualSpec | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  const title = String(o.title || "Tabla de datos").trim().slice(0, 140);
  const caption = String(o.caption || "").trim().slice(0, 260) || undefined;
  if (!Array.isArray(o.headers) || !Array.isArray(o.rows)) return null;
  const headers = o.headers
    .slice(0, 8)
    .map((h) => String(h ?? "").trim().slice(0, 60));
  if (headers.filter(Boolean).length < 2) return null;
  const rows = o.rows
    .slice(0, 20)
    .filter((r): r is unknown[] => Array.isArray(r))
    .map((r) => headers.map((_, idx) => String(r[idx] ?? "").trim().slice(0, 80)));
  if (rows.length === 0) return null;
  return {
    type: "table",
    title,
    ...(caption ? { caption } : {}),
    headers,
    rows,
  };
}

export function hasRichVisual(visualText?: string | null): boolean {
  const parsed = parseVisualText(visualText);
  return parsed.mode === "structured";
}

export function getVisualBadgeLabel(
  visualText?: string | null,
  lang: "es" | "en" = "es"
): string | null {
  const parsed = parseVisualText(visualText);
  if (parsed.mode !== "structured") return null;
  if (lang === "en") {
    if (parsed.spec.type === "chart") return "AI Chart";
    if (parsed.spec.type === "table") return "AI Table";
    return parsed.spec.role === "theory" ? "Theory figure" : "Exam figure";
  }
  if (parsed.spec.type === "chart") return "Gráfica IA";
  if (parsed.spec.type === "table") return "Tabla IA";
  return parsed.spec.role === "theory" ? "Figura teoría" : "Figura examen";
}
