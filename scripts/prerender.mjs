import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import react from '@vitejs/plugin-react';
import { build } from 'vite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const distDir = path.resolve(rootDir, 'dist');
const ssrDir = path.resolve(rootDir, 'dist-ssr');

const VIRTUAL_PWA_ID = 'virtual:pwa-register/react';
const RESOLVED_VIRTUAL_PWA_ID = '\0virtual:pwa-register/react';

function pwaRegisterSsrStub() {
  return {
    name: 'pwa-register-ssr-stub',
    resolveId(id) {
      if (id === VIRTUAL_PWA_ID) {
        return RESOLVED_VIRTUAL_PWA_ID;
      }
      return null;
    },
    load(id) {
      if (id === RESOLVED_VIRTUAL_PWA_ID) {
        return `
          export function useRegisterSW() {
            return {
              needRefresh: [false, () => {}],
              offlineReady: [false, () => {}],
              updateServiceWorker: async () => {},
            };
          }
        `;
      }
      return null;
    },
  };
}

function escapeHtml(text) {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

function escapeAttr(text) {
  return escapeHtml(text).replaceAll('"', '&quot;');
}

function normalizeSiteUrl(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return null;
    }
    return `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`;
  } catch {
    return null;
  }
}

function buildJsonLd(route, siteUrl, title, description, faqItems, howTo) {
  const appNode = {
    '@type': 'WebApplication',
    name: 'compressit',
    alternateName: title,
    description,
    inLanguage: route.lang,
    applicationCategory: 'UtilitiesApplication',
    operatingSystem: 'Any',
    browserRequirements: 'Requires a modern browser with WebAssembly support.',
    isAccessibleForFree: true,
    softwareVersion: '0.1.0',
    author: {
      '@type': 'Person',
      name: 'Amritanshu',
    },
    codeRepository: 'https://github.com/Amrit-mishra07/compressit',
    offers: {
      '@type': 'Offer',
      price: '0',
      priceCurrency: 'USD',
    },
    license: 'https://www.gnu.org/licenses/agpl-3.0.html',
  };
  if (siteUrl) {
    appNode.url = `${siteUrl}${route.path}`;
  }
  const graph = [appNode];
  if (Array.isArray(faqItems) && faqItems.length > 0) {
    graph.push({
      '@type': 'FAQPage',
      inLanguage: route.lang,
      mainEntity: faqItems.map((item) => ({
        '@type': 'Question',
        name: item.q,
        acceptedAnswer: {
          '@type': 'Answer',
          text: item.a,
        },
      })),
    });
  }
  if (howTo && Array.isArray(howTo.steps) && howTo.steps.length > 0) {
    graph.push({
      '@type': 'HowTo',
      name: howTo.heading,
      description,
      inLanguage: route.lang,
      totalTime: 'PT1M',
      step: howTo.steps.map((text, idx) => ({
        '@type': 'HowToStep',
        position: idx + 1,
        text,
      })),
    });
  }
  if (siteUrl && route.seoId) {
    const parentPath = route.lang === 'hi' ? `/hi/${route.tool}` : `/${route.tool}`;
    const parentName = route.tool === 'pdf' ? 'PDF' : 'Image';
    graph.push({
      '@type': 'BreadcrumbList',
      itemListElement: [
        {
          '@type': 'ListItem',
          position: 1,
          name: 'compressit',
          item: `${siteUrl}${route.lang === 'hi' ? '/hi/image' : '/image'}`,
        },
        {
          '@type': 'ListItem',
          position: 2,
          name: parentName,
          item: `${siteUrl}${parentPath}`,
        },
        {
          '@type': 'ListItem',
          position: 3,
          name: title,
          item: `${siteUrl}${route.path}`,
        },
      ],
    });
  }
  const json = JSON.stringify({ '@context': 'https://schema.org', '@graph': graph }).replaceAll(
    '<',
    '\\u003c',
  );
  return `    <script type="application/ld+json">${json}</script>`;
}

function buildHeadLinks(route, siteUrl, title, description, faqItems, howTo) {
  const enHref = siteUrl ? `${siteUrl}${route.enPath}` : route.enPath;
  const hiHref = siteUrl ? `${siteUrl}${route.hiPath}` : route.hiPath;
  const lines = [];
  if (siteUrl) {
    const absUrl = `${siteUrl}${route.path}`;
    const ogImage = `${siteUrl}/brand/og-image.png`;
    lines.push(`    <link rel="canonical" href="${escapeAttr(absUrl)}" />`);
    lines.push(`    <meta property="og:url" content="${escapeAttr(absUrl)}" />`);
    lines.push(`    <meta property="og:image" content="${escapeAttr(ogImage)}" />`);
    lines.push('    <meta property="og:image:width" content="1200" />');
    lines.push('    <meta property="og:image:height" content="630" />');
    lines.push(`    <meta name="twitter:image" content="${escapeAttr(ogImage)}" />`);
    lines.push(
      `    <link rel="sitemap" type="application/xml" href="${escapeAttr(`${siteUrl}/sitemap.xml`)}" />`,
    );
  }
  lines.push(`    <meta property="og:title" content="${escapeAttr(title)}" />`);
  lines.push(`    <meta property="og:description" content="${escapeAttr(description)}" />`);
  lines.push(`    <meta name="twitter:title" content="${escapeAttr(title)}" />`);
  lines.push(`    <meta name="twitter:description" content="${escapeAttr(description)}" />`);
  lines.push(`    <link rel="alternate" hreflang="en" href="${escapeAttr(enHref)}" />`);
  lines.push(`    <link rel="alternate" hreflang="hi" href="${escapeAttr(hiHref)}" />`);
  lines.push(`    <link rel="alternate" hreflang="x-default" href="${escapeAttr(enHref)}" />`);
  lines.push(buildJsonLd(route, siteUrl, title, description, faqItems, howTo));
  return lines.join('\n');
}

function injectIntoTemplate(template, { lang, title, description, headLinks, appHtml }) {
  let html = template;

  html = html.replace(/<html\s+lang="[^"]*"/i, `<html lang="${escapeAttr(lang)}"`);
  html = html.replace(/<title>[\s\S]*?<\/title>/i, `<title>${escapeHtml(title)}</title>`);

  const metaDesc = `<meta name="description" content="${escapeAttr(description)}" />`;
  if (/<meta\s[^>]*name="description"[^>]*>/i.test(html)) {
    html = html.replace(/<meta\s[^>]*name="description"[^>]*>/i, metaDesc);
  } else {
    html = html.replace('</head>', `    ${metaDesc}\n  </head>`);
  }

  // Replace base OG/Twitter title & description tags so route-specific tags do not duplicate.
  html = html.replace(/\s*<meta\s+property="og:(?:title|description|url|image(?::width|:height)?)"[^>]*>/gi, '');
  html = html.replace(/\s*<meta\s+name="twitter:(?:title|description|image)"[^>]*>/gi, '');

  html = html.replace('</head>', `${headLinks}\n  </head>`);
  html = html.replace('<div id="root"></div>', `<div id="root">${appHtml}</div>`);
  return html;
}

function buildSitemapXml(routes, siteUrl) {
  const urlEntries = routes
    .map((route) => {
      const loc = `${siteUrl}${route.path}`;
      const enHref = `${siteUrl}${route.enPath}`;
      const hiHref = `${siteUrl}${route.hiPath}`;
      return [
        '  <url>',
        `    <loc>${escapeHtml(loc)}</loc>`,
        `    <xhtml:link rel="alternate" hreflang="en" href="${escapeAttr(enHref)}" />`,
        `    <xhtml:link rel="alternate" hreflang="hi" href="${escapeAttr(hiHref)}" />`,
        `    <xhtml:link rel="alternate" hreflang="x-default" href="${escapeAttr(enHref)}" />`,
        `    <priority>${route.priority}</priority>`,
        '  </url>',
      ].join('\n');
    })
    .join('\n');

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">',
    urlEntries,
    '</urlset>',
    '',
  ].join('\n');
}

async function main() {
  const siteUrl = normalizeSiteUrl(process.env.SITE_URL);
  const templatePath = path.resolve(distDir, 'index.html');
  const template = await fs.readFile(templatePath, 'utf8');

  try {
    await build({
      root: rootDir,
      configFile: false,
      logLevel: 'warn',
      plugins: [pwaRegisterSsrStub(), react()],
      build: {
        ssr: path.resolve(rootDir, 'src/entry-prerender.tsx'),
        outDir: ssrDir,
        emptyOutDir: true,
        rollupOptions: {
          output: {
            entryFileNames: 'entry-prerender.mjs',
          },
        },
      },
    });

    const entryUrl = pathToFileURL(path.resolve(ssrDir, 'entry-prerender.mjs')).href;
    const { PRERENDER_ROUTES, renderRoute, getRouteHead, getRouteFaqItems, getRouteHowTo } =
      await import(entryUrl);

    for (const route of PRERENDER_ROUTES) {
      const appHtml = renderRoute(route.path, route.lang);
      const { title, description } = getRouteHead(route.seoId, route.tool, route.lang);
      const faqItems = getRouteFaqItems(route.tool, route.lang);
      const howTo = getRouteHowTo(route.tool, route.lang);
      const headLinks = buildHeadLinks(route, siteUrl, title, description, faqItems, howTo);
      const finalHtml = injectIntoTemplate(template, {
        lang: route.lang,
        title,
        description,
        headLinks,
        appHtml,
      });

      const outPath = path.join(distDir, route.path.replace(/^\/+/, ''), 'index.html');
      await fs.mkdir(path.dirname(outPath), { recursive: true });
      await fs.writeFile(outPath, finalHtml, 'utf8');
    }

    // Ship licence & third-party notices alongside the built web app (AGPL-3.0).
    for (const noticeFile of ['LICENSE', 'THIRD_PARTY_NOTICES.md']) {
      await fs.copyFile(path.resolve(rootDir, noticeFile), path.resolve(distDir, noticeFile));
    }

    if (siteUrl) {
      const sitemapXml = buildSitemapXml(PRERENDER_ROUTES, siteUrl);
      await fs.writeFile(path.resolve(distDir, 'sitemap.xml'), sitemapXml, 'utf8');
      const robotsBase = await fs.readFile(path.resolve(rootDir, 'public/robots.txt'), 'utf8');
      const robotsWithSitemap = `${robotsBase.trimEnd()}\nSitemap: ${siteUrl}/sitemap.xml\n`;
      await fs.writeFile(path.resolve(distDir, 'robots.txt'), robotsWithSitemap, 'utf8');
      console.log(
        `[prerender] Wrote ${PRERENDER_ROUTES.length} routes + dist/sitemap.xml + robots.txt Sitemap (SITE_URL=${siteUrl}).`,
      );
    } else {
      console.log(
        `[prerender] Wrote ${PRERENDER_ROUTES.length} routes with relative hreflang links. Set SITE_URL to emit absolute canonical links and dist/sitemap.xml.`,
      );
    }
  } finally {
    await fs.rm(ssrDir, { recursive: true, force: true });
  }
}

await main();
