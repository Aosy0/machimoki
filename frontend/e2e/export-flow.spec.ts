import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'

/** verify-ui と同じ新宿付近の範囲（west, south, east, north）。 */
const SHINJUKU_BOUNDS = { west: 139.6899, south: 35.7029, east: 139.6932, north: 35.707 }

/** 保存状態を消し、指定ビューポートで素の状態（範囲選択タブ・選択なし）から開く。 */
async function openApp(page: Page, viewport: { width: number; height: number }): Promise<void> {
  await page.addInitScript(() => localStorage.clear())
  await page.setViewportSize(viewport)
  await page.goto('/')
}

/** App が公開する __applyPreset で範囲を適用する（公開されるまで待つ）。 */
async function applyShinjukuBounds(page: Page): Promise<void> {
  await page.waitForSelector('[data-testid="map2d-container"]', { state: 'attached' })
  await page.waitForFunction(
    () => typeof (window as unknown as { __applyPreset?: unknown }).__applyPreset === 'function',
  )
  await page.evaluate((bounds) => {
    const target = window as unknown as { __applyPreset?: (preset: typeof bounds) => void }
    target.__applyPreset?.(bounds)
  }, SHINJUKU_BOUNDS)
}

test('範囲適用後のCTAで3Dプレビューへ切り替わり、タブがフォーカスされる', async ({ page }) => {
  await openApp(page, { width: 1280, height: 720 })
  await applyShinjukuBounds(page)

  await expect(page.getByTestId('map-selection-info')).toBeVisible()
  await page.getByTestId('map-selection-preview').click()
  await expect(page.locator('#panel-preview')).toBeVisible()
  await expect(page.getByRole('tab', { name: '3Dプレビュー' })).toBeFocused()
})

test('選択なしの3Dプレビューは空状態を出し、空状態ボタンで範囲選択タブへ戻る', async ({ page }) => {
  await openApp(page, { width: 1280, height: 720 })

  await page.getByRole('tab', { name: '3Dプレビュー' }).click()
  await expect(page.locator('#panel-preview')).toBeVisible()
  await expect(page.getByTestId('preview-empty-select')).toBeVisible()
  await expect(page.getByTestId('export-button')).toBeDisabled()

  await page.getByTestId('preview-empty-select').click()
  await expect(page.locator('#panel-map')).toBeVisible()
  await expect(page.getByRole('tab', { name: '範囲選択' })).toBeFocused()
})

test('モバイル幅では選択時だけプレビューにエクスポートが出る', async ({ page }) => {
  await openApp(page, { width: 393, height: 851 })
  await applyShinjukuBounds(page)

  await page.getByTestId('map-selection-preview').click()
  await expect(page.locator('#panel-preview')).toBeVisible()
  await expect(page.getByTestId('preview-export')).toBeVisible()
  await expect(page.getByTestId('open-settings')).toBeVisible()

  // リロードで保存状態を消し、選択なしのプレビューには出ないことを確認する。
  await page.reload()
  await page.getByRole('tab', { name: '3Dプレビュー' }).click()
  await expect(page.locator('#panel-preview')).toBeVisible()
  await expect(page.getByTestId('preview-export')).toHaveCount(0)
})
