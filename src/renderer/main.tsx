import React from 'react';
import ReactDOM from 'react-dom/client';
import { App } from './App';
import { ProjectHubProvider } from './context/ProjectHubContext';
import { trackWindowIdle } from './lib/idle';
import './styles/app.css';

trackWindowIdle();

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
  <React.StrictMode>
    <ProjectHubProvider>
      <App />
    </ProjectHubProvider>
  </React.StrictMode>
);
