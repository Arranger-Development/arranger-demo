import generalUser from './generaluser-gs.json' with { type: 'json' };
import { PERFORMANCE_SAMPLE_BANKS } from '../../src/data/performanceTimbres.js';

export const ROLES = Object.freeze(['drums', 'chord', 'bass', 'melody']);
export const CATALOG_VERSION = 'ringo-jam-gs-v1';
export const SOUNDFONT_SHA256 = generalUser.soundfontSha256;
export const SOUNDFONT_ASSET = `assets/soundfont/${SOUNDFONT_SHA256}.sf2`;
export const LEGACY_DRUM_KEYS = Object.freeze({ kick: 36, snare: 38, hihat: 42 });
const kitByProgram = new Map(generalUser.timbres.filter(entry => entry.kind === 'percussion')
  .map(entry => [entry.midiProgram, entry]));

export const SOUNDFONT_TIMBRES = Object.freeze(generalUser.timbres.map(entry => {
  const alias = entry.midiBank === 120 ? kitByProgram.get(entry.midiProgram) : null;
  const drum = entry.kind === 'percussion' || Boolean(alias);
  return Object.freeze({
    id: entry.id,
    label: entry.name,
    backend: 'sf2',
    bank: entry.midiBank,
    program: entry.midiProgram,
    kind: drum ? 'percussion' : 'pitched',
    roles: drum ? ['drums'] : ROLES.slice(1),
    keyRanges: entry.keyRanges,
    drumMidiRanges: drum ? entry.keyRanges : undefined,
    ...(alias ? { aliasOf: alias.id } : {}),
  });
}));

const wav = Object.values(PERFORMANCE_SAMPLE_BANKS).map(entry => ({
  id: entry.id, label: entry.label, backend: 'wav', kind: entry.track === 'drums' ? 'percussion' : 'pitched',
  roles: [entry.track], sampleFiles: entry.sampleFiles,
}));
const catalog = new Map([...wav, ...SOUNDFONT_TIMBRES].map(entry => [entry.id, entry]));
export const getTimbre = id => catalog.get(id) ?? null;
export const timbresForRole = role => [...catalog.values()].filter(entry => entry.roles.includes(role));
export const isTimbreCompatible = (role, id) => getTimbre(id)?.roles.includes(role) ?? false;
export const drumKeyFromInstrument = instrument => typeof instrument === 'string' && /^midi:(0|[1-9]\d{0,2})$/.test(instrument)
  ? Number(instrument.slice(5)) : LEGACY_DRUM_KEYS[instrument];
export const drumInstrumentFromKey = key => Number.isInteger(key) && key >= 0 && key <= 127 ? `midi:${key}` : null;
export function permitsDrumKey(id, key) {
  const entry = getTimbre(id);
  if (entry?.kind !== 'percussion' || !Number.isInteger(key)) return false;
  return entry.backend === 'sf2'
    ? entry.drumMidiRanges.some(([min, max]) => key >= min && key <= max)
    : Object.values(LEGACY_DRUM_KEYS).includes(key);
}

export function drumKeysForTimbre(id) {
  return getTimbre(id)?.drumMidiRanges?.flatMap(([min, max]) => (
    Array.from({ length: max - min + 1 }, (_, i) => min + i)
  )) ?? [];
}

const pitches = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
export function midiKeyFromNote(note) {
  const match = /^([A-G]#?)(-?\d+)$/.exec(note);
  return match ? (Number(match[2]) + 1) * 12 + pitches.indexOf(match[1]) : null;
}
export function permitsPitchedKey(id, key) {
  const entry = getTimbre(id);
  return entry?.kind === 'pitched' && Number.isInteger(key) && (entry.backend === 'wav'
    || entry.keyRanges.some(([min, max]) => key >= min && key <= max));
}
