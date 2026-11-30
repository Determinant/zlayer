import { test, expect } from '@playwright/test';

for (const interruption of ['style', 'shader'] as const) test(`workspace recovers when WebGL interrupts ${interruption} setup and repeated restoration`, { tag: '@smoke' }, async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(interruption => {
    localStorage.setItem('zlayers-map-preferences-v1', JSON.stringify({
      chartBase: '', ownshipEnabled: false, metarEnabled: false, terrainEnabled: false, obstructionsEnabled: false,
    }));
    localStorage.setItem('zlayers-map-view-v1', JSON.stringify({ version: 1,
      center: [-119.8, 34.43], zoom: 9.7, bearing: 37, pitch: 0 }));
    const canvases = new WeakSet<HTMLCanvasElement>();
    const getContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string, options?: object) {
      const context = getContext.call(this, type, type === 'webgl2' ? { ...options, preserveDrawingBuffer: true } : options);
      if (type === 'webgl2' && context && !canvases.has(this)) {
        canvases.add(this);
        const extension = (context as WebGL2RenderingContext).getExtension('WEBGL_lose_context')!;
        this.addEventListener('restore-test-context', () => extension.restoreContext());
        this.dataset.interruptShader = String(interruption === 'shader');
        if (interruption === 'style') queueMicrotask(() => extension.loseContext());
        this.addEventListener('webglcontextlost', () => { this.dataset.context = 'lost'; });
        this.addEventListener('webglcontextrestored', () => {
          this.dataset.restorations = String(Number(this.dataset.restorations ?? 0) + 1);
          if (this.dataset.interruptStyle === 'true') {
            this.dataset.interruptStyle = 'false';
            queueMicrotask(() => extension.loseContext());
          }
        });
      }
      return context;
    } as typeof getContext;
    const compile = WebGL2RenderingContext.prototype.compileShader;
    WebGL2RenderingContext.prototype.compileShader = function (shader) {
      compile.call(this, shader);
      if (!this.getShaderSource(shader)?.includes('uniform vec4 u_rectangle;')) return;
      const canvas = this.canvas as HTMLCanvasElement;
      canvas.dataset.landingCompiles = String(Number(canvas.dataset.landingCompiles ?? 0) + 1);
      if (canvas.dataset.interruptShader === 'true') {
        canvas.dataset.interruptShader = 'false';
        this.getExtension('WEBGL_lose_context')!.loseContext();
      }
    };
  }, interruption);
  await page.goto('/');
  const canvas = page.locator('.maplibregl-canvas');
  const restore = async () => {
    await expect(canvas).toHaveAttribute('data-context', 'lost');
    const count = Number(await canvas.getAttribute('data-restorations') ?? 0);
    await canvas.evaluate(element => { (element as HTMLElement).dataset.context = 'restoring'; });
    await canvas.dispatchEvent('restore-test-context');
    await expect(canvas).toHaveAttribute('data-restorations', String(count + 1));
  };
  const rendered = async () => {
    await expect.poll(() => canvas.evaluate(element => {
      const canvas = element as HTMLCanvasElement, gl = canvas.getContext('webgl2')!;
      const pixel = new Uint8Array(4);
      gl.readPixels(Math.floor(canvas.width / 2), Math.floor(canvas.height / 2), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
      return [...pixel];
    })).toEqual([210, 210, 210, 255]);
    await expect(page.getByRole('button', { name: 'Dismiss Map layer unavailable', exact: true })).toHaveCount(0);
    expect(errors).toEqual([]);
  };
  await restore();
  const first = interruption === 'style' ? 1 : 2;
  await expect(canvas).toHaveAttribute('data-landing-compiles', String(first));
  await rendered();
  await expect(page.getByRole('dialog', { name: 'ZLayer', exact: true })).toHaveCount(0);
  const view = await page.evaluate(() => localStorage.getItem('zlayers-map-view-v1'));
  // Interrupt a warm map's replacement style/shader too. Recovery must keep
  // the existing canvas and camera, without a reload or a refit.
  const size = await canvas.evaluate((element, interruption) => {
    const canvas = element as HTMLCanvasElement;
    canvas.dataset.interruptStyle = String(interruption === 'style');
    canvas.dataset.interruptShader = 'true';
    canvas.getContext('webgl2')!.getExtension('WEBGL_lose_context')!.loseContext();
    return [canvas.width, canvas.height];
  }, interruption);
  await restore();
  if (interruption === 'style') await restore();
  await expect(canvas).toHaveAttribute('data-landing-compiles', String(first + 1));
  await restore();
  await expect(canvas).toHaveAttribute('data-landing-compiles', String(first + 2));
  await rendered();
  expect(await canvas.evaluate(element => [(element as HTMLCanvasElement).width, (element as HTMLCanvasElement).height])).toEqual(size);
  expect(await page.evaluate(() => localStorage.getItem('zlayers-map-view-v1'))).toBe(view);
  await expect(canvas).toHaveCount(1);
});

for (const density of [1, 2, 3]) {
  test.describe(`${density}× display`, () => {
    test.use({ deviceScaleFactor: density, hasTouch: true, viewport: { width: 390, height: 844 } });

    test('map follows display density through rotation and container resizing', { tag: '@explicit-density' }, async ({ page }, testInfo) => {
      const errors: string[] = [];
      page.on('pageerror', error => errors.push(error.message));
      await page.addInitScript(() => {
        localStorage.setItem('zlayers-map-preferences-v1', JSON.stringify({ version: 2, ownshipEnabled: false }));
      });
      await page.goto('/');
      const canvas = page.locator('.maplibregl-canvas');
      await expect(canvas).toBeVisible();
      const checkSize = async () => {
        await expect.poll(() => canvas.evaluate(element => {
          const canvas = element as HTMLCanvasElement;
          const parent = canvas.closest('.map-canvas')!;
          const { width, height } = parent.getBoundingClientRect();
          const ratio = devicePixelRatio;
          return width > 0 && height > 0 && canvas.width === Math.floor(width * ratio)
            && canvas.height === Math.floor(height * ratio);
        })).toBe(true);
      };
      await checkSize();
      for (const viewport of [{ width: 844, height: 390 }, { width: 390, height: 620 }, { width: 390, height: 844 }]) {
        await page.setViewportSize(viewport);
        await checkSize();
      }
      // A container-only resize must still work after removing the app's second
      // ResizeObserver; no window resize event is dispatched for these changes.
      await page.locator('.map-canvas').evaluate(element => { (element as HTMLElement).style.width = '320px'; });
      await checkSize();
      await page.locator('.map-canvas').evaluate(element => { (element as HTMLElement).style.removeProperty('width'); });
      await checkSize();
      await page.getByLabel('Search navigation data').fill('KSBA');
      await page.locator('.search-results button').filter({ hasText: 'KSBA' }).click();
      await expect(page.locator('.feature-card')).toBeVisible();
      await checkSize();
      await page.screenshot({ path: testInfo.outputPath('phone-map.png') });
      expect(errors).toEqual([]);
    });
  });
}
