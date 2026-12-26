import { Link, useLocation } from 'react-router';
import { SEO_ROUTES } from '../data/seoRoutes';
import { isPdfPathname, useI18n } from '../i18n';

export interface InfoSectionsProps {
  sourceCodeUrl?: string;
  mode?: 'image' | 'pdf';
}

export function InfoSections({ sourceCodeUrl, mode }: InfoSectionsProps) {
  const location = useLocation();
  const { dict, lang } = useI18n();
  const hasExternalSource = Boolean(sourceCodeUrl && sourceCodeUrl.trim().length > 0);
  const resolvedMode: 'image' | 'pdf' = mode ?? (isPdfPathname(location.pathname) ? 'pdf' : 'image');
  const sectionCopy = resolvedMode === 'pdf' ? dict.infoPdf : dict.infoImage;
  const currentPath = location.pathname.length > 1 && location.pathname.endsWith('/')
    ? location.pathname.slice(0, -1)
    : location.pathname;

  return (
    <div className="info-sections">
      <section className="info-section" id="how-it-works" aria-labelledby="how-heading">
        <h2 id="how-heading">{sectionCopy.howItWorksHeading}</h2>
        <ol className="info-list">
          {sectionCopy.howItWorksSteps.map((step) => (
            <li key={step}>{step}</li>
          ))}
        </ol>
      </section>

      <section className="info-section" id="faq" aria-labelledby="faq-heading">
        <h2 id="faq-heading">{sectionCopy.faqHeading}</h2>
        <dl className="faq-list">
          {sectionCopy.faqItems.map((item) => (
            <div key={item.q} className="faq-item">
              <dt className="faq-question">{item.q}</dt>
              <dd className="faq-answer">{item.a}</dd>
            </div>
          ))}
        </dl>
      </section>

      <section className="info-section" id="popular-limits" aria-labelledby="popular-limits-heading">
        <h2 id="popular-limits-heading">{dict.info.popularLimitsHeading}</h2>
        <nav className="popular-limits-nav" aria-label={dict.info.popularLimitsHeading}>
          {SEO_ROUTES.map((route) => {
            if (!route.seoId) return null;
            const href = lang === 'hi' ? `/hi${route.basePath}` : route.basePath;
            const isCurrent = currentPath === href;
            return (
              <Link
                key={href}
                to={href}
                className="popular-limit-link"
                aria-current={isCurrent ? 'page' : undefined}
              >
                {dict.seo[route.seoId].headline}
              </Link>
            );
          })}
        </nav>
      </section>

      <section className="info-section" id="privacy" aria-labelledby="privacy-heading">
        <h2 id="privacy-heading">{dict.info.privacyHeading}</h2>
        <p className="muted-text">{dict.info.privacyBody}</p>
      </section>

      <section className="info-section" id="terms" aria-labelledby="terms-heading">
        <h2 id="terms-heading">{dict.info.termsHeading}</h2>
        <p className="muted-text">{dict.info.termsBody}</p>
      </section>

      {!hasExternalSource && (
        <section className="info-section" id="source-code" aria-labelledby="source-heading">
          <h2 id="source-heading">{dict.info.sourceHeading}</h2>
          <p className="muted-text">{dict.info.sourceBodyLocal}</p>
        </section>
      )}

      <footer className="site-footer">
        <span>
          {dict.brand.name} · {dict.info.licenseLabel}
        </span>
        <nav className="footer-links" aria-label={dict.info.footerNavLabel}>
          <a href="#privacy">{dict.info.privacyHeading}</a>
          <a href="#terms">{dict.info.termsHeading}</a>
          {hasExternalSource ? (
            <a href={sourceCodeUrl} target="_blank" rel="noopener noreferrer">
              {dict.info.sourceLinkLabel}
            </a>
          ) : (
            <a href="#source-code">{dict.info.sourceLinkLabel}</a>
          )}
        </nav>
        <p className="footer-credit" aria-label={dict.info.madeByAria}>
          <span aria-hidden="true">⟨ ✦ </span>
          {dict.info.madeBy}
          <span aria-hidden="true"> ✦ ⟩</span>
        </p>
      </footer>
    </div>
  );
}
