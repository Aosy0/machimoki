import { describe, expect, it } from 'vitest'
import { splitConnectedComponents, weldVertices } from '../src/buildingCapper.js'
import type { RawMesh } from '../src/types.js'
import { getRustPreprocess } from '../src/wasm/preprocess.js'

function boxSoup(cx: number): RawMesh {
  const corners = [
    cx, 0, 0, cx + 1, 0, 0, cx + 1, 1, 0, cx, 1, 0,
    cx, 0, 1, cx + 1, 0, 1, cx + 1, 1, 1, cx, 1, 1,
  ]
  const tri = [4, 5, 6, 4, 6, 7, 0, 2, 1, 0, 3, 2, 0, 7, 3, 0, 4, 7,
    1, 2, 6, 1, 6, 5, 3, 6, 2, 3, 7, 6, 0, 1, 5, 0, 5, 4]
  const positions = new Float32Array(tri.length * 3)
  for (let i = 0; i < tri.length; i++) {
    positions[i * 3] = corners[tri[i] * 3]
    positions[i * 3 + 1] = corners[tri[i] * 3 + 1]
    positions[i * 3 + 2] = corners[tri[i] * 3 + 2]
  }
  return { positions, indices: new Uint32Array(tri.map((_, i) => i)) }
}

function expectSame(a: Float32Array | Uint32Array, b: Float32Array | Uint32Array): void {
  expect(Array.from(a)).toEqual(Array.from(b))
}

describe('WASM mesh preprocess', () => {
  it('matches the JS weld + split output', async () => {
    process.env.MACHIMOKI_PREPROCESS = 'rust'
    const rust = await getRustPreprocess()
    expect(rust).not.toBeNull()

    for (let n = 0; n < 10; n++) {
      const mesh = boxSoup(n * 3)
      const js = splitConnectedComponents(weldVertices(mesh))
      const wasm = rust!.weldAndSplit(mesh)

      expect(wasm).toHaveLength(js.length)
      for (let i = 0; i < js.length; i++) {
        expectSame(wasm[i].positions, js[i].positions)
        expectSame(wasm[i].indices, js[i].indices)
      }
    }
  })

  it('matches the JS traversal on non-manifold and degenerate triangles', async () => {
    process.env.MACHIMOKI_PREPROCESS = 'rust'
    const rust = await getRustPreprocess()
    expect(rust).not.toBeNull()

    // Triangle order, a non-manifold edge (0-1 used by three triangles), a
    // degenerate triangle, and an unused vertex all exercise traversal order.
    const mesh: RawMesh = {
      positions: new Float32Array([
        0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0, 2, 0, 0, 2, 0, 0, 2, 1, 0, 9, 9, 9,
      ]),
      indices: new Uint32Array([0, 1, 2, 1, 3, 2, 0, 1, 4, 4, 0, 1, 5, 5, 6]),
    }
    const js = splitConnectedComponents(weldVertices(mesh))
    const wasm = rust!.weldAndSplit(mesh)

    expect(wasm).toHaveLength(js.length)
    for (let i = 0; i < js.length; i++) {
      expectSame(wasm[i].positions, js[i].positions)
      expectSame(wasm[i].indices, js[i].indices)
    }
  })

  it('emits each triangle once when coincident faces share all edges', async () => {
    process.env.MACHIMOKI_PREPROCESS = 'rust'
    const rust = await getRustPreprocess()
    expect(rust).not.toBeNull()

    // The two faces share every edge, so a naive BFS queues the neighbour
    // three times in one step and emits duplicate triangles.
    const mesh: RawMesh = {
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0]),
      indices: new Uint32Array([0, 1, 2, 1, 3, 2, 0, 1, 3, 3, 0, 1]),
    }
    const js = splitConnectedComponents(weldVertices(mesh))
    const wasm = rust!.weldAndSplit(mesh)
    const countTriangles = (parts: RawMesh[]) =>
      parts.reduce((total, part) => total + part.indices.length / 3, 0)

    expect(js).toHaveLength(1)
    expect(wasm).toHaveLength(1)
    expect(countTriangles(js)).toBe(4)
    expect(countTriangles(wasm)).toBe(4)
    expectSame(wasm[0].indices, js[0].indices)
  })
})
