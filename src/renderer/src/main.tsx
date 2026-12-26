import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { applyInitialTheme } from './lib/appearance';
import './styles/tokens.css';
import './styles/base.css';
import './styles/app.css';

const container = document.getElementById('root');
if (!container) throw new Error('Missing #root');

applyInitialTheme();

createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
