import { afterEach, expect, it, vi } from 'vitest'
import '../scripts/t1-comment-probe.js'
import { makeChatMessage, mountChatShell } from './fixtures/live-chat'

const probeWindow = window as Window & {
  YTRP?: { watch(seconds: number): void; state: { watched: unknown[]; observer: MutationObserver | null } }
}

afterEach(() => {
  probeWindow.YTRP?.state.observer?.disconnect()
  delete probeWindow.YTRP
  vi.useRealTimers()
  document.body.innerHTML = ''
})

it('採取をやり直しても前回の終了時刻で新しい監視が止まらない', async () => {
  const { items } = mountChatShell()
  vi.useFakeTimers()
  const probe = probeWindow.YTRP!
  probe.watch(60)
  vi.advanceTimersByTime(30_000)
  probe.watch(60)
  vi.advanceTimersByTime(31_000)
  items.append(makeChatMessage('監視中'))
  await Promise.resolve()
  expect(probe.state.watched).toHaveLength(1)
  vi.advanceTimersByTime(29_000)
  expect(probe.state.observer).toBeNull()
})
