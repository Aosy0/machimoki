import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useHasCoarsePointer, useIsCompactLayout } from '../hooks/useMediaQuery'
import {
  Viewer,
  Cesium3DTileset,
  Color,
  ColorGeometryInstanceAttribute,
  BoundingSphere,
  Cartesian2,
  Cartesian3,
  Cartographic,
  Math as CesiumMath,
  SceneMode,
  ShadowMode,
  CesiumTerrainProvider,
  ClippingPlaneCollection,
  CustomShader,
  CustomShaderMode,
  CustomShaderTranslucencyMode,
  Credit,
  CreditDisplay,
  DirectionalLight,
  HeadingPitchRange,
  IntersectionTests,
  LightingModel,
  Matrix3,
  Matrix4,
  OrthographicFrustum,
  PerspectiveFrustum,
  Plane,
  Quaternion,
  SceneTransforms,
  ScreenSpaceEventHandler,
  ScreenSpaceEventType,
  Cesium3DTileFeature,
  Material,
  Transforms,
  UniformType,
} from 'cesium'
import type { Cesium3DTile, Primitive, TerrainProvider } from 'cesium'
import 'cesium/Build/Cesium/Widgets/widgets.css'
// メインスレッドの manifold WASM 設定（断面表示で使用）。
import '../lib/manifoldRuntime'

// Ion不使用のため、Viewer既定のIonロゴを「© Cesium」に置き換える
CreditDisplay.cesiumCredit = new Credit('© Cesium', true)

import type { SelectionBounds } from '../hooks/useRectangleSelection'
import {
  shadowMapSettings,
  type PreviewQualityProfile,
  type ShadowLevel,
} from '../lib/previewQuality'
import { sunLightDirection } from '../lib/previewLighting'
import { placeHoverCard, type Box } from '../lib/hoverCardPlacement'
import { LAYER_COLORS } from '../lib/layerColors'
import { CAD_FACET_LIGHTING_GLSL } from '../lib/cadShader'
import type { PipelineState } from '../types/pipeline'
import {
  resolveMuniCodes,
  findBestTilesetUrl,
  findLayerTilesetUrl,
  getCoverageDetails,
  LAYER_KEYS,
  type LayerType,
  type Lod,
} from '../lib/catalogApi'
import {
  applyClippingToTileset,
  createGlobeClippingPlanes,
  refilterPickPoints,
  refilterSpanning,
  checkFeatureBounds,
} from '../lib/clipping'
import {
  createGsiImageryProvider,
  loadGsiStyle,
  saveGsiStyle,
  GSI_TILE_LABELS,
  GSI_ATTRIBUTION,
  GSI_TILE_STYLES,
  GSI_STORAGE_KEY,
  isContourStyle,
  type GsiTileStyle,
} from '../lib/gsiTileConfig'
import {
  sampleTerrainData,
  buildSolidTerrainPrimitive,
  terrainHeightScaleMatrix,
  type TerrainSampleData,
} from '../lib/solidTerrain'
import {
  estimatePreviewLoad,
  classifyPreviewLoad,
  resolveTerrainGridSize,
  previewMaxZoomDistance,
  isSmallRange,
  isLargeRange,
  isBeyondHardRange,
  pickTerrainLevel,
  createFpsGuard,
  RUNTIME_LOAD_LIMITS,
  type PreviewLoadEstimate,
} from '../lib/previewBudget'
import { finalShapeGeometryKey } from '../lib/finalShapeKey'
import type {
  EngravingFace,
  EngravingLine,
  EngravingOptions,
} from '../../../core/src/engraving/types.ts'
import {
  engravingFaceVectors,
  faceViewDistance,
  faceViewOrthoDistance,
  faceViewOrthoWidth,
  modelVectorToEnu,
} from '../lib/engravingFaceView'
import {
  type EngravingOverlayData,
  type MeshBounds,
  type ScreenPoint,
  type Vec3,
  buildOverlayFaceFrame,
  computeHomography,
  faceLocalToCenter,
  faceLocalToModel,
  homographyScalePxPerMm,
  homographyToMatrix3d,
  modelToEnu,
  pointInFace,
  worldLengthToMm,
} from '../lib/engraving3dOverlay'
import {
  ENGRAVING_CORNERS,
  engravingCornerPoint,
  engravingCornerScale,
  engravingResizeCursor,
  hitEngravingCornerAtScreen,
  oppositeEngravingCorner,
  scaleEngravingLines,
  type EngravingCorner,
  type EngravingPointMm,
} from '../lib/engravingEditor'
import {
  type CachedFinalShapeMesh,
  type CachedMeshPart,
  type CachedSplitMesh,
  loadFinalShapeCache,
  saveFinalShapeCache,
} from '../lib/finalShapeCache'
import { buildFinalShapeInWorker, terminateFinalShapeWorker } from '../lib/finalShape'
import { summarizeFinalShapeWarnings } from '../lib/finalShapeWarnings'
import {
  clearSectionSource,
  cutSection,
  setSectionSource,
  terminateSectionWorker,
} from '../lib/sectionWorker'
import type { SectionSourcePart } from '../lib/sectionWorker'
import {
  buildEngineMeshPrimitive,
  setSectionClip,
  setShellDeform,
} from '../lib/engineMeshPrimitive'
import { type BottomDeformPart, bottomDeformTargets, setBottomDeform } from '../lib/bottomDeform'
import {
  buildingMeshesKey,
  loadBuildingMeshes,
  loadTerrainSample,
  terrainSampleKey,
} from '../lib/meshDataCache'
import ModelSizeOverlay from './ModelSizeOverlay'
import BuildingListPanel, { type BuildingListItem } from './BuildingListPanel'
import Icon from './ui/Icon'

// 建物ホバー時のハイライト色。
// Cesium3DTileFeature.featureId はタイル(content)毎に 0 から振られるため、
// tileset 共通の uniform で ID 一致を取ると同一 batchId の他棟まで光ってしまう。
// feature.color に設定して棟単位で乗算させる（ダミー色は白固定）。
const HOVER_COLOR = Color.fromCssColorString('#ff9800')

function colorToSrgbCartesian3(color: Color): Cartesian3 {
  return new Cartesian3(color.red, color.green, color.blue)
}

export const DEFAULT_BUILDING_COLOR = '#ffffff'

/** 3Dビューのプリセット。heading/pitch(度) と真上表示フラグ。 */
const VIEW_PRESETS = [
  ['top', '真上', 0, -90, true],
  ['iso', '斜め', 35, -45, false],
  ['south', '南', 0, -45, false],
  ['north', '北', 180, -45, false],
  ['east', '東', 90, -45, false],
  ['west', '西', 270, -45, false],
  ['side', '真横', 0, 0, false],
  ['bottom', '下から', 0, 90, false],
] as const

// 地面クランプの余裕(m)。includeTerrain=true では Cesium の地面衝突判定が無効なため、
// ズームで地形メッシュの裏へ抜けて見えるのを防ぐ(preRender で地表+この値まで戻す)。
const CAMERA_GROUND_CLEARANCE = 2

// ソリッド地形の底面より下へ潜るときの余裕(m)。底面開口(中空シェル)の内側を
// 下から覗けるよう、地表クランプを底面厚み+この値だけ緩める。
const CAMERA_UNDER_CLEARANCE = 0.5

/* プリセット視点（真上/斜めなど）へ飛ぶアニメーション時間（秒）。 */
const PRESET_VIEW_ANIM_SEC = 0.7

// 刻印モード: 面ビューへの切替・モード終了時の視点復帰アニメーション時間(ms)。
const ENGRAVING_CAMERA_ANIM_MS = 500
// 刻印モードの自前ズーム感度（1ノッチ=deltaY 100 で約1.1倍）。
const ENGRAVING_ZOOM_PER_PIXEL = Math.log(1.1) / 100
// 刻印モードの自前ズーム距離クランプ（面ビュー距離に対する倍率）。
const ENGRAVING_ZOOM_MIN_FACTOR = 0.25
const ENGRAVING_ZOOM_MAX_FACTOR = 8
// 刻印オーバーレイのフェードイン用クラス（frontend/src/index.css）。
const ENGRAVING_OVERLAY_FADE_CLASS = 'machimoki-engraving-overlay-in'
// 刻印ブロックの四隅ハンドルは画面座標で一定の大きさにする（CSS px）。
const ENGRAVING_HANDLE_SIZE_PX = 12
// 当たり半径も画面座標で確保する（24×24 の操作領域）。
const ENGRAVING_HANDLE_HIT_RADIUS_PX = 12
// タッチ操作では 44×44 の操作領域を確保する（WCAG 2.5.5）。
const ENGRAVING_TOUCH_HANDLE_HIT_RADIUS_PX = 22

/** ワールド座標のカメラ姿勢（位置・視線・上方向）。 */
interface CameraPose {
  position: Cartesian3
  direction: Cartesian3
  up: Cartesian3
}

/** 刻印モードの自前ズームが使う面ビュー状態（注視点・向き・距離）。 */
interface EngravingZoomState {
  centerWorld: Cartesian3
  direction: Cartesian3
  up: Cartesian3
  /** 面ビューを適用したときのカメラ距離。 */
  distance: number
  /** 完成形状のバウンディング球半径（ズーム量の基準）。 */
  radius: number
}

/** OS の「視差効果を減らす」設定。アニメーションを無効化する。 */
function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

function createBuildingCustomShader(color: Color): CustomShader {
  return new CustomShader({
    mode: CustomShaderMode.REPLACE_MATERIAL,
    // 地形・最終形状と同じCAD調の明るさ計算にする。PBRのままだと
    // PBR Neutralトーンマップ+linear→sRGBで白が255にならず、
    // 地形(自作CADシェーダー)と色がズレる。
    lightingModel: LightingModel.UNLIT,
    translucencyMode: CustomShaderTranslucencyMode.OPAQUE,
    uniforms: {
      u_buildingColor: {
        type: UniformType.VEC3,
        value: colorToSrgbCartesian3(color),
      },
    },
    fragmentShaderText: `
      ${CAD_FACET_LIGHTING_GLSL}

      void fragmentMain(FragmentInput fsInput, inout czm_modelMaterial material) {
        float lightFactor = cadFacetLightFactor(fsInput.attributes.positionEC);
        // UNLITでは material.diffuse(linear) が最後に linear→sRGB される。
        // 地形のCADシェーダーと同じ表示色になるよう、sRGB側で明るさを掛けてから
        // linearへ戻す（地形は sRGB のまま v_color * lightFactor を出力している）。
        material.diffuse = czm_srgbToLinear(u_buildingColor * lightFactor);
        material.alpha = 1.0;
      }
    `,
  })
}

/**
 * 橋梁・道路レイヤーの表示設定。
 * 道路（tran）は地表と同一面に載るため、Zファイトを避けてわずかに持ち上げる。
 */
const LAYER_LIFT_METERS: Record<LayerType, number> = { brid: 0, tran: 0.3 }

function layerColor(layer: LayerType): Color {
  return Color.fromCssColorString(LAYER_COLORS[layer])
}

/** レイヤーのタイルセットを持ち上げる modelMatrix（持ち上げ不要なら undefined）。 */
function layerModelMatrix(bounds: SelectionBounds, layer: LayerType): Matrix4 | undefined {
  const lift = LAYER_LIFT_METERS[layer]
  if (lift === 0) return undefined
  const center = Cartesian3.fromDegrees(
    (bounds.west + bounds.east) / 2,
    (bounds.south + bounds.north) / 2,
    0,
  )
  // 地表面の法線はほぼ位置ベクトルの向きと一致する（持ち上げ量は1m未満）。
  const up = Cartesian3.normalize(center, new Cartesian3())
  return Matrix4.fromTranslation(Cartesian3.multiplyByScalar(up, lift, new Cartesian3()))
}

/**
 * Cesium3DTileset の clippingPlanes はタイルセット原点（ルート bounding sphere 中心）の
 * ENU フレームで解釈される。createGlobeClippingPlanes は選択範囲中心の ENU を
 * modelMatrix に持つため、原点行列の逆行列を前置してフレームを合わせる。
 */
function layerClippingPlanes(
  tileset: Cesium3DTileset,
  bounds: SelectionBounds,
): ClippingPlaneCollection {
  const planes = createGlobeClippingPlanes(bounds)
  const origin = (tileset as unknown as { clippingPlanesOriginMatrix?: Matrix4 })
    .clippingPlanesOriginMatrix
  if (origin) {
    planes.modelMatrix = Matrix4.multiply(
      Matrix4.inverse(origin, new Matrix4()),
      planes.modelMatrix,
      new Matrix4(),
    )
  }
  return planes
}

function clearGlobeClippingPlanes(globe: {
  clippingPlanes: ClippingPlaneCollection | undefined
}): void {
  globe.clippingPlanes = undefined
}

// 平行投影中のホイールズーム。Cesium のズームはカメラ位置を動かすだけで
// ortho の frustum.width を変えないため見た目の拡大率が変化しない。
// enableZoom を切って width を直接スケールする(1ノッチ≒5%)。
const ORTHO_ZOOM_MIN_WIDTH = 1
const ORTHO_ZOOM_MAX_WIDTH = 20000
const ORTHO_ZOOM_PER_NOTCH = 0.0005

function attachOrthographicZoom(viewer: Viewer): () => void {
  const controller = viewer.scene.screenSpaceCameraController
  controller.enableZoom = false
  const canvas = viewer.scene.canvas
  const clampWidth = (width: number): number =>
    Math.min(Math.max(width, ORTHO_ZOOM_MIN_WIDTH), ORTHO_ZOOM_MAX_WIDTH)
  const onWheel = (e: WheelEvent): void => {
    if (viewer.isDestroyed()) return
    const frustum = viewer.camera.frustum
    if (!(frustum instanceof OrthographicFrustum)) return
    const width = frustum.width
    if (typeof width !== 'number' || !Number.isFinite(width)) return
    e.preventDefault()
    // Firefox等の line 単位ホイールをピクセル相当へ揃える
    const delta = e.deltaMode === WheelEvent.DOM_DELTA_LINE ? e.deltaY * 40 : e.deltaY
    const factor = Math.exp(delta * ORTHO_ZOOM_PER_NOTCH)
    frustum.width = clampWidth(width * factor)
    viewer.scene.requestRender()
  }

  // 平行投影では Cesium 標準のピンチズームも無効になるため、2本指の距離で代替する。
  let pinchStartDistance: number | null = null
  let pinchStartWidth = 0
  const touchDistance = (touches: TouchList): number =>
    Math.hypot(touches[0].clientX - touches[1].clientX, touches[0].clientY - touches[1].clientY)
  const onTouchStart = (e: TouchEvent): void => {
    if (viewer.isDestroyed() || e.touches.length !== 2) return
    const frustum = viewer.camera.frustum
    if (!(frustum instanceof OrthographicFrustum)) return
    const width = frustum.width
    if (typeof width !== 'number' || !Number.isFinite(width)) return
    pinchStartDistance = touchDistance(e.touches)
    pinchStartWidth = width
    e.preventDefault()
  }
  const onTouchMove = (e: TouchEvent): void => {
    if (viewer.isDestroyed() || e.touches.length !== 2 || pinchStartDistance === null) return
    const frustum = viewer.camera.frustum
    if (!(frustum instanceof OrthographicFrustum)) return
    const distance = touchDistance(e.touches)
    if (distance <= 0 || pinchStartDistance <= 0) return
    frustum.width = clampWidth(pinchStartWidth * (pinchStartDistance / distance))
    e.preventDefault()
    viewer.scene.requestRender()
  }
  const onTouchEnd = (e: TouchEvent): void => {
    if (e.touches.length < 2) pinchStartDistance = null
  }

  canvas.addEventListener('wheel', onWheel, { passive: false })
  canvas.addEventListener('touchstart', onTouchStart, { passive: false })
  canvas.addEventListener('touchmove', onTouchMove, { passive: false })
  canvas.addEventListener('touchend', onTouchEnd)
  canvas.addEventListener('touchcancel', onTouchEnd)
  return () => {
    canvas.removeEventListener('wheel', onWheel)
    canvas.removeEventListener('touchstart', onTouchStart)
    canvas.removeEventListener('touchmove', onTouchMove)
    canvas.removeEventListener('touchend', onTouchEnd)
    canvas.removeEventListener('touchcancel', onTouchEnd)
    if (!viewer.isDestroyed()) {
      controller.enableZoom = true
    }
  }
}

function applyContour(viewer: Viewer, style: GsiTileStyle): void {
  const globe: any = viewer.scene.globe
  const tp: any = globe.terrainProvider
  const isEllipsoid =
    !tp || tp.constructor?.name === 'EllipsoidTerrainProvider' || tp.availability === undefined
  if (!isContourStyle(style) || isEllipsoid) {
    globe.material = undefined
    viewer.scene.requestRender()
    return
  }
  try {
    const carto = (viewer.camera as any).positionCartographic
    let h: number
    if (carto) {
      h = carto.height
    } else {
      const mag = (viewer.camera as any).getMagnitude?.()
      h = typeof mag === 'number' && Number.isFinite(mag) ? mag - 6378137 : 10000
    }
    if (h > 100000) {
      globe.material = undefined
      viewer.scene.requestRender()
      return
    }
    const spacing = h > 30000 ? 100 : h > 15000 ? 50 : h > 8000 ? 20 : 10
    const mat: any = Material.fromType(Material.ElevationContourType)
    mat.uniforms.spacing = spacing
    mat.uniforms.width = 1.5
    mat.uniforms.color = Color.fromCssColorString('#5a3a1a').withAlpha(0.6)
    globe.material = mat
  } catch {
    globe.material = undefined
  }
  viewer.scene.requestRender()
}

interface ContourDebugInfo {
  mode: string
  cartoHeight: number | null
  magHeight: number | null
  posZ: number | null
  rectHeight: number | null
  gsiStyle: string
  materialType: string | null
  spacing: number | null
  width: number | null
  color: string | null
  terrainType: string
  isEllipsoid: boolean
  hasAvailability: boolean
  terrainReady: boolean
  contourActive: boolean
  contourReason: string
  spacingUsed: number | null
}

function collectContourDebugInfo(v: Viewer, style: GsiTileStyle): ContourDebugInfo {
  const globe: any = v.scene.globe
  const tp: any = globe.terrainProvider
  const isEllipsoid =
    !tp || tp.constructor?.name === 'EllipsoidTerrainProvider' || tp.availability === undefined
  const mat: any = globe.material
  const camera = v.camera
  const mode =
    v.scene.mode === SceneMode.SCENE2D
      ? '2D'
      : v.scene.mode === SceneMode.SCENE3D
        ? '3D'
        : v.scene.mode === SceneMode.COLUMBUS_VIEW
          ? 'CV'
          : 'MORPH'

  const carto = camera.positionCartographic
  const cartoHeight = carto ? carto.height : null

  let magHeight: number | null = null
  try {
    const mag = (camera as any).getMagnitude?.()
    if (typeof mag === 'number' && Number.isFinite(mag)) magHeight = mag - 6378137
  } catch {}

  const posZ = camera.position ? camera.position.z : null

  let rectHeight: number | null = null
  try {
    if (v.scene.mode === SceneMode.SCENE2D) {
      const f = camera.frustum as any
      if (
        typeof f?.right === 'number' &&
        typeof f?.left === 'number' &&
        typeof f?.top === 'number' &&
        typeof f?.bottom === 'number'
      ) {
        rectHeight = Math.max(f.right - f.left, f.top - f.bottom)
      }
    } else {
      const rect = camera.computeViewRectangle()
      if (rect) {
        const dest = camera.getRectangleCameraCoordinates(rect)
        if (dest) rectHeight = Cartographic.fromCartesian(dest).height
      }
    }
  } catch {}

  const materialType = mat?.type ?? null
  const spacing = mat?.uniforms?.spacing ?? null
  const width = mat?.uniforms?.width ?? null
  const color = mat?.uniforms?.color
    ? `rgba(${Math.round(mat.uniforms.color.red * 255)},${Math.round(mat.uniforms.color.green * 255)},${Math.round(mat.uniforms.color.blue * 255)},${mat.uniforms.color.alpha.toFixed(2)})`
    : null

  const terrainType = tp?.constructor?.name ?? 'none'
  const hasAvailability = tp?.availability !== undefined
  const terrainReady = tp?.ready ?? false

  const h = cartoHeight ?? magHeight ?? 10000
  let contourActive = false
  let contourReason = ''
  let spacingUsed: number | null = null
  if (!isContourStyle(style)) {
    contourReason = `style=${style} は等高線スタイルではない`
  } else if (isEllipsoid) {
    contourReason = 'terrain=Ellipsoid (availability無し)'
  } else if (h > 40000) {
    contourReason = `height ${h.toFixed(0)}m > 40000m`
  } else {
    contourActive = true
    spacingUsed = h > 20000 ? 50 : h > 8000 ? 20 : 10
    contourReason = `適用中 (spacing=${spacingUsed})`
  }

  return {
    mode,
    cartoHeight,
    magHeight,
    posZ,
    rectHeight,
    gsiStyle: style,
    materialType,
    spacing,
    width,
    color,
    terrainType,
    isEllipsoid,
    hasAvailability,
    terrainReady,
    contourActive,
    contourReason,
    spacingUsed,
  }
}

function fmtNum(n: number | null): string {
  return n == null || !Number.isFinite(n) ? '--' : Math.round(n).toLocaleString()
}

function ContourDebugPanel({
  info,
  collapsed,
  onToggle,
}: {
  info: ContourDebugInfo | null
  collapsed: boolean
  onToggle: () => void
}) {
  if (!info) return null
  return (
    <div
      data-testid="contour-debug"
      data-overlay-zone="contour-debug"
      style={{
        background: 'var(--surface)',
        color: 'var(--text)',
        border: '1px solid var(--border-strong)',
        borderRadius: 'var(--radius-panel)',
        padding: '8px 12px',
        fontSize: '12px',
        fontFamily: 'ui-monospace, "SF Mono", "Cascadia Mono", monospace',
        backdropFilter: 'blur(4px)',
        maxWidth: '380px',
        pointerEvents: 'auto',
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '8px',
        }}
      >
        <span style={{ fontWeight: 500, color: 'var(--text-dim)' }}>
          CONTOUR DEBUG ({info.mode})
        </span>
        <button
          onClick={onToggle}
          aria-label={collapsed ? '展開' : '折りたたむ'}
          aria-expanded={!collapsed}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            width: 32,
            height: 32,
            background: 'transparent',
            color: 'var(--text)',
            border: '1px solid var(--border-strong)',
            borderRadius: 'var(--radius-control)',
            padding: 0,
            cursor: 'pointer',
            lineHeight: 1,
          }}
        >
          <Icon name={collapsed ? 'chevron-right' : 'chevron-down'} size={16} />
        </button>
      </div>
      {!collapsed && (
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: '4px',
            lineHeight: 1.5,
            marginTop: '8px',
          }}
        >
          <div>
            Height: <b>{fmtNum(info.cartoHeight)}m</b>{' '}
            <span style={{ color: 'var(--text-muted)' }}>
              (carto: {fmtNum(info.cartoHeight)}, mag: {fmtNum(info.magHeight)}
              {info.mode === '2D' ? `, z: ${fmtNum(info.posZ)}` : ''}, rect:{' '}
              {fmtNum(info.rectHeight)})
            </span>
          </div>
          <div>Style: {info.gsiStyle}</div>
          <div>
            Material: {info.materialType ?? 'none'}
            {info.spacing != null && ` spacing:${info.spacing} width:${info.width}`}
            {info.color != null && ` color:${info.color}`}
          </div>
          <div>
            Terrain: {info.terrainType} ready:{info.terrainReady ? 'true' : 'false'} isEllipsoid:
            {info.isEllipsoid ? 'true' : 'false'} availability:{info.hasAvailability ? '有' : '無'}
          </div>
          <div
            style={{ color: info.contourActive ? 'var(--text)' : 'var(--warn)', fontWeight: 500 }}
          >
            ContourActive: {info.contourActive ? 'true' : 'false'} ({info.contourReason})
          </div>
        </div>
      )}
    </div>
  )
}

function sameBounds(a: SelectionBounds, b: SelectionBounds): boolean {
  return a.west === b.west && a.south === b.south && a.east === b.east && a.north === b.north
}

/** Cesium3DTileset.statistics は公開型定義に無いため、必要なフィールドだけ型付けして読む。 */
interface TilesetStatsLike {
  numberOfPendingRequests: number
  numberOfTilesProcessing: number
  numberOfTrianglesSelected: number
  numberOfCommands: number
  numberOfFeaturesSelected?: number
  numberOfFeaturesLoaded?: number
  numberOfTilesWithContentReady?: number
  numberOfTilesTotal?: number
}

function tilesetStats(ts: Cesium3DTileset): TilesetStatsLike {
  return (ts as unknown as { statistics: TilesetStatsLike }).statistics
}

/** 分割表示の2パーツと表示オフセット（finalShapeSplitRef と同型）。 */
type FinalShapeSplitParts = {
  frame: import('@machimoki/core').RawMesh
  buildings: import('@machimoki/core').RawMesh
  offsetFrame: number
  offsetBuildings: number
  offsetFrameY: number
  offsetBuildingsY: number
}

/** 刻印面のワールド幾何（毎フレームの射影に使う）。 */
interface EngravingOverlayGeometry {
  faceWidthMm: number
  faceHeightMm: number
  positionScale: number
  /** SVG 座標系での面の4隅（左上・右上・右下・左下）。 */
  sourcePoints: ScreenPoint[]
  /** 面ローカル(0,0)（=面の左下）のワールド座標。 */
  originWorld: Cartesian3
  centerWorld: Cartesian3
  uWorld: Cartesian3
  vWorld: Cartesian3
  normalWorld: Cartesian3
  /** SVG 4隅 (0,0),(W,0),(W,H),(0,H) のワールド座標。 */
  cornersWorld: Cartesian3[]
}

/** 刻印面フレームのキャッシュ（メッシュ・面・変換が変わったときだけ再計算する）。 */
interface EngravingOverlayGeometryCache {
  mesh: import('@machimoki/core').RawMesh
  split: FinalShapeSplitParts | null
  face: EngravingFace
  widthMm: number
  heightMm: number
  centerMatrix: Matrix4
  positionScale: number
  geometry: EngravingOverlayGeometry | null
}

/** 3Dシーン内の追加読み込み（橋・道路・地図画像）の進行状態。 */
export interface SceneLoadState {
  bridges: boolean
  roads: boolean
  imagery: boolean
}

interface Preview3DProps {
  selectionBounds: SelectionBounds | null
  /** 端末に応じた描画品質（影・MSAA・AO・解像度）。 */
  quality: PreviewQualityProfile
  lod: Lod
  onPipelineStateChange?: (state: PipelineState) => void
  /** ベースプレビューの表示準備ができたか（選択ポップアップのボタン用）。 */
  onPreviewReadyChange?: (ready: boolean) => void
  /** 地図へ戻る（範囲選択画面への遷移アニメーションを起動する）。 */
  onReturnToMap?: () => void
  showTerrainImagery?: boolean
  terrainThickness?: number
  /** 地形プレビューの高さ倍率（表示専用、エクスポートに影響しない）。 */
  terrainHeightScale?: number
  flattenBottom?: boolean
  openBottom?: boolean
  shellThickness?: number
  /** 建物内部も中空化する（エクスポートの hollowBuildings と同じ意味）。 */
  hollowBuildings?: boolean
  reflectActualElevation?: boolean
  terrainGridSize?: number | null
  includeTerrain?: boolean
  buildingColor?: string
  terrainColor?: string
  scale?: number
  onScaleChange?: (newScale: number) => void
  includeSpanningBuildings?: boolean
  pickPoints?: Array<{ lon: number; lat: number }>
  excludedBuildingIds?: string[]
  onExcludedBuildingIdsChange?: (ids: string[]) => void
  isDevMode?: boolean
  /** サイズ・データ量起因で地形のみ表示になったとき true（App側の自動地形解像度・エクスポートに反映）。 */
  onTerrainResolutionBoostChange?: (boost: boolean) => void
  /** 建物表示のON/OFF（サイドパネルのトグル）。 */
  buildingsVisible?: boolean
  /** 建物表示のON/OFF変更をAppへ通知する（バナーの切替ボタン用）。 */
  onBuildingsVisibleChange?: (visible: boolean) => void
  /** 橋梁モデル（PLATEAU brid）の重ね表示。 */
  bridgesVisible?: boolean
  /** 道路モデル（PLATEAU tran）の重ね表示。 */
  roadsVisible?: boolean
  /** 橋・道路・地図画像の読み込み状態が変わったときAppへ通知する。 */
  onSceneLoadChange?: (state: SceneLoadState) => void
  /** 影の濃さ（サイドパネルの選択）。 */
  shadowLevel?: ShadowLevel
  /**
   * 分割（土台と建物を左右に並べて表示）。App から
   * `openBottom && splitAtGround` の AND 結果が渡される。
   */
  splitAtGround?: boolean
  /**
   * 重い処理（最終形状生成・断面派生・中空シェル生成）の進行中フラグ。
   * すべて終わるまで true のまま App 側でオーバーレイを維持する。
   */
  onBusyChange?: (busy: boolean) => void
  /** 刻印設定（完成形状の生成に渡す）。enabled のときだけ形状に影響する。 */
  engraving?: EngravingOptions | null
  /**
   * 刻印モードで正面表示する面。face / nonce が変わるたびに完成形状の面へ
   * カメラを向け直す（同じ値の再指定では視点を動かさない）。
   */
  engravingView?: { face: EngravingFace; nonce: number } | null
  /**
   * 3Dモデル上に重ねる刻印オーバーレイ。null の間は表示・ドラッグとも無効。
   * 刻印モード中はカメラの回転・チルト・平行移動を無効化し、自前ズームにする。
   */
  engravingOverlay?: EngravingOverlayData | null
  /** 3Dモデル上でのドラッグ結果（刻印ブロック中心比 0..1）。 */
  onEngravingPositionChange?: (centerX: number, centerY: number) => void
  /** 編集中の刻印設定（未反映の値を含む）。3D上の拡大縮小の基準に使う。 */
  engravingDraft?: EngravingOptions | null
  /**
   * 3Dモデル上の四隅ハンドルのドラッグ結果。lines は掴んだ時点の設定を
   * 一様拡大したもの、fixedCorner は位置を固定する対角の隅、anchor はその面ローカルmm。
   */
  onEngravingResize?: (
    lines: EngravingLine[],
    fixedCorner: EngravingCorner,
    anchor: EngravingPointMm,
  ) => void
  /**
   * 刻印モード中か。モード中は完成形状を表示し、カメラ操作ロック・
   * 3Dオーバーレイ・自前ズームを有効にする。終了時は開始前の視点へ戻す。
   */
  engravingMode?: boolean
}

/** プレビュー右上のビュー操作（視点・投影・地図スタイル）共通の体裁。 */
const VIEW_CONTROL_STYLE = {
  height: 32,
  padding: '0 8px',
  borderRadius: 'var(--radius-control)',
  border: '1px solid var(--border-strong)',
  background: 'var(--surface)',
  color: 'var(--text)',
  fontSize: '12px',
  fontWeight: 500,
  lineHeight: 1,
  cursor: 'pointer',
  whiteSpace: 'nowrap',
  backdropFilter: 'blur(4px)',
} as const

/** 完成形状の警告帯に置く操作ボタン（地形のみ表示 / 建物を表示）の体裁。 */
const WARNING_ACTION_STYLE = {
  minHeight: 32,
  padding: '0 8px',
  background: 'var(--border)',
  color: 'var(--text)',
  border: '1px solid var(--border-strong)',
  borderRadius: 'var(--radius-control)',
  fontSize: '12px',
  fontWeight: 500,
  cursor: 'pointer',
  flexShrink: 0,
} as const

export default function Preview3D({
  selectionBounds,
  quality,
  lod,
  onPipelineStateChange,
  onPreviewReadyChange,
  onReturnToMap,
  showTerrainImagery = false,
  terrainThickness = 10,
  terrainHeightScale = 1,
  flattenBottom = true,
  openBottom = false,
  shellThickness = 1.6,
  hollowBuildings = true,
  reflectActualElevation = false,
  terrainGridSize,
  includeTerrain = true,
  buildingColor = DEFAULT_BUILDING_COLOR,
  terrainColor = '#ffffff',
  scale = 1,
  onScaleChange,
  includeSpanningBuildings = false,
  pickPoints,
  excludedBuildingIds,
  onExcludedBuildingIdsChange,
  isDevMode = false,
  onTerrainResolutionBoostChange,
  buildingsVisible = true,
  onBuildingsVisibleChange,
  bridgesVisible = false,
  roadsVisible = false,
  onSceneLoadChange,
  shadowLevel = 'normal',
  onBusyChange,
  splitAtGround = false,
  engraving = null,
  engravingView = null,
  engravingOverlay = null,
  onEngravingPositionChange,
  onEngravingResize,
  engravingDraft = null,
  engravingMode = false,
}: Preview3DProps) {
  const wrapperRef = useRef<HTMLDivElement>(null)
  const containerRef = useRef<HTMLDivElement>(null)
  const viewerRef = useRef<Viewer | null>(null)
  const tilesetsRef = useRef<Cesium3DTileset[]>([])
  const hasCoarsePointer = useHasCoarsePointer()
  const isCompact = useIsCompactLayout()
  const solidTerrainPrimitiveRef = useRef<Primitive[] | null>(null)
  // 最終形状プレビュー（エクスポートと同一の完成メッシュ）の表示状態。
  const finalShapePrimitiveRef = useRef<Primitive | null>(null)
  // 分割表示時（splitAtGround）の2プリミティブ（[0]=土台frame 左、[1]=建物buildings 右）。
  // 非分割時は空で、finalShapePrimitiveRef の単体表示になる。
  const finalShapeSplitPrimitivesRef = useRef<Primitive[]>([])
  // 分割表示の再構築用（色替え時の作り直しでオフセットを再現する）。
  const finalShapeSplitRef = useRef<FinalShapeSplitParts | null>(null)
  // 分割パーツの左右間隔（合体メッシュ幅に対する比率）。1箇所で調整可能にする。
  // 2つの合成 bbox が元の中心に来るようオフセットする。
  const SPLIT_GAP_RATIO = 0.125
  const finalShapeActiveRef = useRef(false)
  const finalShapeRequestIdRef = useRef(0)
  // 最終形状を生成中か（生成完了までの間、ベース再構築を後回しにする判定に使う）。
  const finalShapeGeneratingRef = useRef(false)
  // 生成中の幾何キー。同じキーの二重起動（データ取得の重複）を防ぐ。
  const finalShapeInFlightKeyRef = useRef<string | null>(null)
  // 自動生成の重複防止。要求済みの幾何キーと同じキーでは再生成しない
  // （色など表示だけの変更では生成パイプラインを走らせない）。
  const finalShapeRequestedKeyRef = useRef<string | null>(null)
  // 現在表示中の最終形状の見た目キー（色）。変化時はプリミティブだけ作り直す。
  const finalShapeAppearanceKeyRef = useRef<string | null>(null)
  // 現在表示中の完成メッシュに対応する幾何キー。生成中に古いメッシュで
  // 見た目更新してしまわないためのガードに使う。
  const finalShapeBuiltGeometryKeyRef = useRef<string | null>(null)
  const finalShapeAutoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  // ベースプレビュー（タイル・地形）の読み込み完了フラグ。完了前は最終形状を生成しない。
  const baseReadyRef = useRef(false)
  // 現在の幾何キーに対する永続キャッシュの照会結果。ヒット時はベース読込を待たずに
  // 生成を始め、読み込んだメッシュも保持して生成時の再読み込みを避ける。
  const finalShapeCacheProbeRef = useRef<{
    key: string
    hit: boolean
    mesh: CachedFinalShapeMesh | null
  } | null>(null)
  const finalShapeCacheProbeIdRef = useRef(0)
  // キャッシュ照会の結果を自動生成ウォッチャーへ伝えるための再レンダー用。
  const [, bumpFinalShapeCacheProbeVersion] = useState(0)
  const [finalShapeOn, setFinalShapeOn] = useState(false)
  const [finalShapeWarnings, setFinalShapeWarnings] = useState<string[]>([])
  // 建物ごとの除外理由は数十件になることがあるため、詳細は既定で畳む。
  const [finalShapeWarningsOpen, setFinalShapeWarningsOpen] = useState(false)
  const finalShapeWarningSummary = summarizeFinalShapeWarnings(finalShapeWarnings)
  // 見た目更新時に警告表示を維持するための現在値。
  const finalShapeWarningsRef = useRef<string[]>([])
  // 断面表示用。完成メッシュ自体は上書きせず、毎回この ref から派生生成する。
  const finalShapeMeshRef = useRef<import('@machimoki/core').RawMesh | null>(null)
  // 断面表示用の切断面（ハッチ）プリミティブ。本体は最終形状プリミティブを
  // シェーダーでクリップして使い回す（形状は作り直さない）。
  const finalShapeSectionPrimitiveRef = useRef<Primitive[]>([])
  // 断面表示中の本体（最終形状プリミティブ）と元メッシュのX範囲。
  const finalShapeSectionBodyRef = useRef<Array<{
    primitive: Primitive
    minX: number
    maxX: number
  }> | null>(null)
  // 地形厚みのライブ変形（底面だけを ΔT 動かす）に使うパーツ情報。
  const finalShapeDeformPartsRef = useRef<BottomDeformPart[] | null>(null)
  // 変形対象の本体と切断面。partIndex は finalShapeDeformPartsRef の添字。
  const finalShapeBodyDeformRef = useRef<Array<{ primitive: Primitive; partIndex: number }>>([])
  const finalShapeCapDeformRef = useRef<Array<{ primitive: Primitive; partIndex: number }>>([])
  // 表示中の完成メッシュを作ったときの地形厚み（mm）。
  const finalShapeBuiltThicknessRef = useRef<number | null>(null)
  // このメッシュを作ったときのシェル厚み（mm）。空洞面のライブ変形の基準になる。
  const finalShapeBuiltShellRef = useRef<number | null>(null)
  const finalShapeSectionRequestIdRef = useRef(0)
  // 表示中の断面元（完成メッシュ／分割パーツ）の版。再切断の要否判定に使う。
  const finalShapeSectionSourceIdRef = useRef(0)
  // 断面派生が進行中か（セーフティ effect の二重実行防止）。
  const finalShapeSectionPendingRef = useRef(false)
  // 最終形状生成時と同じ変換・色（断面プリミティブ化に使い回す）。
  const finalShapeRenderRef = useRef<{
    centerMatrix: Matrix4
    positionScale: number
    color: string
    flat: boolean
    cadShaded: boolean
    shadows: ShadowMode
  } | null>(null)
  const [sectionOn, setSectionOn] = useState(false)
  const [sectionT, setSectionT] = useState(0.5)
  const [sectionKeep, setSectionKeep] = useState<'min' | 'max'>('min')
  // 生成完了時に最新の断面位置・側を使うための現在値（生成中のスライダー変更にも追従）。
  const sectionStateRef = useRef({ t: sectionT, keep: sectionKeep })
  sectionStateRef.current = { t: sectionT, keep: sectionKeep }
  const sectionOnRef = useRef(sectionOn)
  sectionOnRef.current = sectionOn
  // 初回のサイレント先読み生成（ベース準備完了後に1回だけ）の状態。
  const prefetchedFinalShapeRef = useRef<{ key: string; mesh: CachedFinalShapeMesh } | null>(null)
  const prefetchBoundsRef = useRef<string | null>(null)
  const prefetchInFlightRef = useRef(false)
  // 先読み用の requestId（表示生成の正のIDと衝突しないよう負数を使う）。
  const prefetchRequestIdRef = useRef(-1)
  // 現在のパラメータでの幾何キー（先読み結果が古くなっていないかの判定用）。
  const currentFinalShapeKeyRef = useRef<string | null>(null)
  // 断面の陰影切替（false=向きによる陰影、true=フラット固定）。設定はリセットしない。
  const [sectionFlatShading, setSectionFlatShading] = useState(false)
  const sectionFlatShadingRef = useRef(false)
  const gsiLayerRef = useRef<any>(null)
  // 画像レイヤーに実際に貼ったスタイル。貼り直しの要否判定に使う。
  const appliedImageryStyleRef = useRef<GsiTileStyle | null>(null)
  const terrainSampleCacheRef = useRef<TerrainSampleData | null>(null)
  const buildingMinYCacheRef = useRef<Map<string, number | null>>(new Map())
  const appliedTerrainParamsRef = useRef<{
    terrainThickness: number
    flattenBottom: boolean
    openBottom: boolean
    shellThickness: number
    reflectActualElevation: boolean
    terrainColor: string
  } | null>(null)
  // 最終形状の表示中・生成予定/生成中は、隠れて見えないベースプレビューの
  // 再構築を後回しにする。解除時に最新化する。
  // ・basePreview: タイル/地形を含むベース全体（bounds/lod等の変更）
  // ・terrainParams: ソリッド地形のみ（openBottom/厚み等の変更）
  const deferredBasePreviewRef = useRef(false)
  const deferredTerrainParamsRef = useRef(false)
  const [baseRebuildNonce, setBaseRebuildNonce] = useState(0)
  const [terrainParamsNonce, setTerrainParamsNonce] = useState(0)
  const cameraFramedForRef = useRef<SelectionBounds | null>(null)
  const [isOrthographic, setIsOrthographic] = useState(false)
  const [gsiStyle, setGsiStyle] = useState<GsiTileStyle>(() => loadGsiStyle())
  // 地形を含めるとき（＝航空写真ON）は、地図スタイルの選択より航空写真を優先する。
  const imageryStyle: GsiTileStyle = showTerrainImagery ? 'seamlessphoto' : gsiStyle
  const imageryStyleRef = useRef(imageryStyle)
  useEffect(() => {
    imageryStyleRef.current = imageryStyle
  }, [imageryStyle])
  // 地形を含めると globe.show=false で画像が描かれず、航空写真ONでは選択が上書きされる。
  const mapStyleLocked = includeTerrain || showTerrainImagery
  const mapStyleTitle = includeTerrain
    ? '地形を含めるときは地図を表示しません'
    : showTerrainImagery
      ? '航空写真を表示中'
      : undefined
  const terrainBoundingSphereRef = useRef<BoundingSphere | null>(null)
  const [debugInfo, setDebugInfo] = useState<{
    isFallback: boolean
    minTopHeight: number
    variance: number
    buildingMinY: number | null
    delta: number | null
    terrainPrimitive: boolean
  } | null>(null)
  const [contourDebug, setContourDebug] = useState<ContourDebugInfo | null>(null)
  const [contourDebugCollapsed, setContourDebugCollapsed] = useState(false)
  useEffect(() => {
    if (isDevMode) {
      ;(window as any).__terrainDebug = debugInfo
    } else {
      try {
        delete (window as any).__terrainDebug
      } catch {
        void 0
      }
    }
  }, [debugInfo, isDevMode])
  const isDevModeRef = useRef(isDevMode)
  useEffect(() => {
    isDevModeRef.current = isDevMode
  }, [isDevMode])
  const isOrthographicRef = useRef(false)
  const toggleProjectionRef = useRef<(() => void) | null>(null)
  const orthoWheelCleanupRef = useRef<(() => void) | null>(null)
  const applyPresetViewRef = useRef<
    ((headingDeg: number, pitchDeg: number, opts?: { useTop?: boolean }) => void) | null
  >(null)
  // 真上視点から既定の斜め視点へアニメーションする（Appのボタン用）。
  const flyToOverviewRef = useRef<((durationSec?: number) => boolean) | null>(null)
  // ダイブ遷移（Appのボタンから平行投影のまま斜め視点へ）。
  const prepareDiveViewRef = useRef<
    ((info: { centerLon: number; centerLat: number; frustumWidthMeters: number }) => boolean) | null
  >(null)
  const diveToOverviewRef = useRef<((durationSec?: number) => boolean) | null>(null)
  const prepareExitViewRef = useRef<
    ((info: { centerLon: number; centerLat: number; frustumWidthMeters: number }) => boolean) | null
  >(null)
  const exitToTopDownRef = useRef<((durationSec?: number, onDone?: () => void) => boolean) | null>(
    null,
  )
  const exitStateRef = useRef<{
    centerLon: number
    centerLat: number
    targetWidthMeters: number
  } | null>(null)
  const diveRafRef = useRef<number | null>(null)
  const diveStateRef = useRef<{
    centerLon: number
    centerLat: number
    heightMeters: number
    startWidthMeters: number
    landingWidthMeters: number
    bounds: SelectionBounds
  } | null>(null)
  // 刻印面ビュー（最新クロージャを window API から呼ぶための ref）。
  const viewEngravingFaceRef = useRef<((face: EngravingFace) => boolean) | null>(null)
  // 直近に適用した刻印面（動作確認用。完成形状が非表示になったら null に戻す）。
  const engravingViewFaceRef = useRef<EngravingFace | null>(null)
  // 3Dモデル上の刻印オーバーレイ（SVG）。transform は scene.postRender で行列更新する。
  const engravingOverlaySvgRef = useRef<SVGSVGElement | null>(null)
  // 直近フレームの SVG座標（mm）→ 画面px の射影行列（当たり判定に使う）。
  const engravingOverlayHomographyRef = useRef<number[] | null>(null)
  const engravingOverlayRef = useRef<EngravingOverlayData | null>(engravingOverlay)
  engravingOverlayRef.current = engravingOverlay
  const onEngravingPositionChangeRef = useRef(onEngravingPositionChange)
  onEngravingPositionChangeRef.current = onEngravingPositionChange
  const onEngravingResizeRef = useRef(onEngravingResize)
  onEngravingResizeRef.current = onEngravingResize
  const engravingDraftRef = useRef<EngravingOptions | null>(engravingDraft ?? null)
  engravingDraftRef.current = engravingDraft ?? null
  // 刻印モード中だけカメラロック・ドラッグ・オーバーレイ・自前ズームを有効にする。
  const engravingEditActive = engravingMode && engravingOverlay != null
  const engravingEditActiveRef = useRef(engravingEditActive)
  engravingEditActiveRef.current = engravingEditActive
  // 面ビューのカメラ姿勢（自前ズームで up/注視点を固定して再適用する）。
  const engravingZoomRef = useRef<EngravingZoomState | null>(null)
  // 面ビュー・モード復帰のカメラアニメーション。
  const engravingCameraAnimRef = useRef<{ raf: number } | null>(null)
  const engravingCameraAnimatingRef = useRef(false)
  // モード開始前のカメラ姿勢（終了時にアニメーションで戻す）。
  const engravingSavedPoseRef = useRef<CameraPose | null>(null)
  const applyEngravingZoomRef = useRef<((factor: number) => boolean) | null>(null)
  // postRender から最新の更新関数を呼ぶための ref（リスナーは1回だけ登録する）。
  const engravingOverlayUpdateRef = useRef<(() => void) | null>(null)
  // 面フレームの計算結果（毎フレームの bbox 走査を避ける）。
  const engravingOverlayGeometryCacheRef = useRef<EngravingOverlayGeometryCache | null>(null)
  // 位置ドラッグ中の開始状態（掴んだ点と、その時点のブロック中心mm）。null = 非ドラッグ。
  const engravingOverlayDragRef = useRef<{
    pointerId: number
    startUMm: number
    startVMm: number
    centerUMm: number
    centerVMm: number
  } | null>(null)
  // 四隅ハンドルの拡大縮小中に固定する情報（掴んだ時点の行サイズと対角）。
  const engravingOverlayResizeRef = useRef<{
    pointerId: number
    fixedCorner: EngravingCorner
    anchor: EngravingPointMm
    handle: EngravingPointMm
    lines: EngravingLine[]
  } | null>(null)
  // 直近に通知した刻印ブロック中心（動作確認用）。
  const engravingPositionRef = useRef<{ centerX: number; centerY: number } | null>(null)
  const [terrainProvider, setTerrainProvider] = useState<TerrainProvider | null>(null)
  const [terrainError, setTerrainError] = useState<string | null>(null)

  const excludedIdsRef = useRef<Set<string>>(new Set())
  const undoStackRef = useRef<string[]>([])
  const gmlidPropNameRef = useRef<string | null>(null)
  const hoveredFeatureRef = useRef<Cesium3DTileFeature | null>(null)
  const handlerRef = useRef<ScreenSpaceEventHandler | null>(null)
  const tileLoadHandlerRef = useRef<((tile: any) => void) | null>(null)
  const onExcludedChangeRef = useRef(onExcludedBuildingIdsChange)
  const buildingColorRef = useRef(buildingColor)
  const registryRef = useRef<Map<string, BuildingListItem>>(new Map())
  const [excludedCount, setExcludedCount] = useState(0)
  const [excludedIdsState, setExcludedIdsState] = useState<string[]>([])
  const [buildingItems, setBuildingItems] = useState<BuildingListItem[]>([])
  const [listLoading, setListLoading] = useState(false)
  const [buildingLoadProgress, setBuildingLoadProgress] = useState<number | null>(null)
  // 3D側でカーソルが合っている建物。一覧の外部ハイライトとDEVの詳細カードに使う。
  const [hoveredBuildingId, setHoveredBuildingId] = useState<string | null>(null)
  const hoveredBuildingIdRef = useRef<string | null>(null)
  const devCardRef = useRef<HTMLDivElement | null>(null)
  const devCardCursorRef = useRef<{ x: number; y: number } | null>(null)
  const [coverageWarning, setCoverageWarning] = useState<string | null>(null)
  const [forceBuildingsBounds, setForceBuildingsBounds] = useState<SelectionBounds | null>(null)
  const [canForceBuildings, setCanForceBuildings] = useState(false)
  /** サイズ・データ量起因で地形のみ表示中（地形を自動で最高解像度にする）。 */
  const [terrainOnlyBySize, setTerrainOnlyBySize] = useState(false)
  /** 予測警告時に「地形のみ表示」ボタンを出すか。 */
  const [canDowngradeBuildings, setCanDowngradeBuildings] = useState(false)
  const maxTilesRef = useRef(0)
  const pendingMapRef = useRef<Map<Cesium3DTileset, number>>(new Map())
  const progressListenersRef = useRef<
    Map<Cesium3DTileset, (pending: number, processing: number) => void>
  >(new Map())
  const progressThrottleRef = useRef(0)
  // 一覧のローディング表示は初回構築の間だけ。カメラ移動によるタイル精細化では出さない。
  const listLoadSettledRef = useRef(true)
  const listSettleTimerRef = useRef<number | null>(null)
  const listRafRef = useRef<number | null>(null)
  const fpsGuardCleanupRef = useRef<(() => void) | null>(null)
  const statsCheckTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const heavyNowRef = useRef(false)
  // 実測負荷ガード（FPS低下の警告）のON/OFF。設定画面は未実装のため内部フラグで常時ON（将来ここへ設定画面を接続する）。
  const fpsWarningEnabledRef = useRef(true)
  const terrainHeightScaleRef = useRef(terrainHeightScale)
  const buildingsVisibleRef = useRef(buildingsVisible)
  const prevBuildingsVisibleRef = useRef(buildingsVisible)
  // 橋梁・道路レイヤー（建物タイルセットとは別に管理する）。
  const layerTilesetsRef = useRef<Partial<Record<LayerType, Cesium3DTileset[]>>>({})
  // レイヤーを構築した（構築中の）範囲+LOD。変わったら破棄して作り直す。
  const layerLoadKeyRef = useRef<string | null>(null)
  // レイヤーの表示トグル（完成形状の表示切替から復帰するときに使う）。
  const layerVisibleRef = useRef<Partial<Record<LayerType, boolean>>>({})
  // 追加読み込み（橋・道路・地図画像）のUI表示用状態。
  const [layerLoading, setLayerLoading] = useState<Record<LayerType, boolean>>({
    brid: false,
    tran: false,
  })
  const [imageryLoading, setImageryLoading] = useState(false)
  const layerLoadTimerRef = useRef<Partial<Record<LayerType, ReturnType<typeof setTimeout>>>>({})
  const layerLoadAttemptRef = useRef<Partial<Record<LayerType, object>>>({})
  const imageryLoadCancelRef = useRef<(() => void) | null>(null)

  // 追加読み込みの状態をAppのプレビュー内インジケーターへ伝える。
  useEffect(() => {
    onSceneLoadChange?.({
      bridges: layerLoading.brid && bridgesVisible,
      roads: layerLoading.tran && roadsVisible,
      imagery: imageryLoading,
    })
  }, [layerLoading, bridgesVisible, roadsVisible, imageryLoading, onSceneLoadChange])

  // アンマウント時にApp側の表示を残さない。
  useEffect(
    () => () => {
      onSceneLoadChange?.({ bridges: false, roads: false, imagery: false })
    },
    [onSceneLoadChange],
  )

  // 地形最高解像度ブーストの通知（App側の自動分割数表示・エクスポートに反映）
  useEffect(() => {
    onTerrainResolutionBoostChange?.(terrainOnlyBySize)
  }, [terrainOnlyBySize, onTerrainResolutionBoostChange])

  // 建物表示トグル: 表示/非表示をタイルセットへ適用し、非表示→表示に戻したとき未読み込みなら読み込む
  // 最終形状プレビュー中はタイルセットを非表示のまま維持する。
  useEffect(() => {
    for (const ts of tilesetsRef.current) {
      ts.show = buildingsVisible && !finalShapeActiveRef.current
    }
    viewerRef.current?.scene.requestRender()
    const wasVisible = prevBuildingsVisibleRef.current
    prevBuildingsVisibleRef.current = buildingsVisible
    if (!wasVisible && buildingsVisible && selectionBounds && tilesetsRef.current.length === 0) {
      // 建物が未読み込みの状態でONに戻された場合は、明示操作として読み込む
      setForceBuildingsBounds(selectionBounds)
    }
  }, [buildingsVisible, selectionBounds])

  // 地形の高さ倍率（表示専用）: プリミティブへ行列を適用するだけなので再構築なしで即時・滑らかに変わる。
  const applyTerrainHeightScale = useCallback(() => {
    const primitives = solidTerrainPrimitiveRef.current
    const sample = terrainSampleCacheRef.current
    if (!primitives || !sample) return
    const matrix = terrainHeightScaleMatrix(sample, terrainHeightScaleRef.current)
    for (const prim of primitives) {
      prim.modelMatrix = Matrix4.clone(matrix)
    }
  }, [])

  useEffect(() => {
    applyTerrainHeightScale()
    viewerRef.current?.scene.requestRender()
  }, [terrainHeightScale, applyTerrainHeightScale])

  buildingColorRef.current = buildingColor
  onExcludedChangeRef.current = onExcludedBuildingIdsChange
  buildingsVisibleRef.current = buildingsVisible
  terrainHeightScaleRef.current = terrainHeightScale

  const baseBuildingColor = (): Color => Color.fromCssColorString(buildingColorRef.current)

  const resolveGmlidProp = (feature: Cesium3DTileFeature): string | null => {
    if (gmlidPropNameRef.current) return gmlidPropNameRef.current
    const candidates = ['gmlid', 'gml_id', '_gmlid']
    for (const candidate of candidates) {
      let value: unknown
      try {
        value = feature.getProperty(candidate)
      } catch {
        continue
      }
      if (typeof value === 'string' && value.length > 0) {
        gmlidPropNameRef.current = candidate
        return candidate
      }
    }
    return null
  }

  const getBuildingId = (feature: Cesium3DTileFeature): string | null => {
    const prop = resolveGmlidProp(feature)
    if (!prop) return null
    const value: unknown = feature.getProperty(prop)
    return typeof value === 'string' && value.length > 0 ? value : null
  }

  // scene.pick() は Cesium バージョンにより feature 自体または { id: feature } を返す
  const asTileFeature = (picked: unknown): Cesium3DTileFeature | null => {
    if (!picked || typeof picked !== 'object') return null
    const obj = picked as { id?: unknown }
    const candidate =
      obj.id instanceof Cesium3DTileFeature ? obj.id : (picked as Cesium3DTileFeature)
    if (candidate instanceof Cesium3DTileFeature && typeof candidate.getProperty === 'function') {
      return candidate
    }
    return null
  }

  const forEachContentFeature = (
    tile: Cesium3DTile | undefined,
    cb: (feature: Cesium3DTileFeature) => void,
  ): void => {
    if (!tile) return
    const content = tile.content as any
    if (content && content.featuresLength > 0) {
      for (let i = 0; i < content.featuresLength; i++) {
        const feature = content.getFeature(i)
        if (feature) cb(feature as Cesium3DTileFeature)
      }
    }
    const children = (tile.children ?? []) as Cesium3DTile[]
    for (const child of children) {
      forEachContentFeature(child, cb)
    }
  }

  const forEachBuildingFeature = (cb: (feature: Cesium3DTileFeature) => void): void => {
    for (const ts of tilesetsRef.current) {
      forEachContentFeature(ts.root, cb)
    }
  }

  const applyStateToFeature = (feature: Cesium3DTileFeature): void => {
    const id = getBuildingId(feature)
    if (id && excludedIdsRef.current.has(id)) {
      feature.show = false
    } else {
      // showはクリッピング(refilterSpanning/filterTileFeatures)の判定を維持するため触らない
      // 色は CustomShader の u_buildingColor で制御するため、
      // feature.color は乗算が掛からない白に固定する
      feature.color = Color.WHITE
    }
  }

  const setHoveredFeature = (feature: Cesium3DTileFeature | null): void => {
    const prev = hoveredFeatureRef.current
    if (prev && prev !== feature) {
      // 直前の棟の色を白（乗算なし）へ戻す
      applyStateToFeature(prev)
    }
    hoveredFeatureRef.current = feature
    if (feature && feature.show) {
      feature.color = HOVER_COLOR
    }
    viewerRef.current?.scene.requestRender()
  }

  const restoreFiltersAndColors = (): void => {
    for (const ts of tilesetsRef.current) {
      refilterSpanning(ts)
    }
    forEachBuildingFeature(applyStateToFeature)
    viewerRef.current?.scene.requestRender()
  }

  // タイル読み込みごとに setBuildingItems を呼ぶと再レンダリングが爆発するため、
  // requestAnimationFrame で 1 フレームに 1 回だけまとめて反映する
  const scheduleListFlush = (): void => {
    if (listRafRef.current !== null) return
    listRafRef.current = requestAnimationFrame(() => {
      listRafRef.current = null
      setBuildingItems(Array.from(registryRef.current.values()))
    })
  }

  if (!tileLoadHandlerRef.current) {
    tileLoadHandlerRef.current = (tile: any) => {
      forEachContentFeature(tile, applyStateToFeature)
      // クリッピングと同一の範囲判定を使い、選択範囲外の建物はリストに含めない
      const ts = tile.tileset as
        | (Cesium3DTileset & {
            _customSelectionBounds?: SelectionBounds
            _customIncludeSpanning?: boolean
            _customPickPoints?: Array<{ lon: number; lat: number }>
          })
        | undefined
      const bounds = ts?._customSelectionBounds
      const includeSpanning = ts?._customIncludeSpanning ?? false
      const pickPoints = ts?._customPickPoints
      forEachContentFeature(tile, (feature) => {
        const id = getBuildingId(feature)
        if (!id || registryRef.current.has(id)) return
        if (bounds && !checkFeatureBounds(feature, bounds, includeSpanning, pickPoints)) {
          return
        }
        let height: string | null = null
        let usage: string | null = null
        try {
          const h = feature.getProperty('bldg:measuredHeight')
          if (h !== undefined && h !== null && String(h).length > 0) {
            height = String(Math.round(Number(h) * 10) / 10)
          }
        } catch {
          void 0
        }
        try {
          const u = feature.getProperty('bldg:usage')
          if (typeof u === 'string' && u.length > 0) usage = u
        } catch {
          void 0
        }
        registryRef.current.set(id, { id, height, usage })
      })
      scheduleListFlush()
    }
  }

  const commitExclusions = (): void => {
    const ids = [...excludedIdsRef.current]
    setExcludedCount(ids.length)
    setExcludedIdsState(ids)
    onExcludedChangeRef.current?.(ids)
  }

  const excludeBuildingById = (id: string): void => {
    if (!excludedIdsRef.current.has(id)) {
      excludedIdsRef.current.add(id)
      undoStackRef.current.push(id)
    }
    forEachBuildingFeature((feature) => {
      if (getBuildingId(feature) === id && feature.show) feature.show = false
    })
    setHoveredFeature(null)
    clearHoveredBuilding()
    commitExclusions()
  }

  const restoreBuildingById = (id: string): void => {
    if (!excludedIdsRef.current.has(id)) return
    excludedIdsRef.current.delete(id)
    undoStackRef.current = undoStackRef.current.filter((x) => x !== id)
    restoreFiltersAndColors()
    commitExclusions()
  }

  const highlightBuildingById = (id: string | null): void => {
    const canvas = viewerRef.current?.scene.canvas
    setHoveredFeature(null)
    if (!id || !canvas) return
    forEachBuildingFeature((feature) => {
      if (hoveredFeatureRef.current) return
      if (getBuildingId(feature) !== id || !feature.show) return
      setHoveredFeature(feature)
    })
  }

  /** 3D側のホバー対象（建物ID）を解除する。DEVカードと一覧の外部ハイライトも消える。 */
  const clearHoveredBuilding = (): void => {
    hoveredBuildingIdRef.current = null
    setHoveredBuildingId(null)
    devCardCursorRef.current = null
  }

  /**
   * DEVの建物詳細カードをカーソル近傍へ置く。
   * UIパネル（data-overlay-zone）とフォーカス中の操作要素に重ならない位置を選ぶ。
   */
  const placeDevCard = (): void => {
    const card = devCardRef.current
    const cursor = devCardCursorRef.current
    const wrapper = wrapperRef.current
    if (!card || !cursor || !wrapper) return
    const wrapperRect = wrapper.getBoundingClientRect()
    const obstacles: Box[] = []
    for (const el of wrapper.querySelectorAll<HTMLElement>('[data-overlay-zone]')) {
      const rect = el.getBoundingClientRect()
      if (rect.width <= 0 || rect.height <= 0) continue
      obstacles.push({
        left: rect.left - wrapperRect.left,
        top: rect.top - wrapperRect.top,
        width: rect.width,
        height: rect.height,
      })
    }
    // キーボード操作中の要素もカードで隠さない（WCAG 2.4.11）。
    const active = document.activeElement
    if (active instanceof HTMLElement && wrapper.contains(active)) {
      const rect = active.getBoundingClientRect()
      if (rect.width > 0 && rect.height > 0) {
        obstacles.push({
          left: rect.left - wrapperRect.left,
          top: rect.top - wrapperRect.top,
          width: rect.width,
          height: rect.height,
        })
      }
    }
    const position = placeHoverCard({
      cursor,
      size: { width: card.offsetWidth, height: card.offsetHeight },
      bounds: { width: wrapper.clientWidth, height: wrapper.clientHeight },
      obstacles,
    })
    card.style.transform = `translate(${position.x}px, ${position.y}px)`
  }

  // カードのマウント直後とDEVのON/OFFで位置を合わせる。
  useLayoutEffect(() => {
    if (isDevMode && hoveredBuildingId) placeDevCard()
  }, [isDevMode, hoveredBuildingId])

  // ウィンドウサイズやフォーカスが変わっても操作要素に重ねない。
  useEffect(() => {
    if (!hoveredBuildingId) return
    const wrapper = wrapperRef.current
    if (!wrapper) return
    const reflow = (): void => placeDevCard()
    window.addEventListener('resize', reflow)
    wrapper.addEventListener('focusin', reflow)
    return () => {
      window.removeEventListener('resize', reflow)
      wrapper.removeEventListener('focusin', reflow)
    }
  }, [hoveredBuildingId])

  // Preview is in real-scale meters, so the in-scene thickness keeps the same
  // proportion as the printed model (thicknessMm converted via export scale).
  const effectiveTerrainThickness = terrainThickness / (scale * 1000)
  const effectiveShellThickness = shellThickness / (scale * 1000)
  const latestTerrainParamsRef = useRef({
    terrainThickness: effectiveTerrainThickness,
    flattenBottom,
    openBottom,
    shellThickness: effectiveShellThickness,
    reflectActualElevation,
    terrainColor,
  })
  latestTerrainParamsRef.current = {
    terrainThickness: effectiveTerrainThickness,
    flattenBottom,
    openBottom,
    shellThickness: effectiveShellThickness,
    reflectActualElevation,
    terrainColor,
  }

  // 刻印モード中・刻印適用中は完成形状（刻印込みの正確な形状）を表示・維持する。
  // モード中は未反映でもオーバーレイを重ねて位置決めできるよう、完成形状を出す。
  const engravingOn = engravingMode || engraving?.enabled === true
  // 生成完了時の再スケジュール判定用（最新値を参照する）。
  const engravingOnRef = useRef(engravingOn)
  engravingOnRef.current = engravingOn

  // 最終形状が表示中/生成予定/生成中なら、隠れて見えないベースプレビューの
  // 再構築は不要なため後回しにする。
  const isBaseRebuildDeferred = (): boolean =>
    finalShapeActiveRef.current ||
    finalShapeGeneratingRef.current ||
    finalShapeAutoTimerRef.current !== null

  // 重い処理（最終形状生成・断面派生・中空シェル生成）の進行中カウンタ。
  // 1つでも残っている間は App のローディングを維持する。
  const busyTaskCountRef = useRef(0)
  const busyActiveRef = useRef(false)
  // 最新レンダーの generateFinalShape。古いタイマーから呼んでも最新の
  // props（幾何キー）で生成できるようにする（古いクロージャの再生成ループ防止）。
  const generateFinalShapeRef = useRef<(() => Promise<void>) | null>(null)
  const notifyBusy = (): void => {
    const busy = busyTaskCountRef.current > 0
    if (busy === busyActiveRef.current) return
    busyActiveRef.current = busy
    onBusyChange?.(busy)
  }
  const beginBusy = (): void => {
    busyTaskCountRef.current += 1
    notifyBusy()
  }
  const endBusy = (): void => {
    busyTaskCountRef.current = Math.max(0, busyTaskCountRef.current - 1)
    notifyBusy()
  }

  // 斜め視点（heading 35° / pitch -45°）でモデル全体が画面に収まる平行投影の幅。
  const computeOrthoFitWidth = useCallback(
    (bounds: SelectionBounds, target?: { lon: number; lat: number }): number => {
      const viewer = viewerRef.current
      const lat = (bounds.north + bounds.south) / 2
      const wM =
        Math.abs(bounds.east - bounds.west) *
        (Math.PI / 180) *
        6371000 *
        Math.cos((lat * Math.PI) / 180)
      const hM = Math.abs(bounds.north - bounds.south) * (Math.PI / 180) * 6371000
      const canvasW = viewer?.canvas.clientWidth ?? 0
      const canvasH = viewer?.canvas.clientHeight ?? 0
      const frustumAspect =
        (viewer?.camera.frustum as unknown as { aspectRatio?: number } | undefined)?.aspectRatio ??
        1
      const rawAspect = canvasW > 0 && canvasH > 0 ? canvasW / canvasH : frustumAspect
      const aspect = rawAspect > 0 ? rawAspect : 1
      const yawRad = CesiumMath.toRadians(35)
      const tiltRad = CesiumMath.toRadians(45)
      const extentX = wM * Math.abs(Math.cos(yawRad)) + hM * Math.abs(Math.sin(yawRad))
      const extentY =
        (wM * Math.abs(Math.sin(yawRad)) + hM * Math.abs(Math.cos(yawRad))) * Math.cos(tiltRad)
      const buildingAllowance = Math.min(300, Math.max(60, Math.max(wM, hM) * 0.25))
      const extentYWithBuildings = extentY + buildingAllowance * Math.sin(tiltRad)
      const metersPerDegLat = (Math.PI / 180) * 6371000
      const offsetEast = target
        ? ((bounds.west + bounds.east) / 2 - target.lon) *
          metersPerDegLat *
          Math.cos(lat * (Math.PI / 180))
        : 0
      const offsetNorth = target ? (lat - target.lat) * metersPerDegLat : 0
      const screenDx =
        offsetEast * Math.sin(yawRad + Math.PI / 2) + offsetNorth * Math.cos(yawRad + Math.PI / 2)
      const screenDy =
        (offsetEast * Math.sin(yawRad) + offsetNorth * Math.cos(yawRad)) * Math.cos(tiltRad)
      const selectionWidth =
        Math.max(
          (extentX / 2 + Math.abs(screenDx)) * 2,
          (extentYWithBuildings / 2 + Math.abs(screenDy)) * 2 * aspect,
        ) * 1.3
      const sphere = terrainBoundingSphereRef.current
      const sphereRadius = sphere
        ? Math.sqrt(sphere.radius * sphere.radius + buildingAllowance * buildingAllowance)
        : 0
      const sphereScreenOffset = Math.sqrt(screenDx * screenDx + screenDy * screenDy)
      const sphereWidth = sphere
        ? 2 * (sphereRadius + sphereScreenOffset) * Math.max(1, aspect) * 1.08
        : 0
      return Math.max(selectionWidth, sphereWidth, 300)
    },
    [],
  )

  // 平行投影へ切り替える（既に平行投影なら何もしない）。幅は呼び出し側で決める。
  const ensureOrthographic = useCallback((): boolean => {
    const viewer = viewerRef.current
    if (!viewer) return false
    if (isOrthographicRef.current) return true
    viewer.camera.switchToOrthographicFrustum()
    // 平行投影では Cesium 既定のズームが効かないため、wheel→frustum.width へ差し替える
    orthoWheelCleanupRef.current = attachOrthographicZoom(viewer)
    isOrthographicRef.current = true
    setIsOrthographic(true)
    try {
      window.dispatchEvent(
        new CustomEvent('preview:projectionChange', { detail: { mode: 'orthographic' } }),
      )
    } catch {}
    return true
  }, [])

  const toggleProjection = useCallback(() => {
    const viewer = viewerRef.current
    if (!viewer) return
    if (isOrthographicRef.current) {
      orthoWheelCleanupRef.current?.()
      orthoWheelCleanupRef.current = null
      viewer.camera.switchToPerspectiveFrustum()
      // 刻印モード中は Cesium 既定ズームへ戻さない（底面ビューの反転防止）。
      if (engravingEditActiveRef.current) {
        viewer.scene.screenSpaceCameraController.enableZoom = false
      }
      isOrthographicRef.current = false
      setIsOrthographic(false)
      try {
        window.dispatchEvent(
          new CustomEvent('preview:projectionChange', { detail: { mode: 'perspective' } }),
        )
      } catch {}
    } else {
      ensureOrthographic()
      if (selectionBounds) {
        try {
          ;(viewer.camera.frustum as OrthographicFrustum).width =
            computeOrthoFitWidth(selectionBounds)
        } catch {}
      }
    }
    viewer.scene.requestRender()
  }, [selectionBounds, ensureOrthographic, computeOrthoFitWidth])

  const applyPresetView = useCallback(
    (headingDeg: number, pitchDeg: number, opts?: { useTop?: boolean; animate?: boolean }) => {
      const viewer = viewerRef.current
      if (!viewer) return
      const bounds = selectionBounds
      const animate = !!opts?.animate && !!bounds && !prefersReducedMotion()
      if (!bounds) {
        viewer.camera.setView({
          orientation: {
            heading: CesiumMath.toRadians(headingDeg),
            pitch: CesiumMath.toRadians(pitchDeg),
            roll: 0,
          },
        })
        viewer.scene.requestRender()
        try {
          window.dispatchEvent(
            new CustomEvent('preview:viewChange', { detail: { headingDeg, pitchDeg, opts } }),
          )
        } catch {}
        return
      }
      const flyLon = (bounds.west + bounds.east) / 2
      const flyLat = (bounds.south + bounds.north) / 2
      const widthDeg = bounds.east - bounds.west
      const heightDeg = bounds.north - bounds.south
      const widthMeters =
        CesiumMath.toRadians(widthDeg) * 6371000 * Math.cos(CesiumMath.toRadians(flyLat))
      const heightMeters = CesiumMath.toRadians(heightDeg) * 6371000
      const maxDim = Math.max(widthMeters, heightMeters)
      const range = Math.max(maxDim * 2.4, 300)
      const cameraHeight = Math.max(maxDim * 2, 300)

      cameraFramedForRef.current = bounds

      const useTop = opts?.useTop || pitchDeg === -90
      const targetOrientation = {
        heading: CesiumMath.toRadians(headingDeg),
        pitch: CesiumMath.toRadians(pitchDeg),
        roll: 0,
      }
      if (useTop) {
        const destination = Cartesian3.fromDegrees(flyLon, flyLat, cameraHeight)
        if (animate) {
          viewer.camera.flyTo({
            destination,
            orientation: targetOrientation,
            duration: PRESET_VIEW_ANIM_SEC,
          })
        } else {
          viewer.camera.setView({ destination, orientation: targetOrientation })
        }
      } else if (terrainBoundingSphereRef.current) {
        const offset = new HeadingPitchRange(
          CesiumMath.toRadians(headingDeg),
          CesiumMath.toRadians(pitchDeg),
          range,
        )
        if (animate) {
          viewer.camera.flyToBoundingSphere(terrainBoundingSphereRef.current, {
            duration: PRESET_VIEW_ANIM_SEC,
            offset,
          })
        } else {
          viewer.camera.viewBoundingSphere(terrainBoundingSphereRef.current, offset)
          viewer.camera.lookAtTransform(Matrix4.IDENTITY)
        }
      } else {
        const destination = Cartesian3.fromDegrees(flyLon, flyLat, range)
        if (animate) {
          viewer.camera.flyTo({
            destination,
            orientation: targetOrientation,
            duration: PRESET_VIEW_ANIM_SEC,
          })
        } else {
          viewer.camera.setView({ destination, orientation: targetOrientation })
        }
      }
      viewer.scene.requestRender()
      try {
        window.dispatchEvent(
          new CustomEvent('preview:viewChange', { detail: { headingDeg, pitchDeg, opts } }),
        )
      } catch {}
    },
    [selectionBounds],
  )

  const flyToOverview = useCallback(
    (durationSec = 0.8) => {
      const viewer = viewerRef.current
      const bounds = selectionBounds
      if (!viewer || !bounds) return false
      const flyLon = (bounds.west + bounds.east) / 2
      const flyLat = (bounds.south + bounds.north) / 2
      const widthMeters =
        CesiumMath.toRadians(bounds.east - bounds.west) *
        6371000 *
        Math.cos(CesiumMath.toRadians(flyLat))
      const heightMeters = CesiumMath.toRadians(bounds.north - bounds.south) * 6371000
      const range = Math.max(Math.max(widthMeters, heightMeters) * 2.4, 300)
      cameraFramedForRef.current = bounds
      const sphere = terrainBoundingSphereRef.current
      if (sphere) {
        viewer.camera.flyToBoundingSphere(sphere, {
          duration: durationSec,
          offset: new HeadingPitchRange(CesiumMath.toRadians(35), CesiumMath.toRadians(-45), range),
        })
      } else {
        viewer.camera.flyTo({
          destination: Cartesian3.fromDegrees(flyLon, flyLat, range),
          orientation: {
            heading: CesiumMath.toRadians(35),
            pitch: CesiumMath.toRadians(-45),
            roll: 0,
          },
          duration: durationSec,
        })
      }
      viewer.scene.requestRender()
      try {
        window.dispatchEvent(
          new CustomEvent('preview:viewChange', {
            detail: { headingDeg: 35, pitchDeg: -45, opts: { fly: true } },
          }),
        )
      } catch {}
      return true
    },
    [selectionBounds],
  )

  const cancelDive = useCallback((): void => {
    if (diveRafRef.current !== null) {
      cancelAnimationFrame(diveRafRef.current)
      diveRafRef.current = null
    }
  }, [])

  // ダイブの受け渡し: 地図の表示矩形に合わせた真上・平行投影へ置く。
  const prepareDiveView = useCallback(
    (info: { centerLon: number; centerLat: number; frustumWidthMeters: number }): boolean => {
      const viewer = viewerRef.current
      const bounds = selectionBounds
      if (!viewer || !bounds || engravingEditActiveRef.current) return false
      cancelDive()
      if (!ensureOrthographic()) return false
      const lat = (bounds.north + bounds.south) / 2
      const wM =
        Math.abs(bounds.east - bounds.west) *
        (Math.PI / 180) *
        6371000 *
        Math.cos((lat * Math.PI) / 180)
      const hM = Math.abs(bounds.north - bounds.south) * (Math.PI / 180) * 6371000
      const maxDim = Math.max(wM, hM)
      const heightMeters = Math.max(maxDim * 2.2, 300)
      viewer.camera.setView({
        destination: Cartesian3.fromDegrees(info.centerLon, info.centerLat, heightMeters),
        orientation: { heading: 0, pitch: CesiumMath.toRadians(-90), roll: 0 },
      })
      const startWidthMeters = Math.max(info.frustumWidthMeters, 1)
      try {
        ;(viewer.camera.frustum as OrthographicFrustum).width = startWidthMeters
      } catch {}
      diveStateRef.current = {
        centerLon: info.centerLon,
        centerLat: info.centerLat,
        heightMeters,
        startWidthMeters,
        landingWidthMeters: computeOrthoFitWidth(bounds, {
          lon: info.centerLon,
          lat: info.centerLat,
        }),
        bounds,
      }
      cameraFramedForRef.current = bounds
      viewer.scene.requestRender()
      try {
        window.dispatchEvent(
          new CustomEvent('preview:viewChange', {
            detail: { headingDeg: 0, pitchDeg: -90, opts: { dive: true } },
          }),
        )
      } catch {}
      return true
    },
    [selectionBounds, cancelDive, ensureOrthographic, computeOrthoFitWidth],
  )

  // 真上から既定の斜め視点へ傾けながら、平行投影の幅を引き戻す（ダイブの着地）。
  const diveToOverview = useCallback(
    (durationSec = 0.95): boolean => {
      const viewer = viewerRef.current
      const state = diveStateRef.current
      if (!viewer || !state || !(viewer.camera.frustum instanceof OrthographicFrustum)) return false
      cancelDive()
      const target = Cartesian3.fromDegrees(state.centerLon, state.centerLat, 0)
      const durationMs = Math.max(0, durationSec * 1000)
      const startTime = performance.now()
      const step = (now: number): void => {
        const activeViewer = viewerRef.current
        if (!activeViewer || activeViewer.isDestroyed()) {
          diveRafRef.current = null
          return
        }
        const t = durationMs <= 0 ? 1 : Math.min(1, Math.max(0, (now - startTime) / durationMs))
        const eased = t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2
        activeViewer.camera.lookAt(
          target,
          new HeadingPitchRange(
            CesiumMath.toRadians(35 * eased),
            CesiumMath.toRadians(-90 + 45 * eased),
            state.heightMeters,
          ),
        )
        try {
          ;(activeViewer.camera.frustum as OrthographicFrustum).width =
            state.startWidthMeters + (state.landingWidthMeters - state.startWidthMeters) * eased
        } catch {}
        activeViewer.scene.requestRender()
        if (t >= 1) {
          diveRafRef.current = null
          activeViewer.camera.lookAtTransform(Matrix4.IDENTITY)
          activeViewer.scene.requestRender()
          // 着地後に画面外へはみ出さないよう、幅が足りなければ短く広げる。
          const fitWidth = computeOrthoFitWidth(state.bounds, {
            lon: state.centerLon,
            lat: state.centerLat,
          })
          const currentFrustum = activeViewer.camera.frustum as OrthographicFrustum
          const fromWidth = currentFrustum.width ?? fitWidth
          if (fitWidth > fromWidth) {
            const settleStart = performance.now()
            const settleStep = (settleNow: number): void => {
              const settleViewer = viewerRef.current
              if (!settleViewer || settleViewer.isDestroyed()) {
                diveRafRef.current = null
                return
              }
              const settleT = Math.min(1, Math.max(0, (settleNow - settleStart) / 300))
              try {
                ;(settleViewer.camera.frustum as OrthographicFrustum).width =
                  fromWidth + (fitWidth - fromWidth) * settleT
              } catch {}
              settleViewer.scene.requestRender()
              if (settleT < 1) {
                diveRafRef.current = requestAnimationFrame(settleStep)
              } else {
                diveRafRef.current = null
              }
            }
            diveRafRef.current = requestAnimationFrame(settleStep)
          }
          try {
            window.dispatchEvent(
              new CustomEvent('preview:viewChange', {
                detail: { headingDeg: 35, pitchDeg: -45, opts: { dive: true } },
              }),
            )
          } catch {}
          return
        }
        diveRafRef.current = requestAnimationFrame(step)
      }
      diveRafRef.current = requestAnimationFrame(step)
      return true
    },
    [cancelDive, computeOrthoFitWidth],
  )

  const prepareExitView = useCallback(
    (info: { centerLon: number; centerLat: number; frustumWidthMeters: number }): boolean => {
      const viewer = viewerRef.current
      const bounds = selectionBounds
      if (!viewer || !bounds || engravingEditActiveRef.current) return false
      if (!isOrthographicRef.current) {
        // 透視投影から戻るときは、現在の見え方に合わせた幅で平行投影へ切り替える。
        const exitTarget = Cartesian3.fromDegrees(info.centerLon, info.centerLat, 0)
        const distanceToTarget = Cartesian3.distance(viewer.camera.position, exitTarget)
        const frustum = viewer.camera.frustum as PerspectiveFrustum
        const visibleWidth =
          2 *
          distanceToTarget *
          Math.tan((frustum.fovy ?? Math.PI / 3) / 2) *
          (frustum.aspectRatio ?? 1)
        if (!ensureOrthographic()) return false
        try {
          ;(viewer.camera.frustum as OrthographicFrustum).width = Math.max(visibleWidth, 1)
        } catch {}
      }
      if (!(viewer.camera.frustum instanceof OrthographicFrustum)) return false
      cancelDive()
      exitStateRef.current = {
        centerLon: info.centerLon,
        centerLat: info.centerLat,
        targetWidthMeters: Math.max(info.frustumWidthMeters, 1),
      }
      return true
    },
    [selectionBounds, cancelDive, ensureOrthographic],
  )

  const exitToTopDown = useCallback(
    (durationSec = 0.85, onDone?: () => void): boolean => {
      const viewer = viewerRef.current
      const state = exitStateRef.current
      if (!viewer || !state || !(viewer.camera.frustum instanceof OrthographicFrustum)) return false
      cancelDive()
      const target = Cartesian3.fromDegrees(state.centerLon, state.centerLat, 0)
      const camPos = viewer.camera.position
      const up = Cartesian3.normalize(camPos, new Cartesian3())
      const fwd = viewer.camera.directionWC
      const fromPitch = -Math.asin(Math.max(-1, Math.min(1, -Cartesian3.dot(fwd, up))))
      const east = Cartesian3.normalize(
        Cartesian3.cross(Cartesian3.UNIT_Z, up, new Cartesian3()),
        new Cartesian3(),
      )
      const north = Cartesian3.cross(up, east, new Cartesian3())
      const rawHeading = Math.atan2(Cartesian3.dot(fwd, east), Cartesian3.dot(fwd, north))
      const fromHeading = fromPitch < -1.54 ? 0 : rawHeading
      const headingDelta = Math.atan2(Math.sin(0 - fromHeading), Math.cos(0 - fromHeading))
      const distance = Cartesian3.distance(camPos, target)
      const fromWidth =
        (viewer.camera.frustum as OrthographicFrustum).width ?? state.targetWidthMeters
      const durationMs = Math.max(0, durationSec * 1000)
      const startTime = performance.now()
      const step = (now: number): void => {
        const activeViewer = viewerRef.current
        if (!activeViewer || activeViewer.isDestroyed()) {
          diveRafRef.current = null
          return
        }
        const t = durationMs <= 0 ? 1 : Math.min(1, Math.max(0, (now - startTime) / durationMs))
        const eased = t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2
        activeViewer.camera.lookAt(
          target,
          new HeadingPitchRange(
            fromHeading + headingDelta * eased,
            fromPitch + (-Math.PI / 2 - fromPitch) * eased,
            distance,
          ),
        )
        try {
          ;(activeViewer.camera.frustum as OrthographicFrustum).width =
            fromWidth + (state.targetWidthMeters - fromWidth) * eased
        } catch {}
        activeViewer.scene.requestRender()
        if (t >= 1) {
          diveRafRef.current = null
          activeViewer.camera.lookAtTransform(Matrix4.IDENTITY)
          activeViewer.scene.requestRender()
          onDone?.()
          return
        }
        diveRafRef.current = requestAnimationFrame(step)
      }
      diveRafRef.current = requestAnimationFrame(step)
      return true
    },
    [cancelDive],
  )

  void PerspectiveFrustum
  toggleProjectionRef.current = toggleProjection
  applyPresetViewRef.current = applyPresetView
  flyToOverviewRef.current = flyToOverview
  prepareDiveViewRef.current = prepareDiveView
  diveToOverviewRef.current = diveToOverview
  prepareExitViewRef.current = prepareExitView
  exitToTopDownRef.current = exitToTopDown

  // 選択範囲が変わったら進行中のダイブを止める。
  useEffect(() => {
    return () => {
      cancelDive()
    }
  }, [selectionBounds, cancelDive])

  // 表示リセット: カメラがモデル画面外へ飛んだときに既定の斜め視点へ戻す。
  // 最終形状/断面の表示中は完成メッシュのバウンディングスフィアへ合わせる。
  const resetView = (): void => {
    const viewer = viewerRef.current
    if (!viewer) return
    if (finalShapeActiveRef.current) {
      const sphere = finalShapeCombinedSphere()
      if (sphere) {
        const radius = Math.max(sphere.radius, 1)
        viewer.camera.viewBoundingSphere(
          sphere,
          new HeadingPitchRange(
            CesiumMath.toRadians(35),
            CesiumMath.toRadians(-45),
            Math.max(radius * 2.4, 300),
          ),
        )
        viewer.camera.lookAtTransform(Matrix4.IDENTITY)
        cameraFramedForRef.current = selectionBounds
        viewer.scene.requestRender()
        return
      }
    }
    applyPresetViewRef.current?.(35, -45)
  }

  useEffect(() => {
    ;(window as any).__previewControls = {
      toggleProjection: () => toggleProjectionRef.current?.(),
      setView: (headingDeg: number, pitchDeg: number, opts?: any) =>
        applyPresetViewRef.current?.(headingDeg, pitchDeg, opts),
      flyToOverview: (durationSec?: number) => flyToOverviewRef.current?.(durationSec) ?? false,
      prepareDiveView: (info: {
        centerLon: number
        centerLat: number
        frustumWidthMeters: number
      }) => prepareDiveViewRef.current?.(info) ?? false,
      diveToOverview: (durationSec?: number) => diveToOverviewRef.current?.(durationSec) ?? false,
      prepareExitView: (info: {
        centerLon: number
        centerLat: number
        frustumWidthMeters: number
      }) => prepareExitViewRef.current?.(info) ?? false,
      exitToTopDown: (durationSec?: number, onDone?: () => void) =>
        exitToTopDownRef.current?.(durationSec, onDone) ?? false,
      getProjection: () => (isOrthographicRef.current ? 'orthographic' : 'perspective'),
      isOrthographic: () => isOrthographicRef.current,
      // 動作確認用: 完成形状表示中に指定面の正面へカメラを向ける。
      viewEngravingFace: (face: EngravingFace) => viewEngravingFaceRef.current?.(face) ?? false,
      getEngravingViewFace: (): EngravingFace | null => engravingViewFaceRef.current,
      // 動作確認用: 刻印3Dオーバーレイが表示中か。
      getEngravingOverlayVisible: (): boolean => {
        const svg = engravingOverlaySvgRef.current
        return svg != null && svg.style.display !== 'none'
      },
      // 動作確認用: 直近に3D上ドラッグで通知した刻印ブロック中心。
      getEngravingPosition: () => engravingPositionRef.current,
      // 動作確認用/Appのボタン用: 刻印モードの自前ズーム（factor<1で拡大）。
      zoomEngraving: (factor: number): boolean => applyEngravingZoomRef.current?.(factor) ?? false,
    }
  }, [isOrthographic, selectionBounds])

  useEffect(() => {
    console.log('[Preview3D] Viewer useEffect fired')
    if (!containerRef.current) return

    // 帰属は自前の1行（preview-attribution）にまとめる。Cesium の credit 表示は
    // 右下の設定サイドバーと重なるため、非表示のコンテナへ逃がす（Cesium の表記自体は
    // 自前の帰属行に含めている）。
    const creditContainer = document.createElement('div')
    creditContainer.style.display = 'none'

    // 建物クリックは自前の「除外」操作に使う。Cesium 既定の選択は InfoBox（建物詳細の
    // ダイアログ）と選択インジケータを出すため無効化する。
    const viewer = new Viewer(containerRef.current, {
      creditContainer,
      infoBox: false,
      selectionIndicator: false,
      // Cesium 既定の白い全画面ボタンは自前の操作系に合わない。
      fullscreenButton: false,
      baseLayerPicker: false,
      geocoder: false,
      homeButton: false,
      sceneModePicker: false,
      navigationHelpButton: false,
      animation: false,
      timeline: false,
      skyBox: false,
      skyAtmosphere: false,
      baseLayer: false,
      // 影の実効状態(品質×トグル)はマウント後の effect で揃える。
      shadows: quality.shadows,
    })

    // 端末ティアに応じた描画解像度・MSAA。Cesiumは既定でCSSピクセル描画なので、
    // ここではさらに負荷の高い端末だけ解像度を落とす。
    ;(viewer as unknown as { resolutionScale: number }).resolutionScale = quality.resolutionScale
    viewer.scene.msaaSamples = quality.msaaSamples

    viewer.scene.backgroundColor = Color.fromCssColorString('#0d1117')
    viewer.scene.globe.baseColor = Color.fromCssColorString('#5a7a9a')
    viewer.scene.globe.enableLighting = true
    viewer.scene.globe.lightingFadeOutDistance = 5000.0
    viewer.scene.globe.lightingFadeInDistance = 1000.0
    viewer.scene.globe.depthTestAgainstTerrain = true

    viewer.scene.screenSpaceCameraController.maximumZoomDistance = 10000.0

    // ホイール1ノッチの変化が大きすぎるため、ズーム倍率を既定(5.0)から半分にする。
    // 変化量は距離比例で、1ノッチ(Chrome, deltaY=100)あたりの拡大率は zoomFactor に比例する。
    viewer.scene.screenSpaceCameraController.zoomFactor = 2.5

    // モデルの下側へ回り込めるようにする。真下からの見上げまで許可。
    viewer.scene.screenSpaceCameraController.maximumTiltAngle = Math.PI

    // includeTerrain=true では globe.show=false + 地形は Primitive のため、Cesium の
    // 地面衝突判定が無効(Scene.getHeight は globe.show か enableCollision=true の3D Tilesしか
    // 見ない)。さらに globe.show=false 中は Globe の地形タイル更新自体が止まり globe.getHeight も
    // 信頼できない。そのため表示中のソリッド地形と同一のサンプル格子から地表高を補間し、
    // カメラ高さを地表+CAMERA_GROUND_CLEARANCE 以上へ戻す(範囲外はメッシュが無いため対象外)。
    const groundCartoScratch = new Cartographic()
    const groundEcefScratch = new Cartesian3()
    const groundHeightAt = (sample: TerrainSampleData, x: number, y: number): number => {
      const i = (y * sample.gridSize + x) * 3
      groundEcefScratch.x = sample.topEcefValues[i]
      groundEcefScratch.y = sample.topEcefValues[i + 1]
      groundEcefScratch.z = sample.topEcefValues[i + 2]
      return Cartographic.fromCartesian(groundEcefScratch, undefined, groundCartoScratch).height
    }
    const clampCameraAboveGround = (): void => {
      if (viewer.isDestroyed()) return
      // 刻印モード中・カメラアニメーション中は面ビュー/自前ズームのカメラ位置を
      // 自前で制御するため、地面クランプは行わない（底面ビューの地下移動と干渉する）。
      if (engravingCameraAnimatingRef.current || engravingEditActiveRef.current) return
      const sample = terrainSampleCacheRef.current
      if (!sample || !solidTerrainPrimitiveRef.current) return
      const carto = viewer.camera.positionCartographic
      const { west, south, east, north } = sample.bounds
      const fx = (CesiumMath.toDegrees(carto.longitude) - west) / (east - west)
      const fy = (CesiumMath.toDegrees(carto.latitude) - south) / (north - south)
      if (fx < 0 || fx > 1 || fy < 0 || fy > 1) return
      const g = sample.gridSize - 1
      const cx = Math.min(g, Math.max(0, fx * g))
      const cy = Math.min(g, Math.max(0, fy * g))
      const x0 = Math.floor(cx)
      const y0 = Math.floor(cy)
      const x1 = Math.min(g, x0 + 1)
      const y1 = Math.min(g, y0 + 1)
      const tx = cx - x0
      const ty = cy - y0
      const h00 = groundHeightAt(sample, x0, y0)
      const h10 = groundHeightAt(sample, x1, y0)
      const h01 = groundHeightAt(sample, x0, y1)
      const h11 = groundHeightAt(sample, x1, y1)
      const ground = (h00 * (1 - tx) + h10 * tx) * (1 - ty) + (h01 * (1 - tx) + h11 * tx) * ty
      if (!Number.isFinite(ground)) return
      // ソリッド地形表示中はモデルの下側へ回り込めるようにする。
      // モデル厚み(シェル厚み込み)にモデルサイズ比例の余裕を加えた深さまで潜れる。
      const appliedParams = appliedTerrainParamsRef.current
      let minHeight = ground + CAMERA_GROUND_CLEARANCE
      if (appliedParams != null) {
        const centerLat = (sample.bounds.south + sample.bounds.north) / 2
        const widthMeters =
          CesiumMath.toRadians(sample.bounds.east - sample.bounds.west) *
          6371000 *
          Math.cos(CesiumMath.toRadians(centerLat))
        const heightMeters =
          CesiumMath.toRadians(sample.bounds.north - sample.bounds.south) * 6371000
        const modelMaxDim = Math.max(widthMeters, heightMeters)
        const underDepth =
          appliedParams.terrainThickness +
          (appliedParams.openBottom ? appliedParams.shellThickness : 0) +
          CAMERA_UNDER_CLEARANCE +
          modelMaxDim * 2
        minHeight = Math.min(minHeight, ground - underDepth)
      }
      if (carto.height < minHeight) {
        viewer.camera.position = Cartesian3.fromRadians(carto.longitude, carto.latitude, minHeight)
      }
    }
    viewer.scene.preRender.addEventListener(clampCameraAboveGround)

    // 刻印3Dオーバーレイの射影行列を毎フレーム更新する。カメラ・形状の状態は
    // ref 経由で読むため、リスナーは1回だけ登録すればよい。
    const onEngravingOverlayPostRender = (): void => {
      engravingOverlayUpdateRef.current?.()
    }
    viewer.scene.postRender.addEventListener(onEngravingOverlayPostRender)

    // 静止中は描画を停止してGPU負荷を抑える。シーンを変更した箇所で
    // scene.requestRender() を呼ぶ（カメラ移動・タイル読込はCesiumが自動で再描画する）。
    viewer.scene.requestRenderMode = true

    // 平行光源は選択範囲のローカルENU基準で置く。固定のECEFベクトルだと
    // 日本付近では太陽高度が70°超になり、地形に落ちる影がほぼ見えなくなる。
    const lightDirection = sunLightDirection(
      selectionBounds ? (selectionBounds.west + selectionBounds.east) / 2 : 139.6917,
      selectionBounds ? (selectionBounds.south + selectionBounds.north) / 2 : 35.6895,
    )
    const directionalLight = new DirectionalLight({
      direction: lightDirection,
    })
    viewer.scene.light = directionalLight

    // 影の到達距離・解像度・ちらつき対策。
    // 既定の maximumDistance=5000m ではカメラから5km超の建物が影マップ対象外になり、
    // 遠方がのっぺりする。Cesium の上限(20000m)まで許容してできるだけ影を出す。
    // 実際の影カメラ far は画面内オブジェクトに追従する(Scene が near/far をフィットする)ため、
    // 狭い範囲を見ているときは品質は落ちない。size を上げて遠距離の解像度を稼ぐ。
    // softShadows(PCF) はフラット面にモアレ模様が出る既知の不具合があるため無効にする
    // (https://community.cesium.com/t/moire-pattern-when-turning-on-soft-shadows/16011)。
    const shadowMap = viewer.scene.shadowMap
    const initialShadow = shadowMapSettings(quality, shadowLevel)
    shadowMap.enabled = initialShadow.enabled
    shadowMap.size = 4096
    shadowMap.softShadows = false
    shadowMap.normalOffset = true
    shadowMap.fadingEnabled = true
    // shadowMap.darkness は「影の濃さ」で変える（0.7=薄い、0.35=濃い）。
    shadowMap.darkness = initialShadow.darkness
    shadowMap.maximumDistance = quality.shadowMaximumDistance
    viewer.shadows = initialShadow.enabled

    // 影のエッジを柔らかくする softShadows(PCF) はフラット面にモアレを生むため使えない。
    // 代わりに FXAA(1パスのポストプロセス)を有効化し、輪郭や影エッジのジャギーを
    // 低負荷で軽減する。シーンは単色のためテクスチャがぼける副作用は出にくい。
    viewer.scene.postProcessStages.fxaa.enabled = true

    // 直接配信の quantized-mesh (Ion不要) のみ使用
    const directTerrainUrl =
      (import.meta.env.VITE_TERRAIN_URL as string | undefined) ??
      'https://tile.plateauview.mlit.go.jp/terrain'

    viewerRef.current = viewer
    ;(window as any).__cesiumViewer = viewer
    ;(window as any).__previewControls = {
      toggleProjection: () => toggleProjectionRef.current?.(),
      setView: (headingDeg: number, pitchDeg: number, opts?: any) =>
        applyPresetViewRef.current?.(headingDeg, pitchDeg, opts),
      flyToOverview: (durationSec?: number) => flyToOverviewRef.current?.(durationSec) ?? false,
      prepareDiveView: (info: {
        centerLon: number
        centerLat: number
        frustumWidthMeters: number
      }) => prepareDiveViewRef.current?.(info) ?? false,
      diveToOverview: (durationSec?: number) => diveToOverviewRef.current?.(durationSec) ?? false,
      prepareExitView: (info: {
        centerLon: number
        centerLat: number
        frustumWidthMeters: number
      }) => prepareExitViewRef.current?.(info) ?? false,
      exitToTopDown: (durationSec?: number, onDone?: () => void) =>
        exitToTopDownRef.current?.(durationSec, onDone) ?? false,
      getProjection: () => (isOrthographicRef.current ? 'orthographic' : 'perspective'),
      isOrthographic: () => isOrthographicRef.current,
      // 動作確認用: 完成形状表示中に指定面の正面へカメラを向ける。
      viewEngravingFace: (face: EngravingFace) => viewEngravingFaceRef.current?.(face) ?? false,
      getEngravingViewFace: (): EngravingFace | null => engravingViewFaceRef.current,
      // 動作確認用: 刻印3Dオーバーレイが表示中か。
      getEngravingOverlayVisible: (): boolean => {
        const svg = engravingOverlaySvgRef.current
        return svg != null && svg.style.display !== 'none'
      },
      // 動作確認用: 直近に3D上ドラッグで通知した刻印ブロック中心。
      getEngravingPosition: () => engravingPositionRef.current,
      // 動作確認用/Appのボタン用: 刻印モードの自前ズーム（factor<1で拡大）。
      zoomEngraving: (factor: number): boolean => applyEngravingZoomRef.current?.(factor) ?? false,
    }

    gsiLayerRef.current = viewer.scene.globe.imageryLayers.addImageryProvider(
      createGsiImageryProvider(imageryStyle),
    )
    appliedImageryStyleRef.current = imageryStyle

    applyContour(viewer, imageryStyle)
    const onMoveEnd = () => {
      if ((viewerRef.current as any)?.isDestroyed?.()) return
      if (isContourStyle(imageryStyleRef.current)) applyContour(viewer, imageryStyleRef.current)
    }
    viewer.camera.moveEnd.addEventListener(onMoveEnd)
    ;(viewer as any)._machimokiContourCleanup = () =>
      viewer.camera.moveEnd.removeEventListener(onMoveEnd)

    // 等高線デバッグパネル用のリアルタイム更新ループ（値が変わった時のみ再レンダリング）
    let contourDebugRaf = 0
    let lastContourDebugJson = ''
    const updateContourDebug = () => {
      if (!viewer.isDestroyed() && isDevModeRef.current) {
        const info = collectContourDebugInfo(viewer, imageryStyleRef.current)
        const json = JSON.stringify(info)
        if (json !== lastContourDebugJson) {
          lastContourDebugJson = json
          setContourDebug(info)
        }
      }
      contourDebugRaf = requestAnimationFrame(updateContourDebug)
    }
    contourDebugRaf = requestAnimationFrame(updateContourDebug)

    const loadTerrain = async () => {
      let timeoutId: ReturnType<typeof setTimeout> | undefined
      try {
        const timeoutPromise = new Promise<never>((_, reject) => {
          timeoutId = setTimeout(() => reject(new Error('Terrain load timeout (10s)')), 10000)
        })
        const terrainProvider = await Promise.race([
          CesiumTerrainProvider.fromUrl(directTerrainUrl, { requestVertexNormals: true } as any),
          timeoutPromise,
        ])
        if (timeoutId) clearTimeout(timeoutId)
        if (viewerRef.current) {
          viewer.scene.terrainProvider = terrainProvider
          setTerrainProvider(terrainProvider)
          if (isContourStyle(imageryStyleRef.current)) applyContour(viewer, imageryStyleRef.current)
          console.log('[Preview3D] Terrain set successfully')
        }
      } catch (err) {
        const message =
          err instanceof Error
            ? `PLATEAU-Terrain取得失敗: ${err.message}`
            : 'PLATEAU-Terrain取得失敗'
        console.error('[Preview3D] PLATEAU-Terrain取得失敗 (フォールバックなし):', err)
        // フォールバック地形は一切設定しない。terrainProvider は null のまま UI にエラーを表示する
        setTerrainProvider(null)
        setTerrainError(message)
        onPipelineStateChange?.({
          phase: 'error',
          progress: 0,
          message,
          error: message,
        })
      }
    }
    loadTerrain()

    return () => {
      if (listRafRef.current !== null) {
        cancelAnimationFrame(listRafRef.current)
        listRafRef.current = null
      }
      for (const ts of tilesetsRef.current) {
        if (tileLoadHandlerRef.current) {
          try {
            ts.tileLoad.removeEventListener(tileLoadHandlerRef.current)
          } catch {
            void 0
          }
        }
        const fn = progressListenersRef.current.get(ts)
        if (fn) {
          try {
            ts.loadProgress.removeEventListener(fn)
          } catch {
            void 0
          }
          progressListenersRef.current.delete(ts)
        }
        try {
          viewer.scene.primitives.remove(ts)
        } catch {
          void 0
        }
      }
      tilesetsRef.current = []
      progressListenersRef.current.clear()
      if (solidTerrainPrimitiveRef.current) {
        for (const p of solidTerrainPrimitiveRef.current) {
          viewer.scene.primitives.remove(p)
        }
        solidTerrainPrimitiveRef.current = null
      }
      terrainBoundingSphereRef.current = null
      setTerrainProvider(null)
      setTerrainError(null)
      try {
        ;(viewer as any)._machimokiContourCleanup?.()
      } catch {}
      cancelAnimationFrame(contourDebugRaf)
      try {
        viewer.scene.preRender.removeEventListener(clampCameraAboveGround)
      } catch {}
      try {
        viewer.scene.postRender.removeEventListener(onEngravingOverlayPostRender)
      } catch {}
      orthoWheelCleanupRef.current?.()
      orthoWheelCleanupRef.current = null
      viewer.destroy()
      viewerRef.current = null
    }
  }, [])

  // 実効スタイルが変わったとき（地図スタイルの変更・航空写真のON/OFF）に画像レイヤーを差し替える。
  useEffect(() => {
    const viewer = viewerRef.current
    if (!viewer) return
    if (appliedImageryStyleRef.current === imageryStyle) return
    const oldLayer = gsiLayerRef.current
    if (oldLayer) {
      viewer.scene.globe.imageryLayers.remove(oldLayer, true)
    }
    gsiLayerRef.current = viewer.scene.globe.imageryLayers.addImageryProvider(
      createGsiImageryProvider(imageryStyle),
    )
    appliedImageryStyleRef.current = imageryStyle
    applyContour(viewer, imageryStyle)
    viewer.scene.requestRender()

    // 画像タイルはスイッチを切り替えた直後ではなく、10秒前後遅れて揃う。
    // 地表のタイルが揃うまで読み込み中を出す（キャッシュだけで済む場合は短時間で消す）。
    setImageryLoading(true)
    const startedAt = Date.now()
    let sawLoading = false
    const interval = setInterval(() => {
      const globe = viewer.scene.globe
      if (!globe.tilesLoaded) sawLoading = true
      const elapsed = Date.now() - startedAt
      if ((globe.tilesLoaded && (sawLoading || elapsed >= 1500)) || elapsed >= 60_000) {
        clearInterval(interval)
        if (imageryLoadCancelRef.current === cancel) imageryLoadCancelRef.current = null
        setImageryLoading(false)
      }
    }, 250)
    const cancel = (): void => {
      clearInterval(interval)
      if (imageryLoadCancelRef.current === cancel) imageryLoadCancelRef.current = null
    }
    imageryLoadCancelRef.current?.()
    imageryLoadCancelRef.current = cancel
    return cancel
  }, [imageryStyle])

  // 他タブ（App.tsx等）とlocalStorage経由でスタイルを同期する
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key !== GSI_STORAGE_KEY) return
      const v = e.newValue as GsiTileStyle | null
      if (v && GSI_TILE_STYLES.includes(v)) {
        setGsiStyle(v)
      }
    }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [])

  useEffect(() => {
    console.log('[Preview3D] Tileset useEffect fired, selectionBounds:', selectionBounds)
    const viewer = viewerRef.current
    if (!viewer) {
      console.log('[Preview3D] No viewer yet, returning')
      return
    }
    const baseLoadStartedAt = performance.now()

    // 最終形状が表示中/生成中はベースプレビューの再構築を後回しにする。
    // 初回ロード（ベース未構築）や選択範囲の変更（新しいデータセット）は
    // 従来どおり構築し、生成中のつなぎ表示や解除時の復帰を破綻させない。
    const sampleBounds = terrainSampleCacheRef.current?.bounds
    const sameSelection =
      sampleBounds != null && selectionBounds != null && sameBounds(sampleBounds, selectionBounds)
    const hadBasePreview =
      tilesetsRef.current.length > 0 ||
      solidTerrainPrimitiveRef.current !== null ||
      terrainSampleCacheRef.current !== null
    if (hadBasePreview && sameSelection && isBaseRebuildDeferred()) {
      deferredBasePreviewRef.current = true
      // ベースは非表示のまま最終形状を表示し続ける。生成ウォッチャーが
      // 準備完了待ちで止まらないよう、準備完了扱いを維持する。
      baseReadyRef.current = true
      onPreviewReadyChange?.(true)
      return
    }
    // 実際にベースを再構築するので、後回しフラグを解除する。
    deferredBasePreviewRef.current = false
    // ここから作り直すため、選択ポップアップのボタンは準備中へ戻す。
    onPreviewReadyChange?.(false)

    for (const ts of tilesetsRef.current) {
      if (tileLoadHandlerRef.current) {
        try {
          ts.tileLoad.removeEventListener(tileLoadHandlerRef.current)
        } catch {
          void 0
        }
      }
      const fn = progressListenersRef.current.get(ts)
      if (fn) {
        try {
          ts.loadProgress.removeEventListener(fn)
        } catch {
          void 0
        }
        progressListenersRef.current.delete(ts)
      }
      try {
        viewer.scene.primitives.remove(ts)
      } catch {
        void 0
      }
    }
    tilesetsRef.current = []
    registryRef.current.clear()
    progressListenersRef.current.clear()
    maxTilesRef.current = 0
    progressThrottleRef.current = 0
    pendingMapRef.current.clear()
    setBuildingItems([])
    // 次の構築まで一覧のローディングは出さない（カメラ移動による精細化では出さない）。
    if (listSettleTimerRef.current !== null) {
      window.clearTimeout(listSettleTimerRef.current)
      listSettleTimerRef.current = null
    }
    listLoadSettledRef.current = false
    setListLoading(false)
    setBuildingLoadProgress(null)
    clearHoveredBuilding()
    setCoverageWarning(null)
    setCanForceBuildings(false)
    fpsGuardCleanupRef.current?.()
    fpsGuardCleanupRef.current = null
    if (statsCheckTimerRef.current !== null) {
      clearTimeout(statsCheckTimerRef.current)
      statsCheckTimerRef.current = null
    }
    heavyNowRef.current = false
    setTerrainOnlyBySize(false)
    setCanDowngradeBuildings(false)

    if (solidTerrainPrimitiveRef.current) {
      try {
        for (const p of solidTerrainPrimitiveRef.current) {
          viewer.scene.primitives.remove(p)
        }
      } catch {
        void 0
      }
      solidTerrainPrimitiveRef.current = null
    }

    const cachedTerrainSample = terrainSampleCacheRef.current
    if (
      !selectionBounds ||
      !cachedTerrainSample ||
      !sameBounds(cachedTerrainSample.bounds, selectionBounds)
    ) {
      terrainSampleCacheRef.current = null
    }
    appliedTerrainParamsRef.current = null
    terrainBoundingSphereRef.current = null

    viewer.scene.globe.show = true

    if (!selectionBounds) {
      if (viewer.scene.globe.clippingPlanes) {
        clearGlobeClippingPlanes(viewer.scene.globe)
        console.log('[Preview3D] Globe clipping planes cleared')
      }
      onPipelineStateChange?.({
        phase: 'idle',
        progress: 0,
        message: '',
        error: null,
      })
      return
    }

    if (includeTerrain && !terrainProvider) {
      if (terrainError) {
        onPipelineStateChange?.({
          phase: 'error',
          progress: 0,
          message: terrainError,
          error: terrainError,
        })
      } else {
        onPipelineStateChange?.({
          phase: 'acquiring',
          progress: 0,
          message: '地形データを読み込み中',
          error: null,
        })
      }
      return
    }

    const bounds = selectionBounds
    // 選択範囲が変わったら光源の向きも合わせ直す。ローカルENU基準の高度45°で
    // 一定に保ち、地域による影の見え方の差をなくす。
    const sceneLight = viewer.scene.light
    if (sceneLight instanceof DirectionalLight) {
      sceneLight.direction = sunLightDirection(
        (bounds.west + bounds.east) / 2,
        (bounds.south + bounds.north) / 2,
      )
      viewer.scene.requestRender()
    }
    const forceBuildings = !!forceBuildingsBounds && sameBounds(forceBuildingsBounds, bounds)
    let cancelled = false
    const estimateAbort = new AbortController()
    // 地図操作中の描画を優先し、隙間で読み込む（timeout付きで必ず実行）。
    // 後片付けは即時（古い表示を残さない）、loadだけ遅延させる。
    let cancelScheduled: (() => void) | null = null
    if (typeof window.requestIdleCallback === 'function') {
      const idleId = window.requestIdleCallback(
        () => {
          if (!cancelled) {
            void load()
          }
        },
        { timeout: 1500 },
      )
      cancelScheduled = () => window.cancelIdleCallback(idleId)
    } else {
      const timer = window.setTimeout(() => {
        if (!cancelled) {
          void load()
        }
      }, 300)
      cancelScheduled = () => window.clearTimeout(timer)
    }

    async function load() {
      try {
        setBuildingLoadProgress(5)
        setListLoading(true)
        onPipelineStateChange?.({
          phase: 'identifying',
          progress: 0,
          message: 'タイルセットURLを特定中',
          error: null,
        })

        let urls: string[] = []
        let terrainOnlyDueToBudget = false
        // サイズ・データ量起因で地形のみ表示になる場合、地形を最高解像度（256分割＋mostDetailed）にする
        let terrainBoost = false

        const largeFastPath = isBeyondHardRange(bounds) && !forceBuildings
        if (largeFastPath) {
          // ハード上限を超える広さはURL解決・予算推定をスキップし、即座に地形のみ表示へ進む
          terrainOnlyDueToBudget = true
          terrainBoost = true
          setTerrainOnlyBySize(true)
          setCanForceBuildings(true)
          setCoverageWarning(
            '選択範囲が非常に広いため、地形のみ表示しています（建物を表示すると非常に時間がかかります）',
          )
          setBuildingLoadProgress(null)
          setListLoading(false)
          onPipelineStateChange?.({
            phase: 'composing',
            progress: 50,
            message: '選択範囲が広いため地形のみ表示',
            error: null,
          })
        } else {
          const muniCodes = await resolveMuniCodes(bounds)
          if (cancelled) return

          setBuildingLoadProgress(15)
          onPipelineStateChange?.({
            phase: 'identifying',
            progress: 50,
            message: 'カタログからタイルセットを検索中',
            error: null,
          })

          const firstUrlErrorRef: { current: Error | null } = { current: null }
          const urlPromises = muniCodes.map(async (code) => {
            try {
              const best = await findBestTilesetUrl(code, lod)
              return { code, url: best.url, actualLod: best.actualLod }
            } catch (err) {
              if (!firstUrlErrorRef.current && err instanceof Error) firstUrlErrorRef.current = err
              return { code, url: null as string | null, actualLod: null as Lod | null }
            }
          })
          const results = await Promise.all(urlPromises)
          urls = results.map((r) => r.url).filter((u): u is string => u !== null)
          const failedMuniCodes = results.filter((r) => r.url === null).map((r) => r.code)
          const fallbackEntries = results.filter(
            (r): r is { code: string; url: string; actualLod: Lod } =>
              r.url !== null && r.actualLod !== null && r.actualLod !== lod,
          )
          if (cancelled) return

          if (urls.length === 0) {
            if (firstUrlErrorRef.current)
              console.warn('[Preview3D] 建物データなし:', firstUrlErrorRef.current.message)
            setCoverageWarning('選択範囲にPLATEAUの建物データがありません。地形のみ表示しています')
            setBuildingLoadProgress(null)
            setListLoading(false)
            onPipelineStateChange?.({
              phase: 'composing',
              progress: 50,
              message: '建物データなし、地形のみ表示',
              error: null,
            })
          } else if (failedMuniCodes.length > 0) {
            let names: string[] = []
            try {
              const details = await getCoverageDetails()
              names = failedMuniCodes
                .map((code) => details.get(code)?.city)
                .filter((n): n is string => typeof n === 'string' && n.length > 0)
            } catch (err) {
              console.warn('[Preview3D] カバレッジ詳細の取得に失敗:', err)
            }
            if (names.length > 0) {
              setCoverageWarning(
                `選択範囲の一部でPLATEAUデータが未整備です: ${names.join('、')}。整備済みエリアの建物のみ表示しています`,
              )
            } else {
              setCoverageWarning(
                `選択範囲の一部(${failedMuniCodes.length}自治体)でPLATEAUデータが未整備です。整備済みエリアの建物のみ表示しています`,
              )
            }
          } else if (fallbackEntries.length > 0) {
            let fallbackNames: string[] = []
            try {
              const details = await getCoverageDetails()
              fallbackNames = fallbackEntries.map((r) => {
                const city = details.get(r.code)?.city
                return city
                  ? `${city}(${r.actualLod.toUpperCase()})`
                  : `${r.code}(${r.actualLod.toUpperCase()})`
              })
            } catch {
              fallbackNames = fallbackEntries.map((r) => `${r.code}(${r.actualLod.toUpperCase()})`)
            }
            setCoverageWarning(
              `選択範囲の一部は${lod.toUpperCase()}未整備のため、対応する最も詳細なレベルで表示しています: ${fallbackNames.join('、')}`,
            )
          } else {
            setCoverageWarning(null)
          }

          if (forceBuildings && urls.length > 0) {
            setCoverageWarning(
              (prev) =>
                prev ?? '建物を手動表示しています（データ量が多いため時間がかかる場合があります）',
            )
          }

          console.log('[Preview3D] Resolved tileset URLs:', urls)

          if (urls.length > 0 && !forceBuildings && !isSmallRange(bounds)) {
            let estimate: PreviewLoadEstimate | null = null
            try {
              estimate = await estimatePreviewLoad({
                bounds,
                lod,
                tilesetUrls: urls,
                signal: estimateAbort.signal,
              })
            } catch (err) {
              console.warn(
                '[Preview3D] preview budget estimate failed, terrain-only fallback:',
                err,
              )
              terrainOnlyDueToBudget = true
              setCanForceBuildings(true)
              setCoverageWarning('建物データ量を確認できないため、安全のため地形のみ表示しています')
              setBuildingLoadProgress(null)
              setListLoading(false)
              onPipelineStateChange?.({
                phase: 'composing',
                progress: 50,
                message: '建物データ量を確認できないため、地形のみ表示しています',
                error: null,
              })
              estimate = null
            }
            if (cancelled) return
            if (estimateAbort.signal.aborted) return
            if (estimate) {
              const decision = classifyPreviewLoad(estimate)
              if (decision.mode === 'terrain-only') {
                terrainOnlyDueToBudget = true
                const terrainOnlyMessage =
                  decision.reason === 'too-large'
                    ? '建物データが大きいため、地形のみ表示しています'
                    : '建物データがないため、地形のみ表示しています'
                if (decision.reason === 'too-large') {
                  // 建物が表示できない広さ・データ量のため、地形を最高解像度（256分割＋mostDetailed）にする
                  terrainBoost = true
                  setTerrainOnlyBySize(true)
                  setCanForceBuildings(true)
                  setCoverageWarning(
                    `選択範囲の建物データが大きいため、地形のみ表示しています（建物約${estimate.totalBuildings}件 / タイル${estimate.contentTiles}件）`,
                  )
                } else {
                  setCoverageWarning('選択範囲に建物データがありません。地形のみ表示しています')
                }
                setBuildingLoadProgress(null)
                setListLoading(false)
                onPipelineStateChange?.({
                  phase: 'composing',
                  progress: 50,
                  message: terrainOnlyMessage,
                  error: null,
                })
              } else if (isLargeRange(bounds) || estimate.overWarnBudget) {
                // 警告閾値（旧閾値）超え: 建物は読み込むが、重くなる可能性を警告し「地形のみ表示」で切替可能にする
                setCanDowngradeBuildings(true)
                setCoverageWarning(
                  `選択範囲が広いため、動作が重くなる可能性があります（建物約${estimate.totalBuildings}件・タイル${estimate.contentTiles}件）`,
                )
              }
            }
          }
        }

        if (urls.length > 0 && !terrainOnlyDueToBudget) {
          setBuildingLoadProgress(30)
          onPipelineStateChange?.({
            phase: 'acquiring',
            progress: 0,
            message: '3Dタイルを読み込み中',
            error: null,
          })
        }

        const loadedTilesets: Cesium3DTileset[] = []
        // ロード中でも「地形のみ表示」切替が効くよう、逐次更新される配列を先に共有する
        tilesetsRef.current = loadedTilesets
        if (!terrainOnlyDueToBudget) {
          const loadOne = async (url: string): Promise<void> => {
            if (cancelled) return
            try {
              const tileset = await Cesium3DTileset.fromUrl(url, {
                // PLATEAUの粗い親タイルには建物がほぼ含まれないため、
                // 距離で粗化すると建物が消える。常に最精細まで求めて全件表示する。
                // 範囲外タイルの読込は applyClippingToTileset の update 抑止で抑える。
                maximumScreenSpaceError: 0,
                // 大規模範囲でもメモリが膨らみ続けないようキャッシュ上限を設ける
                cacheBytes: 128 * 1024 * 1024,
                maximumCacheOverflowBytes: 64 * 1024 * 1024,
                cullWithChildrenBounds: true,
              })
              if (cancelled) {
                tileset.destroy()
                return
              }

              viewer!.scene.primitives.add(tileset)
              loadedTilesets.push(tileset)
              // 非表示トグル中でも読み込みは継続し、到着分は非表示のまま保持する
              // 最終形状プレビュー中はタイルセットを非表示のまま維持する。
              tileset.show = buildingsVisibleRef.current && !finalShapeActiveRef.current
              tileset.customShader = createBuildingCustomShader(baseBuildingColor())

              const progressFn = (pending: number, processing: number): void => {
                pendingMapRef.current.set(tileset, pending + processing)
                const currentSum = Array.from(pendingMapRef.current.values()).reduce(
                  (a, b) => a + b,
                  0,
                )
                if (currentSum > maxTilesRef.current) maxTilesRef.current = currentSum
                // 初回構築の後は、カメラ移動で発生するタイル精細化を一覧の進捗に使わない。
                if (listLoadSettledRef.current) return
                const isLoading = currentSum > 0
                // タイル毎の連続発火で再レンダーが増え地図描画を圧迫するため間引く。
                if (isLoading && performance.now() - progressThrottleRef.current < 200) return
                progressThrottleRef.current = performance.now()
                setListLoading(isLoading)
                if (isLoading) {
                  const max = maxTilesRef.current
                  const rawLoaded = Math.max(0, max - currentSum)
                  const ratio = max > 0 ? rawLoaded / max : 0
                  const p = 30 + ratio * 55
                  setBuildingLoadProgress((prev) =>
                    prev == null ? p : Math.max(prev, Math.min(85, p)),
                  )
                } else {
                  setBuildingLoadProgress((prev) => (prev == null ? 90 : Math.max(prev, 90)))
                }
              }
              tileset.loadProgress.addEventListener(progressFn)
              progressListenersRef.current.set(tileset, progressFn)

              applyClippingToTileset(tileset, bounds, includeSpanningBuildings, pickPoints)

              if (tileLoadHandlerRef.current) {
                tileset.tileLoad.addEventListener(tileLoadHandlerRef.current)
              }
            } catch (err) {
              console.warn('[Preview3D] Failed to load tileset:', url, err)
            }
          }

          // 同時4件まで並列ロードする（順序は不問、pushは並列安全）
          const queue = [...urls]
          await Promise.all(
            Array.from({ length: 4 }, async () => {
              for (;;) {
                const url = queue.shift()
                if (url === undefined) return
                await loadOne(url)
              }
            }),
          )
        }

        if (cancelled) {
          for (const ts of loadedTilesets) {
            try {
              viewer!.scene.primitives.remove(ts)
            } catch {
              void 0
            }
          }
          return
        }

        if (loadedTilesets.length === 0) {
          if (terrainOnlyDueToBudget) {
            console.warn('[Preview3D] 建物データが大きいため、地形のみ表示に進みます')
          } else if (urls.length === 0) {
            console.warn('[Preview3D] 建物データなし、地形のみ表示に進みます')
          } else if (!includeTerrain) {
            throw new Error('3Dタイルの読み込みに失敗しました')
          } else {
            console.warn('[Preview3D] 建物タイルの読み込みに失敗、地形のみ表示に進みます')
            setCoverageWarning(
              (prev) => prev ?? '建物の読み込みに失敗しました。地形のみ表示しています',
            )
          }
        }

        tilesetsRef.current = loadedTilesets
        forEachBuildingFeature(applyStateToFeature)
        setBuildingLoadProgress(100)
        if (listSettleTimerRef.current !== null) {
          window.clearTimeout(listSettleTimerRef.current)
        }
        listSettleTimerRef.current = window.setTimeout(() => {
          listSettleTimerRef.current = null
          // 以後の精細化（カメラ移動）では一覧のヘッダーをローディングに切り替えない。
          listLoadSettledRef.current = true
          setListLoading(false)
          setBuildingLoadProgress(null)
        }, 800)
        console.log('[Preview3D] Loaded tilesets:', loadedTilesets.length)

        // 実測負荷ガード: settle後に統計で「重くなりそう」を判定し、以降の描画フレームでFPSを監視する
        if (loadedTilesets.length > 0) {
          // ユーザーが明示的に建物を再表示した後はFPS警告を抑止する
          const fpsWarningEnabled = fpsWarningEnabledRef.current && !forceBuildings
          const settleAt = performance.now() + RUNTIME_LOAD_LIMITS.settleMs
          let statsChecked = false
          const fpsGuard = createFpsGuard()
          const onPostRender = (): void => {
            if (cancelled || heavyNowRef.current) return
            const now = performance.now()
            if (now < settleAt) return
            if (!statsChecked) {
              statsChecked = true
              let triangles = 0
              let memoryBytes = 0
              let commands = 0
              for (const ts of tilesetsRef.current) {
                const st = tilesetStats(ts)
                triangles += st.numberOfTrianglesSelected
                commands += st.numberOfCommands
                memoryBytes += ts.totalMemoryUsageInBytes
              }
              console.log('[Preview3D] runtime stats', { triangles, memoryBytes, commands })
              if (
                triangles > RUNTIME_LOAD_LIMITS.trianglesSelected ||
                memoryBytes > RUNTIME_LOAD_LIMITS.totalMemoryBytes ||
                commands > RUNTIME_LOAD_LIMITS.commands
              ) {
                setCanDowngradeBuildings(true)
                setCoverageWarning((prev) => prev ?? '建物が多く、動作が重くなる可能性があります')
              }
            }
            if (!fpsWarningEnabled) return
            const busy = tilesetsRef.current.some((ts) => {
              const st = tilesetStats(ts)
              return st.numberOfPendingRequests + st.numberOfTilesProcessing > 0
            })
            if (busy) {
              fpsGuard.reset()
              return
            }
            if (fpsGuard.push(now)) {
              // 全表示後に建物を自動で消さない。警告と手動切替ボタンのみ提示する。
              heavyNowRef.current = true
              setCanDowngradeBuildings(true)
              setCoverageWarning('動作が重くなっています（地形のみ表示に切り替えられます）')
            }
          }
          viewer!.scene.postRender.addEventListener(onPostRender)
          fpsGuardCleanupRef.current = () => {
            try {
              viewer!.scene.postRender.removeEventListener(onPostRender)
            } catch {
              void 0
            }
          }
          // settle時点で1フレーム描画させ、統計チェックを発火させる
          statsCheckTimerRef.current = setTimeout(() => {
            statsCheckTimerRef.current = null
            if (cancelled) return
            viewer!.scene.requestRender()
          }, RUNTIME_LOAD_LIMITS.settleMs)
        }

        let terrainBoundingSphere: BoundingSphere | null = null

        if (includeTerrain) {
          onPipelineStateChange?.({
            phase: 'composing',
            progress: 70,
            message: '地形を閉じたメッシュに変換中',
            error: null,
          })

          // 下の平面は Ion失敗時のフォールバック height=0 (楕円体高0m) の平坦地形。正常時は地形起伏あり、shiftで建物高さ59mに補正
          const calcVariance = (s: TerrainSampleData): number => {
            const zs = s.topLocalPositions.map((p) => p.z)
            return Math.max(...zs) - Math.min(...zs)
          }
          const getBuildingMinY = async (
            sampleForFallback: TerrainSampleData,
          ): Promise<number | null> => {
            const cacheKey = `${bounds.west},${bounds.south},${bounds.east},${bounds.north}:${lod}`
            if (buildingMinYCacheRef.current.has(cacheKey)) {
              return buildingMinYCacheRef.current.get(cacheKey) ?? null
            }
            let minBuildingY: number | null = null
            if (sampleForFallback.isFallback === true) {
              try {
                const core = await import('@machimoki/core')
                if (cancelled) return null
                const buildingMeshes = await core.buildBuildingMeshes(
                  bounds,
                  lod,
                  excludedBuildingIds ?? undefined,
                )
                if (cancelled) return null
                let mY = Infinity
                for (const m of buildingMeshes) {
                  const p = m.positions
                  for (let i = 1; i < p.length; i += 3) {
                    const y = p[i]
                    if (Number.isFinite(y) && y < mY) mY = y
                  }
                }
                minBuildingY = Number.isFinite(mY) ? mY : null
                buildingMinYCacheRef.current.set(cacheKey, minBuildingY)
              } catch (e) {
                console.warn(
                  '[Preview3D] buildBuildingMeshes failed, fallback to boundingSphere',
                  e,
                )
              }
            }
            if (minBuildingY === null) {
              try {
                let bestFallback: number | null = null
                const tryUpdate = (v: number | null) => {
                  if (
                    v !== null &&
                    Number.isFinite(v) &&
                    (bestFallback === null || v < bestFallback)
                  )
                    bestFallback = v
                }
                for (const ts of tilesetsRef.current as any[]) {
                  const center: Cartesian3 | undefined = ts?.boundingSphere?.center
                  if (center) {
                    try {
                      const carto = Cartographic.fromCartesian(center)
                      if (Number.isFinite(carto.height)) {
                        const radius = ts.boundingSphere?.radius
                        const approxBase = Number.isFinite(radius)
                          ? carto.height - radius * 0.5
                          : carto.height
                        tryUpdate(approxBase)
                      }
                    } catch {}
                    try {
                      const local = Matrix4.multiplyByPoint(
                        sampleForFallback.inverseCenterMatrix,
                        center,
                        new Cartesian3(),
                      )
                      tryUpdate(local.z)
                    } catch {}
                  }
                  const region = ts?.root?._header?.boundingVolume?.region as number[] | undefined
                  if (region && region.length >= 6 && Number.isFinite(region[4])) {
                    const regionMinH = region[4]
                    try {
                      const carto = Cartographic.fromRadians(region[0], region[1], regionMinH)
                      const ecef = Cartesian3.fromRadians(
                        carto.longitude,
                        carto.latitude,
                        regionMinH,
                      )
                      const local = Matrix4.multiplyByPoint(
                        sampleForFallback.inverseCenterMatrix,
                        ecef,
                        new Cartesian3(),
                      )
                      tryUpdate(local.z)
                    } catch {}
                    tryUpdate(regionMinH)
                  }
                }
                if (bestFallback !== null) {
                  minBuildingY = bestFallback
                  console.warn(
                    '[Preview3D] fallback building height (best of tilesets):',
                    minBuildingY,
                  )
                }
                if (
                  (minBuildingY === null || !Number.isFinite(minBuildingY)) &&
                  viewerRef.current
                ) {
                  try {
                    const lon = (bounds.west + bounds.east) / 2
                    const lat = (bounds.south + bounds.north) / 2
                    const carto = Cartographic.fromDegrees(lon, lat)
                    const h = (viewerRef.current.scene.globe as any).getHeight?.(carto)
                    if (Number.isFinite(h)) {
                      minBuildingY = h
                      console.warn('[Preview3D] fallback building height from globe.getHeight:', h)
                    }
                  } catch {}
                }
              } catch {
                void 0
              }
              if (minBuildingY !== null) {
                buildingMinYCacheRef.current.set(cacheKey, minBuildingY)
              } else {
                console.warn(
                  '[Preview3D] all fallbacks failed, buildingMinY remains null, minZ will stay',
                  sampleForFallback.minTopHeight,
                )
              }
            }
            return minBuildingY
          }
          async function maybeAlignSample(
            sample: TerrainSampleData,
          ): Promise<{ variance: number; buildingMinY: number | null; delta: number | null }> {
            const variance = calcVariance(sample)
            if ((sample as any).isFallback !== true)
              return { variance, buildingMinY: await getBuildingMinY(sample), delta: null }
            const minBuildingY = await getBuildingMinY(sample)
            if (cancelled) return { variance, buildingMinY: minBuildingY, delta: null }
            if (minBuildingY !== null && Number.isFinite(minBuildingY)) {
              const delta = minBuildingY - sample.minTopHeight + 1.0
              if (Math.abs(delta) > 0.01) {
                for (const p of sample.topLocalPositions) {
                  p.z += delta
                }
                sample.minTopHeight += delta
                for (let i = 0; i < sample.topLocalPositions.length; i++) {
                  const local = sample.topLocalPositions[i]
                  const ecef = Matrix4.multiplyByPoint(sample.centerMatrix, local, new Cartesian3())
                  sample.topEcefValues[i * 3] = ecef.x
                  sample.topEcefValues[i * 3 + 1] = ecef.y
                  sample.topEcefValues[i * 3 + 2] = ecef.z
                }
                console.log(
                  `[Preview3D] Terrain aligned (isFallback=${(sample as any).isFallback}, variance=${variance.toFixed(4)}) shifted by ${delta.toFixed(2)}m to building minY ${minBuildingY.toFixed(2)}m`,
                )
                return { variance, buildingMinY: minBuildingY, delta }
              }
              return { variance, buildingMinY: minBuildingY, delta: 0 }
            }
            return { variance, buildingMinY: minBuildingY, delta: null }
          }

          let sample = terrainSampleCacheRef.current
          let debugVariance = 0
          let debugBuildingMinY: number | null = null
          let debugDelta: number | null = null
          const gridCenterLat = (bounds.south + bounds.north) / 2
          const gridWidthMeters =
            CesiumMath.toRadians(bounds.east - bounds.west) *
            6371000 *
            Math.cos(CesiumMath.toRadians(gridCenterLat))
          const gridHeightMeters = CesiumMath.toRadians(bounds.north - bounds.south) * 6371000
          const gridMaxDimMeters = Math.max(gridWidthMeters, gridHeightMeters)
          // 建物が表示できない範囲（サイズ・データ量起因）は地形を最高解像度にする:
          // メッシュ256分割＋mostDetailed サンプリング（グリッド明示指定時はユーザー値を尊重）
          const boostGrid = terrainBoost && terrainGridSize == null
          const resolvedTerrainGridSize = boostGrid
            ? 256
            : resolveTerrainGridSize(terrainGridSize, gridMaxDimMeters)
          const spanDeg = Math.max(bounds.east - bounds.west, bounds.north - bounds.south)
          const terrainSamplingLevel = boostGrid
            ? undefined
            : isLargeRange(bounds)
              ? pickTerrainLevel(
                  spanDeg,
                  (terrainProvider as any)?.minimumLevel ?? 0,
                  (terrainProvider as any)?.maximumLevel ?? 99,
                )
              : undefined
          const needsFetch =
            !sample ||
            !sameBounds(sample.bounds, bounds) ||
            sample.gridSize !== resolvedTerrainGridSize ||
            (sample.samplingLevel ?? null) !== (terrainSamplingLevel ?? null)
          if (needsFetch) {
            sample = await sampleTerrainData(
              bounds,
              terrainProvider!,
              resolvedTerrainGridSize,
              terrainSamplingLevel,
            )
            if (cancelled) return
            const aligned = await maybeAlignSample(sample!)
            if (cancelled) return
            debugVariance = aligned.variance
            debugBuildingMinY = aligned.buildingMinY
            debugDelta = aligned.delta
            terrainSampleCacheRef.current = sample!
          } else {
            // キャッシュヒット時も flatなら再シフトを試みる
            const aligned = await maybeAlignSample(sample!)
            if (cancelled) return
            debugVariance = aligned.variance
            debugBuildingMinY = aligned.buildingMinY
            debugDelta = aligned.delta
            // shift後はキャッシュを更新（参照は同じだが明示）
            terrainSampleCacheRef.current = sample!
          }
          if (isDevModeRef.current) {
            ;(window as any).__terrainSample = sample
          }
          const params = latestTerrainParamsRef.current
          const solidTerrain = buildSolidTerrainPrimitive(sample!, {
            terrainThickness: params.terrainThickness,
            flattenBottom: params.flattenBottom,
            openBottom: params.openBottom,
            shellThickness: params.shellThickness,
            reflectActualElevation: params.reflectActualElevation,
            terrainColor: params.terrainColor,
          })
          if (cancelled) {
            for (const p of solidTerrain.primitives) {
              p.destroy()
            }
            return
          }

          for (const p of solidTerrain.primitives) {
            viewer!.scene.primitives.add(p)
            // 最終形状プレビュー中は完成メッシュと重なるため隠したままにする。
            p.show = !finalShapeActiveRef.current
          }
          solidTerrainPrimitiveRef.current = solidTerrain.primitives
          applyTerrainHeightScale()
          appliedTerrainParamsRef.current = { ...params }
          terrainBoundingSphere = solidTerrain.boundingSphere
          terrainBoundingSphereRef.current = terrainBoundingSphere
          clearGlobeClippingPlanes(viewer!.scene.globe)
          viewer!.scene.globe.show = false
          viewer!.scene.requestRender()
          console.log('[Preview3D] Solid terrain mesh applied')
          setDebugInfo({
            isFallback: (sample as TerrainSampleData).isFallback ?? false,
            minTopHeight: (sample as TerrainSampleData).minTopHeight,
            variance: debugVariance,
            buildingMinY: debugBuildingMinY,
            delta: debugDelta,
            terrainPrimitive: !!solidTerrainPrimitiveRef.current,
          })
        } else {
          const globePlanes = createGlobeClippingPlanes(bounds)
          viewer!.scene.globe.clippingPlanes = globePlanes
          // 最終形状プレビュー中はグローブを出さない（建物の下面を確認できるようにする）。
          viewer!.scene.globe.show = !finalShapeActiveRef.current
          viewer!.scene.requestRender()
          console.log('[Preview3D] Globe clipping planes applied')
          setDebugInfo(null)
        }

        const flyLon = (bounds.west + bounds.east) / 2
        const flyLat = (bounds.south + bounds.north) / 2
        const widthDeg = bounds.east - bounds.west
        const heightDeg = bounds.north - bounds.south
        const widthMeters =
          CesiumMath.toRadians(widthDeg) * 6371000 * Math.cos(CesiumMath.toRadians(flyLat))
        const heightMeters = CesiumMath.toRadians(heightDeg) * 6371000
        const maxDim = Math.max(widthMeters, heightMeters)
        const cameraHeight = Math.max(maxDim * 2, 300)
        viewer!.scene.screenSpaceCameraController.maximumZoomDistance =
          previewMaxZoomDistance(maxDim)

        // 同じ選択範囲に対する再読み込み（LOD切替など）では視点を維持する
        const alreadyFramed =
          cameraFramedForRef.current !== null && sameBounds(cameraFramedForRef.current, bounds)

        if (!alreadyFramed) {
          if (terrainBoundingSphere) {
            viewer!.camera.viewBoundingSphere(
              terrainBoundingSphere,
              new HeadingPitchRange(
                CesiumMath.toRadians(35),
                CesiumMath.toRadians(-45),
                Math.max(maxDim * 2.4, 300),
              ),
            )
            viewer!.camera.lookAtTransform(Matrix4.IDENTITY)
          } else {
            viewer!.camera.setView({
              destination: Cartesian3.fromDegrees(flyLon, flyLat, cameraHeight),
              orientation: {
                heading: 0,
                pitch: CesiumMath.toRadians(-90),
                roll: 0,
              },
            })
          }
          cameraFramedForRef.current = bounds
        }

        onPreviewReadyChange?.(true)
        onPipelineStateChange?.({
          phase: 'complete',
          progress: 100,
          message: '完了',
          error: null,
        })
        const loadProfile = {
          quality: quality.tier,
          loadMs: Math.round(performance.now() - baseLoadStartedAt),
          tilesets: loadedTilesets.length,
          canvas: { width: viewer!.canvas.width, height: viewer!.canvas.height },
          statistics: loadedTilesets.map((ts) => {
            const st = tilesetStats(ts)
            return {
              triangles: st.numberOfTrianglesSelected,
              commands: st.numberOfCommands,
              features: st.numberOfFeaturesSelected,
              featuresLoaded: st.numberOfFeaturesLoaded,
              tilesReady: st.numberOfTilesWithContentReady,
              tilesTotal: st.numberOfTilesTotal,
              memoryBytes: ts.totalMemoryUsageInBytes,
            }
          }),
        }
        ;(window as unknown as { __previewLoadProfile?: unknown }).__previewLoadProfile =
          loadProfile
        console.log('[Preview3D] load profile', loadProfile)
        // ベースプレビューの準備完了。最終形状の自動生成を開始できる。
        baseReadyRef.current = true
      } catch (err) {
        if (cancelled) return
        const message = err instanceof Error ? err.message : '3Dタイルの読み込みに失敗しました'
        if (
          includeTerrain &&
          message.startsWith('PLATEAU-Terrain取得失敗: 標高サンプルが不完全です')
        ) {
          terrainSampleCacheRef.current = null
          const globePlanes = createGlobeClippingPlanes(bounds)
          viewer!.scene.globe.clippingPlanes = globePlanes
          // 最終形状プレビュー中はグローブを出さない（建物の下面を確認できるようにする）。
          viewer!.scene.globe.show = !finalShapeActiveRef.current
          setCoverageWarning('地形データの一部を取得できませんでした。地球儀表示に切り替えています')
          onPipelineStateChange?.({
            phase: 'complete',
            progress: 100,
            message: '地形データの一部を取得できないため地球儀を表示中',
            error: null,
          })
          onPreviewReadyChange?.(true)
          // フォールバック表示でも準備完了とし、最終形状の自動生成を開始できる。
          baseReadyRef.current = true
          return
        }
        console.error('[Preview3D]', err)
        listLoadSettledRef.current = true
        setListLoading(false)
        setBuildingLoadProgress(null)
        onPipelineStateChange?.({
          phase: 'error',
          progress: 0,
          message,
          error: message,
        })
        onPreviewReadyChange?.(true)
        // 失敗時も準備完了とし、最終形状の生成（独自のエラー表示あり）に進める。
        baseReadyRef.current = true
      }
    }

    return () => {
      cancelled = true
      cancelScheduled?.()
      estimateAbort.abort()
      if (listSettleTimerRef.current !== null) {
        window.clearTimeout(listSettleTimerRef.current)
        listSettleTimerRef.current = null
      }
      // ベース再読み込み中は最終形状を自動生成しない。待機中の要求があれば破棄する。
      baseReadyRef.current = false
      if (finalShapeAutoTimerRef.current !== null) {
        clearTimeout(finalShapeAutoTimerRef.current)
        finalShapeAutoTimerRef.current = null
      }
    }
  }, [
    selectionBounds,
    lod,
    onPipelineStateChange,
    onPreviewReadyChange,
    terrainProvider,
    terrainError,
    includeTerrain,
    forceBuildingsBounds,
    terrainGridSize,
    baseRebuildNonce,
  ])

  // 橋梁・道路レイヤーのタイルセットを破棄する。
  const disposeLayerTilesets = (): void => {
    const layerTilesets = layerTilesetsRef.current
    layerTilesetsRef.current = {}
    for (const layer of LAYER_KEYS) {
      const timer = layerLoadTimerRef.current[layer]
      if (timer !== undefined) {
        clearTimeout(timer)
        delete layerLoadTimerRef.current[layer]
      }
      delete layerLoadAttemptRef.current[layer]
      for (const ts of layerTilesets[layer] ?? []) {
        try {
          viewerRef.current?.scene.primitives.remove(ts)
        } catch {
          // 破棄済み・未登録は無視する。
        }
      }
    }
    setLayerLoading((prev) => (prev.brid || prev.tran ? { brid: false, tran: false } : prev))
  }

  // レイヤーの表示をトグル状態と完成形状の表示状態へ同期する。
  const applyLayerVisibility = (base: boolean): void => {
    for (const layer of LAYER_KEYS) {
      const visible = base && layerVisibleRef.current[layer] === true
      for (const ts of layerTilesetsRef.current[layer] ?? []) ts.show = visible
    }
  }

  // 指定レイヤーのタイルセットを読み込む。3Dデータ未整備の自治体は飛ばす。
  const loadLayerTilesets = async (
    layer: LayerType,
    bounds: SelectionBounds,
    loadKey: string,
  ): Promise<void> => {
    const viewer = viewerRef.current
    if (!viewer) return
    // 空配列は「読み込み中」を表し、同じレイヤーの二重起動を防ぐ。
    if (layerTilesetsRef.current[layer]) return
    const tilesets: Cesium3DTileset[] = []
    layerTilesetsRef.current[layer] = tilesets
    const attempt = {}
    layerLoadAttemptRef.current[layer] = attempt
    setLayerLoading((prev) => (prev[layer] ? prev : { ...prev, [layer]: true }))

    const clearLoading = (): void => {
      // 選択範囲の変更などで作り直された後の古い読み込みは状態を触らない。
      if (layerLoadAttemptRef.current[layer] !== attempt) return
      delete layerLoadAttemptRef.current[layer]
      const timer = layerLoadTimerRef.current[layer]
      if (timer !== undefined) {
        clearTimeout(timer)
        delete layerLoadTimerRef.current[layer]
      }
      setLayerLoading((prev) => (prev[layer] ? { ...prev, [layer]: false } : prev))
    }
    // 表示OFF・範囲外などで allTilesLoaded が来ない場合も、必ず表示を終わらせる。
    layerLoadTimerRef.current[layer] = setTimeout(clearLoading, 60_000)

    let outstanding = 0
    const settle = (): void => {
      outstanding -= 1
      if (outstanding <= 0) clearLoading()
    }

    const discard = (): void => {
      if (layerTilesetsRef.current[layer] === tilesets) delete layerTilesetsRef.current[layer]
      for (const ts of tilesets.splice(0)) {
        try {
          viewerRef.current?.scene.primitives.remove(ts)
        } catch {
          // 破棄済み・未登録は無視する。
        }
      }
    }
    try {
      const muniCodes = await resolveMuniCodes(bounds)
      if (layerLoadKeyRef.current !== loadKey) {
        clearLoading()
        return
      }
      const targets = (
        await Promise.all(muniCodes.map((code) => findLayerTilesetUrl(code, layer, lod)))
      ).filter((target): target is { url: string; actualLod: Lod } => target !== null)
      if (targets.length === 0) {
        discard()
        clearLoading()
        return
      }
      outstanding = targets.length
      const modelMatrix = layerModelMatrix(bounds, layer)
      for (const { url } of targets) {
        if (layerLoadKeyRef.current !== loadKey) {
          discard()
          clearLoading()
          return
        }
        try {
          const tileset = await Cesium3DTileset.fromUrl(url, {
            modelMatrix,
            // 橋梁・道路は面データで葉タイルが数百枚ある。建物と同じ最精細指定だと
            // 全葉タイルの取得が終わるまで何も出ないため、表示に十分な精度に留める。
            maximumScreenSpaceError: 16,
            cacheBytes: 128 * 1024 * 1024,
            maximumCacheOverflowBytes: 64 * 1024 * 1024,
            cullWithChildrenBounds: true,
          })
          if (layerLoadKeyRef.current !== loadKey) {
            tileset.destroy()
            discard()
            clearLoading()
            return
          }
          viewer.scene.primitives.add(tileset)
          tilesets.push(tileset)
          // そのビューで必要なタイルが揃った時点で読み込み表示を消す。
          let tileSettled = false
          const onTilesLoaded = (): void => {
            if (tileSettled) return
            tileSettled = true
            settle()
          }
          tileset.allTilesLoaded.addEventListener(onTilesLoaded)
          if (tileset.tilesLoaded) onTilesLoaded()
          tileset.show = layerVisibleRef.current[layer] === true && !finalShapeActiveRef.current
          tileset.customShader = createBuildingCustomShader(layerColor(layer))
          // 橋梁・道路のbatchTableは矩形属性を持たないため、範囲外をGPUでクリップする。
          tileset.clippingPlanes = layerClippingPlanes(tileset, bounds)
        } catch (err) {
          console.warn('[Preview3D] Failed to load layer tileset:', layer, err)
          settle()
        }
      }
      viewer.scene.requestRender()
    } catch (err) {
      console.warn('[Preview3D] Failed to load layer tileset:', layer, err)
      // 1枚も載っていなければ次の機会に再試行できるようエントリを消す。
      if (tilesets.length === 0) discard()
      clearLoading()
    }
  }

  // 橋梁・道路レイヤーの読み込みと表示切替。
  // トグルOFFは表示だけを落とし、読み込み済みのタイルは再取得しない。
  useEffect(() => {
    const viewer = viewerRef.current
    if (!viewer) return
    layerVisibleRef.current = { brid: bridgesVisible, tran: roadsVisible }

    const bounds = selectionBounds
    const loadKey = bounds
      ? `${bounds.west},${bounds.south},${bounds.east},${bounds.north}|${lod}`
      : null
    if (layerLoadKeyRef.current !== loadKey) {
      disposeLayerTilesets()
      layerLoadKeyRef.current = loadKey
    }

    if (bounds) {
      for (const layer of LAYER_KEYS) {
        const visible = layerVisibleRef.current[layer] === true
        const loaded = layerTilesetsRef.current[layer]
        if (!loaded && visible) {
          void loadLayerTilesets(layer, bounds, loadKey as string)
        } else if (loaded) {
          for (const ts of loaded) ts.show = visible && !finalShapeActiveRef.current
        }
      }
    }
    viewer.scene.requestRender()
  }, [selectionBounds, lod, bridgesVisible, roadsVisible])

  // アンマウント時はレイヤーのタイルセットも破棄する。
  useEffect(() => () => disposeLayerTilesets(), [])

  // 最終形状プレビューの破棄（プリミティブの remove & destroy）。
  // 分割表示時は2プリミティブ、非分割時は単体を破棄する。
  const disposeFinalShapePrimitive = (): void => {
    const prims: Primitive[] = []
    const p = finalShapePrimitiveRef.current
    finalShapePrimitiveRef.current = null
    if (p) prims.push(p)
    const split = finalShapeSplitPrimitivesRef.current
    finalShapeSplitPrimitivesRef.current = []
    for (const s of split) prims.push(s)
    finalShapeSplitRef.current = null
    finalShapeSectionBodyRef.current = null
    finalShapeBodyDeformRef.current = []
    finalShapeDeformPartsRef.current = null
    finalShapeBuiltThicknessRef.current = null
    finalShapeBuiltShellRef.current = null
    for (const prim of prims) {
      try {
        viewerRef.current?.scene.primitives.remove(prim)
      } catch {
        void 0
      }
      try {
        prim.destroy()
      } catch {
        void 0
      }
    }
  }

  // 表示中の最終形状プリミティブ（単体または分割2つ）への一括操作。
  const forEachFinalShapePrimitive = (fn: (p: Primitive) => void): void => {
    const p = finalShapePrimitiveRef.current
    if (p) fn(p)
    for (const s of finalShapeSplitPrimitivesRef.current) fn(s)
  }

  // 表示中の全プリミティブを包む球（単体時はその球、分割時は2球の合成）。
  // カメラのフレーミングと視点リセットで使う。
  const finalShapeCombinedSphere = (): BoundingSphere | null => {
    const spheres: BoundingSphere[] = []
    forEachFinalShapePrimitive((p) => {
      const instances = p.geometryInstances
      const instance = Array.isArray(instances) ? instances[0] : instances
      const sphere = instance?.geometry?.boundingSphere as BoundingSphere | undefined
      if (sphere) spheres.push(sphere)
    })
    if (spheres.length === 0) return null
    if (spheres.length === 1) return spheres[0]
    const center = new Cartesian3()
    for (const s of spheres) {
      center.x += s.center.x
      center.y += s.center.y
      center.z += s.center.z
    }
    center.x /= spheres.length
    center.y /= spheres.length
    center.z /= spheres.length
    let radius = 0
    for (const s of spheres) {
      const d = Cartesian3.distance(center, s.center) + s.radius
      if (d > radius) radius = d
    }
    return new BoundingSphere(center, radius)
  }

  // ---- 刻印モードのカメラ制御（面ビュー・自前ズーム・アニメーション）----

  /** 現在のカメラ姿勢（ワールド座標）。 */
  const captureCameraPose = (): CameraPose | null => {
    const viewer = viewerRef.current
    if (!viewer) return null
    const camera = viewer.camera
    return {
      position: Cartesian3.clone(camera.positionWC),
      direction: Cartesian3.clone(camera.directionWC),
      up: Cartesian3.clone(camera.upWC),
    }
  }

  /**
   * カメラ姿勢を setView で即時適用する。
   * setView は direction/up を heading/pitch/roll に変換するため、真上・真下を見る
   * 特異点(pitch=±90°)では up が反転する。指定した up を必ず適用し直す。
   */
  const applyEngravingCameraPose = (pose: CameraPose): void => {
    const viewer = viewerRef.current
    if (!viewer) return
    const camera = viewer.camera
    camera.setView({
      destination: pose.position,
      orientation: { direction: pose.direction, up: pose.up },
    })
    camera.lookAtTransform(Matrix4.IDENTITY)
    if (Cartesian3.dot(camera.up, pose.up) < 0) {
      Cartesian3.clone(pose.up, camera.up)
      Cartesian3.normalize(Cartesian3.cross(pose.direction, pose.up, camera.right), camera.right)
    }
    viewer.scene.requestRender()
  }

  /** カメラ姿勢を heading/pitch/roll を経由せず即時適用する（アニメーション用）。 */
  const applyCameraPoseDirect = (pose: CameraPose): void => {
    const viewer = viewerRef.current
    if (!viewer) return
    const camera = viewer.camera
    camera.lookAtTransform(Matrix4.IDENTITY)
    Cartesian3.clone(pose.position, camera.position)
    Cartesian3.normalize(pose.direction, camera.direction)
    // up は direction に直交化する（補間誤差でカメラ基底が崩れないように）。
    Cartesian3.normalize(Cartesian3.cross(camera.direction, pose.up, camera.right), camera.right)
    Cartesian3.normalize(Cartesian3.cross(camera.right, camera.direction, camera.up), camera.up)
    viewer.scene.requestRender()
  }

  /**
   * カメラ姿勢（right/up/direction の基底）を Quaternion に変換する。
   * Cesium のカメラ基底は right = direction × up のため行列式が -1 になる。
   * 回転行列として扱えるよう、3列目は -direction を使う（Matrix3 は列優先の引数）。
   */
  const cameraPoseToQuaternion = (pose: CameraPose): Quaternion => {
    const right = Cartesian3.normalize(
      Cartesian3.cross(pose.direction, pose.up, new Cartesian3()),
      new Cartesian3(),
    )
    const up = Cartesian3.normalize(
      Cartesian3.cross(right, pose.direction, new Cartesian3()),
      new Cartesian3(),
    )
    const negativeDirection = Cartesian3.negate(pose.direction, new Cartesian3())
    const matrix = new Matrix3(
      right.x,
      up.x,
      negativeDirection.x,
      right.y,
      up.y,
      negativeDirection.y,
      right.z,
      up.z,
      negativeDirection.z,
    )
    return Quaternion.fromRotationMatrix(matrix)
  }

  /** 実行中のカメラアニメーションを止める。 */
  const cancelEngravingCameraAnimation = (): void => {
    if (engravingCameraAnimRef.current !== null) {
      cancelAnimationFrame(engravingCameraAnimRef.current.raf)
      engravingCameraAnimRef.current = null
    }
    engravingCameraAnimatingRef.current = false
  }

  /**
   * カメラ姿勢を約500msで補間する。prefers-reduced-motion では即時適用。
   * アニメーション中は clampCameraAboveGround をスキップさせる（底面ビュー対策）。
   */
  const animateEngravingCamera = (pose: CameraPose, onDone?: () => void): void => {
    const viewer = viewerRef.current
    if (!viewer) return
    cancelEngravingCameraAnimation()
    const from = captureCameraPose()
    if (!from || prefersReducedMotion()) {
      applyEngravingCameraPose(pose)
      onDone?.()
      return
    }
    const fromQuaternion = cameraPoseToQuaternion(from)
    const toQuaternion = cameraPoseToQuaternion(pose)
    const startTime = performance.now()
    const scratchPosition = new Cartesian3()
    const scratchMatrix = new Matrix3()
    const scratchQuaternion = new Quaternion()
    const step = (now: number): void => {
      const activeViewer = viewerRef.current
      if (!activeViewer || activeViewer.isDestroyed()) {
        engravingCameraAnimRef.current = null
        engravingCameraAnimatingRef.current = false
        return
      }
      const t = Math.min(1, Math.max(0, (now - startTime) / ENGRAVING_CAMERA_ANIM_MS))
      // easeInOutQuad
      const eased = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2
      Cartesian3.lerp(from.position, pose.position, eased, scratchPosition)
      Quaternion.slerp(fromQuaternion, toQuaternion, eased, scratchQuaternion)
      Matrix3.fromQuaternion(scratchQuaternion, scratchMatrix)
      applyCameraPoseDirect({
        position: scratchPosition,
        // 行列の3列目は -direction（cameraPoseToQuaternion の逆変換）。
        direction: Cartesian3.negate(
          Matrix3.getColumn(scratchMatrix, 2, new Cartesian3()),
          new Cartesian3(),
        ),
        up: Matrix3.getColumn(scratchMatrix, 1, new Cartesian3()),
      })
      if (t >= 1) {
        engravingCameraAnimRef.current = null
        engravingCameraAnimatingRef.current = false
        applyEngravingCameraPose(pose)
        onDone?.()
        return
      }
      engravingCameraAnimRef.current = { raf: requestAnimationFrame(step) }
    }
    engravingCameraAnimatingRef.current = true
    engravingCameraAnimRef.current = { raf: requestAnimationFrame(step) }
  }

  /** 刻印面を正面から見るカメラ姿勢と自前ズーム状態を計算する。 */
  const computeEngravingFaceTarget = (
    face: EngravingFace,
  ): { pose: CameraPose; zoom: EngravingZoomState; frustumWidth: number | null } | null => {
    const viewer = viewerRef.current
    if (!viewer || !finalShapeActiveRef.current) return null
    const sphere = finalShapeCombinedSphere()
    const fallback = terrainBoundingSphereRef.current
    const center = sphere?.center ?? fallback?.center
    if (!center) return null
    const radius = Math.max(sphere?.radius ?? fallback?.radius ?? 0, 1)
    // ENU→ECEF の回転。完成形状の描画に使った行列を優先し、無ければ範囲中心から作る。
    const centerMatrix =
      finalShapeRenderRef.current?.centerMatrix ??
      terrainSampleCacheRef.current?.centerMatrix ??
      (selectionBounds
        ? Transforms.eastNorthUpToFixedFrame(
            Cartesian3.fromDegrees(
              (selectionBounds.west + selectionBounds.east) / 2,
              (selectionBounds.south + selectionBounds.north) / 2,
              0,
            ),
          )
        : null)
    if (!centerMatrix) return null
    const { normal, up } = engravingFaceVectors(face)
    const normalEnu = modelVectorToEnu(normal)
    const upEnu = modelVectorToEnu(up)
    const normalWorld = Matrix4.multiplyByPointAsVector(
      centerMatrix,
      new Cartesian3(normalEnu.x, normalEnu.y, normalEnu.z),
      new Cartesian3(),
    )
    Cartesian3.normalize(normalWorld, normalWorld)
    const upWorld = Matrix4.multiplyByPointAsVector(
      centerMatrix,
      new Cartesian3(upEnu.x, upEnu.y, upEnu.z),
      new Cartesian3(),
    )
    Cartesian3.normalize(upWorld, upWorld)
    const camera = viewer.camera
    const orthographic = camera.frustum instanceof OrthographicFrustum
    const aspectRatio =
      (camera.frustum as OrthographicFrustum | PerspectiveFrustum).aspectRatio ?? 1
    const distance = orthographic
      ? faceViewOrthoDistance(radius)
      : faceViewDistance(
          radius,
          (camera.frustum as PerspectiveFrustum).fovy ?? Math.PI / 3,
          aspectRatio,
        )
    const direction = Cartesian3.negate(normalWorld, new Cartesian3())
    const position = Cartesian3.add(
      center,
      Cartesian3.multiplyByScalar(normalWorld, distance, new Cartesian3()),
      new Cartesian3(),
    )
    return {
      pose: {
        position,
        direction,
        up: Cartesian3.clone(upWorld),
      },
      zoom: {
        centerWorld: Cartesian3.clone(center),
        direction: Cartesian3.clone(direction),
        up: Cartesian3.clone(upWorld),
        distance,
        radius,
      },
      frustumWidth: orthographic ? faceViewOrthoWidth(radius, aspectRatio) : null,
    }
  }

  /**
   * 刻印面ビュー: 完成形状を指定面の正面から見る（約500msのカメラアニメーション）。
   * 完成形状が表示されていないときは何もしない（ベースプレビューの視点を壊さない）。
   */
  const viewEngravingFace = (face: EngravingFace): boolean => {
    const viewer = viewerRef.current
    const target = computeEngravingFaceTarget(face)
    if (!viewer || !target) return false
    engravingZoomRef.current = target.zoom
    if (target.frustumWidth !== null) {
      // 平行投影は setView 内で幅が再計算されるため、先に理想幅を入れておく。
      ;(viewer.camera.frustum as OrthographicFrustum).width = target.frustumWidth
    }
    animateEngravingCamera(target.pose, () => {
      engravingViewFaceRef.current = face
    })
    return true
  }
  viewEngravingFaceRef.current = viewEngravingFace

  /**
   * 刻印モードの自前ズーム。factor<1 で拡大、factor>1 で縮小。
   * 面ビューで決めた注視点・向き・up を固定したまま距離だけを変える
   * （Cesium既定ズームは pitch±90° で up が反転するため使わない）。
   */
  const applyEngravingZoom = (factor: number): boolean => {
    const viewer = viewerRef.current
    const state = engravingZoomRef.current
    if (!viewer || !state || !Number.isFinite(factor) || factor <= 0) return false
    cancelEngravingCameraAnimation()
    const camera = viewer.camera
    if (camera.frustum instanceof OrthographicFrustum) {
      // 平行投影は見た目の拡大率が frustum.width だけで決まる。
      const frustum = camera.frustum
      const current =
        typeof frustum.width === 'number' && frustum.width > 0 ? frustum.width : state.radius * 2.4
      frustum.width = Math.min(Math.max(current * factor, state.radius * 0.6), state.radius * 20)
      viewer.scene.requestRender()
      return true
    }
    const distance = Math.min(
      Math.max(state.distance * factor, state.radius * ENGRAVING_ZOOM_MIN_FACTOR),
      state.radius * ENGRAVING_ZOOM_MAX_FACTOR,
    )
    state.distance = distance
    applyEngravingCameraPose({
      position: Cartesian3.add(
        state.centerWorld,
        Cartesian3.multiplyByScalar(state.direction, -distance, new Cartesian3()),
        new Cartesian3(),
      ),
      direction: state.direction,
      up: state.up,
    })
    return true
  }
  applyEngravingZoomRef.current = applyEngravingZoom

  // ---- 刻印3Dオーバーレイ（完成モデル上の下書き表示とドラッグ位置決め）----

  /** モデル空間メッシュのバウンディングボックス。 */
  const meshBoundsOf = (mesh: import('@machimoki/core').RawMesh): MeshBounds | null => {
    const positions = mesh.positions
    if (positions.length === 0) return null
    let minX = Infinity
    let maxX = -Infinity
    let minY = Infinity
    let maxY = -Infinity
    let minZ = Infinity
    let maxZ = -Infinity
    for (let i = 0; i < positions.length; i += 3) {
      const x = positions[i]
      const y = positions[i + 1]
      const z = positions[i + 2]
      if (x < minX) minX = x
      if (x > maxX) maxX = x
      if (y < minY) minY = y
      if (y > maxY) maxY = y
      if (z < minZ) minZ = z
      if (z > maxZ) maxZ = z
    }
    if (![minX, maxX, minY, maxY, minZ, maxZ].every(Number.isFinite)) return null
    return { minX, maxX, minY, maxY, minZ, maxZ }
  }

  /**
   * 刻印面のワールド幾何を返す。完成メッシュ・表示変換が変わらない間は
   * bbox 走査と面フレーム計算をキャッシュする（毎フレームは再計算しない）。
   */
  const resolveEngravingOverlayGeometry = (): EngravingOverlayGeometry | null => {
    const overlay = engravingOverlayRef.current
    const render = finalShapeRenderRef.current
    if (!overlay || !render || !finalShapeActiveRef.current) return null
    const split = finalShapeSplitRef.current
    // 分割表示の底面は刻印できない（core と同じ扱い）ため重ねない。
    if (split && overlay.face === 'bottom') return null
    const mesh = split ? split.frame : finalShapeMeshRef.current
    if (!mesh) return null
    const offsetX = split ? split.offsetFrame : 0
    const offsetY = split ? split.offsetFrameY : 0
    const cache = engravingOverlayGeometryCacheRef.current
    if (
      cache &&
      cache.mesh === mesh &&
      cache.split === split &&
      cache.face === overlay.face &&
      cache.widthMm === overlay.faceWidthMm &&
      cache.heightMm === overlay.faceHeightMm &&
      cache.centerMatrix === render.centerMatrix &&
      cache.positionScale === render.positionScale
    ) {
      return cache.geometry
    }
    const bounds = meshBoundsOf(mesh)
    const frame = bounds
      ? buildOverlayFaceFrame(overlay.face, bounds, overlay.faceWidthMm, overlay.faceHeightMm)
      : null
    let geometry: EngravingOverlayGeometry | null = null
    if (frame) {
      const positionScale = render.positionScale
      // 位置: 描画と同じ ENU = ((x+ox)*s, -z*s, (y+oy)*s) → centerMatrix。
      const modelToWorld = (model: Vec3): Cartesian3 => {
        const enu = modelToEnu(model, positionScale, offsetX, offsetY)
        return Matrix4.multiplyByPoint(
          render.centerMatrix,
          new Cartesian3(enu[0], enu[1], enu[2]),
          new Cartesian3(),
        )
      }
      // 向き: 平行移動の影響を受けないよう ENU の線形部分だけを使う。
      const modelDirectionToWorld = (direction: Vec3): Cartesian3 => {
        const enu = modelToEnu(direction, positionScale)
        const world = Matrix4.multiplyByPointAsVector(
          render.centerMatrix,
          new Cartesian3(enu[0], enu[1], enu[2]),
          new Cartesian3(),
        )
        return Cartesian3.normalize(world, world)
      }
      const widthMm = overlay.faceWidthMm
      const heightMm = overlay.faceHeightMm
      geometry = {
        faceWidthMm: widthMm,
        faceHeightMm: heightMm,
        positionScale,
        sourcePoints: [
          { x: 0, y: 0 },
          { x: widthMm, y: 0 },
          { x: widthMm, y: heightMm },
          { x: 0, y: heightMm },
        ],
        originWorld: modelToWorld(faceLocalToModel(frame, 0, 0)),
        centerWorld: modelToWorld(frame.center),
        uWorld: modelDirectionToWorld(frame.u),
        vWorld: modelDirectionToWorld(frame.v),
        normalWorld: modelDirectionToWorld(frame.normal),
        cornersWorld: [
          modelToWorld(faceLocalToModel(frame, 0, heightMm)),
          modelToWorld(faceLocalToModel(frame, widthMm, heightMm)),
          modelToWorld(faceLocalToModel(frame, widthMm, 0)),
          modelToWorld(faceLocalToModel(frame, 0, 0)),
        ],
      }
    }
    engravingOverlayGeometryCacheRef.current = {
      mesh,
      split,
      face: overlay.face,
      widthMm: overlay.faceWidthMm,
      heightMm: overlay.faceHeightMm,
      centerMatrix: render.centerMatrix,
      positionScale: render.positionScale,
      geometry,
    }
    return geometry
  }

  /** キャンバス座標 → 刻印面ローカルmm（面平面との交点）。 */
  const engravingFaceLocalAtScreen = (
    geometry: EngravingOverlayGeometry,
    canvasX: number,
    canvasY: number,
  ): { uMm: number; vMm: number } | null => {
    const viewer = viewerRef.current
    if (!viewer) return null
    const ray = viewer.camera.getPickRay(new Cartesian2(canvasX, canvasY))
    if (!ray) return null
    const plane = Plane.fromPointNormal(geometry.centerWorld, geometry.normalWorld)
    const hit = IntersectionTests.rayPlane(ray, plane)
    if (!hit) return null
    const delta = Cartesian3.subtract(hit, geometry.originWorld, new Cartesian3())
    return {
      uMm: worldLengthToMm(Cartesian3.dot(delta, geometry.uWorld), geometry.positionScale),
      vMm: worldLengthToMm(Cartesian3.dot(delta, geometry.vWorld), geometry.positionScale),
    }
  }

  /**
   * 刻印オーバーレイの表示状態と射影行列を更新する（scene.postRender から毎フレーム）。
   * 面の4隅を画面座標へ投影し、SVG の transform にホモグラフィを反映する。
   */
  const updateEngravingOverlay = (): void => {
    const svg = engravingOverlaySvgRef.current
    const viewer = viewerRef.current
    if (!svg || !viewer) return
    const hide = (): void => {
      engravingOverlayHomographyRef.current = null
      if (svg.style.display !== 'none') {
        svg.style.display = 'none'
        // 次回表示時にフェードインをやり直せるようクラスを外す。
        svg.classList.remove(ENGRAVING_OVERLAY_FADE_CLASS)
      }
    }
    // 刻印モード中のみ表示する。
    if (!engravingEditActiveRef.current) {
      hide()
      return
    }
    // 断面表示中は完成形状が切断されているため重ねない。
    if (sectionOnRef.current) {
      hide()
      return
    }
    const geometry = resolveEngravingOverlayGeometry()
    if (!geometry) {
      hide()
      return
    }
    const camera = viewer.camera
    // カメラの後方にある・面が裏向きのときは表示しない。
    const cameraToCenter = Cartesian3.subtract(
      geometry.centerWorld,
      camera.positionWC,
      new Cartesian3(),
    )
    if (Cartesian3.dot(camera.directionWC, cameraToCenter) <= 0) {
      hide()
      return
    }
    const centerToCamera = Cartesian3.negate(cameraToCenter, new Cartesian3())
    if (Cartesian3.dot(geometry.normalWorld, centerToCamera) <= 0) {
      hide()
      return
    }
    const destination: ScreenPoint[] = []
    const screenScratch = new Cartesian2()
    for (const corner of geometry.cornersWorld) {
      const screen = SceneTransforms.worldToWindowCoordinates(viewer.scene, corner, screenScratch)
      // カメラ後方（透視投影）では undefined になる。
      if (!screen) {
        hide()
        return
      }
      destination.push({ x: screen.x, y: screen.y })
    }
    const homography = computeHomography(geometry.sourcePoints, destination)
    if (!homography) {
      hide()
      return
    }
    engravingOverlayHomographyRef.current = homography
    if (svg.style.display !== 'block') {
      // 表示に切り替わる瞬間だけフェードインを再生する（CSS側で reduced-motion を尊重）。
      svg.style.display = 'block'
      svg.classList.remove(ENGRAVING_OVERLAY_FADE_CLASS)
      void svg.getBoundingClientRect()
      svg.classList.add(ENGRAVING_OVERLAY_FADE_CLASS)
    }
    svg.style.transform = homographyToMatrix3d(homography)

    // 四隅ハンドルは画面座標で一定の大きさに見えるよう、その隅の局所倍率から
    // 面ローカルmmの一辺を逆算して属性を更新する（Reactの再レンダーでは消えない）。
    const current = engravingOverlayRef.current
    if (!current) return
    const { block } = current.layout
    if (block.width <= 0 || block.height <= 0) return
    for (const handle of svg.querySelectorAll<SVGRectElement>('[data-engraving-handle]')) {
      const corner = handle.dataset.engravingHandle as EngravingCorner | undefined
      if (!corner) continue
      const point = engravingCornerPoint(block, corner)
      const centerX = point.uMm
      const centerY = current.faceHeightMm - point.vMm
      const scale = homographyScalePxPerMm(homography, centerX, centerY)
      if (!(scale > 0)) continue
      const size = ENGRAVING_HANDLE_SIZE_PX / scale
      handle.setAttribute('x', String(centerX - size / 2))
      handle.setAttribute('y', String(centerY - size / 2))
      handle.setAttribute('width', String(size))
      handle.setAttribute('height', String(size))
      handle.setAttribute('rx', String(size * 0.2))
    }
  }
  engravingOverlayUpdateRef.current = updateEngravingOverlay

  // 永続キャッシュのキー（形状に影響するパラメータのみ。色は含めない）。
  const finalShapeGeometryKeyFor = (bounds: SelectionBounds): string =>
    finalShapeGeometryKey({
      bounds,
      lod,
      excludedBuildingIds,
      includeSpanningBuildings,
      terrainThickness,
      flattenBottom,
      reflectActualElevation,
      terrainGridSize,
      includeTerrain,
      scale,
      openBottom,
      shellThickness,
      hollowBuildings,
      splitAtGround,
      terrainHeightScale,
      engraving,
    })

  currentFinalShapeKeyRef.current = selectionBounds
    ? finalShapeGeometryKeyFor(selectionBounds)
    : null

  // 建物/地形取得の共有キャッシュ用パラメータ（色など表示だけの条件は含めない）。
  const finalShapeMeshParams = (bounds: SelectionBounds) => ({
    bounds,
    lod,
    excludedGmlIds: excludedBuildingIds,
    includeTerrain,
    terrainThicknessMeters: terrainThickness / (scale * 1000),
    flattenBottom,
    terrainGridSize,
    reflectActualElevation,
  })

  // 最終形状生成のオプション（表示生成と初回先読み生成で共通）。
  const finalShapeExportOptions = (): import('@machimoki/core').ExportOptions => ({
    terrainThickness,
    flattenBottom,
    reflectActualElevation,
    terrainGridSize: terrainGridSize ?? undefined,
    format: '3mf',
    lod,
    includeTerrain,
    buildingColor,
    terrainColor,
    upAxis: 'z-up',
    scale,
    includeSpanningBuildings,
    pickPoints,
    excludedGmlIds: excludedBuildingIds,
    openBottom,
    shellThickness,
    hollowBuildings,
    splitAtGround,
    engraving: engraving?.enabled ? engraving : undefined,
  })

  // 分割表示用の2パーツ（frame=土台、buildings=建物）。空パーツは分割なし扱いにする。
  const splitOf = (value: { split?: CachedSplitMesh | null } | null): CachedSplitMesh | null => {
    const split = value?.split
    if (!split) return null
    if (split.frame.positions.length === 0 || split.buildings.positions.length === 0) return null
    return split
  }
  // 表示用メッシュ。キャッシュには元の indices を残し、previewIndices だけ差し替える。
  const previewMeshOf = (
    part: CachedMeshPart,
  ): import('@machimoki/core').RawMesh => ({
    positions: part.positions,
    indices: part.previewIndices ?? part.indices,
    shellDirs: part.shellDirs,
  })
  const previewSplitOf = (
    split: CachedSplitMesh | null,
  ): {
    frame: import('@machimoki/core').RawMesh
    buildings: import('@machimoki/core').RawMesh
  } | null =>
    split
      ? { frame: previewMeshOf(split.frame), buildings: previewMeshOf(split.buildings) }
      : null
  const withPreviewIndices = (
    part: CachedMeshPart,
    preview: import('@machimoki/core').RawMesh | null | undefined,
  ): CachedMeshPart =>
    preview && preview.indices !== part.indices
      ? { ...part, previewIndices: preview.indices }
      : part
  const cacheSplitOf = (
    split: CachedSplitMesh | null,
    preview:
      | {
          frame: import('@machimoki/core').RawMesh
          buildings: import('@machimoki/core').RawMesh
        }
      | null
      | undefined,
  ): CachedSplitMesh | null => {
    if (!split) return null
    if (!preview) return split
    return {
      frame: withPreviewIndices(split.frame, preview.frame),
      buildings: withPreviewIndices(split.buildings, preview.buildings),
    }
  }
  // splitAtGround がONなのに split が無い entry はキャッシュミス扱いにする（Workerで再生成）。
  // OFFなら split は無視する。
  const resolveDisplayCache = (
    cached: CachedFinalShapeMesh | null,
  ): CachedFinalShapeMesh | null => {
    if (!cached) return null
    if (splitAtGround && !splitOf(cached)) return null
    return cached
  }

  // 表示だけに影響する見た目キー。変化しても生成パイプラインは走らせず、
  // 既存メッシュの色だけを更新する。
  const finalShapeAppearanceKey = (): string =>
    JSON.stringify({
      buildingColor,
      terrainColor,
      includeTerrain,
    })

  // 最終形状の表示色（地形あり/なしで terrainColor / buildingColor）。
  const finalShapeColor = (): string => (includeTerrain ? terrainColor : buildingColor)

  // 最終形状表示中のシーン切替（タイルセット・地形プリミティブ・グローブを隠す）。
  const applyFinalShapeView = (viewer: Viewer): void => {
    for (const ts of tilesetsRef.current) {
      ts.show = false
    }
    if (solidTerrainPrimitiveRef.current) {
      for (const p of solidTerrainPrimitiveRef.current) {
        p.show = false
      }
    }
    viewer.scene.globe.show = false
    // 下から見られるよう衝突判定を外す（地形なしのグローブ状態と同じ扱い）。
    viewer.scene.screenSpaceCameraController.enableCollisionDetection = false
    applyLayerVisibility(false)
    viewer.scene.requestRender()
  }

  // 最終形状解除時の復帰（ベースプレビューの表示に戻す）。
  const restoreFinalShapeView = (viewer: Viewer): void => {
    for (const ts of tilesetsRef.current) {
      ts.show = buildingsVisibleRef.current
    }
    if (solidTerrainPrimitiveRef.current) {
      for (const p of solidTerrainPrimitiveRef.current) {
        p.show = true
      }
    }
    viewer.scene.globe.show = !includeTerrain
    viewer.scene.screenSpaceCameraController.enableCollisionDetection = true
    applyLayerVisibility(true)
    viewer.scene.requestRender()
  }

  // 断面の切断面（ハッチ）プリミティブの破棄（remove & destroy）。
  const disposeFinalShapeSection = (): void => {
    const prims = finalShapeSectionPrimitiveRef.current
    finalShapeSectionPrimitiveRef.current = []
    finalShapeCapDeformRef.current = []
    for (const p of prims) {
      try {
        viewerRef.current?.scene.primitives.remove(p)
      } catch {
        void 0
      }
      try {
        p.destroy()
      } catch {
        void 0
      }
    }
  }

  // 本体（最終形状プリミティブ）の断面クリップを解除して全体を表示する。
  const clearFinalShapeSectionClip = (): void => {
    const body = finalShapeSectionBodyRef.current
    if (!body) return
    for (const part of body) setSectionClip(part.primitive, 0, 0)
  }

  // 断面状態のリセット（最終形状の再生成・解除時に OFF・位置0.5・keep 'min' に戻す）。
  const resetFinalShapeSection = (): void => {
    finalShapeSectionPendingRef.current = false
    // 進行中の断面生成を無効化する。
    finalShapeSectionRequestIdRef.current += 1
    // Worker 側の Manifold も破棄する（形状が変わるため）。
    clearSectionSource()
    clearFinalShapeSectionClip()
    disposeFinalShapeSection()
    setSectionOn(false)
    setSectionT(0.5)
    setSectionKeep('min')
  }

  /**
   * 本体（最終形状プリミティブ）の断面クリップを現在の位置へ更新する。
   * 全パーツが空ならクリップを解除して切断前の全体を表示し、false を返す。
   */
  const applyFinalShapeSectionClip = (t: number, keep: 'min' | 'max'): boolean => {
    const body = finalShapeSectionBodyRef.current
    if (!body || body.length === 0) return false
    const ratio = Number.isFinite(t) ? Math.min(1, Math.max(0, t)) : 0
    const dir = keep === 'max' ? 1 : -1
    const cutoffs = body.map((part) => part.minX + ratio * (part.maxX - part.minX))
    const empties = body.map(
      (part, i) =>
        !(part.maxX > part.minX) ||
        (keep === 'max' ? cutoffs[i] >= part.maxX : cutoffs[i] <= part.minX),
    )
    if (empties.every(Boolean)) {
      clearFinalShapeSectionClip()
      return false
    }
    for (let i = 0; i < body.length; i++) {
      const part = body[i]
      if (empties[i]) {
        // このパーツの残す側は空。切断平面の外側をすべて捨てて非表示にする。
        setSectionClip(part.primitive, 1, part.maxX + Math.max(part.maxX - part.minX, 1e-6))
      } else {
        setSectionClip(part.primitive, dir, cutoffs[i])
      }
    }
    return true
  }

  /**
   * 地形厚みの変化を、形状を作り直さずに表示へ反映する。
   * 底面が平坦なモデルは地形厚みを変えると底面だけが平行移動するため、底面フラグ
   * 付きの頂点をシェーダーで動かせば毎フレーム追従できる（再計算・再取得なし）。
   * 底面変形の対象が無いとき（平坦底面でない等）は何もしない（生成側で追随する）。
   */
  const applyFinalShapeBottomDeform = (thicknessMm: number = terrainThickness): void => {
    const parts = finalShapeDeformPartsRef.current
    const built = finalShapeBuiltThicknessRef.current
    const render = finalShapeRenderRef.current
    if (!parts || built === null || !render) return
    const targets = bottomDeformTargets(parts, built, thicknessMm, render.positionScale)
    const apply = (primitive: Primitive, partIndex: number): void => {
      const target = targets[partIndex]
      if (target) setBottomDeform(primitive, target.partShift, target.bottomShift)
    }
    for (const target of finalShapeBodyDeformRef.current) apply(target.primitive, target.partIndex)
    for (const target of finalShapeCapDeformRef.current) apply(target.primitive, target.partIndex)
    viewerRef.current?.scene.requestRender()
  }

  /**
   * シェル厚みの変化を、形状を作り直さずに表示へ反映する。
   * 空洞面（内壁・天井）の頂点は厚みの増減分だけ移動方向へ動くので、
   * メッシュが持つ shellDirs とシェーダーの uniform だけで毎フレーム追従できる。
   * 空洞面を持たないモデルでは何も起きない（生成側で追随する）。
   */
  const applyFinalShapeShellDeform = (shellMm: number = shellThickness): void => {
    const built = finalShapeBuiltShellRef.current
    const render = finalShapeRenderRef.current
    if (built === null || !render) return
    const shift = ((shellMm - built) / 1000) * render.positionScale
    for (const target of finalShapeBodyDeformRef.current) {
      setShellDeform(target.primitive, shift)
    }
    viewerRef.current?.scene.requestRender()
  }

  // 完成メッシュからの断面表示。本体（最終形状プリミティブ）は形状を保ったまま
  // シェーダーでクリップし、切断面（キャップ）だけを常駐 Worker で作る。
  // 分割表示中は表示中の2パーツを、それぞれの相対位置で切る。
  const updateFinalShapeSection = async (
    t: number,
    keep: 'min' | 'max',
    requestId: number,
  ): Promise<void> => {
    const viewer = viewerRef.current
    const mesh = finalShapeMeshRef.current
    const render = finalShapeRenderRef.current
    if (!viewer || !mesh || !render) return
    if (!finalShapeActiveRef.current) return
    // 表示中の断面元の版（形状が差し替わるたびに進む）。
    const sourceId = finalShapeSectionSourceIdRef.current
    const split = finalShapeSplitRef.current
    // 分割表示のときは実際に表示しているパーツを切る。オフセットは Worker 側で
    // 焼き込み、切断面を表示位置に重ねる（ギャップで切れない領域を作らない）。
    const sourceParts: SectionSourcePart[] = split
      ? [
          { mesh: split.frame, offsetX: split.offsetFrame, offsetY: split.offsetFrameY },
          {
            mesh: split.buildings,
            offsetX: split.offsetBuildings,
            offsetY: split.offsetBuildingsY,
          },
        ]
      : [{ mesh, offsetX: 0, offsetY: 0 }]
    setSectionSource(sourceId, sourceParts)
    const result = await cutSection(sourceId, t, keep)
    if (requestId !== finalShapeSectionRequestIdRef.current) return
    if (sourceId !== finalShapeSectionSourceIdRef.current) return
    if (result.status === 'stale') return
    if (result.status === 'error') {
      console.warn('[section] 断面の生成に失敗しました', result.error)
      clearFinalShapeSectionClip()
      disposeFinalShapeSection()
      viewer.scene.requestRender()
      return
    }
    // 本体のクリップと切断面を同じタイミングで反映する（先に本体だけ動かすと
    // 切断面との間に中が見える穴が開く）。
    if (!applyFinalShapeSectionClip(t, keep)) {
      // 残す側が無い端では、従来どおり切断前の全体を表示する。
      disposeFinalShapeSection()
      viewer.scene.requestRender()
      return
    }
    const { buildSectionHatchPrimitive } = await import('../lib/sectionHatch')
    if (requestId !== finalShapeSectionRequestIdRef.current) return
    if (sourceId !== finalShapeSectionSourceIdRef.current) return
    const deformParts = finalShapeDeformPartsRef.current
    const caps: Primitive[] = []
    const capTargets: Array<{ primitive: Primitive; partIndex: number }> = []
    for (let i = 0; i < result.caps.length; i++) {
      const cap = result.caps[i]
      if (!cap) continue
      const part = deformParts?.[i]
      const capPrimitive = buildSectionHatchPrimitive(cap, {
        centerMatrix: render.centerMatrix,
        positionScale: render.positionScale,
        modelColor: render.color,
        flatShading: sectionFlatShadingRef.current,
        axis: 'x',
        // 切断面の座標は表示オフセット込みなので、底面も同じ座標系で渡す。
        bottomDeform: part?.bottomY != null ? { bottomY: part.bottomY + part.offsetY } : undefined,
      })
      if (!capPrimitive) continue
      caps.push(capPrimitive)
      capTargets.push({ primitive: capPrimitive, partIndex: i })
    }
    disposeFinalShapeSection()
    for (const p of caps) {
      viewer.scene.primitives.add(p)
    }
    finalShapeSectionPrimitiveRef.current = caps
    finalShapeCapDeformRef.current = capTargets
    // 切断面は生成時の厚みで作られるため、現在の厚みへ合わせる。
    applyFinalShapeBottomDeform()
    viewer.scene.requestRender()
  }

  // 生成完了後、現在の断面位置・側で断面を表示する（断面ON時のみ）。
  const showFinalShapeSection = (): void => {
    const viewer = viewerRef.current
    if (!viewer || !sectionOnRef.current) return
    if (!finalShapeActiveRef.current || !finalShapeMeshRef.current) return
    viewer.scene.requestRender()
    const requestId = finalShapeSectionRequestIdRef.current + 1
    finalShapeSectionRequestIdRef.current = requestId
    const { t, keep } = sectionStateRef.current
    finalShapeSectionPendingRef.current = true
    beginBusy()
    void updateFinalShapeSection(t, keep, requestId).finally(() => {
      if (requestId === finalShapeSectionRequestIdRef.current) {
        finalShapeSectionPendingRef.current = false
      }
      endBusy()
    })
  }

  // 断面トグルの切替。
  // ON: 正確な最終形状を（無ければ生成して）断面表示する。
  // OFF: 最終形状を破棄してベースプレビューへ戻す。
  const toggleSection = (): void => {
    const viewer = viewerRef.current
    if (!viewer) return
    if (sectionOn) {
      // 断面だけを解除する（現在位置・側は既定に戻す）。
      resetFinalShapeSection()
      if ((openBottom || engravingOn) && finalShapeActiveRef.current) {
        // 底面開口ON・刻印モード中なら完成メッシュ（全形・中空）を表示したまま維持する。
        viewer.scene.requestRender()
        return
      }
      // どちらもOFFになるため、進行中の生成を破棄してベースプレビューへ戻す。
      finalShapeRequestIdRef.current += 1
      finalShapeInFlightKeyRef.current = null
      finalShapeGeneratingRef.current = false
      if (finalShapeAutoTimerRef.current !== null) {
        clearTimeout(finalShapeAutoTimerRef.current)
        finalShapeAutoTimerRef.current = null
      }
      finalShapeRequestedKeyRef.current = null
      deactivateFinalShape()
      return
    }
    setSectionOn(true)
    // クリック直後（再レンダー前）に断面派生が走っても判定できるよう即時反映する。
    sectionOnRef.current = true
    // 既に現在の幾何キーの最終形状が表示中なら、そのまま断面を出す。
    const geometryKey = selectionBounds ? finalShapeGeometryKeyFor(selectionBounds) : null
    if (
      finalShapeActiveRef.current &&
      finalShapeMeshRef.current &&
      geometryKey !== null &&
      geometryKey === finalShapeBuiltGeometryKeyRef.current
    ) {
      showFinalShapeSection()
      return
    }
    // 先読み済みならデバウンスを待たずに即表示する（生成は走らない）。
    if (geometryKey !== null && prefetchedFinalShapeRef.current?.key === geometryKey) {
      finalShapeRequestedKeyRef.current = geometryKey
      void generateFinalShapeRef.current?.()
      return
    }
    // 最終形状が無い/古い場合は、断面ON限定の自動生成ウォッチャーが生成する。
  }

  // 断面の再切断は Worker が最新位置だけを処理するため、デバウンスせず即時要求する。
  const onSectionPositionChange = (t: number): void => {
    setSectionT(t)
    if (!sectionOn) return
    const requestId = finalShapeSectionRequestIdRef.current + 1
    finalShapeSectionRequestIdRef.current = requestId
    void updateFinalShapeSection(t, sectionKeep, requestId)
  }

  const onSectionFlip = (): void => {
    const next = sectionKeep === 'min' ? 'max' : 'min'
    setSectionKeep(next)
    if (!sectionOn) return
    const requestId = finalShapeSectionRequestIdRef.current + 1
    finalShapeSectionRequestIdRef.current = requestId
    void updateFinalShapeSection(sectionT, next, requestId)
  }

  // 断面の陰影切替。押したら断面を再生成する。設定はリセットしない。
  const onSectionShadingToggle = (): void => {
    const next = !sectionFlatShadingRef.current
    sectionFlatShadingRef.current = next
    setSectionFlatShading(next)
    if (!sectionOn) return
    const requestId = finalShapeSectionRequestIdRef.current + 1
    finalShapeSectionRequestIdRef.current = requestId
    void updateFinalShapeSection(sectionT, sectionKeep, requestId)
  }

  const deactivateFinalShape = (): void => {
    resetFinalShapeSection()
    finalShapeActiveRef.current = false
    finalShapeMeshRef.current = null
    finalShapeRenderRef.current = null
    finalShapeBuiltGeometryKeyRef.current = null
    engravingViewFaceRef.current = null
    engravingZoomRef.current = null
    setFinalShapeOn(false)
    setFinalShapeWarnings([])
    setFinalShapeWarningsOpen(false)
    disposeFinalShapePrimitive()
    const viewer = viewerRef.current
    if (viewer) restoreFinalShapeView(viewer)
    // 表示中に後回しにした再構築があれば、ここで最新化する。
    // 地形パラメータだけの変更なら地形だけを再構築し、タイルは維持する
    // （連打時にベース全体を作り直して何も表示されない時間を作らない）。
    if (deferredTerrainParamsRef.current) {
      deferredTerrainParamsRef.current = false
      setTerrainParamsNonce((n) => n + 1)
    }
    // ベース全体の再読込が必要、または中断などでベースが空なら作り直す。
    const baseMissing =
      tilesetsRef.current.length === 0 && solidTerrainPrimitiveRef.current === null
    if (deferredBasePreviewRef.current || baseMissing) {
      deferredBasePreviewRef.current = false
      setBaseRebuildNonce((n) => n + 1)
    }
    // キャンセルされた生成が acquiring のまま残ってオーバーレイが消えない
    // ことがあるため、busy を解放して完了状態へ戻す（失敗時は error が上書きする）。
    busyTaskCountRef.current = 0
    notifyBusy()
    onPipelineStateChange?.({ phase: 'complete', progress: 100, message: '完了', error: null })
  }

  // 完成メッシュのプリミティブ化と表示反映（キャッシュヒット時と生成時の共通後処理）。
  // 色は表示専用のため、キャッシュヒット時も現在の設定で作り直す。
  // split があるときは土台（左）と建物（右）の2プリミティブに分け、
  // 2つの合成 bbox が元の中心に来るようオフセットする。
  // 要求が古くなっていたら何もせず false を返す。
  const finalizeFinalShapeMesh = async (
    mesh: import('@machimoki/core').RawMesh,
    warnings: string[],
    requestId: number,
    split?: {
      frame: import('@machimoki/core').RawMesh
      buildings: import('@machimoki/core').RawMesh
    } | null,
    // このメッシュを作ったときの地形厚み（mm）。底面のライブ変形の基準になる。
    builtThicknessMm?: number,
    // このメッシュを作ったときのシェル厚み（mm）。空洞面のライブ変形の基準になる。
    builtShellMm?: number,
  ): Promise<boolean> => {
    const viewer = viewerRef.current
    const bounds = selectionBounds
    if (!viewer || !bounds) return false
    if (requestId !== finalShapeRequestIdRef.current) return false
    // 完成メッシュはスケール適用済みのため、プレビューでは 1/scale で戻す。
    const centerMatrix =
      terrainSampleCacheRef.current?.centerMatrix ??
      Transforms.eastNorthUpToFixedFrame(
        Cartesian3.fromDegrees(
          (bounds.west + bounds.east) / 2,
          (bounds.south + bounds.north) / 2,
          0,
        ),
      )
    const finalColor = finalShapeColor()
    const baseOptions = {
      centerMatrix,
      positionScale: 1 / scale,
      color: finalColor,
      // 地形プレビューと同じCAD調シェーダーで描く。既定のPBRライティングでは
      // 白い面が白飛びし、スムーズ法線では壁面に不要なハイライトが出る。
      // 最終形状表示中は影を受ける他オブジェクトがないため影は切る。
      cadShaded: true,
      sectionClip: true,
      shadows: ShadowMode.DISABLED,
    }
    // 分割表示できるのは splitAtGround がONで両パーツが非空のときだけ。
    // それ以外は従来どおり合体メッシュ1つで描く。
    const hasPart = (m: import('@machimoki/core').RawMesh | undefined): boolean =>
      !!m && m.positions.length > 0 && m.indices.length > 0
    const useSplit = splitAtGround && !!split && hasPart(split.frame) && hasPart(split.buildings)
    const xBounds = (m: import('@machimoki/core').RawMesh): { min: number; max: number } => {
      let min = Infinity
      let max = -Infinity
      const pos = m.positions
      for (let i = 0; i < pos.length; i += 3) {
        const x = pos[i]
        if (x < min) min = x
        if (x > max) max = x
      }
      return { min, max }
    }
    const yMin = (m: import('@machimoki/core').RawMesh): number => {
      let min = Infinity
      const pos = m.positions
      for (let i = 1; i < pos.length; i += 3) {
        if (pos[i] < min) min = pos[i]
      }
      return min
    }
    // 地形厚みのライブ変形に使うパーツ情報（null なら変形しない）。
    let deformParts: BottomDeformPart[] | null = null
    disposeFinalShapePrimitive()
    if (useSplit && split) {
      // 合体メッシュの幅の SPLIT_GAP_RATIO を間隔にし、合成 bbox の中心が
      // 元の中心に一致するよう各パーツをX方向へオフセットする。
      // 印刷パーツとして並べるため、各自の底面を共通の地面に合わせる。
      const whole = xBounds(mesh)
      const frameB = xBounds(split.frame)
      const buildingsB = xBounds(split.buildings)
      const frameMinY = yMin(split.frame)
      const buildingsMinY = yMin(split.buildings)
      const groundY = Math.min(frameMinY, buildingsMinY)
      const offsetFrameY = groundY - frameMinY
      const offsetBuildingsY = groundY - buildingsMinY
      const wholeWidth = whole.max - whole.min
      const gap = Number.isFinite(wholeWidth) && wholeWidth > 0 ? wholeWidth * SPLIT_GAP_RATIO : 0
      const frameW = frameB.max - frameB.min
      const buildingsW = buildingsB.max - buildingsB.min
      const total = frameW + gap + buildingsW
      const centerX = (whole.min + whole.max) / 2
      const frameCX = (frameB.min + frameB.max) / 2
      const buildingsCX = (buildingsB.min + buildingsB.max) / 2
      const offsetFrame = centerX - total / 2 + frameW / 2 - frameCX
      const offsetBuildings = centerX + total / 2 - buildingsW / 2 - buildingsCX
      const framePrimitive = buildEngineMeshPrimitive(split.frame, {
        ...baseOptions,
        offsetX: offsetFrame,
        offsetY: offsetFrameY,
        // 土台の外形底面は地形厚みで動く。底面だけをシェーダーで動かすための目印。
        bottomDeform: { bottomY: frameMinY },
      })
      const buildingsPrimitive = buildEngineMeshPrimitive(split.buildings, {
        ...baseOptions,
        offsetX: offsetBuildings,
        offsetY: offsetBuildingsY,
      })
      if (!framePrimitive || !buildingsPrimitive) throw new Error('最終形状メッシュが空でした')
      viewer.scene.primitives.add(framePrimitive)
      viewer.scene.primitives.add(buildingsPrimitive)
      finalShapeSplitPrimitivesRef.current = [framePrimitive, buildingsPrimitive]
      finalShapeSplitRef.current = {
        frame: split.frame,
        buildings: split.buildings,
        offsetFrame,
        offsetBuildings,
        offsetFrameY,
        offsetBuildingsY,
      }
      // 断面の本体はこの2プリミティブ。クリップは描画時に切り替える。
      finalShapeSectionBodyRef.current = [
        { primitive: framePrimitive, minX: frameB.min, maxX: frameB.max },
        { primitive: buildingsPrimitive, minX: buildingsB.min, maxX: buildingsB.max },
      ]
      finalShapeBodyDeformRef.current = [
        { primitive: framePrimitive, partIndex: 0 },
        { primitive: buildingsPrimitive, partIndex: 1 },
      ]
      // 土台は外形の底面が地形厚みで動き、建物パーツは接地させるため剛体で追従する。
      deformParts = [
        { minY: frameMinY, offsetY: offsetFrameY, bottomY: frameMinY },
        { minY: buildingsMinY, offsetY: offsetBuildingsY, bottomY: null },
      ]
    } else {
      const whole = xBounds(mesh)
      const wholeMinY = yMin(mesh)
      const primitive = buildEngineMeshPrimitive(mesh, {
        ...baseOptions,
        bottomDeform: { bottomY: wholeMinY },
      })
      if (!primitive) throw new Error('最終形状メッシュが空でした')
      viewer.scene.primitives.add(primitive)
      finalShapePrimitiveRef.current = primitive
      finalShapeSectionBodyRef.current = [{ primitive, minX: whole.min, maxX: whole.max }]
      finalShapeBodyDeformRef.current = [{ primitive, partIndex: 0 }]
      deformParts = [{ minY: wholeMinY, offsetY: 0, bottomY: wholeMinY }]
    }
    // 断面はこの完成メッシュから毎回派生する（上書きしない）。
    finalShapeMeshRef.current = mesh
    // 断面の元（合体メッシュ／分割パーツ）が差し替わったことを示す。
    finalShapeSectionSourceIdRef.current += 1
    finalShapeRenderRef.current = {
      centerMatrix,
      positionScale: 1 / scale,
      color: finalColor,
      flat: true,
      cadShaded: true,
      shadows: ShadowMode.DISABLED,
    }
    // 底面が平坦なときだけ、地形厚みを高さ方向の平行移動として毎フレーム反映できる。
    finalShapeBuiltThicknessRef.current = builtThicknessMm ?? terrainThickness
    finalShapeDeformPartsRef.current =
      includeTerrain && flattenBottom && !reflectActualElevation ? deformParts : null
    finalShapeBuiltShellRef.current = builtShellMm ?? shellThickness
    finalShapeCapDeformRef.current = []
    applyFinalShapeBottomDeform()
    applyFinalShapeShellDeform()
    const wasActive = finalShapeActiveRef.current
    finalShapeActiveRef.current = true
    setFinalShapeOn(true)
    // 警告は件数が多くなりうるので、表示側で概要と詳細に分ける。
    finalShapeWarningsRef.current = warnings
    setFinalShapeWarnings(warnings)
    setFinalShapeWarningsOpen(false)
    // この表示を作ったときの見た目キーを記録し、色だけの変更を検出する。
    finalShapeAppearanceKeyRef.current = finalShapeAppearanceKey()
    applyFinalShapeView(viewer)
    // 生成のたびに視点を動かさない。非表示→表示に切り替わる最初の1回だけ、
    // まだカメラがこの範囲を捉えていない場合にモデル球へフレーミングする。
    if (!wasActive) {
      const framed = cameraFramedForRef.current
      if (!framed || !sameBounds(framed, bounds)) {
        const sphere = finalShapeCombinedSphere()
        if (sphere) {
          const radius = Math.max(sphere.radius, 1)
          viewer.camera.viewBoundingSphere(
            sphere,
            new HeadingPitchRange(
              CesiumMath.toRadians(35),
              CesiumMath.toRadians(-45),
              Math.max(radius * 2.4, 300),
            ),
          )
          viewer.camera.lookAtTransform(Matrix4.IDENTITY)
          cameraFramedForRef.current = bounds
          viewer.scene.requestRender()
        } else {
          applyPresetViewRef.current?.(35, -45)
        }
      }
    }
    onPipelineStateChange?.({
      phase: 'complete',
      progress: 100,
      message: '完了',
      error: null,
      background: true,
    })
    return true
  }

  // 色だけが変わったときの見た目更新。生成パイプラインは走らせず、
  // 既存プリミティブの per-instance 色を差し替える（断面表示中は断面の色も更新）。
  const refreshFinalShapeAppearance = async (): Promise<void> => {
    const viewer = viewerRef.current
    const render = finalShapeRenderRef.current
    if (!viewer || !render || !finalShapeActiveRef.current) return
    const hasPrimitive =
      finalShapePrimitiveRef.current !== null || finalShapeSplitPrimitivesRef.current.length > 0
    if (!hasPrimitive) return
    const color = finalShapeColor()
    let colorChanged = false
    if (color !== render.color) {
      colorChanged = true
      // ジオメトリは作り直さず、色属性だけ更新する（色替えを即時反映）。
      // 分割表示時は両プリミティブの色を更新する。
      let allUpdated = true
      forEachFinalShapePrimitive((primitive) => {
        let attributes: { color?: Uint8Array } | undefined
        try {
          attributes = primitive.getGeometryInstanceAttributes(undefined)
        } catch {
          attributes = undefined
        }
        if (attributes) {
          attributes.color = ColorGeometryInstanceAttribute.toValue(Color.fromCssColorString(color))
        } else {
          allUpdated = false
        }
      })
      if (allUpdated) {
        finalShapeRenderRef.current = { ...render, color }
        viewer.scene.requestRender()
      } else {
        // 属性が取れない場合は従来どおりプリミティブを作り直す。
        const mesh = finalShapeMeshRef.current
        if (!mesh) return
        const stored = finalShapeSplitRef.current
        const updated = await finalizeFinalShapeMesh(
          mesh,
          finalShapeWarningsRef.current,
          finalShapeRequestIdRef.current,
          stored ? { frame: stored.frame, buildings: stored.buildings } : undefined,
          finalShapeBuiltThicknessRef.current ?? terrainThickness,
          finalShapeBuiltShellRef.current ?? shellThickness,
        )
        if (!updated) return
      }
    }
    if (colorChanged && sectionOn) {
      // 色替えはデバウンスせず即時反映する。古い切断面を消し、本体のクリップと
      // 切断面を現在位置で引き直す。
      disposeFinalShapeSection()
      const sectionRequestId = finalShapeSectionRequestIdRef.current + 1
      finalShapeSectionRequestIdRef.current = sectionRequestId
      void updateFinalShapeSection(sectionT, sectionKeep, sectionRequestId)
    }
  }

  // 最終形状プレビューの生成（エクスポートと同一の完成メッシュを Worker で作る）。
  const generateFinalShape = async (): Promise<void> => {
    const viewer = viewerRef.current
    const bounds = selectionBounds
    if (!viewer || !bounds) return
    // ジオメトリに影響するパラメータのみで永続キャッシュのキーにする（色は含めない）。
    const geometryKey = finalShapeGeometryKeyFor(bounds)
    // このキーが表す地形厚み・シェル厚み。ライブ変形の基準としてメッシュと一緒に記録する。
    const builtThickness = terrainThickness
    const builtShell = shellThickness
    // 同じ幾何キーの生成が進行中なら二重起動しない（建物/地形取得の重複を防ぐ）。
    if (finalShapeInFlightKeyRef.current === geometryKey) return
    finalShapeInFlightKeyRef.current = geometryKey
    const requestId = finalShapeRequestIdRef.current + 1
    finalShapeRequestIdRef.current = requestId
    // 生成完了まではベース再構築を後回しにする。
    finalShapeGeneratingRef.current = true
    // 既に完成形状を表示しているなら、作り直しの間もそれを出したまま背景で進める。
    // 初回（未表示）だけオーバーレイを出し、厚みの連続変更では画面を塞がない。
    const displayWasActive = finalShapeActiveRef.current
    if (!displayWasActive) beginBusy()
    // 生成中は前の断面を表示し続ける（完了後に新しい断面へ差し替える）。
    try {
      // ネットワーク取得の前にキャッシュを照会する。ヒットしたらWorkerを起動しない。
      // 先読み済みのエントリがあれば IndexedDB を読み直さない。
      let cached: CachedFinalShapeMesh | null = null
      const prefetched = prefetchedFinalShapeRef.current
      if (prefetched?.key === geometryKey) cached = prefetched.mesh
      const probe = finalShapeCacheProbeRef.current
      if (!cached && probe?.key === geometryKey) cached = probe.mesh
      if (!cached) {
        try {
          cached = await loadFinalShapeCache(geometryKey)
        } catch {
          cached = null
        }
      }
      if (requestId !== finalShapeRequestIdRef.current) return
      const displayCached = resolveDisplayCache(cached)
      if (displayCached) {
        // 色だけ変えた場合もキャッシュヒットで即時反映される。
        finalShapeBuiltGeometryKeyRef.current = geometryKey
        const finalized = await finalizeFinalShapeMesh(
          previewMeshOf(displayCached),
          displayCached.warnings,
          requestId,
          previewSplitOf(splitOf(displayCached)),
          builtThickness,
          builtShell,
        )
        if (finalized) showFinalShapeSection()
        return
      }
      onPipelineStateChange?.({
        phase: 'acquiring',
        progress: 5,
        message: '最終形状: 建物データ取得中…',
        error: null,
        // 表示中の形状があるときは、作り直しの間もオーバーレイを出さない。
        background: displayWasActive,
      })
      // 建物/地形は共有キャッシュから取得する（エクスポート経路と二重取得しない）。
      const meshParams = finalShapeMeshParams(bounds)
      const buildingMeshes = await loadBuildingMeshes(meshParams)
      if (requestId !== finalShapeRequestIdRef.current) return
      let terrainSample: import('@machimoki/core').TerrainSample | null = null
      if (includeTerrain) {
        onPipelineStateChange?.({
          phase: 'acquiring',
          progress: 30,
          message: '最終形状: 地形データ取得中…',
          error: null,
          background: displayWasActive,
        })
        terrainSample = await loadTerrainSample(meshParams)
        if (requestId !== finalShapeRequestIdRef.current) return
      }
      onPipelineStateChange?.({
        phase: 'acquiring',
        progress: 55,
        message: '最終形状: 完成メッシュを生成中…',
        error: null,
        background: displayWasActive,
      })
      const options = finalShapeExportOptions()
      const built = await buildFinalShapeInWorker(
        requestId,
        {
          buildingKey: buildingMeshesKey(meshParams),
          // 地形なし→ありの切替でもサンプルを送り直せるよう、有無をキーに含める。
          terrainKey: includeTerrain ? terrainSampleKey(meshParams) : 'no-terrain',
          buildingMeshes,
          terrainSample,
        },
        bounds,
        options,
        (progress, message) => {
          if (requestId !== finalShapeRequestIdRef.current) return
          onPipelineStateChange?.({
            phase: 'acquiring',
            progress,
            message,
            error: null,
            background: displayWasActive,
          })
        },
        terrainHeightScaleRef.current,
      )
      const { mesh, previewMesh, warnings, terrainMesh } = built
      const builtSplit = splitOf(built)
      const previewSplit = built.previewSplit ?? previewSplitOf(builtSplit)
      const cacheSplit = cacheSplitOf(builtSplit, previewSplit)
      if (requestId !== finalShapeRequestIdRef.current) return
      finalShapeBuiltGeometryKeyRef.current = geometryKey
      // 成功時は永続キャッシュへ保存する（fire-and-forget）。
      // 保存するのはエクスポート用の元メッシュで、表示用の間引きは previewIndices だけ。
      void saveFinalShapeCache({
        key: geometryKey,
        positions: mesh.positions,
        indices: mesh.indices,
        previewIndices: previewMesh.indices === mesh.indices ? undefined : previewMesh.indices,
        shellDirs: mesh.shellDirs,
        warnings,
        terrainMesh,
        // 合体と split を両方保存する（エクスポートは合体メッシュを使う）。
        split: cacheSplit,
      })
      await finalizeFinalShapeMesh(
        previewMesh,
        warnings,
        requestId,
        previewSplit,
        options.terrainThickness,
        options.shellThickness,
      )
      if (finalShapeActiveRef.current) showFinalShapeSection()
    } catch (err) {
      if (requestId !== finalShapeRequestIdRef.current) return
      const message = err instanceof Error ? err.message : '最終形状の生成に失敗しました'
      // 失敗時はベースプレビューへ戻し、断面もOFFにする（再トグルで再試行可能）。
      setSectionOn(false)
      finalShapeRequestedKeyRef.current = null
      deactivateFinalShape()
      onPipelineStateChange?.({
        phase: 'error',
        progress: 0,
        message: '',
        error: message,
        background: true,
      })
    } finally {
      if (!displayWasActive) endBusy()
      // 古い生成の後始末で新しい生成の状態を壊さない（requestId で判定）。
      if (requestId === finalShapeRequestIdRef.current) {
        finalShapeGeneratingRef.current = false
        // このキーの生成が終わったので、同じキーの再要求を許可する。
        if (finalShapeInFlightKeyRef.current === geometryKey) {
          finalShapeInFlightKeyRef.current = null
        }
        // 生成中に届いた最新の幾何キーがあれば、そのキーで再生成する
        // （中間値は捨て、最後の値だけ生成する）。最終形状を表示しない設定なら生成しない。
        const requestedKey = finalShapeRequestedKeyRef.current
        if (
          (finalShapeActiveRef.current || sectionOnRef.current || engravingOnRef.current) &&
          requestedKey !== null &&
          requestedKey !== geometryKey
        ) {
          if (finalShapeAutoTimerRef.current !== null) {
            clearTimeout(finalShapeAutoTimerRef.current)
          }
          finalShapeAutoTimerRef.current = setTimeout(() => {
            finalShapeAutoTimerRef.current = null
            if (!finalShapeGeneratingRef.current) {
              void generateFinalShapeRef.current?.()
            }
          }, 100)
        }
      }
    }
  }

  // ベースプレビュー準備完了後に一度だけ実行するサイレント先読み生成。
  // 表示・進捗・ローディングは一切変えず、永続キャッシュと常駐Workerの
  // 入力データ（建物メッシュ・地形サンプル）を温めるためのもの。
  // 失敗しても無視し、断面ON時の通常生成で再試行する。
  const prefetchFinalShape = async (
    bounds: SelectionBounds,
    geometryKey: string,
  ): Promise<void> => {
    if (prefetchInFlightRef.current) return
    prefetchInFlightRef.current = true
    // 表示生成（正のrequestId）と衝突しないよう負のIDを使う。
    const requestId = prefetchRequestIdRef.current--
    try {
      // 既に永続キャッシュがあるならメッシュを保持するだけでよい。
      const cached = await loadFinalShapeCache(geometryKey).catch(() => null)
      if (cached && resolveDisplayCache(cached)) {
        prefetchedFinalShapeRef.current = { key: geometryKey, mesh: cached }
        return
      }
      const meshParams = finalShapeMeshParams(bounds)
      const buildingMeshes = await loadBuildingMeshes(meshParams)
      let terrainSample: import('@machimoki/core').TerrainSample | null = null
      if (includeTerrain) terrainSample = await loadTerrainSample(meshParams)
      const built = await buildFinalShapeInWorker(
        requestId,
        {
          buildingKey: buildingMeshesKey(meshParams),
          terrainKey: includeTerrain ? terrainSampleKey(meshParams) : 'no-terrain',
          buildingMeshes,
          terrainSample,
        },
        bounds,
        finalShapeExportOptions(),
        undefined,
        terrainHeightScaleRef.current,
      )
      const { mesh, previewMesh, warnings, terrainMesh } = built
      const builtSplit = splitOf(built)
      const previewSplit = built.previewSplit ?? previewSplitOf(builtSplit)
      const cacheSplit = cacheSplitOf(builtSplit, previewSplit)
      // 生成中にパラメータが変わっていたら、古いキーでキャッシュを上書きしない。
      if (currentFinalShapeKeyRef.current !== geometryKey) return
      prefetchedFinalShapeRef.current = {
        key: geometryKey,
        mesh: {
          positions: mesh.positions,
          indices: mesh.indices,
          previewIndices: previewMesh.indices === mesh.indices ? undefined : previewMesh.indices,
          warnings,
          terrainMesh,
          split: cacheSplit,
        },
      }
      void saveFinalShapeCache({
        key: geometryKey,
        positions: mesh.positions,
        indices: mesh.indices,
        previewIndices: previewMesh.indices === mesh.indices ? undefined : previewMesh.indices,
        shellDirs: mesh.shellDirs,
        warnings,
        terrainMesh,
        split: cacheSplit,
      })
    } catch {
      // 先読み失敗は無視する（断面ONで再試行）。
    } finally {
      prefetchInFlightRef.current = false
    }
  }

  // 最新クロージャを保持する（タイマー再スケジュール用）。
  generateFinalShapeRef.current = generateFinalShape

  // 永続キャッシュの先読み（断面ON時のみ）。正確な形状を生成する前に
  // IndexedDB を照会し、ヒット時はWorkerを起動せず即プリミティブ化する。
  useEffect(() => {
    if (!selectionBounds || !sectionOn) {
      finalShapeCacheProbeRef.current = null
      finalShapeCacheProbeIdRef.current += 1
      return
    }
    const geometryKey = finalShapeGeometryKeyFor(selectionBounds)
    if (finalShapeCacheProbeRef.current?.key === geometryKey) return
    // キーが変わったら古い照会結果は破棄する。
    const probeId = finalShapeCacheProbeIdRef.current + 1
    finalShapeCacheProbeIdRef.current = probeId
    finalShapeCacheProbeRef.current = { key: geometryKey, hit: false, mesh: null }
    void loadFinalShapeCache(geometryKey).then((cached) => {
      if (probeId !== finalShapeCacheProbeIdRef.current) return
      // splitAtGround がONなのに split が無ければミス扱い（自動生成がWorkerで作り直す）。
      const display = resolveDisplayCache(cached)
      finalShapeCacheProbeRef.current = {
        key: geometryKey,
        hit: display !== null,
        mesh: display,
      }
      // ヒット時は再レンダーして自動生成ウォッチャーを再評価させる。
      if (display) bumpFinalShapeCacheProbeVersion((v) => v + 1)
    })
  })

  // 正確な最終形状の自動生成は「断面ON・底面開口ON・刻印モードONのとき」。
  // 通常のプレビューはベース（タイル＋ソリッド地形）を表示し、外形は編集用の
  // 高速表示のままにする。断面ON中は幾何キーが変わるたびに再生成し、
  // 生成中は前の断面を表示し続ける（古い結果は requestId ガードで破棄）。
  useEffect(() => {
    const viewer = viewerRef.current
    if (!viewer || !selectionBounds) return
    // 断面ON・底面開口ON・刻印モードONのときだけ最終形状を生成・表示する
    // （どれもOFFなら高速なベースプレビュー）。
    if (!sectionOn && !openBottom && !engravingOn) return
    // ベースプレビューの準備完了（地形ブーストの確定を含む）後に生成する。
    // 先に生成すると gridSize が後から変わり、地形メッシュを取り直す原因になる。
    if (!baseReadyRef.current) return
    // 幾何キーでのみ再生成を判定する。色だけの変更は
    // 下の見た目更新 effect が処理し、生成パイプラインを走らせない。
    const key = finalShapeGeometryKeyFor(selectionBounds)
    if (key === finalShapeRequestedKeyRef.current) return
    finalShapeRequestedKeyRef.current = key
    if (finalShapeAutoTimerRef.current !== null) {
      clearTimeout(finalShapeAutoTimerRef.current)
    }
    finalShapeAutoTimerRef.current = setTimeout(() => {
      finalShapeAutoTimerRef.current = null
      // 生成中なら開始しない（完了後に最新キーで再スケジュールされる）。
      if (finalShapeGeneratingRef.current) return
      void generateFinalShapeRef.current?.()
      // 連続変更は最後の値だけ生成する（中間値はタイマー破棄でスキップ）。
    }, 175)
  })

  // 地形厚みは、底面が平坦なモデルなら底面の平行移動だけで表せる。完成メッシュを
  // 作り直さずに底面を毎フレーム動かし、生成（デバウンス後1回）の完了を待たず追従する。
  useEffect(() => {
    applyFinalShapeBottomDeform(terrainThickness)
  }, [terrainThickness])

  // シェル厚みは空洞面（内壁・天井）だけを厚みの増減分だけ動かせば表せる。
  // 完成メッシュの再生成（数秒）を待たずに追従させる。
  useEffect(() => {
    applyFinalShapeShellDeform(shellThickness)
  }, [shellThickness])

  // 見た目（色）だけが変わった場合は生成せず、既存メッシュから
  // プリミティブを作り直す。見た目キーの変化時のみ実行する。
  useEffect(() => {
    if (!finalShapeActiveRef.current || !finalShapeMeshRef.current) return
    // 表示中のメッシュが現在の幾何キーと一致するときだけ見た目を更新する
    // （生成中に古いメッシュで上書きしないためのガード）。
    const geometryKey = selectionBounds ? finalShapeGeometryKeyFor(selectionBounds) : null
    if (geometryKey === null || geometryKey !== finalShapeBuiltGeometryKeyRef.current) return
    const key = finalShapeAppearanceKey()
    if (key === finalShapeAppearanceKeyRef.current) return
    finalShapeAppearanceKeyRef.current = key
    void refreshFinalShapeAppearance()
  })

  // 断面ON直後に断面プリミティブが無い場合の保険。生成完了通知の取りこぼしや
  // 先読みキャッシュからの即時表示でも、必ず断面を派生させる。
  useEffect(() => {
    if (!sectionOn) return
    if (finalShapeSectionPendingRef.current) return
    if (!finalShapeActiveRef.current || !finalShapeMeshRef.current) return
    if (finalShapeSectionPrimitiveRef.current.length > 0) return
    showFinalShapeSection()
  }, [sectionOn])

  // 刻印モード開始時のカメラ視点を保存し、終了時にアニメーションで戻す。
  // （面ビューのアニメーションより先に宣言して、開始時の視点を確実に保存する）
  useEffect(() => {
    const viewer = viewerRef.current
    if (!viewer) return
    if (engravingMode) {
      cancelEngravingCameraAnimation()
      engravingSavedPoseRef.current = captureCameraPose()
      return
    }
    const saved = engravingSavedPoseRef.current
    engravingSavedPoseRef.current = null
    // モード中の面ビュー・ズーム状態は破棄する。
    engravingZoomRef.current = null
    if (!saved) return
    animateEngravingCamera(saved)
  }, [engravingMode])

  // 刻印面ビュー: 刻印モードで面が変わったとき、完成形状の面を正面から見る。
  // 生成のたびに視点を動かさないよう、nonce / face の変化と完成形状の
  // 非表示→表示の切替（false→true）、モード開始だけに反応する。
  const engravingViewFace = engravingView?.face ?? null
  const engravingViewNonce = engravingView?.nonce ?? null
  useEffect(() => {
    // モード終了時に面ビューへ戻してしまわないよう、面ビューはモード中のみ適用する。
    if (!engravingMode) return
    if (!finalShapeOn || engravingViewFace === null) return
    viewEngravingFaceRef.current?.(engravingViewFace)
  }, [finalShapeOn, engravingViewFace, engravingViewNonce, engravingMode])

  // 底面開口OFF・断面OFF・刻印モードOFFに戻ったら、完成メッシュを破棄して
  // 高速なベースプレビュー（タイル＋ソリッド地形）へ復帰する。
  useEffect(() => {
    if (openBottom || sectionOn || engravingOn) return
    if (!finalShapeActiveRef.current && !finalShapeGeneratingRef.current) return
    // 進行中の生成結果を破棄する。
    finalShapeRequestIdRef.current += 1
    finalShapeInFlightKeyRef.current = null
    finalShapeGeneratingRef.current = false
    if (finalShapeAutoTimerRef.current !== null) {
      clearTimeout(finalShapeAutoTimerRef.current)
      finalShapeAutoTimerRef.current = null
    }
    finalShapeRequestedKeyRef.current = null
    deactivateFinalShape()
  }, [openBottom, sectionOn, engravingOn])

  // 初回のサイレント先読み。ベースプレビュー準備完了後に一度だけ実行し、
  // 永続キャッシュ・常駐Workerの入力データを温める（表示は変えない）。
  // パラメータ変更では再実行せず、選択範囲が変わったときだけ行う。
  useEffect(() => {
    if (!selectionBounds) return
    const geometryKey = currentFinalShapeKeyRef.current
    if (geometryKey === null) return
    // 古い先読み結果は破棄する。
    if (prefetchedFinalShapeRef.current && prefetchedFinalShapeRef.current.key !== geometryKey) {
      prefetchedFinalShapeRef.current = null
    }
    if (sectionOn || openBottom || engravingOn || !baseReadyRef.current) return
    if (finalShapeActiveRef.current) return
    const boundsKey = JSON.stringify(selectionBounds)
    if (prefetchBoundsRef.current === boundsKey) return
    if (finalShapeBuiltGeometryKeyRef.current === geometryKey) return
    if (prefetchedFinalShapeRef.current?.key === geometryKey) return
    prefetchBoundsRef.current = boundsKey
    void prefetchFinalShape(selectionBounds, geometryKey)
  })

  // アンマウント時は最終形状・断面プリミティブを破棄する。
  useEffect(() => {
    return () => {
      if (finalShapeAutoTimerRef.current !== null) {
        clearTimeout(finalShapeAutoTimerRef.current)
        finalShapeAutoTimerRef.current = null
      }
      disposeFinalShapeSection()
      disposeFinalShapePrimitive()
      finalShapeActiveRef.current = false
      // 進行中の刻印カメラアニメーションを停止する。
      cancelEngravingCameraAnimation()
      // 保留中の生成結果を無効化してから Worker を終了する
      // （アンマウント後に catch 側の state 更新が走らないようにする）。
      finalShapeRequestIdRef.current += 1
      terminateFinalShapeWorker()
      terminateSectionWorker()
    }
  }, [])

  useEffect(() => {
    const srgb = colorToSrgbCartesian3(baseBuildingColor())
    for (const ts of tilesetsRef.current) {
      if (ts.customShader) {
        ts.customShader.setUniform('u_buildingColor', srgb)
      }
    }
    viewerRef.current?.scene.requestRender()
  }, [buildingColor])

  // 自動/手動の品質ティア変更と影の濃さを、生成済みViewerへ反映する。
  useEffect(() => {
    const viewer = viewerRef.current
    if (!viewer) return
    // 軽量画質では影の仕組み自体を無効にする（選択も押せない）。
    const shadow = shadowMapSettings(quality, shadowLevel)
    viewer.resolutionScale = quality.resolutionScale
    viewer.scene.msaaSamples = quality.msaaSamples
    viewer.shadows = shadow.enabled
    const shadowMap = viewer.scene.shadowMap
    shadowMap.enabled = shadow.enabled
    shadowMap.size = quality.shadowMapSize
    shadowMap.maximumDistance = quality.shadowMaximumDistance
    shadowMap.darkness = shadow.darkness
    viewer.scene.requestRender()
  }, [quality, shadowLevel])

  // 刻印オーバーレイの内容（面・レイアウト）が変わったら即描画して射影を更新する。
  useEffect(() => {
    viewerRef.current?.scene.requestRender()
  }, [engravingOverlay])

  // 刻印モード中はカメラの回転・チルト・平行移動を無効化する
  // （ドラッグがカメラ操作に奪われないようにする）。ズームは別effectで自前処理する。
  useEffect(() => {
    const viewer = viewerRef.current
    if (!viewer || !engravingEditActive) return
    const controller = viewer.scene.screenSpaceCameraController
    const saved = {
      rotate: controller.enableRotate,
      tilt: controller.enableTilt,
      translate: controller.enableTranslate,
    }
    controller.enableRotate = false
    controller.enableTilt = false
    controller.enableTranslate = false
    viewer.scene.requestRender()
    return () => {
      controller.enableRotate = saved.rotate
      controller.enableTilt = saved.tilt
      controller.enableTranslate = saved.translate
      viewer.scene.requestRender()
    }
  }, [engravingEditActive])

  // 刻印モード中は Cesium 既定のズームを使わず、面ビューの注視点・向き・up を
  // 固定したまま距離だけを変える自前ズームにする。既定ズームは pitch±90° の
  // 特異点で up を再計算するため、底面ビューで画面が上下反転する。
  useEffect(() => {
    const viewer = viewerRef.current
    if (!viewer || !engravingEditActive) return
    const canvas = viewer.scene.canvas
    const controller = viewer.scene.screenSpaceCameraController
    const savedEnableZoom = controller.enableZoom
    controller.enableZoom = false
    const onWheel = (event: WheelEvent): void => {
      if (!engravingEditActiveRef.current || engravingZoomRef.current === null) return
      // 平行投影は既存の orthographic zoom ハンドラ（frustum.width）に任せる。
      if (viewer.camera.frustum instanceof OrthographicFrustum) return
      event.preventDefault()
      // Firefox等の line 単位ホイールをピクセル相当へ揃える。
      const delta = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? event.deltaY * 40 : event.deltaY
      applyEngravingZoomRef.current?.(Math.exp(delta * ENGRAVING_ZOOM_PER_PIXEL))
    }
    canvas.addEventListener('wheel', onWheel, { capture: true, passive: false })
    viewer.scene.requestRender()
    return () => {
      canvas.removeEventListener('wheel', onWheel, { capture: true })
      controller.enableZoom = savedEnableZoom
      viewer.scene.requestRender()
    }
  }, [engravingEditActive])

  // 刻印モード中のドラッグ位置決め。canvas の capture 段階で拾い、
  // 面平面との交点を面ローカルmmへ変換して centerX/centerY を通知する。
  // 最新の状態はすべて ref から読むため、モードの開始/終了時だけ登録し直す。
  useEffect(() => {
    const viewer = viewerRef.current
    if (!viewer || !engravingEditActive) return
    const canvas = viewer.scene.canvas
    const canvasPoint = (event: PointerEvent): { x: number; y: number } => {
      const rect = canvas.getBoundingClientRect()
      return { x: event.clientX - rect.left, y: event.clientY - rect.top }
    }
    const isFrontFacing = (geometry: EngravingOverlayGeometry): boolean => {
      const centerToCamera = Cartesian3.subtract(
        viewer.camera.positionWC,
        geometry.centerWorld,
        new Cartesian3(),
      )
      return Cartesian3.dot(geometry.normalWorld, centerToCamera) > 0
    }
    type EngravingHit = {
      uMm: number
      vMm: number
      x: number
      y: number
      overlay: EngravingOverlayData
    }
    const hitAt = (event: PointerEvent): EngravingHit | null => {
      const overlay = engravingOverlayRef.current
      if (!overlay || !engravingEditActiveRef.current || sectionOnRef.current) return null
      const geometry = resolveEngravingOverlayGeometry()
      if (!geometry || !isFrontFacing(geometry)) return null
      const point = canvasPoint(event)
      const local = engravingFaceLocalAtScreen(geometry, point.x, point.y)
      if (!local) return null
      return { ...local, x: point.x, y: point.y, overlay }
    }
    // 隅ハンドルは画面座標で判定する（面ローカルmmだとズームで当たり判定が縮む）。
    const cornerAt = (hit: EngravingHit, event: PointerEvent): EngravingCorner | null => {
      const homography = engravingOverlayHomographyRef.current
      if (!homography) return null
      return hitEngravingCornerAtScreen(
        homography,
        hit.overlay.layout.block,
        hit.overlay.faceHeightMm,
        hit.x,
        hit.y,
        event.pointerType === 'touch'
          ? ENGRAVING_TOUCH_HANDLE_HIT_RADIUS_PX
          : ENGRAVING_HANDLE_HIT_RADIUS_PX,
      )
    }
    const resizeCursorAt = (hit: EngravingHit, corner: EngravingCorner): string | null => {
      const homography = engravingOverlayHomographyRef.current
      if (!homography) return null
      return engravingResizeCursor(
        homography,
        hit.overlay.layout.block,
        hit.overlay.faceHeightMm,
        corner,
      )
    }
    const onPointerDown = (event: PointerEvent): void => {
      if (event.button !== 0 || !event.isPrimary) return
      // 2本目のポインタで進行中のドラッグ状態を上書きしない。
      if (engravingOverlayDragRef.current || engravingOverlayResizeRef.current) return
      const hit = hitAt(event)
      if (!hit) return
      // 隅ハンドルの上なら拡大縮小、面の内側なら位置移動として掴む。
      const corner = cornerAt(hit, event)
      const options = engravingDraftRef.current
      let cursor = 'grabbing'
      if (corner && options && options.lines.length > 0) {
        const block = hit.overlay.layout.block
        const fixedCorner = oppositeEngravingCorner(corner)
        engravingOverlayResizeRef.current = {
          pointerId: event.pointerId,
          fixedCorner,
          anchor: engravingCornerPoint(block, fixedCorner),
          handle: engravingCornerPoint(block, corner),
          lines: options.lines,
        }
        cursor = resizeCursorAt(hit, corner) ?? 'nwse-resize'
      } else {
        if (!pointInFace(hit.uMm, hit.vMm, hit.overlay.faceWidthMm, hit.overlay.faceHeightMm)) {
          return
        }
        // 掴んだ点とブロック中心のずれを保ったまま、ポインタの移動量だけ動かす。
        const { block } = hit.overlay.layout
        engravingOverlayDragRef.current = {
          pointerId: event.pointerId,
          startUMm: hit.uMm,
          startVMm: hit.vMm,
          centerUMm: block.x + block.width / 2,
          centerVMm: block.y + block.height / 2,
        }
      }
      try {
        canvas.setPointerCapture(event.pointerId)
      } catch {}
      event.preventDefault()
      event.stopPropagation()
      canvas.style.cursor = cursor
    }
    const onPointerMove = (event: PointerEvent): void => {
      const resize = engravingOverlayResizeRef.current
      if (resize) {
        if (resize.pointerId !== event.pointerId) return
        const hit = hitAt(event)
        if (!hit) return
        const scale = engravingCornerScale(resize.anchor, resize.handle, hit)
        const lines = scaleEngravingLines(resize.lines, scale)
        if (lines !== resize.lines) {
          onEngravingResizeRef.current?.(lines, resize.fixedCorner, resize.anchor)
        }
        viewer.scene.requestRender()
        event.preventDefault()
        return
      }
      const drag = engravingOverlayDragRef.current
      if (!drag) {
        // 非ドラッグ時は隅なら対角カーソル、面の上なら grab にする。
        const hit = hitAt(event)
        if (!hit) {
          canvas.style.cursor = 'default'
          return
        }
        const corner = cornerAt(hit, event)
        canvas.style.cursor = corner
          ? (resizeCursorAt(hit, corner) ?? 'pointer')
          : pointInFace(hit.uMm, hit.vMm, hit.overlay.faceWidthMm, hit.overlay.faceHeightMm)
            ? 'grab'
            : 'default'
        return
      }
      if (drag.pointerId !== event.pointerId) return
      const hit = hitAt(event)
      if (!hit) return
      const center = faceLocalToCenter(
        hit.overlay.layout,
        drag.centerUMm + (hit.uMm - drag.startUMm),
        drag.centerVMm + (hit.vMm - drag.startVMm),
      )
      engravingPositionRef.current = center
      onEngravingPositionChangeRef.current?.(center.centerX, center.centerY)
      viewer.scene.requestRender()
      event.preventDefault()
    }
    const endDrag = (pointerId: number): boolean => {
      const drag = engravingOverlayDragRef.current
      const resize = engravingOverlayResizeRef.current
      if (drag?.pointerId !== pointerId && resize?.pointerId !== pointerId) return false
      engravingOverlayDragRef.current = null
      engravingOverlayResizeRef.current = null
      return true
    }
    const finishDrag = (event: PointerEvent): void => {
      if (!endDrag(event.pointerId)) return
      try {
        canvas.releasePointerCapture(event.pointerId)
      } catch {}
      canvas.style.cursor = 'default'
      event.preventDefault()
    }
    // capture を失ったら状態だけ解除する（release は pointerup 側で行う）。
    const onLostPointerCapture = (event: PointerEvent): void => {
      if (endDrag(event.pointerId)) canvas.style.cursor = 'default'
    }
    canvas.addEventListener('pointerdown', onPointerDown, { capture: true })
    canvas.addEventListener('pointermove', onPointerMove, { capture: true })
    canvas.addEventListener('pointerup', finishDrag, { capture: true })
    canvas.addEventListener('pointercancel', finishDrag, { capture: true })
    canvas.addEventListener('lostpointercapture', onLostPointerCapture, { capture: true })
    return () => {
      canvas.removeEventListener('pointerdown', onPointerDown, { capture: true })
      canvas.removeEventListener('pointermove', onPointerMove, { capture: true })
      canvas.removeEventListener('pointerup', finishDrag, { capture: true })
      canvas.removeEventListener('pointercancel', finishDrag, { capture: true })
      canvas.removeEventListener('lostpointercapture', onLostPointerCapture, { capture: true })
      engravingOverlayDragRef.current = null
      engravingOverlayResizeRef.current = null
      canvas.style.cursor = 'default'
    }
  }, [engravingEditActive])

  useEffect(() => {
    const viewer = viewerRef.current
    if (!viewer) return

    if (!selectionBounds) {
      handlerRef.current?.destroy()
      handlerRef.current = null
      hoveredFeatureRef.current = null
      clearHoveredBuilding()
      viewer.scene.canvas.style.cursor = 'default'
      return
    }

    const canvas = viewer.scene.canvas
    const handler = new ScreenSpaceEventHandler(canvas)

    let hoverRafScheduled = false
    handler.setInputAction((movement: { endPosition: Cartesian2 }) => {
      if (handler.isDestroyed()) return
      if (hoverRafScheduled) return
      hoverRafScheduled = true
      const pos = movement.endPosition
      requestAnimationFrame(() => {
        hoverRafScheduled = false
        if (handler.isDestroyed()) return
        // 橋梁・道路のフィーチャは建物として扱わない（除外・ハイライトの対象外）。
        const picked = asTileFeature(viewer.scene.pick(pos))
        const feature = picked && tilesetsRef.current.includes(picked.tileset) ? picked : null
        const next = feature && feature.show ? feature : null
        // 一覧パネルの外部ハイライトとDEVカードは、ハイライト色とは独立に追従させる。
        const nextId = next ? getBuildingId(next) : null
        if (nextId !== hoveredBuildingIdRef.current) {
          hoveredBuildingIdRef.current = nextId
          setHoveredBuildingId(nextId)
        }
        devCardCursorRef.current = { x: pos.x, y: pos.y }
        if (isDevModeRef.current && nextId) placeDevCard()
        if (next === hoveredFeatureRef.current) return
        setHoveredFeature(next)
        // 刻印モード中はカーソルを grab/default で管理する（上書きしない）。
        if (!engravingEditActiveRef.current) {
          canvas.style.cursor = next ? 'pointer' : 'default'
        }
      })
    }, ScreenSpaceEventType.MOUSE_MOVE)

    handler.setInputAction((click: { position: Cartesian2 }) => {
      if (handler.isDestroyed()) return
      const feature = asTileFeature(viewer.scene.pick(click.position))
      if (!feature) return
      // 橋梁・道路のクリックは建物の除外に使わない。
      if (!tilesetsRef.current.includes(feature.tileset)) return
      const id = getBuildingId(feature)
      if (!id || excludedIdsRef.current.has(id)) return
      canvas.style.cursor = 'default'
      excludeBuildingById(id)
    }, ScreenSpaceEventType.LEFT_CLICK)

    // 3Dビューからポインタが外れたら、一覧の強調とDEVカードを残さない。
    const onPointerLeave = (): void => {
      if (handler.isDestroyed()) return
      hoveredFeatureRef.current = null
      setHoveredFeature(null)
      clearHoveredBuilding()
      if (!engravingEditActiveRef.current) canvas.style.cursor = 'default'
    }
    canvas.addEventListener('pointerleave', onPointerLeave)

    handlerRef.current = handler

    return () => {
      canvas.removeEventListener('pointerleave', onPointerLeave)
      handler.destroy()
      handlerRef.current = null
      hoveredFeatureRef.current = null
      clearHoveredBuilding()
      canvas.style.cursor = 'default'
    }
  }, [selectionBounds])

  // タッチ用の取り消し。キーボード（Ctrl+Z）と同じ処理を共有する。
  const undoLastExclusion = (): void => {
    const last = undoStackRef.current.pop()
    if (!last) return
    excludedIdsRef.current.delete(last)
    restoreFiltersAndColors()
    commitExclusions()
  }

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return
      if (e.key.toLowerCase() !== 'z' || e.shiftKey) return
      e.preventDefault()
      const last = undoStackRef.current.pop()
      if (!last) return
      excludedIdsRef.current.delete(last)
      restoreFiltersAndColors()
      commitExclusions()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  useEffect(() => {
    const next = new Set(excludedBuildingIds ?? [])
    const current = excludedIdsRef.current
    const same = next.size === current.size && Array.from(next).every((id) => current.has(id))
    if (same) return
    excludedIdsRef.current = next
    undoStackRef.current = []
    restoreFiltersAndColors()
    setExcludedCount(next.size)
    setExcludedIdsState([...next])
  }, [excludedBuildingIds])

  useEffect(() => {
    for (const tileset of tilesetsRef.current) {
      refilterSpanning(tileset, includeSpanningBuildings)
    }
    viewerRef.current?.scene.requestRender()
  }, [includeSpanningBuildings])

  useEffect(() => {
    for (const tileset of tilesetsRef.current) {
      refilterPickPoints(tileset, pickPoints)
    }
    viewerRef.current?.scene.requestRender()
  }, [pickPoints])

  useEffect(() => {
    const viewer = viewerRef.current
    if (!viewer || !selectionBounds || !terrainProvider || !includeTerrain) return
    const sample = terrainSampleCacheRef.current
    if (!sample || !solidTerrainPrimitiveRef.current) return
    if (!sameBounds(sample.bounds, selectionBounds)) return
    const current = {
      terrainThickness: effectiveTerrainThickness,
      flattenBottom,
      openBottom,
      shellThickness: effectiveShellThickness,
      reflectActualElevation,
      terrainColor,
    }
    const applied = appliedTerrainParamsRef.current
    if (
      applied &&
      applied.terrainThickness === current.terrainThickness &&
      applied.flattenBottom === current.flattenBottom &&
      applied.openBottom === current.openBottom &&
      applied.shellThickness === current.shellThickness &&
      applied.reflectActualElevation === current.reflectActualElevation &&
      applied.terrainColor === current.terrainColor
    )
      return

    // 最終形状表示中/生成中は、隠れて見えないベース地形の再構築を後回しにする
    // （サンプルのキャッシュはそのまま維持し、解除時に最新化する）。
    if (isBaseRebuildDeferred()) {
      deferredTerrainParamsRef.current = true
      return
    }
    deferredTerrainParamsRef.current = false

    if (solidTerrainPrimitiveRef.current) {
      try {
        for (const p of solidTerrainPrimitiveRef.current) {
          viewer.scene.primitives.remove(p)
        }
      } catch {
        void 0
      }
      solidTerrainPrimitiveRef.current = null
    }

    try {
      const solidTerrain = buildSolidTerrainPrimitive(sample, current)
      for (const p of solidTerrain.primitives) {
        viewer.scene.primitives.add(p)
        // 最終形状プレビュー中は完成メッシュと重なるため隠したままにする。
        p.show = !finalShapeActiveRef.current
      }
      solidTerrainPrimitiveRef.current = solidTerrain.primitives
      applyTerrainHeightScale()
      appliedTerrainParamsRef.current = current
      clearGlobeClippingPlanes(viewer.scene.globe)
      viewer.scene.globe.show = false
    } catch (err) {
      console.error('[Preview3D] Terrain update failed:', err)
    }
    viewer.scene.requestRender()
  }, [
    terrainThickness,
    flattenBottom,
    openBottom,
    shellThickness,
    terrainColor,
    scale,
    reflectActualElevation,
    terrainParamsNonce,
  ])

  // DEV時だけ、3Dビューでカーソルが合っている建物の属性をカードで見せる。
  const devHoveredBuilding =
    isDevMode && hoveredBuildingId ? (registryRef.current.get(hoveredBuildingId) ?? null) : null

  return (
    <div ref={wrapperRef} style={wrapperStyle}>
      <div ref={containerRef} data-testid="preview-canvas" style={containerStyle} />
      {/* 刻印オーバーレイ: 面ローカルmm座標（原点=左下、y上向き）で描き、
          transform は scene.postRender で毎フレーム matrix3d を設定する。 */}
      {engravingEditActive && engravingOverlay && (
        <svg
          ref={engravingOverlaySvgRef}
          data-testid="engraving-overlay"
          width={engravingOverlay.faceWidthMm}
          height={engravingOverlay.faceHeightMm}
          viewBox={`0 0 ${engravingOverlay.faceWidthMm} ${engravingOverlay.faceHeightMm}`}
          style={{
            position: 'absolute',
            left: 0,
            top: 0,
            zIndex: 5,
            pointerEvents: 'none',
            transformOrigin: '0 0',
            overflow: 'visible',
            display: 'none',
          }}
        >
          <rect
            x={0}
            y={0}
            width={engravingOverlay.faceWidthMm}
            height={engravingOverlay.faceHeightMm}
            fill="none"
            stroke={engravingOverlay.overflow ? 'var(--error)' : 'rgba(255,255,255,0.25)'}
            strokeWidth={1}
            vectorEffect="non-scaling-stroke"
          />
          <rect
            data-testid="engraving-overlay-block"
            x={engravingOverlay.layout.block.x}
            y={
              engravingOverlay.faceHeightMm -
              engravingOverlay.layout.block.y -
              engravingOverlay.layout.block.height
            }
            width={engravingOverlay.layout.block.width}
            height={engravingOverlay.layout.block.height}
            fill="none"
            stroke="var(--accent)"
            strokeWidth={1}
            strokeDasharray="4 3"
            vectorEffect="non-scaling-stroke"
          />
          {engravingOverlay.layout.lines.map((line, lineIndex) =>
            line.glyphs.map((glyph, glyphIndex) => {
              const path = engravingOverlay.glyphPaths.get(glyph.char)
              if (!path) return null
              return (
                <g
                  key={`${lineIndex}-${glyphIndex}`}
                  transform={`translate(${line.x + glyph.x} ${
                    engravingOverlay.faceHeightMm - line.baselineY
                  }) scale(${line.sizeMm} ${-line.sizeMm})`}
                >
                  <path d={path} fill="var(--accent)" fillOpacity={0.55} fillRule="nonzero" />
                </g>
              )
            }),
          )}
          {/* 四隅の拡大縮小ハンドル。位置と大きさは postRender が画面座標基準で更新する。 */}
          {ENGRAVING_CORNERS.map((corner) => {
            const block = engravingOverlay.layout.block
            if (block.width <= 0 || block.height <= 0) return null
            return (
              <rect
                key={corner}
                data-testid={`engraving-overlay-handle-${corner}`}
                data-engraving-handle={corner}
                fill="var(--accent)"
                fillOpacity={0.9}
                stroke="var(--surface)"
                strokeWidth={1}
                vectorEffect="non-scaling-stroke"
              />
            )
          })}
        </svg>
      )}
      {/* 刻印モード中はビュー操作・断面パネルを隠して専用UIに集中する。
          上部右は縦積みにして、折り返し時も断面パネル・DEVパネルと重ならないようにする。 */}
      {!engravingMode && (
        <div
          style={{
            position: 'absolute',
            top: '16px',
            right: '16px',
            zIndex: 20,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'flex-end',
            gap: '8px',
            maxWidth: 'calc(100% - 32px)',
            pointerEvents: 'none',
          }}
        >
          <div
            data-testid="preview-view-controls"
            data-overlay-zone="view-controls"
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              justifyContent: 'flex-end',
              alignItems: 'center',
              gap: '4px',
              maxWidth: '100%',
              pointerEvents: 'auto',
            }}
          >
            {onReturnToMap && (
              <button
                type="button"
                data-testid="return-to-map"
                onClick={() => onReturnToMap()}
                style={{
                  ...VIEW_CONTROL_STYLE,
                  background: 'var(--accent)',
                  color: 'var(--accent-ink)',
                  borderColor: 'var(--accent)',
                  fontWeight: 600,
                }}
              >
                ← 範囲選択に戻る
              </button>
            )}
            {onBuildingsVisibleChange && (
              <button
                type="button"
                data-testid="terrain-only-toggle"
                onClick={() => onBuildingsVisibleChange(!buildingsVisible)}
                aria-pressed={!buildingsVisible}
                title="建物を非表示にして地形だけを表示します"
                style={{
                  ...VIEW_CONTROL_STYLE,
                  background: !buildingsVisible ? 'var(--border-strong)' : 'var(--surface)',
                }}
              >
                {!buildingsVisible ? '建物も表示' : '地形のみ'}
              </button>
            )}
            <select
              data-testid="gsi-style-select-preview"
              aria-label="地図スタイル"
              value={gsiStyle}
              disabled={mapStyleLocked}
              title={mapStyleTitle}
              onChange={(e) => {
                const style = e.target.value as GsiTileStyle
                setGsiStyle(style)
                saveGsiStyle(style)
              }}
              style={{
                ...VIEW_CONTROL_STYLE,
                color: mapStyleLocked ? 'var(--text-muted)' : 'var(--text)',
                cursor: mapStyleLocked ? 'not-allowed' : 'pointer',
              }}
            >
              {GSI_TILE_STYLES.map((s) => (
                <option key={s} value={s}>
                  {GSI_TILE_LABELS[s]}
                </option>
              ))}
            </select>
            <button
              data-testid="projection-toggle"
              onClick={toggleProjection}
              aria-pressed={isOrthographic}
              style={{
                ...VIEW_CONTROL_STYLE,
                minWidth: 52,
                background: isOrthographic ? 'var(--border-strong)' : 'var(--surface)',
              }}
            >
              {isOrthographic ? '透視' : '平行'}
            </button>
            {isCompact ? (
              <select
                data-testid="view-preset-select"
                aria-label="視点"
                defaultValue="iso"
                onChange={(e) => {
                  const preset = VIEW_PRESETS.find(([id]) => id === e.target.value)
                  if (!preset) return
                  const [, , h, p, top] = preset
                  applyPresetView(h, p, { useTop: !!top, animate: true })
                }}
                style={VIEW_CONTROL_STYLE}
              >
                {VIEW_PRESETS.map(([id, label]) => (
                  <option key={id} value={id}>
                    {label}
                  </option>
                ))}
              </select>
            ) : (
              VIEW_PRESETS.map(([id, label, h, p, top]) => (
                <button
                  key={id}
                  data-testid={`view-preset-${id}`}
                  onClick={() => applyPresetView(h, p, { useTop: !!top, animate: true })}
                  style={VIEW_CONTROL_STYLE}
                >
                  {label}
                </button>
              ))
            )}
            <button
              data-testid="reset-view"
              onClick={resetView}
              aria-label={isCompact ? '視点を戻す' : undefined}
              style={{
                ...VIEW_CONTROL_STYLE,
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
              }}
            >
              <Icon name="reset" size={16} />
              {!isCompact && '視点を戻す'}
            </button>
          </div>
          {/* 断面パネルは範囲選択があれば常に表示する（ONで正確な形状を生成）。 */}
          {selectionBounds && (
            <div
              data-testid="final-shape-section-panel"
              data-overlay-zone="section-panel"
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                justifyContent: 'flex-end',
                alignItems: 'center',
                gap: '4px',
                maxWidth: '100%',
                pointerEvents: 'auto',
                // Cesium の canvas 上では半透明 + backdrop-filter の面が中の文字まで暗く合成されるため、
                // このパネルだけは不透明にしてある（blur を戻すと操作列が読めなくなる）。
                background: 'var(--surface-solid)',
                border: '1px solid var(--border)',
                borderRadius: 'var(--radius-panel)',
                padding: '4px',
              }}
            >
              <button
                data-testid="final-shape-section-toggle"
                onClick={toggleSection}
                aria-pressed={sectionOn}
                style={{
                  ...VIEW_CONTROL_STYLE,
                  minWidth: 72,
                  background: sectionOn ? 'var(--border-strong)' : 'transparent',
                  color: sectionOn ? 'var(--text)' : 'var(--text-dim)',
                }}
              >
                断面表示
              </button>
              {sectionOn && (
                <>
                  <input
                    data-testid="final-shape-section-position"
                    type="range"
                    min={0}
                    max={1}
                    step={0.01}
                    value={sectionT}
                    onChange={(e) => onSectionPositionChange(Number(e.target.value))}
                    style={{ width: '120px' }}
                    aria-label="断面位置"
                    aria-valuetext={`${Math.round(sectionT * 100)}%`}
                  />
                  <button
                    data-testid="final-shape-section-flip"
                    onClick={onSectionFlip}
                    style={{ ...VIEW_CONTROL_STYLE, background: 'transparent' }}
                  >
                    反対側
                  </button>
                  <button
                    data-testid="final-shape-section-shading"
                    onClick={onSectionShadingToggle}
                    aria-pressed={sectionFlatShading}
                    style={{
                      ...VIEW_CONTROL_STYLE,
                      background: sectionFlatShading ? 'var(--border-strong)' : 'transparent',
                      color: sectionFlatShading ? 'var(--text)' : 'var(--text-dim)',
                    }}
                  >
                    {sectionFlatShading ? 'フラット' : '影あり'}
                  </button>
                </>
              )}
            </div>
          )}
          {isDevMode && !isCompact && (
            <ContourDebugPanel
              info={contourDebug}
              collapsed={contourDebugCollapsed}
              onToggle={() => setContourDebugCollapsed((v) => !v)}
            />
          )}
        </div>
      )}
      {isDevMode && debugInfo && !isCompact && (
        <div
          data-testid="terrain-debug-info"
          data-overlay-zone="terrain-debug"
          style={{
            position: 'absolute',
            bottom: '48px',
            right: '16px',
            zIndex: 20,
            background: 'var(--surface)',
            color: 'var(--text)',
            fontSize: '12px',
            padding: '4px 8px',
            borderRadius: 'var(--radius-control)',
            backdropFilter: 'blur(4px)',
            border: '1px solid var(--border)',
            pointerEvents: 'none',
            maxWidth: 'calc(100% - 32px)',
          }}
        >
          {`地形: ${debugInfo.isFallback ? 'フォールバック(平坦)' : '正常'} | minZ ${debugInfo.minTopHeight.toFixed(2)}m | ばらつき ${debugInfo.variance.toFixed(4)} | 建物最下 ${debugInfo.buildingMinY?.toFixed(2) ?? '--'}m | 補正 ${debugInfo.delta?.toFixed(2) ?? '0'}m | ${debugInfo.terrainPrimitive ? '表示中' : '非表示'}`}
        </div>
      )}
      {selectionBounds && (
        <BuildingListPanel
          items={buildingItems}
          excludedIds={excludedIdsState}
          listLoading={listLoading}
          loadingProgress={buildingLoadProgress}
          hoveredId={hoveredBuildingId}
          onExclude={excludeBuildingById}
          onRestore={restoreBuildingById}
          onHoverItem={highlightBuildingById}
        />
      )}
      {/* 下部左（警告・操作ヒント・W/D）は縦積みにして互いに重ならないようにする。 */}
      <div
        style={{
          position: 'absolute',
          bottom: isCompact ? 'calc(16px + env(safe-area-inset-bottom))' : '16px',
          left: '16px',
          zIndex: 50,
          width: 'min(420px, calc(100% - 32px))',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'flex-start',
          gap: '8px',
          pointerEvents: 'none',
        }}
      >
        {coverageWarning && (
          <div
            data-testid="coverage-warning"
            data-overlay-zone="coverage-warning"
            style={{
              display: 'flex',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: '8px',
              background: 'var(--surface-solid)',
              color: 'var(--warn)',
              border: '1px solid var(--border)',
              borderRadius: 'var(--radius-panel)',
              padding: '8px 12px',
              fontSize: '12px',
              fontWeight: 500,
              maxWidth: '100%',
              pointerEvents: 'auto',
            }}
          >
            <Icon name="warning" size={16} />
            <span style={{ flex: 1, minWidth: 0 }}>{coverageWarning}</span>
            {canDowngradeBuildings && selectionBounds && (
              <button
                data-testid="coverage-warning-hide-buildings"
                onClick={() => {
                  // サイドパネルの建物トグルをOFFへ（タイルセットは保持したまま非表示にする）
                  onBuildingsVisibleChange?.(false)
                  setCanDowngradeBuildings(false)
                  setCanForceBuildings(true)
                  setCoverageWarning('建物を非表示にしました')
                }}
                style={WARNING_ACTION_STYLE}
              >
                地形のみ表示
              </button>
            )}
            {canForceBuildings &&
              selectionBounds &&
              (!buildingsVisible ||
                !forceBuildingsBounds ||
                !sameBounds(forceBuildingsBounds, selectionBounds)) && (
                <button
                  data-testid="coverage-warning-show-buildings"
                  onClick={() => {
                    onBuildingsVisibleChange?.(true)
                    if (tilesetsRef.current.length === 0) {
                      setForceBuildingsBounds(selectionBounds)
                    }
                    // 復帰後は非表示を知らせるバナーと切替ボタンを片付ける
                    setCoverageWarning(null)
                    setCanForceBuildings(false)
                    setCanDowngradeBuildings(false)
                  }}
                  style={WARNING_ACTION_STYLE}
                >
                  建物を表示
                </button>
              )}
            <button
              data-testid="coverage-warning-close"
              onClick={() => setCoverageWarning(null)}
              aria-label="警告を閉じる"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                width: 32,
                height: 32,
                background: 'transparent',
                border: '1px solid transparent',
                color: 'var(--warn)',
                borderRadius: 'var(--radius-control)',
                cursor: 'pointer',
                padding: 0,
                flexShrink: 0,
              }}
            >
              <Icon name="close" size={16} />
            </button>
          </div>
        )}
        {finalShapeOn && finalShapeWarnings.length > 0 && (
          <div
            data-testid="final-shape-warnings"
            data-overlay-zone="final-shape-warnings"
            style={{
              background: 'var(--surface)',
              color: 'var(--warn)',
              fontSize: '12px',
              lineHeight: 1.5,
              padding: '8px 12px',
              borderRadius: 'var(--radius-panel)',
              backdropFilter: 'blur(4px)',
              border: '1px solid var(--border)',
              pointerEvents: 'auto',
              width: '100%',
              maxWidth: '100%',
              maxHeight: '40dvh',
              overflowY: 'auto',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <Icon name="warning" size={16} />
              <span style={{ flex: '1 1 auto', minWidth: 0 }}>
                {finalShapeWarningSummary.skipped.length > 0
                  ? `印刷できない建物を ${finalShapeWarningSummary.skipped.length} 棟除外しました`
                  : '完成形状の警告'}
              </span>
              {finalShapeWarningSummary.skipped.length > 0 && (
                <button
                  data-testid="final-shape-warnings-toggle"
                  onClick={() => setFinalShapeWarningsOpen((open) => !open)}
                  style={WARNING_ACTION_STYLE}
                >
                  {finalShapeWarningsOpen ? '閉じる' : '詳細'}
                </button>
              )}
              <button
                data-testid="final-shape-warnings-dismiss"
                onClick={() => setFinalShapeWarnings([])}
                aria-label="警告を閉じる"
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  width: 32,
                  height: 32,
                  background: 'transparent',
                  border: '1px solid transparent',
                  color: 'var(--warn)',
                  borderRadius: 'var(--radius-control)',
                  cursor: 'pointer',
                  padding: 0,
                  flexShrink: 0,
                }}
              >
                <Icon name="close" size={16} />
              </button>
            </div>
            {finalShapeWarningsOpen &&
              finalShapeWarningSummary.skipped.map((skip, i) => (
                <div
                  key={`${skip.index}-${i}`}
                  data-testid="final-shape-warning-detail"
                  style={{ marginTop: '4px', color: 'var(--text-dim)', wordBreak: 'break-word' }}
                >
                  建物 {skip.index}：{skip.reason}
                </div>
              ))}
            {finalShapeWarningSummary.others.map((warning, i) => (
              <div key={`other-${i}`} style={{ marginTop: '4px', wordBreak: 'break-word' }}>
                {warning}
              </div>
            ))}
          </div>
        )}
        {selectionBounds && (
          <div
            data-overlay-zone="selection-info"
            style={{
              pointerEvents: 'none',
              display: 'flex',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: '8px',
              background: 'var(--surface)',
              color: 'var(--text-dim)',
              padding: '8px 12px',
              borderRadius: 'var(--radius-control)',
              fontSize: '12px',
              backdropFilter: 'blur(4px)',
              maxWidth: '100%',
            }}
          >
            <span>
              {hasCoarsePointer
                ? 'タップで建物を除外'
                : isDevMode
                  ? '建物にカーソルを合わせてクリックで除外 / Ctrl+Zで取り消し'
                  : 'クリックで建物を除外'}
              {excludedCount > 0 && `（除外済み ${excludedCount}件）`}
            </span>
            {hasCoarsePointer && excludedCount > 0 && (
              <button
                type="button"
                data-testid="undo-exclusion"
                onClick={undoLastExclusion}
                style={{
                  pointerEvents: 'auto',
                  minHeight: 44,
                  padding: '0 12px',
                  borderRadius: 'var(--radius-control)',
                  border: '1px solid var(--border-strong)',
                  background: 'var(--border)',
                  color: 'var(--text)',
                  fontSize: 12,
                  fontWeight: 500,
                  cursor: 'pointer',
                }}
              >
                元に戻す
              </button>
            )}
          </div>
        )}
        <ModelSizeOverlay
          selectionBounds={selectionBounds}
          scale={scale}
          onScaleChange={onScaleChange ?? (() => {})}
        />
      </div>
      {devHoveredBuilding && (
        <div
          ref={devCardRef}
          data-testid="dev-building-card"
          aria-hidden="true"
          style={{
            position: 'absolute',
            left: 0,
            top: 0,
            zIndex: 25,
            pointerEvents: 'none',
            background: 'var(--surface-solid)',
            color: 'var(--text)',
            border: '1px solid var(--border)',
            borderRadius: 'var(--radius-panel)',
            padding: '8px 10px',
            fontSize: 12,
            lineHeight: 1.5,
            width: 'max-content',
            maxWidth: 260,
          }}
        >
          <div
            style={{
              fontFamily: 'ui-monospace, "SF Mono", "Cascadia Mono", monospace',
              fontSize: 11,
              color: 'var(--text-dim)',
              wordBreak: 'break-all',
            }}
          >
            {devHoveredBuilding.id}
          </div>
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'auto 1fr',
              columnGap: 8,
              marginTop: 4,
            }}
          >
            <span style={{ color: 'var(--text-dim)' }}>高さ</span>
            <span style={{ fontVariantNumeric: 'tabular-nums' }}>
              {devHoveredBuilding.height != null ? `${devHoveredBuilding.height} m` : '—'}
            </span>
            <span style={{ color: 'var(--text-dim)' }}>用途</span>
            <span>{devHoveredBuilding.usage ?? '—'}</span>
          </div>
        </div>
      )}
      <div
        data-testid="preview-attribution"
        data-overlay-zone="attribution"
        style={{
          position: 'absolute',
          bottom: isCompact ? 'calc(8px + env(safe-area-inset-bottom))' : '24px',
          right: '4px',
          fontSize: '12px',
          color: 'var(--text-dim)',
          background: 'var(--surface)',
          padding: '4px 8px',
          borderRadius: 'var(--radius-control)',
          zIndex: 90,
          pointerEvents: 'none',
          textAlign: 'right',
          whiteSpace: isCompact ? 'normal' : 'nowrap',
          maxWidth: isCompact ? 'calc(100vw - 164px)' : undefined,
        }}
      >
        {GSI_ATTRIBUTION} / © PLATEAU / © Cesium
      </div>
    </div>
  )
}

const wrapperStyle: React.CSSProperties = {
  width: '100%',
  height: '100%',
  position: 'relative',
}

const containerStyle: React.CSSProperties = {
  width: '100%',
  height: '100%',
  position: 'absolute',
  top: 0,
  left: 0,
}
