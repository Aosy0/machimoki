/**
 * 完成形状生成時に core が返す警告のうち、建物ごとの除外理由
 * （`Building 12 skipped (not printable): ...`）を読み取って表示用にまとめる。
 * 小さな断片も含めて数十件になることがあるため、そのまま並べず概要と詳細に分ける。
 */
const BUILDING_SKIP_PATTERN = /^Building (\d+) skipped \(not printable\): (.+)$/

/** core が返す英語の除外理由を画面表示用の日本語にする。未知の理由はそのまま出す。 */
const REASON_LABELS: Record<string, string> = {
  'Not manifold': '面が閉じていない',
  'open bottom is not a single convex loop': '底面が複雑で閉じられない',
}

export interface BuildingSkipWarning {
  index: number
  reason: string
}

export interface FinalShapeWarningSummary {
  skipped: BuildingSkipWarning[]
  others: string[]
}

export function summarizeFinalShapeWarnings(warnings: string[]): FinalShapeWarningSummary {
  const skipped: BuildingSkipWarning[] = []
  const others: string[] = []
  for (const warning of warnings) {
    const match = BUILDING_SKIP_PATTERN.exec(warning)
    if (!match) {
      others.push(warning)
      continue
    }
    const reason = match[2]
    skipped.push({ index: Number(match[1]), reason: REASON_LABELS[reason] ?? reason })
  }
  return { skipped, others }
}
