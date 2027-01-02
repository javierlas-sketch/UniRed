import React, { useEffect, useState } from "react";
import {
  BookOpen,
  Check,
  Edit3,
  FileImage,
  Maximize2,
  Trash2,
  X,
} from "lucide-react";
import { getFigureObjectUrl } from "../lib/figureStore";
import {
  getFigureKindLabel,
  type VisualFigureKind,
  type VisualFigureMeta,
} from "../lib/visualTypes";
import { useLanguage } from "../i18n";
import type { Block } from "../types";

export interface ReviewableFigureCrop {
  tempId: string;
  keep: boolean;
  pageNumber: number;
  title: string;
  caption: string;
  kind: VisualFigureKind;
  keywords: string[];
  blockId: string;
  topicId: string;
  questionHint?: string;
  blob: Blob;
  previewUrl: string;
  width: number;
  height: number;
  mimeType: string;
}

const KIND_OPTIONS: VisualFigureKind[] = [
  "chart",
  "table",
  "clinical",
  "diagram",
  "image",
];

function SavedFigureThumb({
  figure,
  onZoom,
}: {
  figure: VisualFigureMeta;
  onZoom: (url: string, fig: VisualFigureMeta) => void;
}) {
  const { tr } = useLanguage();
  const [url, setUrl] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    void getFigureObjectUrl(figure.id).then((res) => {
      if (alive) setUrl(res);
    });
    return () => {
      alive = false;
    };
  }, [figure.id]);

  if (!url) {
    return (
      <div className="flex h-28 items-center justify-center rounded-lg bg-[var(--surface)] text-[11px] text-[var(--text-muted)]">
        {tr("Sin vista previa", "No preview")}
      </div>
    );
  }

  return (
    <button
      type="button"
      onClick={() => onZoom(url, figure)}
      className="group relative block h-28 w-full overflow-hidden rounded-lg bg-white p-1"
      title={tr("Ampliar figura", "Expand figure")}
    >
      <img
        src={url}
        alt={figure.title}
        className="h-full w-full object-contain"
      />
      <span className="absolute right-1.5 bottom-1.5 rounded bg-black/65 p-1 text-white opacity-0 transition group-hover:opacity-100">
        <Maximize2 className="h-3 w-3" />
      </span>
    </button>
  );
}

export function FigureCropReviewGrid({
  crops,
  blocks,
  heading,
  subtitle,
  onChange,
}: {
  crops: ReviewableFigureCrop[];
  blocks: Block[];
  heading: string;
  subtitle: string;
  onChange: (next: ReviewableFigureCrop[]) => void;
}) {
  const { lang, tr } = useLanguage();
  const [zoomCrop, setZoomCrop] = useState<ReviewableFigureCrop | null>(null);

  if (crops.length === 0) return null;

  const selectedCount = crops.filter((c) => c.keep).length;

  return (
    <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface2)] p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-bold">
            {heading} ({selectedCount}/{crops.length})
          </h3>
          <p className="mt-0.5 text-xs text-[var(--text-muted)]">{subtitle}</p>
        </div>
        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => onChange(crops.map((c) => ({ ...c, keep: true })))}
            className="text-xs font-semibold text-[var(--primary)] hover:underline"
          >
            {tr("Marcar todas", "Select all")}
          </button>
          <button
            type="button"
            onClick={() => onChange(crops.map((c) => ({ ...c, keep: false })))}
            className="text-xs font-semibold text-[var(--text-muted)] hover:underline"
          >
            {tr("Desmarcar", "Deselect")}
          </button>
        </div>
      </div>

      <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {crops.map((crop) => (
          <div
            key={crop.tempId}
            className={`flex flex-col gap-2 rounded-xl border p-2.5 transition-colors ${
              crop.keep
                ? "border-[var(--primary)]/70 bg-[var(--surface)]"
                : "border-[var(--border)] bg-[var(--surface)]/50 opacity-65"
            }`}
          >
            <div className="flex items-center justify-between gap-2 text-xs">
              <label className="flex cursor-pointer items-center gap-1.5 font-semibold">
                <input
                  type="checkbox"
                  checked={crop.keep}
                  onChange={() =>
                    onChange(
                      crops.map((c) =>
                        c.tempId === crop.tempId ? { ...c, keep: !c.keep } : c
                      )
                    )
                  }
                />
                <span>{tr("Pág.", "p.")} {crop.pageNumber}</span>
              </label>
              <select
                value={crop.kind}
                onChange={(e) =>
                  onChange(
                    crops.map((c) =>
                      c.tempId === crop.tempId
                        ? { ...c, kind: e.target.value as VisualFigureKind }
                        : c
                    )
                  )
                }
                className="rounded-md border border-[var(--border)] bg-[var(--surface2)] px-1.5 py-0.5 text-[11px]"
              >
                {KIND_OPTIONS.map((k) => (
                  <option key={k} value={k}>
                    {getFigureKindLabel(k, lang)}
                  </option>
                ))}
              </select>
            </div>

            <button
              type="button"
              onClick={() => setZoomCrop(crop)}
              className="group relative h-28 w-full overflow-hidden rounded-lg bg-white p-1"
            >
              <img
                src={crop.previewUrl}
                alt={crop.title}
                className="h-full w-full object-contain"
              />
              <span className="absolute right-1.5 bottom-1.5 rounded bg-black/65 p-1 text-white opacity-80 group-hover:opacity-100">
                <Maximize2 className="h-3 w-3" />
              </span>
            </button>

            <input
              type="text"
              value={crop.title}
              onChange={(e) =>
                onChange(
                  crops.map((c) =>
                    c.tempId === crop.tempId ? { ...c, title: e.target.value } : c
                  )
                )
              }
              placeholder={tr("Título de la figura", "Figure title")}
              className="min-h-[32px] w-full rounded-lg border border-[var(--border)] bg-[var(--surface2)] px-2 text-xs font-medium"
            />

            {blocks.length > 0 && (
              <select
                value={crop.blockId}
                onChange={(e) =>
                  onChange(
                    crops.map((c) =>
                      c.tempId === crop.tempId
                        ? { ...c, blockId: e.target.value, topicId: "unclassified" }
                        : c
                    )
                  )
                }
                className="min-h-[30px] w-full rounded-lg border border-[var(--border)] bg-[var(--surface2)] px-2 text-[11px]"
              >
                <option value="">{tr("Sin bloque asignado", "No block assigned")}</option>
                {blocks.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
            )}
          </div>
        ))}
      </div>

      {zoomCrop && (
        <div
          className="fixed inset-0 z-[70] flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          onClick={() => setZoomCrop(null)}
        >
          <div
            className="max-h-[90dvh] w-full max-w-3xl rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-3 flex items-center justify-between gap-2">
              <div className="min-w-0">
                <h4 className="truncate text-sm font-bold">{zoomCrop.title}</h4>
                <p className="text-xs text-[var(--text-muted)]">
                  {getFigureKindLabel(zoomCrop.kind, lang)} · {tr("Página", "Page")}{" "}
                  {zoomCrop.pageNumber}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setZoomCrop(null)}
                className="flex h-8 w-8 items-center justify-center rounded-lg border border-[var(--border)] bg-[var(--surface2)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <img
              src={zoomCrop.previewUrl}
              alt={zoomCrop.title}
              className="mx-auto max-h-[70dvh] w-auto rounded-lg bg-white object-contain p-1"
            />
            {zoomCrop.caption && (
              <p className="mt-2 text-xs text-[var(--text-muted)]">
                {zoomCrop.caption}
              </p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

export function TheoryFigureLibrary({
  figures,
  blocks,
  onUpdateFigure,
  onDeleteFigure,
}: {
  figures: VisualFigureMeta[];
  blocks: Block[];
  onUpdateFigure: (
    figureId: string,
    patch: Partial<Pick<VisualFigureMeta, "title" | "caption" | "kind" | "blockId">>
  ) => Promise<void>;
  onDeleteFigure: (figureId: string) => Promise<void>;
}) {
  const { lang, tr } = useLanguage();
  const [roleFilter, setRoleFilter] = useState<"all" | "theory" | "official">("all");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftTitle, setDraftTitle] = useState("");
  const [draftKind, setDraftKind] = useState<VisualFigureKind>("diagram");
  const [draftBlock, setDraftBlock] = useState("");
  const [zoom, setZoom] = useState<{ url: string; fig: VisualFigureMeta } | null>(null);

  const filtered = figures.filter((f) =>
    roleFilter === "all" ? true : f.role === roleFilter
  );

  const theoryCount = figures.filter((f) => f.role === "theory").length;
  const examCount = figures.filter((f) => f.role === "official").length;

  return (
    <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-bold">
            {tr("Biblioteca visual", "Visual library")} ({figures.length})
          </h2>
          <p className="mt-0.5 text-xs text-[var(--text-muted)]">
            {tr(
              "Recortes guardados en este dispositivo desde tus PDFs de teoría y examen. La IA los empareja automáticamente con tus preguntas.",
              "Crops saved on this device from your theory and exam PDFs. AI automatically matches them with your questions."
            )}
          </p>
        </div>
        {figures.length > 0 && (
          <div className="flex gap-1 rounded-xl bg-[var(--surface2)] p-1 text-xs">
            {(
              [
                { id: "all", label: tr(`Todas (${figures.length})`, `All (${figures.length})`) },
                { id: "theory", label: tr(`Teoría (${theoryCount})`, `Theory (${theoryCount})`) },
                { id: "official", label: tr(`Examen (${examCount})`, `Exam (${examCount})`) },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setRoleFilter(opt.id)}
                className={`min-h-[30px] rounded-lg px-2.5 font-semibold whitespace-nowrap ${
                  roleFilter === opt.id
                    ? "bg-[var(--surface)] text-[var(--text)] shadow-sm"
                    : "text-[var(--text-muted)] hover:text-[var(--text)]"
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        )}
      </div>

      {filtered.length === 0 ? (
        <p className="mt-4 rounded-xl border border-dashed border-[var(--border)] bg-[var(--surface2)] p-4 text-center text-xs text-[var(--text-muted)]">
          {tr(
            "Todavía no hay figuras guardadas. Sube un PDF de teoría o examen con gráficas, tablas o casos clínicos y detectaremos los recortes automáticamente.",
            "No figures saved yet. Upload a theory or exam PDF with charts, tables, or diagrams and we'll extract them automatically."
          )}
        </p>
      ) : (
        <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {filtered.map((fig) => {
            const isEditing = editingId === fig.id;
            const blk = blocks.find((b) => b.id === fig.blockId);
            return (
              <article
                key={fig.id}
                className="flex flex-col gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface2)] p-3"
              >
                <div className="flex items-center justify-between gap-2 text-[11px]">
                  <span className="inline-flex items-center gap-1 font-semibold text-[var(--text-muted)]">
                    {fig.role === "theory" ? (
                      <BookOpen className="h-3 w-3 text-[var(--primary)]" />
                    ) : (
                      <FileImage className="h-3 w-3 text-[var(--accent-amber)]" />
                    )}
                    <span>
                      {fig.role === "theory" ? tr("Teoría", "Theory") : tr("Examen", "Exam")} ·{" "}
                      {tr("pág.", "p.")} {fig.pageNumber}
                    </span>
                  </span>
                  <span className="font-mono text-[10px] text-[var(--text-muted)]">
                    {getFigureKindLabel(fig.kind, lang)}
                  </span>
                </div>

                <SavedFigureThumb
                  figure={fig}
                  onZoom={(url, f) => setZoom({ url, fig: f })}
                />

                {isEditing ? (
                  <div className="space-y-1.5">
                    <input
                      type="text"
                      value={draftTitle}
                      onChange={(e) => setDraftTitle(e.target.value)}
                      className="min-h-[32px] w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 text-xs"
                    />
                    <div className="flex gap-1.5">
                      <select
                        value={draftKind}
                        onChange={(e) =>
                          setDraftKind(e.target.value as VisualFigureKind)
                        }
                        className="min-h-[30px] flex-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 text-[11px]"
                      >
                        {KIND_OPTIONS.map((k) => (
                          <option key={k} value={k}>
                            {getFigureKindLabel(k, lang)}
                          </option>
                        ))}
                      </select>
                      <select
                        value={draftBlock}
                        onChange={(e) => setDraftBlock(e.target.value)}
                        className="min-h-[30px] flex-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 text-[11px]"
                      >
                        <option value="">{tr("Sin bloque", "No block")}</option>
                        {blocks.map((b) => (
                          <option key={b.id} value={b.id}>
                            {b.name}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="flex justify-end gap-1.5">
                      <button
                        type="button"
                        onClick={() => setEditingId(null)}
                        className="rounded-md border border-[var(--border)] px-2 py-1 text-[11px]"
                      >
                        {tr("Cancelar", "Cancel")}
                      </button>
                      <button
                        type="button"
                        onClick={async () => {
                          await onUpdateFigure(fig.id, {
                            title: draftTitle.trim() || fig.title,
                            kind: draftKind,
                            blockId: draftBlock,
                          });
                          setEditingId(null);
                        }}
                        className="inline-flex items-center gap-1 rounded-md bg-[var(--primary)] px-2 py-1 text-[11px] font-bold text-white"
                      >
                        <Check className="h-3 w-3" />
                        {tr("Guardar", "Save")}
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="flex flex-1 flex-col justify-between gap-2">
                    <div>
                      <p className="line-clamp-2 text-xs font-semibold">
                        {fig.title}
                      </p>
                      <p className="mt-0.5 truncate text-[11px] text-[var(--text-muted)]">
                        {blk ? `${blk.name} · ` : ""}
                        {fig.sourceFileName}
                      </p>
                    </div>
                    <div className="flex items-center justify-end gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          setEditingId(fig.id);
                          setDraftTitle(fig.title);
                          setDraftKind(fig.kind);
                          setDraftBlock(fig.blockId);
                        }}
                        aria-label={tr("Editar figura", "Edit figure")}
                        className="flex h-7 w-7 items-center justify-center rounded-lg border border-[var(--border)] bg-[var(--surface)] text-[var(--text)] hover:border-[var(--primary)]"
                      >
                        <Edit3 className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => void onDeleteFigure(fig.id)}
                        aria-label={tr("Eliminar figura", "Delete figure")}
                        className="flex h-7 w-7 items-center justify-center rounded-lg border border-[var(--border)] bg-[var(--surface)] text-[var(--accent-bad)] hover:border-[var(--accent-bad)]"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}

      {zoom && (
        <div
          className="fixed inset-0 z-[70] flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          onClick={() => setZoom(null)}
        >
          <div
            className="max-h-[90dvh] w-full max-w-3xl rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-3 flex items-center justify-between gap-2">
              <div className="min-w-0">
                <h4 className="truncate text-sm font-bold">{zoom.fig.title}</h4>
                <p className="text-xs text-[var(--text-muted)]">
                  {getFigureKindLabel(zoom.fig.kind, lang)} · {zoom.fig.sourceFileName}{" "}
                  · {tr("pág.", "p.")} {zoom.fig.pageNumber}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setZoom(null)}
                className="flex h-8 w-8 items-center justify-center rounded-lg border border-[var(--border)] bg-[var(--surface2)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <img
              src={zoom.url}
              alt={zoom.fig.title}
              className="mx-auto max-h-[70dvh] w-auto rounded-lg bg-white object-contain p-1"
            />
            {zoom.fig.caption && (
              <p className="mt-2 text-xs text-[var(--text-muted)]">
                {zoom.fig.caption}
              </p>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
