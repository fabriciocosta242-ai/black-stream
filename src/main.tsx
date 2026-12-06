import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import {AppErrorBoundary} from './components/AppErrorBoundary.tsx';
import {
  applyPreferencesToDocument,
  loadInitialPreferences,
} from './lib/preferences.ts';
import './index.css';

// Ensure document CSS variables and theme attributes are synced before React renders
applyPreferencesToDocument(loadInitialPreferences());

createRoot(document.getElementById('root')!).render(
  <AppErrorBoundary fallbackTitle="Algo deu errado ao exibir o BLACK STREAM">
    <App />
  </AppErrorBoundary>,
);
