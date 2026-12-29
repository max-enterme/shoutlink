import { afterEach, expect, it, vi } from 'vitest'
import * as comments from '../src/comment-detector'
import * as poster from '../src/poster'
import { TEST_SEND_TYPE } from '../src/test-send'
import { stubChrome } from './fixtures/chrome'
import { FAKE_CHANNEL, makeChatMessage } from './fixtures/live-chat'

vi.mock('../src/scope', () => ({ decideScope: () => ({ allowed: true }) }))
vi.mock('../src/detector', async (original) => ({
  ...(await original<typeof import('../src/detector')>()),
  startRedirectDetector: () => ({ scanExisting() {} }),
}))

afterEach(() => {
  document.body.innerHTML = ''
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  delete (globalThis as { chrome?: unknown }).chrome
})

it('コメント返しの投稿中はテスト送信を見送り、終了後は送れる (006 AC13)', async () => {
  const { url, channelId } = FAKE_CHANNEL
  const { local } = stubChrome({
    local: { 'ytRedirectPin.directory': [{ url, channelId, replyToComment: true }] },
    sync: { 'ytRedirectPin.config': { commentReplyEnabled: true } },
  })
  const addListener = vi.fn()
  Object.assign(chrome, { runtime: { onMessage: { addListener } } })
  vi.stubGlobal('__BUILD_TIME__', 'test')
  const detector = vi.spyOn(comments, 'startCommentDetector').mockReturnValue({ startedAt: 0, stop() {} })
  let finish!: () => void
  const pending = new Promise<void>((resolve) => { finish = resolve })
  const post = vi.spyOn(poster, 'postMessage').mockResolvedValue({ status: 'posted', element: makeChatMessage('返礼') })
    .mockImplementationOnce(async () => {
      await pending
      return { status: 'posted', element: null }
    })

  await import('../src/main')
  await vi.waitFor(() => expect(addListener).toHaveBeenCalledOnce())
  const send = () => new Promise((resolve) => {
    addListener.mock.calls[0][0]({ type: TEST_SEND_TYPE, kind: 'redirect', url }, {}, resolve)
  })
  detector.mock.calls[0][0].onComment({
    channelId, ownerChannelId: 'UCoooooooooooooooooooooo', authorType: '',
    ownerMatchedBy: 'structure', timestampText: '12:34', detectedAt: Date.now(),
  }, makeChatMessage('こんにちは'))
  await vi.waitFor(() => expect(post).toHaveBeenCalledOnce())
  expect(await send()).toEqual({ status: 'failed', reason: 'busy' })
  expect(post).toHaveBeenCalledOnce()
  finish()
  await vi.waitFor(() => expect(local['ytRedirectPin.postLog']).toHaveLength(1))
  expect(await send()).toMatchObject({ status: 'posted' })
  post.mockResolvedValueOnce({ status: 'posted', element: null })
  expect(await send()).toEqual({ status: 'failed', reason: 'unconfirmed' })
  expect(post).toHaveBeenLastCalledWith(expect.any(String), { onlyNewMessages: true })
  expect(post).toHaveBeenCalledTimes(3)
})
