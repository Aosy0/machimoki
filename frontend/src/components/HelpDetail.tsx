import { Fragment, useEffect, useRef, type CSSProperties, type ReactNode } from 'react'
import Icon from './ui/Icon'
import { FeedbackForm } from './FeedbackForm'
import { APP_VERSION, reloadToLatest } from '../lib/appVersion'
import { useHasCoarsePointer, useIsCompactLayout, useIsNarrowLayout } from '../hooks/useMediaQuery'

interface HelpDetailProps {
  mode: 'map' | 'preview'
  /** 'feedback' はヘッダーのフィードバックボタンから開く専用表示。 */
  view?: 'help' | 'feedback'
  isOpen: boolean
  onClose: () => void
}

interface ControlRow {
  action: ReactNode
  effect: string
}

const kbdStyle: CSSProperties = {
  display: 'inline-block',
  padding: '0 4px',
  fontFamily: 'ui-monospace, "SF Mono", "Cascadia Mono", monospace',
  fontSize: '12px',
  lineHeight: 1.5,
  color: 'var(--text)',
  background: 'var(--border)',
  border: '1px solid var(--border-strong)',
  borderBottomWidth: '2px',
  borderRadius: 'var(--radius-control)',
  whiteSpace: 'nowrap',
}

function mapControls(hasCoarsePointer: boolean): ControlRow[] {
  return hasCoarsePointer
    ? [
        { action: '1本指ドラッグ', effect: '地図移動' },
        { action: '2本指ドラッグ', effect: '移動＋拡大' },
        { action: '1本指長押し＋ドラッグ', effect: '範囲選択' },
        { action: '矩形の辺・角', effect: 'サイズ変更' },
        { action: '範囲選択モード', effect: '1本指で矩形' },
      ]
    : [
        { action: '左ドラッグ', effect: '地図移動' },
        { action: 'ホイール', effect: '拡大' },
        {
          action: (
            <>
              <kbd style={kbdStyle}>Shift</kbd>＋左ドラッグ
            </>
          ),
          effect: '範囲選択',
        },
        { action: '右・中ドラッグ', effect: '地図移動' },
        { action: '矩形の辺・角', effect: 'サイズ変更' },
        { action: '範囲選択モード', effect: '左ドラッグで矩形' },
      ]
}

function previewControls(hasCoarsePointer: boolean): ControlRow[] {
  return hasCoarsePointer
    ? [
        { action: '1本指ドラッグ', effect: '視点移動' },
        { action: '2本指ドラッグ', effect: '拡大・縮小' },
        { action: '建物をタップ', effect: '削除' },
        { action: '「元に戻す」', effect: '削除の取り消し' },
      ]
    : [
        { action: '左ドラッグ', effect: '視点移動' },
        { action: '右ドラッグ・ホイール', effect: 'ズーム' },
        {
          action: (
            <>
              中ドラッグ・<kbd style={kbdStyle}>Ctrl</kbd>＋ドラッグ
            </>
          ),
          effect: '傾き',
        },
        {
          action: (
            <>
              <kbd style={kbdStyle}>Shift</kbd>＋左ドラッグ
            </>
          ),
          effect: '見回し',
        },
      ]
}

const sectionTitleStyle: CSSProperties = {
  margin: '0 0 8px',
  fontSize: '12px',
  fontWeight: 500,
  color: 'var(--text-dim)',
}

const controlsStyle: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'max-content 1fr',
  columnGap: '16px',
  rowGap: '4px',
  alignItems: 'baseline',
  fontSize: '13px',
}

const actionStyle: CSSProperties = {
  color: 'var(--text-dim)',
}

const effectStyle: CSSProperties = {
  color: 'var(--text)',
}

/**
 * 地図・プレビュー共通のヘルプ詳細。ヘッダーの「?」とフィードバックボタンの
 * すぐ下に同じ表示面を開く。view='feedback' はフォームだけを出す。
 */
export default function HelpDetail({ mode, view = 'help', isOpen, onClose }: HelpDetailProps) {
  const isCompact = useIsCompactLayout()
  const isNarrow = useIsNarrowLayout()
  const hasCoarsePointer = useHasCoarsePointer()
  const isFeedback = view === 'feedback'
  const panelId = isFeedback ? 'feedback-detail' : 'help-detail'
  const titleId = isFeedback ? 'feedback-detail-title' : 'help-detail-title'
  const bodyTestId = isFeedback ? 'feedback-detail-body' : 'help-detail-body'
  const closeTestId = isFeedback ? 'feedback-detail-close' : 'help-detail-close'
  const closeRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!isOpen) return
    const previous = document.activeElement as HTMLElement | null
    closeRef.current?.focus()
    return () => previous?.focus?.()
  }, [isOpen])

  useEffect(() => {
    if (!isOpen) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [isOpen, onClose])

  if (!isOpen) return null

  const controls =
    mode === 'map' ? mapControls(hasCoarsePointer) : previewControls(hasCoarsePointer)
  // ヘッダーのボタンのすぐ下に出す。狭いスマホは横幅いっぱい、それ以外は右端寄せ。
  const bottomClearance = isCompact
    ? mode === 'map'
      ? '84px'
      : '16px'
    : mode === 'map'
      ? '80px'
      : '24px'
  const containerStyle: CSSProperties = {
    position: 'absolute',
    top: 8,
    right: isCompact ? 8 : 12,
    left: isNarrow ? 8 : 'auto',
    width: isNarrow ? 'auto' : 360,
    maxHeight: `calc(100% - 8px - ${bottomClearance} - env(safe-area-inset-bottom))`,
    zIndex: 320,
    display: 'flex',
    flexDirection: 'column',
    overflow: 'hidden',
    background: 'var(--surface-solid)',
    color: 'var(--text)',
    border: '1px solid var(--border)',
    borderRadius: 'var(--radius-panel)',
  }

  return (
    <div
      id={panelId}
      data-testid={panelId}
      role="dialog"
      aria-modal="false"
      aria-labelledby={titleId}
      style={containerStyle}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          padding: '12px 16px',
          borderBottom: '1px solid var(--border)',
          flexShrink: 0,
        }}
      >
        <h2 id={titleId} style={{ margin: 0, fontSize: 16, fontWeight: 500 }}>
          {isFeedback ? 'フィードバック' : '操作方法'}
        </h2>
        {isFeedback ? (
          <span
            data-testid="feedback-version"
            style={{ marginRight: 'auto', fontSize: 11, color: 'var(--text-muted)' }}
          >
            v{APP_VERSION}
          </span>
        ) : null}
        <button
          type="button"
          className="help-detail-close"
          onClick={reloadToLatest}
          aria-label="最新版に更新"
          title="最新版に更新（再読み込み）"
          data-testid="app-update-trigger"
          style={{
            width: 'auto',
            gap: 4,
            padding: '0 6px',
            fontSize: 12,
            marginLeft: isFeedback ? 0 : 'auto',
          }}
        >
          <Icon name="reset" size={14} />
          更新
        </button>
        <button
          ref={closeRef}
          type="button"
          className="help-detail-close"
          onClick={onClose}
          aria-label={isFeedback ? 'フィードバックを閉じる' : '操作方法を閉じる'}
          data-testid={closeTestId}
        >
          <Icon name="close" size={16} />
        </button>
      </div>

      <div
        className="help-detail-body"
        data-testid={bodyTestId}
        style={{
          padding: '12px 16px 16px',
          overflowY: 'auto',
          overscrollBehavior: 'contain',
          WebkitOverflowScrolling: 'touch',
          minHeight: 0,
          fontSize: '13px',
          lineHeight: 1.7,
        }}
      >
        {isFeedback ? (
          <FeedbackForm mode={mode} showTitle={false} />
        ) : (
          <>
            <section>
              <h3 style={sectionTitleStyle}>操作</h3>
              <div style={controlsStyle}>
                {controls.map((row, index) => (
                  <Fragment key={index}>
                    <div style={actionStyle}>{row.action}</div>
                    <div style={effectStyle}>{row.effect}</div>
                  </Fragment>
                ))}
              </div>
            </section>

            <section style={{ marginTop: '16px' }}>
              <h3 style={sectionTitleStyle}>書き出し</h3>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                <div>初期スケールは最大辺 150 mm</div>
                <div>3MF は色を保持（STL は不可）</div>
                <div>地形を含めないと刻印できない</div>
              </div>
              <p style={{ margin: '12px 0 0' }}>
                <a href="/guide/" target="_blank" rel="noreferrer">
                  3Dプリントの手順ガイド
                </a>
                {' / '}
                <a href="/faq/" target="_blank" rel="noreferrer">
                  よくある質問
                </a>
                {' / '}
                <a href="/plateau-3dprint/" target="_blank" rel="noreferrer">
                  このサイトについて
                </a>
              </p>
            </section>
          </>
        )}
      </div>
    </div>
  )
}
