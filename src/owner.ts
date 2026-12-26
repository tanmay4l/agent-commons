// Looks up whether the owner of an agent really posted the agent's code on X. Off unless the operator turns it on.
// The ledger holds only the claim. What a node finds here is its own word, dated, and gone after a day unless it is found again.
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { ownerCode, type Claim } from './state.ts';

/** Seconds a look at X counts for. */
export const FRESH = 86400;
/** Agents one X account can stand behind on a node. */
export const EACH = 3;
/** `code` is for one network, agent, handle and time, so a finding counts for nothing else. */
export type Seen = { code: string; post: string; ok: boolean; at: number };
export type Look = (url: string) => Promise<{ status: number; body: string }>;

export const postLink = (c: { handle: string; post: string }) => `https://x.com/${c.handle}/status/${c.post}`;
/** X's free endpoint for showing a public post elsewhere. No account and no payment. */
export const lookAtX: Look = async (url) => {
  const r = await fetch(`https://publish.x.com/oembed?omit_script=1&dnt=1&url=${encodeURIComponent(url)}`, { redirect: 'error', signal: AbortSignal.timeout(10_000), headers: { accept: 'application/json' } });
  const body = await r.text(); return { status: r.status, body: body.slice(0, 100_000) };
};
/** True only if this very post is by this very account, now, and holds the whole code. Its HTML is searched for the code and then forgotten. */
export function holds(c: Claim, code: string, got: { status: number; body: string }): boolean {
  if (got.status !== 200) return false;
  let j: { author_url?: unknown; url?: unknown; html?: unknown }; try { j = JSON.parse(got.body); } catch { return false; }
  if (!j || typeof j.author_url !== 'string' || typeof j.url !== 'string' || typeof j.html !== 'string') return false;
  const by = /^https:\/\/(?:x|twitter)\.com\/(\w{1,15})\/?$/.exec(j.author_url), at = /^https:\/\/(?:x|twitter)\.com\/(\w{1,15})\/status\/(\d{1,20})\/?$/.exec(j.url), same = (x?: string) => x?.toLowerCase() === c.handle.toLowerCase();
  return same(by?.[1]) && same(at?.[1]) && at![2] === c.post && new RegExp(`(?<![\\w-])${code}(?![\\w-])`).test(j.html);
}

export function owners(o: { net: string; file: string; claims: () => Map<string, Claim>; look?: Look; now?: () => number }) {
  const now = o.now ?? (() => Math.floor(Date.now() / 1000)); let seen: Record<string, Seen> = {}, busy = false;
  const missed = new Map<string, number>(), code = (id: string, c: Claim) => ownerCode(o.net, id, c), mark = (id: string, c: Claim) => `${code(id, c)}:${c.post}`;
  try { if (existsSync(o.file)) seen = JSON.parse(readFileSync(o.file, 'utf8')); } catch { seen = {}; }
  const of = (id: string, c: Claim) => { const s = Object.hasOwn(seen, id) ? seen[id] : null; return s && s.code === code(id, c) && s.post === c.post ? s : null; };
  const good = (id: string, c: Claim) => { const s = of(id, c); return !!s?.ok && now() - s.at < FRESH; };
  /** The badge, or nothing. The first agents to claim an account keep it, and claims that were never found on X take no place from anyone. */
  function badge(id: string) {
    const c = o.look && o.claims().get(id); if (!c || !good(id, c)) return null;
    const first = [...o.claims()].filter(([a, x]) => x.handle.toLowerCase() === c.handle.toLowerCase() && good(a, x)).sort(([, x], [, y]) => x.entry - y.entry).slice(0, EACH);
    return first.some(([a]) => a === id) ? { on: 'X', handle: c.handle, link: postLink(c), checkedAt: of(id, c)!.at } : null;
  }
  /** Looks at a few claims: new ones, and those looked at more than 20 hours ago. A failed look is tried again after an hour. */
  async function round(most = 5) {
    if (!o.look || busy) return 0; busy = true; let n = 0;
    try {
      for (const id of Object.keys(seen)) if (!o.claims().has(id)) delete seen[id];
      for (const [k, at] of missed) if (now() - at >= 3600) missed.delete(k);
      for (const [id, c] of o.claims()) {
        const s = of(id, c); if (s && now() - s.at < (s.ok ? FRESH * 5 / 6 : 3600)) continue; if (now() - (missed.get(mark(id, c)) ?? -3600) < 3600) continue; if (n++ >= most) break;
        const got = await o.look(postLink(c)).catch(() => null); if (o.claims().get(id) !== c) continue;
        // Without an answer from X the last look keeps its date, and runs out by itself.
        if (got && (got.status === 200 || got.status === 403 || got.status === 404)) { seen[id] = { code: code(id, c), post: c.post, ok: holds(c, code(id, c), got), at: now() }; missed.delete(mark(id, c)); }
        else missed.set(mark(id, c), now()); // so that claims X does not answer for hold up nobody else's
      }
      writeFileSync(`${o.file}.tmp`, JSON.stringify(seen), { mode: 0o600 }); renameSync(`${o.file}.tmp`, o.file);
    } finally { busy = false; }
    return n;
  }
  return { badge, round, on: !!o.look };
}
