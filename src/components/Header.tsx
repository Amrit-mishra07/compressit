import { useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router';
import { Monitor, Moon, Sun } from 'lucide-react';
import { isPdfPathname, useI18n } from '../i18n';

export type ThemePreference = 'system' | 'light' | 'dark';

export interface HeaderProps {
  showThemeToggle?: boolean;
}

function readMetaColorScheme(): ThemePreference {
  if (typeof document === 'undefined') return 'system';
  const meta = document.querySelector('meta[name="color-scheme"]');
  const value = meta?.getAttribute('content');
  if (value === 'light' || value === 'dark') return value;
  return 'system';
}

function applyMetaColorScheme(preference: ThemePreference): void {
  if (typeof document === 'undefined') return;
  let meta = document.querySelector('meta[name="color-scheme"]');
  if (!meta) {
    meta = document.createElement('meta');
    meta.setAttribute('name', 'color-scheme');
    document.head.appendChild(meta);
  }
  meta.setAttribute('content', preference === 'system' ? 'light dark' : preference);
}

const NEXT_THEME: Record<ThemePreference, ThemePreference> = {
  system: 'light',
  light: 'dark',
  dark: 'system',
};

export function Header({ showThemeToggle = true }: HeaderProps) {
  const location = useLocation();
  const { lang, dict, localizedPath, setLang } = useI18n();
  const [theme, setTheme] = useState<ThemePreference>(readMetaColorScheme);

  useEffect(() => {
    applyMetaColorScheme(theme);
  }, [theme]);

  const isPdf = isPdfPathname(location.pathname);
  const isImage = !isPdf;
  const currentSearchAndHash = `${location.search}${location.hash}`;
  const enHref = `${localizedPath(location.pathname, 'en')}${currentSearchAndHash}`;
  const hiHref = `${localizedPath(location.pathname, 'hi')}${currentSearchAndHash}`;

  const themeLabel =
    theme === 'light'
      ? dict.nav.themeLight
      : theme === 'dark'
        ? dict.nav.themeDark
        : dict.nav.themeSystem;

  const ThemeIcon = theme === 'light' ? Sun : theme === 'dark' ? Moon : Monitor;

  return (
    <>
      <a className="skip-link" href="#content">
        {dict.nav.skipToContent}
      </a>
      <header className="site-header">
        <Link className="brand-link" to={localizedPath('/image')}>
          <img
            className="brand-logo brand-logo--light"
            src="/brand/compressit-logo-light.svg"
            alt={dict.brand.name}
            width={129}
            height={32}
          />
          <img
            className="brand-logo brand-logo--dark"
            src="/brand/compressit-logo-dark.svg"
            alt={dict.brand.name}
            width={129}
            height={32}
          />
        </Link>

        <div className="header-controls">
          <nav className="primary-nav" aria-label={dict.nav.primaryLabel}>
            <Link
              className="nav-tab"
              to={localizedPath('/image')}
              aria-current={isImage ? 'page' : undefined}
            >
              {dict.nav.image}
            </Link>
            <Link
              className="nav-tab"
              to={localizedPath('/pdf')}
              aria-current={isPdf ? 'page' : undefined}
            >
              {dict.nav.pdf}
            </Link>
          </nav>

          <div className="lang-switch" role="group" aria-label={dict.langSwitcher.label}>
            <Link
              className="lang-switch-btn"
              to={enHref}
              hrefLang="en"
              lang="en"
              aria-current={lang === 'en' ? 'true' : undefined}
              aria-label={dict.langSwitcher.switchToEn}
              onClick={(event) => {
                if (
                  event.metaKey ||
                  event.ctrlKey ||
                  event.shiftKey ||
                  event.altKey ||
                  event.button !== 0
                ) {
                  return;
                }
                event.preventDefault();
                setLang('en');
              }}
            >
              {dict.langSwitcher.en}
            </Link>
            <Link
              className="lang-switch-btn"
              to={hiHref}
              hrefLang="hi"
              lang="hi"
              aria-current={lang === 'hi' ? 'true' : undefined}
              aria-label={dict.langSwitcher.switchToHi}
              onClick={(event) => {
                if (
                  event.metaKey ||
                  event.ctrlKey ||
                  event.shiftKey ||
                  event.altKey ||
                  event.button !== 0
                ) {
                  return;
                }
                event.preventDefault();
                setLang('hi');
              }}
            >
              {dict.langSwitcher.hi}
            </Link>
          </div>

          {showThemeToggle && (
            <button
              type="button"
              className="theme-toggle"
              onClick={() => setTheme((current) => NEXT_THEME[current])}
              aria-label={`${themeLabel}. ${dict.nav.themeCycleHint}`}
              title={themeLabel}
            >
              <ThemeIcon size={18} aria-hidden="true" />
              <span className="visually-hidden">{themeLabel}</span>
            </button>
          )}
        </div>
      </header>
    </>
  );
}
