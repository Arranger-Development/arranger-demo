import { createSoundFontQueue, createSoundFontSynth, soundFontOutputBuffers } from './synth.js';

class RingoSoundFontProcessor extends globalThis.AudioWorkletProcessor {
  constructor() {
    super();
    this.scratch = soundFontOutputBuffers();
    this.port.onmessage = async ({ data }) => {
      try {
        if (data.kind === 'load') {
          this.queue = createSoundFontQueue(await createSoundFontSynth(data.bytes, globalThis.sampleRate));
          this.port.postMessage({ kind: 'ready' });
        } else if (data.kind === 'note') this.queue?.note(data.channel, data.trigger);
        else if (data.kind === 'stop') this.queue?.stop(data.channel, data.frame);
      } catch (error) {
        this.queue = null;
        this.port.postMessage({ kind: 'error', message: error.message });
      }
    };
  }

  process(_, outputs) {
    if (!this.queue) return true;
    const count = outputs[0]?.[0]?.length ?? 0;
    if (!count) return true;
    for (let index = 0; index < this.scratch.length; index += 1) {
      this.scratch[index][0].fill(0);
      this.scratch[index][1].fill(0);
    }
    try {
      this.queue.render(globalThis.currentFrame, this.scratch, count);
      outputs.forEach((output, index) => output.forEach((buffer, channel) => {
        buffer.set(this.scratch[index][channel].subarray(0, count));
      }));
    } catch (error) {
      this.queue = null;
      this.port.postMessage({ kind: 'error', message: error.message });
    }
    return true;
  }
}

globalThis.registerProcessor('ringo-soundfont', RingoSoundFontProcessor);
