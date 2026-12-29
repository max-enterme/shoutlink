/**
 * チャット入力欄への投稿と、投稿された自分のメッセージ要素の特定 (T5)。
 *
 * DOM に触る 3 モジュールのひとつ。セレクタは selectors.ts に集約してあり、
 * ここは「見つけた要素をどう操作するか」だけを持つ。
 *
 * ⚠️ 入力欄への値の入れ方・送信の起こし方は T1 未実施のため推測を含む。
 */
import { log } from './log'
import { getChatInput, getChatMessages, getMessageText, getSendButton } from './selectors'
import { waitFor } from './wait'

export type PostOutcome =
  | {
      status: 'posted'
      /** 投稿後に特定できた自分のメッセージ要素。特定できなければ null(固定はスキップされる) */
      element: HTMLElement | null
    }
  | { status: 'failed'; reason: 'no-input' | 'empty' | 'draft' | 'disabled' }

export type PostOptions = {
  root?: ParentNode
  /** 自分のメッセージが DOM に現れるのを待つ上限 */
  confirmTimeoutMs?: number
  confirmIntervalMs?: number
  /** テスト送信では前回の同じ文が残っていても、新しい投稿を待つ。 */
  onlyNewMessages?: boolean
}

/**
 * 入力欄にテキストを入れる。
 * TODO(T1): 実 DOM で要確認。YouTube の入力欄は contenteditable な div で、
 *           `input` イベントで内部状態を更新している想定。実際に送信ボタンが
 *           有効化されるかは実配信で確認するまで確証がない。
 */
function setInputValue(input: HTMLElement, text: string): void {
  if (input instanceof HTMLInputElement || input instanceof HTMLTextAreaElement) {
    input.value = text
    input.dispatchEvent(new Event('input', { bubbles: true }))
    return
  }

  input.textContent = text
  input.dispatchEvent(
    new InputEvent('input', { bubbles: true, data: text, inputType: 'insertText' }),
  )
}

/** 入力欄の文。画像になった絵文字は代替テキストで数える。 */
function inputText(input: HTMLElement): string {
  if (input instanceof HTMLInputElement || input instanceof HTMLTextAreaElement) return input.value
  const copy = input.cloneNode(true) as HTMLElement
  for (const img of copy.querySelectorAll('img')) img.replaceWith(img.alt)
  return copy.textContent ?? ''
}

function isDisabled(el: HTMLElement): boolean {
  if (el instanceof HTMLButtonElement && el.disabled) return true
  return el.getAttribute('aria-disabled') === 'true' || el.hasAttribute('disabled')
}

/**
 * Enter キーによる送信。送信ボタンが見つからないときのフォールバック。
 * TODO(T1): 実 DOM で要確認。
 */
function pressEnter(input: HTMLElement): void {
  for (const type of ['keydown', 'keypress', 'keyup'] as const) {
    input.dispatchEvent(
      new KeyboardEvent(type, { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true }),
    )
  }
}

/**
 * 投稿したメッセージ要素を、本文一致で新しい方から探す。
 * TODO(T1): 実 DOM で要確認。本来は投稿者が自分であることも見るべきだが、
 *           自分のチャンネルを DOM から特定する手段が未確認のため本文一致だけで判定している。
 */
function findOwnMessage(
  root: ParentNode,
  text: string,
  previous?: ReadonlySet<HTMLElement>,
): HTMLElement | null {
  const needle = text.replace(/\s+/g, ' ').trim()
  if (!needle) return null
  for (const message of getChatMessages(root).reverse()) {
    if (previous?.has(message)) continue
    if (getMessageText(message).includes(needle)) return message
  }
  return null
}

/**
 * テキストを投稿し、投稿された自分のメッセージ要素を返す。
 *
 * メッセージ要素が特定できなくても投稿自体は成立しているとみなす (AC6)。
 * その場合 `element: null` を返し、呼び出し側は固定をスキップする。
 */
export async function postMessage(text: string, opts: PostOptions = {}): Promise<PostOutcome> {
  const root = opts.root ?? document

  const input = getChatInput(root)
  if (!input) {
    log.warn('チャット入力欄が見つからない。投稿を諦める')
    return { status: 'failed', reason: 'no-input' }
  }

  if (!text.trim()) return { status: 'failed', reason: 'empty' }

  // 絵文字だけの下書きは textContent が空のこともある。
  const hasDraft = () => inputText(input).trim() !== '' || input.querySelector('img') !== null
  if (hasDraft()) return { status: 'failed', reason: 'draft' }
  input.focus()
  if (getChatInput(root) !== input || hasDraft()) return { status: 'failed', reason: 'draft' }
  setInputValue(input, text)
  // 入れた文をチャット側が整形する(絵文字を画像にする等)ことがあるので、直後の状態も自分の文とみなす。
  const placed = inputText(input)
  const holdsOwnText = () =>
    getChatInput(root) === input && [text, placed].includes(inputText(input))

  let sendButton = getSendButton(root)
  if (sendButton && isDisabled(sendButton)) {
    // 有効になるときにボタンが作り直されることもあるので、毎回探し直す。
    await waitFor(() => {
      sendButton = getSendButton(root)
      return sendButton && !isDisabled(sendButton) ? sendButton : null
    }, { timeoutMs: 1000, intervalMs: 100 })
  }

  // 入力の反映待ちに書き足された文や、差し替わった入力欄には触れない。
  if (!holdsOwnText()) return { status: 'failed', reason: 'draft' }
  if (sendButton && isDisabled(sendButton)) {
    // 自分で入れた文だけを戻す。無効なボタンを Enter で迂回しない。
    setInputValue(input, '')
    return { status: 'failed', reason: 'disabled' }
  }
  const previous = opts.onlyNewMessages ? new Set(getChatMessages(root)) : undefined
  if (sendButton) sendButton.click()
  else pressEnter(input)

  const element = await waitFor(() => findOwnMessage(root, text, previous), {
    timeoutMs: opts.confirmTimeoutMs ?? 5000,
    intervalMs: opts.confirmIntervalMs ?? 250,
  })

  if (!element) {
    log.warn('投稿したメッセージ要素を特定できなかった。固定はスキップされる')
    // 送れずに残った自分の文を下書きと取り違えると、以後の返礼が全部止まる。
    if (holdsOwnText()) setInputValue(input, '')
  }
  return { status: 'posted', element }
}
