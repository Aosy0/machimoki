/// <reference path="../worker-configuration.d.ts" />
/// <reference path="../src/env.d.ts" />
import { afterEach, describe, expect, it, vi } from 'vitest'
import app from '../src/index.js'

function makeKv(): KVNamespace {
  const store = new Map<string, string>()
  return {
    get: async (key: string) => store.get(key) ?? null,
    put: async (key: string, value: string) => {
      store.set(key, value)
    },
  } as unknown as KVNamespace
}

function makeEnv(overrides: Partial<Env> = {}): Env {
  return {
    KV: makeKv(),
    ORIGIN_URL: '',
    COVERAGE_BUCKET: {} as R2Bucket,
    ...overrides,
  } as Env
}

function postFeedback(body: unknown, env: Env): Promise<Response> {
  return app.request(
    '/api/feedback',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    },
    env,
  )
}

function validBody(overrides: Record<string, unknown> = {}) {
  return {
    message: '建物の一部が欠けて表示されます。',
    email: 'user@example.com',
    context: {
      url: 'https://machimoki.aosy.f5.si/',
      userAgent: 'test-agent',
      viewport: '1280x720',
      version: '1.0.0',
      mode: 'map',
    },
    ...overrides,
  }
}

function pngBytes(): Uint8Array {
  return new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
}

function imageFile(name = 'shot.png', bytes: Uint8Array = pngBytes()): File {
  return new File([bytes], name, { type: 'image/png' })
}

function multipartBody(
  overrides: { message?: string; email?: string; website?: string; images?: File[] } = {},
): FormData {
  const form = new FormData()
  form.set('message', overrides.message ?? '画像付きのフィードバックです。')
  form.set('email', overrides.email ?? 'user@example.com')
  if (overrides.website) form.set('website', overrides.website)
  form.set('context', JSON.stringify({ url: 'https://machimoki.aosy.f5.si/', mode: 'map' }))
  for (const image of overrides.images ?? []) form.append('images', image)
  return form
}

function postMultipart(form: FormData, env: Env): Promise<Response> {
  return app.request('/api/feedback', { method: 'POST', body: form }, env)
}

function mockFetch(handler?: (url: string, init: RequestInit) => Response | Promise<Response>) {
  const mock = vi.fn(async (url: unknown, init?: unknown) => {
    if (!handler) return new Response(null, { status: 204 })
    return handler(String(url), (init ?? {}) as RequestInit)
  })
  vi.stubGlobal('fetch', mock)
  return mock
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('POST /api/feedback', () => {
  it('送信先が未設定なら503を返す', async () => {
    const res = await postFeedback(validBody(), makeEnv())
    expect(res.status).toBe(503)
    expect((await res.json()).error).toBeTypeOf('string')
  })

  it('送信先がURLでなければ503を返す', async () => {
    const res = await postFeedback(validBody(), makeEnv({ FEEDBACK_ENDPOINT: 'not a url' }))
    expect(res.status).toBe(503)
  })

  it('本文が空なら400を返す', async () => {
    const res = await postFeedback(validBody({ message: '   ' }), makeEnv({ FEEDBACK_ENDPOINT: 'https://example.com/hook' }))
    expect(res.status).toBe(400)
  })

  it('本文が2000文字を超えると400を返す', async () => {
    const res = await postFeedback(
      validBody({ message: 'あ'.repeat(2001) }),
      makeEnv({ FEEDBACK_ENDPOINT: 'https://example.com/hook' }),
    )
    expect(res.status).toBe(400)
  })

  it('メールアドレスの形式が不正なら400を返す', async () => {
    const res = await postFeedback(
      validBody({ email: 'not-an-email' }),
      makeEnv({ FEEDBACK_ENDPOINT: 'https://example.com/hook' }),
    )
    expect(res.status).toBe(400)
  })

  it('16KBを超える本文は413を返す', async () => {
    const res = await postFeedback(
      validBody({ message: 'あ'.repeat(9000) }),
      makeEnv({ FEEDBACK_ENDPOINT: 'https://example.com/hook' }),
    )
    expect(res.status).toBe(413)
  })

  it('汎用エンドポイントへJSONを転送する', async () => {
    const fetchMock = mockFetch()
    const env = makeEnv({ FEEDBACK_ENDPOINT: 'https://example.com/hook' })
    const res = await postFeedback(validBody(), env)

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true })
    expect(fetchMock).toHaveBeenCalledTimes(1)

    const init = fetchMock.mock.calls[0]?.[1] as RequestInit
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe('https://example.com/hook')
    expect(init.method).toBe('POST')
    expect((init.headers as Record<string, string>)['Content-Type']).toBe('application/json')

    const payload = JSON.parse(String(init.body))
    expect(payload.message).toBe('建物の一部が欠けて表示されます。')
    expect(payload.email).toBe('user@example.com')
    expect(payload.context).toEqual({
      url: 'https://machimoki.aosy.f5.si/',
      userAgent: 'test-agent',
      viewport: '1280x720',
      version: '1.0.0',
      mode: 'map',
    })
    expect(Number.isNaN(Date.parse(payload.receivedAt))).toBe(false)
  })

  it('端末の推定情報をcontextに載せて転送する', async () => {
    const fetchMock = mockFetch()
    const device = '推定: Windows 10/11 / Chrome 131 / デスクトップ / マウス / ウィンドウ'
    const res = await postFeedback(
      validBody({ context: { ...validBody().context, device } }),
      makeEnv({ FEEDBACK_ENDPOINT: 'https://example.com/hook' }),
    )

    expect(res.status).toBe(200)
    const init = fetchMock.mock.calls[0]?.[1] as RequestInit
    const payload = JSON.parse(String(init.body))
    expect(payload.context.device).toBe(device)
  })

  it('Discordでは端末情報を専用フィールドにする', async () => {
    const fetchMock = mockFetch()
    const device = '推定: iPadOS / Safari 15 / タブレット / タッチ / ブラウザ'
    const res = await postFeedback(
      validBody({ context: { ...validBody().context, device } }),
      makeEnv({ FEEDBACK_ENDPOINT: 'https://discord.com/api/webhooks/123/token' }),
    )

    expect(res.status).toBe(200)
    const init = fetchMock.mock.calls[0]?.[1] as RequestInit
    const payload = JSON.parse(String(init.body))
    expect(payload.embeds[0].fields).toEqual(
      expect.arrayContaining([{ name: '端末', value: device }]),
    )
  })

  it('Discord Webhookにはembeds形式で送る', async () => {
    const fetchMock = mockFetch()
    const env = makeEnv({ FEEDBACK_ENDPOINT: 'https://discord.com/api/webhooks/123/token' })
    const res = await postFeedback(validBody(), env)

    expect(res.status).toBe(200)
    const init = fetchMock.mock.calls[0]?.[1] as RequestInit
    const payload = JSON.parse(String(init.body))
    expect(payload.message).toBeUndefined()
    expect(payload.allowed_mentions).toEqual({ parse: [] })
    expect(payload.embeds[0].description).toBe('建物の一部が欠けて表示されます。')
    expect(payload.embeds[0].fields).toEqual(
      expect.arrayContaining([
        { name: 'バージョン', value: 'v1.0.0', inline: true },
        { name: 'メール', value: 'user@example.com', inline: true },
        { name: '画面', value: '地図', inline: true },
      ]),
    )
  })

  it('honeypotが埋まっていれば転送しない', async () => {
    const fetchMock = mockFetch()
    const res = await postFeedback(
      validBody({ website: 'https://spam.example' }),
      makeEnv({ FEEDBACK_ENDPOINT: 'https://example.com/hook' }),
    )

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('FEEDBACK_HEADERSの認証ヘッダーを付ける', async () => {
    const fetchMock = mockFetch()
    const env = makeEnv({
      FEEDBACK_ENDPOINT: 'https://example.com/hook',
      FEEDBACK_HEADERS: '{"Authorization":"Bearer secret"}',
    })
    await postFeedback(validBody(), env)

    const init = fetchMock.mock.calls[0]?.[1] as RequestInit
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer secret')
  })

  it('転送先が失敗したら502を返し、送信先を漏らさない', async () => {
    mockFetch(() => new Response('upstream failed', { status: 500 }))
    const res = await postFeedback(
      validBody(),
      makeEnv({ FEEDBACK_ENDPOINT: 'https://example.com/secret-hook' }),
    )

    expect(res.status).toBe(502)
    const body = await res.json()
    expect(body.error).toBeTypeOf('string')
    expect(JSON.stringify(body)).not.toContain('example.com')
    expect(JSON.stringify(body)).not.toContain('secret-hook')
  })

  it('5回を超えると429を返す', async () => {
    mockFetch()
    const env = makeEnv({ FEEDBACK_ENDPOINT: 'https://example.com/hook' })
    for (let i = 0; i < 5; i++) {
      const res = await postFeedback(validBody(), env)
      expect(res.status).toBe(200)
    }
    const res = await postFeedback(validBody(), env)
    expect(res.status).toBe(429)
  })

  it('multipartのテキストだけでも転送できる', async () => {
    const fetchMock = mockFetch()
    const res = await postMultipart(
      multipartBody(),
      makeEnv({ FEEDBACK_ENDPOINT: 'https://example.com/hook' }),
    )

    expect(res.status).toBe(200)
    const init = fetchMock.mock.calls[0]?.[1] as RequestInit
    expect((init.headers as Record<string, string>)['Content-Type']).toBe('application/json')
    const payload = JSON.parse(String(init.body))
    expect(payload.message).toBe('画像付きのフィードバックです。')
    expect(payload.images).toBeUndefined()
  })

  it('Discordには画像をmultipartで送る', async () => {
    const fetchMock = mockFetch()
    const res = await postMultipart(
      multipartBody({ images: [imageFile()] }),
      makeEnv({ FEEDBACK_ENDPOINT: 'https://discord.com/api/webhooks/123/token' }),
    )

    expect(res.status).toBe(200)
    const init = fetchMock.mock.calls[0]?.[1] as RequestInit
    const headers = init.headers as Record<string, string>
    expect(headers['Content-Type']).toBeUndefined()

    const form = init.body as FormData
    const payload = JSON.parse(String(form.get('payload_json')))
    expect(payload.embeds[0].description).toBe('画像付きのフィードバックです。')
    const file = form.get('files[0]') as File
    expect(file.name).toBe('feedback-1.png')
    expect(file.type).toBe('image/png')
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(pngBytes())
  })

  it('汎用エンドポイントには画像をbase64で送る', async () => {
    const fetchMock = mockFetch()
    const res = await postMultipart(
      multipartBody({ images: [imageFile()] }),
      makeEnv({ FEEDBACK_ENDPOINT: 'https://example.com/hook' }),
    )

    expect(res.status).toBe(200)
    const init = fetchMock.mock.calls[0]?.[1] as RequestInit
    const payload = JSON.parse(String(init.body))
    expect(payload.images).toEqual([
      {
        filename: 'feedback-1.png',
        contentType: 'image/png',
        data: btoa(String.fromCharCode(...pngBytes())),
      },
    ])
  })

  it('画像が4枚以上なら400を返す', async () => {
    const fetchMock = mockFetch()
    const images = [0, 1, 2, 3].map((index) => imageFile('shot-' + index + '.png'))
    const res = await postMultipart(
      multipartBody({ images }),
      makeEnv({ FEEDBACK_ENDPOINT: 'https://example.com/hook' }),
    )

    expect(res.status).toBe(400)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('画像でないファイルは400を返す', async () => {
    const fetchMock = mockFetch()
    const res = await postMultipart(
      multipartBody({
        images: [new File([new Uint8Array([1, 2, 3])], 'fake.png', { type: 'image/png' })],
      }),
      makeEnv({ FEEDBACK_ENDPOINT: 'https://example.com/hook' }),
    )

    expect(res.status).toBe(400)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('4MBを超える画像は400を返す', async () => {
    const fetchMock = mockFetch()
    const res = await postMultipart(
      multipartBody({
        images: [
          new File([new Uint8Array(4 * 1024 * 1024 + 1)], 'big.png', { type: 'image/png' }),
        ],
      }),
      makeEnv({ FEEDBACK_ENDPOINT: 'https://example.com/hook' }),
    )

    expect(res.status).toBe(400)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('画像の合計が10MBを超えたら400を返す', async () => {
    const fetchMock = mockFetch()
    const size = 3.5 * 1024 * 1024
    const images = [0, 1, 2].map((index) => {
      const bytes = new Uint8Array(size)
      bytes.set(pngBytes())
      return imageFile('large-' + index + '.png', bytes)
    })
    const res = await postMultipart(
      multipartBody({ images }),
      makeEnv({ FEEDBACK_ENDPOINT: 'https://example.com/hook' }),
    )

    expect(res.status).toBe(400)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('multipartのhoneypotが埋まっていれば転送しない', async () => {
    const fetchMock = mockFetch()
    const res = await postMultipart(
      multipartBody({ website: 'https://spam.example' }),
      makeEnv({ FEEDBACK_ENDPOINT: 'https://example.com/hook' }),
    )

    expect(res.status).toBe(200)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('JSON/multipart以外のContent-Typeは415を返す', async () => {
    const res = await app.request(
      '/api/feedback',
      { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: 'hello' },
      makeEnv({ FEEDBACK_ENDPOINT: 'https://example.com/hook' }),
    )

    expect(res.status).toBe(415)
  })
})
