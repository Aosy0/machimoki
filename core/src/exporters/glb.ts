import { Document, WebIO } from '@gltf-transform/core'
import type { RawMesh } from '../types.js'
import {
  type MeshExportOptions,
  resolveMeshColors,
  srgbToLinear,
  triangleNormal,
} from './common.js'

/**
 * GLB (glTF 2.0 binary) を生成する。
 * glTF 仕様に合わせて常に Y-up・メートルで出力する（engine 座標は Y-up なので変換しない）。
 * 三角形ごとの色はマテリアル分割（baseColorFactor）で表現する。
 */
export async function exportGLB(
  mesh: RawMesh,
  options: MeshExportOptions = {},
): Promise<Uint8Array> {
  const doc = new Document()
  const buffer = doc.createBuffer()
  const name = options.name ?? 'machimoki'
  const positions = mesh.positions
  const indices = mesh.indices
  const triCount = Math.floor(indices.length / 3)
  const colors = resolveMeshColors(mesh, options.colors)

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

  const scene = doc.createScene(name)
  const node = doc.createNode(name)
  const gltfMesh = doc.createMesh(name)
  const colorEntries = [...groups.entries()].sort((a, b) => a[0] - b[0])

  for (const [colorIndex, tris] of colorEntries) {
    const pos = new Float32Array(tris.length * 9)
    const nor = new Float32Array(tris.length * 9)
    const idx = new Uint32Array(tris.length * 3)
    for (let i = 0; i < tris.length; i++) {
      const t = tris[i]
      const ia = indices[t * 3]
      const ib = indices[t * 3 + 1]
      const ic = indices[t * 3 + 2]
      const normal = triangleNormal(positions, ia, ib, ic)
      for (let k = 0; k < 3; k++) {
        const src = [ia, ib, ic][k] * 3
        const dst = i * 9 + k * 3
        pos[dst] = positions[src]
        pos[dst + 1] = positions[src + 1]
        pos[dst + 2] = positions[src + 2]
        nor[dst] = normal[0]
        nor[dst + 1] = normal[1]
        nor[dst + 2] = normal[2]
        idx[i * 3 + k] = i * 3 + k
      }
    }
    const posAcc = doc.createAccessor().setType('VEC3').setArray(pos).setBuffer(buffer)
    const norAcc = doc.createAccessor().setType('VEC3').setArray(nor).setBuffer(buffer)
    const idxAcc = doc.createAccessor().setType('SCALAR').setArray(idx).setBuffer(buffer)
    const rgb = colors.palette[colorIndex] ?? { r: 255, g: 255, b: 255 }
    const material = doc
      .createMaterial(`color_${colorIndex}`)
      .setBaseColorFactor([srgbToLinear(rgb.r), srgbToLinear(rgb.g), srgbToLinear(rgb.b), 1])
      .setMetallicFactor(0)
      .setRoughnessFactor(0.85)
    const primitive = doc
      .createPrimitive()
      .setAttribute('POSITION', posAcc)
      .setAttribute('NORMAL', norAcc)
      .setIndices(idxAcc)
      .setMaterial(material)
    gltfMesh.addPrimitive(primitive)
  }

  node.setMesh(gltfMesh)
  scene.addChild(node)
  doc.getRoot().setDefaultScene(scene)
  return new WebIO().writeBinary(doc)
}
