import { useEffect, useState } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router';
import { Header } from './components/Header';
import { InAppBrowserBanner } from './components/InAppBrowserBanner';
import { InfoSections } from './components/InfoSections';
import { PwaBanners } from './components/PwaBanners';
import { PRERENDER_ROUTES } from './data/seoRoutes';
import { usePwaLifecycle } from './hooks/usePwaLifecycle';
import { WorkStatusProvider } from './hooks/useWorkStatus';
import { I18nProvider, useI18n, type Locale, type TranslationDict } from './i18n';
import { ImageRoute } from './routes/ImageRoute';
import { NotFoundRoute } from './routes/NotFoundRoute';
import { PdfRoute } from './routes/PdfRoute';

const sourceCodeUrl =
  typeof import.meta.env.VITE_SOURCE_URL === 'string' &&
  import.meta.env.VITE_SOURCE_URL.trim().length > 0
    ? import.meta.env.VITE_SOURCE_URL.trim()
    : undefined;

function PwaBannersClient() {
  const { dict } = useI18n();
  const pwa = usePwaLifecycle();

  return (
    <PwaBanners
      labels={dict.pwa}
      showUpdatePrompt={pwa.showUpdatePrompt}
      isBusy={pwa.isBusy}
      onApplyUpdate={pwa.applyUpdate}
      onDismissUpdate={pwa.dismissUpdate}
      showInstallPrompt={pwa.showInstallPrompt}
      onPromptInstall={() => void pwa.promptInstall()}
      onDismissInstall={pwa.dismissInstall}
    />
  );
}

function AppShell() {
  const { dict } = useI18n();
  const [clientMounted, setClientMounted] = useState(false);

  useEffect(() => {
    setClientMounted(true);
  }, []);

  return (
    <div className="app-shell">
      <Header />
      {clientMounted ? <PwaBannersClient /> : null}
      <InAppBrowserBanner labels={dict.inAppBrowser} />
      <Routes>
        <Route path="/" element={<Navigate to="/image" replace />} />
        <Route path="/hi" element={<Navigate to="/hi/image" replace />} />
        {PRERENDER_ROUTES.map((route) => {
          const routeKey = route.seoId ?? route.tool;
          const element =
            route.tool === 'image' ? (
              <ImageRoute
                key={routeKey}
                initialMaxKb={route.maxKb}
                seoRouteId={route.seoId}
              />
            ) : (
              <PdfRoute
                key={routeKey}
                initialMaxKb={route.maxKb}
                seoRouteId={route.seoId}
              />
            );
          return <Route key={route.path} path={route.path} element={element} />;
        })}
        <Route path="/hi/*" element={<NotFoundRoute />} />
        <Route path="*" element={<NotFoundRoute />} />
      </Routes>
      <InfoSections sourceCodeUrl={sourceCodeUrl} />
    </div>
  );
}

export interface AppRoutesProps {
  initialLocale?: Locale;
  initialDict?: TranslationDict;
}

/**
 * Router-agnostic application tree shared by browser (`BrowserRouter`) and
 * build-time SSR prerender (`StaticRouter`).
 */
export function AppRoutes({ initialLocale, initialDict }: AppRoutesProps) {
  return (
    <WorkStatusProvider>
      <I18nProvider initialLocale={initialLocale} initialDict={initialDict}>
        <AppShell />
      </I18nProvider>
    </WorkStatusProvider>
  );
}

export function App({ initialLocale, initialDict }: AppRoutesProps) {
  return (
    <BrowserRouter>
      <AppRoutes initialLocale={initialLocale} initialDict={initialDict} />
    </BrowserRouter>
  );
}
