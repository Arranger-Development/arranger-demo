import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { RequestError } from './jobs.js';

const COOKIE_NAME = 'ringo_session';
const SESSION_MS = 12 * 60 * 60_000;
const LOGIN_PERIOD = 60_000;
const VALID_ID = /^[\w-]{8,80}$/;

const digest = secret => createHash('sha256').update(secret, 'utf8').digest();

function tokenFrom(request) {
  const cookie = request.headers.cookie?.split(';').map(value => value.trim())
    .find(value => value.startsWith(`${COOKIE_NAME}=`));
  const token = cookie?.slice(COOKIE_NAME.length + 1);
  return token && /^[a-f0-9]{64}$/.test(token) ? token : null;
}

export function createSessions(accessCode, { production, now = Date.now } = {}) {
  const sessions = new Map();
  let rejected = [];
  const expected = digest(accessCode);

  function prune() {
    const at = now();
    for (const [id, session] of sessions) if (session.expiresAt <= at) sessions.delete(id);
    rejected = rejected.filter(value => at - value < LOGIN_PERIOD);
  }

  function cookie(id, age) {
    return `${COOKIE_NAME}=${id}; Path=/arranger-demo/; Max-Age=${age}; HttpOnly; SameSite=Lax${production ? '; Secure' : ''}`;
  }

  return {
    get(request) {
      const id = tokenFrom(request);
      const session = id && sessions.get(id);
      if (session && session.expiresAt <= now()) {
        sessions.delete(id);
        return null;
      }
      return session || null;
    },
    login({ code, participantId }) {
      prune();
      if (!accessCode) throw new RequestError(503, 'DEMO_UNAVAILABLE', '受邀演示尚未配置。');
      if (rejected.length >= 30 || sessions.size >= 1000) {
        throw new RequestError(429, 'LOGIN_LIMIT', '尝试次数过多，请稍后再试。', { 'retry-after': '60' });
      }
      if (typeof code !== 'string' || !timingSafeEqual(digest(code), expected)) {
        rejected.push(now());
        throw new RequestError(401, 'ACCESS_DENIED', '口令不正确。');
      }
      const id = randomBytes(32).toString('hex');
      const session = {
        id, expiresAt: now() + SESSION_MS,
        participantId: typeof participantId === 'string' && VALID_ID.test(participantId)
          ? participantId : randomBytes(16).toString('hex'),
      };
      sessions.set(id, session);
      return { session, cookie: cookie(id, SESSION_MS / 1000) };
    },
    logout(request) {
      const id = tokenFrom(request);
      if (id) sessions.delete(id);
      return cookie('', 0);
    },
  };
}
