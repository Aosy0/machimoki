/**
 * 断面表示用のスライサ。メッシュから Manifold を一度だけ作り、
 * スライダー操作のたびに trimByPlane で切断する（毎回の再構築を避ける）。
 */

import type { Manifold } from 'manifold-3d'

import { createManifoldFromMesh } from './manifoldOps.js'
import type { RawMesh } from './types.js'

export interface SectionSlice {
  /** 切断して残った閉じたメッシュ（元メッシュと同じ座標系）。 */
  mesh: RawMesh
  /** 切断に使った平面の座標（キャップ面の判定に使う）。 */
  offset: number
}

export interface SectionSlicer {
  /**
   * 各パーツを自分の X 範囲に対する相対位置 t (0..1) で切断し、
   * keep 側に残ったメッシュをパーツ順で返す。空のパーツは null。
   */
  slice(t: number, keep: 'min' | 'max'): (SectionSlice | null)[]
  /** 保持している Manifold を解放する。以降 slice を呼ぶと例外。 */
  dispose(): void
}

interface Part {
  manifold: Manifold
  minX: number
  maxX: number
}

function xRange(mesh: RawMesh): { min: number; max: number } {
  let min = Infinity
  let max = -Infinity
  const pos = mesh.positions
  for (let i = 0; i < pos.length; i += 3) {
    const x = pos[i]
    if (x < min) min = x
    if (x > max) max = x
  }
  return { min, max }
}

/** 各メッシュの Manifold を保持するスライサを作る（作成は1回だけ）。 */
export async function createSectionSlicer(meshes: RawMesh[]): Promise<SectionSlicer> {
  const parts: Part[] = []
  try {
    for (const mesh of meshes) {
      const { min, max } = xRange(mesh)
      parts.push({ manifold: await createManifoldFromMesh(mesh), minX: min, maxX: max })
    }
  } catch (error) {
    for (const part of parts) part.manifold.delete()
    throw error
  }
  let disposed = false
  return {
    slice(t, keep) {
      if (disposed) throw new Error('断面スライサは破棄済みです')
      if (!Number.isFinite(t)) return parts.map(() => null)
      const ratio = Math.min(1, Math.max(0, t))
      return parts.map((part) => {
        const width = part.maxX - part.minX
        if (!(width > 0)) return null
        const offset = part.minX + ratio * width
        const trimmed =
          keep === 'max'
            ? part.manifold.trimByPlane([1, 0, 0], offset)
            : part.manifold.trimByPlane([-1, 0, 0], -offset)
        try {
          if (!(trimmed.volume() > 0)) return null
          const raw = trimmed.getMesh()
          if (raw.vertProperties.length === 0 || raw.triVerts.length === 0) return null
          return {
            mesh: {
              positions: new Float32Array(raw.vertProperties),
              indices: new Uint32Array(raw.triVerts),
            },
            offset,
          }
        } finally {
          trimmed.delete()
        }
      })
    },
    dispose() {
      if (disposed) return
      disposed = true
      for (const part of parts) part.manifold.delete()
      parts.length = 0
    },
  }
}
