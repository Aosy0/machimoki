import { setWasmUrl } from 'manifold-3d/lib/wasm.js'
import wasmUrl from 'manifold-3d/manifold.wasm?url'
import { createSectionSlicer, type SectionSlicer } from '../../../core/src/sectionSlicer.ts'
import type { RawMesh } from '../../../core/src/types.ts'
import { splitSectionMesh } from '../lib/sectionSplit'

// メインスレッドの manifoldRuntime と同じ理由で WASM URL を明示する。
setWasmUrl(wasmUrl)

export interface SectionSourcePart {
  id: string
  mesh: RawMesh
  /** 表示時の X 方向オフセット（分割表示のギャップ）。 */
  offsetX: number
  /** 表示時の Y 方向オフセット（高さ合わせ）。 */
  offsetY: number
}

export interface SectionCutPart {
  id: string
  /** 断面の奥側（表示用）。座標は表示オフセット込み。 */
  body: RawMesh | null
  /** 断面の切断面（ハッチ表示用）。座標は表示オフセット込み。 */
  cut: RawMesh | null
}

export type SectionWorkerRequest =
  | { type: 'source'; sourceKey: number; parts: SectionSourcePart[] }
  | { type: 'clear' }
  | { type: 'cut'; requestId: number; sourceKey: number; t: number; keep: 'min' | 'max' }

export type SectionWorkerResponse =
  | { type: 'result'; requestId: number; parts: SectionCutPart[] }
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
    const slices = activeSlicer.slice(msg.t, msg.keep)
    const parts: SectionCutPart[] = []
    const transfer: Transferable[] = []
    for (let i = 0; i < sourceParts.length; i++) {
      const part = sourceParts[i]
      const slice = slices[i]
      if (!slice) {
        parts.push({ id: part.id, body: null, cut: null })
        continue
      }
      const { cut: sectionCut, body } = splitSectionMesh(slice.mesh, 'x', slice.offset)
      // 切断面だけでなく本体にも表示オフセットを焼き込む（両方そろえないと
      // 分割表示の位置に載らず、2パーツの本体が中央で重なる）。
      bakeOffset(sectionCut, part.offsetX, part.offsetY)
      bakeOffset(body, part.offsetX, part.offsetY)
      const cutMesh = sectionCut.indices.length > 0 ? sectionCut : null
      const bodyMesh = body.indices.length > 0 ? body : null
      if (cutMesh) transfer.push(cutMesh.positions.buffer, cutMesh.indices.buffer)
      if (bodyMesh) transfer.push(bodyMesh.positions.buffer, bodyMesh.indices.buffer)
      parts.push({ id: part.id, body: bodyMesh, cut: cutMesh })
    }
    post({ type: 'result', requestId, parts }, transfer)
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
