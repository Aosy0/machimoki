/**
 * フィードバックに添える端末情報。
 *
 * 画面サイズ・入力方式・ウィンドウ状態などから端末の種類を推定する。
 * 指紋採取が目的ではないため、フォント・Canvas・音声などの高エントロピー情報は集めない。
 * 収集した情報はフィードバック送信時だけに使い、保存はしない。
 */

export interface DeviceSignals {
  userAgent: string
  platform: string
  maxTouchPoints: number
  viewportWidth: number
  viewportHeight: number
  screenWidth: number
  screenHeight: number
  availWidth: number
  availHeight: number
  outerWidth: number
  outerHeight: number
  screenX: number
  screenY: number
  devicePixelRatio: number
  hardwareConcurrency?: number
  deviceMemory?: number
  displayStandalone: boolean
  displayFullscreen: boolean
  pointerCoarse: boolean
  pointerFine: boolean
  hover: boolean
  connectionType?: string
  gpuFamily?: string
  uaMobile?: boolean
  uaPlatform?: string
  languages: string
  timeZone: string
  orientation: string
}

interface UserAgentDataLike {
  mobile?: boolean
  platform?: string
}

type FormFactor = 'phone' | 'tablet' | 'desktop' | 'unknown'
type InputKind = 'touch' | 'mouse' | 'hybrid' | 'unknown'

const FORM_FACTOR_LABELS: Record<FormFactor, string> = {
  phone: 'スマートフォン',
  tablet: 'タブレット',
  desktop: 'デスクトップ',
  unknown: '不明',
}

const INPUT_LABELS: Record<InputKind, string> = {
  touch: 'タッチ',
  mouse: 'マウス',
  hybrid: 'タッチ+マウス',
  unknown: '入力不明',
}

function detectOs(ua: string, maxTouchPoints: number, uaPlatform?: string): string {
  const iosVersion = ua.match(/OS (\d+(?:[._]\d+)*)/)?.[1]?.replace(/_/g, '.')
  if (/iPad/i.test(ua)) return iosVersion ? `iPadOS ${iosVersion}` : 'iPadOS'
  if (/iPhone|iPod/i.test(ua)) return iosVersion ? `iOS ${iosVersion}` : 'iOS'
  if (/Android/i.test(ua)) {
    const version = ua.match(/Android (\d+(?:\.\d+)?)/)?.[1]
    return version ? `Android ${version}` : 'Android'
  }
  if (/Macintosh/i.test(ua)) return maxTouchPoints > 1 ? 'iPadOS' : 'macOS'
  if (/Windows NT 10\.0/i.test(ua)) return 'Windows 10/11'
  if (/Windows NT 6\.3/i.test(ua)) return 'Windows 8.1'
  if (/Windows NT 6\.1/i.test(ua)) return 'Windows 7'
  if (/Windows/i.test(ua)) return 'Windows'
  if (/CrOS/i.test(ua)) return 'ChromeOS'
  if (/Linux/i.test(ua)) return 'Linux'
  if (uaPlatform) return uaPlatform
  return '不明なOS'
}

function detectBrowser(ua: string): string {
  const patterns: Array<[RegExp, string]> = [
    [/Edg\/(\d+(?:\.\d+)?)/, 'Edge'],
    [/EdgiOS\/(\d+(?:\.\d+)?)/, 'Edge iOS'],
    [/OPR\/(\d+(?:\.\d+)?)/, 'Opera'],
    [/SamsungBrowser\/(\d+(?:\.\d+)?)/, 'Samsung Internet'],
    [/CriOS\/(\d+(?:\.\d+)?)/, 'Chrome iOS'],
    [/FxiOS\/(\d+(?:\.\d+)?)/, 'Firefox iOS'],
    [/Chrome\/(\d+(?:\.\d+)?)/, 'Chrome'],
    [/Firefox\/(\d+(?:\.\d+)?)/, 'Firefox'],
    [/Version\/(\d+(?:\.\d+)?).*Safari/, 'Safari'],
  ]
  for (const [pattern, name] of patterns) {
    const match = ua.match(pattern)
    if (match) return `${name} ${match[1]}`
  }
  if (/Safari/.test(ua)) return 'Safari'
  return '不明なブラウザ'
}

function detectFormFactor(signals: DeviceSignals): FormFactor {
  const ua = signals.userAgent
  if (/iPad/i.test(ua)) return 'tablet'
  if (/Macintosh/i.test(ua) && signals.maxTouchPoints > 1) return 'tablet'
  if (/iPhone|iPod/i.test(ua)) return 'phone'
  if (/Android/i.test(ua)) return /Mobile/i.test(ua) ? 'phone' : 'tablet'
  if (/Windows|Macintosh|Linux|CrOS/i.test(ua)) return 'desktop'
  if (signals.uaMobile === true) return 'phone'
  if (signals.pointerCoarse && !signals.pointerFine) {
    return signals.viewportWidth < 600 ? 'phone' : 'tablet'
  }
  if (signals.pointerFine) return 'desktop'
  return 'unknown'
}

function detectInput(signals: DeviceSignals): InputKind {
  if (signals.maxTouchPoints > 0 && signals.pointerFine) return 'hybrid'
  if (signals.maxTouchPoints > 0 || signals.pointerCoarse) return 'touch'
  if (signals.pointerFine || signals.hover) return 'mouse'
  return 'unknown'
}

function detectWindowMode(signals: DeviceSignals, formFactor: FormFactor): string {
  if (signals.displayStandalone) return 'スタンドアロン'
  if (signals.displayFullscreen) return '全画面'
  if (formFactor === 'desktop') {
    if (
      signals.screenWidth > 0 &&
      signals.screenHeight > 0 &&
      signals.outerWidth >= signals.screenWidth - 2 &&
      signals.outerHeight >= signals.screenHeight - 2
    ) {
      return '全画面'
    }
    if (
      signals.availWidth > 0 &&
      signals.availHeight > 0 &&
      signals.outerWidth >= signals.availWidth - 2 &&
      signals.outerHeight >= signals.availHeight - 2
    ) {
      return '最大化'
    }
    if (signals.outerWidth > 0 && signals.outerHeight > 0) return 'ウィンドウ'
    return '不明'
  }
  return 'ブラウザ'
}

function formatDpr(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '不明'
  return String(Number(value.toFixed(2)))
}

function oldDeviceHints(signals: DeviceSignals): string[] {
  const hints: string[] = []
  const ua = signals.userAgent
  const isIpad = /iPad/i.test(ua) || (/Macintosh/i.test(ua) && signals.maxTouchPoints > 1)
  const safariVersion = ua.match(/Version\/(\d+(?:\.\d+)?)/)?.[1]
  if (isIpad && safariVersion !== undefined && Number(safariVersion) <= 16) {
    hints.push(`Safari ${safariVersion}（古いiPadの可能性）`)
  }
  const iosVersion = ua.match(/OS (\d+)[._]/)?.[1]
  if (!isIpad && iosVersion !== undefined && Number(iosVersion) <= 16) {
    hints.push(`iOS ${iosVersion}以前（古い端末の可能性）`)
  }
  if (
    signals.hardwareConcurrency !== undefined &&
    signals.hardwareConcurrency > 0 &&
    signals.hardwareConcurrency <= 2
  ) {
    hints.push('CPU 2コア以下（低性能の可能性）')
  }
  if (signals.deviceMemory !== undefined && signals.deviceMemory <= 2) {
    hints.push(`メモリ ${signals.deviceMemory}GB以下（低性能の可能性）`)
  }
  return hints
}

/**
 * 収集した信号から、人が読める端末推定を作る。
 * DOM に触れない純関数なので、テストからそのまま呼べる。
 */
export function estimateDevice(signals: DeviceSignals): string {
  const os = detectOs(signals.userAgent, signals.maxTouchPoints, signals.uaPlatform)
  const browser = detectBrowser(signals.userAgent)
  const formFactor = detectFormFactor(signals)
  const input = detectInput(signals)
  const windowMode = detectWindowMode(signals, formFactor)

  const inferred = [
    os,
    browser,
    FORM_FACTOR_LABELS[formFactor],
    INPUT_LABELS[input],
    windowMode,
  ].join(' / ')
  const display = [
    `表示 ${signals.viewportWidth}x${signals.viewportHeight}`,
    `画面 ${signals.screenWidth}x${signals.screenHeight}`,
    `利用可能 ${signals.availWidth}x${signals.availHeight}`,
    'ウィンドウ ' +
      signals.outerWidth +
      'x' +
      signals.outerHeight +
      ' @' +
      signals.screenX +
      ',' +
      signals.screenY,
    `DPR ${formatDpr(signals.devicePixelRatio)}`,
  ].join(' / ')

  const lines = [`推定: ${inferred}`, `画面: ${display}`]

  const pointer =
    [signals.pointerCoarse ? 'coarse' : '', signals.pointerFine ? 'fine' : '']
      .filter(Boolean)
      .join('+') || 'なし'
  const inputParts = [
    `タッチ ${signals.maxTouchPoints}点`,
    `pointer ${pointer}`,
    `hover ${signals.hover ? 'あり' : 'なし'}`,
  ]
  if (signals.orientation) inputParts.push(`向き ${signals.orientation}`)
  lines.push(`入力: ${inputParts.join(' / ')}`)

  const performanceParts: string[] = []
  if (signals.hardwareConcurrency !== undefined && signals.hardwareConcurrency > 0) {
    performanceParts.push(`コア ${signals.hardwareConcurrency}`)
  }
  if (signals.deviceMemory !== undefined) {
    performanceParts.push(`メモリ ${signals.deviceMemory}GB`)
  }
  if (signals.connectionType) performanceParts.push(`接続 ${signals.connectionType}`)
  if (signals.gpuFamily) performanceParts.push(`GPU ${signals.gpuFamily}`)
  if (performanceParts.length > 0) lines.push(`性能: ${performanceParts.join(' / ')}`)

  const environmentParts: string[] = []
  if (signals.languages) environmentParts.push(`言語 ${signals.languages}`)
  if (signals.timeZone) environmentParts.push(`TZ ${signals.timeZone}`)
  if (signals.platform) environmentParts.push(`platform ${signals.platform}`)
  if (signals.uaPlatform) {
    environmentParts.push(`UA-CH ${signals.uaPlatform}${signals.uaMobile ? ' mobile' : ''}`)
  }
  if (environmentParts.length > 0) lines.push(`環境: ${environmentParts.join(' / ')}`)

  const hints = oldDeviceHints(signals)
  if (hints.length > 0) lines.push(`補足: ${hints.join(' / ')}`)

  return lines.join('\n')
}

function mediaMatches(query: string): boolean {
  return typeof window.matchMedia === 'function' && window.matchMedia(query).matches
}

/**
 * GPU の種類だけを粗く取る。型番そのものは保存せず、端末の世代推定に使う。
 * WebGL が無効・ブロックされていても送信を止めない。
 */
function detectGpuFamily(): string | undefined {
  try {
    const canvas = document.createElement('canvas')
    const gl = canvas.getContext('webgl')
    if (!gl) return undefined
    const debug = gl.getExtension('WEBGL_debug_renderer_info') as {
      UNMASKED_RENDERER_WEBGL: number
    } | null
    const renderer = String(
      debug ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER),
    )
    const loseContext = gl.getExtension('WEBGL_lose_context') as {
      loseContext: () => void
    } | null
    loseContext?.loseContext()

    const adreno = renderer.match(/Adreno[^,)]*/i)
    if (adreno) return adreno[0].trim()
    if (/Apple/i.test(renderer)) return 'Apple'
    if (/Mali/i.test(renderer)) return 'Mali'
    if (/Intel/i.test(renderer)) return 'Intel'
    if (/NVIDIA|GeForce/i.test(renderer)) return 'NVIDIA'
    if (/AMD|Radeon/i.test(renderer)) return 'AMD'
    if (/SwiftShader/i.test(renderer)) return 'SwiftShader'
    return undefined
  } catch {
    return undefined
  }
}

function currentTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone
  } catch {
    return ''
  }
}

/** ブラウザ API から信号を集める。フィードバック送信時に一度だけ呼ぶ。 */
export function collectDeviceSignals(): DeviceSignals {
  const nav = navigator as Navigator & {
    deviceMemory?: number
    connection?: { effectiveType?: string }
    userAgentData?: UserAgentDataLike
    standalone?: boolean
  }
  const uaData = nav.userAgentData
  const orientation = (screen as Screen & { orientation?: ScreenOrientation }).orientation
  const languages = nav.languages && nav.languages.length > 0 ? nav.languages : [nav.language]

  return {
    userAgent: nav.userAgent,
    platform: nav.platform || '',
    maxTouchPoints: nav.maxTouchPoints || 0,
    viewportWidth: window.innerWidth,
    viewportHeight: window.innerHeight,
    screenWidth: screen.width,
    screenHeight: screen.height,
    availWidth: screen.availWidth,
    availHeight: screen.availHeight,
    outerWidth: window.outerWidth,
    outerHeight: window.outerHeight,
    screenX: window.screenX,
    screenY: window.screenY,
    devicePixelRatio: window.devicePixelRatio || 1,
    hardwareConcurrency: nav.hardwareConcurrency,
    deviceMemory: nav.deviceMemory,
    displayStandalone: mediaMatches('(display-mode: standalone)') || nav.standalone === true,
    displayFullscreen: mediaMatches('(display-mode: fullscreen)'),
    pointerCoarse: mediaMatches('(pointer: coarse)'),
    pointerFine: mediaMatches('(pointer: fine)'),
    hover: mediaMatches('(hover: hover)'),
    connectionType: nav.connection?.effectiveType,
    gpuFamily: detectGpuFamily(),
    uaMobile: uaData?.mobile,
    uaPlatform: uaData?.platform,
    languages: languages.filter(Boolean).join(','),
    timeZone: currentTimeZone(),
    orientation: orientation?.type ?? '',
  }
}

/** フィードバックの context に載せる端末推定文字列を作る。 */
export function collectDeviceInfo(): string {
  return estimateDevice(collectDeviceSignals())
}
