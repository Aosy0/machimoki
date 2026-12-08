import type { FormEvent } from 'react'
import { useState } from 'react'
import { sendFeedback } from '../lib/apiClient'

const MAX_MESSAGE_LENGTH = 2000
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

type SendStatus = 'idle' | 'sending' | 'sent'

interface FeedbackFormProps {
  mode: 'map' | 'preview'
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

export function FeedbackForm({ mode }: FeedbackFormProps) {
  const [message, setMessage] = useState('')
  const [email, setEmail] = useState('')
  const [website, setWebsite] = useState('')
  const [status, setStatus] = useState<SendStatus>('idle')
  const [error, setError] = useState<string | null>(null)
  const [edited, setEdited] = useState(false)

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
      await sendFeedback({
        message: trimmed,
        email: email.trim() || undefined,
        website: website || undefined,
        context: {
          url: window.location.href,
          userAgent: navigator.userAgent,
          viewport: `${window.innerWidth}x${window.innerHeight}`,
          mode,
        },
      })
      setMessage('')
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
    <section style={{ marginTop: '16px' }}>
      <h3 style={titleStyle}>フィードバック</h3>
      <form onSubmit={handleSubmit} noValidate data-testid="feedback-form">
        <p style={{ margin: '0 0 8px', color: 'var(--text-dim)' }}>
          不具合や要望があれば教えてください。内容はこのサイトのサーバーに保存されず、開発者に届きます。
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
          onChange={(event) => {
            setEmail(event.target.value)
            setEdited(true)
            setError(null)
          }}
          placeholder="返信が必要な場合のみ"
          style={inputStyle}
        />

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
