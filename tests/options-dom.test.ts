import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_CONFIG } from '../src/config'
import { initialForAvatar } from '../src/directory'
import type { Directory, DirectoryEntry } from '../src/directory'
import { initOptions } from '../src/options/options'
import type { OptionsHandle } from '../src/options/options'
import { stubChrome } from './fixtures/chrome'
import type { ChromeStub } from './fixtures/chrome'
import { FAKE_CHANNEL, FAKE_OTHER_CHANNEL } from './fixtures/live-chat'

// public/options.html を jsdom へ流し込む。tests/docs.test.ts と同じ ?raw の glob を使う
// (ファイルは <!doctype html> から <script src="options.js"> まで含む全文なので、
//  document.body.innerHTML に丸ごと入れることはできない)
const htmlFiles = (import.meta as any).glob('../public/options.html', {
  eager: true,
  query: '?raw',
  import: 'default',
}) as Record<string, string>
const OPTIONS_HTML = Object.values(htmlFiles)[0]

let handle: OptionsHandle
let stub: ChromeStub

/**
 * `public/options.html` の `<head>` の `<style>` を jsdom の `document.head` にも入れる。
 *
 * ⚠️ **これをやらないと options-dom の全テストが無スタイルで走る**(PR レビュー指摘)。
 * `document.body.innerHTML = parsed.body.innerHTML` は body の中身しか持ち込まないので、
 * `[hidden]` の打ち消し(`#fetchAllIcons[hidden] { display: none }` 等)や
 * `:focus-visible` のリングが**一切効かない状態**でテストしていたことになる。
 */
function injectOptionsStyle(parsed: Document): void {
  document.querySelectorAll('style[data-options-test-style]').forEach((el) => el.remove())
  const style = parsed.querySelector('style')
  if (!style) return
  const clone = style.cloneNode(true) as HTMLStyleElement
  clone.setAttribute('data-options-test-style', '')
  document.head.appendChild(clone)
}

beforeEach(async () => {
  const parsed = new DOMParser().parseFromString(OPTIONS_HTML, 'text/html')
  injectOptionsStyle(parsed)
  document.body.innerHTML = parsed.body.innerHTML // innerHTML 経由なので <script> は実行されない
  stub = stubChrome({
    local: { 'ytRedirectPin.directory': [] },
    sync: { 'ytRedirectPin.config': DEFAULT_CONFIG },
  })
  handle = initOptions()
  await handle.ready // ⚠ 待たないと #dirList が 0 行
})

afterEach(() => {
  handle.dispose()
  delete (globalThis as { chrome?: unknown }).chrome
  document.body.innerHTML = ''
  document.querySelectorAll('style[data-options-test-style]').forEach((el) => el.remove())
})

function panel(id: string): HTMLElement {
  return document.querySelector(`#${id}`) as HTMLElement
}

function tabButton(tab: string): HTMLButtonElement {
  return document.querySelector(`#tabs [data-tab="${tab}"]`) as HTMLButtonElement
}

// --- 007 / B2: 辞書の左右分割 --------------------------------------------------

function entry(patch: Partial<DirectoryEntry> & { url: string }): DirectoryEntry {
  return {
    nickname: '',
    message: '',
    replyToComment: false,
    commentMessage: '',
    channelId: '',
    lastSeenAt: 0,
    iconDataUrl: '',
    channelName: '',
    ...patch,
  }
}

/**
 * 辞書を差し替えて `initOptions()` を取り直す。`beforeEach` の既定(0 件)では書けないケース用。
 *
 * ⚠️ **`beforeEach` と同じ手順で DOM も張り直す(F1)。**`dispose()` は `chrome.storage.onChanged`
 *    の購読を外すだけで、DOM に張った `addEventListener` は 1 つも外れない。DOM を使い回すと
 *    1 個目の `initOptions()` のハンドラが残ったまま 2 個目のハンドラが重ねて載り、
 *    クリックのたびに両方が発火する(先に登録された 1 個目が先に走る)。
 */
async function withDirectory(directory: Directory): Promise<void> {
  handle.dispose()
  delete (globalThis as { chrome?: unknown }).chrome
  const parsed = new DOMParser().parseFromString(OPTIONS_HTML, 'text/html')
  injectOptionsStyle(parsed)
  document.body.innerHTML = parsed.body.innerHTML
  stub = stubChrome({
    local: { 'ytRedirectPin.directory': directory },
    sync: { 'ytRedirectPin.config': DEFAULT_CONFIG },
  })
  handle = initOptions()
  await handle.ready
}

function dirList(): HTMLElement {
  return document.querySelector('#dirList') as HTMLElement
}

function dirDetail(): HTMLElement {
  return document.querySelector('#dirDetail') as HTMLElement
}

function dirRows(): HTMLElement[] {
  return [...dirList().querySelectorAll(':scope > .dir-row')] as HTMLElement[]
}

/** ハンドル文字列を含む左の行を探す(呼び名が付いても 2 段目のハンドルで引ける) */
function rowByHandle(handleText: string): HTMLElement {
  const found = dirRows().find((row) => (row.textContent ?? '').includes(handleText))
  if (!found) throw new Error(`行が見つからない: ${handleText}`)
  return found
}

describe('テスト送信の宛先 (006 AC13)', () => {
  it('送信中の行を消しても応答までは他の送信を止め、再登録した行に前の結果を出さない', async () => {
    const first = entry({ url: FAKE_CHANNEL.url })
    const second = entry({ url: FAKE_OTHER_CHANNEL.url })
    await withDirectory([first, second])
    let finish!: () => void
    const sent = new Promise<void>((resolve) => { finish = resolve })
    Object.assign(chrome.tabs, {
      query: async () => [{ id: 1 }],
      sendMessage: async () => {
        await sent
        return { status: 'posted', text: '前の行への投稿', streamId: 'stream' }
      },
    })
    const sendButton = () => dirDetail().querySelector<HTMLButtonElement>('.test-send button')!
    rowByHandle(FAKE_CHANNEL.handle).click()
    sendButton().click()
    await new Promise((resolve) => setTimeout(resolve, 0))
    stub.emitChange('ytRedirectPin.directory', [second])
    rowByHandle(FAKE_OTHER_CHANNEL.handle).click()
    expect(sendButton().disabled).toBe(true)
    stub.emitChange('ytRedirectPin.directory', [first, second])
    rowByHandle(FAKE_CHANNEL.handle).click()
    finish()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(sendButton().disabled).toBe(false)
    expect(dirDetail().querySelector('.test-send-result')).toBeNull()
  })

  it('応答がないときは15秒で待つのをやめ、次のタブに再送しない', async () => {
    await withDirectory([entry({ url: FAKE_CHANNEL.url })])
    const sendMessage = vi.fn(() => new Promise(() => {}))
    Object.assign(chrome.tabs, { query: async () => [{ id: 1 }, { id: 2 }], sendMessage })
    rowByHandle(FAKE_CHANNEL.handle).click()
    const button = () => dirDetail().querySelector<HTMLButtonElement>('.test-send button')!
    vi.useFakeTimers()
    try {
      button().click()
      await vi.advanceTimersByTimeAsync(14_999)
      expect(button().disabled).toBe(true)
      await vi.advanceTimersByTimeAsync(1)
      expect(button().disabled).toBe(false)
      expect(sendMessage).toHaveBeenCalledOnce()
      expect(dirDetail().querySelector('.test-send-result')?.textContent).toContain('確認できません')
    } finally {
      vi.useRealTimers()
    }
  })

  it('応答が空でも別のタブには送らない', async () => {
    await withDirectory([entry({ url: FAKE_CHANNEL.url })])
    const calls: number[] = []
    Object.assign(chrome.tabs, {
      query: async () => [{ id: 1 }, { id: 2 }],
      sendMessage: async (id: number) => { calls.push(id) },
    })
    rowByHandle(FAKE_CHANNEL.handle).click()
    dirDetail().querySelector<HTMLButtonElement>('.test-send button')!.click()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(calls).toEqual([1])
    expect(dirDetail().querySelector('.test-send-result')?.textContent).toContain('確認できません')
  })

  async function sendWithFirstError(error: string): Promise<number[]> {
    await withDirectory([entry({ url: FAKE_CHANNEL.url })])
    const calls: number[] = []
    Object.assign(chrome.tabs, {
      query: async () => [{ id: 1 }, { id: 2 }],
      sendMessage: async (tabId: number) => {
        calls.push(tabId)
        if (tabId === 1) throw new Error(error)
        return { status: 'posted', text: 'テスト', streamId: 'stream-2' }
      },
    })
    rowByHandle(FAKE_CHANNEL.handle).click()
    dirDetail().querySelector<HTMLButtonElement>('.test-send button')!.click()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(dirDetail().querySelector<HTMLButtonElement>('.test-send button')!.disabled).toBe(false)
    return calls
  }

  it('応答前にタブを閉じたときは投稿済みの可能性があるので別の配信に再送しない', async () => {
    const calls = await sendWithFirstError(
      'A listener indicated an asynchronous response by returning true, but the message channel closed before a response was received',
    )
    expect(calls).toEqual([1])
  })

  it('受信側のない Studio タブは飛ばして次を試す', async () => {
    const calls = await sendWithFirstError('Could not establish connection. Receiving end does not exist.')
    expect(calls).toEqual([1, 2])
  })
})

describe('辞書の左右分割 (AC6〜AC13)', () => {
  it('コメント返しの保存失敗後、別の行を編集しても勝手に ON にならない', async () => {
    await withDirectory([
      entry({ url: FAKE_CHANNEL.url, channelId: FAKE_CHANNEL.channelId, iconDataUrl: 'data:image/jpeg;base64,AAA' }),
      entry({ url: FAKE_OTHER_CHANNEL.url }),
    ])
    rowByHandle(FAKE_CHANNEL.handle).click()
    const set = chrome.storage.local.set
    chrome.storage.local.set = async () => { throw new Error('保存失敗') }
    dirDetail().querySelector<HTMLInputElement>('input[type="checkbox"]')!.click()
    await new Promise((resolve) => setTimeout(resolve, 0))

    chrome.storage.local.set = set
    rowByHandle(FAKE_OTHER_CHANNEL.handle).click()
    const nickname = dirDetail().querySelector<HTMLInputElement>('.dir-detail-nickname input')!
    nickname.value = '新しい呼び名'
    nickname.dispatchEvent(new Event('change'))
    await new Promise((resolve) => setTimeout(resolve, 0))
    const [first, second] = stub.local['ytRedirectPin.directory'] as Directory
    expect(second.nickname).toBe('新しい呼び名')
    expect(first.replyToComment).toBe(false)
  })

  it('辞書の追加を保存できなかったら入力を残して再試行できる', async () => {
    const set = chrome.storage.local.set
    chrome.storage.local.set = async () => { throw new Error('保存失敗') }
    const input = panel('newHandle') as HTMLInputElement
    input.value = FAKE_CHANNEL.handle
    panel('addEntry').click()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(input.value).toBe(FAKE_CHANNEL.handle)
    expect(panel('directoryStatus').textContent).toContain('保存できません')
    chrome.storage.local.set = set
    panel('addEntry').click()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(stub.local['ytRedirectPin.directory']).toHaveLength(1)
    expect(input.value).toBe('')
  })

  it('容量不足の保存待ちに別の行を編集しても、最初の変更を含めない', async () => {
    await withDirectory([entry({ url: FAKE_CHANNEL.url }), entry({ url: FAKE_OTHER_CHANNEL.url })])
    const set = vi.spyOn(chrome.storage.local, 'set').mockRejectedValueOnce(new Error('QUOTA_BYTES'))
    for (const handle of [FAKE_CHANNEL.handle, FAKE_OTHER_CHANNEL.handle]) {
      rowByHandle(handle).click()
      const field = dirDetail().querySelector<HTMLInputElement>('.dir-detail-nickname input')!
      field.value = '新しい呼び名'
      field.dispatchEvent(new Event('change'))
    }
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(set).toHaveBeenCalledTimes(2)
    expect(panel('directoryStatus').textContent).toContain('保存できません')
    expect(stub.local['ytRedirectPin.directory']).toMatchObject([{ nickname: '' }, { nickname: '新しい呼び名' }])
  })

  it('左に全行が出て caret が無い (AC6)', async () => {
    await withDirectory([entry({ url: FAKE_CHANNEL.url }), entry({ url: FAKE_OTHER_CHANNEL.url })])

    expect(dirRows().length).toBe(2)
    expect(document.querySelectorAll('button.caret').length).toBe(0)
  })

  it('未選択なら右は案内文 (AC8)', async () => {
    await withDirectory([entry({ url: FAKE_CHANNEL.url }), entry({ url: FAKE_OTHER_CHANNEL.url })])

    expect(dirDetail().textContent).toContain('左の一覧から選んでください')
  })

  it('行を選ぶと右に詳細が出る (AC9)', async () => {
    await withDirectory([entry({ url: FAKE_CHANNEL.url, nickname: 'れい' })])

    rowByHandle(FAKE_CHANNEL.handle).click()

    const detail = dirDetail()
    const classNames = [...detail.children].map((el) => el.className)
    // ⚠ の理由(無し) / ハンドル / 呼び名の input / チャンネル ID の行 /
    // 自由文 2 欄 / コメントに反応する / テスト送信 2 ボタン / 削除、の DOM 順 (007 D3)
    expect(classNames).toEqual([
      'dir-detail-handle',
      'dir-detail-nickname',
      'channel-id',
      'detail-field',
      'detail-field',
      'row',
      'row test-send',
      '',
    ])
    expect(detail.textContent).toContain(FAKE_CHANNEL.url)
    expect(detail.querySelector('.dir-detail-nickname input')).not.toBeNull()
    expect(detail.textContent).toContain('コメントに反応する')
    expect(detail.querySelectorAll('.test-send button').length).toBe(2)
    expect([...detail.querySelectorAll('button')].some((b) => b.textContent === '削除')).toBe(true)
  })

  it('Enter で選択が変わる(キーボード操作 / F4)', async () => {
    await withDirectory([entry({ url: FAKE_CHANNEL.url }), entry({ url: FAKE_OTHER_CHANNEL.url })])

    const row = rowByHandle(FAKE_CHANNEL.handle)
    expect(row.tabIndex).toBe(0)
    expect(row.getAttribute('role')).toBe('button')
    row.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))

    expect(dirDetail().textContent).toContain(FAKE_CHANNEL.url)
  })

  it('.dir-row をキーボードで選ぶとフォーカスリングが出る(PR レビュー)', async () => {
    // ⚠ `.dir-row:focus-visible` と `.dir-row:focus { outline: none }` は詳細度が同点で、
    //   カスケード順の後勝ち。順序を間違えるとキーボード操作の現在地が見えなくなる
    await withDirectory([entry({ url: FAKE_CHANNEL.url })])

    const row = rowByHandle(FAKE_CHANNEL.handle)
    row.focus()

    expect(row.matches(':focus-visible')).toBe(true)
    expect(getComputedStyle(row).outline).not.toBe('none')
  })

  it('左の一覧に入力欄が無い (AC9)', async () => {
    await withDirectory([entry({ url: FAKE_CHANNEL.url }), entry({ url: FAKE_OTHER_CHANNEL.url })])

    expect(dirList().querySelectorAll('input').length).toBe(0)
    expect(dirList().contains(document.querySelector('#newHandle'))).toBe(false)
    expect(dirList().contains(document.querySelector('#addEntry'))).toBe(false)
  })

  it('追加ボタンの文言が「追加」になっている', async () => {
    await withDirectory([])

    const button = document.querySelector('#addEntry') as HTMLButtonElement
    expect(button.textContent).toBe('追加')
  })

  it('呼び名が空ならハンドルだけ出る (AC7)', async () => {
    await withDirectory([entry({ url: FAKE_CHANNEL.url, nickname: '' })])

    const row = rowByHandle(FAKE_CHANNEL.handle)
    const occurrences = (row.textContent ?? '').split(FAKE_CHANNEL.handle).length - 1
    expect(occurrences).toBe(1)
  })

  it('呼び名が空なら表記名をグレーで出す (AC7)', async () => {
    await withDirectory([
      entry({ url: FAKE_CHANNEL.url, nickname: '', channelName: 'YouTube' }),
    ])

    const row = rowByHandle(FAKE_CHANNEL.handle)
    const placeholder = row.querySelector('.dir-row-nickname.placeholder')
    expect(placeholder).not.toBeNull()
    expect(placeholder?.textContent).toBe('YouTube')
  })

  it('呼び名も表記名も空ならハンドルだけ (AC7)', async () => {
    await withDirectory([
      entry({ url: FAKE_CHANNEL.url, nickname: '', channelName: '' }),
    ])

    const row = rowByHandle(FAKE_CHANNEL.handle)
    expect(row.querySelectorAll('.dir-row-nickname').length).toBe(0)
    const occurrences = (row.textContent ?? '').split(FAKE_CHANNEL.handle).length - 1
    expect(occurrences).toBe(1)
  })

  it('効かない行の理由は選ぶと右に出る (AC10)', async () => {
    await withDirectory([
      entry({ url: FAKE_CHANNEL.url, replyToComment: true, channelId: '' }),
    ])

    const row = rowByHandle(FAKE_CHANNEL.handle)
    expect(row.querySelector('.mark')).not.toBeNull()

    row.click()
    expect(dirDetail().textContent).toContain('チャンネル ID が未解決のため')
  })

  it('絞り込みは呼び名とハンドルに当たる (AC11)', async () => {
    await withDirectory([
      entry({ url: FAKE_CHANNEL.url, nickname: 'れい' }),
      entry({ url: FAKE_OTHER_CHANNEL.url, nickname: 'まっくす' }),
    ])

    const filter = document.querySelector('#dirFilter') as HTMLInputElement
    filter.value = 'another'
    filter.dispatchEvent(new Event('input'))
    expect(dirRows().length).toBe(1)

    // 呼び名にも当たる (F7)
    filter.value = 'まっくす'
    filter.dispatchEvent(new Event('input'))
    expect(dirRows().length).toBe(1)
    expect(dirRows()[0].textContent).toContain('まっくす')

    // 大小無視 (F7)
    filter.value = 'ANOTHER'
    filter.dispatchEvent(new Event('input'))
    expect(dirRows().length).toBe(1)

    filter.value = ''
    filter.dispatchEvent(new Event('input'))
    expect(dirRows().length).toBe(2)
  })

  it('絞り込みは表記名にも当たる (AC11)', async () => {
    // 呼び名は空で、控えてある表記名だけがある行を、表記名の一部で絞る
    await withDirectory([
      entry({ url: FAKE_CHANNEL.url, nickname: '', channelName: 'ようつべ公式' }),
      entry({ url: FAKE_OTHER_CHANNEL.url, nickname: 'まっくす' }),
    ])

    const filter = document.querySelector('#dirFilter') as HTMLInputElement
    filter.value = 'ようつべ'
    filter.dispatchEvent(new Event('input'))

    expect(dirRows().length).toBe(1)
    expect(dirRows()[0].textContent).toContain('ようつべ公式')
  })

  it('絞り込みで消えても選択は外れない (AC11)', async () => {
    await withDirectory([entry({ url: FAKE_CHANNEL.url }), entry({ url: FAKE_OTHER_CHANNEL.url })])

    rowByHandle(FAKE_CHANNEL.handle).click()

    const filter = document.querySelector('#dirFilter') as HTMLInputElement
    filter.value = FAKE_OTHER_CHANNEL.handle
    filter.dispatchEvent(new Event('input'))

    expect(dirRows().length).toBe(1)
    expect(dirDetail().textContent).toContain(FAKE_CHANNEL.url)
  })

  it('辞書 0 件の左右 (AC12)', async () => {
    await withDirectory([])

    expect(dirList().textContent).toContain('まだ登録がありません')
    expect(dirDetail().textContent).toContain('左の一覧から選んでください')
  })

  it('選択中の行を削除すると右が戻る (AC13)', async () => {
    await withDirectory([entry({ url: FAKE_CHANNEL.url })])

    rowByHandle(FAKE_CHANNEL.handle).click()
    const remove = [...dirDetail().querySelectorAll('button')].find((b) => b.textContent === '削除')!
    remove.click()
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(dirDetail().textContent).toContain('左の一覧から選んでください')
  })

  it('効かない行の理由は右ペインの先頭に出る (AC9 / AC10)', async () => {
    await withDirectory([
      entry({ url: FAKE_CHANNEL.url, replyToComment: true, channelId: '' }),
    ])

    rowByHandle(FAKE_CHANNEL.handle).click()
    const detail = dirDetail()
    expect((detail.children[0] as HTMLElement).className).toBe('dir-detail-reason')
    const handleIndex = [...detail.children].findIndex((el) => el.className === 'dir-detail-handle')
    expect(handleIndex).toBeGreaterThan(0)
  })

  it('呼び名の変換を確定する Enter では辞書に登録しない', async () => {
    const input = panel('newHandle') as HTMLInputElement
    const nickname = panel('newNickname') as HTMLInputElement
    input.value = FAKE_CHANNEL.handle
    nickname.value = '配信者'
    nickname.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true }))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(stub.local['ytRedirectPin.directory']).toEqual([])
    nickname.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(stub.local['ytRedirectPin.directory']).toHaveLength(1)
  })

  // ⚠ **plan.md のテストケース表は「保存される」としているが、これは現行の
  //    `validateEntryMessage`(message-field.ts)の挙動と食い違う。**自由文が
  //    `MAX_ENTRY_MESSAGE_LENGTH`(200)を超えると保存はされない
  //    (docs/testers/for-testers.md のテスト H / `tests/options.test.ts` の
  //    「AC6 で弾かれた自由文は、再描画をまたいでも残る」と同じ規約)。AC23 は
  //    「**現行のまま**」を求める回帰条件なので、挙動は変えず、期待値を実際の現行動作に
  //    合わせて書いている(表の「保存されている」は採らない — plan.md の記載ミスと判断)。
  it('200 字超は赤枠のまま保存されない、現行のまま (AC23)', async () => {
    await withDirectory([entry({ url: FAKE_CHANNEL.url })])

    // `{msg}` だけのテンプレートにして、自由文の生の長さ = 投稿文全体の長さにそろえる
    const template = document.querySelector('#template') as HTMLTextAreaElement
    template.value = '{msg}'
    template.dispatchEvent(new Event('input'))

    rowByHandle(FAKE_CHANNEL.handle).click()
    const field = dirDetail().querySelectorAll('.detail-field input')[0] as HTMLInputElement
    field.value = 'あ'.repeat(250)
    field.dispatchEvent(new Event('input'))
    field.dispatchEvent(new Event('change'))

    expect(field.classList.contains('invalid')).toBe(true)
    const remaining = field.closest('label')!.querySelector('.remaining') as HTMLElement
    expect(remaining.textContent).toBe('50 字超過')

    const saved = (stub.local['ytRedirectPin.directory'] as Directory).find(
      (e) => e.url === FAKE_CHANNEL.url,
    )!
    expect(saved.message).toBe('')
  })

  it('未保存の自由文は他の行の保存で消えない (AC21)', async () => {
    await withDirectory([
      entry({ url: FAKE_CHANNEL.url }),
      entry({ url: FAKE_OTHER_CHANNEL.url }),
    ])

    rowByHandle(FAKE_CHANNEL.handle).click()
    const field = dirDetail().querySelectorAll('.detail-field input')[0] as HTMLInputElement
    field.value = 'あ'.repeat(250)
    field.dispatchEvent(new Event('input'))
    field.dispatchEvent(new Event('change'))

    rowByHandle(FAKE_OTHER_CHANNEL.handle).click()
    const nickname = dirDetail().querySelector('.dir-detail-nickname input') as HTMLInputElement
    nickname.value = 'まっくす'
    nickname.dispatchEvent(new Event('change'))
    await new Promise((resolve) => setTimeout(resolve, 0))

    rowByHandle(FAKE_CHANNEL.handle).click()
    const restored = dirDetail().querySelectorAll('.detail-field input')[0] as HTMLInputElement
    expect(restored.value).toBe('あ'.repeat(250))
    expect(restored.classList.contains('invalid')).toBe(true)
  })

  it('絞り込み中に消えた行の状態も掃除される (AC21)', async () => {
    await withDirectory([entry({ url: FAKE_CHANNEL.url }), entry({ url: FAKE_OTHER_CHANNEL.url })])

    // 1. 行 A(FAKE_CHANNEL)を選ぶ → 自由文を打つ
    rowByHandle(FAKE_CHANNEL.handle).click()
    const field = dirDetail().querySelectorAll('.detail-field input')[0] as HTMLInputElement
    field.value = 'あ'.repeat(250)
    field.dispatchEvent(new Event('input'))
    field.dispatchEvent(new Event('change'))

    // 2. 行 B(FAKE_OTHER_CHANNEL)を選ぶ。ここで A の下書きが rowDrafts に確定し、
    //    A は非選択の表示専用行として liveRows に入る(まだ選択されていない状態を作る)
    rowByHandle(FAKE_OTHER_CHANNEL.handle).click()

    // 3. 絞り込みで A を #dirList から外す。この描画で A は liveRows から完全に消える
    const filter = document.querySelector('#dirFilter') as HTMLInputElement
    filter.value = FAKE_OTHER_CHANNEL.handle
    filter.dispatchEvent(new Event('input'))

    // 4. 別のタブで A が削除された辞書が届く
    const remaining = (stub.local['ytRedirectPin.directory'] as Directory).filter(
      (e) => e.url !== FAKE_CHANNEL.url,
    )
    stub.emitChange('ytRedirectPin.directory', remaining)

    // 5. 絞り込みを戻し、A と同じハンドルを ＋ から再登録する
    filter.value = ''
    filter.dispatchEvent(new Event('input'))

    const newHandleInput = document.querySelector('#newHandle') as HTMLInputElement
    newHandleInput.value = FAKE_CHANNEL.handle
    ;(document.querySelector('#addEntry') as HTMLButtonElement).click()
    await new Promise((resolve) => setTimeout(resolve, 0))

    // 6. rowDrafts(下書き)が残っていなければ、再登録した行の自由文欄は空のまま
    rowByHandle(FAKE_CHANNEL.handle).click()
    const reregistered = dirDetail().querySelectorAll('.detail-field input')[0] as HTMLInputElement
    expect(reregistered.value).toBe('')
    expect(reregistered.classList.contains('invalid')).toBe(false)
  })

  it('再描画でフォーカスとキャレットが戻る (AC22)', async () => {
    await withDirectory([entry({ url: FAKE_CHANNEL.url })])

    rowByHandle(FAKE_CHANNEL.handle).click()
    const field = dirDetail().querySelectorAll('.detail-field input')[0] as HTMLInputElement
    field.value = 'こんにちは'
    field.focus()
    field.setSelectionRange(3, 3)

    // 人の操作と無関係な再描画(fetch の完了 / 他端末の変更)を模す
    stub.emitChange('ytRedirectPin.directory', stub.local['ytRedirectPin.directory'])

    const active = document.activeElement as HTMLInputElement
    expect(active.dataset.rowField).toBe('message')
    expect(active.selectionStart).toBe(3)
  })

  /**
   * jsdom はレイアウトを計算しないので、`textContent = ''` を代入しても `scrollTop` は
   * 自然には 0 に戻らない(実ブラウザでは戻る)。そのままだと「保存し忘れても緑になる」
   * 死に検査になってしまうので、`textContent` の代入に実ブラウザと同じ副作用
   * (中身を作り直すと `scrollTop` が 0 に戻る)をこのテストの中だけ足して再現する。
   */
  function simulateScrollResetOnClear(el: HTMLElement): void {
    let stored = 0
    const textContentDescriptor = Object.getOwnPropertyDescriptor(Node.prototype, 'textContent')!
    Object.defineProperties(el, {
      scrollTop: {
        configurable: true,
        get: () => stored,
        set: (v: number) => {
          stored = v
        },
      },
      textContent: {
        configurable: true,
        get(this: HTMLElement) {
          return textContentDescriptor.get!.call(this)
        },
        set(this: HTMLElement, v: string) {
          stored = 0
          textContentDescriptor.set!.call(this, v)
        },
      },
    })
  }

  it('再描画をまたいでペインのスクロール位置が保たれる(PR レビュー)', async () => {
    await withDirectory([entry({ url: FAKE_CHANNEL.url }), entry({ url: FAKE_OTHER_CHANNEL.url })])

    simulateScrollResetOnClear(dirList())
    simulateScrollResetOnClear(dirDetail())
    dirList().scrollTop = 120
    dirDetail().scrollTop = 40

    // 人の操作と無関係な再描画(他端末の変更)を模す。renderDirectory() が dirList/dirDetail を作り直す
    stub.emitChange('ytRedirectPin.directory', stub.local['ytRedirectPin.directory'])

    expect(dirList().scrollTop).toBe(120)
    expect(dirDetail().scrollTop).toBe(40)
  })
})

it('移行に失敗した状態で辞書を追加しても旧辞書の引き継ぎを妨げない', async () => {
  handle.dispose()
  document.body.innerHTML = new DOMParser().parseFromString(OPTIONS_HTML, 'text/html').body.innerHTML
  const key = 'ytRedirectPin.directory'
  stub = stubChrome({ sync: { [key]: [entry({ url: FAKE_CHANNEL.url })] } })
  const set = chrome.storage.local.set.bind(chrome.storage.local)
  chrome.storage.local.set = async () => {
    chrome.storage.local.set = set
    throw new Error('移行中だけ書き込み失敗')
  }
  handle = initOptions()
  await handle.ready
  ;(panel('newHandle') as HTMLInputElement).value = FAKE_OTHER_CHANNEL.handle
  panel('addEntry').click()
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(stub.local[key]).toBeUndefined()
})

describe('タブ (AC1〜AC5)', () => {
  it('空白だけの文面は保存前から既定のプレビューと残り字数を使う', async () => {
    await withDirectory([entry({ url: FAKE_CHANNEL.url })])
    rowByHandle(FAKE_CHANNEL.handle).click()
    const previews = () => [panel('preview').textContent, panel('commentPreview').textContent]
    const remaining = () => [...dirDetail().querySelectorAll('.remaining')].map((el) => el.textContent)
    const defaults = { previews: previews(), remaining: remaining() }
    for (const id of ['template', 'commentTemplate']) {
      const field = document.querySelector<HTMLTextAreaElement>(`#${id}`)!
      field.value = '　 \n'
      field.dispatchEvent(new Event('input'))
    }
    expect({ previews: previews(), remaining: remaining() }).toEqual(defaults)
  })

  it('設定を開いた後の投稿と他の画面での履歴削除も反映する', () => {
    const key = 'ytRedirectPin.postLog'
    const rows = panel('postLogRows')
    stub.emitChange(key, [{ url: FAKE_CHANNEL.url, text: '新しい投稿', postedAt: 123 }])
    tabButton('history').click()
    expect(rows.textContent).toContain('新しい投稿')
    stub.emitChange(key, [])
    expect(rows.textContent).toContain('まだ投稿していません')
    handle.dispose()
    stub.emitChange(key, [{ url: FAKE_CHANNEL.url, text: '終了後', postedAt: 456 }])
    expect(rows.textContent).not.toContain('終了後')
  })

  it.each(['template', 'commentTemplate'])('%s の通常入力では辞書を作り直さず、{msg} の変更は反映する', async (id) => {
    const comment = id === 'commentTemplate'
    await withDirectory(Array.from({ length: 100 }, (_, i) => entry({
      url: `https://www.youtube.com/@sample-${i}`,
      message: comment ? '' : 'ありがとう',
      commentMessage: comment ? 'ありがとう' : '',
      replyToComment: true,
      channelId: 'UC' + String(i).padStart(22, '0'),
    })))
    dirRows()[0].click()
    const input = document.querySelector<HTMLTextAreaElement>(`#${id}`)!
    const remaining = () => dirDetail().querySelectorAll('.remaining')[comment ? 1 : 0].textContent
    const before = remaining()
    const append = vi.spyOn(dirList(), 'appendChild')
    for (let i = 0; i < 10; i++) {
      input.value += 'あ'
      input.dispatchEvent(new Event('input'))
    }
    expect(append.mock.calls.length).toBe(0)
    expect(remaining()).not.toBe(before)
    expect(dirRows()[0].classList.contains('ineffective')).toBe(true)

    input.value += '{msg}'
    input.dispatchEvent(new Event('input'))
    expect(dirRows()[0].classList.contains('ineffective')).toBe(false)
    expect(dirDetail().querySelector('.dir-detail-reason')).toBeNull()
  })

  it('初期表示では基本設定タブだけが見える (AC1)', () => {
    expect(panel('panel-basic').hidden).toBe(false)
    expect(panel('panel-directory').hidden).toBe(true)
    expect(panel('panel-history').hidden).toBe(true)
    expect(panel('panel-dev').hidden).toBe(true)
    // 選択中タブの唯一の手掛かりである aria-selected も見る (F6)
    expect(tabButton('basic').getAttribute('aria-selected')).toBe('true')
    expect(tabButton('directory').getAttribute('aria-selected')).toBe('false')
    expect(tabButton('history').getAttribute('aria-selected')).toBe('false')
    expect(tabButton('dev').getAttribute('aria-selected')).toBe('false')
  })

  it('タブを押すとそのタブだけが見える (AC2)', () => {
    tabButton('directory').click()

    expect(panel('panel-directory').hidden).toBe(false)
    expect(panel('panel-basic').hidden).toBe(true)
    expect(panel('panel-history').hidden).toBe(true)
    expect(panel('panel-dev').hidden).toBe(true)
    expect(tabButton('directory').getAttribute('aria-selected')).toBe('true')
    expect(tabButton('basic').getAttribute('aria-selected')).toBe('false')
    expect(tabButton('history').getAttribute('aria-selected')).toBe('false')
    expect(tabButton('dev').getAttribute('aria-selected')).toBe('false')
  })

  it('各タブが受け持つ節を持っている (AC3)', () => {
    expect(panel('panel-basic').querySelector('#enabled')).not.toBeNull()
    expect(panel('panel-basic').querySelector('#template')).not.toBeNull()
    expect(panel('panel-basic').querySelector('#commentReplyEnabled')).not.toBeNull()
    expect(panel('panel-basic').querySelector('#commentTemplate')).not.toBeNull()
    expect(panel('panel-basic').querySelector('#showManualTrigger')).not.toBeNull()
    expect(panel('panel-basic').querySelector('#pinMode')).not.toBeNull()

    expect(panel('panel-directory').querySelector('#dirList')).not.toBeNull()
    expect(panel('panel-directory').querySelector('#dirDetail')).not.toBeNull()

    expect(panel('panel-history').querySelector('#postLogRows')).not.toBeNull()
    expect(panel('panel-history').querySelector('#clearPostLog')).not.toBeNull()

    expect(panel('panel-dev').querySelector('#debug')).not.toBeNull()
  })

  it('警告バナーは基本設定タブにだけ出る (AC4)', () => {
    const studioWarning = document.querySelector('#studioWarning') as HTMLElement
    for (const tab of ['basic', 'directory', 'history', 'dev']) {
      tabButton(tab).click()
      // 直接の hidden だけでなく、祖先が hidden になっていないかも見る (F6)
      if (tab === 'basic') {
        expect(studioWarning.closest('[hidden]')).toBeNull()
      } else {
        expect(studioWarning.closest('[hidden]')).not.toBeNull()
      }
    }
  })

  it('保存バーはどのタブでも消えない (AC5)', () => {
    for (const tab of ['basic', 'directory', 'history', 'dev']) {
      tabButton(tab).click()
      const actions = document.querySelector('.actions') as HTMLElement
      expect(actions.hidden).toBe(false)
      expect(actions.closest('[hidden]')).toBeNull()
    }
  })

  it('設定が未保存なら既定値のままでも全項目を保存する', async () => {
    delete stub.sync['ytRedirectPin.config']
    document.querySelector<HTMLButtonElement>('#save')!.click()
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(stub.sync['ytRedirectPin.config']).toEqual(DEFAULT_CONFIG)
  })

  it('設定を変更して保存し、続けて同じ内容で保存しても同期への書き込みは 1 回', async () => {
    const set = vi.spyOn(chrome.storage.sync, 'set')
    const save = document.querySelector<HTMLButtonElement>('#save')!
    document.querySelector<HTMLInputElement>('#enabled')!.click()
    save.click()
    await new Promise((resolve) => setTimeout(resolve, 0))
    save.click()
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(stub.sync['ytRedirectPin.config']).toEqual({ ...DEFAULT_CONFIG, enabled: true })
    expect(set).toHaveBeenCalledTimes(1)
    expect(panel('status').textContent).toBe('保存した')
  })

  it('保存の完了待ちに切り替えたスイッチと書きかけの文面を戻さない', async () => {
    let resume!: () => void
    const pause = new Promise<void>((resolve) => { resume = resolve })
    const set = chrome.storage.sync.set
    chrome.storage.sync.set = async (items: Record<string, unknown>) => {
      await pause
      await set(items)
    }
    const enabled = panel('commentReplyEnabled') as HTMLInputElement
    const field = panel('commentTemplate') as HTMLTextAreaElement
    field.value = '先に保存する文面'
    panel('save').click()
    await new Promise((resolve) => setTimeout(resolve, 0))
    enabled.click()
    field.value = '次の文面'
    field.dispatchEvent(new Event('input'))
    resume()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(enabled.checked).toBe(true)
    expect(field.value).toBe('次の文面')
    expect(panel('status').textContent).not.toBe('保存した')
  })

  it('初回の設定読み込みが失敗したら、空欄の保存で元の設定を消さない', async () => {
    handle.dispose()
    document.body.innerHTML = new DOMParser().parseFromString(OPTIONS_HTML, 'text/html').body.innerHTML
    const key = 'ytRedirectPin.config'
    const original = { ...DEFAULT_CONFIG, commentTemplate: '保存済み {name}' }
    stub = stubChrome({ sync: { [key]: original }, local: { 'ytRedirectPin.directory': [] } })
    const get = chrome.storage.sync.get
    chrome.storage.sync.get = async () => { throw new Error('読み込み失敗') }
    handle = initOptions()
    await handle.ready
    chrome.storage.sync.get = get
    panel('save').click()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(stub.sync[key]).toEqual(original)
    expect(panel('status').textContent).toContain('読み込めません')
  })

  it('設定の保存失敗時は前回の成功表示を残さず、再試行できる', async () => {
    const save = panel('save')
    const enabled = panel('commentReplyEnabled') as HTMLInputElement
    enabled.click()
    save.click()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(panel('status').textContent).toBe('保存した')

    const set = chrome.storage.sync.set
    chrome.storage.sync.set = async () => { throw new Error('QUOTA_BYTES') }
    enabled.click()
    save.click()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(panel('status').textContent).toContain('保存できません')
    expect(enabled.checked).toBe(false)
    expect(stub.sync['ytRedirectPin.config']).toMatchObject({ commentReplyEnabled: true })

    chrome.storage.sync.set = set
    save.click()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(stub.sync['ytRedirectPin.config']).toMatchObject({ commentReplyEnabled: false })
  })

  it('同期の容量を超えると書き込まず、入力を残して理由を出す', async () => {
    Object.assign(chrome.storage.sync, { QUOTA_BYTES_PER_ITEM: 8192 })
    const set = vi.spyOn(chrome.storage.sync, 'set')
    const field = panel('template') as HTMLTextAreaElement
    field.value = 'あ'.repeat(2700)
    panel('save').click()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(set).not.toHaveBeenCalled()
    expect(panel('status').textContent).toContain('容量')
    expect(field.value).toBe('あ'.repeat(2700))
  })

  it('別タブで変えた診断ログも保存される (AC5)', async () => {
    tabButton('dev').click()
    const debug = document.querySelector('#debug') as HTMLInputElement
    debug.click()

    tabButton('basic').click()
    ;(document.querySelector('#save') as HTMLButtonElement).click()
    // 保存は `save` のクリックハンドラの中で非同期に走る。待たずに読むと書き込み前を見てしまう
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect((stub.sync['ytRedirectPin.config'] as { debug: boolean }).debug).toBe(true)
  })
})

describe('投稿履歴の失敗', () => {
  it('履歴の削除に失敗したら前回の「消した」を残さず、再度消せる', async () => {
    const clear = panel('clearPostLog')
    const status = panel('postLogStatus')
    clear.click()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(status.textContent).toBe('消した')
    const key = 'ytRedirectPin.postLog'
    const local = chrome.storage.local
    await local.set({ [key]: [{ url: FAKE_CHANNEL.url, postedAt: Date.now() }] })
    const set = local.set
    local.set = async () => { throw new Error('削除失敗') }
    clear.click()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(stub.local[key]).toHaveLength(1)
    expect(status.textContent).toContain('消せません')
    local.set = set
    clear.click()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(stub.local[key]).toEqual([])
    expect(status.textContent).toBe('消した')
  })

  it('返信済みの記録を消せなければ一覧を残し、再試行で両方を消す', async () => {
    const key = 'ytRedirectPin.postLog'
    const replied = 'ytRedirectPin.replied stream comment example'
    await chrome.storage.local.set({
      [key]: [{ url: FAKE_CHANNEL.url, text: '保存済みの投稿', postedAt: Date.now() }],
      [replied]: Date.now(),
    })
    vi.spyOn(chrome.storage.local, 'remove').mockRejectedValueOnce(new Error('削除失敗'))
    panel('clearPostLog').click()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(panel('postLogStatus').textContent).toContain('消せません')
    expect(panel('postLogRows').textContent).toContain('保存済みの投稿')
    expect(stub.local[replied]).toBeDefined()
    panel('clearPostLog').click()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(stub.local[replied]).toBeUndefined()
    expect(stub.local[key]).toEqual([])
    expect(panel('postLogStatus').textContent).toBe('消した')
  })

  it('投稿履歴だけが読めなければ、失敗を知らせて他の設定は読み込む', async () => {
    handle.dispose()
    document.body.innerHTML = new DOMParser().parseFromString(OPTIONS_HTML, 'text/html').body.innerHTML
    const local = chrome.storage.local
    const get = local.get.bind(local)
    local.get = (async (keys: string) => {
      if (keys === 'ytRedirectPin.postLog') throw new Error('履歴の読み込み失敗')
      return get(keys)
    }) as typeof local.get
    handle = initOptions()
    await handle.ready
    expect(panel('postLogStatus').textContent).toContain('読み込めません')
    expect((panel('template') as HTMLTextAreaElement).value).toBe(DEFAULT_CONFIG.template)
  })
})

// --- 007 / B4: アイコン (AC14〜AC20) -------------------------------------------
//
// `resolveChannelPage` は `options.ts` から `fetchImpl` を渡さずに呼ばれる(通常運用と同じ)ので、
// ここは `tests/channel-id.test.ts` の `fakePageAndIconFetch` と同じ形の偽物を**グローバルの
// `fetch` に差し替える**ことで検証する。`afterEach` で必ず元に戻す。

const ID = 'UCaaaaaaaaaaaaaaaaaaaaaa'
const ICON_URL = 'https://yt3.googleusercontent.com/x=s900-c-k-c0x00ffffff-no-rj'
const canonical = (id: string) =>
  `<link rel="canonical" href="https://www.youtube.com/channel/${id}">`
const ogImage = (url: string) => `<meta property="og:image" content="${url}">`
const ogTitle = (name: string) => `<meta property="og:title" content="${name}">`

/** 架空の 3 人目。実在する第三者の識別子は使わない */
const THIRD_URL = 'https://www.youtube.com/@third-example-channel'

/**
 * `www.youtube.com` へのアクセスは `html` を返し、それ以外(画像)は `imageBytes` の
 * バイト列を返す偽の `fetch`。`pageCalls` は `www.youtube.com` への呼び出しだけを数える。
 */
function stubFetch(html: string, imageBytes = 100): { pageCalls: string[]; allCalls: string[] } {
  const pageCalls: string[] = []
  const allCalls: string[] = []
  const impl = (async (input: RequestInfo | URL) => {
    const url = String(input)
    allCalls.push(url)
    if (url.includes('www.youtube.com')) {
      pageCalls.push(url)
      return { ok: true, status: 200, text: async () => html } as Response
    }
    return {
      ok: true,
      status: 200,
      headers: { get: (name: string) => (name === 'content-type' ? 'image/jpeg' : null) },
      arrayBuffer: async () => new ArrayBuffer(imageBytes),
    } as unknown as Response
  }) as typeof fetch
  ;(globalThis as { fetch: typeof fetch }).fetch = impl
  return { pageCalls, allCalls }
}

describe('アイコン (AC14〜AC20)', () => {
  const originalFetch = globalThis.fetch

  afterEach(() => {
    globalThis.fetch = originalFetch
  })

  it('アイコンがある行は img、無い行は頭文字 (AC18)', async () => {
    await withDirectory([
      entry({ url: FAKE_CHANNEL.url, iconDataUrl: 'data:image/jpeg;base64,AAA' }),
      entry({ url: FAKE_OTHER_CHANNEL.url, iconDataUrl: '' }),
    ])

    const withIcon = rowByHandle(FAKE_CHANNEL.handle)
    expect(withIcon.querySelector('img[src^="data:image/"]')).not.toBeNull()

    const withoutIcon = rowByHandle(FAKE_OTHER_CHANNEL.handle)
    const monogram = withoutIcon.querySelector('.monogram') as HTMLElement
    expect(monogram).not.toBeNull()
    expect(monogram.textContent).toBe(
      initialForAvatar({ nickname: '', url: FAKE_OTHER_CHANNEL.url }),
    )
  })

  it('辞書タブを開くだけでは取りに行かない (AC16)', async () => {
    const { allCalls } = stubFetch('<html></html>')

    await withDirectory([entry({ url: FAKE_CHANNEL.url }), entry({ url: FAKE_OTHER_CHANNEL.url })])
    tabButton('directory').click()

    expect(allCalls).toHaveLength(0)
  })

  it('まとめて取得は未取得の行だけ取る (AC15)', async () => {
    const html = `<html><head>${canonical(ID)}${ogImage(ICON_URL)}</head></html>`
    const { pageCalls } = stubFetch(html)

    await withDirectory([
      // アイコン・表記名とも既に控えてある行だけが対象から外れる(007: 片方だけ未取得でも対象)
      entry({ url: FAKE_CHANNEL.url, iconDataUrl: 'data:image/jpeg;base64,AAA', channelName: 'あああ' }),
      entry({ url: FAKE_OTHER_CHANNEL.url }),
      entry({ url: THIRD_URL }),
    ])

    const button = document.querySelector('#fetchAllIcons') as HTMLButtonElement
    button.click()
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(pageCalls).toHaveLength(2)
    expect(pageCalls).not.toContain(FAKE_CHANNEL.url)
    expect((stub.local['ytRedirectPin.directory'] as Directory).every((e) => !e.channelId)).toBe(true)
  })

  it('未取得の情報が何も増えなかった行は成功件数に含めない', async () => {
    stubFetch(ogTitle('既存の表記名'))
    await withDirectory([
      entry({ url: FAKE_CHANNEL.url, channelName: '既存の表記名' }),
      entry({ url: FAKE_OTHER_CHANNEL.url, iconDataUrl: 'data:image/jpeg;base64,AAA' }),
    ])
    panel('fetchAllIcons').click()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(panel('fetchAllIconsStatus').textContent).toBe('2 件中 1 件取得しました(1 件は失敗)')
    expect(panel('fetchAllIcons').textContent).toContain('1 件')
  })

  it('まとめて取得で保存できなかった行は未取得のまま再試行できる', async () => {
    stubFetch(ogTitle('表記名'))
    const row = entry({ url: FAKE_CHANNEL.url, iconDataUrl: 'data:image/jpeg;base64,AAA' })
    await withDirectory([row])
    const set = chrome.storage.local.set
    chrome.storage.local.set = async () => { throw new Error('保存容量不足') }
    const button = panel('fetchAllIcons')
    button.click()
    await vi.waitFor(() => expect(panel('fetchAllIconsStatus').textContent).toContain('保存に失敗'))
    expect(stub.local['ytRedirectPin.directory']).toEqual([row])
    expect(button.hidden).toBe(false)
    expect(rowByHandle(FAKE_CHANNEL.handle).textContent).not.toContain('表記名')

    chrome.storage.local.set = set
    button.click()
    await vi.waitFor(() => expect(stub.local['ytRedirectPin.directory']).toMatchObject([{ channelName: '表記名' }]))
  })

  it('一行の保存に失敗しても次の行を保存し、失敗した行を再試行に残す', async () => {
    stubFetch(ogImage(ICON_URL) + ogTitle('取得済み'))
    await withDirectory([entry({ url: FAKE_CHANNEL.url }), entry({ url: FAKE_OTHER_CHANNEL.url })])
    vi.spyOn(chrome.storage.local, 'set').mockRejectedValueOnce(new Error('保存容量不足'))
    panel('fetchAllIcons').click()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(stub.local['ytRedirectPin.directory']).toMatchObject([{ channelName: '' }, { channelName: '取得済み' }])
    expect(panel('fetchAllIconsStatus').textContent).toContain('保存に失敗')
    expect(panel('fetchAllIcons').textContent).toContain('1 件')
  })

  it('まとめて取得は表記名だけ未取得の行も対象にする (AC15)', async () => {
    // FAKE_CHANNEL は**アイコンは既に控えてあるが、表記名だけ未取得**。
    // 対象条件を `iconDataUrl === ''` だけで見ていると、この行は永久に対象から漏れる
    const html = `<html><head>${canonical(ID)}${ogImage(ICON_URL)}${ogTitle('YouTube')}</head></html>`
    const { pageCalls } = stubFetch(html)

    await withDirectory([
      entry({ url: FAKE_CHANNEL.url, iconDataUrl: 'data:image/jpeg;base64,AAA', channelName: '' }),
    ])

    const button = document.querySelector('#fetchAllIcons') as HTMLButtonElement
    button.click()
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(pageCalls).toContain(FAKE_CHANNEL.url)
    const saved = (stub.local['ytRedirectPin.directory'] as Directory).find(
      (e) => e.url === FAKE_CHANNEL.url,
    )
    expect(saved?.channelName).toBe('YouTube')
  })

  it('まとめて取得は 25 件を超えても未取得の行をすべて処理する', async () => {
    const rows = Array.from({ length: 26 }, (_, i) => entry({ url: `https://www.youtube.com/@sample-${i}` }))
    await withDirectory(rows)
    const { pageCalls } = stubFetch('')
    panel('fetchAllIcons').click()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(pageCalls).toEqual(rows.map((row) => row.url))
  })

  it('一括取得は各行をすぐ保存し、自分の保存通知と重ねて全件を描かない', async () => {
    const rows = Array.from({ length: 10 }, (_, i) => entry({ url: `https://www.youtube.com/@sample-${i}` }))
    await withDirectory(rows)
    const set = vi.spyOn(chrome.storage.local, 'set')
    const append = vi.spyOn(dirList(), 'appendChild')
    stubFetch(ogImage(ICON_URL) + ogTitle('取得済み'))
    document.querySelector<HTMLButtonElement>('#fetchAllIcons')!.click()
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(set).toHaveBeenCalledTimes(rows.length)
    expect(dirList().querySelectorAll('img')).toHaveLength(rows.length)
    // 変更通知ごとに 1 回と、ボタンの状態を戻す最後の 1 回まで。
    expect(append.mock.calls.length).toBeLessThanOrEqual(rows.length * (rows.length + 1))
  })

  it('一括取得で前回と同じ値しか取れなければ辞書を書き直さない', async () => {
    // 表記名が取れなくても、保存済みの画像を再取得しない。
    const { allCalls } = stubFetch(ogImage(ICON_URL), 3)
    const rows = Array.from({ length: 10 }, (_, i) =>
      entry({ url: `https://www.youtube.com/@sample-${i}`, iconDataUrl: 'data:image/jpeg;base64,AAAA' }),
    )
    await withDirectory(rows)
    const set = vi.spyOn(chrome.storage.local, 'set')
    document.querySelector<HTMLButtonElement>('#fetchAllIcons')!.click()
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(allCalls).toHaveLength(10)
    expect(set.mock.calls.length).toBe(0)
    expect(stub.local['ytRedirectPin.directory']).toEqual(rows)
    expect(panel('fetchAllIconsStatus').textContent).toContain('10 件中 0 件')
  })

  it('順番待ち中に別の画面で取得済みになった行は再取得しない', async () => {
    const { allCalls } = stubFetch(ogImage(ICON_URL) + ogTitle('チャンネル'))
    const first = entry({ url: FAKE_CHANNEL.url })
    const second = entry({ url: FAKE_OTHER_CHANNEL.url })
    await withDirectory([first, second])

    document.querySelector<HTMLButtonElement>('#fetchAllIcons')!.click()
    const completed = { ...second, iconDataUrl: 'data:image/jpeg;base64,AAAA', channelName: '取得済み' }
    stub.emitChange('ytRedirectPin.directory', [first, completed])
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(allCalls).toHaveLength(2)
    expect((stub.local['ytRedirectPin.directory'] as Directory)[1]).toEqual(completed)
    expect(panel('fetchAllIconsStatus').textContent).toContain('1 件は対象外')
  })

  it('待っている間に削除された行を復活させない (F14 / Critical)', async () => {
    const html = `<html><head>${canonical(ID)}${ogImage(ICON_URL)}</head></html>`
    // ⚠️ プレーンな `let` だと、クロージャの中だけで代入する変数を TS が誤って `null` に
    //    narrow することがあるため、保持先をオブジェクトにしてある
    const paused: { resolve: (() => void) | null } = { resolve: null }
    let pageCallCount = 0
    const impl = (async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('www.youtube.com')) {
        pageCallCount++
        // 1 件目のページ取得だけ、外から進められるまで待たせる
        if (pageCallCount === 1) {
          await new Promise<void>((resolve) => {
            paused.resolve = resolve
          })
        }
        return { ok: true, status: 200, text: async () => html } as Response
      }
      return {
        ok: true,
        status: 200,
        headers: { get: (name: string) => (name === 'content-type' ? 'image/jpeg' : null) },
        arrayBuffer: async () => new ArrayBuffer(10),
      } as unknown as Response
    }) as typeof fetch
    globalThis.fetch = impl

    await withDirectory([entry({ url: FAKE_CHANNEL.url }), entry({ url: FAKE_OTHER_CHANNEL.url })])

    const button = document.querySelector('#fetchAllIcons') as HTMLButtonElement
    button.click()

    // 1 件目(FAKE_CHANNEL)の取得中に、2 件目(FAKE_OTHER_CHANNEL)を選んで削除する
    rowByHandle(FAKE_OTHER_CHANNEL.handle).click()
    const remove = [...dirDetail().querySelectorAll('button')].find((b) => b.textContent === '削除')!
    remove.click()

    // 1 件目の取得を進めてループを完了させる
    paused.resolve?.()
    await new Promise((resolve) => setTimeout(resolve, 0))
    await new Promise((resolve) => setTimeout(resolve, 0))

    const restored = (stub.local['ytRedirectPin.directory'] as Directory).find(
      (e) => e.url === FAKE_OTHER_CHANNEL.url,
    )
    expect(restored).toBeUndefined()
    expect(pageCallCount).toBe(1)
  })

  it('まとめて取得のボタンに件数が出る (AC15)', async () => {
    await withDirectory([
      // アイコン・表記名とも控えてある行だけが対象から外れる
      entry({ url: FAKE_CHANNEL.url, iconDataUrl: 'data:image/jpeg;base64,AAA', channelName: 'あああ' }),
      entry({ url: FAKE_OTHER_CHANNEL.url }),
      entry({ url: THIRD_URL }),
    ])

    const button = document.querySelector('#fetchAllIcons') as HTMLButtonElement
    expect(button.textContent).toContain('2 件')

    await withDirectory([
      entry({ url: FAKE_CHANNEL.url, iconDataUrl: 'data:image/jpeg;base64,AAA', channelName: 'あああ' }),
    ])
    const buttonAllDone = document.querySelector('#fetchAllIcons') as HTMLButtonElement
    // ⚠ `.hidden` プロパティだけでは見た目を保証しない — `#fetchAllIcons` は `display: flex` を
    //   持つので、CSS 側に `[hidden] { display: none }` の打ち消しが無いと画面には残り続ける
    //   (PR レビューの Critical)。実際に描画から消えているかを見る
    expect(buttonAllDone.hidden).toBe(true)
    expect(getComputedStyle(buttonAllDone).display).toBe('none')
  })

  it('まとめて取得のボタンはラベルと目安の 2 行に分かれている', async () => {
    await withDirectory([entry({ url: FAKE_CHANNEL.url }), entry({ url: FAKE_OTHER_CHANNEL.url })])

    const button = document.querySelector('#fetchAllIcons') as HTMLButtonElement
    expect(button.children).toHaveLength(2)
    const [label, detail] = [...button.children]
    expect(label.textContent).toBe('アイコンと表記名を取得')
    expect(detail.textContent).toMatch(/件/)
    expect(detail.textContent).toMatch(/MB/)
  })

  it('ID の再試行では解決開始・保存通知・解決終了を超えて一覧を描き直さない', async () => {
    const rows = Array.from({ length: 100 }, (_, i) => entry({
      url: `https://www.youtube.com/@sample-${i}`,
      replyToComment: i < 10,
    }))
    await withDirectory(rows)
    stubFetch(canonical(ID))
    const append = vi.spyOn(dirList(), 'appendChild')
    panel('retryChannelIds').click()
    await new Promise((resolve) => setTimeout(resolve, 0))

    const saved = stub.local['ytRedirectPin.directory'] as Directory
    expect(saved.filter((row) => row.channelId === ID)).toHaveLength(10)
    expect(panel('directoryStatus').textContent).toBe('未解決の行はなくなった')
    expect(append.mock.calls.length).toBeLessThanOrEqual(3 * 10 * rows.length)
  })

  it('ID の再試行で保存済みの表記名しか取れない行は書き直さない', async () => {
    const rows = Array.from({ length: 10 }, (_, i) => entry({
      url: `https://www.youtube.com/@sample-${i}`,
      replyToComment: true,
      channelName: '取得済み',
    }))
    await withDirectory(rows)
    const { allCalls } = stubFetch(ogTitle('取得済み'))
    const set = vi.spyOn(chrome.storage.local, 'set')
    panel('retryChannelIds').click()
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(allCalls).toHaveLength(rows.length)
    expect(panel('directoryStatus').textContent).toContain('まだ未解決: 10 件')
    expect(set.mock.calls.length).toBe(0)
    expect(stub.local['ytRedirectPin.directory']).toEqual(rows)
  })

  it('まとめて取得中にコメント返しを ON にしても同じページから ID を控える', async () => {
    const { pageCalls } = stubFetch(canonical(ID) + ogImage(ICON_URL))
    const fetchPage = globalThis.fetch
    let resume!: () => void
    const pause = new Promise<void>((resolve) => { resume = resolve })
    globalThis.fetch = async (...args) => {
      await pause
      return fetchPage(...args)
    }
    await withDirectory([entry({ url: FAKE_CHANNEL.url })])
    panel('fetchAllIcons').click()
    rowByHandle(FAKE_CHANNEL.handle).click()
    dirDetail().querySelector<HTMLInputElement>('input[type="checkbox"]')!.click()
    await new Promise((resolve) => setTimeout(resolve, 0))
    resume()
    await new Promise((resolve) => setTimeout(resolve, 0))

    const [saved] = stub.local['ytRedirectPin.directory'] as Directory
    expect(saved.channelId).toBe(ID)
    expect(saved.iconDataUrl).toMatch(/^data:image/)
    expect(pageCalls).toEqual([FAKE_CHANNEL.url])
  })

  it('コメント返しが OFF でも個別に指定した ID 取得は保存できる', async () => {
    stubFetch(canonical(ID))
    await withDirectory([entry({ url: FAKE_CHANNEL.url })])
    rowByHandle(FAKE_CHANNEL.handle).click()
    const retry = [...dirDetail().querySelectorAll('button')].find(
      (button) => button.textContent === 'チャンネル ID を取得',
    )
    retry!.click()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(stub.local['ytRedirectPin.directory']).toMatchObject([{ channelId: ID, replyToComment: false }])
  })

  it('ON にするとアイコンも同時に控える (AC14)', async () => {
    const html = `<html><head>${canonical(ID)}${ogImage(ICON_URL)}</head></html>`
    const { pageCalls } = stubFetch(html)

    await withDirectory([entry({ url: FAKE_CHANNEL.url })])

    rowByHandle(FAKE_CHANNEL.handle).click()
    const flag = dirDetail().querySelector('input[type="checkbox"]') as HTMLInputElement
    flag.click()
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(pageCalls).toHaveLength(1)
    const saved = (stub.local['ytRedirectPin.directory'] as Directory).find(
      (e) => e.url === FAKE_CHANNEL.url,
    )!
    expect(saved.channelId).toBe(ID)
    expect(saved.iconDataUrl).toMatch(/^data:image\//)
  })

  it('片方(アイコン)が失敗しても、成功した側(チャンネル ID)は保存する (AC19 / F18)', async () => {
    // canonical はあるが og:image が無い HTML(アイコンだけ失敗する)
    const html = `<html><head>${canonical(ID)}</head></html>`
    const { pageCalls } = stubFetch(html)

    await withDirectory([entry({ url: FAKE_CHANNEL.url })])

    rowByHandle(FAKE_CHANNEL.handle).click()
    const flag = dirDetail().querySelector('input[type="checkbox"]') as HTMLInputElement
    flag.click()
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(pageCalls).toHaveLength(1)
    const saved = (stub.local['ytRedirectPin.directory'] as Directory).find(
      (e) => e.url === FAKE_CHANNEL.url,
    )!
    expect(saved.channelId).toBe(ID)
    expect(saved.iconDataUrl).toBe('')
  })

  it('控えたアイコンは次に開いても取りに行かない (AC17)', async () => {
    const { allCalls } = stubFetch('<html></html>')

    await withDirectory([
      entry({ url: FAKE_CHANNEL.url, iconDataUrl: 'data:image/jpeg;base64,AAA' }),
    ])

    expect(allCalls).toHaveLength(0)
    const row = rowByHandle(FAKE_CHANNEL.handle)
    expect(row.querySelector('img[src^="data:image/"]')).not.toBeNull()
  })

  it('/channel/UC… 形の行もまとめて取得の対象 (AC20)', async () => {
    const channelUrl = `https://www.youtube.com/channel/${ID}`
    const html = `<html><head>${ogImage(ICON_URL)}</head></html>`
    const { pageCalls } = stubFetch(html)

    await withDirectory([entry({ url: channelUrl, iconDataUrl: '' })])

    const button = document.querySelector('#fetchAllIcons') as HTMLButtonElement
    button.click()
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(pageCalls).toHaveLength(1)
  })
})
