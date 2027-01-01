import * as pdfjsLib from "pdfjs-dist";
import pdfWorkerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import type { VisualFigureKind } from "./visualTypes";

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

export interface PdfPagePreview {
  pageNumber: number;
  mimeType: "image/jpeg";
  base64: string;
  width: number;
  height: number;
}

export interface PdfExtractionResult {
  pageCount: number;
  fullText: string;
  pageTexts: Array<{ pageNumber: number; text: string }>;
  scannedOrSparse: boolean;
}

export interface DetectedFigureRegion {
  pageNumber: number;
  box2d: [number, number, number, number]; // [ymin, xmin, ymax, xmax] normalizado 0..1000
  title: string;
  caption: string;
  kind: VisualFigureKind;
  keywords: string[];
  questionHint?: string;
}

export interface CroppedFigureOutput extends DetectedFigureRegion {
  blob: Blob;
  previewUrl: string;
  width: number;
  height: number;
  mimeType: string;
}

export function isPdfFile(file: File): boolean {
  const name = file.name.toLowerCase();
  return file.type === "application/pdf" || name.endsWith(".pdf");
}

async function openPdfDocument(file: File) {
  const data = new Uint8Array(await file.arrayBuffer());
  const loadingTask = pdfjsLib.getDocument({
    data,
    useSystemFonts: true,
  });
  const doc = await loadingTask.promise;
  return { loadingTask, doc };
}

function canvasToBlob(canvas: HTMLCanvasElement, mime = "image/webp", quality = 0.84): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) {
          resolve(blob);
          return;
        }
        // Respaldo JPEG si el navegador no codifica WebP
        canvas.toBlob(
          (jpg) => {
            if (jpg) resolve(jpg);
            else reject(new Error("No se pudo codificar la imagen recortada."));
          },
          "image/jpeg",
          0.84
        );
      },
      mime,
      quality
    );
  });
}

export async function extractPdfText(
  file: File,
  maxPages = 500,
  onProgress?: (page: number, total: number) => void
): Promise<PdfExtractionResult> {
  const { loadingTask, doc } = await openPdfDocument(file);
  try {
    const total = Math.min(doc.numPages, maxPages);
    const pageTexts: Array<{ pageNumber: number; text: string }> = [];
    const parts: string[] = [];
    let totalChars = 0;

    for (let p = 1; p <= total; p++) {
      onProgress?.(p, total);
      const page = await doc.getPage(p);
      const tc = await page.getTextContent();
      const lines: string[] = [];
      let currentLine = "";
      let lastY: number | null = null;

      for (const item of tc.items) {
        if (!("str" in item)) continue;
        const str = String(item.str || "");
        const y = Array.isArray(item.transform) ? Number(item.transform[5]) : null;
        if (lastY !== null && y !== null && Math.abs(y - lastY) > 4) {
          if (currentLine.trim()) lines.push(currentLine.trim());
          currentLine = str;
        } else {
          currentLine += currentLine && str && !currentLine.endsWith(" ") && !str.startsWith(" ")
            ? ` ${str}`
            : str;
        }
        if (y !== null) lastY = y;
      }
      if (currentLine.trim()) lines.push(currentLine.trim());

      const pageText = lines.join("\n").trim();
      pageTexts.push({ pageNumber: p, text: pageText });
      if (pageText) {
        parts.push(`--- Página ${p} ---\n${pageText}`);
        totalChars += pageText.length;
      }
      page.cleanup();
    }

    const avgCharsPerPage = total > 0 ? totalChars / total : 0;
    return {
      pageCount: doc.numPages,
      fullText: parts.join("\n\n").trim(),
      pageTexts,
      scannedOrSparse: totalChars < 120 || avgCharsPerPage < 40,
    };
  } finally {
    await doc.cleanup();
    await loadingTask.destroy();
  }
}

export async function renderPdfPagePreviews(
  file: File,
  options: {
    pageNumbers?: number[];
    maxPages?: number;
    maxDimension?: number;
    quality?: number;
    onProgress?: (done: number, total: number) => void;
  } = {}
): Promise<PdfPagePreview[]> {
  const maxPages = options.maxPages ?? 32;
  const maxDimension = options.maxDimension ?? 1024;
  const quality = options.quality ?? 0.72;
  const { loadingTask, doc } = await openPdfDocument(file);

  try {
    const chosen: number[] =
      options.pageNumbers && options.pageNumbers.length > 0
        ? options.pageNumbers
            .filter((n) => n >= 1 && n <= doc.numPages)
            .slice(0, maxPages)
        : Array.from(
            { length: Math.min(doc.numPages, maxPages) },
            (_, i) => i + 1
          );

    const previews: PdfPagePreview[] = [];
    for (let i = 0; i < chosen.length; i++) {
      const pageNumber = chosen[i];
      options.onProgress?.(i + 1, chosen.length);
      const page = await doc.getPage(pageNumber);
      const baseVp = page.getViewport({ scale: 1 });
      const scale = Math.min(
        1.6,
        maxDimension / Math.max(baseVp.width, baseVp.height, 1)
      );
      const vp = page.getViewport({ scale });
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(vp.width));
      canvas.height = Math.max(1, Math.round(vp.height));
      const ctx = canvas.getContext("2d");
      if (ctx) {
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        await page.render({ canvasContext: ctx, viewport: vp, canvas }).promise;
        const dataUrl = canvas.toDataURL("image/jpeg", quality);
        const comma = dataUrl.indexOf(",");
        if (comma >= 0) {
          previews.push({
            pageNumber,
            mimeType: "image/jpeg",
            base64: dataUrl.slice(comma + 1),
            width: canvas.width,
            height: canvas.height,
          });
        }
      }
      page.cleanup();
    }
    return previews;
  } finally {
    await doc.cleanup();
    await loadingTask.destroy();
  }
}

export async function cropPdfRegions(
  file: File,
  regions: DetectedFigureRegion[],
  options: {
    renderMaxDim?: number;
    cropMaxDim?: number;
    paddingNorm?: number;
  } = {}
): Promise<CroppedFigureOutput[]> {
  if (regions.length === 0) return [];
  const renderMaxDim = options.renderMaxDim ?? 1900;
  const cropMaxDim = options.cropMaxDim ?? 1200;
  const paddingNorm = options.paddingNorm ?? 14;

  const byPage = new Map<number, DetectedFigureRegion[]>();
  for (const r of regions) {
    const list = byPage.get(r.pageNumber) || [];
    list.push(r);
    byPage.set(r.pageNumber, list);
  }

  const { loadingTask, doc } = await openPdfDocument(file);
  const outputs: CroppedFigureOutput[] = [];

  try {
    for (const [pageNumber, pageRegions] of byPage.entries()) {
      if (pageNumber < 1 || pageNumber > doc.numPages) continue;
      const page = await doc.getPage(pageNumber);
      const baseVp = page.getViewport({ scale: 1 });
      const scale = Math.min(
        2.5,
        Math.max(1.2, renderMaxDim / Math.max(baseVp.width, baseVp.height, 1))
      );
      const vp = page.getViewport({ scale });
      const srcCanvas = document.createElement("canvas");
      srcCanvas.width = Math.max(1, Math.round(vp.width));
      srcCanvas.height = Math.max(1, Math.round(vp.height));
      const srcCtx = srcCanvas.getContext("2d");

      if (srcCtx) {
        srcCtx.fillStyle = "#ffffff";
        srcCtx.fillRect(0, 0, srcCanvas.width, srcCanvas.height);
        await page.render({ canvasContext: srcCtx, viewport: vp, canvas: srcCanvas }).promise;

        for (const region of pageRegions) {
          const [ry1, rx1, ry2, rx2] = region.box2d;
          const y1 = Math.max(0, Math.min(1000, Math.min(ry1, ry2) - paddingNorm));
          const x1 = Math.max(0, Math.min(1000, Math.min(rx1, rx2) - paddingNorm));
          const y2 = Math.max(0, Math.min(1000, Math.max(ry1, ry2) + paddingNorm));
          const x2 = Math.max(0, Math.min(1000, Math.max(rx1, rx2) + paddingNorm));

          const sx = Math.floor((x1 / 1000) * srcCanvas.width);
          const sy = Math.floor((y1 / 1000) * srcCanvas.height);
          const sw = Math.max(24, Math.ceil(((x2 - x1) / 1000) * srcCanvas.width));
          const sh = Math.max(24, Math.ceil(((y2 - y1) / 1000) * srcCanvas.height));
          const clampedW = Math.min(sw, srcCanvas.width - sx);
          const clampedH = Math.min(sh, srcCanvas.height - sy);
          if (clampedW < 24 || clampedH < 24) continue;

          const outScale = Math.min(1, cropMaxDim / Math.max(clampedW, clampedH, 1));
          const outW = Math.max(24, Math.round(clampedW * outScale));
          const outH = Math.max(24, Math.round(clampedH * outScale));
          const cropCanvas = document.createElement("canvas");
          cropCanvas.width = outW;
          cropCanvas.height = outH;
          const cropCtx = cropCanvas.getContext("2d");
          if (!cropCtx) continue;
          cropCtx.fillStyle = "#ffffff";
          cropCtx.fillRect(0, 0, outW, outH);
          cropCtx.drawImage(srcCanvas, sx, sy, clampedW, clampedH, 0, 0, outW, outH);

          const blob = await canvasToBlob(cropCanvas, "image/webp", 0.84);
          outputs.push({
            ...region,
            blob,
            previewUrl: URL.createObjectURL(blob),
            width: outW,
            height: outH,
            mimeType: blob.type || "image/webp",
          });
        }
      }
      page.cleanup();
    }
    return outputs;
  } finally {
    await doc.cleanup();
    await loadingTask.destroy();
  }
}
