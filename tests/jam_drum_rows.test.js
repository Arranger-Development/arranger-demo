import assert from 'node:assert/strict';
import test from 'node:test';
import { jamDrumRows } from '../src/app/jamDrumRows.js';
import { createJamTemplateProjects } from '../src/app/jamTemplateProjects.js';

test('a Standard kit starts with three rows and keeps played voices visible across all bars', () => {
  const bars = Array.from({ length: 4 }, () => Array(16).fill(null));
  assert.deepEqual(jamDrumRows('gm-standard-kit', bars).rows.map(row => row.midiKey), [36, 38, 42]);

  bars[3][15] = { instruments: ['kick', 'midi:36', 'midi:51'] };
  const view = jamDrumRows('gm-standard-kit', bars, [49, 51, 100]);
  assert.deepEqual(view.rows.map(row => row.midiKey), [36, 38, 42, 49, 51]);
  assert.deepEqual(view.rows.map(row => row.locked), [true, true, true, false, true]);
  assert.ok(view.voices.length > view.rows.length);
  assert.equal(view.rows.at(-1).id, 'midi:51');
  assert.deepEqual(jamDrumRows('gm-standard-kit', bars).rows.map(row => row.midiKey), [36, 38, 42, 51]);
});

test('special kits and their Bank 120 aliases only show legal drum keys', () => {
  for (const id of ['gs-kit-56', 'gs-120-56']) {
    const view = jamDrumRows(id, [[{ instrument: 'kick' }, { instrument: 'midi:42' }]], [38]);
    assert.deepEqual(view.rows.map(row => row.midiKey), [39, 40, 41, 42]);
    assert.ok(view.rows.every(row => row.locked));
  }
});

test('a failed kit save leaves its timbre and MIDI drum cells intact until retry', () => {
  let serialized;
  let rejectWrites = false;
  const storage = {
    getItem: () => serialized ?? null,
    setItem: (_key, value) => {
      if (rejectWrites) throw new Error('Storage is full');
      serialized = value;
    },
  };
  const store = createJamTemplateProjects(storage, 'pop', null, 100);
  store.enableLiveEditing();
  assert.equal(store.setTimbre('drums', 'gm-standard-kit'), true);
  store.saveTemplate({ trackId: 'drums', bars: [[{ instruments: ['midi:36'] }, ...Array(15).fill(null)]] }, 'Drums');
  const before = structuredClone(store.current().workspace);
  assert.deepEqual(store.timbreConflictKeys('drums', 'gs-kit-56'), [36]);
  rejectWrites = true;
  assert.equal(store.setTimbre('drums', 'deep-autumn-drums'), false);
  assert.deepEqual(store.current().workspace, before);
  assert.deepEqual(createJamTemplateProjects(storage, 'pop', null, 100).current().workspace.timbres, before.timbres);

  rejectWrites = false;
  assert.equal(store.setTimbre('drums', 'deep-autumn-drums'), true);
  assert.deepEqual(store.current().workspace.templates.drums[0].bars[0][0].instruments, ['kick']);
});
