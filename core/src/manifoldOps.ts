/**
 * Manifold creation, boolean, and import/export operations.
 */

import { getManifoldModule } from 'manifold-3d/lib/wasm.js'
import { importManifold, cleanup as cleanupImportModel } from 'manifold-3d/lib/import-model.js'
import type { Manifold } from 'manifold-3d'
import { strToU8, zipSync } from 'fflate'

import { RawMesh, UpAxis } from './types.js'
import { parseSTL } from './stlParser.js'
import { writeBinarySTL } from './stlWriter.js'

async function getWasm() {
  return getManifoldModule()
}

/**
 * Convert positions from the internal engine frame (x=east, y=up, z=south)
 * to the requested up-axis for export:
 *  - 'y-up': identity (already Y-up)
 *  - 'z-up': (x, y, z) -> (x, -z, y) — a right-handed rotation about X that
 *    maps up (y) to z and south (z) to north (-y).
 */
export function transformForUpAxis(positions: Float32Array, upAxis: UpAxis): Float32Array {
  if (upAxis === 'y-up') return positions
  const transformed = new Float32Array(positions.length)
  for (let i = 0; i < positions.length; i += 3) {
    transformed[i] = positions[i]
    transformed[i + 1] = -positions[i + 2]
    transformed[i + 2] = positions[i + 1]
  }
  return transformed
}

const METERS_TO_MM = 1000
const MM_TO_METERS = 0.001

/**
 * Scale positions by a uniform factor (e.g. m → mm).
 */
function scalePositions(positions: Float32Array, factor: number): Float32Array {
  const scaled = new Float32Array(positions.length)
  for (let i = 0; i < positions.length; i++) {
    scaled[i] = positions[i] * factor
  }
  return scaled
}

function meshToRaw(manifoldMesh: { vertProperties: Float32Array; triVerts: Uint32Array }): RawMesh {
  return {
    positions: manifoldMesh.vertProperties,
    indices: manifoldMesh.triVerts,
  }
}

function rawToMeshOptions(mesh: RawMesh) {
  return {
    numProp: 3,
    vertProperties: mesh.positions,
    triVerts: mesh.indices,
  }
}

/**
 * 向きを保ったまま重複三角形を落とす上限。これを超えるメッシュは最終出力
 * （ブール演算後）とみなし、重複除去の走査コストを避ける。
 */
const MAX_TRIANGLES_FOR_DEDUPE = 200_000

/** 巡回順が同じ三角形を同一視するキー（逆向きの面は別物として残す）。 */
export function cyclicTriangleKey(a: number, b: number, c: number): string {
  const ab = a + ',' + b + ',' + c
  const bc = b + ',' + c + ',' + a
  const ca = c + ',' + a + ',' + b
  return ab < bc ? (ab < ca ? ab : ca) : bc < ca ? bc : ca
}

/**
 * 同じ向きの重複三角形を1枚に減らす。
 *
 * 2025年度の PLATEAU LOD4 GLB は同一三角形を2枚ずつ含み、しかも各面が
 * 別々の頂点を持つ。Mesh.merge() の統合対応表で重複頂点を同一視してから
 * 走査しないと、インデックス比較では取り除けない。逆向きのペア
 * （両面シート）は必要な位相なので、巡回順を保つキーで判定する。
 * 重複が無ければ null。
 */
function dedupeMergedMesh(mesh: {
  vertProperties: Float32Array
  triVerts: Uint32Array
  mergeFromVert: Uint32Array
  mergeToVert: Uint32Array
}): { positions: Float32Array; indices: Uint32Array } | null {
  if (mesh.triVerts.length / 3 > MAX_TRIANGLES_FOR_DEDUPE) return null
  const vertexCount = mesh.vertProperties.length / 3
  const parent = new Uint32Array(vertexCount)
  for (let i = 0; i < vertexCount; i++) parent[i] = i
  const find = (start: number): number => {
    let root = start
    while (parent[root] !== root) root = parent[root]
    let index = start
    while (parent[index] !== index) {
      const next = parent[index]
      parent[index] = root
      index = next
    }
    return root
  }
  const mergeFrom = mesh.mergeFromVert ?? []
  const mergeTo = mesh.mergeToVert ?? []
  for (let i = 0; i < mergeFrom.length; i++) {
    const a = find(mergeFrom[i])
    const b = find(mergeTo[i])
    if (a !== b) parent[b] = a
  }
  const remap = new Uint32Array(vertexCount)
  const rootToVertex = new Map<number, number>()
  const positions: number[] = []
  for (let i = 0; i < vertexCount; i++) {
    const root = find(i)
    let mapped = rootToVertex.get(root)
    if (mapped === undefined) {
      mapped = positions.length / 3
      rootToVertex.set(root, mapped)
      const offset = root * 3
      positions.push(
        mesh.vertProperties[offset],
        mesh.vertProperties[offset + 1],
        mesh.vertProperties[offset + 2],
      )
    }
    remap[i] = mapped
  }
  const seen = new Set<string>()
  const indices: number[] = []
  for (let i = 0; i < mesh.triVerts.length; i += 3) {
    const a = remap[mesh.triVerts[i]]
    const b = remap[mesh.triVerts[i + 1]]
    const c = remap[mesh.triVerts[i + 2]]
    const key = cyclicTriangleKey(a, b, c)
    if (seen.has(key)) continue
    seen.add(key)
    indices.push(a, b, c)
  }
  if (indices.length === mesh.triVerts.length) return null
  return { positions: new Float32Array(positions), indices: new Uint32Array(indices) }
}

/**
 * Create a Manifold from a RawMesh.
 */
export async function createManifoldFromMesh(mesh: RawMesh): Promise<Manifold> {
  const wasm = await getWasm()
  const { Manifold: ManifoldCtor, Mesh } = wasm
  const meshObj = new Mesh(rawToMeshOptions(mesh))
  // Merge coincident vertices so that STL-style unshared vertex data can
  // reconstruct a manifold solid.
  meshObj.merge()
  // 統合後のインデックスで重複面を落とす。重複頂点を持つ LOD4 GLB は
  // merge() 前のインデックス比較では重複を検出できない。
  const deduped = dedupeMergedMesh(meshObj)
  if (deduped) {
    // 重複面を残すと閉じるメッシュがあるが、元メッシュへ戻すと重なり合う
    // シェルが作られて z-fighting の原因になる。重複除去後の非多様体は
    // そのまま例外にして呼び出し側で扱う。
    const dedupedMesh = new Mesh({
      numProp: 3,
      vertProperties: deduped.positions,
      triVerts: deduped.indices,
    })
    dedupedMesh.merge()
    return new ManifoldCtor(dedupedMesh)
  }
  return new ManifoldCtor(meshObj)
}

/**
 * 空洞面（ボイド）の三角形に付ける originalID を1つ予約する。
 *
 * 予約した ID を持つ三角形は、その後のブール演算の結果でも runOriginalID で
 * 空洞の面として識別できる（プレビューのシェル厚み変形が使う）。
 */
export async function reserveVoidId(): Promise<number> {
  const wasm = await getWasm()
  return wasm.Manifold.reserveIDs(1)
}

/**
 * 全三角形が `originalId` 由来になるように RawMesh から Manifold を作る。
 * 通常の createManifoldFromMesh と同じく、重複頂点はマージする。
 */
export async function createManifoldFromMeshWithId(
  mesh: RawMesh,
  originalId: number,
): Promise<Manifold> {
  const wasm = await getWasm()
  const { Manifold: ManifoldCtor, Mesh } = wasm
  const meshObj = new Mesh({
    ...rawToMeshOptions(mesh),
    runIndex: new Uint32Array([0, mesh.indices.length]),
    runOriginalID: new Uint32Array([originalId]),
  })
  meshObj.merge()
  return new ManifoldCtor(meshObj)
}

/** 頂点ごとの面法線を「同じ面は1回だけ」で数えるための上限。 */
const MAX_SURFACE_BUCKETS = 1024

/**
 * `originalId` 由来の三角形（空洞面）が接する頂点に、シェル厚みを 1 増やした
 * ときの移動方向を書き込む（モデル座標・シェル厚みと同じ単位）。
 *
 * シェルが厚くなると空洞は内側（材料の外側法線の向き）へ縮む。平面の内部では
 * 法線1本、壁と天井の角では法線の和（90°なら正確なマイター）になる。同じ平面の
 * 三角形が何枚接しても1回だけ数える。
 *
 * 空洞面が無い場合は null。
 */
export function voidSurfaceDirections(
  mesh: {
    vertProperties: Float32Array
    triVerts: Uint32Array
    runIndex: Uint32Array
    runOriginalID: Uint32Array
  },
  originalId: number,
): Float32Array | null {
  const { vertProperties, triVerts, runIndex, runOriginalID } = mesh
  const vertCount = vertProperties.length / 3
  const triCount = triVerts.length / 3
  if (vertCount === 0 || triCount === 0) return null
  const dirs = new Float32Array(vertCount * 3)
  // 「頂点 × 面の向き」ごとに1回だけ加算する。
  const seen = new Set<number>()
  const bucketOf = new Map<string, number>()
  let found = false
  let run = 0
  for (let t = 0; t < triCount; t++) {
    // runIndex は triVerts の添字（三角形1つ = 3 要素）。
    while (run + 1 < runIndex.length && runIndex[run + 1] <= t * 3) run++
    if (runOriginalID[run] !== originalId) continue
    const ia = triVerts[t * 3]
    const ib = triVerts[t * 3 + 1]
    const ic = triVerts[t * 3 + 2]
    const a = ia * 3
    const b = ib * 3
    const c = ic * 3
    const abX = vertProperties[b] - vertProperties[a]
    const abY = vertProperties[b + 1] - vertProperties[a + 1]
    const abZ = vertProperties[b + 2] - vertProperties[a + 2]
    const acX = vertProperties[c] - vertProperties[a]
    const acY = vertProperties[c + 1] - vertProperties[a + 1]
    const acZ = vertProperties[c + 2] - vertProperties[a + 2]
    const nX = abY * acZ - abZ * acY
    const nY = abZ * acX - abX * acZ
    const nZ = abX * acY - abY * acX
    const len = Math.hypot(nX, nY, nZ)
    if (len === 0) continue
    // 天井・床（ほぼ水平な面）は鉛直方向へ、斜面の地形でも厚みの増分は鉛直。
    // 内壁は水平方向へ動く。
    let dX = 0
    let dY = 0
    let dZ = 0
    let key: string
    if (Math.abs(nY) > 0.5 * len) {
      dY = nY > 0 ? 1 : -1
      key = 'v'
    } else {
      const horizontal = Math.hypot(nX, nZ)
      dX = nX / horizontal
      dZ = nZ / horizontal
      key = `h${Math.round(dX * 1000)},${Math.round(dZ * 1000)}`
    }
    let bucket = bucketOf.get(key)
    if (bucket === undefined) {
      bucket = bucketOf.size
      bucketOf.set(key, bucket)
    }
    if (bucket >= MAX_SURFACE_BUCKETS) continue
    found = true
    for (const vertex of [ia, ib, ic]) {
      const mark = vertex * MAX_SURFACE_BUCKETS + bucket
      if (seen.has(mark)) continue
      seen.add(mark)
      dirs[vertex * 3] += dX
      dirs[vertex * 3 + 1] += dY
      dirs[vertex * 3 + 2] += dZ
    }
  }
  return found ? dirs : null
}

/**
 * Create a Manifold for each RawMesh and return their boolean union.
 */
export async function unionMeshes(meshes: RawMesh[]): Promise<Manifold> {
  if (meshes.length === 0) {
    throw new Error('Cannot compute union of empty mesh list')
  }
  const wasm = await getWasm()
  const manifolds: Manifold[] = []
  try {
    for (const mesh of meshes) {
      const meshObj = new wasm.Mesh(rawToMeshOptions(mesh))
      meshObj.merge()
      manifolds.push(new wasm.Manifold(meshObj))
    }
    return wasm.Manifold.union(manifolds)
  } catch (error) {
    for (const manifold of manifolds) {
      manifold.delete()
    }
    throw error
  }
}

/**
 * Union a list of existing Manifold solids in one batch.
 */
export async function unionManifolds(manifolds: Manifold[]): Promise<Manifold> {
  if (manifolds.length === 0) {
    throw new Error('Cannot union empty manifold list')
  }
  const wasm = await getWasm()
  return wasm.Manifold.union(manifolds)
}

/**
 * Remove negligible shell fragments left by boolean operations on the outer
 * perimeter (near-zero volume slivers that make validation report many shells).
 *
 * The threshold is relative to the total volume, so real parts of any size are
 * kept. The returned Manifold is new; the input is not modified. If more than
 * one shell survives they are unioned (still disjoint if they do not touch).
 * Sealed voids (negative-volume shells) are left untouched: unioning them would
 * fill the cavities, so an unmodified copy is returned. Throws when no shell
 * survives.
 */
export async function removeTinyShells(manifold: Manifold, ratio = 1e-5): Promise<Manifold> {
  const shells = manifold.decompose()
  if (shells.length === 0) {
    throw new Error('Shell cleanup failed: no shells')
  }
  const signedVolumes: number[] = []
  let totalVolume = 0
  for (const shell of shells) {
    const volume = shell.volume()
    signedVolumes.push(volume)
    totalVolume += Math.abs(volume)
  }
  if (!(totalVolume > 0)) {
    for (const shell of shells) shell.delete()
    throw new Error('Shell cleanup failed: zero total volume')
  }

  const threshold = totalVolume * ratio
  const kept: Manifold[] = []
  const keptVolumes: number[] = []
  for (let i = 0; i < shells.length; i++) {
    if (Math.abs(signedVolumes[i]) >= threshold) {
      kept.push(shells[i])
      keptVolumes.push(signedVolumes[i])
    } else {
      shells[i].delete()
    }
  }
  if (kept.length === 0) {
    throw new Error('Shell cleanup failed: all shells below threshold')
  }
  if (kept.length === 1) return kept[0]

  // 負の体積シェル（密閉空洞）を union すると空洞が埋まるため、
  // その場合はクリーニングせず元の形状のコピーを返す。
  if (keptVolumes.some((volume) => volume < 0)) {
    for (const shell of kept) shell.delete()
    return manifold.translate([0, 0, 0])
  }
  try {
    return await unionManifolds(kept)
  } finally {
    for (const shell of kept) shell.delete()
  }
}

/**
 * Create a cube of the given edge length centered at the origin.
 * Used as the structuring element for morphological erosion when hollowing
 * buildings (shell thickness = size / 2).
 */
export async function createBox(size: number): Promise<Manifold> {
  if (!Number.isFinite(size) || size <= 0) {
    throw new Error(`Invalid box size: ${size}`)
  }
  const wasm = await getWasm()
  return wasm.Manifold.cube([size, size, size], true)
}

/**
 * 建物ソリッドを底面直上でスライスし、その断面を押し出して下方シャフト用の
 * プリズムを作る。
 *
 * 凸包ベースの旧 `createFootprintExtrusion` を置き換えたもので、断面は凹形状や
 * 中庭の穴をそのまま保持する。モデルは y-up のため、[90,0,0] 回転で z-up に
 * 直してから z 高さでスライスし、押し出し後に元の向きへ戻して配置する。
 *
 * @param building    対象の閉じた建物ソリッド（y-up・入力メッシュと同じ空間）
 * @param sliceOffset 底面から断面を取る高さ（同じ空間の単位）
 * @param yBottom     プリズム下端
 * @param yTop        プリズム上端
 * @returns 押し出しプリズム。有効な断面が得られない場合は null
 */
export async function createSlicePrism(
  building: Manifold,
  sliceOffset: number,
  yBottom: number,
  yTop: number,
): Promise<Manifold | null> {
  const height = yTop - yBottom
  if (!(sliceOffset > 0) || !(height > 0)) return null

  const rotated = building.rotate([90, 0, 0])
  try {
    const bounds = rotated.boundingBox()
    const sliceZ = bounds.min[2] + sliceOffset
    if (!(sliceZ < bounds.max[2])) return null

    const crossSection = rotated.slice(sliceZ)
    try {
      if (!(crossSection.area() > 0)) return null
      const prism = crossSection.extrude(height)
      const rotatedBack = prism.rotate([-90, 0, 0])
      prism.delete()
      const placed = rotatedBack.translate([0, yBottom, 0])
      rotatedBack.delete()
      return placed
    } finally {
      crossSection.delete()
    }
  } finally {
    rotated.delete()
  }
}

/**
 * 三角形ごとに色を持つ 3MF を生成する。
 *
 * 1つの object の material に <m:colorgroup> を置き、各 <triangle> の
 * pid/p1 で色を上書きする。単色（白のみ）なら material 拡張を出さない。
 */
export function exportMeshWithTriangleColorsTo3MF(
  mesh: RawMesh,
  colors: { palette: string[]; perTriangle: Uint8Array },
  upAxis: UpAxis = 'z-up',
  metadata?: Record<string, string>,
): Uint8Array {
  const indices = mesh.indices
  const triangleCount = Math.floor(indices.length / 3)
  if (colors.perTriangle.length !== triangleCount) {
    throw new Error(
      'perTriangle length (' +
        colors.perTriangle.length +
        ') does not match triangle count (' +
        triangleCount +
        ')',
    )
  }

  // 色は 3MF の #RRGGBBAA に正規化してから重複を除く。
  // paletteToGroup は元の palette 添字 → colorgroup 内の添字の対応。
  const palette: string[] = []
  const groupIndexByColor = new Map<string, number>()
  const paletteToGroup = new Int32Array(colors.palette.length)
  for (let i = 0; i < colors.palette.length; i++) {
    const normalized = normalizeColor(colors.palette[i])
    let groupIndex = groupIndexByColor.get(normalized)
    if (groupIndex === undefined) {
      groupIndex = palette.length
      palette.push(normalized)
      groupIndexByColor.set(normalized, groupIndex)
    }
    paletteToGroup[i] = groupIndex
  }
  // 白1色だけなら従来の白モデルと同じく material 拡張も pid/p1 も出さない。
  const useMaterial = palette.length > 0 && !(palette.length === 1 && palette[0] === '#FFFFFFFF')

  const positions = scalePositions(transformForUpAxis(mesh.positions, upAxis), METERS_TO_MM)
  const precision = 7
  const out: string[] = []

  const materialNamespace = useMaterial
    ? ' xmlns:m="http://schemas.microsoft.com/3dmanufacturing/material/2015/02"'
    : ''
  out.push(
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
      '<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"' +
      materialNamespace +
      '>\n' +
      build3mfMetadataXml(metadata) +
      '  <resources>\n',
  )

  if (useMaterial) {
    out.push('    <m:colorgroup id="1">\n')
    for (const color of palette) {
      out.push(`      <m:color color="${color}"/>\n`)
    }
    out.push('    </m:colorgroup>\n')
  }

  out.push(
    '    <object id="1" type="model"' +
      (useMaterial ? ' pid="1" pindex="0"' : '') +
      '>\n' +
      '      <mesh>\n' +
      '        <vertices>\n',
  )

  for (let i = 0; i < positions.length; i += 3) {
    out.push(
      '          <vertex x="' +
        positions[i].toPrecision(precision) +
        '" y="' +
        positions[i + 1].toPrecision(precision) +
        '" z="' +
        positions[i + 2].toPrecision(precision) +
        '" />\n',
    )
  }

  out.push('        </vertices>\n        <triangles>\n')

  for (let t = 0; t < triangleCount; t++) {
    let colorAttributes = ''
    if (useMaterial) {
      const paletteIndex = Math.min(colors.perTriangle[t], paletteToGroup.length - 1)
      colorAttributes = ` pid="1" p1="${paletteToGroup[paletteIndex]}"`
    }
    out.push(
      '          <triangle v1="' +
        indices[t * 3] +
        '" v2="' +
        indices[t * 3 + 1] +
        '" v3="' +
        indices[t * 3 + 2] +
        '"' +
        colorAttributes +
        ' />\n',
    )
  }

  out.push(
    '        </triangles>\n' +
      '      </mesh>\n' +
      '    </object>\n' +
      '  </resources>\n' +
      '  <build>\n' +
      '    <item objectid="1" />\n' +
      '  </build>\n' +
      '</model>\n',
  )

  return createColored3mfZip(out.join(''))
}

/**
 * Export a Manifold to a 3MF buffer.
 *
 * @param manifold The manifold to export.
 * @param color Optional hex color string (e.g. "#ff0000") applied to the object.
 * @param upAxis Which axis points up in the exported model (default 'z-up').
 * @param metadata Optional 3MF model metadata written as `<metadata>` elements
 *   (e.g. Title/Description). Same-named entries override the defaults, and
 *   values are XML-escaped. 3MF can carry text that does not fit on the model;
 *   STL cannot.
 */
export async function exportTo3MF(
  manifold: Manifold,
  color?: string,
  upAxis: UpAxis = 'z-up',
  metadata?: Record<string, string>,
): Promise<Uint8Array> {
  return exportPartsTo3MF([{ manifold, color }], upAxis, metadata)
}

/** 3MF の既定メタデータ。metadata 引数で同名キーを上書きできる。 */
const DEFAULT_3MF_METADATA: ReadonlyArray<readonly [string, string]> = [
  ['Title', 'Machimoki model'],
  ['Application', 'Machimoki'],
]

/** XML のテキスト／属性値をエスケープする（& を最初に処理する）。 */
function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

/**
 * 既定の Title/Application に呼び出し側のメタデータを重ねる。
 * 同名キーはメタデータ側で上書きし、キー順は「既定 → 追加」の順になる。
 */
function merge3mfMetadata(metadata?: Record<string, string>): Array<[string, string]> {
  const merged = new Map<string, string>(DEFAULT_3MF_METADATA)
  for (const [key, value] of Object.entries(metadata ?? {})) {
    merged.set(key, value)
  }
  return [...merged.entries()]
}

/**
 * `<metadata name="...">値</metadata>` 群を生成する。
 * 3MF 仕様に従い `<resources>` より前に置く。
 */
function build3mfMetadataXml(metadata?: Record<string, string>): string {
  const out: string[] = []
  for (const [name, value] of merge3mfMetadata(metadata)) {
    out.push(`  <metadata name="${escapeXml(name)}">${escapeXml(value)}</metadata>
`)
  }
  return out.join('')
}

/**
 * Normalize a hex color to the 3MF material format `#RRGGBBAA` (uppercase).
 * 6-digit colors get an opaque alpha (`FF`) appended; anything else falls back
 * to opaque white.
 */
function normalizeColor(color: string): string {
  let hex = color.trim()
  if (!hex.startsWith('#')) hex = `#${hex}`
  hex = hex.slice(1)
  if (hex.length === 6) hex += 'FF'
  if (hex.length !== 8) return '#FFFFFFFF'
  return `#${hex.toUpperCase()}`
}

/**
 * Generate 3MF model XML with colored parts.
 *
 * 3MF supports per-object colors via <colorgroup> resources referenced by
 * pid/pindex on <object> elements. The material extension is only declared
 * when a non-white color is actually used, so pure-geometry white models
 * stay compatible with slicers that warn on unused extensions (e.g. Bambu Studio).
 *
 * `metadata` entries are written as `<metadata>` elements (before `<resources>`),
 * overriding the default Title/Application when the same name is given.
 */
function buildColored3mfXml(
  parts: Array<{ positions: Float32Array; indices: Uint32Array; color?: string }>,
  precision: number,
  metadata?: Record<string, string>,
): string {
  const out: string[] = []

  const hasColor = parts.some((p) => p.color && normalizeColor(p.color) !== '#FFFFFFFF')
  const materialNamespace = hasColor
    ? ' xmlns:m="http://schemas.microsoft.com/3dmanufacturing/material/2015/02"'
    : ''
  out.push(`<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"${materialNamespace}>
${build3mfMetadataXml(metadata)}  <resources>
`)

  const partCount = parts.length

  const colorGroups: Array<{ groupId: number; hex: string }> = []
  for (let i = 0; i < partCount; i++) {
    const c = parts[i].color
    if (c) {
      const normalized = normalizeColor(c)
      if (normalized === '#FFFFFFFF') continue
      colorGroups.push({ groupId: partCount + 1 + colorGroups.length, hex: normalized })
    }
  }

  for (const cg of colorGroups) {
    out.push(`    <m:colorgroup id="${cg.groupId}">
      <m:color color="${cg.hex}"/>
    </m:colorgroup>
`)
  }

  let colorGroupIdx = 0
  for (let i = 0; i < partCount; i++) {
    const { positions, indices, color } = parts[i]
    const objectId = i + 1

    const normalized = color ? normalizeColor(color) : null
    const useColor = normalized && normalized !== '#FFFFFFFF'
    const pidAttr = useColor ? ` pid="${colorGroups[colorGroupIdx].groupId}"` : ''
    const pidxAttr = useColor ? ' pindex="0"' : ''
    if (useColor) colorGroupIdx++

    out.push(`    <object id="${objectId}" type="model"${pidAttr}${pidxAttr}>
      <mesh>
        <vertices>
`)

    for (let j = 0; j < positions.length; j += 3) {
      const x = positions[j].toPrecision(precision)
      const y = positions[j + 1].toPrecision(precision)
      const z = positions[j + 2].toPrecision(precision)
      out.push(`          <vertex x="${x}" y="${y}" z="${z}" />
`)
    }

    out.push(`        </vertices>
        <triangles>
`)

    for (let j = 0; j < indices.length; j += 3) {
      out.push(`          <triangle v1="${indices[j]}" v2="${indices[j + 1]}" v3="${indices[j + 2]}" />
`)
    }

    out.push(`        </triangles>
      </mesh>
    </object>
`)
  }

  out.push(`  </resources>
  <build>
`)

  for (let i = 0; i < partCount; i++) {
    out.push(`    <item objectid="${i + 1}" />
`)
  }

  out.push(`  </build>
</model>
`)

  return out.join('')
}

/**
 * Build a complete 3MF ZIP buffer from colored parts.
 *
 * Uses the same package metadata as manifold-3d's export3mf so slicers
 * (Bambu Studio, PrusaSlicer, ...) accept the file as valid:
 * - [Content_Types].xml declares the 3D model MIME type
 *   `application/vnd.ms-package.3dmanufacturing-3dmodel+xml`
 * - _rels/.rels targets `3D/3dmodel.model` without a leading slash
 */
/**
 * Build a ZIP archive from named files (e.g. split model parts).
 * Used for split exports so the browser/API can return both parts in one file.
 */
export function createZipBuffer(files: Record<string, Uint8Array>): Uint8Array {
  return zipSync(files)
}

function createColored3mfZip(xml: string): Uint8Array {
  const contentTypes = `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>
  <Default Extension="png" ContentType="image/png"/>
</Types>`

  const rels = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Target="3D/3dmodel.model" Id="rel-1" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/>
</Relationships>`

  const files: Record<string, Uint8Array> = {
    '[Content_Types].xml': strToU8(contentTypes),
    '_rels/.rels': strToU8(rels),
    '3D/3dmodel.model': strToU8(xml),
  }

  return zipSync(files)
}

/**
 * Export multiple parts to a single 3MF buffer.
 *
 * All parts are merged into a single manifold and written as exactly one
 * <object> with one <build> <item>. Bambu Studio warns on multi-object /
 * multi-height files, so a single merged object is the safe default. The
 * merged object uses a single color (the first part's color, or white).
 *
 * @param metadata 3MF model metadata (written before `<resources>`; overrides the
 *   default Title/Application). Values are XML-escaped.
 */
export async function exportPartsTo3MF(
  parts: Array<{ manifold: Manifold; color?: string } | { mesh: RawMesh; color?: string }>,
  upAxis: UpAxis = 'z-up',
  metadata?: Record<string, string>,
): Promise<Uint8Array> {
  if (parts.length === 0) {
    throw new Error('No parts to export')
  }

  const rawColor = parts.find((p) => p.color)?.color
  const normalized = rawColor ? normalizeColor(rawColor) : '#FFFFFFFF'
  const color = normalized === '#FFFFFFFF' ? undefined : rawColor

  // 単一の Manifold はメッシュへ戻して再インポートせず、そのまま使う。
  // 複数パーツ／RawMesh 入力のときだけ従来どおり union する。
  let union: Manifold | null = null
  let source: Manifold
  if (parts.length === 1 && 'manifold' in parts[0]) {
    source = parts[0].manifold
  } else {
    const meshes: RawMesh[] = []
    for (const part of parts) {
      if ('mesh' in part) {
        if (part.mesh.positions.length > 0 && part.mesh.indices.length > 0) {
          meshes.push(part.mesh)
        }
      } else {
        const m = part.manifold.getMesh()
        if (m.vertProperties.length > 0 && m.triVerts.length > 0) {
          meshes.push({ positions: m.vertProperties, indices: m.triVerts })
        }
      }
    }

    if (meshes.length === 0) {
      throw new Error('No parts to export')
    }

    union = await unionMeshes(meshes)
    source = union
  }

  try {
    const mesh = source.getMesh()
    if (mesh.vertProperties.length === 0 || mesh.triVerts.length === 0) {
      throw new Error('No parts to export')
    }
    const positions = scalePositions(transformForUpAxis(mesh.vertProperties, upAxis), METERS_TO_MM)
    const meshParts = [
      {
        positions,
        indices: mesh.triVerts,
        color,
      },
    ]
    const xml = buildColored3mfXml(meshParts, 7, metadata)
    return createColored3mfZip(xml)
  } finally {
    // 入力の Manifold は呼び出し側が所有するため、union した中間体だけ破棄する。
    union?.delete()
  }
}

export type SectionAxis = 'x' | 'z'

/**
 * メッシュを鉛直平面（x または z 一定）で分割し、指定側の半身を返す。
 *
 * 切断面はキャップされ、閉じたマニフォールドとして返る（表示専用の派生
 * メッシュであり、元のメッシュは変更しない）。対象側が空なら null。
 *
 * @param axis   'x' = 東西方向、'z' = 南北方向の平面
 * @param keep   'min' = 座標が小さい側、'max' = 大きい側
 * @param offset 平面の座標（メッシュと同じ空間の単位）
 */
export async function sectionMesh(
  mesh: RawMesh,
  axis: SectionAxis,
  keep: 'min' | 'max',
  offset: number,
): Promise<RawMesh | null> {
  if (!Number.isFinite(offset)) return null
  const source = await createManifoldFromMesh(mesh)
  try {
    const normal: [number, number, number] = axis === 'x' ? [1, 0, 0] : [0, 0, 1]
    const [positive, negative] = source.splitByPlane(normal, offset)
    const kept = keep === 'max' ? positive : negative
    const other = keep === 'max' ? negative : positive
    try {
      if (!(kept.volume() > 0)) return null
      const raw = kept.getMesh()
      return {
        positions: new Float32Array(raw.vertProperties),
        indices: new Uint32Array(raw.triVerts),
      }
    } finally {
      kept.delete()
      other.delete()
    }
  } finally {
    source.delete()
  }
}

export function mergeRawMeshes(meshes: RawMesh[]): RawMesh {
  let totalVerts = 0
  let totalIndices = 0
  for (const m of meshes) {
    totalVerts += m.positions.length
    totalIndices += m.indices.length
  }
  const positions = new Float32Array(totalVerts)
  const indices = new Uint32Array(totalIndices)
  let vertOffset = 0
  let idxOffset = 0
  for (const m of meshes) {
    positions.set(m.positions, vertOffset)
    for (let i = 0; i < m.indices.length; i++) {
      indices[idxOffset + i] = m.indices[i] + vertOffset / 3
    }
    vertOffset += m.positions.length
    idxOffset += m.indices.length
  }
  return { positions, indices }
}

export function exportMeshesToSTL(meshes: RawMesh[], upAxis: UpAxis = 'z-up'): Uint8Array {
  const merged = mergeRawMeshes(meshes)
  let positions = scalePositions(transformForUpAxis(merged.positions, upAxis), METERS_TO_MM)
  // Weld after scaling to collapse near-coincident vertices that cause Bambu's non-manifold detection
  const welded = weldVerticesForSTL({ positions, indices: merged.indices })
  return writeBinarySTL(welded)
}

function weldVerticesForSTL(mesh: RawMesh, tolerance = 1e-4): RawMesh {
  if (mesh.positions.length === 0) return mesh
  const cellSize = tolerance
  const cells = new Map<string, number[]>()
  const newPositions: number[] = []
  const remap = new Uint32Array(mesh.positions.length / 3)
  for (let i = 0; i < mesh.positions.length; i += 3) {
    const x = mesh.positions[i]
    const y = mesh.positions[i + 1]
    const z = mesh.positions[i + 2]
    const cx = Math.floor(x / cellSize)
    const cy = Math.floor(y / cellSize)
    const cz = Math.floor(z / cellSize)
    let found: number | undefined
    outer: for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (let dz = -1; dz <= 1; dz++) {
          const list = cells.get(`${cx + dx},${cy + dy},${cz + dz}`)
          if (list) {
            for (const idx of list) {
              const ox = newPositions[idx * 3]
              const oy = newPositions[idx * 3 + 1]
              const oz = newPositions[idx * 3 + 2]
              if (
                Math.abs(ox - x) <= tolerance &&
                Math.abs(oy - y) <= tolerance &&
                Math.abs(oz - z) <= tolerance
              ) {
                found = idx
                break outer
              }
            }
          }
        }
      }
    }
    if (found === undefined) {
      found = newPositions.length / 3
      const key = `${cx},${cy},${cz}`
      const list = cells.get(key) ?? []
      list.push(found)
      cells.set(key, list)
      newPositions.push(x, y, z)
    }
    remap[i / 3] = found
  }
  const newIndices = new Uint32Array(mesh.indices.length)
  for (let i = 0; i < mesh.indices.length; i++) newIndices[i] = remap[mesh.indices[i]]
  return { positions: new Float32Array(newPositions), indices: newIndices }
}

export async function exportMeshesTo3MF(
  meshes: RawMesh[],
  upAxis: UpAxis = 'z-up',
): Promise<Uint8Array> {
  const nonEmpty = meshes.filter((m) => m.positions.length > 0 && m.indices.length > 0)
  if (nonEmpty.length === 0) {
    throw new Error('No meshes to export')
  }

  const union = await unionMeshes(nonEmpty)
  try {
    const mesh = union.getMesh()
    const positions = scalePositions(transformForUpAxis(mesh.vertProperties, upAxis), METERS_TO_MM)
    const meshParts = [
      {
        positions,
        indices: mesh.triVerts,
        color: undefined,
      },
    ]
    const xml = buildColored3mfXml(meshParts, 7)
    return createColored3mfZip(xml)
  } finally {
    union.delete()
  }
}

export function exportToSTL(manifold: Manifold, upAxis: UpAxis = 'z-up'): Uint8Array {
  const raw = meshToRaw(manifold.getMesh())
  let positions = scalePositions(transformForUpAxis(raw.positions, upAxis), METERS_TO_MM)
  const welded = weldVerticesForSTL({ positions, indices: raw.indices })
  return writeBinarySTL(welded)
}

function bufferToArrayBuffer(buffer: Uint8Array): ArrayBuffer {
  return buffer.buffer.slice(
    buffer.byteOffset,
    buffer.byteOffset + buffer.byteLength,
  ) as ArrayBuffer
}

/**
 * Import a Manifold from a 3MF buffer.
 */
export async function importFrom3MF(buffer: Uint8Array): Promise<Manifold> {
  await getWasm()
  const arrayBuffer = bufferToArrayBuffer(buffer)
  const manifold = await importManifold(arrayBuffer, { mimetype: 'model/3mf' })
  const scaled = manifold.transform([
    MM_TO_METERS,
    0,
    0,
    0,
    0,
    MM_TO_METERS,
    0,
    0,
    0,
    0,
    MM_TO_METERS,
    0,
    0,
    0,
    0,
    1,
  ])
  manifold.delete()
  return scaled
}

/**
 * Import a Manifold from an STL buffer.
 */
export async function importFromSTL(buffer: Uint8Array): Promise<Manifold> {
  const rawMesh = parseSTL(buffer)
  rawMesh.positions = scalePositions(rawMesh.positions, MM_TO_METERS)
  return createManifoldFromMesh(rawMesh)
}

/**
 * Release internal import-model caches. Manifold instances must still be
 * deleted individually with `manifold.delete()`.
 */
export function cleanupManifoldImports(): void {
  cleanupImportModel()
}
