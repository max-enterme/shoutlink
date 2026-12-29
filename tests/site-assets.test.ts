/// <reference types="node" />
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'

it('説明ページの版下はビルドで指定した出力先の設定画面から同じ場所に作る', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'site-assets-'))
  try {
    const scripts = path.resolve(fileURLToPath(import.meta.url), '../../scripts')
    mkdirSync(path.join(root, 'scripts'))
    for (const file of ['make-site-assets.mjs', 'paths.mjs']) {
      copyFileSync(path.join(scripts, file), path.join(root, 'scripts', file))
    }
    const dist = path.join(root, 'output')
    mkdirSync(dist)
    writeFileSync(path.join(dist, 'options.html'), '<title>最新版</title><script src="options.js"></script>')
    execFileSync(process.execPath, [path.join(root, 'scripts', 'make-site-assets.mjs')], {
      env: { ...process.env, SHOUTLINK_DIST_DIR: dist },
    })
    expect(readFileSync(path.join(dist, '_site-options.html'), 'utf8')).toContain('<title>最新版</title>')
    expect(existsSync(path.join(dist, '_site-ogp.html'))).toBe(true)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
