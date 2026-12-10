/**
 * パイプラインのベンチマーク。
 *
 * 合成シーン（箱の建物 + 地形スラブ）を使い、前処理・形状生成・
 * エクスポートの各項目を複数回実行して平均を取る。
 *
 * 使い方:
 *   npx tsx core/scripts/bench-pipeline.ts --label baseline --runs 3 --micro-runs 5
 *   npx tsx core/scripts/bench-pipeline.ts --buildings 3000 --out /tmp/bench.json
 */
import { mkdir, writeFile } from 'node:fs/promises'
import os from 'node:os'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { getManifoldModule } from 'manifold-3d/lib/wasm.js'

import { splitConnectedComponents, weldVertices } from '../src/buildingCapper.js'
import { assignTriangleColors } from '../src/exportColors.js'
import { exportMeshWithTriangleColorsTo3MF, transformForUpAxis } from '../src/manifoldOps.js'
import { buildPrintableGeometryFromMeshes, buildPrintableModelFromMeshes } from '../src/pipelineUtils.js'
import { buildSlabIndices, dedupeComponents } from '../src/pipelineCore.js'
import { writeBinarySTL } from '../src/stlWriter.js'
import type { Bounds, ExportOptions, RawMesh } from '../src/types.js'
import { validateMesh } from '../src/validate.js'
import { getRustPreprocess } from '../src/wasm/preprocess.js'

const BOUNDS: Bounds = {
  west: 139.685,
  south: 35.685,
  east: 139.695,
  north: 35.695,
}

const TERRAIN_GRID = 128
const TERRAIN_SIZE = 1000
const MICRO_BOX_COUNT = 5000

interface Stats {
  meanMs: number
  minMs: number
  maxMs: number
  stddevMs: number
  runsMs: number[]
}

interface Scenario {
  name: string
  category: 'preprocess' | 'pipeline' | 'serialize' | 'validate'
  n: number
  stats: Stats
  timings?: Record<string, Stats>
  meta?: Record<string, unknown>
}

interface BenchResult {
  schemaVersion: 1
  label: string
  generatedAt: string
  environment: Record<string, unknown>
  config: Record<string, unknown>
  scenarios: Scenario[]
}

interface MeasureOptions<T> {
  warmups?: number
  getTimings?: (value: T) => Record<string, number> | undefined
  getMeta?: (value: T) => Record<string, unknown> | undefined
}

function stats(samples: number[]): Stats {
  const mean = samples.reduce((a, b) => a + b, 0) / samples.length
  const variance = samples.reduce((a, b) => a + (b - mean) ** 2, 0) / samples.length
  return {
    meanMs: mean,
    minMs: Math.min(...samples),
    maxMs: Math.max(...samples),
    stddevMs: Math.sqrt(variance),
    runsMs: samples,
  }
}

function aggregateTimings(samples: Record<string, number>[]): Record<string, Stats> {
  const keys = new Set<string>()
  for (const sample of samples) {
    for (const key of Object.keys(sample)) keys.add(key)
  }
  const out: Record<string, Stats> = {}
  for (const key of keys) {
    const values = samples.map((sample) => sample[key]).filter((value) => Number.isFinite(value))
    if (values.length > 0) out[key] = stats(values)
  }
  return out
}

async function measure<T>(
  name: string,
  category: Scenario['category'],
  runs: number,
  fn: () => Promise<T> | T,
  options: MeasureOptions<T> = {},
): Promise<{ scenario: Scenario; last: T }> {
  const warmups = options.warmups ?? 1
  let last: T | undefined
  for (let i = 0; i < warmups; i++) last = await fn()

  const samples: number[] = []
  const timingSamples: Record<string, number>[] = []
  let meta: Record<string, unknown> | undefined
  for (let i = 0; i < runs; i++) {
    const start = performance.now()
    last = await fn()
    samples.push(performance.now() - start)
    const timings = options.getTimings?.(last)
    if (timings) timingSamples.push(timings)
    const currentMeta = options.getMeta?.(last)
    if (currentMeta) meta = currentMeta
  }
  if (last === undefined) throw new Error(name + ': no result')

  return {
    scenario: {
      name,
      category,
      n: runs,
      stats: stats(samples),
      timings: timingSamples.length > 0 ? aggregateTimings(timingSamples) : undefined,
      meta,
    },
    last,
  }
}

/** 1辺 sizeX × sizeZ、高さ yMin..yMax の閉じた箱。soup=true なら未溶接の三角形リスト。 */
function createBoxMesh(
  cx: number,
  cz: number,
  sizeX: number,
  sizeZ: number,
  yMin: number,
  yMax: number,
  soup: boolean,
): RawMesh {
  const x0 = cx - sizeX / 2
  const x1 = cx + sizeX / 2
  const z0 = cz - sizeZ / 2
  const z1 = cz + sizeZ / 2
  const corners = [
    x0, yMin, z0,
    x1, yMin, z0,
    x1, yMax, z0,
    x0, yMax, z0,
    x0, yMin, z1,
    x1, yMin, z1,
    x1, yMax, z1,
    x0, yMax, z1,
  ]
  const triangles = [
    4, 5, 6, 4, 6, 7,
    0, 2, 1, 0, 3, 2,
    0, 7, 3, 0, 4, 7,
    1, 2, 6, 1, 6, 5,
    3, 6, 2, 3, 7, 6,
    0, 1, 5, 0, 5, 4,
  ]

  if (!soup) {
    return {
      positions: new Float32Array(corners),
      indices: new Uint32Array(triangles),
    }
  }

  const positions = new Float32Array(triangles.length * 3)
  const indices = new Uint32Array(triangles.length)
  for (let i = 0; i < triangles.length; i++) {
    const source = triangles[i] * 3
    positions[i * 3] = corners[source]
    positions[i * 3 + 1] = corners[source + 1]
    positions[i * 3 + 2] = corners[source + 2]
    indices[i] = i
  }
  return { positions, indices }
}

function createBuildings(count: number, soup: boolean): RawMesh[] {
  const grid = Math.ceil(Math.sqrt(count))
  const spacing = 28
  const start = -((grid - 1) * spacing) / 2
  const buildings: RawMesh[] = []
  for (let i = 0; i < count; i++) {
    const row = Math.floor(i / grid)
    const col = i % grid
    buildings.push(
      createBoxMesh(start + col * spacing, start + row * spacing, 12, 12, -0.3, 10, soup),
    )
  }
  return buildings
}

function createTerrainSlab(n: number, size: number, topY: number, bottomY: number): RawMesh {
  const positions: number[] = []
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      positions.push(-size / 2 + (size * j) / (n - 1), topY, size / 2 - (size * i) / (n - 1))
    }
  }
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      positions.push(-size / 2 + (size * j) / (n - 1), bottomY, size / 2 - (size * i) / (n - 1))
    }
  }
  return { positions: new Float32Array(positions), indices: buildSlabIndices(n) }
}

function concatMeshes(meshes: RawMesh[]): RawMesh {
  let positionLength = 0
  let indexLength = 0
  for (const mesh of meshes) {
    positionLength += mesh.positions.length
    indexLength += mesh.indices.length
  }
  const positions = new Float32Array(positionLength)
  const indices = new Uint32Array(indexLength)
  let positionOffset = 0
  let indexOffset = 0
  for (const mesh of meshes) {
    positions.set(mesh.positions, positionOffset)
    for (let i = 0; i < mesh.indices.length; i++) indices[indexOffset + i] = mesh.indices[i] + positionOffset / 3
    positionOffset += mesh.positions.length
    indexOffset += mesh.indices.length
  }
  return { positions, indices }
}

function baseOptions(): ExportOptions {
  return {
    terrainThickness: 10,
    flattenBottom: true,
    format: '3mf',
    scale: 0.001,
    includeTerrain: true,
    upAxis: 'y-up',
  }
}

function parseArgs(): {
  label: string
  runs: number
  microRuns: number
  buildings: number
  out: string
  preprocess: 'auto' | 'js' | 'rust'
} {
  const args = process.argv.slice(2)
  const get = (name: string, fallback: string): string => {
    const index = args.indexOf('--' + name)
    return index >= 0 && args[index + 1] ? args[index + 1] : fallback
  }
  const scriptDir = dirname(fileURLToPath(import.meta.url))
  const label = get('label', 'baseline')
  const preprocessArg = get('preprocess', 'auto')
  return {
    label,
    runs: Number(get('runs', '3')),
    microRuns: Number(get('micro-runs', '5')),
    buildings: Number(get('buildings', '1000')),
    out: resolve(get('out', resolve(scriptDir, '..', 'bench-results', label + '.json'))),
    preprocess: preprocessArg === 'js' || preprocessArg === 'rust' ? preprocessArg : 'auto',
  }
}

function printTable(scenarios: Scenario[]): void {
  console.log('')
  console.log('name                                  mean ms     min     max   stddev   n')
  console.log('-'.repeat(78))
  for (const scenario of scenarios) {
    const s = scenario.stats
    console.log(
      scenario.name.padEnd(34) +
        s.meanMs.toFixed(1).padStart(10) +
        s.minMs.toFixed(1).padStart(8) +
        s.maxMs.toFixed(1).padStart(8) +
        s.stddevMs.toFixed(1).padStart(9) +
        String(scenario.n).padStart(4),
    )
  }
  const withTimings = scenarios.filter((scenario) => scenario.timings)
  if (withTimings.length > 0) {
    console.log('')
    console.log('pipeline timings (mean ms)')
    for (const scenario of withTimings) {
      console.log('')
      console.log('[' + scenario.name + ']')
      const entries = Object.entries(scenario.timings ?? {}).sort((a, b) => b[1].meanMs - a[1].meanMs)
      for (const [key, value] of entries) {
        console.log('  ' + key.padEnd(26) + value.meanMs.toFixed(1).padStart(8))
      }
    }
  }
}

async function main(): Promise<void> {
  const debug = process.env.BENCH_DEBUG === '1'
  const step = (message: string) => { if (debug) console.error('[bench] ' + message) }
  step('start')
  const options = parseArgs()
  step('args ' + JSON.stringify(options))
  process.env.MACHIMOKI_PREPROCESS = options.preprocess
  const buildings = createBuildings(options.buildings, true)
  const terrain = createTerrainSlab(TERRAIN_GRID, TERRAIN_SIZE, 0, -10)
  step('fixtures ready')
  const scenarios: Scenario[] = []
  const solidOptions: ExportOptions = { ...baseOptions(), openBottom: false }
  const hollowOptions: ExportOptions = {
    ...baseOptions(),
    openBottom: true,
    shellThickness: 2,
    hollowBuildings: true,
  }

  // Manifold の初期化を計測外で済ませる。
  step('manifold init')
  await getManifoldModule()
  step('manifold ready')

  step('geometry solid')
  const solidGeometry = await measure(
    'pipeline:geometry-solid',
    'pipeline',
    options.runs,
    () => buildPrintableGeometryFromMeshes(buildings, terrain, BOUNDS, solidOptions),
    { warmups: 1, getTimings: (result) => result.timings },
  )
  scenarios.push(solidGeometry.scenario)

  step('geometry hollow')
  const hollowGeometry = await measure(
    'pipeline:geometry-hollow',
    'pipeline',
    options.runs,
    () => buildPrintableGeometryFromMeshes(buildings, terrain, BOUNDS, hollowOptions),
    { warmups: 1, getTimings: (result) => result.timings },
  )
  scenarios.push(hollowGeometry.scenario)

  step('export 3mf solid')
  const export3mfSolid = await measure(
    'pipeline:export-3mf-solid',
    'pipeline',
    options.runs,
    () => buildPrintableModelFromMeshes(buildings, terrain, BOUNDS, solidOptions),
    { warmups: 1, getMeta: (result) => ({ bytes: result.buffer.length, warnings: result.warnings.length }) },
  )
  scenarios.push(export3mfSolid.scenario)

  step('export stl solid')
  const exportStlSolid = await measure(
    'pipeline:export-stl-solid',
    'pipeline',
    options.runs,
    () => buildPrintableModelFromMeshes(buildings, terrain, BOUNDS, { ...solidOptions, format: 'stl' }),
    { warmups: 1, getMeta: (result) => ({ bytes: result.buffer.length, warnings: result.warnings.length }) },
  )
  scenarios.push(exportStlSolid.scenario)

  step('export 3mf hollow')
  const export3mfHollow = await measure(
    'pipeline:export-3mf-hollow',
    'pipeline',
    options.runs,
    () => buildPrintableModelFromMeshes(buildings, terrain, BOUNDS, hollowOptions),
    { warmups: 1, getMeta: (result) => ({ bytes: result.buffer.length, warnings: result.warnings.length }) },
  )
  scenarios.push(export3mfHollow.scenario)

  step('export stl hollow')
  const exportStlHollow = await measure(
    'pipeline:export-stl-hollow',
    'pipeline',
    options.runs,
    () => buildPrintableModelFromMeshes(buildings, terrain, BOUNDS, { ...hollowOptions, format: 'stl' }),
    { warmups: 1, getMeta: (result) => ({ bytes: result.buffer.length, warnings: result.warnings.length }) },
  )
  scenarios.push(exportStlHollow.scenario)

  // 前処理のマイクロベンチ（5000棟を1つの三角形スープにしたもの）。
  step('micro fixtures')
  const microBuildings = createBuildings(MICRO_BOX_COUNT, true)
  const microSoup = concatMeshes(microBuildings)
  step('weld')
  const weld = await measure(
    'preprocess:weld',
    'preprocess',
    options.microRuns,
    () => weldVertices(microSoup),
    { warmups: 1 },
  )
  scenarios.push(weld.scenario)

  step('split')
  const split = await measure(
    'preprocess:split',
    'preprocess',
    options.microRuns,
    () => splitConnectedComponents(weld.last),
    { warmups: 1 },
  )
  scenarios.push(split.scenario)

  const rust = options.preprocess === 'js' ? null : await getRustPreprocess()
  if (rust) {
    step('rust weld')
    const rustWeld = await measure(
      'preprocess:rust-weld',
      'preprocess',
      options.microRuns,
      () => rust.weld(microSoup),
      { warmups: 1 },
    )
    scenarios.push(rustWeld.scenario)

    step('rust split')
    const rustSplit = await measure(
      'preprocess:rust-split',
      'preprocess',
      options.microRuns,
      () => rust.split(rustWeld.last),
      { warmups: 1 },
    )
    scenarios.push(rustSplit.scenario)

    step('rust weld and split')
    const rustWeldAndSplit = await measure(
      'preprocess:rust-weld-and-split',
      'preprocess',
      options.microRuns,
      () => rust.weldAndSplit(microSoup),
      { warmups: 1 },
    )
    scenarios.push(rustWeldAndSplit.scenario)
  }

  step('dedupe')
  const dedupe = await measure(
    'preprocess:dedupe',
    'preprocess',
    options.microRuns,
    () => dedupeComponents(split.last),
    { warmups: 1, getMeta: (components) => ({ components: components.length }) },
  )
  scenarios.push(dedupe.scenario)

  // 最終メッシュを使うシリアライズ・検証のマイクロベンチ。
  step('serialize fixtures')
  const hollowMesh = hollowGeometry.last.mesh
  const hollowTerrain = hollowGeometry.last.terrainMesh
  const colors = assignTriangleColors({
    mesh: hollowMesh,
    terrainMesh: hollowTerrain,
    scale: 0.001,
    colors: {
      terrain: '#ffffff',
      building: '#d9d2c7',
      bridge: '#8fa3ad',
      road: '#7d7d7d',
    },
  })
  step('assign colors')
  const colorBench = await measure(
    'serialize:assign-colors',
    'serialize',
    options.microRuns,
    () => assignTriangleColors({
      mesh: hollowMesh,
      terrainMesh: hollowTerrain,
      scale: 0.001,
      colors: {
        terrain: '#ffffff',
        building: '#d9d2c7',
        bridge: '#8fa3ad',
        road: '#7d7d7d',
      },
    }),
    { warmups: 1, getMeta: (result) => ({ triangles: result.perTriangle.length }) },
  )
  scenarios.push(colorBench.scenario)

  step('3mf')
  const threeMf = await measure(
    'serialize:3mf',
    'serialize',
    options.microRuns,
    () => exportMeshWithTriangleColorsTo3MF(hollowMesh, colors, 'y-up'),
    { warmups: 1, getMeta: (buffer) => ({ bytes: buffer.length }) },
  )
  scenarios.push(threeMf.scenario)

  step('stl')
  const stl = await measure(
    'serialize:stl',
    'serialize',
    options.microRuns,
    () => writeBinarySTL(hollowMesh),
    { warmups: 1, getMeta: (buffer) => ({ bytes: buffer.length }) },
  )
  scenarios.push(stl.scenario)

  step('up-axis')
  const transform = await measure(
    'serialize:up-axis',
    'serialize',
    options.microRuns,
    () => transformForUpAxis(hollowMesh.positions, 'y-up'),
    { warmups: 1, getMeta: (positions) => ({ vertices: positions.length / 3 }) },
  )
  scenarios.push(transform.scenario)

  step('validate')
  const validate = await measure(
    'validate:stl',
    'validate',
    options.runs,
    () => validateMesh(stl.last, 'model/stl'),
    {
      warmups: 1,
      getMeta: (result) => ({
        status: result.status,
        numTri: result.numTri,
        numShells: result.numShells,
        open_edges: result.open_edges,
        non_manifold_edges: result.non_manifold_edges,
        self_intersections: result.self_intersections,
      }),
    },
  )
  scenarios.push(validate.scenario)

  const result: BenchResult = {
    schemaVersion: 1,
    label: options.label,
    generatedAt: new Date().toISOString(),
    environment: {
      platform: os.platform(),
      arch: os.arch(),
      release: os.release(),
      node: process.version,
      cpu: os.cpus()[0]?.model ?? 'unknown',
      cpuCount: os.cpus().length,
      totalMemoryGb: Math.round((os.totalmem() / 1e9) * 10) / 10,
    },
    config: {
      buildings: options.buildings,
      microBoxes: MICRO_BOX_COUNT,
      terrainGrid: TERRAIN_GRID,
      terrainSize: TERRAIN_SIZE,
      runs: options.runs,
      microRuns: options.microRuns,
      buildingSoup: true,
      preprocess: options.preprocess,
    },
    scenarios,
  }

  await mkdir(dirname(options.out), { recursive: true })
  await writeFile(options.out, JSON.stringify(result, null, 2) + '\n', 'utf8')
  printTable(scenarios)
  console.log('')
  console.log('JSON: ' + options.out)
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
