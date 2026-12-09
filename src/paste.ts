// Pasting page images with Ctrl+V. Each paste appends to a tray; tray order is page order.

const IMAGE_URL = /^https?:\/\/\S+\.(png|jpe?g|webp|gif|avif)(\?\S*)?$/i;

/**
 * Read what a paste event carries, synchronously (clipboard data is only readable during the event).
 * Returns image files directly, plus image addresses that still need fetching (from copied web
 * content or a pasted image link).
 */
export function readClipboard(e: ClipboardEvent): { files: File[]; urls: string[] } {
  const dt = e.clipboardData;
  if (!dt) return { files: [], urls: [] };
  let files = [...dt.files].filter((f) => f.type.startsWith('image/'));
  if (!files.length) {
    files = [...dt.items]
      .filter((it) => it.kind === 'file' && it.type.startsWith('image/'))
      .map((it) => it.getAsFile())
      .filter((f): f is File => !!f);
  }
  const urls: string[] = [];
  if (!files.length) {
    // "Copy" on a web page selection puts HTML on the clipboard; take its images in order.
    const html = dt.getData('text/html');
    if (html) {
      const doc = new DOMParser().parseFromString(html, 'text/html');
      doc.querySelectorAll('img[src]').forEach((img) => urls.push(img.getAttribute('src')!));
    }
    const text = dt.getData('text/plain').trim();
    if (!urls.length && IMAGE_URL.test(text)) urls.push(text);
  }
  return { files, urls };
}

/** Turn image addresses into files: data: URLs directly, web addresses through the local fetch helper. */
export async function fetchImages(urls: string[]): Promise<File[]> {
  const out: File[] = [];
  for (const u of urls) {
    try {
      const r = u.startsWith('data:')
        ? await fetch(u)
        : u.startsWith('http')
          ? await fetch(`/api/fetch?url=${encodeURIComponent(u)}`)
          : null;
      if (!r || !r.ok) continue;
      const b = await r.blob();
      if (b.type.startsWith('image/')) out.push(new File([b], 'pasted', { type: b.type }));
    } catch { /* skip */ }
  }
  return out;
}

export class PasteTray {
  files: File[] = [];
  private urls: string[] = [];

  constructor(
    private root: HTMLElement,
    private list: HTMLOListElement,
    private actions: HTMLElement,
    private openBtn: HTMLButtonElement,
    private onOpen: (files: File[]) => void,
  ) {
    root.querySelector('#tray-clear')!.addEventListener('click', () => this.clear());
    openBtn.addEventListener('click', () => this.files.length && this.onOpen(this.files.slice()));
  }

  add(files: File[]) {
    if (!files.length) return;
    for (const f of files) {
      const n = this.files.length + 1;
      const ext = (f.type.split('/')[1] || 'png').replace('jpeg', 'jpg');
      this.files.push(new File([f], `pasted-${String(n).padStart(3, '0')}.${ext}`, { type: f.type }));
    }
    this.render();
    this.root.classList.remove('is-flash');
    void this.root.offsetWidth; // restart the highlight
    this.root.classList.add('is-flash');
    this.list.lastElementChild?.scrollIntoView({ block: 'nearest' });
  }

  move(i: number, by: number) {
    const j = i + by;
    if (j < 0 || j >= this.files.length) return;
    [this.files[i], this.files[j]] = [this.files[j], this.files[i]];
    this.render();
  }

  remove(i: number) {
    this.files.splice(i, 1);
    this.render();
  }

  clear() {
    this.files = [];
    this.render();
  }

  private render() {
    for (const u of this.urls) URL.revokeObjectURL(u);
    this.urls = this.files.map((f) => URL.createObjectURL(f));
    const items = this.files.map((_, i) => {
      const li = document.createElement('li');
      li.innerHTML = `
        <span class="shot"><img alt="Pasted page ${i + 1}" src="${this.urls[i]}"></span>
        <span class="row">
          <span class="n">${i + 1}</span>
          <button type="button" class="ghost" data-act="left" aria-label="Move page ${i + 1} earlier" ${i === 0 ? 'disabled' : ''}>&lsaquo;</button>
          <button type="button" class="ghost" data-act="right" aria-label="Move page ${i + 1} later" ${i === this.files.length - 1 ? 'disabled' : ''}>&rsaquo;</button>
          <button type="button" class="ghost" data-act="remove" aria-label="Remove page ${i + 1}">&times;</button>
        </span>`;
      li.querySelector('[data-act="left"]')!.addEventListener('click', () => this.move(i, -1));
      li.querySelector('[data-act="right"]')!.addEventListener('click', () => this.move(i, 1));
      li.querySelector('[data-act="remove"]')!.addEventListener('click', () => this.remove(i));
      return li;
    });
    this.list.replaceChildren(...items);
    const n = this.files.length;
    this.list.hidden = !n;
    this.actions.hidden = !n;
    this.openBtn.textContent = `Read ${n} pasted page${n === 1 ? '' : 's'}`;
  }
}
