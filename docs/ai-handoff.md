# AIアプリの切り替え

D1版では依頼文に「正本はKairos D1、Notionのコピーは更新しない」と接続先APIを付ける。受け渡し先のAIがD1へ接続するには、別途Kairosの認証が必要。秘密を依頼文には含めない。Mac Chromeからのコピーと、ローカルの検証フォームへの貼り付けで、日本語・改行・D1ページURL・API案内を確認済み。

タスクのシートにあるプルダウンと、一覧の上・右クリックメニュー・依存図にあるラジオで **Grok Bot** と **Claude** の 2 択。既定は Grok Bot。選択は端末の `localStorage` キー `kairos_ai_app` に保存する（以前の `chatgpt` / `antigravity` は選択肢に無いので Grok Bot に戻る）。アプリの利用上限を自動検出したり、依頼を自動送信する機能ではない。

## 2026-12-13 Grok Bot を既定に

- **Grok Bot**: `https://cursor.com/grok-bot/link/v1/prompt?id=<GROK_BOT_ID>&text=<依頼文>` を開く。`GROK_BOT_ID` は `src/app.html` の定数（メインの Grok Bot「ジェノス」）。依頼文はタスク名、説明（メモ）、Kairos のページ URL と id。制御文字は空白にし、Unicode の書式文字（Cf）・異体字セレクタ・U+FFF0–FFF8 は除き、連続空白を詰める。本文は 1000 字、URL 全体は 2000 字以内に切る。空になったときは `Kairosの依頼` を入れる。Grok Bot は Kairos MCP 接続済みなので、まとめてボタンは一覧を貼らず `kairos_list_tasks` を読むよう短く渡す。押したタスクはこれまでどおり AI処理開始 を立ててから開く。チャット URL を AIセッションとして再開する口は無い（毎回プロンプトリンク）。
- **Claude**: これまでと同じ。Android の intent、Mac の `claude://`、コードの仕事は Claude Code のクラウド（`claude.ai/code/new`）、前回セッションの続きも維持する。Claude 向けの依頼文は変えていない。
- ChatGPT / Antigravity は画面の選択肢から外した。受け渡し画面のコードは残してあり、直接 `aiProvider` をその値にしたときの回帰テストは維持している。

## 渡し方

2026-12-13 以降、画面で選べるのは Grok Bot と Claude だけ。ChatGPT / Antigravity の箇条書きは、選択肢から外す前の記録。

- **Claude**: 既存の1タップ起動を維持する。AndroidのintentとMacのClaudeアプリ起動も維持する。
- **ChatGPT**: 依頼文を表示し「依頼文をコピー」→「ChatGPTを開く」→チャットに貼って送る。Codex専用画面には送らない。通常のHTTPSリンクを使うため、端末の設定によってはブラウザで開く。MacのChatGPTアプリにもコピーした文面を貼れる。
- **Antigravity**: 文面をコピーし、MacのAntigravityアプリに貼って送る。「案内を開く」は公式サイトへのリンクで、アプリを直接起動するものではない。

タスクの実行・更新・先行チェーンに加え、各タブ末尾の相談、役割、見直し、PJ・依存関係の相談も同じ選択を使う。タスク名・Notion URL・依頼内容は引き継ぎ、ChatGPT/Antigravity向け文面にはClaude専用の `read_conversation` を要求しない。受け渡し中の依頼文を端末ストレージには保存しない。

ChatGPT/Antigravityでは、コピー・リンクを開く操作だけでNotionの「AI処理開始」を立てない。受け取ったAIが実行を始める時に記録するよう依頼する。前のAIの作業を重複実行せず、Notionや規約への接続を確認できなければ質問する指示も渡す。受け渡し先のNotion接続・権限は別途必要。

## セッション

既存チャットのURLはアプリごとに判定する。選択したAIと保存済みセッションが一致する場合だけ再開先として使い、ClaudeのチャットをChatGPTに再利用しない。ChatGPTのURLをClaude用のintentに変換しない。HTTPSかつ既知のAIホスト以外の保存済みセッションは起動しない。

受け渡し画面は閉じるボタン・Escape・端末の戻るで閉じられ、背面のタスクシートを保つ。コピーに失敗した時は成功表示にせず、依頼文を選択して手動コピーを案内する。

## 検証

```sh
npm run check
npm run check:ui
npm run test:ai
```

`tests/ai-handoff.test.mjs` で、既定が Grok Bot であること、Grok Bot URL（bot-id・禁止文字の除去・1000字・URL 2000字）、Claude を選んだときの従来の起動、各AI向けの文面、先行順、セッションの分離、コピー失敗、選択の保存を確認する。ブラウザ・実機での起動先は端末設定によって異なるため、Androidのアプリ切替とMacの貼付操作を実機で確認する。

## Macでの確認

1. Kairosで「任せるAI」をChatGPTに変更し、タスクのAIボタンを押す。
2. 表示されたタスク名・Notion URL・依頼内容を確認し、「依頼文をコピー」を押す。
3. MacのChatGPTアプリで新しいチャットを開き、貼り付ける。送信前に文面とNotionへの接続を確認する。
4. 受け渡し画面を閉じ、元のタスクシートへ戻れることを確認する。コピーやリンクを開いただけでは「AI処理開始」が変わらないことも確認する。
5. Claudeに戻して既存の起動を確認する。Antigravityでも依頼文をコピーしてMacアプリに貼れることを確認する。
6. ウィンドウ幅400pxでAI選択と受け渡し画面を操作し、横にはみ出さずボタンを押せることを確認する。

これらは実機確認の手順で、実施済みの記録ではない。Notionへ書き込む依頼の送信は内容を確認してから行う。

D1移行検査と統合した状態では `npm test` で両方の回帰テストを実行する。Worker APIやNotionの列は追加しない。Service Workerはv68。

## 2026-10-17 Mac検証記録

PR #6（e9af223）をローカルへ取得し、架空のタスクを返す読み取り専用localhostで検証。本番Notionには接続していない。

- Mac ChromeでChatGPTを選択 → タスクの受け渡し → コピー → 通常のChatGPT Web入力欄へCommand+V。日本語、改行、Notion URLを保持。送信せず、検証文面を消去した。
- Chromeの端末表示400×832、ズーム100%でAI選択と受け渡しの表示を確認。コピーと開くボタンが画面内に収まる。
- アプリ内ブラウザでEscape後に背面のタスクシートが残ること、Antigravityの文面・案内URL・戻るで閉じる動作を確認。
- スワイプ先にClaudeが固定表示される箇所と、案内文に式がそのまま出る箇所を修正。保存済みの別AIセッションを開く際の処理中更新も抑止。Service Workerはv69。
- AntigravityはMac上でアプリを見つけられず、アプリ内の貼り付けは未検証。ChatGPTのMacアプリとClaudeの実起動、実Notion接続・更新も未検証。

本番反映は未実施。GitHub上では #5 は未マージ、#6 は #5 のブランチがベースで、その変更を包含する。#5のマージがmainのデプロイを起動するため、マージ前に検証結果と反映順を確認する。

## 2026-10-29 入口の切り分けと打刻（kairos-v86）

🤖 の入口は 3 つ。**cloud**（Claude Code のクラウド、`claude.ai/code/new`）・**mac**（Mac を接続して開く `claude.ai/new`）・**cowork**（それ以外の `claude.ai/new`）。規則は `src/launches.js` の `ENTRY_RULES` 1 か所に置き、夜間の棚卸しと 🤖 の打刻が同じものを読む。

1. Mac の印: 実行環境に Mac・紙・郵送、または名前・説明・本文に `.env`・launchd・SRS・印刷・スキャン・box.com → mac（埋めるのは `Mac`）
2. リポジトリの仕事: エリア=自動化・システム かつ 種類=作業/調査 で、名前・説明・本文に saito-tools・saito-workers・kairos・tasks-pwa・tools/ → cloud（埋めるのは `クラウド`、接続先は PR #33 と同じ）
3. それ以外 → cowork（実行環境は空のまま）

本人が手で付けた実行環境は常に勝つ。自動判定は空のときだけ埋める（書く直前に読み直して空でなければ飛ばす）。

| API | 役割 |
|---|---|
| `GET /api/entry/rules` | 規則そのもの（JSON） |
| `POST /api/entry/fill?dry=1` | 実行環境が空の未完了（委任中を除く）を規則で埋める。`dry=1` は書かずに候補だけ。応答の `summary` が「クラウドに振った n 本・Mac に振った n 本・Cowork のまま n 本」で、`cloud[]`／`mac[]` に名前・URL・当たった理由。毎晩 02:30 の tasks-undated-review（saito-tools）が呼んで翌朝の報告に載せる |
| `POST /api/tasks/:id/ai?…&provider=&dev=` | 🤖 の印に加えて D1 の `launch_log`（ts・day・task_id・entry・repo・mode・resume・device・rule）に 1 行。entry は実際に飛んだ先（実行環境にクラウドがあるときだけ cloud）、rule は規則の判定。打刻に失敗しても 🤖 の印は返す |
| `GET /api/entry/log?days=7` | 打刻の生の行 |
| `GET /api/entry/weekly?weeks=4` | 週（月曜 16:00 JST の枠リセット区切り）ごとに入口別の本数・クラウドの割合と、使用率ログ（タスク「Claude週間枠 使用率ログ」本文の表の 日時・週間% 列。`USAGE_LOG_TASK_ID` で差し替え可）の最終値、枠の 1 日ごとの本数と週間% |

比較の起点はクレジットが切れた 11/6 以降の最初の週。`credit: true` の週（11/5 16:59 までに始まった週）はクラウドの消費が週間枠に乗らないので比較に使わない。

あわせて、「クラウドで」の 🤖 処理中 節に実行環境にクラウドを含まないタスクが混ざっていたのを直した（処理中の合流はどのタブにも足すが、クラウドで だけはクラウドのものに限る）。

## 2026-11-17 入口を 2 択に（コード → CC クラウド、それ以外 → Cowork。kairos-v146、規則 v2）

上の 3 入口は 2 つにした。**cloud**（コードの仕事、`claude.ai/code/new`）と **cowork**（それ以外、`claude.ai/new`。Mac・Gmail・freee にはここからつなぐ）。直近 14 日の打刻（194 タスク）で、🤖 の飛び先が「実行環境にクラウドがあるか」だけで決まるため、Mac 付きのコード改修が Cowork へ、クラウド付きの家計の判断が CC へ流れていたのを見て改めた。経緯は Kairos のタスク「🤖 の入口を『コードは CC クラウド、それ以外は Cowork』の2択に改め…」（56de9177）の本文。

規則（`ENTRY_RULES` v2、上から順に当たったもの）:

1. 種類が 判断・手続き・購入・連絡・支払い → cowork
2. **名前**に `.env`・secret・採点・印刷・スキャン・box.com・freee・Gmail・カレンダーに・認証切れ → cowork（説明・本文はコードの仕事でもこれらの語が出るので名前だけ見る）
3. 実行環境にクラウドがあり、エリアが 自動化・システム・Inbox・空 → cloud（生活系のタスクに付いたクラウドは数えない）
4. 名前・説明・本文にコードの語（saito-tools・saito-workers・tasks-pwa・tools/・PR・GitHub・push・commit・`.py`・`.js`・スクリプト・ソースコード・実装（「コード」単体は QR コード・充電コードに当たるので使わない）・リポジトリ ほか）→ cloud。弱い語（Kairos・API・MCP・D1・Worker・PWA・launchd ほか）はエリアが 自動化・システム か種類が 作業・調査 のときだけ
5. それ以外 → cowork

- 英字の語は前後が英数字でないときだけ当てる（PR が Prophet に当たらない）。説明の機械の行の括弧（「完了 (2026-11-01, PWA)」）と URL は判定から外す
- Mac・紙・郵送の実行環境は判定に使わない（Mac は入口ではなく Cowork の道具）
- `/api/tasks` などの一覧の各タスクに `entry`（cloud/cowork）を載せ、画面の 🤖 はこれで飛び先を決める（`isCloudTask`）。「クラウドで」タブも実行環境ではなく `entry` で絞る
- 夜間の `POST /api/entry/fill` は `クラウド` だけを埋める（`Mac` は埋めない。`mac[]` は互換のため空で返す）。`summary` は「クラウドに振った n 本・Cowork のまま n 本」
- 打刻の `entry` も規則どおり（cloud/cowork）。再開は前回の URL の種類（claude.ai/code なら cloud、それ以外は cowork）
- 規則の調整は 1 週間の打刻で答え合わせして直す（Kairos のサブタスク ②）

## 2026-11-05 「更新」も新しいチャットで（kairos-v103）

前回の Claude セッション（AIセッション）があるタスクは、「進めてもらう」「タスク内容を更新してもらう」とも前回のチャットの続きで開く（2026-10-08 の方針）。新しいチャットで始める口は「進める」しか無かったので、「更新」にも足した。

- シートの 🤖 欄: 「✨ 新しいチャットでタスク内容を更新してもらう（文面付き）」。AIセッション があるときだけ出る。
- 右クリック／長押しメニュー: 「✎ 更新してもらう」のすぐ下に「✨ 新しいチャットで更新してもらう」。同じく AIセッション があるときだけ。
- どちらも resume にしないので、Worker が AIセッション を空にし AI処理種別=更新 を立てる。新しいチャットには更新の依頼文を URL で渡す（クラウドのタスクは Claude Code のクラウド）。前回のチャット向けの短い文面のコピーはしない。
- `goClaude(t, href, mode, fresh)` に `fresh` を足した。Worker API は変えていない。

## 2026-11-11 追加の指示を添えて渡す（kairos-v129）

タスクのシートの「🤖 … に任せる」のすぐ下に、追加の指示を書く欄（複数行、800 字まで、任意）を足した。書いてから「進めてもらう」「タスク内容を更新してもらう」「新しいチャットで…」、シート下部のバーの「進めてもらう」を押すと、依頼文の末尾に `【追加の指示】…` として足される。空なら依頼文は従来と同じ。

- Claude（新しいチャット・Claude Code のクラウド）は URL の文面に入る。前回のセッションの続きで開くときは、クリップボードに入れる短い文面に入る。ChatGPT／Antigravity は受け渡し画面の依頼文に入る。
- 打つたびにシートの 🤖 リンクを作り直す（アンカーの既定動作で飛ぶため）。先行チェーン込みの「進めてもらう」は順番を保つ。
- 効くのは開いているシートのタスクだけ。シートを閉じる・別のタスクを開くと消え、端末には保存しない（依頼文を保存しない方針と同じ）。一覧の 🤖・スワイプ・長押しメニューからの起動には付かない。
- Worker API と D1 の列は変えていない。`taskPrompt` と `aiPrompt` が `withExtra(t, 文面)` を通るだけ。

## 2026-11-14 開始までの前置きを減らす（kairos-v131）

🤖 を押してから受けた Claude がタスクの中身を読むまでに、前置きの往復が 3 回あった（URL を取る → AIセッション に書く → 規約とタスクを読む）。実測 1 件で、押下から最初の Kairos 書き込みまで 38 秒。画面側は押下の 0.5 秒後に打刻が済んでいて遅くなかった。

- **`kairos_begin`（MCP）**: `id` と `session` を渡すと AIセッション を書き、プロパティ・本文・親・サブアイテム・先行タスクの名前と状態を 1 回で返す。規約は返さない。
- **依頼文**: Claude のチャット向けは「最初の 1 手で `read_conversation("current")` と道具の読み込みを同時に → 次に `kairos_begin`」。`kairos_rules` は読み直さないと明記し、【保存先: Kairos D1】の `/api/storage/agent` の案内を外した（規約はコネクタ接続時の instructions で届いている）。ChatGPT／Antigravity と Claude Code のクラウド向けは従来のまま。
- **`kairos_rules` の説明**: 「操作の前に一度読む」をやめ、通常は呼ばなくてよいと書いた。
- **開始の打刻**: `PATCH /api/data/pages/:id` で AIセッション に URL が書かれたら、そのタスクの直近 2 時間以内の新規起動（resume でない）の `launch_log` 行に `session_at` を 1 回だけ書く。`kairos_begin`・`kairos_update`・クラウドからの直接 PATCH が同じ道を通る。打刻に失敗しても更新は返す。
- **集計**: `GET /api/entry/log` の行に `session_at`、`GET /api/entry/weekly` の各週に `startSec`（`all` と端末別の `n`・`median`・`p90`、単位は秒）。

見込みは 3 往復が 2 往復。効いたかは公開 1 週間後に `startSec` で確かめる。

## 2026-12-09 ☁️ クラウドを外せるように（kairos-v158〜159・規則 v4）

- 困りごと: 名前・本文の語（Kairos・PWA など）でコードの仕事と判定されたタスクは、シートの ☁️ を外しても 🤖 がクラウドへ飛び、実行環境が空になると夜間の entryFill がクラウドを付け直していた。
- 実行環境に選択肢「Cowork」を足した（☁️ を外した印。d1.js の optionMigrations で冪等に追加）。`classifyEntry` は最初にこれを見て cowork を返す（launches.js `cowork.env`）。
- シートの ☁️ ボタンは実行環境ではなく実際の飛び先（`isCloudTask`）で on を見せる。外す＝クラウドを外して Cowork を置く、付ける＝Cowork を外してクラウドを付ける。行の状況タグに Cowork は出さない。↩ は従来どおり実行環境を戻す。

## 2026-12-15 個別タスクの 🤖 で Grok Bot が開かない不具合（kairos-v161）

Grok Bot のプロンプトリンクは https の通常遷移（同じタブでページを離れる）。一方、シート（個別タスク）の 🤖・読み取り画面の 🤖 進める・今週の石の 🤖 は、押した直後（シートは 400ms 後、今週の石は即時）に `closeSheet()` / `closeReader()` を呼び、その中の `history.back()` が cursor.com への遷移を取り消していた。AI処理開始 の印だけ立って Grok Bot が開かない。Claude の intent:// と claude:// はページを離れないので影響を受けず、まとめてボタン（素のリンクで閉じる処理なし）と一覧の行・スワイプ（`goClaude`）も無事だった。

直し: `leavesPage(href)` で https リンクを見分け、その場合は `closeSheetForNav()` / `closeReaderForNav()`（`history.back()` を呼ばず、履歴の印を `replaceState` で外して隠す）を使う。

