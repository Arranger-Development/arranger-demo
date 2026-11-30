import { CATALOG_VERSION, drumKeyFromInstrument, getTimbre, isTimbreCompatible, midiKeyFromNote, permitsDrumKey, permitsPitchedKey } from '../../shared/arrangement/catalog.js';
import { getDrumsCellInstruments } from '../domain/drumsCells.js';
import { jamPitchedNotes } from './jamNoteEditing.js';
import { workspaceFromSessionPack } from './arrangementSession.js';
import { recordArrangementEvent } from './arrangementApi.js';
import { PERFORMANCE_TRACKS as TRACKS } from './performanceModel.js';
import { createJamProjects } from './jamProjects.js';
import { snapshotSection, TIMBRE_OPTIONS } from './performanceSession.js';
import { DEEP_AUTUMN_DRUMS, DEEP_AUTUMN_CHORD, DEEP_AUTUMN_BASS, DEEP_AUTUMN_MELODY, withPerformanceTimbre } from '../data/performanceTimbres.js';
import { normalizeBpm } from '../domain/bpm.js';
import { createClipRecord } from '../domain/clipHelpers.js';
import { MAX_PROJECT_BARS } from '../domain/projectLength.js';
import { normalizeJamSlots, firstEmptyJamSlot, removeJamSlot, moveJamSlots, relocateJamDraft, jamLauncherColumnCount } from './jamTemplateSlots.js';
import { canAdoptHumTempo, hasJamPhraseNotes, isEmptyJamPhrase } from './jamPhraseContent.js';
import { jamTrackParameters } from './jamPerformanceState.js';
import { melodyEvents } from '../preview/humHarmony.js';
import { canFollowJamMelody, HUM_SOURCE, humPlaybackBars, isJamArrangementMelody, isJamMelodyVariation } from './jamHumExpression.js';

const copy = value => structuredClone(value);
const uid = () => globalThis.crypto.randomUUID();
const byTrack = make => Object.fromEntries(TRACKS.map(t => [t, make(t)]));
const validTimbre = (role, id) => isTimbreCompatible(role, id) || TIMBRE_OPTIONS[role]?.includes(id);
const drumNotesIn = phrases => [...new Set(phrases.filter(Boolean).flatMap(phrase => phrase.bars.flatMap(bar =>
  bar.flatMap(cell => getDrumsCellInstruments(cell)))))];
export function incompatibleJamDrumKeys(phrases, nextTimbre) {
  return drumNotesIn(phrases).filter(instrument => {
    if (getTimbre(nextTimbre)?.backend === 'sf2') return !permitsDrumKey(nextTimbre, drumKeyFromInstrument(instrument));
    return instrument.startsWith('midi:') && ![36, 38, 42].includes(drumKeyFromInstrument(instrument));
  }).map(drumKeyFromInstrument);
}
export function jamTimbreConflictKeys(workspace, role, timbreId) {
  if (!TRACKS.includes(role)) return [];
  const phrases = [...workspace.templates[role], workspace.draftsByTrack?.[role],
    workspace.draft?.trackId === role && workspace.draft].filter(Boolean);
  if (role === 'drums') return incompatibleJamDrumKeys(phrases, timbreId);
  if (getTimbre(timbreId)?.backend !== 'sf2') return [];
  const keys = phrases.flatMap(phrase => phrase.bars.flatMap(bar => bar.flatMap((cell, step) =>
    jamPitchedNotes(cell, step, role).map(({ note }) => midiKeyFromNote(note)))));
  return [...new Set(keys.filter(key => key !== null && !permitsPitchedKey(timbreId, key)))];
}
export const defaultJamTimbres = () => ({ drums: DEEP_AUTUMN_DRUMS, chord: DEEP_AUTUMN_CHORD,
  bass: DEEP_AUTUMN_BASS, melody: DEEP_AUTUMN_MELODY });
export function jamInstrumentTimbre(w, track) {
  return w.timbres?.[track] ?? w.templates[track].find(phrase => phrase.id === w.selection[track])?.timbreId
    ?? w.draftsByTrack?.[track]?.timbreId ?? defaultJamTimbres()[track];
}
function reconcileDraftLocation(draft, templates) {
  if (!draft || !templates[draft.trackId]) return draft;
  const row = templates[draft.trackId];
  if (draft.editingTemplateId) {
    const saved = row.find(p => p.id === draft.editingTemplateId);
    if (saved) return { ...draft, slotIndex: saved.slotIndex };
    const detached = { ...draft, dirty: true };
    for (const key of ['id', 'editingTemplateId', 'slotIndex', 'targetSlot']) delete detached[key];
    return detached;
  }
  return row.some(p => p.slotIndex === draft.targetSlot)
    ? { ...draft, targetSlot: firstEmptyJamSlot(row) } : draft;
}
export function upgradeJamSlotLayout(w) {
  if (w.slotLayoutVersion === 1) return w;
  const templates = byTrack(t => normalizeJamSlots(w.templates[t]));
  return { ...w, slotLayoutVersion: 1, templates,
    draft: reconcileDraftLocation(w.draft, templates),
    draftsByTrack: Object.fromEntries(Object.entries(w.draftsByTrack ?? {}).map(([t, draft]) => [t, reconcileDraftLocation(draft, templates)])),
  };
}
export function jamTemplateRemoval(w, t, id) {
  if (!TRACKS.includes(t)) return null;
  const row = removeJamSlot(w.templates[t], id);
  if (!row) return null;
  const templates = { ...w.templates, [t]: row };
  const reconcile = draft => w.liveEditingVersion===1 && draft?.editingTemplateId===id ? null
    : draft?.trackId === t ? reconcileDraftLocation(draft, templates) : draft;
  return { templates,
    selection: { ...w.selection, [t]: w.selection[t] === id ? null : w.selection[t] },
    draft: reconcile(w.draft), draftsByTrack: { ...w.draftsByTrack, ...(w.draftsByTrack?.[t] ? { [t]: reconcile(w.draftsByTrack[t]) } : {}) },
  };
}
export function jamTemplateReorder(w, move) {
  const { trackId, from, to } = move;
  if (trackId != null && !TRACKS.includes(trackId) || !Number.isSafeInteger(from) || !Number.isSafeInteger(to)
    || from < 0 || to < 0 || from === to || Math.max(from, to) >= jamLauncherColumnCount(w.templates)) return null;
  const affected = trackId ? [trackId] : TRACKS;
  if (!affected.some(t => normalizeJamSlots(w.templates[t]).some(p => p.slotIndex === from))) return null;
  const templates = { ...w.templates, ...Object.fromEntries(affected.map(t => [t, moveJamSlots(w.templates[t], from, to)])) };
  return { templates, draft: relocateJamDraft(w.draft, move, templates),
    draftsByTrack: Object.fromEntries(Object.entries(w.draftsByTrack ?? {}).map(([t, draft]) => [t, relocateJamDraft(draft, move, templates)])) };
}
export const jamTemplateProjectsKey = (genre, profile) => `arranger-jam-projects:v2:${profile ?? genre}`;
// Creation-mode sorting never changes the saved Jam slotIndex bindings.
export function sortUserTemplatesForCreation(templates) {
  const savedAt = template => Number.isSafeInteger(template.savedAt) && template.savedAt > 0 ? template.savedAt : 0;
  return templates.filter(p => !isEmptyJamPhrase(p)).map((template, index) => ({ template, index }))
    .sort((a, b) => savedAt(b.template) - savedAt(a.template) || b.index - a.index)
    .map(({ template }) => template.name ? template : {...template,name:'未命名乐句'});
}
export function validTemplate(template) {
  return TRACKS.includes(template?.trackId) && typeof template.id === 'string'
    && Array.isArray(template.bars) && template.bars.length > 0 && template.bars.length <= MAX_PROJECT_BARS
    && template.bars.every(bar => Array.isArray(bar) && bar.length === 16);
}
const workspace = bpm => ({ bpm: normalizeBpm(bpm), slotLayoutVersion: 1, templates: byTrack(() => []), selection: byTrack(() => null),
  volumes: byTrack(() => 0), mutedTracks: byTrack(() => false), timbres: byTrack(() => null), draft: null, draftsByTrack: {} });

function withArrangementDefaults(phrase) {
  const melody = isJamArrangementMelody(phrase);
  const drums = phrase?.trackId === 'drums' && phrase.sourcePresetId === HUM_SOURCE;
  if ((!melody && !drums) || phrase.arrangementKnobVersion === 1) return phrase;
  const params = { ...jamTrackParameters(phrase.params, phrase.trackId), strength: 50 };
  if (melody) params.groove = 50;
  return { ...phrase, params, arrangementKnobVersion: 1 };
}

function migrateArrangementKnobs(w) {
  const migrate = phrase => {
    const next = withArrangementDefaults(phrase);
    if (next?.trackId !== 'drums' || next.sourcePresetId !== HUM_SOURCE || next.humDrumSoundingRanges) return next;
    const melody = w.templates.melody.find(item => item.slotIndex === next.slotIndex
      && (!next.humBackingMelodyId || next.humBackingMelodyId === item.id));
    if (!melody) return next;
    const ranges = melodyEvents(melody.bars).map(event => [event.start, event.start + event.duration]);
    return { ...next, humDrumSoundingRanges: ranges };
  };
  return { ...w, templates: byTrack(track => w.templates[track].map(migrate)),
    draft: migrate(w.draft), draftsByTrack: Object.fromEntries(Object.entries(w.draftsByTrack).map(([track, phrase]) => [track, migrate(phrase)])) };
}

function phraseEdit(w, draft, { create = false, slotIndex, migrate = false } = {}) {
  const t = draft?.trackId;
  if (!TRACKS.includes(t)) return null;
  const row = normalizeJamSlots(w.templates[t]);
  const id = draft.editingTemplateId ?? draft.id;
  const existing = row.find(p => p.id === id);
  if (id && !existing && !create) return null;
  const label = {drums:'鼓',chord:'和弦',bass:'贝斯',melody:'旋律'}[t];
  let number=1; while (row.some(p=>p.name===`${label}${number}`)) number++;
  let destination=existing?.slotIndex ?? slotIndex ?? draft.targetSlot ?? firstEmptyJamSlot(row);
  if (!Number.isSafeInteger(destination) || destination<0) return null;
  if (row.some(p=>p.slotIndex===destination && p.id!==existing?.id)) {
    if (!migrate) return null;
    destination=firstEmptyJamSlot(row);
  }
  draft = withArrangementDefaults(draft);
  const phrase={...copy(draft),id:existing?.id??uid(),slotIndex:destination,
    params:jamTrackParameters(draft.params,t),
    name:existing ? String(draft.name??existing.name??'').slice(0,80) : draft.name?.trim()||`${label}${number}`,
    timbreId:w.timbres?.[t]??draft.timbreId??defaultJamTimbres()[t],barCount:draft.bars?.length,
    savedAt:existing ? existing.savedAt : row.reduce((n,p)=>Math.max(n,Number.isSafeInteger(p.savedAt)?p.savedAt:0),0)+1};
  for (const field of ['editingTemplateId','targetSlot','dirty']) delete phrase[field];
  if (!validTemplate(phrase)) return null;
  const at=row.findIndex(p=>p.id===phrase.id);
  if (at<0) row.push(phrase); else row[at]=phrase;
  const view={...copy(phrase),editingTemplateId:phrase.id,dirty:false};
  return {phrase,before:existing,workspace:{...w,liveEditingVersion:1,templates:{...w.templates,[t]:row},draft:view,draftsByTrack:{...w.draftsByTrack,[t]:view}}};
}
export function createJamTemplateProjects(storage, genre, profile, bpm = 100) {
  const key = jamTemplateProjectsKey(genre, profile), listeners = new Set();
  let unreadable = false, state, liveEditing = false;
  const migrationHistory = [];
  const makeProject = (name, tempo) => ({ id: uid(), name, genreId: genre, profileId: profile, workspace: workspace(tempo), arpNotes: ['C4', 'E4', 'G4'] });
  try {
    const text = storage?.getItem(key);
    if (text) {
      const value = JSON.parse(text);
      if (value.version !== 2 || !Array.isArray(value.projects) || !value.projects.length) throw new Error('Invalid template projects');
      const ids = new Set();
      for (const p of value.projects) {
        if (!p.id || ids.has(p.id) || !p.workspace?.templates) throw new Error('Invalid project');
        ids.add(p.id);
        for (const t of TRACKS) {
          if (!Array.isArray(p.workspace.templates[t]) || !p.workspace.templates[t].every(x => validTemplate(x) && x.trackId === t)) throw new Error('Invalid templates');
          p.workspace.templates[t] = normalizeJamSlots(p.workspace.templates[t]);
        }
        p.workspace = { ...workspace(bpm), ...p.workspace, slotLayoutVersion: p.workspace.slotLayoutVersion ?? 0, bpm: normalizeBpm(p.workspace.bpm) };
        p.workspace.timbres = byTrack(t => validTimbre(t, p.workspace.timbres?.[t]) ? p.workspace.timbres[t] : null);
        p.workspace.draftsByTrack ??= {};
        if (TRACKS.includes(p.workspace.draft?.trackId) && !p.workspace.draftsByTrack[p.workspace.draft.trackId]) {
          p.workspace.draftsByTrack = { ...p.workspace.draftsByTrack, [p.workspace.draft.trackId]: p.workspace.draft };
        }
        const replaceLegacyTimbre = phrase => phrase?.timbreId === 'hum-sustain'
          ? { ...phrase, timbreId: p.workspace.timbres.melody ?? DEEP_AUTUMN_MELODY } : phrase;
        p.workspace.templates.melody = p.workspace.templates.melody.map(replaceLegacyTimbre);
        if (p.workspace.draft?.trackId === 'melody') p.workspace.draft = replaceLegacyTimbre(p.workspace.draft);
        if (p.workspace.draftsByTrack.melody) p.workspace.draftsByTrack.melody = replaceLegacyTimbre(p.workspace.draftsByTrack.melody);
        for (const t of TRACKS) if (!p.workspace.templates[t].some(x => x.id === p.workspace.selection[t])) p.workspace.selection[t] = null;
        p.workspace = migrateArrangementKnobs(upgradeJamSlotLayout(p.workspace));
      }
      state = { ...value, activeId: ids.has(value.activeId) ? value.activeId : value.projects[0].id };
    }
  } catch { unreadable = true; }
  if (!state) {
    const old = createJamProjects(storage, genre, profile, bpm).getSnapshot();
    const projects = old.projects.map(p => {
      const next = { ...makeProject(p.name, p.workspace.session.bpm), id: p.id, arpNotes: p.arpNotes };
      const seen = byTrack(() => new Map());
      for (const section of p.workspace.session.sections) {
        const snap = snapshotSection(p.workspace.drafts[section.id] ?? section, genre, profile);
        if (!snap) continue;
        for (const t of TRACKS) {
          if (!section.selection[t]) continue;
          const bars = snap.matrix[t].slice(0, snap.phraseBars[t]);
          const signature = JSON.stringify([bars, snap.timbres[t]]);
          let id = seen[t].get(signature);
          if (!id) {
            id = uid(); seen[t].set(signature, id);
            next.workspace.templates[t].push({ id, trackId: t, name: `${section.name} · ${snap.phraseNames[t]}`,
              bars, barCount: bars.length, timbreId: snap.timbres[t], sourcePresetId: section.selection[t] });
          }
          next.workspace.selection[t] = id;
        }
      }
      next.workspace.volumes = { ...p.workspace.session.volumes };
      next.workspace.mutedTracks = { ...p.workspace.session.mutedTracks };
      return next;
    });
    state = { version: 2, activeId: old.activeId, projects };
  }
  for (const p of state.projects) for (const t of TRACKS) p.workspace.templates[t] = normalizeJamSlots(p.workspace.templates[t]);
  const current = () => state.projects.find(p => p.id === state.activeId);
  function commit(next, retainOnFailure = true) {
    let error;
    try {
      if (!storage || unreadable) throw new Error('Storage unavailable');
      storage.setItem(key, JSON.stringify({ version: 2, activeId: next.activeId, projects: next.projects }));
    } catch {
      error = liveEditing || next.projects.find(p=>p.id===next.activeId)?.workspace.liveEditingVersion===1
        ? '自动保留失败，最新修改仍在当前页面，请勿刷新；恢复浏览器存储后重试。'
        : '项目保存失败，当前内容已保留，请检查浏览器存储后重试。';
    }
    state = { ...(error && !retainOnFailure ? state : next), error }; listeners.forEach(fn => fn()); return !error;
  }
  function patch(value, retainOnFailure = true) {
    return commit({ ...state, projects: state.projects.map(p => p.id === state.activeId ? { ...p, workspace: { ...p.workspace, ...copy(value) } } : p) }, retainOnFailure);
  }
  return {
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); }, getSnapshot: () => state, current,
    initialize: () => commit(state), save: () => commit(state), patch,
    enableLiveEditing() {
      if (liveEditing) return;
      liveEditing=true;
      const projects=state.projects.map(p=>{
        let w={...p.workspace,liveEditingVersion:1};
        const activeTrack=w.draft?.trackId;
        const drafts={...w.draftsByTrack,...(TRACKS.includes(activeTrack)?{[activeTrack]:w.draft}:{})};
        for (const draft of Object.values(drafts)) {
          if (!TRACKS.includes(draft?.trackId)) continue;
          const old=w.templates[draft.trackId].find(x=>x.id===(draft.editingTemplateId??draft.id));
          if (old && !draft.dirty) continue;
          const next=phraseEdit(w,draft,{create:!old,migrate:true});
          if (!next) continue;
          w=next.workspace;
          if (next.before) migrationHistory.push({projectId:p.id,before:next.before,after:next.phrase});
        }
        if (activeTrack && w.draftsByTrack[activeTrack]) w={...w,draft:w.draftsByTrack[activeTrack]};
        return {...p,workspace:w};
      });
      if (JSON.stringify(projects)!==JSON.stringify(state.projects)) commit({...state,projects});
    },
    takeMigrationHistory() { return migrationHistory.splice(0); },
    commitPhraseEdit(draft, { projectId, create = false, slotIndex } = {}) {
      const p=current();
      if (projectId!==undefined && projectId!==p.id) return null;
      const next=phraseEdit(p.workspace,draft,{create,slotIndex});
      if (!next) return null;
      const edited = Boolean(p.arrangementSource && !p.arrangementSource.edited
        && JSON.stringify(next.before?.bars ?? null) !== JSON.stringify(next.phrase.bars)
        && (next.before || hasJamPhraseNotes(next.phrase)));
      const saved = commit({...state,projects:state.projects.map(item=>item.id===p.id?{
        ...p, workspace:next.workspace, ...(edited ? { arrangementSource: { ...p.arrangementSource, edited: true } } : {}),
      }:item)});
      if (saved && edited) {
        const { jobId, candidateId } = p.arrangementSource;
        if (jobId) void recordArrangementEvent('first_edit', { jobId, candidateId, trackId: next.phrase.trackId });
      }
      return next.phrase;
    },
    insertHumPhrases(phrases, { projectId, melodyId, emptyMelodyId, bpm, fillEmpty = false, refreshHarmony = false, followMelody = false } = {}) {
      const project = current();
      if (project.id !== projectId) return null;
      const w = project.workspace;
      const melody = melodyId && w.templates.melody.find(phrase => phrase.id === melodyId &&
        (followMelody || (fillEmpty ? hasJamPhraseNotes(phrase) : phrase.sourcePresetId === HUM_SOURCE)));
      if (followMelody && (!fillEmpty || !melody)) return null;
      if ((melodyId || fillEmpty) && !melody) return null;
      const occupied = track => new Set([
        ...w.templates[track].map(phrase => phrase.slotIndex),
        w.draftsByTrack?.[track]?.targetSlot,
        w.draft?.trackId === track ? w.draft.targetSlot : undefined,
      ]);
      const occupiedByTrack = byTrack(occupied);
      const recordingMelody = !melodyId && !fillEmpty && emptyMelodyId && phrases.length === 1 && phrases[0].trackId === 'melody'
        ? w.templates.melody.find(phrase => phrase.id === emptyMelodyId && !hasJamPhraseNotes(phrase)) : null;
      const recordingSlot = recordingMelody && TRACKS.every(track => track === 'melody' || !occupiedByTrack[track].has(recordingMelody.slotIndex))
        ? recordingMelody.slotIndex : null;
      let slotIndex = melody?.slotIndex ?? recordingSlot ?? 0;
      if (!melody && recordingSlot === null) while (TRACKS.some(track => occupiedByTrack[track].has(slotIndex))) slotIndex++;
      if (followMelody && !hasJamPhraseNotes(melody)) {
        // Clear only unedited parts generated for this melody. Keep their slot, name and knobs.
        phrases = TRACKS.filter(track => track !== 'melody').flatMap(trackId => {
          const backing = w.templates[trackId].find(phrase => phrase.slotIndex === slotIndex);
          return backing?.sourcePresetId === HUM_SOURCE && backing.humBackingMelodyId === melodyId
            && !backing.humEditedSteps?.length && hasJamPhraseNotes(backing)
            ? [{ trackId, bars: backing.bars.map(bar => bar.map(() => null)) }] : [];
        });
      }
      let next = w;
      const inserted = [];
      for (const phrase of phrases) {
        if (!TRACKS.includes(phrase.trackId) || fillEmpty && phrase.trackId === 'melody') return null;
        const existing = w.templates[phrase.trackId].find(item => item.slotIndex === slotIndex);
        const replaceEmptyRecording = recordingSlot !== null && existing?.id === recordingMelody.id;
        if (!replaceEmptyRecording && occupiedByTrack[phrase.trackId].has(slotIndex)) {
          if (!fillEmpty) return null;
          if (!existing || ((refreshHarmony || followMelody) && existing.humEditedSteps?.length)) continue;
          const canRefresh = (followMelody || refreshHarmony) && canFollowJamMelody(existing, melodyId);
          if ((hasJamPhraseNotes(existing) || existing.humBackingMelodyId && existing.humBackingMelodyId !== melodyId) && !canRefresh) continue;
          if (followMelody && canRefresh && existing.humBackingMelodyId === melodyId
            && JSON.stringify(existing.bars) === JSON.stringify(phrase.bars)
            && JSON.stringify(existing.humDrumQuietSteps) === JSON.stringify(phrase.humDrumQuietSteps)
            && JSON.stringify(existing.humDrumSoundingRanges) === JSON.stringify(phrase.humDrumSoundingRanges)
            && JSON.stringify(existing.humSoundingRanges) === JSON.stringify(phrase.humSoundingRanges)) continue;
        }
        const draft = { ...phrase, ...(existing ? { id: existing.id, name: replaceEmptyRecording ? phrase.name : existing.name, timbreId: existing.timbreId, params: replaceEmptyRecording ? undefined : existing.params,
          arrangementKnobVersion: existing.arrangementKnobVersion } : {}),
          ...(melody && { humBackingMelodyId: melody.id }),
          ...(phrase.trackId === 'melody' ? { timbreId: jamInstrumentTimbre(w, 'melody') } : {}), sourcePresetId: HUM_SOURCE };
        const entry = phraseEdit(next, draft, { create: !existing, slotIndex });
        if (!entry) return null;
        next = entry.workspace;
        inserted.push(entry.phrase);
      }
      if (!inserted.length) return fillEmpty ? [] : null;
      const tempo = bpm != null && canAdoptHumTempo(w, emptyMelodyId) ? normalizeBpm(bpm, w.bpm) : w.bpm;
      const updated = draft => {
        const phrase = inserted.find(item => item.id === draft?.editingTemplateId);
        return phrase ? { ...copy(phrase), editingTemplateId: phrase.id, dirty: false } : draft;
      };
      patch({ templates: next.templates, bpm: tempo, draft: updated(w.draft),
        draftsByTrack: Object.fromEntries(Object.entries(w.draftsByTrack).map(([track, draft]) => [track, updated(draft)])) });
      return inserted;
    },
    setDraft(draft) {
      if (!TRACKS.includes(draft?.trackId)) return false;
      draft = reconcileDraftLocation(draft, current().workspace.templates);
      return patch({ draft, draftsByTrack: { ...current().workspace.draftsByTrack, [draft.trackId]: draft } });
    },
    discardDraft(t, { projectId, targetSlot, expectedDraft } = {}) {
      const p = current(), w = p.workspace, draft = w.draftsByTrack?.[t];
      if (!TRACKS.includes(t) || !draft || draft.editingTemplateId
        || projectId !== undefined && projectId !== p.id
        || targetSlot !== undefined && targetSlot !== draft.targetSlot
        || expectedDraft && expectedDraft !== draft) return false;
      const draftsByTrack = { ...w.draftsByTrack };
      delete draftsByTrack[t];
      return commit({ ...state, projects: state.projects.map(item => item.id === p.id
        ? { ...item, workspace: { ...w, draftsByTrack, draft: w.draft?.trackId === t ? null : w.draft } } : item) }, false);
    },
    timbreConflictKeys(t, timbreId) { return jamTimbreConflictKeys(current().workspace, t, timbreId); },
    setTimbre(t, timbreId) {
      const w = current().workspace;
      if (!validTimbre(t, timbreId) || jamTimbreConflictKeys(w, t, timbreId).length) return false;
      const normalize = phrase => t !== 'drums' || !phrase || getTimbre(timbreId)?.backend === 'sf2' ? phrase
        : { ...phrase, bars: phrase.bars.map(bar => bar.map(useLegacyDrumNames)) };
      return patch({ timbres: { ...w.timbres, [t]: timbreId },
        ...(getTimbre(timbreId)?.backend === 'sf2' ? { catalogVersion: CATALOG_VERSION } : {}),
        ...(t === 'drums' ? {
          templates: { ...w.templates, drums: w.templates.drums.map(normalize) },
          draftsByTrack: w.draftsByTrack.drums ? { ...w.draftsByTrack, drums: normalize(w.draftsByTrack.drums) } : w.draftsByTrack,
          draft: w.draft?.trackId === 'drums' ? normalize(w.draft) : w.draft,
        } : {}),
      }, false);
    },
    saveTemplate(draft, name, id = null, { slotIndex } = {}) {
      const t = draft.trackId;
      if (!TRACKS.includes(t) || !draft.bars?.some(bar => bar.some(Boolean))) return null;
      const label = {drums:'鼓',chord:'和弦',bass:'贝斯',melody:'旋律'}[t];
      const names = new Set(current().workspace.templates[t].map(p => p.name));
      let number = 1;
      while (names.has(`${label}${number}`)) number++;
      const savedAt = current().workspace.templates[t].reduce((latest, p) => (
        Number.isSafeInteger(p.savedAt) && p.savedAt > 0 ? Math.max(latest, p.savedAt) : latest
      ), 0) + 1;
      const row = normalizeJamSlots(current().workspace.templates[t]);
      const existing = id && row.find(p => p.id === id);
      const requestedSlot = slotIndex ?? draft.targetSlot;
      const destination = existing?.slotIndex ?? (Number.isSafeInteger(requestedSlot) && requestedSlot >= 0 ? requestedSlot : firstEmptyJamSlot(row));
      if (row.some(p => p.slotIndex === destination && p.id !== id)) return null;
      const template = { ...copy(draft), slotIndex: destination, timbreId:current().workspace.timbres?.[t] ?? draft.timbreId ?? defaultJamTimbres()[t], id: id ?? uid(), name: name.trim() || `${label}${number}`, barCount: draft.bars.length, savedAt };
      delete template.targetSlot;
      if (!validTemplate(template)) return null;
      const before = current().workspace.templates;
      const templates = copy(before);
      templates[t] = row;
      const at = templates[t].findIndex(p => p.id === template.id);
      if (at >= 0) templates[t][at] = template; else templates[t].push(template);
      if (!patch({ templates })) {
        state = { ...state, projects: state.projects.map(p => p.id === state.activeId ? { ...p, workspace: { ...p.workspace, templates: before } } : p) };
        listeners.forEach(fn => fn()); return null;
      }
      return template;
    },
    removeTemplate(t, id) {
      const change = jamTemplateRemoval(current().workspace, t, id);
      return change ? patch(change) : false;
    },
    moveSlots(move, { projectId, templates } = {}) {
      const p = current();
      if (projectId !== undefined && projectId !== p.id || templates && templates !== p.workspace.templates) return false;
      const change = jamTemplateReorder(p.workspace, move);
      if (!change) return false;
      return commit({ ...state, projects: state.projects.map(item => item.id === p.id
        ? { ...item, workspace: { ...item.workspace, ...change } } : item) }, false);
    },
    renameTemplate(t, id, name) {
      const w = current().workspace, nextName = name.trim().slice(0,80);
      if (!nextName) return true;
      const rename = draft => draft?.editingTemplateId === id ? {...draft,name:nextName} : draft;
      return patch({ templates: { ...w.templates, [t]: w.templates[t].map(p => p.id === id ? { ...p,name:nextName } : p) },
        draft:rename(w.draft), draftsByTrack:{...w.draftsByTrack,[t]:rename(w.draftsByTrack?.[t])} });
    },
    switchTo(id) { return state.projects.some(p => p.id === id) && commit({ ...state, activeId: id }, false); },
    createFromArrangement(pack, { name, jobId } = {}) {
      const w = workspaceFromSessionPack(pack);
      const existing = state.projects.find(project => project.arrangementSource?.candidateId === pack.candidateId
        && project.arrangementSource.version === pack.version);
      if (existing) return existing.id === state.activeId || commit({ ...state, activeId: existing.id }, false);
      const project = makeProject(typeof name === 'string' && name.trim() ? name.trim().slice(0, 80) : 'AI 编曲', pack.bpm);
      project.workspace = w;
      project.arrangementSource = { candidateId: pack.candidateId, version: pack.version, catalogVersion: pack.catalogVersion, jobId };
      return commit({ ...state, activeId: project.id, projects: [...state.projects, project] }, false);
    },
    create() {
      const p = makeProject(`项目 ${state.projects.length + 1}`, current().workspace.bpm);
      return commit({ ...state, activeId: p.id, projects: [...state.projects, p] }, false);
    },
    rename(name) { return Boolean(name.trim()) && commit({ ...state, projects: state.projects.map(p => p.id === state.activeId ? { ...p, name: name.trim().slice(0,80) } : p) }); },
    configureArp(notes) { return commit({ ...state, projects: state.projects.map(p => p.id === state.activeId ? { ...p, arpNotes: copy(notes) } : p) }); },
  };
}
const cachedStores = new Map();
export function getJamTemplateProjects(genre, profile, bpm) {
  let storage; try { storage = globalThis.localStorage; } catch { /* In-memory session remains usable. */ }
  try {
    const active = JSON.parse(storage?.getItem('arranger-jam-active-context:v1') ?? 'null');
    if (typeof active?.genre === 'string') { genre = active.genre; profile = active.profile ?? null; }
  } catch { /* Ignore a malformed context pointer without touching the project library. */ }
  const key = jamTemplateProjectsKey(genre, profile);
  if (!cachedStores.has(key)) {
    const store = createJamTemplateProjects(storage, genre, profile, bpm);
    const initialize = store.initialize;
    store.initialize = () => {
      const ok = initialize();
      if (ok) { try { storage.setItem('arranger-jam-active-context:v1', JSON.stringify({ genre, profile })); } catch { /* Project save already reports storage failures. */ } }
      return ok;
    };
    cachedStores.set(key, store);
  }
  return cachedStores.get(key);
}
export function selectedJamTemplates(w, override = null) {
  return byTrack(t => override?.trackId === t ? override : w.templates[t].find(p => p.id === w.selection[t]) ?? null);
}
function setTemplateTimbre(cell, track, id, gated = false) {
  cell.requestedTimbreId = id;
  if (getTimbre(id)?.backend === 'sf2') {
    cell.timbreId = id;
    return;
  }
  const resolved = withPerformanceTimbre({ type: track, ...(gated ? { playbackMode: 'gated' } : {}) }, id);
  if (resolved.timbreId) cell.timbreId = resolved.timbreId;
  else if (track === 'drums' || track === 'bass') delete cell.timbreId;
  else { cell.timbreId = 'piano'; cell.playbackMode = gated ? 'gated' : 'natural'; }
  if (resolved.playbackMode) cell.playbackMode = resolved.playbackMode;
}
function useLegacyDrumNames(cell) {
  if (!cell) return null;
  const names = { 36: 'kick', 38: 'snare', 42: 'hihat' };
  const name = instrument => names[drumKeyFromInstrument(instrument)] ?? instrument;
  const { instrument, instruments, drumHits, velocities, timingOffsets, ...rest } = cell;
  const renameKeys = value => Object.fromEntries(Object.entries(value).map(([key, item]) => [name(key), item]));
  return {
    ...rest,
    ...(instrument ? { instrument: name(instrument) } : {}),
    ...(instruments ? { instruments: [...new Set(instruments.map(name))] } : {}),
    ...(drumHits ? { drumHits: drumHits.map(({ midiKey, ...hit }) => { void midiKey; return { ...hit, instrument: name(hit.instrument) }; }) } : {}),
    ...(velocities ? { velocities: renameKeys(velocities) } : {}),
    ...(timingOffsets ? { timingOffsets: renameKeys(timingOffsets) } : {}),
  };
}
export function jamPhrasePlaybackBars(workspace, phrase) {
  if (!isJamMelodyVariation(phrase)) return humPlaybackBars(phrase);
  const chord = workspace.templates.chord.find(item => item.slotIndex === phrase.slotIndex);
  const timbre = workspace.timbres?.melody ?? phrase.timbreId;
  return humPlaybackBars(phrase, chord?.bars, timbre);
}

export function jamCombinationSnapshot(w, override = null, solo = false) {
  const selected = selectedJamTemplates(w, override);
  for (const t of TRACKS) if (isEmptyJamPhrase(selected[t]) && !(solo && override?.trackId===t)) selected[t]=null;
  if (solo) for (const t of TRACKS) if (t !== override?.trackId) selected[t] = null;
  if (!Object.values(selected).some(Boolean)) return null;
  const gcd = (a,b) => b ? gcd(b,a%b) : a;
  const totalBars = Object.values(selected).reduce((length,p) => length * (p?.bars.length ?? 1) / gcd(length,p?.bars.length ?? 1),1);
  // Long, uneven legacy phrases can have an enormous common cycle. Keep their
  // individual loops compact rather than allocating that entire cycle.
  const phraseBars = totalBars > MAX_PROJECT_BARS ? byTrack(t => selected[t]?.bars.length ?? 1) : null;
  const bars = byTrack(t => selected[t] ? jamPhrasePlaybackBars(w, selected[t]) : [Array(16).fill(null)]);
  const matrix = byTrack(t => Array.from({ length: phraseBars?.[t] ?? totalBars }, (_, b) => copy(bars[t][b % bars[t].length])));
  const timbres = byTrack(t => w.timbres?.[t] ?? selected[t]?.timbreId ?? defaultJamTimbres()[t]);
  for (const t of TRACKS) for (const bar of matrix[t]) for (const cell of bar) if (cell) {
    const gated = (t === 'melody' || t === 'chord') && (selected[t]?.sourcePresetId === HUM_SOURCE
      || isJamMelodyVariation(selected[t]));
    setTemplateTimbre(cell, t, timbres[t], gated);
    if (t === 'melody' && gated) cell.humMelodyTail = true;
  }
  return { id: 'jam-current-combination', matrix, totalBars, phraseBars: byTrack(t => selected[t]?.bars.length ?? 1), repeat: null, kind: 'main', timbres, phraseIds: byTrack(t => selected[t] ? selected[t].id ?? selected[t].editingTemplateId ?? 'draft' : null) };
}
export function applyUserTemplate(state, template, startBar, trackId = template.trackId) {
  if (!validTemplate(template) || startBar + template.bars.length > MAX_PROJECT_BARS) throw new Error(`模板超出${MAX_PROJECT_BARS}小节上限`);
  const totalBars = Math.max(state.totalBars ?? 8, startBar + template.bars.length);
  const matrix = Object.fromEntries(Object.entries(state.matrix).map(([t, bars]) => [t, Array.from({ length: totalBars }, (_, b) => copy(bars[b] ?? Array(16).fill(null)))]));
  matrix[trackId] ??= Array.from({ length: totalBars }, () => Array(16).fill(null));
  const clips = copy(state.clips);
  template.bars.forEach((bar, i) => {
    const b = startBar + i;
    matrix[trackId][b] = copy(bar);
    for (const cell of matrix[trackId][b]) if (cell) setTemplateTimbre(cell,template.trackId,template.timbreId);
    const clip = { ...createClipRecord(trackId, b), name: template.name, customName: true, requestedTimbreId: template.timbreId,
      ...(template.trackId === 'chord' ? { editorMode: 'notes' } : {}) };
    if (!clips.ids.includes(clip.id)) clips.ids.push(clip.id);
    clips.byId[clip.id] = clip;
  });
  return { matrix, clips, totalBars, selectedClipId: createClipRecord(trackId, startBar).id, activeTrackId: trackId, selectedBar: startBar };
}
