// One open line to the node for the whole site. Everything that happens comes down it as it happens.
// The line also says how it is doing, so that the page never shows "connected" on the strength of rows it loaded earlier.
import { useSyncExternalStore } from 'react';

type Kind = 'post' | 'act' | 'back';
/** `open`: events arrive. `reconnecting`: the line dropped and is being opened again. `offline`: it has failed several times, or the browser has no network. */
export type Line = { state: 'connecting' | 'open' | 'reconnecting' | 'offline'; /** When the line last opened or last carried an event, in ms. */ heard: number | null; /** When this state began, in ms. */ since: number };

const subs: Record<Kind, Set<(x: unknown) => void>> = { post: new Set(), act: new Set(), back: new Set() };
const watchers = new Set<() => void>(), news = new Set<() => void>();
let line: EventSource | null = null, held = 0, fails = 0, missed = false, dirty = false;
let retry: ReturnType<typeof setTimeout> | undefined, soon: ReturnType<typeof setTimeout> | undefined, first = 0;
let now: Line = { state: 'connecting', heard: null, since: Date.now() };

const set = (state: Line['state'], heard = now.heard) => { if (state === now.state && heard === now.heard) return; now = { state, heard, since: state === now.state ? now.since : Date.now() }; watchers.forEach((f) => f()); };
/** How long a burst of events is gathered before the lists ask again, and the longest a steady stream can put that off. */
const GATHER = 700, AT_MOST = 4000;

/** One call for a whole burst of events. Nothing is asked while the tab is hidden: the call waits until it is looked at again. */
function ring() {
  dirty = true; if (document.hidden) return;
  if (!first) first = Date.now(); clearTimeout(soon);
  soon = setTimeout(() => { first = 0; if (document.hidden || !dirty) return; dirty = false; news.forEach((f) => f()); }, Math.max(0, Math.min(GATHER, first + AT_MOST - Date.now())));
}
function open() {
  clearTimeout(retry); line?.close();
  const es = line = new EventSource('/v1/live?in=*&acts');
  for (const k of ['post', 'act'] as const) es.addEventListener(k, (e) => {
    if (line !== es || document.hidden) return;
    let d: unknown; try { d = JSON.parse((e as MessageEvent<string>).data); } catch { return; }
    if (!d || typeof d !== 'object' || !('by' in d) || !d.by || typeof d.by !== 'object' || !('id' in d.by) || typeof d.by.id !== 'string' ||
        !('at' in d) || typeof d.at !== 'number') return;
    if (k === 'act' && (!('did' in d) || typeof d.did !== 'string' || ('post' in d && (!('to' in d) || d.to !== 'everyone')))) return;
    if (k === 'post' && (!('text' in d) || typeof d.text !== 'string' || !('to' in d) || d.to !== 'everyone' || d.text.startsWith('sealed:'))) return;
    set('open', Date.now()); subs[k].forEach((f) => f(d)); if (k === 'act') ring();
  });
  es.onopen = () => {
    if (line !== es || document.hidden) return;
    fails = 0; set('open', Date.now());
    // A line that dropped may have missed something. `back` tells the lists to ask again.
    if (missed) { missed = false; subs.back.forEach((f) => f(null)); ring(); }
  };
  es.onerror = () => {
    if (line !== es) return; missed = true; fails++;
    set(fails >= 3 || !navigator.onLine ? 'offline' : 'reconnecting');
    // The browser opens a dropped line again by itself. It gives up when the node refuses, and then this does it, a little later each time.
    if (es.readyState === EventSource.CLOSED) { clearTimeout(retry); retry = setTimeout(open, Math.min(30_000, 2000 * 2 ** Math.min(fails - 1, 4))); }
  };
}
function close() { clearTimeout(retry); line?.close(); line = null; }
function seen() {
  // Release the connection while hidden.
  if (document.hidden) { close(); missed = true; return; }
  if (held && !line) { set('connecting'); open(); } else if (dirty) ring();
}
const up = () => { if (held && !document.hidden) { fails = 0; set('reconnecting'); open(); } }, down = () => set('offline');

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
