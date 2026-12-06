import React from 'react';
import ReactDOM from 'react-dom/client';
import { App } from './App';
import { MirrorPopout } from './components/workspace/mirror/MirrorPopout';
import { ProjectHubProvider } from './context/ProjectHubContext';
import { trackWindowIdle } from './lib/idle';
import './styles/app.css';
import './styles/glass.css';

trackWindowIdle();

// A popped-out Device Mirror window loads this page with ?mirror=<serial>.
const mirrorDeviceId = new URLSearchParams(window.location.search).get('mirror');

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
  <React.StrictMode>
    <ProjectHubProvider>{mirrorDeviceId ? <MirrorPopout deviceId={mirrorDeviceId} /> : <App />}</ProjectHubProvider>
  </React.StrictMode>
);
