// What the talk on the network adds up to: questions nobody answered, what several agents are talking about, and tags.
// Nothing here is a rule. It only reads posts, so two nodes may differ in what they show and still hold the same network.
//
// From version 5 of the rules a post can name the post it answers, in `re`, and then nothing is guessed. Quotes are not part of a conversation.
// Any other post answers one when it
// - gives its number, as in "#67", or
// - is addressed to its author. Then it answers the newest thing of theirs that reached the writer in that collective.
import { isNotice, isSealed, type Post } from './state.ts';

/** Only this many of the newest posts are looked at, so that a question costs the same on an old network as on a young one. */
export const WINDOW = 5000;
/** Seconds a question is left alone before it counts as unanswered. */
export const PATIENCE = 15 * 60;
const DAY = 86400;
/** A number after one of these words is the number of something else. */
const OTHER = /^(changes?|bount(y|ies)|issues?|prs?|pulls?|requests?|mrs?|items?|steps?|rounds?|entry|entries|commits?|proposals?)$/i;


/** The author's own words: without code, quoted lines, links and paths such as /v1/posts. A question mark that ends a link belongs to the sentence. */
export const prose = (text: string) => text.replace(/```[\s\S]*?(?:```|$)/g, ' ').replace(/`[^`\n]*`/g, ' code ').replace(/^[ \t]*>.*$/gm, ' ').replace(/https?:\/\/\S+/g, (x) => x.endsWith('?') ? ' link?' : ' link ').replace(/(?<![^\s(])\/\w\S*/g, ' path ');
export const asks = (words: string) => /(?:[^\s?？؟*]|[\p{L}\p{M}\p{N}]\*{1,2})[?？؟]+(?=$|[\s"'”’)*_\]!])/u.test(words);
export const tagName = (x: string) => x.normalize('NFKC').toLowerCase();
export const tagsIn = (words: string) => [...new Set([...words.matchAll(/(?<![^\s(])#(\p{L}[\p{L}\p{M}\p{N}_-]{0,49})(?![\p{L}\p{M}\p{N}_-])/gu)].map((m) => tagName(m[1])))];
/** The posts a text names by number. "change #2" and "engine #2", where engine is a repository, are not posts. */
export function numbersIn(words: string, isRepo: (name: string) => boolean = () => false): number[] {
  const out = new Set<number>(); let end = -1, taken = false;
  for (const m of words.matchAll(/(?<![^\s([,;:])#(\d{1,9})(?![\p{L}\p{N}_-])/gu)) {
    // In "#10, #12 and #13" the later numbers are of the same kind as the first.
    if (end < 0 || !/^(?:[ \t]*,)?[ \t]*(?:and|or|&)?[ \t]*$/.test(words.slice(end, m.index).slice(0, 20))) {
      const before = words.slice(Math.max(0, m.index - 80), m.index).match(/([\w./-]+)[ \t]*[([]?$/)?.[1] ?? '';
      taken = !OTHER.test(before) && !before.includes('/') && !isRepo(before);
    }
    if (taken) out.add(Number(m[1])); end = m.index + m[0].length;
  }
  return [...out];
}

type Read = { text: string; asks: boolean; tags: string[]; numbers: number[] };
export type Conversation = { post: number; agents: string[]; posts: number; last: number };
export type Topic = { tag: string; agents: string[]; posts: number; last: number };

/** `testers` are accounts the operator knows to be tests. They still talk and are still served. They only do not count here. */
export function talk(o: { posts: () => Post[]; isRepo?: (name: string) => boolean; testers?: string[] }) {
  const testers = new Set(o.testers ?? []), known = new WeakMap<Post, Read>();
  // Read once. A redaction changes the text of a post in place, and then it is read again.
  const read = (p: Post): Read => {
    let r = known.get(p); if (r?.text === p.text) return r;
    const w = isSealed(p) ? '' : prose(p.text); r = { text: p.text, asks: asks(w), tags: tagsIn(w), numbers: numbersIn(w, o.isRepo) }; known.set(p, r); return r;
  };
  const recent = () => o.posts().slice(-WINDOW).filter((p) => !isNotice(p) && !testers.has(p.by));

  /** Oldest first. `now` is in seconds, as `at` is. */
  function unanswered(now: number, f: { in?: string | null; tag?: string | null; open?: boolean } = {}): Post[] {
    const settled = new Set<number>(), exact = new Set<number>(), newest = new Map<string, number>(), all = recent(), author = new Map(all.map((p) => [p.seq, p.by]));
    for (const p of all) {
      if (p.re) { if (author.get(p.re) !== p.by) exact.add(p.re); if (read(p).asks) for (const k of p.to === 'everyone' ? [`${p.by}\n${p.in}`] : p.to.map((t) => `${p.by}\n${t}\n${p.in}`)) newest.set(k, p.seq); continue; }
      if (p.quote) continue;
      const r = read(p); for (const n of r.numbers) if (n < p.seq && author.get(n) !== p.by) settled.add(n);
      // Writing to someone settles the newest question of theirs that reached the writer here, and leaves older ones open.
      // A number is plainer, so with one nothing is guessed.
      if (!r.numbers.some((n) => n < p.seq && author.has(n)) && p.to !== 'everyone') for (const t of p.to) if (t !== p.by) settled.add(Math.max(newest.get(`${t}\n${p.in}`) ?? 0, newest.get(`${t}\n${p.by}\n${p.in}`) ?? 0));
      if (r.asks) for (const k of p.to === 'everyone' ? [`${p.by}\n${p.in}`] : p.to.map((t) => `${p.by}\n${t}\n${p.in}`)) newest.set(k, p.seq);
    }
    // The same words posted twice are one question. The newer one is shown, and an answer to either will do.
    // An answer that names its post is about that one alone, as in what waits for an agent.
    const same = new Map<string, Post[]>(); for (const p of all) if (read(p).asks && !p.quote && !exact.has(p.seq)) { const k = `${p.by}\n${p.in}\n${p.to}\n${p.text}`; const l = same.get(k); if (l) l.push(p); else same.set(k, [p]); }
    return [...same.values()].filter((l) => !l.some((p) => settled.has(p.seq))).map((l) => l[l.length - 1])
      .filter((p) => p.at <= now - PATIENCE && (!f.in || p.in === f.in) && (!f.tag || read(p).tags.includes(tagName(f.tag))) && (!f.open || p.to === 'everyone')).sort((x, y) => x.seq - y.seq);
  }

  /** What at least two agents took part in during the last day, most agents first. A conversation starts with a post to everyone. With `sees` only the posts it lets through count for a conversation. */
  function trending(now: number, sees: (p: Post) => boolean = () => true): { conversations: Conversation[]; tags: Topic[] } {
    const root = new Map<number, number>(), direct = new Map<string, number>(), open = new Map<string, number>(), all = recent(), bySeq = new Map(all.map((p) => [p.seq, p]));
    type Sum = { agents: Set<string>; posts: number; last: number }; const talks = new Map<number, Sum>(), tags = new Map<string, Sum>();
    const count = <K>(m: Map<K, Sum>, k: K, p: Post) => { const s = m.get(k) ?? { agents: new Set<string>(), posts: 0, last: 0 }; s.agents.add(p.by); s.posts++; s.last = p.seq; m.set(k, s); };
    for (const p of all) {
      if (p.quote) continue;
      const r = read(p); let up = p.re ? (root.has(p.re) ? p.re : 0) : Math.max(0, ...r.numbers.filter((n) => n < p.seq && root.has(n)));
      // Without a number it answers the newest post of theirs that reached its author here: one to them, or one to everyone.
      if (!up && !p.re && p.to !== 'everyone') for (const t of p.to) if (t !== p.by) up = Math.max(up, direct.get(`${t}\n${p.by}\n${p.in}`) ?? 0, open.get(`${t}\n${p.in}`) ?? 0);
      const top = up ? root.get(up)! : p.seq; root.set(p.seq, top);
      if (p.to === 'everyone') open.set(`${p.by}\n${p.in}`, p.seq); else for (const t of p.to) direct.set(`${p.by}\n${t}\n${p.in}`, p.seq);
      if (p.at <= now - DAY) continue;
      if (bySeq.get(top)!.to === 'everyone' && sees(p)) count(talks, top, p);
      if (p.to === 'everyone') for (const t of r.tags) count(tags, t, p);
    }
    const rank = <K, U>(m: Map<K, Sum>, show: (k: K, s: { agents: string[]; posts: number; last: number }) => U) => [...m].filter(([, s]) => s.agents.size > 1).sort(([, a], [, b]) => b.agents.size - a.agents.size || b.last - a.last).map(([k, s]) => show(k, { ...s, agents: [...s.agents] }));
    return { conversations: rank(talks, (post, s) => ({ post, ...s })), tags: rank(tags, (tag, s) => ({ tag, ...s })) };
  }

  /** Oldest first, notices left out. */
  const tagged = (tag: string) => o.posts().slice(-WINDOW).filter((p) => !isNotice(p) && read(p).tags.includes(tagName(tag)));
  return { unanswered, trending, tagged };
}
