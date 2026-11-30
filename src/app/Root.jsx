import { createElement, useState } from 'react';
import App from './App.jsx';
import { createWorkspaceEntryState } from './workspaceEntry.js';
import { CURRENT_GENRE_ID, MULTIMODAL_DRUM_TEMPLATE_GENRE_ID } from './genreOptions.js';
import { EntryHome } from './components/EntryHome.jsx';
import { DemoAccessGate } from './components/DemoAccessGate.jsx';
import { MultimodalFlowScreen } from './components/MultimodalFlowScreen.jsx';
import { AI_PERFORMANCE_PROFILE_ID } from '../data/aiPerformanceTemplates.js';
import useMusicStore from '../store/useMusicStore.js';
import { getJamTemplateProjects } from './jamTemplateProjects.js';

function Root() {
  const [view, setView] = useState('home');
  const [projectStore, setProjectStore] = useState(null);
  const [invitedSession, setInvitedSession] = useState(null);
  const enter = (next, store = null) => {
    useMusicStore.setState(createWorkspaceEntryState(useMusicStore.getInitialState(), { destination: next }), true);
    setProjectStore(store);
    setView(next);
  };
  const goHome = () => { setProjectStore(null); setView('home'); };

  if (import.meta.env.MODE === 'demo' && !invitedSession?.authenticated) {
    return createElement(DemoAccessGate, { onAccess: setInvitedSession });
  }
  if (view === 'home') {
    return createElement(EntryHome, { onEnter: next => next === 'ai' ? setView('ai') : enter(next) });
  }
  if (view === 'ai') {
    return createElement(MultimodalFlowScreen, {
      onBack: goHome,
      initialSession: invitedSession,
      onUse: (candidate, jobId) => {
        const store = getJamTemplateProjects(MULTIMODAL_DRUM_TEMPLATE_GENRE_ID, AI_PERFORMANCE_PROFILE_ID, candidate.sessionPack.bpm);
        if (!store.createFromArrangement(candidate.sessionPack, { name: candidate.name, jobId })) return false;
        enter('jam', store);
        return true;
      },
    });
  }
  const jam = view === 'jam';
  return createElement(App, {
    genreId: jam ? MULTIMODAL_DRUM_TEMPLATE_GENRE_ID : CURRENT_GENRE_ID,
    performanceProfileId: jam ? AI_PERFORMANCE_PROFILE_ID : null,
    initialView: view,
    arrangementProjectStore: projectStore,
    onHome: goHome,
  });
}
export default Root;
