// Inspector: page grid with detection results, and a detail view with overlays or the erased preview.
import { buildPage } from './components';
import { orderPage } from './cv/order';
import type { Analysis } from './cv/types';
import { ANALYSIS_EDGE, getConverted, state } from './state';

const PANEL = '#f59f00';
const BUBBLE = '#20c997';

type DetailMode = 'overlay' | 'erased' | 'original';

export class Inspector {
  selected = -1;
  hideEmpty = false;
  mode: DetailMode = 'overlay';
  showBubbles = false;
  private token = 0;

  constructor(
    private grid: HTMLElement,
    private detail: HTMLElement,
    private onRead: (page: number) => void,
  ) {}

  renderGrid() {
    const frag = document.createDocumentFragment();
    for (const p of state.pages) {
      const a = p.analysis;
      if (this.hideEmpty && a && a.kind === 'none') continue;
      const card = document.createElement('button');
      card.className = 'card' + (p.index === this.selected ? ' is-selected' : '') + (a?.kind === 'none' ? ' is-empty' : '');
      card.type = 'button';
      const label = !a ? (p.error ? 'Failed' : 'Waiting') : a.kind === 'comic' ? 'Comic' : a.kind === 'art' ? 'Art only' : 'No comic';
      const counts = a ? `${a.panels.length} P · ${a.bubbles.length} B` : '';
      card.innerHTML = `
        <span class="thumb">${p.thumb ? `<img src="${p.thumb}" alt="">` : ''}</span>
        <span class="meta"><span class="num">${p.index + 1}</span><span class="kind kind-${a?.kind ?? 'wait'}">${label}</span></span>
        <span class="counts">${counts}</span>`;
      card.addEventListener('click', () => this.select(p.index));
      frag.appendChild(card);
    }
    this.grid.replaceChildren(frag);
  }

  updateCard() { this.renderGrid(); }

  select(i: number) {
    this.selected = i;
    this.renderGrid();
    void this.renderDetail();
  }

  async renderDetail() {
    const tk = ++this.token;
    const p = state.pages[this.selected];
    if (!p) { this.detail.replaceChildren(); return; }
    const a = p.analysis;

    const head = document.createElement('div');
    head.className = 'detail-head';
    const stats = a
      ? `${a.panels.length} panel${a.panels.length === 1 ? '' : 's'} · ${a.bubbles.length} bubble${a.bubbles.length === 1 ? '' : 's'} · ${a.darkGutters ? 'dark' : 'light'} gutters${a.panelSource === 'model' ? ' · panels by AI model' : ''} · ${a.ms} ms`
      : p.error ?? 'Not analysed yet';
    head.innerHTML = `
      <div><h2>Page ${p.index + 1}</h2><p class="muted">${stats}</p></div>
      <div class="seg" role="group" aria-label="View">
        <button type="button" data-mode="overlay">Detection</button>
        <button type="button" data-mode="erased">Converted</button>
        <button type="button" data-mode="original">Original</button>
      </div>
      <label class="check" ${this.mode === 'erased' ? '' : 'hidden'}><input type="checkbox" data-bubbles ${this.showBubbles ? 'checked' : ''}> Show bubbles</label>
      <button type="button" class="primary" data-read ${a && a.kind !== 'none' && state.done ? '' : 'disabled'}>Read from this page</button>`;
    head.querySelectorAll<HTMLButtonElement>('[data-mode]').forEach((b) => {
      b.classList.toggle('is-on', b.dataset.mode === this.mode);
      b.addEventListener('click', () => { this.mode = b.dataset.mode as DetailMode; void this.renderDetail(); });
    });
    head.querySelector<HTMLInputElement>('[data-bubbles]')?.addEventListener('change', (e) => {
      this.showBubbles = (e.target as HTMLInputElement).checked;
      void this.renderDetail();
    });
    head.querySelector<HTMLButtonElement>('[data-read]')?.addEventListener('click', () => this.onRead(p.index));

    const body = document.createElement('div');
    body.className = 'detail-body';
    const legend = document.createElement('p');
    legend.className = 'legend muted';
    this.detail.replaceChildren(head, body, legend);
    if (!a || !state.source) return;

    if (this.mode === 'erased') {
      legend.textContent = 'What the reader is built from: each panel cut out with its bubble text erased. Tick "Show bubbles" to lay the cut-out lettering back on top.';
      body.innerHTML = '<p class="muted">Converting…</p>';
      const conv = await getConverted(p.index);
      if (tk !== this.token) return;
      const built = buildPage(conv, orderPage(a, state.dir));
      built.panels.forEach((el) => el.setAttribute('state', 'current'));
      built.bubbles.flat().forEach((b) => b.toggleAttribute('revealed', this.showBubbles));
      const frame = document.createElement('div');
      frame.className = 'page-frame';
      frame.style.aspectRatio = `${a.width} / ${a.height}`;
      frame.appendChild(built.page);
      body.replaceChildren(frame);
      const fitFrame = () => { built.page.style.transform = `scale(${frame.clientWidth / a.width})`; };
      new ResizeObserver(fitFrame).observe(frame);
      fitFrame();
      return;
    }

    const canvas = await state.source.render(p.index, ANALYSIS_EDGE);
    if (tk !== this.token) return;
    if (this.mode === 'overlay') {
      drawOverlay(canvas, a);
      legend.innerHTML = `<span class="sw" style="background:${PANEL}"></span>Panels, numbered in reading order <span class="sw" style="background:${BUBBLE}"></span>Bubbles, numbered panel.bubble`;
    }
    canvas.className = 'page-canvas';
    body.replaceChildren(canvas);
  }
}

function drawOverlay(canvas: HTMLCanvasElement, a: Analysis) {
  const ctx = canvas.getContext('2d')!;
  const s = canvas.width / a.width;
  const order = orderPage(a, state.dir);
  const lw = Math.max(2, Math.round(0.003 * canvas.width));
  const fs = Math.max(14, Math.round(0.016 * Math.max(canvas.width, canvas.height)));

  // Bubble masks.
  for (const b of a.bubbles) {
    const { x, y, w, h } = b.bbox;
    const img = ctx.getImageData(Math.round(x * s), Math.round(y * s), Math.round(w * s), Math.round(h * s));
    for (let yy = 0; yy < img.height; yy++) for (let xx = 0; xx < img.width; xx++) {
      const v = b.mask[Math.min(h - 1, Math.floor(yy / s)) * w + Math.min(w - 1, Math.floor(xx / s))];
      if (!v) continue;
      const o = (yy * img.width + xx) * 4;
      const alpha = v === 2 ? 0.28 : 0.75;
      img.data[o] = img.data[o] * (1 - alpha) + 32 * alpha;
      img.data[o + 1] = img.data[o + 1] * (1 - alpha) + 201 * alpha;
      img.data[o + 2] = img.data[o + 2] * (1 - alpha) + 151 * alpha;
    }
    ctx.putImageData(img, Math.round(x * s), Math.round(y * s));
  }

  // Panel hulls.
  ctx.lineWidth = lw;
  ctx.strokeStyle = PANEL;
  for (const p of a.panels) {
    ctx.beginPath();
    p.hull.forEach(([x, y], i) => (i ? ctx.lineTo(x * s, y * s) : ctx.moveTo(x * s, y * s)));
    ctx.closePath();
    ctx.stroke();
  }

  // Badges.
  ctx.font = `600 ${fs}px "IBM Plex Mono", monospace`;
  ctx.textBaseline = 'middle';
  const badge = (text: string, x: number, y: number, bg: string) => {
    const tw = ctx.measureText(text).width;
    const bw = tw + fs * 0.7, bh = fs * 1.4;
    ctx.fillStyle = bg;
    ctx.beginPath();
    ctx.roundRect(x, y, bw, bh, 3);
    ctx.fill();
    ctx.fillStyle = '#111';
    ctx.fillText(text, x + fs * 0.35, y + bh / 2 + 1);
  };
  order.forEach((op, j) => {
    const p = a.panels[op.index].bbox;
    badge(String(j + 1), p.x * s + lw * 2, p.y * s + lw * 2, PANEL);
    op.bubbles.forEach((bi, k) => {
      const b = a.bubbles[bi].bbox;
      badge(`${j + 1}.${k + 1}`, (b.x + b.w) * s - fs * 2.6, b.y * s - fs * 0.4, BUBBLE);
    });
  });
}
