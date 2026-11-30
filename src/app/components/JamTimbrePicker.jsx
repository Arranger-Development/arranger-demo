import { ChevronDown } from 'lucide-react';

export default function JamTimbrePicker({ role, label, value, onOpen, timbreLabel, expanded }) {
  const action = role === 'drums' ? '更换鼓组' : `更换${label}音色`;
  const current = timbreLabel(value);
  return <div className="studio-instrument-timbre">
    <button type="button" className="jam-timbre-trigger" aria-label={action} aria-expanded={expanded}
      aria-controls={expanded ? 'jam-selection-panel' : undefined} title={`${action} · ${current}`}
      onClick={event => onOpen(role, event.currentTarget)}>
      <span>{current}</span><ChevronDown size={12} aria-hidden="true"/>
    </button>
  </div>;
}
void ChevronDown;
