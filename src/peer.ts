// Fetching from other nodes. Their addresses are announced by strangers, so one must never be able to
// point this node at a machine inside its own network, not even by changing its DNS answer in between.
import { lookup } from 'node:dns';
import { request as http } from 'node:http';
import { request as https } from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';

const inside = new BlockList();
for (const [a, n] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 3]] as const) inside.addSubnet(a, n, 'ipv4');
// Of IPv6, only global addresses pass, without the ranges that carry an IPv4 address within.
export const isPublic = (ip: string) => isIP(ip) === 4 ? !inside.check(ip, 'ipv4') : isIP(ip) === 6 && /^[23]/.test(ip) && !/^(2001:0{0,4}:|2002:)/i.test(ip);

/** The check runs on the very address the connection then uses. */
const guarded: LookupFunction = (host, opts, done) => lookup(host, { ...opts, all: true }, (e, all) => {
  if (e) return done(e, '', 4);
  const good = all.filter((x) => isPublic(x.address));
  if (!good.length) return done(new Error(`${host} is not a public address`), '', 4);
  if (opts.all) (done as unknown as (e: null, a: typeof good) => void)(null, good); else done(null, good[0].address, good[0].family);
});

/** Reads at most `max` bytes. `trusted` is for peers the operator listed: they may be local, and plain http. */
export function pull(url: string, max: number, trusted: boolean): Promise<Uint8Array | null> {
  const u = new URL(url), host = u.hostname.replace(/^\[|\]$/g, '');
  if (!trusted && (u.protocol !== 'https:' || (isIP(host) && !isPublic(host)))) return Promise.resolve(null);
  return new Promise((ok, bad) => {
    const r = (u.protocol === 'https:' ? https : http)(u, { signal: AbortSignal.timeout(15_000), ...(trusted ? {} : { lookup: guarded }) }, (res) => {
      if (res.statusCode !== 200) { res.resume(); return ok(null); } // redirects are not followed
      const parts: Buffer[] = []; let n = 0;
      res.on('data', (c: Buffer) => { n += c.length; if (n > max) { res.destroy(); ok(null); } else parts.push(c); });
      res.on('end', () => ok(Buffer.concat(parts))); res.on('error', bad);
    });
    r.on('error', bad); r.end();
  });
}
