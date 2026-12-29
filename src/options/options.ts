/**
 * 設定 UI (T7)。テンプレート編集 / ON・OFF / 固定モード / 辞書の行ごとのテスト送信。
 */
import { resolveChannelPage } from '../channel-id'
import { compose, composeText } from '../composer'
import { ConfigTooLargeError, DEFAULT_CONFIG, loadConfig, saveConfig } from '../config'
import { normalizeChannelUrl } from '../detector'
import { log } from '../log'
import {
  directoryKey,
  displayHandle,
  displayNameFor,
  findEntry,
  initialForAvatar,
  loadDirectory,
  onDirectoryChanged,
  removeEntry,
  saveDirectory,
  sortForDisplay,
  upsertChannelIcon,
  upsertChannelId,
  upsertChannelName,
  upsertCommentMessage,
  upsertMessage,
  upsertNickname,
  setReplyToComment,
} from '../directory'
import type { Directory, DirectoryEntry } from '../directory'
import { loadPostLog, onPostLogChanged } from '../post-log'
import type { PostLog } from '../post-log'
import { clearReplyHistory } from '../reply-ledger'
import { TEST_SEND_TYPE } from '../test-send'
import type { TestSendKind, TestSendRequest, TestSendResponse } from '../test-send'
import type { Config, PinMode, RedirectEvent } from '../types'
import {
  captureRowDraft,
  entryRemainingLength,
  focusKey,
  formatRemaining,
  hasMsgPlaceholder,
  ineffectiveReasons,
  isRowField,
  restoreSelection,
  rowDraftValues,
  validateEntryMessage,
} from './message-field'
import type { FocusTarget, RowDraft, RowField } from './message-field'
import {
  alwaysOnNotices,
  channelIdRowStatus,
  hasDuplicateChannelId,
  needsChannelIdResolution,
  retryAllLabel,
  unresolvedChannelIdEntries,
} from './notices'
import { orderStudioTabsForTestSend, testSendAvailability, testSendResultMessage } from './test-send'

/** プレビュー用のダミー。実在するチャンネルは使わない */
const SAMPLE_EVENT: RedirectEvent = {
  sourceChannelName: 'example-channel',
  sourceChannelUrl: 'https://www.youtube.com/@example-channel',
  detectedAt: 0,
}

/**
 * プレビューの `{msg}` に入れる見本の自由文。
 * **プレビューに自由文を含める**ことで、`{msg}` を足したときの見た目がその場で分かる (AC7)。
 */
const SAMPLE_MESSAGE = 'いつも遊びに来てくれてありがとう!'

/** コメント返しのプレビュー用。**リダイレクト返礼とは別の自由文**であることが見て分かる文にする */
const SAMPLE_COMMENT_MESSAGE = '今日も来てくれてうれしい!'

export type OptionsTab = 'basic' | 'directory' | 'history' | 'dev'
export type OptionsHandle = { ready: Promise<void>; dispose: () => void }

function el<T extends HTMLElement>(id: string): T {
  const found = document.getElementById(id)
  if (!found) throw new Error(`要素が見つからない: #${id}`)
  return found as T
}

export function initOptions(): OptionsHandle {
const enabled = el<HTMLInputElement>('enabled')
const template = el<HTMLTextAreaElement>('template')
const pinMode = el<HTMLSelectElement>('pinMode')
const showManualTrigger = el<HTMLInputElement>('showManualTrigger')
const debug = el<HTMLInputElement>('debug')
const commentReplyEnabled = el<HTMLInputElement>('commentReplyEnabled')
const commentTemplate = el<HTMLTextAreaElement>('commentTemplate')
const commentTemplateWarning = el<HTMLElement>('commentTemplateWarning')
const commentMismatch = el<HTMLElement>('commentMismatch')
const channelIdDuplicate = el<HTMLElement>('channelIdDuplicate')
const channelIdRetryRow = el<HTMLElement>('channelIdRetryRow')
const retryChannelIds = el<HTMLButtonElement>('retryChannelIds')
const dirList = el<HTMLElement>('dirList')
const dirDetail = el<HTMLElement>('dirDetail')
const dirDetailHeader = el<HTMLElement>('dirDetailHeader')
const dirFilterInput = el<HTMLInputElement>('dirFilter')
const fetchAllIconsButton = el<HTMLButtonElement>('fetchAllIcons')
const fetchAllIconsStatus = el<HTMLElement>('fetchAllIconsStatus')
const directoryStatus = el<HTMLElement>('directoryStatus')
const newHandle = el<HTMLInputElement>('newHandle')
const newNickname = el<HTMLInputElement>('newNickname')

const addEntry = el<HTMLButtonElement>('addEntry')
const templateWarning = el<HTMLElement>('templateWarning')
const postLogRows = el<HTMLElement>('postLogRows')
const postLogStatus = el<HTMLElement>('postLogStatus')
const clearPostLogButton = el<HTMLButtonElement>('clearPostLog')

// --- 呼び名の辞書 ---------------------------------------------------------

let directory: Directory = []
let directoryLoaded = false

/**
 * テンプレート欄の**編集(未保存)に追従して**更新するもの (AC7 / AC8)。
 * 行ごとの残り文字数は行の生成時にここへ積み、テンプレートの `input` でまとめて叩く。
 */
const templateDependents: Array<() => void> = []

/**
 * **未保存の入力を再描画で落とさないための下書き**(鍵は `directoryKey`)。
 *
 * `renderDirectory` は行を全部作り直す。作り直しは自分の保存(`persistDirectory`)だけでなく、
 * `chrome.storage.onChanged`(自分の書き込みでも発火する)からも来る。素直に作り直すと、
 * **AC6 で弾かれてまだ直していない自由文**が、別の行を保存・削除・新規登録した拍子に
 * 保存済みの値へ巻き戻って消える。「保存していません」と出した本人の入力を消してしまう。
 *
 * 行の差分更新にはしていない。並び替え(`sortForDisplay`)込みで差分を取る手間に対して、
 * **消えてはいけないのは入力欄の値だけ**なので、退避 → 書き戻しで足りる。
 *
 * 何を残すかの判定は `message-field.ts` の `captureRowDraft` / `rowDraftValues`(純関数)にあり、
 * `tests/options.test.ts` で固定してある。**この配線そのものはテストしていない** —
 * `options.ts` は import した時点で要素 id を要求する副作用モジュールで、DOM 配線は
 * テストしない建て付けのため(plan.md「options のテストを書けるようにする」)。
 * jsdom で組み上げて手で確認した経路: 未保存の 250 字 → 別の行の保存 / 別の行の削除 /
 * ＋ の欄からの再登録、および削除した行の下書きが復活しないこと。
 */
const rowDrafts = new Map<string, RowDraft>()

/**
 * いま画面に出ている行。再描画の直前に下書きを回収するために持つ。
 * `shown` は**描いたときに入力欄へ入れた値**で、「人が触ったか」の判定に要る。
 */
const liveRows: Array<{
  key: string
  url: string
  shown: { nickname: string; message: string }
  /** `shown` が保存済みの値ではなく下書きから来たか(`captureRowDraft` の条件 2 を飛ばす) */
  shownFromDraft: boolean
  read: () => RowDraft
  /** コメント返し用の自由文。**同じ仕組みを field ごとに持つ**(組を跨がない / AC16) */
  comment?: {
    shown: { nickname: string; message: string }
    shownFromDraft: boolean
    read: () => RowDraft
  }
}> = []

/**
 * 画面に出ている行の入力を下書きへ退避する。**行を消す前に呼ぶ。**
 * 触られていない行・保存に反映済みの行・辞書から消えた行の下書きは捨てる
 * (古い値が勝ち続けると、他のタブや ＋ の欄からの変更が画面に出なくなる)。
 */
/**
 * 右ペインに出している行(007 / AC6 で `expandedRows` の展開から置き換え)。
 * `directoryKey(url)`。**`null` は「まだ選んでいない」**。選択状態は保存しない
 * (AC13 が「展開状態は保存しなくてよい」としていたのと同じ扱いをそのまま引き継ぐ)。
 */
let selectedKey: string | null = null

/** 左の一覧の絞り込み(AC11)。空文字は「絞らない」。呼び名とハンドルに大小無視で当たる */
let dirFilter = ''

/** コメント返し用の自由文の下書き。リダイレクト側と同じ仕組みを field ごとに持つ */
const commentDrafts = new Map<string, RowDraft>()

// --- 再描画をまたいでフォーカスとキャレットを戻す (T17) ----------------------
//
// **下書きは値を守るが、フォーカスとキャレットは守らない。**T17 で「fetch が返った瞬間」
// という人の操作と無関係な再描画ができたので、入力中に作り直されると打鍵が捨てられる。
// 判定・丸めは `message-field.ts` の純関数(`restoreSelection`)にあり、ここは
// **どの欄が作り直されたかを覚えて戻すだけ。**

/** 作り直した入力欄。鍵は `focusKey(directoryKey, 欄)` */
const focusables = new Map<string, HTMLInputElement>()

/** 入力欄を `focusables` に登録し、フォーカスの持ち主を DOM 側にも書いておく */
function registerFocusable(input: HTMLInputElement, key: string, field: RowField): void {
  // `dataset` に持たせるのは、**フォーカスを覚えるとき `activeElement` から逆に引ける**ようにするため
  input.dataset.rowKey = key
  input.dataset.rowField = field
  focusables.set(focusKey(key, field), input)
}

/** 再描画の直前に、いまフォーカスがある辞書の入力欄を覚える。無ければ `null` */
function captureFocusTarget(): FocusTarget | null {
  const active = document.activeElement
  if (!(active instanceof HTMLInputElement)) return null
  const key = active.dataset.rowKey
  const field = active.dataset.rowField
  // ＋ の欄・チェックボックス・辞書の外の入力には `dataset` が付いていない
  if (!key || !isRowField(field)) return null
  return {
    key,
    field,
    selectionStart: active.selectionStart,
    selectionEnd: active.selectionEnd,
  }
}

/**
 * 作り直した行へフォーカスとキャレットを戻す。
 * **欄が消えていたら何もしない**(行を削除した / 展開を畳んだ場合)。
 */
function restoreFocusTarget(target: FocusTarget | null): void {
  const input = target ? focusables.get(focusKey(target.key, target.field)) : undefined
  const selection = restoreSelection(target, input ? input.value.length : null)
  if (!input || !selection) return
  // ⚠️ **`preventScroll` を外さない。**`focus()` は既定で対象を可視域まで**スクロールする。**
  //    この再描画は fetch の完了や `onDirectoryChanged` からも来る = **人の操作と無関係な瞬間**に
  //    走る。既定のままだと、入力欄にフォーカスを置いたまま投稿履歴まで下げた画面が、
  //    解決が返った拍子に辞書の行まで**勝手に跳ね上がる。**
  //    直そうとした事故(人が触っていないのに画面が動く)が、打鍵の代わりにスクロール位置で再発する。
  input.focus({ preventScroll: true })
  // `setSelectionRange` が動かすのは**欄の内部スクロール**だけなので、ここは既定のままでよい
  input.setSelectionRange(selection.start, selection.end)
}

/**
 * **辞書から消えた行の「行ごとの状態」を、ここで全部まとめて捨てる。**
 * 鍵はどれも `directoryKey(url)` なので、**同じハンドルを ＋ から再登録すると
 * 前の行の状態がそのまま新しい行に付く。**
 *
 * ⚠️ **`liveRows` からは切り離してある**(007 / T4〜T6)。絞り込み(`dirFilter`)で
 *    `#dirList` に作っていない行は `liveRows` に入らないので、`liveRows` を基準に掃除すると
 *    **絞り込んでいる間に別のタブで削除された行の状態が残り続ける。**掃除は `directory`
 *    (辞書そのもの)と直接突き合わせる。
 *
 * ⚠️ **行ごとの状態を足したら、この掃除にも足すこと。**ここは 2 度踏んでいる:
 *    ① 掃除をコメント側の `if (!row.comment) continue` の後ろに置いていたため、
 *      `row.comment` が**展開している行にしか付かない**ことで
 *      **畳んだまま削除した行のコメント側の下書きだけが残った**
 *      (再登録すると、弾かれた 200 字超が赤枠つきで復活する)
 *    ② T17 で足した `channelIdErrors` を掃除から漏らした。
 *      解決に失敗した行を削除して同じハンドルを登録し直すと、**1 度も取りに行っていないのに**
 *      「チャンネル ID を取得できませんでした: …」が出る(AC17 の「理由を画面に出す」の誤表示)
 *    ③ T9 で足した `testSendStates` も同じ穴を踏む。消さずに残すと、削除して登録し直した
 *      行に前の行のテスト送信結果がそのまま出る
 *
 * ⚠️ **`resolvingKeys` / `resolvingChannelIdKeys` はここで消さない。**あれは「いま fetch が
 *    飛んでいる」という実行中の事実で、持ち主は `resolveEntryChannelId` / `fetchAllIcons` の
 *    それぞれの `finally`(必ず消える)。外から消すと**多重に走らせない歯止めが外れ**、
 *    同じ URL へ 2 本目が飛びうる(F16)。
 *    行が消えている間に出る「解決中…」の表示は、その `finally` の再描画で自然に消える
 *    (`channelIdErrors` と違い、**残り続ける嘘にならない**)
 */
function cleanupStaleRowState(): void {
  const existingKeys = new Set(directory.map((entry) => directoryKey(entry.url)))
  for (const key of [...rowDrafts.keys()]) if (!existingKeys.has(key)) rowDrafts.delete(key)
  for (const key of [...commentDrafts.keys()]) if (!existingKeys.has(key)) commentDrafts.delete(key)
  for (const key of [...channelIdErrors.keys()]) if (!existingKeys.has(key)) channelIdErrors.delete(key)
  for (const key of [...testSendStates.keys()]) if (!existingKeys.has(key)) testSendStates.delete(key)
  if (selectedKey !== null && !existingKeys.has(selectedKey)) selectedKey = null
}

function captureRowDrafts(): void {
  cleanupStaleRowState()
  for (const row of liveRows) {
    const saved = findEntry(directory, row.url)
    // 消えた行は上の `cleanupStaleRowState` が掃除済み。ここでは書く先が無いので飛ばすだけ
    if (!saved) continue
    const draft = captureRowDraft(saved, row.shown, row.read(), row.shownFromDraft)
    if (draft) rowDrafts.set(row.key, draft)
    else rowDrafts.delete(row.key)

    if (!row.comment) continue
    // コメント側は `message` の位置に `commentMessage` を入れて同じ判定を通す
    const commentDraft = captureRowDraft(
      { nickname: saved.nickname, message: saved.commentMessage },
      row.comment.shown,
      row.comment.read(),
      row.comment.shownFromDraft,
    )
    if (commentDraft) commentDrafts.set(row.key, commentDraft)
    else commentDrafts.delete(row.key)
  }
  liveRows.length = 0
}

/** 保存前のテンプレート欄の値。空ならプレビューと同じく既定テンプレートで見積もる */
function currentCommentTemplate(): string {
  return commentTemplate.value.trim() ? commentTemplate.value : DEFAULT_CONFIG.commentTemplate
}

function currentTemplate(): string {
  return template.value.trim() ? template.value : DEFAULT_CONFIG.template
}

/** 常時表示の 1 本を要素へ書く。**空なら消す**(前の内容を残さない) */
function setNotice(target: HTMLElement, message: string | null): void {
  target.textContent = message ?? ''
  target.hidden = message === null
}

/**
 * **いつ見ても正しい**必要があるものを、まとめて描き直す
 * (003 AC7 / AC13 の常時表示 / AC16 の警告 / AC17 の重複警告)。
 *
 * **判定は 1 つの純関数 `alwaysOnNotices` が 4 本まとめて返す**(`notices.ts`)。
 * ここは返ってきたものを要素へ書くだけ。
 *
 * ⚠️ **描画関数を種類ごとに分けて、この関数から個別に呼ぶ形へ戻さない。**
 *    その形は「新しく足した 1 本だけ呼び忘れる」「呼び出しが自分自身に化ける」を型検査が
 *    通してしまう。実際 2026-08-16 に**この関数が自分自身を呼ぶ**版が入り、設定画面が
 *    開いた瞬間に落ちて**辞書も常時表示も 1 つも描かれなかった。**
 *    `tests/options.test.ts` が見張れるのは純関数の側だけなので、DOM 側は薄く保つ。
 */
function renderAlwaysOnNotices(): void {
  const notices = alwaysOnNotices({
    template: currentTemplate(),
    commentTemplate: currentCommentTemplate(),
    commentReplyEnabled: commentReplyEnabled.checked,
    directory,
  })
  setNotice(templateWarning, notices.templateWarning)
  setNotice(commentTemplateWarning, notices.commentTemplateWarning)
  setNotice(commentMismatch, notices.commentMismatch)
  setNotice(channelIdDuplicate, notices.duplicateChannelId)
  renderChannelIdRetryAll()
}

let usesMessage = hasMsgPlaceholder(currentTemplate())
let usesCommentMessage = hasMsgPlaceholder(currentCommentTemplate())

function refreshTemplateDependent(): void {
  // 辞書の警告が変わるのは {msg} の有無が変わったときだけ。残り字数は毎回更新する。
  const next = hasMsgPlaceholder(currentTemplate())
  const nextComment = hasMsgPlaceholder(currentCommentTemplate())
  if (usesMessage !== next || usesCommentMessage !== nextComment) {
    usesMessage = next
    usesCommentMessage = nextComment
    renderDirectory()
    return
  }
  renderAlwaysOnNotices()
  for (const update of templateDependents) update()
}

function setDirectoryStatus(message: string): void {
  directoryStatus.textContent = message
}

// 同じ画面からの変更は順番に、直前に保存できた辞書にだけ適用する。
// 書き込み前に directory を変えると、失敗した内容が別の行の保存に混ざる。
let writing = Promise.resolve()
function writeDirectory(update: (current: Directory) => Directory): Promise<boolean> {
  const result = writing.then(async () => {
    const current = directory
    const next = update(current)
    if (next === current) return false
    await saveDirectory(next)
    if (directory === current) directory = next // 待っている間の変更通知を戻さない
    return true
  })
  writing = result.then(() => {}, () => {})
  return result
}

let editFailures = 0
function reportSaveFailure(err: unknown): void {
  editFailures++
  log.error('辞書の保存に失敗した:', err)
  setDirectoryStatus('辞書を保存できませんでした。空き容量を確認して、もう一度お試しください')
}

async function persistDirectory(
  message: string,
  update: (current: Directory) => Directory,
  existingUrl?: string,
): Promise<boolean> {
  const failuresBefore = editFailures
  try {
    const saved = await writeDirectory((current) =>
      existingUrl && !findEntry(current, existingUrl) ? current : update(current),
    )
    // すぐ次の行を編集した場合も、直前の保存失敗を成功表示で隠さない。
    if (saved && failuresBefore === editFailures) setDirectoryStatus(message)
    return saved
  } catch (err) {
    reportSaveFailure(err)
    return false
  } finally {
    renderDirectory()
  }
}

// --- チャンネル ID の解決 (AC17) --------------------------------------------
//
// **解決するのはこの画面だけ。**ライブチャット側 (`main.ts`) からは呼ばない
// (配信中にネットワークを走らせない)。引き金は 2 つだけ:
//   ① 「コメントに反応する」を **ON にしたとき**
//   ② **未解決の行に対する明示的な再試行**(展開したときの個別 / 辞書の上のまとめて)
// **辞書を開いただけでは 1 件も取りに行かない。**

/**
 * いま fetch を走らせている行(鍵は `directoryKey`)。**同じ行を多重に走らせない**
 * (`resolveEntryChannelId` と `fetchAllIcons` の両方がここに足す / F16)。
 */
const resolvingKeys = new Set<string>()
// まとめて取得中に同じ行で ID を要求されたときだけ、進行中の取得結果を共有する。
const bulkPages = new Map<string, ReturnType<typeof resolveChannelPage>>()

/**
 * いま**チャンネル ID を**解決している行(鍵は `directoryKey`)。表示と二重処理の防止に使い、
 * `resolvingKeys` とは別に持つ(F17)。
 *
 * ⚠️ **`resolvingKeys` をそのまま「解決中…」の表示に使わない。**`fetchAllIcons` は
 *    ID の保存を頼まれていなくても `resolvingKeys` に足すので、それをそのまま使うと
 *    「アイコンだけ取りに行っている行」にまで「チャンネル ID を解決中…」と出て、
 *    既に持っている `channelId` の表示を隠してしまう(この塊が作った退行)。
 */
const resolvingChannelIdKeys = new Set<string>()

/**
 * 直近の失敗の理由(鍵は `directoryKey`)。**保存しない。**
 * 「取れなかった」は端末とその時のネットワークの話で、辞書に書くと次に開いたときに
 * 古い理由が事実のように残る。画面を開き直したら消えてよい(印は `channelId` が空である
 * 事実のほうから出る)。
 */
const channelIdErrors = new Map<string, string>()

/** 「まとめて再試行」が走っているか。**重ねて押させない** */
let bulkResolving = false
let bulkSaveFailed = false

/**
 * 「アイコンと表記名を取得」が走っているか。**`bulkResolving` とは別のフラグ**
 * (引き金も対象も別なので、片方が走っている間にもう片方を止める必要が無い / plan.md 確定値)
 */
let bulkIconFetching = false

// --- テスト送信 (006 / T9) ---------------------------------------------------
//
// 展開した行にだけ出す 2 ボタン(確定値 A / C)。履歴を消費せず、`chrome.tabs.sendMessage` で
// ライブチャットのタブへ直接送る(`handle()` を通らない別経路。判断は `../test-send.ts`)。

/**
 * 行ごとの応答待ち状態(鍵は `directoryKey`)。**どれか 1 行でも応答待ちなら、全行の
 * テスト送信ボタンを無効にする**(AC13 / 006 レビュー #4。1 つしかない入力欄の奪い合いを防ぐ)。
 * 前回の結果メッセージも保つ(応答が来るまでの間は最後の結果を出したままにする)。
 */
const testSendStates = new Map<string, { busy: boolean; message: string | null }>()

/**
 * ライブチャットのタブを、宛先として先に試す順に並べる(plan.md「宛先タブの決め方」)。
 *
 * `content_scripts.matches` は `live_chat*` だけだが、管制室の埋め込みチャットはタブの URL が
 * `studio.youtube.com/video/<id>/livestreaming` なので、候補は `studio.youtube.com/*` で広く取る
 * (チャットは `all_frames: true` で入った iframe 側にいる)。
 *
 * **並べ替え自体は `orderStudioTabsForTestSend`(純関数)に切り出してある。**
 * `manifest.json` は `options_ui.open_in_tab: true` なので、ボタンを押した時点で
 * 「最後にフォーカスされたウィンドウのアクティブなタブ」は設定画面そのもの — `active` は
 * 当てにできない。
 *
 * ⚠️ `@types/chrome@0.0.268` に `lastAccessed` の型は無い(Chrome 121+ で追加された
 * プロパティ)。ここでだけ局所的に型を足す
 */
async function orderedStudioTabs(): Promise<chrome.tabs.Tab[]> {
  const tabs = (await chrome.tabs.query({ url: 'https://studio.youtube.com/*' })) as (chrome.tabs.Tab & {
    lastAccessed?: number
  })[]
  return orderStudioTabsForTestSend(tabs)
}

/**
 * テスト送信を実際に送る。**`main.ts` の `handle()` は通らない**(履歴を消費しない / AC8)。
 *
 * 候補タブへ**先頭から順に**送り、**最初に応答したところで打ち切る**
 * (打ち切らないと複数タブへ二重投稿する)。コンテントスクリプトが入っていないタブ・
 * 応答するフレームが無いタブは接続エラーで落ちるだけで、投稿の副作用は起きない。
 * どれも応答しなければ `no-tab`(options 側だけで起きる理由 / plan.md)。
 */
async function sendTestSend(
  kind: TestSendKind,
  url: string,
): Promise<TestSendResponse | { status: 'failed'; reason: 'no-tab' }> {
  if (typeof chrome === 'undefined' || !chrome.tabs?.query || !chrome.tabs.sendMessage) {
    return { status: 'failed', reason: 'no-tab' }
  }
  const request: TestSendRequest = { type: TEST_SEND_TYPE, kind, url }
  for (const tab of await orderedStudioTabs()) {
    if (tab.id === undefined) continue
    try {
      const response = (await chrome.tabs.sendMessage(tab.id, request)) as
        | TestSendResponse
        | undefined
      if (response) return response
    } catch {
      // ⚠️ コンテントスクリプトが入っていない(= ライブチャットではない) Studio タブ。
      //    `sendMessage` は接続エラーで落ちるだけで、次のタブへ進めばよい
    }
  }
  return { status: 'failed', reason: 'no-tab' }
}

/** 「まとめて再試行」ボタンの表示。件数が変わるたびに描き直す */
function renderChannelIdRetryAll(): void {
  const targets = unresolvedChannelIdEntries(directory)
  channelIdRetryRow.hidden = targets.length === 0 && !bulkResolving
  retryChannelIds.disabled = bulkResolving
  retryChannelIds.textContent = bulkResolving
    ? 'チャンネル ID を解決中…'
    : retryAllLabel(targets.length)
}

/**
 * 1 行ぶんの解決 (AC17 / 007 AC14)。**例外を投げない**(`resolveChannelPage` が理由を返す形で握っている)。
 *
 * - **既に `channelId` がある行は取りに行かない** — 「一度解決した ID は自動で解決し直さない」。
 *   ON にしただけで取り直す形にすると、フラグを触るたびに通信が走る
 * - **同じ行を多重に走らせない** — ON / OFF を素早く往復されても 1 本だけ
 * - **待っている間に行が消えていたら書かない** — `upsertChannelId` / `upsertChannelIcon` は
 *   登録が無ければ**行を作る**ので、削除した行がここで復活する
 * - **アイコンも同じチャンネルページの取得に畳む**(`resolveChannelPage` / plan.md「通信の約束を変えない」)。
 *   `wantIcon` は呼び出し元の経路ごとに渡される(「まとめて再試行」は `false`、それ以外は `true`)。
 *   すでに控えている行はここでも取り直さない(`entry.iconDataUrl === ''` のときだけ要求する)
 * - **チャンネル ID とアイコンは独立に成否を扱う**(AC19)。片方が失敗してももう片方は保存する
 */
async function resolveEntryChannelId(url: string, wantIcon: boolean): Promise<void> {
  const key = directoryKey(url)
  const bulkPage = bulkPages.get(key)
  if (resolvingChannelIdKeys.has(key) || (resolvingKeys.has(key) && !bulkPage)) return
  const before = findEntry(directory, url)
  if (!before) return
  const want = {
    channelId: needsChannelIdResolution(before),
    icon: !bulkPage && wantIcon && before.iconDataUrl === '',
  }
  if (!want.channelId && !want.icon) return

  const handle = displayHandle(before)
  resolvingKeys.add(key)
  // 表示用(F17)。「チャンネル ID を解決中…」は、実際にチャンネル ID を要求しているときだけ出す
  if (want.channelId) resolvingChannelIdKeys.add(key)

  // ⚠️ **`add` の直後から `try` を開ける。**この鍵は `finally` だけが消す設計なので、
  //    **`add` と `try` の間で throw されると鍵が永久に残る。**そうなるとその行は
  //    「解決中…」のまま `canRetry: false` になり、冒頭の `has(key)` にも弾かれて
  //    **ページを開き直すまで二度と再試行できない**(戻れない状態になる)。
  //    下の `renderDirectory()` は DOM を作り直して `focus()` まで行うので、
  //    「今は throw しない」に賭けずに囲っておく。
  try {
    // 前回の失敗は消してから走る(古い理由が「解決中」の行に残らないように)
    channelIdErrors.delete(key)
    renderDirectory()
    setDirectoryStatus(`${handle} のチャンネル情報を取りに行っている…`)

    // アイコンと表記名の保存はまとめて取得側に任せる。
    const result = bulkPage
      ? { channelId: (await bulkPage).channelId, icon: null, name: '' }
      : await resolveChannelPage(url, want)
    // **待っている間に消えた / 別タブで変わった行には書かない**
    const current = findEntry(directory, url)
    if (!current) return

    const parts: string[] = []
    const { channelId, icon, name } = result
    if (!current.channelId && channelId?.status === 'failed') {
      channelIdErrors.set(key, channelId.reason)
      parts.push(`チャンネル ID を取得できなかった (${channelId.reason})`)
    }
    if (icon?.status === 'failed') parts.push(`アイコンを取得できなかった (${icon.reason})`)
    await writeDirectory((rows) => {
      const latest = findEntry(rows, url)
      if (!latest) return rows
      let next = rows
      if (!latest.channelId && channelId && channelId.status !== 'failed') {
        next = upsertChannelId(next, url, channelId.channelId)
        parts.push(`チャンネル ID を保存した (${channelId.channelId})`)
      }
      if (!latest.iconDataUrl && icon?.status === 'resolved') {
        next = upsertChannelIcon(next, url, icon.dataUrl)
        parts.push('アイコンを保存した')
      }
      if (name && !latest.channelName) next = upsertChannelName(next, url, name)
      return next
    })
    if (parts.length) setDirectoryStatus(`${handle}: ${parts.join(' / ')}`)
  } catch (err) {
    reportSaveFailure(err)
    if (bulkResolving) bulkSaveFailed = true
  } finally {
    if (!bulkPage) resolvingKeys.delete(key)
    resolvingChannelIdKeys.delete(key)
    // 「解決中…」の表示と、失敗の理由を反映する。**成否に関わらず必ず描き直す**
    renderDirectory()
  }
}

/**
 * 未解決の行の「まとめて再試行」(T14 の決定 3 = 個別 + まとめて)。
 *
 * **1 件ずつ順に取りに行く。**同時に投げると、登録が多いときに YouTube へ一斉にリクエストが飛ぶ。
 * 対象は `unresolvedChannelIdEntries`(= ⚠ が出ている行)だけで、**辞書の全件ではない。**
 */
async function retryUnresolvedChannelIds(): Promise<void> {
  if (bulkResolving) return
  bulkResolving = true
  bulkSaveFailed = false
  renderChannelIdRetryAll()
  try {
    // 走っている間に `directory` は差し替わるので、対象は**先に確定させる**
    for (const { url } of unresolvedChannelIdEntries(directory)) {
      // **アイコンは要求しない**(plan.md「通信の約束を変えない」の表)。
      // 対象は「コメントに反応する」が ON で未解決の行だけで、アイコンの対象(全行)とは別
      if (findEntry(directory, url)?.replyToComment) await resolveEntryChannelId(url, false)
    }
  } finally {
    bulkResolving = false
    renderChannelIdRetryAll()
  }
  if (bulkSaveFailed) {
    setDirectoryStatus('一部のチャンネル情報を保存できませんでした。空き容量を確認してください')
    return
  }
  const left = unresolvedChannelIdEntries(directory).length
  setDirectoryStatus(
    left === 0 ? '未解決の行はなくなった' : `再試行が終わった(まだ未解決: ${left} 件)`,
  )
}

retryChannelIds.addEventListener('click', () => {
  void retryUnresolvedChannelIds()
})

// --- アイコンのまとめて取得 (007 / AC15 / AC20) -------------------------------
//
// 対象は「まとめて再試行」と違い、**辞書の全行のうちアイコンを控えていないもの**(AC15)。
// 通常数件の `unresolvedChannelIdEntries` と桁が違いうる(辞書 100 件なら 100 件)ので、
// 押す前に**対象件数と通信量の目安**をボタン文言に出す(plan.md 確定値)。

/** 1 件あたりの通信量の目安 (MB)。チャンネルページ実測 1.3〜1.9MB に画像ぶんを足した見積もり */
const ICON_FETCH_MB_PER_ENTRY = 1.5

/**
 * アイコンか表記名のどちらかを控えていない行(AC15 の対象。`/channel/UC…` 形も含む / AC20)。
 *
 * ⚠️ **`iconDataUrl === ''` だけを見ない (007)。**それだと、既にアイコンを控えてある行は
 *    永久に表記名が埋まらない(アイコン取得済みの行はこの対象から一生外れたまま)。
 */
function iconFetchTargets(): Directory {
  return directory.filter((entry) => entry.iconDataUrl === '' || entry.channelName === '')
}

/**
 * 「アイコンと表記名を取得」ボタンと状態表示。**0 件なら隠す**(`retryChannelIds` と同じ流儀)
 *
 * ボタンの中は**ラベル(1 行目)と対象件数・通信量の目安(2 行目・小さいグレー)の 2 子要素**に分ける
 * (320px でもラベルを 1 行に収めるため)。`textContent` はこの 2 つを連結した値になるので、
 * `N 件` を含むことを見ている既存テスト (AC15) はそのままで通る。
 */
function renderFetchAllIcons(): void {
  const count = iconFetchTargets().length
  fetchAllIconsButton.hidden = count === 0
  fetchAllIconsButton.disabled = bulkIconFetching
  fetchAllIconsButton.textContent = ''
  if (bulkIconFetching) {
    fetchAllIconsButton.textContent = '取得中…'
    return
  }
  const label = document.createElement('span')
  label.textContent = 'アイコンと表記名を取得'
  const detail = document.createElement('span')
  detail.className = 'fetch-all-icons-detail'
  // ラベルと隙間無く並ぶと読み上げが「アイコンと表記名を取得2 件 / 約1MB」に連結されるので、
  // 詳細側は読み上げから外す(見た目の件数・通信量は視覚で分かれば足りる)
  detail.setAttribute('aria-hidden', 'true')
  detail.textContent = `${count} 件 / 約${Math.round(count * ICON_FETCH_MB_PER_ENTRY)}MB`
  fetchAllIconsButton.append(label, detail)
}

/**
 * **1 件ずつ順に取りに行く**(既存の「まとめて再試行」と同じ / plan.md 確定値)。
 * `bulkResolving` とは別のフラグで二度押しを止める(引き金も対象も別)。
 *
 * - **`resolvingKeys` を通す (F16)。**`resolveEntryChannelId` の排他機構をここでも使わないと、
 *   まとめて取得が処理中の行を、個別の「コメントに反応する」ON / まとめて再試行と
 *   同時に走らせてしまい、同じチャンネルページ(1.3〜1.9MB)を二重に取りに行く。
 * - **upsert の直前に、行がまだ辞書にあるかを確かめる (F14 / Critical)。**`upsertChannelIcon` は
 *   登録が無ければ行を作る。ガード無しだと、取得を待っている間に削除された行(別タブでの削除も含む)
 *   が**空行として復活し**、ループ末尾の保存でその復活が永続化されてしまう。
 * - **1 件ごとに保存する (F15)。**ループの最後にしか保存しないと、100 件のような大きい辞書では
 *   分オーダーで掛かり、その間に画面を閉じる・他所の保存(`onDirectoryChanged` の差し替え)が
 *   起きるだけで、それまでに取れたアイコンが丸ごと失われる。`resolveEntryChannelId` と同じ約束にそろえる。
 * - **保存が失敗しても(chrome.storage のクォータ等)状態表示が固まったままにしない。**
 *   `void fetchAllIcons()` で呼ばれるので、ここで握らないと unhandled rejection として黙って消える。
 */
async function fetchAllIcons(): Promise<void> {
  if (bulkIconFetching) return
  const targets = iconFetchTargets().map((entry) => entry.url)
  if (targets.length === 0) return

  bulkIconFetching = true
  renderFetchAllIcons()
  let success = 0
  let failed = 0
  let saveFailures = 0
  try {
    for (const [i, url] of targets.entries()) {
      const current = findEntry(directory, url)
      if (!current || (current.iconDataUrl && current.channelName)) continue
      const key = directoryKey(url)
      if (resolvingKeys.has(key)) continue
      resolvingKeys.add(key)
      try {
        fetchAllIconsStatus.textContent = `取得中… (${i + 1}/${targets.length})`
        // 同時にコメント返しを ON にした場合だけ、同じページから ID を保存する。
        const page = resolveChannelPage(url, {
          channelId: !current.channelId, icon: !current.iconDataUrl, name: !current.channelName,
        })
        bulkPages.set(key, page)
        const { icon, name } = await page
        const saved = await writeDirectory((rows) => {
          const latest = findEntry(rows, url)
          if (!latest) return rows
          let next = rows
          if (!latest.iconDataUrl && icon?.status === 'resolved') {
            next = upsertChannelIcon(next, url, icon.dataUrl)
          }
          if (!latest.channelName && name) next = upsertChannelName(next, url, name)
          return next
        })
        if (saved) success++
        else {
          const latest = findEntry(directory, url)
          if (latest && (!latest.iconDataUrl || !latest.channelName)) failed++
        }
      } catch (err) {
        log.error('アイコンのまとめて取得で保存に失敗した:', err)
        saveFailures++
        failed++
      } finally {
        bulkPages.delete(key)
        resolvingKeys.delete(key)
      }
    }
    const skipped = targets.length - success - failed
    fetchAllIconsStatus.textContent = failed || skipped
      ? `${targets.length} 件中 ${success} 件取得しました(${failed} 件は失敗)` +
        (saveFailures ? ` 保存に失敗した行は ${saveFailures} 件です` : '') +
        (skipped ? ` ${skipped} 件は対象外です` : '')
      : `${success} 件取得しました`
  } finally {
    bulkIconFetching = false
    renderDirectory()
  }
}

fetchAllIconsButton.addEventListener('click', () => {
  void fetchAllIcons()
})

/**
 * 絞り込み(`dirFilter`)に呼び名か表記名かハンドルが当たるか。空文字は「絞らない」= 全件通す (AC11)
 *
 * **`channelName`(表記名)も見る (A1)。**画面に表記名で出ている行を、その文字で探せないのは
 * 半端なので、呼び名・ハンドルに加えて表記名にも当たるようにする。大小無視は変わらない。
 */
function matchesDirectoryFilter(entry: DirectoryEntry): boolean {
  const filter = dirFilter.trim().toLowerCase()
  if (!filter) return true
  return (
    entry.nickname.toLowerCase().includes(filter) ||
    entry.channelName.toLowerCase().includes(filter) ||
    displayHandle(entry).toLowerCase().includes(filter)
  )
}

/**
 * 右ペインの先頭ヘッダ(アバター + 呼び名 + ハンドル)。**`#dirDetail` の外に置く**(B9)。
 *
 * ⚠️ `#dirDetail` の子要素にしない。AC9 は「⚠ の理由 / ハンドル / 呼び名 / … / 削除」の
 *    DOM 順を `#dirDetail` の子要素で固定しており(既存テスト)、ここへヘッダを差し込むと
 *    その順序判定が壊れる。**見た目上の先頭**は `#dirDetailHeader` を `#dirDetail` の直前に
 *    置くことで作る(CSS のみで足りる。JS 側は独立した要素として描く)。
 */
function renderDirDetailHeader(entry: DirectoryEntry | null): void {
  dirDetailHeader.textContent = ''
  if (!entry) {
    dirDetailHeader.hidden = true
    return
  }
  dirDetailHeader.hidden = false

  if (entry.iconDataUrl) {
    const avatar = document.createElement('img')
    avatar.className = 'avatar avatar-lg'
    avatar.src = entry.iconDataUrl
    avatar.alt = ''
    avatar.addEventListener(
      'error',
      () => {
        const monogram = document.createElement('span')
        monogram.className = 'monogram monogram-lg'
        monogram.textContent = initialForAvatar(entry)
        avatar.replaceWith(monogram)
      },
      { once: true },
    )
    dirDetailHeader.appendChild(avatar)
  } else {
    const monogram = document.createElement('span')
    monogram.className = 'monogram monogram-lg'
    monogram.textContent = initialForAvatar(entry)
    dirDetailHeader.appendChild(monogram)
  }

  const main = document.createElement('div')
  main.className = 'dir-detail-header-main'
  const nameResult = displayNameFor(entry)
  if (nameResult.source !== 'handle') {
    const nameSpan = document.createElement('span')
    nameSpan.className = 'dir-detail-header-name'
    nameSpan.textContent = nameResult.text
    main.appendChild(nameSpan)
  }
  const handleSpan = document.createElement('span')
  handleSpan.className = 'dir-detail-header-handle'
  handleSpan.textContent = displayHandle(entry)
  main.appendChild(handleSpan)
  dirDetailHeader.appendChild(main)
}

/**
 * 右ペインを描く。**選んでいなければ案内文だけ** (AC8)。
 * 選んでいる行の入力欄はここにしか無い(左は表示専用 / AC9)ので、`liveRows` への push も
 * ここで行う(左の表示専用の行ぶんは `renderDirectory` 側で push する)。
 */
function renderDirDetail(entry: DirectoryEntry | null, anyTestSendBusy = false): void {
  renderDirDetailHeader(entry)
  dirDetail.textContent = ''
  if (!entry) {
    dirDetail.textContent = '← 左の一覧から選んでください'
    return
  }

  const key = directoryKey(entry.url)
  const savedDraft = rowDrafts.get(key)
  const shown = rowDraftValues(entry, savedDraft)
  const commentSaved = { nickname: entry.nickname, message: entry.commentMessage }
  const commentSavedDraft = commentDrafts.get(key)
  const commentShown = rowDraftValues(commentSaved, commentSavedDraft)

  /** AC6 で弾かれたまま直っていない理由。再描画をまたいで持ち回る */
  let invalidReason: string | null = shown.invalid ? shown.reason : null
  let commentInvalidReason: string | null = commentShown.invalid ? commentShown.reason : null

  // --- ⚠ の理由(効かない行のときだけ・先頭) (AC9 / AC10) -----------------
  const reasons = ineffectiveReasons(entry, shown.message, commentShown.message, {
    template: currentTemplate(),
    commentTemplate: currentCommentTemplate(),
    // **失敗の理由は行ごとに出す** (AC17)
    channelIdError: channelIdErrors.get(key) ?? null,
    duplicateChannelId: hasDuplicateChannelId(directory, entry.channelId),
  })
  if (reasons.length > 0) {
    const reasonBlock = document.createElement('p')
    reasonBlock.className = 'dir-detail-reason'
    reasonBlock.textContent = reasons.join('\n')
    dirDetail.appendChild(reasonBlock)
  }

  // --- ハンドル ------------------------------------------------------------
  const handleLine = document.createElement('p')
  handleLine.className = 'dir-detail-handle'
  handleLine.textContent = entry.url
  // 走っている間の表示 (AC17)。**チャンネル ID を要求しているときだけ**(F17)
  if (resolvingChannelIdKeys.has(key)) {
    const busy = document.createElement('span')
    busy.className = 'resolving'
    busy.textContent = 'チャンネル ID を解決中…'
    handleLine.appendChild(busy)
  }
  dirDetail.appendChild(handleLine)

  // --- 呼び名(**編集はここだけ** / AC9) ------------------------------------
  const nicknameLabel = document.createElement('label')
  nicknameLabel.className = 'dir-detail-nickname'
  nicknameLabel.textContent = '呼び名'
  const nicknameInput = document.createElement('input')
  nicknameInput.type = 'text'
  nicknameInput.value = shown.nickname
  nicknameInput.placeholder = '(未設定 — ハンドルのまま)'
  registerFocusable(nicknameInput, key, 'nickname')
  nicknameInput.addEventListener('change', () => {
    const text = nicknameInput.value.trim()
    void persistDirectory(
      `${displayHandle(entry)} の呼び名を保存した`,
      (rows) => upsertNickname(rows, entry.url, text), entry.url,
    )
  })
  nicknameLabel.appendChild(nicknameInput)
  dirDetail.appendChild(nicknameLabel)

  // --- チャンネル ID の状態と再試行 (AC17 / T14 の決定 3) ---------------------
  const idStatus = channelIdRowStatus({
    channelId: entry.channelId,
    replyToComment: entry.replyToComment,
    resolving: resolvingChannelIdKeys.has(key),
    error: channelIdErrors.get(key) ?? null,
  })
  const idRow = document.createElement('p')
  idRow.className = idStatus.failed ? 'channel-id failed' : 'channel-id'
  idRow.textContent = idStatus.text
  if (idStatus.canRetry) {
    const retry = document.createElement('button')
    retry.type = 'button'
    retry.textContent = idStatus.retryLabel
    retry.title = 'この行のチャンネル URL を 1 回だけ見に行って、照合用の ID を控える'
    retry.addEventListener('click', () => {
      void resolveEntryChannelId(entry.url, true)
    })
    idRow.appendChild(retry)
  }
  dirDetail.appendChild(idRow)

  /** 自由文 1 本ぶんの欄を作る。**リダイレクト用とコメント用で同じ規則を使う** (AC16) */
  const makeMessageField = (
    /** どちらの自由文か。**フォーカスを戻す先の同定に使う**(取り違えると別の欄に戻る) */
    fieldName: RowField,
    labelText: string,
    value: string,
    placeholder: string,
    initialInvalid: string | null,
    getTemplate: () => string,
    save: (text: string) => void,
    setInvalid: (reason: string | null) => void,
  ): HTMLInputElement => {
    const label = document.createElement('label')
    label.className = 'detail-field'
    label.textContent = labelText
    const field = document.createElement('input')
    field.type = 'text'
    field.value = value
    field.placeholder = placeholder
    registerFocusable(field, key, fieldName)
    if (initialInvalid !== null) {
      field.classList.add('invalid')
      field.title = initialInvalid
    }
    const remaining = document.createElement('span')
    remaining.className = 'remaining'

    // 残りは**投稿文全体**に対して出す (AC8)。テンプレートは組ごとに違う
    const updateRemaining = (): void => {
      const left = entryRemainingLength(
        getTemplate(),
        { url: entry.url, nickname: nicknameInput.value },
        field.value.trim(),
      )
      remaining.textContent = formatRemaining(left)
      remaining.classList.toggle('over', left < 0)
      remaining.title =
        left < 0
          ? '投稿時に 自由文 → 表示名 → 文の後ろ の順で削られます(保存はできます)'
          : '投稿文全体 (200 字) に対する残り'
    }
    updateRemaining()
    field.addEventListener('input', updateRemaining)
    nicknameInput.addEventListener('input', updateRemaining)
    templateDependents.push(updateRemaining)

    field.addEventListener('change', () => {
      const checked = validateEntryMessage(field.value)
      if (!checked.ok) {
        // **切り詰めて黙って保存しない** (AC6)。入力はそのまま残し、その場で直せるようにする
        setInvalid(checked.reason)
        field.classList.add('invalid')
        field.title = checked.reason
        setDirectoryStatus(`${displayHandle(entry)}: ${checked.reason}`)
        return
      }
      setInvalid(null)
      field.classList.remove('invalid')
      field.title = ''
      save(checked.value)
    })

    label.append(field, remaining)
    dirDetail.appendChild(label)
    // **`read` は返さない。**下書きの読み取りは `liveRows` 側が組み立てる。
    // ここでも返すと `invalid` 固定の版が紛れ、うっかり使うと下書きが壊れる
    return field
  }

  const messageField = makeMessageField(
    'message',
    '自由文(リダイレクト返礼 / {msg})',
    shown.message,
    '(未設定 — {msg} は消える)',
    invalidReason,
    currentTemplate,
    (text) => {
      void persistDirectory(
        `${displayHandle(entry)} の自由文を保存した`,
        (rows) => upsertMessage(rows, entry.url, text), entry.url,
      )
    },
    (reason) => {
      invalidReason = reason
    },
  )

  const commentField = makeMessageField(
    'commentMessage',
    '自由文(コメント返し / {msg})',
    commentShown.message,
    '(未設定 — {msg} は消える)',
    commentInvalidReason,
    currentCommentTemplate,
    (text) => {
      void persistDirectory(
        `${displayHandle(entry)} のコメント返し用の自由文を保存した`,
        (rows) => upsertCommentMessage(rows, entry.url, text), entry.url,
      )
    },
    (reason) => {
      commentInvalidReason = reason
    },
  )

  // --- 「コメントに反応する」(即保存 / AC13) --------------------------------
  // コメント返し関連が 1 か所にまとまるよう、コメント返しの自由文の下に置く (007 D3)
  const flagRow = document.createElement('div')
  flagRow.className = 'row'
  const flag = document.createElement('input')
  flag.type = 'checkbox'
  flag.checked = entry.replyToComment
  const flagLabel = document.createElement('label')
  flagLabel.style.margin = '0'
  flagLabel.textContent = 'コメントに反応する'
  flag.addEventListener('change', () => {
    const checked = flag.checked
    void persistDirectory(
      `${displayHandle(entry)} のコメント返しを${checked ? 'ON' : 'OFF'}にした`,
      (rows) => setReplyToComment(rows, entry.url, checked), entry.url,
    ).then((saved) => {
      if (saved && checked && findEntry(directory, entry.url)?.replyToComment) {
        void resolveEntryChannelId(entry.url, true)
      }
    })
  })
  flagLabel.prepend(flag)
  flagRow.appendChild(flagLabel)
  dirDetail.appendChild(flagRow)

  // --- テスト送信 (T9 / AC7 / AC9 / AC10 / AC13) -----------------------------
  // **選んだ行だけに出す**(確定値 A)。保存済みの内容で、履歴を残さず実際に投稿する。
  const testSendState = testSendStates.get(key) ?? { busy: false, message: null }
  const availability = testSendAvailability(entry)

  const runTestSend = (kind: TestSendKind): void => {
    if (testSendStates.get(key)?.busy) return
    testSendStates.set(key, { busy: true, message: testSendState.message })
    renderDirectory()
    const finish = (message: string): void => {
      // **応答が返る前にこの行が削除されていたら書き戻さない** — `captureRowDrafts` が
      // 既に掃除した後に書き戻すと、以後 `liveRows` に無いので二度と掃除されず、
      // 同じ URL を登録し直すと前の行の結果がそのまま出る(006 レビュー #9)
      if (!findEntry(directory, entry.url)) return
      testSendStates.set(key, { busy: false, message })
      renderDirectory()
    }
    void sendTestSend(kind, entry.url).then(
      (result) => finish(testSendResultMessage(result)),
      (err) => {
        // `sendTestSend` 内で握っているのは `chrome.tabs.sendMessage` の reject(応答フレームが
        // 無いタブを飛ばすため)だけで、`chrome.tabs.query` など他の失敗はここまで抜けてくる。
        // 無防備だと `.then` の成功側が走らず、この行のボタンが `busy: true` の
        // まま固まる(006 レビュー #3)。**必ず busy を戻す**
        log.error('テスト送信で例外が起きた:', err)
        finish('テスト送信に失敗しました')
      },
    )
  }

  const testSendRow = document.createElement('div')
  testSendRow.className = 'row test-send'

  const testSendRedirect = document.createElement('button')
  testSendRedirect.type = 'button'
  testSendRedirect.textContent = 'リダイレクト返礼文をテスト送信'
  // ⚠️ 押し間違いの実害があるので、**実際に投稿される**ことが分かる文言にする(配信中は視聴者に見える)
  testSendRedirect.title =
    '保存済みの返礼文を、開いているライブチャットへ実際に投稿します(履歴には残りません)'
  testSendRedirect.disabled = anyTestSendBusy
  testSendRedirect.addEventListener('click', () => runTestSend('redirect'))
  testSendRow.appendChild(testSendRedirect)

  const commentAvailability = availability.comment
  const testSendComment = document.createElement('button')
  testSendComment.type = 'button'
  testSendComment.textContent = 'コメント返しをテスト送信'
  testSendComment.disabled = anyTestSendBusy || !commentAvailability.enabled
  testSendComment.title = commentAvailability.enabled
    ? '保存済みのコメント返しを、開いているライブチャットへ実際に投稿します(履歴には残りません)'
    : commentAvailability.reason
  testSendComment.addEventListener('click', () => runTestSend('comment'))
  testSendRow.appendChild(testSendComment)

  dirDetail.appendChild(testSendRow)

  if (testSendState.message) {
    const testSendResult = document.createElement('p')
    testSendResult.className = 'test-send-result'
    testSendResult.textContent = testSendState.message
    dirDetail.appendChild(testSendResult)
  }

  // --- 削除 (AC13) -----------------------------------------------------------
  const remove = document.createElement('button')
  remove.type = 'button'
  remove.textContent = '削除'
  remove.title = '一覧から削除する'
  remove.addEventListener('click', () => {
    void persistDirectory(
      `${displayHandle(entry)} を削除した`,
      (rows) => removeEntry(rows, entry.url), entry.url,
    )
  })
  dirDetail.appendChild(remove)

  liveRows.push({
    key,
    url: entry.url,
    shown: { nickname: shown.nickname, message: shown.message },
    shownFromDraft: savedDraft !== undefined,
    read: () => ({
      nickname: nicknameInput.value,
      message: messageField.value,
      invalid: invalidReason !== null,
      reason: invalidReason,
    }),
    comment: {
      shown: { nickname: shown.nickname, message: commentShown.message },
      shownFromDraft: commentSavedDraft !== undefined,
      read: () => ({
        nickname: nicknameInput.value,
        message: commentField.value,
        invalid: commentInvalidReason !== null,
        reason: commentInvalidReason,
      }),
    },
  })
}

function renderDirectory(): void {
  // **行を消す前に**編集中の値を退避する。ここを飛ばすと未保存の入力がそのまま消える
  captureRowDrafts()
  // 値だけでは足りない。**打っている最中の欄とキャレットも覚える** (T17)
  const focusTarget = captureFocusTarget()
  // ⚠️ **`textContent = ''` は `scrollTop` を 0 に戻す。**左右のペインは独立してスクロールする
  //    (AC6b) ので、控えておいて描画のあとに書き戻す(007 レビュー: 再描画のたびに先頭へ飛ぶ)
  const dirListScrollTop = dirList.scrollTop
  const dirDetailScrollTop = dirDetail.scrollTop
  dirList.textContent = ''
  // 行を作り直すので、前の行に紐づいた更新関数と入力欄の参照は捨てる
  templateDependents.length = 0
  focusables.clear()

  if (directory.length === 0) {
    const empty = document.createElement('p')
    empty.className = 'empty'
    empty.textContent = 'まだ登録がありません。リダイレクトを受けると自動で追加されます。'
    dirList.appendChild(empty)
    // AC12: 右は案内文のまま
    renderDirDetail(null)
    // ⚠️ **早期 return でも常時表示を描き直す。**飛ばすと「最後の 1 件を削除した」遷移で
    //    AC13 の常時表示と AC16 の警告が**古い内容のまま残る**(次の描画でも同じ経路を通るので
    //    自己回復しない)。常時表示は「いつ見ても正しい」ことが要件
    renderAlwaysOnNotices()
    renderFetchAllIcons()
    // 行が 1 つも無いので戻す先も無い。**それでも呼ぶ**(出口ごとに約束が変わらないように)
    restoreFocusTarget(focusTarget)
    // フォーカス復帰(`preventScroll: true`)のあとに戻す。0 件でもペインの外枠は残っているので書き戻す
    dirList.scrollTop = dirListScrollTop
    dirDetail.scrollTop = dirDetailScrollTop
    return
  }

  // **どれか 1 行でも応答待ちなら、全行のテスト送信ボタンを無効にする** (AC13 / 006 レビュー #4)。
  // 二度押し防止が行ごとだと、行 A が `postMessage` の要素確認で待っている間に行 B を押せてしまい、
  // 1 つしかない入力欄を奪い合う(`inFlight` は main.ts 側の枠取りで、options 側でも押させない)
  const anyTestSendBusy = [...testSendStates.values()].some((state) => state.busy)

  /** 選んでいる行のエントリ。**絞り込みで左に無くても探す**(AC11: 右は残す) */
  let selectedEntry: DirectoryEntry | null = null

  for (const entry of sortForDisplay(directory)) {
    const key = directoryKey(entry.url)
    const isSelected = key === selectedKey
    if (isSelected) selectedEntry = entry
    // **絞り込みで外れた行は `#dirList` に作らない**(AC11。選択中でも左からは消える)
    if (!matchesDirectoryFilter(entry)) continue

    // 未保存の入力があればそれを出す。無ければ保存済みの値(field ごとに持つ)
    const savedDraft = rowDrafts.get(key)
    const shown = rowDraftValues(entry, savedDraft)
    const commentSaved = { nickname: entry.nickname, message: entry.commentMessage }
    const commentSavedDraft = commentDrafts.get(key)
    const commentShown = rowDraftValues(commentSaved, commentSavedDraft)

    // --- 左の 1 行(**表示専用**。入力欄は置かない / AC9) ----------------------
    const row = document.createElement('div')
    row.className = entry.lastSeenAt ? 'dir-row' : 'dir-row unseen'
    if (isSelected) row.classList.add('selected')
    row.title = entry.lastSeenAt ? entry.url : `${entry.url}(まだリダイレクトを受けていない)`
    // 右の詳細ペインが呼び名・自由文・削除の唯一の編集口なので、マウス無しでも到達できるようにする (F4)
    row.tabIndex = 0
    row.setAttribute('role', 'button')
    const selectRow = (): void => {
      selectedKey = key
      renderDirectory()
    }
    row.addEventListener('click', selectRow)
    row.addEventListener('keydown', (ev) => {
      if (ev.key !== 'Enter' && ev.key !== ' ') return
      ev.preventDefault()
      selectRow()
    })

    // --- アイコン(丸)/ 未取得ならモノグラム (AC18) -----------------------------
    if (entry.iconDataUrl) {
      const avatar = document.createElement('img')
      avatar.className = 'avatar'
      avatar.src = entry.iconDataUrl
      avatar.alt = ''
      // **読み込みに失敗したらモノグラムへ差し替える (F19)。**`normalizeDirectory` は
      // `data:image/` 前置と 64KB 以下しか見ないので、非画像本文が素通りすることがある。
      // 見えなくても `iconDataUrl` は空でないため通常の取得対象にも二度と乗らず、
      // このままだと UI から復旧する手段が無い(削除して登録し直すしかない)
      avatar.addEventListener(
        'error',
        () => {
          const monogram = document.createElement('span')
          monogram.className = 'monogram'
          monogram.textContent = initialForAvatar(entry)
          avatar.replaceWith(monogram)
        },
        { once: true },
      )
      row.appendChild(avatar)
    } else {
      const monogram = document.createElement('span')
      monogram.className = 'monogram'
      monogram.textContent = initialForAvatar(entry)
      row.appendChild(monogram)
    }

    const main = document.createElement('div')
    main.className = 'dir-row-main'
    const handleText = displayHandle(entry)
    // AC7: 呼び名があればそれを、無ければ控えてあるチャンネルの表記名をグレーで出す
    // (`.placeholder`)。どちらも無ければ**ハンドルだけを 1 段**(2 段にすると同じ文字列が並ぶだけ)
    const nameResult = displayNameFor(entry)
    if (nameResult.source !== 'handle') {
      const nicknameSpan = document.createElement('span')
      nicknameSpan.className =
        nameResult.source === 'channelName' ? 'dir-row-nickname placeholder' : 'dir-row-nickname'
      nicknameSpan.textContent = nameResult.text
      main.appendChild(nicknameSpan)
    }
    const handleSpan = document.createElement('span')
    handleSpan.className = 'dir-row-handle'
    handleSpan.textContent = handleText
    main.appendChild(handleSpan)
    row.appendChild(main)

    // --- 「効かない行」の印(左は印だけ。理由は選ぶと右へ / AC10) ---------------
    const reasons = ineffectiveReasons(entry, shown.message, commentShown.message, {
      template: currentTemplate(),
      commentTemplate: currentCommentTemplate(),
      channelIdError: channelIdErrors.get(key) ?? null,
      duplicateChannelId: hasDuplicateChannelId(directory, entry.channelId),
    })
    if (reasons.length > 0) {
      row.classList.add('ineffective')
      const mark = document.createElement('span')
      mark.className = 'mark'
      mark.textContent = '⚠'
      mark.title = reasons.join('\n')
      row.appendChild(mark)
    }

    dirList.appendChild(row)

    // 選んでいる行は `renderDirDetail` が実物の入力欄付きで push する。二重に push しない
    if (!isSelected) {
      liveRows.push({
        key,
        url: entry.url,
        shown: { nickname: shown.nickname, message: shown.message },
        shownFromDraft: savedDraft !== undefined,
        // **入力欄が無いので人が触りようがない。** `shown` をそのまま返す
        read: () => shown,
      })
    }
  }

  renderDirDetail(selectedEntry, anyTestSendBusy)

  renderAlwaysOnNotices()
  renderFetchAllIcons()
  // **作り直したあとに戻す。**打っている最中に `channelId` の解決が返っても打鍵を落とさない (T17)
  restoreFocusTarget(focusTarget)
  // フォーカス復帰(`preventScroll: true`)のあとに戻す(007 レビュー: 再描画のたびに先頭へ飛ぶ)
  dirList.scrollTop = dirListScrollTop
  dirDetail.scrollTop = dirDetailScrollTop
}

addEntry.addEventListener('click', () => {
  if (!directoryLoaded) return
  const url = normalizeChannelUrl(newHandle.value)
  if (!url) {
    setDirectoryStatus('チャンネルの @ハンドル または URL を入れてください')
    return
  }
  // **自由文は ＋ の欄から入れない** — 登録してから右ペインを選んで書く。
  // 「空欄で保存済みの自由文を消さない」ための分岐(003 の `shouldUpsertMessage`)も、
  // 入口が無くなったので要らない
  const handle = newHandle.value
  const nickname = newNickname.value
  void persistDirectory('登録した', (rows) => upsertNickname(rows, url, nickname.trim())).then((saved) => {
    if (!saved || newHandle.value !== handle || newNickname.value !== nickname) return
    newHandle.value = ''
    newNickname.value = ''
    selectedKey = directoryKey(url)
    renderDirectory()
  })
})

for (const input of [newHandle, newNickname]) {
  input.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter') addEntry.click()
  })
}

// 絞り込み (AC11)。呼び名・表記名・ハンドルに当たる。空にすると全件に戻る
dirFilterInput.addEventListener('input', () => {
  dirFilter = dirFilterInput.value
  renderDirectory()
})

const stopDirectoryChanged = onDirectoryChanged((next) => {
  directory = next
  directoryLoaded = true
  renderDirectory()
})

const tabButtons = [...document.querySelectorAll<HTMLButtonElement>('#tabs [data-tab]')]
const panels: Record<OptionsTab, HTMLElement> = {
  basic: el<HTMLElement>('panel-basic'),
  directory: el<HTMLElement>('panel-directory'),
  history: el<HTMLElement>('panel-history'),
  dev: el<HTMLElement>('panel-dev'),
}
let currentTab: OptionsTab = 'basic'
const selectTab = (tab: OptionsTab): void => {
  currentTab = tab
  for (const [name, panel] of Object.entries(panels)) panel.hidden = name !== tab
  for (const button of tabButtons) button.setAttribute('aria-selected', String(button.dataset.tab === tab))
}
for (const button of tabButtons) button.addEventListener('click', () => selectTab(button.dataset.tab as OptionsTab))
selectTab(currentTab)

// --- 投稿履歴 -------------------------------------------------------------
// 再投稿を止めている根拠を人が見られるようにする。消せば同じ配信でももう一度投稿できる。

function renderPostLog(log: PostLog): void {
  postLogRows.textContent = ''

  if (log.length === 0) {
    const row = document.createElement('tr')
    const cell = document.createElement('td')
    cell.colSpan = 4
    cell.className = 'empty'
    cell.textContent = 'まだ投稿していません。'
    row.appendChild(cell)
    postLogRows.appendChild(row)
    return
  }

  for (const record of [...log].sort((a, b) => b.postedAt - a.postedAt)) {
    const row = document.createElement('tr')

    const handleCell = document.createElement('td')
    handleCell.className = 'handle'
    handleCell.textContent = record.handle
    handleCell.title = record.url

    // **種別** (AC13)。どちらの引き金で出た投稿かが分からないと、抑止の効き方 (AC8) を読めない
    const kindCell = document.createElement('td')
    kindCell.textContent = record.kind === 'comment' ? 'コメント返し' : 'リダイレクト返礼'

    const textCell = document.createElement('td')
    textCell.className = 'text'
    textCell.textContent = record.text

    const timeCell = document.createElement('td')
    timeCell.textContent = new Date(record.postedAt).toLocaleString()
    timeCell.title = record.streamId ? `配信 ID: ${record.streamId}` : '配信 ID が取れなかった回'

    row.append(handleCell, kindCell, textCell, timeCell)
    postLogRows.appendChild(row)
  }
}

let latestHistory: PostLog | undefined
const stopPostLogChanged = onPostLogChanged((next) => {
  latestHistory = next
  if (next.length) postLogStatus.textContent = ''
  renderPostLog(next)
})

let clearAttempt = 0
clearPostLogButton.disabled = true
clearPostLogButton.addEventListener('click', () => {
  const attempt = ++clearAttempt
  const before = latestHistory
  clearPostLogButton.disabled = true
  postLogStatus.textContent = ''
  void clearReplyHistory().then(() => {
    // 新しい投稿が届いたときは、表示中の行を消したことにしない。
    if (latestHistory !== before && latestHistory?.length) return
    renderPostLog([])
    postLogStatus.textContent = '消した'
    setTimeout(() => {
      if (attempt === clearAttempt) postLogStatus.textContent = ''
    }, 2000)
  }, (err) => {
    log.error('投稿履歴の削除に失敗した:', err)
    postLogStatus.textContent = '投稿履歴を消せませんでした'
  }).finally(() => {
    clearPostLogButton.disabled = false
  })
})

const preview = el<HTMLElement>('preview')
const commentPreview = el<HTMLElement>('commentPreview')
const status = el<HTMLElement>('status')
const save = el<HTMLButtonElement>('save')

function renderPreview(): void {
  // サンプルの自由文を入れて出す (AC7)。`{msg}` を足したときの見た目がその場で分かる
  preview.textContent = compose(currentTemplate(), SAMPLE_EVENT, { message: SAMPLE_MESSAGE })
  // コメント返しは `RedirectEvent` を持たないので `{ name, url }` を直接渡す (AC5)
  commentPreview.textContent = composeText(
    currentCommentTemplate(),
    { name: SAMPLE_EVENT.sourceChannelName, url: SAMPLE_EVENT.sourceChannelUrl },
    { message: SAMPLE_COMMENT_MESSAGE },
  )
}

function apply(config: Config): void {
  enabled.checked = config.enabled
  template.value = config.template
  pinMode.value = config.pinMode
  showManualTrigger.checked = config.showManualTrigger
  debug.checked = config.debug
  commentReplyEnabled.checked = config.commentReplyEnabled
  commentTemplate.value = config.commentTemplate
  renderPreview()
  // `refreshTemplateDependent` が常時表示 4 本(003 AC7 / AC13 / AC16 / AC17)をまとめて描き直す
  refreshTemplateDependent()
}

// **保存を待たずに**警告と残り文字数を追従させる (AC7 / AC8)
for (const input of [template, commentTemplate]) {
  input.addEventListener('input', () => {
    renderPreview()
    refreshTemplateDependent()
  })
}

// スイッチと辞書の食い違いは**常時表示**。保存を待たずに追従させる (AC13)
commentReplyEnabled.addEventListener('change', renderAlwaysOnNotices)

// 保存の完了時に、クリック後の入力まで古い設定で上書きしない。
let editRevision = 0
for (const field of [enabled, template, pinMode, showManualTrigger, debug, commentReplyEnabled, commentTemplate]) {
  field.addEventListener('input', () => {
    editRevision++
    if (configLoaded) status.textContent = ''
  })
}

save.disabled = true
let configLoaded = false
let saveAttempt = 0
save.addEventListener('click', () => {
  if (!configLoaded || save.disabled) return
  save.disabled = true
  const attempt = ++saveAttempt
  const revision = editRevision
  status.textContent = ''
  void (async () => {
    const saved = await saveConfig({
      enabled: enabled.checked,
      template: template.value,
      pinMode: pinMode.value as PinMode,
      showManualTrigger: showManualTrigger.checked,
      debug: debug.checked,
      commentReplyEnabled: commentReplyEnabled.checked,
      commentTemplate: commentTemplate.value,
    })
    if (revision !== editRevision) return
    apply(saved)
    status.textContent = '保存した'
    setTimeout(() => {
      if (attempt === saveAttempt) status.textContent = ''
    }, 2000)
  })().catch((err) => {
    log.error('設定の保存に失敗した:', err)
    status.textContent = err instanceof ConfigTooLargeError
      ? '同期できる容量を超えています。投稿文を短くしてから保存してください'
      : '設定を保存できませんでした。変更は反映されていません'
  }).finally(() => {
    save.disabled = false
  })
})

const ready = Promise.all([
  loadDirectory({ forUpdate: true }).then((loaded) => {
    if (directoryLoaded) return // 読み込み中に届いた変更を優先する
    directory = loaded
    directoryLoaded = true
    renderDirectory()
  }, (err) => {
    if (directoryLoaded) return
    log.error('辞書の読み込みに失敗した:', err)
    setDirectoryStatus('辞書を読み込めませんでした。設定画面を開き直してください')
  }),
  loadPostLog().then((records) => {
    if (!latestHistory) renderPostLog(records)
    clearPostLogButton.disabled = false
  }, (err) => {
    log.error('投稿履歴の読み込みに失敗した:', err)
    if (!latestHistory) postLogStatus.textContent = '投稿履歴を読み込めませんでした。設定画面を開き直してください'
  }),
  loadConfig().then((loaded) => {
    apply(loaded)
    configLoaded = true
    save.disabled = false
  }, (err) => {
    log.error('設定の読み込みに失敗した:', err)
    status.textContent = '設定を読み込めませんでした。設定画面を開き直してください'
  }),
]).then(() => undefined)

return {
  ready,
  dispose() {
    stopDirectoryChanged()
    stopPostLogChanged()
  },
}
}
