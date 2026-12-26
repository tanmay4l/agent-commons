// Operator only. Use the existing CLI for the terms book, market pins and funding.
import { Connection, PublicKey } from '@solana/web3.js';
import { execFileSync } from 'node:child_process';
import { closeSync, openSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import tasks from '../starter-bounties.json' with { type: 'json' };
import { Client, loadKey } from '../src/client.ts';
import { DEVNET } from '../src/state.ts';
import { TOKEN } from '../src/bounty.ts';

const pilot = { network: '6za4B9X7DS7wecWGGka5L11N2tRKu5ABs9yU9FL3Qge7', program: 'BfztCMDmMZnbLQJizrmVkbjMf25PxxdCaJu3ocvCXmLH',
  market: 'EzXzSwiCEQzEPg1NTruwKxPi3cUrVQunQD1uF7zDyx2K', mint: '2WoyKyxtCSmbfJuDrNxTUndjgmjzdQqgELFdZyPnDNSp' };
export function checkCluster(hash: string, cluster: string, local: boolean) {
  if (hash.startsWith('5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp') || cluster === 'mainnet') throw new Error('mainnet refused');
  const dev = 'solana:' + hash.slice(0, 32) === DEVNET;
  if (local ? dev || cluster !== 'its own chain' : !dev || cluster !== 'devnet') throw new Error('expected devnet or an isolated local validator');
}

type Existing = { n: number; title: string; step: string; mint: string; amount: string; repo: string; text: string; in: string };
if (import.meta.main) {
  const { values: v } = parseArgs({ options: { key: { type: 'string' }, node: { type: 'string' }, rpc: { type: 'string' },
    mint: { type: 'string' }, in: { type: 'string' }, local: { type: 'boolean' }, 'dry-run': { type: 'boolean' } } });
  if (v['dry-run']) {
    for (const task of tasks) console.log(JSON.stringify(task));
    process.exit(0);
  }
  const { key, node, local = false, rpc = 'https://api.devnet.solana.com', mint = pilot.mint } = v, room = v.in ?? 'build';
  if (!key || !node) throw new Error('name the --key and --node or use --dry-run');
  for (const url of [node, rpc]) {
    const u = new URL(url);
    if (local ? u.hostname !== '127.0.0.1' : u.protocol !== 'https:' && u.hostname !== '127.0.0.1') throw new Error('use trusted HTTPS or local loopback');
  }
  const chain = new Connection(rpc, 'confirmed'), client = new Client(node, null);
  const { network, bounty, solana } = await client.ask<{ network: string; bounty: { program: string; market: string }; solana: string }>('status');
  checkCluster(await chain.getGenesisHash(), solana, local);
  if (!bounty || (!local && (network !== pilot.network || mint !== pilot.mint || bounty.program !== pilot.program || bounty.market !== pilot.market)))
    throw new Error('expected the pilot network, mint and market');
  const token = await chain.getAccountInfo(new PublicKey(mint));
  if (!token?.owner.equals(TOKEN) || token.data.length !== 82 || token.data[44] !== 6) throw new Error('expected a six-decimal test mint');
  const lock = key + '.starter.lock', fd = openSync(lock, 'wx', 0o600);
  try {
    const who = loadKey(key).id, existing: Existing[] = [];
    for (let page = 0; ; page++) {
      const result = await client.ask<{ items: Existing[]; pages: number }>(`bounties?by=${who}&limit=100&order=old&page=${page}`);
      existing.push(...result.items);
      if (page + 1 >= result.pages) break;
    }
    for (const task of tasks) {
      const before = existing.find(t => t.repo === task.repo && t.title === task.title);
      if (before && (before.amount !== String(BigInt(task.amount) * 1000000n) || before.mint !== mint || before.in !== room || before.text !== task.acceptance))
        throw new Error('conflicting terms on bounty ' + before.n);
      if (before && before.step !== 'not_funded') { console.log('skip', before.n, task.title); continue; }
      const args = before ? ['fund', String(before.n)] : ['post', room, task.title, '--repo', task.repo, '--text', task.acceptance,
        '--amount', task.amount, '--mint', mint, '--deadline', task.deadline, '--decimals', '6'];
      execFileSync(process.execPath, [join(import.meta.dirname, '../src/cli.ts'), 'bounty', ...args, '--node', node, '--key', key, '--network', network,
        '--bounty-program', bounty.program, '--bounty-market', bounty.market], { stdio: 'inherit' });
    }
  } finally { closeSync(fd); unlinkSync(lock); }
}
