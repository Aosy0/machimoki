import { describe, expect, it } from 'vitest'

import { createSectionSlicer } from '../src/sectionSlicer.js'
import type { RawMesh } from '../src/types.js'
import { createCubeMesh } from './fixtures.js'

function translateX(mesh: RawMesh, dx: number): RawMesh {
  const positions = new Float32Array(mesh.positions.length)
  for (let i = 0; i < mesh.positions.length; i += 3) {
    positions[i] = mesh.positions[i] + dx
    positions[i + 1] = mesh.positions[i + 1]
    positions[i + 2] = mesh.positions[i + 2]
  }
  return { positions, indices: mesh.indices }
}

/**
 * キャップを y-z 平面で見た符号付き面積（法線の x 成分に相当）。
 * keep='min' は +x、keep='max' は -x を向く。
 */
function capSignedAreaX(mesh: RawMesh): number {
  const pos = mesh.positions
  const idx = mesh.indices
  let area = 0
  for (let i = 0; i < idx.length; i += 3) {
    const a = idx[i] * 3
    const b = idx[i + 1] * 3
    const c = idx[i + 2] * 3
    area +=
      ((pos[b + 1] - pos[a + 1]) * (pos[c + 2] - pos[a + 2]) -
        (pos[b + 2] - pos[a + 2]) * (pos[c + 1] - pos[a + 1])) /
      2
  }
  return area
}

describe('createSectionSlicer', () => {
  it('cuts at a relative position and returns the cross-section cap', async () => {
    const slicer = await createSectionSlicer([createCubeMesh()])
    try {
      const [cap] = slicer.slice(0.25, 'min')
      expect(cap).not.toBeNull()
      // キャップは切断平面 x=0.25 上にあり、断面積は 1（1x1 の立方体）。
      for (let i = 0; i < cap!.positions.length; i += 3) {
        expect(cap!.positions[i]).toBeCloseTo(0.25, 6)
      }
      expect(Math.abs(capSignedAreaX(cap!))).toBeCloseTo(1, 5)
    } finally {
      slicer.dispose()
    }
  })

  it('winds the cap normal toward the removed side', async () => {
    const slicer = await createSectionSlicer([createCubeMesh()])
    try {
      // keep='min' は残す側が -x なので、切断面の法線は +x（面積 +1）。
      expect(capSignedAreaX(slicer.slice(0.5, 'min')[0]!)).toBeCloseTo(1, 5)
      // keep='max' は残す側が +x なので、法線は -x（面積 -1）。
      expect(capSignedAreaX(slicer.slice(0.5, 'max')[0]!)).toBeCloseTo(-1, 5)
    } finally {
      slicer.dispose()
    }
  })

  it('returns null when the kept side is empty', async () => {
    const slicer = await createSectionSlicer([createCubeMesh()])
    try {
      expect(slicer.slice(0, 'min')).toEqual([null])
      expect(slicer.slice(1, 'max')).toEqual([null])
    } finally {
      slicer.dispose()
    }
  })

  it('cuts each part at its own X range', async () => {
    const slicer = await createSectionSlicer([createCubeMesh(), translateX(createCubeMesh(), 2)])
    try {
      const [first, second] = slicer.slice(0.5, 'min')
      // 各パーツの X 範囲の中央で切れている（2つ目は +2 平行移動している）。
      expect(first!.positions[0]).toBeCloseTo(0.5, 6)
      expect(second!.positions[0]).toBeCloseTo(2.5, 6)
      expect(Math.abs(capSignedAreaX(first!))).toBeCloseTo(1, 5)
      expect(Math.abs(capSignedAreaX(second!))).toBeCloseTo(1, 5)
    } finally {
      slicer.dispose()
    }
  })

  it('throws after dispose', async () => {
    const slicer = await createSectionSlicer([createCubeMesh()])
    slicer.dispose()
    expect(() => slicer.slice(0.5, 'min')).toThrow()
  })
})