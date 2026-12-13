import { describe, expect, it } from 'vitest'
import { Cartesian3, Matrix4, Transforms } from 'cesium'
import { terrainHeightScaleMatrix, type TerrainSampleData } from './solidTerrain'

function makeSample(minTopHeight: number): TerrainSampleData {
  const center = Cartesian3.fromDegrees(139.0, 35.0, 0)
  const centerMatrix = Transforms.eastNorthUpToFixedFrame(center)
  return {
    bounds: { west: 138.99, south: 34.99, east: 139.01, north: 35.01 },
    gridSize: 2,
    centerMatrix,
    inverseCenterMatrix: Matrix4.inverse(centerMatrix, new Matrix4()),
    topLocalPositions: [],
    topEcefValues: new Float64Array(0),
    minTopHeight,
    indices: new Uint32Array(0),
    isFallback: false,
    samplingLevel: null,
  }
}

describe('terrainHeightScaleMatrix', () => {
  it('最低点を基点に高さだけを倍率分に広げる', () => {
    const sample = makeSample(10)
    const local = new Cartesian3(100, -50, 30)
    const world = Matrix4.multiplyByPoint(sample.centerMatrix, local, new Cartesian3())
    const scaled = Matrix4.multiplyByPoint(
      terrainHeightScaleMatrix(sample, 3),
      world,
      new Cartesian3(),
    )
    const back = Matrix4.multiplyByPoint(sample.inverseCenterMatrix, scaled, new Cartesian3())
    expect(back.x).toBeCloseTo(100, 6)
    expect(back.y).toBeCloseTo(-50, 6)
    expect(back.z).toBeCloseTo(70, 6)
  })

  it('倍率1では恒等変換', () => {
    const sample = makeSample(-5)
    const world = Cartesian3.fromDegrees(139.0, 35.0, 100)
    const scaled = Matrix4.multiplyByPoint(
      terrainHeightScaleMatrix(sample, 1),
      world,
      new Cartesian3(),
    )
    expect(scaled.x).toBeCloseTo(world.x, 6)
    expect(scaled.y).toBeCloseTo(world.y, 6)
    expect(scaled.z).toBeCloseTo(world.z, 6)
  })
})
