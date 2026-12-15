import type { RawMesh } from '../types.js'
import {
  type MeshExportOptions,
  encodeUtf8,
  formatStepReal,
  ifcGuid,
  positionsForUpAxis,
} from './common.js'

/**
 * IFC4 (ISO 10303-21) の最小構成モデル。
 * IfcTriangulatedFaceSet で三角形メッシュを出力する（メートル、選択した up-axis）。
 * Bonsai / Solibri / Revit など IFC 対応 CAD で確認・編集できることを狙う。
 */
export function exportIFC(mesh: RawMesh, options: MeshExportOptions = {}): Uint8Array {
  const upAxis = options.upAxis ?? 'z-up'
  const positions = positionsForUpAxis(mesh.positions, upAxis)
  const indices = mesh.indices
  const triCount = Math.floor(indices.length / 3)
  const name = (options.name ?? 'machimoki').replace(/[';]/g, '_')

  const pointCount = Math.floor(positions.length / 3)
  const pointList: string[] = new Array(pointCount)
  for (let i = 0; i < pointCount; i++) {
    pointList[i] =
      `(${formatStepReal(positions[i * 3])},${formatStepReal(positions[i * 3 + 1])},${formatStepReal(positions[i * 3 + 2])})`
  }
  const faceList: string[] = new Array(triCount)
  for (let t = 0; t < triCount; t++) {
    faceList[t] = `(${indices[t * 3] + 1},${indices[t * 3 + 1] + 1},${indices[t * 3 + 2] + 1})`
  }

  const lines: string[] = []
  lines.push('ISO-10303-21;')
  lines.push('HEADER;')
  lines.push("FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');")
  lines.push(
    `FILE_NAME('${name}.ifc','2026-01-01T00:00:00',('machimoki'),('machimoki'),'machimoki','machimoki','');`,
  )
  lines.push("FILE_SCHEMA(('IFC4'));")
  lines.push('ENDSEC;')
  lines.push('DATA;')
  let id = 1
  const e = (body: string): string => {
    const ref = `#${id}`
    id++
    lines.push(`${ref}=${body};`)
    return ref
  }
  const person = e("IFCPERSON($,'machimoki',$,$,$,$,$,$)")
  const org = e("IFCORGANIZATION($,'machimoki',$,$,$)")
  const personOrg = e(`IFCPERSONANDORGANIZATION(${person},${org},$)`)
  const app = e(`IFCAPPLICATION(${org},'1.0','machimoki','machimoki')`)
  const owner = e(`IFCOWNERHISTORY(${personOrg},${app},$,.ADDED.,$,$,$,1704067200)`)
  const origin = e('IFCCARTESIANPOINT((0.,0.,0.))')
  const zDir = e('IFCDIRECTION((0.,0.,1.))')
  const xDir = e('IFCDIRECTION((1.,0.,0.))')
  const placement = e(`IFCAXIS2PLACEMENT3D(${origin},${zDir},${xDir})`)
  const localPlacement = e(`IFCLOCALPLACEMENT($,${placement})`)
  const context = e(`IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,${placement},$)`)
  const lengthUnit = e('IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.)')
  const angleUnit = e('IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.)')
  const solidUnit = e('IFCSIUNIT(*,.SOLIDANGLEUNIT.,$,.STERADIAN.)')
  const units = e(`IFCUNITASSIGNMENT((${lengthUnit},${angleUnit},${solidUnit}))`)
  const project = e(
    `IFCPROJECT('${ifcGuid(`project:${name}`)}',${owner},'${name}',$,$,$,$,(${context}),${units})`,
  )
  const site = e(
    `IFCSITE('${ifcGuid(`site:${name}`)}',${owner},'Site',$,$,${localPlacement},$,$,.ELEMENT.,$,$,$,$,$)`,
  )
  const building = e(
    `IFCBUILDING('${ifcGuid(`building:${name}`)}',${owner},'Building',$,$,${localPlacement},$,$,.ELEMENT.,$,$,$)`,
  )
  const storey = e(
    `IFCBUILDINGSTOREY('${ifcGuid(`storey:${name}`)}',${owner},'Storey',$,$,${localPlacement},$,$,.ELEMENT.,0.)`,
  )
  const coords = e(`IFCCARTESIANPOINTLIST3D((${pointList.join(',')}))`)
  const faces = e(`IFCTRIANGULATEDFACESET(${coords},$,.T.,(${faceList.join(',')}),$)`)
  const shape = e(`IFCSHAPEREPRESENTATION(${context},'Body','Tessellation',(${faces}))`)
  const productShape = e(`IFCPRODUCTDEFINITIONSHAPE($,$,(${shape}))`)
  const element = e(
    `IFCBUILDINGELEMENTPROXY('${ifcGuid(`element:${name}`)}',${owner},'${name}',$,$,${localPlacement},${productShape},$,$)`,
  )
  const relSite = e(
    `IFCRELAGGREGATES('${ifcGuid(`rel-site:${name}`)}',${owner},$,$,${project},(${site}))`,
  )
  const relBuilding = e(
    `IFCRELAGGREGATES('${ifcGuid(`rel-building:${name}`)}',${owner},$,$,${site},(${building}))`,
  )
  const relStorey = e(
    `IFCRELAGGREGATES('${ifcGuid(`rel-storey:${name}`)}',${owner},$,$,${building},(${storey}))`,
  )
  const relContained = e(
    `IFCRELCONTAINEDINSPATIALSTRUCTURE('${ifcGuid(`rel-contained:${name}`)}',${owner},$,$,(${element}),${storey})`,
  )
  void relSite
  void relBuilding
  void relStorey
  void relContained
  lines.push('ENDSEC;')
  lines.push('END-ISO-10303-21;')
  return encodeUtf8(`${lines.join('\n')}\n`)
}
