/**
 * 文字列を「見た目の 1 文字」(書記素クラスタ)に分ける。
 *
 * コードポイントで切ると、結合絵文字(👨‍👩‍👧)・肌の色・国旗・結合文字の濁点が途中で割れ、
 * 別の絵文字や壊れた文字になって投稿される。長さを数えるためではなく、**切ってよい位置を知るため**に使う
 * (上限と比べる長さは今までどおり `String.prototype.length`)。
 */

/**
 * 直前の文字にくっつく文字。`Intl.Segmenter` が無いときの代わりにだけ使う。
 * 結合文字(異体字セレクタ・キーキャップを含む) / 肌の色 / ZWNJ・ZWJ / 半角カナの濁点・半濁点 /
 * 地域の旗のタグ文字 / ハングル字母の母音・終声。
 */
const EXTENDS_PREVIOUS =
  /^[\p{M}\p{Emoji_Modifier}\u200c\u200d\uff9e\uff9f\u{e0020}-\u{e007f}\u1160-\u11ff]$/u
const REGIONAL_INDICATOR = /^\p{Regional_Indicator}$/u
const ZWJ = '\u200d'

/** `Intl.Segmenter` を使わない版。迷ったらつなげる側に倒す(途中で切らないことが目的のため) */
export function splitGraphemesFallback(text: string): string[] {
  const out: string[] = []
  let previous = ''
  /** 国旗は地域記号 2 つで 1 文字。直前が「まだ相方のいない地域記号」か */
  let halfFlag = false
  for (const char of text) {
    const regional = REGIONAL_INDICATOR.test(char)
    const joins: boolean =
      out.length > 0 &&
      (EXTENDS_PREVIOUS.test(char) || previous === ZWJ || (regional && halfFlag))
    if (joins) out[out.length - 1] += char
    else out.push(char)
    halfFlag = regional && !joins
    previous = char
  }
  return out
}

/**
 * `Intl.Segmenter` は Chrome 87 以降にあり、ビルドの対象(chrome110)では常に使える。
 * それでも無い環境で投稿ごと落とさないよう、代わりを用意してある。
 */
export function splitGraphemes(text: string): string[] {
  if (typeof Intl === 'undefined' || typeof Intl.Segmenter !== 'function') {
    return splitGraphemesFallback(text)
  }
  const segmenter = new Intl.Segmenter('ja', { granularity: 'grapheme' })
  return Array.from(segmenter.segment(text), ({ segment }) => segment)
}
