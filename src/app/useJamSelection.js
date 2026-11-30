import { useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { getTimbre } from '../../shared/arrangement/catalog.js';
import { jamDrumRows } from './jamDrumRows.js';
import { jamInstrumentTimbre, jamTimbreConflictKeys } from './jamTemplateProjects.js';

const DESKTOP_CHOOSER = '(min-width: 960px)';
function subscribeChooserWidth(listener) {
  const query = window.matchMedia(DESKTOP_CHOOSER);
  query.addEventListener('change', listener);
  return () => query.removeEventListener('change', listener);
}
const isNarrowChooser = () => !window.matchMedia(DESKTOP_CHOOSER).matches;
function chooserConflict(workspace, role, timbreId) {
  const keys = jamTimbreConflictKeys(workspace, role, timbreId);
  return keys.length ? `这条轨道已有 MIDI 键 ${keys.join('、')}。当前选择无法播放这些音符。` : '';
}

export function useJamSelection({ active, audio, projectId, workspace, draft, workbench, projectStore, onTimbreApplied }) {
  const [chooser, setChooser] = useState(null);
  const [chooserTask, setChooserTask] = useState(null);
  const [chooserError, setChooserError] = useState('');
  const [extraDrumRows, setExtraDrumRows] = useState({});
  const chooserRequest = useRef(null);
  const chooserReturn = useRef(null);
  const narrowChooser = useSyncExternalStore(subscribeChooserWidth, isNarrowChooser, () => false);
  const instrumentTimbre = role => jamInstrumentTimbre(workspace, role);
  const drumTimbre = instrumentTimbre('drums');
  const hasSoundFontDrums = getTimbre(drumTimbre)?.backend === 'sf2';
  const extraDrumRowKey = `${projectId}:${drumTimbre}`;
  const activeChooser = active && chooser?.projectId === projectId ? chooser : null;
  const drumChooserOpen = activeChooser?.mode === 'drum-voices';
  const { voices: drumVoices, rows: gsDrumRows } = useMemo(() => hasSoundFontDrums && draft?.trackId === 'drums'
    ? jamDrumRows(drumTimbre, draft.bars, extraDrumRows[extraDrumRowKey])
    : {}, [hasSoundFontDrums, draft, drumTimbre, extraDrumRows, extraDrumRowKey]);
  useLayoutEffect(() => {
    if (chooser || !chooserReturn.current) return;
    const { trigger, bench, main, strip, benchScrollTop, scrollTop, scrollLeft, restoreScroll } = chooserReturn.current;
    chooserReturn.current = null;
    if (!active || !trigger?.isConnected) return;
    if (restoreScroll) {
      if (bench) bench.scrollTop = benchScrollTop;
      if (main) main.scrollTop = scrollTop;
      if (strip) strip.scrollLeft = scrollLeft;
    }
    trigger.focus({ preventScroll: true });
  }, [active, chooser]);
  useLayoutEffect(() => () => {
    chooserRequest.current = null;
    audio.stopJamTimbrePreview();
  }, [audio, projectId, active]);

  function resetChooserTask() {
    chooserRequest.current = null;
    audio.stopJamTimbrePreview();
    setChooserTask(null);
    setChooserError('');
  }

  function openJamChooser(role, trigger, mode = 'timbre') {
    const bench = workbench.current;
    const main = bench?.querySelector('.studio-main');
    const strip = main?.querySelector('.studio-launcher-scroll');
    const saved = chooserReturn.current;
    chooserReturn.current = saved && narrowChooser ? { ...saved, trigger }
      : { trigger, bench, main, strip, benchScrollTop: bench?.scrollTop ?? 0, scrollTop: main?.scrollTop ?? 0,
        scrollLeft: strip?.scrollLeft ?? 0, restoreScroll: narrowChooser };
    resetChooserTask();
    setChooser({ projectId, mode, role, selectedTimbreId: instrumentTimbre(role),
      selectedDrumKeys: extraDrumRows[extraDrumRowKey] ?? [] });
  }

  function closeJamChooser(restoreFocus = true) {
    resetChooserTask();
    if (!restoreFocus) chooserReturn.current = null;
    else if (narrowChooser && chooserReturn.current) chooserReturn.current.restoreScroll = true;
    setChooser(null);
  }

  function selectChooserTimbre(timbreId) {
    if (activeChooser?.selectedTimbreId === timbreId) return;
    resetChooserTask();
    setChooser(current => current && { ...current, selectedTimbreId: timbreId });
  }

  function toggleChooserDrumKey(midiKey) {
    if (!drumVoices?.some(voice => voice.midiKey === midiKey && !voice.locked)) return;
    setChooser(current => {
      if (!current || current.mode !== 'drum-voices') return current;
      const selected = current.selectedDrumKeys;
      return { ...current, selectedDrumKeys: selected.includes(midiKey)
        ? selected.filter(key => key !== midiKey) : [...selected, midiKey] };
    });
  }

  async function previewChooserChoice(choice) {
    if (!activeChooser || chooserTask?.kind === 'apply') return;
    const request = {};
    chooserRequest.current = request;
    setChooserError('');
    setChooserTask({ kind: 'preview', choice });
    try {
      const heard = await audio.previewJamTimbre(drumChooserOpen ? drumTimbre : choice, activeChooser.role,
        drumChooserOpen ? { midiKey: choice } : undefined);
      if (chooserRequest.current === request && !heard) setChooserError('试听已中断，请重试。');
    } catch (error) {
      if (chooserRequest.current === request) setChooserError(error.message || '音色试听失败，请重试。');
    } finally {
      if (chooserRequest.current === request) setChooserTask(null);
    }
  }

  async function applyChooserSelection() {
    if (!activeChooser || chooserTask?.kind === 'apply') return;
    if (drumChooserOpen) {
      const legal = new Set(drumVoices?.map(voice => voice.midiKey));
      setExtraDrumRows(current => ({ ...current, [extraDrumRowKey]: activeChooser.selectedDrumKeys.filter(key => legal.has(key)) }));
      closeJamChooser();
      return;
    }
    const { role, selectedTimbreId: timbreId } = activeChooser;
    if (timbreId === instrumentTimbre(role)) { closeJamChooser(); return; }
    if (chooserConflict(projectStore.current().workspace, role, timbreId)) return;
    resetChooserTask();
    const request = {};
    chooserRequest.current = request;
    setChooserTask({ kind: 'apply' });
    try {
      const entry = getTimbre(timbreId);
      const ready = entry?.backend === 'sf2' ? await audio.prepareSoundFont(timbreId)
        : entry?.backend === 'wav' ? await (role === 'drums'
          ? audio.prepareDrumTimbre(timbreId, role) : audio.prepareMelodyTimbre(timbreId, role)) : true;
      if (chooserRequest.current !== request || projectStore.current().id !== projectId) return;
      if (!ready) throw new Error('音色载入失败，请重试。');
      // The desktop editor stays usable while the chooser loads the bank.
      if (chooserConflict(projectStore.current().workspace, role, timbreId)) return;
      if (!projectStore.setTimbre(role, timbreId)) {
        throw new Error('音色保存失败，请检查浏览器存储后重试。');
      }
    } catch (error) {
      if (chooserRequest.current === request) setChooserError(error.message || '无法更换音色，请重试。');
      return;
    } finally {
      if (chooserRequest.current === request) setChooserTask(null);
    }
    closeJamChooser();
    onTimbreApplied(role);
  }

  const chooserProps = activeChooser && {
    role: activeChooser.role,
    mode: activeChooser.mode,
    timbreId: instrumentTimbre(activeChooser.role),
    selectedTimbreId: activeChooser.selectedTimbreId,
    onSelectTimbre: selectChooserTimbre,
    drumVoices,
    selectedDrumKeys: activeChooser.selectedDrumKeys,
    onToggleDrumKey: toggleChooserDrumKey,
    onPreview: previewChooserChoice,
    onApply: applyChooserSelection,
    onClose: () => closeJamChooser(),
    applying: chooserTask?.kind === 'apply',
    previewing: chooserTask?.kind === 'preview' ? chooserTask.choice : null,
    error: chooserError,
    conflict: drumChooserOpen ? '' : chooserConflict(workspace, activeChooser.role, activeChooser.selectedTimbreId),
  };
  return { activeChooser, drumChooserOpen, gsDrumRows, narrowChooser, openJamChooser, closeJamChooser, chooserProps };
}
