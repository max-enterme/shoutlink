import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { startCommentDetector } from '../src/comment-detector'
import { startRedirectDetector } from '../src/detector'
import { postMessage } from '../src/poster'
import { stubChrome } from './fixtures/chrome'
import { FAKE_CHANNEL, makeChatMessage } from './fixtures/live-chat'

vi.mock('../src/scope', () => ({ decideScope: () => ({ allowed: true }) }))
vi.mock('../src/detector', async (original) => ({
  ...await original<typeof import('../src/detector')>(),
  startRedirectDetector: vi.fn(() => ({ scanExisting() {}, stop() {} })),
}))
vi.mock('../src/comment-detector', () => ({
  startCommentDetector: vi.fn(() => ({ stop() {} })),
}))
vi.mock('../src/poster', () => ({ postMessage: vi.fn() }))

const channelId = 'UCaaaaaaaaaaaaaaaaaaaaaa'
const directoryKey = 'ytRedirectPin.directory'
const configKey = 'ytRedirectPin.config'
const listener = vi.fn()

beforeEach(() => {
  vi.resetModules()
  vi.stubGlobal('__BUILD_TIME__', 'test')
  stubChrome({
    local: { [directoryKey]: [{ url: FAKE_CHANNEL.url, channelId, replyToComment: true }] },
    sync: { [configKey]: { commentReplyEnabled: true } },
  })
  Object.assign(chrome, { runtime: { onMessage: { addListener: listener } } })
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.clearAllMocks()
  vi.unstubAllGlobals()
  delete (globalThis as { chrome?: unknown }).chrome
})

async function start() {
  await import('../src/main')
  await new Promise((resolve) => setTimeout(resolve, 0))
}

function receiveComment() {
  vi.mocked(startCommentDetector).mock.calls[0]?.[0].onComment({
    channelId, ownerChannelId: 'UCoooooooooooooooooooooo', ownerMatchedBy: 'structure',
    authorType: '', timestampText: '17:00', detectedAt: Date.now(),
  }, makeChatMessage('こんばんは'))
}

it('履歴を読めないとき、投稿済みの人へのコメント返しと履歴の上書きを防ぐ', async () => {
  const history = 'ytRedirectPin.postLog'
  const local = chrome.storage.local
  await local.set({ [history]: [{ url: FAKE_CHANNEL.url, kind: 'comment', postedAt: Date.now() }] })
  const get = local.get.bind(local)
  vi.spyOn(local, 'get').mockImplementation(async (keys) => {
    if (keys === history) throw new Error('履歴の読み込み失敗')
    return get(keys)
  })
  vi.mocked(postMessage).mockResolvedValue({ status: 'posted', element: null })
  await start()
  receiveComment()
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(postMessage).not.toHaveBeenCalled()
  expect((await get(history))[history][0]).not.toHaveProperty('text')
})

it('辞書を読めないとき、自動登録で元の辞書を上書きしない', async () => {
  const local = chrome.storage.local
  const get = local.get.bind(local)
  vi.spyOn(local, 'get').mockImplementation(async (keys) => {
    if (keys === directoryKey || (Array.isArray(keys) && keys.includes(directoryKey))) throw new Error('辞書の読み込み失敗')
    return get(keys)
  })
  await start()
  vi.mocked(startRedirectDetector).mock.calls[0]?.[0].onEvent({
    sourceChannelUrl: 'https://www.youtube.com/@other', sourceChannelName: '別の人', detectedAt: 1,
  })
  expect((await get(directoryKey))[directoryKey]).toEqual([
    { url: FAKE_CHANNEL.url, channelId, replyToComment: true },
  ])
})

it('旧辞書の移行に失敗した後も、自動登録で次回の引き継ぎを妨げない (003 AC5)', async () => {
  const local = chrome.storage.local
  await local.set({ [directoryKey]: undefined })
  const legacy = { url: FAKE_CHANNEL.url, nickname: '引き継ぐ呼び名' }
  await chrome.storage.sync.set({ [directoryKey]: [legacy] })
  vi.spyOn(local, 'set').mockRejectedValueOnce(new Error('移行中だけ書き込み失敗'))
  await start()
  vi.mocked(startRedirectDetector).mock.calls[0]?.[0].onEvent({
    sourceChannelUrl: 'https://www.youtube.com/@other', sourceChannelName: '別の人', detectedAt: 1,
  })
  const { loadDirectory } = await import('../src/directory')
  expect(await loadDirectory()).toContainEqual(expect.objectContaining(legacy))
})

it.each(['全体の設定', '辞書の行'])('起動時の履歴読み込み中に%sで OFF にしたらコメント返しをしない', async (target) => {
  const local = chrome.storage.local
  const get = local.get.bind(local)
  vi.spyOn(local, 'get').mockImplementation(async (keys) => {
    if (keys === 'ytRedirectPin.postLog') {
      if (target === '全体の設定') {
        await chrome.storage.sync.set({ [configKey]: { commentReplyEnabled: false } })
      } else {
        await local.set({ [directoryKey]: [{ url: FAKE_CHANNEL.url, channelId, replyToComment: false }] })
      }
    }
    return get(keys)
  })
  vi.mocked(postMessage).mockResolvedValue({ status: 'posted', element: null })
  await start()
  expect(listener).toHaveBeenCalledOnce()
  receiveComment()
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(postMessage).not.toHaveBeenCalled()
})

it('診断が OFF の起動ログに埋め込みチャットの continuation を出さない', async () => {
  const info = vi.spyOn(console, 'info').mockImplementation(() => {})
  history.replaceState(null, '', '/live_chat?continuation=example-value')
  try {
    await start()
    const startup = info.mock.calls.find((args) => args.includes('起動した'))
    expect(startup).toBeDefined()
    expect(JSON.stringify(startup)).not.toContain('example-value')
  } finally {
    history.replaceState(null, '', '/')
  }
})
