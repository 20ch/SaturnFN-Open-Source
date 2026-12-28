import React from 'react';
import ReactDOM from 'react-dom/client';
import '@fontsource-variable/geist';
import { LauncherProvider } from './lib/launcher';
import { PreferencesProvider } from './lib/preferences';
import App from './App';
import './styles.css';

ReactDOM.createRoot(document.getElementById('root')!).render(<React.StrictMode><LauncherProvider><PreferencesProvider><App /></PreferencesProvider></LauncherProvider></React.StrictMode>);
