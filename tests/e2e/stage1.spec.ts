import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const FIXTURES_DIR = path.join(REPO_ROOT, 'tests', 'fixtures', 'generated');
const HEADERS_PATH = path.join(REPO_ROOT, 'public', '_headers');
const SCREENSHOT_DIR = process.env.E2E_SCREENSHOT_DIR || '';

async function maybeScreenshot(page: Page, filename: string) {
  if (!SCREENSHOT_DIR) return;
  fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
  await page.screenshot({ path: path.join(SCREENSHOT_DIR, filename), fullPage: true });
}

function fixturePath(name: string): string {
  return path.join(FIXTURES_DIR, name);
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
  cspViolations: string[];
  pageErrors: string[];
  consoleErrors: string[];
}

async function installGuards(page: Page, baseOrigin: string): Promise<GuardState> {
  const state: GuardState = {
    externalRequests: [],
    cspViolations: [],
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
  const domViolations = await page.evaluate(() => {
    return (window as unknown as { __cspViolations?: string[] }).__cspViolations ?? [];
  });
  expect(domViolations, 'CSP violations').toEqual([]);
  expect(state.externalRequests, 'third-party network requests').toEqual([]);
  expect(state.pageErrors, 'uncaught page errors').toEqual([]);
  const unexpectedConsoleErrors = state.consoleErrors.filter(
    (msg) => !allowConsolePatterns.some((re) => re.test(msg)),
  );
  expect(unexpectedConsoleErrors, 'console errors').toEqual([]);
}

async function assertNoRawSsimInBody(page: Page) {
  const text = await page.evaluate(() => document.body.innerText);
  expect(text).not.toMatch(/ssimulacra|ssim2/i);
}

test.describe('Stage 1 E2E', () => {
  test('serves _headers security headers, correct MIME types, SPA routes, 404, and refuses traversal', async ({
    request,
    baseURL,
  }) => {
    const routes = ['/', '/image', '/pdf'];
    for (const route of routes) {
      const res = await request.get(`${baseURL}${route}`);
      expect(res.status(), route).toBe(200);
      expect(res.headers()['content-type'], route).toContain('text/html');
      for (const [k, v] of Object.entries(EXPECTED_HEADERS)) {
        expect(res.headers()[k], `${route} header ${k}`).toBe(v);
      }
    }

    for (const wasmPath of ['/wasm/quantette.wasm', '/wasm/ssimulacra2.wasm']) {
      const res = await request.get(`${baseURL}${wasmPath}`);
      expect(res.status(), wasmPath).toBe(200);
      expect(res.headers()['content-type'], wasmPath).toBe('application/wasm');
      for (const [k, v] of Object.entries(EXPECTED_HEADERS)) {
        expect(res.headers()[k], `${wasmPath} header ${k}`).toBe(v);
      }
    }

    const missing = await request.get(`${baseURL}/wasm/does-not-exist.wasm`);
    expect(missing.status()).toBe(404);
    for (const [k, v] of Object.entries(EXPECTED_HEADERS)) {
      expect(missing.headers()[k], `404 header ${k}`).toBe(v);
    }

    // Use raw node:http so the client does not normalize /%2e%2e/ or /../ before sending.
    const urlObj = new URL(baseURL!);
    for (const rawPath of ['/%2e%2e/package.json', '/../package.json']) {
      const rawRes = await new Promise<{ status: number; headers: http.IncomingHttpHeaders }>(
        (resolve, reject) => {
          const req = http.request(
            {
              hostname: urlObj.hostname,
              port: Number(urlObj.port),
              path: rawPath,
              method: 'GET',
            },
            (res) => {
              res.resume();
              resolve({ status: res.statusCode ?? 0, headers: res.headers });
            },
          );
          req.on('error', reject);
          req.end();
        },
      );
      expect([400, 403], rawPath).toContain(rawRes.status);
      for (const [k, v] of Object.entries(EXPECTED_HEADERS)) {
        expect(rawRes.headers[k], `${rawPath} header ${k}`).toBe(v);
      }
    }
  });

  test('compresses photo-12mp.jpg under 100 KB, opens keyboard compare viewer & crop modal, zero CSP/network leaks', async ({
    page,
    baseURL,
  }, testInfo) => {
    test.setTimeout(90_000);
    const origin = new URL(baseURL!).origin;
    const guards = await installGuards(page, origin);

    await page.goto('/image');
    await expect(page.getByRole('heading', { name: 'Get your file under the limit' })).toBeVisible();
    await assertNoRawSsimInBody(page);

    // Select 100 KB quick target before uploading.
    await page.getByRole('button', { name: '100 KB', exact: true }).click();
    await expect(page.getByText(/Active limit:/)).toBeVisible();

    const fileInput = page.getByLabel('Choose image files or a PDF to check');
    await fileInput.setInputFiles(fixturePath('photo-12mp.jpg'));

    const card = page.locator('li.batch-card').first();
    await expect(card.getByRole('button', { name: 'Download', exact: true })).toBeVisible({
      timeout: 45_000,
    });
    await expect(card).toContainText(/Fits under/i);
    await assertNoRawSsimInBody(page);
    await maybeScreenshot(page, `image-compressed-${testInfo.project.name}.png`);

    // Verify downloaded file bytes <= 100_000 and valid JPEG magic bytes.
    const downloadPromise = page.waitForEvent('download');
    await card.getByRole('button', { name: 'Download', exact: true }).click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toMatch(/\.jpg$/i);
    const dlPath = await download.path();
    expect(dlPath).not.toBeNull();
    const dlBytes = fs.readFileSync(dlPath!);
    expect(dlBytes.byteLength).toBeGreaterThan(0);
    expect(dlBytes.byteLength).toBeLessThanOrEqual(100_000);
    expect(dlBytes[0]).toBe(0xff);
    expect(dlBytes[1]).toBe(0xd8);
    expect(dlBytes[2]).toBe(0xff);

    // Compare viewer: slider keyboard + zoom toggles + Escape close.
    await card.getByRole('button', { name: 'Compare', exact: true }).click();
    const compareDialog = page.getByRole('dialog', { name: 'Compare before and after' });
    await expect(compareDialog).toBeVisible();
    const slider = compareDialog.getByLabel('Comparison divider position');
    await slider.focus();
    const beforeVal = await slider.inputValue();
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    const afterVal = await slider.inputValue();
    expect(Number(afterVal)).toBeGreaterThan(Number(beforeVal));
    await expect(slider).toHaveAttribute('aria-valuetext', new RegExp(`${afterVal}%`));

    await compareDialog.getByRole('button', { name: '2x', exact: true }).click();
    await expect(compareDialog.getByRole('button', { name: '2x', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await compareDialog.getByRole('button', { name: '4x', exact: true }).click();
    await expect(compareDialog.getByRole('button', { name: '4x', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    if (testInfo.project.name === 'desktop') {
      await maybeScreenshot(page, 'compare-modal-desktop.png');
    }
    await page.keyboard.press('Escape');
    await expect(compareDialog).not.toBeVisible();

    // Crop modal: keyboard arrow nudge updates X coordinate cleanly.
    await card.getByRole('button', { name: 'Crop photo', exact: true }).click();
    const cropDialog = page.getByRole('dialog', { name: 'Crop photograph' });
    await expect(cropDialog).toBeVisible();
    const xInput = cropDialog.getByLabel('Left (X)');
    const xBefore = Number(await xInput.inputValue());
    const moveHandle = cropDialog.getByRole('button', { name: /Move crop frame/i });
    await moveHandle.focus();
    await page.keyboard.press('Shift+ArrowRight');
    const xAfter = Number(await xInput.inputValue());
    expect(xAfter).toBeGreaterThanOrEqual(xBefore);
    page.once('dialog', (d) => d.accept());
    await cropDialog.getByRole('button', { name: 'Cancel', exact: true }).first().click();

    await assertCleanGuards(page, guards);
  });

  test('paste-the-requirement requires explicit user confirm before applying rule', async ({
    page,
    baseURL,
  }) => {
    const origin = new URL(baseURL!).origin;
    const guards = await installGuards(page, origin);

    await page.goto('/image');
    const textarea = page.getByLabel('Paste limit text from your form notification');
    await textarea.fill('20 KB to 50 KB, 200 x 230 px, JPG, 200 DPI');
    await page.getByRole('button', { name: 'Read requirement', exact: true }).click();

    const confirmRegion = page.getByRole('region', { name: 'Confirm parsed rule' });
    await expect(confirmRegion).toBeVisible();
    await expect(page.getByText(/Active limit:/)).toHaveCount(0);

    await confirmRegion.getByRole('button', { name: 'Apply this rule', exact: true }).click();
    const activeSummary = page.getByText(/Active limit:/);
    await expect(activeSummary).toBeVisible();
    await expect(activeSummary).toContainText('200×230 px');

    await assertCleanGuards(page, guards);
  });

  test('check-only mode flags mismatch, locked PDF, risky Devanagari name; Fix repairs image only', async ({
    page,
    baseURL,
  }, testInfo) => {
    const origin = new URL(baseURL!).origin;
    const guards = await installGuards(page, origin);

    await page.goto('/image');
    await page.getByRole('button', { name: 'Check only', exact: true }).click();

    const fileInput = page.getByLabel('Choose image files or a PDF to check');
    await fileInput.setInputFiles([
      fixturePath('png-renamed-as.jpg'),
      fixturePath('pdf-locked.pdf'),
      fixturePath('आवेदन_फ़ोटो_बहुत_लंबा_नाम_2026.jpg'),
    ]);

    const pngPanel = page.getByRole('region', { name: 'Check my file: png-renamed-as.jpg' });
    await expect(pngPanel).toBeVisible();
    await expect(pngPanel).toContainText(/do not match its extension/i);
    await expect(pngPanel.getByRole('button', { name: 'Fix', exact: true })).toBeVisible();

    const pdfPanel = page.getByRole('region', { name: 'Check my file: pdf-locked.pdf' });
    await expect(pdfPanel).toBeVisible();
    await expect(pdfPanel).toContainText(/Encrypted or password-protected/i);
    await expect(pdfPanel.getByRole('button', { name: 'Fix', exact: true })).toHaveCount(0);

    const devPanel = page.getByRole('region', {
      name: 'Check my file: आवेदन_फ़ोटो_बहुत_लंबा_नाम_2026.jpg',
    });
    await expect(devPanel).toBeVisible();
    await expect(devPanel).toContainText(/Risky name/i);
    if (testInfo.project.name === 'mobile') {
      await maybeScreenshot(page, 'check-only-mobile.png');
    }

    // Click Fix on png-renamed-as.jpg -> switches to Compress and processes cleanly.
    await pngPanel.getByRole('button', { name: 'Fix', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Compress', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(page.locator('li.batch-card', { hasText: 'png-renamed-as' }).getByRole('button', { name: 'Download', exact: true })).toBeVisible({
      timeout: 25_000,
    });

    await assertCleanGuards(page, guards);
  });

  test('IBPS thumb preset hard-blocks signature cleanup / binarisation', async ({
    page,
    baseURL,
  }) => {
    const origin = new URL(baseURL!).origin;
    const guards = await installGuards(page, origin);

    await page.goto('/image');
    await page.getByRole('combobox', { name: 'Form preset' }).selectOption('ibps-po-thumb');
    await page
      .getByLabel('Choose image files or a PDF to check')
      .setInputFiles(fixturePath('thumb-impression.jpg'));

    const card = page.locator('li.batch-card').first();
    await expect(card.getByRole('button', { name: 'Download', exact: true })).toBeVisible({
      timeout: 30_000,
    });
    await expect(card.getByRole('button', { name: 'Clean signature', exact: true })).toHaveCount(0);
    await expect(card).toContainText(/Binarisation off/i);

    await assertCleanGuards(page, guards);
  });

  test('injects 1-bit canvas noise inside Web Worker and verifies Wasm fallback banner + completion', async ({
    page,
    baseURL,
  }) => {
    const origin = new URL(baseURL!).origin;
    const guards = await installGuards(page, origin);

    await page.addInitScript(() => {
      const NativeWorker = window.Worker;
      const patchSnippet = `
        if (typeof OffscreenCanvasRenderingContext2D !== 'undefined') {
          const origGet = OffscreenCanvasRenderingContext2D.prototype.getImageData;
          OffscreenCanvasRenderingContext2D.prototype.getImageData = function (...args) {
            const img = origGet.apply(this, args);
            if (img && img.data && img.data.length > 0) img.data[0] = img.data[0] ^ 1;
            return img;
          };
        }
      `;
      window.Worker = class NoisyWorker extends NativeWorker {
        constructor(scriptURL: string | URL, options?: WorkerOptions) {
          const absUrl = new URL(String(scriptURL), window.location.href).href;
          if (options?.type === 'module' && absUrl.startsWith(window.location.origin)) {
            const wrapped = `${patchSnippet}\nimport ${JSON.stringify(absUrl)};\n`;
            const blobUrl = URL.createObjectURL(
              new Blob([wrapped], { type: 'text/javascript' }),
            );
            super(blobUrl, options);
          } else {
            super(scriptURL, options);
          }
        }
      } as typeof Worker;
    });

    await page.goto('/image');
    await expect(
      page.getByText(/appears to add noise to canvas pixel reads/i),
    ).toBeVisible({ timeout: 15_000 });

    await page.getByRole('button', { name: '20 KB', exact: true }).click();
    await page
      .getByLabel('Choose image files or a PDF to check')
      .setInputFiles(fixturePath('photo-gps-meta.jpg'));

    const card = page.locator('li.batch-card').first();
    await expect(card.getByRole('button', { name: 'Download', exact: true })).toBeVisible({
      timeout: 30_000,
    });
    await expect(card).toContainText(/Wasm privacy fallback/i);

    await assertCleanGuards(page, guards);
  });

  test('batch15 partial resilience: 14 ready, 1 failed, store-mode ZIP downloads 14 files', async ({
    page,
    baseURL,
  }) => {
    test.setTimeout(90_000);
    const origin = new URL(baseURL!).origin;
    const guards = await installGuards(page, origin);

    const files = [
      ...Array.from({ length: 14 }, (_, i) =>
        fixturePath(`batch-${String(i + 1).padStart(2, '0')}.jpg`),
      ),
      fixturePath('corrupt-random.jpg'),
    ];

    await page.goto('/image');
    await page.getByRole('button', { name: '100 KB', exact: true }).click();
    await page.getByLabel('Choose image files or a PDF to check').setInputFiles(files);

    await expect(page.getByText('14 of 15 ready')).toBeVisible({ timeout: 60_000 });
    await expect(page.getByText('1 failed')).toBeVisible();

    const dlPromise = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Download all (ZIP)', exact: true }).click();
    const dl = await dlPromise;
    expect(dl.suggestedFilename()).toMatch(/\.zip$/i);
    const zipPath = await dl.path();
    const zipBuf = fs.readFileSync(zipPath!);
    // Verify ZIP magic (PK\x03\x04) and count local file headers with store method (0).
    expect(zipBuf[0]).toBe(0x50);
    expect(zipBuf[1]).toBe(0x4b);
    expect(zipBuf[2]).toBe(0x03);
    expect(zipBuf[3]).toBe(0x04);
    let localEntries = 0;
    for (let i = 0; i + 10 < zipBuf.length; i++) {
      if (
        zipBuf[i] === 0x50 &&
        zipBuf[i + 1] === 0x4b &&
        zipBuf[i + 2] === 0x03 &&
        zipBuf[i + 3] === 0x04
      ) {
        const method = zipBuf.readUInt16LE(i + 8);
        expect(method).toBe(0); // STORE mode (zero re-compression)
        localEntries++;
      }
    }
    expect(localEntries).toBe(14);

    await assertCleanGuards(page, guards);
  });

  test('layout overflow, dark mode, touch targets, and /pdf Stage 2 route', async ({
    page,
    baseURL,
  }, testInfo) => {
    const origin = new URL(baseURL!).origin;
    const guards = await installGuards(page, origin);

    await page.goto('/image');
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    expect(overflow, 'horizontal overflow').toBeLessThanOrEqual(1);

    // Measure interactive target heights on primary controls (42px fine-pointer desktop, 48px mobile/touch).
    const isDesktopFine =
      !testInfo.project.use.isMobile && (page.viewportSize()?.width ?? 0) >= 1024;
    const minTargetPx = isDesktopFine ? 42 : 48;
    const minTargetThreshold = minTargetPx - 0.5;
    const smallTargets = await page.evaluate((threshold) => {
      const els = Array.from(
        document.querySelectorAll<HTMLElement>(
          'button:not([disabled]), a.nav-tab, a.btn, select.select-input',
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
    expect(smallTargets, `controls shorter than ${minTargetPx}px`).toEqual([]);

    // Cycle theme: system -> light -> dark.
    const themeBtn = page.locator('button.theme-toggle');
    await themeBtn.click();
    await expect(page.locator('meta[name="color-scheme"]')).toHaveAttribute('content', 'light');
    await themeBtn.click();
    await expect(page.locator('meta[name="color-scheme"]')).toHaveAttribute('content', 'dark');
    if (testInfo.project.name === 'desktop') {
      await maybeScreenshot(page, 'image-dark-desktop.png');
    }

    // Navigate to /pdf route.
    await page.getByRole('link', { name: 'PDF', exact: true }).click();
    await expect(page).toHaveURL(/\/pdf$/);
    await expect(page.getByRole('heading', { name: /Compress your PDF under the limit/i })).toBeVisible();
    if (testInfo.project.name === 'mobile') {
      await maybeScreenshot(page, 'pdf-route-mobile.png');
    }
    await page.getByRole('link', { name: 'Image', exact: true }).click();
    await expect(page).toHaveURL(/\/image$/);

    await assertCleanGuards(page, guards);
  });
});
