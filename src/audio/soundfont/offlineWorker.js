import { createSoundFontQueue, createSoundFontSynth, soundFontOutputBuffers } from './synth.js';
import { SOUNDFONT_QUANTUM } from './events.js';

let queue;
let trackIds;
let cursor = 0;
const outputs = soundFontOutputBuffers();

self.onmessage = async ({ data }) => {
  const { id, kind } = data;
  try {
    if (kind === 'load') {
      queue = createSoundFontQueue(await createSoundFontSynth(data.bytes, data.sampleRate));
      trackIds = data.trackIds;
      cursor = 0;
      data.events.forEach(({ channel, trigger }) => queue.note(channel, trigger));
      self.postMessage({ id });
      return;
    }
    if (kind !== 'render' || data.start !== cursor || !queue) throw new Error('离线 SoundFont 渲染区间无效。');
    const channels = trackIds.map(trackId => ({
      trackId, left: new Float32Array(data.count), right: new Float32Array(data.count),
    }));
    for (let offset = 0; offset < data.count; offset += SOUNDFONT_QUANTUM) {
      const length = Math.min(SOUNDFONT_QUANTUM, data.count - offset);
      outputs.forEach(output => output.forEach(channel => channel.fill(0, 0, length)));
      queue.render(cursor + offset, outputs, length);
      channels.forEach(({ left, right }, channel) => {
        left.set(outputs[channel][0].subarray(0, length), offset);
        right.set(outputs[channel][1].subarray(0, length), offset);
      });
    }
    cursor += data.count;
    self.postMessage({ id, channels }, channels.flatMap(({ left, right }) => [left.buffer, right.buffer]));
  } catch (error) {
    self.postMessage({ id, error: error.message });
  }
};
