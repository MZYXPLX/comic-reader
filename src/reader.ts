// Sequential reader: steps through panels and bubbles, driving the comic-* elements.
import { buildPage } from './components';
import { orderPage } from './cv/order';
import type { OrderedPanel, Rect } from './cv/types';
import { getConverted, state } from './state';

interface Step { page: number; panel: number; bubble: number } // bubble -1 = panel shown, no bubbles yet

interface Shown {
  page: number;
  el: HTMLElement;
  panels: HTMLElement[];
  bubbles: HTMLElement[][];
  order: OrderedPanel[];
}

export type ViewMode = 'zoom' | 'page';

export class Reader {
  steps: Step[] = [];
  pos = 0;
  mode: ViewMode = 'zoom';
  firstWithPanel = false;
  private shown: Shown | null = null;
  private token = 0;

  constructor(private stage: HTMLElement, private onChange: () => void) {
    new ResizeObserver(() => this.fit(false)).observe(stage);
  }

  /** Rebuild the step list (after direction/option changes), keeping roughly the same place. */
  rebuild(startPage?: number) {
    const keep = this.steps[this.pos];
    this.steps = [];
    for (const p of state.pages) {
      const a = p.analysis;
      if (!a || a.kind === 'none') continue;
      orderPage(a, state.dir).forEach((op, j) => {
        if (!op.bubbles.length || !this.firstWithPanel) this.steps.push({ page: p.index, panel: j, bubble: -1 });
        op.bubbles.forEach((_, k) => this.steps.push({ page: p.index, panel: j, bubble: k }));
      });
    }
    const target = startPage ?? keep?.page;
    let pos = target === undefined ? 0 : this.steps.findIndex((s) => s.page >= target);
    if (keep && startPage === undefined) {
      const exact = this.steps.findIndex((s) => s.page === keep.page && s.panel === keep.panel && s.bubble >= keep.bubble);
      if (exact >= 0) pos = exact;
    }
    this.pos = Math.max(0, pos);
    this.shown = null;
    void this.render();
  }

  get step(): Step | undefined { return this.steps[this.pos]; }

  next() { if (this.pos < this.steps.length - 1) { this.pos++; void this.render(); } }
  prev() { if (this.pos > 0) { this.pos--; void this.render(); } }

  nextPage() {
    const cur = this.step?.page;
    const i = this.steps.findIndex((s) => s.page > (cur ?? -1));
    if (i >= 0) { this.pos = i; void this.render(); }
  }
  prevPage() {
    const cur = this.step?.page;
    if (cur === undefined) return;
    const earlier = this.steps.filter((s) => s.page < cur);
    if (!earlier.length) { this.pos = 0; void this.render(); return; }
    const page = earlier[earlier.length - 1].page;
    this.pos = this.steps.findIndex((s) => s.page === page);
    void this.render();
  }

  setMode(m: ViewMode) { this.mode = m; this.fit(true); this.onChange(); }

  async render() {
    const s = this.step;
    if (!s) {
      this.stage.replaceChildren(message('No comic pages were found in this file.'));
      this.onChange();
      return;
    }
    if (!this.shown || this.shown.page !== s.page) {
      const tk = ++this.token;
      if (!this.shown) this.stage.replaceChildren(message('Preparing page…'));
      const conv = await getConverted(s.page);
      if (tk !== this.token) return;
      const a = state.pages[s.page].analysis!;
      const order = orderPage(a, state.dir);
      const built = buildPage(conv, order);
      this.stage.replaceChildren(built.page);
      this.shown = { page: s.page, el: built.page, panels: built.panels, bubbles: built.bubbles, order };
      this.applyStates(s);
      this.fit(false);
      // Prefetch the next comic page so turning the page doesn't wait.
      const nextPage = this.steps.find((x) => x.page > s.page)?.page;
      if (nextPage !== undefined) void getConverted(nextPage).catch(() => {});
    } else {
      this.applyStates(s);
      this.fit(true);
    }
    this.onChange();
  }

  private applyStates(s: Step) {
    const sh = this.shown!;
    sh.panels.forEach((el, j) => {
      el.setAttribute('state', j < s.panel ? 'read' : j === s.panel ? 'current' : 'hidden');
      sh.bubbles[j].forEach((b, k) => b.toggleAttribute('revealed', j < s.panel || (j === s.panel && k <= s.bubble)));
    });
  }

  fit(animate: boolean) {
    const sh = this.shown, s = this.step;
    if (!sh || !s) return;
    const a = state.pages[sh.page].analysis!;
    const sw = this.stage.clientWidth, shh = this.stage.clientHeight;
    if (!sw || !shh) return;
    let r: Rect = { x: 0, y: 0, w: a.width, h: a.height };
    let pad = 0.02 * Math.max(a.width, a.height);
    if (this.mode === 'zoom') {
      const op = sh.order[s.panel];
      r = { ...a.panels[op.index].bbox };
      for (const bi of op.bubbles) r = union(r, a.bubbles[bi].bbox);
      pad = 0.025 * Math.max(a.width, a.height);
    }
    const scale = Math.min(sw / (r.w + 2 * pad), shh / (r.h + 2 * pad));
    const tx = sw / 2 - (r.x + r.w / 2) * scale;
    const ty = shh / 2 - (r.y + r.h / 2) * scale;
    sh.el.style.transition = animate ? 'transform 480ms cubic-bezier(.22,.8,.24,1)' : 'none';
    sh.el.style.transform = `translate(${tx}px, ${ty}px) scale(${scale})`;
  }

  describe(): string {
    const s = this.step, sh = this.shown;
    if (!s) return '';
    const n = sh?.page === s.page ? sh.order.length : undefined;
    const m = sh?.page === s.page ? sh.order[s.panel]?.bubbles.length ?? 0 : 0;
    const parts = [`Page ${s.page + 1}`, `Panel ${s.panel + 1}${n ? ` of ${n}` : ''}`];
    if (m) parts.push(s.bubble < 0 ? `${m} bubble${m > 1 ? 's' : ''} hidden` : `Bubble ${s.bubble + 1} of ${m}`);
    return parts.join(' · ');
  }
}

function union(a: Rect, b: Rect): Rect {
  const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y);
  return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
}

function message(text: string): HTMLElement {
  const p = document.createElement('p');
  p.className = 'stage-msg';
  p.textContent = text;
  return p;
}
