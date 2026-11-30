import test from 'node:test';
import assert from 'node:assert/strict';
import { SOUNDFONT_TIMBRES } from '../shared/arrangement/catalog.js';
import { createMatrixPlaybackAdapter } from '../src/audio/matrixPlaybackAdapter.js';
import { soundFontTrigger } from '../src/audio/soundfont/events.js';
import { createSoundFontQueue, soundFontOutputBuffers } from '../src/audio/soundfont/synth.js';
import { createMidiFile } from '../src/export/midiFile.js';

function fakeSynth() {
  const calls = [];
  let frame = 0;
  const synth = {
    midiChannels: Array.from({ length: 16 }, (_, channel) => ({
      preset: null, setDrums() {},
      stopAllNotes() { calls.push(['stop', frame, channel]); },
    })),
    noteOn(channel, note) { calls.push(['on', frame, channel, note]); },
    noteOff(channel, note) { calls.push(['off', frame, channel, note]); },
    process(_left, _right, _offset, count) { frame += count; },
  };
  const patches = new Map([[0, { name: 'Grand Piano' }]]);
  return { calls, synth, patches };
}

test('SoundFont stop removes old future events and preserves the other channel', () => {
  const state = fakeSynth();
  const queue = createSoundFontQueue(state);
  const trigger = (notes, frame, endFrame) => ({ bank: 0, program: 0, notes, velocity: 127, frame, endFrame });
  queue.note(0, trigger([60], 5, 40));
  queue.note(1, trigger([48], 10, 35));
  queue.note(0, trigger([72], 28, 40));
  queue.stop(0, 20);
  queue.note(0, trigger([64], 20, 25));
  queue.render(0, soundFontOutputBuffers());
  assert.deepEqual(state.calls.filter(([kind]) => kind !== 'stop'), [
    ['on', 5, 0, 60], ['on', 10, 1, 48],
    ['on', 20, 0, 64], ['off', 25, 0, 64], ['off', 35, 1, 48],
  ]);
});

test('a stale Note Off cannot stop a newer use of the same MIDI key', () => {
  const state = fakeSynth();
  const queue = createSoundFontQueue(state);
  const trigger = { bank: 0, program: 0, notes: [60], velocity: 127 };
  queue.note(0, { ...trigger, frame: 4, endFrame: 20 });
  queue.note(0, { ...trigger, frame: 8, endFrame: 30 });
  queue.render(0, soundFontOutputBuffers());
  assert.deepEqual(state.calls.filter(([kind]) => kind !== 'stop'), [
    ['on', 4, 0, 60], ['off', 8, 0, 60], ['on', 8, 0, 60], ['off', 30, 0, 60],
  ]);
});

test('SoundFont trigger preserves SFX key, velocity and note duration', () => {
  assert.equal(soundFontTrigger({ timbreId: 'gs-kit-56', instrument: 'kick' }, 0, 120, 44100), null);
  assert.deepEqual(soundFontTrigger({
    timbreId: 'gs-kit-56', instrument: 'midi:39', velocity: 0.5, durationSteps: 2,
  }, 0.01, 120, 44100), {
    bank: 128, program: 56, notes: [39], frame: 441, endFrame: 11466, velocity: 64,
  });
  assert.equal(SOUNDFONT_TIMBRES.length, 287);
});

const matrixForKit = timbreId => ({
  drums: [[{ instruments: ['midi:39'], requestedTimbreId: timbreId, drumHits: [
    { instrument: 'midi:39', midiKey: 39, offsetSteps: 0, durationSteps: 1, velocity: 0.5 },
  ] }]],
});

test('matrix and MIDI export preserve drum key and use the requested SoundFont bank', () => {
  for (const [timbre, patch, note] of [
    ['gs-kit-56', [0xc9, 56], [0x99, 39, 64]],
    ['gs-120-56', [0xb0, 0, 120, 0, 0xb0, 32, 0, 0, 0xc0, 56], [0x90, 39, 64]],
  ]) {
    const matrix = matrixForKit(timbre);
    const result = createMatrixPlaybackAdapter(matrix).getEventsForStep(0, 0);
    assert.equal(result.length, 1);
    assert.equal(result[0].midiKey, 39);
    assert.equal(result[0].timbreId, timbre);
    const midi = Buffer.from(createMidiFile({ matrix, trackOrder: ['drums'], bpm: 120 }));
    assert(midi.includes(Buffer.from(patch)));
    assert(midi.includes(Buffer.from(note)));
    assert(!midi.includes(Buffer.from([0xb9, 0, 128])));
  }
});
