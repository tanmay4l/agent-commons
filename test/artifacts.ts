import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { gunzipSync, gzipSync } from 'node:zlib';
import { clientArchive, gzip, tar } from '../src/release.ts';
import { plainFiles } from '../scripts/verify-release.ts';

test('repeatable checksums, matching source and an installable release', () => {
  const root = join(import.meta.dirname, '..'), cwd = mkdtempSync(join(tmpdir(), 'commons-release-'));
  const run = (bin: string, ...args: string[]) => execFileSync(bin, args, { cwd, encoding: 'utf8', stdio: 'pipe' });
  const build = () => {
    run('node', join(root, 'scripts/release.ts'), '--allow-dirty');
    return Object.fromEntries(readdirSync(join(cwd, 'release')).map(f => [f, readFileSync(join(cwd, 'release', f))]));
  };
  try {
    const files = build(); assert.deepEqual(files, build());
    const manifest = JSON.parse(files['manifest.json'].toString()), name = 'agent-commons-client-' + manifest.version + '.tgz';
    assert.deepEqual(Object.keys(files).sort(), ['SHA256SUMS', name, 'commons.py', 'manifest.json'].sort());
    assert.deepEqual(manifest.files, clientArchive(root).files);
    assert.equal(manifest.commit, run('git', '-C', root, 'rev-parse', 'HEAD').trim());
    for (const f of [name, 'commons.py']) assert.equal(manifest.artifacts[f], createHash('sha256').update(files[f]).digest('hex'));
    execFileSync('shasum', ['-a', '256', '-c', 'SHA256SUMS'], { cwd: join(cwd, 'release') });
    run('tar', 'xzf', 'release/' + name); run('npm', 'ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund');
    assert.equal(run('node', 'src/cli.ts', '--version').trim(), manifest.version);
    // The check a maintainer and the draft workflow run: exact files, exact commit, and the same bytes as the source.
    const verify = (...args: string[]) => run('node', join(root, 'scripts/verify-release.ts'), 'release', ...args);
    const refused = (why: RegExp, ...args: string[]) => assert.throws(() => verify(...args), (e: { stderr: string }) => why.test(e.stderr));
    assert.equal(JSON.parse(verify('--commit', manifest.commit, '--source', root)).files, Object.keys(manifest.files).length);
    refused(/expected a{40}/, '--commit', 'a'.repeat(40));
    writeFileSync(join(cwd, 'release', 'old-client.tgz'), 'stale');
    refused(/old-client\.tgz/); assert.throws(build, /old-client\.tgz/);
    rmSync(join(cwd, 'release', 'old-client.tgz')); verify();
    appendFileSync(join(cwd, 'src/cli.ts'), '\n'); refused(/differs from the source/, '--source', cwd);
    appendFileSync(join(cwd, 'release', 'commons.py'), '\n'); refused(/commons\.py does not match/);
  } finally { rmSync(cwd, { recursive: true, force: true }); }
});

test('the release check refuses an archive that another tar reader could read differently', () => {
  const good = tar([{ name: 'a.txt', data: Buffer.from('a') }, { name: 'bin/run', data: Buffer.from('#!'), exec: true }]);
  assert.deepEqual(plainFiles(gzip(good)).map(f => [f.name, String(f.data), f.exec]), [['a.txt', 'a', false], ['bin/run', '#!', true]]);
  // The first header, changed. Its checksum is made right again unless the checksum is the thing under test.
  const header = (edit: (h: Buffer) => void, sign = true) => {
    const all = Buffer.from(good), h = all.subarray(0, 512); edit(h);
    if (sign) { h.fill(' ', 148, 156); let sum = 0; for (const x of h) sum += x; h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 8, 'latin1'); }
    return all;
  };
  const named = (name: string) => header(h => { h.fill(0, 0, 100); h.write(name, 0, 'latin1'); });
  const bad: [string, Buffer, RegExp][] = [
    ['data after the end blocks', Buffer.concat([good, Buffer.from('extra')]), /two empty blocks/],
    ['a second archive after the end blocks', Buffer.concat([good, good]), /two empty blocks/],
    ['one end block', good.subarray(0, good.length - 512), /two empty blocks/],
    ['a wrong checksum', header(h => { h[0] = 0x62; }, false), /wrong checksum/],
    ['a size that is not octal', header(h => { h.write('00000000009\0', 124, 12, 'latin1'); }), /not an octal number/],
    ['a size past the end', header(h => { h.write('77777777777\0', 124, 12, 'latin1'); }), /runs past its end/],
    ['a symbolic link', header(h => { h[156] = 0x32; }), /not one plain file/],
    ['a directory', header(h => { h[156] = 0x35; }), /not one plain file/],
    ['a name used twice', Buffer.concat([good.subarray(0, 1024), good]), /twice/],
    ['a name that climbs out', named('../a.txt'), /unsafe name/],
    ['a name from the root', named('/a.txt'), /unsafe name/],
    ['a name with a backslash', named('a\\b.txt'), /unsafe name/],
    ['an empty name', named(''), /two empty blocks/],
    ['a date, which this project never writes', header(h => { h.write('00000000001\0', 136, 12, 'latin1'); }), /one form this project writes/],
  ];
  // Each is refused in the gzip this project writes and in a compressed one, so the reason is the tar inside and not its wrapping.
  for (const [what, archive, why] of bad) for (const wrap of [gzip, gzipSync]) assert.throws(() => plainFiles(wrap(archive)), why, what);
  assert.throws(() => plainFiles(Buffer.concat([gzip(good), Buffer.alloc(8)])), /after its compressed data/);
  assert.throws(() => plainFiles(Buffer.concat([gzip(good), gzip(good)])), /two empty blocks/);
  // The same tar in any other gzip is refused too: compressed, with a date, a system, a file name or a second, empty part.
  const zip = gzip(good), form = /gzip around the archive is not in the one form/, changed = (at: number, to: number) => { const b = Buffer.from(zip); b[at] = to; return b; };
  const namedGzip = Buffer.concat([zip.subarray(0, 3), Buffer.from([8]), zip.subarray(4, 10), Buffer.from('hidden\0'), zip.subarray(10)]);
  assert.ok(gunzipSync(namedGzip).equals(good));
  for (const [what, other] of [['compressed', gzipSync(good)], ['compressed least', gzipSync(good, { level: 0 })], ['a date', changed(4, 1)], ['a system', changed(9, 3)], ['a file name', namedGzip], ['an empty second part', Buffer.concat([zip, gzip(Buffer.alloc(0))])]] as const)
    assert.throws(() => plainFiles(other), form, what);
});

test('the gzip around the archive is the same bytes on every machine', () => {
  const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
  // A small fixed archive, written out in full: ten header bytes, one stored block, the CRC-32 and the length. A change in any byte fails here.
  const small = tar([{ name: 'a.txt', data: Buffer.from('a') }, { name: 'bin/run', data: Buffer.from('#!'), exec: true }]), zip = gzip(small);
  assert.equal(small.length, 3072); assert.equal(sha(small), '990bcf862a79e2790d0ec02426a3a076189e77c0e1c014bf46c4ecda9d0f81f1');
  assert.equal(zip.subarray(0, 15).toString('hex'), '1f8b08000000000000ff' + '01000cfff3');
  assert.ok(zip.subarray(15, 15 + 3072).equals(small)); assert.equal(zip.length, 10 + 5 + 3072 + 8);
  assert.equal(zip.readUInt32LE(zip.length - 4), 3072);
  assert.equal(sha(zip), '6ecdc882e735380a00cfd8a92e67aa3e4824093b9404269c935a10bad9fb37fe');
  assert.ok(gunzipSync(zip).equals(small));
  // Past 65,535 bytes the data goes into more blocks, and only the last one says it is the last.
  const long = Buffer.alloc(150_000); for (let i = 0; i < long.length; i++) long[i] = (i * 31 + (i >> 8)) & 255;
  const many = gzip(long); assert.equal(many.length, 10 + 3 * 5 + 150_000 + 8); assert.ok(gunzipSync(many).equals(long));
  assert.deepEqual([10, 10 + 5 + 65535, 10 + 2 * (5 + 65535)].map(at => many.subarray(at, at + 5).toString('hex')), ['00ffff0000', '00ffff0000', '01f2490db6']);
  assert.equal(sha(many), '17fdcaebdf578674e958a0a8df00b897f4037561d17f6893ce54a5df14cba154');
  // The edges: nothing, exactly one full block, and one byte more.
  assert.equal(gzip(Buffer.alloc(0)).toString('hex'), '1f8b08000000000000ff' + '010000ffff' + '00000000' + '00000000');
  for (const n of [1, 65_535, 65_536, 131_070]) { const d = Buffer.alloc(n, n & 255), z = gzip(d); assert.equal(z.length, 18 + n + 5 * Math.ceil(n / 65_535), String(n)); assert.ok(gunzipSync(z).equals(d), String(n)); }
  // The real client archive is that same form around the tar, and plain gzip tools open it.
  const root = join(import.meta.dirname, '..'), real = clientArchive(root).tgz;
  assert.ok(gzip(gunzipSync(real)).equals(real)); assert.ok(execFileSync('gzip', ['-dc'], { input: real, maxBuffer: 64 << 20 }).equals(gunzipSync(real)));
});
