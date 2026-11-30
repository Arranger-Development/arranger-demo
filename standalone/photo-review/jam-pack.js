import { openZip, writeStoredZip } from './zip.js';

export const JAM_PACK_FORMAT = 'ringo-jam-v1';
const TRACKS = ['drums', 'chord', 'bass', 'melody'];
const candidateLimit = 8;
const jsonLimit = 1024 * 1024;
const audioLimit = 32 * 1024 * 1024;
const compareIds = (left, right) => left.id === right.id ? 0 : left.id < right.id ? -1 : 1;
const photoLimit = 8 * 1024 * 1024;
const hash = /^[a-f0-9]{64}$/;
const identifier = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/;
const pathFor = (caseId, candidateId, extension) => `cases/${caseId}/candidates/${candidateId}.${extension}`;
const photoPath = caseId => `cases/${caseId}/photo`;
const audioTypes = { wav: 'audio/wav', mp3: 'audio/mpeg' };
const imageTypes = new Set(['image/jpeg', 'image/png']);

export async function sha256(content) {
  const input = content instanceof Blob ? await content.arrayBuffer() : new TextEncoder().encode(content);
  const digest = await crypto.subtle.digest('SHA-256', input);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

function requireThat(condition, message) {
  if (!condition) throw new Error(message);
}

function validateVersion(info) {
  requireThat(info?.format === JAM_PACK_FORMAT && info.schemaVersion === 1
    && validId(info.catalogVersion) && validId(info.renderVersion)
    && typeof info.soundfontSha256 === 'string' && hash.test(info.soundfontSha256)
    && Number.isInteger(info.featureVersion) && info.featureVersion > 0
    && typeof info.createdAt === 'string' && Number.isFinite(Date.parse(info.createdAt)),
  '听评包的目录、音源或渲染版本无效。');
}

function validId(id) {
  return typeof id === 'string' && identifier.test(id);
}

function validateCase(entry) {
  requireThat(validId(entry?.id) && validId(entry.familyId)
    && typeof entry.title === 'string' && entry.title.trim() && entry.title.length <= 120
    && typeof entry.text === 'string' && Array.from(entry.text).length <= 2000
    && (entry.text.trim() || entry.photo)
    && Array.isArray(entry.candidates) && entry.candidates.length >= 2 && entry.candidates.length <= candidateLimit,
  '听评候选组不完整。');
  if (entry.photo) requireThat(imageTypes.has(entry.photo.type) && hash.test(entry.photo.sha256), '照片清单无效。');
}

function candidateVersion(value) {
  return Number.isSafeInteger(value) && value > 0 || validId(value);
}

function validateScore(candidate, catalogVersion) {
  const pack = candidate?.sessionPack;
  requireThat(validId(candidate?.candidateId) && candidateVersion(candidate.version)
    && Number.isSafeInteger(candidate.generatorIndex) && candidate.generatorIndex >= 0
    && candidate.features && typeof candidate.features === 'object'
    && !Array.isArray(candidate.features) && Object.keys(candidate.features).length > 0
    && Object.values(candidate.features).every(Number.isFinite)
    && pack?.candidateId === candidate.candidateId && pack.version === candidate.version
    && pack.catalogVersion === catalogVersion && Number.isInteger(pack.bpm) && pack.bpm >= 40 && pack.bpm <= 240
    && pack.meter?.length === 2 && pack.meter[0] === 4 && pack.meter[1] === 4 && pack.barCount === 4
    && pack.tracks && Object.keys(pack.tracks).length === 4
    && TRACKS.every(role => {
      const track = pack.tracks[role];
      return track?.trackId === role && validId(track.timbreId) && Array.isArray(track.bars)
        && track.bars.length === 4 && track.bars.every(bar => Array.isArray(bar) && bar.length === 16);
    }),
  '候选谱面、四轨内容或版本标识不一致。');
}

async function verified(zip, path, limit, expectedHash) {
  requireThat(hash.test(expectedHash), '文件哈希无效。');
  const content = await zip.read(path, limit);
  requireThat(await sha256(content) === expectedHash, `文件校验失败：${path}`);
  return content;
}

function audioMatches(bytes, extension) {
  const header = new Uint8Array(bytes);
  if (extension === 'wav') {
    return header.length >= 12 && String.fromCharCode(...header.slice(0, 4)) === 'RIFF'
      && String.fromCharCode(...header.slice(8, 12)) === 'WAVE';
  }
  return header.length >= 3 && (String.fromCharCode(...header.slice(0, 3)) === 'ID3'
    || (header[0] === 255 && (header[1] & 224) === 224));
}

async function validateAudio(content, extension) {
  requireThat(Boolean(audioTypes[extension]) && content.size > 0 && content.size <= audioLimit
    && audioMatches(await content.slice(0, 12).arrayBuffer(), extension),
  '请选择有效的 WAV 或 MP3 试听文件。');
}

function caseFingerprint(manifest, entry) {
  const candidates = [...entry.candidates].sort(compareIds);
  return sha256(JSON.stringify([
    manifest.format, manifest.schemaVersion, manifest.catalogVersion, manifest.renderVersion,
    manifest.soundfontSha256, manifest.featureVersion, entry.id, entry.familyId, entry.title, entry.text,
    entry.photo ? [entry.photo.type, entry.photo.sha256] : null,
    candidates.map(value => [value.id, value.version, value.scoreSha256, value.audioSha256, value.audioExtension]),
  ]));
}

export async function createJamPack({ cases, catalogVersion, renderVersion, soundfontSha256, featureVersion,
  createdAt = new Date().toISOString() }) {
  const manifest = { format: JAM_PACK_FORMAT, schemaVersion: 1, createdAt, catalogVersion, renderVersion,
    soundfontSha256, featureVersion, cases: [] };
  validateVersion(manifest);
  requireThat(Array.isArray(cases) && cases.length > 0 && cases.length <= 100 && new Set(cases.map(entry => entry.id)).size === cases.length,
    '请选择 1–100 个不同的候选组。');
  const files = new Map();
  for (const input of cases) {
    const entry = { id: input.id, familyId: input.familyId, title: input.title, text: input.text ?? '', candidates: [] };
    if (input.photo) {
      requireThat(input.photo instanceof Blob && imageTypes.has(input.photo.type) && input.photo.size > 0 && input.photo.size <= photoLimit,
        '照片必须为 8 MiB 内的 JPEG 或 PNG。');
      entry.photo = { type: input.photo.type, sha256: await sha256(input.photo) };
      files.set(photoPath(entry.id), input.photo);
    }
    for (const { candidate, audio, audioExtension = 'wav' } of input.candidates ?? []) {
      validateScore(candidate, catalogVersion);
      requireThat(audio instanceof Blob, '候选缺少已渲染的试听文件。');
      await validateAudio(audio, audioExtension);
      const id = candidate.candidateId;
      const score = JSON.stringify(candidate);
      requireThat(new Blob([score]).size <= jsonLimit, '候选谱面超出大小限制。');
      entry.candidates.push({ id, version: candidate.version, scoreSha256: await sha256(score),
        audioSha256: await sha256(audio), audioExtension });
      files.set(pathFor(entry.id, id, 'score.json'), score);
      files.set(pathFor(entry.id, id, audioExtension), audio);
    }
    validateCase(entry);
    requireThat(new Set(entry.candidates.map(value => value.id)).size === entry.candidates.length, '候选编号重复。');
    entry.poolSha256 = await caseFingerprint(manifest, entry);
    manifest.cases.push(entry);
  }
  const index = JSON.stringify(manifest);
  requireThat(new Blob([index]).size <= jsonLimit, '听评清单过大，请把候选分成多批冻结。');
  files.set('manifest.json', index);
  return { manifest, blob: await writeStoredZip(files) };
}

export async function loadJamPack(file, options) {
  return readJamPack(await openZip(file), options);
}

export async function readJamPack(zip, { verifyAudio = false } = {}) {
  requireThat(zip.has('manifest.json'), 'ZIP 中没有 Jam 听评清单。');
  const manifest = JSON.parse(await (await zip.read('manifest.json', jsonLimit)).text());
  validateVersion(manifest);
  requireThat(Array.isArray(manifest.cases) && manifest.cases.length > 0 && manifest.cases.length <= 100,
    '听评包没有有效候选组。');
  const jobs = new Map();
  async function audio(job, candidate) {
    const content = await verified(zip, pathFor(job.id, candidate.id, candidate.audioExtension), audioLimit, candidate.audioSha256);
    await validateAudio(content, candidate.audioExtension);
    return content.slice(0, content.size, audioTypes[candidate.audioExtension]);
  }
  async function photo(job) {
    if (!job.photo) return null;
    const content = await verified(zip, photoPath(job.id), photoLimit, job.photo.sha256);
    return content.slice(0, content.size, job.photo.type);
  }
  for (const entry of manifest.cases) {
    validateCase(entry);
    requireThat(!jobs.has(entry.id) && await caseFingerprint(manifest, entry) === entry.poolSha256,
      '候选组编号重复或版本校验失败。');
    const ids = new Set();
    const candidates = [];
    for (const item of entry.candidates) {
      requireThat(validId(item?.id) && candidateVersion(item.version) && audioTypes[item.audioExtension]
        && hash.test(item.audioSha256) && !ids.has(item.id)
        && zip.has(pathFor(entry.id, item.id, item.audioExtension)),
      '候选试听清单不完整。');
      ids.add(item.id);
      const bytes = await verified(zip, pathFor(entry.id, item.id, 'score.json'), jsonLimit, item.scoreSha256);
      const score = JSON.parse(await bytes.text());
      validateScore(score, manifest.catalogVersion);
      requireThat(score.candidateId === item.id && score.version === item.version, '候选版本与其谱面不一致。');
      const candidate = { ...item, score };
      if (verifyAudio) await audio(entry, candidate);
      candidates.push(candidate);
    }
    if (entry.photo) await photo(entry);
    jobs.set(entry.id, { ...entry, candidates, name: entry.title, createdAt: manifest.createdAt, format: manifest.format });
  }
  return { manifest, jobs, ratings: new Map(), audio, photo, thumb: async () => null, skipped: 0 };
}
