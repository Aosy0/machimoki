import { afterEach, describe, it, vi } from 'vitest'
import assert from 'node:assert/strict'
import {
  detectPreviewQualityTier,
  PREVIEW_QUALITY_PROFILES,
  previewQualityProfile,
  shadowMapSettings,
} from './previewQuality'

describe('previewQuality', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('段階ごとにMSAA・影・解像度が下がる', () => {
    const high = PREVIEW_QUALITY_PROFILES.high
    const medium = PREVIEW_QUALITY_PROFILES.medium
    const low = PREVIEW_QUALITY_PROFILES.low
    assert.ok(high.msaaSamples > medium.msaaSamples)
    assert.ok(medium.msaaSamples > low.msaaSamples)
    assert.ok(high.shadowMapSize > medium.shadowMapSize)
    assert.equal(medium.shadows, true)
    assert.equal(low.shadows, false)
    assert.ok(high.resolutionScale > low.resolutionScale)
    assert.equal(previewQualityProfile('medium'), medium)
  })

  it('マウス主体の端末は高画質', () => {
    vi.stubGlobal('window', {
      matchMedia: () => ({ matches: false }),
      innerWidth: 1280,
    })
    vi.stubGlobal('navigator', { hardwareConcurrency: 8 })
    assert.equal(detectPreviewQualityTier(), 'high')
  })

  it('狭いタッチ端末は軽量、広いタッチ端末は標準', () => {
    vi.stubGlobal('window', {
      matchMedia: () => ({ matches: true }),
      innerWidth: 390,
    })
    vi.stubGlobal('navigator', { hardwareConcurrency: 8, deviceMemory: 8 })
    assert.equal(detectPreviewQualityTier(), 'low')

    vi.stubGlobal('window', {
      matchMedia: () => ({ matches: true }),
      innerWidth: 810,
    })
    vi.stubGlobal('navigator', { hardwareConcurrency: 8, deviceMemory: 8 })
    assert.equal(detectPreviewQualityTier(), 'medium')
  })

  it('影の濃さを選ぶと shadowMap の有効状態と濃さに反映される', () => {
    const high = PREVIEW_QUALITY_PROFILES.high
    assert.deepEqual(shadowMapSettings(high, 'off'), { enabled: false, darkness: 0.55 })
    assert.deepEqual(shadowMapSettings(high, 'light'), { enabled: true, darkness: 0.7 })
    assert.deepEqual(shadowMapSettings(high, 'normal'), { enabled: true, darkness: 0.55 })
    assert.deepEqual(shadowMapSettings(high, 'strong'), { enabled: true, darkness: 0.35 })
    assert.deepEqual(shadowMapSettings(PREVIEW_QUALITY_PROFILES.low, 'strong'), {
      enabled: false,
      darkness: 0.35,
    })
  })

  it('低メモリ・低コア数はタッチ端末で軽量', () => {
    vi.stubGlobal('window', {
      matchMedia: () => ({ matches: true }),
      innerWidth: 810,
    })
    vi.stubGlobal('navigator', { hardwareConcurrency: 4, deviceMemory: 8 })
    assert.equal(detectPreviewQualityTier(), 'low')
  })
})
