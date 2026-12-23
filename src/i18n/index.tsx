import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router';
import type { DiagnosticCode, ErrorCode, QualityBand } from '../types';
import type { PdfDiagnosticCode, PdfEngineId, PdfErrorCode } from '../types/pdf';
import {
  en,
  formatBytesDisplay,
  formatDiagnostic as formatDiagnosticWithDict,
  formatError as formatErrorWithDict,
  formatPdfDiagnostic as formatPdfDiagnosticWithDict,
  formatPdfEngineLabel as formatPdfEngineLabelWithDict,
  formatPdfError as formatPdfErrorWithDict,
  formatQualityBand as formatQualityBandWithDict,
  formatTemplate,
  getPresetGroupLabel as getPresetGroupLabelWithDict,
  getPresetLabel as getPresetLabelWithDict,
} from './en';
import type { TranslationDict } from './en';

export type Locale = 'en' | 'hi';

export type { TranslationDict };
export { formatBytesDisplay, formatTemplate };

let cachedHiDict: TranslationDict | null = null;
let inflightHiLoad: Promise<TranslationDict> | null = null;

function splitPathParts(input: string): { pathname: string; suffix: string } {
  const match = input.match(/^([^?#]*)(.*)$/);
  if (!match) return { pathname: input || '/', suffix: '' };
  return { pathname: match[1] || '/', suffix: match[2] ?? '' };
}

function normalizePathname(pathname: string): string {
  const withLeading = pathname.startsWith('/') ? pathname : `/${pathname}`;
  if (withLeading === '/') return '/';
  return withLeading.replace(/\/+$/, '') || '/';
}

export function getLocaleFromPathname(pathname: string): Locale {
  const { pathname: clean } = splitPathParts(pathname);
  const normalized = normalizePathname(clean);
  if (normalized === '/hi' || normalized.startsWith('/hi/')) {
    return 'hi';
  }
  return 'en';
}

export function stripLocalePrefix(pathname: string): string {
  const { pathname: clean } = splitPathParts(pathname);
  const normalized = normalizePathname(clean);
  if (normalized === '/hi') return '/';
  if (normalized.startsWith('/hi/')) {
    return normalizePathname(normalized.slice(3));
  }
  return normalized;
}

export function toLocalizedPath(pathname: string, locale: Locale): string {
  const { pathname: clean, suffix } = splitPathParts(pathname);
  const base = stripLocalePrefix(clean);
  if (locale === 'hi') {
    const hiPath = base === '/' ? '/hi' : `/hi${base}`;
    return `${hiPath}${suffix}`;
  }
  return `${base}${suffix}`;
}

export function isPdfPathname(pathname: string): boolean {
  const base = stripLocalePrefix(pathname);
  return base === '/pdf' || base.startsWith('/pdf/') || base.startsWith('/compress-pdf');
}

export function loadLocaleDict(locale: Locale): Promise<TranslationDict> {
  if (locale === 'en') {
    return Promise.resolve(en);
  }
  if (cachedHiDict) {
    return Promise.resolve(cachedHiDict);
  }
  if (!inflightHiLoad) {
    inflightHiLoad = import('./hi')
      .then((mod) => {
        cachedHiDict = mod.hi;
        return mod.hi;
      })
      .finally(() => {
        inflightHiLoad = null;
      });
  }
  return inflightHiLoad;
}

export interface I18nContextValue {
  lang: Locale;
  dict: TranslationDict;
  isLoadingLocale: boolean;
  setLang: (next: Locale) => void;
  localizedPath: (path: string, locale?: Locale) => string;
  formatTemplate: typeof formatTemplate;
  formatDiagnostic: (
    code: DiagnosticCode,
    params?: Record<string, string | number | boolean>,
  ) => string;
  formatError: (code: ErrorCode, detail?: string) => string;
  formatQualityBand: (band: QualityBand) => string;
  getPresetLabel: (labelKey: string) => string;
  getPresetGroupLabel: (labelKey: string) => string;
  formatPdfDiagnostic: (
    code: PdfDiagnosticCode,
    params?: Record<string, string | number | boolean>,
  ) => string;
  formatPdfError: (
    code: PdfErrorCode,
    params?: Record<string, string | number | boolean>,
  ) => string;
  formatPdfEngineLabel: (id: PdfEngineId | 'original') => string;
}

const DEFAULT_CONTEXT: I18nContextValue = {
  lang: 'en',
  dict: en,
  isLoadingLocale: false,
  setLang: () => {},
  localizedPath: (path, locale = 'en') => toLocalizedPath(path, locale),
  formatTemplate,
  formatDiagnostic: (code, params) => formatDiagnosticWithDict(code, params, en),
  formatError: (code, detail) => formatErrorWithDict(code, detail, en),
  formatQualityBand: (band) => formatQualityBandWithDict(band, en),
  getPresetLabel: (labelKey) => getPresetLabelWithDict(labelKey, en),
  getPresetGroupLabel: (labelKey) => getPresetGroupLabelWithDict(labelKey, en),
  formatPdfDiagnostic: (code, params) => formatPdfDiagnosticWithDict(code, params, en),
  formatPdfError: (code, params) => formatPdfErrorWithDict(code, params, en),
  formatPdfEngineLabel: (id) => formatPdfEngineLabelWithDict(id, en),
};

const I18nContext = createContext<I18nContextValue>(DEFAULT_CONTEXT);

export interface I18nProviderProps {
  children: ReactNode;
  initialLocale?: Locale;
  initialDict?: TranslationDict;
}

export function I18nProvider({
  children,
  initialLocale,
  initialDict,
}: I18nProviderProps) {
  const location = useLocation();
  const navigate = useNavigate();

  if (initialLocale === 'hi' && initialDict && !cachedHiDict) {
    cachedHiDict = initialDict;
  }

  const routeLocale = getLocaleFromPathname(location.pathname);
  const effectiveLang: Locale = routeLocale;

  const [hiDict, setHiDict] = useState<TranslationDict | null>(() => {
    if (initialLocale === 'hi' && initialDict) return initialDict;
    return cachedHiDict;
  });
  const [isLoadingLocale, setIsLoadingLocale] = useState<boolean>(
    () => effectiveLang === 'hi' && !cachedHiDict && !(initialLocale === 'hi' && initialDict),
  );
  const requestSeqRef = useRef(0);

  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.documentElement.lang = effectiveLang;
    }
  }, [effectiveLang]);

  useEffect(() => {
    if (effectiveLang !== 'hi') {
      setIsLoadingLocale(false);
      return;
    }
    if (hiDict) {
      setIsLoadingLocale(false);
      return;
    }
    if (cachedHiDict) {
      setHiDict(cachedHiDict);
      setIsLoadingLocale(false);
      return;
    }

    const seq = ++requestSeqRef.current;
    setIsLoadingLocale(true);
    void loadLocaleDict('hi')
      .then((loaded) => {
        if (requestSeqRef.current !== seq) return;
        setHiDict(loaded);
        setIsLoadingLocale(false);
      })
      .catch(() => {
        if (requestSeqRef.current !== seq) return;
        setIsLoadingLocale(false);
      });
  }, [effectiveLang, hiDict]);

  const activeDict: TranslationDict =
    effectiveLang === 'hi' ? (hiDict ?? (initialLocale === 'hi' && initialDict ? initialDict : en)) : en;

  const setLang = useCallback(
    (next: Locale) => {
      if (next === 'hi' && !cachedHiDict) {
        void loadLocaleDict('hi').then((loaded) => {
          setHiDict(loaded);
        });
      }
      const target = `${toLocalizedPath(location.pathname, next)}${location.search}${location.hash}`;
      const current = `${location.pathname}${location.search}${location.hash}`;
      if (target !== current) {
        navigate(target);
      }
    },
    [location.hash, location.pathname, location.search, navigate],
  );

  const localizedPath = useCallback(
    (path: string, locale: Locale = effectiveLang) => toLocalizedPath(path, locale),
    [effectiveLang],
  );

  const value = useMemo<I18nContextValue>(
    () => ({
      lang: effectiveLang,
      dict: activeDict,
      isLoadingLocale,
      setLang,
      localizedPath,
      formatTemplate,
      formatDiagnostic: (code, params) => formatDiagnosticWithDict(code, params, activeDict),
      formatError: (code, detail) => formatErrorWithDict(code, detail, activeDict),
      formatQualityBand: (band) => formatQualityBandWithDict(band, activeDict),
      getPresetLabel: (labelKey) => getPresetLabelWithDict(labelKey, activeDict),
      getPresetGroupLabel: (labelKey) => getPresetGroupLabelWithDict(labelKey, activeDict),
      formatPdfDiagnostic: (code, params) => formatPdfDiagnosticWithDict(code, params, activeDict),
      formatPdfError: (code, params) => formatPdfErrorWithDict(code, params, activeDict),
      formatPdfEngineLabel: (id) => formatPdfEngineLabelWithDict(id, activeDict),
    }),
    [activeDict, effectiveLang, isLoadingLocale, localizedPath, setLang],
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nContextValue {
  return useContext(I18nContext);
}
