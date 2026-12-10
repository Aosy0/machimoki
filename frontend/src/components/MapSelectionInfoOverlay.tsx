import { useCallback, useEffect, useRef, type MutableRefObject } from 'react'
import { Marker } from 'maplibre-gl'
import type { Map as MapLibreMap, Marker as MapLibreMarker } from 'maplibre-gl'
import { useIsCompactLayout } from '../hooks/useMediaQuery'
import {
  computeModelDimensions,
  computeNaturalDimensions,
  formatMeters,
  formatScale,
  type SelectionBounds,
} from '../lib/selectionBounds'

interface MapSelectionInfoOverlayProps {
  map: MapLibreMap | null
  bounds: SelectionBounds | null
  scale: number
  /** 作成ドラッグ中・リサイズ中のライブ更新口。未指定時は props 駆動のみで動作する。 */
  previewRef?: MutableRefObject<((b: SelectionBounds | null) => void) | null>
  /** 確定済み範囲の解除。 */
  onClear: () => void
  /** 選択範囲を3Dプレビューで開く。 */
  onOpenPreview: () => void
  /** 3Dプレビューの準備ができ、ボタンを押せるか。 */
  previewReady: boolean
}

interface OverlayNodes {
  widthValue: HTMLSpanElement
  depthValue: HTMLSpanElement
  scaleValue: HTMLSpanElement
  previewButton: HTMLButtonElement
}

const MONO_FONT = 'ui-monospace, "SF Mono", "Cascadia Mono", Menlo, monospace'

/** 画面座標から得た地理座標が、その選択矩形の内側（辺上を含む）か。 */
function isInsideBounds(bounds: SelectionBounds, lng: number, lat: number): boolean {
  const eps = 1e-9
  return (
    lng >= bounds.west - eps &&
    lng <= bounds.east + eps &&
    lat >= bounds.south - eps &&
    lat <= bounds.north + eps
  )
}

/** 準備中→準備完了の見た目を切り替える。完了時だけ一度だけ軽く弾ませる。 */
function applyPreviewButtonState(
  button: HTMLButtonElement,
  ready: boolean,
  animate: boolean,
): void {
  const wasReady = button.dataset.ready === 'true'
  button.dataset.ready = ready ? 'true' : 'false'
  button.disabled = !ready
  button.textContent = ready ? '3Dプレビュー' : '準備中...'
  button.setAttribute('aria-busy', ready ? 'false' : 'true')
  button.setAttribute('aria-label', ready ? '3Dプレビューを開く' : '3Dプレビューを準備中')
  button.style.cursor = ready ? 'pointer' : 'default'
  button.style.color = ready ? 'var(--accent-ink)' : 'var(--text-dim)'
  button.style.background = ready ? 'var(--accent)' : 'var(--surface)'
  button.style.border = ready ? 'none' : '1px solid var(--border-strong)'
  button.style.opacity = ready ? '1' : '0.9'
  if (!animate || !ready || wasReady) return
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return
  if (typeof button.animate !== 'function') return
  button.animate(
    [
      { transform: 'scale(0.94)', filter: 'brightness(1.5)' },
      { transform: 'scale(1.06)', filter: 'brightness(1.15)', offset: 0.55 },
      { transform: 'scale(1)', filter: 'brightness(1)' },
    ],
    { duration: 320, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' },
  )
}

/** 選択範囲の情報と操作を組み立てる（地図操作を塞がないよう pointer-events は none）。 */
function buildPanel(
  onClear: () => void,
  onOpenPreview: () => void,
  previewReady: boolean,
): { element: HTMLDivElement; nodes: OverlayNodes } {
  const element = document.createElement('div')
  element.dataset.testid = 'map-selection-info'
  element.style.pointerEvents = 'none'
  element.style.userSelect = 'none'
  element.style.whiteSpace = 'nowrap'
  // 地図の地名ラベルが数値の裏に透けると読めないので、数値パネルだけは不透明にする。
  element.style.background = 'var(--surface-solid)'
  element.style.border = '1px solid var(--border)'
  element.style.borderRadius = 'var(--radius-panel)'
  element.style.padding = '8px 12px'
  element.style.display = 'flex'
  element.style.flexDirection = 'column'
  element.style.gap = '4px'

  const makeRow = (label: string): { row: HTMLDivElement; value: HTMLSpanElement } => {
    const row = document.createElement('div')
    row.style.display = 'flex'
    row.style.alignItems = 'baseline'
    row.style.gap = '8px'
    const labelEl = document.createElement('span')
    labelEl.textContent = label
    labelEl.style.color = 'var(--text-dim)'
    labelEl.style.fontSize = '12px'
    labelEl.style.minWidth = '28px'
    const value = document.createElement('span')
    value.style.flex = '1'
    value.style.textAlign = 'right'
    value.style.color = 'var(--text)'
    value.style.fontSize = '13px'
    value.style.fontWeight = '500'
    value.style.fontFamily = MONO_FONT
    value.style.fontVariantNumeric = 'tabular-nums'
    row.append(labelEl, value)
    return { row, value }
  }

  const width = makeRow('W')
  const depth = makeRow('D')
  const divider = document.createElement('div')
  divider.style.height = '1px'
  divider.style.background = 'var(--border)'
  divider.style.margin = '4px 0'
  const scaleRow = makeRow('縮尺')
  const clearButton = document.createElement('button')
  clearButton.type = 'button'
  clearButton.dataset.testid = 'map-selection-clear'
  clearButton.textContent = '解除'
  clearButton.setAttribute('aria-label', '選択範囲を解除')
  clearButton.style.pointerEvents = 'auto'
  clearButton.style.cursor = 'pointer'
  clearButton.style.minHeight = '32px'
  clearButton.style.padding = '0 12px'
  clearButton.style.fontSize = '12px'
  clearButton.style.fontWeight = '500'
  clearButton.style.color = 'var(--text)'
  clearButton.style.background = 'transparent'
  clearButton.style.border = '1px solid var(--border-strong)'
  clearButton.style.borderRadius = 'var(--radius-control)'
  clearButton.addEventListener('click', (e) => {
    // 地図側のクリック処理へ伝播させない。
    e.stopPropagation()
    onClear()
  })
  const previewButton = document.createElement('button')
  previewButton.type = 'button'
  previewButton.dataset.testid = 'map-selection-preview'
  previewButton.style.pointerEvents = 'auto'
  previewButton.style.minHeight = '32px'
  previewButton.style.padding = '0 12px'
  previewButton.style.fontSize = '12px'
  previewButton.style.fontWeight = '500'
  previewButton.style.borderRadius = 'var(--radius-control)'
  previewButton.style.transition = 'color 160ms ease, background 160ms ease, opacity 160ms ease'
  previewButton.addEventListener('click', (e) => {
    // 地図側のクリック処理へ伝播させない。
    e.stopPropagation()
    onOpenPreview()
  })
  applyPreviewButtonState(previewButton, previewReady, false)
  const actions = document.createElement('div')
  actions.style.display = 'flex'
  actions.style.alignSelf = 'flex-end'
  actions.style.justifyContent = 'flex-end'
  actions.style.gap = '8px'
  actions.style.pointerEvents = 'auto'
  actions.append(clearButton, previewButton)
  element.append(width.row, depth.row, divider, scaleRow.row, actions)
  return {
    element,
    nodes: {
      widthValue: width.value,
      depthValue: depth.value,
      scaleValue: scaleRow.value,
      previewButton,
    },
  }
}

/**
 * 選択矩形の寸法（実距離・モデル長さ・縮尺）と次の操作を矩形の近くに出すオーバーレイ。
 * 基本位置は矩形の北辺の外側（パネル下端が北辺より 12px 上、西端は西辺に合わせる）。
 * 上にスペースが無いときは地図コンテナ内にクランプして「矩形が見えている限り必ず読める」
 * ように追従する。Marker に React 管理外の DOM を渡すため pan/zoom/resize に自動追従する。
 */
export default function MapSelectionInfoOverlay({
  map,
  bounds,
  scale,
  previewRef,
  onClear,
  onOpenPreview,
  previewReady,
}: MapSelectionInfoOverlayProps) {
  const markerRef = useRef<MapLibreMarker | null>(null)
  const attachedMapRef = useRef<MapLibreMap | null>(null)
  const nodesRef = useRef<OverlayNodes | null>(null)
  const elementRef = useRef<HTMLDivElement | null>(null)
  // move/resize 時に再配置するための「最後に適用した bounds」。
  const lastAppliedBoundsRef = useRef<SelectionBounds | null>(null)
  // 選択確定時のカーソル位置。パネルをその右下へ出すために使う。
  const cursorAnchorRef = useRef<{ lng: number; lat: number } | null>(null)
  // 準備完了状態は Marker 再構築時にも最新値を渡す。
  const previewReadyRef = useRef(previewReady)
  const isCompact = useIsCompactLayout()

  // Marker は map 差し替え時しか再構築されないため、最新のコールバックを ref 経由で読む。
  const onOpenPreviewRef = useRef(onOpenPreview)
  useEffect(() => {
    onOpenPreviewRef.current = onOpenPreview
  }, [onOpenPreview])
  const handleOpenPreview = useCallback(() => {
    onOpenPreviewRef.current()
  }, [])

  /**
   * 基本位置は矩形の北辺の外側 12px（パネル下端基準）。上にスペースが無ければ
   * 地図コンテナ内へクランプし、矩形が見えている限り必ず読める位置に寄せる
   * （pan/zoom/resize のたびに再計算）。
   */
  const updatePosition = useCallback(
    (target: SelectionBounds | null) => {
      const marker = markerRef.current
      const element = elementRef.current
      if (!map || !target || !marker || !element) return
      try {
        const container = map.getContainer()
        const pad = 12
        // スマホでは検索ボックスの下へ逃がす（検索ボックスは地図上部に重なる）。
        const padTop = isCompact ? 72 : pad
        const gap = 12
        // PC の地図は右側に凡例（上）と座標パネル（下）を固定表示する。
        // 選択パネルがその下へ潜らないよう、右レール分（16 + 240 + 12）を空ける。
        const reservedRight = isCompact ? pad : 268
        const maxX = Math.max(pad, container.clientWidth - element.offsetWidth - reservedRight)
        const maxY = Math.max(pad, container.clientHeight - element.offsetHeight - pad)
        const anchor = cursorAnchorRef.current
        let rawX: number
        let rawY: number
        if (anchor && isInsideBounds(target, anchor.lng, anchor.lat)) {
          // 確定直後は最後に押した位置の右下へ。矩形の外側に出る場合はクランプする。
          const cursor = map.project([anchor.lng, anchor.lat])
          rawX = cursor.x + gap
          rawY = cursor.y + gap
        } else {
          const nw = map.project([target.west, target.north])
          rawX = nw.x
          rawY = nw.y - gap - element.offsetHeight
        }
        const x = Math.min(Math.max(rawX, pad), maxX)
        const y = Math.min(Math.max(rawY, padTop), maxY)
        marker.setLngLat(map.unproject([x, y]))
      } catch {
        /* 位置更新の失敗は無視（次回更新で再試行） */
      }
    },
    [map, isCompact],
  )

  /**
   * bounds を画面へ反映する単一経路。scaleOverride=null なら自動スケール
   * （150/(maxDim*1000)）で計算する。確定時に App が同じ自動スケールを設定する
   * ため、指を離した瞬間に数値が一致する。
   */
  const applyBounds = useCallback(
    (target: SelectionBounds | null, scaleOverride: number | null) => {
      if (!map || !target) {
        markerRef.current?.remove()
        markerRef.current = null
        attachedMapRef.current = null
        nodesRef.current = null
        elementRef.current = null
        lastAppliedBoundsRef.current = null
        return
      }
      // map が差し替わったら作り直し、それ以外は使い回してテキストだけ更新する。
      if (!markerRef.current || attachedMapRef.current !== map) {
        markerRef.current?.remove()
        const { element, nodes } = buildPanel(onClear, handleOpenPreview, previewReadyRef.current)
        nodesRef.current = nodes
        elementRef.current = element
        try {
          markerRef.current = new Marker({ element, anchor: 'top-left' })
            .setLngLat([target.west, target.north])
            .addTo(map)
          // 地図タブ内の他UI（検索ボックス z=2、座標パネル z=100 等）より前面に出す。
          // パネル自体は pointer-events: none（操作ボタンだけ auto）なので背後の操作を阻害しない。
          markerRef.current.getElement().style.zIndex = '150'
          attachedMapRef.current = map
        } catch {
          markerRef.current = null
          attachedMapRef.current = null
          nodesRef.current = null
          elementRef.current = null
          lastAppliedBoundsRef.current = null
          return
        }
      }
      const nodes = nodesRef.current
      if (!nodes) return
      const { widthM, depthM } = computeNaturalDimensions(target)
      const maxDim = Math.max(widthM, depthM)
      const effectiveScale = scaleOverride ?? (maxDim > 0 ? 150 / (maxDim * 1000) : 1)
      const dims = computeModelDimensions(target, effectiveScale)
      nodes.widthValue.textContent = `${formatMeters(dims.widthM)} = ${dims.widthMm.toFixed(1)} mm`
      nodes.depthValue.textContent = `${formatMeters(dims.depthM)} = ${dims.depthMm.toFixed(1)} mm`
      nodes.scaleValue.textContent = formatScale(effectiveScale)
      lastAppliedBoundsRef.current = target
      updatePosition(target)
    },
    [map, updatePosition, onClear, handleOpenPreview],
  )

  // 確定値（props 駆動・従来どおり）。
  useEffect(() => {
    applyBounds(bounds, scale)
  }, [map, bounds, scale, applyBounds])

  // 準備完了の表示を props に追従させる（false→true の瞬間だけ弾ませる）。
  useEffect(() => {
    const changed = previewReadyRef.current !== previewReady
    previewReadyRef.current = previewReady
    const button = nodesRef.current?.previewButton
    if (!button) return
    applyPreviewButtonState(button, previewReady, changed)
  }, [previewReady])

  // 選択の確定位置を覚えて、ポップアップをカーソルの右下へ出す。
  // 選択フックの確定処理より先に座標を拾うため capture で監視する。
  useEffect(() => {
    if (!map) return
    const canvas = map.getCanvas()
    const clearAnchor = (): void => {
      cursorAnchorRef.current = null
    }
    const captureAnchor = (event: PointerEvent | TouchEvent): void => {
      let point: { clientX: number; clientY: number } | null = null
      if ('changedTouches' in event) {
        if (event.changedTouches.length !== 1) return
        point = event.changedTouches[0] ?? null
      } else {
        point = event
      }
      if (!point) return
      const rect = canvas.getBoundingClientRect()
      const x = point.clientX - rect.left
      const y = point.clientY - rect.top
      if (x < 0 || y < 0 || x > rect.width || y > rect.height) return
      const lngLat = map.unproject([x, y])
      cursorAnchorRef.current = { lng: lngLat.lng, lat: lngLat.lat }
      requestAnimationFrame(() => {
        const last = lastAppliedBoundsRef.current
        if (last) updatePosition(last)
      })
    }
    canvas.addEventListener('pointerdown', clearAnchor, true)
    canvas.addEventListener('pointerup', captureAnchor, true)
    canvas.addEventListener('touchstart', clearAnchor, true)
    canvas.addEventListener('touchend', captureAnchor, true)
    // 地図を動かしたら、前の選択時のカーソル位置は使わない。
    map.on('dragstart', clearAnchor)
    map.on('zoomstart', clearAnchor)
    return () => {
      canvas.removeEventListener('pointerdown', clearAnchor, true)
      canvas.removeEventListener('pointerup', captureAnchor, true)
      canvas.removeEventListener('touchstart', clearAnchor, true)
      canvas.removeEventListener('touchend', captureAnchor, true)
      map.off('dragstart', clearAnchor)
      map.off('zoomstart', clearAnchor)
    }
  }, [map, updatePosition])

  // pan/zoom/resize でクランプ位置を再計算する（プレビュー中も追従させる）。
  useEffect(() => {
    if (!map) return
    const onMove = (): void => {
      const last = lastAppliedBoundsRef.current
      if (last) updatePosition(last)
    }
    map.on('move', onMove)
    map.on('resize', onMove)
    return () => {
      map.off('move', onMove)
      map.off('resize', onMove)
    }
  }, [map, updatePosition])

  // 最新の適用関数を ref 経由で保持し、stale closure を避ける。
  const applyBoundsRef = useRef(applyBounds)
  useEffect(() => {
    applyBoundsRef.current = applyBounds
  }, [applyBounds])

  // 作成ドラッグ中・リサイズ中のライブ更新口。クリーンアップで解除する。
  useEffect(() => {
    if (!previewRef) return
    previewRef.current = (b: SelectionBounds | null) => applyBoundsRef.current(b, null)
    return () => {
      previewRef.current = null
    }
  }, [previewRef])

  useEffect(
    () => () => {
      markerRef.current?.remove()
      markerRef.current = null
      attachedMapRef.current = null
      nodesRef.current = null
      elementRef.current = null
      lastAppliedBoundsRef.current = null
    },
    [],
  )

  return null
}
