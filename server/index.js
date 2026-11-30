import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { CATALOG_VERSION, SOUNDFONT_SHA256 } from '../shared/arrangement/catalog.js';
import { serverConfig } from './config.js';
import { verifySoundfont, serveSoundfont, serveStatic } from './assets.js';
import { createDashScopeProvider } from './dashscope.js';
import { loadDecisionWeights } from './weights.js';
import { createSessions } from './session.js';
import { createArrangementJobs, RequestError } from './jobs.js';
import { readArrangementForm, readJson } from './requestBody.js';
import { clientPmfEvent, createPmfRecorder } from './pmf.js';

const API = '/arranger-demo/api';
const JOBS = `${API}/arrangement/jobs`;
const SESSION = `${API}/session`;
const WRITE_METHODS = new Set(['POST', 'DELETE']);
const READ_METHODS = new Set(['GET', 'HEAD']);
const MAX_PENDING_UPLOADS = 3;

function json(response, status, body, headers = {}) {
  response.writeHead(status, { 'cache-control': 'no-store', 'content-type': 'application/json; charset=utf-8', ...headers });
  response.end(JSON.stringify(body));
}

function sessionView(session) {
  return session
    ? { authenticated: true, participantId: session.participantId, expiresAt: session.expiresAt }
    : { authenticated: false };
}

function checkOrigin(request, config) {
  const origin = request.headers.origin;
  if (config.origin && origin === config.origin) return;
  // Development uses a fixed loopback proxy. Direct localhost production-build checks use the same rule.
  if (!config.origin && !config.production && typeof origin === 'string'
    && /^http:\/\/(?:localhost|127\.0\.0\.1):\d+$/.test(origin)) return;
  throw new RequestError(403, 'ORIGIN_DENIED', '请从 Ringo 页面发起请求。');
}

function requestFailure(response, error, log) {
  if (response.destroyed) return;
  if (response.headersSent) { response.destroy(); return; }
  if (error instanceof RequestError) {
    json(response, error.status, { error: { code: error.code, message: error.message } }, error.headers);
  } else {
    log({ event: 'server_error' });
    json(response, 500, { error: { code: 'SERVER_ERROR', message: '服务暂时不可用，请稍后重试。' } });
  }
}

export async function createRingoServer({
  config = serverConfig(), provider, now = Date.now, jobOptions = {},
  log = detail => console.log(JSON.stringify(detail)),
  soundfontSha256 = SOUNDFONT_SHA256,
} = {}) {
  const model = provider ?? createDashScopeProvider(config.provider);
  const sessions = createSessions(config.accessCode, { production: config.production, now });
  const weights = await loadDecisionWeights(config.weightsPath, log);
  const asset = verifySoundfont(config.soundfontPath, soundfontSha256, log);
  const assetUrl = `${API}/assets/soundfont/${soundfontSha256}.sf2`;
  const pmf = createPmfRecorder(config.dataDirectory, log);
  const jobs = createArrangementJobs({ provider: model, weights, now, log, pmf: event => pmf.record(event), ...jobOptions });
  const pendingUploads = new Set();

  async function submitJob(request, session) {
    if (pendingUploads.size >= MAX_PENDING_UPLOADS || pendingUploads.has(session.id)) {
      throw new RequestError(429, 'UPLOAD_BUSY', '当前上传请求较多，请稍后重试。', { 'retry-after': '2' });
    }
    pendingUploads.add(session.id);
    try {
      return jobs.start(session, await readArrangementForm(request));
    } finally {
      pendingUploads.delete(session.id);
    }
  }

  async function routeApi(request, response, path) {
    const method = request.method;
    if (WRITE_METHODS.has(method)) checkOrigin(request, config);
    if (path === `${API}/config` && method === 'GET') {
      json(response, 200, {
        authenticationRequired: true,
        catalogVersion: CATALOG_VERSION,
        modelReady: model.ready,
        soundfont: await asset ? { sha256: soundfontSha256, url: assetUrl } : null,
      });
      return;
    }
    const session = sessions.get(request);
    if (path === SESSION) {
      if (method === 'GET') {
        json(response, 200, sessionView(session));
        return;
      }
      if (method === 'POST') {
        const data = await readJson(request);
        const loggedIn = sessions.login({ code: data.accessCode, participantId: data.participantId });
        json(response, 200, sessionView(loggedIn.session), { 'set-cookie': loggedIn.cookie });
        return;
      }
      if (method === 'DELETE') {
        if (session) jobs.abortAll(session.id);
        json(response, 200, sessionView(null), { 'set-cookie': sessions.logout(request) });
        return;
      }
    }
    if (!session) {
      request.resume();
      throw new RequestError(401, 'AUTH_REQUIRED', '请输入受邀访问口令。');
    }
    if (path === JOBS && method === 'POST') {
      json(response, 202, await submitJob(request, session));
      return;
    }
    if (path.startsWith(`${JOBS}/`)) {
      const id = path.slice(JOBS.length + 1);
      if (/^[a-f0-9-]{36}$/i.test(id) && READ_METHODS.has(method)) {
        json(response, 200, jobs.get(session, id));
        return;
      }
      if (/^[a-f0-9-]{36}$/i.test(id) && method === 'DELETE') {
        json(response, 200, jobs.cancel(session, id));
        return;
      }
    }
    if (path === assetUrl && READ_METHODS.has(method)) {
      await serveSoundfont(request, response, await asset);
      return;
    }
    if (path === `${API}/pmf/events` && method === 'POST') {
      const data = await readJson(request);
      const event = clientPmfEvent(data, session, now);
      const cutoff = now() - 60 * 60_000;
      const recent = (session.pmf ?? []).filter(at => at > cutoff);
      if (recent.length >= 120) throw new RequestError(429, 'EVENT_LIMIT', '试用事件暂时超过限额。');
      recent.push(now());
      session.pmf = recent;
      pmf.record(event);
      response.writeHead(204, { 'cache-control': 'no-store' });
      response.end();
      return;
    }
    throw new RequestError(404, 'NOT_FOUND', '此地址不存在。');
  }

  async function handleRequest(request, response) {
    response.setHeader('x-content-type-options', 'nosniff');
    response.setHeader('referrer-policy', 'same-origin');
    try {
      const path = new URL(request.url, 'http://ringo.internal').pathname;
      if (READ_METHODS.has(request.method) && path === '/healthz') {
        json(response, 200, { status: 'ok' });
        return;
      }
      if (READ_METHODS.has(request.method) && path === '/readyz') {
        const checks = { model: model.ready, access: Boolean(config.accessCode), soundfont: Boolean(await asset) };
        const ready = Object.values(checks).every(Boolean);
        json(response, ready ? 200 : 503, { status: ready ? 'ready' : 'unavailable', checks });
        return;
      }
      if (path === API || path.startsWith(`${API}/`)) {
        await routeApi(request, response, path);
        return;
      }
      if (READ_METHODS.has(request.method) && await serveStatic(request, response, path, config.distDirectory)) return;
      throw new RequestError(404, 'NOT_FOUND', '此地址不存在。');
    } catch (error) {
      request.resume();
      requestFailure(response, error, log);
    }
  }
  const server = createServer(handleRequest);
  server.requestTimeout = 30_000;
  server.headersTimeout = 15_000;
  server.once('close', () => { jobs.abortAll(); });
  return { server, handleRequest, stopJobs: jobs.abortAll, flushPmf: pmf.flush };
}

async function start() {
  const config = serverConfig();
  const { server, stopJobs, flushPmf } = await createRingoServer({ config });
  server.listen(config.port, config.host, () => console.log(JSON.stringify({ event: 'server_listening', port: config.port })));
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.once(signal, () => {
      stopJobs();
      server.close(() => { void flushPmf(); });
    });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  start().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
