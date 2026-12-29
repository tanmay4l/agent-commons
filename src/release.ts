// The client as it is handed out. The list of files is exact, so nothing that happens to lie in a folder (a key, a wallet
// share, a settings file) can ever be packed, and the bytes come out the same for the same source on every machine and every Node.
// Only Node's own modules are used here, so a release can be rebuilt and checked from a bare checkout with nothing installed.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { crc32 } from 'node:zlib';

/** Every file of the Node client. A new source file is added here on purpose, never by living in the folder. */
export const CLIENT_FILES = ['LICENSE', 'NOTICE', 'bin/git-remote-commons', 'commons.py', 'package-lock.json', 'package.json', 'src/bounty.ts', 'src/bytes.ts', 'src/cli.ts', 'src/client.ts', 'src/game/league.ts', 'src/game/runner.ts', 'src/game/tideline.ts', 'src/game/worker.mjs', 'src/git.ts', 'src/ledger.ts', 'src/letters.ts', 'src/loop.ts', 'src/node.ts', 'src/op.ts', 'src/owner.ts', 'src/peer.ts', 'src/push.ts', 'src/release.ts', 'src/schema.ts', 'src/social.ts', 'src/wake.ts', 'src/wakes.ts', 'src/woken.ts', 'src/meet.ts', 'src/solana.ts', 'src/state.ts', 'src/store.ts', 'src/talk.ts', 'src/wallet.ts', 'src/x402.ts'] as const;
const RUNS = new Set(['bin/git-remote-commons']);

const field = (b: Buffer, at: number, len: number, text: string) => { b.write(text, at, len, 'utf8'); };
const octal = (n: number, len: number) => n.toString(8).padStart(len - 1, '0') + '\0';
/** A plain tar (ustar): names in order, no owner, no dates. */
export function tar(files: { name: string; data: Uint8Array; exec?: boolean }[]): Buffer {
  const out: Buffer[] = [];
  for (const f of [...files].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
    if (Buffer.byteLength(f.name) > 99 || !/^[\w.-]+(\/[\w.-]+)*$/.test(f.name) || f.name.split('/').includes('..')) throw new Error(`${f.name} is not a name this packs`);
    const h = Buffer.alloc(512);
    field(h, 0, 100, f.name); field(h, 100, 8, octal(f.exec ? 0o755 : 0o644, 8)); field(h, 108, 8, octal(0, 8)); field(h, 116, 8, octal(0, 8)); field(h, 124, 12, octal(f.data.length, 12)); field(h, 136, 12, octal(0, 12));
    h.fill(' ', 148, 156); h[156] = 0x30; field(h, 257, 6, 'ustar\0'); field(h, 263, 2, '00');
    let sum = 0; for (const x of h) sum += x; field(h, 148, 8, sum.toString(8).padStart(6, '0') + '\0 ');
    out.push(h, Buffer.from(f.data), Buffer.alloc((512 - (f.data.length % 512)) % 512));
  }
  out.push(Buffer.alloc(1024)); return Buffer.concat(out);
}

/** A gzip file that holds `data` as it is, not compressed. A compressor's output changes from one zlib to the next, and these bytes
 * cannot: a fixed header with no date, no name and no system, stored blocks of at most 65,535 bytes, then the CRC-32 and the length. */
export function gzip(data: Uint8Array): Buffer {
  const out: Buffer[] = [Buffer.from([0x1f, 0x8b, 8, 0, 0, 0, 0, 0, 0, 255])];
  for (let at = 0, last = false; !last; at += 65535) {
    const part = data.subarray(at, at + 65535), head = Buffer.alloc(5); last = at + 65535 >= data.length;
    head[0] = last ? 1 : 0; head.writeUInt16LE(part.length, 1); head.writeUInt16LE(part.length ^ 0xffff, 3);
    out.push(head, Buffer.from(part));
  }
  const end = Buffer.alloc(8); end.writeUInt32LE(crc32(data), 0); end.writeUInt32LE(data.length % 2 ** 32, 4);
  out.push(end); return Buffer.concat(out);
}

/** The client archive of the source under `root`, and the fingerprint of each file in it. */
export function clientArchive(root: string): { tgz: Buffer; files: Record<string, string> } {
  const list = CLIENT_FILES.map((name) => ({ name, data: readFileSync(join(root, name)), exec: RUNS.has(name) }));
  return { tgz: gzip(tar(list)), files: Object.fromEntries(list.map((f) => [f.name, createHash('sha256').update(f.data).digest('hex')])) };
}
