import type { EngravingOptions } from '../../../core/src/engraving/types.ts'

export interface Bounds {
  west: number
  south: number
  east: number
  north: number
}

export type UpAxis = 'z-up' | 'y-up'
export type Lod = 'lod1' | 'lod2' | 'lod3' | 'lod4'
export type ExportFormat =
  | '3mf'
  | 'stl'
  | 'machimoki'
  | 'glb'
  | 'fbx'
  | 'obj'
  | 'dae'
  | 'ply'
  | 'dxf'
  | 'ifc'
  | 'step'

export interface ExportOptions {
  terrainThickness: number
  flattenBottom: boolean
  reflectActualElevation?: boolean
  terrainGridSize?: number
  format: ExportFormat
  lod?: Lod
  includeTerrain?: boolean
  buildingColor?: string
  terrainColor?: string
  upAxis?: UpAxis
  scale?: number
  machimokiModelFormat?: '3mf' | 'stl'
  includeSpanningBuildings?: boolean
  pickPoints?: Array<{ lon: number; lat: number }>
  excludedGmlIds?: string[]
  /** 底面を開口した中空シェルとして出力する（デフォルト false） */
  openBottom?: boolean
  /** シェル厚み（印刷mm、デフォルト 1.6） */
  shellThickness?: number
  /** 建物内部も中空化する（デフォルト true、openBottom 時のみ意味を持つ） */
  hollowBuildings?: boolean
  /** 地形枠と建物部分に分割して ZIP で出力する */
  splitAtGround?: boolean
  /** 側面・底面への刻印設定（enabled のときだけ適用） */
  engraving?: EngravingOptions
}

export interface ValidationResult {
  status: 'pass' | 'warning' | 'fail'
  numTri: number
  numVert: number
  numEdge: number
  volume: number
  surfaceArea: number
  genus: number
  numShells: number
  open_edges: number
  non_manifold_edges: number
  self_intersections: number
  statusCode: string
}

export interface FeedbackContext {
  /** 送信元ページの URL */
  url?: string
  /** ブラウザの User-Agent */
  userAgent?: string
  /** 画面サイズ（例: 1280x720） */
  viewport?: string
  /** 表示していた画面 */
  mode?: 'map' | 'preview'
  /** 端末の種類・画面サイズなどの推定情報（送信時に自動収集） */
  device?: string
  /** 送信時のアプリバージョン（例: 1.0.0） */
  version?: string
}

export interface FeedbackInput {
  message: string
  /** 返信が必要な場合のみ入力する連絡先 */
  email?: string
  /** ボット除けの honeypot。通常の利用では空。 */
  website?: string
  context: FeedbackContext
}
