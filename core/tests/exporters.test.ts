import { describe, expect, it } from 'vitest'

import { serializeMeshFormat } from '../src/exporters/index.js'
import { buildPrintableModelFromMeshes } from '../src/pipelineUtils.js'
import { parseExportBody } from '../src/api/server.js'
import type { ExportOptions, RawMesh } from '../src/types.js'
import { createBoxBuilding, createTerrainSlab } from './fixtures.js'

const COLORS = {
  palette: ['#ff0000', '#00ff00'],
  perTriangle: new Uint8Array(12).map((_, i) => i % 2),
}

function createBoxMesh(): RawMesh {
  const positions = new Float32Array([
    0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0,
    0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1,
  ])
  const indices = new Uint32Array([
    4, 5, 6, 4, 6, 7,
    0, 2, 1, 0, 3, 2,
    0, 7, 3, 0, 4, 7,
    1, 2, 6, 1, 6, 5,
    3, 6, 2, 3, 7, 6,
    0, 1, 5, 0, 5, 4,
  ])
  return { positions, indices }
}

const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes)

const bounds = { west: 139.689, south: 35.689, east: 139.691, north: 35.691 }

function baseOptions(format: ExportOptions['format']): ExportOptions {
  return {
    terrainThickness: 10,
    flattenBottom: true,
    format,
    scale: 0.001,
    openBottom: true,
    shellThickness: 2,
    hollowBuildings: false,
    splitAtGround: false,
    upAxis: 'z-up',
  }
}

describe('mesh exporters', () => {
  it('exports GLB with materials and all triangles', async () => {
    const bytes = await serializeMeshFormat('glb', createBoxMesh(), { colors: COLORS })
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    expect(view.getUint32(0, true)).toBe(0x46546c67)
    expect(view.getUint32(4, true)).toBe(2)
    expect(view.getUint32(8, true)).toBe(bytes.length)
    expect(view.getUint32(16, true)).toBe(0x4e4f534a)
    const jsonLen = view.getUint32(12, true)
    const gltf = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + jsonLen)))
    expect(gltf.asset.version).toBe('2.0')
    expect(gltf.materials).toHaveLength(2)
    expect(gltf.meshes[0].primitives).toHaveLength(2)
    const indicesCount = gltf.meshes[0].primitives.reduce(
      (sum: number, p: { indices: number }) => sum + gltf.accessors[p.indices].count,
      0,
    )
    expect(indicesCount).toBe(36)
    expect(gltf.materials[0].pbrMetallicRoughness.baseColorFactor).toEqual([1, 0, 0, 1])
    expect(gltf.materials[1].pbrMetallicRoughness.baseColorFactor).toEqual([0, 1, 0, 1])
  })

  it('exports binary FBX 7.4', async () => {
    const bytes = await serializeMeshFormat('fbx', createBoxMesh(), { colors: COLORS })
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    expect(text(bytes.subarray(0, 20))).toBe('Kaydara FBX Binary  ')
    expect(view.getUint32(23, true)).toBe(7400)
    const raw = text(bytes)
    expect(raw).toContain('Geometry')
    expect(raw).toContain('color_0')
    expect(raw).toContain('color_1')
  })

  it('exports OBJ geometry with normals', async () => {
    const out = text(await serializeMeshFormat('obj', createBoxMesh(), { colors: COLORS }))
    expect(out.match(/^v /gm)).toHaveLength(8)
    expect(out.match(/^vn /gm)).toHaveLength(12)
    expect(out.match(/^f /gm)).toHaveLength(12)
    expect(out).toContain('s off')
  })

  it('exports COLLADA 1.4.1 with material primitives', async () => {
    const out = text(await serializeMeshFormat('dae', createBoxMesh(), { colors: COLORS }))
    expect(out).toContain('<COLLADA xmlns="http://www.collada.org/2005/11/COLLADASchema" version="1.4.1">')
    expect(out).toContain('<up_axis>Z_UP</up_axis>')
    expect(out.match(/<triangles count="6" material="mat_0">/g)).toHaveLength(1)
    expect(out.match(/<triangles count="6" material="mat_1">/g)).toHaveLength(1)
    expect(out.match(/<effect id=/g)).toHaveLength(2)
    expect(out).not.toContain('NaN')
  })

  it('exports binary PLY with per-triangle colors', async () => {
    const bytes = await serializeMeshFormat('ply', createBoxMesh(), { colors: COLORS })
    const header = [
      'ply',
      'format binary_little_endian 1.0',
      'comment machimoki',
      'element vertex 36',
      'property float x',
      'property float y',
      'property float z',
      'property float nx',
      'property float ny',
      'property float nz',
      'property uchar red',
      'property uchar green',
      'property uchar blue',
      'element face 12',
      'property list uchar int vertex_indices',
      'end_header',
      '',
    ].join('\n')
    const headerBytes = new TextEncoder().encode(header)
    expect(text(bytes.subarray(0, headerBytes.length))).toBe(header)
    expect(bytes.length).toBe(headerBytes.length + 36 * 27 + 12 * 13)
    expect(bytes[headerBytes.length + 24]).toBe(255)
    expect(bytes[headerBytes.length + 25]).toBe(0)
    expect(bytes[headerBytes.length + 26]).toBe(0)
  })

  it('exports DXF R12 3DFACE with colored layers', async () => {
    const out = text(await serializeMeshFormat('dxf', createBoxMesh(), { colors: COLORS }))
    expect(out.startsWith('0\nSECTION\n2\nHEADER')).toBe(true)
    expect(out).toContain('9\n$ACADVER\n1\nAC1009')
    expect(out.match(/^3DFACE$/gm)).toHaveLength(12)
    expect(out).toContain('MACHIMOKI_0')
    expect(out).toContain('MACHIMOKI_1')
  })

  it('exports IFC4 with valid GlobalIds and local placements', async () => {
    const out = text(await serializeMeshFormat('ifc', createBoxMesh(), { colors: COLORS }))
    expect(out.startsWith('ISO-10303-21;')).toBe(true)
    expect(out).toContain("FILE_SCHEMA(('IFC4'));")
    expect(out).toContain('IFCTRIANGULATEDFACESET(')
    expect(out).toContain('IFCLOCALPLACEMENT($,')
    expect(out.match(/^#\d+=IFCTRIANGULATEDFACESET\(/gm)).toHaveLength(1)
    expect(out.match(/IFCBUILDINGELEMENTPROXY\(/g)).toHaveLength(1)
    const guids = [...out.matchAll(/^#\d+=IFC\w+\('([^']+)'/gm)].map((m) => m[1])
    expect(guids).toHaveLength(9)
    for (const guid of guids) {
      expect(guid).toMatch(/^[0-3][0-9A-Za-z_$]{21}$/)
    }
    expect(new Set(guids).size).toBe(guids.length)
    expect(out).toMatch(/IFCTRIANGULATEDFACESET\([^;]+/g)
  })

  it('exports STEP AP214 with consistent references', async () => {
    const out = text(await serializeMeshFormat('step', createBoxMesh(), { colors: COLORS }))
    expect(out.startsWith('ISO-10303-21;')).toBe(true)
    expect(out.trimEnd().endsWith('END-ISO-10303-21;')).toBe(true)
    expect(out).toContain('AUTOMOTIVE_DESIGN')
    expect(out).toContain('FACETED_BREP')
    expect(out).toContain('CLOSED_SHELL')
    expect(out.match(/=FACE_SURFACE\(/g)).toHaveLength(12)
    const defined = new Set([...out.matchAll(/^#(\d+)=/gm)].map((m) => m[1]))
    for (const match of out.matchAll(/#(\d+)/g)) {
      expect(defined.has(match[1])).toBe(true)
    }
  })
})

describe('mesh export pipeline and request validation', () => {
  it('serializes every new mesh format through buildPrintableModelFromMeshes', async () => {
    const slab = createTerrainSlab(8, 20, 0, -10)
    const building = await createBoxBuilding(0, 0, 8, 8, -0.3, 10)
    const formats = ['glb', 'fbx', 'obj', 'dae', 'ply', 'dxf', 'ifc', 'step'] as const
    for (const format of formats) {
      const result = await buildPrintableModelFromMeshes(
        [building],
        slab,
        bounds,
        baseOptions(format),
      )
      expect(result.buffer.length).toBeGreaterThan(100)
      expect(result.split).toBeUndefined()
    }
  })

  it('rejects splitAtGround for mesh export formats', async () => {
    const slab = createTerrainSlab(8, 20, 0, -10)
    const building = await createBoxBuilding(0, 0, 8, 8, -0.3, 10)
    await expect(
      buildPrintableModelFromMeshes(
        [building],
        slab,
        bounds,
        { ...baseOptions('glb'), splitAtGround: true },
      ),
    ).rejects.toThrow('分割は glb 形式では未対応です')
  })

  it('parseExportBody accepts new formats and rejects splitAtGround for them', () => {
    const body = {
      bounds,
      terrainThickness: 10,
      flattenBottom: true,
      format: 'glb',
    }
    const parsed = parseExportBody(body)
    expect(parsed.ok).toBe(true)
    if (parsed.ok) expect(parsed.value.options.format).toBe('glb')

    const split = parseExportBody({ ...body, splitAtGround: true })
    expect(split.ok).toBe(false)
    if (!split.ok) expect(split.error).toContain('splitAtGround is not supported for .glb')
  })
})
