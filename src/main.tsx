/// <reference types="vite/client" />
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import App from './App';
import { AccessGate } from './components/access/AccessGate';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AccessGate>{(session, refresh) => <App session={session} refreshSession={refresh} />}</AccessGate>
  </StrictMode>
);

// Installable app. Only in production builds: in dev the worker would fight Vite's hot reload.
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch((e) => console.warn('[strata] service worker', e));
  });
}
