import { expect, test } from '@playwright/test'

test('操作方法から最新版に更新できる', async ({ page }) => {
  await page.goto('/')
  await page.getByTestId('help-trigger').click()
  await expect(page.getByTestId('help-detail-body')).toBeVisible()

  const update = page.getByTestId('app-update-trigger')
  await expect(update).toHaveAttribute('aria-label', '最新版に更新')
  await expect(update).toHaveText('更新')
  await Promise.all([page.waitForURL(/[?&]v=\d+/), update.click()])

  await expect(page.getByTestId('help-trigger')).toBeVisible()
})
