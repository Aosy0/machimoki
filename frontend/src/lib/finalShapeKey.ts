import type { Bounds } from '@machimoki/core'
import type { EngravingOptions } from '../../../core/src/engraving/types.ts'
import type { Lod } from './catalogApi'

/**
 * 完成メッシュキャッシュのバージョン。形状生成ロジックが変わったら上げる。
 * バージョンが違うキーは一致しないため、古いキャッシュを誤って使わない。
 */
export const FINAL_SHAPE_CACHE_VERSION = 13

/** 完成メッシュのジオメトリに影響するパラメータのみ（色は含めない）。 */
export interface FinalShapeGeometryParams {
  bounds: Bounds
  lod: Lod
  excludedBuildingIds?: string[]
  includeSpanningBuildings?: boolean
  terrainThickness: number
  flattenBottom: boolean
  reflectActualElevation?: boolean
  terrainGridSize?: number | null
  includeTerrain: boolean
  scale: number
  openBottom?: boolean
  shellThickness?: number
  hollowBuildings?: boolean
  splitAtGround?: boolean
  /** プレビュー専用の地形高さ倍率。1（等倍）は未指定と同じキーにする。 */
  terrainHeightScale?: number
  /**
   * 形状に含めるレイヤー（例 'brid,tran'）。未指定は空文字。
   * プレビューの最終形状はレイヤーを含めないため、層を含む形状をキャッシュする
   * 場合だけ呼び出し側が指定する。
   */
  layers?: string
  /** 刻印設定（enabled のときだけ形状に影響する） */
  engraving?: EngravingOptions | null
}

/**
 * 完成メッシュの永続キャッシュ用キー。プレビューとエクスポートの両方から
 * 同じ値で呼べるよう、実際に形状生成へ渡す値をそのまま使うこと。
 * 色（buildingColor/terrainColor）は表示だけなので含めない。
 */
export function finalShapeGeometryKey(params: FinalShapeGeometryParams): string {
  return JSON.stringify({
    v: FINAL_SHAPE_CACHE_VERSION,
    west: params.bounds.west,
    south: params.bounds.south,
    east: params.bounds.east,
    north: params.bounds.north,
    lod: params.lod,
    excludedBuildingIds: [...(params.excludedBuildingIds ?? [])].sort(),
    includeSpanningBuildings: params.includeSpanningBuildings ?? false,
    terrainThickness: params.terrainThickness,
    flattenBottom: params.flattenBottom,
    reflectActualElevation: params.reflectActualElevation ?? false,
    terrainGridSize: params.terrainGridSize ?? null,
    includeTerrain: params.includeTerrain,
    scale: params.scale,
    openBottom: params.openBottom ?? false,
    shellThickness: params.shellThickness ?? null,
    hollowBuildings: params.hollowBuildings ?? true,
    splitAtGround: params.splitAtGround ?? false,
    terrainHeightScale:
      params.terrainHeightScale === 1 ? null : (params.terrainHeightScale ?? null),
    layers: params.layers ?? '',
    engraving: params.engraving?.enabled ? params.engraving : null,
  })
}
