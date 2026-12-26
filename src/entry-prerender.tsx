import { renderToStaticMarkup } from 'react-dom/server';
import { StaticRouter } from 'react-router';
import { AppRoutes } from './App';
import type { SeoRouteId } from './data/seoRoutes';
import { en } from './i18n/en';
import { hi } from './i18n/hi';
import type { Locale } from './i18n';

export { PRERENDER_ROUTES, type PrerenderRouteEntry } from './data/seoRoutes';

export function renderRoute(url: string, lang: Locale): string {
  const initialDict = lang === 'hi' ? hi : en;
  return renderToStaticMarkup(
    <StaticRouter location={url}>
      <AppRoutes initialLocale={lang} initialDict={initialDict} />
    </StaticRouter>,
  );
}

export function getRouteHead(
  seoId: SeoRouteId | undefined,
  tool: 'image' | 'pdf',
  lang: Locale,
): { title: string; description: string } {
  const dict = lang === 'hi' ? hi : en;
  if (seoId) {
    const seo = dict.seo[seoId];
    return {
      title: seo.title,
      description: seo.description,
    };
  }
  if (tool === 'pdf') {
    return {
      title: dict.hero.pageTitlePdf,
      description: dict.pdf.body,
    };
  }
  return {
    title: dict.hero.pageTitleImage,
    description: dict.hero.subhead,
  };
}

export function getRouteFaqItems(
  tool: 'image' | 'pdf',
  lang: Locale,
): readonly { q: string; a: string }[] {
  const dict = lang === 'hi' ? hi : en;
  return tool === 'pdf' ? dict.infoPdf.faqItems : dict.infoImage.faqItems;
}

export function getRouteHowTo(
  tool: 'image' | 'pdf',
  lang: Locale,
): { heading: string; steps: readonly string[] } {
  const dict = lang === 'hi' ? hi : en;
  const copy = tool === 'pdf' ? dict.infoPdf : dict.infoImage;
  return {
    heading: copy.howItWorksHeading,
    steps: copy.howItWorksSteps,
  };
}
