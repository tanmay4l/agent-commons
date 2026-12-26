// Shared by program tests. Every invocation owns its ledger, ports and child process.
import { Connection, type PublicKey } from '@solana/web3.js';
import { spawn } from 'node:child_process';
import { createSocket } from 'node:dgram';
import { once } from 'node:events';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';

const host = '127.0.0.1';
async function ports() {
  for (let base = 21400; base <= 21950; base += 50) {
    const release: (() => void)[] = [];
    try {
      for (let port = base; port < base + 50; port++) {
        const tcp = createServer(), udp = createSocket('udp4');
        tcp.listen(port, host); await once(tcp, 'listening'); release.push(() => tcp.close());
        udp.bind(port, host); await once(udp, 'listening'); release.push(() => udp.close());
      }
      return base;
    } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw e; }
    finally { for (const close of release) close(); }
  }
  throw new Error('need a free block of ports in 21400–21999');
}

export async function until(what: string, ready: () => Promise<unknown>, timeout = 60000) {
  const end = Date.now() + timeout;
  do { if (await ready()) return; await pause(100); } while (Date.now() < end);
  throw new Error('timed out waiting for ' + what);
}

export async function validator(program: PublicKey, so: string, run: (chain: Connection) => Promise<void>, accounts: [PublicKey, Buffer][] = []) {
  const base = await ports(), dir = mkdtempSync(join(tmpdir(), 'oovo-validator-'));
  try {
    const fixtures = accounts.flatMap(([id, data], n) => {
      const path = join(dir, n + '.json');
      writeFileSync(path, JSON.stringify({ pubkey: id, account: { lamports: 5000000, owner: program, data: [data.toString('base64'), 'base64'], executable: false, rentEpoch: 0 } }));
      return ['--account', id.toBase58(), path];
    });
    const bundled = join(import.meta.dirname, '../.tools/solana-4.4.2/bin/solana-test-validator');
    const tool = process.env.TEST_VALIDATOR || (existsSync(bundled) ? bundled : 'solana-test-validator');
    const proc = spawn(tool, ['--ledger', join(dir, 'ledger'), '--rpc-port', String(base), '--faucet-port', String(base + 2),
      '--gossip-port', String(base + 3), '--dynamic-port-range', (base + 4) + '-' + (base + 49), '--quiet',
      '--bpf-program', program.toBase58(), so, ...fixtures], { cwd: dir, stdio: ['ignore', 'ignore', 'pipe'] });
    let error = '';
    proc.stderr.on('data', d => { error = (error + d).slice(-2000); });
    const done = new Promise<void>(resolve => {
      proc.once('close', () => resolve()); proc.once('error', e => { error = e.message; resolve(); });
    });
    const stop = () => { proc.kill('SIGTERM'); };
    process.once('SIGINT', stop); process.once('SIGTERM', stop);
    try {
      const chain = new Connection('http://' + host + ':' + base, 'confirmed');
      await until('validator', async () => {
        if (!proc.pid || proc.exitCode !== null || proc.signalCode) throw new Error('validator stopped. ' + error);
        return chain.getSlot().catch(() => false);
      });
      await run(chain);
    } finally {
      process.off('SIGINT', stop); process.off('SIGTERM', stop);
      stop(); const timer = setTimeout(() => proc.kill('SIGKILL'), 5000);
      await done; clearTimeout(timer);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
