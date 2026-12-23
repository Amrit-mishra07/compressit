import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const FIXTURES_DIR = path.join(REPO_ROOT, 'tests', 'fixtures', 'generated');
const HEADERS_PATH = path.join(REPO_ROOT, 'public', '_headers');
const SCREENSHOT_DIR =
  process.env.S3_E2E_SCREENSHOT_DIR ||
  '/home/amritm/.gemini/antigravity/brain/3298cde4-0ee4-4dad-b7b2-e64244edf3fa';

function fixturePath(name: string): string {
  return path.join(FIXTURES_DIR, name);
}

async function saveShot(page: Page, filename: string) {
  fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
  await page.screenshot({ path: path.join(SCREENSHOT_DIR, filename), fullPage: true });
}

function parseExpectedHeaders(): Record<string, string> {
  const raw = fs.readFileSync(HEADERS_PATH, 'utf8');
  const out: Record<string, string> = {};
  let inGlobal = false;
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue;
    if (!/^\s/.test(line)) {
      inGlobal = line.trim() === '/*';
      continue;
    }
    if (!inGlobal) continue;
    const idx = line.indexOf(':');
    if (idx === -1) continue;
    out[line.slice(0, idx).trim().toLowerCase()] = line.slice(idx + 1).trim();
  }
  return out;
}

const EXPECTED_HEADERS = parseExpectedHeaders();

interface GuardState {
  externalRequests: string[];
  mutatingRequests: string[];
  pageErrors: string[];
  consoleErrors: string[];
}

async function installGuards(
  page: Page,
  baseOrigin: string,
  allowShareTargetPost = false,
): Promise<GuardState> {
  const state: GuardState = {
    externalRequests: [],
    mutatingRequests: [],
    pageErrors: [],
    consoleErrors: [],
  };

  await page.addInitScript(() => {
    const violations: string[] = [];
    (window as unknown as { __cspViolations: string[] }).__cspViolations = violations;
    document.addEventListener('securitypolicyviolation', (event) => {
      violations.push(`${event.violatedDirective}: ${event.blockedURI}`);
    });
  });

  page.on('request', (req) => {
    const url = req.url();
    const method = req.method().toUpperCase();
    const isAllowedSharePost =
      allowShareTargetPost &&
      method === 'POST' &&
      (url === `${baseOrigin}/share-target` || url === `${baseOrigin}/share-target/`);

    if (
      !isAllowedSharePost &&
      (method === 'POST' || method === 'PUT' || method === 'PATCH' || req.postDataBuffer())
    ) {
      state.mutatingRequests.push(`${method} ${url} (${req.postDataBuffer()?.byteLength ?? 0}B)`);
    }
    if (
      url.startsWith(baseOrigin) ||
      url.startsWith('blob:') ||
      url.startsWith('data:')
    ) {
      return;
    }
    state.externalRequests.push(url);
  });

  page.on('pageerror', (err) => {
    state.pageErrors.push(String(err));
  });

  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      state.consoleErrors.push(msg.text());
    }
  });

  return state;
}

async function assertCleanGuards(page: Page, state: GuardState, allowConsolePatterns: RegExp[] = []) {
  const domViolations = await page.evaluate(
    () => (window as unknown as { __cspViolations?: string[] }).__cspViolations ?? [],
  );
  expect(domViolations, 'CSP violations').toEqual([]);
  expect(state.externalRequests, 'third-party network requests').toEqual([]);
  expect(state.mutatingRequests, 'unexpected POST/PUT/PATCH requests').toEqual([]);
  expect(state.pageErrors, 'uncaught page errors').toEqual([]);
  const unexpectedConsoleErrors = state.consoleErrors.filter(
    (msg) => !allowConsolePatterns.some((re) => re.test(msg)),
  );
  expect(unexpectedConsoleErrors, 'console errors').toEqual([]);
}

async function assertNoHorizontalOverflow(page: Page, label?: string) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect(overflow, label ? `horizontal overflow (${label})` : 'horizontal overflow').toBeLessThanOrEqual(1);
}

async function assertTouchTargets(page: Page, isMobile: boolean, label?: string) {
  const isDesktopFine = !isMobile && (page.viewportSize()?.width ?? 0) >= 1024;
  const minTargetPx = isDesktopFine ? 42 : 48;
  const minTargetThreshold = minTargetPx - 0.5;
  const smallTargets = await page.evaluate((threshold) => {
    const els = Array.from(
      document.querySelectorAll<HTMLElement>(
        'button:not([disabled]), a.nav-tab, a.btn, a.lang-switch-btn, select.select-input',
      ),
    );
    const issues: { text: string; height: number }[] = [];
    for (const el of els) {
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;
      const style = window.getComputedStyle(el);
      if (style.visibility === 'hidden' || style.display === 'none') continue;
      if (rect.height < threshold) {
        issues.push({
          text: (el.innerText || el.getAttribute('aria-label') || el.tagName).trim().slice(0, 40),
          height: Math.round(rect.height * 10) / 10,
        });
      }
    }
    return issues;
  }, minTargetThreshold);
  expect(
    smallTargets,
    label
      ? `visible interactive controls shorter than ${minTargetPx}px (${label})`
      : `visible interactive controls shorter than ${minTargetPx}px`,
  ).toEqual([]);
}

async function readShareTargetLatest(page: Page): Promise<{ exists: boolean; kind?: string; count?: number }> {
  return page.evaluate(
    () =>
      new Promise((resolve, reject) => {
        const req = indexedDB.open('compressit-share-target', 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains('pending')) {
            db.createObjectStore('pending');
          }
        };
        req.onerror = () => reject(req.error);
        req.onsuccess = () => {
          const db = req.result;
          try {
            const tx = db.transaction('pending', 'readonly');
            const getReq = tx.objectStore('pending').get('latest');
            getReq.onsuccess = () => {
              const val = getReq.result as { kind?: string; files?: unknown[] } | undefined;
              if (!val) {
                resolve({ exists: false });
              } else {
                resolve({
                  exists: true,
                  kind: val.kind,
                  count: Array.isArray(val.files) ? val.files.length : 0,
                });
              }
            };
            getReq.onerror = () => reject(getReq.error);
            tx.oncomplete = () => db.close();
          } catch (err) {
            db.close();
            reject(err);
          }
        };
      }),
  );
}

test.describe('Stage 3 E2E', () => {
  test('serves /sw.js, /manifest.webmanifest with no-cache, exact CSP, and blocks direct /share-target', async ({
    request,
    baseURL,
  }) => {
    for (const pwaPath of ['/sw.js', '/manifest.webmanifest']) {
      const res = await request.get(`${baseURL}${pwaPath}`);
      expect(res.status(), pwaPath).toBe(200);
      expect(res.headers()['cache-control'], `${pwaPath} cache-control`).toBe('no-cache');
      for (const [k, v] of Object.entries(EXPECTED_HEADERS)) {
        expect(res.headers()[k], `${pwaPath} header ${k}`).toBe(v);
      }
    }

    const manifestRes = await request.get(`${baseURL}/manifest.webmanifest`);
    expect(manifestRes.headers()['content-type']).toContain('manifest+json');
    const manifest = await manifestRes.json();
    expect(manifest.share_target?.action).toBe('/share-target');
    expect(manifest.share_target?.method).toBe('POST');

    const getShare = await request.get(`${baseURL}/share-target`);
    expect(getShare.status()).toBe(404);
    const postShare = await request.post(`${baseURL}/share-target`, {
      multipart: {
        files: {
          name: 'test.jpg',
          mimeType: 'image/jpeg',
          buffer: Buffer.from([0xff, 0xd8, 0xff, 0xd9]),
        },
      },
    });
    expect(postShare.status()).toBe(405);

    const prerendered = [
      '/image',
      '/pdf',
      '/compress-image-to-20kb',
      '/compress-image-to-50kb',
      '/compress-image-to-100kb',
      '/compress-pdf-to-200kb',
      '/hi/image',
      '/hi/pdf',
      '/hi/compress-image-to-20kb',
      '/hi/compress-image-to-50kb',
      '/hi/compress-image-to-100kb',
      '/hi/compress-pdf-to-200kb',
    ];
    for (const route of prerendered) {
      const res = await request.get(`${baseURL}${route}`);
      expect(res.status(), route).toBe(200);
      expect(res.headers()['content-type'], route).toContain('text/html');
      for (const [k, v] of Object.entries(EXPECTED_HEADERS)) {
        expect(res.headers()[k], `${route} header ${k}`).toBe(v);
      }
      const html = await res.text();
      const expectedLang = route.startsWith('/hi/') ? 'hi' : 'en';
      expect(html, `${route} lang`).toMatch(new RegExp(`<html[^>]*lang="${expectedLang}"`, 'i'));
    }
  });

  test('PWA service worker activates, caches app shell, and serves /image offline on reload', async ({
    page,
    context,
    baseURL,
  }, testInfo) => {
    test.skip(testInfo.project.name !== 'desktop', 'Run SW offline check once on desktop');
    const origin = new URL(baseURL!).origin;
    const guards = await installGuards(page, origin);

    await page.goto('/image');
    await expect(page.getByRole('heading', { name: 'Get your file under the limit' })).toBeVisible();

    // Wait for SW registration and activation.
    const swRegistered = await page.evaluate(async () => {
      const reg = await navigator.serviceWorker.ready;
      return {
        active: Boolean(reg.active),
        controlledBeforeReload: Boolean(navigator.serviceWorker.controller),
      };
    });
    expect(swRegistered.active, 'SW active').toBe(true);

    // Without clientsClaim(), SW controls the page starting on the next navigation/reload.
    if (!swRegistered.controlledBeforeReload) {
      await page.reload({ waitUntil: 'domcontentloaded' });
    }

    const swState = await page.evaluate(async () => {
      await navigator.serviceWorker.ready;
      const cacheNames = await caches.keys();
      const precacheName = cacheNames.find((name) => name.includes('precache'));
      let precachedPaths: string[] = [];
      if (precacheName) {
        const cache = await caches.open(precacheName);
        const keys = await cache.keys();
        precachedPaths = keys.map((req) => new URL(req.url).pathname);
      }
      return {
        controlled: Boolean(navigator.serviceWorker.controller),
        cacheNames,
        precachedPaths,
      };
    });

    expect(swState.controlled, 'SW controlling page after reload').toBe(true);
    expect(swState.precachedPaths).toContain('/index.html');
    expect(swState.precachedPaths.some((p) => p.includes('gs.wasm'))).toBe(false);
    expect(swState.precachedPaths.some((p) => p.endsWith('.wasm'))).toBe(false);

    // Go offline and reload /image -> must still render cleanly from precache!
    await context.setOffline(true);
    try {
      await page.reload({ waitUntil: 'domcontentloaded' });
      await expect(page.getByRole('heading', { name: 'Get your file under the limit' })).toBeVisible();
      await expect(page.getByRole('button', { name: '100 KB', exact: true })).toBeVisible();
      await assertNoHorizontalOverflow(page, 'offline reload /image');
    } finally {
      await context.setOffline(false);
    }

    await assertCleanGuards(page, guards);
  });

  test('SEO landing routes preselect target, show unique heading/description/tips, and render route-aware InfoSections', async ({
    page,
    baseURL,
  }, testInfo) => {
    const origin = new URL(baseURL!).origin;
    const guards = await installGuards(page, origin);

    const seoCases = [
      {
        path: '/compress-image-to-20kb',
        heading: 'Compress image under 20 KB',
        titlePart: '20 KB',
        targetBtn: '20 KB',
        summaryRegex: /Active limit:.*20 KB/i,
        tipsRegex: /Clean signature tool/i,
        infoHeading: 'How image compression works',
        faqHeading: 'Image questions',
      },
      {
        path: '/compress-image-to-50kb',
        heading: 'Compress image under 50 KB',
        titlePart: '50 KB',
        targetBtn: '50 KB',
        summaryRegex: /Active limit:.*50 KB/i,
        tipsRegex: /never use black-and-white binarisation/i,
        infoHeading: 'How image compression works',
        faqHeading: 'Image questions',
      },
      {
        path: '/compress-image-to-100kb',
        heading: 'Compress image under 100 KB',
        titlePart: '100 KB',
        targetBtn: '100 KB',
        summaryRegex: /Active limit:.*100 KB/i,
        tipsRegex: /GPS location and EXIF camera tags/i,
        infoHeading: 'How image compression works',
        faqHeading: 'Image questions',
      },
      {
        path: '/compress-pdf-to-200kb',
        heading: 'Compress PDF under 200 KB',
        titlePart: '200 KB',
        targetBtn: '200 KB',
        summaryRegex: /Target:.*200 KB/i,
        tipsRegex: /floor above 200 KB/i,
        infoHeading: 'How PDF compression works',
        faqHeading: 'PDF questions',
      },
    ];

    const seenHeadings = new Set<string>();
    const seenDescriptions = new Set<string>();
    const descLog: Array<{ path: string; swControlled: boolean; desc: string | null }> = [];

    for (const c of seoCases) {
      await page.goto(c.path);
      await expect(page.getByRole('heading', { level: 1, name: c.heading })).toBeVisible();
      await expect(page).toHaveTitle(new RegExp(c.titlePart));
      const desc = await page.locator('meta[name="description"]').getAttribute('content');
      const swControlled = await page.evaluate(() => Boolean(navigator.serviceWorker.controller));
      descLog.push({ path: c.path, swControlled, desc });
      expect(desc, `${c.path} meta description`).toBeTruthy();
      seenHeadings.add(c.heading);
      seenDescriptions.add(desc!);

      await expect(page.getByRole('button', { name: c.targetBtn, exact: true })).toHaveAttribute(
        'aria-pressed',
        'true',
      );
      await expect(page.locator('body')).toContainText(c.summaryRegex);
      await expect(page.locator('body')).toContainText(c.tipsRegex);
      await expect(page.getByRole('heading', { name: c.infoHeading })).toBeVisible();
      await expect(page.getByRole('heading', { name: c.faqHeading })).toBeVisible();
      await assertNoHorizontalOverflow(page, c.path);

      if (c.path === '/compress-image-to-50kb' && testInfo.project.name === 'desktop') {
        await saveShot(page, 'stage3-seo-50kb-desktop.png');
      }
    }

    expect(seenHeadings.size).toBe(seoCases.length);
    console.log(`[${testInfo.project.name}] SEO descriptions:`, JSON.stringify(descLog, null, 2));
    expect(seenDescriptions.size, `unique meta descriptions: ${JSON.stringify(descLog)}`).toBe(
      seoCases.length,
    );

    // Confirm base /image and /pdf also show route-aware InfoSections.
    await page.goto('/image');
    await expect(page.getByRole('heading', { name: 'How image compression works' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Image questions' })).toBeVisible();

    await page.goto('/pdf');
    await expect(page.getByRole('heading', { name: 'How PDF compression works' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'PDF questions' })).toBeVisible();

    await assertCleanGuards(page, guards);
  });

  test('Hindi switcher updates URL and <html lang="hi">, persists loaded file, zero overflow and >=48px targets', async ({
    page,
    baseURL,
  }, testInfo) => {
    test.setTimeout(90_000);
    const origin = new URL(baseURL!).origin;
    const guards = await installGuards(page, origin);

    await page.goto('/image');
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');

    // Load a file before switching language to verify it persists across /image -> /hi/image.
    await page.getByRole('button', { name: '100 KB', exact: true }).click();
    await page
      .getByLabel('Choose image files or a PDF to check')
      .setInputFiles(fixturePath('batch-01.jpg'));
    const card = page.locator('li.batch-card').first();
    await expect(card.getByRole('button', { name: 'Download', exact: true })).toBeVisible({
      timeout: 30_000,
    });

    // Click Hindi switcher link.
    await page.locator('.lang-switch a', { hasText: 'हिन्दी' }).click();
    await expect(page).toHaveURL(/\/hi\/image$/);
    await expect(page.locator('html')).toHaveAttribute('lang', 'hi');
    await expect(page.getByRole('heading', { level: 1, name: 'अपनी फ़ाइल को लिमिट के अंदर लाएं' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'इमेज कंप्रेशन कैसे काम करता है' })).toBeVisible();
    // File card should still be mounted in the queue.
    await expect(page.locator('li.batch-card').first()).toBeVisible();

    const isMobile = testInfo.project.use.isMobile === true;
    await assertNoHorizontalOverflow(page, '/hi/image (with file)');
    await assertTouchTargets(page, isMobile, '/hi/image (with file)');

    if (testInfo.project.name === 'mobile') {
      await page.goto('/hi/image');
      await expect(page.getByRole('heading', { level: 1, name: 'अपनी फ़ाइल को लिमिट के अंदर लाएं' })).toBeVisible();
      await assertNoHorizontalOverflow(page, '/hi/image mobile');
      await assertTouchTargets(page, isMobile, '/hi/image mobile');
      await saveShot(page, 'stage3-hi-image-mobile.png');

      await page.goto('/hi/compress-pdf-to-200kb');
      await expect(page.locator('html')).toHaveAttribute('lang', 'hi');
      await expect(page.getByRole('heading', { level: 1, name: 'PDF को 200 KB से कम करें' })).toBeVisible();
      await expect(page.getByRole('heading', { name: 'PDF कंप्रेशन कैसे काम करता है' })).toBeVisible();
      await assertNoHorizontalOverflow(page, '/hi/compress-pdf-to-200kb mobile');
      await assertTouchTargets(page, isMobile, '/hi/compress-pdf-to-200kb mobile');
      await saveShot(page, 'stage3-hi-pdf-200kb-mobile.png');
    } else {
      await page.goto('/hi/compress-pdf-to-200kb');
      await expect(page.locator('html')).toHaveAttribute('lang', 'hi');
      await expect(page.getByRole('heading', { level: 1, name: 'PDF को 200 KB से कम करें' })).toBeVisible();
      await assertNoHorizontalOverflow(page, '/hi/compress-pdf-to-200kb desktop');
      await assertTouchTargets(page, isMobile, '/hi/compress-pdf-to-200kb desktop');
    }

    // Switch back to EN via switcher.
    await page.locator('.lang-switch a', { hasText: 'EN' }).click();
    await expect(page).toHaveURL(/\/compress-pdf-to-200kb$/);
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');

    await assertCleanGuards(page, guards);
  });

  test('in-app browser banner shows on WhatsApp and Instagram UAs, dismisses cleanly, hidden on normal Chrome', async ({
    browser,
    baseURL,
  }, testInfo) => {
    const origin = new URL(baseURL!).origin;
    const isMobile = testInfo.project.name === 'mobile';
    const viewport = isMobile ? { width: 360, height: 780 } : { width: 1280, height: 800 };

    // 1. WhatsApp UA
    const waContext = await browser.newContext({
      baseURL,
      viewport,
      isMobile,
      hasTouch: isMobile,
      userAgent:
        'Mozilla/5.0 (Linux; Android 13; SM-A525F) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/120.0.0.0 Mobile Safari/537.36 WhatsApp/2.24.2.74 A',
    });
    const waPage = await waContext.newPage();
    const waGuards = await installGuards(waPage, origin);
    await waPage.goto('/image');
    const waBanner = waPage.locator('.inapp-banner[data-inapp-browser="whatsapp"]');
    await expect(waBanner).toBeVisible();
    await expect(waBanner).toContainText('Open in Chrome or Safari');
    await assertNoHorizontalOverflow(waPage, 'WhatsApp UA');
    await assertTouchTargets(waPage, isMobile, 'WhatsApp UA');
    if (isMobile) {
      await saveShot(waPage, 'stage3-whatsapp-banner-mobile.png');
    }
    // Dismiss persists in sessionStorage across reload.
    await waBanner.getByRole('button', { name: 'Dismiss' }).click();
    await expect(waBanner).not.toBeVisible();
    await waPage.reload();
    await expect(waPage.locator('.inapp-banner')).toHaveCount(0);
    await assertCleanGuards(waPage, waGuards);
    await waContext.close();

    // 2. Instagram UA
    const igContext = await browser.newContext({
      baseURL,
      viewport,
      isMobile,
      hasTouch: isMobile,
      userAgent:
        'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/120.0.0.0 Mobile Safari/537.36 Instagram 312.0.0.34.111',
    });
    const igPage = await igContext.newPage();
    const igGuards = await installGuards(igPage, origin);
    await igPage.goto('/image');
    const igBanner = igPage.locator('.inapp-banner[data-inapp-browser="instagram"]');
    await expect(igBanner).toBeVisible();
    await expect(igBanner).toContainText('Open in Chrome or Safari');
    await assertCleanGuards(igPage, igGuards);
    await igContext.close();

    // 3. Normal Chrome UA
    const chContext = await browser.newContext({
      baseURL,
      viewport,
      isMobile,
      hasTouch: isMobile,
      userAgent:
        'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36',
    });
    const chPage = await chContext.newPage();
    const chGuards = await installGuards(chPage, origin);
    await chPage.goto('/image');
    await expect(chPage.locator('.inapp-banner')).toHaveCount(0);
    await assertCleanGuards(chPage, chGuards);
    await chContext.close();
  });

  test('Android share target POST /share-target redirects 303 to /image?shared=1, loads file, strips query, deletes IDB entry', async ({
    page,
    baseURL,
  }, testInfo) => {
    test.skip(testInfo.project.name !== 'desktop', 'Run SW share-target flow once on desktop');
    test.setTimeout(60_000);
    const origin = new URL(baseURL!).origin;
    const guards = await installGuards(page, origin, true);

    await page.goto('/image');
    // Ensure SW is active, then reload once so SW controls this page (clientsClaim is not enabled).
    await page.evaluate(async () => {
      await navigator.serviceWorker.ready;
    });
    if (!(await page.evaluate(() => Boolean(navigator.serviceWorker.controller)))) {
      await page.reload({ waitUntil: 'domcontentloaded' });
    }
    const controlled = await page.evaluate(async () => {
      await navigator.serviceWorker.ready;
      return Boolean(navigator.serviceWorker.controller);
    });
    expect(controlled, 'SW controlling page before /share-target POST').toBe(true);

    const jpegBytes = fs.readFileSync(fixturePath('batch-01.jpg'));
    const jpegBase64 = jpegBytes.toString('base64');

    const postResult = await page.evaluate(async (b64) => {
      const bin = atob(b64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) {
        bytes[i] = bin.charCodeAt(i);
      }
      const file = new File([bytes], 'shared-photo.jpg', { type: 'image/jpeg' });
      const fd = new FormData();
      fd.append('files', file);

      const res = await fetch('/share-target', {
        method: 'POST',
        body: fd,
        redirect: 'manual',
      });
      return { type: res.type, status: res.status };
    }, jpegBase64);

    // SW returns 303 redirect -> browser fetch with redirect:'manual' exposes opaqueredirect (status 0).
    // If SW did NOT intercept, serve-dist.mjs would return status 405.
    expect(postResult.type).toBe('opaqueredirect');

    const beforeConsume = await readShareTargetLatest(page);
    expect(beforeConsume).toEqual({ exists: true, kind: 'image', count: 1 });

    // Also confirm actual navigation via form submit triggers 303 -> /image?shared=1 and consumes/deletes IDB entry.
    await page.evaluate(async (b64) => {
      const bin = atob(b64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) {
        bytes[i] = bin.charCodeAt(i);
      }
      const file = new File([bytes], 'shared-photo.jpg', { type: 'image/jpeg' });
      const dt = new DataTransfer();
      dt.items.add(file);

      const form = document.createElement('form');
      form.method = 'POST';
      form.action = '/share-target';
      form.enctype = 'multipart/form-data';
      const input = document.createElement('input');
      input.type = 'file';
      input.name = 'files';
      input.files = dt.files;
      form.appendChild(input);
      document.body.appendChild(form);
      form.submit();
    }, jpegBase64);

    await page.waitForURL(/\/image(\?.*)?$/);
    // ?shared=1 must be stripped after consumption.
    await expect.poll(() => new URL(page.url()).search).toBe('');
    await expect(page.locator('li.batch-card').first()).toBeVisible({ timeout: 30_000 });
    await expect(page.locator('body')).toContainText(/shared-photo/i);
    await expect(
      page.locator('li.batch-card').first().getByRole('button', { name: 'Download', exact: true }),
    ).toBeVisible({ timeout: 30_000 });

    const afterConsume = await readShareTargetLatest(page);
    expect(afterConsume, 'IDB compressit-share-target latest entry must be deleted after consumption').toEqual({
      exists: false,
    });

    await assertCleanGuards(page, guards);
  });
});
