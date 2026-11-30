import { BASS_NOTE_IDS } from '../../src/data/bassNotes.js';
import { MELODY_NOTE_IDS } from '../../src/data/melodyScales.js';
import { CHORD_GRID_OCTAVES } from '../../src/domain/chordCells.js';
import { createPianoRollNotes } from '../../src/data/pianoRollNotes.js';
import {
  CATALOG_VERSION, LEGACY_DRUM_KEYS, ROLES, drumInstrumentFromKey, drumKeysForTimbre,
  getTimbre, isTimbreCompatible, midiKeyFromNote, permitsDrumKey, permitsPitchedKey, timbresForRole,
} from './catalog.js';

const object = properties => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });
const string = maxLength => ({ type: 'string', minLength: 1, maxLength });
const integer = (minimum, maximum) => ({ type: 'integer', minimum, maximum });
export const INTENT_SCHEMA = object({
  summary: string(450),
  style: string(96),
  drumDensity: { type: 'string', enum: ['sparse', 'balanced', 'busy'] },
  preferredTimbres: { type: 'array', items: string(90), maxItems: 8 },
  bpm: { type: ['integer', 'null'], minimum: 40, maximum: 240 },
});
const eventSchema = object({ step: integer(0, 63), duration: integer(1, 16), velocity: integer(1, 127), midiKey: integer(0, 127) });
export const draftSchema = count => object({
  candidates: { type: 'array', minItems: count, maxItems: count, items: object({
    name: string(72), direction: string(120), bpm: integer(40, 240),
    tracks: { type: 'array', minItems: 4, maxItems: 4, items: object({
      role: { type: 'string', enum: ROLES }, timbreId: string(64),
      events: { type: 'array', minItems: 1, maxItems: 192, items: eventSchema },
    }) },
  }) },
});

const tidy = (value, limit) => typeof value === 'string' ? value.trim().slice(0, limit) : '';
export function extractExplicitBpm(text = '') {
  const match = /(?:^|[^\d])(\d{1,3})\s*(?:BPM\b|拍\s*\/\s*分)/i.exec(text)
    ?? /\bBPM\s*[:：=]?\s*(\d{1,3})(?!\d)/i.exec(text);
  return match ? Number(match[1]) : null;
}
export function normalizeIntent(raw, text = '') {
  if (!raw || !tidy(raw.summary, 450)) throw new Error('模型未返回有效的音乐意图。');
  const explicitBpm = extractExplicitBpm(text);
  if (explicitBpm !== null && (explicitBpm < 40 || explicitBpm > 240)) throw new Error('Jam 支持 40–240 BPM。');
  return {
    summary: tidy(raw.summary, 450), style: tidy(raw.style, 96) || 'Chill / Lo-fi',
    drumDensity: ['sparse', 'balanced', 'busy'].includes(raw.drumDensity) ? raw.drumDensity : 'balanced',
    preferredTimbres: (Array.isArray(raw.preferredTimbres) ? raw.preferredTimbres : []).map(value => tidy(value, 90)).filter(Boolean).slice(0, 8),
    bpm: explicitBpm ?? (Number.isInteger(raw.bpm) && raw.bpm >= 40 && raw.bpm <= 240 ? raw.bpm : null),
    explicitBpm,
  };
}

const favorites = {
  drums: ['deep-autumn-drums', 'gm-standard-kit', 'gs-kit-8', 'gs-kit-16', 'gs-kit-24', 'gs-kit-32'],
  chord: ['deep-autumn-chord', 'gm-electric-piano', 'gm-piano', 'gm-clavinet', 'gm-nylon-guitar', 'gm-warm-pad'],
  bass: ['deep-autumn-bass', 'gm-upright-bass', 'gm-fretless-bass', 'gm-synth-bass', 'gm-33', 'gm-34'],
  melody: ['deep-autumn-melody', 'gm-vibraphone', 'gm-electric-piano', 'gm-clarinet', 'gm-cello', 'gm-8'],
};
const aliases = {
  '钢琴': 'gm-piano', '电钢琴': 'gm-electric-piano', '尼龙弦吉他': 'gm-nylon-guitar',
  '合成贝斯': 'gm-synth-bass', '电贝斯': 'gm-33', '颤音琴': 'gm-vibraphone', '单簧管': 'gm-clarinet',
};
export function shortlistTimbres(intent) {
  return Object.fromEntries(ROLES.map(role => {
    const entries = timbresForRole(role).filter(entry => !entry.aliasOf
      && (role === 'drums' || [...melodicNotes[role].keys()].some(key => permitsPitchedKey(entry.id, key))));
    const matched = intent.preferredTimbres.flatMap(value => {
      const term = value.toLowerCase();
      const preferredId = aliases[term] ?? term;
      const exact = entries.find(entry => entry.id === preferredId || entry.label.toLowerCase() === term);
      return exact ? [exact.id] : entries.filter(entry => entry.label.toLowerCase().includes(term)).slice(0, 1).map(entry => entry.id);
    });
    const ids = [...new Set([favorites[role][0], ...matched, ...favorites[role]])].slice(0, 6);
    return [role, ids.map(id => {
      const entry = getTimbre(id);
      return { id, label: entry.label, ...(role === 'drums'
        ? { keys: entry.backend === 'sf2' ? drumKeysForTimbre(id) : Object.values(LEGACY_DRUM_KEYS) }
        : { keys: [...melodicNotes[role].keys()].filter(key => permitsPitchedKey(id, key)).sort((a, b) => a - b) }) };
    })];
  }));
}

const midiNoteMap = notes => new Map(notes.map(note => [midiKeyFromNote(note), note]));
const melodicNotes = {
  bass: midiNoteMap(BASS_NOTE_IDS), melody: midiNoteMap(MELODY_NOTE_IDS),
  chord: midiNoteMap(createPianoRollNotes({ lowestOctave: Math.min(...CHORD_GRID_OCTAVES), octaveCount: CHORD_GRID_OCTAVES.length }).map(note => note.note)),
};

function invalid(message) { throw new Error(message); }
const within = (n, min, max) => Number.isInteger(n) && n >= min && n <= max;
const byStart = (a, b) => a.step - b.step || a.midiKey - b.midiKey;
function validateTrack(track, role, shortlist) {
  const id = track?.timbreId;
  if (!isTimbreCompatible(role, id) || !shortlist[role]?.some(entry => (entry.id ?? entry) === id)) {
    invalid(`${role} 使用了未授权的音色。`);
  }
  if (!Array.isArray(track.events) || !track.events.length || track.events.length > 192) invalid(`${role} 音符数量无效。`);
  if (track.events.some(e => !e || !within(e.step, 0, 63) || !within(e.duration, 1, 16) || !within(e.velocity, 1, 127)
    || e.step + e.duration > 64 || (role === 'bass' || role === 'chord') && e.step % 16 + e.duration > 16
    || !(role === 'drums' ? permitsDrumKey(id, e.midiKey) : melodicNotes[role].has(e.midiKey) && permitsPitchedKey(id, e.midiKey)))) {
    invalid(`${role} 有越界的音符、格位、力度或时值。`);
  }
  const events = [...track.events].sort(byStart);
  const releases = new Map();
  for (const event of events) {
    const key = role === 'bass' ? 'bass' : event.midiKey;
    if ((releases.get(key) ?? -1) > event.step) invalid(`${role} 有重叠音符。`);
    releases.set(key, event.step + (role === 'drums' ? 1 : event.duration));
  }
  return { role, id, events };
}

function toPhrase({ role, id, events }) {
  const bars = Array.from({ length: 4 }, () => Array(16).fill(null));
  for (const { step, duration, velocity, midiKey } of events) {
    const bar = bars[Math.floor(step / 16)];
    const i = step % 16;
    const hit = { offsetSteps: 0, durationSteps: duration, velocity: velocity / 127 };
    if (role === 'drums') {
      const soundfont = getTimbre(id).backend === 'sf2';
      const instrument = soundfont ? drumInstrumentFromKey(midiKey) : Object.keys(LEGACY_DRUM_KEYS).find(k => LEGACY_DRUM_KEYS[k] === midiKey);
      const cell = bar[i] ??= { instruments: [], drumHits: [] };
      cell.instruments.push(instrument);
      cell.drumHits.push({ instrument, ...hit, ...(soundfont ? { midiKey } : {}) });
      continue;
    }
    const note = melodicNotes[role].get(midiKey);
    const cell = bar[i] ??= { type: role === 'chord' ? 'notes' : role, duration: '16n',
      noteDurationSteps: {}, notePerformances: {}, ...(role === 'bass' ? { note, durationSteps: duration } : { notes: [] }) };
    if (role !== 'bass') cell.notes.push(note);
    if (role === 'chord') cell.label = cell.notes.join('/');
    cell.noteDurationSteps[note] = duration;
    cell.notePerformances[note] = [hit];
  }
  return { trackId: role, timbreId: id, bars };
}

export const FEATURE_VERSION = 1;
export const FEATURE_NAMES = Object.freeze(['drumDensityMatch', 'bassHarmonyMatch']);
export const FIXED_WEIGHTS = Object.freeze({
  featureVersion: FEATURE_VERSION, rankerVersion: 'fixed-v1',
  coefficients: Object.freeze({ drumDensityMatch: 0.7, bassHarmonyMatch: 0.3 }),
});
export function validateWeights(value) {
  if (value?.featureVersion !== FEATURE_VERSION || typeof value.rankerVersion !== 'string'
    || !value.rankerVersion.trim() || value.rankerVersion.length > 80
    || Object.keys(value.coefficients ?? {}).length !== FEATURE_NAMES.length
    || !FEATURE_NAMES.every(key => Number.isFinite(value.coefficients?.[key]))) return null;
  return value;
}
function featuresFor(tracks, intent) {
  const drums = tracks[0].events, chord = tracks[1].events, bass = tracks[2].events;
  const density = new Set(drums.map(hit => hit.step)).size;
  const target = { sparse: 12, balanced: 24, busy: 36 }[intent.drumDensity] ?? 24;
  return {
    drumDensityMatch: 1 - Math.abs(density - target) / 64,
    bassHarmonyMatch: bass.filter(note => chord.some(voice => voice.step <= note.step
      && voice.step + voice.duration > note.step && voice.midiKey % 12 === note.midiKey % 12)).length / bass.length,
  };
}

export function compileCandidates(drafts, { intent, shortlist, count = 3, jobId, generatorModel } = {}) {
  const candidates = [], errors = [], fingerprints = new Set();
  const source = Array.isArray(drafts) ? drafts : drafts?.candidates;
  if (!Array.isArray(source)) return { candidates, errors: ['模型未返回候选数组。'] };
  for (const [generatorIndex, draft] of source.slice(0, count).entries()) {
    try {
      if (!within(draft?.bpm, 40, 240) || intent.explicitBpm !== null && intent.explicitBpm !== undefined && draft.bpm !== intent.explicitBpm) invalid('BPM 不满足明确要求。');
      if (!Array.isArray(draft.tracks) || draft.tracks.length !== ROLES.length) invalid('候选应包含四个不同的轨道。');
      const tracks = ROLES.map(role => validateTrack(draft.tracks.find(track => track?.role === role), role, shortlist));
      const fingerprint = JSON.stringify([draft.bpm, tracks.map(track => [getTimbre(track.id).aliasOf ?? track.id,
        track.events.map(e => [e.step, e.duration, e.velocity, e.midiKey])])]);
      if (fingerprints.has(fingerprint)) { errors.push(`候选 ${generatorIndex + 1} 与其他谱面重复。`); continue; }
      fingerprints.add(fingerprint);
      const candidateId = `${jobId}-${generatorIndex + 1}`, version = 1;
      candidates.push({
        candidateId, version, catalogVersion: CATALOG_VERSION, generatorIndex, generatorModel,
        featureVersion: FEATURE_VERSION, features: featuresFor(tracks, intent),
        name: tidy(draft.name, 72) || `方案 ${generatorIndex + 1}`, direction: tidy(draft.direction, 120) || 'Chill / Lo-fi',
        sessionPack: { candidateId, version, catalogVersion: CATALOG_VERSION, bpm: draft.bpm, meter: [4, 4], barCount: 4,
          tracks: Object.fromEntries(tracks.map(track => [track.role, toPhrase(track)])) },
      });
    } catch (error) { errors.push(`候选 ${generatorIndex + 1}：${error.message}`); }
  }
  return { candidates, errors };
}

export function rankCandidates(candidates, weights) {
  const active = validateWeights(weights) ?? FIXED_WEIGHTS;
  const ranked = candidates.map(candidate => ({ ...candidate, rankerVersion: active.rankerVersion,
    score: FEATURE_NAMES.reduce((score, key) => score + (candidate.features[key] ?? 0) * active.coefficients[key], 0),
  })).sort((a, b) => b.score - a.score || a.generatorIndex - b.generatorIndex);
  const directions = new Set(), distinct = [], remaining = [];
  for (const candidate of ranked) {
    const direction = candidate.direction.trim().toLowerCase();
    (directions.has(direction) ? remaining : distinct).push(candidate);
    directions.add(direction);
  }
  return [...distinct, ...remaining];
}
