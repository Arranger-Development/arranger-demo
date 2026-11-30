import { randomUUID } from 'node:crypto';
import { generateArrangement } from './generate.js';
import { ProviderError } from './dashscope.js';

const HOUR = 60 * 60_000;
const DONE = new Set(['ready', 'failed', 'cancelled']);

export class RequestError extends Error {
  constructor(status, code, message, headers = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.headers = headers;
  }
}

const jobLimitError = () => new RequestError(429, 'TASK_LIMIT', '当前生成次数已达上限，请稍后重试。', { 'retry-after': '60' });

export function createArrangementJobs({
  provider, weights, pmf = () => {}, log = () => {}, now = Date.now,
  timeoutMs = 180_000, retentionMs = 30 * 60_000,
  accountConcurrent = 1, globalConcurrent = 3, accountHourly = 10, globalHourly = 30,
}) {
  const jobs = new Map();
  let accepted = [];

  function prune() {
    const timestamp = now();
    accepted = accepted.filter(item => timestamp - item.at < HOUR);
    for (const job of jobs.values()) {
      if (!job.active && job.finishedAt != null && timestamp - job.finishedAt >= retentionMs) jobs.delete(job.jobId);
    }
  }

  function transition(job, status) {
    if (DONE.has(job.status)) return false;
    job.status = status;
    job.updatedAt = now();
    if (DONE.has(status)) job.finishedAt = job.updatedAt;
    return true;
  }

  function event(job, name, extra = {}) {
    pmf({ name, jobId: job.jobId, participantId: job.participantId, mode: job.mode, at: now(), ...extra });
  }

  function view(job) {
    return {
      jobId: job.jobId, status: job.status, createdAt: job.createdAt, updatedAt: job.updatedAt,
      ...(job.status === 'ready' ? { intent: job.intent, candidates: job.candidates, rankerVersion: weights.rankerVersion } : {}),
      ...(job.error ? { error: job.error } : {}),
    };
  }

  async function run(job, input) {
    const signal = job.controller.signal;
    const timeout = setTimeout(() => {
      const error = new ProviderError('TASK_TIMEOUT', '生成超时，请重试。');
      if (transition(job, 'failed')) {
        job.error = { code: error.code, message: error.message };
        event(job, 'generation_failed', { code: error.code, elapsedMs: now() - job.createdAt });
      }
      job.controller.abort(error);
    }, timeoutMs);
    timeout.unref?.();

    const report = detail => log({ event: 'provider_request', jobId: job.jobId, ...detail });
    try {
      const { intent, candidates } = await generateArrangement({
        provider, weights, ...input, signal, jobId: job.jobId, report,
        onStage: status => transition(job, status),
      });
      signal.throwIfAborted();
      if (transition(job, 'ready')) {
        job.intent = intent;
        job.candidates = candidates;
        event(job, 'generation_ready', { candidateCount: candidates.length, elapsedMs: now() - job.createdAt });
      }
    } catch (error) {
      if (transition(job, 'failed')) {
        job.error = error instanceof ProviderError ? { code: error.code, message: error.message }
          : { code: 'TASK_FAILED', message: '生成失败，请稍后重试。' };
        event(job, 'generation_failed', { code: job.error.code, elapsedMs: now() - job.createdAt });
      }
    } finally {
      clearTimeout(timeout);
      job.active = false;
      prune();
    }
  }

  function cancelJob(job) {
    if (!transition(job, 'cancelled')) return;
    job.controller.abort(new ProviderError('TASK_CANCELLED', '任务已取消。'));
    event(job, 'generation_cancelled', { elapsedMs: now() - job.createdAt });
  }

  function find(session, id) {
    prune();
    const job = jobs.get(id);
    if (!job || job.owner !== session.id) throw new RequestError(404, 'TASK_NOT_FOUND', '任务不存在或已经过期。');
    return job;
  }

  return {
    start(session, input) {
      prune();
      for (const job of jobs.values()) {
        if (job.owner === session.id && job.requestId === input.requestId) return view(job);
      }
      if (!provider.ready) throw new RequestError(503, 'MODEL_UNAVAILABLE', '生成服务暂未配置。');
      const active = Array.from(jobs.values()).filter(job => job.active);
      const accountActive = active.filter(job => job.owner === session.id).length;
      if (active.length >= globalConcurrent || accountActive >= accountConcurrent
        || accepted.length >= globalHourly || accepted.filter(item => item.owner === session.id).length >= accountHourly) {
        throw jobLimitError();
      }
      const at = now();
      const job = {
        jobId: randomUUID(), requestId: input.requestId, owner: session.id, participantId: session.participantId,
        mode: input.image ? 'image' : 'text', status: 'understanding', active: true, controller: new AbortController(),
        createdAt: at, updatedAt: at,
      };
      jobs.set(job.jobId, job);
      accepted.push({ owner: session.id, at });
      event(job, 'task_submitted');
      void run(job, input);
      return view(job);
    },
    get(session, id) {
      return view(find(session, id));
    },
    cancel(session, id) {
      const job = find(session, id);
      cancelJob(job);
      return view(job);
    },
    abortAll(owner) {
      for (const job of jobs.values()) {
        if (!owner || job.owner === owner) cancelJob(job);
      }
    },
  };
}
