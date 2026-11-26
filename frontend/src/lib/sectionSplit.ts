import type { RawMesh } from '@machimoki/core'

/**
 * 切断済みメッシュをキャップ面（cut）とそれ以外（body）に分割する。
 * 3頂点すべてが切断平面上にある三角形をキャップ面とみなす。
 * float32誤差を考慮し、ε = 1e-6 * max(1, |offset|) で判定する。
 */
export function splitSectionMesh(
  mesh: RawMesh,
  axis: 'x' | 'z',
  offset: number,
): { cut: RawMesh; body: RawMesh } {
  const coordIndex = axis === 'x' ? 0 : 2
  const eps = 1e-6 * Math.max(1, Math.abs(offset))
  const pos = mesh.positions
  const idx = mesh.indices
  const cutIndexList: number[] = []
  const bodyIndexList: number[] = []
  for (let t = 0; t < idx.length; t += 3) {
    const a = idx[t]
    const b = idx[t + 1]
    const c = idx[t + 2]
    const onPlane =
      Math.abs(pos[a * 3 + coordIndex] - offset) < eps &&
      Math.abs(pos[b * 3 + coordIndex] - offset) < eps &&
      Math.abs(pos[c * 3 + coordIndex] - offset) < eps
    if (onPlane) {
      cutIndexList.push(a, b, c)
    } else {
      bodyIndexList.push(a, b, c)
    }
  }
  // 参照頂点だけ詰め直して2つのメッシュにする。
  const compact = (indexList: number[]): RawMesh => {
    const remap = new Map<number, number>()
    const positions: number[] = []
    const indices = new Uint32Array(indexList.length)
    for (let i = 0; i < indexList.length; i++) {
      const vi = indexList[i]
      let ni = remap.get(vi)
      if (ni === undefined) {
        ni = positions.length / 3
        remap.set(vi, ni)
        positions.push(pos[vi * 3], pos[vi * 3 + 1], pos[vi * 3 + 2])
      }
      indices[i] = ni
    }
    return { positions: new Float32Array(positions), indices }
  }
  return { cut: compact(cutIndexList), body: compact(bodyIndexList) }
}
