/**
 * テンプレート + RedirectEvent → 投稿文 (AC2 / AC5)。
 * DOM に触らない純関数。
 */
import { splitGraphemes } from './graphemes'
import type { RedirectEvent } from './types'

/**
 * ライブチャット 1 メッセージの文字数上限。
 *
 * ⚠️ 200 は一般に知られている値だが、このプロジェクトでは未検証。
 *    しかも**「超えたら弾かれるか」は拡張経由では観測できない** — `compose` は必ず上限以下に
 *    切り詰めて返すので、この拡張が 200 字超を投稿することが構造上あり得ないため(003 plan.md R1)。
 *    003 の T6(実配信での通し確認)で見るのは「**ちょうど 200 字**の文面が通ること」まで。
 *    実値そのものを知りたい場合はチャット入力欄へ直接貼って確かめる。
 */
export const MAX_MESSAGE_LENGTH = 200

/**
 * **自由文 1 件**の保存上限 (`DirectoryEntry.message` / AC6)。
 *
 * ⚠️ `MAX_MESSAGE_LENGTH`(**投稿文全体**の上限)とは別物。同じ 200 だが意味が違うので、
 *    片方を動かしたときにもう片方が黙って変わらないよう**別の定数として切ってある。**
 *    定型部分と URL が先に場所を食うため、自由文が 200 字まるごと投稿に載ることは構造上あり得ない。
 *
 * ⚠️ **単位はコードポイント**(`Array.from(value).length`)。`String.prototype.length` ではない。
 *    自由文は絵文字が入るのが普通で、UTF-16 コードユニットで数えると絵文字が 2 と数えられ、
 *    **設定画面の検証と保存時の切り詰めで数が食い違う。**この定数を使う側は全部この単位で数える。
 */
export const MAX_ENTRY_MESSAGE_LENGTH = 200

const PLACEHOLDER = /\{(name|url|msg)\}/g
const CONTROL_CHARS = new RegExp('[\\u0000-\\u001f\\u007f]+', 'g')

/**
 * 自由文を削るときに、これ未満しか残せないなら**自由文ごと落とす** (AC4)。
 * 「あ…」だけが残る文面は、書いた側の意図が伝わらないうえ意味が変わりうるため。
 */
const MIN_KEPT_MESSAGE_LENGTH = 10

/** 改行・制御文字を落として 1 行に潰す。チャット入力欄は 1 行のため */
function sanitize(value: string): string {
  return value.replace(CONTROL_CHARS, ' ').replace(/\s+/g, ' ').trim()
}

/** テンプレートへ差し込む値。すべて差し込み前に `sanitize` 済みである前提 */
export type TemplateValues = {
  /** `{name}` — 呼び名(未設定ならハンドル / 検知した表示名) */
  name: string
  /** `{url}` — 送信元チャンネル URL */
  url: string
  /** `{msg}` — 送信元ごとの自由文。空文字なら `{msg}` は消える (AC2) */
  message: string
}

/**
 * **1 パス**で差し込む。差し込んだ値の中に `{name}` `{url}` `{msg}` が含まれていても
 * 再展開しない (AC9)。**`{msg}` だけ先に別の `replace` で埋めてはいけない** —
 * そうすると自由文の中の `{url}` が後段で展開される。
 *
 * 空の `{msg}` を落としたあとの余った空白は、最後の `sanitize` が 1 つに畳む (AC2)。
 */
function render(template: string, values: TemplateValues): string {
  return sanitize(
    template.replace(PLACEHOLDER, (_, key: string) =>
      key === 'name' ? values.name : key === 'msg' ? values.message : values.url,
    ),
  )
}

/**
 * 「…」を付けて上限に収まる、`text` の**最長**の先頭部分を返す(「…」は含まない)。
 * 1 文字も残せなければ `null`。**見た目の 1 文字の途中では切らない。**
 *
 * ⚠️ **削る量を算術で見積もらない。** 上限は UTF-16 コードユニットで数えるのに、削る単位は
 *    見た目の 1 文字で、絵文字では 1 : 2 以上にずれる。テンプレートが同じ値を複数回使えば
 *    さらに 1 : n になる。見積もると過剰に削ったり、逆に足りずに URL が切れたりする。
 *    **実際に組み立てた長さ**で決める。出力長は残す長さに対して単調非減少なので二分探索でよい。
 */
function longestFittingPrefix(
  text: string,
  maxLength: number,
  build: (kept: string) => string,
): string | null {
  const chars = splitGraphemes(text)
  const prefix = (count: number): string => chars.slice(0, count).join('')
  let lo = 1
  // 全部残す形は既に収まらないと分かっている(呼び出し元が確認済み)ので 1 つ手前から
  let hi = chars.length - 1
  let best: string | null = null
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    const kept = prefix(mid)
    if (build(`${kept}…`).length <= maxLength) {
      best = kept
      lo = mid + 1
    } else {
      hi = mid - 1
    }
  }
  return best
}

/** 上限までの先頭部分。**見た目の 1 文字の途中では切らない**ので、上限より短くなることがある */
function truncate(text: string, maxLength: number): string {
  let out = ''
  for (const char of splitGraphemes(text)) {
    if (out.length + char.length > maxLength) break
    out += char
  }
  return out
}

/**
 * 最終手段: 文を後ろから削る。**URL は途中で切らず、少なくとも 1 つは残す。**
 *
 * - 先頭の `{url}` までが上限に収まる → 今までどおり末尾を切る。
 *   2 つ目以降の `{url}` の途中に当たったら、その URL は丸ごと落とす
 * - 収まらない → 先頭の `{url}` の**手前の文**を削って「文… URL」にする
 * - URL 自体が上限より長い → 途中で切れたリンクは開けないので、URL を落として文だけにする
 */
function truncateKeepingUrl(template: string, values: TemplateValues, maxLength: number): string {
  const full = render(template, values)
  const { url } = values
  const placeholders = url ? [...template.matchAll(/\{url\}/g)].map((match) => match.index) : []
  if (placeholders.length === 0) return truncate(full, maxLength)

  if (url.length > maxLength) return truncate(render(template, { ...values, url: '' }), maxLength)

  for (const [order, index] of placeholders.entries()) {
    const end = render(template.slice(0, index + '{url}'.length), values).length
    if (end <= maxLength) continue
    if (order === 0) {
      const lead = render(template.slice(0, index), values)
      const kept = truncate(lead, maxLength - url.length - '… '.length).trimEnd()
      return kept ? `${kept}… ${url}` : url
    }
    const start = end - url.length
    if (start < maxLength) return truncate(full, start).trimEnd()
    break
  }
  return truncate(full, maxLength)
}

export type ComposeOptions = {
  /** 既定は MAX_MESSAGE_LENGTH */
  maxLength?: number
  /**
   * `{msg}` に差し込む自由文 (AC1)。**辞書からの解決は呼び出し側の役目** —
   * `composer.ts` は辞書を知らないままでいる(単体テストの容易さを壊さない / plan.md)。
   */
  message?: string
}

/**
 * 差し込む相手。**「誰に・どの URL で」だけを持つ** (004 / plan.md 3.)。
 *
 * `RedirectEvent` を受けない形にしてあるのは、コメント経路には `RedirectEvent` が無いため
 * (リダイレクトを受けていないので作れない)。**引き金の種類を composer に持ち込まない。**
 */
export type ComposeTarget = {
  /** `{name}` に入る値。**呼び出し側が辞書から解決して渡す** */
  name: string
  /** `{url}` に入る値。**辞書に登録されている URL**(コメントから取った URL ではない / 004 AC5) */
  url: string
}

/**
 * テンプレートに `{name}` `{url}` `{msg}` を差し込む。
 *
 * - 差し込みは 1 パスで行う。値の中に `{url}` のような文字列が含まれても再展開しない (AC9)。
 * - 未知のプレースホルダ(`{foo}`)はそのまま残す。
 * - 上限を超える場合、**自由文 → 表示名 → 文の後ろ**の順に削る (AC3)。
 *   文を削るのは自由文と表示名を削っても収まらないときだけで、**そのときも URL は途中で切らない**
 *   (`truncateKeepingUrl`)。どの段でも見た目の 1 文字の途中では切らない。
 *
 * ⚠️ **リダイレクト返礼とコメント返しで規則を分けない。**004 が足したのは
 *    「`RedirectEvent` ではなく `{ name, url }` を受ける」ことと、`{msg}` に渡す値を
 *    **呼び出し側が選ぶ**ことだけで、削り順も切り出し単位も 003 のものをそのまま使う
 *    (spec.md D4 / 004 AC16)。
 */
export function composeText(
  template: string,
  target: ComposeTarget,
  opts: ComposeOptions = {},
): string {
  const maxLength = opts.maxLength ?? MAX_MESSAGE_LENGTH
  const url = sanitize(target.url)
  const name = sanitize(target.name)
  const message = sanitize(opts.message ?? '')

  const full = render(template, { name, url, message })
  if (full.length <= maxLength) return full

  // --- 1. 自由文を削る (AC3) ---------------------------------------------
  // 溢れる主因は自由文側。利用者が自分で書いたものより、相手の名前が消えるほうが事故として大きい。
  if (message) {
    const build = (kept: string): string => render(template, { name, url, message: kept })
    const kept = longestFittingPrefix(message, maxLength, build)
    if (kept !== null && Array.from(kept).length >= MIN_KEPT_MESSAGE_LENGTH) return build(`${kept}…`)

    // 10 字未満しか残せない → **自由文ごと落として**次の段へ (AC4)。
    // 落とした形は AC2(自由文が未登録のとき)と同じになる
    const current = render(template, { name, url, message: '' })
    if (current.length <= maxLength) return current
  }

  // --- 2. 表示名を削る ------------------------------------------------------
  // **組み立てた長さで決める**ので、`{name}` を何回使う文面でも必要な分だけ短くなる。
  //
  // 自由文は**この時点で必ず落ちている** — 少しでも残せるなら上で return しているため。
  // 「縮めた自由文を残したまま表示名を削る」経路は存在しないので `''` を直接渡す
  const buildWithName = (kept: string): string => render(template, { name: kept, url, message: '' })
  const keptName = longestFittingPrefix(name, maxLength, buildWithName)
  if (keptName !== null) return buildWithName(`${keptName}…`)

  // --- 3. 文を後ろから削る(最終手段。**URL は途中で切らない**) -------------
  return truncateKeepingUrl(template, { name, url, message: '' }, maxLength)
}

/**
 * リダイレクト返礼の文面 (001 / 003)。**`composeText` の薄いラッパ。**
 *
 * 004 で本体を `{ name, url }` 化したときに、既存の呼び出し側を書き換えずに済ませるためのもの。
 * **ここに規則を足さない** — 足すなら `composeText` 側で、両方の経路に効く形にする。
 */
export function compose(template: string, event: RedirectEvent, opts: ComposeOptions = {}): string {
  return composeText(
    template,
    { name: event.sourceChannelName, url: event.sourceChannelUrl },
    opts,
  )
}

/**
 * 展開後の投稿文の長さ(**切り詰める前**)。設定画面の残り文字数の算出用 (AC8)。
 *
 * ⚠️ 数える単位は `compose` が上限と比べるのと**同じ `String.prototype.length`**。
 *    ここだけコードポイントで数えると、「あと 3 字」と出したのに投稿時に削られる、
 *    という嘘になる(自由文の保存上限 `MAX_ENTRY_MESSAGE_LENGTH` の単位とは別物)。
 */
export function composedLength(template: string, values: TemplateValues): number {
  return render(template, {
    name: sanitize(values.name),
    url: sanitize(values.url),
    message: sanitize(values.message),
  }).length
}

/**
 * 上限に対する残り文字数 (AC8)。**負でも保存は妨げない** — 投稿時に
 * AC3 / AC4 の規則で削られるだけなので、設定画面は「負である」と分かる形で出せばよい。
 */
export function remainingLength(
  template: string,
  values: TemplateValues,
  maxLength: number = MAX_MESSAGE_LENGTH,
): number {
  return maxLength - composedLength(template, values)
}
