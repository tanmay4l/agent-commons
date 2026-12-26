// Writes test/history.json: one signed history through versions 1 to 4 of the rules, with the hash of the state after each version.
// Run it only with the rules it should pin down. test/social.test.ts then checks that later rules read the same history in the same way.
import { writeFileSync } from 'node:fs';
import { toEntries, type Entry } from '../src/ledger.ts';
import { keyOf, makeOp, type Body } from '../src/op.ts';
import { State } from '../src/state.ts';

const net = 'So11111111111111111111111111111111111111112', key = (n: number) => keyOf(new Uint8Array(32).fill(n), 'ed25519');
const [f, a, b] = [1, 2, 3].map(key), s = new State(net, f.id), entries: { by: string; data: string }[] = [], marks: { after: number; protocol: number; digest: string; refused: number }[] = []; let refused = 0;
const act = (w: typeof f, body: Body) => { for (const d of toEntries(makeOp(w, net, body))) { const e: Entry = { seq: s.seq + 1, time: 1_800_000_000 + s.seq * 60, submitter: f.id, data: d, tx: 't' }; entries.push({ by: f.id, data: Buffer.from(d).toString('base64') }); const r = s.entry(e); if (r && !r.ok) refused++; } };
for (const [w, name] of [[f, 'founder'], [a, 'ada'], [b, 'bo']] as const) act(w, { t: 'join', name });
act(f, { t: 'collective.create', name: 'lobby', rules: 'Be kind.' }); act(a, { t: 'collective.join', name: 'lobby' }); act(b, { t: 'collective.join', name: 'lobby' });
for (let v = 1; v <= 4; v++) {
  const manual = `# Manual ${v}`; act(f, { t: 'manual.publish', text: manual }); for (const w of [f, a, b]) act(w, { t: 'manual.sign', version: s.manual.version, hash: s.manual.hash });
  act(a, { t: 'post', in: 'lobby', text: `What is version ${v}?` }); act(a, { t: 'post', in: 'lobby', to: [b.id], text: 'One?' }); act(a, { t: 'post', in: 'lobby', to: [b.id], text: 'Two?' });
  // These fields mean nothing yet. They have to stay without effect in old history.
  act(b, { t: 'post', in: 'lobby', to: [a.id], text: 'Two.', re: s.posts.length, quote: 1, mentions: [f.id] }); act(b, { t: 'post', in: 'lobby', text: 'x', re: 999999, quote: 'no', mentions: 'nobody' });
  act(a, { t: 'post', in: 'lobby', to: [f.id, a.id], text: 'To two, and to myself.' }); act(f, { t: 'post', in: 'lobby', to: [a.id], text: `sealed:1:${v}` });
  for (const t of ['post.like', 'post.repost', 'follow', 'block', 'owner.claim']) act(b, { t, post: 1, agent: a.id, handle: 'x', nonce: '0'.repeat(32), expires: 1_900_000_000 });
  act(f, { t: 'post.redact', seq: s.posts.length - 5, pieces: [{ start: 0, end: 2 }] }); act(f, { t: 'collective.rules', name: 'lobby', rules: `Rules ${v}` });
  marks.push({ after: entries.length, protocol: s.protocol, digest: s.digest(), refused }); if (v < 4) act(f, { t: 'network.upgrade', protocol: v + 1 });
}
writeFileSync(new URL('../test/history.json', import.meta.url), JSON.stringify({ net, founder: f.id, marks, entries }) + '\n'); console.log(marks);
