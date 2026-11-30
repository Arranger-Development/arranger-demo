import test from 'node:test';
import assert from 'node:assert/strict';
import AudioEngine from '../src/audio/AudioEngine.js';
import { AUDIO_STATUSES } from '../src/audio/audioStatus.js';
import { getTimbre, permitsPitchedKey } from '../shared/arrangement/catalog.js';

function previewEngine() {
  const engine = new AudioEngine({ immediate: () => 5 });
  engine.startAudio = async () => AUDIO_STATUSES.READY;
  return engine;
}

test('the chooser auditions exact SoundFont patches and stops only its preview channel', async () => {
  const engine = previewEngine();
  const notes = [];
  const stopped = [];
  engine.prepareSoundFont = async () => true;
  engine.soundFont = {
    trigger(event, time) { notes.push({ ...event, time }); return true; },
    stop(time, trackId) { stopped.push({ time, trackId }); },
  };

  assert.equal(await engine.previewJamTimbre('gs-120-56', 'drums'), true);
  assert.deepEqual(notes.map(note => note.midiKey), [39, 40, 41]);
  assert.ok(notes.every(note => note.timbreId === 'gs-120-56'));
  assert.ok(notes[1].time > notes[0].time);
  assert.equal(await engine.previewJamTimbre('gs-kit-56', 'drums', { midiKey: 77 }), true);
  assert.equal(notes.at(-1).midiKey, 77);
  assert.equal(stopped.length, 1);
  const chord = getTimbre('gm-electric-piano');
  assert.equal(await engine.previewJamTimbre(chord.id, 'chord'), true);
  assert.ok(permitsPitchedKey(chord.id, notes.at(-1).note));

  engine.stopJamTimbrePreview();
  assert.equal(stopped.length, 3);
  const previewChannel = notes[0].trackId;
  assert.notEqual(previewChannel, 'drums');
  assert.notEqual(previewChannel, 'chord');
  assert.ok(notes.every(note => note.trackId === previewChannel));
  assert.ok(stopped.every(event => event.trackId === previewChannel));
});

test('closing the chooser while a SoundFont loads prevents any late preview', async () => {
  const engine = previewEngine();
  const started = Promise.withResolvers();
  const ready = Promise.withResolvers();
  engine.prepareSoundFont = () => { started.resolve(); return ready.promise; };
  engine.triggerSoundFont = () => assert.fail('closed selection played a note');

  const preview = engine.previewJamTimbre('gm-piano', 'chord');
  await started.promise;
  engine.stopJamTimbrePreview();
  ready.resolve(true);
  assert.equal(await preview, false);
});

test('WAV previews use the selected bank or the legacy Jam sample on a separate source', async () => {
  const engine = previewEngine();
  const loaded = [];
  const stops = [];
  const buffer = {};
  const context = {
    createBufferSource: () => ({
      playbackRate: {},
      connect: destination => destination,
      start() {},
      stop(time) { stops.push(time); },
    }),
    createGain: () => ({
      gain: { setValueAtTime() {}, linearRampToValueAtTime() {} },
      connect() {},
    }),
  };
  engine.getToneContext = () => ({ rawContext: context });
  engine.getMasterOutput = () => ({});
  engine.tone = { ToneAudioBuffer: { async load(url) { loaded.push(url); return buffer; } } };

  assert.equal(await engine.previewJamTimbre('deep-autumn-drums', 'drums', { midiKey: 38 }), true);
  assert.match(loaded[0], /DeepAutumn\/Drums\/Snare\.wav/);
  assert.ok(stops[0] > 5);
  engine.stopJamTimbrePreview();
  assert.equal(stops[1], 5);

  assert.equal(await engine.previewJamTimbre('warm-electric-piano', 'chord'), true);
  assert.match(loaded[1], /Chords\/Chord_C4_v0\.3\.wav/);
});
