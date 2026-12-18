import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import './index.css';

(window as unknown as { __RAPAT_MOUNTED__?: boolean }).__RAPAT_MOUNTED__ = true;

window.addEventListener('vite:preloadError', (event) => {
  const win = window as unknown as { __RAPAT_IN_ROOM__?: boolean };
  if (win.__RAPAT_IN_ROOM__) return;
  try {
    const key = 'rapatonline_chunk_reload_ts';
    const last = Number(sessionStorage.getItem(key) || 0);
    if (Date.now() - last < 15000) return;
    sessionStorage.setItem(key, String(Date.now()));
    event.preventDefault();
    window.location.reload();
  } catch {
    // ignore storage restrictions
  }
});

createRoot(document.getElementById('root')!).render(
  <ErrorBoundary>
    <App />
  </ErrorBoundary>,
);
