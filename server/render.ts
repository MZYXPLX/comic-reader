// Dev-server middleware: GET /api/render?url=... opens the page in a headless Chrome/Edge (the
// one already installed), scrolls so lazy-loaded images appear, and collects the page images
// that actually loaded. Streams progress as NDJSON, then a result with a job id; the images are
// served from memory by GET /api/render-file?job=...&i=...
//
// Same rules as the plain fetch helper: robots.txt is obeyed, private addresses are refused,
// and bot checks / CAPTCHAs are reported, never worked around.
import { randomUUID } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Browser, Page, Response as PwResponse } from 'playwright-core';
import { assertPublic, assertRobots, HttpError, isPrivate, politeFetch } from './fetch-proxy';

const MIN_LONG = 700, MIN_SHORT = 300; // smaller images are thumbnails or decoration
const MAX_PAGES_FOLLOWED = 200;
const JOB_TTL_MS = 10 * 60_000;
const IDLE_CLOSE_MS = 3 * 60_000;

// ---- one shared browser, closed when idle
let browserP: Promise<Browser> | null = null;
let idleTimer: NodeJS.Timeout | null = null;

async function getBrowser(): Promise<Browser> {
  if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
  if (!browserP) {
    browserP = (async () => {
      const { chromium } = await import('playwright-core');
      // HTTP/3 (QUIC) fails on some networks with ERR_QUIC_PROTOCOL_ERROR; plain HTTPS is reliable.
      const args = ['--disable-quic'];
      for (const channel of ['chrome', 'msedge'] as const) {
        try { return await chromium.launch({ channel, headless: true, args }); } catch { /* try the next one */ }
      }
      try { return await chromium.launch({ headless: true, args }); } catch { /* none */ }
      throw new HttpError(501, 'No Chrome or Edge was found for loading pages. Install Google Chrome, or run "npx playwright install chromium".');
    })();
    browserP.catch(() => { browserP = null; });
  }
  return browserP;
}

function releaseBrowserSoon() {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = setTimeout(async () => {
    const b = browserP;
    browserP = null;
    (await b?.catch(() => null))?.close().catch(() => {});
  }, IDLE_CLOSE_MS);
}

// ---- private-address guard for everything the page loads
const hostOk = new Map<string, Promise<boolean>>();
function hostIsPublic(host: string): Promise<boolean> {
  let p = hostOk.get(host);
  if (!p) {
    p = lookup(host, { all: true }).then((as) => !as.some((a) => isPrivate(a.address)), () => false);
    hostOk.set(host, p);
  }
  return p;
}

// ---- finished jobs: image bytes kept in memory for the browser to collect
interface Img { buf: Buffer; type: string; url: string }
const jobs = new Map<string, { images: Img[]; at: number }>();
function sweepJobs() {
  for (const [id, j] of jobs) if (Date.now() - j.at > JOB_TTL_MS) jobs.delete(id);
}

interface Found { url: string; w: number; h: number }
interface Collected { imgs: Found[]; next: string | null; title: string; canvases: number }

async function botCheck(page: Page, resp: PwResponse | null): Promise<boolean> {
  const status = resp?.status() ?? 200;
  const title = (await page.title().catch(() => '')).toLowerCase();
  const widget = await page.$('iframe[src*="challenges.cloudflare.com"], iframe[src*="captcha"], #challenge-form, .g-recaptcha, .h-captcha, #cf-challenge-running').catch(() => null);
  return !!widget || /just a moment|attention required|verify you are human|are you a robot|access denied/.test(title) || status === 403 || status === 429 || status === 503;
}

async function autoScroll(page: Page, progress: (t: string) => void) {
  let lastH = 0, stable = 0;
  for (let i = 0; i < 400 && stable < 3; i++) {
    const { h, atBottom } = await page.evaluate(() => {
      window.scrollBy(0, Math.round(window.innerHeight * 0.85));
      const h = document.documentElement.scrollHeight;
      return { h, atBottom: window.innerHeight + window.scrollY >= h - 4 };
    });
    if (atBottom) stable = h === lastH ? stable + 1 : 0;
    lastH = h;
    if (i % 6 === 0) progress(`Scrolling through the page so every image loads (${Math.round(h / 1000)}k px tall)…`);
    await page.waitForTimeout(300);
  }
  await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {});
}

function collect(page: Page): Promise<Collected> {
  return page.evaluate(() => {
    const imgs = [...document.images]
      .filter((i) => i.complete && i.naturalWidth > 0)
      .map((i) => ({ url: i.currentSrc || i.src, w: i.naturalWidth, h: i.naturalHeight }));
    const nextEl =
      document.querySelector<HTMLAnchorElement | HTMLLinkElement>('a[rel~="next"][href], link[rel~="next"][href]') ??
      [...document.querySelectorAll('a[href]')].find((a) => {
        const t = (a.textContent ?? '').trim();
        return /^(next( page)?|›|»|>|→)$/i.test(t) || /^next/i.test(a.getAttribute('aria-label') ?? '');
      }) ?? null;
    const canvases = [...document.querySelectorAll('canvas')].filter((c) => c.width >= 600 && c.height >= 600).length;
    return { imgs, next: (nextEl as HTMLAnchorElement | null)?.href ?? null, title: document.title, canvases };
  });
}

async function run(url: URL, progress: (t: string) => void) {
  await assertPublic(url);
  await assertRobots(url);
  progress('Starting a hidden browser…');
  const browser = await getBrowser();
  const context = await browser.newContext({ viewport: { width: 1280, height: 1600 } });
  const bodies = new Map<string, { buf: Buffer; type: string }>();
  try {
    await context.route('**/*', async (route) => {
      const u = new URL(route.request().url());
      if (u.protocol === 'data:' || u.protocol === 'blob:') return route.continue();
      if ((u.protocol !== 'http:' && u.protocol !== 'https:') || !(await hostIsPublic(u.hostname))) return route.abort();
      return route.continue();
    });
    const page = await context.newPage();
    page.on('response', async (r) => {
      const type = r.headers()['content-type'] ?? '';
      if (!type.startsWith('image/') || type.includes('svg')) return;
      try { const buf = await r.body(); if (buf.length > 10_000) bodies.set(r.url(), { buf, type }); } catch { /* not available */ }
    });

    const visit = async (target: URL) => {
      progress(`Loading ${target.host}…`);
      const go = () => page.goto(target.href, { waitUntil: 'domcontentloaded', timeout: 45_000 });
      let resp: PwResponse | null;
      try {
        resp = await go();
      } catch (err) {
        // Transient network failures (net::ERR_...) get one retry after a short pause.
        if (!/net::ERR_/.test(String(err))) throw err;
        progress(`Network hiccup loading ${target.host}, retrying…`);
        await page.waitForTimeout(1500);
        try { resp = await go(); } catch (err2) {
          const code = String(err2).match(/net::ERR_[A-Z_]+/)?.[0] ?? 'a network error';
          throw new HttpError(502, `Could not load ${target.host} (${code}). Check the link opens in your own browser, then try again.`);
        }
      }
      await page.waitForLoadState('load', { timeout: 15_000 }).catch(() => {});
      if (await botCheck(page, resp)) {
        throw new HttpError(403, `${target.host} showed a bot check or refused the request. The app doesn't try to get past those; download the comic from the site and drop the file in instead.`);
      }
      await autoScroll(page, progress);
      return collect(page);
    };

    let got = await visit(url);
    const title = got.title.trim().slice(0, 90) || url.host;
    const pageSized = (f: Found) => Math.max(f.w, f.h) >= MIN_LONG && Math.min(f.w, f.h) >= MIN_SHORT;
    const order: string[] = [];
    const addAll = (c: Collected) => {
      let added = 0;
      for (const f of c.imgs) if (pageSized(f) && !order.includes(f.url)) { order.push(f.url); added++; }
      return added;
    };
    addAll(got);

    // Readers that show one page per web page: follow "next" within the same site.
    const seen = new Set([page.url(), url.href]);
    while (order.length <= 2 * seen.size && got.next && !seen.has(got.next) && seen.size < MAX_PAGES_FOLLOWED) {
      const nextUrl = new URL(got.next);
      if (nextUrl.host !== url.host) break;
      seen.add(got.next);
      try { await assertRobots(nextUrl); } catch { break; }
      progress(`Following page links: ${seen.size} pages, ${order.length} images so far…`);
      got = await visit(nextUrl);
      if (!addAll(got)) break;
    }

    if (!order.length) {
      const why = got.canvases
        ? 'The pages are drawn onto a canvas rather than shown as images, which this importer does not extract.'
        : 'No page-sized images loaded on that page. It may need a login, or the comic may be inside a viewer this importer cannot read.';
      throw new HttpError(422, why);
    }

    // Collect bytes: from what the browser already received, else fetch with the page as Referer.
    const images: Img[] = [];
    for (let i = 0; i < order.length; i++) {
      progress(`Collecting images: ${i + 1} of ${order.length}`);
      const u = order[i];
      const hit = bodies.get(u);
      if (hit) { images.push({ ...hit, url: u }); continue; }
      try {
        const r = await politeFetch(new URL(u), page.url());
        if (r.ok) images.push({ buf: Buffer.from(await r.arrayBuffer()), type: r.headers.get('content-type') ?? 'image/jpeg', url: u });
      } catch { /* skip */ }
    }
    return { title, images };
  } finally {
    await context.close().catch(() => {});
    releaseBrowserSoon();
  }
}

export async function handleRender(req: IncomingMessage, res: ServerResponse) {
  res.setHeader('content-type', 'application/x-ndjson; charset=utf-8');
  res.setHeader('cache-control', 'no-store');
  const send = (o: object) => res.write(JSON.stringify(o) + '\n');
  try {
    const q = new URL(req.url ?? '', 'http://local').searchParams.get('url');
    let url: URL;
    try { url = new URL(q ?? ''); } catch { throw new HttpError(400, 'That is not a valid link.'); }
    const { title, images } = await run(url, (text) => send({ type: 'progress', text }));
    sweepJobs();
    const job = randomUUID();
    jobs.set(job, { images, at: Date.now() });
    send({ type: 'result', job, title, count: images.length, names: images.map((i) => new URL(i.url).pathname.split('/').pop() || 'page') });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const status = err instanceof HttpError ? err.status : 500;
    send({ type: 'error', status, message: /Timeout/i.test(message) ? 'The page took too long to load.' : message });
  }
  res.end();
}

export function handleRenderFile(req: IncomingMessage, res: ServerResponse) {
  const p = new URL(req.url ?? '', 'http://local').searchParams;
  const img = jobs.get(p.get('job') ?? '')?.images[Number(p.get('i'))];
  if (!img) { res.statusCode = 404; res.end('Not found'); return; }
  res.setHeader('content-type', img.type);
  res.setHeader('cache-control', 'no-store');
  res.end(img.buf);
}
