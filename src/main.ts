import '@fontsource/ibm-plex-sans/400.css';
import '@fontsource/ibm-plex-sans/500.css';
import '@fontsource/ibm-plex-sans/600.css';
import '@fontsource/ibm-plex-mono/400.css';
import '@fontsource/ibm-plex-mono/600.css';
import './styles.css';

import { defineComponents } from './components';
import type { Direction } from './cv/types';
import { fromDrop, fromFolderInput, type Picked } from './folder';
import { Inspector } from './inspector';
import { Reader } from './reader';
import { fetchImages, PasteTray, readClipboard } from './paste';
import { importFromUrl } from './remote';
import { openFiles, type PageSource } from './source';
import { ANALYSIS_EDGE, analyze, clearConverted, setPanelFinder, state, type PanelFinder } from './state';

defineComponents();

const $ = <T extends HTMLElement>(sel: string) => document.querySelector<T>(sel)!;

const views = { upload: $('#upload'), inspect: $('#inspect'), read: $('#read') };
const tabs = $('#tabs');
const fileName = $('#file-name');
const progress = $('#progress');
const progressBar = $<HTMLDivElement>('#progress-bar');
const progressText = $('#progress-text');
const dirSelect = $<HTMLSelectElement>('#dir');
const finderSelect = $<HTMLSelectElement>('#finder');
const fileInput = $<HTMLInputElement>('#file-input');
const folderInput = $<HTMLInputElement>('#folder-input');
const drop = $('#drop');
const uploadError = $('#upload-error');
const readStatus = $('#read-status');
const modeBtn = $<HTMLButtonElement>('#mode');
const firstWithPanel = $<HTMLInputElement>('#first-with-panel');
const keyHint = $('#key-hint');
const urlForm = $<HTMLFormElement>('#url-form');
const urlInput = $<HTMLInputElement>('#url-input');
const urlSubmit = $<HTMLButtonElement>('#url-submit');

type View = keyof typeof views;
let view: View = 'upload';

const inspector = new Inspector($('#grid'), $('#detail'), (page) => {
  reader.rebuild(page);
  show('read');
});
const reader = new Reader($('#stage'), () => {
  readStatus.textContent = reader.describe();
  modeBtn.textContent = reader.mode === 'zoom' ? 'Zoomed to panel' : 'Whole page';
});

function show(v: View) {
  view = v;
  for (const [k, el] of Object.entries(views)) el.hidden = k !== v;
  tabs.hidden = !state.source;
  tabs.querySelectorAll<HTMLButtonElement>('[data-view]').forEach((b) => b.classList.toggle('is-on', b.dataset.view === v));
  if (v === 'read') { if (!reader.steps.length) reader.rebuild(); else reader.fit(false); }
}

tabs.querySelectorAll<HTMLButtonElement>('[data-view]').forEach((b) =>
  b.addEventListener('click', () => {
    const v = b.dataset.view as View;
    if (v === 'read' && !state.done) return;
    show(v);
  }),
);
$('#open-another').addEventListener('click', () => show('upload'));
$('#hide-empty').addEventListener('change', (e) => {
  inspector.hideEmpty = (e.target as HTMLInputElement).checked;
  inspector.renderGrid();
});

dirSelect.addEventListener('change', () => {
  state.dir = dirSelect.value as Direction;
  updateKeyHint();
  inspector.renderGrid();
  void inspector.renderDetail();
  if (reader.steps.length) reader.rebuild();
});
finderSelect.value = state.panelFinder;
finderSelect.addEventListener('change', () => {
  setPanelFinder(finderSelect.value as PanelFinder);
  if (state.source) void analyseSource(state.source, ++loadToken);
});
modeBtn.addEventListener('click',() => reader.setMode(reader.mode === 'zoom' ? 'page' : 'zoom'));
firstWithPanel.addEventListener('change', () => { reader.firstWithPanel = firstWithPanel.checked; reader.rebuild(); });
$('#prev').addEventListener('click', () => reader.prev());
$('#next').addEventListener('click', () => reader.next());
$('#stage').addEventListener('click', (e) => (e.shiftKey ? reader.prev() : reader.next()));

function updateKeyHint() {
  const fwd = state.dir === 'ltr' ? '→' : '←', back = state.dir === 'ltr' ? '←' : '→';
  keyHint.textContent = `Space or ${fwd} next · ${back} back · Z zoom/page · [ ] page · F fullscreen`;
}
updateKeyHint();

document.addEventListener('keydown', (e) => {
  if (view !== 'read' || e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return;
  const fwd = state.dir === 'ltr' ? 'ArrowRight' : 'ArrowLeft';
  const back = state.dir === 'ltr' ? 'ArrowLeft' : 'ArrowRight';
  if (e.key === ' ' || e.key === fwd || e.key === 'PageDown') { e.preventDefault(); reader.next(); }
  else if (e.key === back || e.key === 'PageUp' || e.key === 'Backspace') { e.preventDefault(); reader.prev(); }
  else if (e.key === 'z' || e.key === 'Z') reader.setMode(reader.mode === 'zoom' ? 'page' : 'zoom');
  else if (e.key === ']') reader.nextPage();
  else if (e.key === '[') reader.prevPage();
  else if (e.key === 'f' || e.key === 'F') {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void views.read.requestFullscreen();
  }
});

// Touch: swipe to move.
let touchX = 0;
$('#stage').addEventListener('touchstart', (e) => { touchX = e.touches[0].clientX; }, { passive: true });
$('#stage').addEventListener('touchend', (e) => {
  const dx = e.changedTouches[0].clientX - touchX;
  if (Math.abs(dx) < 40) return;
  const forward = state.dir === 'ltr' ? dx < 0 : dx > 0;
  if (forward) reader.next(); else reader.prev();
});

// ---- opening files
fileInput.addEventListener('change', () => { if (fileInput.files?.length) void load([...fileInput.files]); fileInput.value = ''; });
folderInput.addEventListener('change', () => {
  if (folderInput.files?.length) openPicked(fromFolderInput(folderInput.files));
  folderInput.value = '';
});
drop.addEventListener('click', () => fileInput.click());
drop.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileInput.click(); } });
$('#choose-folder').addEventListener('click', () => folderInput.click());
for (const ev of ['dragenter', 'dragover']) document.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('is-over'); });
for (const ev of ['dragleave', 'drop']) document.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove('is-over'); });
document.addEventListener('drop', (e) => {
  const dt = (e as DragEvent).dataTransfer;
  if (!dt) return;
  // Entries must be taken from the drop event right away; the list is emptied once it returns.
  fromDrop(dt)
    .then(openPicked)
    .catch((err) => { uploadError.textContent = `Could not read what was dropped: ${err instanceof Error ? err.message : err}`; show('upload'); });
});

function openPicked(p: Picked) {
  if (!p.files.length) {
    uploadError.textContent = p.folder ? `The folder "${p.folder}" is empty.` : '';
    show('upload');
    return;
  }
  // A folder is already sorted by path, so keep that order.
  void load(p.files, p.folder ? { name: p.folder, ordered: true } : {});
}

let loadToken = 0;

// ---- pasting page images: each Ctrl+V adds the next page to the tray
const tray = new PasteTray($('#paste'), $<HTMLOListElement>('#tray'), $('#tray-actions'), $<HTMLButtonElement>('#tray-open'), (files) => {
  void load(files, { name: `Pasted pages (${files.length})`, ordered: true });
});
document.addEventListener('paste', (e) => {
  const inField = e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement;
  const { files, urls } = readClipboard(e);
  // Text pasted into a field (e.g. a link into the link box) is left alone.
  if (!files.length && (inField || !urls.length)) return;
  e.preventDefault();
  uploadError.textContent = '';
  if (view !== 'upload') show('upload');
  if (files.length) { tray.add(files); return; }
  void fetchImages(urls).then((got) => {
    if (got.length) tray.add(got);
    else uploadError.textContent = 'The pasted content had no image that could be loaded. Try right-clicking the image and choosing Copy image.';
  });
});

urlForm.addEventListener('submit', (e) => {
  e.preventDefault();
  void loadUrl(urlInput.value.trim());
});

async function loadUrl(url: string) {
  const tk = ++loadToken;
  uploadError.textContent = '';
  urlSubmit.disabled = true;
  progress.hidden = false;
  progressBar.style.width = '0%';
  try {
    const got = await importFromUrl(url, (text, frac) => {
      if (tk !== loadToken) return;
      progressText.textContent = text;
      if (frac !== undefined) progressBar.style.width = `${frac * 100}%`;
    });
    if (tk !== loadToken) return;
    await load(got.files, { name: got.name, ordered: got.ordered });
  } catch (err) {
    if (tk !== loadToken) return;
    uploadError.textContent = err instanceof Error ? err.message : String(err);
    progress.hidden = true;
  } finally {
    urlSubmit.disabled = false;
  }
}

async function load(files: File[], opts: { name?: string; ordered?: boolean } = {}) {
  const tk = ++loadToken;
  uploadError.textContent = '';
  let source;
  try {
    source = await openFiles(files, opts);
  } catch (err) {
    uploadError.textContent = err instanceof Error ? err.message : String(err);
    show('upload');
    return;
  }
  state.source = source;
  if (source.direction) { state.dir = source.direction; dirSelect.value = source.direction; updateKeyHint(); }
  await analyseSource(source, tk);
}

/** Analyse every page of `source` (again, after the panel finder changes). */
async function analyseSource(source: PageSource, tk: number) {
  clearConverted();
  state.done = false;
  state.modelError = null;
  state.pages = Array.from({ length: source.count }, (_, index) => ({ index, analysis: null, thumb: '' }));
  reader.steps = [];
  fileName.textContent = source.name;
  inspector.selected = -1;
  inspector.renderGrid();
  $('#detail').replaceChildren();
  show('inspect');
  progress.hidden = false;
  setReadEnabled(false);

  const t0 = performance.now();
  let rendering = source.render(0, ANALYSIS_EDGE);
  for (let i = 0; i < source.count; i++) {
    progressText.textContent = `Analysing page ${i + 1} of ${source.count}`;
    progressBar.style.width = `${(i / source.count) * 100}%`;
    try {
      const canvas = await rendering;
      if (tk !== loadToken) return;
      if (i + 1 < source.count) rendering = source.render(i + 1, ANALYSIS_EDGE);
      state.pages[i].thumb = thumbnail(canvas);
      const ctx = canvas.getContext('2d')!;
      state.pages[i].analysis = await analyze(ctx.getImageData(0, 0, canvas.width, canvas.height));
    } catch (err) {
      state.pages[i].error = err instanceof Error ? err.message : String(err);
      if (i + 1 < source.count) rendering = source.render(i + 1, ANALYSIS_EDGE);
    }
    if (tk !== loadToken) return;
    inspector.updateCard();
    if (inspector.selected < 0 && state.pages[i].analysis && state.pages[i].analysis!.kind !== 'none') inspector.select(i);
  }
  state.done = true;
  const comic = state.pages.filter((p) => p.analysis && p.analysis.kind !== 'none').length;
  progressBar.style.width = '100%';
  progressText.textContent = `${source.count} pages analysed in ${((performance.now() - t0) / 1000).toFixed(1)} s · comic found on ${comic}`;
  if (state.panelFinder === 'model') {
    progressText.textContent += state.modelError ? ' · AI panel model could not load, so panels came from gutters' : ' · panels by AI model';
  }
  const skipped = source.skipped ?? [];
  if (skipped.length) {
    const list = skipped.length > 6 ? `${skipped.slice(0, 6).join(', ')} and ${skipped.length - 6} more` : skipped.join(', ');
    progressText.textContent += ` · ${skipped.length} file${skipped.length > 1 ? 's' : ''} skipped because ${skipped.length > 1 ? "they aren't images" : "it isn't an image"}: ${list}`;
    progressText.title = skipped.join('\n');
  } else {
    progressText.title = '';
  }
  setReadEnabled(comic > 0);
  if (inspector.selected < 0) inspector.select(0);
  else void inspector.renderDetail();
}

function setReadEnabled(on: boolean) {
  const b = tabs.querySelector<HTMLButtonElement>('[data-view="read"]')!;
  b.disabled = !on;
  b.title = on ? '' : state.done ? 'No comic pages found' : 'Available once every page is analysed';
}

function thumbnail(src: HTMLCanvasElement): string {
  const w = 200, h = Math.round((src.height / src.width) * w);
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d')!;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(src, 0, 0, w, h);
  return c.toDataURL('image/jpeg', 0.75);
}

show('upload');
if (import.meta.env.DEV) (window as unknown as { __cr: unknown }).__cr = { state, reader, inspector, load };

// Hosted as static files (Netlify): the link-import server in server/ isn't there.
if (import.meta.env.VITE_STATIC) urlForm.hidden = true;

const DEMO = `${import.meta.env.BASE_URL}demo/my-secret-marriage-008-1954.pdf`;
const demoBtn = $<HTMLButtonElement>('#demo');
demoBtn.addEventListener('click', async () => {
  demoBtn.disabled = true;
  uploadError.textContent = '';
  try {
    const r = await fetch(DEMO);
    if (!r.ok) throw new Error('The demo comic could not be downloaded.');
    const b = await r.blob();
    await load([new File([b], 'My Secret Marriage 8 (1954).pdf', { type: 'application/pdf' })]);
  } catch (err) {
    uploadError.textContent = err instanceof Error ? err.message : String(err);
  } finally {
    demoBtn.disabled = false;
  }
});

// Dev convenience: ?src=/test-comics/sample.pdf opens a file served next to the app.
const srcParam = new URLSearchParams(location.search).get('src');
if (srcParam) {
  fetch(srcParam)
    .then((r) => { if (!r.ok) throw new Error(`Could not load ${srcParam}`); return r.blob(); })
    .then((b) => load([new File([b], srcParam.split('/').pop() ?? 'file', { type: b.type })]))
    .catch((err) => { uploadError.textContent = String(err.message ?? err); });
}
