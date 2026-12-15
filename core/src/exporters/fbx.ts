import type { RawMesh } from '../types.js'
import {
  type MeshExportOptions,
  positionsForUpAxis,
  resolveMeshColors,
  srgbToLinear,
  triangleNormal,
} from './common.js'

type FbxProperty =
  | { type: 'S'; value: string }
  | { type: 'I'; value: number }
  | { type: 'L'; value: bigint }
  | { type: 'C'; value: boolean }
  | { type: 'D'; value: number }
  | { type: 'd'; value: Float64Array }
  | { type: 'i'; value: Int32Array }
  | { type: 'l'; value: BigInt64Array }
  | { type: 'f'; value: Float32Array }
  | { type: 'R'; value: Uint8Array }

interface FbxNode {
  name: string
  props: FbxProperty[]
  children: FbxNode[]
}

const n = (name: string, props: FbxProperty[] = [], children: FbxNode[] = []): FbxNode => ({
  name,
  props,
  children,
})

const encoder = new TextEncoder()

function stringBytes(value: string): Uint8Array {
  return encoder.encode(value)
}

function propertySize(prop: FbxProperty): number {
  switch (prop.type) {
    case 'S': {
      const bytes = stringBytes(prop.value)
      return 1 + 4 + bytes.length
    }
    case 'I':
      return 1 + 4
    case 'L':
      return 1 + 8
    case 'C':
      return 1 + 1
    case 'D':
      return 1 + 8
    case 'd':
      return 1 + 4 + 4 + 4 + prop.value.length * 8
    case 'i':
      return 1 + 4 + 4 + 4 + prop.value.length * 4
    case 'l':
      return 1 + 4 + 4 + 4 + prop.value.length * 8
    case 'f':
      return 1 + 4 + 4 + 4 + prop.value.length * 4
    case 'R':
      return 1 + 4 + prop.value.length
  }
}

function nodeSize(node: FbxNode): number {
  const nameLength = stringBytes(node.name).length
  let propsSize = 0
  for (const prop of node.props) propsSize += propertySize(prop)
  let childrenSize = 0
  for (const child of node.children) childrenSize += nodeSize(child)
  return 4 + 4 + 4 + 1 + nameLength + propsSize + childrenSize + (node.children.length > 0 ? 13 : 0)
}

class ByteWriter {
  chunks: Uint8Array[] = []
  offset = 0

  bytes(data: Uint8Array): void {
    this.chunks.push(data)
    this.offset += data.length
  }

  u8(value: number): void {
    this.bytes(new Uint8Array([value & 0xff]))
  }

  u32(value: number): void {
    const buf = new Uint8Array(4)
    new DataView(buf.buffer).setUint32(0, value >>> 0, true)
    this.bytes(buf)
  }

  i32(value: number): void {
    const buf = new Uint8Array(4)
    new DataView(buf.buffer).setInt32(0, value | 0, true)
    this.bytes(buf)
  }

  i64(value: bigint): void {
    const buf = new Uint8Array(8)
    new DataView(buf.buffer).setBigInt64(0, value, true)
    this.bytes(buf)
  }

  f64(value: number): void {
    const buf = new Uint8Array(8)
    new DataView(buf.buffer).setFloat64(0, value, true)
    this.bytes(buf)
  }

  f32(value: number): void {
    const buf = new Uint8Array(4)
    new DataView(buf.buffer).setFloat32(0, value, true)
    this.bytes(buf)
  }

  zeros(count: number): void {
    this.bytes(new Uint8Array(count))
  }
}

function writeProperty(writer: ByteWriter, prop: FbxProperty): void {
  switch (prop.type) {
    case 'S': {
      const bytes = stringBytes(prop.value)
      writer.u8(0x53) // 'S'
      writer.u32(bytes.length)
      writer.bytes(bytes)
      return
    }
    case 'I':
      writer.u8(0x49) // 'I'
      writer.i32(prop.value)
      return
    case 'L':
      writer.u8(0x4c) // 'L'
      writer.i64(prop.value)
      return
    case 'C':
      writer.u8(0x43) // 'C'
      writer.u8(prop.value ? 1 : 0)
      return
    case 'D':
      writer.u8(0x44) // 'D'
      writer.f64(prop.value)
      return
    case 'd': {
      writer.u8(0x64) // 'd'
      writer.u32(prop.value.length)
      writer.u32(0)
      writer.u32(prop.value.length * 8)
      const buf = new Uint8Array(prop.value.length * 8)
      const view = new DataView(buf.buffer)
      for (let i = 0; i < prop.value.length; i++) {
        view.setFloat64(i * 8, prop.value[i], true)
      }
      writer.bytes(buf)
      return
    }
    case 'i': {
      writer.u8(0x69) // 'i'
      writer.u32(prop.value.length)
      writer.u32(0)
      writer.u32(prop.value.length * 4)
      const buf = new Uint8Array(prop.value.length * 4)
      const view = new DataView(buf.buffer)
      for (let i = 0; i < prop.value.length; i++) {
        view.setInt32(i * 4, prop.value[i], true)
      }
      writer.bytes(buf)
      return
    }
    case 'l': {
      writer.u8(0x6c) // 'l'
      writer.u32(prop.value.length)
      writer.u32(0)
      writer.u32(prop.value.length * 8)
      const buf = new Uint8Array(prop.value.length * 8)
      const view = new DataView(buf.buffer)
      for (let i = 0; i < prop.value.length; i++) {
        view.setBigInt64(i * 8, prop.value[i], true)
      }
      writer.bytes(buf)
      return
    }
    case 'f': {
      writer.u8(0x66) // 'f'
      writer.u32(prop.value.length)
      writer.u32(0)
      writer.u32(prop.value.length * 4)
      const buf = new Uint8Array(prop.value.length * 4)
      const view = new DataView(buf.buffer)
      for (let i = 0; i < prop.value.length; i++) {
        view.setFloat32(i * 4, prop.value[i], true)
      }
      writer.bytes(buf)
      return
    }
    case 'R': {
      writer.u8(0x52) // 'R'
      writer.u32(prop.value.length)
      writer.bytes(prop.value)
      return
    }
  }
}

function writeNode(writer: ByteWriter, node: FbxNode, startOffset: number): void {
  const nameBytes = stringBytes(node.name)
  let propsSize = 0
  for (const prop of node.props) propsSize += propertySize(prop)
  const endOffset = startOffset + nodeSize(node)
  writer.u32(endOffset)
  writer.u32(node.props.length)
  writer.u32(propsSize)
  writer.u8(nameBytes.length)
  writer.bytes(nameBytes)
  for (const prop of node.props) writeProperty(writer, prop)
  for (const child of node.children) {
    const childStart = writer.offset
    writeNode(writer, child, childStart)
  }
  if (node.children.length > 0) writer.zeros(13)
}

function propP(
  name: string,
  typeName: string,
  label: string,
  flags: string,
  values: FbxProperty[] = [],
): FbxNode {
  return n('P', [
    { type: 'S', value: name },
    { type: 'S', value: typeName },
    { type: 'S', value: label },
    { type: 'S', value: flags },
    ...values,
  ])
}

/**
 * FBX 7.4 binary を生成する。Blender / Unity / Maya などで読み込める。
 * メートル単位（UnitScaleFactor=100）、選択した up-axis を GlobalSettings に記録する。
 */
export function exportFBX(mesh: RawMesh, options: MeshExportOptions = {}): Uint8Array {
  const upAxis = options.upAxis ?? 'z-up'
  const positions = positionsForUpAxis(mesh.positions, upAxis)
  const indices = mesh.indices
  const triCount = Math.floor(indices.length / 3)
  const colors = resolveMeshColors(mesh, options.colors)
  const name = options.name ?? 'machimoki'

  const vertexCount = Math.floor(positions.length / 3)
  const vertices = new Float64Array(vertexCount * 3)
  for (let i = 0; i < vertices.length; i++) vertices[i] = positions[i]

  const polygonIndex = new Int32Array(triCount * 3)
  const normals = new Float64Array(triCount * 9)
  const materialByPolygon = new Int32Array(triCount)
  const usedColors = new Set<number>()
  for (let t = 0; t < triCount; t++) {
    const ia = indices[t * 3]
    const ib = indices[t * 3 + 1]
    const ic = indices[t * 3 + 2]
    polygonIndex[t * 3] = ia
    polygonIndex[t * 3 + 1] = ib
    polygonIndex[t * 3 + 2] = -ic - 1
    const normal = triangleNormal(positions, ia, ib, ic)
    for (let k = 0; k < 3; k++) {
      const base = (t * 3 + k) * 3
      normals[base] = normal[0]
      normals[base + 1] = normal[1]
      normals[base + 2] = normal[2]
    }
    const raw = colors.perTriangle ? (colors.perTriangle[t] ?? 0) : 0
    const key = raw < colors.palette.length ? raw : 0
    usedColors.add(key)
    materialByPolygon[t] = key
  }
  const materialIndices = [...usedColors].sort((a, b) => a - b)

  const geometryId = 100000n
  const modelId = 200000n
  const materialBaseId = 300000n
  const documentId = 9000000n

  const upCode = upAxis === 'y-up' ? 1 : 2
  const frontCode = upAxis === 'y-up' ? 2 : 1

  const objects: FbxNode[] = []

  objects.push(
    n(
      'Geometry',
      [
        { type: 'L', value: geometryId },
        { type: 'S', value: `${name}\0\x01Geometry` },
        { type: 'S', value: 'Mesh' },
      ],
      [
        n('Properties70'),
        n('GeometryVersion', [{ type: 'I', value: 124 }]),
        n('Vertices', [{ type: 'd', value: vertices }]),
        n('PolygonVertexIndex', [{ type: 'i', value: polygonIndex }]),
        n(
          'LayerElementNormal',
          [],
          [
            n('Version', [{ type: 'I', value: 101 }]),
            n('Name', [{ type: 'S', value: '' }]),
            n('MappingInformationType', [{ type: 'S', value: 'ByPolygonVertex' }]),
            n('ReferenceInformationType', [{ type: 'S', value: 'Direct' }]),
            n('Normals', [{ type: 'd', value: normals }]),
          ],
        ),
        n(
          'LayerElementMaterial',
          [],
          [
            n('Version', [{ type: 'I', value: 101 }]),
            n('Name', [{ type: 'S', value: '' }]),
            n('MappingInformationType', [
              { type: 'S', value: materialIndices.length === 1 ? 'AllSame' : 'ByPolygon' },
            ]),
            n('ReferenceInformationType', [{ type: 'S', value: 'IndexToDirect' }]),
            n('Materials', [
              {
                type: 'i',
                value: materialIndices.length === 1 ? new Int32Array([0]) : materialByPolygon,
              },
            ]),
          ],
        ),
        n(
          'Layer',
          [],
          [
            n('Version', [{ type: 'I', value: 100 }]),
            n(
              'LayerElement',
              [],
              [
                n('Type', [{ type: 'S', value: 'LayerElementNormal' }]),
                n('TypedIndex', [{ type: 'I', value: 0 }]),
              ],
            ),
            n(
              'LayerElement',
              [],
              [
                n('Type', [{ type: 'S', value: 'LayerElementMaterial' }]),
                n('TypedIndex', [{ type: 'I', value: 0 }]),
              ],
            ),
          ],
        ),
      ],
    ),
  )

  objects.push(
    n(
      'Model',
      [
        { type: 'L', value: modelId },
        { type: 'S', value: `${name}\0\x01Model` },
        { type: 'S', value: 'Mesh' },
      ],
      [
        n('Version', [{ type: 'I', value: 232 }]),
        n(
          'Properties70',
          [],
          [
            propP('Lcl Translation', 'Lcl Translation', '', 'A', [
              { type: 'D', value: 0 },
              { type: 'D', value: 0 },
              { type: 'D', value: 0 },
            ]),
            propP('Lcl Rotation', 'Lcl Rotation', '', 'A', [
              { type: 'D', value: 0 },
              { type: 'D', value: 0 },
              { type: 'D', value: 0 },
            ]),
            propP('Lcl Scaling', 'Lcl Scaling', '', 'A', [
              { type: 'D', value: 1 },
              { type: 'D', value: 1 },
              { type: 'D', value: 1 },
            ]),
            propP('DefaultAttributeIndex', 'int', 'Integer', '', [{ type: 'I', value: 0 }]),
            propP('InheritType', 'enum', '', '', [{ type: 'I', value: 1 }]),
          ],
        ),
        n('MultiLayer', [{ type: 'I', value: 0 }]),
        n('MultiTake', [{ type: 'I', value: 0 }]),
        n('Shading', [{ type: 'C', value: true }]),
        n('Culling', [{ type: 'S', value: 'CullingOff' }]),
      ],
    ),
  )

  for (const colorIndex of materialIndices) {
    const rgb = colors.palette[colorIndex] ?? { r: 255, g: 255, b: 255 }
    const r = srgbToLinear(rgb.r)
    const g = srgbToLinear(rgb.g)
    const b = srgbToLinear(rgb.b)
    objects.push(
      n(
        'Material',
        [
          { type: 'L', value: materialBaseId + BigInt(colorIndex) },
          { type: 'S', value: `color_${colorIndex}\0\x01Material` },
          { type: 'S', value: '' },
        ],
        [
          n('Version', [{ type: 'I', value: 102 }]),
          n('ShadingModel', [{ type: 'S', value: 'Phong' }]),
          n('MultiLayer', [{ type: 'I', value: 0 }]),
          n(
            'Properties70',
            [],
            [
              propP('DiffuseColor', 'Color', '', 'A', [
                { type: 'D', value: r },
                { type: 'D', value: g },
                { type: 'D', value: b },
              ]),
              propP('EmissiveColor', 'Color', '', 'A', [
                { type: 'D', value: 0 },
                { type: 'D', value: 0 },
                { type: 'D', value: 0 },
              ]),
              propP('EmissiveFactor', 'Number', '', 'A', [{ type: 'D', value: 1 }]),
              propP('AmbientColor', 'Color', '', 'A', [
                { type: 'D', value: 0 },
                { type: 'D', value: 0 },
                { type: 'D', value: 0 },
              ]),
              propP('AmbientFactor', 'Number', '', 'A', [{ type: 'D', value: 1 }]),
              propP('SpecularColor', 'Color', '', 'A', [
                { type: 'D', value: 0.2 },
                { type: 'D', value: 0.2 },
                { type: 'D', value: 0.2 },
              ]),
              propP('SpecularFactor', 'Number', '', 'A', [{ type: 'D', value: 1 }]),
              propP('Shininess', 'Number', '', 'A', [{ type: 'D', value: 20 }]),
              propP('ShininessExponent', 'Number', '', 'A', [{ type: 'D', value: 20 }]),
              propP('TransparencyFactor', 'Number', '', 'A', [{ type: 'D', value: 0 }]),
              propP('Opacity', 'Number', '', 'A', [{ type: 'D', value: 1 }]),
            ],
          ),
        ],
      ),
    )
  }

  const connections: FbxNode[] = [
    n('C', [
      { type: 'S', value: 'OO' },
      { type: 'L', value: geometryId },
      { type: 'L', value: modelId },
    ]),
  ]
  for (const colorIndex of materialIndices) {
    connections.push(
      n('C', [
        { type: 'S', value: 'OO' },
        { type: 'L', value: materialBaseId + BigInt(colorIndex) },
        { type: 'L', value: modelId },
      ]),
    )
  }
  connections.push(
    n('C', [
      { type: 'S', value: 'OO' },
      { type: 'L', value: modelId },
      { type: 'L', value: 0n },
    ]),
  )

  const objectType = (type: string, count: number): FbxNode =>
    n('ObjectType', [{ type: 'S', value: type }], [n('Count', [{ type: 'I', value: count }])])

  const topNodes: FbxNode[] = [
    n(
      'FBXHeaderExtension',
      [],
      [
        n('FBXHeaderVersion', [{ type: 'I', value: 1003 }]),
        n('FBXVersion', [{ type: 'I', value: 7400 }]),
        n('Creator', [{ type: 'S', value: 'machimoki' }]),
        n(
          'CreationTimeStamp',
          [],
          [
            n('Version', [{ type: 'I', value: 1000 }]),
            n('Year', [{ type: 'I', value: 2026 }]),
            n('Month', [{ type: 'I', value: 1 }]),
            n('Day', [{ type: 'I', value: 1 }]),
            n('Hour', [{ type: 'I', value: 0 }]),
            n('Minute', [{ type: 'I', value: 0 }]),
            n('Second', [{ type: 'I', value: 0 }]),
            n('Millisecond', [{ type: 'I', value: 0 }]),
          ],
        ),
      ],
    ),
    n(
      'GlobalSettings',
      [],
      [
        n('Version', [{ type: 'I', value: 1000 }]),
        n(
          'Properties70',
          [],
          [
            propP('UpAxis', 'int', 'Integer', '', [{ type: 'I', value: upCode }]),
            propP('UpAxisSign', 'int', 'Integer', '', [{ type: 'I', value: 1 }]),
            propP('FrontAxis', 'int', 'Integer', '', [{ type: 'I', value: frontCode }]),
            propP('FrontAxisSign', 'int', 'Integer', '', [{ type: 'I', value: 1 }]),
            propP('CoordAxis', 'int', 'Integer', '', [{ type: 'I', value: 0 }]),
            propP('CoordAxisSign', 'int', 'Integer', '', [{ type: 'I', value: 1 }]),
            propP('OriginalUpAxis', 'int', 'Integer', '', [{ type: 'I', value: -1 }]),
            propP('OriginalUpAxisSign', 'int', 'Integer', '', [{ type: 'I', value: 1 }]),
            propP('UnitScaleFactor', 'double', 'Number', '', [{ type: 'D', value: 100 }]),
            propP('OriginalUnitScaleFactor', 'double', 'Number', '', [{ type: 'D', value: 100 }]),
            propP('AmbientColor', 'ColorRGB', 'Color', '', [
              { type: 'D', value: 0 },
              { type: 'D', value: 0 },
              { type: 'D', value: 0 },
            ]),
            propP('TimeMode', 'enum', '', '', [{ type: 'I', value: 11 }]),
            propP('TimeSpanStart', 'KTime', 'Time', '', [{ type: 'L', value: 0n }]),
            propP('TimeSpanStop', 'KTime', 'Time', '', [{ type: 'L', value: 46186158000n }]),
            propP('CustomFrameRate', 'double', 'Number', '', [{ type: 'D', value: 24 }]),
          ],
        ),
      ],
    ),
    n(
      'Documents',
      [],
      [
        n('Count', [{ type: 'I', value: 1 }]),
        n(
          'Document',
          [
            { type: 'L', value: documentId },
            { type: 'S', value: '' },
            { type: 'S', value: 'Scene' },
          ],
          [
            n(
              'Properties70',
              [],
              [
                propP('SourceObject', 'object', '', ''),
                propP('ActiveAnimStackName', 'KString', '', '', [{ type: 'S', value: 'Take 001' }]),
              ],
            ),
            n('RootNode', [{ type: 'L', value: 0n }]),
          ],
        ),
      ],
    ),
    n('References'),
    n(
      'Definitions',
      [],
      [
        n('Version', [{ type: 'I', value: 100 }]),
        n('Count', [{ type: 'I', value: 3 + materialIndices.length }]),
        objectType('GlobalSettings', 1),
        objectType('Geometry', 1),
        objectType('Model', 1),
        objectType('Material', materialIndices.length),
      ],
    ),
    n('Objects', [], objects),
    n('Connections', [], connections),
    n('Takes', [], [n('Current', [{ type: 'S', value: '' }])]),
  ]

  const writer = new ByteWriter()
  writer.bytes(
    new Uint8Array([
      0x4b, 0x61, 0x79, 0x64, 0x61, 0x72, 0x61, 0x20, 0x46, 0x42, 0x58, 0x20, 0x42, 0x69, 0x6e,
      0x61, 0x72, 0x79, 0x20, 0x20, 0x00, 0x1a, 0x00,
    ]),
  )
  writer.u32(7400)
  for (const node of topNodes) {
    const start = writer.offset
    writeNode(writer, node, start)
  }
  writer.zeros(13)

  let total = 0
  for (const chunk of writer.chunks) total += chunk.length
  const out = new Uint8Array(total)
  let offset = 0
  for (const chunk of writer.chunks) {
    out.set(chunk, offset)
    offset += chunk.length
  }
  return out
}
