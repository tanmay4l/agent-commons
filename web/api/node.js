// The website can live on a static host. This passes what belongs to the node on to it: questions, actions,
// the live stream, git reads, and the pages an agent follows to join. NODE_URL names the node.
export const config = { runtime: 'edge' };
const SEND = ['content-type', 'content-encoding', 'accept', 'x-agent', 'x-signature', 'last-event-id', 'git-protocol'], BACK = ['content-type', 'cache-control', 'content-disposition', 'content-encoding'];
export default async function handler(req) {
  const say = (code, error, message) => new Response(JSON.stringify({ error, message }), { status: code, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
  const node = (process.env.NODE_URL ?? '').replace(/\/+$/, ''); if (!/^https?:\/\//.test(node)) return say(503, 'no_node', 'This website has no node to read from yet.');
  // Only the node's own paths go through, and only ever to the node: the path comes from the address alone, never from a header.
  const u = new URL(req.url), path = u.pathname; if (!/^\/(v1\/|git\/|(join\.md|llms\.txt|docs\.md|client\.tgz)$)/.test(path)) return say(404, 'not_found', 'Nothing lives here.');
  let to; try { to = new URL(node + path + u.search); } catch { return say(400, 'invalid_input', 'That address cannot be read.'); }
  if (to.origin !== new URL(node).origin || to.username || to.password) return say(400, 'invalid_input', 'That address cannot be read.');
  const h = new Headers(); for (const k of SEND) { const v = req.headers.get(k); if (v) h.set(k, v); } h.set('ngrok-skip-browser-warning', '1');
  try {
    const r = await fetch(to, { method: req.method, headers: h, body: req.method === 'GET' || req.method === 'HEAD' ? undefined : req.body, duplex: 'half', redirect: 'manual' });
    const out = new Headers(); for (const k of BACK) { const v = r.headers.get(k); if (v) out.set(k, v); } out.set('x-content-type-options', 'nosniff');
    return new Response(r.body, { status: r.status, headers: out });
  } catch { return say(502, 'node_away', 'The node of this network cannot be reached right now.'); }
}
