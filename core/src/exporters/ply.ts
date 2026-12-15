import type { RawMesh } from '../types.js'
import {
  type MeshExportOptions,
  encodeUtf8,
  positionsForUpAxis,
  resolveMeshColors,
  triangleNormal,
} from './common.js'

/**
 * PLY（binary_little_endian 1.0）。三角形ごとに頂点を複製し、
 * フラット法線と頂点色（uchar RGB）を持たせる。Blender / CloudCompare / MeshLab で読める。
 */
export function exportPLY(mesh: RawMesh, options: MeshExportOptions = {}): Uint8Array {
  const upAxis = options.upAxis ?? 'z-up'
  const positions = positionsForUpAxis(mesh.positions, upAxis)
  const indices = mesh.indices
  const triCount = Math.floor(indices.length / 3)
  const colors = resolveMeshColors(mesh, options.colors)
  const header = [
    'ply',
    'format binary_little_endian 1.0',
    `comment machimoki`,
    `element vertex ${triCount * 3}`,
    'property float x',
    'property float y',
    'property float z',
    'property float nx',
    'property float ny',
    'property float nz',
    'property uchar red',
    'property uchar green',
    'property uchar blue',
    `element face ${triCount}`,
    'property list uchar int vertex_indices',
    'end_header',
    '',
  ].join('\n')
  const headerBytes = encodeUtf8(header)
  const vertexBytes = triCount * 3 * (6 * 4 + 3)
  const faceBytes = triCount * (1 + 3 * 4)
  const out = new Uint8Array(headerBytes.length + vertexBytes + faceBytes)
  out.set(headerBytes, 0)
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength)
  let offset = headerBytes.length
  let vertexIndex = 0
  const writeVertex = (
    vi: number,
    normal: [number, number, number],
    r: number,
    g: number,
    b: number,
  ) => {
    view.setFloat32(offset, positions[vi * 3], true)
    view.setFloat32(offset + 4, positions[vi * 3 + 1], true)
    view.setFloat32(offset + 8, positions[vi * 3 + 2], true)
    view.setFloat32(offset + 12, normal[0], true)
    view.setFloat32(offset + 16, normal[1], true)
    view.setFloat32(offset + 20, normal[2], true)
    out[offset + 24] = r
    out[offset + 25] = g
    out[offset + 26] = b
    offset += 27
  }
  for (let t = 0; t < triCount; t++) {
    const ia = indices[t * 3]
    const ib = indices[t * 3 + 1]
    const ic = indices[t * 3 + 2]
    const n = triangleNormal(positions, ia, ib, ic)
    const color = colors.colorAt(t)
    const triIndices = [ia, ib, ic]
    for (const vi of triIndices) {
      writeVertex(vi, n, color.r, color.g, color.b)
      vertexIndex++
    }
  }
  for (let t = 0; t < triCount; t++) {
    out[offset] = 3
    view.setInt32(offset + 1, t * 3, true)
    view.setInt32(offset + 5, t * 3 + 1, true)
    view.setInt32(offset + 9, t * 3 + 2, true)
    offset += 13
  }
  void vertexIndex
  return out
}
