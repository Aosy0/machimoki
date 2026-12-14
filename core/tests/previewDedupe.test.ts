import { describe, expect, it } from 'vitest'

import { dedupeCoincidentTriangles } from '../src/previewDedupe.js'

const square = (reverse = false): Float32Array =>
  new Float32Array([
    0, 0, 0,
    1, 0, 0,
    0, 1, 0,
    0, 0, 0,
    1, 0, 0,
    0, 1, 0,
    0, 0, 1,
    1, 0, 1,
    0, 1, 1,
  ])

describe('dedupeCoincidentTriangles', () => {
  it('drops one of two coincident triangles with the same winding', () => {
    const shellDirs = new Float32Array(9)
    const mesh = {
      positions: square(),
      indices: new Uint32Array([0, 1, 2, 3, 4, 5, 6, 7, 8]),
      shellDirs,
    }
    const deduped = dedupeCoincidentTriangles(mesh)
    expect(Array.from(deduped.indices)).toEqual([0, 1, 2, 6, 7, 8])
    expect(deduped.shellDirs).toBe(shellDirs)
  })

  it('keeps opposite-facing triangles', () => {
    const mesh = {
      positions: square(),
      indices: new Uint32Array([0, 1, 2, 5, 4, 3]),
    }
    const deduped = dedupeCoincidentTriangles(mesh)
    expect(deduped.indices.length).toBe(6)
  })
})
