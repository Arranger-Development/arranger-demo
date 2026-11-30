import { withPerformanceTimbre } from '../data/performanceTimbres.js';
import { getSoundFontTimbre, midiKeyForDrum } from './soundfont/events.js';
import {
  CHORD_SPAN,
  STEPS_PER_BAR,
  TOTAL_BARS,
} from '../domain/musicConstants.js';
import { BASS_NOTE_IDS } from '../data/bassNotes.js';
import {
  getDrumsCellInstruments,
  getDrumsCellTimingOffset,
  getDrumsCellVelocity,
} from '../domain/drumsCells.js';
import {
  createChordTonePitches,
  getChordCellNotes,
  getChordDefinition,
  getChordRemovedTonePitches,
  getChordNoteOctave,
  getChordNotePitch,
  getChordToneRoots,
} from '../domain/chordCells.js';
import { getMelodyCellNotes } from '../domain/melodyCells.js';
import { getTrackTypeFromInstanceId } from '../domain/trackInstances.js';
import { expandNotePerformances } from '../domain/notePerformances.js';

const PLAYBACK_TRACK_TYPE_ORDER = Object.freeze(['drums', 'bass', 'chord', 'melody']);

function normalizeMatrixSource(matrixSource) {
  return typeof matrixSource === 'function' ? matrixSource : () => matrixSource;
}

function extractDrumsInstruments(cell) {
  return getDrumsCellInstruments(cell);
}

function createDrumsEvent(bar, step, instrument, cell) {
  const event = {
    type: 'drums',
    trackId: 'drums',
    bar,
    step,
    instrument,
  };
  const timingOffset = getDrumsCellTimingOffset(cell, instrument);
  const velocity = getDrumsCellVelocity(cell, instrument);
  if (timingOffset !== 0) event.timingOffset = timingOffset;
  if (velocity !== 1) event.velocity = velocity;
  return event;
}

function createNotesFromToneRoots(root, toneRoots, tonePitches = null) {
  return createChordTonePitches(root, toneRoots, tonePitches);
}

function createChordNotes(root) {
  const definition = getChordDefinition(root);
  if (!definition) return [];

  return createNotesFromToneRoots(definition.root, definition.toneRoots, definition.tonePitches);
}

function createSingleNotes(noteRoots) {
  if (!noteRoots.length) return [];

  const hasExplicitOctave = noteRoots.some((noteRoot) => getChordNoteOctave(noteRoot) !== null);
  if (!hasExplicitOctave) return createNotesFromToneRoots(noteRoots[0], noteRoots);

  return noteRoots.map((noteRoot) => getChordNotePitch(noteRoot)).filter(Boolean);
}

function withChordFeel(event, cell) {
  if (Number.isFinite(cell?.timingOffset) && cell.timingOffset !== 0) {
    event.timingOffset = cell.timingOffset;
  }
  if (Number.isFinite(cell?.velocity) && cell.velocity !== 1) {
    event.velocity = cell.velocity;
  }
  return event;
}

function createChordNotesWithAddedNotes(root, toneRoots, addedNotes, removedTonePitches = [], tonePitches = null) {
  const legacyAddedNotes = addedNotes.filter((note) => getChordNoteOctave(note) === null);
  const exactAddedNotes = addedNotes
    .filter((note) => getChordNoteOctave(note) !== null)
    .map((note) => getChordNotePitch(note))
    .filter(Boolean);
  const removedPitches = new Set(removedTonePitches);

  return [
    ...createNotesFromToneRoots(root, toneRoots, tonePitches).filter((note) => !removedPitches.has(note)),
    ...createNotesFromToneRoots(root, legacyAddedNotes),
    ...exactAddedNotes,
  ];
}

function isChordTriggerStep(step) {
  return Number.isInteger(step) && step % CHORD_SPAN === 0;
}

function isGrooveChordHit(cell) {
  return cell?.type === 'chord' && cell.grooveTemplateId && cell.duration === '16n';
}

function extractChordEvent(cell, bar, step) {
  if (!cell) return null;

  if (cell.type === 'note' || cell.type === 'notes') {
    const noteRoots = getChordCellNotes(cell);
    const notes = createSingleNotes(noteRoots);
    if (!notes.length) return null;

    return withChordFeel({
      type: 'chord',
      trackId: 'chord',
      bar,
      step,
      root: null,
      quality: 'notes',
      label: cell.label ?? noteRoots.join('/'),
      notes,
      duration: cell.duration ?? '16n',
      ...(Number.isFinite(cell.durationSteps) && cell.durationSteps > 0 ? { durationSteps: cell.durationSteps } : {}),
      ...(cell.timbreId ? { timbreId: cell.timbreId } : {}),
      ...(cell.playbackMode === 'natural' ? { playbackMode: 'natural' } : {}),
    }, cell);
  }

  const isChordLike = cell.type === 'chord' || (!cell.type && (cell.root || cell.label));
  if (!isChordLike) return null;

  const addedNotes = getChordCellNotes(cell);
  if (isGrooveChordHit(cell)) {
    const toneRoots = cell.toneRoots ?? getChordToneRoots(cell.label ?? cell.root);
    const notes = createChordNotesWithAddedNotes(
      cell.root,
      toneRoots,
      addedNotes,
      getChordRemovedTonePitches(cell),
      cell.tonePitches,
    );
    if (!notes.length) return null;

    return withChordFeel({
      type: 'chord',
      trackId: 'chord',
      bar,
      step,
      root: cell.root,
      quality: cell.quality ?? 'maj',
      label: cell.label ?? cell.root,
      notes,
      duration: cell.duration,
    }, cell);
  }

  if (!isChordTriggerStep(step)) {
    const notes = createSingleNotes(addedNotes);
    if (!notes.length) return null;

    return withChordFeel({
      type: 'chord',
      trackId: 'chord',
      bar,
      step,
      root: null,
      quality: 'notes',
      label: addedNotes.join('/'),
      notes,
      duration: '16n',
    }, cell);
  }

  const toneRoots = cell.toneRoots ?? getChordToneRoots(cell.label ?? cell.root);
  const notes = createChordNotesWithAddedNotes(
    cell.root,
    toneRoots,
    addedNotes,
    getChordRemovedTonePitches(cell),
    cell.tonePitches,
  );
  if (!notes.length) return null;

  return withChordFeel({
    type: 'chord',
    trackId: 'chord',
    bar,
    step,
    root: cell.root,
    quality: cell.quality ?? 'maj',
    label: cell.label ?? cell.root,
    notes,
    duration: '4n',
  }, cell);
}

function createMelodyEvent(cell, note, bar, step) {
  const event = {
    type: 'melody',
    trackId: 'melody',
    bar,
    step,
    note,
    duration: cell.duration ?? '16n',
  };
  if (Number.isFinite(cell.durationSteps) && cell.durationSteps > 0) event.durationSteps = cell.durationSteps;
  if (Number.isFinite(cell.noteDurationSteps?.[note]) && cell.noteDurationSteps[note] > 0) event.durationSteps = cell.noteDurationSteps[note];
  if (Number.isFinite(cell.timingOffset)) event.timingOffset = cell.timingOffset;
  if (cell.timbreId) event.timbreId = cell.timbreId;
  if (cell.playbackMode === 'natural') event.playbackMode = 'natural';
  if (Number.isFinite(cell.velocity)) event.velocity = cell.velocity;
  return event;
}

function extractMelodyEvent(cell, bar, step) {
  const notes = getMelodyCellNotes(cell);
  return notes.length === 1 ? createMelodyEvent(cell, notes[0], bar, step) : null;
}

function extractMelodyEvents(cell, bar, step) {
  return getMelodyCellNotes(cell).map((note) => createMelodyEvent(cell, note, bar, step));
}

function extractBassEvent(cell, bar, step) {
  if (!cell || !BASS_NOTE_IDS.includes(cell.note)) return null;

  return {
    type: 'bass',
    trackId: 'bass',
    bar,
    step,
    note: cell.note,
    duration: cell.duration ?? '16n',
    ...(Number.isFinite(cell.durationSteps) && cell.durationSteps > 0 ? { durationSteps: cell.durationSteps } : {}),
    ...(Number.isFinite(cell.timingOffset) ? { timingOffset: cell.timingOffset } : {}),
    ...(Number.isFinite(cell.velocity) ? { velocity: cell.velocity } : {}),
  };
}

function createMatrixPlaybackAdapter(matrixSource, options = {}) {
  const readMatrix = normalizeMatrixSource(matrixSource);
  const totalBars = options.totalBars ?? TOTAL_BARS;
  const stepsPerBar = options.stepsPerBar ?? STEPS_PER_BAR;
  const totalSteps = totalBars * stepsPerBar;
  const melodyAttacks = new WeakMap();

  function nextMelodyAttack(bars, length, position) {
    let cached = melodyAttacks.get(bars);
    if (cached?.length !== length) {
      const attacks = bars.slice(0, length / stepsPerBar).flatMap((bar, index) => (bar ?? []).flatMap((cell, step) => {
        const events = expandNotePerformances(extractMelodyEvents(cell, index, step), cell);
        return events.map(event => index * stepsPerBar + step + (event.timingOffset ?? 0));
      })).sort((a, b) => a - b);
      cached = { length, attacks };
      melodyAttacks.set(bars, cached);
    }
    const { attacks } = cached;
    let low = 0, high = attacks.length;
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      if (attacks[mid] <= position + 1e-7) low = mid + 1;
      else high = mid;
    }
    return (attacks[low] ?? attacks[0] + length) - position;
  }

  function getPositionForFlatStep(flatStep) {
    const normalizedStep = ((flatStep % totalSteps) + totalSteps) % totalSteps;

    return {
      bar: Math.floor(normalizedStep / stepsPerBar),
      step: normalizedStep % stepsPerBar,
    };
  }

  function getEventsForStep(bar, step, flatStep = bar * stepsPerBar + step) {
    const source = readMatrix();
    const matrix = source?.matrix ?? source;
    const instanceAware = Boolean(source?.matrix);
    const trackInstancesById = source?.trackInstancesById ?? null;
    const trackOrder = source?.trackOrder ?? PLAYBACK_TRACK_TYPE_ORDER;

    return PLAYBACK_TRACK_TYPE_ORDER.flatMap((trackType) => (
      trackOrder
        .filter((trackId) => (
          trackInstancesById?.[trackId]?.type
          ?? getTrackTypeFromInstanceId(trackId)
        ) === trackType)
        .flatMap((trackId) => {
          const phraseLength = source?.phraseBars?.[trackId];
          const length = (Number.isInteger(phraseLength) && phraseLength > 0 ? phraseLength : totalBars) * stepsPerBar;
          const local = ((flatStep - (source?.trackStepOffsets?.[trackId] ?? 0)) % length + length) % length;
          const sourceBar = Math.floor(local / stepsPerBar), sourceStep = local % stepsPerBar;
          const trackBars = matrix?.[trackId];
          const cell = trackBars?.[sourceBar]?.[sourceStep] ?? null;
          let events = [];
          if (trackType === 'drums') {
            events = Array.isArray(cell?.drumHits) ? cell.drumHits.filter(hit => extractDrumsInstruments(cell).includes(hit.instrument)).map(hit => ({
              ...createDrumsEvent(bar, step, hit.instrument, cell),
              timingOffset: hit.offsetSteps, durationSteps: hit.durationSteps, velocity: hit.velocity,
              ...(Number.isInteger(hit.midiKey) ? { midiKey: hit.midiKey } : {}),
            })) : extractDrumsInstruments(cell).map((instrument) => (
              createDrumsEvent(bar, step, instrument, cell)
            ));
          } else if (trackType === 'bass') {
            const event = extractBassEvent(cell, bar, step);
            if (event) events = [event];
          } else if (trackType === 'chord') {
            const event = extractChordEvent(cell, bar, sourceStep);
            if (event) event.step = step;
            if (event) {
              if (cell.noteDurationSteps) {
                const groups = new Map();
                for (const note of event.notes) {
                  const steps = cell.noteDurationSteps[note];
                  const durationSteps = Number.isFinite(steps) && steps > 0 ? steps : event.durationSteps ?? 1;
                  if (!groups.has(durationSteps)) groups.set(durationSteps, []);
                  groups.get(durationSteps).push(note);
                }
                events = [...groups].map(([durationSteps, notes]) => ({ ...event, notes, durationSteps }));
              } else events = [event];
            }
          } else if (trackType === 'melody') {
            events = extractMelodyEvents(cell, bar, step);
          }

          const performances = expandNotePerformances(events, cell);
          if (trackType === 'melody' && cell?.playbackMode === 'gated' && cell.notePerformances) {
            performances.sort((a, b) => (a.timingOffset ?? 0) - (b.timingOffset ?? 0));
          }
          const soundFont = getSoundFontTimbre(cell?.requestedTimbreId ?? cell?.timbreId);
          return performances.map((event) => {
            const resolved = {
              ...event,
              ...(instanceAware ? { trackId, trackType } : {}),
              ...(cell?.playbackMode === 'gated' ? { playbackMode: 'gated' } : {}),
              ...(trackType === 'melody' && cell?.humMelodyTail && {
                humMelodyTail: true,
                nextAttackSteps: nextMelodyAttack(trackBars, length, local + (event.timingOffset ?? 0)),
              }),
            };
            if (soundFont) return {
              ...resolved,
              timbreId: soundFont.id,
              ...(trackType === 'drums' ? { midiKey: midiKeyForDrum(event.instrument, event.midiKey) } : {}),
            };
            return withPerformanceTimbre(resolved, cell?.requestedTimbreId);
          });
        })
    ));
  }

  return {
    getEventsForFlatStep: (flatStep) => {
      const { bar, step } = getPositionForFlatStep(flatStep);

      return getEventsForStep(bar, step, flatStep);
    },
    getEventsForStep,
    getPositionForFlatStep,
    stepsPerBar,
    totalBars,
    totalSteps,
  };
}

export {
  createChordNotes,
  createMatrixPlaybackAdapter,
  extractBassEvent,
  extractChordEvent,
  extractDrumsInstruments,
  extractMelodyEvent,
  extractMelodyEvents,
};
