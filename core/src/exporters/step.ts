import type { RawMesh } from '../types.js'
import {
  type MeshExportOptions,
  encodeUtf8,
  formatStepReal,
  positionsForUpAxis,
  triangleNormal,
} from './common.js'

/**
 * STEP AP214 (ISO 10303-21) の FACETED_BREP。
 * 各三角形を PLANE + FACE_SURFACE + POLY_LOOP の面として出力する。
 * メートル単位（既定 z-up）。FreeCAD / Fusion / SolidWorks など CAD 向け。
 */
export function exportSTEP(mesh: RawMesh, options: MeshExportOptions = {}): Uint8Array {
  const upAxis = options.upAxis ?? 'z-up'
  const positions = positionsForUpAxis(mesh.positions, upAxis)
  const indices = mesh.indices
  const triCount = Math.floor(indices.length / 3)
  const name = (options.name ?? 'machimoki').replace(/[';]/g, '_')

  const lines: string[] = []
  let id = 1
  const e = (body: string): string => {
    const ref = `#${id}`
    id++
    lines.push(`${ref}=${body};`)
    return ref
  }

  // Header + product structure
  const header: string[] = []
  header.push('ISO-10303-21;')
  header.push('HEADER;')
  header.push("FILE_DESCRIPTION(('machimoki 3D model'),'2;1');")
  header.push(
    `FILE_NAME('${name}.step','2026-01-01T00:00:00',('machimoki'),('machimoki'),'machimoki','machimoki','');`,
  )
  header.push("FILE_SCHEMA(('AUTOMOTIVE_DESIGN { 1 0 10303 214 1 1 1 1 }'));")
  header.push('ENDSEC;')
  header.push('DATA;')

  const appContext = e("APPLICATION_CONTEXT('automotive design')")
  e(
    `APPLICATION_PROTOCOL_DEFINITION('international standard','automotive_design',2000,${appContext})`,
  )
  const productContext = e(`PRODUCT_CONTEXT('',${appContext},'mechanical')`)
  const product = e(`PRODUCT('${name}','${name}','',(${productContext}))`)
  const formation = e(`PRODUCT_DEFINITION_FORMATION('','',${product})`)
  const pdContext = e(`PRODUCT_DEFINITION_CONTEXT('part definition',${appContext},'design')`)
  const pd = e(`PRODUCT_DEFINITION('design','',${formation},${pdContext})`)
  const pdShape = e(`PRODUCT_DEFINITION_SHAPE('','',${pd})`)

  const lengthUnit = e('(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT($,.METRE.))')
  const angleUnit = e('(NAMED_UNIT(*)PLANE_ANGLE_UNIT()SI_UNIT($,.RADIAN.))')
  const solidUnit = e('(NAMED_UNIT(*)SI_UNIT($,.STERADIAN.)SOLID_ANGLE_UNIT())')
  const uncertainty = e(
    `UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(1.E-6),${lengthUnit},'distance_accuracy_value','confusion accuracy')`,
  )
  const context = e(
    `(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT((${uncertainty}))GLOBAL_UNIT_ASSIGNED_CONTEXT((${lengthUnit},${angleUnit},${solidUnit}))REPRESENTATION_CONTEXT('Context3D','3D Context with UNIT and UNCERTAINTY'))`,
  )

  const pointCount = Math.floor(positions.length / 3)
  const pointRefs: string[] = new Array(pointCount)
  for (let i = 0; i < pointCount; i++) {
    const x = formatStepReal(positions[i * 3])
    const y = formatStepReal(positions[i * 3 + 1])
    const z = formatStepReal(positions[i * 3 + 2])
    pointRefs[i] = e(`CARTESIAN_POINT('',(${x},${y},${z}))`)
  }

  const faceRefs: string[] = new Array(triCount)
  for (let t = 0; t < triCount; t++) {
    const ia = indices[t * 3]
    const ib = indices[t * 3 + 1]
    const ic = indices[t * 3 + 2]
    const loop = e(`POLY_LOOP('',(${pointRefs[ia]},${pointRefs[ib]},${pointRefs[ic]}))`)
    const bound = e(`FACE_OUTER_BOUND('',${loop},.T.)`)
    const normal = triangleNormal(positions, ia, ib, ic)
    const ax = positions[ia * 3]
    const ay = positions[ia * 3 + 1]
    const az = positions[ia * 3 + 2]
    const bx = positions[ib * 3]
    const by = positions[ib * 3 + 1]
    const bz = positions[ib * 3 + 2]
    let ux = bx - ax
    let uy = by - ay
    let uz = bz - az
    const ulen = Math.hypot(ux, uy, uz)
    if (ulen > 1e-20) {
      ux /= ulen
      uy /= ulen
      uz /= ulen
    } else {
      ux = 1
      uy = 0
      uz = 0
    }
    const axisDir = e(
      `DIRECTION('',(${formatStepReal(normal[0])},${formatStepReal(normal[1])},${formatStepReal(normal[2])}))`,
    )
    const refDir = e(
      `DIRECTION('',(${formatStepReal(ux)},${formatStepReal(uy)},${formatStepReal(uz)}))`,
    )
    const axisPlacement = e(`AXIS2_PLACEMENT_3D('',${pointRefs[ia]},${axisDir},${refDir})`)
    const plane = e(`PLANE('',${axisPlacement})`)
    faceRefs[t] = e(`FACE_SURFACE('',(${bound}),${plane},.T.)`)
  }

  const shell = e(`CLOSED_SHELL('',(${faceRefs.join(',')}))`)
  const brep = e(`FACETED_BREP('${name}',${shell})`)
  const shapeRep = e(`ADVANCED_BREP_SHAPE_REPRESENTATION('${name}',(${brep}),${context})`)
  e(`SHAPE_DEFINITION_REPRESENTATION(${pdShape},${shapeRep})`)

  lines.push('ENDSEC;')
  lines.push('END-ISO-10303-21;')
  return encodeUtf8(`${header.join('\n')}\n${lines.join('\n')}\n`)
}
