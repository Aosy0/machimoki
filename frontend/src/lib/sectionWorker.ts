import type { RawMesh } from '@machimoki/core'
import type {
  SectionSourcePart,
  SectionWorkerRequest,
  SectionWorkerResponse,
} from '../workers/section.worker.ts'

export type { SectionSourcePart } from '../workers/section.worker.ts'

export type SectionCutResult =
  | { status: 'ok'; caps: (RawMesh | null)[] }
  | { status: 'stale' }
  | { status: 'error'; error: Error }

interface CutRequest {
  requestId: number
  sourceKey: number
  t: number
  keep: 'min' | 'max'
  resolve: (result: SectionCutResult) => void
}

// Worker は使い捨てず保持し、WASM 初期化と Manifold を再利用する。
let worker: Worker | null = null
let currentSourceKey: number | null = null
let currentSourceParts: SectionSourcePart[] | null = null
let sentSourceKey: number | null = null
// 実行中 1 件と、その間に来た最新 1 件だけを保持する（latest-wins）。
let inFlight: { requestId: number; resolve: (result: SectionCutResult) => void } | null = null
let queued: CutRequest | null = null
let nextRequestId = 1

function postSource(target: Worker): void {
  if (currentSourceKey === null || !currentSourceParts) {
    target.postMessage({ type: 'clear' } satisfies SectionWorkerRequest)
    sentSourceKey = null
    return
  }
  const request: SectionWorkerRequest = {
    type: 'source',
    sourceKey: currentSourceKey,
    parts: currentSourceParts,
  }
  target.postMessage(request)
  sentSourceKey = currentSourceKey
}

function disposeWorker(reason: string): void {
  const current = worker
  worker = null
  sentSourceKey = null
  current?.terminate()
  if (inFlight) {
    inFlight.resolve({ status: 'error', error: new Error(reason) })
    inFlight = null
  }
  if (queued) {
    queued.resolve({ status: 'stale' })
    queued = null
  }
}

/** アンマウント時に Worker を終了し、保持している断面元を手放す。 */
export function terminateSectionWorker(): void {
  disposeWorker('断面 Worker を終了しました')
  currentSourceKey = null
  currentSourceParts = null
}

function handleMessage(event: MessageEvent<SectionWorkerResponse>): void {
  const msg = event.data
  if (!inFlight || msg.requestId !== inFlight.requestId) return
  const current = inFlight
  inFlight = null
  if (msg.type === 'result') {
    current.resolve({ status: 'ok', caps: msg.caps })
  } else {
    current.resolve({ status: 'error', error: new Error(msg.message) })
    // 失敗した状態を引きずらないよう、次回は新しい Worker でやり直す。
    disposeWorker('断面 Worker を再作成しました')
  }
  flushQueued()
}

function getWorker(): Worker {
  if (worker) return worker
  const next = new Worker(new URL('../workers/section.worker.ts', import.meta.url), {
    type: 'module',
  })
  next.onmessage = handleMessage
  next.onerror = () => {
    disposeWorker('断面 Worker でエラーが発生しました')
  }
  worker = next
  sentSourceKey = null
  postSource(next)
  return next
}

function send(request: CutRequest): void {
  if (currentSourceKey === null || !currentSourceParts || currentSourceKey !== request.sourceKey) {
    request.resolve({ status: 'stale' })
    return
  }
  const target = getWorker()
  if (sentSourceKey !== request.sourceKey) postSource(target)
  inFlight = { requestId: request.requestId, resolve: request.resolve }
  const message: SectionWorkerRequest = {
    type: 'cut',
    requestId: request.requestId,
    sourceKey: request.sourceKey,
    t: request.t,
    keep: request.keep,
  }
  target.postMessage(message)
}

function flushQueued(): void {
  const next = queued
  if (!next) return
  queued = null
  send(next)
}

/** 断面の元メッシュを設定する。同じキーなら送信済みの Manifold を再利用する。 */
export function setSectionSource(key: number, parts: SectionSourcePart[]): void {
  if (currentSourceKey === key) return
  currentSourceKey = key
  currentSourceParts = parts
  if (queued) {
    queued.resolve({ status: 'stale' })
    queued = null
  }
  if (worker) postSource(worker)
}

/** 断面の元メッシュを破棄する（断面オフ・形状更新時）。 */
export function clearSectionSource(): void {
  if (currentSourceKey === null) return
  currentSourceKey = null
  currentSourceParts = null
  if (queued) {
    queued.resolve({ status: 'stale' })
    queued = null
  }
  if (worker) postSource(worker)
}

/**
 * 断面位置 t（0..1）と残す側を Worker に渡し、切断結果を受け取る。
 * 実行中に呼ばれた分は最新 1 件だけが実行され、古い要求は stale で解決される。
 */
export function cutSection(
  sourceKey: number,
  t: number,
  keep: 'min' | 'max',
): Promise<SectionCutResult> {
  return new Promise((resolve) => {
    if (currentSourceKey === null || currentSourceKey !== sourceKey) {
      resolve({ status: 'stale' })
      return
    }
    if (queued) queued.resolve({ status: 'stale' })
    const request: CutRequest = { requestId: nextRequestId++, sourceKey, t, keep, resolve }
    if (inFlight) {
      queued = request
      return
    }
    send(request)
  })
}
