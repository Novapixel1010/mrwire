import { standaloneSvg } from './scene.ts';
import type { DiagramContent, Rect } from './types.ts';

function download(blob: Blob, doc: DiagramContent, ext: string): void {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${doc.title.replace(/[^\w-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80) || 'diagram'}.${ext}`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}

const svgBlob = (doc: DiagramContent, view: Rect) => new Blob([standaloneSvg(doc, view)], { type: 'image/svg+xml' });

export function exportSvg(doc: DiagramContent, view: Rect): void {
  download(svgBlob(doc, view), doc, 'svg');
}

export async function exportPng(doc: DiagramContent, view: Rect): Promise<void> {
  // At least 2800px wide so small text prints cleanly, within browser canvas limits.
  const scale = Math.min(Math.max(2, 2800 / view.w), 8000 / Math.max(view.w, view.h));
  const url = URL.createObjectURL(svgBlob(doc, view));
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(view.w * scale);
    canvas.height = Math.round(view.h * scale);
    canvas.getContext('2d')!.drawImage(img, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, 'image/png'));
    if (!blob) throw new Error('The browser could not create the PNG.');
    download(blob, doc, 'png');
  } finally {
    URL.revokeObjectURL(url);
  }
}
