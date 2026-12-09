import { describe, expect, it } from 'vitest'
import type { DeviceSignals } from './deviceInfo'
import { estimateDevice } from './deviceInfo'

const BASE: DeviceSignals = {
  userAgent: '',
  platform: 'Win32',
  maxTouchPoints: 0,
  viewportWidth: 1280,
  viewportHeight: 720,
  screenWidth: 1920,
  screenHeight: 1080,
  availWidth: 1920,
  availHeight: 1040,
  outerWidth: 1200,
  outerHeight: 800,
  screenX: 0,
  screenY: 0,
  devicePixelRatio: 1,
  displayStandalone: false,
  displayFullscreen: false,
  pointerCoarse: false,
  pointerFine: true,
  hover: true,
  languages: 'ja-JP',
  timeZone: 'Asia/Tokyo',
  orientation: 'landscape-primary',
}

function signals(overrides: Partial<DeviceSignals> = {}): DeviceSignals {
  return { ...BASE, ...overrides }
}

const WINDOWS_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

describe('estimateDevice', () => {
  it('Windows のウィンドウ表示を推定する', () => {
    const text = estimateDevice(
      signals({
        userAgent: WINDOWS_UA,
        hardwareConcurrency: 16,
        deviceMemory: 8,
        connectionType: '4g',
        gpuFamily: 'NVIDIA',
        uaMobile: false,
        uaPlatform: 'Windows',
      }),
    )

    expect(text).toContain(
      '推定: Windows 10/11 / Chrome 131.0 / デスクトップ / マウス / ウィンドウ',
    )
    expect(text).toContain('画面 1920x1080')
    expect(text).toContain('ウィンドウ 1200x800 @0,0')
    expect(text).toContain('GPU NVIDIA')
  })

  it('最大化と全画面を区別する', () => {
    const maximized = estimateDevice(
      signals({ userAgent: WINDOWS_UA, outerWidth: 1920, outerHeight: 1040 }),
    )
    const fullscreen = estimateDevice(
      signals({ userAgent: WINDOWS_UA, outerWidth: 1920, outerHeight: 1080 }),
    )

    expect(maximized).toContain('デスクトップ / マウス / 最大化')
    expect(fullscreen).toContain('デスクトップ / マウス / 全画面')
  })

  it('デスクトップ UA の古い iPad をタブレットと推定する', () => {
    const text = estimateDevice(
      signals({
        userAgent:
          'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/15.6 Safari/605.1.15',
        platform: 'MacIntel',
        maxTouchPoints: 5,
        viewportWidth: 768,
        viewportHeight: 980,
        screenWidth: 768,
        screenHeight: 1024,
        availWidth: 768,
        availHeight: 1004,
        outerWidth: 768,
        outerHeight: 1004,
        devicePixelRatio: 2,
        hardwareConcurrency: 4,
        pointerCoarse: true,
        pointerFine: false,
        hover: false,
        orientation: 'portrait-primary',
      }),
    )

    expect(text).toContain('推定: iPadOS / Safari 15.6 / タブレット / タッチ / ブラウザ')
    expect(text).toContain('タッチ 5点')
    expect(text).toContain('DPR 2')
    expect(text).toContain('古いiPadの可能性')
  })

  it('iPhone をスマートフォンと推定する', () => {
    const text = estimateDevice(
      signals({
        userAgent:
          'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1',
        platform: 'iPhone',
        maxTouchPoints: 5,
        viewportWidth: 390,
        viewportHeight: 750,
        screenWidth: 390,
        screenHeight: 844,
        availWidth: 390,
        availHeight: 844,
        outerWidth: 390,
        outerHeight: 844,
        devicePixelRatio: 3,
        hardwareConcurrency: 6,
        pointerCoarse: true,
        pointerFine: false,
        hover: false,
        orientation: 'portrait-primary',
      }),
    )

    expect(text).toContain('推定: iOS 17.4 / Safari 17.4 / スマートフォン / タッチ / ブラウザ')
    expect(text).toContain('DPR 3')
    expect(text).not.toContain('古い端末の可能性')
  })

  it('Android のスタンドアロン起動を推定する', () => {
    const text = estimateDevice(
      signals({
        userAgent:
          'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
        platform: 'Linux armv8l',
        maxTouchPoints: 5,
        viewportWidth: 412,
        viewportHeight: 915,
        screenWidth: 412,
        screenHeight: 915,
        availWidth: 412,
        availHeight: 915,
        outerWidth: 412,
        outerHeight: 915,
        devicePixelRatio: 3,
        hardwareConcurrency: 8,
        deviceMemory: 8,
        displayStandalone: true,
        pointerCoarse: true,
        pointerFine: false,
        hover: false,
        connectionType: '4g',
        gpuFamily: 'Mali',
        uaMobile: true,
        uaPlatform: 'Android',
        orientation: 'portrait-primary',
      }),
    )

    expect(text).toContain(
      '推定: Android 14 / Chrome 131.0 / スマートフォン / タッチ / スタンドアロン',
    )
    expect(text).toContain('メモリ 8GB')
    expect(text).toContain('UA-CH Android mobile')
  })

  it('UA が無くてもタッチ端末として推定する', () => {
    const text = estimateDevice(
      signals({
        userAgent: '',
        platform: '',
        maxTouchPoints: 5,
        viewportWidth: 700,
        viewportHeight: 900,
        screenWidth: 800,
        screenHeight: 1280,
        availWidth: 800,
        availHeight: 1280,
        outerWidth: 700,
        outerHeight: 900,
        devicePixelRatio: 2,
        pointerCoarse: true,
        pointerFine: false,
        hover: false,
        orientation: 'portrait-primary',
      }),
    )

    expect(text).toContain('推定: 不明なOS / 不明なブラウザ / タブレット / タッチ / ブラウザ')
  })
})
