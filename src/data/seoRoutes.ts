export type RouteLang = 'en' | 'hi';

export type SeoRouteId =
  | 'compressImage20kb'
  | 'compressImage50kb'
  | 'compressImage100kb'
  | 'compressImage200kb'
  | 'compressImage1mb'
  | 'compressPdf100kb'
  | 'compressPdf200kb'
  | 'compressPdf500kb';

export interface BaseRouteSpec {
  /** Base English path without trailing slash (e.g. '/compress-image-to-20kb'). */
  basePath: string;
  tool: 'image' | 'pdf';
  /** Preselected max-KB limit for SEO landing routes. */
  maxKb?: number;
  /** i18n key under `dict.seo` when this is an SEO landing route. */
  seoId?: SeoRouteId;
  /** Relative priority hint for sitemap.xml. */
  priority: string;
}

export interface PrerenderRouteEntry extends BaseRouteSpec {
  lang: RouteLang;
  /** Full path including '/hi' prefix for Hindi routes. */
  path: string;
  /** Sibling English path for hreflang="en" / hreflang="x-default". */
  enPath: string;
  /** Sibling Hindi path for hreflang="hi". */
  hiPath: string;
}

export const BASE_ROUTES: readonly BaseRouteSpec[] = [
  {
    basePath: '/image',
    tool: 'image',
    priority: '1.0',
  },
  {
    basePath: '/pdf',
    tool: 'pdf',
    priority: '0.9',
  },
  {
    basePath: '/compress-image-to-20kb',
    tool: 'image',
    maxKb: 20,
    seoId: 'compressImage20kb',
    priority: '0.9',
  },
  {
    basePath: '/compress-image-to-50kb',
    tool: 'image',
    maxKb: 50,
    seoId: 'compressImage50kb',
    priority: '0.9',
  },
  {
    basePath: '/compress-image-to-100kb',
    tool: 'image',
    maxKb: 100,
    seoId: 'compressImage100kb',
    priority: '0.9',
  },
  {
    basePath: '/compress-image-to-200kb',
    tool: 'image',
    maxKb: 200,
    seoId: 'compressImage200kb',
    priority: '0.9',
  },
  {
    basePath: '/compress-image-to-1mb',
    tool: 'image',
    maxKb: 1000,
    seoId: 'compressImage1mb',
    priority: '0.8',
  },
  {
    basePath: '/compress-pdf-to-100kb',
    tool: 'pdf',
    maxKb: 100,
    seoId: 'compressPdf100kb',
    priority: '0.9',
  },
  {
    basePath: '/compress-pdf-to-200kb',
    tool: 'pdf',
    maxKb: 200,
    seoId: 'compressPdf200kb',
    priority: '0.9',
  },
  {
    basePath: '/compress-pdf-to-500kb',
    tool: 'pdf',
    maxKb: 500,
    seoId: 'compressPdf500kb',
    priority: '0.9',
  },
] as const;

export const SEO_ROUTES: readonly BaseRouteSpec[] = BASE_ROUTES.filter(
  (route) => route.seoId !== undefined,
);

export function normalizePathname(pathname: string): string {
  const withoutHash = pathname.split('#', 1)[0] ?? '';
  const withoutQuery = withoutHash.split('?', 1)[0] ?? '';
  if (!withoutQuery || withoutQuery === '/') return '/';
  const leading = withoutQuery.startsWith('/') ? withoutQuery : `/${withoutQuery}`;
  return leading.length > 1 && leading.endsWith('/') ? leading.slice(0, -1) : leading;
}

export function stripLangPrefix(pathname: string): { lang: RouteLang; basePath: string } {
  const normalized = normalizePathname(pathname);
  if (normalized === '/hi') {
    return { lang: 'hi', basePath: '/' };
  }
  if (normalized.startsWith('/hi/')) {
    return { lang: 'hi', basePath: normalized.slice(3) || '/' };
  }
  return { lang: 'en', basePath: normalized };
}

export function getLocalizedPath(pathname: string, lang: RouteLang): string {
  const { basePath } = stripLangPrefix(pathname);
  if (lang === 'hi') {
    return basePath === '/' ? '/hi/image' : `/hi${basePath}`;
  }
  return basePath === '/' ? '/image' : basePath;
}

export function getSiblingRoutePaths(basePath: string): { enPath: string; hiPath: string } {
  const clean = normalizePathname(basePath);
  if (clean === '/') {
    return { enPath: '/image', hiPath: '/hi/image' };
  }
  return {
    enPath: clean,
    hiPath: `/hi${clean}`,
  };
}

export const PRERENDER_ROUTES: readonly PrerenderRouteEntry[] = BASE_ROUTES.flatMap((route) => {
  const { enPath, hiPath } = getSiblingRoutePaths(route.basePath);
  return [
    {
      ...route,
      lang: 'en' as const,
      path: enPath,
      enPath,
      hiPath,
    },
    {
      ...route,
      lang: 'hi' as const,
      path: hiPath,
      enPath,
      hiPath,
    },
  ];
});

export function findRouteMeta(pathname: string): PrerenderRouteEntry | undefined {
  const normalized = normalizePathname(pathname);
  return PRERENDER_ROUTES.find((entry) => entry.path === normalized);
}
