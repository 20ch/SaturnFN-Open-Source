import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/inter/opsz.css';
import { LauncherProvider } from '@/lib/launcher';
import { PreferencesProvider } from '@/lib/preferences';
import App from './App';
import './beta.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <LauncherProvider>
      <PreferencesProvider>
        <App />
      </PreferencesProvider>
    </LauncherProvider>
  </StrictMode>,
);
