import assert from 'node:assert/strict'
import { describe, it } from 'vitest'
import { summarizeFinalShapeWarnings } from './finalShapeWarnings'

describe('完成形状の警告の要約', () => {
  it('建物ごとの除外理由を件数と日本語の理由にまとめる', () => {
    const summary = summarizeFinalShapeWarnings([
      'Building 61 skipped (not printable): Not manifold',
      'Building 64 skipped (not printable): open bottom is not a single convex loop',
    ])
    assert.deepEqual(summary.skipped, [
      { index: 61, reason: '面が閉じていない' },
      { index: 64, reason: '底面が複雑で閉じられない' },
    ])
    assert.deepEqual(summary.others, [])
  })

  it('未知の理由はそのまま残す', () => {
    const summary = summarizeFinalShapeWarnings([
      'Building 3 skipped (not printable): render failed',
    ])
    assert.deepEqual(summary.skipped, [{ index: 3, reason: 'render failed' }])
  })

  it('建物以外の警告は別に残す', () => {
    const summary = summarizeFinalShapeWarnings(['地形がないため中空シェルを適用できませんでした'])
    assert.deepEqual(summary.skipped, [])
    assert.deepEqual(summary.others, ['地形がないため中空シェルを適用できませんでした'])
  })

  it('形式が違う行は警告のまま残す', () => {
    const summary = summarizeFinalShapeWarnings(['Building 5 skipped: unknown'])
    assert.deepEqual(summary.skipped, [])
    assert.deepEqual(summary.others, ['Building 5 skipped: unknown'])
  })
})
