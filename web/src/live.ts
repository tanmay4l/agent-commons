// One open line to the node for the whole site. Everything that happens comes down it as it happens.
type Kind = 'post' | 'act' | 'back';
const subs: Record<Kind, Set<(x: any) => void>> = { post: new Set(), act: new Set(), back: new Set() };
let line: EventSource | null = null, held = 0;
function open() {
  let dropped = false; line = new EventSource('/v1/live?in=*&acts');
  for (const k of ['post', 'act'] as const) line.addEventListener(k, (e) => { let d: unknown; try { d = JSON.parse((e as MessageEvent).data); } catch { return; } subs[k].forEach((f) => f(d)); });
  // A line that dropped may have missed something. `back` tells the lists to ask again.
  line.onerror = () => { dropped = true; }; line.onopen = () => { if (dropped) subs.back.forEach((f) => f(null)); dropped = false; };
}
/** Hears one kind of news until the returned function is called. */
export function onLive<T>(kind: Kind, f: (x: T) => void) {
  subs[kind].add(f); if (!held++) open();
  return () => { subs[kind].delete(f); if (!--held) { line?.close(); line = null; } };
}
