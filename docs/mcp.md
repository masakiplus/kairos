# MCP コネクタ（`/mcp`）

Kairos を **リモート MCP サーバー**として公開する。claude.ai のコネクタ、Claude のモバイルアプリ、クラウドのセッションから、トークンを渡さずに Kairos（D1）のタスク・判断・習慣を読み書きするための入口。実装は `src/mcp.js`。

## なぜ作ったか

クラウド側のセッションは `/api/*` を呼べなかった（認証がなく 401）。トークンを環境変数やチャットで渡すと、シェルやログから漏れうる。そこで OAuth でつなぐコネクタにして、**トークンがチャットにもシェルにも出ない**ようにした。スマホ単体でも Mac の電源に関係なく動く。

## つなぎ方（人が一度だけ）

1. claude.ai の 設定 → コネクタ → カスタムコネクタを追加 で、URL に `https://<worker>/mcp` を入れる（`<worker>` は `tasks-pwa.masaki-saito.workers.dev`）。
2. 認可画面が開く。**Kairos の Cookie がある端末**なら「許可する」を押すだけ。Cookie がなければ `APP_TOKEN` を入力する。
3. 以後、このアカウントのチャットで `kairos_*` が使える。

## 仕組み

| 経路 | 役割 |
|---|---|
| `GET /.well-known/oauth-protected-resource` | このリソースを守る認可サーバー（自分自身）を知らせる |
| `GET /.well-known/oauth-authorization-server` | 認可・トークン・登録の各エンドポイント、PKCE（S256）の要求 |
| `POST /oauth/register` | 動的クライアント登録。`redirect_uri` は claude.ai / claude.com の MCP コールバックと、検査用のループバックだけ |
| `GET/POST /authorize` | 同意画面。人が許可して初めてコードを出す |
| `POST /oauth/token` | コード→トークン、リフレッシュ（アクセス 1 時間、リフレッシュ 60 日） |
| `POST /mcp` | MCP（Streamable HTTP、状態なし、JSON 応答） |

- **状態を持たない**。client_id・コード・アクセス／リフレッシュトークンは、`APP_TOKEN` から導いた鍵で HMAC 署名した文字列。D1 を読み書きしない（読み取り枠を使わない）。トークンには種類（`typ`）と期限が入り、コードをアクセストークンとして使い回すような取り違えは弾く。
- **`/api/*` は MCP のトークンでは呼べない**。使えるのは下の tools だけ。tools は Worker 自身の API を内部で呼ぶので、`APP_TOKEN` は Worker の外へ出ない。
- 認可コードは 60 秒・PKCE 必須。署名だけで単回使用は強制していない（60 秒の間、`code_verifier` を知る者だけが交換できる）。

## tools

| 名前 | 内容 |
|---|---|
| `kairos_rules` | 操作規約と、API 側の最新の規約。同じ規約は接続時の説明（instructions）に入っているので、通常は呼ばなくてよい |
| `kairos_list_tasks` | 画面別の一覧（today / can / phone / cloud / mac / duet / doing / project / delegated / nostart。duet は 📮 Duet に渡されて順番を待っているもの、2026-12-22）。today / can / phone / cloud / mac は当日の同セッション以外の着手と本人の手番を既定で外す。全量は `skip_ai: false` |
| `kairos_search_tasks` | 名前・説明で検索（完了を含めるか選べる） |
| `kairos_get` | 1 件のプロパティと本文（Markdown 風） |
| `kairos_begin` | 🤖 で渡されたタスクの最初に 1 回。`session`（チャットの URL）を AIセッション に書き、プロパティ・本文・親・サブアイテム・先行タスクの名前と状態をまとめて返す。規約は返さない（接続時の説明に入っている）。2026-11-14。📮 Duet に渡されたタスクはここで取る（別の便が先に取っていればエラー、`docs/ai-handoff.md`）。2026-12-22 |
| `kairos_query` | DB の行（open_only・where・columns・limit）。where・open_only は D1 側の filter に渡して全行から絞る（select・status=一致、multi_select・relation=含む、checkbox=true/false。それ以外の型は全ページを読んで手元で絞る） |
| `kairos_schema` | プロパティ名・型・選択肢 |
| `kairos_create` | tasks / decisions / habitlog と、sessions（会話の足跡）などの追加 DB に 1 件作る |
| `kairos_update` | 一部のプロパティを更新（`null` で空にする） |
| `kairos_append_body` | 本文の末尾に追記（既存の本文は消さない） |
| `kairos_edit_body` | 本文の 1 か所を置き換える（`old_text` が本文にちょうど 1 回だけ当たるときだけ。行をまたがない。行の文字が全部消えたらその行を消す） |
| `kairos_task_action` | done / skip / dup（`with` に統合先の名前）/ reopen / human / mac（2026-11-17。Mac・ブラウザに届かなかっただけで止める）/ ai_clear。done・skip・dup は `related`（未完了の親・残った子・兄弟・同じ PJ）と `next` を返す（`docs/rules.md` §5-4） |
| `kairos_latest_location` | OwnTracks の最新 GPS 座標・取得時刻（JST）・経過分数・鮮度・精度・既知地点照合・居場所区分・直近の移動ログを返す（現在地が必要なときに使う）。読み取り専用。引数なし |

### `kairos_latest_location`

R2 `location-raw` の `days/YYYY-MM-DD.jsonl`（計測時刻の JST 日）を、今日・前日・前々日の最大 3 日分読む。`acc` が 1000 を超える点、壊れた行、数値でない `lat` / `lon` / `tst` は捨て、残った点のうち `tst` が最大の 1 件を返す。同じ `tst` なら後の行を採る。

| 項目 | 内容 |
|---|---|
| `found` | 有効な点があれば `true`。3 日とも無い、または `LOCATION_RAW` 未設定・読み取り失敗なら `false` |
| `reason` | `found: false` のときの短い理由 |
| `lat` / `lon` | 最新点の座標 |
| `measuredAtJst` | 計測時刻。`YYYY-MM-DDTHH:mm:ss+09:00` |
| `ageMinutes` | 現在との差（分、0 以上の整数） |
| `freshness` | `ageMinutes <= 15` なら `fresh`、`<= 60` なら `recent`、それ以外は `stale` |
| `accuracyM` | OwnTracks の `acc`（m）。無ければ `null` |
| `device` | `topic` の末尾（例: `owntracks/masaki/galaxy` → `galaxy`） |
| `speedKmh` / `battery` | `vel` / `batt`。無ければ `null` |
| `knownPlace` | 半径内で最も近い既知地点 `{ name, category, distanceM, treatment }`。先に R2 `meta/known_places.json`、無ければ D1 の `known_places`。該当なしは `null` |
| `presence` | D1 `current_place` の区分・変化時刻・最終受信。読めなければ `null` |
| `recentStay` | D1 `move_log` の直近 1 件（場所・開始・終了・滞在分・種別・対象日）。読めなければ `null` |
| `summary` | 鮮度と場所が分かる 1 行 |

SSID・BSSID・生ペイロードのその他フィールドは返さない。`move_log` は滞在終了後の集計、`current_place` は最大 60 分遅れで座標を持たないので、いまの座標と鮮度はこのツールで見る。

守っている規約（`/api/storage/agent` と同じ）:

- タスクの完了は `kairos_task_action` の `done`。`kairos_update` で `完了`・`完了日`・`ステータス=完了` を書こうとするとエラーにする（完了日とステータスを一緒に入れるため。`AI処理開始` も空になる）。
- Roles で変えてよいのは `今週の目標`、Projects で変えてよいのは `ステータス`・`対応ゴール`・`完了条件`・`役割`・`名前` と本文（2026-10-20 に 対応ゴール・完了条件・役割 を、2026-10-21 に 名前 を、2026-12-09 に本文の書き換え（`kairos_edit_body`）を許可した）。タスクを更新・完了したら、関連プロジェクトの本文（候補リスト・経過）も合わせて直す。
- `kairos_create` は Projects も作れる（2026-11-05）。指定してよい列は 名前（必須）・役割・ステータス・テーマ・対応ゴール・完了条件・関係者・開始日・ローカルパス で、ステータスを省くと 未着手。Roles は従来どおり作れない。
- タスクの `説明` は「なぜ: …」「何を: …」の 2 行だけ。出所・根拠・手順・経過は本文に書く（例外は `docs/rules.md` §1）。
- 基準に当たるタスクは確認せずにサブタスクに分ける（基準と作り方は `docs/rules.md` §5-2）。
- 選択肢にない値は作らず、エラーにする。
- 会話の足跡は Kairos の `sessions` に書く。Notion の 📻 Sessions は退役（書き方は `docs/sessions.md`）。
- **削除・アーカイブの道具は置いていない。**
- 長い文字列は 1900 字ずつに分けて保存し、切り捨てない。

## claude.ai 以外のクライアントをつなぐ（ミューズなど）

`redirect_uri` の許可は既定で claude.ai / claude.com のコールバックとループバックだけ。ほかのクライアントは、そのコールバック URL を Worker の変数 `MCP_EXTRA_REDIRECTS` に入れると登録できる（2026-11-04 追加）。

- カンマか空白区切りで複数可。**https の完全一致だけ**（ワイルドカード・http・query・fragment・認証情報つきは無視する）。
- 入れた URL の Origin からの `/mcp` 呼び出し（ブラウザ経由の Origin ヘッダ）も通る。ヘッダを付けないサーバー側クライアントには関係しない。
- 設定: このコードをデプロイしたあと、`npx wrangler secret put MCP_EXTRA_REDIRECTS`（またはダッシュボードの変数）で入れ、コネクタ側で登録し直す。
- 変数から消すと新しい登録はできなくなる。ただし**登録済みの client_id は有効のまま**（認可時は client_id に署名された `redirect_uri` と照合するだけで、この変数は見ない）。完全に切るなら `MCP_EPOCH` を替える（client_id もトークンも全部無効になる）。
- ミューズ側が OAuth の動的クライアント登録（`POST /oauth/register`）に対応していることが前提。固定の client_id を要求する実装には、まだ対応していない。

## 取り消し（つないだものを全部切る）

次のどちらかで、発行済みの MCP トークンがすべて無効になる。

- `npx wrangler secret put MCP_EPOCH` で適当な値を入れ直す（PWA の Cookie はそのまま使える）。
- `APP_TOKEN` を替える（PWA の Cookie も入れ直しになる）。

その後、コネクタ側でつなぎ直す。

## デプロイ後の確認

```sh
curl -s https://<worker>/.well-known/oauth-authorization-server | head -c 300
curl -si -X POST https://<worker>/mcp -d '{}' | head -5   # 401 と WWW-Authenticate が返ること
```

実際につないだら、チャットで `kairos_list_tasks` を呼び、画面と同じ一覧が返ることを見る。

## 検査

`npm test` に入っている。

- `tests/mcp.test.mjs` … OAuth の一連（登録・同意・PKCE・期限・取り違え・取り消し）と、tools の安全装置（完了は done 経由、Roles/Projects の列制限、選択肢の検証、空にする形、本文追記）
- `tests/mcp-worker.test.mjs` … 実際の Worker と D1（Miniflare）の上で、OAuth から `kairos_list_tasks`／`kairos_update`／`kairos_append_body`／`kairos_task_action` まで通し、MCP のトークンで `/api/tasks` が 401 になることを確かめる
