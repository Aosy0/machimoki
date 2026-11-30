import type { Primitive } from 'cesium'

/**
 * 底面とみなす y の許容差（スケール済みモデル座標）。1e-5 は刷り上がり 0.01mm。
 * 底面から最も近い別の面は空洞の高さ（最低 2mm）離れているため誤検出しない。
 */
export const BOTTOM_EPS = 1e-5

/** 地形厚みのライブ変形に使うパーツ情報（完成メッシュ座標）。 */
export interface BottomDeformPart {
  /** パーツの最小 y（表示オフセットを除く）。 */
  minY: number
  /** 表示時に足す y オフセット（分割表示の接地合わせ）。 */
  offsetY: number
  /**
   * 地形厚みで動く底面の y（minY と同じ座標系）。
   * null は剛体（地形厚みでは動かないパーツ）。
   */
  bottomY: number | null
}

/** パーツごとの表示シフト（表示メートル）。 */
export interface BottomDeformTarget {
  /** パーツ全体を上下に動かす量。 */
  partShift: number
  /** 底面の頂点だけを追加で動かす量。 */
  bottomShift: number
  /** 底面判定に使う y（buildBottomFlags に渡す座標系）。 */
  bottomY: number | null
}

/**
 * 地形厚みの差によるパーツごとの表示シフトを求める。
 * 地形厚みは底面を ΔT だけ平行移動させるだけなので、底面フラグ付きの頂点を
 * シェーダーで動かせば形状の再計算は要らない。分割表示は各パーツの底面を
 * 揃えて並べているため、地面が動く分だけ底面を持たないパーツも追従させる。
 */
export function bottomDeformTargets(
  parts: readonly BottomDeformPart[],
  builtThicknessMm: number,
  currentThicknessMm: number,
  positionScale: number,
): BottomDeformTarget[] {
  const deltaMesh = (currentThicknessMm - builtThicknessMm) / 1000
  const groundOld = Math.min(...parts.map((part) => part.minY))
  const minsNow = parts.map((part) => part.minY - (part.bottomY !== null ? deltaMesh : 0))
  const groundNow = Math.min(...minsNow)
  return parts.map((part, i) => ({
    partShift: (groundNow - minsNow[i] - (groundOld - part.minY)) * positionScale,
    // シフト 0 は -0 ではなく +0 にする（等値比較の扱いを揃える）。
    bottomShift: part.bottomY !== null ? -deltaMesh * positionScale || 0 : 0,
    bottomY: part.bottomY,
  }))
}

/** 底面の y と一致する頂点を 1 にした属性値を作る（シェーダーの bottomFlag）。 */
export function buildBottomFlags(positions: ArrayLike<number>, bottomY: number): Float32Array {
  const flags = new Float32Array(Math.floor(positions.length / 3))
  for (let i = 0; i < flags.length; i++) {
    flags[i] = Math.abs(positions[i * 3 + 1] - bottomY) <= BOTTOM_EPS ? 1 : 0
  }
  return flags
}

/** 底面向け変形の uniform（本体・切断面で共通）。 */
export interface BottomDeformUniforms {
  /** 表示メートル単位のワールド上方向。 */
  bottomUp: { x: number; y: number; z: number }
  /** x: パーツ全体の接地シフト、y: 底面だけのシフト。 */
  bottomDeform: { x: number; y: number }
}

/**
 * 地形厚みのライブ変形量を書き込む（ジオメトリは作り直さない）。
 * 値は表示メートル。対応する uniform を持たないプリミティブでは何もしない。
 */
export function setBottomDeform(
  primitive: Primitive,
  partShift: number,
  bottomShift: number,
): void {
  const appearance = primitive.appearance as
    | (Primitive['appearance'] & { uniforms?: BottomDeformUniforms })
    | undefined
  const uniforms = appearance?.uniforms
  if (!uniforms?.bottomDeform) return
  uniforms.bottomDeform.x = partShift
  uniforms.bottomDeform.y = bottomShift
}
