import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const ONE_DAY = 24 * 60 * 60_000;
const stages = ['generation_ready', 'preview_started', 'use_succeeded', 'first_edit'];
const failureNames = new Set(['generation_failed', 'generation_cancelled']);
const tracks = ['drums', 'chord', 'bass', 'melody'];

function countBy(items, key) {
  return Object.fromEntries(Map.groupBy(items, key).entries()
    .map(([name, matches]) => [name, matches.length]));
}

function timing(values) {
  const ordered = values.filter(Number.isFinite).sort((left, right) => left - right);
  const at = quantile => ordered.length ? ordered[Math.ceil(quantile * ordered.length) - 1] : null;
  return { n: ordered.length, p50Ms: at(0.5), p95Ms: at(0.95) };
}

export function summarizePmf(source, { now = Date.now() } = {}) {
  const events = [];
  let invalidLines = 0;
  for (const line of source.split(/\r?\n/)) {
    if (!line.trim()) continue;
    let event;
    try { event = JSON.parse(line); } catch { /* Count malformed log lines below. */ }
    if (typeof event?.name !== 'string' || typeof event.participantId !== 'string'
      || !Number.isFinite(event.at) || event.at < 0 || event.at > now) {
      invalidLines++;
      continue;
    }
    events.push(event);
  }
  events.sort((left, right) => left.at - right.at);

  const jobs = new Map();
  const participants = new Map();
  let ignoredJobEvents = 0;
  for (const event of events) {
    if (event.name === 'task_submitted' && ['text', 'image'].includes(event.mode) && typeof event.jobId === 'string') {
      if (!jobs.has(event.jobId)) jobs.set(event.jobId, {
        participant: event.participantId, mode: event.mode, start: event.at, stages: new Map(),
      });
      if (!participants.has(event.participantId)) participants.set(event.participantId, { start: event.at, returns: [] });
      continue;
    }
    if (event.name === 'return') {
      participants.get(event.participantId)?.returns.push(event.at);
      continue;
    }
    const job = jobs.get(event.jobId);
    if (!job || job.participant !== event.participantId) {
      ignoredJobEvents++;
      continue;
    }
    if (!job.stages.has(event.name) && (stages.includes(event.name) || failureNames.has(event.name))) {
      job.stages.set(event.name, event);
    }
  }
  const rows = [...jobs.values()];

  function report(matching) {
    const reached = name => matching.filter(job => job.stages.has(name));
    const stageCounts = Object.fromEntries(stages.map(name => [name, reached(name).length]));
    const elapsed = name => reached(name).map(job => job.stages.get(name).at - job.start);
    const failures = reached('generation_failed').map(job => job.stages.get('generation_failed'));
    const denominator = matching.length;
    const edits = reached('first_edit').map(job => job.stages.get('first_edit'));
    return {
      submitted: denominator, ...stageCounts,
      cancelled: reached('generation_cancelled').length,
      failures: countBy(failures, event => event.code ?? 'UNKNOWN'),
      editsByTrack: countBy(edits, event => tracks.includes(event.trackId) ? event.trackId : 'unknown'),
      editingRate: { numerator: stageCounts.first_edit, denominator, value: denominator ? stageCounts.first_edit / denominator : null },
      readyTime: timing(elapsed('generation_ready')),
      firstPreviewTime: timing(elapsed('preview_started')),
    };
  }

  let observationComplete = 0;
  let returned = 0;
  for (const { start, returns } of participants.values()) {
    if (now < start + 7 * ONE_DAY) continue;
    observationComplete++;
    if (returns.some(at => at >= start + ONE_DAY && at <= start + 7 * ONE_DAY)) returned++;
  }

  return {
    participantCount: participants.size, invalidLines, ignoredJobEvents,
    overall: report(rows), text: report(rows.filter(row => row.mode === 'text')),
    image: report(rows.filter(row => row.mode === 'image')),
    sevenDayReturn: { numerator: returned, denominator: observationComplete,
      value: observationComplete ? returned / observationComplete : null },
  };
}

async function main() {
  const [path, unexpected] = process.argv.slice(2);
  if (!path || unexpected) throw new Error('用法：node scripts/summarize-pmf.js pmf-events.jsonl');
  const result = summarizePmf(await readFile(path, 'utf8'));
  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(error => { process.stderr.write(error.message + '\n'); process.exitCode = 1; });
}
