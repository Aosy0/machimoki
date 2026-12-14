import { setWasmUrl } from 'manifold-3d/lib/wasm.js'
import wasmUrl from 'manifold-3d/manifold.wasm?url'
import engravingFontUrl from '../../../core/assets/MPLUS1p-Bold.ttf?url'
import { buildPrintableGeometryFromMeshes } from '../../../core/src/pipelineUtils.ts'
import { dedupeCoincidentTriangles } from '../../../core/src/previewDedupe.ts'
import { setEngravingFontProvider } from '../../../core/src/engraving/fontProvider.ts'
import {
  buildTerrainSlabFromSample,
  scaleTerrainSampleHeights,
  type TerrainSample,
} from '../../../core/src/terrainSample.ts'
import type { Bounds, ExportOptions, RawMesh } from '../../../core/src/types.ts'

setWasmUrl(wasmUrl)

// 刻印用フォント（M PLUS 1p Bold, SIL OFL 1.1）は刻印使用時だけ取得する。
setEngravingFontProvider(async () => {
  const response = await fetch(engravingFontUrl)
  if (!response.ok) throw new Error(`刻印フォントの取得に失敗しました: ${response.status}`)
  return response.arrayBuffer()
})

export type FinalShapeWorkerRequest = {
  type: 'build'
  requestId: number
  /** 建物データのキー。変わったときだけ buildingMeshes を送る。 */
  buildingKey: string
  /** 地形サンプル（高さグリッド）のキー。変わったときだけ terrainSample を送る。 */
  terrainKey: string
  /** buildingKey が変わったときだけ送られる建物メッシュ。 */
  buildingMeshes?: RawMesh[]
  /** undefined = 送信なし / null = 地形なし。 */
  terrainSample?: TerrainSample | null
  bounds: Bounds
  options: ExportOptions
  /** プレビュー専用の地形高さ倍率（エクスポートでは未設定で等倍） */
  terrainHeightScale?: number
}

export type FinalShapeWorkerResponse =
  | { type: 'progress'; requestId: number; progress: number; message: string }
  | {
      type: 'done'
      requestId: number
      /** エクスポート・保存用の元メッシュ（プレビュー用の間引きをしない） */
      mesh: RawMesh
      /** 表示用: 同座標・同向きの重複三角形を間引いたメッシュ */
      previewMesh: RawMesh
      warnings: string[]
      /** 分割エクスポート用のスケール済み地形スラブ（地形なしは null） */
      terrainMesh: RawMesh | null
      /** 分割時の 2 パーツ（分割時のみ。プレビューの左右表示用） */
      split?: { frame: RawMesh; buildings: RawMesh }
      /** 表示用の分割パーツ（元の split を間引いたもの） */
      previewSplit?: { frame: RawMesh; buildings: RawMesh }
      timings?: Record<string, number>
    }
  | { type: 'error'; requestId: number; message: string }

// Worker 内に保持する入力データ。建物と地形サンプルは別キーで管理し、
// 変わった方だけ再送してもらう（厚み変更ではサンプルを送り直さない）。
let storedBuildingKey: string | null = null
let storedBuildingMeshes: RawMesh[] | null = null
let storedTerrainKey: string | null = null
let storedTerrainSample: TerrainSample | null = null

self.onmessage = async (e: MessageEvent<FinalShapeWorkerRequest>) => {
  const msg = e.data
  if (msg.type !== 'build') return
  const { requestId, buildingKey, terrainKey, bounds, options } = msg
  const post = (message: FinalShapeWorkerResponse): void => {
    ;(self as unknown as { postMessage: (msg: unknown) => void }).postMessage(message)
  }
  try {
    if (msg.buildingMeshes) {
      storedBuildingKey = buildingKey
      storedBuildingMeshes = msg.buildingMeshes
    }
    if (msg.terrainSample !== undefined) {
      storedTerrainKey = terrainKey
      storedTerrainSample = msg.terrainSample
    }
    if (storedBuildingKey !== buildingKey || storedBuildingMeshes === null) {
      throw new Error('最終形状の建物データセットが設定されていません')
    }
    if (storedTerrainKey !== terrainKey) {
      throw new Error('最終形状の地形データセットが設定されていません')
    }
    post({ type: 'progress', requestId, progress: 55, message: '最終形状: WASM初期化中…' })
    // 高さグリッドは保持済みのため、厚み・flattenBottom の変更ではスラブ構築のみ行う。
    let terrainMesh: RawMesh | null = null
    let terrainSlabMs = 0
    if (storedTerrainSample) {
      const slabStart = performance.now()
      const scale = options.scale ?? 1
      const thicknessMeters = options.terrainThickness / (scale * 1000)
      const sampleForSlab =
        msg.terrainHeightScale && msg.terrainHeightScale !== 1
          ? scaleTerrainSampleHeights(storedTerrainSample, msg.terrainHeightScale)
          : storedTerrainSample
      terrainMesh = buildTerrainSlabFromSample(
        sampleForSlab,
        thicknessMeters,
        options.flattenBottom,
      )
      terrainSlabMs = performance.now() - slabStart
    }
    // エクスポートと同一の形状生成処理（シリアライズはしない）
    const result = await buildPrintableGeometryFromMeshes(
      storedBuildingMeshes,
      terrainMesh,
      bounds,
      options,
      (progress, message) => {
        // 最終形状の表示は 55% から始まるため、生成進捗を 55–99% に写像する。
        post({ type: 'progress', requestId, progress: 55 + progress * 0.44, message })
      },
    )
    // 最終形状は同じ座標の面が重なって z-fighting するため、プレビューだけ間引く。
    // 元メッシュはエクスポート・保存用にそのまま返す（間引くと水密性が壊れる）。
    const previewMesh = dedupeCoincidentTriangles(result.mesh)
    const previewSplit = result.split
      ? {
          frame: dedupeCoincidentTriangles(result.split.frame),
          buildings: dedupeCoincidentTriangles(result.split.buildings),
        }
      : undefined
    post({
      type: 'done',
      requestId,
      mesh: result.mesh,
      previewMesh,
      warnings: result.warnings,
      terrainMesh: result.terrainMesh,
      split: result.split,
      previewSplit,
      timings: { ...result.timings, terrainSlab: terrainSlabMs },
    })
  } catch (err) {
    post({
      type: 'error',
      requestId,
      message: err instanceof Error ? err.message : String(err),
    })
  }
}
