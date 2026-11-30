import { createHash } from 'node:crypto';
import { openAsBlob } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { CATALOG_VERSION, SOUNDFONT_SHA256 } from '../shared/arrangement/catalog.js';
import { FEATURE_NAMES, FEATURE_VERSION, FIXED_WEIGHTS, rankCandidates, validateWeights } from '../shared/arrangement/music.js';
import { loadJamPack } from '../standalone/photo-review/jam-pack.js';
import { verifyRating } from '../standalone/photo-review/library.js';

const byId = (left, right) => left.id.localeCompare(right.id);
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const ratingKey = record => JSON.stringify([record.caseId, record.raterId]);
const poolsIn = (jobs, ids) => ids.map(id => ({ id, poolSha256: jobs.get(id).poolSha256 }));

export async function readDataset(paths, options = { verifyAudio: true }) {
  const jobs = new Map();
  let renderVersion;
  for (const path of paths) {
    const pack = await loadJamPack(await openAsBlob(path), options);
    if (pack.manifest.catalogVersion !== CATALOG_VERSION || pack.manifest.featureVersion !== FEATURE_VERSION
      || pack.manifest.soundfontSha256 !== SOUNDFONT_SHA256) {
      throw new Error('候选包的目录、特征或 SoundFont 版本与当前训练器不一致。');
    }
    renderVersion ??= pack.manifest.renderVersion;
    if (pack.manifest.renderVersion !== renderVersion) throw new Error('请按渲染版本分开训练。');
    for (const [id, job] of pack.jobs) {
      if (jobs.has(id) && jobs.get(id).poolSha256 !== job.poolSha256) throw new Error(`候选组 ${id} 来自不同版本。`);
      if (job.candidates.length !== 4 || job.candidates.some(({ score }) => !knownFeatures(score))) {
        throw new Error(`候选组 ${id} 需要四套候选和完整的本版特征。`);
      }
      jobs.set(id, job);
    }
  }
  if (!jobs.size) throw new Error('需要至少一个候选包。');
  return { jobs, renderVersion };
}

function knownFeatures(score) {
  return score.featureVersion === FEATURE_VERSION
    && Object.keys(score.features).length === FEATURE_NAMES.length
    && FEATURE_NAMES.every(name => Number.isFinite(score.features[name])
      && score.features[name] >= 0 && score.features[name] <= 1)
    && typeof score.direction === 'string' && score.direction.trim().length > 0;
}

export function createSplit(jobs, seed = 'ringo-decision-v1') {
  const families = new Map();
  for (const job of jobs.values()) {
    if (!families.has(job.familyId)) families.set(job.familyId, []);
    families.get(job.familyId).push(job.id);
  }
  if (families.size < 2) throw new Error('至少需要两个意图家族。');
  const shuffled = [...families].sort(([a], [b]) => digest([seed, a]).localeCompare(digest([seed, b])));
  const target = Math.max(1, Math.round(jobs.size * 0.3));
  let caseCount = 0;
  let bestCount = 1;
  let distance = Infinity;
  for (const [index, [, ids]] of shuffled.slice(0, -1).entries()) {
    caseCount += ids.length;
    if (Math.abs(target - caseCount) < distance) {
      distance = Math.abs(target - caseCount);
      bestCount = index + 1;
    }
  }
  const idsFrom = entries => entries.flatMap(([, ids]) => ids).sort();
  const holdout = poolsIn(jobs, idsFrom(shuffled.slice(0, bestCount)));
  const development = poolsIn(jobs, idsFrom(shuffled.slice(bestCount)));
  return { schemaVersion: 1, featureVersion: FEATURE_VERSION, seed, development, holdout };
}

function splitIds(jobs, split) {
  if (split?.schemaVersion !== 1 || split.featureVersion !== FEATURE_VERSION
    || !Array.isArray(split.development) || !Array.isArray(split.holdout)
    || !split.development.length || !split.holdout.length) throw new Error('切分文件无效。');
  const all = [...split.development, ...split.holdout];
  if (all.length !== jobs.size || new Set(all.map(pool => pool?.id)).size !== jobs.size) {
    throw new Error('切分文件需要覆盖每个候选组且只能出现一次。');
  }
  for (const pool of all) {
    if (!jobs.has(pool.id) || jobs.get(pool.id).poolSha256 !== pool.poolSha256) {
      throw new Error('切分文件引用的候选组与冻结版本不一致。');
    }
  }
  const development = new Set(split.development.map(pool => pool.id));
  const holdout = new Set(split.holdout.map(pool => pool.id));
  const developmentFamilies = new Set([...development].map(id => jobs.get(id).familyId));
  if ([...holdout].some(id => developmentFamilies.has(jobs.get(id).familyId))) {
    throw new Error('相近意图的家族出现在切分的两侧。');
  }
  return { development, holdout };
}

export function mergeRatings(jobs, inputs) {
  const ratings = new Map();
  const rejected = [];
  for (const { name, text } of inputs) {
    for (const [index, line] of text.split(/\r?\n/).entries()) {
      if (!line.trim()) continue;
      let record;
      let code;
      try { record = JSON.parse(line); } catch { code = 'INVALID_JSON'; }
      if (!code) {
        const job = jobs.get(record?.caseId);
        if (!job) code = 'UNKNOWN_POOL';
        else if (record.poolSha256 !== job.poolSha256) code = 'POOL_VERSION';
        else if (!verifyRating(job, record)) code = 'INVALID_RATING';
        else if (ratings.has(ratingKey(record))) code = 'DUPLICATE_RATING';
        else ratings.set(ratingKey(record), record);
      }
      if (code) rejected.push({ file: name, line: index + 1, code });
    }
  }
  return {
    ratings: [...ratings.values()].sort((left, right) => ratingKey(left).localeCompare(ratingKey(right))),
    rejected,
  };
}

export function preferencePairs(jobs, ratings) {
  const pairs = [];
  for (const rating of ratings) {
    if (rating.none) continue;
    const candidates = [...jobs.get(rating.caseId).candidates].sort(byId);
    const tier = id => rating.favorites.includes(id) ? 2 : rating.usable.includes(id) ? 1 : 0;
    for (const better of candidates) {
      for (const worse of candidates) {
        if (tier(better.id) > tier(worse.id)) {
          pairs.push({
            caseId: rating.caseId, raterId: rating.raterId, better: better.id, worse: worse.id,
            differences: FEATURE_NAMES.map(name => better.score.features[name] - worse.score.features[name]),
          });
        }
      }
    }
  }
  return pairs;
}

function fit(pairs) {
  if (!pairs.length) throw new Error('训练集需要至少一条明确的成对偏好。');
  const coefficients = FEATURE_NAMES.map(() => 0);
  const loss = pair => pair.differences.reduce((value, feature, index) => value + feature * coefficients[index], 0);
  for (let iteration = 0; iteration < 600; iteration++) {
    const gradient = coefficients.map(value => 0.05 * value);
    for (const pair of pairs) {
      const derivative = -1 / (1 + Math.exp(loss(pair))) / pairs.length;
      pair.differences.forEach((delta, index) => { gradient[index] += derivative * delta; });
    }
    gradient.forEach((value, index) => { coefficients[index] -= 0.3 * value; });
  }
  return Object.fromEntries(FEATURE_NAMES.map((feature, index) => [feature, Number(coefficients[index].toFixed(8))]));
}

export function evaluateRankers(jobs, ratings, trainedWeights) {
  const tests = { generator: { top1Hits: 0, top3Hits: 0 }, fixed: { top1Hits: 0, top3Hits: 0 },
    trained: { top1Hits: 0, top3Hits: 0 } };
  const ratedCases = new Set();
  const nonRejected = new Set();
  let comparableRatings = 0;
  let allRejectedRatings = 0;
  for (const rating of ratings) {
    ratedCases.add(rating.caseId);
    if (rating.none) { allRejectedRatings++; continue; }
    nonRejected.add(rating.caseId);
    comparableRatings++;
    const candidates = jobs.get(rating.caseId).candidates.map(item => item.score);
    const rankings = {
      generator: [...candidates].sort((left, right) => left.generatorIndex - right.generatorIndex),
      fixed: rankCandidates(candidates, FIXED_WEIGHTS),
      trained: rankCandidates(candidates, trainedWeights),
    };
    for (const [name, ranked] of Object.entries(rankings)) {
      if (rating.favorites.includes(ranked[0].candidateId)) tests[name].top1Hits++;
      if (ranked.slice(0, 3).some(item => rating.usable.includes(item.candidateId))) tests[name].top3Hits++;
    }
  }
  for (const counts of Object.values(tests)) {
    counts.top1 = comparableRatings ? counts.top1Hits / comparableRatings : null;
    counts.top3 = comparableRatings ? counts.top3Hits / comparableRatings : null;
  }
  return { ratedCases: ratedCases.size, ratedRecords: ratings.length, comparableCases: nonRejected.size,
    comparableRatings, allRejectedRatings, allRejectedPools: ratedCases.size - nonRejected.size, methods: tests };
}

export function trainDecision({ jobs, split, ratings, renderVersion }) {
  const { development, holdout } = splitIds(jobs, split);
  const sorted = [...ratings].sort((left, right) => ratingKey(left).localeCompare(ratingKey(right)));
  const developmentRatings = sorted.filter(record => development.has(record.caseId));
  const holdoutRatings = sorted.filter(record => holdout.has(record.caseId));
  const pairs = preferencePairs(jobs, developmentRatings);
  const coefficients = fit(pairs);
  const weights = validateWeights({
    featureVersion: FEATURE_VERSION,
    rankerVersion: `trained-${digest([split.development, pairs, coefficients]).slice(0, 12)}`,
    coefficients,
  });
  const evaluation = evaluateRankers(jobs, holdoutRatings, weights);
  const { trained, fixed } = evaluation.methods;
  const hasPlannedEvidence = holdout.size >= 15 && evaluation.ratedCases === holdout.size
    && evaluation.comparableRatings > 0;
  const recommend = hasPlannedEvidence && trained.top1Hits > fixed.top1Hits && trained.top3Hits >= fixed.top3Hits;
  const report = {
    schemaVersion: 1, catalogVersion: CATALOG_VERSION, soundfontSha256: SOUNDFONT_SHA256,
    featureVersion: FEATURE_VERSION, renderVersion, rankerVersion: weights.rankerVersion,
    developmentCases: development.size, holdoutCases: holdout.size,
    developmentRatings: developmentRatings.length, trainingPairs: pairs.length,
    evaluation,
    recommendation: recommend ? 'use-trained' : 'keep-fixed',
    recommendationReason: recommend ? 'HOLDOUT_IMPROVED' : hasPlannedEvidence ? 'HOLDOUT_NOT_IMPROVED' : 'HOLDOUT_INCOMPLETE',
  };
  return { weights, report, pairs };
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      pack: { type: 'string', multiple: true },
      ratings: { type: 'string', multiple: true },
      split: { type: 'string' },
      out: { type: 'string' },
      seed: { type: 'string' },
    },
  });
  const [command, extra] = positionals;
  const packs = values.pack ?? [];
  if (extra || !['verify', 'split', 'train'].includes(command) || !packs.length) {
    throw new Error('用法：node scripts/train-decision.js verify|split|train --pack <ZIP> [--ratings <JSONL>] [--split <JSON>] [--out <新目录>]');
  }
  const { jobs, renderVersion } = await readDataset(packs);
  if (command === 'verify') {
    process.stdout.write(JSON.stringify({ verifiedPools: jobs.size, renderVersion }) + '\n');
    return;
  }
  if (!values.out) throw new Error('请用 --out 指定一个新输出目录。');
  if (command === 'split') {
    const split = createSplit(jobs, values.seed);
    await mkdir(values.out, { mode: 0o700 });
    await writeFile(join(values.out, 'split.json'), JSON.stringify(split, null, 2) + '\n', { mode: 0o600 });
    process.stdout.write(JSON.stringify({ development: split.development.length, holdout: split.holdout.length }) + '\n');
    return;
  }
  if (!values.ratings?.length || !values.split) throw new Error('训练需要预先冻结的 --split 和至少一份 --ratings。');
  const inputs = await Promise.all(values.ratings.map(async name => ({ name, text: await readFile(name, 'utf8') })));
  const { ratings, rejected } = mergeRatings(jobs, inputs);
  const split = JSON.parse(await readFile(values.split, 'utf8'));
  const { weights, report, pairs } = trainDecision({ jobs, split, ratings, renderVersion });
  const output = {
    'weights.json': weights, 'report.json': { ...report, rejectedRatings: rejected }, 'split.json': split,
  };
  await mkdir(values.out, { mode: 0o700 });
  await Promise.all([
    ...Object.entries(output).map(([name, value]) => writeFile(join(values.out, name), JSON.stringify(value, null, 2) + '\n', { mode: 0o600 })),
    writeFile(join(values.out, 'training-pairs.jsonl'), pairs.map(value => JSON.stringify(value)).join('\n') + '\n', { mode: 0o600 }),
    writeFile(join(values.out, 'ratings.jsonl'), ratings.map(value => JSON.stringify(value)).join('\n') + '\n', { mode: 0o600 }),
  ]);
  process.stdout.write(JSON.stringify({ ...report, rejectedRatings: rejected.length }, null, 2) + '\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(error => { process.stderr.write(error.message + '\n'); process.exitCode = 1; });
}
