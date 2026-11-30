import { appendFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { RequestError } from './jobs.js';
import { ROLES } from '../shared/arrangement/catalog.js';

const CLIENT_EVENTS = new Set(['preview_started', 'use_succeeded', 'first_edit', 'return']);

export function createPmfRecorder(directory, log) {
  const file = directory ? join(directory, 'pmf-events.jsonl') : null;
  let queue = Promise.resolve();
  return {
    record(event) {
      if (!file) return;
      const row = `${JSON.stringify(event)}\n`;
      queue = queue.then(async () => {
        await mkdir(directory, { recursive: true, mode: 0o700 });
        await appendFile(file, row, { encoding: 'utf8', mode: 0o600 });
      }).catch(() => log({ event: 'pmf_write_failed' }));
    },
    flush() { return queue; },
  };
}

export function clientPmfEvent({ name, jobId, candidateId, trackId }, session, now) {
  if (!CLIENT_EVENTS.has(name) || name !== 'return' && typeof jobId !== 'string'
    || jobId != null && !/^[a-f0-9-]{36}$/i.test(jobId)
    || trackId != null && (name !== 'first_edit' || !ROLES.includes(trackId))
    || candidateId != null && (typeof candidateId !== 'string' || !/^[\w.:-]{1,160}$/.test(candidateId))) {
    throw new RequestError(400, 'INVALID_EVENT', '试用事件格式不正确。');
  }
  return {
    name, participantId: session.participantId, at: now(),
    ...(jobId ? { jobId } : {}), ...(candidateId ? { candidateId } : {}), ...(trackId ? { trackId } : {}),
  };
}
