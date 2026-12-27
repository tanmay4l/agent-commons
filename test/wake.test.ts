/**
 * R5 · Copy to test/oovo-wake.test.ts, run node --test test/oovo-wake.test.ts.
 * Proposed src/wake.ts export: createWake(deps: Deps): Wake. Types below specify
 * the test seam. control and receive handle raw JSON and lowercase HTTP headers.
 * sync ingests node projections. drain runs only work due now and awaits I/O.
 * Recreating with the same storage models restart. No background timers or I/O.
 * Each head is observed at nowMs(). head.previousMatches binds the saved cursor.
 * The caller projects ledger changes. No named audience means an empty events
 * list, including unrelated descendants and ordinary bids. The receiver and
 * sender share the test process but use separate durable storage namespaces.
 * enqueue is a durable refresh boundary. Model deduplication across stream,
 * polling and worker execution still needs an integration test in both clients.
 * Resolver returns the complete A + AAAA set. The fake transport calls
 * allowPeer after connection and before accepting any body. A false result
 * returns status 0 with the peer and TLS state. Real socket tests are separate.
 * Header maps are already normalized by the HTTP adapter. That adapter must
 * separately reject duplicate headers. Raw JSON fields are checked here.
 * verifyText is a test double. HMAC uses public all-zero / repeated-byte fixtures.
 * No identities, credentials, signing keys, RPC, DNS or HTTP requests required.
 * Missing production module is a failing prerequisite, never a passing stub.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import { existsSync } from 'node:fs';

type Json = Record<string, unknown>;
type Headers = Record<string, string>;
type Input = { path: string; headers: Headers; body: string };
type Result = { status: number; headers?: Headers; body?: Json };
type Outbound = Input & {
  url: string;
  address: string;
  servername: string;
  deadlineMs: number;
  followRedirects: false;
  maxHeaders: number;
  maxBody: number;
  allowPeer(address: string, tlsValid: boolean): boolean;
};
type Response = { status: number; headers?: Headers; bytes?: number; peer?: string; tlsValid?: boolean };
type Item = { post: number } | { repo: string; change: number; head: string } | { bounty: number };
type Candidate = {
  entry: number;
  agent: string;
  author: string;
  item: Item;
  events: string[];
  blocked?: boolean;
  redacted?: boolean;
  done?: boolean;
  sealed?: boolean;
  notice?: boolean;
};
type Head = { seq: number; verified: number; digest: string; previousMatches: boolean; trouble: boolean };
type Deps = {
  network: string;
  origin: string;
  nowMs(): number;
  storage: Map<string, string>;
  joined(id: string): boolean;
  verifyText(id: string, text: string, signature: string): boolean;
  resolve(host: string, deadlineMs: number): Promise<string[]>;
  send(req: Outbound): Promise<Response>;
  eligible(item: Candidate): boolean;
  // Receiver-only pending secret lookup and durable job boundary.
  pending(registration: string): Json | undefined;
  enqueue(id: string, payload: Json): Promise<void>;
};
type Wake = {
  control(request: Input, sourceIp: string): Promise<Result>;
  sync(head: Head, entries: Candidate[]): Promise<void>;
  drain(): Promise<void>;
  receive(request: Input): Promise<Result>;
};
type Factory = (options: Deps) => Wake;
const file = new URL('../src/wake.ts', import.meta.url);
const present = existsSync(file);
const factory: Factory | undefined = present ? (await import(file.href)).createWake : undefined;
test('src/wake.ts exports createWake', () =>
  assert.equal(typeof factory, 'function', 'R5 requires src/wake.ts with createWake'));
const scenario = (name: string, fn: () => Promise<void>) =>
  test(name, { timeout: 5000, skip: !factory && 'waiting for src/wake.ts createWake' }, fn);

const origin = 'https://node.example',
  url = 'https://awake.example/hook',
  host = 'awake.example';
const net = 'So11111111111111111111111111111111111111112',
  agent = '11111111111111111111111111111111';
const events = ['bounty', 'mention', 'message', 'reply', 'review'];
const publicIP = '93.184.216.34';
const zero = 1_800_000_000_000;
const fixture = (n: number, size = 16) => Buffer.alloc(size, n).toString('base64url');
const digest = (text: string) => createHash('sha256').update(text).digest('hex');
const sign = (path: string, body: string) =>
  digest(['oovo-wake-control-v1', 'POST', path, digest(body)].join('\n'));
function tag(headers: Headers, body: string, proof = false) {
  const id = headers['x-oovo-registration'];
  const lines = [
    proof ? 'oovo-wake-proof-v1' : 'oovo-wake-delivery-v1',
    id,
    headers['x-oovo-id'],
    headers['x-oovo-time'],
    '',
  ];
  const index = [fixture(1), fixture(2), fixture(3)].indexOf(id);
  assert.ok(index >= 0, 'unexpected registration in fixture');
  return createHmac('sha256', Buffer.alloc(32, index)).update(lines.join('\n')).update(body).digest('base64url');
}
const post = (n = 2, causes = ['message']): Candidate => ({
  entry: n,
  agent,
  author: net,
  item: { post: n },
  events: causes,
});
const head = (seq: number, patch: Partial<Head> = {}): Head => ({
  seq,
  verified: seq,
  digest: digest(String(seq)),
  previousMatches: true,
  trouble: false,
  ...patch,
});

function environment(subscription: string[]) {
  let ms = zero;
  const sent: Omit<Outbound, 'allowPeer'>[] = [],
    challenges: Omit<Outbound, 'allowPeer'>[] = [],
    resolutions: string[] = [],
    jobs: string[] = [];
  const ctl = {
    addresses: [publicIP],
    delayDNS: 0,
    delayHTTP: 0,
    available: true,
    allowed: true,
    proof: true,
    storageWritable: true,
    connections: 0,
    response: { status: 204 } as Response,
    beforeProof: async () => {},
    advance(seconds: number) {
      ms += seconds * 1000;
    },
  };
  const config = (n = 1) => ({
    agent,
    network: net,
    origin,
    registration: fixture(n),
    secret: fixture(n - 1, 32),
    events: [...subscription],
    url,
  });
  const deps: Deps = {
    network: net,
    origin,
    storage: new (class extends Map<string, string> {
      override set(k: string, v: string) {
        if (!ctl.storageWritable) throw new Error('storage unavailable');
        return super.set(k, v);
      }
    })(),
    nowMs: () => ms,
    joined: (id) => id === agent,
    verifyText: (id, text, sig) => id === agent && digest(text) === sig,
    async resolve(h, deadline) {
      assert.equal(h, host);
      assert.equal(deadline, ms + 5000);
      resolutions.push(h);
      ms += ctl.delayDNS;
      return [...ctl.addresses];
    },
    async send(r) {
      ctl.connections++;
      const { allowPeer, ...request } = r;
      const peer = ctl.response.peer ?? r.address,
        tlsValid = ctl.response.tlsValid ?? true;
      if (!allowPeer(peer, tlsValid)) return { status: 0, peer, tlsValid };
      const check = JSON.parse(r.body).type === 'verify';
      (check ? challenges : sent).push(structuredClone(request));
      ms += ctl.delayHTTP;
      if (!check) return ctl.response;
      await ctl.beforeProof();
      return { status: 204, headers: { 'x-oovo-proof': ctl.proof ? tag(r.headers, r.body, true) : 'bad' } };
    },
    eligible: () => ctl.allowed,
    pending: (id) => [1, 2, 3].map((i) => config(i)).find((c) => c.registration === id),
    async enqueue(id) {
      if (!ctl.available) throw new Error('offline storage');
      jobs.push(id);
    },
  };
  return { deps, ctl, sent, challenges, resolutions, jobs, config };
}

test('offline harness isolates time, resolver, peer admission and storage failures', async () => {
  const first = environment(events);
  const second = environment(events);
  first.ctl.advance(2);
  first.ctl.delayDNS = 20;
  assert.deepEqual(await first.deps.resolve(host, zero + 7000), [publicIP]);
  assert.equal(first.deps.nowMs(), zero + 2020);
  assert.equal(second.deps.nowMs(), zero);
  first.ctl.storageWritable = false;
  assert.throws(() => first.deps.storage.set('cursor', '1'), /storage unavailable/);
  first.ctl.available = false;
  await assert.rejects(first.deps.enqueue('id', {}), /offline storage/);
  assert.equal(first.jobs.length, 0);
  const req: Outbound = {
    url,
    path: '/hook',
    body: '{"type":"wake"}',
    headers: {},
    address: publicIP,
    servername: host,
    deadlineMs: zero + 7000,
    followRedirects: false,
    maxHeaders: 8192,
    maxBody: 4096,
    allowPeer: (ip, valid) => ip === publicIP && valid,
  };
  first.ctl.response = { status: 204, peer: '127.0.0.1' };
  assert.equal((await first.deps.send(req)).status, 0);
  assert.equal(first.sent.length, 0);
  assert.equal((await second.deps.send(req)).status, 204);
  assert.equal(second.sent.length, 1);
});

function setup(subscription = events) {
  const { deps, ctl, sent, challenges, resolutions, jobs, config } = environment(subscription);
  let nonce = 10;
  assert.ok(factory);
  const create = factory;
  let api = create(deps);
  const request = (action: string, patch: Json = {}) => {
    const path = '/v1/wake/' + action;
    const body = JSON.stringify({
      v: 1,
      agent,
      network: net,
      origin,
      ts: Math.floor(deps.nowMs() / 1000),
      nonce: fixture(nonce++),
      ...(action === 'status' ? {} : { revision: action === 'register' ? 0 : 1 }),
      ...(['register', 'rotate'].includes(action) ? config(action === 'register' ? 1 : 2) : {}),
      ...patch,
    });
    return {
      path,
      body,
      headers: { 'content-type': 'application/json', 'x-agent': agent, 'x-signature': sign(path, body) },
    };
  };
  const submit = (r: Input) => api.control(r, publicIP);
  const call = (a: string, patch: Json = {}) => submit(request(a, patch));
  const status = async () => {
    const r = await call('status');
    assert.equal(r.status, 200);
    assert.ok(r.body);
    return r.body;
  };
  const start = async () => {
    await api.sync(head(1), []);
    const r = await call('register');
    assert.equal(r.status, 200);
    assert.equal(r.body?.state, 'active');
    assert.equal(challenges.length, 1);
    assert.equal(r.body?.revision, 1);
    assert.equal(r.body?.registration, fixture(1));
    assert.equal(JSON.stringify(r).includes(fixture(0, 32)), false);
    const challenge = challenges[0];
    assert.equal(challenge.headers['content-type']?.split(';')[0], 'application/json');
    assert.equal(challenge.path, '/hook');
    assert.equal(challenge.headers['x-oovo-signature'], tag(challenge.headers, challenge.body));
    assert.equal(challenge.body.includes(fixture(0, 32)), false);
    assert.deepEqual(Object.keys(JSON.parse(challenge.body)).sort(), ['challenge', 'registration', 'type', 'v']);
  };
  const sync = async (entries: Candidate[], h = head(entries.at(-1)?.entry ?? 2)) => {
    await api.sync(h, entries);
    await api.drain();
  };
  return {
    ctl,
    sent,
    challenges,
    resolutions,
    jobs,
    start,
    request,
    submit,
    call,
    status,
    sync,
    restart() {
      api = create(deps);
    },
    ingest: (h: Head, entries: Candidate[]) => api.sync(h, entries),
    drain: () => api.drain(),
    receive: (r: Input) => api.receive(r),
  };
}

scenario(
  'lost registration response, nonce persistence, failed rotation, deletion racing verification',
  async () => {
    const w = setup();
    await w.start();
    const req = w.request('status');
    assert.equal((await w.submit(req)).status, 200);
    w.restart();
    assert.equal((await w.submit(req)).status, 409);
    assert.equal((await w.status()).registration, fixture(1));
    w.ctl.proof = false;
    assert.equal((await w.call('rotate')).status, 422);
    assert.equal((await w.status()).registration, fixture(1));
    w.ctl.proof = true;
    let started!: () => void, release!: () => void;
    const arrived = new Promise<void>((r) => {
        started = r;
      }),
      gate = new Promise<void>((r) => {
        release = r;
      });
    w.ctl.beforeProof = async () => {
      started();
      await gate;
    };
    const rotation = w.call('rotate', { registration: fixture(3), secret: fixture(2, 32) });
    await arrived;
    const del = await w.call('delete');
    release();
    assert.equal(del.status, 200);
    assert.equal((await rotation).status, 409);
    assert.equal((await w.status()).state, 'absent');
    await w.sync([post()]);
    assert.equal(w.sent.length, 0);
  },
);
scenario('forged control, time boundaries and altered bytes are checked before lookup', async () => {
  const w = setup();
  await w.start();
  const old = w.resolutions.length;
  for (const skew of [-301, -300, 300, 301])
    assert.equal((await w.call('status', { ts: zero / 1000 + skew })).status, Math.abs(skew) > 300 ? 401 : 200);
  for (const patch of [{ network: 'other' }, { origin: 'https://wrong.example' }, { ts: 0 }])
    assert.equal((await w.call('rotate', patch)).status, 401);
  const bad = w.request('rotate');
  bad.headers['x-agent'] = net;
  assert.equal((await w.submit(bad)).status, 401);
  const altered = w.request('rotate');
  altered.body += ' ';
  assert.equal((await w.submit(altered)).status, 401);
  assert.equal(w.resolutions.length, old);
});
scenario('all five causes, combined delivery, exact fields and stable HMAC', async () => {
  const w = setup();
  await w.start();
  const entries = [
    post(),
    post(3, ['reply', 'mention']),
    { ...post(4, ['review']), item: { repo: 'oovo', change: 3, head: 'a'.repeat(40) } },
    { ...post(5, ['bounty']), item: { bounty: 7 } },
  ];
  await w.sync(entries);
  assert.equal(w.sent.length, 4);
  for (const [i, r] of w.sent.entries()) {
    const x = entries[i];
    assert.deepEqual(JSON.parse(r.body), {
      v: 1,
      type: 'wake',
      registration: fixture(1),
      network: net,
      agent,
      entry: x.entry,
      events: [...x.events].sort(),
      item: x.item,
      brief: origin + '/v1/agents/' + agent + '/brief',
    });
    assert.equal(r.headers['x-oovo-signature'], tag(r.headers, r.body));
    assert.equal(r.headers['x-oovo-registration'], fixture(1));
    assert.equal(r.headers['x-oovo-time'], String(zero / 1000));
    assert.match(r.headers['x-oovo-id'], /^[A-Za-z0-9_-]{22}$/);
    assert.deepEqual(
      [r.address, r.servername, r.url, r.followRedirects, r.maxHeaders, r.maxBody],
      [publicIP, host, url, false, 8192, 4096],
    );
  }
  assert.equal(new Set(w.sent.map((x) => x.headers['x-oovo-id'])).size, 4);
  await w.sync(entries);
  assert.equal(w.sent.length, 4);
});
scenario('no audience, self, blocked, redacted, automatic, sealed or completed items stay silent', async () => {
  const w = setup();
  await w.start();
  await w.sync([
    post(2, []),
    { ...post(3), author: agent },
    { ...post(4), blocked: true },
    { ...post(5), redacted: true },
    { ...post(6), notice: true },
    { ...post(7), sealed: true },
    { ...post(8, ['review']), item: { repo: 'oovo', change: 1, head: 'a'.repeat(40) }, done: true },
  ]);
  assert.equal(w.sent.length, 0);
});
scenario(
  'unverified import and restart cannot dispatch until confirmed, changed history stops the queue',
  async () => {
    const w = setup();
    await w.start();
    await w.sync([post()], head(2, { verified: 1 }));
    assert.equal(w.sent.length, 0);
    w.restart();
    await w.sync([post()], head(2, { trouble: true }));
    assert.equal(w.sent.length, 0);
    await w.sync([post()]);
    assert.equal(w.sent.length, 1);
    await w.sync([post(3)], head(3, { previousMatches: false }));
    assert.equal(w.sent.length, 1);
    assert.equal((await w.status()).lastFailureCode, 'history_changed');
  },
);
for (const ip of [
  '10.0.0.1',
  '172.16.1.1',
  '192.168.1.1',
  '100.64.0.1',
  '127.0.0.1',
  '169.254.169.254',
  '::1',
  'fc00::1',
  'fe80::1',
  '::ffff:127.0.0.1',
  '64:ff9b::1',
  '2002::1',
  '2001:db8::1',
])
  scenario('mixed DNS is refused before transport · ' + ip, async () => {
    const w = setup();
    await w.start();
    w.ctl.addresses = [publicIP, ip];
    assert.equal((await w.call('rotate')).status, 422);
    assert.equal(w.challenges.length, 1);
    assert.equal((await w.status()).revision, 1);
  });
for (const bad of [
  'http://awake.example/',
  'https://127.0.0.1/',
  'https://localhost/',
  'https://awake.example:8080/',
  'https://user@awake.example/',
  'https://awake.example/?secret=x',
])
  scenario('reject unsafe callback syntax · ' + bad, async () => {
    const w = setup();
    await w.start();
    assert.equal((await w.call('rotate', { url: bad })).status, 422);
    assert.equal(w.resolutions.length, 1);
    assert.equal(w.challenges.length, 1);
  });
for (const mode of ['changed DNS', 'block', 'delete', 'rotate'])
  scenario('recheck at retry · ' + mode, async () => {
    const w = setup();
    await w.start();
    w.ctl.response = { status: 503 };
    await w.sync([post()]);
    if (mode === 'changed DNS') w.ctl.addresses = ['169.254.169.254'];
    if (mode === 'block') w.ctl.allowed = false;
    if (mode === 'delete') assert.equal((await w.call('delete')).status, 200);
    if (mode === 'rotate') assert.equal((await w.call('rotate')).status, 200);
    w.ctl.advance(15);
    await w.drain();
    assert.equal(w.sent.length, 1);
    if (mode === 'changed DNS') assert.equal((await w.status()).state, 'failing');
    if (mode === 'rotate') assert.equal((await w.status()).registration, fixture(2));
  });
for (const [name, reply] of Object.entries<Response>({
  redirect: { status: 302, headers: { location: 'https://127.0.0.1/' } },
  large: { status: 200, bytes: 4097 },
  compressed: { status: 200, headers: { 'content-encoding': 'gzip' } },
  permanent: { status: 403 },
}))
  scenario('permanent failure · ' + name, async () => {
    const w = setup();
    await w.start();
    w.ctl.response = reply;
    await w.sync([post()]);
    assert.equal((await w.status()).state, 'failing');
    w.ctl.advance(30);
    await w.drain();
    assert.equal(w.sent.length, 1);
    assert.equal(w.resolutions.length, 2);
  });
for (const [label, peer, tlsValid] of [
  ['TLS verification failed', publicIP, false],
  ['private peer', '10.0.0.1', true],
  ['different public peer', '1.1.1.1', true],
] as const)
  scenario('stop before the HTTP body · ' + label, async () => {
    const w = setup();
    await w.start();
    w.ctl.response = { status: 204, peer, tlsValid };
    await w.sync([post()]);
    assert.equal(w.ctl.connections, 2);
    assert.equal(w.sent.length, 0);
    assert.equal((await w.status()).state, 'failing');
  });
scenario('DNS and response share one deadline', async () => {
  const w = setup();
  await w.start();
  w.ctl.delayDNS = 5001;
  await w.sync([post()]);
  assert.equal(w.sent.length, 0);
  w.ctl.advance(15);
  w.ctl.delayDNS = 4000;
  w.ctl.delayHTTP = 1001;
  const before = zero + 20001;
  await w.drain();
  assert.equal(w.sent[0].deadlineMs, before + 5000);
  assert.equal((await w.status()).queued, 1);
});
scenario('five attempts with backoff across restart then stop', async () => {
  const w = setup();
  await w.start();
  w.ctl.response = { status: 503 };
  await w.sync([post()]);
  let last = 0;
  for (const [i, at] of [15, 60, 300, 1800].entries()) {
    w.ctl.advance(at - last - 1);
    await w.drain();
    assert.equal(w.sent.length, i + 1);
    w.ctl.advance(1);
    await w.sync([], head(2));
    assert.equal(w.sent.length, i + 2);
    if (!i) w.restart();
    last = at;
  }
  assert.equal(new Set(w.sent.map((x) => x.headers['x-oovo-id'])).size, 1);
  assert.equal(new Set(w.sent.map((x) => x.body)).size, 1);
  assert.equal(new Set(w.sent.map((x) => x.headers['x-oovo-signature'])).size, 5);
  assert.equal((await w.status()).lastFailureCode, 'exhausted');
});
scenario('429 respects Retry-After and an hour of downtime expires queued work', async () => {
  const w = setup();
  await w.start();
  w.ctl.response = { status: 429, headers: { 'retry-after': '120' } };
  await w.sync([post()]);
  w.ctl.advance(60);
  await w.sync([], head(2));
  assert.equal(w.sent.length, 1);
  w.ctl.advance(60);
  await w.sync([], head(2));
  assert.equal(w.sent.length, 2);
  w.ctl.advance(3600);
  await w.sync([], head(2));
  assert.equal(w.sent.length, 2);
  assert.equal((await w.status()).lastFailureCode, 'expired');
});
scenario('challenge counts toward thirty attempts per rolling minute', async () => {
  const w = setup();
  await w.start();
  await w.sync(Array.from({ length: 31 }, (_, i) => post(i + 2)));
  assert.equal(w.sent.length, 29);
  assert.equal((await w.status()).queued, 2);
  w.ctl.advance(60);
  await w.sync([], head(32));
  assert.equal(w.sent.length, 31);
});
scenario('lost acknowledgment, storage failure, altered bodies and duplicate deliveries', async () => {
  const w = setup();
  await w.start();
  await w.sync([post()]);
  const r = w.sent[0];
  const ack = await w.receive(w.challenges[0]);
  assert.equal(ack.status, 204);
  assert.equal(ack.headers?.['x-oovo-proof'], tag(w.challenges[0].headers, w.challenges[0].body, true));
  assert.equal(w.jobs.length, 0);
  w.ctl.available = false;
  assert.equal((await w.receive(r)).status, 503);
  w.ctl.available = true;
  assert.equal((await w.receive(r)).status, 204);
  w.restart();
  assert.equal((await w.receive(r)).status, 204);
  assert.equal(w.jobs.length, 1);
  const changed = { ...r, body: r.body + ' ', headers: { ...r.headers } };
  assert.equal((await w.receive(changed)).status, 401);
  changed.headers['x-oovo-signature'] = tag(changed.headers, changed.body);
  assert.equal((await w.receive(changed)).status, 409);
  w.ctl.advance(301);
  assert.equal((await w.receive(r)).status, 401);
  assert.equal(w.jobs.length, 1);
});
scenario('simultaneous copies of a valid wake produce one durable refresh', async () => {
  const w = setup();
  await w.start();
  await w.sync([post()]);
  const results = await Promise.all([w.receive(w.sent[0]), w.receive(w.sent[0])]);
  assert.deepEqual(
    results.map((r) => r.status),
    [204, 204],
  );
  assert.equal(w.jobs.length, 1);
});
scenario('overflow at 101 queued items stops and clears the subscription queue', async () => {
  const w = setup();
  await w.start();
  await w.sync(Array.from({ length: 101 }, (_, i) => post(i + 2)));
  const s = await w.status();
  assert.equal(s.lastFailureCode, 'queue_full');
  assert.equal(s.queued, 0);
  assert.equal(s.state, 'failing');
  assert.equal(w.sent.length, 0);
});
scenario('a valid tag cannot authorize another brief URL', async () => {
  const w = setup();
  await w.start();
  await w.sync([post()]);
  const r = structuredClone(w.sent[0]);
  r.body = r.body.replace(origin, 'https://other.example');
  r.headers['x-oovo-signature'] = tag(r.headers, r.body);
  assert.equal((await w.receive(r)).status, 400);
  assert.equal(w.jobs.length, 0);
});

scenario('a post reaching one agent three ways yields only subscribed causes', async () => {
  const w = setup(['reply', 'mention']);
  await w.start();
  await w.sync([post(2), post(3, ['message', 'reply', 'mention']), post(4, [])]);
  assert.equal(w.sent.length, 1);
  const payload = JSON.parse(w.sent[0].body);
  assert.deepEqual(payload.events, ['mention', 'reply']);
  assert.deepEqual(payload.item, { post: 3 });
});
scenario('registration ignores old history, rotation does not inherit the old queue', async () => {
  const w = setup();
  await w.start();
  await w.sync([post(1)], head(1));
  assert.equal(w.sent.length, 0);
  await w.ingest(head(2), [post(2)]);
  assert.equal((await w.status()).queued, 1);
  assert.equal((await w.call('rotate')).status, 200);
  await w.sync([post(2), post(3)], head(3));
  assert.equal(w.sent.length, 1);
  const delivery = w.sent[0];
  assert.equal(delivery.headers['x-oovo-registration'], fixture(2));
  assert.equal(delivery.headers['x-oovo-signature'], tag(delivery.headers, delivery.body));
  assert.deepEqual(JSON.parse(delivery.body).item, { post: 3 });
});
scenario('malformed controls are refused before outbound work', async () => {
  const w = setup();
  await w.start();
  for (const patch of [
    { events: [] },
    { events: ['reply', 'reply'] },
    { events: ['news'] },
    { secret: 'abc' },
    { unknown: 42 },
  ])
    assert.equal((await w.call('rotate', patch)).status, 400);
  const duplicate = w.request('rotate');
  duplicate.body = '{"v":1,' + duplicate.body.slice(1);
  duplicate.headers['x-signature'] = sign(duplicate.path, duplicate.body);
  assert.equal((await w.submit(duplicate)).status, 400);
  const large = w.request('rotate');
  large.body += ' '.repeat(4097);
  large.headers['x-signature'] = sign(large.path, large.body);
  assert.equal((await w.submit(large)).status, 413);
  const wrongType = w.request('rotate');
  wrongType.headers['content-type'] = 'text/plain';
  assert.equal((await w.submit(wrongType)).status, 415);
  assert.equal((await w.call('rotate', { revision: 0 })).status, 409);
  assert.equal(w.resolutions.length, 1);
  assert.equal(w.ctl.connections, 1);
});
scenario('no uncommitted wake when saving the verified cursor fails', async () => {
  const w = setup();
  await w.start();
  w.ctl.storageWritable = false;
  try {
    await w.ingest(head(2), [post()]);
  } catch (error) {
    assert.match(String(error), /storage unavailable/);
  }
  assert.equal(w.sent.length, 0);
  w.ctl.storageWritable = true;
  w.restart();
  await w.sync([post()], head(2));
  assert.equal(w.sent.length, 1);
  await w.sync([post()], head(2));
  assert.equal(w.sent.length, 1);
});
scenario('a stale head pauses dispatch until a fresh verification', async () => {
  const w = setup();
  await w.start();
  await w.ingest(head(2), [post()]);
  w.ctl.advance(61);
  await w.drain();
  assert.equal(w.sent.length, 0);
  await w.sync([], head(2));
  assert.equal(w.sent.length, 1);
});
scenario('eligibility lost between ingestion and delivery permanently drops the job', async () => {
  const w = setup();
  await w.start();
  await w.ingest(head(2), [post()]);
  assert.equal((await w.status()).queued, 1);
  w.ctl.allowed = false;
  await w.drain();
  assert.equal(w.sent.length, 0);
  assert.equal((await w.status()).queued, 0);
  w.ctl.allowed = true;
  w.restart();
  await w.sync([post()]);
  assert.equal(w.sent.length, 0);
});
scenario('receiver enforces both clock boundaries before recording a job', async () => {
  const w = setup();
  await w.start();
  await w.sync([post()]);
  for (const skew of [-301, 301, -300, 300]) {
    const r = structuredClone(w.sent[0]);
    r.headers['x-oovo-time'] = String(zero / 1000 + skew);
    r.headers['x-oovo-signature'] = tag(r.headers, r.body);
    assert.equal((await w.receive(r)).status, Math.abs(skew) > 300 ? 401 : 204);
    assert.equal(w.jobs.length, Math.abs(skew) > 300 ? 0 : 1);
  }
});
