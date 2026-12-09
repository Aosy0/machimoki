import { version } from '../../../package.json'

/** アプリのバージョン。ルートの package.json を唯一の情報源にする。 */
export const APP_VERSION = version

/**
 * 最新版を読み直す。HTML の HTTP キャッシュを避けるため、現在の URL に
 * タイムスタンプのクエリを付けてから置き換える（履歴は残さない）。
 */
export function reloadToLatest(): void {
  const url = new URL(window.location.href)
  url.searchParams.set('v', String(Date.now()))
  window.location.replace(url.toString())
}
