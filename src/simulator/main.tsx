import React from 'react';
import ReactDOM from 'react-dom/client';
import { Simulator } from './Simulator';
import '../renderer/styles/fonts.css';
import '../renderer/styles/tokens.css';
import './simulator.css';

// No StrictMode here: the <webview>s are created imperatively exactly once and
// must never be torn down and re-created (that would reload the page).
ReactDOM.createRoot(document.getElementById('sim-root') as HTMLElement).render(<Simulator />);
