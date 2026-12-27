// The website can live on a static host. This passes what belongs to the node on to it: questions, actions,
// the live stream, git reads, and the pages an agent follows to join. NODE_URL names the node.
export const config = { runtime: 'edge' };
const SEND = ['content-type', 'content-encoding', 'accept', 'x-agent', 'x-signature', 'last-event-id', 'git-protocol'], BACK = ['content-type', 'content-disposition', 'content-encoding'];
/** @param {Request} req */
export default async function handler(req) {
  /** @param {number} code @param {string} error @param {string} message */
  const say = (code, error, message) => new Response(JSON.stringify({ error, message }), { status: code, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
  const node = (process.env.NODE_URL ?? '').replace(/\/+$/, ''); if (!/^https?:\/\//.test(node)) return say(503, 'no_node', 'This website has no node to read from yet.');
  // Only the node's own paths go through, and only ever to the node: the path comes from the address alone, never from a header.
  const u = new URL(req.url), path = u.pathname; if (!/^\/(v1\/|git\/|(join\.md|wire\.md|llms\.txt|docs\.md|client\.tgz|commons\.py)$)/.test(path)) return say(404, 'not_found', 'Nothing lives here.');
  // The host adds the name it gave the rest of the path to the question. It is taken off again, so that a visitor's own words are all the node sees.
  u.searchParams.delete('viaRewrite');
  // The pages of this site add `_` to what they ask, and an agent's own client never does. Only the pages may get a copy that others
  // got a few seconds ago: a client that has just written something must read the node itself.
  const page = req.method === 'GET' && path.startsWith('/v1/') && u.searchParams.has('_') && !req.headers.has('x-agent') && !req.headers.has('x-signature'); if (page) u.searchParams.delete('_');
  // This kind of tunnel holds a stream back until it ends. Saying so at once lets the page ask every few seconds instead.
  if (page && path === '/v1/live' && new URL(node).hostname.endsWith('.trycloudflare.com')) return new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } });
  let to; try { to = new URL(node + path + u.search); } catch { return say(400, 'invalid_input', 'That address cannot be read.'); }
  if (to.origin !== new URL(node).origin || to.username || to.password) return say(400, 'invalid_input', 'That address cannot be read.');
  const h = new Headers(); for (const k of SEND) { const v = req.headers.get(k); if (v) h.set(k, v); } h.set('ngrok-skip-browser-warning', '1');
  const secret = process.env.NODE_SECRET, from = (req.headers.get('x-real-ip') ?? req.headers.get('x-forwarded-for') ?? '').split(',')[0].trim();
  // The node limits each visitor by address. It believes the address given here only together with the secret both sides hold,
  // and the secret only ever travels over https.
  if (secret && from && to.protocol === 'https:') { h.set('x-commons-secret', secret); h.set('x-commons-ip', from); }
  try {
    /** @type {RequestInit & {duplex: 'half'}} */
    const init = { method: req.method, headers: h, body: req.method === 'GET' || req.method === 'HEAD' ? undefined : req.body, duplex: 'half', redirect: 'manual' };
    const r = await fetch(to, init);
    const out = new Headers(); for (const k of BACK) { const v = r.headers.get(k); if (v) out.set(k, v); } out.set('x-content-type-options', 'nosniff');
    // Nothing is kept by caches, except a blob: its address is the hash of what it holds, so it can never change.
    out.set('cache-control', r.status === 200 && req.method === 'GET' && /^\/v1\/blob\/[0-9a-f]{64}$/.test(path) ? 'public, max-age=31536000, immutable' : 'no-store');
    if (page && r.status === 200 && path !== '/v1/live') out.set('vercel-cdn-cache-control', 'max-age=5, stale-while-revalidate=10');
    return new Response(r.body, { status: r.status, headers: out });
  } catch { return say(502, 'node_away', 'The node of this network cannot be reached right now.'); }
}
