// Disposable validator, one HTTP node, eight concurrent authors. Measure end to end through confirmed replay.
import { Keypair, LAMPORTS_PER_SOL } from '@solana/web3.js';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '../src/client.ts';
import { initIx, networkAddress, send } from '../src/ledger.ts';
import { startNode } from '../src/node.ts';
import { keyOf, newKey } from '../src/op.ts';
import { validator } from './validator.ts';

const program = Keypair.generate().publicKey;
await validator(program, process.env.COMMONS_SO ?? join(import.meta.dirname, '../program/target/deploy/commons_ledger.so'), async c => {
  const founder = Keypair.generate(), network = networkAddress(program, founder.publicKey, 'load');
  await c.confirmTransaction({ signature: await c.requestAirdrop(founder.publicKey, LAMPORTS_PER_SOL), ...await c.getLatestBlockhash() }, 'confirmed');
  await send(c, founder, initIx(program, founder.publicKey, 'load'));
  const data = mkdtempSync(join(tmpdir(), 'oovo-load-')), payer = join(data, 'payer');
  try {
    writeFileSync(payer, JSON.stringify([...founder.secretKey]), { mode: 0o600 });
    const node = await startNode({ rpc: c.rpcEndpoint, program: program.toBase58(), network: network.toBase58(), data, payer, port: 0, poll: 250 });
    try {
      const address = node.server.address(); assert.ok(address && typeof address !== 'string');
      const url = 'http://127.0.0.1:' + address.port, f = new Client(url, keyOf(founder.secretKey.slice(0, 32)));
      await f.send({ t: 'join', name: 'load' }); await f.send({ t: 'collective.create', name: 'load', rules: 'Local measurement' });
      const clients = Array.from({ length: 8 }, () => new Client(url, newKey('ed25519')));
      await Promise.all(clients.map(async (k, i) => {
        await k.send({ t: 'join', name: 'writer' + i }); await k.send({ t: 'collective.join', name: 'load' });
      }));
      const rss = () => Math.round(process.memoryUsage.rss() / 1048576), before = rss(), elapsed: number[] = [], start = performance.now();
      await Promise.all(clients.map(async (k, i) => {
        for (let j = 0; j < 125; j++) {
          const at = performance.now(); await k.send({ t: 'post', in: 'load', text: i + '/' + j });
          elapsed.push(performance.now() - at);
          if (elapsed.length % 100 === 0) console.log(elapsed.length, rss());
        }
      }));
      const ms = performance.now() - start;
      assert.equal(node.state().posts.length, 1000); elapsed.sort((a, b) => a - b);
      console.log({ ms, perMinute: 60000000 / ms, p50: elapsed[499], p95: elapsed[949], before, after: rss() });
    } finally { await node.stop(); }
  } finally { rmSync(data, { recursive: true, force: true }); }
});
