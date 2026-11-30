const API = `${import.meta.env?.BASE_URL ?? '/arranger-demo/'}api/`;
const JOBS = 'arrangement/jobs';

export async function arrangementRequest(path, init) {
  const response = await fetch(API + path, { ...init, credentials: 'same-origin' });
  if (response.status === 204) return null;
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) {
    const error = new Error(data?.error?.message ?? '暂时无法连接 AI 服务，请重试。');
    error.status = response.status;
    throw error;
  }
  return data;
}

const json = (method, value) => ({
  method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value),
});
export const openArrangementSession = (accessCode, participantId) => arrangementRequest('session', json('POST', { accessCode, participantId }));
export function recordArrangementEvent(name, values = {}) {
  return arrangementRequest('pmf/events', json('POST', { name, ...values })).catch(() => {});
}

export function createArrangementRunner({ request = arrangementRequest, pollAfter = 700 } = {}) {
  let active = null;
  const cancel = () => {
    const previous = active;
    active = null;
    if (previous?.jobId) void request(`${JOBS}/${encodeURIComponent(previous.jobId)}`, { method: 'DELETE' }).catch(() => {});
    previous?.wake?.();
  };
  async function run({ text, file, onProgress }) {
    cancel();
    const entry = { jobId: null, wake: null };
    active = entry;
    const body = new FormData();
    body.set('requestId', globalThis.crypto.randomUUID());
    body.set('text', text.trim());
    if (file) body.set('image', file);
    try {
      let job = await request(JOBS, { method: 'POST', body });
      entry.jobId = job.jobId;
      if (entry !== active) {
        void request(`${JOBS}/${encodeURIComponent(entry.jobId)}`, { method: 'DELETE' }).catch(() => {});
        return null;
      }
      while (entry === active && !['ready', 'failed', 'cancelled'].includes(job.status)) {
        onProgress(job.status);
        await new Promise(resolve => {
          const timeout = setTimeout(resolve, pollAfter);
          entry.wake = () => { clearTimeout(timeout); resolve(); };
        });
        if (entry !== active) return null;
        job = await request(`${JOBS}/${encodeURIComponent(entry.jobId)}`);
      }
      if (entry !== active) return null;
      if (job.status === 'failed') throw new Error(job.error?.message ?? '这次未能生成编曲，请重试。');
      return job.status === 'ready' ? job : null;
    } catch (error) {
      if (entry === active) throw error;
      return null;
    } finally {
      if (entry === active) active = null;
    }
  }
  return { run, cancel };
}

export function validateArrangementInput(mode, text, file) {
  if (text.length > 2000) return '描述最多 2000 字。';
  if (mode === 'text') return text.trim() ? '' : '请输入音乐描述。';
  if (!file) return '请先选择一张图片。';
  if (!['image/jpeg', 'image/png'].includes(file.type)) return '请选择 JPEG 或 PNG。';
  return file.size > 8 * 1024 * 1024 ? '图片最多 8 MB。' : '';
}
