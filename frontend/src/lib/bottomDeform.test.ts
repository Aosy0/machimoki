import { describe, expect, it } from 'vitest'
import { bottomDeformTargets, buildBottomFlags } from './bottomDeform'

describe('bottomDeformTargets', () => {
  it('合体メッシュは底面だけを地形厚みの差だけ動かす', () => {
    const [target] = bottomDeformTargets([{ minY: 0, offsetY: 0, bottomY: 0 }], 10, 20, 1000)
    expect(target.partShift).toBe(0)
    expect(target.bottomShift).toBeCloseTo(-10)
    expect(target.bottomY).toBe(0)
  })

  it('分割表示は地面が下がる分だけ底面を持たないパーツも下げる', () => {
    const [frame, buildings] = bottomDeformTargets(
      [
        { minY: 0, offsetY: 0, bottomY: 0 },
        { minY: 0.005, offsetY: -0.005, bottomY: null },
      ],
      10,
      30,
      1000,
    )
    expect(frame.partShift).toBe(0)
    expect(frame.bottomShift).toBeCloseTo(-20)
    expect(buildings.partShift).toBeCloseTo(-20)
    expect(buildings.bottomShift).toBe(0)
  })

  it('厚みが同じならシフトは0', () => {
    const [target] = bottomDeformTargets([{ minY: 0.01, offsetY: 0, bottomY: 0.01 }], 10, 10, 3039)
    expect(target.partShift).toBe(0)
    expect(target.bottomShift).toBe(0)
  })

  it('剛体パーツだけなら何も動かない', () => {
    const [target] = bottomDeformTargets([{ minY: 1, offsetY: 0, bottomY: null }], 10, 40, 1000)
    expect(target).toEqual({ partShift: 0, bottomShift: 0, bottomY: null })
  })
})

describe('buildBottomFlags', () => {
  it('底面の y と一致する頂点だけ1にする', () => {
    const flags = buildBottomFlags(new Float32Array([0, 0, 0, 0, 5e-6, 0, 0, 1e-4, 0]), 0)
    expect(Array.from(flags)).toEqual([1, 1, 0])
  })
})
