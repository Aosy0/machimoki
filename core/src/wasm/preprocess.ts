import type { RawMesh } from '../types.js'
import init, { split, weld, weld_and_split } from './pkg/machimoki_mesh_preprocess.js'

interface WasmMesh {
  positions: Float32Array
  indices: Uint32Array
}

export interface RustPreprocess {
  weld(mesh: RawMesh, tolerance?: number): RawMesh
  split(mesh: RawMesh): RawMesh[]
  weldAndSplit(mesh: RawMesh, tolerance?: number): RawMesh[]
}

type ProcessShim = {
  versions?: { node?: string }
  env?: Record<string, string | undefined>
}

function getProcess(): ProcessShim | undefined {
  return (globalThis as { process?: ProcessShim }).process
}

function getMode(): 'auto' | 'js' | 'rust' {
  const env = getProcess()?.env
  const value = env?.MACHIMOKI_PREPROCESS
  if (value === 'js' || value === 'rust') return value
  // Keep unit tests on the mocked JS path unless they opt in explicitly.
  return env?.VITEST ? 'js' : 'auto'
}

function toRawMesh(value: unknown): RawMesh {
  const mesh = value as WasmMesh
  return { positions: mesh.positions, indices: mesh.indices }
}

function toRawMeshes(value: unknown): RawMesh[] {
  return (value as WasmMesh[]).map(toRawMesh)
}

let cached: Promise<RustPreprocess | null> | undefined

async function loadWasm(): Promise<RustPreprocess | null> {
  try {
    if (getProcess()?.versions?.node) {
      // Vite must not try to resolve Node's fs when bundling for the browser.
      const nodeFs = 'node:fs/promises'
      const { readFile } = (await import(
        /* @vite-ignore */ nodeFs
      )) as typeof import('node:fs/promises')
      const bytes = await readFile(
        new URL('./pkg/machimoki_mesh_preprocess_bg.wasm', import.meta.url),
      )
      await init({ module_or_path: bytes })
    } else {
      await init()
    }
    return {
      weld: (mesh, tolerance = 1e-5) =>
        mesh.positions.length === 0
          ? mesh
          : toRawMesh(weld(mesh.positions, mesh.indices, tolerance)),
      split: (mesh) => toRawMeshes(split(mesh.positions, mesh.indices)),
      weldAndSplit: (mesh, tolerance = 1e-5) =>
        mesh.positions.length === 0
          ? []
          : toRawMeshes(weld_and_split(mesh.positions, mesh.indices, tolerance)),
    }
  } catch (error) {
    if (getMode() === 'rust') {
      throw new Error(`Rust preprocess requested but failed to load: ${String(error)}`)
    }
    console.warn('[wasm] mesh preprocess unavailable, using JS fallback:', error)
    return null
  }
}

/**
 * WASM preprocess (weld + split) with a JS fallback.
 * MACHIMOKI_PREPROCESS=js disables it; =rust makes a load failure fatal.
 */
export async function getRustPreprocess(): Promise<RustPreprocess | null> {
  if (getMode() === 'js') return null
  if (!cached) cached = loadWasm()
  return cached
}
