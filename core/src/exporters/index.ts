import type { RawMesh } from '../types.js'
import type { MeshExportFormat, MeshExportOptions } from './common.js'
import { exportGLB } from './glb.js'
import { exportOBJ } from './obj.js'
import { exportPLY } from './ply.js'
import { exportDAE } from './dae.js'
import { exportFBX } from './fbx.js'
import { exportDXF } from './dxf.js'
import { exportIFC } from './ifc.js'
import { exportSTEP } from './step.js'

/** 追加メッシュ形式の共通ディスパッチャ。 */
export async function serializeMeshFormat(
  format: MeshExportFormat,
  mesh: RawMesh,
  options: MeshExportOptions = {},
): Promise<Uint8Array> {
  switch (format) {
    case 'glb':
      return exportGLB(mesh, options)
    case 'fbx':
      return exportFBX(mesh, options)
    case 'obj':
      return exportOBJ(mesh, options)
    case 'dae':
      return exportDAE(mesh, options)
    case 'ply':
      return exportPLY(mesh, options)
    case 'dxf':
      return exportDXF(mesh, options)
    case 'ifc':
      return exportIFC(mesh, options)
    case 'step':
      return exportSTEP(mesh, options)
  }
}

export * from './common.js'
export { exportGLB } from './glb.js'
export { exportOBJ } from './obj.js'
export { exportPLY } from './ply.js'
export { exportDAE } from './dae.js'
export { exportFBX } from './fbx.js'
export { exportDXF } from './dxf.js'
export { exportIFC } from './ifc.js'
export { exportSTEP } from './step.js'
