import { readFile, stat, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { getTimbre, CATALOG_VERSION } from '../shared/arrangement/catalog.js';
import { FEATURE_VERSION } from '../shared/arrangement/music.js';
import { serverConfig } from '../server/config.js';
import { createDashScopeProvider } from '../server/dashscope.js';
import { generateArrangement } from '../server/generate.js';
import { checkImageSignature, IMAGE_MAX } from '../server/requestBody.js';

const identifier = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/;
const targetCount = 4;

function imageType(bytes) {
  return ['image/jpeg', 'image/png'].find(type => checkImageSignature(bytes, type));
}

async function photoFromPath(directory, imagePath) {
  if (imagePath == null) return undefined;
  if (typeof imagePath !== 'string' || !imagePath.trim()) throw new Error('图片路径无效。');
  const path = resolve(directory, imagePath);
  if ((await stat(path)).size > IMAGE_MAX) throw new Error('图片大于 8 MiB。');
  const bytes = await readFile(path);
  const mimeType = imageType(bytes);
  if (!mimeType || bytes.length > IMAGE_MAX) throw new Error('请选择 8 MiB 内的 JPEG 或 PNG。');
  return { bytes, mimeType };
}

function normalizeCases(input) {
  if (!Array.isArray(input.cases) || input.cases.length < 1 || input.cases.length > 100
    || new Set(input.cases.map(item => item?.id)).size !== input.cases.length) throw new Error('需要 1–100 个不同的测试意图。');
  return input.cases.map(item => {
    const text = item?.text ?? '';
    if (typeof item?.id !== 'string' || !identifier.test(item.id)
      || typeof item.familyId !== 'string' || !identifier.test(item.familyId)
      || typeof item.title !== 'string' || !item.title.trim() || item.title.length > 120
      || typeof text !== 'string' || Array.from(text).length > 2000 || (!text.trim() && !item.image)) {
      throw new Error('意图缺少有效 id、familyId、title 或输入。');
    }
    return { id: item.id, familyId: item.familyId, title: item.title, text, image: item.image };
  });
}

function fingerprint(candidate) {
  const pack = candidate.sessionPack;
  return JSON.stringify([pack.bpm, Object.values(pack.tracks).map(track => [
    getTimbre(track.timbreId)?.aliasOf ?? track.timbreId, track.bars,
  ])]);
}

export async function generateReviewDrafts(input, { provider, directory, report = () => {} }) {
  const output = { format: 'ringo-review-drafts-v1', catalogVersion: CATALOG_VERSION, featureVersion: FEATURE_VERSION,
    cases: [], failures: [] };
  for (const item of normalizeCases(input)) {
    try {
      const image = await photoFromPath(directory, item.image);
      const distinct = new Map();
      for (let attempt = 0; attempt < 2 && distinct.size < targetCount; attempt++) {
        const result = await generateArrangement({
          provider,
          text: item.text,
          image,
          count: targetCount,
          jobId: `${item.id}-${attempt + 1}`,
          signal: AbortSignal.timeout(240_000),
          report: details => report({ id: item.id, attempt: attempt + 1, ...details }),
        });
        const sourceOrder = [...result.candidates].sort((left, right) => left.generatorIndex - right.generatorIndex);
        for (const candidate of sourceOrder) {
          const key = fingerprint(candidate);
          if (!distinct.has(key) && distinct.size < targetCount) {
            distinct.set(key, { ...candidate, generatorIndex: candidate.generatorIndex + targetCount * attempt });
          }
        }
      }
      if (distinct.size !== targetCount) throw new Error(`实际获得 ${distinct.size} 个四轨候选。`);
      output.cases.push({
        id: item.id, familyId: item.familyId, title: item.title, text: item.text,
        ...(image ? { photo: { type: image.mimeType, base64: image.bytes.toString('base64') } } : {}),
        candidates: [...distinct.values()],
      });
      report({ id: item.id, status: 'ready', candidateCount: distinct.size });
    } catch (error) {
      const reason = error.code || error.message;
      output.failures.push({ id: item.id, reason });
      report({ id: item.id, status: 'failed', reason });
    }
  }
  return output;
}

async function main() {
  const [inputPath, outputPath, unexpected] = process.argv.slice(2);
  if (!inputPath || !outputPath || unexpected) throw new Error('用法：node --env-file=.env.server.local scripts/generate-review-drafts.js cases.json drafts.json');
  const provider = createDashScopeProvider(serverConfig().provider);
  if (!provider.ready) throw new Error('请在服务端环境设置 DASHSCOPE_API_KEY 与 DASHSCOPE_BASE_URL。');
  const data = JSON.parse(await readFile(inputPath, 'utf8'));
  const result = await generateReviewDrafts(data, {
    provider, directory: dirname(resolve(inputPath)), report: event => process.stderr.write(JSON.stringify(event) + '\n'),
  });
  await writeFile(outputPath, JSON.stringify(result) + '\n', { flag: 'wx', mode: 0o600 });
  if (result.failures.length) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(error => { process.stderr.write(error.message + '\n'); process.exitCode = 1; });
}
