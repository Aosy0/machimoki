import { setWasmUrl } from 'manifold-3d/lib/wasm.js'
import wasmUrl from 'manifold-3d/manifold.wasm?url'
import { createSectionSlicer, type SectionSlicer } from '../../../core/src/sectionSlicer.ts'
import type { RawMesh } from '../../../core/src/types.ts'

// メインスレッドの manifoldRuntime と同じ理由で WASM URL を明示する。
setWasmUrl(wasmUrl)

export interface SectionSourcePart {
  mesh: RawMesh
  /** 表示時の X 方向オフセット（分割表示のギャップ）。 */
  offsetX: number
  /** 表示時の Y 方向オフセット（高さ合わせ）。 */
  offsetY: number
}

export type SectionWorkerRequest =
  | { type: 'source'; sourceKey: number; parts: SectionSourcePart[] }
  | { type: 'clear' }
  | { type: 'cut'; requestId: number; sourceKey: number; t: number; keep: 'min' | 'max' }

export type SectionWorkerResponse =
  | {
      type: 'result'
      requestId: number
      /** パーツ順の切断面（表示オフセット焼込済み）。無いパーツは null。 */
      caps: (RawMesh | null)[]
    }
  | { type: 'error'; requestId: number; message: string }

// 断面の元メッシュ（表示中は分割パーツ、非分割は合体メッシュ1件）。
let sourceKey = -1
let sourceParts: SectionSourcePart[] = []
// 元メッシュのキーごとに Manifold を保持する（毎回の再構築を避ける）。
let slicer: SectionSlicer | null = null
let slicerKey = -1

function post(message: SectionWorkerResponse, transfer: Transferable[] = []): void {
  ;(
    self as unknown as { postMessage: (msg: unknown, transfer?: Transferable[]) => void }
  ).postMessage(message, transfer)
}

function disposeSlicer(): void {
  slicer?.dispose()
  slicer = null
  slicerKey = -1
}

async function getSlicer(key: number): Promise<SectionSlicer> {
  if (slicer && slicerKey === key) return slicer
  disposeSlicer()
  const next = await createSectionSlicer(sourceParts.map((part) => part.mesh))
  slicer = next
  slicerKey = key
  return next
}

/** メッシュ座標（x, y=高さ, z）に表示オフセットを焼き込む。 */
function bakeOffset(mesh: RawMesh, offsetX: number, offsetY: number): void {
  if (offsetX === 0 && offsetY === 0) return
  const positions = mesh.positions
  for (let i = 0; i + 1 < positions.length; i += 3) {
    positions[i] += offsetX
    positions[i + 1] += offsetY
  }
}

async function cut(msg: Extract<SectionWorkerRequest, { type: 'cut' }>): Promise<void> {
  const { requestId } = msg
  if (msg.sourceKey !== sourceKey) {
    post({ type: 'error', requestId, message: '断面の元メッシュが設定されていません' })
    return
  }
  try {
    const activeSlicer = await getSlicer(msg.sourceKey)
    const caps = activeSlicer.slice(msg.t, msg.keep)
    const transfer: Transferable[] = []
    for (let i = 0; i < caps.length; i++) {
      const cap = caps[i]
      if (!cap) continue
      // 切断面も表示位置に重ねる（本体と同じオフセットを焼き込む）。
      bakeOffset(cap, sourceParts[i].offsetX, sourceParts[i].offsetY)
      transfer.push(cap.positions.buffer, cap.indices.buffer)
    }
    post({ type: 'result', requestId, caps }, transfer)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    post({ type: 'error', requestId, message })
  }
}

// source と cut が交差しないよう、受信は到着順に直列処理する。
let queue: Promise<void> = Promise.resolve()

function handle(message: SectionWorkerRequest): Promise<void> {
  if (message.type === 'source') {
    disposeSlicer()
    sourceKey = message.sourceKey
    sourceParts = message.parts
    return Promise.resolve()
  }
  if (message.type === 'clear') {
    disposeSlicer()
    sourceKey = -1
    sourceParts = []
    return Promise.resolve()
  }
  return cut(message)
}

self.onmessage = (event: MessageEvent<SectionWorkerRequest>) => {
  const message = event.data
  queue = queue.catch(() => {}).then(() => handle(message))
}
