import { afterEach, describe, expect, it } from 'vitest'
import { findCommentReplyBlocker, findRedirectReplyBlocker } from '../src/post-log'
import type { PostRecord } from '../src/post-log'
import {
  REPLY_LEDGER_MAX_AGE_MS,
  REPLY_LEDGER_MAX_ENTRIES,
  clearReplyHistory,
  createReplyLedger,
} from '../src/reply-ledger'
import type { ReplyRecord } from '../src/reply-ledger'
import { stubChrome } from './fixtures/chrome'

const NOW = 1_800_000_000_000
const now = (): number => NOW
const PREFIX = 'ytRedirectPin.replied '
const POST_LOG_KEY = 'ytRedirectPin.postLog'

const url = (name: string | number): string => `https://www.youtube.com/@viewer-${name}`
function rec(name: string | number, over: Partial<ReplyRecord> = {}): ReplyRecord {
  return { url: url(name), streamId: 'stream-1', kind: 'comment', postedAt: NOW - 1000, ...over }
}
function post(name: string | number, over: Partial<PostRecord> = {}): PostRecord {
  return { ...rec(name), handle: `@viewer-${name}`, text: '文面', ...over }
}
const ledgerKeys = (store: Record<string, unknown>): string[] =>
  Object.keys(store).filter((key) => key.startsWith(PREFIX))

afterEach(() => {
  delete (globalThis as { chrome?: unknown }).chrome
})

describe('返信済みの記録 — 残す・読み戻す', () => {
  it('チャットを開き直しても、201 人目より前の相手を覚えている', async () => {
    stubChrome()
    const first = createReplyLedger({ now })
    await first.load([])
    for (let i = 0; i < 450; i += 1) await first.remember(rec(i))

    const reopened = createReplyLedger({ now })
    await reopened.load([])
    expect(reopened.records()).toHaveLength(450)
    expect(
      findCommentReplyBlocker(reopened.records(), { streamId: 'stream-1', url: url(0), now: NOW }),
    ).toBeDefined()
  })

  it('配信・種別・相手(URL の大文字小文字は無視)がそのまま戻る。文面は残さない', async () => {
    const stub = stubChrome()
    const ledger = createReplyLedger({ now })
    await ledger.load([])
    const redirect = rec('あ', { kind: 'redirect', streamId: '' })
    await ledger.remember(redirect)
    await ledger.remember(rec('B', { streamId: 'x y' }))
    expect(JSON.stringify(stub.local)).not.toContain('文面')

    const reopened = createReplyLedger({ now })
    await reopened.load([])
    expect(reopened.records()).toEqual(
      expect.arrayContaining([redirect, rec('b', { streamId: 'x y' })]),
    )
  })

  it('別の配信の記録では止めない', async () => {
    stubChrome()
    const ledger = createReplyLedger({ now })
    await ledger.load([])
    await ledger.remember(rec(1))
    const params = { url: url(1), now: NOW }
    expect(findCommentReplyBlocker(ledger.records(), { ...params, streamId: 'stream-1' })).toBeDefined()
    expect(findCommentReplyBlocker(ledger.records(), { ...params, streamId: 'stream-2' })).toBeUndefined()
    // コメント返し済みでも、リダイレクト返礼は出す(今までどおり)
    expect(findRedirectReplyBlocker(ledger.records(), { ...params, streamId: 'stream-1' })).toBeUndefined()
  })

  it('壊れた値・知らない種別は読み飛ばす', async () => {
    stubChrome({
      local: {
        [`${PREFIX}stream-1 comment ${url(1)}`]: 'こわれた',
        [`${PREFIX}stream-1 other ${url(2)}`]: NOW,
        [`${PREFIX}`]: NOW,
        [`${PREFIX}%zz comment ${url(3)}`]: NOW,
        [`${PREFIX}stream-1 comment ${url(4)}`]: NOW,
      },
    })
    const ledger = createReplyLedger({ now })
    await ledger.load([])
    expect(ledger.records().map((r) => r.url)).toEqual([url(4)])
  })
})

describe('返信済みの記録 — アップデート前の履歴から引き継ぐ', () => {
  it('履歴だけがある利用者は、その相手を記録へ写す(履歴から押し出された後も覚えている)', async () => {
    const stub = stubChrome()
    const history = Array.from({ length: 200 }, (_, i) => post(i))
    await createReplyLedger({ now }).load(history)
    expect(ledgerKeys(stub.local)).toHaveLength(200)

    const reopened = createReplyLedger({ now })
    await reopened.load([])
    expect(reopened.records()).toHaveLength(200)
  })

  it('期限を過ぎた履歴は写さない', async () => {
    const stub = stubChrome()
    await createReplyLedger({ now }).load([post(1, { postedAt: NOW - REPLY_LEDGER_MAX_AGE_MS })])
    expect(ledgerKeys(stub.local)).toEqual([])
  })
})

describe('返信済みの記録 — 残す期間と件数の上限', () => {
  it('期限を過ぎた記録は、開いたときに保存先からも消える', async () => {
    const stub = stubChrome({
      local: {
        [`${PREFIX}old comment ${url(1)}`]: NOW - REPLY_LEDGER_MAX_AGE_MS,
        [`${PREFIX}new comment ${url(1)}`]: NOW - REPLY_LEDGER_MAX_AGE_MS + 1,
        'ytRedirectPin.directory': ['そのまま'],
      },
    })
    const ledger = createReplyLedger({ now })
    await ledger.load([])
    expect(ledger.records().map((r) => r.streamId)).toEqual(['new'])
    expect(ledgerKeys(stub.local)).toEqual([`${PREFIX}new comment ${url(1)}`])
    expect(stub.local['ytRedirectPin.directory']).toEqual(['そのまま'])
  })

  it('上限を超えたら種別ごとに古い順に捨てる(コメントがリダイレクトの記録を押し出さない)', async () => {
    const local: Record<string, unknown> = { [`${PREFIX}s redirect ${url('r')}`]: 1 + NOW - 1e8 }
    for (let i = 0; i < REPLY_LEDGER_MAX_ENTRIES; i += 1) {
      local[`${PREFIX}s comment ${url(i)}`] = NOW - 1e6 + i
    }
    const stub = stubChrome({ local })
    const ledger = createReplyLedger({ now })
    await ledger.load([])
    expect(ledger.records()).toHaveLength(REPLY_LEDGER_MAX_ENTRIES + 1)

    await ledger.remember(rec('new', { streamId: 's' }))
    expect(ledger.records()).toHaveLength(REPLY_LEDGER_MAX_ENTRIES + 1)
    expect(stub.local).not.toHaveProperty([`${PREFIX}s comment ${url(0)}`])
    expect(stub.local).toHaveProperty([`${PREFIX}s comment ${url(1)}`])
    expect(stub.local).toHaveProperty([`${PREFIX}s redirect ${url('r')}`])
  })

  it('両方の種別が上限まで埋まっても、保存できる量(古い Chrome の 5MB)に収まる', () => {
    // 日本語 30 文字のハンドル(実際にありうる最長)で見積もる
    const key = `${PREFIX}abcdefghijk redirect https://www.youtube.com/@${'あ'.repeat(30)}`
    const bytes = new TextEncoder().encode(key + String(NOW)).length
    expect(bytes * REPLY_LEDGER_MAX_ENTRIES * 2).toBeLessThan(5 * 1024 * 1024)
  })
})

describe('返信済みの記録 — 履歴を消したとき', () => {
  it('保存先からも、開いているチャットの記憶からも消える', async () => {
    const stub = stubChrome({ local: { 'ytRedirectPin.directory': ['そのまま'] } })
    const ledger = createReplyLedger({ now })
    await ledger.load([post(1)])
    await ledger.remember(rec(2))
    stub.local[POST_LOG_KEY] = [post(1)]

    await clearReplyHistory()

    expect(ledgerKeys(stub.local)).toEqual([])
    expect(stub.local[POST_LOG_KEY]).toEqual([])
    expect(stub.local['ytRedirectPin.directory']).toEqual(['そのまま'])
    expect(ledger.records()).toEqual([])
  })

  it('保存できていなかった分も、次の保存で復活しない', async () => {
    const stub = stubChrome()
    const ledger = createReplyLedger({ now, onError: () => {} })
    await ledger.load([])
    const set = chrome.storage.local.set
    chrome.storage.local.set = async () => {
      throw new Error('QUOTA_BYTES quota exceeded')
    }
    await ledger.remember(rec(1))
    chrome.storage.local.set = set

    await clearReplyHistory()
    ledger.forgetAll()
    await ledger.remember(rec(2))
    expect(ledgerKeys(stub.local)).toEqual([`${PREFIX}stream-1 comment ${url(2)}`])
  })
})

describe('返信済みの記録 — 保存や読み込みに失敗したとき', () => {
  it('保存に失敗しても開いている間は覚えていて、次の返信のときに一緒に保存し直す', async () => {
    const stub = stubChrome()
    const errors: string[] = []
    const ledger = createReplyLedger({ now, onError: (message) => errors.push(message) })
    await ledger.load([])
    const set = chrome.storage.local.set
    chrome.storage.local.set = async () => {
      throw new Error('QUOTA_BYTES quota exceeded')
    }
    await expect(ledger.remember(rec(1))).resolves.toBeUndefined()
    expect(errors).toHaveLength(1)
    expect(ledger.records()).toHaveLength(1)
    expect(ledgerKeys(stub.local)).toEqual([])

    chrome.storage.local.set = set
    await ledger.remember(rec(2))
    expect(ledgerKeys(stub.local)).toHaveLength(2)
  })

  it('読み込みに失敗しても、履歴にある相手は覚えている', async () => {
    stubChrome()
    chrome.storage.local.get = (async () => {
      throw new Error('読めない')
    }) as never
    const ledger = createReplyLedger({ now, onError: () => {} })
    await ledger.load([post(1)])
    expect(ledger.records().map((r) => r.url)).toEqual([url(1)])
  })

  it('chrome が無い環境でも落ちない', async () => {
    const ledger = createReplyLedger({ now })
    await ledger.load([post(1)])
    await ledger.remember(rec(2))
    await ledger.refresh('stream-1', url(1))
    expect(ledger.records()).toHaveLength(2)
  })
})

describe('返信済みの記録 — 2 つのタブ', () => {
  it('同時に別の相手へ返信しても、どちらの記録も残る', async () => {
    stubChrome()
    const a = createReplyLedger({ now })
    const b = createReplyLedger({ now })
    await Promise.all([a.load([]), b.load([])])
    await Promise.all([a.remember(rec('a')), b.remember(rec('b'))])

    expect(a.records()).toHaveLength(2)
    expect(b.records()).toHaveLength(2)
    const reopened = createReplyLedger({ now })
    await reopened.load([])
    expect(reopened.records()).toHaveLength(2)
  })

  it('変更の通知が届く前でも、refresh で相手のタブの返信が分かる', async () => {
    const stub = stubChrome()
    const ledger = createReplyLedger({ now })
    await ledger.load([])
    // 通知を起こさずに、保存先だけを書き換える
    stub.local[`${PREFIX}stream-1 comment ${url(1)}`] = NOW
    stub.local[`${PREFIX} redirect ${url(1)}`] = NOW
    expect(ledger.records()).toEqual([])
    await ledger.refresh('stream-1', url(1))
    expect(ledger.records()).toHaveLength(2)
  })

  it('同じ相手への処理は、鍵を取ったタブから 1 つずつ走る', async () => {
    const order: string[] = []
    const held = new Map<string, Promise<unknown>>()
    const locks = {
      request: (name: string, task: () => Promise<unknown>) => {
        const next = (held.get(name) ?? Promise.resolve()).then(task)
        held.set(name, next.catch(() => {}))
        return next
      },
    } as unknown as LockManager
    const a = createReplyLedger({ now, locks })
    const b = createReplyLedger({ now, locks })
    const task = (name: string) => async () => {
      order.push(`${name} 開始`)
      await new Promise((resolve) => setTimeout(resolve, 5))
      order.push(`${name} 終了`)
    }
    await Promise.all([a.exclusive(url('X'), task('a')), b.exclusive(url('x'), task('b'))])
    expect(order).toEqual(['a 開始', 'a 終了', 'b 開始', 'b 終了'])
  })

  it('鍵の仕組みが使えないときは、そのまま 1 回だけ走る。処理の失敗では走り直さない', async () => {
    let runs = 0
    const broken = { request: async () => Promise.reject(new Error('使えない')) } as unknown as LockManager
    await createReplyLedger({ now, locks: broken }).exclusive(url(1), async () => void (runs += 1))
    expect(runs).toBe(1)

    const working = { request: (_: string, task: () => Promise<unknown>) => task() } as unknown as LockManager
    const failing = createReplyLedger({ now, locks: working }).exclusive(url(1), async () => {
      runs += 1
      throw new Error('投稿でこけた')
    })
    await expect(failing).rejects.toThrow('投稿でこけた')
    expect(runs).toBe(2)
  })
})
