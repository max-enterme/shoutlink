/**
 * 「誰に・どの配信で・どの種別で返信したか」だけの記録(再投稿の抑止の正本)。
 *
 * ⚠️ **投稿履歴(`post-log.ts`)だけで抑止していたときの不具合:** 履歴は表示用で 200 件までなので、
 *    1 配信で 201 人を超えると最初の人の記録が押し出され、同じ人にもう一度返信していた。
 *
 * → 表示用の履歴とは別に、**文面を持たない小さな記録**を残す。
 *
 * 作りの要点:
 * - **1 返信 = `chrome.storage.local` の 1 キー。** 1 つの配列にまとめると、2 つのタブが
 *   同時に書いたとき後から書いた方が相手の分を消してしまう。
 * - 残すのは 7 日・種別ごとに 10,000 件まで(下の定数)。古いものから捨てる。
 * - 保存に失敗しても返信は止めない。開いている間はメモリで覚えていて、次の返信のときに保存し直す。
 * - 履歴だけがある利用者(この記録ができる前の版から更新した人)は、起動時に履歴から写す。
 *
 * この拡張に Service Worker は無い。チャットの画面が開き直されるたびに `load` で読み戻す。
 */
import { getLocalStorageArea, getLocalStorageAreaName } from './config'
import { POST_LOG_MAX_AGE_MS, clearPostLog, postLogKey } from './post-log'
import type { PostKind, PostLog, ReplyRecord } from './post-log'

export type { ReplyRecord } from './post-log'

const KEY_PREFIX = 'ytRedirectPin.replied '
const KINDS: readonly PostKind[] = ['redirect', 'comment']

/** 投稿履歴と同じ 7 日。YouTube の配信は長くても半日ほどなので、同じ配信の間は必ず残る */
export const REPLY_LEDGER_MAX_AGE_MS = POST_LOG_MAX_AGE_MS
/**
 * 種別ごとの件数の上限。
 *
 * コメント返しは 5 秒に 1 回までなので、12 時間休みなく返しても 8,640 件で収まる。
 * 1 件は長くても 200 バイトほどで、両方の種別が埋まっても約 4MB
 * (`chrome.storage.local` の上限は 10MB、Chrome 113 以前は 5MB)。
 */
export const REPLY_LEDGER_MAX_ENTRIES = 10_000

/** 保存先のキー。配信 ID は区切りの空白と混ざらないようにエンコードする */
function storageKey(record: Pick<ReplyRecord, 'streamId' | 'kind' | 'url'>): string {
  return `${KEY_PREFIX}${encodeURIComponent(record.streamId)} ${record.kind} ${postLogKey(record.url)}`
}

/** 壊れたキー・値は `null`(拡張ごと死なせない) */
function parseStored(key: string, value: unknown): ReplyRecord | null {
  if (!key.startsWith(KEY_PREFIX) || typeof value !== 'number' || !Number.isFinite(value)) return null
  const match = key.slice(KEY_PREFIX.length).match(/^(\S*) (redirect|comment) (\S+)$/)
  if (!match) return null
  try {
    return {
      streamId: decodeURIComponent(match[1]),
      kind: match[2] as PostKind,
      url: match[3],
      postedAt: value,
    }
  } catch {
    return null
  }
}

export type ReplyLedger = {
  /** 保存先から読み、履歴にしか無い相手を写す。**最初に 1 回呼ぶ。**例外は投げない */
  load(postLog: PostLog): Promise<void>
  records(): readonly ReplyRecord[]
  /** 返信できたら呼ぶ。メモリには同期的に載る。保存に失敗しても例外は投げない */
  remember(record: ReplyRecord): Promise<void>
  /** この相手の分だけ保存先を見直す(別のタブの返信を、変更の通知を待たずに知る) */
  refresh(streamId: string, url: string): Promise<void>
  /** 同じ相手への「確かめる → 投稿 → 記録」を、複数のタブで同時に走らせない */
  exclusive<T>(url: string, task: () => Promise<T>): Promise<T>
  /** 「履歴を消す」が押されたとき。まだ保存できていない分も忘れる */
  forgetAll(): void
}

export type ReplyLedgerDeps = {
  now?: () => number
  /** テスト用。既定は `navigator.locks` */
  locks?: LockManager
  onError?: (message: string, error: unknown) => void
}

export function createReplyLedger(deps: ReplyLedgerDeps = {}): ReplyLedger {
  const now = deps.now ?? (() => Date.now())
  const onError = deps.onError ?? (() => {})
  const locks = deps.locks ?? (typeof navigator === 'undefined' ? undefined : navigator.locks)

  const memory = new Map<string, ReplyRecord>()
  /** まだ保存できていないキー */
  const pending = new Set<string>()

  const add = (record: ReplyRecord): string => {
    const key = storageKey(record)
    const { url, streamId, kind, postedAt } = record
    memory.set(key, { url, streamId, kind, postedAt })
    return key
  }

  /** 期限切れと、種別ごとの上限を超えた古い記録をメモリから外し、そのキーを返す */
  const prune = (): string[] => {
    const dropped: string[] = []
    for (const kind of KINDS) {
      const alive: [key: string, postedAt: number][] = []
      for (const [key, record] of memory) {
        if (record.kind !== kind) continue
        if (now() - record.postedAt >= REPLY_LEDGER_MAX_AGE_MS) dropped.push(key)
        else alive.push([key, record.postedAt])
      }
      if (alive.length <= REPLY_LEDGER_MAX_ENTRIES) continue
      alive.sort((a, b) => b[1] - a[1])
      for (const [key] of alive.slice(REPLY_LEDGER_MAX_ENTRIES)) dropped.push(key)
    }
    for (const key of dropped) {
      memory.delete(key)
      pending.delete(key)
    }
    return dropped
  }

  /** 捨てる分を消してから、まだ保存できていない分をまとめて書く */
  const flush = async (): Promise<void> => {
    const dropped = prune()
    const area = getLocalStorageArea()
    if (!area) return
    try {
      // 先に消す。容量がいっぱいのとき、空きができてから書けるように
      if (dropped.length > 0) await area.remove(dropped)
      const writing = new Map<string, number>()
      for (const key of pending) {
        const record = memory.get(key)
        if (record) writing.set(key, record.postedAt)
      }
      if (writing.size === 0) return
      await area.set(Object.fromEntries(writing))
      for (const [key, postedAt] of writing) {
        if (memory.get(key)?.postedAt === postedAt) pending.delete(key)
      }
    } catch (error) {
      onError(
        '返信済みの記録を保存できなかった。この画面を開いている間は覚えているが、' +
          '保存できないまま開き直すと同じ人にもう一度返信することがある:',
        error,
      )
    }
  }

  const subscribe = (): void => {
    if (typeof chrome === 'undefined' || !chrome.storage?.onChanged) return
    const areaName = getLocalStorageAreaName()
    chrome.storage.onChanged.addListener((changes, changedArea) => {
      if (areaName && changedArea !== areaName) return
      for (const [key, change] of Object.entries(changes)) {
        if (!key.startsWith(KEY_PREFIX)) continue
        const record = parseStored(key, change.newValue)
        if (record) memory.set(key, record)
        else if (!pending.has(key)) memory.delete(key)
      }
    })
  }

  return {
    async load(postLog) {
      subscribe()
      try {
        const stored = (await getLocalStorageArea()?.get(null)) ?? {}
        for (const [key, value] of Object.entries(stored)) {
          const record = parseStored(key, value)
          if (record) memory.set(key, record)
        }
      } catch (error) {
        onError('返信済みの記録を読み込めなかった。投稿履歴にある相手だけを返信済みとして扱う:', error)
      }
      for (const record of postLog) {
        if (!memory.has(storageKey(record))) pending.add(add(record))
      }
      await flush()
    },

    records: () => [...memory.values()],

    async remember(record) {
      pending.add(add(record))
      await flush()
    },

    async refresh(streamId, url) {
      // 配信 ID が取れない画面(空文字)で返信した分も、同じ相手なら抑止に数える
      const keys = [...new Set([streamId, ''])].flatMap((stream) =>
        KINDS.map((kind) => storageKey({ streamId: stream, kind, url })),
      )
      try {
        const stored = (await getLocalStorageArea()?.get(keys)) ?? {}
        for (const key of keys) {
          const record = parseStored(key, stored[key])
          if (record) memory.set(key, record)
        }
      } catch (error) {
        onError('返信済みの記録を見直せなかった。手元の記録で判断する:', error)
      }
    },

    async exclusive(url, task) {
      if (!locks) return task()
      let started = false
      const run = () => {
        started = true
        return task()
      }
      try {
        return await locks.request(`shoutlink:reply:${postLogKey(url)}`, run)
      } catch (error) {
        // 処理そのものの失敗は呼び出し側へ返す。**鍵が取れなかっただけなら、鍵なしで 1 回走らせる**
        if (started) throw error
        return task()
      }
    },

    forgetAll() {
      memory.clear()
      pending.clear()
    },
  }
}

/** 「履歴を消す」。**表示用の履歴と返信済みの記録を一緒に消す**(同じ配信でもう一度返信できるようになる) */
export async function clearReplyHistory(): Promise<void> {
  const area = getLocalStorageArea()
  if (area) {
    const keys = Object.keys(await area.get(null)).filter((key) => key.startsWith(KEY_PREFIX))
    if (keys.length > 0) await area.remove(keys)
  }
  await clearPostLog()
}
