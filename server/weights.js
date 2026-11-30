import { stat, readFile } from 'node:fs/promises';
import { FIXED_WEIGHTS, validateWeights } from '../shared/arrangement/music.js';

export async function loadDecisionWeights(path, report = () => {}) {
  if (path) {
    try {
      const file = await stat(path);
      if (!file.isFile() || file.size > 32 * 1024) throw new Error();
      const imported = JSON.parse(await readFile(path, 'utf8'));
      if (!validateWeights(imported)) throw new Error();
      report({ event: 'ranker_loaded', rankerVersion: imported.rankerVersion });
      return imported;
    } catch {
      report({ event: 'ranker_fallback', rankerVersion: FIXED_WEIGHTS.rankerVersion });
    }
  }
  return FIXED_WEIGHTS;
}
