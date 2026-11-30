import { useId, useState } from 'react';
import { getTimbre, timbresForRole } from '../../../shared/arrangement/catalog.js';
import { TIMBRE_OPTIONS } from '../performanceSession.js';
import TemplateDialog from './TemplateDialog.jsx';

const soundfontEnabled = import.meta.env.DEV || import.meta.env.MODE === 'demo';

export default function JamTimbrePicker({ role, label, value, onChange, timbreLabel }) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const titleId = useId();
  const options = [...new Set([...TIMBRE_OPTIONS[role], ...timbresForRole(role)
    .filter(entry => soundfontEnabled || entry.backend === 'wav').map(entry => entry.id), value])];
  const optionLabel = id => {
    const entry = getTimbre(id);
    return entry?.backend === 'sf2' ? `${entry.label} · Bank ${entry.bank} / ${entry.program}` : timbreLabel(id);
  };
  const matching = options.filter(id => `${optionLabel(id)} ${id}`.toLowerCase().includes(search.trim().toLowerCase()));
  const groups = [
    ['现有音色', matching.filter(id => getTimbre(id)?.backend !== 'sf2')],
    [role === 'drums' ? 'GeneralUser GS 鼓组' : 'GeneralUser GS', matching.filter(id => {
      const entry = getTimbre(id);
      return entry?.backend === 'sf2' && !entry.aliasOf;
    })],
    ['兼容预置 · Bank 120', matching.filter(id => getTimbre(id)?.aliasOf)],
  ];
  if (!soundfontEnabled && TIMBRE_OPTIONS[role].includes(value)) {
    return <label className="studio-instrument-timbre" title="切换音色">
      <select aria-label={`${label}音色`} value={value} onChange={event => onChange(event.target.value)}>
        {TIMBRE_OPTIONS[role].map(id => <option key={id} value={id}>{timbreLabel(id)}</option>)}
      </select>
    </label>;
  }
  return <div className="studio-instrument-timbre">
    <button type="button" aria-label={`${label}音色`} aria-haspopup="dialog" title={timbreLabel(value)}
      onClick={() => { setSearch(''); setOpen(true); }}>{timbreLabel(value)}</button>
    {open && <TemplateDialog titleId={titleId} className="jam-timbre-dialog" onClose={() => setOpen(false)}>
      <h2 id={titleId}>{label}音色</h2>
      <label>搜索音色<input type="search" value={search} onChange={event => setSearch(event.target.value)} /></label>
      <div className="jam-timbre-library" aria-label="音色选项">
        {groups.map(([group, ids]) => ids.length > 0 && <section key={group} aria-label={group}>
          <h3>{group}</h3>
          {ids.map(id => <button key={id} type="button" aria-pressed={id === value} onClick={() => {
            setOpen(false);
            if (id !== value) onChange(id);
          }}>{optionLabel(id)}</button>)}
        </section>)}
        {!matching.length && <p role="status">没有匹配的音色。</p>}
      </div>
      <a href="https://www.schristiancollins.com/generaluser.php" target="_blank" rel="noreferrer">GeneralUser GS · S. Christian Collins</a>
      <button type="button" onClick={() => setOpen(false)}>关闭</button>
    </TemplateDialog>}
  </div>;
}
void TemplateDialog;
