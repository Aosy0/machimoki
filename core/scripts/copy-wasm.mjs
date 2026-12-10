import { cp, mkdir } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const from = resolve(here, '../src/wasm/pkg')
const to = resolve(here, '../dist/wasm/pkg')
await mkdir(to, { recursive: true })
await cp(from, to, { recursive: true })
