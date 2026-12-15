import type { RawMesh } from '../types.js'
import {
  type MeshExportOptions,
  escapeXml,
  formatNumber,
  positionsForUpAxis,
  resolveMeshColors,
  srgbToLinear,
  triangleNormal,
} from './common.js'
import { encodeUtf8 } from './common.js'

/**
 * COLLADA 1.4.1 (.dae)。Blender / Unity 双方で読み込める XML。
 * 三角形ごとの色はマテリアル分割で表現する（色はリニア RGB）。
 */
export function exportDAE(mesh: RawMesh, options: MeshExportOptions = {}): Uint8Array {
  const upAxis = options.upAxis ?? 'z-up'
  const positions = positionsForUpAxis(mesh.positions, upAxis)
  const indices = mesh.indices
  const triCount = Math.floor(indices.length / 3)
  const colors = resolveMeshColors(mesh, options.colors)
  const name = options.name ?? 'machimoki'

  const groups = new Map<number, number[]>()
  for (let t = 0; t < triCount; t++) {
    const raw = colors.perTriangle ? (colors.perTriangle[t] ?? 0) : 0
    const key = raw < colors.palette.length ? raw : 0
    let list = groups.get(key)
    if (!list) {
      list = []
      groups.set(key, list)
    }
    list.push(t)
  }
  const colorEntries = [...groups.entries()].sort((a, b) => a[0] - b[0])

  const posText = Array.from(positions, (v) => formatNumber(v)).join(' ')
  const vertexCount = Math.floor(positions.length / 3)
  const normalCount = triCount * 3
  const normals = new Float32Array(normalCount * 3)
  for (let t = 0; t < triCount; t++) {
    const n = triangleNormal(positions, indices[t * 3], indices[t * 3 + 1], indices[t * 3 + 2])
    for (let k = 0; k < 3; k++) {
      normals[(t * 3 + k) * 3] = n[0]
      normals[(t * 3 + k) * 3 + 1] = n[1]
      normals[(t * 3 + k) * 3 + 2] = n[2]
    }
  }
  const normalText = Array.from(normals, (v) => formatNumber(v)).join(' ')

  const parts: string[] = []
  parts.push('<?xml version="1.0" encoding="utf-8"?>')
  parts.push('<COLLADA xmlns="http://www.collada.org/2005/11/COLLADASchema" version="1.4.1">')
  parts.push('<asset>')
  parts.push('<contributor><authoring_tool>machimoki</authoring_tool></contributor>')
  parts.push('<created>2026-01-01T00:00:00Z</created><modified>2026-01-01T00:00:00Z</modified>')
  parts.push('<unit meter="1" name="meter"/>')
  parts.push(`<up_axis>${upAxis === 'y-up' ? 'Y_UP' : 'Z_UP'}</up_axis>`)
  parts.push('</asset>')

  parts.push('<library_effects>')
  for (const [colorIndex] of colorEntries) {
    const rgb = colors.palette[colorIndex] ?? { r: 255, g: 255, b: 255 }
    const r = formatNumber(srgbToLinear(rgb.r), 5)
    const g = formatNumber(srgbToLinear(rgb.g), 5)
    const b = formatNumber(srgbToLinear(rgb.b), 5)
    parts.push(
      `<effect id="eff_${colorIndex}"><profile_COMMON><technique sid="common"><lambert><diffuse><color>${r} ${g} ${b} 1</color></diffuse></lambert></technique></profile_COMMON></effect>`,
    )
  }
  parts.push('</library_effects>')

  parts.push('<library_materials>')
  for (const [colorIndex] of colorEntries) {
    parts.push(
      `<material id="mat_${colorIndex}" name="color_${colorIndex}"><instance_effect url="#eff_${colorIndex}"/></material>`,
    )
  }
  parts.push('</library_materials>')

  parts.push('<library_geometries>')
  parts.push(`<geometry id="geometry" name="${escapeXml(name)}"><mesh>`)
  parts.push(
    `<source id="positions"><float_array id="positions-array" count="${positions.length}">${posText}</float_array><technique_common><accessor source="#positions-array" count="${vertexCount}" stride="3"><param name="X" type="float"/><param name="Y" type="float"/><param name="Z" type="float"/></accessor></technique_common></source>`,
  )
  parts.push(
    `<source id="normals"><float_array id="normals-array" count="${normals.length}">${normalText}</float_array><technique_common><accessor source="#normals-array" count="${normalCount}" stride="3"><param name="X" type="float"/><param name="Y" type="float"/><param name="Z" type="float"/></accessor></technique_common></source>`,
  )
  parts.push('<vertices id="vertices"><input semantic="POSITION" source="#positions"/></vertices>')
  for (const [colorIndex, tris] of colorEntries) {
    parts.push(
      `<triangles count="${tris.length}" material="mat_${colorIndex}"><input semantic="VERTEX" source="#vertices" offset="0"/><input semantic="NORMAL" source="#normals" offset="1"/><p>`,
    )
    const p: string[] = []
    for (const t of tris) {
      const ia = indices[t * 3]
      const ib = indices[t * 3 + 1]
      const ic = indices[t * 3 + 2]
      p.push(`${ia} ${t * 3} ${ib} ${t * 3 + 1} ${ic} ${t * 3 + 2}`)
    }
    parts.push(p.join(' '))
    parts.push('</p></triangles>')
  }
  parts.push('</mesh></geometry>')
  parts.push('</library_geometries>')

  parts.push('<library_visual_scenes><visual_scene id="Scene" name="Scene">')
  parts.push(`<node id="node" name="${escapeXml(name)}"><instance_geometry url="#geometry">`)
  parts.push('<bind_material><technique_common>')
  for (const [colorIndex] of colorEntries) {
    parts.push(`<instance_material symbol="mat_${colorIndex}" target="#mat_${colorIndex}"/>`)
  }
  parts.push('</technique_common></bind_material></instance_geometry></node>')
  parts.push('</visual_scene></library_visual_scenes>')
  parts.push('<scene><instance_visual_scene url="#Scene"/></scene>')
  parts.push('</COLLADA>')
  return encodeUtf8(parts.join('\n'))
}
