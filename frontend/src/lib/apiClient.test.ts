import { afterEach, describe, expect, it, vi } from 'vitest'
import { sendFeedback } from './apiClient'

function mockFetch(handler?: (url: string, init: RequestInit) => Response | Promise<Response>) {
  const mock = vi.fn(async (url: unknown, init?: unknown) => {
    if (!handler) return new Response(null, { status: 204 })
    return handler(String(url), (init ?? {}) as RequestInit)
  })
  vi.stubGlobal('fetch', mock)
  return mock
}

const input = { message: '要望です。', context: { mode: 'map' as const } }

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('sendFeedback', () => {
  it('POST /api/feedback にJSONを送る', async () => {
    const fetchMock = mockFetch(
      () =>
        new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
    )

    await sendFeedback(input)

    const init = fetchMock.mock.calls[0]?.[1] as RequestInit
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe('/api/feedback')
    expect(init.method).toBe('POST')
    expect((init.headers as Record<string, string>)['Content-Type']).toBe('application/json')
    expect(JSON.parse(String(init.body))).toEqual(input)
  })

  it('画像があるとmultipartで送る', async () => {
    const fetchMock = mockFetch(
      () =>
        new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
    )
    const image = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'shot.png', {
      type: 'image/png',
    })

    await sendFeedback({ ...input, email: 'user@example.com', website: '' }, [image])

    const init = fetchMock.mock.calls[0]?.[1] as RequestInit
    expect(init.headers).toBeUndefined()
    const form = init.body as FormData
    expect(form.get('message')).toBe('要望です。')
    expect(form.get('email')).toBe('user@example.com')
    expect(form.get('website')).toBeNull()
    expect(form.get('context')).toBe(JSON.stringify(input.context))
    const sent = form.get('images') as File
    expect(sent.name).toBe('shot.png')
    expect(sent.type).toBe('image/png')
  })

  it('サーバーが返したerrorをそのままthrowする', async () => {
    mockFetch(
      () =>
        new Response(JSON.stringify({ error: '送信が集中しています。' }), {
          status: 429,
          headers: { 'Content-Type': 'application/json' },
        }),
    )

    await expect(sendFeedback(input)).rejects.toThrow('送信が集中しています。')
  })

  it('通信に失敗したら汎用エラーをthrowする', async () => {
    mockFetch(() => {
      throw new TypeError('Failed to fetch')
    })

    await expect(sendFeedback(input)).rejects.toThrow(
      '通信に失敗しました。時間をおいて再試行してください。',
    )
  })

  it('JSONでないエラー応答では送信先を漏らさない', async () => {
    mockFetch(
      () =>
        new Response('<html>bad gateway</html>', {
          status: 502,
          headers: { 'Content-Type': 'text/html' },
        }),
    )

    await expect(sendFeedback(input)).rejects.toThrow(
      '送信できませんでした。時間をおいて再試行してください。',
    )
  })
})
