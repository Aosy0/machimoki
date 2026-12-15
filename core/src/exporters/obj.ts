import type { RawMesh } from '../types.js'
import {
  type MeshExportOptions,
  escapeObjName,
  formatNumber,
  positionsForUpAxis,
  triangleNormal,
} from './common.js'
import { encodeUtf8 } from './common.js'

/**
 * Wavefront OBJ（ASCII、メートル）。面法線は三角形ごとに出力するフラットシェーディング。
 * OBJ 単体では色を持てないため色は出力しない（必要なら MTL を別途）。
 */
export function exportOBJ(mesh: RawMesh, options: MeshExportOptions = {}): Uint8Array {
  const upAxis = options.upAxis ?? 'z-up'
  const positions = positionsForUpAxis(mesh.positions, upAxis)
  const indices = mesh.indices
  const triCount = Math.floor(indices.length / 3)
  const lines: string[] = ['# machimoki', `o ${escapeObjName(options.name ?? 'machimoki')}`]
  for (let i = 0; i < positions.length; i += 3) {
    lines.push(
      `v ${formatNumber(positions[i])} ${formatNumber(positions[i + 1])} ${formatNumber(positions[i + 2])}`,
    )
  }
  const normals: string[] = []
  const faces: string[] = []
  for (let t = 0; t < triCount; t++) {
    const ia = indices[t * 3]
    const ib = indices[t * 3 + 1]
    const ic = indices[t * 3 + 2]
    const n = triangleNormal(positions, ia, ib, ic)
    normals.push(`vn ${formatNumber(n[0])} ${formatNumber(n[1])} ${formatNumber(n[2])}`)
    const a = ia + 1
    const b = ib + 1
    const c = ic + 1
    const ni = t + 1
    faces.push(`f ${a}//${ni} ${b}//${ni} ${c}//${ni}`)
  }
  lines.push(...normals, 's off', ...faces)
  return encodeUtf8(`${lines.join('\n')}\n`)
}
