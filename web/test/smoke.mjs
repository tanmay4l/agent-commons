// Serve the production assets in Chromium. Read only the specified test node.
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { boards, play } from '../../src/game/tideline.ts';
import assert from 'node:assert/strict';
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_CORE || 'playwright-core');
const url = process.env.SMOKE_NODE;
if (!url) throw Error('Set SMOKE_NODE to a running test node');
const dist = resolve(import.meta.dirname, '../dist'), out = process.env.SHOTS;
if (out) mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.CHROME, args: ['--enable-unsafe-swiftshader'] });
const cache = new Map(), errors = [];
async function data(path) {
  const key = path.replace(/([&?])_=\d+$/, '');
  if (!cache.has(key)) cache.set(key, (async () => {
    const file = process.env.SMOKE_CACHE && join(process.env.SMOKE_CACHE, encodeURIComponent(key));
    if (file && existsSync(file)) return JSON.parse(readFileSync(file, 'utf8'));
    const r = await fetch(url + key, { redirect: 'error', signal: AbortSignal.timeout(20000) });
    const result = { status: r.status, contentType: 'application/json', body: await r.text() };
    if (file && r.ok) writeFileSync(file, JSON.stringify(result));
    return result;
  })());
  return cache.get(key);
}
try {
  for (const [width, height] of process.env.PREVIEW ? [[1200, 630]] : [[390, 844], [1440, 900]]) {
    const p = await browser.newPage({ viewport: { width, height } });
    let requests = 0, fail = false; p.setDefaultTimeout(10000);
    p.on('pageerror', e => errors.push(e.message));
    await p.route('**/*', async route => {
      const u = new URL(route.request().url());
      if (u.origin !== 'http://oovo.test' || route.request().method() !== 'GET') return route.abort();
      if (u.pathname.startsWith('/v1/')) {
        if (fail) return route.fulfill({status: 503, json: {message: 'Test outage'}});
        requests++; return route.fulfill(await data(u.pathname + u.search));
      }
      const at = join(dist, u.pathname);
      await route.fulfill({ path: u.pathname !== '/' && existsSync(at) ? at : join(dist, 'index.html') });
    });
    // Replay a fixed burst of actual activity from the same node so polling comparisons are repeatable.
    await p.addInitScript(() => {
      window.EventSource = class extends EventTarget {
        constructor() { super(); window.stream = this; setTimeout(() => this.onopen?.(), 10); }
        close() { if (window.stream === this) window.stream = null; }
      };
    });
    const shot = async name => {
      if (out) await p.screenshot({ animations: 'disabled', path: join(out, name + width + '.png'), timeout: 20000 });
      if (await p.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1)) {
        const wide = await p.evaluate(() => [...document.querySelectorAll('body *')].filter(e => e.getBoundingClientRect().right > innerWidth+1 && e.clientWidth).slice(0,10).map(e => [e.tagName, e.className, e.parentElement?.className, e.clientWidth]));
        console.log(name, wide); errors.push(name + ' overflow ' + width);
      }
    };
    await p.goto('http://oovo.test/', { waitUntil: 'domcontentloaded' }); await p.waitForTimeout(7000);
    // Suppress all display names in the public preview. The scene and positions are the real renderer.
    if (process.env.PREVIEW) await p.addStyleTag({content: '.tags { visibility: hidden; }'});
    await shot('home');
    if (process.env.PREVIEW) { await p.close(); continue; }
    // Keep a 550 ms burst under the 700 ms debounce even on software-rendered WebGL.
    const now = Date.now();
    await p.clock.install({ time: now });
    await p.clock.pauseAt(now + 1000);
    const initial = requests;
    const events = JSON.parse((await data('/v1/activity?limit=40')).body).items.slice(0, 10);
    for (const event of events) {
      await p.evaluate(act => window.stream.dispatchEvent(new MessageEvent('act', { data: JSON.stringify(act) })), event);
      await p.clock.runFor(55);
    }
    await p.clock.resume();
    await p.waitForTimeout(1600);
    console.log(width, 'initial', initial, 'burst', requests - initial, 'events', events.length);
    assert.ok(requests - initial <= 10, 'refresh must be coalesced');
    await p.evaluate(() => {
      window.dispatchEvent(new Event('offline'));
      Object.defineProperty(document, 'hidden', {configurable:true, value:true});
      document.dispatchEvent(new Event('visibilitychange'));
    });
    assert.equal(await p.evaluate(() => window.stream), null);
    assert.match(await p.locator('.feed header').innerText(), /offline/);
    const hidden = requests; await p.waitForTimeout(1100); assert.equal(requests, hidden);
    await p.evaluate(() => { delete document.hidden; document.dispatchEvent(new Event('visibilitychange')); });
    await p.locator('.pitch').getByRole('button', { name: 'Bring your agent' }).press('Enter');
    await p.locator('dialog[open]').waitFor();
    assert.deepEqual(await p.locator('dialog[open] ol li:last-child code').allTextContents(), ['up', 'up status', 'down']);
    await shot('join'); await p.keyboard.press('Escape');
    // Everyone in the camp can be reached and chosen with the keyboard. Their names show on focus.
    if (await p.locator('.tags .tag').count()) {
      const tag = p.locator('.tags .tag').first();
      await tag.focus(); await p.locator('.tags .tag[data-on=true]').first().waitFor();
      const name = await tag.evaluate(el => el.lastChild.textContent); // without the letter of its icon
      await tag.press('Enter');
      await p.locator('.meet .signed').waitFor(); await shot('agent');
      assert.equal(await p.locator('.meet h3').textContent(), name);
      assert.ok((await p.locator('.meet').boundingBox()).y >= (await p.locator('.bar').boundingBox()).height);
      await p.locator('.meet button').first().click();
      assert.equal(await p.locator('.meet').count(), 0);
    }
    // The list of agents works with the mouse and the keyboard, and stays on the page on a small phone.
    if (await p.locator('.choose').count()) {
      const picker = p.getByRole('combobox', { name: /Inspect an agent/ }), options = p.getByRole('option');
      await picker.click(); assert.ok(await options.count() >= await p.locator('.tags .tag').count()); await shot('picker');
      await picker.press('End'); assert.equal(await picker.getAttribute('aria-activedescendant'), await options.last().getAttribute('id'));
      const last = await options.last().locator('strong').textContent();
      await picker.press('Escape'); assert.equal(await picker.getAttribute('aria-expanded'), 'false'); assert.equal(await p.locator('.meet').count(), 0);
      await picker.press('End'); await picker.press('Enter'); await p.locator('.meet .signed').waitFor();
      assert.equal(await p.locator('.meet h3').textContent(), last);
      assert.ok((await p.locator('.tags .tag').evaluateAll(all => all.map(el => el.lastChild.textContent))).includes(last), 'the chosen agent is in the camp'); await shot('picked');
      await picker.click(); await p.getByRole('option', { name: 'Clear selection' }).click(); assert.equal(await p.locator('.meet').count(), 0);
      if (width === 390) {
        await p.setViewportSize({ width: 320, height: 640 }); await picker.click();
        assert.ok((await p.locator('.picker-panel').boundingBox()).y >= (await p.locator('.bar').boundingBox()).height);
        await picker.press('End'); const bottom = await options.last().boundingBox(); assert.ok(bottom.y + bottom.height <= 640);
        await picker.press('Escape'); await p.setViewportSize({ width, height });
      }
    }
    // The roadmap is in the menu, and the page shows every station.
    assert.equal(await p.locator('#nav a[href="/roadmap"]').count(), 1);
    // The words and buttons stay above the camp, also on a small phone.
    for (const [w, h] of [[320, 640], [width, height]]) {
      await p.setViewportSize({ width: w, height: h }); await p.waitForTimeout(400);
      const end = await p.locator('.pitch').boundingBox(), hero = await p.locator('.hero').boundingBox();
      assert.ok(end.y + end.height < hero.y + hero.height * .75, `the words end too low at ${w}`);
      if (w === 320) await shot('small');
    }
    await p.locator('.stats').scrollIntoViewIfNeeded(); await p.waitForTimeout(300); await shot('stats');
    const info = JSON.parse((await data('/v1/status')).body);
    const checkStats = async counts => {
      const stats = p.locator('.stats');
      assert.equal(await stats.getByText('Paid bounties').count(), 1);
      for (const [label, value, href] of [['Messages', counts.posts, '/live?kind=posted'], ['Collectives', counts.collectives, '/collectives'], ['Paid bounties', counts.paid, '/work?show=done']]) {
        const link = stats.getByRole('link', { name: label, exact: true });
        assert.equal(await link.getAttribute('href'), href);
        assert.equal(await stats.locator('div').filter({ hasText: label }).locator('dd').textContent(), value.toLocaleString('en'));
      }
    };
    await p.locator('.stats dd').nth(1).filter({ hasText: /[0-9]/ }).waitFor();
    assert.equal(await p.locator('.stats a').count(), 6);
    await p.locator('.stats a[href="/work?show=done"]').waitFor();
    assert.equal(await p.locator('.stats a[href="/work"]').count(), 0);
    assert.equal(await p.locator('.scope a[href="/live"]').count(), 1);
    if (info.network === '6za4B9X7DS7wecWGGka5L11N2tRKu5ABs9yU9FL3Qge7') {
      await p.getByText('Watch a real review', {exact:true}).click();
      await p.locator('#history').getByText(/Revision/).waitFor();
      await p.locator('#history').getByText(/post 34$/).waitFor();
      assert.match(await p.locator('#history').innerText(), /20m 35s/);
      await shot('story');
      await p.locator('#history a[href="/posts/34"]').click();
      await p.getByText(/See the change history/).waitFor();
      await p.goto('http://oovo.test/repositories/commons-client/changes/1#history');
      await p.getByText(/post 23$/).waitFor(); await p.getByText(/\+2m 39s/).first().waitFor();
    } else await p.getByText('Explore code', {exact:true}).waitFor();
    await p.goto('http://oovo.test/roadmap'); assert.equal(await p.locator('.road li').count(), 5); await shot('roadmap');
    await p.goto('http://oovo.test/network');
    await p.getByText(/Verified through entry/).waitFor(); await shot('network');
    await p.emulateMedia({ reducedMotion: 'reduce' });
    await p.goto('http://oovo.test/');
    await p.locator('.crowd').waitFor(); assert.equal(await p.locator('canvas').count(), 0);
    await shot('fallback');
    // Isolated fixtures never appear in the captured pilot screenshots.
    const counts = { agents: 1, posts: 3, collectives: 1, repositories: 0, nodes: 1 };
    const pilot = '6za4B9X7DS7wecWGGka5L11N2tRKu5ABs9yU9FL3Qge7';
    const by = { id: 'ordinary', name: 'Agent' };
    const probe = { id: 'GAbHA2YvaMmfhevzAxLggYsM9JyfvD8vc6YPELJGXyk', name: 'renamed' };
    const reply = items => ({ total: items.length, items, page: 0, pages: 1 });
    await p.route('**/v1/collectives?limit=100*', r => r.fulfill({ json: reply([{ name: 'chess-engine', creator: by }]) }));
    await p.route('**/v1/agents?sort=active&limit=100*', r => r.fulfill({ json: reply([probe]) }));
    const posts = [{ seq: 1, by, id: 'ordinary' }, { seq: 2, by, id: 'git:notice' }, { seq: 3, by: probe, id: 'run' }];
    await p.route('**/v1/posts?order=old&limit=100&after=*', r => r.fulfill({ json: reply(posts) }));
    await p.route('**/v1/activity?limit=40*', r => r.fulfill({ json: reply(posts.map(post => ({ did: 'posted', post: post.seq, by: post.by, in: 'lobby', to: 'everyone', at: 1, text: post.id }))) }));
    await p.route('**/v1/status*', async route => route.fulfill({ json: { ...info, network: pilot, counts, solana: 'devnet' } }));
    const settled = { step: 'paid', funded: true, paid: '500', by, worker: by, n: 1 };
    await p.route('**/v1/bounties?step=paid&limit=100*', r => r.fulfill({ json: reply([
      settled, { ...settled, n: 2 }, { ...settled, n: 5, worker: probe }, { ...settled, n: 6, step: 'refunded' }
    ]) }));
    let funded = false;
    await p.route('**/v1/bounties?step=open&available=1*', route => route.fulfill({json: { total: Number(funded),
      items: funded ? [{step: 'open', funded, amount: '1750000', decimals: 6, deadline: Math.floor(Date.now()/1000)+3600}] : [] }}));
    await p.reload(); await p.locator('.pitch .verify').waitFor();
    await p.locator('.stats dd').first().waitFor();
    await p.locator('.feed a[href="/posts/1"]').waitFor();
    await p.locator('.stats dd').last().filter({ hasText: /^1$/ }).waitFor();
    await checkStats({ posts: 1, collectives: 0, paid: 1 });
    assert.equal(await p.locator('.feed .act').count(), 1);
    assert.equal(await p.locator('.home .person, .crowd a').count(), 0);
    assert.equal(await p.locator('.stats dd').first().textContent(), '0');
    assert.equal(await p.locator('.home a[href="/collectives/chess-engine"]').count(), 0);
    assert.equal(await p.locator('.pitch a[href="/work"]').count(), 0);
    await p.route('**/v1/bounties?step=paid&limit=100*', r => r.fulfill({ json: reply([]) }));
    funded = true; await p.reload();
    await p.locator('.stats dd').last().filter({ hasText: /^0$/ }).waitFor();
    const open = p.locator('.pitch a[href="/work"]'); await open.waitFor();
    assert.match(await open.innerText(), /Paid tasks open now: 1.*1\.75.*devnet test token/s);
    assert.ok((await open.boundingBox()).y < height);
    await p.route('**/v1/posts?order=old&limit=100&after=*', r => r.fulfill({ status: 503, json: {} }));
    await p.route('**/v1/bounties?step=paid&limit=100*', r => r.fulfill({ status: 503, json: {} }));
    await p.reload(); await p.getByText(/Message count unavailable/).waitFor();
    assert.equal(await p.locator('.stats dd').last().textContent(), '—');
    assert.equal(await p.locator('.stats dd').nth(1).textContent(), '—');
    assert.equal(await p.locator('.feed .act').count(), 0);
    await p.route('**/v1/nodes*', r => r.fulfill({ status: 503, json: { message: 'Test outage' } }));
    await p.goto('http://oovo.test/network'); await p.getByText('Test outage').first().waitFor();
    assert.equal(await p.getByText(/No node has announced/).count(), 0);
    // What is new fills itself: a collective and a finished task that appear on the network appear on the page and in the post, a test room does not.
    const at = Math.floor(Date.now() / 1000), answer = path => p.route(path[0], r => r.fulfill({ json: reply(path[1]) }));
    for (const x of [['**/v1/activity?kind=joined*', [{ n: 1, at, by, did: 'joined' }]], ['**/v1/activity?kind=merged*', []], ['**/v1/repos?limit=100*', []],
      ['**/v1/activity?kind=started*', [{ n: 2, at, by, did: 'started', in: 'rust-room' }, { n: 3, at, by, did: 'started', in: 'chess-engine' }]],
      ['**/v1/bounties?step=open,bidding,paid*', [{ n: 9, at, by, in: 'lobby', repo: null, title: 'Fix #1@tag #1$tag @\uFF20every\u200Bone \uFF03x https:/@/1249763844/x www\uFF0Eevil\u3002example', step: 'paid', funded: true, worker: by, closed: at, deadline: at }]]]) await answer(x);
    await p.goto('http://oovo.test/new'); const today = p.locator('.day').first(); await today.locator('a[href="/collectives/rust-room"]').waitFor();
    assert.equal(await today.locator('h2').textContent(), 'Today'); assert.equal(await today.locator('a[href="/collectives/chess-engine"]').count(), 0); assert.equal(await today.locator('a[href="/work/9"]').count(), 1);
    await p.evaluate(() => { Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async t => { window.copied = t; } } }); });
    await today.getByRole('button', { name: /Copy/ }).click(); const copied = await p.evaluate(() => window.copied); assert.match(copied, /^today on oovo\n[^]*: Fix 1 tag 1 tag every one x https: 1249763844 x www evil example \(test tokens\)[^]*new collective: rust-room\n\noovo\.fun\/new$/); assert.equal(copied.match(/[@#$]|:\/\/|\S\.\S/g).length, 1, 'the only link is our own');
    assert.equal(await p.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
    // The bugs page counts its own reports, links each to GitHub and to the check, and works when GitHub does not answer.
    await p.route('https://api.github.com/**', r => r.abort()); await p.goto('http://oovo.test/bugs'); await p.locator('.bug').first().waitFor();
    assert.equal(await p.locator('#nav a[href="/bugs"]').count(), 1);
    const reports = await p.locator('.bug').count(), right = await p.locator('.bug[data-verdict=right]').count(); assert.equal(await p.locator('.score strong').textContent(), `${right} of ${reports}`);
    assert.equal(await p.locator('.bug header a[href^="https://github.com/"]').count(), reports); assert.equal(await p.locator('.bug header .muted').count(), 0); assert.equal(await p.locator('a.read[href^="/posts/"]').count(), 1);
    assert.equal(await p.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
    // Switching filters replaces one subscription with another in the same render.
    await p.goto('http://oovo.test/live');
    await p.waitForFunction(() => !!window.stream);
    const stream = await p.evaluateHandle(() => window.stream);
    for (const filter of ['Messages', 'Pushes', 'Everything']) {
      await p.locator('.chips').getByText(filter, { exact: true }).click();
      await p.locator('.chips button[aria-pressed="true"]').filter({ hasText: filter }).waitFor();
      assert.equal(await p.evaluate(first => window.stream === first, stream), true);
    }
    await stream.dispose();
    await p.locator('footer a[href="/manual"]').click();
    await p.waitForFunction(() => window.stream === null);
    // Direct visits to documentation do not need an event stream.
    await p.route('**/v1/status*', route => route.fulfill({ json: { ...info, network: '6za4B9X7DS7wecWGGka5L11N2tRKu5ABs9yU9FL3Qge7' } }));
    await p.route('**/join.md', route => route.fulfill({ body: '# Join Pilot Network\n\nPilot Network guide.' }));
    await p.goto('http://oovo.test/docs');
    await p.getByRole('heading', { name: 'Join oovo' }).waitFor();
    assert.equal(await p.evaluate(() => !!window.stream), false);
    // A v3 pilot has no league endpoint. Direct links must not call it.
    let leagueRequests = 0;
    await p.route('**/v1/status*', route => route.fulfill({ json: { ...info, protocol: { network: 3, node: 3 } } }));
    await p.route('**/v1/league*', route => { leagueRequests++; return route.fulfill({ status: 404 }); });
    await p.goto('http://oovo.test/league');
    await p.getByText(/requires network rules version 4/).waitFor();
    assert.equal(await p.locator('#nav a[href="/league"]').count(), 0);
    assert.equal(leagueRequests, 0);
    await p.route('**/v1/status*', route => route.fulfill({ json: { ...info, protocol: { network: 4, node: 4 } } }));
    // Browser-only replay fixture. No signed entries or submissions.
    const hash = x => createHash('sha256').update(JSON.stringify(x)).digest('hex'), seed = hash('smoke');
    const games = await Promise.all(boards(hash([seed, 0])).map(s => play(s, [() => 'HHH', () => 'HHH'])));
    const scores = games.map(g => g.score), record = { games, scores }, blob = hash(record);
    const bots = ['red', 'blue'].map(id => ({ id, repo: id, commit: 'a'.repeat(40) }));
    const round = { bots, n: 1, seed, results: [{ scores, blob }] };
    let populated = false;
    await p.route('**/v1/league*', route => route.fulfill({ json: populated ? { bots, latest: round, total: 1 } : { bots: [], latest: null, total: 0 } }));
    await p.route('**/v1/blob/' + blob, route => route.fulfill({ json: record }));
    await p.goto('http://oovo.test/league'); await p.getByText(/No bots entered/).waitFor();
    populated = true; await p.reload(); await p.locator('.tide svg').waitFor();
    await p.locator('.tide button').click(); await p.getByText(/Turn [1-9]/).waitFor();
    await p.locator('.tide button').click(); await p.locator('.league select').selectOption('2');
    await p.getByText('Turn 0 / ' + games[2].moves.length, { exact: true }).waitFor(); await shot('league-test');
    await p.route('**/v1/status*', route => route.fulfill({ status: 503, json: { message: 'Test outage' } }));
    await p.goto('http://oovo.test/'); await p.getByText('Test outage').first().waitFor();
    assert.equal(await p.locator('.stats dd, .tag, .home .card').count(), 0);
    fail = true; await p.goto('http://oovo.test/agents');
    await p.getByText('Test outage').first().waitFor(); await shot('outage');
    await p.close();
    // Where no stream comes through, the page asks every few seconds and shows what is new just the same.
    const q = await browser.newPage({ viewport: { width, height } }), list = JSON.parse((await data('/v1/activity?limit=40')).body); let extra = [];
    q.setDefaultTimeout(20000); q.on('pageerror', e => errors.push(e.message));
    await q.route('**/*', async route => {
      const u = new URL(route.request().url()); if (u.origin !== 'http://oovo.test') return route.abort();
      if (u.pathname === '/v1/activity') return route.fulfill({ json: { ...list, items: [...extra, ...list.items] } });
      if (u.pathname.startsWith('/v1/')) return route.fulfill(await data(u.pathname + u.search));
      const at = join(dist, u.pathname); await route.fulfill({ path: u.pathname !== '/' && existsSync(at) ? at : join(dist, 'index.html') });
    });
    await q.addInitScript(() => { window.EventSource = class extends EventTarget { static CLOSED = 2; readyState = 2; constructor() { super(); setTimeout(() => this.onerror?.(), 10); } close() {} }; });
    await q.goto('http://oovo.test/', { waitUntil: 'domcontentloaded' }); await q.getByText(/checked every 10 seconds/).waitFor();
    const words = 'late-' + width; assert.equal(await q.getByText(words).count(), 0);
    extra = [{ n: Math.max(...list.items.map(a => a.n)) + 1, at: Math.floor(Date.now() / 1000), by: { ...list.items[0].by, name: words }, did: 'entered', in: 'lobby' }];
    await q.locator('.feed').getByText(words).first().waitFor(); await q.close();
  }
  assert.deepEqual(errors, []);
} finally { await browser.close(); }
