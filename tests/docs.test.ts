import { describe, expect, it } from 'vitest'

/**
 * 006 / AC17: `cooldownSec` / `dedupe` / 「クールダウン」の残存を機械で見る。
 *
 * `node:fs` を使わず、Vite の `import.meta.glob` (raw) でソースを読む
 * (Vitest はブラウザ相当の環境で動くため、テストのソース読み込みは Vite のビルド機構に
 * 寄せておくほうが自然。`@types/node` 自体は 005-docs-link-hygiene で導入済み)。
 */
const srcFiles = (import.meta as any).glob('../src/**/*.ts', { eager: true, query: '?raw', import: 'default' }) as Record<
  string,
  string
>
const publicFiles = (import.meta as any).glob('../public/**/*.{html,json}', {
  eager: true,
  query: '?raw',
  import: 'default',
}) as Record<string, string>
const docFiles = (import.meta as any).glob('../docs/**/*.{md,html}', { eager: true, query: '?raw', import: 'default' }) as Record<
  string,
  string
>
const readmeFiles = (import.meta as any).glob('../README.md', { eager: true, query: '?raw', import: 'default' }) as Record<
  string,
  string
>
const testFiles = (import.meta as any).glob('../tests/**/*.ts', { eager: true, query: '?raw', import: 'default' }) as Record<
  string,
  string
>
const scriptFiles = (import.meta as any).glob('../scripts/**/*.mjs', {
  eager: true,
  query: '?raw',
  import: 'default',
}) as Record<string, string>

function key(path: string): string {
  // `tests/**` はこのファイル自身と同じディレクトリなので、glob のキーが `./config.test.ts` の
  // ように相対で来る(他の glob は `../docs/...` のように 1 つ上から書いている)。
  if (path.startsWith('./')) return `tests/${path.slice(2)}`
  return path.replace(/^\.\.\//, '')
}

function findMatches(files: Record<string, string>, pattern: RegExp): { file: string; line: number; text: string }[] {
  const hits: { file: string; line: number; text: string }[] = []
  for (const [path, content] of Object.entries(files)) {
    content.split('\n').forEach((line, i) => {
      if (pattern.test(line)) {
        hits.push({ file: key(path), line: i + 1, text: line.trim() })
      }
    })
  }
  return hits
}

describe('docs / cooldownSec の残存', () => {
  it('src/ と public/ に cooldownSec の出現が無い', () => {
    const hits = findMatches({ ...srcFiles, ...publicFiles }, /cooldownSec/)
    expect(hits).toEqual([])
  })

  it('src/ と public/ に「クールダウン」の出現が無い', () => {
    const hits = findMatches({ ...srcFiles, ...publicFiles }, /クールダウン/)
    expect(hits).toEqual([])
  })

  it('src/ に dedupe の出現が無い', () => {
    const hits = findMatches(srcFiles, /dedupe/)
    expect(hits).toEqual([])
  })

  it('README.md と docs/* に「クールダウン」の出現が無い(docs/developers/t1-findings.md は除外)', () => {
    const files = Object.fromEntries(
      Object.entries({ ...readmeFiles, ...docFiles }).filter(([path]) => key(path) !== 'docs/developers/t1-findings.md'),
    )
    const hits = findMatches(files, /クールダウン/)
    expect(hits).toEqual([])
  })

  // tests/ と scripts/ にも残骸が残ることがある(例: 版下生成スクリプトの見本データ、
  // 撤去済みの設定を前提にしたテストの説明文)。
  // ⚠️ tests/config.test.ts (AC5: 保存済みの cooldownSec を読み捨てることを確かめる) と
  //    tests/post-log.test.ts (cooldownSec が dedupe と無関係であることを確かめる) は
  //    cooldownSec への正当な言及なので除外する。tests/docs.test.ts 自身も検査パターンの
  //    文字列を持つので除外する。
  const COOLDOWN_SEC_ALLOWED = new Set(['tests/config.test.ts', 'tests/post-log.test.ts', 'tests/docs.test.ts'])

  it('tests/ と scripts/ に cooldownSec の残骸が無い(正当な言及を除く)', () => {
    const files = Object.fromEntries(
      Object.entries({ ...testFiles, ...scriptFiles }).filter(([path]) => !COOLDOWN_SEC_ALLOWED.has(key(path))),
    )
    const hits = findMatches(files, /cooldownSec/)
    expect(hits).toEqual([])
  })

  it('tests/ と scripts/ に「クールダウン」の出現が無い(tests/docs.test.ts 自身は除外)', () => {
    const files = Object.fromEntries(
      Object.entries({ ...testFiles, ...scriptFiles }).filter(([path]) => key(path) !== 'tests/docs.test.ts'),
    )
    const hits = findMatches(files, /クールダウン/)
    expect(hits).toEqual([])
  })
})

describe('007: 辞書の左右分割 / 20 件上限の取りこぼし', () => {
  it('左右のペインに独立スクロールの指定がある (AC6b)', () => {
    // ⚠️ これは**CSS の規則が存在することだけ**を見る検査で、実際にスクロールが分かれて
    //    見えるかは人手(spec.md 降りる箇所)。規則を誤って消したときに気付ける
    const html = publicFiles['../public/options.html']
    expect(html).toMatch(/#dirList,\s*#dirDetail\s*\{[^}]*overflow-y:\s*auto/)
  })

  it('設定画面に撤廃した 20 件の上限が残っていない (AC25)', () => {
    const hits = findMatches(
      Object.fromEntries(Object.entries(publicFiles).filter(([path]) => key(path) === 'public/options.html')),
      /20\s*件/,
    )
    expect(hits).toEqual([])
  })

  it('通信の記述にアイコンが書かれている (AC24)', () => {
    let visited = 0
    for (const [path, content] of Object.entries({ ...readmeFiles, ...docFiles })) {
      if (!['README.md', 'docs/privacy-policy.md'].includes(key(path))) continue
      visited += 1
      expect(content, `${key(path)} に yt3.googleusercontent.com が無い`).toContain('yt3.googleusercontent.com')
      expect(content, `${key(path)} に「アイコンと表記名を取得」が無い`).toContain(
        'アイコンと表記名を取得',
      )
    }
    expect(visited).toBe(2)
  })

  it('README.md と docs/* に「通信するのは 1 か所だけ」の断定が残っていない (F20 / F25)', () => {
    const hits = findMatches({ ...readmeFiles, ...docFiles }, /通信(するの)?は\s*1\s*か所だけ/)
    expect(hits).toEqual([])
  })

  it('左の行は左寄せになっている', () => {
    // ⚠ jsdom はレイアウトを計算しないので、見た目そのものは検査できない。
    //    `.dir-row` に `justify-content: space-between` が無いことだけを見る
    //    (両端に離れる指定が復活していないかの機械チェック)
    const html = publicFiles['../public/options.html']
    const match = html.match(/\.dir-row\s*\{[^}]*\}/)
    expect(match, '.dir-row の規則が見つからない').not.toBeNull()
    expect(match?.[0]).not.toMatch(/justify-content:\s*space-between/)
  })

  it('fieldset を使っていない', () => {
    // B9: 素の <fieldset>/<legend> をやめ、<section class="group"> + 小見出しにした
    const html = publicFiles['../public/options.html']
    expect(html).not.toMatch(/<fieldset/)
  })

  it('左ペインの入力欄は縦に積む', () => {
    // ⚠ jsdom はレイアウトを計算しないので、実際に縦に積んで見えるかは検査できない。
    //    `.dir-toolbar` と `.dir-new` の両方に `flex-direction: column` の指定があることだけを見る
    //    (見た目の確認は人手 / T12)
    const html = publicFiles['../public/options.html']
    const toolbar = html.match(/\.dir-toolbar\s*\{[^}]*\}/)
    const dirNew = html.match(/\.dir-new\s*\{[^}]*\}/)
    expect(toolbar, '.dir-toolbar の規則が見つからない').not.toBeNull()
    expect(dirNew, '.dir-new の規則が見つからない').not.toBeNull()
    expect(toolbar?.[0]).toMatch(/flex-direction:\s*column/)
    expect(dirNew?.[0]).toMatch(/flex-direction:\s*column/)
  })

  it('基本設定のスイッチは全体スイッチの文言になっている', () => {
    const html = publicFiles['../public/options.html']
    expect(html).not.toContain('リダイレクトを自動検知して投稿する')
    expect(html).not.toContain('コメントに反応して投稿する')
    // ⚠ 否定形だけだとラベルを消しても緑になる。新ラベルが実在することも見る
    expect(html).toContain('リダイレクト返礼を使う')
    expect(html).toContain('コメント返しを使う')
  })
})

describe('008: history exclusions', () => {
  it('history exclusions: 全 docs glob が移動後の 3 ディレクトリを含む', () => {
    const paths = Object.keys(docFiles).map(key)
    expect(paths).toContain('docs/users/install.md')
    expect(paths).toContain('docs/developers/setup-and-verify.md')
    expect(paths).toContain('docs/testers/for-testers.md')
    expect(paths).toContain('docs/developers/t1-findings.md')
  })

  it('history exclusions: 移動後の履歴だけを除き、一般文書の禁止語を検出する', () => {
    const generalPath = '../docs/users/install.md'
    const historyPath = '../docs/developers/t1-findings.md'
    expect(docFiles[generalPath]).toBeDefined()
    expect(docFiles[historyPath]).toContain('クールダウン')
    const files = Object.fromEntries(
      Object.entries({ ...docFiles, [generalPath]: `${docFiles[generalPath]}\nクールダウン` })
        .filter(([path]) => key(path) !== 'docs/developers/t1-findings.md'),
    )
    const hits = findMatches(files, /クールダウン/)
    expect(hits).toHaveLength(1)
    expect(hits[0].file).toBe('docs/users/install.md')
    expect(hits[0].text).toBe('クールダウン')
  })
})

describe('配布 ZIP の説明書 (INSTALL.txt)', () => {
  const script = scriptFiles['../scripts/package.mjs']
  const install = script.slice(script.indexOf('const INSTALL = `'), script.indexOf('const files = '))
  const updateSection = install.slice(install.indexOf('■ 新しい版に入れ替えるとき'))
  const optionsHtml = publicFiles['../public/options.html']
  const optionsTs = Object.entries(srcFiles).find(([path]) => key(path) === 'src/options/options.ts')?.[1] ?? ''

  it('更新は、拡張を消さずに同じフォルダへ上書きする手順になっている', () => {
    expect(updateSection).toContain('削除しないでください')
    expect(updateSection).toContain('上書き')
    expect(updateSection).toContain('↻')
    // 番号付きの手順の中に「削除する」が残っていない(消すと辞書と履歴も消える)
    expect(updateSection).not.toMatch(/^\d\..*削除する/m)
    expect(install).not.toContain('先に古い方を削除')
  })

  it('案内しているスイッチ・タブ・ボタンの名前が、今の設定画面に実在する', () => {
    const labels = ['リダイレクト返礼を使う', 'コメント返しを使う', '基本設定', '辞書', '保存']
    for (const label of labels) {
      expect(install, `INSTALL.txt に「${label}」が無い`).toContain(`「${label}」`)
      expect(optionsHtml, `設定画面に「${label}」が無い`).toContain(label)
    }
    expect(install).toContain('「コメントに反応する」')
    expect(optionsTs).toContain('コメントに反応する')
    for (const old of ['リダイレクトを自動検知して投稿する', 'コメントに反応して投稿する', '▸']) {
      expect(install, `古い画面の「${old}」が残っている`).not.toContain(old)
    }
  })

  it('書き出しのコマンドは、待った後に copy を直接呼ばない(Console では undefined になる)', () => {
    const files = { ...docFiles, '../scripts/package.mjs': install }
    let found = 0
    for (const [path, content] of Object.entries(files)) {
      if (!content.includes('chrome.storage.sync.get(null)')) continue
      found += 1
      expect(content, key(path)).toContain('const toClipboard = copy')
      expect(content, key(path)).not.toMatch(/=>\s*copy\(/)
    }
    expect(found).toBeGreaterThanOrEqual(3)
  })
})
