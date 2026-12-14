import type { RawMesh } from './types.js'
import { cyclicTriangleKey } from './manifoldOps.js'

/**
 * プレビュー用に、座標が完全一致する同じ向きの三角形を1枚に間引く。
 *
 * 2025年度の PLATEAU LOD4 は同一面を2枚持つことがあり、最終メッシュでも
 * 同位置の面が重なって z-fighting する。書き出し側は水密性を保つため触らず、
 * 表示だけ重複を落とす。逆向きのペア（両面シート）は残す。
 * 頂点配列は変更しないため、shellDirs などの属性もそのまま使える。
 */
export function dedupeCoincidentTriangles(mesh: RawMesh): RawMesh {
  if (mesh.indices.length === 0) return mesh
  const vertexCount = mesh.positions.length / 3
  const coordIds = new Uint32Array(vertexCount)
  const idsByCoord = new Map<string, number>()
  for (let i = 0; i < vertexCount; i++) {
    const offset = i * 3
    const key = `${mesh.positions[offset]},${mesh.positions[offset + 1]},${mesh.positions[offset + 2]}`
    let id = idsByCoord.get(key)
    if (id === undefined) {
      id = idsByCoord.size
      idsByCoord.set(key, id)
    }
    coordIds[i] = id
  }
  const seen = new Set<string>()
  const indices: number[] = []
  for (let i = 0; i < mesh.indices.length; i += 3) {
    const a = mesh.indices[i]
    const b = mesh.indices[i + 1]
    const c = mesh.indices[i + 2]
    const key = cyclicTriangleKey(coordIds[a], coordIds[b], coordIds[c])
    if (seen.has(key)) continue
    seen.add(key)
    indices.push(a, b, c)
  }
  if (indices.length === mesh.indices.length) return mesh
  return { ...mesh, indices: new Uint32Array(indices) }
}
