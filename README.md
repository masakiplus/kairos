# Kairos

**スマホのホーム画面からタスクを1タップで回す**ための薄いPWA。Cloudflare Workerが画面とAPIを配り、D1を正本として読み書きする。Notionから取り込んだページ・全relation・本文の元JSON・添付を保持する。

移行手順、互換API、外部ジョブの接続変更と復旧手順は [`docs/d1-cutover.md`](docs/d1-cutover.md)。`DATA_BACKEND=d1` ではNotion APIへフォールバックせず、`NOTION_TOKEN`なしで動く。旧Notionは自動同期されない。以下のNotion設定手順は、旧環境と初回移行用。

> καιρός ＝ 機が熟した時。「いま手を付けるものを決める場」。考える仕事は AI チャットに投げ、Kairos は判断を押すだけの層にとどめる。

*A thin PWA that drives a Notion task database from a phone's home screen with one tap. One Cloudflare Worker serves both the UI and the Notion-backed API. Japanese-first; the design notes and rules in `docs/` are the useful part if you are building something similar.*

## できること

| タブ | 中身 |
|---|---|
| 今日やる | 期限切れ＋今日期日、着手できるものだけ。先頭に ⭐ 今日の3つ（MIT） |
| 今日できる | 前倒し候補（期日 1〜7 日 or 日付なし） |
| 着手中 | 進行中・人対応・🤖 処理中（WIP の中身）。上に内訳メーター、🧔 人対応はできる場所ごとに小分け、各行に次の一手・開始からの日数・⏸ 待ちにできそう・親・重複? の印。子が着手中なら親は畳む。メーターの下に 場所×状態のマス目（タップでその件だけ） |
| PJ別 | プロジェクトごと。ゴール・進捗・クローズ候補・順番未整理バッジ・🔗 つながり（ガント／依存順） |
| 役割 | 7 つの習慣型の役割ごとに ミッション／今週の石／PJ ツリー／象限 |
| 決める | 一問一答カード（未決・PJ クローズ・繰越・検証・習慣・依存案・日程案）。種類の帯と「なぜ今か」つき |
| 委任 | 家族に任せたもの |

一覧のタブはヘッダーの 🔍 絞り込み（🏷 ラベル・📍 コンテキスト・🧩 種類）で絞れる。旧「スマホで」「クラウドで」タブは 📍 スマホ／📍 クラウド に吸収した（📍 スマホ は 電話 も拾う）。

行の操作: **丸タップ＝完了**、**右スワイプ＝🤖 AI に進めてもらう**、**左スワイプ＝明日へ**、タップ＝シート（状態・先行タスク・日程・委任・片付ける）、**右クリック／長押し＝よく使う操作のメニュー**（完了・🤖 進める／タスク内容の更新・⭐・明日へ／週末に／来週に・👥 委任・見送り・詳細）。すべての操作に ↩ 取り消し。

振る舞いの規約は [`docs/rules.md`](docs/rules.md)、Notion 側に必要なプロパティは [`docs/notion-schema.md`](docs/notion-schema.md)、判断の経緯は [`docs/design-notes.md`](docs/design-notes.md)。別環境へ規約を写すときの同期仕様は [`docs/chronos-sync.md`](docs/chronos-sync.md)。

## 構成

```
src/
  index.js            Worker（ルーティング・規約ロジック）
  d1.js               D1の読み書き・依存/日付判定・元JSON/添付の移行
  app.html            画面（HTML/CSS/JS を 1 ファイルに）
  sw.txt              Service Worker。先頭の kairos-vNN がキャッシュ版数
  manifest.webmanifest, icons.js
wrangler.toml         Worker 名・ビルド規則・既定値（ID と秘密は含めない）
.github/workflows/deploy.yml   main への push で wrangler deploy
docs/                 規約・スキーマ・設計の経緯
```

## 動かす

1. Notion に `docs/notion-schema.md` のプロパティを持つ DB を用意し、内部インテグレーションを Connect する。
2. Cloudflare Workers のアカウントで、秘密を 2 つ入れる:
   ```
   npx wrangler secret put NOTION_TOKEN   # Notion internal integration token
   npx wrangler secret put APP_TOKEN      # この PWA を開くための共有トークン（長いランダム文字列）
   ```
3. データソース ID を vars として渡す。ローカルは `.dev.vars`（`.dev.vars.example` を写す）、本番は GitHub Actions の Variables（`TASKS_DATA_SOURCE_ID` ほか、`deploy.yml` 参照）。
4. `npx wrangler dev` → `http://localhost:8787/?t=<APP_TOKEN>` で開く。初回だけ `?t=` 付きで開くと Cookie に入り、以後はホーム画面に追加して使う。

## 公開前の検査（事故から決めた手順）

- `cp src/index.js /tmp/chk.mjs && node --check /tmp/chk.mjs` — `.js` のまま `node --check` すると ESM が黙って通る
- `app.html` の `<script>` を切り出して同じく `node --check`
- `gitleaks detect` を通す
- `src/sw.txt` の `kairos-vNN` を +1（忘れると端末のキャッシュが入れ替わらない）

D1 移行実験の手順と合格条件は [`docs/d1-migration-checks.md`](docs/d1-migration-checks.md)。`npm run check` と `npm test` で構文・D1往復・AI引き渡しの回帰テストをまとめて実行する。

## AIを切り替える

タスクのシートのプルダウンと、一覧・右クリックメニューのラジオで **Claude（既定）**・**Duet**・**Grok Bot** を選べる。Duet はアプリを開かず、タスクに印を付けて Duet の定期タスクに拾わせる。選択は端末の `localStorage`（`kairos_ai_app_v2`）に保存する。Grok Bot はプロンプトリンクで開き、Claude は従来の起動のまま。[渡し方](docs/ai-handoff.md)を参照。

## MCP コネクタ

claude.ai やクラウドのセッションから、トークンを渡さずに Kairos を読み書きできる。`https://<worker>/mcp` を OAuth でつなぐ。MCP のトークンでは `/api/*` を直接呼べず、使えるのは決まった tools だけ（削除はできない）。つなぎ方・取り消し・検査は [`docs/mcp.md`](docs/mcp.md)。

## 周辺

- 夜間の棚卸し（期限切れの置き直し・依存と日程の提案・メモ取り込み）は別リポジトリの headless ジョブが行い、提案は Notion の Decisions に置かれて Kairos の見直しタブで確定する。Kairos 単体でも動く。
- デザインの原案は Claude Design で起こしてから CSS に反映している。

## License

MIT
