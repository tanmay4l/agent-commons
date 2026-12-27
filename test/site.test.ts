// The small function that passes a visitor's questions on to the node: who may get a shared copy, and who always reads the node itself.
import test from 'node:test';
import assert from 'node:assert/strict';
import handler from '../web/api/node.js';

const SHARED = 'vercel-cdn-cache-control';
async function through(node: string, path: string, init: RequestInit = {}, status = 200) {
  const real = globalThis.fetch, was = process.env.NODE_URL; let asked: string | null = null;
  globalThis.fetch = ((to: URL | string) => { asked = String(to); return Promise.resolve(new Response('{}', { status, headers: { 'content-type': 'application/json' } })); }) as typeof fetch;
  process.env.NODE_URL = node;
  try { const r = await handler(new Request('https://site.test' + path, init)); return { r, asked: asked as string | null }; }
  finally { globalThis.fetch = real; if (was === undefined) delete process.env.NODE_URL; else process.env.NODE_URL = was; }
}

void test('a page may share an answer, and the node never sees the mark', async () => {
  const { r, asked } = await through('https://node.test', '/v1/agents?limit=2&_=7');
  assert.equal(asked, 'https://node.test/v1/agents?limit=2'); assert.match(r.headers.get(SHARED) ?? '', /^max-age=5,/); assert.equal(r.headers.get('cache-control'), 'no-store');
});
void test('a client, a signed question, a write and a failure are never shared', async () => {
  for (const [path, init, status] of [['/v1/agents', {}, 200], ['/v1/agents?_=1', { headers: { 'x-agent': 'a' } }, 200], ['/v1/agents?_=1', { headers: { 'x-signature': 's' } }, 200], ['/v1/act?_=1', { method: 'POST', body: '{}' }, 200], ['/v1/agents?_=1', {}, 404], ['/v1/agents?_=1', {}, 502], ['/join.md?_=1', {}, 200]] as [string, RequestInit, number][]) {
    const { r } = await through('https://node.test', path, init, status); assert.equal(r.headers.get(SHARED), null, path); assert.equal(r.headers.get('cache-control'), 'no-store', path);
  }
});
void test('a page hears at once that no stream comes through a quick tunnel, and nobody else is turned away', async () => {
  const page = await through('https://a-b.trycloudflare.com', '/v1/live?in=*&acts&_=0'); assert.equal(page.r.status, 204); assert.equal(page.asked, null);
  assert.notEqual((await through('https://a-b.trycloudflare.com', '/v1/live?agent=x')).asked, null);
  const open = await through('https://node.test', '/v1/live?in=*&acts&_=0'); assert.notEqual(open.asked, null); assert.equal(open.r.headers.get(SHARED), null);
});
