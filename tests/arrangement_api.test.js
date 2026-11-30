import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { createHash } from 'node:crypto';
import { mkdtemp, writeFile, mkdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable, Writable } from 'node:stream';
import { createRingoServer } from '../server/index.js';
import { createDashScopeProvider } from '../server/dashscope.js';
import { loadDecisionWeights } from '../server/weights.js';
import { FEATURE_VERSION, FIXED_WEIGHTS, INTENT_SCHEMA } from '../shared/arrangement/music.js';

const API = '/arranger-demo/api';
const ACCESS = 'example-invite-password';
const ORIGIN = 'http://localhost:5173';
const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13]);

function draft(bpm, n = 0) {
  return {
    name: `方案 ${n + 1}`, direction: ['暖调', '明亮', '轻盈'][n], bpm,
    tracks: [
      ['drums', 'deep-autumn-drums', 36], ['chord', 'deep-autumn-chord', 60],
      ['bass', 'deep-autumn-bass', 36], ['melody', 'deep-autumn-melody', 72 + n],
    ].map(([role, timbreId, midiKey]) => ({ role, timbreId, events: [{ step: 0, duration: 2, velocity: 100, midiKey }] })),
  };
}

function apiFixture(overrides = {}) {
  return {
    ready: true,
    model: 'mock-qwen',
    understand: async () => ({ summary: '一段 Lo-fi', style: 'Chill', drumDensity: 'sparse', preferredTimbres: [], bpm: 100 }),
    generate: async ({ intent }) => ({ candidates: [0, 1, 2].map(n => draft(intent.bpm, n)) }),
    ...overrides,
  };
}

async function harness(t, provider = apiFixture(), jobOptions = {}, now = Date.now) {
  const directory = await mkdtemp(join(tmpdir(), 'ringo-api-'));
  const distDirectory = join(directory, 'dist');
  await mkdir(distDirectory);
  await writeFile(join(distDirectory, 'index.html'), '<html>Ringo</html>');
  await writeFile(join(distDirectory, 'tone.js'), 'window.test = true;');
  await writeFile(join(distDirectory, 'pitch.wasm'), Buffer.from([0, 97, 115, 109]));
  const asset = Buffer.from('verified soundfont fixture');
  const soundfontPath = join(directory, 'soundfont.sf2');
  await writeFile(soundfontPath, asset);
  const soundfontSha256 = createHash('sha256').update(asset).digest('hex');
  const { server, handleRequest, stopJobs, flushPmf } = await createRingoServer({
    config: { accessCode: ACCESS, origin: ORIGIN, distDirectory, dataDirectory: directory, soundfontPath },
    provider, log: () => {}, jobOptions, now, soundfontSha256,
  });
  const overHttp = process.env.RINGO_TEST_HTTP === '1';
  if (overHttp) await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  t.after(async () => {
    stopJobs();
    if (overHttp && server.listening) await new Promise(resolve => server.close(resolve));
    await flushPmf();
    await rm(directory, { recursive: true, force: true });
  });
  const origin = overHttp ? `http://127.0.0.1:${server.address().port}` : 'http://localhost';
  async function fetchRoute(path, options) {
    if (overHttp) return fetch(origin + path, options);
    const source = new Request(origin + path, options);
    const request = source.body ? Readable.fromWeb(source.body) : Readable.from([]);
    request.url = path;
    request.method = source.method;
    request.headers = Object.fromEntries(source.headers);
    const chunks = [];
    const headers = new Headers();
    const response = new Writable({
      write(chunk, encoding, callback) { chunks.push(chunk); callback(); },
    });
    response.headersSent = false;
    response.setHeader = (key, value) => headers.set(key, value);
    response.writeHead = (status, additional = {}) => {
      response.statusCode = status;
      response.headersSent = true;
      for (const [key, value] of Object.entries(additional)) headers.set(key, value);
    };
    await handleRequest(request, response);
    return new Response(chunks.length ? Buffer.concat(chunks) : null, {
      status: response.statusCode ?? 200, headers,
    });
  }
  async function login(code = ACCESS, participantId = 'participant-001') {
    const response = await fetchRoute(`${API}/session`, {
      method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify({ accessCode: code, participantId }),
    });
    return { response, cookie: response.headers.get('set-cookie')?.split(';')[0] };
  }
  async function submit(cookie, text, requestId = 'request-1', image) {
    const body = new FormData();
    body.set('text', text); body.set('requestId', requestId);
    if (image) body.set('image', new Blob([image.bytes], { type: image.mimeType }), 'input.png');
    return fetchRoute(`${API}/arrangement/jobs`, { method: 'POST', headers: { origin: ORIGIN, cookie }, body });
  }
  async function holdUpload(cookie, requestId) {
    const boundary = 'ringo-upload-test-boundary';
    const initial = [
      '--' + boundary, 'Content-Disposition: form-data; name="requestId"', '', requestId,
      '--' + boundary, 'Content-Disposition: form-data; name="text"', '', '84 BPM',
    ].join('\r\n');
    const encoder = new TextEncoder();
    let controller;
    const body = new ReadableStream({ start(stream) { controller = stream; stream.enqueue(encoder.encode(initial)); } });
    const started = overHttp ? new Promise(resolve => server.once('request', resolve)) : Promise.resolve();
    const response = fetchRoute(`${API}/arrangement/jobs`, {
      method: 'POST', headers: { origin: ORIGIN, cookie, 'content-type': 'multipart/form-data; boundary=' + boundary },
      duplex: 'half', body,
    });
    await started;
    let closed = false;
    return {
      response,
      finish(valid = true) {
        if (closed) return;
        closed = true;
        if (valid) controller.enqueue(encoder.encode('\r\n--' + boundary + '--\r\n'));
        controller.close();
      },
    };
  }
  async function waitForJob(cookie, jobId) {
    for (let i = 0; i < 100; i++) {
      const response = await fetchRoute(`${API}/arrangement/jobs/${jobId}`, { headers: { cookie } });
      assert.equal(response.status, 200);
      const status = await response.json();
      if (['ready', 'failed', 'cancelled'].includes(status.status)) return status;
      await delay(5);
    }
    assert.fail('Job never reached a terminal state.');
  }
  return { fetchRoute, login, submit, holdUpload, waitForJob, asset, soundfontSha256, directory, flushPmf };
}

test('console health, ready, static MIME and protected SoundFont paths', async t => {
  const { fetchRoute, login, asset, soundfontSha256 } = await harness(t);
  assert.equal((await fetchRoute('/healthz')).status, 200);
  assert.equal((await fetchRoute('/readyz')).status, 200);
  assert.match(await (await fetchRoute('/arranger-demo/')).text(), /Ringo/);
  assert.equal((await fetchRoute('/arranger-demo/pitch.wasm')).headers.get('content-type'), 'application/wasm');
  assert.equal((await fetchRoute('/arranger-demo/pitch2.wasm')).status, 404);
  const config = await (await fetchRoute(`${API}/config`)).json();
  assert.equal(config.soundfont.sha256, soundfontSha256);
  assert.equal((await fetchRoute(config.soundfont.url)).status, 401);
  const { response, cookie } = await login();
  assert.match(response.headers.get('set-cookie'), /HttpOnly; SameSite=Lax/);
  const audio = await fetchRoute(config.soundfont.url, { headers: { cookie } });
  assert.deepEqual(Buffer.from(await audio.arrayBuffer()), asset);
  assert.match(audio.headers.get('cache-control'), /^private,/);
  const cached = await fetchRoute(config.soundfont.url, { headers: { cookie, 'if-none-match': audio.headers.get('etag') } });
  assert.equal(cached.status, 304);
});

test('enforces login, request origin and per-session job ownership', async t => {
  const { fetchRoute, login, submit, waitForJob } = await harness(t);
  assert.equal((await login('wrong')).response.status, 401);
  const crossOrigin = await fetchRoute(`${API}/session`, {
    method: 'POST', headers: { origin: 'http://somewhere.invalid', 'content-type': 'application/json' },
    body: JSON.stringify({ accessCode: ACCESS }),
  });
  assert.equal(crossOrigin.status, 403);
  const { cookie } = await login();
  const another = (await login()).cookie;
  const noAuth = await submit('', '84 BPM');
  assert.equal(noAuth.status, 401);
  const accepted = await submit(cookie, '84 BPM');
  assert.equal(accepted.status, 202);
  const { jobId } = await accepted.json();
  assert.equal((await fetchRoute(`${API}/arrangement/jobs/${jobId}`, { headers: { cookie: another } })).status, 404);
  const ready = await waitForJob(cookie, jobId);
  assert.equal(ready.status, 'ready', JSON.stringify(ready));
  assert.equal(ready.candidates.length, 3);
  assert.equal(ready.candidates[0].sessionPack.bpm, 84);
  const repeated = await submit(cookie, 'different input', 'request-1');
  assert.equal((await repeated.json()).jobId, jobId);
  const logout = await fetchRoute(`${API}/session`, { method: 'DELETE', headers: { origin: ORIGIN, cookie } });
  assert.equal(logout.status, 200);
  assert.equal((await fetchRoute(`${API}/arrangement/jobs/${jobId}`, { headers: { cookie } })).status, 401);
});

test('rejects malformed uploads and explicit BPM outside supported range before calling provider', async t => {
  let count = 0;
  const { login, submit } = await harness(t, apiFixture({ understand: async () => { count++; return null; } }));
  const { cookie } = await login();
  assert.equal((await submit(cookie, '')).status, 400);
  assert.equal((await submit(cookie, '25 BPM')).status, 400);
  assert.equal((await submit(cookie, '鼓'.repeat(2001))).status, 400);
  assert.equal((await submit(cookie, '', 'wrong-bytes', { bytes: Buffer.from('text'), mimeType: 'image/png' })).status, 415);
  assert.equal((await submit(cookie, '', 'too-big', { bytes: Buffer.alloc(8 * 1024 * 1024 + 1), mimeType: 'image/png' })).status, 413);
  assert.equal(count, 0);
});

test('sends image only to intent and makes one repair request for unusable drafts', async t => {
  let parsedImage = false;
  let attempts = 0;
  const { login, submit, waitForJob } = await harness(t, apiFixture({
    understand: async ({ image }) => {
      parsedImage = image.bytes.equals(png) && image.mimeType === 'image/png';
      return { summary: '轻鼓', bpm: 102 };
    },
    generate: async options => {
      assert.equal(options.image, undefined);
      assert.equal(options.intent.bpm, 96);
      attempts++;
      if (attempts === 1) return { candidates: [draft(102)] };
      assert.equal(options.errors.length, 1);
      return { candidates: [draft(96)] };
    },
  }));
  const { cookie } = await login();
  const response = await submit(cookie, '96 BPM', 'with-image', { bytes: png, mimeType: 'image/png' });
  assert.equal(response.status, 202);
  const complete = await waitForJob(cookie, (await response.json()).jobId);
  assert.equal(complete.status, 'ready', JSON.stringify(complete));
  assert.equal(complete.candidates.length, 1);
  assert.equal(attempts, 2);
  assert.equal(parsedImage, true);
});

test('enforces active slots and cancellation clears a slot while preserving terminal status', async t => {
  const { fetchRoute, login, submit, waitForJob } = await harness(t, apiFixture({
    understand: ({ signal }) => new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    }),
  }));
  const sessions = await Promise.all(Array.from({ length: 4 }, () => login()));
  const [first, second, third, fourth] = sessions.map(item => item.cookie);
  const response = await submit(first, '84 BPM', 'first');
  const { jobId } = await response.json();
  assert.equal(response.status, 202);
  assert.equal((await submit(second, '84 BPM', 'second')).status, 202);
  assert.equal((await submit(third, '84 BPM', 'third')).status, 202);
  assert.equal((await submit(first, '84 BPM', 'double')).status, 429);
  assert.equal((await submit(fourth, '84 BPM', 'fourth')).status, 429);
  const cancelled = await fetchRoute(`${API}/arrangement/jobs/${jobId}`, {
    method: 'DELETE', headers: { origin: ORIGIN, cookie: first },
  });
  assert.equal((await cancelled.json()).status, 'cancelled');
  assert.equal((await waitForJob(first, jobId)).status, 'cancelled');
  assert.equal((await submit(fourth, '84 BPM', 'fourth')).status, 202);
});

test('reserves one multipart reader per session and three globally before consuming uploads', async t => {
  const { holdUpload, login, submit } = await harness(t);
  const sessions = await Promise.all(Array.from({ length: 4 }, () => login()));
  const [first, second, third, fourth] = sessions.map(item => item.cookie);
  const holds = [];
  try {
    holds.push(await holdUpload(first, 'held-first'));
    const sameSession = await submit(first, '84 BPM', 'same-session');
    assert.equal(sameSession.status, 429);
    assert.equal((await sameSession.json()).error.code, 'UPLOAD_BUSY');
    holds.push(await holdUpload(second, 'held-second'));
    holds.push(await holdUpload(third, 'held-third'));
    const otherSession = await submit(fourth, '84 BPM', 'all-upload-slots-busy');
    assert.equal(otherSession.status, 429);
    assert.match(otherSession.headers.get('retry-after'), /^\d+$/);
    assert.equal((await otherSession.json()).error.code, 'UPLOAD_BUSY');

    holds[0].finish(false);
    // A parser error releases both the shared and per-session upload slots.
    assert.equal((await holds[0].response).status, 400);
    const accepted = await submit(first, '84 BPM', 'after-error');
    assert.equal(accepted.status, 202);
    const acceptedJob = await accepted.json();
    const repeated = await submit(first, '84 BPM', 'after-error');
    assert.equal((await repeated.json()).jobId, acceptedJob.jobId);

    holds[1].finish();
    assert.equal((await holds[1].response).status, 202);
    assert.equal((await submit(fourth, '84 BPM', 'after-peer')).status, 202);
  } finally {
    for (const hold of holds) hold.finish(false);
    await Promise.allSettled(holds.map(hold => hold.response));
  }
});

test('expires completed jobs and preserves hourly quota until its window expires', async t => {
  let clock = Date.now();
  const { fetchRoute, login, submit, waitForJob } = await harness(t, apiFixture(), { accountHourly: 1, retentionMs: 50 }, () => clock);
  const { cookie } = await login();
  const { jobId } = await (await submit(cookie, '84 BPM')).json();
  assert.equal((await waitForJob(cookie, jobId)).status, 'ready');
  clock += 55;
  assert.equal((await fetchRoute(`${API}/arrangement/jobs/${jobId}`, { headers: { cookie } })).status, 404);
  assert.equal((await submit(cookie, '84 BPM', 'try-again')).status, 429);
  clock += 60 * 60_000;
  assert.equal((await submit(cookie, '84 BPM', 'try-after-hour')).status, 202);
});

test('returns sanitized timeout and persists only known, anonymous PMF fields', async t => {
  const { fetchRoute, login, submit, waitForJob, directory, flushPmf } = await harness(t, apiFixture({
    understand: ({ signal }) => new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    }),
  }), { timeoutMs: 20 });
  const { cookie } = await login();
  const { jobId } = await (await submit(cookie, 'private input')).json();
  const failed = await waitForJob(cookie, jobId);
  assert.equal(failed.status, 'failed');
  assert.equal(failed.error.code, 'TASK_TIMEOUT');
  const postEvent = (name, trackId) => fetchRoute(`${API}/pmf/events`, {
    method: 'POST', headers: { origin: ORIGIN, cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ name, jobId, trackId, unnecessary: ACCESS }),
  });
  assert.equal((await postEvent('first_edit', 'melody')).status, 204);
  assert.equal((await postEvent('first_edit', 'secret track')).status, 400);
  assert.equal((await postEvent('arbitrary')).status, 400);
  await flushPmf();
  const log = await readFile(join(directory, 'pmf-events.jsonl'), 'utf8');
  assert.doesNotMatch(log, /private input|example-invite-password/);
  const events = log.trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(events.map(event => event.name), ['task_submitted', 'generation_failed', 'first_edit']);
  assert.equal(events[2].trackId, 'melody');
});

test('real model adapter uses native structured output modes and keeps image and key on correct boundaries', async () => {
  const calls = [];
  const provider = createDashScopeProvider({
    key: 'provider-fixture-key', baseUrl: 'https://workspace.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1',
  }, { fetchImpl: async (endpoint, options) => {
    calls.push({ endpoint, headers: options.headers, body: JSON.parse(options.body) });
    return Response.json({ model: 'qwen3.8-flash', choices: [{ finish_reason: 'stop', message: { content: '{}' } }] });
  } });
  await provider.understand({ text: '96 BPM', image: { bytes: png, mimeType: 'image/png' } });
  await provider.generate({ intent: { bpm: 96 }, shortlist: {}, count: 3 });
  await provider.understand({ text: '84 BPM' });
  const [understand, generate, textOnly] = calls;
  assert.equal(understand.endpoint, 'https://workspace.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1/chat/completions');
  assert.equal(understand.headers.authorization, 'Bearer provider-fixture-key');
  assert.match(understand.body.messages[1].content[0].image_url.url, /^data:image\/png;base64,/);
  assert.deepEqual(understand.body.response_format, { type: 'json_object' });
  assert.ok(understand.body.messages[0].content.includes(JSON.stringify(INTENT_SCHEMA)));
  assert.equal(generate.body.messages[1].content.includes('data:image'), false);
  assert.equal(generate.body.response_format.type, 'json_schema');
  assert.equal(textOnly.body.response_format.type, 'json_schema');
  assert.deepEqual(textOnly.body.response_format.json_schema.schema, INTENT_SCHEMA);
});

test('loads only coefficients matching the active feature version', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'ringo-weights-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, 'weights.json');
  const custom = { featureVersion: FEATURE_VERSION, rankerVersion: 'trained-1', coefficients: FIXED_WEIGHTS.coefficients };
  await writeFile(file, JSON.stringify(custom));
  assert.deepEqual(await loadDecisionWeights(file), custom);
  await writeFile(file, JSON.stringify({ ...custom, featureVersion: 100000 }));
  assert.equal(await loadDecisionWeights(file), FIXED_WEIGHTS);
  await writeFile(file, '{');
  assert.equal(await loadDecisionWeights(file), FIXED_WEIGHTS);
});
