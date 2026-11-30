/**
 * 空洞面の移動方向（プレビューのシェル厚みライブ変形が使う shellDirs）の検証。
 * 向きの符号を間違えると厚くしたとき空洞が広がって見えるため、面ごとに固定する。
 */
import { describe, expect, it } from 'vitest'
import { getManifoldModule } from 'manifold-3d/lib/wasm.js'

import { buildPrintableGeometryFromMeshes } from '../src/pipelineUtils.js'
import {
  createManifoldFromMeshWithId,
  reserveVoidId,
  voidSurfaceDirections,
} from '../src/manifoldOps.js'
import type { Bounds, ExportOptions } from '../src/types.js'
import { createBoxBuilding, createTerrainSlab } from './fixtures.js'

function boxMesh(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number) {
  const positions = new Float32Array([
    x0, y0, z0, x1, y0, z0, x1, y1, z0, x0, y1, z0, x0, y0, z1, x1, y0, z1, x1, y1, z1, x0, y1, z1,
  ])
  const indices = new Uint32Array([
    4, 5, 6, 4, 6, 7, 0, 2, 1, 0, 3, 2, 0, 7, 3, 0, 4, 7, 1, 2, 6, 1, 6, 5, 3, 6, 2, 3, 7, 6, 0, 1, 5,
    0, 5, 4,
  ])
  return { positions, indices }
}

/** 指定した位置の頂点に入っている移動方向を返す。 */
function dirAt(
  mesh: { positions: Float32Array; dirs: Float32Array },
  x: number,
  y: number,
  z: number,
): [number, number, number] {
  for (let i = 0; i < mesh.positions.length; i += 3) {
    if (
      Math.abs(mesh.positions[i] - x) < 1e-6 &&
      Math.abs(mesh.positions[i + 1] - y) < 1e-6 &&
      Math.abs(mesh.positions[i + 2] - z) < 1e-6
    ) {
      return [mesh.dirs[i], mesh.dirs[i + 1], mesh.dirs[i + 2]]
    }
  }
  throw new Error(`頂点が見つかりません: ${x},${y},${z}`)
}

describe('voidSurfaceDirections', () => {
  it('moves the hollow surfaces inwards as the shell gets thicker', async () => {
    const wasm = await getManifoldModule()
    const outer = boxMesh(0, 0, 0, 10, 10, 10)
    const outerManifold = new wasm.Manifold(
      new wasm.Mesh({ numProp: 3, vertProperties: outer.positions, triVerts: outer.indices }),
    )
    const voidId = await reserveVoidId()
    const cavity = await createManifoldFromMeshWithId(boxMesh(2, 2, 2, 8, 8, 8), voidId)
    const hollow = outerManifold.subtract(cavity)
    const raw = hollow.getMesh()
    const dirs = voidSurfaceDirections(raw, voidId)
    expect(dirs).not.toBeNull()
    const marked = { positions: raw.vertProperties, dirs: dirs! }

    // 外側（材料の外面）の頂点は動かない。
    expect(dirAt(marked, 0, 0, 0)).toEqual([0, 0, 0])
    expect(dirAt(marked, 10, 10, 10)).toEqual([0, 0, 0])
    // 空洞の隅は、接している3面の法線の和になる（90°の正確なマイター）。
    // 厚くすると空洞は内側へ縮む: 西壁 +x / 床 +y / 南壁 +z。
    expect(dirAt(marked, 2, 2, 2)).toEqual([1, 1, 1])
    expect(dirAt(marked, 8, 8, 8)).toEqual([-1, -1, -1])
    expect(dirAt(marked, 2, 8, 2)).toEqual([1, -1, 1])
    expect(dirAt(marked, 8, 2, 8)).toEqual([-1, 1, -1])

    // 空洞面の頂点は8隅だけ。
    let markedCount = 0
    for (let i = 0; i < dirs!.length; i += 3) {
      if (dirs![i] !== 0 || dirs![i + 1] !== 0 || dirs![i + 2] !== 0) markedCount++
    }
    expect(markedCount).toBe(8)

    outerManifold.delete()
    cavity.delete()
    hollow.delete()
  }, 60000)
})

const bounds: Bounds = { west: 139.689, south: 35.689, east: 139.691, north: 35.691 }

function baseOptions(overrides: Partial<ExportOptions>): ExportOptions {
  return {
    terrainThickness: 10,
    flattenBottom: true,
    format: '3mf',
    scale: 0.001,
    openBottom: true,
    shellThickness: 2,
    hollowBuildings: true,
    splitAtGround: true,
    upAxis: 'y-up',
    ...overrides,
  }
}

describe('shellDirs in the printable geometry', () => {
  it('is attached to the merged mesh and both split parts', async () => {
    const slab = createTerrainSlab(8, 20, 0, -10)
    const building = await createBoxBuilding(0, 0, 8, 8, -0.3, 10)
    const result = await buildPrintableGeometryFromMeshes([building], slab, bounds, baseOptions({}))
    const markedCount = (positions: Float32Array, dirs: Float32Array): number => {
      let count = 0
      for (let i = 0; i < positions.length; i += 3) {
        if (dirs[i] !== 0 || dirs[i + 1] !== 0 || dirs[i + 2] !== 0) count++
      }
      return count
    }
    expect(result.mesh.shellDirs).toBeDefined()
    expect(markedCount(result.mesh.positions, result.mesh.shellDirs!)).toBeGreaterThan(0)
    expect(result.split).toBeDefined()
    expect(result.split!.frame.shellDirs).toBeDefined()
    expect(result.split!.buildings.shellDirs).toBeDefined()
    // 地形空洞の内壁は土台側にも残る（底面開口の縁）。
    expect(
      markedCount(result.split!.frame.positions, result.split!.frame.shellDirs!),
    ).toBeGreaterThan(0)
  }, 120000)

  it('has no directions when the model is solid', async () => {
    const slab = createTerrainSlab(8, 20, 0, -10)
    const building = await createBoxBuilding(0, 0, 8, 8, -0.3, 10)
    const result = await buildPrintableGeometryFromMeshes(
      [building],
      slab,
      bounds,
      baseOptions({ openBottom: false, splitAtGround: false }),
    )
    expect(result.mesh.shellDirs).toBeUndefined()
  }, 120000)
})
