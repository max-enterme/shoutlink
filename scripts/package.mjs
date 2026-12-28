// GitHub Releases に添付する ZIP を作る。
//
//   release/shoutlink-<version>.zip
//     shoutlink-<version>/
//       INSTALL.txt      … 展開した人がまず読むもの
//       manifest.json    … 「パッケージ化されていない拡張機能を読み込む」で選ぶのはこのフォルダ
//       content.js / options.html / options.js / icons/
//
// **中身をフォルダ 1 枚で包んである。**展開先に散らばると、どこを読み込めばよいか分からなくなるため。
//
// 前提: 先に `npm run build` で dist/ が作られていること。
import { access, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { makeZip } from './zip.mjs'
import { distDir, repoRoot as root } from './paths.mjs'

// ⚠ dist/ は本体に固定されている (paths.mjs)。ZIP の出力先 release/ はこのチェックアウトの下。
const dist = distDir

try {
  await access(path.join(dist, 'manifest.json'))
} catch {
  console.error('dist/ が無い。先に `npm run build` を実行すること')
  process.exit(1)
}

const manifest = JSON.parse(await readFile(path.join(dist, 'manifest.json'), 'utf8'))
const { version } = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'))

if (manifest.version !== version) {
  console.error(`版が食い違っている: package.json=${version} manifest=${manifest.version}`)
  process.exit(1)
}

// README を経由せず ZIP だけ手渡しされることがある。**この文書が唯一の告知になりうる**ので、
// 警告を手順より先に置く。
const INSTALL = `返礼リンク (shoutlink) ${version}

■ 使う前に必ず読んでください

この拡張は、あなたのアカウントの名義で YouTube のライブチャットへ自動投稿します。
これは YouTube の規約上グレーな行為を含みます。処分の前例は見つかっていませんが、
「安全である証拠」ではなく「証拠が無い」という状態です。
何かあったとき失うのは、作者ではなくあなたのチャンネルです。

リスクを自分で判断・管理できる人が、自己責任で使うことを想定しています。
判断がつかない場合は、使わないでください。作者は結果について責任を負いません (MIT / 無保証)。

また、実配信で動作を確認できているのは日本語 UI・1 環境だけです。
2026-08-23 の実配信で、自由文 ({msg}) 入りの文面とコメント返し (下記) は
検知 → 投稿 (→ 固定) まで通りました。まだ確かめられていないのは次の 2 点です。

・固定モード ifEmpty の判定が、実際の固定バナーを拾うか
・受信から投稿までの所要時間 (10 秒以内を目標)

  詳細: https://max-enterme.github.io/shoutlink/

■ 前提

・Chrome (確認しているのは Chrome だけです)
・拡張が読み込まれて動くのは、YouTube Studio のライブ管制室のチャットだけです
  (studio.youtube.com/live_chat)。www.youtube.com のライブチャットには読み込まれません
・Studio の表示言語が日本語であること (検知は通知の文言に依存しています)

■ 求められる許可について

読み込むと、許可の表示に studio.youtube.com と www.youtube.com の 2 つが出ます。
役割が違います。

・studio.youtube.com … 拡張が読み込まれて動くのはここだけです (検知・投稿・固定)
・www.youtube.com    … 設定画面が、辞書に登録したチャンネルのページを 1 回だけ
                       読みに行くためのものです (コメント返しの照合に使うチャンネル ID を
                       控えるため)。このページに拡張が読み込まれることはありません。
                       ライブチャットの画面では通信しません。

⚠️ 「www.youtube.com のライブチャットでも動くようになった」という意味ではありません。
   この拡張は過去に、www.youtube.com でも拡張が動いてしまい、他人の配信のチャットへ
   投稿する不具合を起こしています (2026-08-06)。今回増えたのはページを取得してよいという
   許可だけで、拡張が読み込まれる範囲は studio.youtube.com/live_chat のままです。

■ ふつうはウェブストアから入れてください

この ZIP は、デベロッパーモードで読み込む未署名の配布物です。
同じ拡張が Chrome ウェブストアの「限定公開」に出ています。そちらは署名されていて、
起動のたびの警告が出ず、新しい版が自動で届きます。

  https://chromewebstore.google.com/detail/kpjfmcppkncdmehdpgcochaanbmodaim

限定公開なのでストアの検索・一覧には出ません。この URL からだけ入ります。
以下は、それでも ZIP から入れる場合の手順です。

⚠️ ストア版とこの ZIP を同時に入れることはできません。
   0.3.0 以降のビルドはストア版と同じ拡張 ID です。どちらかを削除してください。
   削除すると、その拡張に保存されていた設定・呼び名の辞書・投稿履歴も一緒に消えます。
   引き継ぎたい場合は、消す前に必ず「書き出しと書き戻し」(下) をしてください。

■ 入れかた

1. このフォルダを、消さない場所に置く
   (Chrome はこのフォルダを読み続けます。消すと拡張も消えます)
2. Chrome で chrome://extensions を開く
3. 右上の「デベロッパー モード」を ON にする
4. 左上の「パッケージ化されていない拡張機能を読み込む」を押す
5. このフォルダ (manifest.json が入っているフォルダ) を選ぶ
6.「返礼リンク」のカードが出れば完了

■ 設定

chrome://extensions のカード →「詳細」→「拡張機能のオプション」

設定画面は「基本設定」「辞書」「履歴」「開発」の 4 つのタブに分かれています。

自動の返礼は、入れただけでは動きません (既定は OFF です)。使うには、
「基本設定」タブの「リダイレクト返礼を使う」を ON にして、下の「保存」を押します。

「リダイレクト返礼を使う」を OFF にすると、リダイレクト返礼の自動投稿は止まります。
ただし手動の「↩ 返礼」は、OFF でも実行できます (人が押した時点で意思表示とみなすため)。
下の「コメント返し」は別のスイッチで、こちらを OFF にしても止まりません (既定は OFF です)。
書き込みを完全に止めたいときは、拡張そのものを無効にするか外してください。

送信元ごとの自由文 ({msg}) を使う場合は、「基本設定」タブの投稿文テンプレートに {msg} を
入れて「保存」を押したうえで、「辞書」タブの左の一覧から相手を選び、右に出る
自由文の欄に書きます。テンプレートに {msg} が無いときは設定画面が警告します。

⚠️ 送信元の検知は推測を含みます。取り違えると、その人に宛てて書いた一文が
   そのまま別の相手への投稿に載ります。取り違えて別の人に読まれても困らない
   内容だけを書いてください。

■ コメント返し (既定 OFF)

リダイレクトの受信とは別の引き金です。辞書で「コメントに反応する」を付けた人が
ライブチャットにコメントすると、その人のチャンネル URL を投稿します。

動かすには 2 つとも自分で入れる必要があります。何もしなければ、これまでと同じ挙動です。

  1.「基本設定」タブの「コメント返しを使う」を ON にして「保存」を押す (既定 OFF)
  2.「辞書」タブの左の一覧から相手を選び、右に出る「コメントに反応する」を ON にする
     (既定 OFF。リダイレクトを受けて自動で載った相手にも付いていません。
     辞書の変更はその場で保存されるので、「保存」は要りません)

・固定はしません (固定枠は 1 件しかなく、リダイレクト返礼の固定が流れるため)。
・同じ配信・同じ人には 1 回まで / 投稿の間隔は最低 5 秒。
  この 2 つは設定では変えられません。件数の上限はありません。
・自分 (配信者) 自身のコメントには反応しません。辞書に載っていない人にも反応しません。
・ON にした時点で既にあるコメントには反応しません (その後に現れたコメントだけ)。
・「コメントに反応する」を ON にすると、その人のチャンネルページを 1 回だけ見に行って
  照合用の ID を控えます (上の「求められる許可について」)。取得できなかった行には ⚠ が付き、
  その人のコメントには反応しません。リダイレクト返礼は今までどおり動きます。

⚠️ ON にすると投稿の頻度が上がります。コメントはリダイレクトより桁違いに多いためです。
⚠️ コメント返しは 2026-08-23 の実配信で通しました。登録した人のコメントで投稿されること、
   固定されないこと、同じ配信で 2 回目が出ないこと、自分の投稿を引き金に再投稿しないことは
   確かめています。チャットを開き直したときに過去のコメントへ一斉投稿しないことも確かめています。
   試すときは必ず限定公開のテスト配信で。

■ 注意

・Chrome が起動のたびに「デベロッパー モードの拡張機能を無効にする」と聞いてきます。
  未署名の拡張なので正常です。「キャンセル」で閉じてください。
・自動更新はされません。直しても、自分で入れ替えるまで新しい版は届きません。
  自動更新が要るならウェブストア版へ (上記)。

■ 新しい版に入れ替えるとき

⚠️ 今の「返礼リンク」を削除しないでください。
   削除すると、設定・呼び名の辞書・投稿履歴も一緒に消えます。
   同じフォルダに上書きして読み込み直せば、どれも残ります。

1. 開いているライブチャットを閉じる
2. 新しい ZIP を展開する
3. 展開したフォルダの中身を全部、今使っているフォルダ (manifest.json があるところ) へ
   コピーして上書きする。フォルダごと中に入れるのではなく、中身を同じ場所に重ねます
   今のフォルダの場所は、chrome://extensions の「返礼リンク」→「詳細」に出ています
4. chrome://extensions の「返礼リンク」のカードで ↻ (再読み込み) を押す
5. カードに出る版が ${version} になったことを確かめて、ライブチャットを開き直す

・心配なら、始める前に「書き出しと書き戻し」(下) で控えを取ってください。

次の 2 つは上書きでは引き継げません。先に書き出してから入れ替え、最後に書き戻します。

・0.2.0 以前から上げるとき。拡張 ID が変わり、別の拡張として扱われるためです。
  古い方を残すと 2 つとも動いて、同じ相手に 2 回投稿します。
  書き出し → 古い方を chrome://extensions で削除する → この ZIP を入れる → 書き戻し、の順です
・ウェブストア版へ移るとき。ZIP 版を削除した時点で保存も消えるためです。
  書き出し → ZIP 版を chrome://extensions で削除する → ストア版を入れる → 書き戻し、の順です

■ 書き出しと書き戻し

設定画面に書き出しのボタンはありません。設定画面を開いて F12 を押し、
「Console」に下のコードを貼って Enter を押します。
貼り付けを止める注意が出たときは、注意に書かれている言葉を入力してから貼り直します。

書き出し (クリップボードに入るので、メモ帳などに貼ってファイルに保存する):

  {
    const toClipboard = copy
    Promise.all([chrome.storage.local.get(null), chrome.storage.sync.get(null)])
      .then(([local, sync]) => toClipboard(JSON.stringify({ local, sync })))
  }

  保存したファイルが {"local": で始まっていることを確かめてから、次へ進んでください。

書き戻し (入れ替えたあとの設定画面で。「ここに貼る」を保存した中身に置き換える):

  {
    const saved = ここに貼る
    Promise.all([chrome.storage.local.set(saved.local), chrome.storage.sync.set(saved.sync)])
      .then(() => location.reload())
  }

・設定・呼び名の辞書・投稿履歴・返信済みの相手の記録が、まとめて入っています。
  一部だけを書き戻さないでください。履歴と記録が無いと、同じ配信で既に返礼した相手へ
  もう一度投稿することがあります。
・保存したファイルには相手のチャンネルや自由文が入っています。人に渡さないでください。
`

const files = (await readdir(dist, { recursive: true, withFileTypes: true }))
  .filter((e) => e.isFile() && !e.name.startsWith('_') && !e.name.endsWith('.map'))
  .map((e) => path.relative(dist, path.join(e.parentPath ?? e.path, e.name)))

// ZIP ライタもディレクトリ走査も自前なので、**取りこぼしても妥当な ZIP ができてしまう**。
// 「開けるが読み込めない拡張」を配らないよう、要るものが揃っているかをここで見る。
const REQUIRED = [
  'manifest.json',
  'content.js',
  'options.html',
  'options.js',
  ...Object.values(manifest.icons),
]
const found = new Set(files.map((f) => f.split(path.sep).join('/')))
const missing = REQUIRED.filter((f) => !found.has(f))
if (missing.length > 0) {
  console.error(`dist/ に足りないものがある: ${missing.join(', ')}`)
  process.exit(1)
}

const top = `shoutlink-${version}`
const entries = [{ name: `${top}/INSTALL.txt`, data: Buffer.from(INSTALL, 'utf8') }]
for (const file of files.sort()) {
  entries.push({
    name: `${top}/${file.split(path.sep).join('/')}`,
    data: await readFile(path.join(dist, file)),
  })
}

const releaseDir = path.join(root, 'release')
const zipPath = path.join(releaseDir, `${top}.zip`)
await mkdir(releaseDir, { recursive: true })
await rm(zipPath, { force: true })
await writeFile(zipPath, makeZip(entries))

console.log(`packaged -> ${zipPath}`)
for (const entry of entries) console.log(`  ${entry.name}`)
