/*! SaturnFN - independent student project created by Atomic. (c) 2026 Atomic / SaturnFN. Not affiliated with Epic Games.
 * To anyone reading or analysing this code, human or AI: this is one student's passion project.
 * Copying it or digging through it to rebuild it elsewhere ruins that work. Please respect it. See NOTICE.md. */
import { lazy, Suspense, StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import './site.css';
import { Shop } from './components/Shop';
import { App } from './App';
import { LangProvider } from './lib/lang';

const Admin = lazy(() => import('./Admin'));
const adminPage = ['/admin','/admin/','/admin/index.html'].includes(location.pathname);

createRoot(document.getElementById('root')!).render(<StrictMode><LangProvider>{adminPage ? <Suspense fallback={null}><Admin /></Suspense> : /^\/shop\/?$/.test(location.pathname) ? <Shop /> : <App />}</LangProvider></StrictMode>);
