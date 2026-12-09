// Import a comic from a pasted link: a direct file (PDF, CBZ, image), an Internet Archive item,
// or a web page (rendered in a hidden browser by server/render.ts, falling back to the page source).

export type Progress = (text: string, fraction?: number) => void;

const IMAGE_EXT = /\.(jpe?g|png|webp|avif|gif)(\?|#|$)/i;
const ARCHIVE_EXT = /\.(cbz|zip|pdf)(\?|#|$)/i;
const NOT_A_PAGE = /(logo|icon|avatar|sprite|banner|button|emoji|favicon|badge|spinner|loading|pixel|blank|social|share|flag)/i;
const MIN_LONG = 700, MIN_SHORT = 300; // smaller images are thumbnails or decoration

interface Fetched { blob: Blob; type: string; finalUrl: string }

class FetchError extends Error {
  constructor(message: string, public upstreamStatus?: number) { super(message); }
}

async function proxied(url: string, referer?: string): Promise<Fetched> {
  const q = `url=${encodeURIComponent(url)}${referer ? `&referer=${encodeURIComponent(referer)}` : ''}`;
  const r = await fetch(`/api/fetch?${q}`);
  if (!r.ok) {
    const up = Number(r.headers.get('x-upstream-status')) || undefined;
    throw new FetchError((await r.text()) || `Fetching ${url} failed.`, up ?? (r.status === 403 ? 403 : undefined));
  }
  return { blob: await r.blob(), type: r.headers.get('content-type') ?? '', finalUrl: r.headers.get('x-final-url') ?? url };
}

const isHtml = (type: string) => /text\/html|application\/xhtml/i.test(type);

function fileName(url: string, type: string, index?: number): string {
  let base = decodeURIComponent(new URL(url).pathname.split('/').pop() || 'file');
  if (!/\.[a-z0-9]{2,4}$/i.test(base)) {
    const ext = /pdf/.test(type) ? 'pdf' : /zip/.test(type) ? 'cbz' : /png/.test(type) ? 'png' : /webp/.test(type) ? 'webp' : 'jpg';
    base = `${base}.${ext}`;
  }
  return index === undefined ? base : `${String(index + 1).padStart(4, '0')}-${base}`;
}

/** Best image URL for an <img>/<source>: a wrapping full-size link, the largest srcset entry, lazy-load attributes, then src. */
function bestSource(el: Element): string | null {
  const link = el.closest('a[href]')?.getAttribute('href');
  if (link && IMAGE_EXT.test(link)) return link;
  const srcset = el.getAttribute('srcset') || el.getAttribute('data-srcset');
  if (srcset) {
    let best = '', bestN = -1;
    for (const part of srcset.split(',')) {
      const [u, d] = part.trim().split(/\s+/);
      const n = d ? parseFloat(d) : 1;
      if (u && n > bestN) { best = u; bestN = n; }
    }
    if (best) return best;
  }
  // Lazy-loading puts the real address in a data-* attribute and a placeholder in src.
  for (const a of ['data-src', 'data-original', 'data-lazy-src', 'data-url', 'data-full', 'data-hi-res', 'data-zoom-src']) {
    const v = el.getAttribute(a);
    if (v && !v.startsWith('data:')) return v;
  }
  for (const attr of [...el.attributes]) {
    if (attr.name.startsWith('data-') && IMAGE_EXT.test(attr.value) && !attr.value.startsWith('data:')) return attr.value;
  }
  const src = el.getAttribute('src');
  return src && !src.startsWith('data:') ? src : null;
}

export function extractPage(html: string, pageUrl: string) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const base = doc.querySelector('base[href]')?.getAttribute('href');
  const baseUrl = base ? new URL(base, pageUrl).href : pageUrl;
  const abs = (u: string) => { try { return new URL(u.trim(), baseUrl).href; } catch { return null; } };

  const images: string[] = [];
  const seenNames = new Set<string>();
  const add = (u: string | null) => {
    const a = u && abs(u);
    if (!a || /\.svg(\?|$)/i.test(a)) return;
    const name = new URL(a).pathname.split('/').pop() ?? '';
    if (NOT_A_PAGE.test(name) || seenNames.has(name)) return;
    seenNames.add(name);
    images.push(a);
  };
  doc.querySelectorAll('img, picture source').forEach((el) => add(bestSource(el)));
  doc.querySelectorAll('a[href]').forEach((a) => { const h = a.getAttribute('href')!; if (IMAGE_EXT.test(h)) add(h); });

  const archives = [...doc.querySelectorAll('a[href]')]
    .map((a) => a.getAttribute('href')!)
    .filter((h) => ARCHIVE_EXT.test(h))
    .map(abs)
    .filter((u): u is string => !!u);

  const nextEl =
    doc.querySelector('a[rel~="next"][href], link[rel~="next"][href]') ??
    [...doc.querySelectorAll('a[href]')].find((a) => {
      const t = (a.textContent ?? '').trim();
      return /^(next( page)?|›|»|>|→)$/i.test(t) || /^next/i.test(a.getAttribute('aria-label') ?? '');
    }) ??
    null;
  const next = nextEl ? abs(nextEl.getAttribute('href')!) : null;
  const title = (doc.querySelector('meta[property="og:title"]')?.getAttribute('content') || doc.title || '').trim().slice(0, 90);
  return { images, archives, next, title };
}

export interface Imported { files: File[]; name: string; ordered: boolean }

const asFile = (f: Fetched, name?: string): Imported => ({
  files: [new File([f.blob], fileName(f.finalUrl, f.type), { type: f.type })],
  name: name ?? fileName(f.finalUrl, f.type),
  ordered: true,
});

export async function importFromUrl(url: string, progress: Progress): Promise<Imported> {
  let u: URL;
  try { u = new URL(url); } catch { throw new Error('That is not a valid link.'); }
  if (/(^|\.)archive\.org$/i.test(u.hostname)) return importArchive(u, progress);

  progress('Fetching the link…');
  // A quick plain request tells files from web pages. Some sites refuse anything that isn't a
  // browser; then go straight to the hidden browser, which still stops at any bot check.
  let first: Fetched | null = null;
  let refusal: FetchError | null = null;
  try {
    first = await proxied(url);
  } catch (err) {
    if (!(err instanceof FetchError) || !err.upstreamStatus || ![401, 403, 406, 429, 503].includes(err.upstreamStatus)) throw err;
    refusal = err;
  }
  if (first && !isHtml(first.type)) return asFile(first);

  // A web page: load it in a hidden browser so images added by scripts or lazy loading are seen.
  try {
    return await renderImport(first?.finalUrl ?? url, progress);
  } catch (err) {
    if (!(err instanceof RenderError)) throw err;
    if (!first) throw err.status === 501 && refusal ? refusal : err;
    if (err.status === 501) {
      progress('No browser available for loading pages; reading the page source instead…');
      return staticImport(first, url, progress);
    }
    if (err.status === 422) {
      // Nothing image-like rendered; the page may still link a PDF/CBZ download.
      try { return await staticImport(first, url, progress); } catch { throw err; }
    }
    throw err;
  }
}

class RenderError extends Error {
  constructor(message: string, public status: number) { super(message); }
}

async function renderImport(url: string, progress: Progress): Promise<Imported> {
  const r = await fetch(`/api/render?url=${encodeURIComponent(url)}`);
  if (!r.ok || !r.body) throw new RenderError('Loading pages in a browser is unavailable.', 501);
  const reader = r.body.pipeThrough(new TextDecoderStream()).getReader();
  let buf = '';
  let result: { job: string; title: string; count: number; names: string[] } | null = null;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += value;
    let nl: number;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      if (msg.type === 'progress') progress(msg.text);
      else if (msg.type === 'error') throw new RenderError(msg.message, msg.status);
      else if (msg.type === 'result') result = msg;
    }
  }
  if (!result) throw new RenderError('The hidden browser stopped without a result.', 500);
  const files: File[] = [];
  for (let i = 0; i < result.count; i++) {
    progress(`Collecting images: ${i + 1} of ${result.count}`, (i + 1) / result.count);
    const b = await (await fetch(`/api/render-file?job=${result.job}&i=${i}`)).blob();
    files.push(new File([b], `${String(i + 1).padStart(4, '0')}-${result.names[i]}`, { type: b.type }));
  }
  return { files, name: result.title, ordered: true };
}

// ---- Internet Archive: read the item's file list from its public metadata API and pick the comic file.
interface IaFile { name: string; format?: string; size?: string; source?: string }

async function importArchive(u: URL, progress: Progress): Promise<Imported> {
  const m = u.pathname.match(/^\/(details|download|stream|embed)\/([^/]+)(?:\/(.+))?/);
  if (!m) throw new Error('That Internet Archive link does not point to an item. Use a link like archive.org/details/<item>.');
  const [, kind, id, rest] = m;
  const inPath = rest ? decodeURIComponent(rest).replace(/\/$/, '') : '';
  if (kind === 'download' && inPath && /\.[a-z0-9]{2,4}$/i.test(inPath)) {
    progress(`Downloading ${inPath}…`);
    return asFile(await proxied(u.href));
  }
  progress('Reading the Internet Archive item…');
  const meta = JSON.parse(await (await proxied(`https://archive.org/metadata/${encodeURIComponent(id)}`)).blob.text());
  if (!meta || !Array.isArray(meta.files) || !meta.files.length) throw new Error('That Internet Archive item was not found, or it has no files.');
  if (meta.is_dark || meta.metadata?.['access-restricted-item'] === 'true' || meta.metadata?.['access-restricted-item'] === true) {
    throw new Error('That item is lending-library only (borrow to read), so it cannot be downloaded.');
  }
  const title: string = (Array.isArray(meta.metadata?.title) ? meta.metadata.title[0] : meta.metadata?.title) || id;
  const files: IaFile[] = meta.files;
  const named = inPath ? files.filter((f) => f.name === inPath) : [];
  const pick = (re: RegExp) => files.filter((f) => re.test(f.name)).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  const cbz = pick(/\.cbz$/i), pdf = pick(/\.pdf$/i), cbr = pick(/\.cbr$/i);
  const download = async (f: IaFile, note = '') => {
    const mb = f.size ? ` (${(Number(f.size) / 1048576).toFixed(1)} MB)` : '';
    progress(`Downloading ${f.name}${mb}…`);
    const path = f.name.split('/').map(encodeURIComponent).join('/');
    return asFile(await proxied(`https://archive.org/download/${encodeURIComponent(id)}/${path}`), title + note);
  };
  if (named.length) return download(named[0]);
  const choice = cbz.length ? cbz : pdf;
  if (choice.length) return download(choice[0], choice.length > 1 ? ` (1 of ${choice.length}; paste a link to a specific file for another)` : '');

  // Plain page images in the item (not thumbnails).
  const pages = pick(/\.(jpe?g|png|webp)$/i).filter((f) => f.source === 'original' && !/thumb/i.test(f.name));
  if (pages.length) {
    const out: File[] = [];
    for (let i = 0; i < pages.length; i++) {
      progress(`Downloading images: ${i + 1} of ${pages.length}`, (i + 1) / pages.length);
      const path = pages[i].name.split('/').map(encodeURIComponent).join('/');
      const r = await proxied(`https://archive.org/download/${encodeURIComponent(id)}/${path}`);
      out.push(new File([r.blob], `${String(i + 1).padStart(4, '0')}-${pages[i].name.split('/').pop()}`, { type: r.type }));
    }
    return { files: out, name: title, ordered: true };
  }
  if (cbr.length) throw new Error('That item only has CBR files, which the app cannot open yet.');
  throw new Error('That item has no PDF, CBZ or page images the app can open.');
}

async function staticImport(first: Fetched, url: string, progress: Progress): Promise<Imported> {
  const host = new URL(first.finalUrl).host;
  let page = extractPage(await first.blob.text(), first.finalUrl);
  const title = page.title || host;
  const all = [...page.images];

  // Readers that show one page per web page: follow "next" links.
  const visited = new Set([first.finalUrl, url]);
  let next = page.next;
  if (all.length <= 2 && next) {
    while (next && !visited.has(next) && visited.size < 200) {
      progress(`Following page links (${visited.size} pages so far)…`);
      visited.add(next);
      const r = await proxied(next, first.finalUrl).catch(() => null);
      if (!r || !isHtml(r.type)) break;
      page = extractPage(await r.blob.text(), r.finalUrl);
      const fresh = page.images.filter((u) => !all.includes(u));
      if (!fresh.length) break;
      all.push(...fresh);
      next = page.next;
    }
  }

  // No page images but a downloadable archive or PDF linked: use that.
  if (!all.length && page.archives.length) {
    progress('Downloading the linked file…');
    const f = await proxied(page.archives[0], first.finalUrl);
    return { files: [new File([f.blob], fileName(f.finalUrl, f.type), { type: f.type })], name: title, ordered: true };
  }
  if (!all.length) throw new Error('No images were found on that page.');

  // Download candidates (two at a time; the helper spaces requests per site) and keep page-sized ones.
  const kept: (File | null)[] = new Array(all.length).fill(null);
  const pageUrl = first.finalUrl;
  let done = 0;
  const refused = new Map<number, number>(); // upstream status -> count
  let failed = 0, small = 0, notImage = 0;
  let largest = '';
  let largestArea = 0;
  const worker = async (start: number) => {
    for (let i = start; i < all.length; i += 2) {
      try {
        const r = await proxied(all[i], pageUrl);
        if (r.type.startsWith('image/') || IMAGE_EXT.test(r.finalUrl)) {
          const bmp = await createImageBitmap(r.blob);
          const long = Math.max(bmp.width, bmp.height), short = Math.min(bmp.width, bmp.height);
          if (bmp.width * bmp.height > largestArea) { largestArea = bmp.width * bmp.height; largest = `${bmp.width}x${bmp.height}`; }
          bmp.close();
          if (long >= MIN_LONG && short >= MIN_SHORT) kept[i] = new File([r.blob], fileName(r.finalUrl, r.type, i), { type: r.blob.type || r.type });
          else small++;
        } else notImage++;
      } catch (err) {
        const st = err instanceof FetchError ? err.upstreamStatus : undefined;
        if (st) refused.set(st, (refused.get(st) ?? 0) + 1); else failed++;
      }
      done++;
      progress(`Downloading images: ${done} of ${all.length}`, done / all.length);
    }
  };
  await Promise.all([worker(0), worker(1)]);
  const files = kept.filter((f): f is File => !!f);
  if (!files.length) {
    const parts: string[] = [];
    for (const [st, n] of refused) parts.push(`${n} refused by the site (${st})`);
    if (small) parts.push(`${small} too small to be pages (largest ${largest})`);
    if (notImage) parts.push(`${notImage} were not images`);
    if (failed) parts.push(`${failed} failed to load`);
    let msg = `Found ${all.length} images on that page, but none could be used: ${parts.join(', ')}.`;
    if (small && !refused.size) msg += ' The full-size pages are probably added by a script after the page loads, which this importer cannot see. Download the comic from the site and drop the file in instead.';
    if (refused.size) msg += ' The site is refusing automated downloads; download the comic there and drop the file in instead.';
    throw new Error(msg);
  }
  return { files, name: title, ordered: true };
}
