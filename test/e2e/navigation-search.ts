import { expect, type Page } from '@playwright/test';

export async function selectNavigationResult(page: Page, id: string) {
  await page.getByLabel('Search navigation data').fill(id);
  const result = page.locator('.search-results button').filter({ hasText: id });
  await expect(result).toBeVisible();
  // Late FAA results remove the loading row above immediately available stations.
  // Let that layout settle before sending the pointer down/up pair.
  await expect(page.locator('.search-results .search-status')).toHaveCount(0);
  await result.click();
}
