import type { RawMesh } from '../types.js'
import {
  type MeshExportOptions,
  encodeUtf8,
  formatNumber,
  positionsForUpAxis,
  resolveMeshColors,
} from './common.js'

/** RGB から既定の AutoCAD Color Index（基本 14 色）へ最近傍で丸める。 */
function approximateAci(r: number, g: number, b: number): number {
  const palette: Array<[number, number, number, number]> = [
    [1, 255, 0, 0],
    [2, 255, 255, 0],
    [3, 0, 255, 0],
    [4, 0, 255, 255],
    [5, 0, 0, 255],
    [6, 255, 0, 255],
    [7, 255, 255, 255],
    [8, 128, 128, 128],
    [9, 192, 192, 192],
    [30, 255, 127, 0],
    [140, 0, 63, 127],
    [130, 0, 127, 255],
    [90, 0, 127, 0],
    [40, 127, 63, 0],
  ]
  let best = 7
  let bestDist = Number.POSITIVE_INFINITY
  for (const [aci, pr, pg, pb] of palette) {
    const d = (r - pr) ** 2 + (g - pg) ** 2 + (b - pb) ** 2
    if (d < bestDist) {
      bestDist = d
      best = aci
    }
  }
  return best
}

/**
 * DXF R12 (AC1009) ASCII。3DFACE の三角形で出力し、レイヤーを色ごとに分ける。
 * 座標はメートル（既定 z-up）。CAD で面として編集できる。
 */
export function exportDXF(mesh: RawMesh, options: MeshExportOptions = {}): Uint8Array {
  const upAxis = options.upAxis ?? 'z-up'
  const positions = positionsForUpAxis(mesh.positions, upAxis)
  const indices = mesh.indices
  const triCount = Math.floor(indices.length / 3)
  const colors = resolveMeshColors(mesh, options.colors)

  const usedColors = new Set<number>()
  for (let t = 0; t < triCount; t++) {
    const raw = colors.perTriangle ? (colors.perTriangle[t] ?? 0) : 0
    usedColors.add(raw < colors.palette.length ? raw : 0)
  }
  const colorIndices = [...usedColors].sort((a, b) => a - b)

  let minX = Number.POSITIVE_INFINITY
  let minY = Number.POSITIVE_INFINITY
  let minZ = Number.POSITIVE_INFINITY
  let maxX = Number.NEGATIVE_INFINITY
  let maxY = Number.NEGATIVE_INFINITY
  let maxZ = Number.NEGATIVE_INFINITY
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i]
    const y = positions[i + 1]
    const z = positions[i + 2]
    if (x < minX) minX = x
    if (y < minY) minY = y
    if (z < minZ) minZ = z
    if (x > maxX) maxX = x
    if (y > maxY) maxY = y
    if (z > maxZ) maxZ = z
  }
  if (!Number.isFinite(minX)) {
    minX = minY = minZ = maxX = maxY = maxZ = 0
  }

  const parts: string[] = []
  const push = (...lines: Array<string | number>) => {
    for (const line of lines) parts.push(String(line))
  }

  push(0, 'SECTION', 2, 'HEADER')
  push(9, '$ACADVER', 1, 'AC1009')
  push(9, '$INSBASE', 10, '0.0', 20, '0.0', 30, '0.0')
  push(9, '$EXTMIN', 10, formatNumber(minX), 20, formatNumber(minY), 30, formatNumber(minZ))
  push(9, '$EXTMAX', 10, formatNumber(maxX), 20, formatNumber(maxY), 30, formatNumber(maxZ))
  push(0, 'ENDSEC')

  push(0, 'SECTION', 2, 'TABLES')
  push(0, 'TABLE', 2, 'LAYER', 70, colorIndices.length)
  for (const colorIndex of colorIndices) {
    const rgb = colors.palette[colorIndex] ?? { r: 255, g: 255, b: 255 }
    push(
      0,
      'LAYER',
      2,
      `MACHIMOKI_${colorIndex}`,
      70,
      0,
      62,
      approximateAci(rgb.r, rgb.g, rgb.b),
      6,
      'CONTINUOUS',
    )
  }
  push(0, 'ENDTAB', 0, 'ENDSEC')

  push(0, 'SECTION', 2, 'ENTITIES')
  for (let t = 0; t < triCount; t++) {
    const raw = colors.perTriangle ? (colors.perTriangle[t] ?? 0) : 0
    const key = raw < colors.palette.length ? raw : 0
    const ia = indices[t * 3]
    const ib = indices[t * 3 + 1]
    const ic = indices[t * 3 + 2]
    const ax = formatNumber(positions[ia * 3])
    const ay = formatNumber(positions[ia * 3 + 1])
    const az = formatNumber(positions[ia * 3 + 2])
    const bx = formatNumber(positions[ib * 3])
    const by = formatNumber(positions[ib * 3 + 1])
    const bz = formatNumber(positions[ib * 3 + 2])
    const cx = formatNumber(positions[ic * 3])
    const cy = formatNumber(positions[ic * 3 + 1])
    const cz = formatNumber(positions[ic * 3 + 2])
    push(
      0,
      '3DFACE',
      8,
      `MACHIMOKI_${key}`,
      10,
      ax,
      20,
      ay,
      30,
      az,
      11,
      bx,
      21,
      by,
      31,
      bz,
      12,
      cx,
      22,
      cy,
      32,
      cz,
      13,
      cx,
      23,
      cy,
      33,
      cz,
      70,
      0,
    )
  }
  push(0, 'ENDSEC', 0, 'EOF')
  return encodeUtf8(`${parts.join('\n')}\n`)
}
