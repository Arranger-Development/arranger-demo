import { drumKeyFromInstrument, getTimbre, permitsDrumKey, permitsPitchedKey } from '../../../shared/arrangement/catalog.js';

export const SOUNDFONT_TRACK_LIMIT = 16;
export const SOUNDFONT_QUANTUM = 128;
const PITCH_CLASSES = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const NOTE_LENGTH = { '1n': 16, '2n': 8, '4n': 4, '8n': 2, '16n': 1, '32n': 0.5 };

export function getSoundFontTimbre(id) {
  const timbre = getTimbre(id);
  return timbre?.backend === 'sf2' ? timbre : null;
}

export function midiKeyForDrum(instrument, midiKey) {
  const value = Number.isInteger(midiKey) ? midiKey : drumKeyFromInstrument(instrument);
  return Number.isInteger(value) && value >= 0 && value <= 127 ? value : null;
}

export function midiKeyForNote(note) {
  if (Number.isInteger(note)) return note >= 0 && note <= 127 ? note : null;
  const match = /^([A-G])([#b]?)(-?\d+)$/.exec(note ?? '');
  if (!match) return null;
  const accidental = match[2] === '#' ? 1 : match[2] === 'b' ? -1 : 0;
  const key = (Number(match[3]) + 1) * 12 + PITCH_CLASSES[match[1]] + accidental;
  return key >= 0 && key <= 127 ? key : null;
}

export function soundFontNotes(event, timbre) {
  if (timbre.kind === 'percussion') {
    const key = midiKeyForDrum(event.instrument, event.midiKey);
    return key !== null && permitsDrumKey(timbre.id, key) ? [key] : [];
  }
  return (event.notes ?? [event.note]).map(midiKeyForNote).filter(key => permitsPitchedKey(timbre.id, key));
}

export function soundFontTrigger(event, time, bpm, sampleRate) {
  const timbre = getSoundFontTimbre(event.timbreId);
  if (!timbre || !Number.isFinite(time) || !Number.isFinite(bpm) || bpm <= 0) return null;
  const notes = soundFontNotes(event, timbre);
  if (!notes.length) return null;
  const steps = Number.isFinite(event.durationSteps) && event.durationSteps > 0
    ? event.durationSteps
    : NOTE_LENGTH[event.duration] ?? 1;
  const seconds = Number.isFinite(event.duration) && event.duration > 0
    ? event.duration
    : steps * 60 / bpm / 4;
  const velocity = Number.isFinite(event.velocity) ? Math.round(event.velocity * 127) : 102;
  const frame = Math.max(0, Math.round(time * sampleRate));
  return {
    bank: timbre.bank,
    program: timbre.program,
    notes,
    velocity: Math.max(1, Math.min(127, velocity)),
    frame,
    endFrame: frame + Math.max(1, Math.round(seconds * sampleRate)),
  };
}
