import { drumInstrumentFromKey, drumKeyFromInstrument, drumKeysForTimbre, getTimbre, LEGACY_DRUM_KEYS } from '../../shared/arrangement/catalog.js';
import { getDrumsCellInstruments } from '../domain/drumsCells.js';
import { jamDrumVoiceLabel } from './jamSelectionOptions.js';

export function jamDrumRows(timbreId, bars = [], extraKeys = []) {
  const keys = [...new Set(drumKeysForTimbre(timbreId))].sort((a, b) => a - b);
  const commonKeys = Object.values(LEGACY_DRUM_KEYS);
  const defaults = [48, 56].includes(getTimbre(timbreId)?.program) || !commonKeys.every(key => keys.includes(key))
    ? keys.slice(0, 3) : commonKeys;
  const used = new Set(bars.flatMap(bar => bar.flatMap(cell => getDrumsCellInstruments(cell).map(drumKeyFromInstrument))));
  const extras = new Set(extraKeys);
  const voices = keys.map(midiKey => ({
    id: drumInstrumentFromKey(midiKey), midiKey, label: jamDrumVoiceLabel(timbreId, midiKey),
    locked: defaults.includes(midiKey) || used.has(midiKey),
  }));
  // The three default rows keep their positions even when other keys are added.
  const defaultRows = defaults.map(key => voices.find(voice => voice.midiKey === key)).filter(Boolean);
  const otherRows = voices.filter(voice => !defaults.includes(voice.midiKey) && (voice.locked || extras.has(voice.midiKey)));
  return { voices, rows: [...defaultRows, ...otherRows] };
}
