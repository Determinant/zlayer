import { test, expect, type Locator, type Page } from './route-test';
import { center, entryIds, longRoute } from './route-editor-helpers';

test.use({ hasTouch: true });

async function replaceItem(page: Page, token: Locator, touch = false) {
  if (touch) {
    await token.tap();
  } else {
    await token.click({ button: 'right' });
  }
  await page.getByRole('menuitem', { name: 'Replace route item', exact: true }).click();
  return page.getByRole('textbox', { name: /^Replace route item / });
}

test('coordinate input preserves the replaced ID and saves single and multiline pastes', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 844 });
  await page.goto('/test/browser/routes.html');
  const tokens = page.locator('.route-token');
  await expect(tokens).toHaveCount(3);
  const ids = await entryIds(page);
  const replacement = await replaceItem(page, tokens.nth(1), true);
  await replacement.fill('');
  await replacement.pressSequentially('37.75, -122.5');
  await expect(replacement).toHaveValue('37.75, -122.5');
  await replacement.press('Enter');
  expect(await entryIds(page)).toEqual(ids);
  const paste = (text: string) => page.getByLabel('Add route waypoint', { exact: true }).evaluate((field, value) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData('text/plain', value);
    field.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
  }, text);
  await paste('3730.00N/12215.00W');
  await paste('3745N12231W\r\n37.25, -122.4\nKSFO');
  await expect(page.locator('output')).toHaveText('6 legs; 0 issues');
  await page.reload();
  await expect(tokens).toHaveCount(7);
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('zlayer-plugin:routes:draft')!));
  expect(saved.entries.map((entry: { text: string }) => entry.text)).toEqual([
    'KSFO', '374500N1223000W', 'KSJC', '373000N1221500W', '374500N1223100W', '371500N1222400W', 'KSFO',
  ]);
});

test('a long route wraps on tap, stays editable across rows and collapses without moving the map', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const editor = await longRoute(page, true), field = editor.getByRole('textbox');
  const ids = await entryIds(page), height = (await editor.boundingBox())!.height;
  const mapTop = () => page.locator('.workspace').evaluate(el => el.getBoundingClientRect().top);
  const top = await mapTop();
  await field.tap();
  await expect.poll(() => editor.evaluate(el => el.clientHeight)).toBeGreaterThan(height);
  expect(await editor.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  expect(await mapTop()).toBe(top);
  await page.setViewportSize({ width: 390, height: 410 });
  await expect(field).toBeInViewport({ ratio: .95 });
  await field.press('Escape');
  await expect(editor).toHaveCSS('height', height + 'px');

  await page.setViewportSize({ width: 1280, height: 844 });
  await field.click();
  const tokens = editor.locator('.route-token');
  const from = await center(tokens.first()), to = await center(tokens.last());
  expect(to.y).toBeGreaterThan(from.y);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await expect(tokens.first()).toHaveClass(/is-dragging/);
  await page.mouse.move(to.x, to.y);
  await page.mouse.up();
  expect(await entryIds(page)).toEqual([...ids.slice(1), ids[0]]);
  await page.locator('header').click();
  await expect(editor).toHaveCSS('height', height + 'px');
});

for (const width of [320, 360, 390, 430, 480, 600, 601, 744, 832, 1280]) {
  test(`replace a route item in place at ${width}px, preserving the edit through a data refresh`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 844 });
    await page.goto('/test/browser/routes.html');
    const tokens = page.locator('.route-token');
    await expect(tokens).toHaveCount(3);
    for (const token of await tokens.all()) {
      expect((await token.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      expect(await token.evaluate(element => parseFloat(getComputedStyle(element, '::before').height))).toBeLessThan(44);
    }
    const originalIds = await entryIds(page);
    const editor = page.locator('.route-editor');
    const routeMenu = page.getByRole('button', { name: 'Route actions', exact: true });
    const editorBox = (await editor.boundingBox())!;
    const menuBox = (await routeMenu.boundingBox())!;
    if (width <= 600) {
      expect(editorBox.width).toBe(width - 18);
      expect(menuBox.y).toBeGreaterThanOrEqual(editorBox.y + editorBox.height);
      const adviseBox = (await page.getByRole('button', { name: 'Advise', exact: true }).boundingBox())!;
      expect(adviseBox.y).toBe(menuBox.y);
      expect(menuBox.x + menuBox.width).toBeLessThanOrEqual(adviseBox.x);
    } else {
      expect(menuBox.x + menuBox.width).toBeLessThanOrEqual(editorBox.x);
    }
    expect(menuBox.width).toBeGreaterThanOrEqual(44);
    expect(menuBox.height).toBe(32);
    await expect(page.getByRole('button', { name: 'Fit route on map' })).toHaveCSS('height', '32px');
    await expect(page.getByRole('button', { name: 'Advise', exact: true })).toHaveCSS('height', '32px');
    const input = await replaceItem(page, tokens.nth(1), width <= 600);
    await expect(input).toHaveValue('UNKNOWN');
    expect(await input.evaluate(element => {
      const field = element as HTMLInputElement;
      return [field.selectionStart, field.selectionEnd];
    })).toEqual([0, 7]);
    await input.fill('KSJC');
    await page.evaluate(() => window.dispatchEvent(new Event('route-fixture-refresh')));
    await expect(input).toHaveValue('KSJC');
    const inputBox = (await input.boundingBox())!;
    expect(inputBox.x).toBeGreaterThanOrEqual(editorBox.x);
    expect(inputBox.x + inputBox.width).toBeLessThanOrEqual(editorBox.x + editorBox.width);
    await input.click();
    await page.locator('.route-bar').screenshot({ path: testInfo.outputPath('replacement-field.png') });
    await input.press('Enter');
    await expect(tokens.locator('strong')).toHaveText(['KSFO', 'KSJC', 'KSJC']);
    await expect(page.locator('output')).toHaveText('2 legs; 0 issues');
    expect(await entryIds(page)).toEqual(originalIds);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    // Resizing across the phone breakpoint keeps the in-progress editor mounted.
    if (width === 600) {
      await page.getByRole('textbox', { name: 'Add route waypoint', exact: true }).fill('KS');
      for (const nextWidth of [601, 600]) {
        await page.setViewportSize({ width: nextWidth, height: 844 });
        await expect(page.getByRole('textbox', { name: 'Add route waypoint', exact: true })).toHaveValue('KS');
      }
    }
    await routeMenu.click();
    await page.getByRole('menuitem', { name: 'Clear Route', exact: true }).click();
    await expect(tokens).toHaveCount(0);
    await expect(page.getByRole('textbox', { name: 'Add route waypoint', exact: true })).toHaveValue('');
    await expect(page.getByRole('textbox', { name: 'Add route waypoint', exact: true })).toBeFocused();
  });
}

test('replacement cancels on Escape or empty input, commits on blur, and accepts a pasted segment', async ({ page }) => {
  await page.goto('/test/browser/routes.html');
  const tokens = page.locator('.route-token');
  let input = await replaceItem(page, tokens.nth(1));
  await input.fill('KSFO');
  await input.press('Escape');
  await expect(tokens.locator('strong')).toHaveText(['KSFO', 'UNKNOWN', 'KSJC']);
  input = await replaceItem(page, tokens.nth(1));
  await input.fill('');
  await input.press('Enter');
  await expect(tokens.locator('strong')).toHaveText(['KSFO', 'UNKNOWN', 'KSJC']);
  input = await replaceItem(page, tokens.nth(1));
  await input.fill('KSFO');
  await page.locator('header').click();
  await expect(tokens.locator('strong')).toHaveText(['KSFO', 'KSFO', 'KSJC']);
  input = await replaceItem(page, tokens.nth(1));
  await input.fill('KSJC DCT KSFO');
  await expect(tokens.locator('strong')).toHaveText(['KSFO', 'KSJC', 'KSFO', 'KSJC']);
  await expect(page.locator('output')).toHaveText('3 legs; 0 issues');
  input = await replaceItem(page, tokens.nth(1));
  await input.fill('UNKNOWN');
  await input.press('Enter');
  await expect(tokens.nth(1)).toHaveAttribute('aria-invalid', 'true');
  await expect(page.locator('output')).toHaveText('1 legs; 1 issues');
  await replaceItem(page, tokens.nth(1));
  await page.getByRole('button', { name: 'Route actions', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Clear Route', exact: true }).click();
  await expect(tokens).toHaveCount(0);
  await expect(page.getByRole('textbox', { name: 'Add route waypoint', exact: true })).toBeVisible();
  await page.getByRole('textbox', { name: 'Add route waypoint', exact: true }).fill('KSFO KSJC');
  await tokens.nth(1).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Add waypoint before', exact: true }).click();
  const insertion = page.getByRole('textbox', { name: 'Add waypoint before KSJC', exact: true });
  await insertion.fill('UNKNOWN');
  await insertion.press('Enter');
  await expect(tokens.locator('strong')).toHaveText(['KSFO', 'UNKNOWN', 'KSJC']);
});

test('GPS coordinate search selects the point by keyboard or click and can append it to a route', async ({ page, request }) => {
  await request.post('/__test/reset');
  await page.goto('/');
  await expect(page.locator('.app-shell')).toHaveAttribute('aria-busy', 'false', { timeout: 20_000 });
  const search = page.getByLabel('Search navigation data');
  const results = page.locator('.search-results button');
  await search.fill('34.5, -119.75');
  await expect(results).toHaveCount(1);
  await expect(results).toContainText('GPS waypoint');
  await search.press('Enter');
  await expect(search).toHaveValue('');
  await expect(page.locator('.feature-card')).toContainText('34°30′00″N 119°45′00″W');
  await page.getByLabel('Add 343000N1194500W to end of route').click();
  await expect(page.locator('.route-token')).toHaveCount(1);
  await search.fill('3431N11944W');
  await results.click();
  await expect(page.locator('.feature-card')).toContainText('34°31′00″N 119°44′00″W');
});
