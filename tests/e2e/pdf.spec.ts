import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PDF_FIXTURES_DIR = path.join(REPO_ROOT, 'tests', 'fixtures', 'pdf', 'generated');
const HEADERS_PATH = path.join(REPO_ROOT, 'public', '_headers');
const SCREENSHOT_DIR =
  process.env.PDF_E2E_SCREENSHOT_DIR ||
  '/home/amritm/.gemini/antigravity/brain/600146ac-3072-45b9-b33e-15fa3ea120d7';

function pdfFixture(name: string): string {
  return path.join(PDF_FIXTURES_DIR, name);
}

async function saveShot(page: Page, filename: string) {
  if (!SCREENSHOT_DIR) return;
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

interface PdfGuardState {
  externalRequests: string[];
  mutatingRequests: string[];
  gsWasmRequests: string[];
  gsJsRequests: string[];
  cspViolations: string[];
  pageErrors: string[];
  consoleErrors: string[];
}

async function installGuards(page: Page, baseOrigin: string): Promise<PdfGuardState> {
  const state: PdfGuardState = {
    externalRequests: [],
    mutatingRequests: [],
    gsWasmRequests: [],
    gsJsRequests: [],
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

    const seenTexts: string[] = [];
    (window as unknown as { __seenUiTexts: string[] }).__seenUiTexts = seenTexts;
    const capture = () => {
      const txt = document.body?.innerText || '';
      if (txt.includes('Getting the PDF engine (one time)') && !seenTexts.includes('gs-download')) {
        seenTexts.push('gs-download');
      }
      if (txt.includes('Loaded from device cache') && !seenTexts.includes('gs-cache')) {
        seenTexts.push('gs-cache');
      }
    };
    const obs = new MutationObserver(capture);
    document.addEventListener('DOMContentLoaded', () => {
      capture();
      obs.observe(document.documentElement, { childList: true, subtree: true, characterData: true });
    });

    const NativeWorker = window.Worker;
    let terminated = 0;
    (window as unknown as { __workerTerminateCount: () => number }).__workerTerminateCount = () =>
      terminated;
    const origTerminate = NativeWorker.prototype.terminate;
    NativeWorker.prototype.terminate = function patchedTerminate() {
      terminated += 1;
      return origTerminate.call(this);
    };
  });

  page.on('request', (req) => {
    const url = req.url();
    const method = req.method().toUpperCase();
    if (method === 'POST' || method === 'PUT' || method === 'PATCH' || req.postDataBuffer()) {
      state.mutatingRequests.push(`${method} ${url} (${req.postDataBuffer()?.byteLength ?? 0}B)`);
    }
    if (url.includes('/wasm/gs/gs.wasm')) {
      state.gsWasmRequests.push(url);
    }
    if (url.includes('/wasm/gs/gs.js')) {
      state.gsJsRequests.push(url);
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

async function assertCleanGuards(page: Page, state: PdfGuardState) {
  const domViolations = await page.evaluate(
    () => (window as unknown as { __cspViolations?: string[] }).__cspViolations ?? [],
  );
  expect(domViolations, 'CSP violations').toEqual([]);
  expect(state.externalRequests, 'third-party network requests').toEqual([]);
  expect(state.mutatingRequests, 'POST/PUT/PATCH requests or request bodies').toEqual([]);
  expect(state.pageErrors, 'uncaught page errors').toEqual([]);
  expect(state.consoleErrors, 'console errors').toEqual([]);
}

async function assertNoRawSsimInBody(page: Page) {
  const text = await page.evaluate(() => document.body.innerText);
  expect(text).not.toMatch(/ssimulacra|ssim2/i);
}

async function assertNoHorizontalOverflow(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect(overflow, 'horizontal overflow px').toBeLessThanOrEqual(1);
}

async function assertTouchTargets(page: Page, isMobile: boolean) {
  const isDesktopFine = !isMobile && (page.viewportSize()?.width ?? 0) >= 1024;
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
  expect(smallTargets, `visible interactive controls shorter than ${minTargetPx}px`).toEqual([]);
}

async function uploadPdfAndWaitForAnalysis(page: Page, filename: string) {
  await page.getByLabel('Choose a PDF file to analyse and compress').setInputFiles(pdfFixture(filename));
  const analysisPanel = page.locator('section[aria-labelledby="pdf-analysis-heading"]');
  await expect(analysisPanel).toBeVisible({ timeout: 30_000 });
  return analysisPanel;
}

test.describe('Stage 2 PDF E2E', () => {
  test('serves exact _headers CSP on /pdf and WASM MIME types for /wasm/gs/', async ({
    request,
    baseURL,
  }) => {
    const pdfRes = await request.get(`${baseURL}/pdf`);
    expect(pdfRes.status()).toBe(200);
    expect(pdfRes.headers()['content-type']).toContain('text/html');
    for (const [k, v] of Object.entries(EXPECTED_HEADERS)) {
      expect(pdfRes.headers()[k], `/pdf header ${k}`).toBe(v);
    }

    const wasmRes = await request.get(`${baseURL}/wasm/gs/gs.wasm`);
    expect(wasmRes.status()).toBe(200);
    expect(wasmRes.headers()['content-type']).toBe('application/wasm');
    for (const [k, v] of Object.entries(EXPECTED_HEADERS)) {
      expect(wasmRes.headers()[k], `gs.wasm header ${k}`).toBe(v);
    }

    const jsRes = await request.get(`${baseURL}/wasm/gs/gs.js`);
    expect(jsRes.status()).toBe(200);
    expect(jsRes.headers()['content-type']).toContain('javascript');
    for (const [k, v] of Object.entries(EXPECTED_HEADERS)) {
      expect(jsRes.headers()[k], `gs.js header ${k}`).toBe(v);
    }
  });

  test('compresses photo-heavy.pdf under 500 KB via surgical images with zero GS download, compare modal, valid download, dark mode, and layout checks', async ({
    page,
    baseURL,
  }, testInfo) => {
    test.setTimeout(90_000);
    const origin = new URL(baseURL!).origin;
    const guards = await installGuards(page, origin);

    const isMobile = testInfo.project.use.isMobile === true;
    await page.goto('/pdf');
    await expect(page.getByLabel('Choose a PDF file to analyse and compress')).toBeAttached();
    await assertNoHorizontalOverflow(page);
    await assertTouchTargets(page, isMobile);
    await assertNoRawSsimInBody(page);

    // Explicitly select 500 KB target.
    await page.getByRole('button', { name: '500 KB', exact: true }).click();
    await expect(page.getByRole('button', { name: '500 KB', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    const analysisPanel = await uploadPdfAndWaitForAnalysis(page, 'photo-heavy.pdf');
    await expect(analysisPanel).toContainText(/Size breakdown/i);
    await expect(analysisPanel).toContainText(/Images \(compressible\)/i);
    await expect(analysisPanel).toContainText(/4 pages/i);
    expect(guards.gsWasmRequests, 'no GS download during analyze').toEqual([]);

    await page.getByRole('button', { name: 'Compress PDF', exact: true }).click();
    const compressStart = Date.now();

    const resultPanel = page.locator('section[aria-labelledby="pdf-result-heading"]');
    await expect(resultPanel).toBeVisible({ timeout: 60_000 });
    console.log(`[${testInfo.project.name}] photo-heavy.pdf compress elapsed: ${Date.now() - compressStart} ms`);
    await expect(resultPanel).toContainText(/Fits under/i);
    await expect(resultPanel).toContainText(/Image-only compression/i);
    expect(guards.gsWasmRequests, 'zero unnecessary /wasm/gs/gs.wasm requests').toEqual([]);
    await assertNoRawSsimInBody(page);
    await assertNoHorizontalOverflow(page);
    await assertTouchTargets(page, isMobile);

    if (testInfo.project.name === 'desktop') {
      await saveShot(page, 'pdf-desktop-result.png');
    } else {
      await saveShot(page, 'pdf-mobile-result.png');
    }

    // Download produces valid %PDF- bytes <= 500_000.
    const downloadPromise = page.waitForEvent('download');
    await resultPanel.getByRole('button', { name: 'Download PDF', exact: true }).click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toMatch(/\.pdf$/i);
    const dlPath = await download.path();
    expect(dlPath).not.toBeNull();
    const dlBytes = fs.readFileSync(dlPath!);
    expect(dlBytes.subarray(0, 5).toString('ascii')).toBe('%PDF-');
    expect(dlBytes.byteLength).toBeGreaterThan(0);
    expect(dlBytes.byteLength).toBeLessThanOrEqual(500_000);

    // Compare modal renders before/after page via render-pair worker.
    await resultPanel.getByRole('button', { name: 'Compare pages', exact: true }).click();
    const compareDialog = page.getByRole('dialog', { name: /Compare page/i });
    await expect(compareDialog).toBeVisible({ timeout: 30_000 });
    const imgs = compareDialog.locator('img');
    await expect(imgs).toHaveCount(2);
    await expect
      .poll(async () => {
        return compareDialog.evaluate((dialog) => {
          const list = Array.from(dialog.querySelectorAll('img'));
          return list.length === 2 && list.every((img) => img.complete && img.naturalWidth > 0);
        });
      })
      .toBe(true);

    const slider = compareDialog.getByLabel('Comparison divider position');
    await slider.focus();
    const beforeVal = Number(await slider.inputValue());
    await page.keyboard.press('ArrowRight');
    const afterVal = Number(await slider.inputValue());
    expect(afterVal).toBeGreaterThan(beforeVal);

    if (testInfo.project.name === 'desktop') {
      await saveShot(page, 'pdf-desktop-compare-modal.png');
    }
    await page.keyboard.press('Escape');
    await expect(compareDialog).not.toBeVisible();

    // Dark mode check + desktop dark screenshot.
    const themeBtn = page.locator('button.theme-toggle');
    await themeBtn.click();
    await expect(page.locator('meta[name="color-scheme"]')).toHaveAttribute('content', 'light');
    await themeBtn.click();
    await expect(page.locator('meta[name="color-scheme"]')).toHaveAttribute('content', 'dark');
    await assertNoHorizontalOverflow(page);
    if (testInfo.project.name === 'desktop') {
      await saveShot(page, 'pdf-desktop-dark.png');
    }

    await assertCleanGuards(page, guards);
  });

  test('Ghostscript lazy-loads once, caches in compressit-gs-v1, and reuses cache on a 2nd run after reload', async ({
    page,
    baseURL,
  }, testInfo) => {
    test.skip(testInfo.project.name !== 'desktop', 'Run GS 15.5 MB download/cache check once on desktop');
    test.setTimeout(120_000);
    const origin = new URL(baseURL!).origin;
    const guards = await installGuards(page, origin);

    await page.goto('/pdf');
    await page.evaluate(async () => {
      await caches.delete('compressit-gs-v1');
    });

    await page.getByRole('button', { name: 'Custom', exact: true }).click();
    await page.getByLabel('Maximum size (KB)').fill('15');
    await uploadPdfAndWaitForAnalysis(page, 'digital-vector.pdf');
    expect(guards.gsWasmRequests.length, '0 GS fetches before compress').toBe(0);

    await page.getByRole('button', { name: 'Compress PDF', exact: true }).click();
    const resultPanel = page.locator('section[aria-labelledby="pdf-result-heading"]');
    await expect(resultPanel).toBeVisible({ timeout: 90_000 });

    const seenTextsRun1 = await page.evaluate(
      () => (window as unknown as { __seenUiTexts?: string[] }).__seenUiTexts ?? [],
    );
    expect(
      guards.gsWasmRequests.length,
      'first GS run fetches /wasm/gs/gs.wasm once',
    ).toBe(1);
    expect(
      seenTextsRun1,
      'download progress copy shown during first GS fetch',
    ).toContain('gs-download');

    const cachedKeys = await page.evaluate(async () => {
      const cache = await caches.open('compressit-gs-v1');
      const keys = await cache.keys();
      return keys.map((r) => new URL(r.url).pathname);
    });
    expect(cachedKeys).toContain('/wasm/gs/gs.wasm');

    // Reload page so in-memory gsLoader singleton is cleared; 2nd run must hit Cache API with 0 network fetches!
    const gsRequestsBeforeRun2 = guards.gsWasmRequests.length;
    await page.goto('/pdf');
    await page.getByRole('button', { name: 'Custom', exact: true }).click();
    await page.getByLabel('Maximum size (KB)').fill('15');
    await uploadPdfAndWaitForAnalysis(page, 'digital-vector.pdf');
    await page.getByRole('button', { name: 'Compress PDF', exact: true }).click();
    await expect(resultPanel).toBeVisible({ timeout: 90_000 });

    expect(
      guards.gsWasmRequests.length - gsRequestsBeforeRun2,
      'second GS run after reload must NOT re-fetch /wasm/gs/gs.wasm from network',
    ).toBe(0);

    await assertCleanGuards(page, guards);
  });

  test('Cancel button terminates the active worker promptly and resets state cleanly', async ({
    page,
    baseURL,
  }, testInfo) => {
    test.skip(testInfo.project.name !== 'desktop', 'Worker cancel check runs once on desktop');
    test.setTimeout(60_000);
    const origin = new URL(baseURL!).origin;
    const guards = await installGuards(page, origin);

    await page.goto('/pdf');
    await page.getByRole('button', { name: '200 KB', exact: true }).click();
    await uploadPdfAndWaitForAnalysis(page, 'long-scan.pdf');

    const termBefore = await page.evaluate(() =>
      (window as unknown as { __workerTerminateCount: () => number }).__workerTerminateCount(),
    );

    await page.getByRole('button', { name: 'Compress PDF', exact: true }).click();
    const cancelBtn = page.getByRole('button', { name: 'Cancel', exact: true });
    await expect(cancelBtn).toBeVisible({ timeout: 10_000 });
    await cancelBtn.click();

    await expect(page.locator('section[aria-labelledby="pdf-progress-heading"]')).not.toBeVisible({
      timeout: 5_000,
    });
    const termAfter = await page.evaluate(() =>
      (window as unknown as { __workerTerminateCount: () => number }).__workerTerminateCount(),
    );
    expect(termAfter, 'worker.terminate() called on cancel').toBeGreaterThan(termBefore);

    // State is clean: user can immediately run another file cleanly.
    const nextAnalysis = await uploadPdfAndWaitForAnalysis(page, 'tiny-already-small.pdf');
    await expect(nextAnalysis).toContainText(/1 page/i);
    await expect(page.getByRole('button', { name: 'Compress PDF', exact: true })).toBeEnabled();

    await assertCleanGuards(page, guards);
  });

  test('signed-pdf.pdf shows signature warning and keeps Compress blocked until checkbox ticked', async ({
    page,
    baseURL,
  }, testInfo) => {
    const origin = new URL(baseURL!).origin;
    const guards = await installGuards(page, origin);

    await page.goto('/pdf');
    const analysisPanel = await uploadPdfAndWaitForAnalysis(page, 'signed-pdf.pdf');
    await expect(analysisPanel).toContainText(/digital signature/i);
    const guardsPanel = page.locator('section[aria-labelledby="pdf-guards-heading"]');
    await expect(guardsPanel).toContainText(/This PDF is digitally signed/i);
    await expect(guardsPanel).toContainText(/issuer/i);

    const sigCheckbox = guardsPanel.getByLabel(
      'I understand compressing will break digital signatures in this copy',
    );
    await expect(sigCheckbox).not.toBeChecked();

    if (testInfo.project.name === 'mobile') {
      await assertNoHorizontalOverflow(page);
      await saveShot(page, 'pdf-mobile-guarded.png');
    }

    const compressBtn = guardsPanel.getByRole('button', { name: 'Compress PDF', exact: true });
    await expect(
      compressBtn,
      'Compress PDF must stay disabled until break-signatures checkbox is ticked',
    ).toBeDisabled();

    await sigCheckbox.check();
    await expect(compressBtn).toBeEnabled();

    await assertCleanGuards(page, guards);
  });

  test('locked-open.pdf prompts password, rejects wrong password, unlocks with test-open-123, and never persists password', async ({
    page,
    baseURL,
  }) => {
    test.setTimeout(60_000);
    const origin = new URL(baseURL!).origin;
    const guards = await installGuards(page, origin);

    await page.goto('/pdf');
    await uploadPdfAndWaitForAnalysis(page, 'locked-open.pdf');

    const guardsPanel = page.locator('section[aria-labelledby="pdf-guards-heading"]');
    await expect(guardsPanel).toContainText(/Enter password to unlock this PDF/i);
    await expect(guardsPanel).toContainText(/never stored/i);
    await expect(guardsPanel.getByRole('button', { name: 'Compress PDF', exact: true })).toBeDisabled();

    const pwInput = guardsPanel.getByLabel('PDF open password');
    await pwInput.fill('wrong-pw-999');
    await guardsPanel.getByRole('button', { name: 'Unlock on device', exact: true }).click();
    await expect(guardsPanel).toContainText(/did not unlock/i, { timeout: 15_000 });

    await pwInput.fill('test-open-123');
    await guardsPanel.getByRole('button', { name: 'Unlock on device', exact: true }).click();

    const analysisPanel = page.locator('section[aria-labelledby="pdf-analysis-heading"]');
    await expect(analysisPanel.getByText('1 page', { exact: true })).toBeVisible({ timeout: 15_000 });
    await expect(guardsPanel.getByRole('button', { name: 'Compress PDF', exact: true })).toBeEnabled();

    // Compress unlocked PDF and verify Compare pages works using transient ref (no "No password given" error).
    await guardsPanel.getByRole('button', { name: 'Compress PDF', exact: true }).click();
    const resultPanel = page.locator('section[aria-labelledby="pdf-result-heading"]');
    await expect(resultPanel).toBeVisible({ timeout: 30_000 });
    await resultPanel.getByRole('button', { name: 'Compare pages', exact: true }).click();
    const compareDialog = page.getByRole('dialog', { name: /Compare page/i });
    await expect(compareDialog).toBeVisible({ timeout: 30_000 });
    await expect
      .poll(async () => {
        return compareDialog.evaluate((dialog) => {
          const list = Array.from(dialog.querySelectorAll('img'));
          return list.length === 2 && list.every((img) => img.complete && img.naturalWidth > 0);
        });
      })
      .toBe(true);
    await expect(resultPanel.locator('.notice--error')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(compareDialog).not.toBeVisible();

    const storageSnapshot = await page.evaluate(() => ({
      local: JSON.stringify(localStorage),
      session: JSON.stringify(sessionStorage),
      cookie: document.cookie,
      href: location.href,
    }));
    for (const secret of ['test-open-123', 'wrong-pw-999']) {
      expect(storageSnapshot.local, 'localStorage free of password').not.toContain(secret);
      expect(storageSnapshot.session, 'sessionStorage free of password').not.toContain(secret);
      expect(storageSnapshot.cookie, 'document.cookie free of password').not.toContain(secret);
      expect(storageSnapshot.href, 'location.href free of password').not.toContain(secret);
    }

    await assertCleanGuards(page, guards);
  });

  test('restrictions-only.pdf explains permissions and is NOT reported corrupt', async ({
    page,
    baseURL,
  }) => {
    const origin = new URL(baseURL!).origin;
    const guards = await installGuards(page, origin);

    await page.goto('/pdf');
    await uploadPdfAndWaitForAnalysis(page, 'restrictions-only.pdf');
    const guardsPanel = page.locator('section[aria-labelledby="pdf-guards-heading"]');
    await expect(guardsPanel).toContainText(/not corrupt/i);
    await expect(guardsPanel).toContainText(/Printing/i);
    const alertTexts = await page.getByRole('alert').allInnerTexts();
    for (const txt of alertTexts) {
      expect(txt).not.toMatch(/could not be read cleanly/i);
    }
    await expect(guardsPanel.getByRole('button', { name: 'Compress PDF', exact: true })).toBeEnabled();

    await assertCleanGuards(page, guards);
  });

  test('fillable-form.pdf warns about fillable forms and does not silently flatten', async ({
    page,
    baseURL,
  }) => {
    const origin = new URL(baseURL!).origin;
    const guards = await installGuards(page, origin);

    await page.goto('/pdf');
    const analysisPanel = await uploadPdfAndWaitForAnalysis(page, 'fillable-form.pdf');
    await expect(analysisPanel).toContainText(/AcroForm/i);
    const guardsPanel = page.locator('section[aria-labelledby="pdf-guards-heading"]');
    await expect(guardsPanel).toContainText(/never flattened silently/i);
    const formsCheckbox = guardsPanel.getByLabel(
      'Allow flattening fillable or XFA forms if needed',
    );
    await expect(formsCheckbox).not.toBeChecked();

    await page.getByRole('button', { name: '100 KB', exact: true }).click();
    await guardsPanel.getByRole('button', { name: 'Compress PDF', exact: true }).click();
    const resultPanel = page.locator('section[aria-labelledby="pdf-result-heading"]');
    await expect(resultPanel).toBeVisible({ timeout: 30_000 });
    await expect(resultPanel).toContainText(/Fillable forms kept/i);
    await expect(resultPanel).not.toContainText(/Fillable forms flattened/i);

    await assertCleanGuards(page, guards);
  });

  test('with-attachments.pdf warns about attachments before dropping', async ({
    page,
    baseURL,
  }) => {
    const origin = new URL(baseURL!).origin;
    const guards = await installGuards(page, origin);

    await page.goto('/pdf');
    const analysisPanel = await uploadPdfAndWaitForAnalysis(page, 'with-attachments.pdf');
    await expect(analysisPanel).toContainText(/embedded file/i);
    const guardsPanel = page.locator('section[aria-labelledby="pdf-guards-heading"]');
    await expect(guardsPanel).toContainText(/never dropped silently/i);
    const attachCheckbox = guardsPanel.getByLabel(
      'Allow dropping embedded attachments to save space',
    );
    await expect(attachCheckbox).not.toBeChecked();

    await guardsPanel.getByRole('button', { name: 'Compress PDF', exact: true }).click();
    const resultPanel = page.locator('section[aria-labelledby="pdf-result-heading"]');
    await expect(resultPanel).toBeVisible({ timeout: 30_000 });
    await expect(resultPanel).not.toContainText(/Embedded attachments were dropped/i);

    await assertCleanGuards(page, guards);
  });

  test('damaged-xref.pdf reports xref recovered and opens cleanly', async ({
    page,
    baseURL,
  }) => {
    const origin = new URL(baseURL!).origin;
    const guards = await installGuards(page, origin);

    await page.goto('/pdf');
    const analysisPanel = await uploadPdfAndWaitForAnalysis(page, 'damaged-xref.pdf');
    await expect(analysisPanel).toContainText(/Damaged file index recovered|xref/i);
    await expect(analysisPanel).toContainText(/2 pages/i);

    await assertCleanGuards(page, guards);
  });

  test('hindi-text.pdf shows Devanagari indicator and completes safely', async ({
    page,
    baseURL,
  }) => {
    test.setTimeout(60_000);
    const origin = new URL(baseURL!).origin;
    const guards = await installGuards(page, origin);

    await page.goto('/pdf');
    const analysisPanel = await uploadPdfAndWaitForAnalysis(page, 'hindi-text.pdf');
    await expect(analysisPanel).toContainText(/Devanagari/i);

    await page.getByRole('button', { name: 'Custom', exact: true }).click();
    await page.getByLabel('Maximum size (KB)').fill('20');
    await page.getByRole('button', { name: 'Compress PDF', exact: true }).click();

    const resultPanel = page.locator('section[aria-labelledby="pdf-result-heading"]');
    await expect(resultPanel).toBeVisible({ timeout: 45_000 });
    const dlPromise = page.waitForEvent('download');
    await resultPanel.getByRole('button', { name: 'Download PDF', exact: true }).click();
    const dl = await dlPromise;
    const dlBytes = fs.readFileSync((await dl.path())!);
    expect(dlBytes.subarray(0, 5).toString('ascii')).toBe('%PDF-');
    await assertNoRawSsimInBody(page);

    await assertCleanGuards(page, guards);
  });
});
