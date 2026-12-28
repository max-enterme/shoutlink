import { afterEach, describe, expect, it, vi } from 'vitest'
import { splitGraphemes, splitGraphemesFallback } from '../src/graphemes'

/** 途中で切ると壊れる「見た目の 1 文字」 */
const CLUSTERS: [label: string, value: string][] = [
  ['サロゲートペア', '🎉'],
  ['家族(ZWJ で結合)', '👨‍👩‍👧‍👦'],
  ['肌の色', '👍🏽'],
  ['肌の色 + ZWJ', '👩🏽‍💻'],
  ['国旗', '🇯🇵'],
  ['地域の旗(タグ文字)', '🏴󠁧󠁢󠁥󠁮󠁧󠁿'],
  ['異体字セレクタ', '❤️'],
  ['数字のキーキャップ', '1️⃣'],
  ['結合文字の濁点', 'か\u3099'],
  ['結合文字の半濁点', 'は\u309a'],
  ['半角カナの濁点', 'ｶﾞ'],
  ['アクセントの結合文字', 'e\u0301'],
]

afterEach(() => vi.unstubAllGlobals())

describe('splitGraphemes', () => {
  it('Intl.Segmenter が使える環境で試験している', () => {
    expect(typeof Intl.Segmenter).toBe('function')
  })

  for (const [label, value] of CLUSTERS) {
    it(`${label} を 1 文字として扱う`, () => {
      expect(splitGraphemes(`あ${value}${value}b`)).toEqual(['あ', value, value, 'b'])
    })

    it(`${label} を Intl.Segmenter が無くても 1 文字として扱う`, () => {
      vi.stubGlobal('Intl', {})
      expect(splitGraphemes(`あ${value}${value}b`)).toEqual(['あ', value, value, 'b'])
    })
  }

  it('つなげると元の文字列に戻る(空文字・壊れたサロゲートも)', () => {
    for (const text of ['', 'abc', 'れい さん', '🇯🇵🇺🇸🇯', '\ud83c', '\u3099先頭']) {
      expect(splitGraphemes(text).join('')).toBe(text)
      expect(splitGraphemesFallback(text).join('')).toBe(text)
    }
  })
})
