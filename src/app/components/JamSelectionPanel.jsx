import { useEffect, useId, useRef, useState } from 'react';
import { Play, X } from 'lucide-react';
import { PERFORMANCE_LABELS } from '../performanceModel.js';
import { jamTimbreGroups, jamTimbreOptions, matchingJamDrumVoices } from '../jamSelectionOptions.js';

const soundfontEnabled = import.meta.env.DEV || import.meta.env.MODE === 'demo';

function OptionList({ options, applying, previewing, onSelect, onPreview }) {
  return <ul className="jam-selection-options">
    {options.map(({ id, label, detail, selected, locked }) => {
      const loading = previewing === id;
      return <li className="jam-selection-option" key={id} aria-busy={loading || undefined}>
        <button type="button" className="jam-selection-choice" aria-pressed={selected}
          disabled={locked} onClick={() => onSelect(id)}>
          <span className="jam-selection-name">{label}</span>
          <span className="jam-selection-detail">{detail}</span>
        </button>
        <button type="button" className="jam-selection-preview" aria-label={`试听 ${label}，${detail}`}
          disabled={applying || loading} onClick={() => onPreview(id)}>
          {!loading && <Play size={14} aria-hidden="true"/>}{loading ? '载入中…' : '试听'}
        </button>
      </li>;
    })}
  </ul>;
}

export default function JamSelectionPanel({
  role, mode = 'timbre', timbreId, timbreLabel, selectedTimbreId, onSelectTimbre,
  drumVoices = [], selectedDrumKeys = [], onToggleDrumKey, onPreview, onApply, onClose,
  applying = false, previewing = null, error = '', conflict = '',
}) {
  const [search, setSearch] = useState('');
  const titleId = useId();
  const headingRef = useRef(null);
  const resultsRef = useRef(null);
  useEffect(() => { headingRef.current?.focus({ preventScroll: true }); }, []);

  const drumMode = mode === 'drum-voices';
  const title = drumMode ? '添加鼓件' : role === 'drums' ? '更换鼓组' : `更换${PERFORMANCE_LABELS[role]}音色`;
  const options = drumMode ? [] : jamTimbreOptions(role, { timbreId, timbreLabel, soundfontEnabled });
  const { featured, groups } = jamTimbreGroups(role, options, search);
  const findOptions = entries => entries.map(option => ({ ...option, selected: option.id === selectedTimbreId }));
  const current = options.find(option => option.id === timbreId);
  const searching = Boolean(search.trim());
  const chosenKeys = new Set(selectedDrumKeys);
  const voiceRows = drumMode ? matchingJamDrumVoices(drumVoices, search).map(voice => ({
    ...voice, id: voice.midiKey, selected: Boolean(voice.locked || chosenKeys.has(voice.midiKey)),
    detail: `MIDI ${voice.midiKey}${voice.locked ? ' · 固定显示' : ''}`,
  })) : [];
  const canApply = drumMode || Boolean(selectedTimbreId && selectedTimbreId !== timbreId);
  const hasResults = drumMode ? voiceRows.length > 0 : groups.length > 0;
  const rowActions = { onPreview, applying, previewing, onSelect: drumMode ? onToggleDrumKey : onSelectTimbre };

  return <aside id="jam-selection-panel" className="jam-selection-panel" aria-labelledby={titleId} onKeyDown={event => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onClose();
    }
  }}>
    <header className="jam-selection-header">
      <div className="jam-selection-heading">
        <h2 ref={headingRef} id={titleId} tabIndex={-1}>{title}</h2>
        <button type="button" className="jam-selection-close" aria-label="关闭选择器" onClick={onClose}>
          <X size={18} aria-hidden="true"/>
        </button>
      </div>
      <p className="jam-selection-current">
        <span>{role === 'drums' ? '当前鼓组' : '当前音色'}</span>
        <strong>{current?.label ?? timbreLabel?.(timbreId) ?? timbreId}</strong>
        {current?.bank !== undefined && <small>{current.detail}</small>}
      </p>
      <label className="jam-selection-search">{drumMode ? '搜索鼓件' : role === 'drums' ? '搜索鼓组' : '搜索音色'}
        <input type="search" value={search} placeholder={drumMode ? '名称或 MIDI 键号' : '名称、Bank、Program 或 ID'}
          onChange={event => {
            setSearch(event.target.value);
            if (resultsRef.current) resultsRef.current.scrollTop = 0;
          }}/>
      </label>
    </header>
    <div className="jam-selection-results" ref={resultsRef}>
      {drumMode ? <OptionList options={voiceRows} {...rowActions}/>
        : <>
          {featured.length > 0 && <section className="jam-selection-section" aria-label="常用选项">
            <h3>常用选项</h3>
            <OptionList options={findOptions(featured)} {...rowActions}/>
          </section>}
          {groups.map(group => searching
            ? <section key={group.label} className="jam-selection-section" aria-label={group.label}>
              <h3>{group.label}</h3>
              <OptionList options={findOptions(group.options)} {...rowActions}/>
            </section>
            : <details key={group.label} className="jam-selection-group">
              <summary>{group.label}</summary>
              <OptionList options={findOptions(group.options)} {...rowActions}/>
            </details>)}
        </>}
      {!hasResults && <p role="status">{drumMode ? '没有匹配的鼓件。' : '没有匹配的音色。'}</p>}
    </div>
    <footer className="jam-selection-footer">
      {conflict && <p className="jam-selection-status" role="status">{conflict}</p>}
      {error && <p className="jam-selection-status" role="alert">{error}</p>}
      <div className="jam-selection-actions">
        <button type="button" onClick={onClose}>取消</button>
        <button type="button" className="jam-selection-apply" onClick={onApply}
          disabled={!canApply || Boolean(conflict) || applying}>{applying ? '正在应用…' : '应用'}</button>
      </div>
    </footer>
  </aside>;
}

void [OptionList, Play, X];
