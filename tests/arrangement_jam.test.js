import test from 'node:test';
import assert from 'node:assert/strict';
import { CATALOG_VERSION, SOUNDFONT_TIMBRES, timbresForRole } from '../shared/arrangement/catalog.js';
import { compileCandidates, normalizeIntent, rankCandidates, shortlistTimbres } from '../shared/arrangement/music.js';
import { createJamTemplateProjects, jamCombinationSnapshot } from '../src/app/jamTemplateProjects.js';
import { workspaceFromSessionPack } from '../src/app/arrangementSession.js';
import { createArrangementRunner, validateArrangementInput } from '../src/app/arrangementApi.js';

const intent = normalizeIntent({ summary: 'A slow loop', bpm: 96, drumDensity: 'sparse' }, '84 BPM');
const shortlist = shortlistTimbres(intent);
const ids = { drums: 'gs-kit-8', chord: 'gm-piano', bass: 'gm-33', melody: 'gm-vibraphone' };
const keys = { drums: 46, chord: 60, bass: 36, melody: 72 };
const draft = {
  name: '候选二', direction: 'Lo-fi', bpm: 84,
  tracks: Object.entries(ids).map(([role, timbreId]) => ({
    role, timbreId, events: [{ step: 0, duration: 2, velocity: 93, midiKey: keys[role] }],
  })),
};
const compile = drafts => compileCandidates({ candidates: drafts }, { intent, shortlist, jobId: 'job-test' });
function storageFixture() {
  const data = new Map();
  return { data, getItem: key => data.get(key) ?? null, setItem(key, value) {
    if (this.fail) throw new Error('disk full');
    data.set(key, value);
  } };
}

test('catalog exposes 287 soundfont entries, including native drums and bank-120 aliases', () => {
  assert.equal(SOUNDFONT_TIMBRES.length, 287);
  assert.equal(timbresForRole('drums').filter(entry => entry.backend === 'sf2').length, 26);
  assert.equal(timbresForRole('chord').filter(entry => entry.backend === 'sf2').length, 261);
  assert.equal(new Set(SOUNDFONT_TIMBRES.map(entry => entry.id)).size, 287);
});

test('compile enforces authored BPM and key ranges and deduplicates identical notes', () => {
  const rejected = { ...draft, name: '错误 BPM', bpm: 96 };
  const result = compile([draft, { ...draft, name: '同一个谱' }, rejected]);
  assert.equal(result.candidates.length, 1);
  assert.equal(result.errors.length, 2);
  const candidate = rankCandidates(result.candidates)[0];
  assert.equal(candidate.sessionPack.catalogVersion, CATALOG_VERSION);
  assert.equal(candidate.sessionPack.bpm, 84);
  assert.equal(candidate.sessionPack.tracks.drums.bars[0][0].drumHits[0].midiKey, 46);
  assert.equal(candidate.sessionPack.tracks.chord.bars[0][0].notePerformances.C4[0].velocity, 93 / 127);
});

test('Use creates one exact Jam; storage failure and incompatible drum edits retain existing content', () => {
  const storage = storageFixture();
  const store = createJamTemplateProjects(storage, 'pop', null, 100);
  const { sessionPack } = compile([draft]).candidates[0];
  const before = store.current();
  storage.fail = true;
  assert.equal(store.createFromArrangement(sessionPack), false);
  assert.deepEqual(store.current(), before);
  storage.fail = false;
  assert.equal(store.createFromArrangement(sessionPack), true);
  assert.equal(store.createFromArrangement(sessionPack), true);
  assert.equal(store.getSnapshot().projects.length, 2);
  const reopen = createJamTemplateProjects(storage, 'pop', null, 100);
  const workspace = reopen.current().workspace;
  assert.deepEqual(jamCombinationSnapshot(workspace), jamCombinationSnapshot(workspaceFromSessionPack(sessionPack)));
  assert.equal(workspace.timbres.drums, 'gs-kit-8');
  assert.deepEqual(reopen.timbreConflictKeys('drums', 'deep-autumn-drums'), [46]);
  assert.equal(reopen.setTimbre('drums', 'deep-autumn-drums'), false);
  assert.equal(reopen.current().workspace.timbres.drums, 'gs-kit-8');
});

test('runner cancels a submitted job even when the obsolete POST responds after another task', async () => {
  let completeFirst;
  const calls = [];
  const runner = createArrangementRunner({ pollAfter: 1, request: (path, options) => {
    calls.push([path, options?.method]);
    if (options?.method === 'DELETE') return Promise.resolve({});
    if (options?.body?.get('text') === 'first') return new Promise(resolve => { completeFirst = resolve; });
    return Promise.resolve({ jobId: 'second', status: 'ready', candidates: [] });
  } });
  const first = runner.run({ text: 'first', onProgress: () => assert.fail('stale progress') });
  const second = runner.run({ text: 'second', onProgress: () => {} });
  completeFirst({ jobId: 'first', status: 'understanding' });
  assert.equal(await first, null);
  assert.equal((await second).jobId, 'second');
  assert.ok(calls.some(([path, method]) => path.endsWith('/first') && method === 'DELETE'));
  assert.ok(validateArrangementInput('image', '', { type: 'image/png', size: 9 * 1024 ** 2 }));
});
