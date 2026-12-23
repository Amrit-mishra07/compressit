import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './styles/app.css';
import { App } from './App';
import { getLocaleFromPathname, loadLocaleDict, type TranslationDict } from './i18n';

async function bootstrap() {
  const rootEl = document.getElementById('root');
  if (!rootEl) {
    throw new Error('Root element #root not found.');
  }

  const initialLocale = getLocaleFromPathname(window.location.pathname);
  let initialDict: TranslationDict | undefined;

  if (initialLocale === 'hi') {
    try {
      initialDict = await loadLocaleDict('hi');
    } catch {
      initialDict = undefined;
    }
  }

  createRoot(rootEl).render(
    <StrictMode>
      <App initialLocale={initialLocale} initialDict={initialDict} />
    </StrictMode>,
  );
}

void bootstrap();
