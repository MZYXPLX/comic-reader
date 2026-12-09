// Dev-server middleware: GET /api/fetch?url=... fetches a public URL on the app's behalf
// (browsers block reading other sites' files directly).
// Polite by design: obeys robots.txt, spaces out requests per host, refuses private addresses.
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import type { IncomingMessage, ServerResponse } from 'node:http';

export const USER_AGENT = 'ComicReaderMVP/0.1 (personal comic reading tool)';
const MAX_BYTES = 300 * 1024 * 1024;
const MIN_GAP_MS = 400; // between requests to the same host
const TIMEOUT_MS = 30_000;

export function isPrivate(ip: string): boolean {
  if (isIP(ip) === 4) {
    const [a, b] = ip.split('.').map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
  }
  const v = ip.toLowerCase();
  return v === '::1' || v === '::' || v.startsWith('fc') || v.startsWith('fd') || v.startsWith('fe80') || v.startsWith('::ffff:127.') || v.startsWith('::ffff:10.') || v.startsWith('::ffff:192.168.');
}

export async function assertPublic(url: URL) {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new HttpError(400, 'Only http and https links are supported.');
  const addrs = await lookup(url.hostname, { all: true }).catch(() => { throw new HttpError(400, `Could not find ${url.hostname}.`); });
  if (addrs.some((a) => isPrivate(a.address))) throw new HttpError(403, 'Links to local or private network addresses are not allowed.');
}

export class HttpError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

// ---- robots.txt
interface Rule { allow: boolean; path: string }
const robotsCache = new Map<string, Promise<Rule[]>>();

function parseRobots(txt: string): Rule[] {
  // Rules from the group(s) that apply to "*" (we don't claim a specific crawler name).
  const rules: Rule[] = [];
  let agents: string[] = [];
  let inRules = false;
  for (const raw of txt.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, '').trim();
    const m = line.match(/^([A-Za-z-]+)\s*:\s*(.*)$/);
    if (!m) continue;
    const key = m[1].toLowerCase(), val = m[2].trim();
    if (key === 'user-agent') {
      if (inRules) { agents = []; inRules = false; }
      agents.push(val.toLowerCase());
    } else if (key === 'allow' || key === 'disallow') {
      inRules = true;
      if (agents.includes('*') && val) rules.push({ allow: key === 'allow', path: val });
    }
  }
  return rules;
}

export function robotsAllows(rules: Rule[], pathAndQuery: string): boolean {
  let best: Rule | null = null;
  for (const r of rules) {
    const re = new RegExp('^' + r.path.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\\\$$/, '$'));
    if (re.test(pathAndQuery) && (!best || r.path.length > best.path.length || (r.path.length === best.path.length && r.allow))) best = r;
  }
  return !best || best.allow;
}

export function robotsFor(origin: string): Promise<Rule[]> {
  let p = robotsCache.get(origin);
  if (!p) {
    p = politeFetch(new URL('/robots.txt', origin))
      .then(async (r) => (r.ok ? parseRobots(await r.text()) : []))
      .catch(() => []);
    robotsCache.set(origin, p);
  }
  return p;
}

// ---- per-host spacing
const nextSlot = new Map<string, number>();
export async function politeFetch(url: URL, referer?: string): Promise<Response> {
  const now = Date.now();
  const slot = Math.max(now, nextSlot.get(url.host) ?? 0);
  nextSlot.set(url.host, slot + MIN_GAP_MS);
  if (slot > now) await new Promise((r) => setTimeout(r, slot - now));
  return fetch(url, {
    headers: { 'user-agent': USER_AGENT, accept: '*/*', ...(referer ? { referer } : {}) },
    redirect: 'follow',
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
}

export async function assertRobots(url: URL) {
  if (!robotsAllows(await robotsFor(url.origin), url.pathname + url.search)) {
    throw new HttpError(403, `${url.host} asks automated tools not to fetch this page (robots.txt). Download the comic from the site yourself and drop the file in instead.`);
  }
}

export async function handleFetch(req: IncomingMessage, res: ServerResponse) {
  try {
    const params = new URL(req.url ?? '', 'http://local').searchParams;
    const q = params.get('url');
    // The page an image appears on, sent as Referer like a browser does (many sites serve images only then).
    let referer: string | undefined;
    try { const r = new URL(params.get('referer') ?? ''); if (r.protocol === 'http:' || r.protocol === 'https:') referer = r.href; } catch { /* none */ }
    if (!q) throw new HttpError(400, 'Missing url.');
    let url: URL;
    try { url = new URL(q); } catch { throw new HttpError(400, 'That is not a valid link.'); }
    await assertPublic(url);
    await assertRobots(url);
    const upstream = await politeFetch(url, referer);
    // Redirects may land elsewhere: re-check the final address.
    const finalUrl = new URL(upstream.url || url.href);
    if (finalUrl.host !== url.host) await assertPublic(finalUrl);
    if (!upstream.ok) {
      const blocked = upstream.status === 403 || upstream.status === 401 || upstream.status === 429 || upstream.status === 503;
      const hint = blocked && upstream.headers.get('server')?.toLowerCase().includes('cloudflare')
        ? ' The site uses bot protection that turns away automated tools; download the comic there and drop the file in instead.'
        : '';
      res.setHeader('x-upstream-status', String(upstream.status));
      throw new HttpError(502, `${url.host} answered ${upstream.status} ${upstream.statusText}.${hint}`);
    }
    const len = Number(upstream.headers.get('content-length') ?? 0);
    if (len > MAX_BYTES) throw new HttpError(413, 'That file is larger than 300 MB.');
    const body = Buffer.from(await upstream.arrayBuffer());
    if (body.length > MAX_BYTES) throw new HttpError(413, 'That file is larger than 300 MB.');
    res.statusCode = 200;
    res.setHeader('content-type', upstream.headers.get('content-type') ?? 'application/octet-stream');
    res.setHeader('x-final-url', finalUrl.href);
    res.setHeader('cache-control', 'no-store');
    res.end(body);
  } catch (err) {
    const status = err instanceof HttpError ? err.status : 502;
    const message = err instanceof HttpError ? err.message : `Fetching failed: ${err instanceof Error ? err.message : String(err)}`;
    res.statusCode = status;
    res.setHeader('content-type', 'text/plain; charset=utf-8');
    res.end(message);
  }
}

export const _test = { parseRobots, robotsAllows, isPrivate };
