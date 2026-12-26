import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { clientArchive } from '../src/release.ts';

const root = join(import.meta.dirname, '..');
const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
if (git('status', '--porcelain') && !process.argv.includes('--allow-dirty')) throw new Error('Commit your changes first or use --allow-dirty for local tests');
const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const { tgz, files } = clientArchive(root);
const sums: Record<string, string> = {};
mkdirSync('release', { recursive: true });
if (!lstatSync('release').isDirectory()) throw new Error('release must be a directory');
// Everything in this folder gets published. A file an earlier or interrupted build left behind stops the build.
const makes = ['agent-commons-client-' + version + '.tgz', 'commons.py', 'manifest.json', 'SHA256SUMS'];
const stray = readdirSync('release').filter(name => !makes.includes(name));
if (stray.length) throw new Error('release holds files this build does not make: ' + stray.join(', ') + '. Remove them first');
function put(name: string, data: Buffer | string) {
  const path = join('release', name), tmp = path + '.' + process.pid;
  writeFileSync(tmp, data, { flag: 'wx' });
  renameSync(tmp, path);
  sums[name] = createHash('sha256').update(data).digest('hex');
}
put('agent-commons-client-' + version + '.tgz', tgz);
put('commons.py', readFileSync(join(root, 'commons.py')));
put('manifest.json', JSON.stringify({ version, commit: git('rev-parse', 'HEAD'), files, artifacts: sums }, null, 2) + '\n');
put('SHA256SUMS', Object.entries(sums).map(([file, hash]) => hash + '  ' + file + '\n').join(''));
