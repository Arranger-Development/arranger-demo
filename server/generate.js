import { compileCandidates, FIXED_WEIGHTS, normalizeIntent, rankCandidates, shortlistTimbres } from '../shared/arrangement/music.js';
import { ProviderError } from './dashscope.js';

const modelInvalid = () => new ProviderError('MODEL_OUTPUT_INVALID', '模型未返回可用谱面，请调整描述后重试。');

export async function generateArrangement({
  provider, weights = FIXED_WEIGHTS, text, image, signal, count = 3, jobId, onStage = () => {}, report,
}) {
  const rawIntent = await provider.understand({ text, image, signal, report });
  signal?.throwIfAborted();
  let intent;
  try {
    intent = normalizeIntent(rawIntent, text);
  } catch {
    throw new ProviderError('INTENT_INVALID', '模型未能解析编排意图，请调整描述后重试。');
  }
  const shortlist = shortlistTimbres(intent);
  let errors;
  let candidates;
  for (let attempt = 0; attempt < 2; attempt++) {
    onStage('generating');
    let result;
    try {
      result = await provider.generate({ intent, shortlist, count, errors, signal, report });
    } catch (error) {
      if (error.code !== 'MODEL_OUTPUT_INVALID') throw error;
      if (attempt === 0) {
        errors = ['Return a complete JSON object with a candidates array.'];
        continue;
      }
      throw modelInvalid();
    }
    signal?.throwIfAborted();
    onStage('validating');
    ({ candidates, errors } = compileCandidates(result?.candidates, {
      intent, shortlist, count, jobId, generatorModel: provider.model,
    }));
    if (candidates.length) break;
  }
  if (!candidates?.length) throw modelInvalid();
  onStage('ranking');
  return { intent, candidates: rankCandidates(candidates, weights) };
}
