import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createJamPack, loadJamPack, sha256 } from '../standalone/photo-review/jam-pack.js';
import { getRating, loadLibrary, makeRating, mergeRating, reviewCandidates, verifyRating } from '../standalone/photo-review/library.js';
import { openZip, writeStoredZip } from '../standalone/photo-review/zip.js';
import { generateReviewDrafts } from '../scripts/generate-review-drafts.js';
import { createSplit, mergeRatings, readDataset, trainDecision } from '../scripts/train-decision.js';
import { summarizePmf } from '../scripts/summarize-pmf.js';
import { CATALOG_VERSION, ROLES, SOUNDFONT_SHA256 } from '../shared/arrangement/catalog.js';
import { FEATURE_VERSION, shortlistTimbres } from '../shared/arrangement/music.js';

const wav = () => {
  const data = new Uint8Array(46);
  const header = new TextEncoder().encode('RIFF\u0026\u0000\u0000\u0000WAVEfmt ');
  data.set(header);
  const view = new DataView(data.buffer);
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, 8000, true);
  view.setUint32(28, 16000, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  data.set(new TextEncoder().encode('data'), 36);
  view.setUint32(40, 2, true);
  view.setInt16(44, 123, true);
  return new Blob([data], { type: 'audio/wav' });
};

function pool(id, familyId = id) {
  return {
    id, familyId, title: id, text: '84 BPM，鼓稀疏',
    candidates: [[1, 0], [0, 1], [0.1, 0.1], [0, 0]].map(([drumDensityMatch, bassHarmonyMatch], generatorIndex) => {
      const candidateId = `${id}-take-${generatorIndex}`;
      return {
        audio: wav(),
        candidate: {
          candidateId, version: 1, generatorIndex, name: `hidden-${generatorIndex}`, direction: `direction-${generatorIndex}`,
          featureVersion: FEATURE_VERSION, features: { drumDensityMatch, bassHarmonyMatch },
          sessionPack: {
            candidateId, version: 1, catalogVersion: CATALOG_VERSION, bpm: 84, meter: [4, 4], barCount: 4,
            tracks: Object.fromEntries(ROLES.map(trackId => [trackId, {
              trackId, timbreId: `deep-autumn-${trackId}`,
              bars: Array.from({ length: 4 }, () => Array(16).fill(null)),
            }])),
          },
        },
      };
    }),
  };
}

function build(cases, renderVersion = 'fixture-v1') {
  return createJamPack({ cases, catalogVersion: CATALOG_VERSION, soundfontSha256: SOUNDFONT_SHA256,
    featureVersion: FEATURE_VERSION, renderVersion, createdAt: '2026-01-01T00:00:00Z' });
}

function rate(job, reviewer, none = false) {
  const favorite = job.candidates.find(({ score }) => score.generatorIndex === 1).id;
  return makeRating(job, reviewer, {
    scores: Object.fromEntries(job.candidates.map(({ id }) => [id, { photoMatch: 4, arrangement: 3, timbre: 5 }])),
    favorites: none ? [] : [favorite], usable: none ? [] : [favorite], none, note: '可独立续做',
  });
}

async function replaceZipEntry(blob, originalName, content) {
  const archive = await openZip(blob);
  const files = new Map();
  for (const name of archive.names) files.set(name, name === originalName ? content : await archive.read(name, 2_000_000));
  return writeStoredZip(files);
}

test('freezes text and photo pools, preserves exact audio, and gives reviewers independent resumable orders', async () => {
  const photo = new Blob([Uint8Array.of(255, 216, 255, 217)], { type: 'image/jpeg' });
  const { manifest, blob } = await build([pool('text'), { ...pool('image'), text: '', photo }]);
  const library = await loadLibrary(blob);
  assert.equal(library.jobs.size, 2);
  const job = library.jobs.get('text');
  assert.equal(await library.photo(job), null);
  assert.equal(await sha256(await library.photo(library.jobs.get('image'))), await sha256(photo));
  assert.equal(await sha256(await library.audio(job, job.candidates[0])), manifest.cases[0].candidates[0].audioSha256);
  const alice = reviewCandidates(job, 'Alice');
  assert.deepEqual(alice, reviewCandidates(job, 'Alice'));
  assert.deepEqual(alice.map(item => item.label), ['A', 'B', 'C', 'D']);
  assert.ok(['Bob', 'Perla', 'Xu'].some(name => JSON.stringify(reviewCandidates(job, name)) !== JSON.stringify(alice)));
  const aliceRating = rate(job, 'Alice');
  const bobRating = rate(job, 'Bob', true);
  assert.ok(mergeRating(library.ratings, library.jobs, aliceRating));
  assert.ok(mergeRating(library.ratings, library.jobs, bobRating));
  assert.deepEqual(getRating(library.ratings, job.id, 'Alice'), aliceRating);
  assert.equal(library.ratings.size, 2);
  assert.equal(verifyRating(job, { ...aliceRating, displayOrder: [...aliceRating.displayOrder].reverse() }), false);
});

test('rejects a changed candidate score at import and changed audio when played or verified', async () => {
  const { blob } = await build([pool('text')]);
  const scorePath = 'cases/text/candidates/text-take-0.score.json';
  const changedScore = await replaceZipEntry(blob, scorePath, '{}');
  await assert.rejects(loadLibrary(changedScore), /文件校验失败/);

  const audioPath = 'cases/text/candidates/text-take-0.wav';
  const changedBytes = new Uint8Array(await wav().arrayBuffer());
  changedBytes[45] = 1;
  const changedAudio = await replaceZipEntry(blob, audioPath, changedBytes);
  const library = await loadLibrary(changedAudio);
  const job = library.jobs.get('text');
  await assert.rejects(library.audio(job, job.candidates[0]), /文件校验失败/);
  await assert.rejects(loadJamPack(changedAudio, { verifyAudio: true }), /文件校验失败/);
});

test('legacy photo ZIPs still load with their original audio order and rating format', async () => {
  const id = '9'.repeat(32);
  const jpeg = new Blob([Uint8Array.of(255, 216, 255, 217)]);
  const mp3 = new Blob(['ID3-fixture']);
  const root = `photo-workbench/photos/${id}/`;
  const photoSha256 = await sha256(jpeg);
  const audioSha256 = await sha256(mp3);
  const candidates = 'ABCD'.split('').map((label, index) => ({ id: String(index + 1).repeat(64), label, audioSha256 }));
  const archive = await writeStoredZip(new Map([
    [root + 'state.json', JSON.stringify({ id, photoSha256, mimeType: 'image/jpeg', name: 'Legacy',
      createdAt: new Date(0).toISOString(), phase: 'ready', count: 4 })],
    [root + 'listen.json', JSON.stringify(candidates)], [root + 'photo', jpeg],
    ...candidates.map(item => [root + item.label + '.mp3', mp3]),
  ]));
  const old = await loadLibrary(archive);
  const job = old.jobs.get(id);
  assert.deepEqual(reviewCandidates(job, 'Rater'), candidates);
  assert.equal(await sha256(await old.audio(job, candidates[0])), audioSha256);
  const record = makeRating(job, 'Rater', { scores: Object.fromEntries(candidates.map(({ id: key }) => [key,
    { photoMatch: 3, arrangement: 3, timbre: 3 }])), favorites: [], usable: [], none: true, note: '' });
  assert.equal(record.schemaVersion, 2);
  assert.equal(record.photoId, id);
  assert.ok(verifyRating(job, record));
});

test('offline batch generation requests four and preserves only separate valid candidates', async () => {
  const known = shortlistTimbres({ preferredTimbres: [], drumDensity: 'sparse' });
  const found = [];
  const provider = {
    model: 'fake-model',
    understand: async () => ({ bpm: 84, drumDensity: 'sparse', summary: '温暖，鼓稀疏', style: 'lo-fi', preferredTimbres: [] }),
    generate: async ({ count, shortlist }) => {
      found.push(count);
      assert.deepEqual(Object.keys(shortlist), Object.keys(known));
      const timbre = role => shortlist[role][0].id;
      return { candidates: Array.from({ length: count }, (_, index) => ({
        name: `Result ${index}`, direction: `direction-${index}`, bpm: 84,
        tracks: ROLES.map(role => ({ role, timbreId: timbre(role),
          events: [{ step: index, duration: 1, velocity: 90, midiKey: shortlist[role][0].keys[0] }] })),
      })) };
    },
  };
  const output = await generateReviewDrafts({ cases: [{ id: 'case-test', familyId: 'family-test', title: 'Example',
    text: '84 BPM' }] }, { provider, directory: tmpdir() });
  assert.deepEqual(found, [4]);
  assert.deepEqual(output.failures, []);
  assert.equal(output.cases[0].candidates.length, 4);
});

test('deterministic offline fitting excludes holdout and reports versioned duplicate ratings and true evidence', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'ringo-review-'));
  try {
    const entries = Array.from({ length: 50 }, (_, index) => pool(`case-${index}`));
    const { blob } = await build(entries);
    const zipPath = join(directory, 'candidates.zip');
    await writeFile(zipPath, new Uint8Array(await blob.arrayBuffer()));
    const { jobs, renderVersion } = await readDataset([zipPath]);
    const split = createSplit(jobs, 'fixed-review-split');
    assert.equal(split.development.length, 35);
    assert.equal(split.holdout.length, 15);
    assert.deepEqual(createSplit(new Map([...jobs].reverse()), 'fixed-review-split'), split);

    const first = [...jobs.values()].map(job => rate(job, 'Listener-A'));
    const second = [...jobs.values()].map(job => rate(job, 'Listener-B'));
    const wrong = { ...first[0], poolSha256: 'f'.repeat(64) };
    const encode = values => values.map(value => JSON.stringify(value)).join('\n');
    const { ratings, rejected } = mergeRatings(jobs, [
      { name: 'a.jsonl', text: encode([...first, first[0], wrong]) },
      { name: 'b.jsonl', text: encode(second) },
    ]);
    assert.deepEqual(rejected.map(row => row.code), ['DUPLICATE_RATING', 'POOL_VERSION']);
    assert.equal(ratings.length, 100);
    const model = trainDecision({ jobs, split, ratings, renderVersion });
    assert.ok(model.weights.coefficients.bassHarmonyMatch > model.weights.coefficients.drumDensityMatch);
    assert.deepEqual(trainDecision({ jobs, split, ratings: [...ratings].reverse(), renderVersion }), model);
    assert.equal(model.report.evaluation.comparableRatings, 30);
    assert.equal(model.report.evaluation.methods.trained.top1, 1);
    assert.equal(model.report.recommendation, 'use-trained');
    assert.ok(model.pairs.every(pair => !split.holdout.some(item => item.id === pair.caseId)));

    const wrongSplit = { ...split, holdout: split.holdout.map((item, index) => index === 0 ? { ...item, poolSha256: '0'.repeat(64) } : item) };
    assert.throws(() => trainDecision({ jobs, split: wrongSplit, ratings, renderVersion }), /候选组与冻结版本不一致/);
    const group = new Map([...jobs].slice(0, 3).map(([id, job], index) => [id, { ...job, familyId: index === 2 ? 'other' : 'same' }]));
    const familySplit = createSplit(group);
    const familyCounts = [familySplit.development, familySplit.holdout].map(items =>
      items.filter(item => group.get(item.id).familyId === 'same').length);
    assert.deepEqual([...familyCounts].sort(), [0, 2]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('PMF report counts one edit per job and reports failed and cancelled submissions in the denominator', () => {
  const day = 86_400_000;
  const row = (name, participantId, jobId, at, details = {}) => ({ name, participantId, jobId, at, ...details });
  const events = [
    row('task_submitted', 'visitor-a', 'a', 100, { mode: 'text' }),
    row('generation_ready', 'visitor-a', 'a', 300),
    row('preview_started', 'visitor-a', 'a', 600),
    row('use_succeeded', 'visitor-a', 'a', 625),
    row('first_edit', 'visitor-a', 'a', 800, { trackId: 'chord' }),
    row('first_edit', 'visitor-a', 'a', 850, { trackId: 'drums' }),
    row('return', 'visitor-a', undefined, 2 * day),
    row('task_submitted', 'visitor-b', 'b', 200, { mode: 'image' }),
    row('generation_failed', 'visitor-b', 'b', 950, { code: 'MODEL_LIMIT' }),
    row('task_submitted', 'visitor-b', 'c', 400, { mode: 'image' }),
    row('generation_cancelled', 'visitor-b', 'c', 1000),
    row('first_edit', 'visitor-a', 'c', 1100),
  ];
  const source = events.map(item => JSON.stringify(item)).join('\n') + '\ninvalid';
  const result = summarizePmf(source, { now: 8 * day });
  assert.equal(result.participantCount, 2);
  assert.equal(result.invalidLines, 1);
  assert.equal(result.ignoredJobEvents, 1);
  assert.deepEqual(result.overall.editingRate, { numerator: 1, denominator: 3, value: 1 / 3 });
  assert.deepEqual(result.overall.editsByTrack, { chord: 1 });
  assert.deepEqual(result.image.failures, { MODEL_LIMIT: 1 });
  assert.equal(result.image.cancelled, 1);
  assert.equal(result.text.firstPreviewTime.p95Ms, 500);
  assert.deepEqual(result.sevenDayReturn, { numerator: 1, denominator: 2, value: 0.5 });
});
