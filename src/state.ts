import { convertPage, releasePage, type ConvertedPage } from './convert';
import type { Analysis, Direction } from './cv/types';
import type { PageSource } from './source';

export const ANALYSIS_EDGE = 1400; // px, long edge used for detection
export const FULL_EDGE = 2400; // px, long edge used for the cut-out pieces

export interface PageInfo {
  index: number;
  analysis: Analysis | null;
  thumb: string;
  error?: string;
}

export type PanelFinder = 'model' | 'gutters';
const FINDER_KEY = 'comic-reader.panel-finder';

export const state = {
  source: null as PageSource | null,
  pages: [] as PageInfo[],
  dir: 'ltr' as Direction,
  done: false,
  /** How panels are found: the AI panel model (default) or gutters alone. Remembered between visits. */
  panelFinder: (localStorage.getItem(FINDER_KEY) === 'gutters' ? 'gutters' : 'model') as PanelFinder,
  /** Set when the AI panel model could not be loaded; pages then use gutters. */
  modelError: null as string | null,
};

export function setPanelFinder(f: PanelFinder) {
  state.panelFinder = f;
  localStorage.setItem(FINDER_KEY, f);
}

// ---- analysis worker
const worker = new Worker(new URL('./cv/worker.ts', import.meta.url), { type: 'module' });
let nextId = 1;
const pending = new Map<number, { resolve: (a: Analysis) => void; reject: (e: Error) => void }>();
worker.onmessage = (e: MessageEvent<{ id: number; analysis?: Analysis; error?: string; modelError?: string | null }>) => {
  const p = pending.get(e.data.id);
  if (!p) return;
  pending.delete(e.data.id);
  if (e.data.modelError) state.modelError = e.data.modelError;
  if (e.data.analysis) p.resolve(e.data.analysis);
  else p.reject(new Error(e.data.error ?? 'analysis failed'));
};

export function analyze(img: ImageData): Promise<Analysis> {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    worker.postMessage({ id, w: img.width, h: img.height, buffer: img.data.buffer, useModel: state.panelFinder === 'model' }, [img.data.buffer]);
  });
}

// ---- converted pages, small LRU cache
const converted = new Map<number, Promise<ConvertedPage>>();
const LIMIT = 10;

export function getConverted(index: number): Promise<ConvertedPage> {
  const hit = converted.get(index);
  if (hit) {
    converted.delete(index);
    converted.set(index, hit);
    return hit;
  }
  const a = state.pages[index]?.analysis;
  if (!a || !state.source) return Promise.reject(new Error('page not analysed'));
  const src = state.source;
  const job = src.render(index, FULL_EDGE).then((full) => convertPage(full, a));
  converted.set(index, job);
  while (converted.size > LIMIT) {
    const oldest = converted.keys().next().value as number;
    converted.get(oldest)?.then(releasePage).catch(() => {});
    converted.delete(oldest);
  }
  return job;
}

export function clearConverted() {
  for (const job of converted.values()) job.then(releasePage).catch(() => {});
  converted.clear();
}
