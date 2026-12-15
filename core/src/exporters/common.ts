import type { RawMesh, UpAxis } from '../types.js'

/** 既存 3MF/STL 以外の追加メッシュエクスポート形式。 */
export const MESH_EXPORT_FORMATS = [
  'glb',
  'fbx',
  'obj',
  'dae',
  'ply',
  'dxf',
  'ifc',
  'step',
] as const

export type MeshExportFormat = (typeof MESH_EXPORT_FORMATS)[number]

export function isMeshExportFormat(value: string): value is MeshExportFormat {
  return (MESH_EXPORT_FORMATS as readonly string[]).includes(value)
}

/** 形式ごとの拡張子（3mf/stl/machimoki を含む）。 */
export function exportExtension(format: string): string {
  if (format === 'machimoki') return 'machimoki'
  if (format === '3mf' || format === 'stl') return format
  if (isMeshExportFormat(format)) return format
  return 'bin'
}

export function isMeshFormat(format: string): format is MeshExportFormat {
  return isMeshExportFormat(format)
}

export function isValidateableFormat(format: string): format is '3mf' | 'stl' {
  return format === '3mf' || format === 'stl'
}

/** ブラウザのダウンロード・API 応答で使う MIME。 */
export function exportMimeType(format: string): string {
  switch (format) {
    case '3mf':
      return 'model/3mf'
    case 'stl':
      return 'model/stl'
    case 'glb':
      return 'model/gltf-binary'
    case 'fbx':
      return 'application/octet-stream'
    case 'obj':
      return 'model/obj'
    case 'dae':
      return 'model/vnd.collada+xml'
    case 'ply':
      return 'model/ply'
    case 'dxf':
      return 'image/vnd.dxf'
    case 'ifc':
      return 'application/x-ifc'
    case 'step':
      return 'model/step'
    default:
      return 'application/octet-stream'
  }
}

/** 3MF の assignTriangleColors と同じ形の三角形色分け。 */
export interface MeshColorAssignment {
  palette: string[]
  perTriangle: Uint8Array
}

export interface MeshExportOptions {
  /** 新形式はメートル単位で出力する。GLB は仕様上 Y-up 固定。 */
  upAxis?: UpAxis
  colors?: MeshColorAssignment
  name?: string
}

export interface RGB {
  r: number
  g: number
  b: number
}

export function parseHexColor(hex: string): RGB {
  let value = hex.trim()
  if (value.startsWith('#')) value = value.slice(1)
  if (value.length === 3) {
    value = value[0] + value[0] + value[1] + value[1] + value[2] + value[2]
  }
  if (!/^[0-9a-fA-F]{6}$/.test(value)) return { r: 255, g: 255, b: 255 }
  const n = Number.parseInt(value, 16)
  return { r: (n >> 16) & 0xff, g: (n >> 8) & 0xff, b: n & 0xff }
}

/** sRGB 0..255 → 0..1 のリニア値（glTF/COLLADA/FBX の色指定向け）。 */
export function srgbToLinear(channel: number): number {
  const c = Math.min(255, Math.max(0, channel)) / 255
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
}

export interface ResolvedMeshColors {
  palette: RGB[]
  perTriangle: Uint8Array | null
  colorAt(triangleIndex: number): RGB
}

export function resolveMeshColors(
  _mesh: RawMesh,
  colors?: MeshColorAssignment | null,
): ResolvedMeshColors {
  const palette: RGB[] =
    colors && colors.palette.length > 0
      ? colors.palette.map(parseHexColor)
      : [{ r: 255, g: 255, b: 255 }]
  const perTriangle = colors?.perTriangle ?? null
  const fallback = palette[0]
  if (!perTriangle) {
    return { palette, perTriangle: null, colorAt: () => fallback }
  }
  return {
    palette,
    perTriangle,
    colorAt: (tri) => {
      const idx = tri < perTriangle.length ? perTriangle[tri] : 0
      return palette[idx] ?? fallback
    },
  }
}

/** engine 座標 (x=東, y=上, z=南) を指定の up-axis に変換した新しい配列を返す。 */
export function positionsForUpAxis(positions: Float32Array, upAxis: UpAxis): Float32Array {
  if (upAxis === 'y-up') return positions
  const out = new Float32Array(positions.length)
  for (let i = 0; i < positions.length; i += 3) {
    out[i] = positions[i]
    out[i + 1] = -positions[i + 2]
    out[i + 2] = positions[i + 1]
  }
  return out
}

export function triangleNormal(
  positions: Float32Array,
  ia: number,
  ib: number,
  ic: number,
): [number, number, number] {
  const ax = positions[ia * 3]
  const ay = positions[ia * 3 + 1]
  const az = positions[ia * 3 + 2]
  const bx = positions[ib * 3]
  const by = positions[ib * 3 + 1]
  const bz = positions[ib * 3 + 2]
  const cx = positions[ic * 3]
  const cy = positions[ic * 3 + 1]
  const cz = positions[ic * 3 + 2]
  const ux = bx - ax
  const uy = by - ay
  const uz = bz - az
  const vx = cx - ax
  const vy = cy - ay
  const vz = cz - az
  let nx = uy * vz - uz * vy
  let ny = uz * vx - ux * vz
  let nz = ux * vy - uy * vx
  const len = Math.hypot(nx, ny, nz)
  if (len > 1e-20) {
    nx /= len
    ny /= len
    nz /= len
  } else {
    nx = 0
    ny = 0
    nz = 1
  }
  return [nx, ny, nz]
}

/** テキスト形式向けの数値整形（指数なし・最大 digits 桁）。 */
export function formatNumber(value: number, digits = 6): string {
  if (!Number.isFinite(value)) return '0'
  const rounded = Number(value.toFixed(digits))
  if (Object.is(rounded, -0) || rounded === 0) return '0'
  return String(rounded)
}

/** STEP は REAL に小数点を要求するため常に小数点付きにする。 */
export function formatStepReal(value: number, digits = 6): string {
  if (!Number.isFinite(value)) return '0.'
  let text = formatNumber(value, digits)
  if (text.includes('e') || text.includes('E')) {
    return Number(value)
      .toPrecision(12)
      .replace(/e([+-]?\d+)/i, 'E$1')
      .replace(/^([^.]*)(E|$)/, '$1.$2')
  }
  if (!text.includes('.')) text += '.'
  return text
}

export function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

export function escapeObjName(value: string): string {
  return value.replace(/\s+/g, '_')
}

/** IFC の GlobalId 用の 22 文字 ID を決定的に生成する。 */
const IFC_GUID_ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz_$'
export function ifcGuid(seed: string): string {
  // 128bit の決定的ハッシュを作り、IFC の 22 文字 base64（先頭は 2bit）へ変換する。
  let h1 = 0x811c9dc5
  let h2 = 0x12345678
  for (let i = 0; i < seed.length; i++) {
    const code = seed.charCodeAt(i)
    h1 = Math.imul(h1 ^ code, 0x01000193) >>> 0
    h2 = (Math.imul(h2 ^ code, 0x85ebca6b) + h1) >>> 0
  }
  const limbs = [
    h1,
    h2,
    (Math.imul(h1 ^ 0x9e3779b9, 0x85ebca6b) + h2) >>> 0,
    (Math.imul(h2 ^ 0xc2b2ae35, 0x27d4eb2f) + h1) >>> 0,
  ]
  let out = ''
  for (let i = 0; i < 22; i++) {
    out += IFC_GUID_ALPHABET[limbs[0] & 63]
    for (let j = 0; j < 4; j++) {
      const next = j < 3 ? limbs[j + 1] : 0
      limbs[j] = (limbs[j] >>> 6) | ((next & 63) << 26)
    }
  }
  return out.split('').reverse().join('')
}

/** UTF-8 文字列を Uint8Array にする。 */
export function encodeUtf8(text: string): Uint8Array {
  return new TextEncoder().encode(text)
}

/** 文字列を Uint8Array 配列に結合する。 */
export function concatBytes(parts: Uint8Array[]): Uint8Array {
  let total = 0
  for (const part of parts) total += part.length
  const out = new Uint8Array(total)
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}
