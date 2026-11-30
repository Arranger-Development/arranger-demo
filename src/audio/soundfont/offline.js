import { loadSoundFontBytes } from './bank.js';
import { SOUNDFONT_TRACK_LIMIT, soundFontTrigger } from './events.js';

export async function createOfflineSoundFont(events, bpm, sampleRate, getEventTime, signal) {
  signal?.throwIfAborted();
  if (!events.length) return null;
  const trackIds = [...new Set(events.map(({ trackId }) => trackId))];
  if (trackIds.length > SOUNDFONT_TRACK_LIMIT) throw new Error('SoundFont 导出支持最多 16 个音轨。');
  const triggers = events.map((event) => {
    const trigger = soundFontTrigger(event, getEventTime(event, bpm), bpm, sampleRate);
    if (!trigger) throw new Error(`音轨 ${event.trackId} 包含当前 SoundFont 无法播放的音符。`);
    return { channel: trackIds.indexOf(event.trackId), trigger };
  });
  const bytes = (await loadSoundFontBytes()).slice(0);
  signal?.throwIfAborted();
  const worker = new Worker(new URL('./offlineWorker.js', import.meta.url), { type: 'module' });
  const requests = new Map();
  let requestId = 0;
  let failure;
  function dispose(error = new Error('离线 SoundFont 已停止。')) {
    if (failure) return;
    failure = error;
    signal?.removeEventListener('abort', abort);
    worker.terminate();
    requests.forEach(({ reject }) => reject(error));
    requests.clear();
  }
  function abort() {
    dispose(signal.reason ?? new DOMException('导出已取消', 'AbortError'));
  }
  function send(message, transfers) {
    if (failure) return Promise.reject(failure);
    return new Promise((resolve, reject) => {
      const id = ++requestId;
      requests.set(id, { resolve, reject });
      try {
        worker.postMessage({ ...message, id }, transfers ?? []);
      } catch (error) {
        requests.delete(id);
        reject(error);
      }
    });
  }
  worker.onmessage = ({ data }) => {
    const pending = requests.get(data.id);
    if (!pending) return;
    requests.delete(data.id);
    if (data.error) pending.reject(new Error(data.error));
    else pending.resolve(data.channels);
  };
  worker.onerror = () => dispose(new Error('离线 SoundFont 渲染失败。'));
  signal?.addEventListener('abort', abort, { once: true });
  try {
    await send({ kind: 'load', bytes, sampleRate, trackIds, events: triggers }, [bytes]);
  } catch (error) {
    dispose(error);
    throw error;
  }
  return {
    render: (start, count) => send({ kind: 'render', start, count }),
    dispose,
  };
}
