# 開発の手引き（AI エージェント・別端末からの変更向け）

このリポジトリを Claude Code などのエージェントに読ませて変更するときの前提。人が読んでも同じ。

## 守ること

- **規約ロジックは `src/index.js`（Worker）に置く。** 画面（`src/app.html`）は表示と 1 タップだけ。`docs/rules.md` が正本。
- Roles に書くのは `今週の目標`、Projects に書くのは `ステータス` だけ。自由編集フォームは作らない。
- 完了・見送り・重複は `説明` の先頭に根拠 1 行を残す。既存の書式を崩さない。これは `説明` が「なぜ／何を」の 2 行だけという規則（`docs/rules.md` §1）の、機械が読み書きする例外のひとつ。それ以外の出所・根拠・手順は本文に書く。
- 1 タップ操作には必ず ↩ 取り消しを付ける（操作前の値を控えて `POST /api/tasks/:id/restore`）。
- 新しい Notion 列を増やす前に、既存の列・説明欄の先頭行で表せないかを考える。
- 秘密（Notion トークン・APP_TOKEN・Cloudflare トークン）をファイルに書かない。データソース ID は vars。
- 幅 400px（折りたたみ端末を閉じた状態）で崩れないことを先に見る。

## 変更の手順

1. `src/` を編集
2. `src/sw.txt` の `kairos-vNN` を +1
3. 検査（必須）
   ```sh
   cp src/index.js /tmp/chk.mjs && node --check /tmp/chk.mjs      # .js のままだと ESM が黙って通る
   python3 - <<'PY'
   import re; h=open('src/app.html').read(); open('/tmp/app_chk.js','w').write('\n'.join(re.findall(r'<script>(.*?)</script>', h, re.S)))
   PY
   node --check /tmp/app_chk.js
   gitleaks detect --no-banner
   ```
4. ブランチ → Pull Request。**main への直接 push はしない**（main への push がそのまま本番デプロイになる）
5. マージ後、`https://<worker>/sw.js` が新しい版数を返せば反映済み

## API（`src/index.js` のルーター順）

| メソッド・パス | 役割 |
|---|---|
| `GET /api/tasks?view=today\|can\|phone\|cloud\|doing\|project\|delegated` | 一覧。`wip`（着手中件数）と `delegates`（委任先）も返す。各タスクに `touchedToday` / `userTurn` / `aiSkip`。`?ai=1` で AI 候補からそれらを外す |
| `GET /api/search?q=&all=1` | 検索（all=1 で完了も） |
| `GET /api/entry/rules` ／ `POST /api/entry/fill?dry=1` ／ `GET /api/entry/weekly?weeks=4` ／ `GET /api/entry/log?days=7` | 🤖 の入口（cloud/cowork。2026-11-17 に mac を cowork へまとめた）の規則・空の実行環境の埋め込み・入口別の週次集計（`src/launches.js`、`docs/ai-handoff.md`） |
| `GET /api/reqlog?days=1&limit=200` | 要求ログ。失敗（5xx）と遅い要求（3 秒以上）だけを D1 の `req_log` に 30 日ぶん。全要求の 1 行は Workers Logs へ（`docs/logging.md`） |
| `GET /api/knowledge/(index\|resolve?path=\|inspect?id=)` | 知識文書（PRJ・archive・ref）の一覧・パス解決・Kairos 編集の判定（`src/knowledge.js`、`docs/knowledge.md`） |
| `POST /api/tasks {name, projectId?}` | クイック追加 |
| `GET /api/projects` ／ `POST /api/projects/:id/close {note}` ／ `GET /api/projects/:id/deps` | PJ 見出し・クローズ・つながり |
| `GET /api/roles` ／ `POST /api/roles/:id/goal {taskId}` | 役割タブ・今週の石 |
| `GET /api/review` ／ `POST /api/review/(decision\|verify\|task-carry\|habit\|deps\|dates)/:id {answer, note, until}` ／ `POST /api/review/decision/:id/undo` | 見直しカード。未決の決着はタスクまで動かす（`docs/rules.md` §9） |
| `GET /api/shopping` | 🛒 買い物タブ。種類=購入の未完了・セール窓ごと／引落し月ごと（購入月の翌月27日、線は裁量日割りパラメータの `discretionary_pool`）の予定額。集計は `src/shopping.js`、列・セール窓マスター（追加コレクション `sale_windows`）の追加は `src/d1.js` の `ensureShopping`（起動時に無いときだけ）。買ったつもり貯金（ラベル・区分・見送り金額の集計）は 2026-12-18 に退役。既存のラベル値は消さない |
| `/kanji/` ／ `GET /api/kanji/(today\|glyph\|state\|export\|link)` ／ `POST /api/kanji/results` ／ `PUT /api/kanji/(state\|today)` ／ `PATCH /api/kanji/files` | 漢字書き取り PWA と紙ドリルの SRS 正本（`src/kanji.js`、`docs/kanji.md`）。PWA は認証より前でルーティングし、APP_TOKEN から導いた合鍵（`X-Kanji-Key`）で today・results・glyph だけ使える |
| `/line/` ／ `GET /api/line/ping` ／ `POST /api/line/messages` | 家族の LINE の発言の受け口（`src/line.js`、`docs/line.md`）。Galaxy の LINE Link が、APP_TOKEN から導いた書き込み専用の合鍵（`X-Line-Key`）で送る。認証より前でルーティング |
| `POST /api/phone/survey` ／ `POST /api/phone/notices` | Galaxy の通知の受け口（`src/phone.js`、`docs/phone.md`）。survey は件数の表だけ、notices は本人が残すと決めた種類の題名と文。鍵は LINE と同じ `X-Line-Key` |
| `GET /api/quadrant` ／ `GET /api/habits/due` ／ `POST /api/habits/:id/log` | 象限・習慣 |
| `GET /api/habits` ／ `POST /api/habits/log/:logId/undo` | 🔁 習慣タブ。習慣の一覧と直近 3 週（月曜起算）の Habit Log（読むだけ）。取り消しは記録をごみ箱へ（入れられなければ 達成 を外す） |
| `GET /api/tasks/:id/(graph\|chain\|detail)` | 3 列グラフ・先行チェーン・詳細 |
| `POST /api/tasks/:id/preds {ids}` | 先行タスクの置き換え（循環は 400） |
| `POST /api/tasks/:id/restore {...}` | 取り消し（渡された列だけ戻す） |
| `POST /api/tasks/:id/(done\|reopen\|defer\|wait\|human\|mac\|start\|skip\|dup\|evening\|daytime\|ai\|ai-clear\|delegate\|mit\|mit-clear\|due\|project\|doing\|todo)` | 1 タップ操作。`?note=` `?with=` `?date=` `?to=` `?mode=update&resume=1` |

MCP コネクタ（`src/mcp.js`、`/mcp` `/authorize` `/oauth/*` `/.well-known/oauth-*`）は Cookie／APP_TOKEN の認証より前でルーティングし、自前の署名トークンで守る。tools は `/api/*` を内部で呼ぶだけで、削除の道具は足さない。仕様と取り消しは `docs/mcp.md`。

認証: 初回 `/?t=<APP_TOKEN>` で Cookie。`/api/*` は Cookie か `Authorization: Bearer`。`/health` `/sw.js` `/manifest.webmanifest` とアイコンは認証なし。

## 画面（`src/app.html`）の構成

- `render()` が一覧。中身の署名が前回と同じなら DOM を触らない（スクロール位置を保つ）
- `renderShop()` が 🛒 買い物タブ（グラフ 3 種は素の SVG。行のタップでいつものシート）
- `openSheet()` がタスクのシート、`openPredPick()` 先行ピッカー、`openPjPick()` PJ 付け替え、`openDeps()` つながり（`matchMedia("(min-width:700px)")` でガント／依存順）、`openGraph()` 3 列、`openQuad()` 象限、`renderRoles()` `renderReview()`
- 状態は変数。`localStorage` は一覧のキャッシュ、取り消しの控え、AIアプリの選択だけ。受け渡しの依頼文は保存しない
- 🤖 への遷移（`intent://`）の前に `await` を挟まない（Android Chrome が Web 版に落ちる）

## 用語

- 今週の石 ＝ Roles の `今週の目標` で指名したタスク（役割ごとに 1 件）
- ⭐ 今日の3つ ＝ MIT。夜間の棚卸しが置き、人が朝に出し入れする
- 人対応 ＝ AI が人の手が要るで止めたタスク
- Mac待ち ＝ AI の手番のまま、Mac・ブラウザのつながるセッションを待っているタスク（2026-11-17）
- 🤖 処理中 ＝ `AI処理開始` が 2 時間以内
