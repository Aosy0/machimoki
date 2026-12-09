import type { ChangeEvent, FormEvent } from 'react'
import { useRef, useState } from 'react'
import { sendFeedback } from '../lib/apiClient'
import { APP_VERSION } from '../lib/appVersion'
import { collectDeviceInfo } from '../lib/deviceInfo'

const MAX_MESSAGE_LENGTH = 2000
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const MAX_IMAGES = 3
const MAX_IMAGE_BYTES = 4 * 1024 * 1024
const MAX_IMAGES_TOTAL_BYTES = 10 * 1024 * 1024
const ALLOWED_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif']

function formatFileSize(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function validateImages(files: File[]): string | null {
  if (files.length > MAX_IMAGES) return `画像は${MAX_IMAGES}枚までです。`
  let totalBytes = 0
  for (const file of files) {
    if (!ALLOWED_IMAGE_TYPES.includes(file.type)) {
      return 'PNG / JPEG / WebP / GIF の画像を選んでください。'
    }
    if (file.size > MAX_IMAGE_BYTES) return '画像は1枚4MBまでです。'
    totalBytes += file.size
    if (totalBytes > MAX_IMAGES_TOTAL_BYTES) return '画像の合計は10MBまでです。'
  }
  return null
}

type SendStatus = 'idle' | 'sending' | 'sent'

interface FeedbackFormProps {
  mode: 'map' | 'preview'
  /** 専用パネルではパネル側の見出しに任せ、フォーム内の見出しを出さない。 */
  showTitle?: boolean
}

const titleStyle = {
  margin: '0 0 8px',
  fontSize: '12px',
  fontWeight: 500,
  color: 'var(--text-dim)',
}

const inputStyle = {
  width: '100%',
  padding: '4px 8px',
  fontSize: '13px',
  background: 'var(--bg)',
  color: 'var(--text)',
  border: '1px solid var(--border-strong)',
  borderRadius: 'var(--radius-control)',
  boxSizing: 'border-box' as const,
}

const labelStyle = {
  display: 'block',
  marginBottom: '4px',
  fontSize: '12px',
  color: 'var(--text-dim)',
}

export function FeedbackForm({ mode, showTitle = true }: FeedbackFormProps) {
  const [message, setMessage] = useState('')
  const [email, setEmail] = useState('')
  const [website, setWebsite] = useState('')
  const [status, setStatus] = useState<SendStatus>('idle')
  const [error, setError] = useState<string | null>(null)
  const [edited, setEdited] = useState(false)
  const [images, setImages] = useState<File[]>([])
  const fileInputRef = useRef<HTMLInputElement>(null)

  const handleImagesChange = (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? [])
    event.target.value = ''
    if (files.length === 0) return
    const validationError = validateImages(files)
    if (validationError) {
      setError(validationError)
      return
    }
    setImages(files)
    setError(null)
    setEdited(true)
  }

  const clearImages = () => {
    setImages([])
    setError(null)
    setEdited(true)
    if (fileInputRef.current) fileInputRef.current.value = ''
  }

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (status === 'sending') return

    const trimmed = message.trim()
    if (!trimmed) {
      setError('フィードバックの内容を入力してください。')
      return
    }
    if (email.trim() && !EMAIL_PATTERN.test(email.trim())) {
      setError('メールアドレスの形式が正しくありません。')
      return
    }

    setError(null)
    setStatus('sending')
    setEdited(false)
    try {
      await sendFeedback(
        {
          message: trimmed,
          email: email.trim() || undefined,
          website: website || undefined,
          context: {
            url: window.location.href,
            userAgent: navigator.userAgent,
            viewport: `${window.innerWidth}x${window.innerHeight}`,
            device: collectDeviceInfo(),
            version: APP_VERSION,
            mode,
          },
        },
        images,
      )
      setMessage('')
      setImages([])
      if (fileInputRef.current) fileInputRef.current.value = ''
      setEmail('')
      setWebsite('')
      setStatus('sent')
    } catch (err) {
      setStatus('idle')
      setError(
        err instanceof Error
          ? err.message
          : '送信できませんでした。時間をおいて再試行してください。',
      )
    }
  }

  return (
    <section style={{ marginTop: showTitle ? '16px' : 0 }}>
      {showTitle ? <h3 style={titleStyle}>フィードバック</h3> : null}
      <form onSubmit={handleSubmit} noValidate data-testid="feedback-form">
        <p style={{ margin: '0 0 8px', color: 'var(--text-dim)' }}>
          不具合や要望があれば教えてください。内容と画像はこのサイトのサーバーに保存されず、開発者に届きます。端末の種類・画面サイズなどの技術情報も一緒に送られます。
        </p>

        <div
          aria-hidden="true"
          style={{ position: 'absolute', left: '-9999px', width: '1px', overflow: 'hidden' }}
        >
          <label htmlFor="feedback-website">Website</label>
          <input
            id="feedback-website"
            name="website"
            type="text"
            tabIndex={-1}
            autoComplete="off"
            value={website}
            onChange={(event) => setWebsite(event.target.value)}
          />
        </div>

        <label htmlFor="feedback-message" style={labelStyle}>
          内容
        </label>
        <textarea
          id="feedback-message"
          name="message"
          data-testid="feedback-message"
          value={message}
          onChange={(event) => {
            setMessage(event.target.value)
            setEdited(true)
            setError(null)
          }}
          maxLength={MAX_MESSAGE_LENGTH}
          disabled={status === 'sending'}
          rows={4}
          style={{ ...inputStyle, minHeight: '72px', resize: 'vertical', fontFamily: 'inherit' }}
        />
        <div
          style={{
            marginTop: '2px',
            textAlign: 'right',
            fontSize: '11px',
            color: 'var(--text-muted)',
          }}
        >
          {message.length} / {MAX_MESSAGE_LENGTH}
        </div>

        <label htmlFor="feedback-email" style={{ ...labelStyle, marginTop: '8px' }}>
          メールアドレス（任意）
        </label>
        <input
          id="feedback-email"
          name="email"
          data-testid="feedback-email"
          type="email"
          value={email}
          disabled={status === 'sending'}
          onChange={(event) => {
            setEmail(event.target.value)
            setEdited(true)
            setError(null)
          }}
          placeholder="返信が必要な場合のみ"
          style={inputStyle}
        />

        <label htmlFor="feedback-images" style={{ ...labelStyle, marginTop: '8px' }}>
          画像（任意）
        </label>
        <input
          ref={fileInputRef}
          id="feedback-images"
          data-testid="feedback-images"
          type="file"
          accept="image/png,image/jpeg,image/webp,image/gif"
          multiple
          disabled={status === 'sending'}
          onChange={handleImagesChange}
          style={{ display: 'block', width: '100%', fontSize: '12px', color: 'var(--text-dim)' }}
        />
        <p style={{ margin: '4px 0 0', fontSize: '11px', color: 'var(--text-muted)' }}>
          PNG / JPEG / WebP / GIF、3枚まで（1枚4MB・合計10MBまで）
        </p>
        {images.length > 0 ? (
          <div style={{ marginTop: '6px', fontSize: '12px', color: 'var(--text-dim)' }}>
            <ul style={{ margin: 0, paddingLeft: '16px' }}>
              {images.map((file) => (
                <li key={`${file.name}-${file.lastModified}`}>
                  {file.name}（{formatFileSize(file.size)}）
                </li>
              ))}
            </ul>
            <button
              type="button"
              onClick={clearImages}
              disabled={status === 'sending'}
              style={{
                marginTop: '4px',
                padding: 0,
                border: 'none',
                background: 'none',
                color: 'var(--accent)',
                fontSize: '12px',
                textDecoration: 'underline',
                cursor: 'pointer',
              }}
            >
              選択を解除
            </button>
          </div>
        ) : null}

        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '8px',
            marginTop: '12px',
          }}
        >
          <button
            type="submit"
            data-testid="feedback-submit"
            disabled={status === 'sending' || message.trim().length === 0}
            style={{
              height: '36px',
              padding: '0 16px',
              border: 'none',
              borderRadius: 'var(--radius-control)',
              background: 'var(--accent)',
              color: 'var(--accent-ink)',
              fontSize: '13px',
              fontWeight: 500,
              cursor: status === 'sending' ? 'default' : 'pointer',
              opacity: status === 'sending' || message.trim().length === 0 ? 0.6 : 1,
            }}
          >
            {status === 'sending' ? '送信中…' : '送信'}
          </button>
          {status === 'sent' && !edited ? (
            <span role="status" style={{ fontSize: '12px', color: 'var(--text-dim)' }}>
              送信しました。ありがとうございます。
            </span>
          ) : null}
        </div>

        {error ? (
          <p role="alert" style={{ margin: '8px 0 0', fontSize: '12px', color: 'var(--error)' }}>
            {error}
          </p>
        ) : null}
      </form>
    </section>
  )
}
