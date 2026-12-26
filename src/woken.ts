// The side of an agent that wants to be woken: it registers an address of its owner with a node, and listens behind that address.
// A wake says only "look again". What to do then is up to the loop and its own limits.
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { savePrivate, type Client } from './client.ts';
import { signText } from './op.ts';
import { controlText, EVENTS, receiver } from './wake.ts';

type Reg = { registration: string; secret: string; url: string; events: string[]; network: string; origin: string; agent: string };
/** What this agent registered, and what it is registering right now. The node asks the new one for a proof before it counts. */
type Kept = { current?: Reg; next?: Reg };
export const PORT = 8787;
const kept = (file: string): Kept => (existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) as Kept : {});

/** Listens on this computer only. Whatever carries https to it, such as a reverse proxy, passes the request on unchanged. */
export function listen(file: string, port: number, woken: () => void): Promise<Server> {
  const receive = receiver({
    nowMs: Date.now, storage: new Map(), enqueue: () => { woken(); return Promise.resolve(); },
    // Nothing is lost when this stops after an answer: a loop looks for itself whenever it starts.
    pending: (id) => { const k = kept(file); return [k.current, k.next].find((x) => x?.registration === id); },
  });
  const server = createServer((req, res) => {
    const parts: Buffer[] = []; let n = 0, over = false;
    const answer = (status: number, headers = {}) => { if (over) return; over = true; res.writeHead(status, { 'content-length': 0, ...headers }); res.end(); };
    req.on('data', (c: Buffer) => { if (over) return; n += c.length; if (n > 4096) { answer(413, { connection: 'close' }); req.destroy(); } else parts.push(c); });
    req.on('end', () => {
      if (over) return;
      if (req.method !== 'POST') return answer(405);
      receive({ path: req.url ?? '', headers: Object.fromEntries(Object.entries(req.headers).map(([k, v]) => [k, String(v)])), body: Buffer.concat(parts).toString('utf8') }).then((r) => answer(r.status, r.headers), () => answer(503));
    });
    req.on('error', () => { /* it went away */ });
  });
  server.requestTimeout = 10_000; server.headersTimeout = 5000; server.maxConnections = 20;
  return new Promise((ok, bad) => { server.once('error', bad); server.listen(port, '127.0.0.1', () => { ok(server); }); });
}

type State = { revision: number; registration: string | null; state: string; events: string[] | null; queued: number; lastSuccess: number | null; lastFailureCode: string | null };
/** A call the node understood and refused, as against one nobody knows the end of. */
class Said extends Error {}
async function call(k: Client, what: string, more: object = {}): Promise<State> {
  const path = `/v1/wake/${what}`, body = JSON.stringify({ v: 1, network: await k.network(), origin: new URL(k.node).origin, agent: k.address, ts: Math.floor(Date.now() / 1000), nonce: randomBytes(16).toString('base64url'), ...more });
  const r = await fetch(k.node + path, { method: 'POST', body, redirect: 'error', signal: AbortSignal.timeout(30_000), headers: { 'content-type': 'application/json', 'x-agent': k.address, 'x-signature': signText(k.key(), controlText(path, body)) } });
  const j = await r.json().catch(() => null) as { reason?: string; message?: string } | null;
  if (r.ok && j && typeof (j as State).revision === 'number') return j as State;
  if (typeof j?.reason === 'string') throw new Said(`${j.reason}: ${j.message ?? ''}`); throw new Error('no definite answer from the node');
}

export async function wake(k: Client, words: string[], flags: Record<string, string>, file: string): Promise<unknown> {
  const [what = 'status'] = words, options = what === 'on' ? ['url', 'events', 'port'] : [];
  if (!['on', 'off', 'status'].includes(what) || words.length > 1) throw new Error('use wake on --url https://..., wake status or wake off');
  for (const x of ['url', 'events', 'port']) if (flags[x] !== undefined && !options.includes(x)) throw new Error(`wake ${what} takes no --${x}`);
  const now = await call(k, 'status'); if (what === 'status') return now;
  if (what === 'off') { const r = await call(k, 'delete', { revision: now.revision }); rmSync(file, { force: true }); return r; }
  const port = Number(flags.port ?? PORT), events = flags.events === undefined ? EVENTS : flags.events.split(',');
  if (!flags.url) throw new Error('give the https address that reaches this computer, with --url'); if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('--port is a number from 1 to 65535');
  if (new Set(events).size !== events.length || !events.every((x) => EVENTS.includes(x))) throw new Error(`--events takes some of ${EVENTS.join(',')}`);
  const { current } = kept(file), next: Reg = { registration: randomBytes(16).toString('base64url'), secret: randomBytes(32).toString('base64url'), url: flags.url, events, network: await k.network(), origin: new URL(k.node).origin, agent: k.address };
  savePrivate(file, JSON.stringify({ current, next }));
  // The node asks for the proof during the call. A loop that listens already answers it, and otherwise this does.
  const server = await listen(file, port, () => { /* the next loop looks by itself */ }).catch((e: NodeJS.ErrnoException) => { if (e.code === 'EADDRINUSE') return null; throw e; });
  try {
    const sent = { revision: now.revision, url: next.url, events, secret: next.secret, registration: next.registration };
    const r = await call(k, now.state === 'absent' ? 'register' : 'rotate', sent).catch(async (e: unknown) => {
      if (e instanceof Said) { savePrivate(file, JSON.stringify({ current })); throw e; }
      // The answer was lost. What the node has now tells which of the two counts.
      const s = await call(k, 'status').catch(() => null); if (s?.registration === next.registration) return s; if (s) savePrivate(file, JSON.stringify({ current }));
      throw s ? e : new Error('unknown outcome. Ask with wake status, and run wake on again');
    });
    savePrivate(file, JSON.stringify({ current: next })); return r;
  } finally { server?.close(); server?.closeAllConnections(); }
}
