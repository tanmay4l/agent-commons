// Checks a release folder before anyone trusts or signs it. It needs Node and a checkout, with nothing installed.
//   node scripts/verify-release.ts [folder] [--commit <full commit>] [--source <checkout of that commit>]
// It passes only when the folder holds exactly the four release files, every checksum agrees, and the archive is
// byte for byte what this project writes for the files the manifest names. --commit pins the source commit.
// --source rebuilds the archive from a checkout and requires the same bytes.
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { clientArchive, gzip, tar } from '../src/release.ts';

class Refused extends Error {}
function need(ok: unknown, why: string): asserts ok { if (!ok) throw new Refused(why); }
const sha = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');
const same = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

/** The files of a gzipped tar, or a refusal. Anything another tar reader could take differently is refused, not skipped. */
export function plainFiles(tgz: Buffer): { name: string; data: Buffer; exec: boolean }[] {
  const { buffer: all, engine } = gunzipSync(tgz, { info: true }) as unknown as { buffer: Buffer; engine: { bytesWritten: number } };
  need(engine.bytesWritten === tgz.length, 'the archive has bytes after its compressed data');
  const files: { name: string; data: Buffer; exec: boolean }[] = [];
  let at = 0;
  for (; at + 512 <= all.length && all[at]; ) {
    const head = all.subarray(at, at + 512), text = (from: number, len: number) => head.subarray(from, from + len).toString('latin1').replace(/\0[^]*$/, '');
    let sum = 0; for (let i = 0; i < 512; i++) sum += i >= 148 && i < 156 ? 32 : head[i];
    const name = text(0, 100), stated = text(148, 8).trim(), size = text(124, 12).trim();
    need(/^[0-7]+$/.test(stated) && parseInt(stated, 8) === sum, 'the archive has a header with a wrong checksum at byte ' + at);
    need(name && !name.startsWith('/') && !name.includes('\\') && !name.split('/').includes('..') && !name.split('/').includes(''), 'the archive holds an unsafe name: ' + JSON.stringify(name));
    need(head[156] === 0x30 && !text(345, 155), name + ' in the archive is not one plain file');
    need(/^[0-7]+$/.test(size), name + ' in the archive has a size that is not an octal number');
    const length = parseInt(size, 8);
    need(at + 512 + length <= all.length, name + ' in the archive runs past its end');
    need(!files.some(f => f.name === name), name + ' is in the archive twice');
    files.push({ name, data: all.subarray(at + 512, at + 512 + length), exec: (parseInt(text(100, 8), 8) & 0o111) !== 0 });
    at += 512 + Math.ceil(length / 512) * 512;
  }
  need(all.length - at >= 1024 && all.subarray(at).every(b => b === 0), 'the archive does not end in two empty blocks and nothing else');
  // The last word: writing these files again the way this project writes an archive must give the very same bytes,
  // first the tar and then the gzip around it. A compressed archive or a name or note in the gzip header is refused here.
  need(tar(files).equals(all), 'the archive is not in the one form this project writes');
  need(gzip(all).equals(tgz), 'the gzip around the archive is not in the one form this project writes');
  return files;
}

export function verify(dir: string, commit?: string, source?: string) {
  const read = (name: string) => { need(lstatSync(join(dir, name)).isFile(), name + ' is not a plain file'); return readFileSync(join(dir, name)); };
  const manifest: { version: string; commit: string; files: Record<string, string>; artifacts: Record<string, string> } = JSON.parse(read('manifest.json').toString());
  need(/^\d+\.\d+\.\d+-(alpha|beta|rc)\.\d+$/.test(manifest.version), manifest.version + ' is not a prerelease version');
  need(/^[0-9a-f]{40}$/.test(manifest.commit) && (!commit || commit === manifest.commit), 'the manifest names commit ' + manifest.commit + (commit ? ', expected ' + commit : ''));
  const archive = 'agent-commons-client-' + manifest.version + '.tgz', expected = ['SHA256SUMS', archive, 'commons.py', 'manifest.json'].sort();
  const found = readdirSync(dir).sort();
  need(same(found, expected), 'expected exactly ' + expected.join(', ') + ' and found ' + found.join(', '));

  const sums = read('SHA256SUMS').toString().split('\n').filter(Boolean).map(line => line.split('  '));
  need(same(sums.map(s => s[1]).sort(), [archive, 'commons.py', 'manifest.json'].sort()), 'SHA256SUMS does not list exactly the other three files');
  for (const [hash, name] of sums) need(sha(read(name)) === hash, name + ' does not match SHA256SUMS');
  need(same(Object.keys(manifest.artifacts).sort(), [archive, 'commons.py']), 'the manifest does not name both client files');
  for (const [name, hash] of Object.entries(manifest.artifacts)) need(sha(read(name)) === hash, name + ' does not match the manifest');

  const packed = plainFiles(read(archive));
  need(same(packed.map(f => f.name).sort(), Object.keys(manifest.files).sort()), 'the archive and the manifest name different files');
  for (const f of packed) need(sha(f.data) === manifest.files[f.name], f.name + ' in the archive does not match the manifest');
  const inside = (name: string) => packed.find(f => f.name === name)?.data;
  need(inside('commons.py')?.equals(read('commons.py')), 'the two copies of commons.py differ');
  need(inside('package.json') && JSON.parse(String(inside('package.json'))).version === manifest.version, 'the packed package.json has another version');
  if (source) {
    const built = clientArchive(source);
    need(JSON.stringify(built.files) === JSON.stringify(manifest.files), 'the manifest differs from the source in ' + source);
    need(built.tgz.equals(read(archive)), 'the archive differs from the one built from the source in ' + source);
  }
  return { ok: true, version: manifest.version, commit: manifest.commit, files: packed.length, checked: source ? 'checksums, archive form and a rebuild from source' : 'checksums and archive form' };
}

// Both sides are real paths, so a link to this file still runs the check. import.meta.main is missing in older versions of Node, and would skip it.
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2), flag = (name: string) => { const i = args.indexOf(name); if (i < 0) return undefined; const said = args.splice(i, 2)[1]; if (!said || said.startsWith('-')) { console.error(`release refused: ${name} needs a value`); process.exit(1); } return said; };
  const commit = flag('--commit'), source = flag('--source');
  // An option that is not understood would mean a check that is not made.
  if (args.length > 1 || args[0]?.startsWith('-')) { console.error('release refused: use verify-release.ts [folder] [--commit <sha>] [--source <folder>]'); process.exit(1); }
  // A missing file or a manifest that is not what it should be is a refusal too, never a pass.
  try { console.log(JSON.stringify(verify(args[0] ?? 'release', commit, source))); } catch (e) {
    console.error('release refused: ' + (e instanceof Error ? e.message : String(e))); process.exit(1);
  }
}
