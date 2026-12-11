import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import { App } from './App';

// Sync exact visual viewport height on iOS PWA / Safari so the composer sits flush
// above the home indicator when idle and flush above the soft keyboard when typing.
function installViewportSync() {
  const vv = window.visualViewport;
  if (!vv) return;
  const root = document.documentElement;
  const sync = () => {
    if (vv.scale && Math.abs(vv.scale - 1) > 0.05) return;
    const kbOpen = window.innerHeight - vv.height > 120;
    if (kbOpen) {
      root.dataset.kbOpen = 'true';
      root.style.setProperty('--kite-app-height', `${Math.round(vv.height)}px`);
      if (window.scrollY !== 0) window.scrollTo(0, 0);
    } else {
      delete root.dataset.kbOpen;
      root.style.removeProperty('--kite-app-height');
    }
  };
  sync();
  vv.addEventListener('resize', sync);
  vv.addEventListener('scroll', sync);
  window.addEventListener('orientationchange', () => setTimeout(sync, 120));
}

installViewportSync();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>
);
