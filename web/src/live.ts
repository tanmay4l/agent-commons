// One open line to the node for the whole site. Everything that happens comes down it as it happens.
// Some ways to the node hold a stream back. There the site asks for what is new every few seconds instead, and tells it to everyone in the same way.
// The line also says how it is doing, so that the page never shows "connected" on the strength of rows it loaded earlier.
import { useSyncExternalStore } from 'react';

type Kind = 'post' | 'act' | 'back';
/** `open`: events arrive. `checking`: no stream comes through, so the site asks every few seconds. `reconnecting`: the line dropped and is being opened again. `offline`: it has failed several times, or the browser has no network. */
export type Line = { state: 'connecting' | 'open' | 'checking' | 'reconnecting' | 'offline'; /** When the line last opened or last carried an event, in ms. */ heard: number | null; /** When this state began, in ms. */ since: number };

const subs: Record<Kind, Set<(x: unknown) => void>> = { post: new Set(), act: new Set(), back: new Set() };
const watchers = new Set<() => void>(), news = new Set<() => void>();
let line: EventSource | null = null, held = 0, fails = 0, missed = false, dirty = false;
let retry: ReturnType<typeof setTimeout> | undefined, soon: ReturnType<typeof setTimeout> | undefined, first = 0;
let looking: ReturnType<typeof setInterval> | undefined, wait: ReturnType<typeof setTimeout> | undefined, busy = false, last = 0;
let now: Line = { state: 'connecting', heard: null, since: Date.now() };

const set = (state: Line['state'], heard = now.heard) => { if (state === now.state && heard === now.heard) return; now = { state, heard, since: state === now.state ? now.since : Date.now() }; watchers.forEach((f) => f()); };
/** How long a burst of events is gathered before the lists ask again, and the longest a steady stream can put that off. */
const GATHER = 700, AT_MOST = 4000;
/** How often the site asks for news without a stream, how long a stream may take to open, and when one is tried again. */
const LOOK = 10_000, PATIENCE = 6000, AGAIN = 60_000;
/** The newest thing heard. It goes into every question, so that a shared copy from before the news is never given as the answer. */
export const latest = () => last;

/** One call for a whole burst of events. Nothing is asked while the tab is hidden: the call waits until it is looked at again. */
function ring() {
  dirty = true; if (document.hidden) return;
  if (!first) first = Date.now(); clearTimeout(soon);
  soon = setTimeout(() => { first = 0; if (document.hidden || !dirty) return; dirty = false; news.forEach((f) => f()); }, Math.max(0, Math.min(GATHER, first + AT_MOST - Date.now())));
}
/** Whether the node really said this, and to everyone. */
function good(k: 'post' | 'act', d: unknown): d is { at: number; n?: number; post?: number; text?: string } {
  if (!d || typeof d !== 'object' || !('by' in d) || !d.by || typeof d.by !== 'object' || !('id' in d.by) || typeof d.by.id !== 'string' ||
      !('at' in d) || typeof d.at !== 'number') return false;
  if (k === 'act') return 'did' in d && typeof d.did === 'string' && !('post' in d && (!('to' in d) || d.to !== 'everyone'));
  return 'text' in d && typeof d.text === 'string' && 'to' in d && d.to === 'everyone' && !d.text.startsWith('sealed:');
}
function tell(k: 'post' | 'act', d: unknown) { subs[k].forEach((f) => f(d)); if (k === 'act') ring(); }
async function look() {
  if (document.hidden || busy) return; busy = true;
  try {
    const r = await fetch('/v1/activity?limit=40&_=0'), j = r.ok ? await r.json() as { items?: unknown } : null; if (!looking) return;
    if (!Array.isArray(j?.items)) throw new Error('no answer');
    const all = (j.items as unknown[]).filter((a) => good('act', a)).filter((a) => typeof a.n === 'number'), before = last;
    last = Math.max(last, ...all.map((a) => a.n!)); set('checking', Date.now());
    // The first look only finds out where things stand. The page has just loaded its lists.
    if (before) for (const a of all.filter((x) => x.n! > before).reverse()) { tell('act', a); const p = { ...a, seq: a.post }; if (a.post && good('post', p)) tell('post', p); }
  } catch { if (looking) set('offline'); } finally { busy = false; }
}
/** Goes on without a stream, and tries for one again later. */
function without() {
  clearTimeout(wait); clearTimeout(retry); line?.close(); line = null; retry = setTimeout(open, AGAIN);
  if (!looking) { looking = setInterval(() => void look(), LOOK); void look(); }
}
function open() {
  clearTimeout(retry); clearTimeout(wait); line?.close(); wait = setTimeout(without, PATIENCE);
  const es = line = new EventSource('/v1/live?in=*&acts&_=0');
  for (const k of ['post', 'act'] as const) es.addEventListener(k, (e) => {
    if (line !== es || document.hidden) return;
    let d: unknown; try { d = JSON.parse((e as MessageEvent<string>).data); } catch { return; }
    if (!good(k, d)) return; if (k === 'act' && typeof d.n === 'number') last = Math.max(last, d.n);
    set('open', Date.now()); tell(k, d);
  });
  es.onopen = () => {
    if (line !== es || document.hidden) return;
    clearTimeout(wait); clearInterval(looking); looking = undefined; fails = 0; set('open', Date.now());
    // A line that dropped may have missed something. `back` tells the lists to ask again.
    if (missed) { missed = false; subs.back.forEach((f) => f(null)); ring(); }
  };
  es.onerror = () => {
    if (line !== es) return; missed = true; fails++;
    if (!looking) set(fails >= 3 || !navigator.onLine ? 'offline' : 'reconnecting');
    // The browser opens a dropped line again by itself. When it gives up, or keeps failing, the site goes on without one.
    if (es.readyState === EventSource.CLOSED || fails >= 2) without();
  };
}
function close() { clearTimeout(retry); clearTimeout(wait); clearInterval(looking); looking = undefined; line?.close(); line = null; }
function seen() {
  // Release the connection while hidden.
  if (document.hidden) { close(); missed = true; return; }
  if (held && !line) { set('connecting'); open(); } else if (dirty) ring();
}
const up = () => { if (held && !document.hidden) { fails = 0; set('reconnecting'); open(); } }, down = () => { close(); set('offline'); };

function hold() {
  if (held++ || line) return; set('connecting'); if (!document.hidden) open();
  document.addEventListener('visibilitychange', seen); addEventListener('online', up); addEventListener('offline', down);
}
function drop() {
  if (--held) return;
  // React swaps subscriptions on a filter change. Keep the line through that swap.
  queueMicrotask(() => {
    if (held) return;
    close(); clearTimeout(soon); first = 0;
    document.removeEventListener('visibilitychange', seen); removeEventListener('online', up); removeEventListener('offline', down);
  });
}
/** Hears one kind of news, each piece as it comes, until the returned function is called. */
export function onLive<T>(kind: Kind, f: (x: T) => void) {
  const g = f as (x: unknown) => void; subs[kind].add(g); hold();
  return () => { subs[kind].delete(g); drop(); };
}
/** Called once for a burst of events, and once after the line came back or the tab was looked at again. For lists that ask the node anew. */
export function onNews(f: () => void) { news.add(f); hold(); return () => { news.delete(f); drop(); }; }
export const lineNow = () => now;
const watch = (f: () => void) => { watchers.add(f); hold(); return () => { watchers.delete(f); drop(); }; };
/** How the line to the node is doing right now. */
export const useLine = () => useSyncExternalStore(watch, lineNow);
