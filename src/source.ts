// Turns an uploaded file (or files) into a list of renderable pages.
import { unzipSync } from 'fflate';
import * as pdfjs from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import type { Direction } from './cv/types';
import { blankRows, planCuts, TALL_RATIO } from './slice';

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

export interface PageSource {
  name: string;
  count: number;
  /** Reading direction declared by the file itself (e.g. ComicInfo.xml in a CBZ), if any. */
  direction?: Direction;
  /** Names of files that were left out because they could not be opened as images. */
  skipped?: string[];
  /** Render page `index` so its long edge is `longEdge` px. */
  render(index: number, longEdge: number): Promise<HTMLCanvasElement>;
}

const IMAGE_NAME = /\.(jpe?g|png|webp|gif|bmp|avif)$/i;
const isImage = (f: File) => f.type.startsWith('image/') || IMAGE_NAME.test(f.name);
const isPdf = (f: File) => f.type === 'application/pdf' || /\.pdf$/i.test(f.name);
const isZip = (f: File) => /\.(cbz|zip)$/i.test(f.name) || /zip/.test(f.type);
const byName = (a: File, b: File) => a.name.localeCompare(b.name, undefined, { numeric: true });

export const SUPPORTED = 'PDF, CBZ, JPG, PNG, WebP';

/**
 * Open what the user dropped or fetched. `ordered` keeps the given order for images
 * (pages pulled from a web page arrive in reading order, not in filename order).
 */
export async function openFiles(files: File[], opts: { name?: string; ordered?: boolean } = {}): Promise<PageSource> {
  const pdf = files.find(isPdf);
  if (pdf) return openPdf(pdf);
  const zip = files.find(isZip);
  if (zip) return openCbz(zip);
  const images = files.filter(isImage);
  if (!opts.ordered) images.sort(byName);
  if (images.length) return openImages(images, opts.name);
  throw new Error(`That file type is not supported yet. Use ${SUPPORTED}.`);
}

async function openPdf(file: File): Promise<PageSource> {
  const data = new Uint8Array(await file.arrayBuffer());
  const doc = await pdfjs.getDocument({ data }).promise;
  return {
    name: file.name,
    count: doc.numPages,
    async render(index, longEdge) {
      const page = await doc.getPage(index + 1);
      const base = page.getViewport({ scale: 1 });
      const scale = longEdge / Math.max(base.width, base.height);
      const vp = page.getViewport({ scale });
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(vp.width);
      canvas.height = Math.round(vp.height);
      const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx, viewport: vp }).promise;
      page.cleanup();
      return canvas;
    },
  };
}

async function openCbz(file: File): Promise<PageSource> {
  const entries = unzipSync(new Uint8Array(await file.arrayBuffer()));
  const pages: File[] = [];
  let direction: Direction | undefined;
  for (const [path, data] of Object.entries(entries)) {
    if (path.startsWith('__MACOSX/') || path.endsWith('/')) continue;
    const name = path.split('/').pop() ?? path;
    if (/^comicinfo\.xml$/i.test(name)) {
      if (/<Manga>\s*YesAndRightToLeft\s*<\/Manga>/i.test(new TextDecoder().decode(data))) direction = 'rtl';
      continue;
    }
    if (IMAGE_NAME.test(name) && !name.startsWith('.')) pages.push(new File([data], path));
  }
  if (!pages.length) throw new Error('That archive has no page images in it.');
  pages.sort(byName);
  const src = await openImages(pages, file.name);
  return { ...src, direction };
}

async function openImages(files: File[], name?: string): Promise<PageSource> {
  // One "page" per image, except tall strips, which become several page-sized slices.
  // A file that doesn't decode (a failed download saved under an image name, say) is left out
  // rather than failing the whole set.
  const skipped: string[] = [];
  const good: File[] = [];
  const slices: { file: number; y0: number; y1: number; w: number }[] = [];
  for (const f of files) {
    let bmp: ImageBitmap;
    try { bmp = await createImageBitmap(f); } catch { skipped.push(f.name); continue; }
    const i = good.push(f) - 1;
    const { width: w, height: h } = bmp;
    if (h / w <= TALL_RATIO) {
      slices.push({ file: i, y0: 0, y1: h, w });
    } else {
      // Sample the strip at a small width to find blank rows between panels.
      const sw = Math.min(360, w);
      const sh = Math.min(30000, Math.round((h * sw) / w));
      const c = document.createElement('canvas');
      c.width = sw; c.height = sh;
      const ctx = c.getContext('2d', { willReadFrequently: true })!;
      ctx.drawImage(bmp, 0, 0, sw, sh);
      const cuts = planCuts(blankRows(ctx.getImageData(0, 0, sw, sh).data, sw, sh), sh, Math.round(sw * 1.45));
      for (let k = 0; k + 1 < cuts.length; k++) {
        slices.push({ file: i, y0: Math.round((cuts[k] * h) / sh), y1: Math.round((cuts[k + 1] * h) / sh), w });
      }
    }
    bmp.close();
  }
  if (!good.length) throw new Error(`None of the ${files.length} file${files.length > 1 ? 's' : ''} could be opened as an image.`);
  files = good;
  return {
    name: name ?? (files.length === 1 ? files[0].name : `${files.length} images`),
    count: slices.length,
    skipped,
    async render(index, longEdge) {
      const s = slices[index];
      const bmp = await createImageBitmap(files[s.file], 0, s.y0, s.w, s.y1 - s.y0);
      const scale = longEdge / Math.max(bmp.width, bmp.height);
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(bmp.width * scale);
      canvas.height = Math.round(bmp.height * scale);
      const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
      bmp.close();
      return canvas;
    },
  };
}
