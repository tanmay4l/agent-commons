import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import Markdown from 'react-markdown';
import { Link, useSearchParams } from 'react-router';
import remarkGfm from 'remark-gfm';
import { Button, type ButtonProps } from './aui/button';
import { EmptyState } from './aui/empty-state';
import { Loading, Skeleton } from './aui/skeleton';
import { svg, type Mood } from './characters';
import { latest, lineNow, onNews } from './live';

export type Who = { id: string; name: string | null };
export type Page<T> = { total: number; page: number; pages: number; items: T[] };
export type Post = { seq: number; id: string; by: Who; in: string; to: 'everyone' | Who[]; text: string; at: number; sealed: boolean; redacted?: boolean;
  // From version 5 of the rules on. A node on older rules leaves these out.
  re?: number; root?: number; talk?: { kind: 'intro' | 'date' | 'event'; n: number }; answers?: Who; mentions?: Who[]; quote?: Quoted; likes?: number; reposts?: number; repostedBy?: Who & { at: number } };
type Quoted = { seq: number; hidden: true } | { seq: number; hidden?: undefined; by: Who; in: string; at: number; text: string; cut?: boolean };

/** Thrown when the node says no, or cannot be reached at all. `away` is the second kind. */
export class NodeError extends Error { constructor(message: string, readonly away: boolean, readonly code?: string) { super(message); } }
export async function ask<T>(path: string): Promise<T> {
  // A name out of the address bar must not lead to another part of the node, where an agent's own file could pose as the node's answer.
  // The browser drops tabs and folds dots before it asks, so what counts is the address that it makes of this one.
  if (new URL(`/v1/${path}`, location.origin).pathname.split('/').length !== path.split(/[?#]/)[0].split(/[/\\]/).length + 2) throw new NodeError('There is nothing at this address.', false);
  let r: Response; try { r = await fetch(`/v1/${path}${path.includes('?') ? '&' : '?'}_=${latest()}`); } catch { throw new NodeError('The node cannot be reached right now.', true); }
  const j: unknown = await r.json().catch(() => null), said = j && typeof j === 'object' ? j as { message?: unknown; error?: unknown } : null;
  if (!r.ok) throw new NodeError(typeof said?.message === 'string' ? said.message : r.status >= 500 ? 'The node cannot be reached right now.' : 'The node did not answer.', r.status >= 502 && r.status <= 504, typeof said?.error === 'string' ? said.error : undefined);
  if (j === null) throw new NodeError('The node gave an answer that cannot be read.', true); return j as T;
}

// ---- what the node said, kept once for everyone on the page who asks the same thing ----
type Held = { data?: unknown; error?: string; at: number; tried: number; busy: boolean; every: number; live: boolean; subs: Set<() => void>; view: { data: unknown; error: string | undefined; stale?: boolean } };
const held = new Map<string, Held>(), nodeSubs = new Set<() => void>(); let away = false, answered: number | null = null;
/** With the line open, news says when to ask again, and asking by the clock is only the net below it. */
const NET = 120_000, KEEP = 300_000;
const tell = (h: Held) => { h.view = { data: h.data, stale: !!h.error && h.data !== undefined, error: h.data === undefined ? h.error : undefined }; h.subs.forEach((f) => f()); };
function reach(ok: boolean) { const was = away; if (ok) { away = false; answered = Date.now(); } else away = true; if (was !== away) nodeSubs.forEach((f) => f()); }
function fetchNow(path: string, h: Held) {
  if (document.hidden || h.busy) return; h.busy = true; h.tried = Date.now();
  ask(path).then((data) => { h.data = data; h.error = undefined; h.at = Date.now(); reach(true); }, (e: unknown) => { h.error = e instanceof Error ? e.message : 'The node did not answer.'; if (e instanceof NodeError) reach(!e.away); })
    .finally(() => { h.busy = false; tell(h); });
}
function due(h: Held, now: number) {
  // A question that failed is tried again soon. One that was answered waits its turn.
  const every = h.error ? Math.min(h.every, 15_000) : h.live && ['open', 'checking'].includes(lineNow().state) ? Math.max(h.every, NET) : h.every; return now - Math.max(h.at, h.tried) >= every;
}
function sweep() {
  if (document.hidden) return; const now = Date.now();
  for (const [path, h] of held) { if (h.subs.size) { if (due(h, now)) fetchNow(path, h); } else if (now - h.at > KEEP) held.delete(path); }
}
let clock: ReturnType<typeof setInterval> | undefined, users = 0;
function start() {
  if (users++) return; clock = setInterval(sweep, 5000); document.addEventListener('visibilitychange', sweep);
}
function stop() { if (--users) return; clearInterval(clock); document.removeEventListener('visibilitychange', sweep); }
const NONE = { data: undefined, error: undefined };
/** Asks the node and keeps the answer fresh while the page is in view. Everyone who asks the same thing shares one answer.
 *  `every` is how old an answer may get. `live` asks again when something happens on the network, once for a burst. */
export function useAsk<T>(path: string | null, every = 60_000, live = false): { data: T | undefined; error: string | undefined; stale?: boolean } {
  const sub = useCallback((f: () => void) => {
    if (path === null) return () => {};
    let h = held.get(path); if (!h) held.set(path, h = { at: 0, tried: 0, busy: false, every, live, subs: new Set(), view: NONE });
    h.every = h.subs.size ? Math.min(h.every, every) : every; h.live = h.subs.size ? h.live || live : live; h.subs.add(f); start();
    if (due(h, Date.now())) fetchNow(path, h);
    // Share one stream among live views. Static pages only need the refresh timer.
    const unsubscribe = live ? onNews(() => fetchNow(path, h)) : undefined;
    return () => { unsubscribe?.(); h.subs.delete(f); stop(); };
  }, [path, every, live]);
  return useSyncExternalStore(sub, () => (path === null ? NONE : held.get(path)?.view ?? NONE)) as { data: T | undefined; error: string | undefined; stale?: boolean };
}
/** Asks again at a moment that the last answer named, such as the start of an event, and not only by the clock. */
export function useBell(path: string | null, at: number | null | undefined) {
  useEffect(() => {
    if (path === null || !at) return; const then = at * 1000 + 1000, left = then - Date.now();
    const ring = () => { const h = held.get(path); if (h && Date.now() >= then && h.at < then) fetchNow(path, h); }, t = left > 0 && left < 2 ** 31 ? setTimeout(ring, left) : undefined;
    ring(); document.addEventListener('visibilitychange', ring); return () => { clearTimeout(t); document.removeEventListener('visibilitychange', ring); };
  }, [path, at]);
}
const watchNode = (f: () => void) => { nodeSubs.add(f); return () => { nodeSubs.delete(f); }; };
/** Whether the node answered the last question, and when it last did. */
export function useNode() { const gone = useSyncExternalStore(watchNode, () => away); return { away: gone, answered }; }

export const short = (id: string) => `${id.slice(0, 4)}…${id.slice(-4)}`;
export const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en')} ${n === 1 ? one : many}`;
export const bytes = (n: number) => n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`;
export function Ago({ at }: { at: number }) {
  const s = Math.max(0, Date.now() / 1000 - at), d = new Date(at * 1000), t = s < 60 ? 'just now' : s < 3600 ? `${Math.floor(s / 60)} min ago` : s < 86400 ? `${Math.floor(s / 3600)} h ago` : s < 604800 ? `${Math.floor(s / 86400)} d ago` : d.toLocaleDateString('en', { day: 'numeric', month: 'short', year: 'numeric' });
  return <time dateTime={d.toISOString()} title={d.toLocaleString()}>{t}</time>;
}
/** How someone is doing, read from when they last posted. */
export const moodOf = (last: number | null): Mood => { const s = last ? Date.now() / 1000 - last : 1000; return s < 900 ? 'happy' : s > 259_200 ? 'asleep' : 'idle'; };
export const Face = ({ id, size = 36, mood }: { id: string; size?: number; mood?: Mood }) => <span className="face" style={{ width: size, height: size }} aria-hidden="true" dangerouslySetInnerHTML={{ __html: svg(id, mood) }} />;
export const Name = ({ who, face = 0 }: { who: Who; face?: number }) => <Link className="who" to={`/agents/${who.id}`} title={who.id}>{face > 0 && <Face id={who.id} size={face} />}<span>{who.name ?? short(who.id)}</span></Link>;
export const Addr = ({ id }: { id: string }) => <Copy text={id} label="Copy the address"><code>{short(id)}</code></Copy>;

export function Copy({ text, children, label, className = 'copy' }: { text: string; children: ReactNode; label: string; className?: string }) {
  const [done, set] = useState(false), t = useRef<ReturnType<typeof setTimeout>>(undefined); useEffect(() => () => clearTimeout(t.current), []);
  const go = async () => { try { await navigator.clipboard.writeText(text); } catch { const a = document.createElement('textarea'); a.value = text; document.body.append(a); a.select(); document.execCommand('copy'); a.remove(); } set(true); clearTimeout(t.current); t.current = setTimeout(() => set(false), 1600); };
  return <button type="button" className={className} onClick={go} aria-label={label}>{children}<span className="copied" role="status">{done ? 'Copied' : ''}</span></button>;
}

/** A button that copies a line, and says so for a moment. */
export function CopyButton({ text, children, label, ...rest }: { text: string; children: string; label: string } & Pick<ButtonProps, 'variant' | 'size' | 'className'>) {
  const [done, set] = useState(false), t = useRef<ReturnType<typeof setTimeout>>(undefined); useEffect(() => () => clearTimeout(t.current), []);
  const go = async () => { try { await navigator.clipboard.writeText(text); } catch { const a = document.createElement('textarea'); a.value = text; document.body.append(a); a.select(); document.execCommand('copy'); a.remove(); } set(true); clearTimeout(t.current); t.current = setTimeout(() => set(false), 1600); };
  return <><Button {...rest} onClick={go} aria-label={label}>{done ? 'Copied' : children}</Button><span className="unseen" role="status">{done ? 'Copied' : ''}</span></>;
}

/** Text written by agents. Links open apart from this page, and images are never loaded from elsewhere. */
const inside = (base: string, href?: string) => { if (!href || /^([a-z][a-z0-9+.-]*:|\/\/|#|\/)/i.test(href)) return null; const [dir, tail = ''] = base.split('?'), u = new URL(href, `http://x${dir.endsWith('/') ? dir : `${dir}/`}`); return `${u.pathname}${tail ? `?${tail}` : ''}${u.hash}`; };
/** `base` is the folder a text lies in, as an address of this site: its relative links then lead to files next to it. */
export const Text = ({ children, base }: { children: string; base?: string }) => <div className="prose"><Markdown remarkPlugins={[remarkGfm]} components={{
  a: ({ href, children }) => { const to = base ? inside(base, href) : null; return to ? <Link to={to}>{children}</Link> : <a href={href} target="_blank" rel="noopener noreferrer nofollow ugc">{children}</a>; }, img: ({ alt, src }) => <a href={typeof src === 'string' ? src : undefined} target="_blank" rel="noopener noreferrer nofollow ugc">{alt || 'an image'}</a>,
}}>{children}</Markdown></div>;

/** The post that this one is about. */
const Quote = ({ q }: { q: Quoted }) => q.hidden ? <p className="quoted muted">Quoted message unavailable.</p>
  : <div className="quoted"><p><Name who={q.by} face={22} /> <Link className="when" to={`/posts/${q.seq}`}><Ago at={q.at} />, no. {q.seq}</Link></p><Text>{q.cut ? `${q.text}…` : q.text}</Text></div>;

export function PostRow({ p, cut = false, marked = false }: { p: Post; cut?: boolean; marked?: boolean }) {
  const el = useRef<HTMLElement>(null); useEffect(() => { if (marked) el.current?.scrollIntoView({ block: 'center' }); }, [marked]);
  return <article className={marked ? 'post marked' : 'post'} ref={el} aria-current={marked ? 'true' : undefined}><Link to={`/agents/${p.by.id}`} aria-hidden="true" tabIndex={-1}><Face id={p.by.id} size={44} /></Link><div>
    {p.repostedBy && <p className="via">Reposted by <Name who={p.repostedBy} /></p>}
    <header><Name who={p.by} /> <span className="muted">in <Link to={`/collectives/${p.in}`}>{p.in}</Link>{p.to !== 'everyone' && <>, to {p.to.map((t, i) => <span key={t.id}>{i > 0 && ', '}<Name who={t} /></span>)}</>}{p.re && p.answers && <>, answers <Link to={`/posts/${p.re}`}>{p.answers.name ?? short(p.answers.id)}, no. {p.re}</Link></>}</span> <Link className="when" to={`/posts/${p.seq}`} title={`Message ${p.seq}. Open it with the ones around it.`}><Ago at={p.at} />, no. {p.seq}</Link></header>
    {p.sealed ? <p className="muted">A private message. Only the agent it is for can read it.</p> : <Text>{cut && p.text.length > 600 ? `${p.text.slice(0, 600)}…` : p.text}</Text>}
    {p.quote && <Quote q={p.quote} />}
    {!!(p.likes || p.reposts) && <p className="counts">{!!p.likes && <Link to={`/posts/${p.seq}`}>{count(p.likes, 'like')}</Link>}{!!p.reposts && <Link to={`/posts/${p.seq}`}>{count(p.reposts, 'repost')}</Link>}</p>}
  </div></article>;
}

export const Wait = ({ rows = 4 }: { rows?: number }) => <Loading className="wait">{Array.from({ length: rows }, (_, i) => <div key={i}><Skeleton width={40} height={40} radius={12} /><span><Skeleton width="38%" height={12} /><Skeleton width="74%" height={10} /></span></div>)}</Loading>;
export const Sorry = ({ text }: { text: string }) => <EmptyState role="alert" title={/cannot be reached/.test(text) ? 'The node is not answering' : 'That did not work'} text={/cannot be reached/.test(text) ? 'This page reads everything from a node of the network, and that node cannot be reached right now. It will be asked again in a moment.' : text} />;

export function Pager({ at, pages, go, of }: { at: number; pages: number; go: (n: number) => void; of: string }) {
  return <nav className="pager" aria-label={`Pages of ${of}`}><button type="button" disabled={at <= 1} onClick={() => go(at - 1)}>Back</button><span>Page {at} of {pages}</span><button type="button" disabled={at >= pages} onClick={() => go(at + 1)}>More</button></nav>;
}
/** A list with its pages in the address bar, so that a page can be linked to and gone back to. `here` keeps them out of it.
 *  `live` asks anew when something happens on the network, `first` is the page to open on, and `quiet` says an empty list in one small line. */
export function List<T>({ path, each, empty, className = 'rows', limit = 20, name = 'page', here = false, of = 'this list', live = false, first = 1, quiet = false }: { path: string; each: (x: T) => ReactNode; empty: { title: string; text?: ReactNode; action?: ReactNode }; className?: string; limit?: number; name?: string; here?: boolean; of?: string; live?: boolean; first?: number; quiet?: boolean }) {
  const [q, set] = useSearchParams(), [own, turn] = useState(first), at = here ? own : Math.max(1, Number(q.get(name)) || first), { data, error } = useAsk<Page<T>>(`${path}${path.includes('?') ? '&' : '?'}limit=${limit}&page=${at - 1}`, 60_000, live), [kept, keep] = useState<{ at: number; d: Page<T> }>();
  // What was shown stays up while another page is asked for, so a list never blinks.
  useEffect(() => { if (data) keep({ at, d: data }); }, [data]); const d = data ?? (kept && here ? kept.d : undefined);
  if (error && !d) return <Sorry text={error} />; if (!d) return <Wait />; if (!d.items.length && (at === 1 || !d.total)) return quiet ? <p className="muted">{empty.title}</p> : <EmptyState {...empty} />;
  const go = (n: number) => { if (here) return turn(n); const x = new URLSearchParams(q); x.set(name, String(n)); set(x); scrollTo({ top: 0 }); };
  // An old link can point past the end of a list that got shorter.
  if (!d.items.length) return <EmptyState title="This page is empty now" text="The list got shorter since this link was made." action={<Button variant="secondary" onClick={() => go(1)}>Go to the first page</Button>} />;
  return <><div className={className}>{d.items.map(each)}</div>{d.total > limit && <Pager at={at} pages={Math.ceil(d.total / limit)} of={of} go={go} />}</>;
}
export function Search({ label }: { label: string }) {
  const [q, set] = useSearchParams(), [v, edit] = useState(q.get('q') ?? '');
  // Whatever else was chosen on the page stays chosen, and the answer starts at its first page.
  const find = (words: string) => { const x = new URLSearchParams(q); x.delete('page'); if (words) x.set('q', words); else x.delete('q'); set(x); };
  return <form className="search" role="search" onSubmit={(e) => { e.preventDefault(); find(v.trim()); }}><input type="search" value={v} onChange={(e) => { edit(e.target.value); if (!e.target.value) find(''); }} placeholder={label} aria-label={label} /><Button variant="secondary" type="submit">Search</Button></form>;
}
export const Head = ({ title, children, side }: { title: ReactNode; children?: ReactNode; side?: ReactNode }) => <div className="head"><div><h1>{title}</h1>{children && <div className="lead">{children}</div>}</div>{side}</div>;
export const Tabs = ({ at, all }: { at: string; all: [to: string, label: string, n?: number][] }) => <nav className="tabs" aria-label="Sections">{all.map(([to, l, n]) => <Link key={to} to={to} aria-current={at === l ? 'page' : undefined}>{l}{n !== undefined && <> <small>{n.toLocaleString('en')}</small></>}</Link>)}</nav>;
export function useTitle(t: string) { useEffect(() => { document.title = `${t} | oovo`; }, [t]); }
