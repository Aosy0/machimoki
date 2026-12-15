/**
 * Post-fetch pipeline: RawMeshes + bounds + options -> printable model buffer.
 *
 * This module is safe to import in Web Workers and browsers because it uses
 * no I/O, no Cesium, and only calls manifold-3d through existing manifoldOps.
 */

import type { CrossSection, Manifold } from 'manifold-3d'
import {
  Bounds,
  ExportOptions,
  ExportResult,
  HollowingRecord,
  HollowingReport,
  LayerMeshes,
  RawMesh,
  SplitExportParts,
} from './types.js'
import {
  bottomBoundaryIsConvex,
  capBuildingBottom,
  splitConnectedComponents,
  weldVertices,
} from './buildingCapper.js'
import { getRustPreprocess } from './wasm/preprocess.js'
import { detectSealedCavities } from './hollowCheck.js'
import {
  createBox,
  createManifoldFromMesh,
  createManifoldFromMeshWithId,
  createSlicePrism,
  createZipBuffer,
  exportMeshWithTriangleColorsTo3MF,
  exportMeshesToSTL,
  exportTo3MF,
  exportToSTL,
  removeTinyShells,
  reserveVoidId,
  unionManifolds,
  voidSurfaceDirections,
} from './manifoldOps.js'
import { assignTriangleColors } from './exportColors.js'
import { isMeshExportFormat } from './exporters/common.js'
import { serializeMeshFormat } from './exporters/index.js'
import { MIN_FRAME_HEIGHT_MM, splitFrameAndBuildings } from './frameSplit.js'
import {
  BASE_EXTENSION_MM,
  FRAME_MITER_DEPTH_RATIO,
  hasMiterBase,
  hasMiterWall,
} from './frameSplitConstants.js'
import {
  buildTerrainCavityMesh,
  componentContainsPoint,
  componentIntersectsBounds,
  dedupeComponents,
  scaleRawMesh,
} from './pipelineCore.js'
import { applyEngravingToManifold } from './engraving/pipeline.js'

export const DEFAULT_SHELL_THICKNESS_MM = 1.6

/**
 * Weld and split buildings into connected components.
 * Uses the WASM implementation when available, otherwise the JS one.
 */
async function preprocessBuildingMeshes(buildingMeshes: RawMesh[]): Promise<RawMesh[]> {
  const rust = await getRustPreprocess()
  const components: RawMesh[] = []
  if (rust) {
    for (const mesh of buildingMeshes) components.push(...rust.weldAndSplit(mesh))
  } else {
    for (const mesh of buildingMeshes) {
      components.push(...splitConnectedComponents(weldVertices(mesh)))
    }
  }
  return components
}

/**
 * 刻印内容を 3MF のメタデータへ変換する（STLはメタデータを持てない）。
 * 刻印しきれない長文でも失われないよう、全行を Description に保存する。
 */
export function engravingMetadata(options: ExportOptions): Record<string, string> | undefined {
  const engraving = options.engraving
  if (!engraving?.enabled) return undefined
  const lines = engraving.lines.map((line) => line.text.trim()).filter((text) => text !== '')
  if (lines.length === 0) return undefined
  return {
    Title: lines[0].slice(0, 200),
    Description: lines.join('\n'),
    CreationDate: new Date().toISOString(),
    Application: 'Machimoki',
  }
}

/**
 * Build the hollowing cutter for one building.
 *
 * The building solid is extended downward by a prism of its *sliced* footprint
 * (taken just above the bottom, so concave outlines and courtyard holes are
 * preserved) so it reaches below the terrain slab, then eroded by a cube of
 * edge 2·shellThickness. The resulting solid is the building's inner cavity
 * (wall/roof thickness `shellThickness`) plus a shaft through the slab, which
 * connects the cavity to the model's open underside.
 *
 * Returns the per-building status so callers can record why a building was
 * kept solid ('small' / 'no-section' / 'boolean-failed').
 */
type CutterPath = '2d' | '3d'

type CutterResult =
  | { status: 'hollowed'; cutter: Manifold; path: CutterPath }
  | { status: 'small'; path: CutterPath }
  | { status: 'no-section'; path: CutterPath }
  | { status: 'boolean-failed'; path: CutterPath }

/** プリズム判定で断面を比較する高さ（対象高さに対する比率）。 */
const PRISM_SAMPLE_FRACTIONS = [0.12, 0.3, 0.5, 0.7, 0.88]
/** プリズム断面比較の許容誤差（面積・位置・対称差の相対値）。 */
const PRISM_MATCH_TOLERANCE = 1e-4
/** 凸判定（面積と凸包面積の相対差）の許容誤差。 */
const CONVEX_AREA_TOLERANCE = 1e-6

/** 2D高速経路の適用失敗理由（実データの内訳計測用）。 */
export interface Cutter2DDiagnostics {
  attempts: number
  applied: number
  /** 前提条件（高さ・bbox・断面位置など）で対象外。 */
  precondition: number
  /** 基準断面が空。 */
  emptySection: number
  /** 断面の面積が一致しない。 */
  notPrismArea: number
  /** 断面の bbox が一致しない。 */
  notPrismBounds: number
  /** 断面の対称差面積が一致しない。 */
  notPrismShape: number
  /** 穴あり（複数コンター）。足跡プリズム経路へ回す。 */
  notConvexContours: number
  /** 面積が凸包と一致しない（凹形状）。足跡プリズム経路へ回す。 */
  notConvexArea: number
  /** 2D侵食が空（中空化できない）。 */
  erosionEmpty: number
  /** 足跡プリズムの minkowski でカッターを生成できた数。 */
  appliedFootprint: number
  /** 足跡プリズムの侵食が空。 */
  footprintEmpty: number
}

export function createCutter2DDiagnostics(): Cutter2DDiagnostics {
  return {
    attempts: 0,
    applied: 0,
    precondition: 0,
    emptySection: 0,
    notPrismArea: 0,
    notPrismBounds: 0,
    notPrismShape: 0,
    notConvexContours: 0,
    notConvexArea: 0,
    erosionEmpty: 0,
    appliedFootprint: 0,
    footprintEmpty: 0,
  }
}

type CrossSectionMismatch = 'area' | 'bounds' | 'shape'

/** 2つの断面が許容誤差内で同一形状か。不一致なら理由を返す。 */
function matchCrossSections(
  a: CrossSection,
  b: CrossSection,
  tolerance: number,
): true | CrossSectionMismatch {
  if (a.isEmpty() || b.isEmpty()) return a.isEmpty() && b.isEmpty() ? true : 'shape'
  const area = a.area()
  if (!(area > 0)) return 'area'
  if (Math.abs(area - b.area()) > tolerance * area) return 'area'
  const scale = Math.sqrt(area)
  const boundsA = a.bounds()
  const boundsB = b.bounds()
  for (let axis = 0; axis < 2; axis++) {
    if (Math.abs(boundsA.min[axis] - boundsB.min[axis]) > tolerance * scale) return 'bounds'
    if (Math.abs(boundsA.max[axis] - boundsB.max[axis]) > tolerance * scale) return 'bounds'
  }
  // 形状差（対称差面積）でも一致を確認する。
  const onlyA = a.subtract(b)
  let difference = onlyA.area()
  onlyA.delete()
  const onlyB = b.subtract(a)
  difference += onlyB.area()
  onlyB.delete()
  return difference <= tolerance * area ? true : 'shape'
}

/** 凸判定の不一致理由。 */
function convexityMismatch(cross: CrossSection): 'contours' | 'area' | null {
  if (cross.isEmpty() || cross.numContour() !== 1) return 'contours'
  const area = cross.area()
  if (!(area > 0)) return 'area'
  const hull = cross.hull()
  try {
    return Math.abs(hull.area() - area) <= CONVEX_AREA_TOLERANCE * area ? null : 'area'
  } finally {
    hull.delete()
  }
}

/**
 * 4つの角シフトの交差は真の侵食（全シフトの交差）の上位集合。
 * これが空なら真の侵食も必ず空なので、重い minkowski を省略できる。
 */
function cornerShiftsEmpty(footprint: CrossSection, t: number): boolean {
  const shifts = [
    footprint.translate(t, t),
    footprint.translate(t, -t),
    footprint.translate(-t, t),
    footprint.translate(-t, -t),
  ]
  try {
    const first = shifts[0].intersect(shifts[1])
    try {
      const second = first.intersect(shifts[2])
      try {
        const third = second.intersect(shifts[3])
        try {
          return third.isEmpty() || !(third.area() > 0)
        } finally {
          third.delete()
        }
      } finally {
        second.delete()
      }
    } finally {
      first.delete()
    }
  } finally {
    for (const shift of shifts) shift.delete()
  }
}

/**
 * 非凸・穴ありの足跡でも、垂直プリズムなら足跡を押し出したプリズムと
 * 立方体(2t)の minkowskiDifference で厳密な侵食が得られる。
 * 建物全体ではなく足跡プリズムを使うため大幅に軽い。
 *
 * @returns Manifold=成功 / 'empty'=侵食空 / null=minkowski失敗（3Dへフォールバック）
 */
async function buildFootprintPrismCutter(
  footprint: CrossSection,
  zTop: number,
  zBottom: number,
  t: number,
): Promise<Manifold | 'empty' | null> {
  const height = zTop - zBottom
  if (!(height > 2 * t)) return 'empty'
  const prism = footprint.extrude(height)
  const placed = prism.translate([0, 0, zBottom])
  prism.delete()
  const cube = await createBox(2 * t)
  let eroded: Manifold
  try {
    eroded = placed.minkowskiDifference(cube)
  } finally {
    cube.delete()
    placed.delete()
  }
  if (eroded.status() !== 'NoError') {
    eroded.delete()
    return null
  }
  if (!(eroded.volume() > 0)) {
    eroded.delete()
    return 'empty'
  }
  try {
    return eroded.rotate([-90, 0, 0])
  } finally {
    eroded.delete()
  }
}

/**
 * 垂直プリズム＋凸足跡の建物向けの2D侵食経路。
 *
 * 垂直プリズム F×[yBottom, maxY] に対する立方体(2t)の3D侵食は、
 * 足跡の正方形(t)による2D侵食と等価: (F ⊖ square(t)) × [yBottom+t, maxY−t]。
 * 凸多角形では正方形の支持関数の最大が角で達成されるため、
 * 4つのシフトコピーの交差が厳密な侵食になる。
 *
 * 適用条件を満たさない場合（非プリズム・非凸・侵食が空など）は null を返し、
 * 呼び出し側が既存3D経路へフォールバックする。
 */
export async function buildBuildingCutter2D(
  building: Manifold,
  minY: number,
  maxY: number,
  shellThickness: number,
  modelMinY: number,
  diagnostics?: Cutter2DDiagnostics,
): Promise<CutterResult | null> {
  if (diagnostics) diagnostics.attempts++
  const t = shellThickness
  const height = maxY - minY
  if (!(height > 2 * t)) {
    if (diagnostics) diagnostics.precondition++
    return null
  }

  const bbox = building.boundingBox()
  if (!(Math.min(bbox.max[0] - bbox.min[0], bbox.max[2] - bbox.min[2]) > 2 * t)) {
    if (diagnostics) diagnostics.precondition++
    return null
  }

  // 足跡は現行の3D経路と同じスライス位置から取得する（穴も保持）。
  const sliceOffset = Math.min(Math.max(1e-3, height * 0.02), height * 0.15)
  const yTop = minY + 2 * t
  const yBottom = Math.min(modelMinY, minY) - 2 * t
  if (!(yTop > yBottom)) {
    if (diagnostics) diagnostics.precondition++
    return null
  }
  const erodedHeight = maxY - t - (yBottom + t)
  if (!(erodedHeight > 0)) {
    if (diagnostics) diagnostics.precondition++
    return null
  }

  const rotated = building.rotate([90, 0, 0])
  const samples: CrossSection[] = []
  let reference: CrossSection | null = null
  try {
    const rotatedBounds = rotated.boundingBox()
    const zMin = rotatedBounds.min[2]
    const zSpan = rotatedBounds.max[2] - zMin
    if (!(zSpan > 0) || !(zMin + sliceOffset < rotatedBounds.max[2])) {
      if (diagnostics) diagnostics.precondition++
      return null
    }

    reference = rotated.slice(zMin + sliceOffset)
    if (reference.isEmpty()) {
      if (diagnostics) diagnostics.emptySection++
      return null
    }

    // 対象区間で垂直プリズムか: 複数高さの断面が基準断面と一致することを確認する。
    for (const fraction of PRISM_SAMPLE_FRACTIONS) {
      const sample = rotated.slice(zMin + zSpan * fraction)
      samples.push(sample)
      const mismatch = matchCrossSections(reference, sample, PRISM_MATCH_TOLERANCE)
      if (mismatch !== true) {
        if (diagnostics) {
          if (mismatch === 'area') diagnostics.notPrismArea++
          else if (mismatch === 'bounds') diagnostics.notPrismBounds++
          else diagnostics.notPrismShape++
        }
        return null
      }
    }
    // 凸足跡は4シフト交差が厳密な侵食になる。
    const convexMismatch = convexityMismatch(reference)
    if (convexMismatch !== null) {
      if (diagnostics) {
        if (convexMismatch === 'contours') diagnostics.notConvexContours++
        else diagnostics.notConvexArea++
      }
      // 非凸・穴ありでも垂直プリズムなら、足跡プリズムの minkowski で厳密に侵食できる。
      // 先に4シフト交差で空かを判定し、空なら重い minkowski を省略する。
      if (cornerShiftsEmpty(reference, t)) {
        if (diagnostics) diagnostics.footprintEmpty++
        return { status: 'boolean-failed', path: '2d' }
      }
      const footprintCutter = await buildFootprintPrismCutter(
        reference,
        rotatedBounds.max[2],
        yBottom,
        t,
      )
      if (footprintCutter === null) return null // minkowski失敗のみ3Dへ
      if (footprintCutter === 'empty') {
        if (diagnostics) diagnostics.footprintEmpty++
        return { status: 'boolean-failed', path: '2d' }
      }
      if (diagnostics) diagnostics.appliedFootprint++
      return { status: 'hollowed', cutter: footprintCutter, path: '2d' }
    }

    const shiftPP = reference.translate(t, t)
    const shiftPN = reference.translate(t, -t)
    const shiftNP = reference.translate(-t, t)
    const shiftNN = reference.translate(-t, -t)
    try {
      const cornerPP = shiftPP.intersect(shiftPN)
      try {
        const cornerPN = cornerPP.intersect(shiftNP)
        try {
          const eroded = cornerPN.intersect(shiftNN)
          try {
            if (eroded.isEmpty() || !(eroded.area() > 0)) {
              // 垂直プリズム＋凸足跡では3D侵食も空になるため、3Dを走らせず失敗扱いにする。
              if (diagnostics) diagnostics.erosionEmpty++
              return { status: 'boolean-failed', path: '2d' }
            }
            const solid = eroded.extrude(erodedHeight)
            try {
              const rotatedBack = solid.rotate([-90, 0, 0])
              try {
                const cutter = rotatedBack.translate([0, yBottom + t, 0])
                if (diagnostics) diagnostics.applied++
                return { status: 'hollowed', cutter, path: '2d' }
              } finally {
                rotatedBack.delete()
              }
            } finally {
              solid.delete()
            }
          } finally {
            eroded.delete()
          }
        } finally {
          cornerPN.delete()
        }
      } finally {
        cornerPP.delete()
      }
    } finally {
      shiftPP.delete()
      shiftPN.delete()
      shiftNP.delete()
      shiftNN.delete()
    }
  } finally {
    for (const sample of samples) sample.delete()
    reference?.delete()
    rotated.delete()
  }
}

/** 既存の3D経路（立方体(2t)の minkowskiDifference）。 */
export async function buildBuildingCutter3D(
  building: Manifold,
  minY: number,
  maxY: number,
  shellThickness: number,
  modelMinY: number,
): Promise<CutterResult> {
  const t = shellThickness
  const height = maxY - minY
  if (!(height > 2 * t)) return { status: 'small', path: '3d' }

  const bbox = building.boundingBox()
  if (!(Math.min(bbox.max[0] - bbox.min[0], bbox.max[2] - bbox.min[2]) > 2 * t)) {
    return { status: 'small', path: '3d' }
  }

  // 底面直上でスライスして真の断面を得る。ε はこの空間の単位で、
  // 建物高さの2%（下限 1e-3）を目安とし、高さの15%を上限に限定する。
  const sliceOffset = Math.min(Math.max(1e-3, height * 0.02), height * 0.15)
  const yTop = minY + 2 * t
  const yBottom = Math.min(modelMinY, minY) - 2 * t
  if (!(yTop > yBottom)) return { status: 'no-section', path: '3d' }

  const prism = await createSlicePrism(building, sliceOffset, yBottom, yTop)
  if (!prism) return { status: 'no-section', path: '3d' }
  try {
    const fused = await unionManifolds([building, prism])
    try {
      const cube = await createBox(2 * t)
      try {
        const eroded = fused.minkowskiDifference(cube)
        if (eroded.status() !== 'NoError' || !(eroded.volume() > 0)) {
          eroded.delete()
          return { status: 'boolean-failed', path: '3d' }
        }
        return { status: 'hollowed', cutter: eroded, path: '3d' }
      } finally {
        cube.delete()
      }
    } finally {
      fused.delete()
    }
  } finally {
    prism.delete()
  }
}

/**
 * 建物のカッターを生成する。垂直プリズム＋凸足跡なら2D侵食の高速経路、
 * それ以外は既存の3D侵食へフォールバックする（形状は同一）。
 */
export async function buildBuildingCutter(
  building: Manifold,
  minY: number,
  maxY: number,
  shellThickness: number,
  modelMinY: number,
  diagnostics?: Cutter2DDiagnostics,
): Promise<CutterResult> {
  const fast = await buildBuildingCutter2D(
    building,
    minY,
    maxY,
    shellThickness,
    modelMinY,
    diagnostics,
  )
  if (fast) return fast
  return buildBuildingCutter3D(building, minY, maxY, shellThickness, modelMinY)
}

/**
 * Build a printable 3D model from already-fetched meshes.
 *
 * The caller must:
 * - fetch building meshes (e.g. PLATEAU 3D Tiles decoded via Cesium in main thread)
 * - fetch terrain mesh   (e.g. Cesium Terrain sampled in main thread)
 * - pass them as `RawMesh` plus original bounds and export options
 *
 * This function performs welding, connected-component splitting, deduping,
 * bounding-box / pick-point filtering, bottom-capping, manifold creation,
 * union, and export to 3MF or STL. Building color and terrain color are
 * written as 3MF colorgroup resources.
 */
export function alignFlatTerrainToBuildings(
  terrainMesh: RawMesh | null,
  buildingMeshes: RawMesh[],
): void {
  if (!terrainMesh || buildingMeshes.length === 0) return
  const tPos = terrainMesh.positions
  const totalVerts = tPos.length / 3
  const topCount = Math.floor(totalVerts / 2)
  if (topCount === 0) return
  const gridSize = Math.sqrt(topCount)
  const isGrid = Number.isInteger(gridSize) && gridSize >= 2 && gridSize * gridSize === topCount
  let minX = Infinity,
    maxX = -Infinity,
    minZ = Infinity,
    maxZ = -Infinity
  if (isGrid) {
    for (let i = 0; i < topCount; i++) {
      const x = tPos[i * 3],
        z = tPos[i * 3 + 2]
      if (x < minX) minX = x
      if (x > maxX) maxX = x
      if (z < minZ) minZ = z
      if (z > maxZ) maxZ = z
    }
  }
  for (const bm of buildingMeshes) {
    const p = bm.positions
    const count = p.length / 3
    if (count === 0) continue
    let centroidX = 0
    let centroidZ = 0
    let buildingMinY = Infinity
    for (let i = 0; i < count; i++) {
      centroidX += p[i * 3]
      centroidZ += p[i * 3 + 2]
      const y = p[i * 3 + 1]
      if (y < buildingMinY) buildingMinY = y
    }
    centroidX /= count
    centroidZ /= count
    if (!Number.isFinite(buildingMinY)) continue
    let terrainY: number
    if (isGrid && maxX > minX && maxZ > minZ) {
      let minH = Infinity
      for (let v = 0; v < count; v++) {
        const vx = p[v * 3],
          vz = p[v * 3 + 2]
        const fx = ((vx - minX) / (maxX - minX)) * (gridSize - 1)
        const fz = ((maxZ - vz) / (maxZ - minZ)) * (gridSize - 1)
        const clampedFx = Math.max(0, Math.min(gridSize - 1, fx))
        const clampedFz = Math.max(0, Math.min(gridSize - 1, fz))
        const xi = Math.min(gridSize - 2, Math.floor(clampedFx))
        const zi = Math.min(gridSize - 2, Math.floor(clampedFz))
        const dx = clampedFx - xi
        const dz = clampedFz - zi
        const idx00 = zi * gridSize + xi
        const idx10 = zi * gridSize + (xi + 1)
        const idx01 = (zi + 1) * gridSize + xi
        const idx11 = (zi + 1) * gridSize + (xi + 1)
        const h00 = tPos[idx00 * 3 + 1],
          h10 = tPos[idx10 * 3 + 1],
          h01 = tPos[idx01 * 3 + 1],
          h11 = tPos[idx11 * 3 + 1]
        const h =
          h00 * (1 - dx) * (1 - dz) + h10 * dx * (1 - dz) + h01 * (1 - dx) * dz + h11 * dx * dz
        if (h < minH) minH = h
      }
      terrainY = Number.isFinite(minH) ? minH : tPos[0 * 3 + 1]
    } else {
      let bestIdx = 0
      let bestDist2 = Infinity
      for (let i = 0; i < topCount; i++) {
        const dx = tPos[i * 3] - centroidX
        const dz = tPos[i * 3 + 2] - centroidZ
        const d2 = dx * dx + dz * dz
        if (d2 < bestDist2) {
          bestDist2 = d2
          bestIdx = i
        }
      }
      terrainY = tPos[bestIdx * 3 + 1]
    }
    const delta = terrainY - buildingMinY - 0.3
    if (Math.abs(delta) < 1e-6) continue
    for (let i = 0; i < count; i++) {
      p[i * 3 + 1] += delta
    }
    if (Math.abs(delta) > 0.01) {
      console.warn(
        '[pipeline] Per-building grounding: shifted building by',
        delta,
        '(minY',
        buildingMinY,
        '-> terrainY',
        terrainY,
        '-0.3m overlap)',
      )
    }
  }
}

export interface PrintableGeometryResult {
  /** 完成メッシュ（Y-up・スケール適用済みのモデル空間） */
  mesh: RawMesh
  warnings: string[]
  hollowing?: HollowingReport
  /** 工程別の処理時間（ミリ秒・計測用。結果の形状には影響しない） */
  timings?: Record<string, number>
  /**
   * 分割時に使うスケール済み地形スラブ（2·n² 頂点）。地形なしは null。
   * 完成形状キャッシュに保存し、エクスポート時の中空化再計算を避ける。
   */
  terrainMesh: RawMesh | null
  /** 分割時の 2 パーツ（分割時のみ。プレビューの左右表示用） */
  split?: { frame: RawMesh; buildings: RawMesh }
}

/** シリアライズ前の内部結果。Manifold の所有権は呼び出し側に移る。 */
interface PrintableGeometryBuild {
  /** スケール適用後の橋梁・道路メッシュ（色分け用）。 */
  scaledLayerMeshes?: LayerMeshes | null
  /** 非分割時の完成 Manifold（分割時は undefined） */
  manifold?: Manifold
  /** 分割前の合体メッシュ（captureMergedMesh 時のみ） */
  mesh?: RawMesh
  /** splitAtGround 時の 2 パーツ（分割時のみ） */
  split?: { frame: Manifold; buildings: Manifold }
  /** 分割平面計算に使うスケール済み地形スラブ */
  terrainMesh: RawMesh | null
  warnings: string[]
  hollowing?: HollowingReport
  timings: Record<string, number>
  /** 中空化した地形空洞の材質 ID（voidSurfaceDirections 用）。中空でなければ undefined。 */
  voidId?: number
}

/** Manifold を所有権移譲なしで RawMesh 化する（複製する）。 */
function rawMeshFromManifold(manifold: Manifold, voidId?: number): RawMesh {
  const raw = manifold.getMesh()
  const mesh: RawMesh = {
    positions: new Float32Array(raw.vertProperties),
    indices: new Uint32Array(raw.triVerts),
  }
  if (voidId !== undefined) {
    const shellDirs = voidSurfaceDirections(raw, voidId)
    if (shellDirs) mesh.shellDirs = shellDirs
  }
  return mesh
}

/**
 * 取得済みメッシュから「完成形状」を生成する（シリアライズは行わない）。
 *
 * プレビューとエクスポートで同じ形状を共有するための共通処理。
 * 入力の `buildingMeshes` / `terrainMesh` は変更しない。
 */
export async function buildPrintableGeometryFromMeshes(
  buildingMeshes: RawMesh[],
  terrainMesh: RawMesh | null,
  bounds: Bounds,
  options: ExportOptions,
  onProgress?: (progress: number, message: string) => void,
): Promise<PrintableGeometryResult> {
  const totalStart = performance.now()
  const build = await buildPrintableGeometry(
    buildingMeshes,
    terrainMesh,
    bounds,
    options,
    true,
    undefined,
    onProgress,
  )
  try {
    const getMeshStart = performance.now()
    onProgress?.(92, '最終形状: メッシュ化中…')
    // 分割時は合体メッシュを分割前に取得済みなので、残るのは 2 パーツのメッシュ化。
    const mesh = build.manifold ? rawMeshFromManifold(build.manifold, build.voidId) : build.mesh
    if (!mesh) throw new Error('プレビュー形状の生成に失敗しました')
    const split = build.split
      ? {
          frame: rawMeshFromManifold(build.split.frame, build.voidId),
          buildings: rawMeshFromManifold(build.split.buildings, build.voidId),
        }
      : undefined
    const getMesh = performance.now() - getMeshStart
    onProgress?.(99, '最終形状: 仕上げ中…')
    return {
      mesh,
      warnings: build.warnings,
      hollowing: build.hollowing,
      terrainMesh: build.terrainMesh,
      split,
      timings: {
        ...build.timings,
        getMesh,
        total: performance.now() - totalStart,
      },
    }
  } finally {
    // メッシュ化したら完成 Manifold / 分割パーツは不要になる。
    build.manifold?.delete()
    build.split?.frame.delete()
    build.split?.buildings.delete()
  }
}

/**
 * 完成形状の Manifold を生成する内部処理（メッシュ化は呼び出し側）。
 * 戻り値の `manifold` / `split` は呼び出し側が delete する。
 * 分割時は分割前の合体メッシュを `mesh` で返す（delete 不要）。
 */
async function buildPrintableGeometry(
  buildingMeshes: RawMesh[],
  terrainMesh: RawMesh | null,
  bounds: Bounds,
  options: ExportOptions,
  captureMergedMesh = false,
  layerMeshes?: LayerMeshes | null,
  onProgress?: (progress: number, message: string) => void,
): Promise<PrintableGeometryBuild> {
  const scale = options.scale ?? 1
  const includeSpanning = options.includeSpanningBuildings ?? false
  const pickPoints = options.pickPoints ?? []
  const openBottom = options.openBottom ?? false
  const hollowBuildings = options.hollowBuildings ?? true
  const shellThickness = options.shellThickness ?? DEFAULT_SHELL_THICKNESS_MM
  const splitAtGround = options.splitAtGround ?? false
  const warnings: string[] = []
  // 工程別タイミング（計測専用。形状には影響しない）。
  const timings: Record<string, number> = {}

  // Open-bottom hollowing requires terrain: the terrain cavity provides the
  // open underside and the building cavities connect to it.
  const hollowActive = openBottom && terrainMesh !== null
  if (openBottom && !terrainMesh) {
    warnings.push('地形がないため中空シェルを適用できませんでした')
  }
  if (splitAtGround && !hollowActive) {
    throw new Error('分割には「底面を開口」と地形が必要です')
  }
  // 地形枠を成立させるには、地形厚みからシェル厚みを引いた空洞高さが
  // 最低限必要（枠の剛性）。
  if (hollowActive && options.terrainThickness - shellThickness < MIN_FRAME_HEIGHT_MM) {
    throw new Error(
      `地形厚みはシェル厚み + ${MIN_FRAME_HEIGHT_MM}mm 以上必要です` +
        `（地形厚み ${options.terrainThickness}mm、シェル厚み ${shellThickness}mm）`,
    )
  }
  // 分割の45°マイターは C 側上端が terrain - 1.9t なので、斜面が底面に
  // 届かない高さが要る（非分割時は枠を作らないため対象外）。
  if (splitAtGround && !hasMiterWall(options.terrainThickness, shellThickness)) {
    throw new Error(
      `地形厚みはシェル厚み×${FRAME_MITER_DEPTH_RATIO} より大きい必要があります` +
        `（地形厚み ${options.terrainThickness}mm、シェル厚み ${shellThickness}mm）`,
    )
  }
  // パッド底面 (T - 1.9t - e) もスラブ底面より上に必要（分割時のみ）。
  if (splitAtGround && !hasMiterBase(options.terrainThickness, shellThickness)) {
    throw new Error(
      `地形厚みはシェル厚み×${FRAME_MITER_DEPTH_RATIO} + ${BASE_EXTENSION_MM}mm より` +
        `大きい必要があります（地形厚み ${options.terrainThickness}mm、` +
        `シェル厚み ${shellThickness}mm）`,
    )
  }
  // Wall thickness in the scaled model space. Geometry is scaled by `scale`
  // before hollowing (printed mm = scaled units × 1000), so the printed shell
  // thickness maps to shellThickness / 1000 units.
  const wallThickness = hollowActive ? shellThickness / 1000 : 0
  if (hollowActive && (!Number.isFinite(wallThickness) || wallThickness <= 0)) {
    throw new Error(`Invalid shellThickness: ${shellThickness}`)
  }

  onProgress?.(0, '最終形状: 前処理中…')
  // Weld & split into connected components so each building is a separate
  // component for deduping and filtering.
  const preprocessStart = performance.now()
  const components = await preprocessBuildingMeshes(buildingMeshes)
  const uniqueComponents = dedupeComponents(components)
  alignFlatTerrainToBuildings(terrainMesh, uniqueComponents)
  timings.preprocess = performance.now() - preprocessStart
  onProgress?.(10, `最終形状: 前処理完了（${uniqueComponents.length}棟）`)

  // Scale the terrain before hollowing so cavity and cutter dimensions match
  // the final model space.
  if (terrainMesh && scale !== 1) {
    terrainMesh = scaleRawMesh(terrainMesh, scale)
  }
  // 橋梁・道路レイヤーはスケール後のモデル座標に揃える。橋梁は形状を union
  // し、道路は形状を変えず色分けの判定にだけ使う。
  let scaledLayerMeshes: LayerMeshes | null = null
  const bridgeManifolds: Manifold[] = []
  if (layerMeshes && (options.includeBridges || options.includeRoads)) {
    scaledLayerMeshes = {
      brid: layerMeshes.brid.map((mesh) => scaleRawMesh(mesh, scale)),
      tran: layerMeshes.tran.map((mesh) => scaleRawMesh(mesh, scale)),
    }
    if (options.includeBridges) {
      for (const bridgeMesh of scaledLayerMeshes.brid) {
        if (bridgeMesh.indices.length === 0) continue
        try {
          bridgeManifolds.push(await createManifoldFromMesh(bridgeMesh))
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          warnings.push(`橋梁メッシュを読み込めませんでした: ${message}`)
        }
      }
    }
  }

  let terrainMinY = Infinity
  if (hollowActive && terrainMesh) {
    const positions = terrainMesh.positions
    for (let i = 1; i < positions.length; i += 3) {
      if (positions[i] < terrainMinY) terrainMinY = positions[i]
    }
  }

  // Build Manifold solids for each surviving building. When hollowing, also
  // build one erosion cutter per building that can contain a cavity.
  const buildingManifolds: Manifold[] = []
  const buildingCutters: Manifold[] = []
  const hollowingRecords: HollowingRecord[] = []
  // 建物ごとの Manifold 化とカッター生成（2D高速経路/3D経路別）を計測する。
  let buildingManifoldMs = 0
  let cutter2dMs = 0
  let cutter3dMs = 0
  let cutter2dCount = 0
  let cutter3dCount = 0
  const cutter2dDiagnostics = createCutter2DDiagnostics()
  const progressStep = Math.max(1, Math.floor(uniqueComponents.length / 40))
  for (let j = 0; j < uniqueComponents.length; j++) {
    if (j % progressStep === 0 || j === uniqueComponents.length - 1) {
      onProgress?.(
        10 + ((j + 1) / Math.max(1, uniqueComponents.length)) * 55,
        `最終形状: 建物を処理中… (${j + 1}/${uniqueComponents.length})`,
      )
    }
    const comp = uniqueComponents[j]
    if (pickPoints.length > 0) {
      const matched = pickPoints.some((p) => componentContainsPoint(comp, p.lon, p.lat, bounds))
      if (!matched) continue
    } else if (!componentIntersectsBounds(comp, bounds, 1e-2, includeSpanning)) {
      continue
    }
    // 閉じた底面を持つ建物（実データの大半）はそのまま Manifold 化する。
    // 開いた底面（床なし）は、底面が単一の凸ループと確認できる場合のみ
    // 凸包キャップで修復し、それ以外は修復対象外として建物ごと除外する。
    let scaled = scaleRawMesh(comp, scale)
    let manifold: Manifold | null = null
    let createError: string | null = null
    let exclusionStatus: 'cap-unsupported' | 'invalid-geometry' = 'invalid-geometry'
    const manifoldStart = performance.now()
    try {
      manifold = await createManifoldFromMesh(scaled)
    } catch (error) {
      createError = error instanceof Error ? error.message : String(error)
    }
    if (!manifold) {
      if (bottomBoundaryIsConvex(comp)) {
        scaled = scaleRawMesh(capBuildingBottom(comp), scale)
        try {
          manifold = await createManifoldFromMesh(scaled)
        } catch (error) {
          createError = error instanceof Error ? error.message : String(error)
        }
      } else {
        createError = 'open bottom is not a single convex loop'
        exclusionStatus = 'cap-unsupported'
      }
    }
    buildingManifoldMs += performance.now() - manifoldStart
    if (!manifold) {
      warnings.push(`Building ${j + 1} skipped (not printable): ${createError ?? 'unknown'}`)
      hollowingRecords.push({
        index: j + 1,
        status: exclusionStatus,
        reason: createError ?? undefined,
      })
      continue
    }
    buildingManifolds.push(manifold)

    if (hollowActive && hollowBuildings) {
      const manifoldBounds = manifold.boundingBox()
      const minY = manifoldBounds.min[1]
      const maxY = manifoldBounds.max[1]
      const cutterStart = performance.now()
      try {
        const result = await buildBuildingCutter(
          manifold,
          minY,
          maxY,
          wallThickness,
          terrainMinY,
          cutter2dDiagnostics,
        )
        // 2D高速経路と3D経路の適用数・時間を分けて記録する。
        if (result.path === '2d') {
          cutter2dMs += performance.now() - cutterStart
          cutter2dCount++
        } else {
          cutter3dMs += performance.now() - cutterStart
          cutter3dCount++
        }
        if (result.status === 'hollowed') {
          buildingCutters.push(result.cutter)
          hollowingRecords.push({ index: j + 1, status: 'hollowed' })
        } else {
          hollowingRecords.push({ index: j + 1, status: result.status })
        }
      } catch (error) {
        cutter3dMs += performance.now() - cutterStart
        cutter3dCount++
        const message = error instanceof Error ? error.message : String(error)
        warnings.push(`Building ${j + 1} hollowing skipped: ${message}`)
        hollowingRecords.push({ index: j + 1, status: 'boolean-failed', reason: message })
      }
    }
  }
  timings.buildingManifold = buildingManifoldMs
  timings.cutter = cutter2dMs + cutter3dMs
  timings.cutter2d = cutter2dMs
  timings.cutter3d = cutter3dMs
  timings.cutter2dCount = cutter2dCount
  timings.cutter3dCount = cutter3dCount
  // 2D高速経路の適用失敗理由（実データの内訳確認用）。
  timings.cutter2dApplied = cutter2dDiagnostics.applied
  timings.cutter2dFailPrecondition = cutter2dDiagnostics.precondition
  timings.cutter2dFailEmptySection = cutter2dDiagnostics.emptySection
  timings.cutter2dFailNotPrismArea = cutter2dDiagnostics.notPrismArea
  timings.cutter2dFailNotPrismBounds = cutter2dDiagnostics.notPrismBounds
  timings.cutter2dFailNotPrismShape = cutter2dDiagnostics.notPrismShape
  timings.cutter2dFailNotConvexContours = cutter2dDiagnostics.notConvexContours
  timings.cutter2dFailNotConvexArea = cutter2dDiagnostics.notConvexArea
  timings.cutter2dFailErosionEmpty = cutter2dDiagnostics.erosionEmpty
  timings.cutter2dAppliedFootprint = cutter2dDiagnostics.appliedFootprint
  timings.cutter2dFailFootprintEmpty = cutter2dDiagnostics.footprintEmpty

  if (pickPoints.length > 0 && buildingManifolds.length === 0) {
    warnings.push('No buildings matched the pick points')
  }
  const keptSolidCount = hollowingRecords.filter(
    (record) =>
      record.status === 'small' ||
      record.status === 'no-section' ||
      record.status === 'boolean-failed',
  ).length
  if (hollowActive && hollowBuildings && keptSolidCount > 0) {
    warnings.push(
      `中空化: 中空化できず中実のまま残した建物 ${keptSolidCount} 棟（小型または断面取得不可）`,
    )
  }

  // Union terrain + buildings into a single manifold. When an open-bottom
  // shell was requested, subtract the cutters (terrain cavity + building
  // cavities) so the model has one connected interior and an open underside.
  // 建物は既に Manifold なので、メッシュへ戻して再インポートする往復をせず
  // 直接 union する。地形だけは RawMesh から1回だけ Manifold 化する。
  if (!terrainMesh && buildingManifolds.length === 0 && bridgeManifolds.length === 0) {
    throw new Error('No printable meshes generated for the requested bounds')
  }

  const unionStart = performance.now()
  onProgress?.(68, '最終形状: 地形と建物を合成中…')
  const terrainManifold = terrainMesh ? await createManifoldFromMesh(terrainMesh) : null
  let union: Manifold
  try {
    union = await unionManifolds(
      terrainManifold
        ? [terrainManifold, ...buildingManifolds, ...bridgeManifolds]
        : [...buildingManifolds, ...bridgeManifolds],
    )
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (bridgeManifolds.length === 0) {
      // union が失敗したら地形の一時 Manifold をここで破棄する。
      terrainManifold?.delete()
      throw error
    }
    // 橋梁データは地形と交差する箇所の形状が崩れていることがある。
    // 橋梁を除外して再試行し、建物・地形の出力は失わない。
    warnings.push(`橋梁の合成に失敗したため橋梁を除外しました: ${message}`)
    union = await unionManifolds(
      terrainManifold ? [terrainManifold, ...buildingManifolds] : buildingManifolds,
    )
  }
  timings.union = performance.now() - unionStart
  onProgress?.(75, '最終形状: 合成完了')
  let final: Manifold = union
  // 完成 Manifold / 分割パーツを呼び出し側へ返したか（true なら finally で破棄しない）。
  let transferred = false
  // 分割時のベース開口用。建物カッターのみの union（所有権はこの関数）。
  let buildingCutterUnion: Manifold | null = null
  // 地形空洞の面を結果メッシュで識別するための材質 ID（プレビューの変形用）。
  let voidId: number | undefined
  try {
    const hollowStart = performance.now()
    onProgress?.(78, '最終形状: 中空化中…')
    // 分割（splitAtGround）でも空洞メッシュを使うためスコープを外に持つ。
    let cavityMesh: RawMesh | null = null
    if (hollowActive && terrainMesh) {
      cavityMesh = buildTerrainCavityMesh(terrainMesh, wallThickness)
      if (!cavityMesh) {
        throw new Error(
          '中空シェルを生成できませんでした: 地形厚みに対してシェル厚みが大きすぎます',
        )
      }
      voidId = await reserveVoidId()
      const cavity = await createManifoldFromMeshWithId(cavityMesh, voidId)
      let cutterUnion: Manifold
      try {
        // 分割時は建物カッター単体も後で使うため、先に union しておく。
        // 非分割時は余計な union を作らない。
        if (splitAtGround && buildingCutters.length > 0) {
          buildingCutterUnion = await unionManifolds(buildingCutters)
        }
        cutterUnion = await unionManifolds(
          buildingCutterUnion ? [cavity, buildingCutterUnion] : [cavity, ...buildingCutters],
        )
      } catch (error) {
        cavity.delete()
        buildingCutterUnion?.delete()
        buildingCutterUnion = null
        throw error
      }
      cavity.delete()
      try {
        const subtracted = union.subtract(cutterUnion)
        // 減算後は union が中間結果になるため破棄する。
        union.delete()
        final = subtracted
      } finally {
        cutterUnion.delete()
      }
    }
    timings.hollowCavity = performance.now() - hollowStart
    onProgress?.(82, '最終形状: 空洞を検査中…')

    // 完成モデルの密閉空洞を検出する（検証済み方式: 非制限ボイドの分解）。
    // 底面開通の一般到達性判定は未実施のため、レポートでは unverified とする。
    let hollowingReport: HollowingReport | undefined
    const sealedStart = performance.now()
    if (hollowActive) {
      const sealed = await detectSealedCavities(final)
      if (sealed.count > 0) {
        warnings.push(
          `中空化: 密閉空洞が ${sealed.count} 個検出されました（体積 ${sealed.volume.toPrecision(3)}）`,
        )
      }
      hollowingReport = {
        records: hollowingRecords,
        hollowed: hollowingRecords.filter((record) => record.status === 'hollowed').length,
        keptSolid: keptSolidCount,
        excluded: hollowingRecords.filter(
          (record) => record.status === 'cap-unsupported' || record.status === 'invalid-geometry',
        ).length,
        sealedCavities: sealed.count,
        sealedCavityVolume: sealed.volume,
        reachability: 'unverified',
      }
    }
    timings.sealedCavityCheck = performance.now() - sealedStart
    onProgress?.(84, '最終形状: 刻印を処理中…')

    // 刻印（側面・底面）。分割前に彫るため、枠の外壁の刻印は枠側に残る。
    // 刻印できない場合（面が使えない・文字がはみ出す等）は警告のみで続行する。
    if (options.engraving?.enabled) {
      const engravingStart = performance.now()
      try {
        const engraved = await applyEngravingToManifold(final, options.engraving, {
          terrainMesh,
          terrainThicknessMm: options.terrainThickness,
          shellThicknessMm: shellThickness,
          openBottom: hollowActive,
          splitAtGround,
          flatBottom: options.flattenBottom || (options.reflectActualElevation ?? false),
        })
        warnings.push(...engraved.warnings)
        if (engraved.manifold) {
          final.delete()
          final = engraved.manifold
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        warnings.push(`刻印に失敗しました: ${message}`)
      }
      timings.engraving = performance.now() - engravingStart
    }
    onProgress?.(86, '最終形状: 仕上げ中…')

    // ブール演算で残った微小な破片シェルを除去する。
    {
      const cleanupStart = performance.now()
      const cleaned = await removeTinyShells(final)
      final.delete()
      final = cleaned
      timings.shellCleanup = performance.now() - cleanupStart
    }

    // 地形枠＋建物部分への分割。中空化後に分割するため、空洞は両パーツで
    // 開いたまま（枠は底面開口、建物部分は地表プレートの下面が開口）になる。
    // 建物カッターを渡し、中実ベースにも同じ開口を貫通させる。
    if (splitAtGround) {
      if (!terrainMesh || !terrainManifold || !cavityMesh) {
        throw new Error('分割できませんでした: 地形または空洞がありません')
      }
      let mesh: RawMesh | undefined
      if (captureMergedMesh) {
        const mergedStart = performance.now()
        // 分割前の合体メッシュ（プレビュー用）。分割自体は final を消費しない。
        mesh = rawMeshFromManifold(final, voidId)
        timings.mergedMesh = performance.now() - mergedStart
      }
      const splitStart = performance.now()
      const split = await splitFrameAndBuildings(final, terrainMesh, wallThickness, {
        cavityMesh,
        buildingCutter: buildingCutterUnion ?? undefined,
      })
      timings.split = performance.now() - splitStart
      onProgress?.(90, '最終形状: 分割中…')
      transferred = true
      final.delete()
      return {
        mesh,
        split,
        terrainMesh,
        scaledLayerMeshes,
        warnings,
        hollowing: hollowingReport,
        timings,
        voidId,
      }
    }

    // メッシュ化（getMesh）は呼び出し側が最後に1回だけ行う。
    onProgress?.(90, '最終形状: 完成')
    transferred = true
    return {
      manifold: final,
      terrainMesh,
      scaledLayerMeshes,
      warnings,
      hollowing: hollowingReport,
      timings,
      voidId,
    }
  } finally {
    // 失敗時は完成 Manifold も破棄する（成功時は所有権が呼び出し側へ移る）。
    if (!transferred) final.delete()
    terrainManifold?.delete()
    for (const manifold of buildingManifolds) manifold.delete()
    for (const manifold of bridgeManifolds) manifold.delete()
    for (const cutter of buildingCutters) cutter.delete()
    buildingCutterUnion?.delete()
  }
}

/**
 * 取得済みメッシュから印刷用モデルを生成し、STL/3MF にシリアライズする。
 *
 * `buildPrintableGeometryFromMeshes` が返す完成メッシュを、指定の up-axis と
 * mm 単位（1回だけ変換）で出力する。プレビューと同じ形状になる。
 */
function splitPartFileNames(format: '3mf' | 'stl'): { base: string; buildings: string } {
  const ext = format === 'stl' ? 'stl' : '3mf'
  return { base: `model_base.${ext}`, buildings: `model_buildings.${ext}` }
}

/**
 * 分割パーツをシリアライズし、2 ファイルを格納した ZIP を返す。
 * パーツの所有権は呼び出し側に残る（ここでは delete しない）。
 */
export async function serializeSplitParts(
  frame: Manifold,
  buildings: Manifold,
  options: ExportOptions,
): Promise<{ buffer: Uint8Array; split: SplitExportParts }> {
  if (options.format !== 'stl' && options.format !== '3mf') {
    throw new Error(`分割は ${options.format} 形式では未対応です`)
  }
  const upAxis = options.upAxis ?? 'z-up'
  const format = options.format === 'stl' ? 'stl' : '3mf'
  const metadata = engravingMetadata(options)
  const serialize = async (manifold: Manifold, color: string): Promise<Uint8Array> => {
    if (format === 'stl') return exportToSTL(manifold, upAxis)
    return metadata
      ? exportTo3MF(manifold, color, upAxis, metadata)
      : exportTo3MF(manifold, color, upAxis)
  }

  const base = await serialize(frame, options.terrainColor ?? '#ffffff')
  const above = await serialize(buildings, options.buildingColor ?? '#ffffff')
  const names = splitPartFileNames(format)
  return {
    buffer: createZipBuffer({
      [names.base]: base,
      [names.buildings]: above,
    }),
    split: { base, buildings: above },
  }
}

/**
 * 完成メッシュ（キャッシュ）と地形メッシュから分割モデルを生成する。
 *
 * エクスポート Worker が完成形状キャッシュを再利用するための入口。
 * 中空化の再計算は行わず、枠／建物部分のブール演算とシリアライズだけを行う。
 */
export async function buildSplitModelFromFinalMesh(
  finalMesh: RawMesh,
  terrainMesh: RawMesh,
  options: ExportOptions,
): Promise<{ buffer: Uint8Array; split: SplitExportParts }> {
  if (options.format === 'machimoki' || isMeshExportFormat(options.format)) {
    throw new Error(`分割は ${options.format} 形式では未対応です`)
  }
  if (!(options.openBottom ?? false)) {
    throw new Error('分割には「底面を開口」が必要です')
  }
  const shellThickness = options.shellThickness ?? DEFAULT_SHELL_THICKNESS_MM
  if (options.terrainThickness - shellThickness < MIN_FRAME_HEIGHT_MM) {
    throw new Error(
      `地形厚みはシェル厚み + ${MIN_FRAME_HEIGHT_MM}mm 以上必要です` +
        `（地形厚み ${options.terrainThickness}mm、シェル厚み ${shellThickness}mm）`,
    )
  }
  if (!hasMiterWall(options.terrainThickness, shellThickness)) {
    throw new Error(
      `地形厚みはシェル厚み×${FRAME_MITER_DEPTH_RATIO} より大きい必要があります` +
        `（地形厚み ${options.terrainThickness}mm、シェル厚み ${shellThickness}mm）`,
    )
  }
  if (!hasMiterBase(options.terrainThickness, shellThickness)) {
    throw new Error(
      `地形厚みはシェル厚み×${FRAME_MITER_DEPTH_RATIO} + ${BASE_EXTENSION_MM}mm より` +
        `大きい必要があります（地形厚み ${options.terrainThickness}mm、` +
        `シェル厚み ${shellThickness}mm）`,
    )
  }

  const final = await createManifoldFromMesh(finalMesh)
  try {
    const parts = await splitFrameAndBuildings(final, terrainMesh, shellThickness / 1000)
    try {
      return await serializeSplitParts(parts.frame, parts.buildings, options)
    } finally {
      parts.frame.delete()
      parts.buildings.delete()
    }
  } finally {
    final.delete()
  }
}

/**
 * 取得済みメッシュから印刷用モデルを生成し、STL/3MF にシリアライズする。
 *
 * `buildPrintableGeometryFromMeshes` が返す完成メッシュを、指定の up-axis と
 * mm 単位（1回だけ変換）で出力する。プレビューと同じ形状になる。
 * `splitAtGround` 時は地形枠と建物部分の 2 ファイルを格納した ZIP を返す。
 */
export async function buildPrintableModelFromMeshes(
  buildingMeshes: RawMesh[],
  terrainMesh: RawMesh | null,
  bounds: Bounds,
  options: ExportOptions,
  layerMeshes?: LayerMeshes | null,
): Promise<ExportResult> {
  if (options.format === 'machimoki') {
    throw new Error(
      "format 'machimoki' is not supported by buildPrintableModelFromMeshes; use exportMachimokiFromMeshes instead",
    )
  }

  const build = await buildPrintableGeometry(
    buildingMeshes,
    terrainMesh,
    bounds,
    options,
    false,
    layerMeshes,
  )
  const { warnings, hollowing } = build
  if (options.includeBridges && !(layerMeshes?.brid.length ?? 0)) {
    warnings.push('橋梁データを取得できなかったため、橋梁は含まれていません')
  }
  if (options.includeRoads && !(layerMeshes?.tran.length ?? 0)) {
    warnings.push('道路データを取得できなかったため、道路の色分けは行われていません')
  }
  if (options.splitAtGround && (options.includeBridges || options.includeRoads)) {
    warnings.push('分割エクスポートでは橋梁・道路の色分けには対応していません')
  }
  const upAxis = options.upAxis ?? 'z-up'
  try {
    if (options.splitAtGround) {
      if (!build.split) {
        throw new Error('分割できませんでした: パーツが生成されませんでした')
      }
      const result = await serializeSplitParts(build.split.frame, build.split.buildings, options)
      return {
        buffer: result.buffer,
        split: result.split,
        warnings,
        hollowing,
      }
    }

    if (!build.manifold) {
      throw new Error('完成モデルが生成されませんでした')
    }
    if (options.format === 'stl') {
      // STL はメッシュが必要なので、ここで1回だけ getMesh する。
      const rawMesh = build.manifold.getMesh()
      const mesh: RawMesh = {
        positions: new Float32Array(rawMesh.vertProperties),
        indices: new Uint32Array(rawMesh.triVerts),
      }
      return { buffer: exportMeshesToSTL([mesh], upAxis), warnings, hollowing }
    }

    if (isMeshExportFormat(options.format)) {
      const mesh = rawMeshFromManifold(build.manifold)
      const colors = assignTriangleColors({
        mesh,
        terrainMesh: build.terrainMesh,
        bridgeMeshes: build.scaledLayerMeshes?.brid,
        roadMeshes: build.scaledLayerMeshes?.tran,
        scale: options.scale ?? 1,
        colors: {
          terrain: options.terrainColor ?? '#ffffff',
          building: options.buildingColor ?? '#ffffff',
          bridge: options.bridgeColor ?? '#8fa3ad',
          road: options.roadColor ?? '#7d7d7d',
        },
      })
      const buffer = await serializeMeshFormat(options.format, mesh, {
        upAxis,
        colors: { palette: colors.palette, perTriangle: colors.perTriangle },
        name: 'machimoki',
      })
      return { buffer, warnings, hollowing }
    }

    // 完成メッシュの三角形ごとに地形・建物・橋梁・道路の色を割り当てる。
    // 1つの object のまま色分けするので、スライサーで分割オブジェクト扱いに
    // ならない。
    const mesh = rawMeshFromManifold(build.manifold)
    const colors = assignTriangleColors({
      mesh,
      terrainMesh: build.terrainMesh,
      bridgeMeshes: build.scaledLayerMeshes?.brid,
      roadMeshes: build.scaledLayerMeshes?.tran,
      scale: options.scale ?? 1,
      colors: {
        terrain: options.terrainColor ?? '#ffffff',
        building: options.buildingColor ?? '#ffffff',
        bridge: options.bridgeColor ?? '#8fa3ad',
        road: options.roadColor ?? '#7d7d7d',
      },
    })
    const metadata = engravingMetadata(options)
    return {
      buffer: exportMeshWithTriangleColorsTo3MF(mesh, colors, upAxis, metadata),
      warnings,
      hollowing,
    }
  } finally {
    // 完成 Manifold / 分割パーツはここで所有権を終える。
    build.manifold?.delete()
    build.split?.frame.delete()
    build.split?.buildings.delete()
  }
}

/**
 * 建物メッシュ群をエクスポートと同じ侵食処理で中空化し、底面が開いたシェルメッシュを返す。
 *
 * プレビュー表示用。地形との統合（底面シャフトの接続）は行わず、建物単体を
 * 開いた底面のシェルとして返す。中空化できない建物は元メッシュ（閉じたソリッド）
 * をそのまま返し、正常なソリッドにできない建物は結果に含めない
 * （エクスポート側の除外規則と同じ）。
 *
 * @param wallThickness 入力メッシュと同じ座標空間でのシェル厚み
 */
export async function buildHollowBuildingShells(
  buildingMeshes: RawMesh[],
  bounds: Bounds,
  wallThickness: number,
  includeSpanningBuildings = false,
): Promise<RawMesh[]> {
  if (!(wallThickness > 0) || !Number.isFinite(wallThickness)) {
    throw new Error(`Invalid wallThickness: ${wallThickness}`)
  }

  const components = await preprocessBuildingMeshes(buildingMeshes)
  const uniqueComponents = dedupeComponents(components)

  const shells: RawMesh[] = []
  for (const comp of uniqueComponents) {
    if (!componentIntersectsBounds(comp, bounds, 1e-2, includeSpanningBuildings)) continue

    // 閉じた底面はそのまま Manifold 化し、開いた底面は底面が単一の凸ループと
    // 確認できるときだけ凸包キャップで修復する（エクスポート側と同じ規則）。
    let solidMesh = comp
    let manifold: Manifold | null = null
    try {
      manifold = await createManifoldFromMesh(solidMesh)
    } catch {
      manifold = null
    }
    if (!manifold && bottomBoundaryIsConvex(comp)) {
      solidMesh = capBuildingBottom(comp)
      try {
        manifold = await createManifoldFromMesh(solidMesh)
      } catch {
        manifold = null
      }
    }
    if (!manifold) continue

    let shellMesh: RawMesh | null = null
    try {
      const manifoldBounds = manifold.boundingBox()
      const minY = manifoldBounds.min[1]
      const maxY = manifoldBounds.max[1]
      // 地形との統合は不要なため、シャフトの下端は建物底面直下でよい
      const result = await buildBuildingCutter(manifold, minY, maxY, wallThickness, minY)
      if (result.status === 'hollowed') {
        const cutter = result.cutter
        try {
          const shell = manifold.subtract(cutter)
          try {
            const mesh = shell.getMesh()
            shellMesh = {
              positions: new Float32Array(mesh.vertProperties),
              indices: new Uint32Array(mesh.triVerts),
            }
          } finally {
            shell.delete()
          }
        } finally {
          cutter.delete()
        }
      }
    } catch {
      shellMesh = null
    } finally {
      manifold.delete()
    }

    // 中空化できない建物は中実のまま表示する
    shells.push(shellMesh ?? solidMesh)
  }

  return shells
}
