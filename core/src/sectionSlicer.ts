/**
 * 断面表示用のスライサ。メッシュを回転して Manifold を一度だけ作り、
 * 指定位置の切断面（キャップ）だけを返す。
 *
 * 残す側の本体は描画側が頂点シェーダーでクリップするため、ここでは
 * 毎回の trimByPlane（重い）を行わず、CrossSection の輪郭だけを取り出す。
 */

import { getManifoldModule } from 'manifold-3d/lib/wasm.js'
import type { Manifold, Vec3 } from 'manifold-3d'

import { createManifoldFromMesh } from './manifoldOps.js'
import type { RawMesh } from './types.js'

export interface SectionSlicer {
  /**
   * 各パーツを自分の X 範囲に対する相対位置 t (0..1) で切断し、切断面（キャップ）を
   * パーツ順で返す。座標は元メッシュと同じ系で、法線は残す側（消える側）を向く。
   * 残す側が空、または断面積が 0 のパーツは null。
   */
  slice(t: number, keep: 'min' | 'max'): (RawMesh | null)[]
  /** 保持している Manifold を解放する。以降 slice を呼ぶと例外。 */
  dispose(): void
}

interface Part {
  manifold: Manifold
  minX: number
  maxX: number
}

/** キャップ三角形化の許容誤差（メッシュ単位）。 */
const CAP_EPSILON = 1e-6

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

/**
 * z 軸でスライスすると元メッシュの x 断面が取れるよう座標を回転する。
 * (x, y, z) -> (y, z, x) は右手系を保つ（三角形の巻き方向が変わらない）。
 */
function rotateForSlice(mesh: RawMesh): RawMesh {
  const src = mesh.positions
  const positions = new Float32Array(src.length)
  for (let i = 0; i < src.length; i += 3) {
    positions[i] = src[i + 1]
    positions[i + 1] = src[i + 2]
    positions[i + 2] = src[i]
  }
  return { positions, indices: mesh.indices }
}

/**
 * 輪郭（u,v は元メッシュの y,z）を x=offset のキャップメッシュにする。
 * keep='max' は切断面の法線を -x 側へ向けるため三角形を逆巻きにする。
 */
function buildCap(
  polygons: [number, number][][],
  triangles: Vec3[],
  offset: number,
  keep: 'min' | 'max',
): RawMesh {
  const points = polygons.flat()
  const positions = new Float32Array(points.length * 3)
  for (let i = 0; i < points.length; i++) {
    positions[i * 3] = offset
    positions[i * 3 + 1] = points[i][0]
    positions[i * 3 + 2] = points[i][1]
  }
  const indices = new Uint32Array(triangles.length * 3)
  for (let i = 0; i < triangles.length; i++) {
    const [a, b, c] = triangles[i]
    indices[i * 3] = a
    indices[i * 3 + 1] = keep === 'max' ? c : b
    indices[i * 3 + 2] = keep === 'max' ? b : c
  }
  return { positions, indices }
}

/** 各メッシュの Manifold を保持するスライサを作る（作成は1回だけ）。 */
export async function createSectionSlicer(meshes: RawMesh[]): Promise<SectionSlicer> {
  const { triangulate } = await getManifoldModule()
  const parts: Part[] = []
  try {
    for (const mesh of meshes) {
      const { min, max } = xRange(mesh)
      parts.push({
        manifold: await createManifoldFromMesh(rotateForSlice(mesh)),
        minX: min,
        maxX: max,
      })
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
        // 残す側が空になる端では切断面も存在しない。
        if (keep === 'max' ? offset >= part.maxX : offset <= part.minX) return null
        const crossSection = part.manifold.slice(offset)
        try {
          if (!(crossSection.area() > 0)) return null
          const polygons = crossSection.toPolygons()
          if (polygons.length === 0) return null
          const triangles = triangulate(polygons, CAP_EPSILON)
          if (triangles.length === 0) return null
          return buildCap(polygons, triangles, offset, keep)
        } finally {
          crossSection.delete()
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
