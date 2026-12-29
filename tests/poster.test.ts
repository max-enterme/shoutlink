/**
 * poster は DOM 操作の実体であり、**実際の合否は実配信での通し確認 (T8) に依存する**
 * (plan.md テスト戦略)。ここで見るのは骨組みだけ:
 * 入力欄が無いときに諦めること、送信経路を通ること、投稿したメッセージ要素を返すこと。
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { postMessage } from '../src/poster'
import { makeChatMessage, mountChatShell } from './fixtures/live-chat'

const FAST = { confirmTimeoutMs: 300, confirmIntervalMs: 10 }

describe('postMessage', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
  })

  it('入力欄が見つからなければ諦める (AC6: 例外を投げない)', async () => {
    const result = await postMessage('やあ', FAST)
    expect(result).toEqual({ status: 'failed', reason: 'no-input' })
  })

  it('入力欄に文字を入れて送信ボタンを押し、投稿されたメッセージ要素を返す', async () => {
    const { items, input, sendButton } = mountChatShell()
    sendButton.addEventListener('click', () => {
      items.appendChild(makeChatMessage(input.textContent ?? '', 'me'))
    })

    const result = await postMessage('ありがとうございます https://www.youtube.com/@example-channel', FAST)

    expect(result.status).toBe('posted')
    expect(input.textContent).toBe('ありがとうございます https://www.youtube.com/@example-channel')
    expect(result.status === 'posted' && result.element).not.toBeNull()
  })

  it('投稿されたメッセージ要素を特定できなくても投稿は成立扱いにする (AC6)', async () => {
    mountChatShell() // 送信しても何も現れない
    const result = await postMessage('やあ', FAST)
    expect(result).toEqual({ status: 'posted', element: null })
  })

  it('送信ボタンが無ければ Enter で送る', async () => {
    const { items, input } = mountChatShell()
    document.querySelector('#send-button')!.remove()
    input.addEventListener('keydown', (ev) => {
      if ((ev as KeyboardEvent).key === 'Enter') {
        items.appendChild(makeChatMessage(input.textContent ?? '', 'me'))
      }
    })

    const result = await postMessage('やあ', FAST)
    expect(result.status === 'posted' && result.element).not.toBeNull()
  })
})

describe('入力内容を守る', () => {
  beforeEach(() => { document.body.innerHTML = '' })

  it.each(['下書き', '<img alt="絵文字">'])('書きかけの %s を残して送らない', async (draft) => {
    const { input, sendButton } = mountChatShell()
    input.innerHTML = draft
    let clicks = 0
    sendButton.onclick = () => { clicks++ }
    expect(await postMessage('返礼', FAST)).toEqual({ status: 'failed', reason: 'draft' })
    expect(input.innerHTML).toBe(draft)
    expect(clicks).toBe(0)
  })

  it('ボタンの反映待ちに追記した文章を送らない', async () => {
    const { input, sendButton } = mountChatShell()
    sendButton.disabled = true
    let clicks = 0
    sendButton.onclick = () => { clicks++ }
    const result = postMessage('返礼', FAST)
    input.textContent += '追記'
    sendButton.disabled = false
    expect(await result).toEqual({ status: 'failed', reason: 'draft' })
    expect(clicks).toBe(0)
    expect(input.textContent).toBe('返礼追記')
  })

  it('空の文面は入力も送信もしない', async () => {
    const { input } = mountChatShell()
    let events = 0
    input.oninput = () => { events++ }
    expect(await postMessage('　', FAST)).toEqual({ status: 'failed', reason: 'empty' })
    expect(events).toBe(0)
  })

  it('送信できない状態が続いたときは Enter で送らず失敗を返す', async () => {
    const { input, sendButton } = mountChatShell()
    sendButton.disabled = true
    let presses = 0
    input.onkeydown = () => { presses++ }
    expect(await postMessage('返礼', FAST)).toEqual({ status: 'failed', reason: 'disabled' })
    expect(presses).toBe(0)
    expect(input.textContent).toBe('')
  })
})

it('テスト送信で同じ文面が残っているときは新しい投稿が現れるまで待つ', async () => {
  document.body.innerHTML = ''
  const { items, sendButton } = mountChatShell()
  items.appendChild(makeChatMessage('テスト', 'me'))
  const next = makeChatMessage('テスト', 'me')
  sendButton.onclick = () => { setTimeout(() => items.appendChild(next), 10) }
  const result = await postMessage('テスト', { ...FAST, onlyNewMessages: true })
  expect(result.status === 'posted' && result.element).toBe(next)
})

describe('下書きの判定が返礼を止めすぎない', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
  })

  it('入れた絵文字をチャット側が画像に置き換えても、下書きと取り違えずに送る', async () => {
    const { items, input, sendButton } = mountChatShell()
    input.addEventListener('input', () => {
      input.innerHTML = input.innerHTML.replace('🎉', '<img alt="🎉">')
    })
    sendButton.addEventListener('click', () => {
      items.appendChild(makeChatMessage('ありがとう', 'me'))
      input.textContent = ''
    })
    expect((await postMessage('ありがとう🎉', FAST)).status).toBe('posted')
    expect(items.textContent).toContain('ありがとう')
  })

  it('送れずに残った自分の文は片付け、次の返礼を止めない', async () => {
    const { items, input, sendButton } = mountChatShell()
    expect(await postMessage('1 人目', FAST)).toEqual({ status: 'posted', element: null })
    expect(input.textContent).toBe('')
    sendButton.addEventListener('click', () => {
      items.appendChild(makeChatMessage(input.textContent ?? '', 'me'))
    })
    expect(await postMessage('2 人目', FAST)).toMatchObject({ status: 'posted', element: expect.anything() })
  })

  it('空白だけが残った入力欄は下書きとみなさない', async () => {
    const { input } = mountChatShell()
    input.innerHTML = '\n<br>'
    expect((await postMessage('やあ', FAST)).status).toBe('posted')
  })

  it('有効になるときに送信ボタンが作り直されても送る', async () => {
    const { items, input, sendButton } = mountChatShell()
    sendButton.disabled = true
    setTimeout(() => {
      const next = document.createElement('button')
      next.addEventListener('click', () => {
        items.appendChild(makeChatMessage(input.textContent ?? '', 'me'))
      })
      sendButton.replaceWith(next)
    }, 50)
    expect(await postMessage('やあ', FAST)).toMatchObject({ status: 'posted', element: expect.anything() })
  })
})
