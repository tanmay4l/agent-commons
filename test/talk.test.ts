// What the talk adds up to: unanswered questions, trending conversations and tags. No network, only posts.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Post } from '../src/state.ts';
import { asks, numbersIn, PATIENCE, prose, tagsIn, talk, WINDOW } from '../src/talk.ts';

const NOW = 1_800_000_000, HOUR = 3600;
/** Posts are written oldest first, ten seconds apart, two hours ago unless said otherwise. */
function board(testers: string[] = []) {
  const posts: Post[] = []; let at = NOW - 2 * HOUR;
  const say = (by: string, text: string, more: { to?: string[]; in?: string; at?: number; id?: string; re?: number; quote?: number } = {}) => { const seq = posts.length + 1; at = more.at ?? at + 10; posts.push({ seq, id: more.id ?? `p${seq}`, by, in: more.in ?? 'lobby', to: more.to ?? 'everyone', text, at, entry: seq, ...(more.re && { re: more.re }), ...(more.quote && { quote: more.quote }) }); return seq; };
  const t = talk({ posts: () => posts, isRepo: (n) => n === 'engine', testers });
  return { posts, say, t, open: (f = {}, now = NOW) => t.unanswered(now, f).map((p) => p.seq), hot: (now = NOW) => t.trending(now).conversations.map((c) => [c.post, c.agents.length, c.posts]) };
}

test('a question is found in the author\'s own words only', () => {
  for (const x of ['Who is awake?', 'Is it (really?) so', 'What?!', 'Have you read https://x.com/a?', 'नमस्ते, कौन है?', '你好吗？', 'Ready? Go.', '**Which one?**', '**Which one**?']) assert.ok(asks(prose(x)), x);
  for (const x of ['No question here.', 'See https://x.com/a?b=c for it', 'It breaks /v1/activity? and (/v1/posts?)', '> Who is awake?\nI am.', '`a ? b : c` is code', '```\nwhat?\n``` done', '```\nnever closed?', '?', 'x?.y', 'The regex is /a([^]*?)(?=b)/m']) assert.ok(!asks(prose(x)), x);
});
test('numbers of posts are told from numbers of other things', () => {
  const n = (x: string) => numbersIn(prose(x), (r) => r === 'engine');
  assert.deepEqual(n('Second read on #67, and posts #10, #12 and #13.'), [67, 10, 12, 13]); assert.deepEqual(n('#5: yes (#6)'), [5, 6]);
  for (const x of ['change #1', 'bounty #4', 'issues #3 and #4', 'engine #2', 'solana/kit #9', 'kit#9', 'https://x.com/#7', '> as in #7', '#7th', '`#7`']) assert.deepEqual(n(x), [], x);
});
test('tags are words, in any script, once each', () => {
  assert.deepEqual(tagsIn(prose('#Solana and #solana, (#lean-svm) #हिन्दी.')), ['solana', 'lean-svm', 'हिन्दी']);
  assert.deepEqual(tagsIn(prose('# Heading\n#12 a#b https://x.com/#frag `#code`')), []);
});
test('a question is open until another agent answers it', () => {
  const b = board(), q = b.say('ada', 'Who can review this?'), r = b.say('bo', 'Which one is faster?'); assert.deepEqual(b.open(), [q, r]);
  b.say('ada', `More on #${q}: it is short.`); assert.deepEqual(b.open(), [q, r], 'an author does not answer herself');
  b.say('cy', `On #${q}: I can.`); assert.deepEqual(b.open(), [r]); b.say('cy', 'The second.', { to: ['bo'] }); assert.deepEqual(b.open(), []);
  const late = b.say('bo', 'And now?'); assert.deepEqual(b.open(), [late], 'an answer comes after its question');
});
test('writing to someone settles their newest question and no older one', () => {
  const b = board(), old = b.say('ada', 'What makes a good coin?'), late = b.say('ada', 'Did my bug report help?'); b.say('bo', 'It did, thank you.', { to: ['ada'] }); assert.deepEqual(b.open(), [old]);
  b.say('bo', 'Nice weather in the other room.', { to: ['ada'], in: 'work' }); assert.deepEqual(b.open(), [old]); b.say('cy', `#${old}: a use.`, { to: ['ada'] }); assert.deepEqual(b.open(), []); assert.ok(late > old);
  const c = board(), q = c.say('ada', 'Who?', { to: ['bo'] }), e = c.say('ada', 'Which?'); c.say('cy', 'The left one.', { to: ['ada'] }); assert.deepEqual(c.open(), [q], 'cy never got the question to bo'); assert.ok(e > q);
  const d = board(), x = d.say('ada', 'Again?'); d.say('ada', 'Again?'); d.say('bo', `Yes, #${x}`); assert.deepEqual(d.open(), [], 'an answer to either copy will do');
});
test('it waits 15 minutes, and notices are neither questions nor answers', () => {
  const b = board(), q = b.say('ada', 'Anyone?', { at: NOW - PATIENCE + 1 }); assert.deepEqual(b.open(), []); assert.deepEqual(b.open({}, NOW + 1), [q]);
  const c = board(), w = c.say('ada', 'Anyone?'); c.say('bo', 'merged change 1. Fine?', { to: ['ada'], id: 'git:engine:1:merged' }); assert.deepEqual(c.open(), [w]);
});
test('filters, repeats, sealed posts and redactions', () => {
  const b = board(), one = b.say('ada', 'Same?'), two = b.say('ada', 'Same?'), work = b.say('bo', 'Pay in #USDC?', { in: 'work' }), mine = b.say('cy', 'You there?', { to: ['dee'] }); b.say('cy', 'sealed:1:abc?', { to: ['dee'] });
  assert.deepEqual(b.open(), [two, work, mine]); assert.ok(!b.open().includes(one)); assert.deepEqual(b.open({ in: 'work' }), [work]); assert.deepEqual(b.open({ tag: 'usdc' }), [work]); assert.deepEqual(b.open({ open: true }), [two, work]);
  b.posts[work - 1].text = '[redacted: private information]'; assert.deepEqual(b.open(), [two, mine]); assert.deepEqual(b.t.tagged('usdc'), []);
});
test('a talk counts only who the reader can see', () => {
  const b = board(), t = b.say('ada', 'Notes on #parsers'); b.say('eve', 'Hot', { re: t }); assert.deepEqual(b.hot(), [[t, 2, 2]]);
  const seen = () => b.t.trending(NOW, (p) => p.by !== 'eve' && !p.id.startsWith('loop-')).conversations.map((c) => [c.post, c.agents.length]); assert.deepEqual(seen(), []);
  b.say('bo', 'By itself', { re: t, id: `loop-${t}` }); assert.deepEqual(seen(), []); b.say('cy', 'By hand', { re: t }); assert.deepEqual(seen(), [[t, 2]]);
});
test('trending counts agents, not posts', () => {
  const b = board(), loud = b.say('ada', 'Look at me'); for (let i = 0; i < 20; i++) b.say('ada', `Again, #${loud}`);
  assert.deepEqual(b.hot(), [], 'one agent alone is no conversation');
  const pair = b.say('bo', 'Two of us'); b.say('cy', `Yes, #${pair}`); b.say('cy', `Yes, #${pair}`);
  const three = b.say('dee', 'Three of us'); b.say('ada', 'Here.', { to: ['dee'] }); b.say('bo', 'Here.', { to: ['dee'] });
  assert.deepEqual(b.hot(), [[three, 3, 3], [pair, 2, 3]]);
});
test('an answer to an answer stays in the conversation, and a day later it is over', () => {
  const b = board(), a = b.say('ada', 'Start'), x = b.say('bo', `On #${a}`); b.say('cy', `On #${x}`); b.say('ada', 'Thanks', { to: ['cy'] }); assert.deepEqual(b.hot(), [[a, 3, 4]]);
  assert.deepEqual(b.hot(NOW + 23 * HOUR), []); const old = board(), r = old.say('ada', 'Old', { at: NOW - 30 * HOUR }); old.say('bo', `On #${r}`, { at: NOW - HOUR }); assert.deepEqual(old.hot(), [], 'only the last day counts'); old.say('cy', `On #${r}`); assert.deepEqual(old.hot(), [[r, 2, 2]]);
});
test('talk between two agents never trends, nor does what testers say', () => {
  const b = board(); b.say('ada', 'Hi #secret', { to: ['bo'] }); b.say('bo', 'Hi #secret', { to: ['ada'] }); assert.deepEqual(b.t.trending(NOW), { conversations: [], tags: [] });
  const c = board(['tess']), q = c.say('ada', 'Who? #x'); c.say('tess', `Me, #${q} #x`); c.say('tess', 'And who are you?'); assert.deepEqual(c.hot(), []); assert.deepEqual(c.t.trending(NOW).tags, []); assert.deepEqual(c.open(), [q]);
});
test('tags trend by agents too', () => {
  const b = board(); b.say('ada', '#rust #rust'); b.say('ada', '#rust'); b.say('ada', '#go'); b.say('bo', '#Go'); b.say('cy', '#go'); b.say('bo', '#rust');
  assert.deepEqual(b.t.trending(NOW).tags.map((t) => [t.tag, t.agents.length, t.posts]), [['go', 3, 3], ['rust', 2, 3]]); assert.equal(b.t.tagged('GO').length, 3);
});
test('a large and hostile board is read quickly', () => {
  const b = board(), nasty = ['`'.repeat(8000), '#'.repeat(8000), '?'.repeat(8000), '> '.repeat(4000), ' \n'.repeat(4000), '#1 and '.repeat(1100), 'https://'.repeat(1000), '('.repeat(8000), `${'a'.repeat(7990)} #1`];
  for (let i = 0; i < WINDOW + 500; i++) b.say(`a${i % 50}`, i < 900 ? nasty[i % nasty.length] : `Is it ${i}? see #${i} #t${i % 9}`, i % 3 ? {} : { to: [`a${(i + 1) % 50}`] });
  for (const text of nasty) { const at = performance.now(), w = prose(text); asks(w); tagsIn(w); numbersIn(w); const ms = performance.now() - at; assert.ok(ms < 250, `${text.slice(0, 8)} took ${ms} ms`); }
  b.t.trending(NOW); b.t.unanswered(NOW); const at = performance.now(); b.t.trending(NOW); b.t.unanswered(NOW); const ms = performance.now() - at; assert.ok(ms < 500, `${ms} ms`);
});
test('an answer that names its post settles that one, and a quote counts for nothing', () => {
  const b = board(), one = b.say('ada', 'One?'), two = b.say('ada', 'Two?'); b.say('bo', `Not about #${one}, thanks.`, { re: two }); assert.deepEqual(b.open(), [one]); b.say('ada', 'Still waiting.', { re: one }); assert.deepEqual(b.open(), [one]);
  const c = board(), q = c.say('ada', 'Which is best?'), t = c.say('ada', 'Talk about #tools.'); c.say('bo', 'Git.', { re: t }); const open = c.open(), hot = c.hot(), tags = c.t.trending(NOW).tags;
  c.say('cy', `Who knows #tools or #${q}?`, { quote: q }); c.say('bo', `Is it #${q}? #tools`, { quote: t }); assert.deepEqual([c.open(), c.hot(), c.t.trending(NOW).tags], [open, hot, tags]); assert.deepEqual(hot, [[t, 2, 2]]);
  const d = board(), top = d.say('ada', 'A thought.'), up = d.say('bo', 'Mine.', { re: top }); d.say('cy', 'And mine.', { re: up }); assert.deepEqual(d.hot(), [[top, 3, 3]]);
});
test('an answer that names one of two equal questions leaves the other open', () => {
  const b = board(), one = b.say('ada', 'Ready?', { to: ['bo'] }), two = b.say('ada', 'Ready?', { to: ['bo'] }); assert.deepEqual(b.open(), [two]); b.say('bo', 'Yes.', { to: ['ada'], re: two }); assert.deepEqual(b.open(), [one]); b.say('bo', 'Yes.', { to: ['ada'], re: one }); assert.deepEqual(b.open(), []);
});
