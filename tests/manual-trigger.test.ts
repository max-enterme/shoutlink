import { beforeEach, describe, expect, it, vi } from 'vitest'
import { buildManualEvent, mountManualTrigger, parseManualInput } from '../src/manual-trigger'
import type { RedirectEvent } from '../src/types'
import { FAKE_CHANNEL } from './fixtures/live-chat'

describe('parseManualInput', () => {
  it('完全な URL を受ける', () => {
    expect(parseManualInput(FAKE_CHANNEL.url)).toEqual({
      sourceChannelUrl: FAKE_CHANNEL.url,
      sourceChannelName: FAKE_CHANNEL.handle,
    })
  })

  it('@ハンドルだけでも受ける', () => {
    expect(parseManualInput(' @example-channel ')?.sourceChannelUrl).toBe(FAKE_CHANNEL.url)
  })

  it.each([
    ['@れいのチャンネル', '@れいのチャンネル'],
    ['https://www.youtube.com/@れいのチャンネル', '@れいのチャンネル'],
    [`https://www.youtube.com/@${encodeURIComponent('れいのゲーム実況チャンネル')}/live`, '@れいのゲーム実況チャンネル'],
    ['https://www.youtube.com/@%E3%82%8C%E3%81%84?si=abc', '@れい'],
    ['https://www.youtube.com/@100%', '@100%'],
  ])('日本語や記号のハンドルは、URL ではなくハンドルだけを名前にする: %s', (raw, handle) => {
    expect(parseManualInput(raw)).toEqual({
      sourceChannelUrl: `https://www.youtube.com/${handle}`,
      sourceChannelName: handle,
    })
  })

  it('旧形式の URL とチャンネル ID の名前は今までどおり', () => {
    expect(parseManualInput('https://www.youtube.com/c/Example')?.sourceChannelName).toBe('Example')
    expect(
      parseManualInput(`https://www.youtube.com/channel/${FAKE_CHANNEL.channelId}`)?.sourceChannelName,
    ).toBe(FAKE_CHANNEL.channelId)
  })

  it('チャンネル URL でなければ null', () => {
    expect(parseManualInput('こんにちは')).toBeNull()
    expect(parseManualInput('https://www.youtube.com/watch?v=abc')).toBeNull()
  })
})

describe('buildManualEvent', () => {
  it('自動検知と同じ RedirectEvent を作る(origin だけが違う)', () => {
    expect(buildManualEvent(FAKE_CHANNEL.url, FAKE_CHANNEL.name, 123)).toEqual({
      sourceChannelName: FAKE_CHANNEL.name,
      sourceChannelUrl: FAKE_CHANNEL.url,
      detectedAt: 123,
      origin: 'manual',
    })
  })

  it('表示名が空なら URL から補う', () => {
    expect(buildManualEvent(FAKE_CHANNEL.url, '  ', 0)?.sourceChannelName).toBe(FAKE_CHANNEL.handle)
  })

  it('解釈できない入力は null', () => {
    expect(buildManualEvent('???', '', 0)).toBeNull()
  })
})

describe('mountManualTrigger', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
  })

  function ui() {
    const host = document.getElementById('shoutlink-manual-trigger')!
    const shadow = host.shadowRoot!
    return {
      host,
      run: shadow.querySelector<HTMLButtonElement>('.run')!,
      url: shadow.querySelector<HTMLInputElement>('#ytrp-url')!,
      name: shadow.querySelector<HTMLInputElement>('#ytrp-name')!,
      status: shadow.querySelector<HTMLElement>('.status')!,
    }
  }

  it('実行すると自動検知と同じパイプラインへ RedirectEvent を流す', () => {
    const events: RedirectEvent[] = []
    mountManualTrigger({ onTrigger: (e) => void events.push(e), now: () => 7 })

    const { url, name, run } = ui()
    url.value = FAKE_CHANNEL.url
    name.value = FAKE_CHANNEL.name
    run.click()

    expect(events).toEqual([
      {
        sourceChannelName: FAKE_CHANNEL.name,
        sourceChannelUrl: FAKE_CHANNEL.url,
        detectedAt: 7,
        origin: 'manual',
      },
    ])
  })

  it('表示名の変換を確定する Enter では投稿せず、確定後の Enter では投稿する', () => {
    const onTrigger = vi.fn()
    mountManualTrigger({ onTrigger })
    const { url, name } = ui()
    url.value = FAKE_CHANNEL.url
    name.value = '配信者'
    name.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true }))
    expect(onTrigger).not.toHaveBeenCalled()
    name.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))
    expect(onTrigger).toHaveBeenCalledOnce()
  })

  it('解釈できない入力では発火せず、UI にだけ出す', () => {
    const onTrigger = vi.fn()
    mountManualTrigger({ onTrigger })

    const { url, run, status } = ui()
    url.value = 'not a channel'
    run.click()

    expect(onTrigger).not.toHaveBeenCalled()
    expect(status.textContent).toContain('解釈できない')
  })

  it('destroy で DOM から消える', () => {
    const handle = mountManualTrigger({ onTrigger: () => {} })
    handle.destroy()
    expect(document.getElementById('shoutlink-manual-trigger')).toBeNull()
  })
})
