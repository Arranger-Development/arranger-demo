import { loadSoundFontBytes } from './bank.js';
import { SOUNDFONT_TRACK_LIMIT, soundFontTrigger } from './events.js';

const moduleLoads = new WeakMap();

function addSoundFontModule(context) {
  if (!moduleLoads.has(context)) {
    const promise = import('./workletUrl.js')
      .then(({ default: url }) => context.audioWorklet.addModule(url))
      .catch((error) => {
        moduleLoads.delete(context);
        throw error;
      });
    moduleLoads.set(context, promise);
  }
  return moduleLoads.get(context);
}

export async function createRealtimeSoundFont(context, { connectTrack, onError, createWorkletNode } = {}) {
  if (!context?.audioWorklet || !createWorkletNode && !globalThis.AudioWorkletNode) {
    throw new Error('此浏览器无法加载实时 SoundFont 音源。');
  }
  const [, bytes] = await Promise.all([addSoundFontModule(context), loadSoundFontBytes()]);
  const newNode = createWorkletNode ?? ((name, options) => new AudioWorkletNode(context, name, options));
  const node = newNode('ringo-soundfont', {
    numberOfInputs: 0,
    numberOfOutputs: SOUNDFONT_TRACK_LIMIT,
    outputChannelCount: Array(SOUNDFONT_TRACK_LIMIT).fill(2),
  });

  let ready = false;
  const tracks = new Map();
  try {
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('SoundFont 播放器加载超时。')), 30000);
      function fail(error) {
        clearTimeout(timeout);
        if (ready) {
          ready = false;
          node.port.close();
          node.disconnect();
          tracks.clear();
          onError?.(error);
        } else reject(error);
      }
      node.addEventListener('processorerror', () => fail(new Error('SoundFont 播放器启动失败。')));
      node.port.onmessage = ({ data }) => {
        if (data.kind === 'error') fail(new Error(data.message));
        else if (data.kind === 'ready') {
          clearTimeout(timeout);
          ready = true;
          resolve();
        }
      };
      const copy = bytes.slice(0);
      node.port.postMessage({ kind: 'load', bytes: copy }, [copy]);
    });
  } catch (error) {
    node.port.close();
    node.disconnect();
    throw error;
  }

  return {
    trigger(event, time, bpm) {
      if (!ready) return false;
      const trigger = soundFontTrigger(event, time, bpm, context.sampleRate);
      if (!trigger) return false;
      const trackId = event.trackId ?? event.type;
      if (!tracks.has(trackId)) {
        const occupied = new Set([...tracks.values()].map(({ channel }) => channel));
        const channel = Array.from({ length: SOUNDFONT_TRACK_LIMIT }, (_, index) => index)
          .find(index => !occupied.has(index));
        if (channel == null) return false;
        const output = context.createGain();
        node.connect(output, channel);
        tracks.set(trackId, { channel, output });
      }
      const { channel, output } = tracks.get(trackId);
      connectTrack?.(output, trackId, time);
      node.port.postMessage({ kind: 'note', channel, trigger });
      return true;
    },

    stop(time, trackId) {
      if (!ready || trackId != null && !tracks.has(trackId)) return;
      node.port.postMessage({
        kind: 'stop',
        frame: Math.max(0, Math.round(time * context.sampleRate)),
        channel: trackId == null ? null : tracks.get(trackId).channel,
      });
    },

    refreshTrack(trackId, time) {
      const target = tracks.get(trackId);
      if (ready && target) connectTrack?.(target.output, trackId, time);
    },

    removeTrack(trackId, time) {
      const target = tracks.get(trackId);
      if (!ready || !target) return;
      this.stop(time, trackId);
      node.disconnect(target.output, target.channel);
      target.output.disconnect();
      tracks.delete(trackId);
    },
  };
}
