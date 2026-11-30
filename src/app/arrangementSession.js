import { CATALOG_VERSION, ROLES, isTimbreCompatible } from '../../shared/arrangement/catalog.js';

export function workspaceFromSessionPack(pack) {
  if (pack?.catalogVersion !== CATALOG_VERSION || !Number.isInteger(pack.version) || pack.version < 1
    || typeof pack.candidateId !== 'string' || !pack.candidateId || !Number.isInteger(pack.bpm)
    || pack.bpm < 40 || pack.bpm > 240 || pack.barCount !== 4) throw new Error('编曲候选与当前音色目录不兼容。');
  const byTrack = make => Object.fromEntries(ROLES.map(role => [role, make(role)]));
  const templates = byTrack(role => {
    const phrase = pack.tracks?.[role];
    if (phrase?.trackId !== role || !isTimbreCompatible(role, phrase.timbreId)
      || !Array.isArray(phrase.bars) || phrase.bars.length !== 4
      || !phrase.bars.every(bar => Array.isArray(bar) && bar.length === 16)
      || !phrase.bars.some(bar => bar.some(Boolean))) throw new Error('编曲候选四轨内容不完整。');
    return [{ ...structuredClone(phrase), id: `${pack.candidateId}:${pack.version}:${role}`, slotIndex: 0, name: '', barCount: 4, savedAt: 1 }];
  });
  return {
    bpm: pack.bpm, slotLayoutVersion: 1, liveEditingVersion: 1, catalogVersion: pack.catalogVersion,
    templates, selection: byTrack(role => templates[role][0].id), timbres: byTrack(role => templates[role][0].timbreId),
    volumes: byTrack(() => 0), mutedTracks: byTrack(() => false), draft: null, draftsByTrack: {},
  };
}
