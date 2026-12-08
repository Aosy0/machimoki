/**
 * wrangler types が生成しない secret を補う。
 * 本番の FEEDBACK_ENDPOINT は wrangler secret put で設定する。
 */
interface Env {
  /** フィードバックの転送先 URL。未設定なら /api/feedback は 503 を返す。 */
  FEEDBACK_ENDPOINT?: string
  /** 転送時に追加する HTTP ヘッダー（JSON オブジェクト文字列）。 */
  FEEDBACK_HEADERS?: string
}
