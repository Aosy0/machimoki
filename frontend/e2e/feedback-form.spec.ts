import { expect, test } from '@playwright/test'

test.beforeEach(async ({ page }) => {
  await page.goto('/')
})

test('ヘッダーのフィードバックボタンから送信できる', async ({ page }) => {
  let posted: unknown = null
  await page.route('**/api/feedback', async (route) => {
    posted = route.request().postDataJSON()
    await route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' })
  })

  await page.getByTestId('feedback-trigger').click()
  await expect(page.getByTestId('feedback-detail-body')).toBeVisible()

  await page.getByTestId('feedback-message').fill('建物が欠けて見えます。')
  await page.getByTestId('feedback-email').fill('user@example.com')
  await page.getByTestId('feedback-submit').click()

  await expect(page.getByText('送信しました。ありがとうございます。')).toBeVisible()
  await expect(page.getByTestId('feedback-message')).toHaveValue('')
  expect(posted).toMatchObject({
    message: '建物が欠けて見えます。',
    email: 'user@example.com',
    context: { mode: 'map' },
  })
  const context = (posted as { context?: { device?: string; version?: string } }).context
  expect(context?.device).toContain('推定:')
  expect(context?.version).toMatch(/^\d+\.\d+\.\d+$/)
})

test('画像を添付するとmultipartで送る', async ({ page }) => {
  let contentType = ''
  let body: Buffer | null = null
  await page.route('**/api/feedback', async (route) => {
    contentType = route.request().headers()['content-type'] ?? ''
    body = route.request().postDataBuffer()
    await route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' })
  })

  await page.getByTestId('feedback-trigger').click()
  await page.getByTestId('feedback-message').fill('スクリーンショットです。')
  await page.getByTestId('feedback-images').setInputFiles({
    name: 'shot.png',
    mimeType: 'image/png',
    buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  })
  await page.getByTestId('feedback-submit').click()

  await expect(page.getByText('送信しました。ありがとうございます。')).toBeVisible()
  expect(contentType).toContain('multipart/form-data')
  expect(body?.toString('utf8')).toContain('スクリーンショットです。')
  expect(body?.toString('utf8')).toContain('shot.png')
})

test('送信に失敗したら入力内容を残してエラーを出す', async ({ page }) => {
  await page.route('**/api/feedback', async (route) => {
    await route.fulfill({
      status: 503,
      contentType: 'application/json',
      body: JSON.stringify({ error: 'ただいまフィードバックを受け付けられません。' }),
    })
  })

  await page.getByTestId('feedback-trigger').click()
  const message = page.getByTestId('feedback-message')
  await message.fill('再現手順: 地図で範囲を選択し、プレビューを開く。')
  await page.getByTestId('feedback-submit').click()

  await expect(page.getByRole('alert')).toHaveText('ただいまフィードバックを受け付けられません。')
  await expect(message).toHaveValue('再現手順: 地図で範囲を選択し、プレビューを開く。')
})

test('ヘッダーのフィードバックボタンで専用パネルを開ける', async ({ page }) => {
  const trigger = page.getByTestId('feedback-trigger')
  await expect(trigger).toHaveAttribute('aria-expanded', 'false')
  await trigger.click()

  const panel = page.getByTestId('feedback-detail')
  await expect(panel).toBeVisible()
  await expect(panel.getByRole('heading', { level: 2 })).toHaveText('フィードバック')
  await expect(page.getByTestId('feedback-version')).toHaveText(/^v\d+\.\d+\.\d+$/)
  await expect(panel.getByText('操作方法')).toHaveCount(0)
  await expect(page.getByTestId('feedback-form')).toBeVisible()
  await expect(trigger).toHaveAttribute('aria-expanded', 'true')

  const panelBox = await panel.boundingBox()
  const headerBox = await page.locator('.app-header').boundingBox()
  const triggerBox = await trigger.boundingBox()
  const viewport = page.viewportSize()
  if (!panelBox || !headerBox || !triggerBox || !viewport)
    throw new Error('レイアウトを取得できません')
  const gap = panelBox.y - (headerBox.y + headerBox.height)
  expect(gap).toBeGreaterThanOrEqual(0)
  expect(gap).toBeLessThanOrEqual(16)
  expect(viewport.width - (panelBox.x + panelBox.width)).toBeLessThanOrEqual(16)
  expect(triggerBox.x).toBeGreaterThanOrEqual(panelBox.x)
  expect(triggerBox.x + triggerBox.width).toBeLessThanOrEqual(panelBox.x + panelBox.width)

  await page.getByTestId('help-trigger').click()
  await expect(panel).toBeHidden()
  const help = page.getByTestId('help-detail')
  await expect(help).toBeVisible()
  await expect(help.getByTestId('feedback-form')).toHaveCount(0)
})

test('3Dプレビューでもヘッダーからフィードバックを送れる', async ({ page }) => {
  let posted: unknown = null
  await page.route('**/api/feedback', async (route) => {
    posted = route.request().postDataJSON()
    await route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' })
  })

  await page.getByRole('tab', { name: '3Dプレビュー' }).click()
  await page.getByTestId('feedback-trigger').click()
  const shownVersion = await page.getByTestId('feedback-version').textContent()
  await page.getByTestId('feedback-message').fill('プレビューからです。')
  await page.getByTestId('feedback-submit').click()

  await expect(page.getByText('送信しました。ありがとうございます。')).toBeVisible()
  expect(posted).toMatchObject({ message: 'プレビューからです。', context: { mode: 'preview' } })
  const context = (posted as { context?: { version?: string } }).context
  expect(context?.version).toMatch(/^\d+\.\d+\.\d+$/)
  expect(shownVersion).toBe(`v${context?.version}`)
})
