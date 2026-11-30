import { useEffect, useState } from 'react';
import { arrangementRequest, openArrangementSession } from '../arrangementApi.js';
import { EntryShell } from './EntryShell.jsx';
import './liveArrangement.css';

export function DemoAccessGate({ onAccess }) {
  const [checking, setChecking] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    arrangementRequest('session', { signal: controller.signal }).then(session => {
      if (session.authenticated) onAccess(session);
    }).catch(error => {
      if (!controller.signal.aborted) setError(error.message);
    }).finally(() => {
      if (!controller.signal.aborted) setChecking(false);
    });
    return () => controller.abort();
  }, [onAccess]);

  return <EntryShell className="entry-ai live-arrangement" label="Ringo 受邀试用">
    <h1>Ringo 受邀试用</h1>
    {checking ? <p role="status">正在检查会话</p> : <form className="live-arrangement-form" onSubmit={async event => {
      event.preventDefault();
      if (busy) return;
      const form = new FormData(event.currentTarget);
      setBusy(true);
      setError('');
      try { onAccess(await openArrangementSession(form.get('accessCode'), form.get('participantId') || undefined)); }
      catch (error) { setError(error.message); }
      finally { setBusy(false); }
    }}>
      <label>试用口令<input type="password" name="accessCode" autoComplete="current-password" required /></label>
      <label>试用编号（可选）<input name="participantId" autoComplete="off" maxLength={48} /></label>
      {error && <p role="alert" className="entry-error">{error}</p>}
      <button className="entry-button primary" disabled={busy}>进入 Ringo</button>
    </form>}
  </EntryShell>;
}
void EntryShell;
