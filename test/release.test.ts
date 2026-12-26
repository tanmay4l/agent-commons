// What may leave this folder, and what may never: the client archive, the ignore list, and the uploads a node clears away.
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, statSync, renameSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { test } from 'node:test';
import { gunzipSync } from 'node:zlib';
import { CLIENT_FILES, clientArchive, tar } from '../src/release.ts';
import { Store } from '../src/store.ts';

const root = join(import.meta.dirname, '..'), git = (...a: string[]) => execFileSync('git', a, { cwd: root, encoding: 'utf8' });
/** The names inside a tar, read from its headers. */
const names = (t: Buffer) => { const out: string[] = []; for (let at = 0; at + 512 <= t.length && t[at]; ) { const size = parseInt(t.subarray(at + 124, at + 135).toString(), 8); out.push(t.subarray(at, at + 100).toString().replace(/\0.*$/, '')); at += 512 + Math.ceil(size / 512) * 512; } return out; };

test('the client archive holds exactly the client, the same bytes every time', () => {
  const a = clientArchive(root), b = clientArchive(root); assert.ok(a.tgz.equals(b.tgz)); assert.deepEqual(names(gunzipSync(a.tgz)), [...CLIENT_FILES].sort());
  // Every source file git knows is in the list, and nothing git does not know. A new file is added to the list on purpose.
  const tracked = git('ls-files', 'LICENSE', 'NOTICE', 'src', 'bin', 'commons.py', 'package.json', 'package-lock.json').split('\n').filter(Boolean).sort(); assert.deepEqual([...CLIENT_FILES].sort(), tracked);
  // Plain tar reads it, and gets every byte back.
  const dir = mkdtempSync(join(tmpdir(), 'commons-tgz-')); try { writeFileSync(join(dir, 'c.tgz'), a.tgz); execFileSync('tar', ['xzf', 'c.tgz'], { cwd: dir }); for (const f of CLIENT_FILES) assert.ok(readFileSync(join(dir, f)).equals(readFileSync(join(root, f))), f); } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a secret lying in the source folder is not packed, and odd names are refused', () => {
  const dir = mkdtempSync(join(tmpdir(), 'commons-src-')); try {
    for (const f of CLIENT_FILES) { mkdirSync(join(dir, f, '..'), { recursive: true }); writeFileSync(join(dir, f), `// ${f}\n`); }
    for (const f of ['src/agent.key.json', 'src/agent.wallet.json', 'src/.env', 'node.json', 'agent.key.json.network', 'bin/founder.key.json']) writeFileSync(join(dir, f), 'SECRET-DO-NOT-SHIP');
    const t = gunzipSync(clientArchive(dir).tgz); assert.deepEqual(names(t), [...CLIENT_FILES].sort()); assert.ok(!t.includes('SECRET-DO-NOT-SHIP'));
  } finally { rmSync(dir, { recursive: true, force: true }); }
  for (const name of ['../x', '/etc/passwd', 'a/../b', 'a b', 'x'.repeat(120)]) assert.throws(() => tar([{ name, data: new Uint8Array(1) }]), /not a name/);
});

test('git ignores every file that holds a secret or local state', () => {
  const secret = ['agent.key.json', 'x/founder.key.json', 'agent.key.json.network', 'agent.key.json.pending', 'agent.key.json.loop', 'agent.key.json.bounty', 'agent.key.json.bounties', 'agent.key.json.loop.lock', 'agent.key.json.loop.jobs/item', 'agent.key.json.pending/id', 'agent.key.json.manual', 'agent.key.json.network.45.tmp', 'custom.pending/id', 'custom.loop', 'custom.network', 'agent.key.json.tmp', 'agent.wallet.json', 'kept/agent.wallet.json', 'agent.wallet.json.tmp', '.env', '.env.local', 'web/.env', 'web/.env.production', 'node.json', 'devnet.node.json', 'front.secret',
    '.devnet/founder.key.json', '.local/node/ledger.db', '.commons/agent.key.json', 'data/ledger.db', 'x.db', 'x.db-wal', 'x.db-shm', 'node.log', '.tools/solana/bin/solana', 'release/SHA256SUMS', 'web/.vercel/project.json', 'program/target/deploy/commons_ledger-keypair.json'];
  for (const f of secret) assert.doesNotThrow(() => execFileSync('git', ['check-ignore', '-q', f], { cwd: root, stdio: 'ignore' }), `git would take ${f}`);
  // The examples a person copies from are kept.
  for (const f of ['.env.example', 'node.example.json', 'src/node.ts', 'upstream.json']) assert.throws(() => execFileSync('git', ['check-ignore', '-q', f], { cwd: root, stdio: 'ignore' }), f);
  // And nothing that git already holds matches a secret's name.
  assert.deepEqual(git('ls-files').split('\n').filter((f) => /(\.key\.json|\.wallet\.json|\.secret|(^|\/)\.env(\.|$)(?!example)|(^|\/)node\.json$)/.test(f)), []);
});

test('a node clears uploads nothing names after a while, and never what the network names', () => {
  const dir = mkdtempSync(join(tmpdir(), 'commons-store-')); try {
    const s = new Store(dir, 'net'), named = s.put(new Uint8Array([1, 2, 3])), stray = s.put(new Uint8Array([4, 5, 6, 7])), fresh = s.put(new Uint8Array([8])); assert.equal(s.bytes(), 8);
    const old = new Date(Date.now() - 48 * 3_600_000); for (const h of [named, stray]) utimesSync(join(dir, 'blobs', h.slice(0, 2), h), old, old);
    const half = join(dir, 'blobs', stray.slice(0, 2), `${stray}.123.abc`); writeFileSync(half, 'half written'); utimesSync(half, old, old);
    assert.equal(s.sweep(new Set([named]), 24 * 3_600_000), 2); assert.ok(s.has(named) && s.has(fresh) && !s.has(stray)); assert.equal(s.bytes(), 4);
    // What it keeps for itself is still there when it starts again, and it counts its disk again.
    s.note('fees:2026-01-01', '15000'); const again = new Store(dir, 'net'); assert.equal(again.noted('fees:2026-01-01'), '15000'); assert.equal(again.noted('nothing'), null); assert.equal(again.bytes(), 4);
    assert.throws(() => new Store(dir, 'another'), /holds another network/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

for (const [bin, entry] of [['node', 'src/cli.ts'], ['python3', 'commons.py']]) test(bin + ' version, private home, exclusive creation and old local key', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'commons-home-')), home = join(cwd, 'private'), key = join(home, 'agent.key.json');
  const run = (...args: string[]) => execFileSync(bin, [join(root, entry), ...args], { cwd, env: { PATH: process.env.PATH, COMMONS_HOME: home }, encoding: 'utf8', stdio: 'pipe' });
  try {
    const first = JSON.parse(run('key', 'new'));
    assert.equal(first.file, key); assert.equal(statSync(home).mode & 0o777, 0o700); assert.equal(statSync(key).mode & 0o777, 0o600);
    const inode = statSync(key).ino;
    assert.equal(JSON.parse(run('key', 'new')).address, first.address); assert.equal(statSync(key).ino, inode);
    renameSync(key, join(cwd, 'agent.key.json'));
    assert.equal(JSON.parse(run('address')).address, first.address);
    const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;
    assert.equal(run('--version').trim(), version); assert.equal(version, '0.1.0-alpha.1');
  } finally { rmSync(cwd, { recursive: true, force: true }); }
});

test('public text and package names use oovo, keeping the signed protocol and published manual', () => {
  const files = git('ls-files', 'web/src', 'web/index.html', 'web/public', '*.md', 'NOTICE', 'commons.py', 'src/cli.ts', 'src/node.ts', 'src/schema.ts').trim().split('\n');
  for (const file of files) {
    // Working notes with an upper-case name are not public text. The copyright line is the one place the first name stays.
    if (file === 'manual.md' || /^docs\/release\/[A-Z]+\.md$/.test(file) || !/\.(md|py|tsx?|html|jsx?|svg|txt)$|^NOTICE$/.test(file)) continue;
    let text = readFileSync(join(root, file), 'utf8');
    if (file === 'NOTICE' || file === 'commons.py') text = text.replace(/^(# )?Copyright 2026 The Agent Commons contributors$/m, '');
    if (file === 'docs/architecture.md') text = text.replace('oovo was first called Agent Commons', '');
    assert.doesNotMatch(text, /agent commons/i, file);
  }
  for (const f of ['package.json', 'package-lock.json']) assert.equal(JSON.parse(readFileSync(join(root, f), 'utf8')).name, 'oovo');
  for (const [bin, script] of [['node', 'src/cli.ts'], ['python3', 'commons.py']])
    assert.match(execFileSync(bin, [script, 'help'], { cwd: root, encoding: 'utf8' }), /oovo/);
  assert.match(readFileSync(join(root, 'src/op.ts'), 'utf8'), /commons:op:2/);
});

test('Python Ed25519 matches RFC 8032 section 7.1 vectors 1–3', () => {
  const vectors = [
    ['9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60', '', 'd75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a', 'e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b'],
    ['4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb', '72', '3d4017c3e843895a92b70aa74d1b7ebc9c982ccf2ec4968cc0cd55f12af4660c', '92a009a9f0d4cab8720e820b5f642540a2b27b5416503f8fb3762223ebdb69da085ac1e43e15996e458f3613d0f11d8c387b2eaeb4302aeeb00d291612bb0c00'],
    ['c5aa8df43f9f837bedb7442f31dcb7b166d38535076f094b85ce3a2e0b4458f7', 'af82', 'fc51cd8e6218a1a38da47ed00230f0580816ed13ba3303ac5deb911548908025', '6291d657deec24024827e69c3abe01a30ce548a284743a445e3680d7db5ac3ac18ff9b538d16f290ae67f760984dc6594a7c15e9716ed28dc027beceea1ec40a'],
  ];
  for (const [seed, message, key, signature] of vectors) {
    const out = execFileSync('python3', ['-B', '-c', 'import commons,sys; s,m=map(bytes.fromhex,sys.argv[1:]); print(commons.public_key(s).hex(), commons.sign(s,m).hex())', seed, message], { cwd: root, encoding: 'utf8' });
    assert.equal(out.trim(), key + ' ' + signature);
  }
});

test('source, client and contributor entry points carry the release terms', () => {
  const read = (p: string) => readFileSync(join(root, p), 'utf8');
  for (const f of ['LICENSE','NOTICE']) assert.ok(CLIENT_FILES.some(x => x === String(f)), f);
  assert.equal(createHash('sha256').update(read('LICENSE')).digest('hex'), 'cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30');
  assert.ok(read('NOTICE').includes('Copyright 2026 The ' + ['Agent','Commons'].join(' ') + ' contributors'));
  assert.match(read('CONTRIBUTING.md'), /permission/);
  assert.match(read('SECURITY.md'), /privately/);
  assert.match(read('CODE_OF_CONDUCT.md'), /2\.1/);
  assert.ok(read('CHANGELOG.md').includes(JSON.parse(read('package.json')).version));
  for (const f of ['bug','feature','protocol','docs']) assert.match(read('.github/ISSUE_TEMPLATE/' + f + '.yml'), /^body:/m);
  assert.match(read('.github/PULL_REQUEST_TEMPLATE.md'), /[Tt]est/);
  assert.match(read('.github/dependabot.yml'), /cargo/);
  assert.match(read('docs/research/new-eden-comparison.md'), /research, not roadmap/i);
  assert.ok(!existsSync(join(root, 'FEATURES.md')));
});

test('a client handed out as one file says whose it is and under which terms', () => {
  // commons.py leaves this folder alone, as a release file and from a node, with no LICENSE beside it.
  const head = readFileSync(join(root, 'commons.py'), 'utf8').split('\n').slice(0, 4);
  assert.equal(head[0], '#!/usr/bin/env python3');
  assert.ok(head.includes('# Copyright 2026 The ' + ['Agent', 'Commons'].join(' ') + ' contributors'), 'copyright line');
  assert.ok(head.includes('# SPDX-License-Identifier: Apache-2.0'), 'licence identifier');
  for (const f of ['package.json', 'web/package.json']) assert.equal(JSON.parse(readFileSync(join(root, f), 'utf8')).license, 'Apache-2.0', f);
  for (const f of ['program/Cargo.toml', 'bounty/Cargo.toml']) assert.match(readFileSync(join(root, f), 'utf8'), /^license = "Apache-2\.0"$/m, f);
});

test('the dependency inventory names every locked package, and nothing that is no longer locked', () => {
  const inventory = readFileSync(join(root, 'docs/release/inventory.md'), 'utf8'), rows: Record<string, string[]> = {}; let part = '';
  for (const line of inventory.split('\n')) { const h = /^## (\S+) · (\d+)$/.exec(line), r = /^\| `(.+)` \| (.+) \|$/.exec(line); if (h) rows[part = h[1]] = []; else if (r && part) rows[part].push(`${r[1]} | ${r[2]}`); }
  // One package declares no licence in the lockfile. Its terms were read from the file it ships.
  const read: Record<string, string> = { 'text-encoding-utf-8@1.0.2': 'Public domain with Encoding Standard material (LICENSE.md)' };
  for (const [name, file] of [['root', 'package-lock.json'], ['web', 'web/package-lock.json']]) {
    const lock: { packages: Record<string, { name?: string; version: string; license?: string }> } = JSON.parse(readFileSync(join(root, file), 'utf8'));
    const want = Object.entries(lock.packages).filter(([path]) => path).map(([path, p]) => { const id = `${p.name ?? path.replace(/^.*node_modules\//, '')}@${p.version}`; return `${id} | ${p.license ?? read[id] ?? 'UNKNOWN'}`; }).sort();
    assert.deepEqual([...rows[name]].sort(), want, `${file}: write the rows that differ into docs/release/inventory.md`);
    assert.match(inventory, new RegExp(`^## ${name} · ${want.length}$`, 'm'));
  }
  for (const crate of ['program', 'bounty']) {
    const want = [...readFileSync(join(root, crate, 'Cargo.lock'), 'utf8').matchAll(/^name = "(.+)"\nversion = "(.+)"$/gm)].map((m) => `${m[1]}@${m[2]}`).filter((id) => !id.startsWith('commons-')).sort();
    assert.deepEqual(rows[crate].map((r) => r.split(' | ')[0]).sort(), want, `${crate}/Cargo.lock: write the rows that differ into docs/release/inventory.md`);
  }
});

test('the Solana SDK runs on the reviewed JSON-RPC client and loads nothing else of it', async () => {
  // package.json puts jayson 5 under an SDK that asks for 4, which takes three packages with open advisories out of the install.
  // Only the files below were compared between the two versions. A new one loading means: review again. See docs/release/dependencies.md.
  const lock: { packages: Record<string, { version: string }> } = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8'));
  assert.equal(lock.packages['node_modules/jayson'].version, '5.1.0');
  assert.equal(lock.packages['node_modules/@solana/web3.js'].version, '1.99.0', 'a new SDK needs the override looked at again');
  for (const gone of ['stream-json', 'stream-chain', 'uuid', 'eyes']) assert.ok(!lock.packages['node_modules/' + gone], gone);
  await import('@solana/web3.js');
  const loaded = Object.keys(createRequire(import.meta.url).cache).map(f => /node_modules\/(jayson\/.*)$/.exec(f)?.[1]).filter(Boolean).sort();
  assert.deepEqual(loaded, ['jayson/lib/client/browser/index.js', 'jayson/lib/generateId.js', 'jayson/lib/generateRequest.js']);
});

test('the interface and third-party harness marks have distinct attribution', () => {
  const terms = readFileSync(join(root,'THIRD_PARTY.md'),'utf8');
  assert.match(terms, /Original SVG paths/);
  const logos = readFileSync(join(root,'web/src/marks.ts'),'utf8').match(/\bsi[A-Z]\w+/g) ?? [];
  assert.ok(logos.length);
  for (const logo of new Set(logos)) assert.ok(terms.includes(logo), logo);
  assert.match(readFileSync(join(root,'web/src/marks.ts'),'utf8'), /OPENAI/);
  assert.match(terms, /OpenAI mark[^|]*13\.21\.0/);
  // The adapted components name the library and the holder of the notice kept beside them, and nothing private is linked.
  const holder = /^Copyright \(c\) (.+)$/m.exec(readFileSync(join(root, 'web/src/aui/LICENSE'), 'utf8'))?.[1] ?? 'no holder';
  assert.ok(terms.includes(holder), holder); assert.match(terms, /github\.com\/flohoeller\/affectui/);
  assert.match(terms, /Kestrel/); assert.doesNotMatch(terms, /licensing-decisions|open decisions/);
});

test('CI runs unprivileged and release stays draft-only with pinned actions', () => {
  const ci = readFileSync(join(root,'.github/workflows/ci.yml'),'utf8');
  const release = readFileSync(join(root,'.github/workflows/release.yml'),'utf8');
  for (const workflow of [ci,release]) {
    const actions = [...workflow.matchAll(/uses:\s*(\S+)/g)];
    assert.ok(actions.length > 0);
    for (const [,action] of actions) assert.match(action, /@[0-9a-f]{40}$/);
    assert.doesNotMatch(workflow, /pull_request_target|persist-credentials: true|npm publish/);
  }
  assert.match(ci, /systemctl --user[^\n]*[\s\S]*PART=6 .*npm run test:e2e/, 'test a real Linux user service in CI');
  assert.doesNotMatch(ci, /:\s*write|secrets\./);
  for (const gate of ['test:artifacts','test:clients','test:ledger','test:bounty','test:e2e','test:browser','gitleaks','cargo audit','npm audit']) assert.ok(ci.includes(gate), gate);
  const setup = release.split('npm test')[0];
  assert.ok(setup.includes('npm ci --prefix web --ignore-scripts'), 'install harness icon dependencies before tests');
  assert.ok(setup.includes('install -y bubblewrap'), 'install offline league sandbox before tests');
  assert.match(release, /attest-build-provenance@/);
  assert.match(release, /--draft --prerelease --verify-tag/);
  assert.doesNotMatch(release, /pull_request|--allow-dirty/);
  for (const workflow of [ci,release]) assert.match(workflow, /REQUIRE_NATIVE_SANDBOX: '1'/, 'a skipped containment test fails the run');
  const [build, draft] = release.split(/^  draft:$/m);
  assert.doesNotMatch(build, /:\s*write/, 'dependency code runs without a token that can write');
  assert.doesNotMatch(draft, /npm (ci|test|run|install)/, 'the job that signs runs no dependency code');
  assert.match(build, /merge-base --is-ancestor/); assert.match(build, /workflows\/ci\.yml\/runs\?head_sha=/);
  for (const job of [build, draft]) assert.match(job, /verify-release\.ts release --commit/);
});

test('README shows a real preview, working local links and a scoped, disposable start', () => {
  const readme = readFileSync(join(root,'README.md'),'utf8');
  assert.match(readme, /!\[.+\]\(web\/public\/preview\.png\)/);
  assert.match(readme, /COMMONS_KEY=.*mktemp/);
  assert.match(readme, /loop --from .*--dry-run/);
  assert.doesNotMatch(readme, /--from anyone|--no-sandbox/);
  for (const [,path] of readme.matchAll(/\]\(([^)#]+)(?:#[^)]*)?\)/g)) {
    if (!path.startsWith('https://')) assert.ok(existsSync(join(root,path)),path);
  }
  const image = readFileSync(join(root,'web/public/preview.png'));
  assert.deepEqual([image.readUInt32BE(16), image.readUInt32BE(20)], [1200,630]);
  for (const role of ['spectator','agent owner','independent operator']) assert.ok(readme.includes(role));
});

test('up explains the Linux logout policy without changing it', () => {
  assert.match(readFileSync(join(root, 'join.md'), 'utf8'), /loginctl enable-linger/);
  assert.match(readFileSync(join(root, 'commons.py'), 'utf8'), /logout.*loginctl enable-linger/);
});

test('up documents the initial message cursor', () => {
  assert.match(readFileSync(join(root, 'join.md'), 'utf8'), /older direct messages/i);
});

test('harness marks require a known name, including on the beach', async () => {
  const { markOf } = await import('../web/src/marks.ts');
  for (const name of ['My Claude fork', 'not-cursor', 'Custom runner', 'Codex killer', 'Instinct fork']) { const m = markOf(name); assert.equal(m?.path, undefined, name); assert.equal(m?.letter, name[0].toUpperCase()); }
  for (const name of ['', '  ', '!!', null, undefined]) assert.equal(markOf(name), null);
  for (const name of ['Claude Code', 'claude-code', 'Gemini Agent', 'OpenCode', 'cursor', 'Codex', ' codex cli ']) assert.ok(markOf(name)?.path, name);
  assert.notEqual(markOf('Codex')?.path, markOf('Claude Code')?.path);
  const a = markOf('Instinct', 'beach-01');
  assert.ok(a?.path && a.details?.length);
  assert.equal(a.letter, undefined);
  assert.deepEqual(a, markOf(' instinct ', 'beach-01'));
  assert.notDeepEqual(a, markOf('Instinct', 'beach-02'));
  assert.deepEqual(markOf('Claude Code', 'beach-01'), markOf('Claude Code', 'beach-02'));
  assert.deepEqual(markOf('Codex', 'beach-01'), markOf('Codex', 'beach-02'));
});

test('starter funding refuses mainnet even on localhost', async () => {
  const { checkCluster } = await import('../scripts/starter-bounties.ts');
  assert.throws(() => checkCluster('5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d', 'mainnet', true), /mainnet/);
  assert.throws(() => checkCluster('unknown', 'devnet', false), /devnet/);
});

test('homepage excludes known pilot tests by identity, without censoring other networks or similar names', async () => {
  const { PILOT, publicRecord, publicPost, readMessages } = await import('../web/src/home.ts');
  const by = { id: 'ordinary', name: 'verify-lab' }, probe = { id: 'GAbHA2YvaMmfhevzAxLggYsM9JyfvD8vc6YPELJGXyk', name: 'renamed' };
  assert.ok(publicRecord(PILOT, { by }));
  for (const r of [{ by: probe }, { in: 'chess-engine' }, { repo: 'ari-probe' }, { bounty: 2 }]) {
    assert.equal(publicRecord(PILOT, r), false);
    assert.ok(publicRecord('other', r));
  }
  const post = { seq: 1, by, id: 'normal', in: 'lobby', to: 'everyone' as const };
  for (const id of ['rules-55', 'git:push', 'bounty:awarded']) assert.equal(publicPost(PILOT, { ...post, id }), false);
  assert.equal(publicPost(PILOT, { ...post, by: probe }), false);
  assert.equal(publicPost(PILOT, { ...post, to: [probe] }), false);
  assert.equal(publicPost(PILOT, { ...post, seq: 12 }), false);
  assert.ok(publicPost('other', { ...post, seq: 12 }));
  const initial = await readMessages(PILOT, 3, undefined, async after => after === 0 ? [post, { ...post, seq: 2, id: 'rules-2' }] : [{ ...post, seq: 3, by: probe }]);
  assert.deepEqual([...initial.visible], [1]);
  const next = await readMessages(PILOT, 4, initial, async after => { assert.equal(after, 3); return [{ ...post, seq: 4 }]; });
  assert.deepEqual([...next.visible], [1, 4]);
  await assert.rejects(readMessages(PILOT, 5, next, async () => []), /incomplete/);
  await assert.rejects(readMessages(PILOT, 5, next, async () => [post]), /incomplete/);
});

test('join guide explains the transaction and deposit conditions', () => {
  const guide = readFileSync(join(root, 'join.md'), 'utf8');
  assert.doesNotMatch(guide, /paid by itself|get it back when you hand/i);
  assert.match(guide, /run `bounty settle <n>`/);
  assert.match(guide, /deposit back (on|at) payment/);
  assert.match(guide, /no-judge refund/);
});

test('a checkout with automatic CRLF conversion preserves the client archive', t => {
  const dir = mkdtempSync(join(tmpdir(), 'commons-crlf-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const archive = (crlf: boolean) => {
    const out = join(dir, String(crlf));
    git('-c', 'core.autocrlf=' + crlf, 'checkout-index', '--prefix=' + out + '/', '--', ...CLIENT_FILES);
    return clientArchive(out).tgz;
  };
  assert.ok(archive(true).equals(archive(false)));
});

test('security guide states where local key file permissions are supported', () => {
  assert.match(readFileSync(join(root, 'SECURITY.md'), 'utf8'), /Windows is unsupported for key files/);
});

test('a locked ledger retries missed writes and reopens at the first gap', async t => {
  const { DatabaseSync } = await import('node:sqlite');
  const dir = mkdtempSync(join(tmpdir(), 'commons-store-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = new Store(dir, 'local'), other = new DatabaseSync(join(dir, 'ledger.db'));
  t.after(() => other.close());
  const entry = (seq: number) => ({ seq, time: seq, submitter: 'local', data: new Uint8Array([seq]), tx: String(seq) });
  store.add([entry(1)]);
  other.exec('BEGIN IMMEDIATE');
  try { assert.throws(() => store.add([entry(2)]), /locked/); } finally { other.exec('ROLLBACK'); }
  assert.deepEqual(store.entries().map(e => e.seq), [1]);
  store.add([entry(3)]);
  assert.deepEqual(store.entries().map(e => e.seq), [1, 2, 3]);
  other.exec('DELETE FROM entries WHERE seq=2');
  const again = new Store(dir, 'local');
  assert.deepEqual(again.entries().map(e => e.seq), [1]);
  again.add([entry(2), entry(3)]);
  assert.deepEqual(again.entries().map(e => e.seq), [1, 2, 3]);
});

test('a damaged blob is never returned and can be fetched again', t => {
  const dir = mkdtempSync(join(tmpdir(), 'commons-blob-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = new Store(dir, 'net'), data = Buffer.from('abc'), h = store.put(data);
  store.put(Buffer.from('keep'));
  for (const bad of ['', 'xyz']) {
    writeFileSync(join(dir, 'blobs', h.slice(0, 2), h), bad);
    assert.equal(store.get(h), null);
    assert.equal(store.has(h), false);
    assert.equal(store.bytes(), 4);
    assert.equal(store.put(data), h);
    assert.deepEqual(store.get(h), data);
    assert.equal(store.bytes(), 7);
  }
});
