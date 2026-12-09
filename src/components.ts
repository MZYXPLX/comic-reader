// Native custom elements that a converted page is made of.
//   <comic-page width height paper>
//     <comic-panel x y w h src state="hidden|current|read">
//       <comic-bubble x y w h src revealed></comic-bubble>
// Coordinates are page units; bubble coordinates are relative to their panel.

const num = (el: HTMLElement, name: string) => Number(el.getAttribute(name) ?? 0);

class ComicPage extends HTMLElement {
  static observedAttributes = ['width', 'height', 'paper'];
  constructor() {
    super();
    this.attachShadow({ mode: 'open' }).innerHTML = `<style>
      :host { display: block; position: absolute; left: 0; top: 0; transform-origin: 0 0; }
    </style><slot></slot>`;
  }
  attributeChangedCallback() {
    this.style.width = `${num(this, 'width')}px`;
    this.style.height = `${num(this, 'height')}px`;
    this.style.background = this.getAttribute('paper') ?? '#fff';
  }
}

class ComicPanel extends HTMLElement {
  static observedAttributes = ['x', 'y', 'w', 'h', 'src'];
  private img: HTMLImageElement;
  constructor() {
    super();
    const root = this.attachShadow({ mode: 'open' });
    root.innerHTML = `<style>
      :host { position: absolute; display: block; transition: opacity 240ms ease, filter 240ms ease; }
      :host([state="hidden"]) { opacity: 0; visibility: hidden; }
      :host([state="read"]) { opacity: var(--read-opacity, 0.32); }
      img { display: block; width: 100%; height: 100%; user-select: none; -webkit-user-drag: none; }
    </style><img alt="" draggable="false"><slot></slot>`;
    this.img = root.querySelector('img')!;
  }
  attributeChangedCallback(name: string) {
    if (name === 'src') { this.img.src = this.getAttribute('src') ?? ''; return; }
    this.style.left = `${num(this, 'x')}px`;
    this.style.top = `${num(this, 'y')}px`;
    this.style.width = `${num(this, 'w')}px`;
    this.style.height = `${num(this, 'h')}px`;
  }
}

class ComicBubble extends HTMLElement {
  static observedAttributes = ['x', 'y', 'w', 'h', 'src'];
  private img: HTMLImageElement;
  constructor() {
    super();
    const root = this.attachShadow({ mode: 'open' });
    root.innerHTML = `<style>
      :host { position: absolute; display: block; opacity: 0; transition: opacity 180ms ease; pointer-events: none; }
      :host([revealed]) { opacity: 1; }
      img { display: block; width: 100%; height: 100%; }
    </style><img alt="" draggable="false">`;
    this.img = root.querySelector('img')!;
  }
  attributeChangedCallback(name: string) {
    if (name === 'src') { this.img.src = this.getAttribute('src') ?? ''; return; }
    this.style.left = `${num(this, 'x')}px`;
    this.style.top = `${num(this, 'y')}px`;
    this.style.width = `${num(this, 'w')}px`;
    this.style.height = `${num(this, 'h')}px`;
  }
}

export function defineComponents() {
  if (!customElements.get('comic-page')) customElements.define('comic-page', ComicPage);
  if (!customElements.get('comic-panel')) customElements.define('comic-panel', ComicPanel);
  if (!customElements.get('comic-bubble')) customElements.define('comic-bubble', ComicBubble);
}

import type { ConvertedPage } from './convert';
import type { OrderedPanel } from './cv/types';

/** Build the element tree for a converted page, panels in reading order. */
export function buildPage(c: ConvertedPage, order: OrderedPanel[]): { page: HTMLElement; panels: HTMLElement[]; bubbles: HTMLElement[][] } {
  const page = document.createElement('comic-page');
  page.setAttribute('width', String(c.width));
  page.setAttribute('height', String(c.height));
  page.setAttribute('paper', c.paper);
  const panels: HTMLElement[] = [];
  const bubbles: HTMLElement[][] = [];
  for (const op of order) {
    const pp = c.panels[op.index];
    const el = document.createElement('comic-panel');
    el.setAttribute('x', String(pp.box.x));
    el.setAttribute('y', String(pp.box.y));
    el.setAttribute('w', String(pp.box.w));
    el.setAttribute('h', String(pp.box.h));
    el.setAttribute('src', pp.url);
    el.setAttribute('state', 'hidden');
    const list: HTMLElement[] = [];
    for (const bi of op.bubbles) {
      const pb = pp.bubbles.get(bi);
      if (!pb) continue;
      const be = document.createElement('comic-bubble');
      be.setAttribute('x', String(pb.box.x - pp.box.x));
      be.setAttribute('y', String(pb.box.y - pp.box.y));
      be.setAttribute('w', String(pb.box.w));
      be.setAttribute('h', String(pb.box.h));
      be.setAttribute('src', pb.url);
      el.appendChild(be);
      list.push(be);
    }
    page.appendChild(el);
    panels.push(el);
    bubbles.push(list);
  }
  return { page, panels, bubbles };
}
