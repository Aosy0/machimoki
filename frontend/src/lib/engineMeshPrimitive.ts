import {
  BoundingSphere,
  Cartesian2,
  Cartesian3,
  Color,
  ColorGeometryInstanceAttribute,
  ComponentDatatype,
  Geometry,
  GeometryAttribute,
  GeometryAttributes,
  GeometryInstance,
  Matrix4,
  PerInstanceColorAppearance,
  Primitive,
  PrimitiveType,
  ShadowMode,
} from 'cesium'
import type { RawMesh } from '@machimoki/core'
import {
  CAD_FRAGMENT_SHADER,
  CAD_VERTEX_SHADER,
  SECTION_CAD_FRAGMENT_SHADER,
  SECTION_CAD_VERTEX_SHADER,
} from './cadShader'
import { buildBottomFlags, type BottomDeformUniforms } from './bottomDeform'

export interface EngineMeshPrimitiveOptions {
  /** bounds 中心の ENU フレーム。 */
  centerMatrix: Matrix4
  /** 座標に掛ける係数（スケール戻し等）。 */
  positionScale: number
  color: string
  /** 影の設定（既定: 描画・受影とも有効）。 */
  shadows?: ShadowMode
  /** フラットシェーディング（面法線）で描画する。既定はスムーズ。 */
  flat?: boolean
  /** CAD調（面法線＋環境光ベース）で描画する。地形プレビューと同じ質感。 */
  cadShaded?: boolean
  /** モデル単位（positionScale 適用前）のXオフセット。分割表示の左右配置用。 */
  offsetX?: number
  /** モデル単位（positionScale 適用前）のYオフセット。分割表示の接地合わせ用。 */
  offsetY?: number
  /**
   * 断面表示用のクリップを有効にする。元メッシュのX座標を sectionX 属性として
   * 持ち、setSectionClip で切り取る側を捨てられる（本体の再構築は不要）。
   */
  sectionClip?: boolean
  /**
   * 地形厚みのライブ変形を有効にする。y == bottomY の頂点を bottomFlag 属性で
   * 1 にし、setBottomDeform の uniform で動かせるようにする（再構築は不要）。
   */
  bottomDeform?: { bottomY: number }
}

export interface SectionClipUniforms extends BottomDeformUniforms {
  /** 残す側（+1: x >= cutoff、-1: x <= cutoff、0: 無効）。 */
  sectionCutDir: number
  /** dir * cutoff（切断位置）。 */
  sectionCutX: number
  /** シェル厚みの増減分（表示単位）。shellDir 方向へ動かす。 */
  shellShift: number
}

export type SectionClipAppearance = PerInstanceColorAppearance & {
  uniforms: SectionClipUniforms
}

/**
 * 本体の断面クリップ境界を更新する（ジオメトリは作り直さない）。
 * dir=+1 は x >= cutoff、dir=-1 は x <= cutoff を残す。dir=0 でクリップ無効。
 */
export function setSectionClip(primitive: Primitive, dir: number, cutoff: number): void {
  const appearance = primitive.appearance as SectionClipAppearance | undefined
  const uniforms = appearance?.uniforms
  if (!uniforms) return
  uniforms.sectionCutDir = dir
  uniforms.sectionCutX = dir * cutoff
}

/**
 * 中空モデルの空洞面を、シェル厚みの増減分だけ動かす（ジオメトリは作り直さない）。
 * shift は表示単位。メッシュが空洞面の移動方向を持たない場合は何も起きない。
 */
export function setShellDeform(primitive: Primitive, shift: number): void {
  const appearance = primitive.appearance as SectionClipAppearance | undefined
  const uniforms = appearance?.uniforms
  if (!uniforms) return
  uniforms.shellShift = shift
}

// 三角形法線を頂点に累積して正規化する（solidTerrain と同様の処理）。
function buildNormals(positions: Float64Array, indices: Uint32Array): Float32Array {
  const accumulated = new Float64Array(positions.length)
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i] * 3
    const b = indices[i + 1] * 3
    const c = indices[i + 2] * 3
    const abX = positions[b] - positions[a]
    const abY = positions[b + 1] - positions[a + 1]
    const abZ = positions[b + 2] - positions[a + 2]
    const acX = positions[c] - positions[a]
    const acY = positions[c + 1] - positions[a + 1]
    const acZ = positions[c + 2] - positions[a + 2]
    const nX = abY * acZ - abZ * acY
    const nY = abZ * acX - abX * acZ
    const nZ = abX * acY - abY * acX
    const len = Math.hypot(nX, nY, nZ)
    if (len === 0) continue
    const x = nX / len
    const y = nY / len
    const z = nZ / len
    accumulated[a] += x
    accumulated[a + 1] += y
    accumulated[a + 2] += z
    accumulated[b] += x
    accumulated[b + 1] += y
    accumulated[b + 2] += z
    accumulated[c] += x
    accumulated[c + 1] += y
    accumulated[c + 2] += z
  }
  const normals = new Float32Array(positions.length)
  for (let i = 0; i < accumulated.length; i += 3) {
    const x = accumulated[i]
    const y = accumulated[i + 1]
    const z = accumulated[i + 2]
    const len = Math.hypot(x, y, z)
    if (len === 0) {
      normals[i + 2] = 1
      continue
    }
    normals[i] = x / len
    normals[i + 1] = y / len
    normals[i + 2] = z / len
  }
  return normals
}

/**
 * engine フレーム (x=east, y=up, z=south) のメッシュを1つの Primitive に変換する。
 * ENU ローカル (x=east, y=north, z=up) に直してから centerMatrix で ECEF へ変換する。
 * 空メッシュの場合は null を返す。
 */
export function buildEngineMeshPrimitive(
  mesh: RawMesh,
  options: EngineMeshPrimitiveOptions,
): Primitive | null {
  if (mesh.positions.length === 0 || mesh.indices.length === 0) return null
  const s = options.positionScale
  if (!Number.isFinite(s) || s === 0) return null

  const count = mesh.positions.length / 3
  const positionValues = new Float64Array(count * 3)
  const localScratch = new Cartesian3()
  const ecefScratch = new Cartesian3()
  const offsetX = options.offsetX ?? 0
  const offsetY = options.offsetY ?? 0
  for (let i = 0; i < count; i++) {
    localScratch.x = (mesh.positions[i * 3] + offsetX) * s
    localScratch.y = -mesh.positions[i * 3 + 2] * s
    localScratch.z = (mesh.positions[i * 3 + 1] + offsetY) * s
    const ecef = Matrix4.multiplyByPoint(options.centerMatrix, localScratch, ecefScratch)
    positionValues[i * 3] = ecef.x
    positionValues[i * 3 + 1] = ecef.y
    positionValues[i * 3 + 2] = ecef.z
  }

  const indexValues = new Uint32Array(mesh.indices)
  const normalValues = buildNormals(positionValues, indexValues)
  const boundingSphere = BoundingSphere.fromVertices(positionValues)
  const attributes = new GeometryAttributes()
  attributes.position = new GeometryAttribute({
    componentDatatype: ComponentDatatype.DOUBLE,
    componentsPerAttribute: 3,
    values: positionValues,
  })
  attributes.normal = new GeometryAttribute({
    componentDatatype: ComponentDatatype.FLOAT,
    componentsPerAttribute: 3,
    values: normalValues,
  })
  const useSectionClip = options.sectionClip === true
  const customAttributes = attributes as GeometryAttributes & {
    sectionX?: GeometryAttribute
    bottomFlag?: GeometryAttribute
    shellDir?: GeometryAttribute
  }
  if (useSectionClip) {
    // 元メッシュ座標のX（表示オフセット込みの position とは別に持つ）。
    const sectionXValues = new Float32Array(count)
    for (let i = 0; i < count; i++) sectionXValues[i] = mesh.positions[i * 3]
    customAttributes.sectionX = new GeometryAttribute({
      componentDatatype: ComponentDatatype.FLOAT,
      componentsPerAttribute: 1,
      values: sectionXValues,
    })
  }
  if (useSectionClip && options.bottomDeform) {
    customAttributes.bottomFlag = new GeometryAttribute({
      componentDatatype: ComponentDatatype.FLOAT,
      componentsPerAttribute: 1,
      values: buildBottomFlags(mesh.positions, options.bottomDeform.bottomY),
    })
  }
  const shellDirs = useSectionClip ? mesh.shellDirs : undefined
  if (shellDirs && shellDirs.length === count * 3) {
    // 空洞面の移動方向（メッシュ座標）を ENU ローカル経由で ECEF の向きに直す。
    const shellDirValues = new Float32Array(count * 3)
    const dirScratch = new Cartesian3()
    const ecefDirScratch = new Cartesian3()
    for (let i = 0; i < count; i++) {
      dirScratch.x = shellDirs[i * 3]
      dirScratch.y = -shellDirs[i * 3 + 2]
      dirScratch.z = shellDirs[i * 3 + 1]
      Matrix4.multiplyByPointAsVector(options.centerMatrix, dirScratch, ecefDirScratch)
      shellDirValues[i * 3] = ecefDirScratch.x
      shellDirValues[i * 3 + 1] = ecefDirScratch.y
      shellDirValues[i * 3 + 2] = ecefDirScratch.z
    }
    customAttributes.shellDir = new GeometryAttribute({
      componentDatatype: ComponentDatatype.FLOAT,
      componentsPerAttribute: 3,
      values: shellDirValues,
    })
  }
  if (useSectionClip) {
    // シェーダーは bottomFlag / shellDir を無条件に読む。値を持たない形状でも
    // 属性が無いと Cesium が描画を止めるため、0 埋めで必ず渡す。
    customAttributes.bottomFlag ??= new GeometryAttribute({
      componentDatatype: ComponentDatatype.FLOAT,
      componentsPerAttribute: 1,
      values: new Float32Array(count),
    })
    customAttributes.shellDir ??= new GeometryAttribute({
      componentDatatype: ComponentDatatype.FLOAT,
      componentsPerAttribute: 3,
      values: new Float32Array(count * 3),
    })
  }
  let vertexShaderSource: string | undefined
  let fragmentShaderSource: string | undefined
  if (useSectionClip) {
    vertexShaderSource = SECTION_CAD_VERTEX_SHADER
    fragmentShaderSource = SECTION_CAD_FRAGMENT_SHADER
  } else if (options.cadShaded) {
    vertexShaderSource = CAD_VERTEX_SHADER
    fragmentShaderSource = CAD_FRAGMENT_SHADER
  }
  const appearance = new PerInstanceColorAppearance({
    closed: true,
    flat: options.flat ?? false,
    translucent: false,
    vertexShaderSource,
    fragmentShaderSource,
  })
  if (useSectionClip) {
    // 底面変形の基準方向（モデルの上 = ENU ローカルの +z）。
    const bottomUp = Cartesian3.normalize(
      Matrix4.multiplyByPointAsVector(options.centerMatrix, Cartesian3.UNIT_Z, new Cartesian3()),
      new Cartesian3(),
    )
    ;(appearance as SectionClipAppearance).uniforms = {
      sectionCutDir: 0,
      sectionCutX: 0,
      bottomUp,
      bottomDeform: new Cartesian2(0, 0),
      shellShift: 0,
    }
  }
  return new Primitive({
    geometryInstances: new GeometryInstance({
      geometry: new Geometry({
        attributes,
        indices: indexValues,
        primitiveType: PrimitiveType.TRIANGLES,
        boundingSphere,
      }),
      attributes: {
        color: ColorGeometryInstanceAttribute.fromColor(Color.fromCssColorString(options.color)),
      },
    }),
    appearance,
    // 外殻と同様に影を描画する。
    shadows: options.shadows ?? ShadowMode.ENABLED,
    asynchronous: false,
  })
}
