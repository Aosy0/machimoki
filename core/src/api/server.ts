/**
 * machimoki HTTP API server.
 *
 * Endpoints:
 *   POST /api/export  -> binary 3MF/STL model
 *   POST /api/validate -> JSON ValidationResult
 */

import { Hono } from 'hono'
import { cors } from 'hono/cors'
import { serve, ServerType } from '@hono/node-server'
import { pathToFileURL } from 'node:url'
import { buildPrintableModel, exportMachimoki } from '../pipeline.js'
import { validateMesh } from '../validate.js'
import { DEFAULT_SHELL_THICKNESS_MM } from '../pipelineUtils.js'
import { MIN_FRAME_HEIGHT_MM } from '../frameSplit.js'
import { hasMiterBase, hasMiterWall } from '../frameSplitConstants.js'
import { Bounds, ExportFormat, ExportOptions, Lod } from '../types.js'
import { exportExtension, exportMimeType, isMeshExportFormat } from '../exporters/common.js'
import type {
  EngravingAlign,
  EngravingFace,
  EngravingLine,
  EngravingOptions,
} from '../engraving/types.js'
import { ENGRAVING_ALIGNS, ENGRAVING_FACES, defaultEngravingOptions } from '../engraving/types.js'
import { configureNodeEngravingFont } from '../engraving/nodeFont.js'

const app = new Hono()

app.use('*', cors())

app.get('/', (c) => c.text('machimoki API'))

app.post('/api/export', async (c) => {
  let body: unknown
  try {
    body = await c.req.json()
  } catch {
    return c.json({ error: 'Invalid JSON body' }, 400)
  }

  const parseResult = parseExportBody(body)
  if (!parseResult.ok) {
    return c.json({ error: parseResult.error }, 400)
  }

  const { bounds, options } = parseResult.value

  // 刻印が有効なときだけ同梱フォント（core/assets/MPLUS1p-Bold.ttf）を読み込む。
  if (options.engraving?.enabled) {
    configureNodeEngravingFont()
  }

  try {
    if (options.format === 'machimoki') {
      const { buffer, modelBuffer, modelFormat, warnings } = await exportMachimoki(bounds, options)
      const mimeType = modelFormat === 'stl' ? 'model/stl' : 'model/3mf'
      const validation = await validateMesh(modelBuffer, mimeType)

      if (validation.status === 'fail') {
        return c.json({ error: 'Validation failed', warnings, validation }, 422)
      }

      return new Response(buffer as unknown as BodyInit, {
        headers: {
          'Content-Type': 'application/octet-stream',
          'Content-Disposition': 'attachment; filename="model.machimoki"',
          'X-Validation-Status': validation.status,
        },
      })
    }

    const { buffer, warnings, split } = await buildPrintableModel(bounds, options)

    if (options.splitAtGround) {
      if (!split) {
        return c.json({ error: '分割モデルが返りませんでした', warnings }, 500)
      }
      const partMimeType = options.format === 'stl' ? 'model/stl' : 'model/3mf'
      const [baseValidation, buildingsValidation] = await Promise.all([
        validateMesh(split.base, partMimeType),
        validateMesh(split.buildings, partMimeType),
      ])
      if (baseValidation.status === 'fail' || buildingsValidation.status === 'fail') {
        const part = baseValidation.status === 'fail' ? 'base' : 'buildings'
        return c.json(
          {
            error: 'Validation failed',
            part,
            warnings,
            validation: { base: baseValidation, buildings: buildingsValidation },
          },
          422,
        )
      }
      const status =
        baseValidation.status === 'warning' || buildingsValidation.status === 'warning'
          ? 'warning'
          : 'pass'
      return new Response(buffer as unknown as BodyInit, {
        headers: {
          'Content-Type': 'application/zip',
          'Content-Disposition': 'attachment; filename="model_split.zip"',
          'X-Validation-Status': status,
        },
      })
    }

    if (isMeshExportFormat(options.format)) {
      return new Response(buffer as unknown as BodyInit, {
        headers: {
          'Content-Type': exportMimeType(options.format),
          'Content-Disposition': `attachment; filename="model.${exportExtension(options.format)}"`,
          'X-Validation-Status': 'skipped',
        },
      })
    }

    const mimeType = options.format === 'stl' ? 'model/stl' : 'model/3mf'
    const validation = await validateMesh(buffer, mimeType)

    if (validation.status === 'fail') {
      return c.json({ error: 'Validation failed', warnings, validation }, 422)
    }

    const extension = options.format === 'stl' ? 'stl' : '3mf'
    return new Response(buffer as unknown as BodyInit, {
      headers: {
        'Content-Type': 'application/octet-stream',
        'Content-Disposition': `attachment; filename="model.${extension}"`,
        'X-Validation-Status': validation.status,
      },
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    console.error('[api/export] 500', message, error instanceof Error ? error.stack : '')
    return c.json({ error: message }, 500)
  }
})

app.post('/api/validate', async (c) => {
  let file: File | undefined
  try {
    const body = await c.req.parseBody({ all: false })
    const uploaded = body.file
    if (uploaded instanceof File) {
      file = uploaded
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return c.json({ error: `Failed to parse multipart body: ${message}` }, 400)
  }

  if (!file) {
    return c.json({ error: 'Missing file field' }, 400)
  }

  const mimeType = detectMimeType(file.name)
  if (!mimeType) {
    return c.json({ error: `Unsupported file extension: ${file.name}` }, 400)
  }

  try {
    const arrayBuffer = await file.arrayBuffer()
    const buffer = new Uint8Array(arrayBuffer)
    const result = await validateMesh(buffer, mimeType)
    return c.json(result)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return c.json({ error: message }, 500)
  }
})

interface ParseSuccess {
  ok: true
  value: { bounds: Bounds; options: ExportOptions }
}

interface ParseFailure {
  ok: false
  error: string
}

/**
 * POST /api/export のリクエストボディを検証し、bounds と ExportOptions に変換する。
 * テスト用に export している（サーバー起動なしでパースだけ検証できる）。
 */
export function parseExportBody(body: unknown): ParseSuccess | ParseFailure {
  if (typeof body !== 'object' || body === null) {
    return { ok: false, error: 'Request body must be an object' }
  }

  const record = body as Record<string, unknown>

  const bounds = parseBounds(record.bounds)
  if (!bounds) {
    return { ok: false, error: 'Missing or invalid bounds' }
  }

  const terrainThickness = parseNumber(record.terrainThickness)
  if (terrainThickness === null || terrainThickness <= 0) {
    return { ok: false, error: 'Missing or invalid terrainThickness' }
  }

  const flattenBottom = typeof record.flattenBottom === 'boolean' ? record.flattenBottom : true
  const reflectActualElevation =
    typeof record.reflectActualElevation === 'boolean' ? record.reflectActualElevation : false
  const format = parseFormat(record.format) ?? '3mf'
  const machimokiModelFormat = parseMachimokiModelFormat(record.machimokiModelFormat)
  if (machimokiModelFormat === null) {
    return { ok: false, error: 'Invalid machimokiModelFormat' }
  }
  const lod = parseLod(record.lod) ?? 'lod1'
  const includeTerrain = typeof record.includeTerrain === 'boolean' ? record.includeTerrain : true
  const buildingColor = parseColor(record.buildingColor)
  const terrainColor = parseColor(record.terrainColor)
  const upAxis = parseUpAxis(record.upAxis) ?? 'z-up'
  const scaleParsed = parseNumber(record.scale)
  const scale = scaleParsed !== null && scaleParsed > 0 ? scaleParsed : 1
  const includeSpanningBuildings =
    typeof record.includeSpanningBuildings === 'boolean' ? record.includeSpanningBuildings : false
  const openBottom = typeof record.openBottom === 'boolean' ? record.openBottom : false
  const hollowBuildings =
    typeof record.hollowBuildings === 'boolean' ? record.hollowBuildings : true

  let shellThickness: number | undefined
  if (record.shellThickness !== undefined) {
    const parsed = parseNumber(record.shellThickness)
    if (parsed === null || parsed <= 0) {
      return { ok: false, error: 'Invalid shellThickness' }
    }
    if (openBottom && parsed >= terrainThickness) {
      return {
        ok: false,
        error: 'Invalid shellThickness: must be smaller than terrainThickness',
      }
    }
    shellThickness = parsed
  }

  const splitAtGround = typeof record.splitAtGround === 'boolean' ? record.splitAtGround : false
  if (splitAtGround) {
    if (format === 'machimoki') {
      return { ok: false, error: 'splitAtGround is not supported for .machimoki' }
    }
    if (isMeshExportFormat(format)) {
      return { ok: false, error: `splitAtGround is not supported for .${format}` }
    }
    if (!includeTerrain) {
      return { ok: false, error: 'splitAtGround requires includeTerrain' }
    }
    if (!openBottom) {
      return { ok: false, error: 'splitAtGround requires openBottom' }
    }
    const resolvedShell = shellThickness ?? DEFAULT_SHELL_THICKNESS_MM
    if (terrainThickness - resolvedShell < MIN_FRAME_HEIGHT_MM) {
      return {
        ok: false,
        error:
          `Invalid thickness: terrainThickness must be at least shellThickness + ` +
          `${MIN_FRAME_HEIGHT_MM}mm`,
      }
    }
    if (!hasMiterWall(terrainThickness, resolvedShell)) {
      return {
        ok: false,
        error: 'Invalid thickness: terrainThickness must be greater than shellThickness * 1.9',
      }
    }
    if (!hasMiterBase(terrainThickness, resolvedShell)) {
      return {
        ok: false,
        error:
          'Invalid thickness: terrainThickness must be greater than ' +
          'shellThickness * 1.9 + 0.2mm',
      }
    }
  }

  let pickPoints: Array<{ lon: number; lat: number }> | undefined
  if (record.pickPoints !== undefined) {
    const parsed = parsePickPoints(record.pickPoints)
    if (!parsed) {
      return { ok: false, error: 'Invalid pickPoints' }
    }
    pickPoints = parsed.length > 0 ? parsed : undefined
  }

  let excludedGmlIds: string[] | undefined
  if (record.excludedGmlIds !== undefined) {
    const parsed = parseExcludedGmlIds(record.excludedGmlIds)
    if (parsed === null) {
      return { ok: false, error: 'Invalid excludedGmlIds' }
    }
    excludedGmlIds = parsed
  }

  let terrainGridSize: number | undefined
  if (record.terrainGridSize !== undefined) {
    const parsed = parseNumber(record.terrainGridSize)
    if (parsed === null || !Number.isInteger(parsed) || parsed < 4 || parsed > 512) {
      return { ok: false, error: 'Invalid terrainGridSize' }
    }
    terrainGridSize = parsed
  }

  let engraving: EngravingOptions | undefined
  if (record.engraving !== undefined) {
    const parsed = parseEngravingOptions(record.engraving)
    if ('error' in parsed) {
      return { ok: false, error: parsed.error }
    }
    engraving = parsed.value
  }

  const options: ExportOptions = {
    terrainThickness,
    flattenBottom,
    reflectActualElevation,
    format,
    machimokiModelFormat,
    lod,
    includeTerrain,
    buildingColor,
    terrainColor,
    upAxis,
    scale,
    includeSpanningBuildings,
    openBottom,
    shellThickness,
    hollowBuildings,
    splitAtGround,
    pickPoints,
    excludedGmlIds,
    terrainGridSize,
    engraving,
  }

  return { ok: true, value: { bounds, options } }
}

function parseBounds(value: unknown): Bounds | null {
  if (typeof value !== 'object' || value === null) return null
  const record = value as Record<string, unknown>
  const west = parseNumber(record.west)
  const south = parseNumber(record.south)
  const east = parseNumber(record.east)
  const north = parseNumber(record.north)

  if (west === null || south === null || east === null || north === null) {
    return null
  }
  if (west >= east || south >= north) {
    return null
  }

  return { west, south, east, north }
}

function parseNumber(value: unknown): number | null {
  if (typeof value === 'number' && !Number.isNaN(value)) return value
  if (typeof value === 'string') {
    const parsed = Number(value)
    return Number.isNaN(parsed) ? null : parsed
  }
  return null
}

function parseFormat(value: unknown): ExportFormat | null {
  if (typeof value !== 'string') return null
  const lower = value.toLowerCase()
  if (lower === '3mf' || lower === 'stl' || lower === 'machimoki' || isMeshExportFormat(lower)) {
    return lower
  }
  return null
}

function parseMachimokiModelFormat(value: unknown): '3mf' | 'stl' | null | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string') return null
  const lower = value.toLowerCase()
  if (lower === '3mf' || lower === 'stl') return lower
  return null
}

function parseLod(value: unknown): Lod | null {
  if (typeof value !== 'string') return null
  const lower = value.toLowerCase()
  if (lower === 'lod1' || lower === 'lod2' || lower === 'lod3' || lower === 'lod4') return lower
  return null
}

function parseUpAxis(value: unknown): 'z-up' | 'y-up' | null {
  if (typeof value !== 'string') return null
  const lower = value.toLowerCase()
  if (lower === 'z-up' || lower === 'y-up') return lower
  return null
}

function parseColor(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  if (!/^#[0-9a-fA-F]{6}$/.test(value)) return undefined
  return value
}

function parsePickPoints(value: unknown): Array<{ lon: number; lat: number }> | null {
  if (!Array.isArray(value)) return null
  const points: Array<{ lon: number; lat: number }> = []
  for (const item of value) {
    if (typeof item !== 'object' || item === null) return null
    const record = item as Record<string, unknown>
    const lon = parseNumber(record.lon)
    const lat = parseNumber(record.lat)
    if (lon === null || lat === null) return null
    if (lon < -180 || lon > 180 || lat < -90 || lat > 90) return null
    points.push({ lon, lat })
  }
  return points
}

const MAX_EXCLUDED_GMLIDS = 10000

function parseExcludedGmlIds(value: unknown): string[] | null | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value)) return null
  if (value.length === 0) return undefined
  if (value.length > MAX_EXCLUDED_GMLIDS) return null
  if (!value.every((item) => typeof item === 'string')) return null
  return value as string[]
}

function parseEngravingNumber(label: string, value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`Invalid engraving.${label}: expected a finite number`)
  }
  return value
}

function parseEngravingFace(value: unknown): EngravingFace {
  if (typeof value === 'string' && (ENGRAVING_FACES as readonly string[]).includes(value)) {
    return value as EngravingFace
  }
  throw new Error(
    `Invalid engraving.face: ${String(value)}. Expected one of ${ENGRAVING_FACES.join(', ')}`,
  )
}

function parseEngravingAlign(value: unknown): EngravingAlign {
  if (typeof value === 'string' && (ENGRAVING_ALIGNS as readonly string[]).includes(value)) {
    return value as EngravingAlign
  }
  throw new Error(
    `Invalid engraving.align: ${String(value)}. Expected one of ${ENGRAVING_ALIGNS.join(', ')}`,
  )
}

function parseEngravingLine(value: unknown, index: number): EngravingLine {
  const label = `lines[${index}]`
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`Invalid engraving.${label}: expected an object`)
  }
  const record = value as Record<string, unknown>
  if (typeof record.id !== 'string') {
    throw new Error(`Invalid engraving.${label}.id: expected a string`)
  }
  if (typeof record.text !== 'string') {
    throw new Error(`Invalid engraving.${label}.text: expected a string`)
  }
  const sizeMm = parseEngravingNumber(`${label}.sizeMm`, record.sizeMm)
  if (sizeMm <= 0) {
    throw new Error(`Invalid engraving.${label}.sizeMm: expected a number > 0`)
  }
  if (record.auto !== undefined && typeof record.auto !== 'boolean') {
    throw new Error(`Invalid engraving.${label}.auto: expected a boolean`)
  }
  const line: EngravingLine = { id: record.id, text: record.text, sizeMm }
  if (record.auto !== undefined) line.auto = record.auto as boolean
  return line
}

/**
 * `engraving` を defaultEngravingOptions() にマージして検証する。
 * enabled は JSON で明示しない限り false（既定値）。
 */
function mergeEngravingOptions(input: unknown): EngravingOptions {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new Error('Invalid engraving: expected an object')
  }
  const record = input as Record<string, unknown>
  const defaults = defaultEngravingOptions()
  const options: EngravingOptions = { ...defaults, printProfile: { ...defaults.printProfile } }

  if (record.enabled !== undefined) {
    if (typeof record.enabled !== 'boolean') {
      throw new Error('Invalid engraving.enabled: expected a boolean')
    }
    options.enabled = record.enabled
  }
  if (record.face !== undefined) {
    options.face = parseEngravingFace(record.face)
  }
  if (record.centerX !== undefined) {
    options.centerX = parseEngravingNumber('centerX', record.centerX)
  }
  if (record.centerY !== undefined) {
    options.centerY = parseEngravingNumber('centerY', record.centerY)
  }
  if (record.lineGapMm !== undefined) {
    const lineGapMm = parseEngravingNumber('lineGapMm', record.lineGapMm)
    if (lineGapMm < 0) {
      throw new Error('Invalid engraving.lineGapMm: expected a number >= 0')
    }
    options.lineGapMm = lineGapMm
  }
  if (record.align !== undefined) {
    options.align = parseEngravingAlign(record.align)
  }
  if (record.depthMm !== undefined) {
    const depthMm = parseEngravingNumber('depthMm', record.depthMm)
    if (depthMm <= 0) {
      throw new Error('Invalid engraving.depthMm: expected a number > 0')
    }
    options.depthMm = depthMm
  }
  if (record.wrap !== undefined) {
    if (typeof record.wrap !== 'boolean') {
      throw new Error('Invalid engraving.wrap: expected a boolean')
    }
    options.wrap = record.wrap
  }
  if (record.lines !== undefined) {
    if (!Array.isArray(record.lines)) {
      throw new Error('Invalid engraving.lines: expected an array')
    }
    options.lines = record.lines.map((line, index) => parseEngravingLine(line, index))
  }
  if (record.printProfile !== undefined) {
    if (
      typeof record.printProfile !== 'object' ||
      record.printProfile === null ||
      Array.isArray(record.printProfile)
    ) {
      throw new Error('Invalid engraving.printProfile: expected an object')
    }
    const profile = record.printProfile as Record<string, unknown>
    const nozzleMm =
      profile.nozzleMm === undefined
        ? defaults.printProfile.nozzleMm
        : parseEngravingNumber('printProfile.nozzleMm', profile.nozzleMm)
    const layerHeightMm =
      profile.layerHeightMm === undefined
        ? defaults.printProfile.layerHeightMm
        : parseEngravingNumber('printProfile.layerHeightMm', profile.layerHeightMm)
    if (nozzleMm <= 0) {
      throw new Error('Invalid engraving.printProfile.nozzleMm: expected a number > 0')
    }
    if (layerHeightMm <= 0) {
      throw new Error('Invalid engraving.printProfile.layerHeightMm: expected a number > 0')
    }
    options.printProfile = { nozzleMm, layerHeightMm }
  }
  return options
}

function parseEngravingOptions(value: unknown): { value: EngravingOptions } | { error: string } {
  try {
    return { value: mergeEngravingOptions(value) }
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) }
  }
}

function detectMimeType(fileName: string): string | null {
  const lower = fileName.toLowerCase()
  if (lower.endsWith('.3mf')) return 'model/3mf'
  if (lower.endsWith('.stl')) return 'model/stl'
  return null
}

export function createServer(port?: number): ServerType {
  const resolvedPort = port ?? (Number(process.env.PORT) || 3000)
  return serve({ fetch: app.fetch, port: resolvedPort })
}

function isMainModule(): boolean {
  try {
    return import.meta.url === pathToFileURL(process.argv[1]).href
  } catch {
    return false
  }
}

if (isMainModule()) {
  const port = Number(process.env.PORT) || 3000
  createServer(port)
  console.error(`machimoki API server listening on port ${port}`)
}

export { app }
