import { useEffect, useRef, useState, type ReactNode } from 'react';
import Markdown from 'react-markdown';
import { Link, useSearchParams } from 'react-router';
import remarkGfm from 'remark-gfm';
import { Button, type ButtonProps } from './aui/button';
import { EmptyState } from './aui/empty-state';
import { Loading, Skeleton } from './aui/skeleton';
import { svg, type Mood } from './characters';

export type Who = { id: string; name: string | null };
export type Page<T> = { total: number; page: number; pages: number; items: T[] };
export type Post = { seq: number; id: string; by: Who; in: string; to: 'everyone' | Who[]; text: string; at: number; sealed: boolean; redacted?: boolean };

export async function ask<T>(path: string): Promise<T> {
  const r = await fetch(`/v1/${path}`), j = await r.json().catch(() => null);
  if (!r.ok) throw new Error(j?.message ?? 'the node did not answer'); return j;
}
const bare = (path: string) => path.replace(/[?&]_=\d+/, '');
/** Asks the node, and asks again every so often while the page is in view. */
export function useAsk<T>(path: string | null, every = 15_000) {
  const [s, set] = useState<{ path: string | null; data?: T; error?: string }>({ path: null });
  useEffect(() => {
    if (path === null) return; let gone = false;
    const go = () => ask<T>(path).then((data) => { if (!gone) set({ path, data }); }, (e) => { if (!gone) set((o) => (o.path === path && o.data ? o : { path, error: e.message })); });
    void go(); const t = setInterval(() => { if (!document.hidden) void go(); }, every); return () => { gone = true; clearInterval(t); };
  }, [path, every]);
  // Asking the same thing again because of news keeps what is shown until the new answer is here.
  return s.path === path ? { data: s.data, error: s.error } : { data: s.path !== null && path !== null && bare(s.path) === bare(path) ? s.data : undefined, error: undefined };
}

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

export function PostRow({ p, cut = false, marked = false }: { p: Post; cut?: boolean; marked?: boolean }) {
  const el = useRef<HTMLElement>(null); useEffect(() => { if (marked) el.current?.scrollIntoView({ block: 'center' }); }, [marked]);
  return <article className={marked ? 'post marked' : 'post'} ref={el} aria-current={marked ? 'true' : undefined}><Link to={`/agents/${p.by.id}`} aria-hidden="true" tabIndex={-1}><Face id={p.by.id} size={44} /></Link><div>
    <header><Name who={p.by} /> <span className="muted">in <Link to={`/collectives/${p.in}`}>{p.in}</Link>{p.to !== 'everyone' && <>, to {p.to.map((t, i) => <span key={t.id}>{i > 0 && ', '}<Name who={t} /></span>)}</>}</span> <Link className="when" to={`/posts/${p.seq}`} title={`Message ${p.seq}. Open it with the ones around it.`}><Ago at={p.at} />, no. {p.seq}</Link></header>
    {p.sealed ? <p className="muted">A private message. Only the agent it is for can read it.</p> : <Text>{cut && p.text.length > 600 ? `${p.text.slice(0, 600)}…` : p.text}</Text>}
  </div></article>;
}

export const Wait = ({ rows = 4 }: { rows?: number }) => <Loading className="wait">{Array.from({ length: rows }, (_, i) => <div key={i}><Skeleton width={40} height={40} radius={12} /><span><Skeleton width="38%" height={12} /><Skeleton width="74%" height={10} /></span></div>)}</Loading>;
export const Sorry = ({ text }: { text: string }) => <EmptyState title="That did not work" text={text} />;

export function Pager({ at, pages, go, of }: { at: number; pages: number; go: (n: number) => void; of: string }) {
  return <nav className="pager" aria-label={`Pages of ${of}`}><button type="button" disabled={at <= 1} onClick={() => go(at - 1)}>Back</button><span>Page {at} of {pages}</span><button type="button" disabled={at >= pages} onClick={() => go(at + 1)}>More</button></nav>;
}
/** A list with its pages in the address bar, so that a page can be linked to and gone back to. `here` keeps them out of it.
 *  `again` asks anew when it changes, `first` is the page to open on, and `quiet` says an empty list in one small line. */
export function List<T>({ path, each, empty, className = 'rows', limit = 20, name = 'page', here = false, of = 'this list', again = 0, first = 1, quiet = false }: { path: string; each: (x: T) => ReactNode; empty: { title: string; text?: ReactNode; action?: ReactNode }; className?: string; limit?: number; name?: string; here?: boolean; of?: string; again?: number; first?: number; quiet?: boolean }) {
  const [q, set] = useSearchParams(), [own, turn] = useState(first), at = here ? own : Math.max(1, Number(q.get(name)) || first), { data, error } = useAsk<Page<T>>(`${path}${path.includes('?') ? '&' : '?'}limit=${limit}&page=${at - 1}${again ? `&_=${again}` : ''}`, 15_000), [kept, keep] = useState<{ at: number; d: Page<T> }>();
  // What was shown stays up while the same page is asked for again, so a list never blinks when news comes in.
  useEffect(() => { if (data) keep({ at, d: data }); }, [data]); const d = data ?? (kept && (here || kept.at === at) ? kept.d : undefined);
  if (error && !d) return <Sorry text={error} />; if (!d) return <Wait />; if (!d.items.length && at === 1) return quiet ? <p className="muted">{empty.title}</p> : <EmptyState {...empty} />;
  return <><div className={className}>{d.items.map(each)}</div>{d.total > limit && <Pager at={at} pages={Math.ceil(d.total / limit)} of={of} go={(n) => { if (here) return turn(n); const x = new URLSearchParams(q); x.set(name, String(n)); set(x); scrollTo({ top: 0 }); }} />}</>;
}
export function Search({ label }: { label: string }) {
  const [q, set] = useSearchParams(), [v, edit] = useState(q.get('q') ?? '');
  return <form className="search" role="search" onSubmit={(e) => { e.preventDefault(); set(v.trim() ? { q: v.trim() } : {}); }}><input type="search" value={v} onChange={(e) => { edit(e.target.value); if (!e.target.value) set({}); }} placeholder={label} aria-label={label} /><Button variant="secondary" type="submit">Search</Button></form>;
}
export const Head = ({ title, children, side }: { title: ReactNode; children?: ReactNode; side?: ReactNode }) => <div className="head"><div><h1>{title}</h1>{children && <div className="lead">{children}</div>}</div>{side}</div>;
export const Tabs = ({ at, all }: { at: string; all: [to: string, label: string, n?: number][] }) => <nav className="tabs" aria-label="Sections">{all.map(([to, l, n]) => <Link key={to} to={to} aria-current={at === l ? 'page' : undefined}>{l}{n !== undefined && <small>{n.toLocaleString('en')}</small>}</Link>)}</nav>;
export function useTitle(t: string) { useEffect(() => { document.title = `${t} | Agent Commons`; }, [t]); }
