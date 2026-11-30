import { useEffect, useRef, useState } from 'react';
import { EntryShell } from './EntryShell.jsx';
import { createArrangementRunner, openArrangementSession, arrangementRequest, recordArrangementEvent, validateArrangementInput } from '../arrangementApi.js';
import { workspaceFromSessionPack } from '../arrangementSession.js';
import { jamCombinationSnapshot } from '../jamTemplateProjects.js';
import { createSessionPlayback } from '../sessionPlayback.js';
import createAudioEngine from '../../audio/createAudioEngine.js';
import { getTimbre, ROLES } from '../../../shared/arrangement/catalog.js';
import './resultsLayout.css';
import './liveArrangement.css';

const STEPS = {
  understanding: '理解你的要求', generating: '编写四轨乐句',
  validating: '检查拍位和音色', ranking: '整理候选',
};
const ROLE_LABELS = { drums: '鼓', chord: '和弦', bass: '贝斯', melody: '旋律' };
const LIVE = import.meta.env.DEV || import.meta.env.MODE === 'demo';
const DEMO_URL = import.meta.env.VITE_RINGO_DEMO_URL;

function useCandidatePreview() {
  const intent = useRef(null);
  const [status, setStatus] = useState('');
  const [audio] = useState(createAudioEngine);
  const playback = useRef(null);
  useEffect(() => {
    const instance = createSessionPlayback(audio, state => {
      const selected = intent.current;
      if (!selected) return;
      if (state.error) {
        intent.current = null;
        setStatus(state.error);
      } else if (state.playingId === selected.id && !selected.recorded) {
        selected.recorded = true;
        setStatus('正在试听');
        void recordArrangementEvent('preview_started', selected.data);
      }
    });
    playback.current = instance;
    return () => { intent.current = null; playback.current = null; instance.stop(); };
  }, [audio]);
  const stop = () => {
    intent.current = null;
    playback.current?.stop();
    setStatus('');
  };
  async function play(candidate, jobId) {
    stop();
    const id = candidate.candidateId;
    const selected = { id, data: { jobId, candidateId: id } };
    intent.current = selected;
    setStatus('正在准备音色');
    try {
      await audio.startAudio();
      const workspace = workspaceFromSessionPack(candidate.sessionPack);
      await Promise.all(Object.values(workspace.timbres).map(timbreId => audio.prepareSoundFont?.(timbreId)));
      if (intent.current !== selected) return;
      const snapshot = jamCombinationSnapshot(workspace);
      playback.current?.launch({ ...snapshot, id }, workspace.bpm);
    } catch (error) {
      if (intent.current !== selected) return;
      intent.current = null;
      setStatus(error.message || '试听暂不可用，请重试。');
    }
  }
  return { play, stop, status, playing: status === '正在准备音色' || status === '正在试听' };
}

function LiveArrangement({ onBack, onUse, initialSession = null }) {
  const [runner] = useState(createArrangementRunner);
  const [mode, setMode] = useState('text');
  const [text, setText] = useState('');
  const [file, setFile] = useState(null);
  const [previewUrl, setPreviewUrl] = useState('');
  const [session, setSession] = useState(initialSession);
  const [sessionError, setSessionError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [status, setStatus] = useState('');
  const [result, setResult] = useState(null);
  const [chosenId, setChosenId] = useState(null);
  const [error, setError] = useState('');
  const preview = useCandidatePreview();
  const attempt = useRef(0);

  useEffect(() => {
    const controller = new AbortController();
    arrangementRequest('session', { signal: controller.signal }).then(setSession).catch(() => {
      if (!controller.signal.aborted) setSessionError('暂时无法连接 AI 服务，请刷新后重试。');
    });
    return () => { controller.abort(); runner.cancel(); };
  }, [runner]);
  useEffect(() => {
    if (session?.authenticated) void recordArrangementEvent('return');
  }, [session?.authenticated]);
  useEffect(() => () => { if (previewUrl) URL.revokeObjectURL(previewUrl); }, [previewUrl]);

  async function signIn(event) {
    event.preventDefault();
    if (submitting) return;
    const form = new FormData(event.currentTarget);
    setError('');
    setSubmitting(true);
    try { setSession(await openArrangementSession(form.get('accessCode'), form.get('participantId') || undefined)); }
    catch (error) { setError(error.message); }
    finally { setSubmitting(false); }
  }
  async function generate(event) {
    event.preventDefault();
    const problem = validateArrangementInput(mode, text, file);
    if (problem || submitting) { if (problem) setError(problem); return; }
    setSubmitting(true);
    setError('');
    setStatus('understanding');
    const id = ++attempt.current;
    try {
      const ready = await runner.run({ text, file: mode === 'image' ? file : null, onProgress: setStatus });
      if (attempt.current === id && ready?.candidates?.length) {
        setResult(ready);
        setChosenId(ready.candidates[0].candidateId);
      }
    } catch (error) {
      if (attempt.current !== id) return;
      if (error.status === 401) setSession({ authenticated: false });
      setError(error.message);
    } finally { if (attempt.current === id) { setStatus(''); setSubmitting(false); } }
  }
  function cancel() {
    attempt.current++;
    runner.cancel();
    setStatus('');
    setSubmitting(false);
  }
  function changeFile(next) {
    setFile(next);
    setPreviewUrl(next ? URL.createObjectURL(next) : '');
    setError('');
  }
  const chosen = result?.candidates.find(candidate => candidate.candidateId === chosenId);
  if (chosen) return <EntryShell onBack={() => { preview.stop(); setResult(null); setError(''); }} backLabel="返回输入" className="entry-results live-arrangement">
    <div className="entry-results-heading">
      <div><h1>编曲候选</h1>{result.intent?.summary && <p>{result.intent.summary}</p>}</div>
    </div>
    <div className="live-candidate-options" aria-label="选择候选" role="group">
      {result.candidates.map(candidate => <button key={candidate.candidateId} className="entry-button"
        type="button" aria-pressed={candidate.candidateId === chosenId} onClick={() => {
          preview.stop(); setError(''); setChosenId(candidate.candidateId);
        }}>{candidate.name} · {candidate.sessionPack.bpm} BPM</button>)}
    </div>
    <article className="live-candidate">
      <h2>{chosen.name}</h2><p>{chosen.direction}</p>
      <dl>{ROLES.map(role => <div key={role}><dt>{ROLE_LABELS[role]}</dt>
        <dd>{getTimbre(chosen.sessionPack.tracks[role].timbreId)?.label}</dd></div>)}</dl>
      <p role="status">{preview.status}</p>
      {error && <p role="alert" className="entry-error">{error}</p>}
      <div className="entry-results-actions">
        <button className="entry-button" type="button" onClick={() => preview.playing ? preview.stop() : void preview.play(chosen, result.jobId)}>
          {preview.playing ? '停止试听' : '试听四轨'}
        </button>
        <button className="entry-button primary" type="button" onClick={() => {
          preview.stop();
          try {
            if (!onUse(chosen, result.jobId)) { setError('无法保存 Jam 工程。请检查浏览器存储后重试。'); return; }
            void recordArrangementEvent('use_succeeded', { jobId: result.jobId, candidateId: chosen.candidateId });
          } catch (error) { setError(error.message); }
        }}>用这版进入 Jam</button>
      </div>
    </article>
  </EntryShell>;

  if (!session?.authenticated) return <EntryShell onBack={onBack} className="entry-ai live-arrangement">
    <h1>AI 创作</h1>
    {sessionError ? <p role="alert">{sessionError}</p> : session ? <form className="live-arrangement-form" onSubmit={signIn}>
      <label>试用口令<input type="password" name="accessCode" autoComplete="current-password" required /></label>
      <label>试用编号（可选）<input name="participantId" autoComplete="off" maxLength={48} /></label>
      {error && <p role="alert" className="entry-error">{error}</p>}
      <button className="entry-button primary" disabled={submitting}>进入 AI 创作</button>
    </form> : <p role="status">正在连接服务</p>}
  </EntryShell>;

  return <EntryShell onBack={submitting ? cancel : onBack} className="entry-ai live-arrangement">
    <h1>AI 创作</h1>
    {submitting ? <section className="live-arrangement-form">
      <p role="status">{STEPS[status] ?? '正在生成'}</p>
      <button className="entry-button" type="button" onClick={cancel}>取消生成</button>
    </section> : <form className="live-arrangement-form" onSubmit={generate}>
      <div className="entry-mode-tabs" role="group" aria-label="输入方式">
        {['text', 'image'].map(value => <button className="entry-mode-tab" key={value} type="button" aria-pressed={mode === value}
          onClick={() => { setMode(value); setError(''); }}>{value === 'text' ? '文字' : '图片'}</button>)}
      </div>
      {mode === 'image' && <label>上传图片（JPEG／PNG，最多 8 MB）
        <input type="file" accept="image/jpeg,image/png" onChange={event => changeFile(event.target.files[0])} />
      </label>}
      {mode === 'image' && previewUrl && <img src={previewUrl} alt="选中的图片" className="live-arrangement-image" />}
      <label>{mode === 'text' ? '音乐描述' : '补充描述（可选）'}
        <textarea className="entry-text-input" value={text} maxLength={2000}
          placeholder="例如：84 BPM，Lo-fi，鼓稀疏"
          onChange={event => { setText(event.target.value); setError(''); }}
          onKeyDown={event => { if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') void generate(event); }} />
      </label>
      {error && <p role="alert" className="entry-error">{error}</p>}
      <button className="entry-button primary">生成编曲</button>
    </form>}
  </EntryShell>;
}

export function MultimodalFlowScreen(props) {
  return LIVE ? <LiveArrangement {...props} /> : <EntryShell onBack={props.onBack} className="entry-ai live-arrangement">
    <h1>AI 创作</h1>
    <p>真实 AI 生成通过受邀 Demo 提供。</p>
    {DEMO_URL && <a className="entry-button primary" href={DEMO_URL}>打开受邀 Demo</a>}
  </EntryShell>;
}

void [EntryShell, LiveArrangement];
