import { SoundBankLoader, SpessaSynthProcessor } from 'spessasynth_core';
import { SOUNDFONT_QUANTUM, SOUNDFONT_TRACK_LIMIT } from './events.js';

const patchKey = (bank, program) => bank * 128 + program;

export async function createSoundFontSynth(bytes, sampleRate) {
  const bank = SoundBankLoader.fromArrayBuffer(bytes);
  const synth = new SpessaSynthProcessor(sampleRate);
  await Promise.all([synth.ready, bank.ready]);
  synth.soundBankManager.addSoundBank(bank, 'ringo');
  synth.setSystemParameter('effectsEnabled', false);
  const patches = new Map(bank.presets.map(preset => [
    patchKey(preset.isGMGSDrum ? 128 : preset.bankMSB, preset.program), preset,
  ]));
  return { synth, patches };
}

function compareEvents(a, b) {
  return a.frame - b.frame || a.priority - b.priority || a.sequence - b.sequence;
}

export function createSoundFontQueue({ synth, patches }) {
  const events = [];
  const channelPatches = new Map();
  const voices = Array.from({ length: SOUNDFONT_TRACK_LIMIT }, () => new Map());
  const scratchLeft = new Float32Array(SOUNDFONT_QUANTUM);
  const scratchRight = new Float32Array(SOUNDFONT_QUANTUM);
  let sequence = 0;

  function push(event) {
    let low = 0;
    let high = events.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (compareEvents(event, events[middle]) < 0) high = middle;
      else low = middle + 1;
    }
    events.splice(low, 0, event);
  }

  function release(channel) {
    synth.midiChannels[channel].stopAllNotes(true);
    voices[channel].clear();
  }

  function dispatch(event) {
    if (event.kind === 'stop') {
      if (event.channel === null) voices.forEach((_, channel) => release(channel));
      else release(event.channel);
      return;
    }

    const { channel, notes, kind, token } = event;
    const active = voices[channel];
    if (kind === 'off') {
      for (const note of notes) {
        if (active.get(note) !== token) continue;
        synth.noteOff(channel, note);
        active.delete(note);
      }
      return;
    }

    const patch = patches.get(patchKey(event.bank, event.program));
    if (!patch) throw new Error(`SoundFont 预置不存在（${event.bank}/${event.program}）。`);
    if (channelPatches.get(channel) !== patch) {
      release(channel);
      const midiChannel = synth.midiChannels[channel];
      midiChannel.setDrums(event.bank === 128);
      midiChannel.preset = patch;
      if (midiChannel.preset !== patch) throw new Error('SoundFont 预置选择失败。');
      channelPatches.set(channel, patch);
    }
    for (const note of notes) {
      if (active.has(note)) synth.noteOff(channel, note);
      synth.noteOn(channel, note, event.velocity);
      active.set(note, token);
    }
  }

  return {
    note(channel, trigger) {
      const token = ++sequence;
      push({ ...trigger, channel, kind: 'on', priority: 1, sequence: token, token });
      push({ channel, notes: trigger.notes, frame: trigger.endFrame, kind: 'off', priority: 0, sequence: token, token });
    },

    stop(channel, frame) {
      for (let index = events.length - 1; index >= 0; index -= 1) {
        const event = events[index];
        if (event.frame >= frame && (channel === null || event.channel === channel)) events.splice(index, 1);
      }
      push({ channel, frame, kind: 'stop', priority: -1, sequence: ++sequence });
    },

    render(frame, channelOutputs, count = SOUNDFONT_QUANTUM) {
      let offset = 0;
      while (offset < count) {
        while (events[0]?.frame <= frame + offset) dispatch(events.shift());
        const length = Math.min(count - offset, events.length ? events[0].frame - frame - offset : count);
        scratchLeft.fill(0, offset, offset + length);
        scratchRight.fill(0, offset, offset + length);
        synth.process(scratchLeft, scratchRight, offset, length, channelOutputs);
        offset += length;
      }
    },
  };
}

export function soundFontOutputBuffers() {
  return Array.from({ length: SOUNDFONT_TRACK_LIMIT }, () => [
    new Float32Array(SOUNDFONT_QUANTUM), new Float32Array(SOUNDFONT_QUANTUM),
  ]);
}
