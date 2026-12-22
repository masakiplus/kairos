/**
 * Kairos (tasks-pwa) — Notion ✅ Tasks の薄いモバイル層 (Cloudflare Worker)。2026-09-27
 * 名前は 2026-09-29 に Kairos (ギリシャ語で「機が熟した時」) に決定。執務PC 側の Obsidian 運用は Chronos と対
 *
 * 役割分担:
 *   人      … 一覧を見て「完了 / 明日へ / 週末に / 来週に / 待ち / 追加」をその場で押す
 *   Claude  … 思考が要るもの (時間調整・実行・タスク内容の更新) は「🤖 Claudeへ」で投げる
 *   Notion  … 正本。ここは読み書きするだけで、規約 (完了3点セット・アイコン必須) は Worker に一本化する
 *
 * URL:
 *   GET  /                       PWA 本体 (app.html)。初回は ?t=<APP_TOKEN> を付けて開くと Cookie が入る
 *   GET  /manifest.webmanifest, /sw.js, /icon-192.png, /icon-512.png
 *   GET  /api/tasks?view=today|can|phone|cloud|nostart   一覧 (nostart は開始日が空の未完了, 2026-11-16)。Notion の 📱ビュー3本と同じフィルタ (cloud は 2026-10-29 追加)
 *   POST /api/tasks              {name} タイトルだけで起票 (残りは 04:45 の棚卸しが補完)
 *   GET  /api/tasks/:id/detail   概要 (説明プロパティ + 本文の先頭 40 ブロック)。メニューを開いたときだけ (2026-09-30)
 *   POST /api/tasks/:id/ai?mode=run|update&provider=duet {note}  📮 Duet に渡す印 (AI渡し先=Duet)。AI処理開始 は立てず、Duet の便が duet-claim で取ったときに立つ (2026-12-22)
 *   POST /api/tasks/:id/duet-claim  📮 の付いたタスクを Duet の便が取る。先に取られていれば 409。kairos_begin が呼ぶ
 *   POST /api/tasks/:id/ai?mode=run|update  🤖 に渡した印 (AI処理開始=今, AI処理種別=実行/更新)。ai-clear で外す (2026-09-30, 種別 2026-10-03)
 *     &provider=<AIアプリ>&dev=android|mac|web を付けると、飛んだ入口 (cloud/mac/cowork) を D1 の launch_log に 1 行残す (2026-10-29)
 *   GET  /api/entry/rules  入口の切り分け規則 (launches.js)。POST /api/entry/fill?dry=1 実行環境が空の未完了を規則で埋める (夜間の棚卸し用)
 *   GET  /api/entry/weekly?weeks=4  入口別の本数と使用率ログの週間% を週ごとに。GET /api/entry/log?days=7 打刻の生の行
 *        (2026-11-14) AIセッション が書かれた時刻を session_at に打刻し、weekly の startSec に開始所要時間 (秒) の中央値を出す
 *   GET  /api/reqlog?days=1&limit=200  要求ログ。失敗 (5xx) と遅い要求だけを D1 の req_log に 30 日ぶん残す (2026-11-14, docs/logging.md)
 *   POST /api/tasks/:id/done     完了チェック + 完了日=今日 + ステータス=完了 (Notion Tasks 操作規約 §4-1)
 *   POST /api/tasks/:id/reopen   done の取り消し (誤スワイプ用)
 *   POST /api/tasks/:id/skip     見送りで完了。done と同じ3点セット + 説明欄の先頭に「見送り (日付, PWA)」を残す
 *   done / skip / dup はどれも ?note=<1行> を受け、あれば根拠行に「: メモ」を続ける (done はメモがあるときだけ「完了 (日付, PWA): メモ」を先頭に) (2026-10-06)
 *   POST /api/tasks/:id/delegate?to=<担当>  家族へ委任 (2026-10-01)。担当 (select) を立てる。to= 空で自分に戻す。委任中は今日系タブから消え「委任」タブに出る
 *   POST /api/tasks/:id/restore  取り消し (2026-10-02)。body {due,startRaw,status,owner,desc,done,mitRaw} のうち渡された列だけ元に戻す (null=空にする)。Kairos の ↩ が使う
 *   POST /api/tasks/:id/dup      重複で完了 (2026-10-01)。done と同じ3点セット + 説明欄の先頭に「重複のため完了 (日付, PWA[, 相手: ?with])」
 *   GET  /api/tasks/:id/chain    未完了の先行タスクを順に (順送り実行用)。{chain:[…], cycle, truncated}
 *     done / skip の応答には pendingPreds (残っていた先行) と unblocked (着手可になった後続) が付く
 *     ?related=1 で related (親・残った子・兄弟・同じ PJ の未完了) も付く (2026-11-17, rules.md §5-4。MCP の kairos_task_action が使う)
 *   POST /api/tasks/:id/defer?days=1|7   開始日を今日から N 日後へ (土日に落ちたら次の月曜)。期日は期限切れのときだけ揃える
 *   POST /api/tasks/:id/wait     ステータス=待ち
 *   POST /api/tasks/:id/human    ステータス=人対応 (Claude が止めて本人の手番, 2026-10-03)
 *   POST /api/tasks/:id/mac      ステータス=Mac待ち (AI の手番のまま Mac・ブラウザのつながるセッションを待つ, 2026-11-17)。?note= で説明の先頭に「Mac待ち (日付): 理由」
 *   POST /api/tasks/:id/start?date=YYYY-MM-DD   開始日を指定日に (期日がそれより前なら期日も同じ日へ)
 *   POST /api/tasks/:id/evening  今夜に送る (開始日=今日 18:00 の日時。一覧の「今夜」節に移る)
 *   POST /api/tasks/:id/daytime  今夜を解除して今日に戻す (開始日=今日、日付のみ)
 *   GET  /api/shopping           🛒 買い物画面 (2026-11-02、貯金は 2026-12-18 退役)。種類=購入の未完了・セール窓・引落し月 (src/shopping.js)
 *   GET  /health                 認証なし。Worker が生きているかだけ返す
 *   /mcp /authorize /oauth/* /.well-known/oauth-*  MCP コネクタ (OAuth)。claude.ai などから使う。自前の署名トークンで守る。docs/mcp.md
 *
 * 認証: Cookie `tp` か `Authorization: Bearer <APP_TOKEN>`。トークン1本の個人用なので凝らない。
 */
import { labRoute } from "./lab.js"; // D1 移行の実験 (2026-10-17)。/api/lab/* だけ
import { tapsAdd, tapsReport } from "./taps.js";
import { ENTRY_RULES, USAGE_LOG_TASK_ID, classifyEntry, launchEntry, cloudRepo, launchAdd, launchRows, launchStamp, metaFps, parseUsageRows, weeklyReport, weekStart } from "./launches.js";
import { d1Notion, d1Task, storageRoute, d1Environment, revDB, cachedJson, claimDuet, duetClear } from "./d1.js";
import { knowledgeRoute } from "./knowledge.js"; // 知識文書 (PRJ・archive・ref) のパス解決・早送りの門 (2026-10-29)
import { isMcpPath, mcpRoute } from "./mcp.js";
import { attachWhiff, guardLaunch, filterAiCandidates } from "./whiff.js";
import { SALE_WINDOWS_DS, CF_PARAM_PAGE_ID, shopFields, windowFromPage, parsePools, shoppingModel } from "./shopping.js"; // 🛒 買い物画面 (2026-11-02)
import APP_HTML from "./app.html";
import SW_JS from "./sw.txt";
import MANIFEST from "./manifest.webmanifest";
import { ICON_192_B64, ICON_512_B64 } from "./icons.js";

const NOTION_VERSION = "2025-09-03";
const COOKIE = "tp";
const COOKIE_MAX_AGE = 60 * 60 * 24 * 365; // 1年

// ---------- Notion ----------

async function notion(env, path, init = {}) {
  if (env.READ_ONLY_VALIDATION && ((init.method === "PATCH") || (init.method === "POST" && path === "/pages"))) throw new Error("Validation is read only");
  if (env.DATA_BACKEND === "d1") return d1Notion(env, path, init);
  const res = await fetch(`https://api.notion.com/v1${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${env.NOTION_TOKEN}`,
      "Notion-Version": NOTION_VERSION,
      "Content-Type": "application/json",
      ...(init.headers ?? {}),
    },
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`Notion ${init.method ?? "GET"} ${path} -> ${res.status}: ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : undefined;
}

/** JST の今日 (YYYY-MM-DD)。JST は UTC+9 固定で DST 無し */
function todayJst() {
  return new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 10);
}

/** 今日から days 日後。土日に落ちたら次の月曜 (棚卸しの「休暇中は平日へ倒す」方針と同じ) */
function deferDate(days) {
  const d = new Date(`${todayJst()}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  const dow = d.getUTCDay(); // 0=日 6=土
  if (dow === 6) d.setUTCDate(d.getUTCDate() + 2);
  else if (dow === 0) d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

/** 週末実施 = 次の土曜 (今日が土なら明日=日、日なら来週の土)。来週実施 = 今日より後の月曜 */
function deferTo(to) {
  const d = new Date(`${todayJst()}T00:00:00Z`);
  const dow = d.getUTCDay(); // 0=日 6=土
  if (to === "weekend") {
    d.setUTCDate(d.getUTCDate() + (dow === 6 ? 1 : (6 - dow + 7) % 7 || 7));
  } else {
    d.setUTCDate(d.getUTCDate() + ((8 - dow) % 7 || 7));
  }
  return d.toISOString().slice(0, 10);
}

// <defer-candidates>
// 「決める」タブの繰り越しカードに出す先送り候補日（2026-11-06、提案のみ。自動では動かさない）。
// 明日・直近の水曜（在宅）・今週末の土曜・来週月曜・期日の前日から、期日を過ぎない日を最大4つ。
// 実行環境に「自宅」があれば在宅の水曜と週末を先頭、無ければ出社できる平日を先頭にする。
function deferCandidates(t, todayStr) {
  const base = new Date(`${todayStr}T00:00:00Z`);
  const ymd = (d) => d.toISOString().slice(0, 10);
  const add = (n) => { const d = new Date(base); d.setUTCDate(d.getUTCDate() + n); return d; };
  const nextDow = (dow) => add(((dow - base.getUTCDay() + 7) % 7) || 7); // 今日より後の直近の曜日
  const WD = ["日", "月", "火", "水", "木", "金", "土"];
  const fmt = (d) => `${d.getUTCMonth() + 1}/${d.getUTCDate()}(${WD[d.getUTCDay()]})`;
  const tomorrow = add(1), wed = nextDow(3), sat = base.getUTCDay() === 6 ? null : nextDow(6), mon = nextDow(1);
  const weekday = (d) => d.getUTCDay() >= 1 && d.getUTCDay() <= 5;
  const nextWeekday = weekday(tomorrow) ? tomorrow : mon;
  const home = (t.env || []).includes("自宅");
  const due = t.due && t.due >= todayStr ? t.due : null;
  const raw = [];
  const push = (d, label, why) => raw.push({ date: ymd(d), label: `${label} ${fmt(d)}`, why });
  if (due && due > ymd(tomorrow)) { const dd = new Date(`${due}T00:00:00Z`); dd.setUTCDate(dd.getUTCDate() - 1); if (ymd(dd) > todayStr) push(dd, "期日の前日", "期日に間に合う最後の余裕日"); }
  const common = [
    [wed, "水曜", "在宅の日。自宅・Mac の作業向き"],
    [sat, "土曜", "週末にまとめて"],
    [mon, "来週月曜", "週のはじめに仕切り直し"],
  ];
  if (home) { push(wed, "水曜", common[0][2]); if (sat) push(sat, "土曜", common[1][2]); push(tomorrow, "明日", "すぐ再挑戦"); push(mon, "来週月曜", common[2][2]); }
  else { push(nextWeekday, weekday(tomorrow) ? "明日" : "次の平日", "出社できる日に"); push(wed, "水曜", common[0][2]); if (sat) push(sat, "土曜", common[1][2]); push(mon, "来週月曜", common[2][2]); }
  const seen = new Set(); const out = [];
  for (const c of raw) {
    if (seen.has(c.date)) continue;
    if (due && c.date > due) continue; // 期日を過ぎる日は出さない
    seen.add(c.date); out.push(c);
  }
  if (!out.length) out.push({ date: ymd(tomorrow), label: `明日 ${fmt(tomorrow)}`, why: "期日が近いので最短で" });
  // 期日の前日は先頭にしない（余裕日は最後の保険）
  const i = out.findIndex((c) => c.label.startsWith("期日の前日"));
  if (i === 0 && out.length > 1) out.push(out.shift());
  return out.slice(0, 4);
}
// </defer-candidates>

// Notion 側に同じフィルタのビューを 3 本置いて突き合わせられるようにしてある。式プロパティは文字列一致で引く。
const NOT_DONE = { property: "完了", checkbox: { equals: false } };
// 📱 スマホの選択肢名 (2026-10-15): 「iPhone」を「スマホ」にリネームした。書くときはスキーマに実在する方を使う (Notion 側のリネーム前後どちらでも動く。無い名前を書くと別の選択肢が勝手に生える)
const PHONE_ENV_NAMES = ["スマホ", "iPhone"];
// ☁️ クラウド (2026-10-29): Claude Code のクラウドセッション＋GitHub で進めるタスクの印。Mac が要らない作業。選択肢は D1 側で冪等に足す (d1.js ensureSchemaOptions)
const CLOUD_ENV = "クラウド";
// 🖥 Mac待ち (2026-11-17 利用者「人対応にはブラウザがつながったらできることが混じってないか。ステータスMacがあればいいのでは」):
// AI の手番のまま、Mac・ブラウザのつながるセッション (デスクトップアプリにつながったチャット等) を待っている印。本人の手番 (人対応) ではない。
// 今日系タブ・本人の手番・WIP には出さず、着手中の「🖥 Mac待ち」節と view=mac で拾う。選択肢は D1 側で冪等に足す (d1.js optionMigrations)
const MAC_WAIT = "Mac待ち";
const NOT_WAITING = { property: "ステータス", status: { does_not_equal: "待ち" } };
const STARTABLE = { property: "着手可否", formula: { string: { equals: "着手可" } } };
const VIEWS = {
  today: {
    filter: {
      and: [
        NOT_DONE,
        // 着手可 に加えて 先行待ち も引く (期日が今日以前なら薄く出すため。passesView で絞る)
        { or: [STARTABLE, { property: "着手可否", formula: { string: { equals: "先行待ち" } } }] },
        {
          or: [
            { property: "期限区分", formula: { string: { equals: "①期限切れ" } } },
            { property: "期限区分", formula: { string: { equals: "②今日" } } },
          ],
        },
      ],
    },
    sorts: [{ property: "優先度", direction: "ascending" }],
  },
  // 着手中 (2026-10-08 利用者の指示): 進行中・人対応 の未完了。WIP の中身を一覧で見る。委任中は除く (passesView)
  doing: {
    filter: { and: [NOT_DONE, { or: [{ property: "ステータス", status: { equals: "進行中" } }, { property: "ステータス", status: { equals: "人対応" } }, { property: "ステータス", status: { equals: MAC_WAIT } }] }] },
    sorts: [{ property: "期日", direction: "ascending" }],
  },
  // 🖥 Mac待ち (2026-11-17): Mac・ブラウザのつながるセッションが拾う一覧。開始日が先のものは外す (passesView)
  mac: {
    filter: { and: [NOT_DONE, { property: "ステータス", status: { equals: MAC_WAIT } }] },
    sorts: [
      { property: "期日", direction: "ascending" },
      { property: "優先度", direction: "ascending" },
    ],
  },
  can: {
    filter: {
      and: [NOT_DONE, NOT_WAITING, { or: [{ property: "前倒し候補", formula: { string: { equals: "候補" } } }, { property: "実行環境", multi_select: { contains: "早朝" } }] }], // 🌅 早朝向きは期日に関係なく (2026-10-15)
    },
    sorts: [
      { property: "期日", direction: "ascending" },
      { property: "優先度", direction: "ascending" },
    ],
  },
  // プロジェクト別: 未完了でプロジェクトに紐づくもの全部 (開始日が先でも出す)。画面側でプロジェクトごとにまとめる
  project: {
    filter: { and: [NOT_DONE, { property: "関連プロジェクト", relation: { is_not_empty: true } }] },
    sorts: [
      { property: "期日", direction: "ascending" },
      { property: "優先度", direction: "ascending" },
    ],
  },
  // 委任中 (2026-10-01): 担当 が入っている未完了を全部。画面側で担当ごとにまとめる
  delegated: {
    filter: { and: [NOT_DONE, { property: "担当", select: { is_not_empty: true } }] },
    sorts: [
      { property: "担当", direction: "ascending" },
      { property: "期日", direction: "ascending" },
    ],
  },
  // 📮 Duet 待ち (2026-12-22): Duet に渡した印が付いていて、いま処理中でないもの。Duet の便が拾う一覧 (先に渡した順)
  duet: {
    filter: { and: [NOT_DONE, { property: "AI渡し先", select: { equals: "Duet" } }] },
    sorts: [{ property: "AI渡し時刻", direction: "ascending" }],
  },
  // 開始日なし (2026-11-16): 開始日が空の未完了 (できるか未確認) を期日に関係なく全部。棚卸しで開始日を埋めるための一覧。委任中は除く (passesView)
  nostart: {
    filter: { and: [NOT_DONE, { property: "開始日", date: { is_empty: true } }] },
    sorts: [
      { property: "期日", direction: "ascending" },
      { property: "優先度", direction: "ascending" },
    ],
  },
  // クラウドで (2026-10-29): スマホで と同じ要領。着手可否は today/can と同じ式 (着手可・待ちを除く)。
  // 2026-11-17: 実行環境では絞らず、passesView が入口の判定 (entry === "cloud"＝コードの仕事) で絞る
  cloud: {
    filter: { and: [NOT_DONE, NOT_WAITING, STARTABLE] },
    sorts: [
      { property: "期日", direction: "ascending" },
      { property: "優先度", direction: "ascending" },
    ],
  },
  phone: {
    filter: {
      and: [
        NOT_DONE,
        NOT_WAITING,
        STARTABLE,
        {
          or: [
            // 「スマホ」(2026-10-15 リネーム。旧名 iPhone)。Notion は無い選択肢名のフィルタを 400 で弾くので、listTasks がスキーマに実在する名前で差し替える (PHONE_FILTER_SLOT)
            { property: "実行環境", multi_select: { contains: "PHONE_FILTER_SLOT" } },
            { property: "実行環境", multi_select: { contains: "電話" } },
          ],
        },
      ],
    },
    sorts: [
      { property: "期日", direction: "ascending" },
      { property: "優先度", direction: "ascending" },
    ],
  },
};

// 担当 (select) の選択肢 ＝ 委任できる相手。Notion のスキーマから読む (ハードコードしない。公開リポジトリ化 2026-10-08)
// 👥 一緒にいる人 (2026-10-12): 実行環境 の選択肢のうち「〜と」で終わるもの (例: 配偶者の名前＋と) を相手の軸として返す。名前はコードに書かない
let delegatesCache = { at: 0, list: [], companions: [], ok: false, phone: "スマホ", phoneNames: ["スマホ", "iPhone"] };
async function loadSchemaLists(env) {
  if (Date.now() - delegatesCache.at < 10 * 60_000 && delegatesCache.list.length) return delegatesCache;
  try {
    const ds = await notion(env, `/data_sources/${env.TASKS_DATA_SOURCE_ID}`);
    const list = (ds.properties?.["担当"]?.select?.options ?? []).map((o) => o.name).filter(Boolean);
    const companions = (ds.properties?.["実行環境"]?.multi_select?.options ?? []).map((o) => o.name).filter((n) => n && n.length > 1 && n.endsWith("と"));
    const envNames = (ds.properties?.["実行環境"]?.multi_select?.options ?? []).map((o) => o.name);
    const phoneNames = PHONE_ENV_NAMES.filter((n) => envNames.includes(n));
    const phone = phoneNames[0] ?? PHONE_ENV_NAMES[0];
    delegatesCache = { at: Date.now(), list, companions, ok: true, phone, phoneNames: phoneNames.length ? phoneNames : [...PHONE_ENV_NAMES] };
  } catch (e) { /* 読めなければ前回の値 (無ければ空) */ }
  return delegatesCache;
}
async function delegates(env) { return (await loadSchemaLists(env)).list; }
async function phoneEnvName(env) { return (await loadSchemaLists(env)).phone; }
// 画面や旧キャッシュが旧名で渡してきても、スキーマに実在する名前に揃える
function normEnvTags(tags, phone) { return [...new Set((tags ?? []).map((n) => (PHONE_ENV_NAMES.includes(n) ? phone : n)))]; }
async function companions(env) { const c = await loadSchemaLists(env); return { list: c.companions, ok: c.ok }; } // ok=false ＝ まだ一度も読めていない (画面は前回の値を保つ)
const DUET_MAX_TRIES = 2; // Duet の便が同じ依頼に取りかかる回数の上限 (2026-12-22)
const AI_ACTIVE_MS = 2 * 60 * 60 * 1000; // 🤖 処理中とみなす上限 (2026-09-30 決定: 2時間)

// 🤖 の入口 (cloud/cowork, launches.js) を一覧の各タスクに載せる (2026-11-17)。画面の 🤖 はこれで飛び先を決め、クラウドで タブもこれで絞る
// (classifyEntry が無い組み立て (一部のテストは launches.js を連結しない) では載せず、passesView が実行環境で見る)
function pageToTask(page) {
  const p = page.properties ?? {};
  const t = {
    id: page.id,
    name: (p["名前"]?.title ?? []).map((t) => t.plain_text).join("") || "(無題)",
    due: (p["期日"]?.date?.start ?? "").slice(0, 10) || null,
    start: (p["開始日"]?.date?.start ?? "").slice(0, 10) || null,
    startRaw: p["開始日"]?.date?.start ?? null, // 時刻付き (🌙 今夜) をそのまま。取り消しの復元用 (2026-10-02)
    // 「今夜」= 開始日が日時で 17:00 以降 (Things の This Evening 相当。列は増やさない, 2026-09-28)
    // 翌日以降は「今夜」ではなく普通の「今日」に戻す (2026-09-30): 判定は 開始日 が JST の今日のときだけ
    evening: /T(1[7-9]|2[0-3]):/.test(p["開始日"]?.date?.start ?? "") && (p["開始日"]?.date?.start ?? "").slice(0, 10) === todayJst(),
    priority: p["優先度"]?.select?.name ?? null,
    status: p["ステータス"]?.status?.name ?? null,
    done: p["完了"]?.checkbox === true,
    area: p["エリア"]?.select?.name ?? null,
    kind: p["種類"]?.select?.name ?? null, // 入口の切り分け (launches.js) が見る (2026-10-29)
    env: (p["実行環境"]?.multi_select ?? []).map((o) => o.name),
    labels: (p["ラベル"]?.multi_select ?? []).map((o) => o.name), // 🔍 絞り込みシートが見る (2026-11-03)。読むだけ
    owner: p["担当"]?.select?.name ?? null, // 委任先 (2026-10-01)。空＝自分
    icon: page.icon?.type === "emoji" ? page.icon.emoji : null,
    url: page.url,
    projectIds: (p["関連プロジェクト"]?.relation ?? []).map((r) => r.id),
    project: null, // listTasks で名前を埋める
    // 先行タスク (2026-09-29)。blocked = 先行に未完了がある (着手可否=先行待ち)
    predIds: (p["先行タスク"]?.relation ?? []).map((r) => r.id),
    succIds: (p["後続タスク"]?.relation ?? []).map((r) => r.id),
    parentIds: (p["親アイテム"]?.relation ?? []).map((r) => r.id), // 着手中で親子を 1 行にまとめる (2026-11-05)
    childIds: (p["サブアイテム"]?.relation ?? []).map((r) => r.id), // 完了時の関連の見直し (relatedOnClose, 2026-11-17)
    blocked: (p["先行未完了数"]?.rollup?.number ?? 0) > 0,
    blockedCount: p["先行未完了数"]?.rollup?.number ?? 0,
    // Claude に渡した時刻 (2026-09-30)。2時間以内なら「🤖 処理中」。Claude 側が終了時に空にする規約 (操作規約 §11)。
    // 外し忘れは 2時間で表示だけ元に戻り、04:45 の棚卸しが 24時間超を空にする
    aiSince: p["AI処理開始"]?.date?.start ?? null,
    aiMode: p["AI処理種別"]?.select?.name ?? null, // 実行 / 更新 (2026-10-03)。AI処理開始 と同時に立てる
    aiSession: p["AIセッション"]?.url ?? null, // 受けた Claude が開始時に書く自分のチャット URL (§11-5, 2026-10-03)。Kairos の「セッションを開く」
    aiActive: (() => { const t = Date.parse(p["AI処理開始"]?.date?.start ?? ""); return !!t && (Date.now() - t) < AI_ACTIVE_MS && p["完了"]?.checkbox !== true; })(),
    // 📮 Duet に渡した印 (2026-12-22)。aiTo があって aiActive でなければ順番待ち、aiActive なら Duet が処理中
    aiTo: p["AI渡し先"]?.select?.name ?? null,
    aiToAt: p["AI渡し時刻"]?.date?.start ?? null,
    aiNote: (p["AI追加指示"]?.rich_text ?? []).map((t) => t.plain_text).join("") || null,
    rawDesc: (p["説明"]?.rich_text ?? []).map((t) => t.plain_text).join(""),
    // ⭐ 今日の3つ (MIT, 2026-10-06): 当日の日付が入っていれば真。翌日には自然に外れる
    mit: (p["今日の3つ"]?.date?.start ?? "").slice(0, 10) === todayJst(),
    mitRaw: p["今日の3つ"]?.date?.start ?? null, // 取り消しの控え用 (2026-10-23)。延期で ⭐ を外したのを ↩ で戻す
    // 待ちの相手 (GTD の Waiting For, 2026-10-06): 説明欄の先頭行「待ち (日付, PWA): 相手」から拾う
    waitFor: (() => { const m = ((p["説明"]?.rich_text ?? []).map((t) => t.plain_text).join("")).match(/^待ち \([^)]*\): (.+)$/m); return m ? m[1].trim().slice(0, 60) : null; })(),
    // 繰越回数 (Bullet Journal の Migration, 2026-10-06): 棚卸しが書く「[棚卸し滞留 繰越N回 …]」から
    carry: (() => { const m = ((p["説明"]?.rich_text ?? []).map((t) => t.plain_text).join("")).match(/\[棚卸し滞留 繰越(\d+)回/); return m ? +m[1] : 0; })(),
  };
  if (typeof classifyEntry === "function") t.entry = classifyEntry(t).entry;
  return t;
}

async function getTask(env, id) {
  return pageToTask(await notion(env, `/pages/${id}`));
}

/**
 * 完了・見送り・重複の直後に見直す関連タスク (2026-11-17, docs/rules.md §5-4)。自動では触らず、候補を返すだけ。
 * parents: 未完了の親と、残る未完了の子の数 (allChildrenDone=true なら親も閉じられる)
 * openChildren: 閉じたタスクに残っている未完了の子 / siblings: 同じ親の未完了の子 / sameProject: 同じ PJ の未完了 (上の 3 つと重ならないもの)
 */
const RELATED_MAX = 15;
async function relatedOnClose(env, t, id) {
  const k = (x) => String(x).replace(/-/g, "");
  const self = k(id);
  const brief = (x) => ({ id: x.id, name: x.name, status: x.status, start: x.start, due: x.due });
  const read = (ids) => Promise.all(ids.slice(0, RELATED_MAX).map((x) => getTask(env, x).catch(() => null))).then((a) => a.filter(Boolean));
  const [parents, children] = await Promise.all([read(t.parentIds), read(t.childIds ?? [])]);
  const parentsOut = [], siblings = [];
  for (const p of parents) {
    if (p.done) continue;
    const open = (await read(p.childIds ?? [])).filter((s) => k(s.id) !== self && !s.done);
    parentsOut.push({ ...brief(p), openChildren: open.length, allChildrenDone: open.length === 0 });
    siblings.push(...open.map(brief));
  }
  let sameProject = [];
  if (t.projectIds.length) {
    try {
      const r = await notion(env, `/data_sources/${env.TASKS_DATA_SOURCE_ID}/query`, { method: "POST",
        body: JSON.stringify({ filter: { property: "関連プロジェクト", relation: { contains: t.projectIds[0] } }, page_size: 100 }) });
      const seen = new Set([self, ...t.parentIds.map(k), ...siblings.map((s) => k(s.id)), ...children.map((c) => k(c.id))]);
      sameProject = (r.results ?? []).map(pageToTask).filter((x) => !x.done && !seen.has(k(x.id))).slice(0, RELATED_MAX).map(brief);
    } catch (e) { /* PJ が読めなくても親子は返す */ }
  }
  return { parents: parentsOut, openChildren: children.filter((c) => !c.done).map(brief), siblings, sameProject };
}

/**
 * 順送り実行のチェーン: id の未完了の先行タスクを再帰的に辿り、先行が先になる順 (トポロジカル順) で返す。
 * 完了済みの先行は飛ばす。深さ上限 10、循環は cycle=true で知らせる。設計: Notion「⏭️ 先行タスク（依存）の設計」§3-3
 */
async function resolveChain(env, id) {
  const order = [], seen = new Set(), stack = new Set();
  let cycle = false, truncated = false;
  // D1 では 1 件ずつ SQL で引く (全件スナップショットを組まない)。D1 に無い先行は飛ばす (2026-11-04)
  const load = env.DATA_BACKEND === "d1" ? async (tid) => { const pg = await d1Task(env, tid); return pg ? pageToTask(pg) : null; } : (tid) => getTask(env, tid);
  async function visit(tid, depth) {
    if (seen.has(tid)) return;
    if (stack.has(tid)) { cycle = true; return; }
    if (depth > 10) { truncated = true; return; }
    stack.add(tid);
    const t = await load(tid);
    if (t && !t.done) {
      // 並列の先行は 期日→優先度 の順 (作成順は API から取れないので名前で安定化)
      const preds = (await Promise.all(t.predIds.map((pid) => load(pid)))).filter(Boolean);
      preds.sort((a, b) => (a.due ?? "9999") < (b.due ?? "9999") ? -1 : (a.due ?? "9999") > (b.due ?? "9999") ? 1 : (a.priority ?? "p9") < (b.priority ?? "p9") ? -1 : 0);
      for (const p of preds) if (!p.done) await visit(p.id, depth + 1);
      if (tid !== id) order.push(t);
    }
    stack.delete(tid); seen.add(tid);
  }
  await visit(id, 0);
  return { chain: order, cycle, truncated };
}

// 📁 Projects の id→名前。一覧のたびに引かないよう isolate 内で 5 分キャッシュする
// 各 DB のデータソース ID は wrangler.toml の [vars] (PROJECTS_DATA_SOURCE_ID / ROLES_DATA_SOURCE_ID / DECISIONS_DATA_SOURCE_ID / HABITS_DATA_SOURCE_ID / HABIT_LOG_DATA_SOURCE_ID)
const PROJECT_CLOSED = ["完了", "アーカイブ"];
const RT_TEXT = (p) => (p?.rich_text ?? []).map((t) => t.plain_text).join("");
// 小さな DB (Projects・Roles) は全タスクを含むスナップショットを組まず、その DB の行だけを SQL で読む (2026-11-06: スナップショットの組み直しで /api/projects・/api/review が約20秒かかっていた)。
// 失敗したら従来どおり notion() 経由。url は loadState と同じ形に揃える
async function smallCollection(env, dsId, pageSize = 100) {
  if (env.DATA_BACKEND === "d1" && env.DB) {
    try {
      const ds = String(dsId || "").replace(/-/g, "").toLowerCase();
      const r = await env.DB.prepare("SELECT id,payload FROM entities WHERE ds=? AND COALESCE(json_extract(payload,'$.archived'),0)=0 AND COALESCE(json_extract(payload,'$.in_trash'),0)=0 ORDER BY rowid").bind(ds).all();
      const results = (r.results || []).map((x) => { const pg = JSON.parse(x.payload); pg.url = (env.KAIROS_ORIGIN || "") + "/?page=" + x.id; return pg; });
      if (results.length) return { results, has_more: false, next_cursor: null };
    } catch (e) { /* 従来の経路へ */ }
  }
  return notion(env, `/data_sources/${dsId}/query`, { method: "POST", body: JSON.stringify({ page_size: pageSize }) });
}
let projectCache = { at: 0, map: new Map(), rows: [] };
// Phase B (2026-10-06): 名前だけでなく 対応ゴール／完了条件／ステータス／役割 も一緒に持つ。Kairos が書き換えるのは ステータス だけ (設計ページ §3)
async function projectsAll(env) {
  if (Date.now() - projectCache.at < 5 * 60_000 && projectCache.map.size) return projectCache;
  const map = new Map(), rows = [];
  let cursor;
  do {
    const r = cursor ? await notion(env, `/data_sources/${env.PROJECTS_DATA_SOURCE_ID}/query`, {
      method: "POST",
      body: JSON.stringify({ page_size: 100, start_cursor: cursor }),
    }) : await smallCollection(env, env.PROJECTS_DATA_SOURCE_ID);
    for (const pg of r.results ?? []) {
      const p = pg.properties ?? {};
      const name = (p["名前"]?.title ?? []).map((t) => t.plain_text).join("");
      const icon = pg.icon?.type === "emoji" ? pg.icon.emoji + " " : "";
      map.set(pg.id, icon + name);
      rows.push({
        id: pg.id, name, label: icon + name, url: pg.url,
        status: p["ステータス"]?.status?.name ?? null,
        goal: RT_TEXT(p["対応ゴール"]).trim() || null,
        cond: RT_TEXT(p["完了条件"]).trim() || null,
        roleIds: (p["役割"]?.relation ?? []).map((r) => r.id),
        theme: p["テーマ"]?.select?.name ?? null,
      });
    }
    cursor = r.has_more ? r.next_cursor : undefined;
  } while (cursor);
  projectCache = { at: Date.now(), map, rows };
  return projectCache;
}
async function projectNames(env) { return (await projectsAll(env)).map; }

// 📁 PJ別の見出し用 (Phase B-7/8): 進行中の PJ ごとに 完了／未完了 の件数、最後に完了したタスク、クローズ候補かどうか。
// クローズ候補 ＝ 未完了 0 件 かつ 完了 1 件以上 (完了条件の充足は人が見る)。止まっている ＝ 未完了 0 件 かつ 完了 0 件、または 対応ゴール 未記入
let projStatCache = { at: 0, data: null };
// PJ ごとの件数を D1 に集計させる (2026-11-06: 全タスクを JS に読み込んで数えると /api/projects が約20秒かかり PJ別 が開けなかった)。
// 失敗したら null を返し、呼び出し側が従来の全件走査に戻る。完了=チェックボックス、完了日が無ければ最終更新で「最後の完了」を決める
let statsDiag = { via: null, err: null, ms: null };
async function projectStatsSql(env, active) {
  if (env.DATA_BACKEND !== "d1" || !env.DB) { statsDiag = { via: "scan", err: "no d1", ms: null }; return null; }
  const t0 = Date.now();
  const clean = (x) => String(x || "").replace(/-/g, "").toLowerCase();
  const CB = `json_extract(e.payload,'$.properties."完了".checkbox')`;
  const LIVE = `e.collection='tasks' AND COALESCE(json_extract(e.payload,'$.archived'),0)=0 AND COALESCE(json_extract(e.payload,'$.in_trash'),0)=0`;
  try {
    const [cnt, last] = await env.DB.batch([
      env.DB.prepare(`SELECT l.to_id AS pj,
          SUM(CASE WHEN ${CB}=1 THEN 1 ELSE 0 END) AS done,
          SUM(CASE WHEN ${CB}=0 THEN 1 ELSE 0 END) AS open,
          SUM(CASE WHEN ${CB}=0 AND (EXISTS(SELECT 1 FROM entity_links x WHERE x.from_id=e.id AND x.prop IN ('先行タスク','後続タスク'))
                                   OR EXISTS(SELECT 1 FROM entity_links y WHERE y.to_id=e.id AND y.prop='先行タスク')) THEN 1 ELSE 0 END) AS linked
        FROM entity_links l JOIN entities e ON e.id=l.from_id
        WHERE l.prop='関連プロジェクト' AND ${LIVE} GROUP BY l.to_id`),
      env.DB.prepare(`SELECT pj, name, at FROM (
          SELECT l.to_id AS pj,
            (SELECT group_concat(json_extract(j.value,'$.plain_text'),'') FROM json_each(e.payload,'$.properties."名前".title') j) AS name,
            COALESCE(json_extract(e.payload,'$.properties."完了日".date.start'), json_extract(e.payload,'$.last_edited_time'), '') AS at,
            ROW_NUMBER() OVER (PARTITION BY l.to_id ORDER BY COALESCE(json_extract(e.payload,'$.properties."完了日".date.start'), json_extract(e.payload,'$.last_edited_time'), '') DESC) AS rn
          FROM entity_links l JOIN entities e ON e.id=l.from_id
          WHERE l.prop='関連プロジェクト' AND ${LIVE} AND ${CB}=1) WHERE rn=1`),
    ]);
    const byPj = new Map((cnt.results || []).map((r) => [r.pj, r]));
    const lastBy = new Map((last.results || []).map((r) => [r.pj, r]));
    statsDiag = { via: "sql", err: null, ms: Date.now() - t0 };
    return new Map(active.map((p) => {
      const c = byPj.get(clean(p.id)) || {}, l = lastBy.get(clean(p.id));
      return [p.id, { done: c.done || 0, open: c.open || 0, linked: c.linked || 0, lastDone: l ? l.name || null : null, lastDoneAt: l ? String(l.at || "") : "" }];
    }));
  } catch (e) { statsDiag = { via: "scan", err: String(e && e.message || e).slice(0, 300), ms: Date.now() - t0 }; return null; }
}
async function projectsInfo(env) {
  if (Date.now() - projStatCache.at < 2 * 60_000 && projStatCache.data) return projStatCache.data;
  const { rows } = await projectsAll(env);
  const active = rows.filter((p) => !PROJECT_CLOSED.includes(p.status));
  const stat = new Map(active.map((p) => [p.id, { done: 0, open: 0, linked: 0, lastDone: null, lastDoneAt: "" }]));
  const fast = await projectStatsSql(env, active);
  if (fast) { for (const [id, v] of fast) stat.set(id, v); } else {
  async function scan(filter, onPage) {
    let cursor, pages = 0;
    do {
      const r = await notion(env, `/data_sources/${env.TASKS_DATA_SOURCE_ID}/query`, {
        method: "POST",
        body: JSON.stringify({ filter, page_size: 100, ...(cursor ? { start_cursor: cursor } : {}) }),
      });
      for (const pg of r.results ?? []) onPage(pg);
      cursor = r.has_more ? r.next_cursor : undefined;
    } while (cursor && ++pages < 12);
  }
  const HAS_PJ = { property: "関連プロジェクト", relation: { is_not_empty: true } };
  await Promise.all([
    scan({ and: [NOT_DONE, HAS_PJ] }, (pg) => {
      // linked = 先行か後続が付いている未完了の数 (2026-10-07: 依存の洗い出し漏れを PJ 見出しで見せる)
      const hasDep = (pg.properties?.["先行タスク"]?.relation ?? []).length > 0 || (pg.properties?.["後続タスク"]?.relation ?? []).length > 0;
      for (const r of pg.properties?.["関連プロジェクト"]?.relation ?? []) { const s = stat.get(r.id); if (s) { s.open++; if (hasDep) s.linked++; } }
    }),
    scan({ and: [{ property: "完了", checkbox: { equals: true } }, HAS_PJ] }, (pg) => {
      const at = pg.properties?.["完了日"]?.date?.start ?? pg.last_edited_time ?? "";
      const name = (pg.properties?.["名前"]?.title ?? []).map((t) => t.plain_text).join("");
      for (const r of pg.properties?.["関連プロジェクト"]?.relation ?? []) { const s = stat.get(r.id); if (!s) continue; s.done++; if (at > s.lastDoneAt) { s.lastDoneAt = at; s.lastDone = name; } }
    }),
  ]);
  }
  const roleNames = await rolesNames(env).catch(() => new Map());
  const data = active.map((p) => {
    const s = stat.get(p.id);
    return {
      ...p, done: s.done, open: s.open, lastDone: s.lastDone, lastDoneAt: s.lastDoneAt.slice(0, 10) || null,
      roles: p.roleIds.map((id) => roleNames.get(id)).filter(Boolean),
      closable: s.open === 0 && s.done > 0,
      stalled: s.open === 0 && s.done === 0,
      linked: s.linked,
      unordered: s.open >= 3 && s.linked === 0, // 未完了 3 件以上なのに依存が 1 本も無い ＝ 順番が整理されていない (2026-10-07)
    };
  });
  projStatCache = { at: Date.now(), data };
  return data;
}

// 🧭 Roles (Phase B-6): id→名前 と、役割ごとの ミッション／Q2／今週の目標。小さい DB なので毎回引く (キャッシュ 2 分)
let rolesCache = { at: 0, rows: [] };
async function rolesAll(env) {
  if (Date.now() - rolesCache.at < 2 * 60_000 && rolesCache.rows.length) return rolesCache.rows;
  const r = await smallCollection(env, env.ROLES_DATA_SOURCE_ID, 50);
  const rows = (r.results ?? []).map((pg) => {
    const p = pg.properties ?? {};
    return {
      id: pg.id, url: pg.url,
      name: (p["名前"]?.title ?? []).map((t) => t.plain_text).join(""),
      icon: pg.icon?.type === "emoji" ? pg.icon.emoji : null,
      mission: RT_TEXT(p["ミッション"]).trim() || null,
      q2: RT_TEXT(p["Q2テーマ"]).trim() || null,
      yearGoal: RT_TEXT(p["今年のゴール"]).trim() || null,
      weekGoalRaw: RT_TEXT(p["今週の目標"]).trim() || null,
      projectIds: (p["プロジェクト"]?.relation ?? []).map((r) => r.id),
    };
  });
  rolesCache = { at: Date.now(), rows };
  return rows;
}
async function rolesNames(env) { return new Map((await rolesAll(env)).map((r) => [r.id, r.name])); }
// 今週の目標 の書式 (週次レビュー規約):「〜M/D：<タスク名> → Tasks <page_id>」。Kairos はこの書式で書き、この書式だけ読む
// 実際の列は「〜10/11：<名> → Tasks <id>。（週次レビューの補足…）」と続くので、id までを拾って補足は無視する
const WEEK_GOAL_RE = /(?:〜|~|～)?\s*(\d{1,2}\/\d{1,2})?\s*[：:]?\s*(.+?)\s*→\s*Tasks\s+([0-9a-f]{32}|[0-9a-f-]{36})/;
function weekEndJst() { // 今週の日曜 (JST)。日曜なら今日
  const d = new Date(Date.now() + 9 * 3600_000); const dow = d.getUTCDay();
  d.setUTCDate(d.getUTCDate() + ((7 - dow) % 7));
  return `${d.getUTCMonth() + 1}/${d.getUTCDate()}`;
}
async function rolesInfo(env) {
  const [roles, projects, todays, opens] = await Promise.all([rolesAll(env), projectsInfo(env), listTasks(env, "today").catch(() => []), listTasks(env, "project").catch(() => [])]);
  const today = todayJst();
  const byRole = new Map(roles.map((r) => [r.id, { pj: 0, today: 0, candidates: [] }]));
  const roleOfProject = new Map();
  for (const p of projects) { for (const rid of p.roleIds) { roleOfProject.set(p.id, rid); const b = byRole.get(rid); if (b) b.pj++; } }
  const rolesOf = (t) => new Set(t.projectIds.map((pid) => roleOfProject.get(pid)).filter(Boolean));
  for (const t of todays) for (const rid of rolesOf(t)) { const b = byRole.get(rid); if (b) b.today++; }
  // 今週の石の候補: その役割の PJ に属する未完了を 期日順 に 10 件まで (選ぶ画面用)
  opens.sort((a, b) => (a.due ?? "9999") < (b.due ?? "9999") ? -1 : 1);
  for (const t of opens) if (!t.done && !t.aiForeign && !t.mitForeign) for (const rid of rolesOf(t)) { const b = byRole.get(rid); if (b && b.candidates.length < 10) b.candidates.push({ id: t.id, name: t.name, due: t.due, icon: t.icon, project: t.project }); }
  const out = await Promise.all(roles.map(async (r) => {
    const b = byRole.get(r.id);
    let stone = null;
    const m = r.weekGoalRaw ? r.weekGoalRaw.match(WEEK_GOAL_RE) : null;
    if (m) {
      stone = { until: m[1] || null, name: m[2], taskId: m[3], state: "unknown" };
      try { const t = await getTask(env, m[3]); stone.name = t.name; stone.url = t.url; stone.state = t.done ? "done" : t.status === "進行中" || t.status === "人対応" ? "doing" : "todo"; stone.due = t.due; stone.icon = t.icon; } catch (e) { /* 消えたタスク */ }
    } else if (r.weekGoalRaw) stone = { name: r.weekGoalRaw.slice(0, 80), taskId: null, state: "text" }; // 書式外の自由文はそのまま見せる
    // 役割→PJ のツリー (C-11c, 2026-10-06): 進行中 PJ の一覧と件数。タップで PJ のつながりへ
    const pjs = projects.filter((p) => p.roleIds.includes(r.id)).map((p) => ({ id: p.id, label: p.label, status: p.status, open: p.open, done: p.done, closable: p.closable, stalled: p.stalled }))
      .sort((a, b) => (b.open - a.open) || a.label.localeCompare(b.label));
    return { id: r.id, url: r.url, name: r.name, icon: r.icon, mission: r.mission, q2: r.q2, yearGoal: r.yearGoal, stone, pj: b.pj, today: b.today, candidates: b.candidates, projects: pjs };
  }));
  const stones = out.filter((r) => r.stone && r.stone.taskId);
  const summary = { total: stones.length, done: stones.filter((r) => r.stone.state === "done").length, doing: stones.filter((r) => r.stone.state === "doing").length, todo: stones.filter((r) => r.stone.state === "todo").length };
  return { today, weekEnd: weekEndJst(), roles: out, summary, dsUrl: env.DATA_BACKEND === "d1" ? env.KAIROS_ORIGIN + "/?view=roles" : `collection://${env.ROLES_DATA_SOURCE_ID}` };
}
// 今週の石を置く／外す。Kairos が Roles に書く唯一の列 (設計 §3)
async function setRoleGoal(env, roleId, taskId) {
  let text = "";
  if (taskId) {
    const t = await getTask(env, taskId);
    // 前の石を補足として残す (週次レビューの書き方に合わせる)。長い補足は 80 字で切る
    const prev = (await rolesAll(env)).find((r) => r.id === roleId || r.id.replace(/-/g, "") === roleId.replace(/-/g, ""))?.weekGoalRaw;
    const pm = prev ? prev.match(WEEK_GOAL_RE) : null;
    // 書式外の自由文 (「置かない週」の決定など) も消さずに補足へ残す (2026-11-15: 追加欄から石を置くと自由文が消えていた)
    const prevNote = pm ? `。前の石「${pm[2].slice(0, 40)}」${pm[3]}` : prev ? `。前の目標「${prev.slice(0, 80)}」` : "";
    text = `〜${weekEndJst()}：${t.name} → Tasks ${t.id}。（${todayJst()} Kairos で指名${prevNote}）`;
  }
  const pg = await notion(env, `/pages/${roleId}`, { method: "PATCH", body: JSON.stringify({ properties: { "今週の目標": { rich_text: text ? [{ text: { content: text.slice(0, 1900) } }] : [] } } }) });
  rolesCache.at = 0;
  return { id: pg.id, weekGoalRaw: text || null };
}
// 🔗 1 タスク中心の 3 列 (C-11a, 2026-10-06): 先行 → 本タスク → 後続。完了済みも薄く出す
async function taskGraph(env, id) {
  const t = await getTask(env, id);
  const [preds, succs] = await Promise.all([
    Promise.all(t.predIds.slice(0, 12).map((pid) => getTask(env, pid).catch(() => null))),
    Promise.all(t.succIds.slice(0, 12).map((sid) => getTask(env, sid).catch(() => null))),
  ]);
  const names = await projectNames(env).catch(() => new Map());
  const fill = (x) => { x.project = x.projectIds.map((pid) => names.get(pid)).filter(Boolean).join(" / ") || null; return x; };
  fill(t); preds.filter(Boolean).forEach(fill); succs.filter(Boolean).forEach(fill);
  const roleNames = await rolesNames(env).catch(() => new Map());
  const { rows } = await projectsAll(env).catch(() => ({ rows: [] }));
  const pj = rows.find((p) => t.projectIds.map((x) => x.replace(/-/g, "")).includes(p.id.replace(/-/g, "")));
  return { today: todayJst(), task: t, preds: preds.filter(Boolean), succs: succs.filter(Boolean),
    project: pj ? { id: pj.id, label: pj.label } : null, roles: pj ? pj.roleIds.map((r) => roleNames.get(r)).filter(Boolean) : [] };
}

// 🔁 Habits の手動申告 (C-9 の残り, 2026-10-06): 計測方法が 手動／半自動 で 状態が 有効／定着済み の習慣のうち、まだ今日 (週N は今週) の記録が無いもの
function weekStartJst() { const d = new Date(Date.now() + 9 * 3600_000); const dow = (d.getUTCDay() + 6) % 7; d.setUTCDate(d.getUTCDate() - dow); return d.toISOString().slice(0, 10); }
function monthStartJst() { return new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 8) + "01"; }
async function habitsDue(env) {
  const today = todayJst(), sunday = new Date(Date.now() + 9 * 3600_000).getUTCDay() === 0;
  const r = await notion(env, `/data_sources/${env.HABITS_DATA_SOURCE_ID}/query`, { method: "POST", body: JSON.stringify({
    filter: { and: [{ or: [{ property: "計測方法", select: { equals: "手動" } }, { property: "計測方法", select: { equals: "半自動" } }] }, { or: [{ property: "状態", select: { equals: "有効" } }, { property: "状態", select: { equals: "定着済み" } }] }] }, page_size: 50 }) });
  const habits = (r.results ?? []).map((pg) => { const p = pg.properties ?? {}; return { id: pg.id, url: pg.url, name: (p["名前"]?.title ?? []).map((t) => t.plain_text).join(""), freq: p["頻度"]?.select?.name ?? "毎日", rule: RT_TEXT(p["判定ルール"]).slice(0, 120), keys: RT_TEXT(p["判定キーワード"]).split(/[,、\n]/).map((x) => x.trim()).filter(Boolean), roleIds: (p["役割"]?.relation ?? []).map((x) => x.id) }; });
  if (!habits.length) return [];
  const logs = await notion(env, `/data_sources/${env.HABIT_LOG_DATA_SOURCE_ID}/query`, { method: "POST", body: JSON.stringify({ filter: { property: "日付", date: { on_or_after: monthStartJst() < weekStartJst() ? monthStartJst() : weekStartJst() } }, page_size: 100 }) }).catch(() => ({ results: [] }));
  const logged = new Map(); // habitId → [dates]
  for (const pg of logs.results ?? []) { const d = (pg.properties?.["日付"]?.date?.start ?? "").slice(0, 10); for (const h of pg.properties?.["習慣"]?.relation ?? []) { const k = h.id.replace(/-/g, ""); (logged.get(k) || logged.set(k, []).get(k)).push(d); } }
  const roleNames = await rolesNames(env).catch(() => new Map());
  const due = habits.filter((h) => {
    const ds = logged.get(h.id.replace(/-/g, "")) || [];
    if (h.freq === "毎日") return !ds.includes(today);
    if (h.freq === "月1") return sunday && !ds.some((d) => d >= monthStartJst()); // 月1 は今月まだ記録が無ければ日曜に聞く
    return sunday && !ds.some((d) => d >= weekStartJst()); // 週N・毎週日曜 は日曜にまとめて聞く
  });
  // 判定キーワード がある習慣は Tasks の完了から機械判定する (2026-10-11 利用者の報告「達成しても見直しから消えない」)。
  // 名前にキーワードを含む、または「ラベル:X」でラベル X が付いた完了タスクが、毎日なら今日 1 件、週N なら今週 N 件あれば達成 → Habit Log に kairos で 1 行書き、問いには出さない
  const keyed = due.filter((h) => h.keys.length);
  if (keyed.length) {
    try {
      const done = await notion(env, `/data_sources/${env.TASKS_DATA_SOURCE_ID}/query`, { method: "POST", body: JSON.stringify({
        filter: { and: [{ property: "完了", checkbox: { equals: true } }, { property: "完了日", date: { on_or_after: weekStartJst() } }] }, page_size: 100 }) });
      const rows = (done.results ?? []).map((pg) => ({ name: (pg.properties?.["名前"]?.title ?? []).map((t) => t.plain_text).join(""), labels: (pg.properties?.["ラベル"]?.multi_select ?? []).map((o) => o.name), at: (pg.properties?.["完了日"]?.date?.start ?? "").slice(0, 10) }));
      for (const h of keyed) {
        const since = h.freq === "毎日" ? today : weekStartJst();
        const need = h.freq === "毎日" ? 1 : Number((h.freq.match(/週(\d)/) || [])[1] || 1);
        const hit = rows.filter((t) => t.at >= since && h.keys.some((k) => k.startsWith("ラベル:") ? t.labels.includes(k.slice(4)) : t.name.includes(k)));
        if (hit.length >= need) {
          h.auto = true;
          await habitLog(env, h.id, true, `Kairos 自動判定: ${hit.slice(0, 3).map((t) => t.name).join("／")}`, "kairos").catch(() => {});
        }
      }
    } catch (e) { /* Tasks が引けなければ従来どおり聞く */ }
  }
  return due.filter((h) => !h.auto).map((h) => ({ ...h, roles: h.roleIds.map((r) => roleNames.get(r)).filter(Boolean) }));
}
// 🔁 習慣トラッカー (2026-11-05): 習慣の一覧と、直近 3 週 (月曜起算) の Habit Log。読むだけ。判定は書かない (書くのは各 Worker・Dreamtime・手動申告のまま)
async function habitsTracker(env) {
  const today = todayJst(), weekStart = weekStartJst();
  const since = new Date(Date.parse(weekStart + "T00:00:00Z") - 14 * 86400_000).toISOString().slice(0, 10);
  const hr = await notion(env, `/data_sources/${env.HABITS_DATA_SOURCE_ID}/query`, { method: "POST", body: JSON.stringify({ page_size: 100 }) });
  const roleNames = await rolesNames(env).catch(() => new Map());
  const habits = (hr.results ?? []).filter((pg) => !pg.archived && !pg.in_trash).map((pg) => { const p = pg.properties ?? {}; return {
    id: pg.id, icon: pg.icon?.type === "emoji" ? pg.icon.emoji : null, name: (p["名前"]?.title ?? []).map((t) => t.plain_text).join(""),
    freq: p["頻度"]?.select?.name ?? null, method: p["計測方法"]?.select?.name ?? null, state: p["状態"]?.select?.name ?? null,
    rule: RT_TEXT(p["判定ルール"]).slice(0, 400), source: RT_TEXT(p["データ源"]).slice(0, 240),
    roles: (p["役割"]?.relation ?? []).map((x) => roleNames.get(x.id)).filter(Boolean), logs: [] }; });
  const byId = new Map(habits.map((h) => [h.id.replace(/-/g, ""), h]));
  let cursor;
  do {
    const r = await notion(env, `/data_sources/${env.HABIT_LOG_DATA_SOURCE_ID}/query`, { method: "POST", body: JSON.stringify({ filter: { property: "日付", date: { on_or_after: since } }, page_size: 100, ...(cursor ? { start_cursor: cursor } : {}) }) });
    for (const pg of r.results ?? []) {
      const p = pg.properties ?? {}, date = (p["日付"]?.date?.start ?? "").slice(0, 10); if (!date) continue;
      const row = { id: pg.id, date, done: !!p["達成"]?.checkbox, value: p["値"]?.number ?? null, memo: RT_TEXT(p["メモ"]).slice(0, 160), src: p["取得元"]?.select?.name ?? null };
      for (const x of p["習慣"]?.relation ?? []) { const h = byId.get(x.id.replace(/-/g, "")); if (h) h.logs.push(row); }
    }
    cursor = r.has_more ? r.next_cursor : undefined;
  } while (cursor);
  for (const h of habits) h.logs.sort((a, b) => a.date.localeCompare(b.date));
  return { today, weekStart, since, habits };
}
// 習慣の記録の取り消し (↩): 行をごみ箱へ。ごみ箱に入れられない保存先なら 達成 を外す
async function habitLogUndo(env, logId) {
  try { await notion(env, `/pages/${logId}`, { method: "PATCH", body: JSON.stringify({ in_trash: true }) }); return { id: logId, trashed: true }; }
  catch (e) { await notion(env, `/pages/${logId}`, { method: "PATCH", body: JSON.stringify({ properties: { "達成": { checkbox: false } } }) }); return { id: logId, trashed: false }; }
}
async function habitLog(env, habitId, done, note, source = "manual") {
  const today = todayJst();
  const h = await notion(env, `/pages/${habitId}`);
  const name = (h.properties?.["名前"]?.title ?? []).map((t) => t.plain_text).join("");
  const page = await notion(env, "/pages", { method: "POST", body: JSON.stringify({
    parent: { type: "data_source_id", data_source_id: env.HABIT_LOG_DATA_SOURCE_ID },
    properties: { "名前": { title: [{ text: { content: `${today} ${name}` } }] }, "日付": { date: { start: today } }, "習慣": { relation: [{ id: habitId }] },
      "達成": { checkbox: !!done }, "取得元": { select: { name: source } }, ...(note ? { "メモ": { rich_text: [{ text: { content: note.slice(0, 300) } }] } } : {}) } }) });
  return { id: page.id, name, done: !!done };
}

// 📍 今の居場所 (2026-10-12): 位置受信 Worker が書き換える Notion ページ (区分: 自宅／職場／伊豆／外出、最終受信) を読む。Kairos の「いまの状況」の場所の出どころ。
// PRESENCE_PAGE_ID が無ければ null (画面は曜日・時刻の推定に落ちる)。最終受信が 3 時間より古ければ stale
let whereCache = { at: 0, data: null };
async function whereNow(env) {
  if (!env.PRESENCE_PAGE_ID) return { place: null, source: "none" };
  if (Date.now() - whereCache.at < 60_000 && whereCache.data) return whereCache.data;
  const pg = await notion(env, `/pages/${env.PRESENCE_PAGE_ID}`);
  const p = pg.properties ?? {};
  const place = p["区分"]?.select?.name ?? null, at = p["最終受信"]?.date?.start ?? null, since = p["変化時刻"]?.date?.start ?? null;
  const stale = !at || Date.now() - Date.parse(at) > 3 * 3600_000;
  const data = { place, at, since, stale, source: "presence" };
  whereCache = { at: Date.now(), data };
  return data;
}

// 🧭 象限 (C-10, 2026-10-06): コヴィー／アイゼンハワーの 重要×緊急。緊急＝期日が 3 日以内 (期限切れ含む)。重要＝⭐今日の3つ・今週の石・優先度 p1/p2
async function quadrant(env) {
  const today = todayJst();
  const [opens, roles] = await Promise.all([listTasks(env, "project").catch(() => []), rolesAll(env).catch(() => [])]);
  // PJ に属さない未完了も拾う (「project」ビューは PJ ありだけ)
  const extra = await notion(env, `/data_sources/${env.TASKS_DATA_SOURCE_ID}/query`, { method: "POST", body: JSON.stringify({
    filter: { and: [NOT_DONE, { property: "関連プロジェクト", relation: { is_empty: true } }] }, page_size: 100 }) }).catch(() => ({ results: [] }));
  const names = await projectNames(env).catch(() => new Map());
  const all = opens.concat((extra.results ?? []).map(pageToTask).map((t) => { t.project = null; return t; }));
  const stones = new Set(roles.map((r) => (r.weekGoalRaw || "").match(WEEK_GOAL_RE)?.[3]).filter(Boolean).map((x) => x.replace(/-/g, "")));
  const lim = (() => { const d = new Date(today + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() + 3); return d.toISOString().slice(0, 10); })();
  const q = { q1: [], q2: [], q3: [], q4: [] };
  for (const t of all) {
    if (t.owner || t.done || t.status === "待ち") continue;
    if (t.start && t.start > today) continue; // 待機中は象限に出さない
    const urgent = !!t.due && t.due <= lim;
    const stone = stones.has(t.id.replace(/-/g, ""));
    const important = t.mit || stone || t.priority === "p1" || t.priority === "p2";
    if (!urgent && !important && !t.due) continue; // 日付なし・印なしは Q4 でもなく「未整理」。数だけ返す
    t.stone = stone;
    (urgent ? (important ? q.q1 : q.q3) : (important ? q.q2 : q.q4)).push(t);
  }
  const byDue = (a, b) => ((a.due ?? "9999") + a.name).localeCompare((b.due ?? "9999") + b.name);
  for (const k of Object.keys(q)) q[k].sort(byDue);
  const unsorted = all.filter((t) => !t.owner && !t.done && t.status !== "待ち" && !(t.start && t.start > today) && !t.due && !t.mit && !stones.has(t.id.replace(/-/g, "")) && t.priority !== "p1" && t.priority !== "p2").length;
  return { today, limit: lim, ...q, unsorted, rule: "緊急＝期日 3 日以内（期限切れ含む）／重要＝⭐今日の3つ・今週の石・p1/p2" };
}

// 🔗 PJ の依存 (Phase C-11, 2026-10-06): PJ のタスクを先行→後続の順 (トポロジカル順) に並べ、辺と日付の矛盾を返す。
// 画面側が幅で ガント (700px 以上) / 依存順タイムライン (未満) に描き分ける。矛盾 = 後続の期日 < 先行の期日
async function projectDeps(env, projectId) {
  const { rows } = await projectsAll(env);
  const p = rows.find((r) => r.id.replace(/-/g, "") === projectId.replace(/-/g, ""));
  if (!p) throw new Error("project not found");
  const out = [];
  let cursor;
  do {
    const r = await notion(env, `/data_sources/${env.TASKS_DATA_SOURCE_ID}/query`, {
      method: "POST",
      body: JSON.stringify({ filter: { property: "関連プロジェクト", relation: { contains: p.id } }, sorts: [{ property: "期日", direction: "ascending" }], page_size: 100, ...(cursor ? { start_cursor: cursor } : {}) }),
    });
    for (const pg of r.results ?? []) out.push(pageToTask(pg));
    cursor = r.has_more ? r.next_cursor : undefined;
  } while (cursor && out.length < 200);
  const byId = new Map(out.map((t) => [t.id.replace(/-/g, ""), t]));
  const key = (id) => id.replace(/-/g, "");
  // 辺: PJ 内の先行→後続だけ。PJ 外の先行は件数だけ持つ
  const edges = [];
  for (const t of out) {
    t.predsIn = []; t.predsOut = 0;
    for (const pid of t.predIds) { const pr = byId.get(key(pid)); if (pr) { t.predsIn.push(pr.id); edges.push({ from: pr.id, to: t.id, bad: !!(pr.due && t.due && t.due < pr.due), predDone: pr.done }); } else t.predsOut++; }
  }
  // トポロジカル順 (Kahn)。同順位は 期日→開始日→名前。循環は残りをそのまま末尾に
  const indeg = new Map(out.map((t) => [t.id, t.predsIn.length]));
  const succs = new Map(out.map((t) => [t.id, []]));
  for (const e of edges) succs.get(e.from).push(e.to);
  const cmp = (a, b) => ((a.due ?? "9999") + (a.start ?? "9999") + a.name).localeCompare((b.due ?? "9999") + (b.start ?? "9999") + b.name);
  let ready = out.filter((t) => indeg.get(t.id) === 0).sort(cmp);
  const order = [], seen = new Set();
  while (ready.length) {
    const t = ready.shift(); order.push(t); seen.add(t.id);
    const next = [];
    for (const sid of succs.get(t.id)) { indeg.set(sid, indeg.get(sid) - 1); if (indeg.get(sid) === 0) next.push(byId.get(key(sid))); }
    ready = ready.concat(next).sort(cmp);
  }
  const cycle = out.filter((t) => !seen.has(t.id));
  const tasks = order.concat(cycle.sort(cmp)).map((t) => ({
    id: t.id, name: t.name, icon: t.icon, url: t.url, done: t.done, status: t.status, due: t.due, start: t.start, startRaw: t.startRaw, priority: t.priority,
    env: t.env, owner: t.owner, blocked: t.blocked, blockedCount: t.blockedCount, predIds: t.predsIn, predsOut: t.predsOut, aiActive: t.aiActive, rawDesc: t.rawDesc, projectIds: t.projectIds, project: p.label,
  }));
  const conflicts = edges.filter((e) => e.bad && !byId.get(key(e.to)).done).map((e) => {
    const a = byId.get(key(e.from)), b = byId.get(key(e.to));
    return { pred: { id: a.id, name: a.name, due: a.due }, succ: { id: b.id, name: b.name, due: b.due } };
  });
  const noPj = 0; // (孤立タスクの件数は一覧側で持つ)
  return { today: todayJst(), project: { id: p.id, name: p.name, label: p.label, goal: p.goal, roles: p.roleIds, url: p.url }, tasks, edges, conflicts, cycle: cycle.length > 0, noPj };
}

// 🗂 見直し (Phase C-9, 2026-10-06): 機械的に作れる問いだけをカードにする。判断理由が要るものは Claude へ逃がす。
// 出す問い: (1) Decisions の未決 (状態≠決着・開始日が来ている)、(2) PJ のクローズ候補、(3) 繰越 3 回以上のタスク、(4) Decisions の検証待ち
const DEC_RT = (p) => (p?.rich_text ?? []).map((t) => t.plain_text).join("");
// 依存案の行 (種別=依存案) の機械行: 結論 に「[deps pred=<id> succ=<id>]」、問い に理由、名前 に「「先」→「後」」。棚卸しの finalize.py が書く書式
function parseDepsRow(p) {
  const s = DEC_RT(p["結論"]);
  const m = s.match(/\[deps pred=([0-9a-f-]{32,36}) succ=([0-9a-f-]{32,36})([^\]]*)\]/);
  if (!m) return null;
  const kv = Object.fromEntries([...m[3].matchAll(/(\w+)=(\S+)/g)].map((x) => [x[1], x[2]]));
  const name = (p["名前"]?.title ?? []).map((t) => t.plain_text).join("");
  const nm = name.match(/^「(.+?)」\s*→\s*「(.+?)」/);
  const D = (x) => (/^\d{4}-\d{2}-\d{2}$/.test(x || "") ? x : null);
  // sstart/sdue (2026-10-07): 結ぶときに後続の 開始日／期日 も一緒に置く提案 (先行の期日より前に始まらないように)
  return { predId: m[1], succId: m[2], predName: nm ? nm[1] : "先行", succName: nm ? nm[2] : "後続", sstart: D(kv.sstart), sdue: D(kv.sdue) };
}
// 日程案の行 (種別=日程案): 結論 に「[dates task=<id> start=YYYY-MM-DD due=YYYY-MM-DD]」(どちらか片方でも可)
function parseDatesRow(p) {
  const m = DEC_RT(p["結論"]).match(/\[dates task=([0-9a-f-]{32,36})([^\]]*)\]/);
  if (!m) return null;
  const kv = Object.fromEntries([...m[2].matchAll(/(\w+)=(\S+)/g)].map((x) => [x[1], x[2]]));
  const D = (x) => (/^\d{4}-\d{2}-\d{2}$/.test(x || "") ? x : null);
  const r = { taskId: m[1], start: D(kv.start), due: D(kv.due) };
  return r.start || r.due ? r : null;
}
// 問いごとの選択肢 (2026-11-02): Decisions の 問い に「[案 着手 推奨] 続ける：体重計を洗面所へ — 理由」の行で書く。
// 効き目は 着手（既定）／棚上げ／やめる。推奨は 1 つ。案の行が無い未決は、人に聞く前に AI が調べて案を書く「下ごしらえ待ち」に回す
// 答え合わせ (検証待ち) も同じ行で書く (2026-11-03): 効き目は 当たり／部分的／外れ／検証不要。案の行が無ければ AI が先に実績を調べる
const OPT_RE = /^\s*[-・*]?\s*\[案(?:\s+(着手|棚上げ|やめる|当たり|部分的|外れ|検証不要))?(\s+推奨)?\]\s*(.+?)\s*$/;
const OPT_EFFECT = { "着手": "着手する", "棚上げ": "棚上げ", "やめる": "削除" };
const VERIFY_EFFECTS = ["当たり", "部分的", "外れ", "検証不要"];
function parseDecisionOpts(text, kind = "decision") {
  const opts = [], rest = [];
  for (const line of String(text || "").split("\n")) {
    const m = line.match(OPT_RE);
    if (!m) { rest.push(line); continue; }
    const [t, ...why] = m[3].split(/\s+[—–]\s+/);
    opts.push({ effect: m[1] || "着手", pri: !!m[2], t: t.trim().slice(0, 60), s: why.join(" — ").trim().slice(0, 80) });
  }
  const fit = (o) => kind === "verify" ? VERIFY_EFFECTS.includes(o.effect) : !VERIFY_EFFECTS.includes(o.effect);
  return { opts: opts.filter(fit).slice(0, 5), body: rest.join("\n").trim() };
}
async function reviewQuestions(env) {
  const today = todayJst();
  const out = [];
  const [projects, decs, verif, carried] = await Promise.all([
    projectsInfo(env).catch(() => []),
    notion(env, `/data_sources/${env.DECISIONS_DATA_SOURCE_ID}/query`, { method: "POST", body: JSON.stringify({
      filter: { and: [{ property: "状態", select: { does_not_equal: "決着" } }, { or: [{ property: "開始日", date: { is_empty: true } }, { property: "開始日", date: { on_or_before: today } }] }] },
      sorts: [{ property: "日付", direction: "ascending" }], page_size: 30 }) }).catch(() => ({ results: [] })),
    notion(env, `/data_sources/${env.DECISIONS_DATA_SOURCE_ID}/query`, { method: "POST", body: JSON.stringify({
      filter: { and: [{ property: "状態", select: { equals: "決着" } }, { property: "検証日", date: { on_or_before: today } }, { property: "検証結果", select: { is_empty: true } }] },
      sorts: [{ property: "検証日", direction: "ascending" }], page_size: 20 }) }).catch(() => ({ results: [] })),
    notion(env, `/data_sources/${env.TASKS_DATA_SOURCE_ID}/query`, { method: "POST", body: JSON.stringify({
      filter: { and: [NOT_DONE, { property: "説明", rich_text: { contains: "[棚卸し滞留 繰越" } }] }, page_size: 50 }) }).catch(() => ({ results: [] })),
  ]);
  const names = await projectNames(env).catch(() => new Map());
  // 依存案・日程案が指すタスクを先にまとめて引く (1 件ずつ await すると件数ぶん直列になる)
  const refIds = new Set();
  for (const pg of decs.results ?? []) { const p = pg.properties ?? {}, kind = p["種別"]?.select?.name;
    if (kind === "依存案") { const d = parseDepsRow(p); if (d) { refIds.add(d.predId); refIds.add(d.succId); } }
    if (kind === "日程案") { const d = parseDatesRow(p); if (d) refIds.add(d.taskId); } }
  const refTasks = new Map(await Promise.all([...refIds].map(async (id) => [id, await getTask(env, id).catch(() => null)])));
  const taskOf = async (id) => refTasks.has(id) ? refTasks.get(id) : getTask(env, id).catch(() => null);
  // (2) PJ クローズ候補 — その場で決着できる
  for (const p of projects.filter((p) => p.closable)) out.push({
    kind: "project-close", db: "Projects", label: "クローズ可否", id: p.id, url: p.url,
    meta: { done: p.done, cond: p.cond || "", lastDone: p.lastDone || "", lastDoneAt: p.lastDoneAt || "", roles: p.roles || [] },
    q: `「${p.name}」のタスクは ${p.done} 件とも完了しています。クローズしますか？`,
    ctx: [["完了条件", p.cond || "未記入"], ["最後の完了", p.lastDone ? `${p.lastDoneAt ? p.lastDoneAt.slice(5).replace("-", "/") + " " : ""}${p.lastDone}` : "—"], ["役割", (p.roles || []).join("・") || "—"]].filter((x) => x[1]),
    options: [{ a: "close", t: "クローズする", s: "Decisions に決着行", pri: true }, { a: "add", t: "まだ続ける", s: "次のアクションを起票" }, { a: "skip", t: "今は決めない", s: "次回また聞く" }],
    name: p.name, projectLabel: p.label,
  });
  // (1) Decisions の未決
  for (const pg of decs.results ?? []) {
    const p = pg.properties ?? {};
    const name = (p["名前"]?.title ?? []).map((t) => t.plain_text).join("");
    if (!name) continue;
    const ai = p["AI推奨"]?.select?.name ?? null;
    const pj = (p["関連プロジェクト"]?.relation ?? []).map((r) => names.get(r.id)).filter(Boolean);
    // (6) 依存案 (2026-10-07): 夜間棚卸しが「A の後に B」を提案した行。結ぶ／結ばない で決着。機械が結ぶとタスクが操作不能 (blocked) になり得るので人が確定する
    if (p["種別"]?.select?.name === "依存案") {
      const d = parseDepsRow(p);
      if (!d) continue;
      const [pt, st] = await Promise.all([taskOf(d.predId), taskOf(d.succId)]);
      if (st && st.predIds.map((x) => x.replace(/-/g, "")).includes(d.predId.replace(/-/g, ""))) continue; // もう結ばれている
      out.push({
        kind: "deps", db: "Decisions", label: "依存の提案", id: pg.id, url: pg.url,
        meta: { pred: { name: pt?.name || d.predName, due: pt?.due || null, start: pt?.start || null, done: !!pt?.done }, succ: { name: st?.name || d.succName, due: st?.due || null, start: st?.start || null }, sstart: d.sstart, sdue: d.sdue, why: DEC_RT(p["問い"]).slice(0, 120), at: (p["日付"]?.date?.start ?? "").slice(0, 10) },
        q: name, body: DEC_RT(p["問い"]).slice(0, 300) || null,
        ctx: [["先に", d.predName], ["後に", d.succName], ["後続の日程", [d.sstart && `開始 ${d.sstart.slice(5).replace("-", "/")}`, d.sdue && `期日 ${d.sdue.slice(5).replace("-", "/")}`].filter(Boolean).join("・")], ["PJ", pj.join("・")]].filter((x) => x[1]),
        options: [{ a: "link", t: d.sstart || d.sdue ? "結んで日程も置く" : "結ぶ", s: `「${d.succName.slice(0, 14)}」の先行に入れる`, pri: true }, ...(d.sstart || d.sdue ? [{ a: "linkonly", t: "結ぶだけ", s: "日程は触らない" }] : []), { a: "nolink", t: "結ばない", s: "順番の制約は無い" }, { a: "skip", t: "今は決めない", s: "提示済みにして次回" }],
        name,
      });
      continue;
    }
    // (7) 日程案 (2026-10-07): 依存の洗い出しと一緒に、開始日・期日が無い／矛盾しているタスクの日程を提案した行
    if (p["種別"]?.select?.name === "日程案") {
      const d = parseDatesRow(p);
      if (!d) continue;
      const tt = await taskOf(d.taskId);
      if (tt && tt.done) continue;
      out.push({
        kind: "dates", db: "Decisions", label: "日程の提案", id: pg.id, url: pg.url,
        meta: { task: tt ? { name: tt.name, start: tt.start, due: tt.due } : null, start: d.start, due: d.due, why: DEC_RT(p["問い"]).slice(0, 120), at: (p["日付"]?.date?.start ?? "").slice(0, 10) },
        q: name, body: DEC_RT(p["問い"]).slice(0, 300) || null,
        ctx: [["開始日", d.start], ["期日", d.due], ["PJ", pj.join("・")]].filter((x) => x[1]),
        options: [{ a: "apply", t: "この日程にする", s: "開始日・期日を書く", pri: true }, { a: "nope", t: "置かない", s: "日程は決めない" }, { a: "skip", t: "今は決めない", s: "提示済みにして次回" }],
        name,
      });
      continue;
    }
    const { opts, body } = parseDecisionOpts(DEC_RT(p["問い"]), "decision");
    const EFF_S = { "着手": "決着・タスクを進める", "棚上げ": "決着・今は動かない", "やめる": "決着・やめる" };
    out.push({
      kind: "decision", db: "Decisions", label: p["状態"]?.select?.name === "提示済み" ? "提示済みの未決" : "提案中", id: pg.id, url: pg.url,
      prep: !opts.length, // 案が無い＝まだ人に聞ける形になっていない。AI が調べて案を書くのが先
      meta: { state: p["状態"]?.select?.name ?? "", at: (p["日付"]?.date?.start ?? "").slice(0, 10), shown: (p["提示日"]?.date?.start ?? "").slice(0, 10), ai, src: DEC_RT(p["出所"]).slice(0, 60), expect: DEC_RT(p["期待する結果"]).slice(0, 120) },
      q: name, body: body.slice(0, 400) || null,
      ctx: [["PJ", pj.join("・")]].filter((x) => x[1]), // 出所・日付は「なぜ今か」の行に出ている
      options: opts.length
        ? [...opts.map((o, i) => ({ a: "opt:" + i, t: o.t, s: o.s || EFF_S[o.effect], pri: o.pri })), { a: "skip", t: "今は決めない", s: "提示済みにして次回" }]
        : [{ a: "着手する", t: "着手する", s: "決着・次のアクションへ", pri: ai === "着手する" }, { a: "棚上げ", t: "棚上げ", s: "決着・今は動かない", pri: ai === "棚上げ" }, { a: "削除", t: "やめる", s: "決着・削除扱い", pri: ai === "削除" }, { a: "skip", t: "今は決めない", s: "提示済みにして次回" }],
      name,
    });
  }
  // (3) 繰越 3 回以上のタスク (Bullet Journal の Migration: まだ生きているか問う)
  for (const pg of carried.results ?? []) {
    const t = pageToTask(pg);
    if (t.carry < 3 || t.owner) continue;
    out.push({
      kind: "task-carry", db: "Tasks", label: `繰越 ${t.carry} 回`, id: t.id, url: t.url,
      meta: { carry: t.carry, due: t.due, start: t.start, priority: t.priority, firstDue: ((t.rawDesc || "").match(/初回期日 (\d{4}-\d{2}-\d{2})/) || [])[1] || null },
      q: `「${t.name}」は棚卸しで ${t.carry} 回繰り越されています。まだやりますか？`,
      ctx: [["期日", t.due || "なし"], ["PJ", t.projectIds.map((id) => names.get(id)).filter(Boolean).join("・")], ["優先度", t.priority]].filter((x) => x[1]),
      options: [{ a: "skip-done", t: "やめる（見送りで完了）", s: "説明に見送りの根拠を残す" }, { a: "mit", t: "⭐ 今日の3つに入れて片付ける", s: "今日やる" }, ...deferCandidates(t, todayJst()).map((c) => ({ a: "defer:" + c.date, t: "先送り: " + c.label, s: c.why })), { a: "skip", t: "今は決めない", s: "次回また聞く" }],
      name: t.name, task: t,
    });
  }
  // (5) 習慣の手動申告 (Atomic Habits の記録): 今日 (週N は日曜に今週) の記録が無い 手動／半自動 の習慣
  try {
    for (const h of await habitsDue(env)) out.push({
      kind: "habit", db: "Habits", label: h.freq, id: h.id, url: h.url,
      meta: { freq: h.freq, rule: h.rule, roles: h.roles || [] },
      q: h.freq === "毎日" ? `今日「${h.name}」はやりましたか？` : `今週「${h.name}」（${h.freq}）はできましたか？`,
      ctx: [["判定", h.rule], ["役割", (h.roles || []).join("・")]].filter((x) => x[1]),
      options: [{ a: "done", t: "やった", s: "Habit Log に達成で記録", pri: true }, { a: "miss", t: "やらなかった", s: "未達で記録（正直に）" }, { a: "skip", t: "今は決めない", s: "次回また聞く" }],
      name: h.name,
    });
  } catch (e) { /* Habits が読めなくても他の問いは出す */ }
  // (4) 検証待ちの決定 (PDCA の C: 当たり外れを記録する)
  for (const pg of verif.results ?? []) {
    const p = pg.properties ?? {};
    const name = (p["名前"]?.title ?? []).map((t) => t.plain_text).join("");
    const vo = parseDecisionOpts(DEC_RT(p["問い"]), "verify");
    const V_S = { "当たり": "期待どおりだった", "部分的": "一部だけ", "外れ": "期待と違った", "検証不要": "見なくてよい" };
    out.push({
      kind: "verify", db: "Decisions", label: "検証待ち", id: pg.id, url: pg.url,
      prep: !vo.opts.length, // 実績を照らした案が無い＝AI が先に調べる
      body: vo.opts.length ? vo.body.slice(-400) || null : null, // AI が書いた実績 (問い の末尾側) をカードに出す
      meta: { decided: (p["決定日"]?.date?.start ?? "").slice(0, 10), verifyAt: (p["検証日"]?.date?.start ?? "").slice(0, 10), conclusion: DEC_RT(p["結論"]).slice(0, 160), expect: DEC_RT(p["期待する結果"]).slice(0, 160) },
      q: `「${name}」は決めてから検証日を迎えました。結果は？`,
      ctx: [["結論", DEC_RT(p["結論"]).slice(0, 120)], ["期待する結果", DEC_RT(p["期待する結果"]).slice(0, 120)], ["検証日", (p["検証日"]?.date?.start ?? "").slice(0, 10)]].filter((x) => x[1]),
      options: vo.opts.length
        ? vo.opts.map((o, i) => ({ a: "opt:" + i, t: o.effect === o.t ? o.t : `${o.effect}：${o.t}`, s: o.s || V_S[o.effect], pri: o.pri }))
        : [{ a: "当たり", t: "当たり", s: "期待どおりだった", pri: true }, { a: "部分的", t: "部分的", s: "一部だけ" }, { a: "外れ", t: "外れ", s: "期待と違った" }, { a: "検証不要", t: "検証不要", s: "見なくてよい" }],
      name,
    });
  }
  return { today, questions: out };
}
// 見直しの答えを Notion に書く。decision の決着・検証結果・繰越タスクの処理。PJ クローズは closeProject を使う
async function reviewAnswer(env, kind, id, answer, note) {
  const today = todayJst();
  const memo = (note || "").replace(/\s+/g, " ").trim().slice(0, 300);
  if (kind === "decision") {
    if (answer === "skip") { // 提示したが決めなかった: 提示済みにして次回へ
      await notion(env, `/pages/${id}`, { method: "PATCH", body: JSON.stringify({ properties: { "状態": { select: { name: "提示済み" } }, "提示日": { date: { start: today } } } }) });
      return { ok: true, state: "提示済み" };
    }
    let label = answer;
    if (answer.startsWith("opt:")) { // 問いごとの案: 選んだ案の文を結論に、効き目を 決定 に
      const pg = await notion(env, `/pages/${id}`);
      const o = parseDecisionOpts(DEC_RT(pg.properties?.["問い"]), "decision").opts[Number(answer.slice(4))];
      if (!o) throw new Error("bad answer");
      answer = OPT_EFFECT[o.effect]; label = o.t;
    }
    if (!["着手する", "棚上げ", "削除"].includes(answer)) throw new Error("bad answer");
    const props = { "状態": { select: { name: "決着" } }, "決定": { select: { name: answer } }, "決定日": { date: { start: today } },
      "結論": { rich_text: [{ text: { content: (`${label} (${today}, Kairos 見直し)` + (memo ? `: ${memo}` : "")).slice(0, 1900) } }] } };
    await notion(env, `/pages/${id}`, { method: "PATCH", body: JSON.stringify({ properties: props }) });
    return { ok: true, state: "決着" };
  }
  if (kind === "deps") { // 依存案 (2026-10-07): link=後続の 先行タスク に先行を足して決着、nolink=結ばずに決着、skip=提示済み
    const pg = await notion(env, `/pages/${id}`);
    const d = parseDepsRow(pg.properties ?? {});
    if (!d) throw new Error("not a deps row");
    if (answer === "skip") {
      await notion(env, `/pages/${id}`, { method: "PATCH", body: JSON.stringify({ properties: { "状態": { select: { name: "提示済み" } }, "提示日": { date: { start: today } } } }) });
      return { ok: true, state: "提示済み" };
    }
    if (!["link", "linkonly", "nolink"].includes(answer)) throw new Error("bad answer");
    let linked = false, dated = false;
    if (answer !== "nolink") {
      const succ = await getTask(env, d.succId);
      const have = new Set(succ.predIds.map((x) => x.replace(/-/g, "")));
      const props = {};
      if (!have.has(d.predId.replace(/-/g, ""))) { props["先行タスク"] = { relation: [...succ.predIds, d.predId].map((x) => ({ id: x })) }; linked = true; }
      if (answer === "link") { // 日程も一緒に置く (提案があるものだけ)
        if (d.sstart) props["開始日"] = { date: { start: d.sstart } };
        if (d.sdue) props["期日"] = { date: { start: d.sdue } };
        dated = !!(d.sstart || d.sdue);
      }
      if (Object.keys(props).length) await patchTask(env, d.succId, props);
      projStatCache.at = 0;
    }
    const conclusion = `${answer === "nolink" ? "結ばない" : dated ? "結んで日程も置いた" : "結んだ"} (${today}, Kairos 見直し)` + (memo ? `: ${memo}` : "") + ` ${DEC_RT(pg.properties?.["結論"]).match(/\[deps [^\]]*\]/)?.[0] ?? ""}`;
    await notion(env, `/pages/${id}`, { method: "PATCH", body: JSON.stringify({ properties: { "状態": { select: { name: "決着" } }, "決定": { select: { name: answer === "nolink" ? "削除" : "決定済み" } }, "決定日": { date: { start: today } }, "結論": { rich_text: [{ text: { content: conclusion.slice(0, 1900) } }] } } }) });
    return { ok: true, state: "決着", linked, dated };
  }
  if (kind === "dates") { // 日程案 (2026-10-07): apply=開始日・期日を書いて決着、nope=決着(削除)、skip=提示済み
    const pg = await notion(env, `/pages/${id}`);
    const d = parseDatesRow(pg.properties ?? {});
    if (!d) throw new Error("not a dates row");
    if (answer === "skip") {
      await notion(env, `/pages/${id}`, { method: "PATCH", body: JSON.stringify({ properties: { "状態": { select: { name: "提示済み" } }, "提示日": { date: { start: today } } } }) });
      return { ok: true, state: "提示済み" };
    }
    if (answer !== "apply" && answer !== "nope") throw new Error("bad answer");
    if (answer === "apply") {
      const props = {};
      if (d.start) props["開始日"] = { date: { start: d.start } };
      if (d.due) props["期日"] = { date: { start: d.due } };
      await patchTask(env, d.taskId, props);
    }
    const conclusion = `${answer === "apply" ? "日程を置いた" : "置かない"} (${today}, Kairos 見直し)` + (memo ? `: ${memo}` : "") + ` ${DEC_RT(pg.properties?.["結論"]).match(/\[dates [^\]]*\]/)?.[0] ?? ""}`;
    await notion(env, `/pages/${id}`, { method: "PATCH", body: JSON.stringify({ properties: { "状態": { select: { name: "決着" } }, "決定": { select: { name: answer === "apply" ? "決定済み" : "削除" } }, "決定日": { date: { start: today } }, "結論": { rich_text: [{ text: { content: conclusion.slice(0, 1900) } }] } } }) });
    return { ok: true, state: "決着" };
  }
  if (kind === "verify") {
    let learn = memo;
    if (answer.startsWith("opt:")) { // AI が実績を照らして書いた案: 効き目を 検証結果 に、メモが無ければ案の文と理由を 学び に
      const pg = await notion(env, `/pages/${id}`);
      const o = parseDecisionOpts(DEC_RT(pg.properties?.["問い"]), "verify").opts[Number(answer.slice(4))];
      if (!o) throw new Error("bad answer");
      answer = o.effect; if (!learn) learn = [o.t !== o.effect ? o.t : "", o.s].filter(Boolean).join(" — ").slice(0, 300);
    }
    if (!VERIFY_EFFECTS.includes(answer)) throw new Error("bad answer");
    const props = { "検証結果": { select: { name: answer } } };
    if (learn) props["学び"] = { rich_text: [{ text: { content: learn } }] };
    await notion(env, `/pages/${id}`, { method: "PATCH", body: JSON.stringify({ properties: props }) });
    return { ok: true };
  }
  if (kind === "habit") {
    if (answer !== "done" && answer !== "miss") throw new Error("bad answer");
    return { ok: true, log: await habitLog(env, id, answer === "done", memo) };
  }
  if (kind === "task-carry") {
    const cur = await getTask(env, id);
    if (answer === "skip-done") {
      const props = doneProps();
      props["AI処理開始"] = { date: null }; props["AI処理種別"] = { select: null };
      props["説明"] = { rich_text: [{ text: { content: (`見送り (${today}, PWA 見直し)` + (memo ? `: ${memo}` : "") + (cur.rawDesc ? "\n" + cur.rawDesc : "")).slice(0, 1900) } }] };
      await patchTask(env, id, props);
      return { ok: true };
    }
    if (answer === "mit") { await patchTask(env, id, { "今日の3つ": { date: { start: today } }, ...(cur.start && cur.start > today ? { "開始日": { date: { start: today } } } : {}) }); return { ok: true }; }
    if (answer === "nextweek" || /^defer:\d{4}-\d{2}-\d{2}$/.test(answer)) {
      const d = answer === "nextweek" ? deferTo("nextweek") : answer.slice(6); if (d <= today || new Date(d + "T00:00:00Z").toISOString().slice(0, 10) !== d) throw new Error("bad date"); const props = { "開始日": { date: { start: d } } };
      if (cur.due && (cur.due < d || (cur.start && cur.due === cur.start))) props["期日"] = { date: { start: d } }; // 延期と同じ条件 (2026-10-07)
      await patchTask(env, id, props); return { ok: true };
    }
    throw new Error("bad answer");
  }
  throw new Error("bad kind");
}

// PJ をクローズ (Phase B-8): ステータス=完了 にし、Decisions に決着行を 1 行入れる (手動の決定として残す)
async function closeProject(env, projectId, note) {
  const { rows } = await projectsAll(env);
  const p = rows.find((r) => r.id === projectId || r.id.replace(/-/g, "") === projectId.replace(/-/g, ""));
  if (!p) throw new Error("project not found");
  const today = todayJst();
  await notion(env, `/pages/${p.id}`, { method: "PATCH", body: JSON.stringify({ properties: { "ステータス": { status: { name: "完了" } } } }) });
  const conclusion = (note || "").trim() || "タスクが全て完了したので Kairos からクローズ";
  const dec = await notion(env, "/pages", {
    method: "POST",
    body: JSON.stringify({
      parent: { type: "data_source_id", data_source_id: env.DECISIONS_DATA_SOURCE_ID },
      icon: { type: "emoji", emoji: "📁" },
      properties: {
        "名前": { title: [{ text: { content: `「${p.name}」をクローズ` } }] },
        "状態": { select: { name: "決着" } },
        "種別": { select: { name: "手動" } },
        "決定": { select: { name: "決定済み" } },
        "問い": { rich_text: [{ text: { content: `PJ「${p.name}」をクローズするか` } }] },
        "結論": { rich_text: [{ text: { content: `クローズ (${today}, PWA): ${conclusion}`.slice(0, 1900) } }] },
        "出所": { rich_text: [{ text: { content: "Kairos PJ別タブ" } }] },
        "関連プロジェクト": { relation: [{ id: p.id }] },
        ...(p.roleIds.length ? { "役割": { relation: p.roleIds.map((id) => ({ id })) } } : {}),
        "日付": { date: { start: today } },
        "決定日": { date: { start: today } },
      },
    }),
  });
  projectCache.at = 0; projStatCache.at = 0;
  return { project: { id: p.id, name: p.name, status: "完了" }, decision: { id: dec.id, url: dec.url } };
}

// Notion の式 (着手可否・期限区分・前倒し候補) と同じ判定を JST の今日で二重にかける。
// 式は now() の扱いで UTC とズレたことがあり (2026-09-28 に前倒し候補を修正)、更新直後は
// 式の再計算が遅れて古い結果が返ることもあるので、素の 期日・開始日 から確かめ直す。
function passesView(t, view, today) {
  if (t.done) return false;
  if (view === "duet") return t.aiTo === "Duet" && !t.aiActive; // 本人が名指しで渡したものなので、委任・開始日・先行では絞らない
  if (view === "delegated") return !!t.owner;
  if (t.owner) return false; // 委任中は自分のタブに出さない (2026-10-01)。PJ別にも出さず「委任」タブで見る
  if (view === "project") return t.projectIds.length > 0; // 待機・待ちも含めて全部
  if (view === "nostart") return !t.start; // 開始日なし: 待ち・先行待ちも含めて全部 (埋める対象の一覧)
  // 着手中: 開始日が先 (待機) のものは外す (2026-10-08 利用者「開始日が先にあれば着手中から外す・数えない」)。先行待ちは出す
  if (view === "doing") return (t.status === "進行中" || t.status === "人対応" || t.status === "Mac待ち") && !(t.start && t.start > today);
  if (view === "mac") return t.status === "Mac待ち" && !(t.start && t.start > today);
  // 🖥 Mac待ち (MAC_WAIT。テストが passesView だけを切り出すので文字列で書く) は AI の手番なので今日系タブ (本人の一覧) には出さない (2026-11-17)。着手中の節と view=mac で見る
  if (t.status === "Mac待ち") return false;
  // 開始日が先 (待機) は今日系タブに出さない。先行待ちの判定より先にかける (2026-10-24: 開始日が先でも期日が過ぎた先行待ちが 今日やる に出ていた)
  if (t.start && t.start > today) return false; // 着手可否=待機
  // 先行待ち: 今日系タブには原則出さない。期日が今日以前のものだけ「今日やる」に薄く出す (2026-09-29 決定)
  if (t.blocked) return view === "today" && !!t.due && t.due <= today;
  if (view === "today") return !!t.due && t.due <= today;
  if (view === "can" || view === "phone" || view === "cloud") {
    if (t.status === "待ち") return false;
    if (view === "phone") return t.env.some((x) => PHONE_ENV_NAMES.includes(x)) || t.env.includes("電話");
    if (view === "cloud") return (t.entry ?? (t.env.includes(CLOUD_ENV) ? "cloud" : "cowork")) === "cloud"; // 2026-11-17: 実行環境ではなく入口の判定 (コードの仕事) で絞る
    if (t.env.includes("早朝")) return !t.start || t.start.slice(0, 10) <= today; // 🌅 早朝向きは期日に関係なく渡す (開始日が先のものは除く。2026-10-15: 静かな時間の 🌅 節に全部並べる。昼間は画面が 7 日より先を落とす)
    // 今日できる (2026-11-15): 期日の 7 日窓をやめて開始日で判定する。開始日が来ている (上で待機を除いた) うち、期日が今日より後か無いもの。
    // 期日が今日以前は 今日やる 側。開始日が空のものも出すが、画面は「開始日なし（できるか未確認）」の節に分ける
    return !t.due || t.due > today;
  }
  return true;
}

function dedupeTasks(arr) { const seen = new Set(); return arr.filter((t) => { const k = t.id.replace(/-/g, ""); if (seen.has(k)) return false; seen.add(k); return true; }); }
async function listTasks(env, view) {
  let spec = VIEWS[view];
  if (!spec) throw new Error(`unknown view: ${view}`);
  const phoneSpec = (names) => JSON.parse(JSON.stringify(VIEWS.phone).replace('{"property":"実行環境","multi_select":{"contains":"PHONE_FILTER_SLOT"}}', names.map((n) => JSON.stringify({ property: "実行環境", multi_select: { contains: n } })).join(",")));
  if (view === "phone") spec = phoneSpec((await loadSchemaLists(env)).phoneNames); // スマホの選択肢名はスキーマに実在する方 (リネーム前後で変わる) に差し替える
  const today = todayJst();
  const out = [];
  let cursor;
  do {
    let r;
    try {
      r = await notion(env, `/data_sources/${env.TASKS_DATA_SOURCE_ID}/query`, {
        method: "POST",
        body: JSON.stringify({ ...spec, page_size: 100, ...(cursor ? { start_cursor: cursor } : {}) }),
      });
    } catch (e) {
      // 選択肢名が変わった直後 (スキーマのキャッシュが 10 分古い) は「option not found」で弾かれる。キャッシュを捨てて一度だけ組み直す (2026-10-15 の iPhone→スマホ で実測)
      if (view !== "phone" || cursor || !/not found for property/.test(String(e?.message ?? e))) throw e;
      delegatesCache.at = 0;
      spec = phoneSpec((await loadSchemaLists(env)).phoneNames);
      r = await notion(env, `/data_sources/${env.TASKS_DATA_SOURCE_ID}/query`, { method: "POST", body: JSON.stringify({ ...spec, page_size: 100 }) });
    }
    for (const page of r.results ?? []) {
      const t = pageToTask(page);
      if (passesView(t, view, today)) out.push(t);
    }
    cursor = r.has_more ? r.next_cursor : undefined;
  } while (cursor && out.length < 300);
  // 🤖 処理中のタスクはどのタブにも出す (2026-10-03)。ビューのフィルタに関係なく AI処理開始 が立っている未完了を足す
  if (view !== "duet") try { // Duet の便が拾う一覧には処理中を混ぜない
    const r = await notion(env, `/data_sources/${env.TASKS_DATA_SOURCE_ID}/query`, {
      method: "POST",
      body: JSON.stringify({ filter: { and: [NOT_DONE, { property: "AI処理開始", date: { is_not_empty: true } }] }, page_size: 50 }),
    });
    const have = new Set(out.map((t) => t.id));
    for (const page of r.results ?? []) {
      const t = pageToTask(page);
      if (view === "nostart" && t.start) continue; // 開始日なし の一覧には開始日が空のものだけ
      if (view === "mac" && t.status !== MAC_WAIT) continue; // Mac待ち の一覧には Mac待ち だけ (2026-11-17)
      if (view === "cloud" && (t.entry ?? (t.env.includes(CLOUD_ENV) ? "cloud" : "cowork")) !== "cloud") continue; // クラウドで の 🤖 処理中 節にはクラウドのものだけ (2026-10-29: 紙・早朝のタスクが混ざっていた)
      if (t.owner && view !== "delegated") continue; // 委任中は 🤖 処理中でも自分のタブに足さない (2026-11-05: 委任済みが今日やるに混ざっていた)。委任タブでは出す
      if (t.aiActive && !have.has(t.id)) { t.aiForeign = true; out.push(t); }
    }
  } catch (e) { /* 一覧本体は返す */ }
  // ⭐ 今日の3つ の合流は 今日やる だけ (2026-10-07 利用者「星印は出さないように」。他のタブはそのタブの条件を満たすものだけ)
  if (view === "today") try {
    const r = await notion(env, `/data_sources/${env.TASKS_DATA_SOURCE_ID}/query`, {
      method: "POST",
      body: JSON.stringify({ filter: { and: [NOT_DONE, { property: "今日の3つ", date: { equals: today } }] }, page_size: 10 }),
    });
    const have = new Set(out.map((t) => t.id));
    for (const page of r.results ?? []) {
      const t = pageToTask(page);
      if (!t.mit || have.has(t.id)) continue;
      if (t.owner) continue; // 委任中は ⭐ 今日の3つ でも今日やるに出さない (2026-11-05: 担当=真実 のタスクが今日やるに出ていた)。passesView と同じく委任タブで見る
      // ⭐ なのに開始日が未来 (Dreamtime が 10/10 開始のタスクを今日の3つに置いた, 2026-10-07): 今日やるものなので開始日を今日に戻す
      if (t.start && t.start > today) { try { await patchTask(env, t.id, { "開始日": { date: { start: today } } }); t.start = today; t.startRaw = today; } catch (e) { /* 表示は続ける */ } }
      t.mitForeign = true; out.push(t);
    }
  } catch (e) { /* 一覧本体は返す */ }
  // 同じページが 2 回返ることがある (並びに同値が多いときの Notion のページング)。id で重複を落とす (2026-10-06, 象限で発覚)
  const uniq = dedupeTasks(out);
  if (uniq.some((t) => t.projectIds.length)) {
    const names = await projectNames(env).catch(() => new Map());
    for (const t of uniq) t.project = t.projectIds.map((id) => names.get(id)).filter(Boolean).join(" / ") || null;
  }
  // 空振り防止の印 (2026-12-19)。画面の件数・並びは変えず、AI 候補だけ ?ai=1 で外す
  if (typeof attachWhiff === "function") try { await attachWhiff(env, uniq, today); } catch (e) { /* 印は補助。一覧本体は返す */ }
  return uniq;
}

// 🛒 買い物画面 (2026-11-02、貯金は 2026-12-18 退役): 種類=購入 の未完了だけを引き、セール窓マスターと裁量枠を合わせて返す。
// 集計の規則は src/shopping.js。セール窓マスターや裁量枠が読めなくても、一覧だけは返す
async function queryAllPages(env, ds, body) {
  const out = []; let cursor, n = 0;
  do {
    const r = await notion(env, `/data_sources/${ds}/query`, { method: "POST", body: JSON.stringify({ ...body, page_size: 100, ...(cursor ? { start_cursor: cursor } : {}) }) });
    out.push(...(r.results ?? []));
    cursor = r.has_more ? r.next_cursor : undefined;
  } while (cursor && ++n < 50);
  return out;
}
async function shopping(env) {
  const today = todayJst();
  const filter = { and: [NOT_DONE, { property: "種類", select: { equals: "購入" } }] };
  const [pages, windowPages, paramText] = await Promise.all([
    queryAllPages(env, env.TASKS_DATA_SOURCE_ID, { filter }),
    queryAllPages(env, SALE_WINDOWS_DS, {}).catch(() => []),
    bodyText(env, CF_PARAM_PAGE_ID).catch(() => ""),
  ]);
  const tasks = dedupeTasks(pages.map((pg) => ({ ...pageToTask(pg), ...shopFields(pg) })));
  const pools = parsePools(paramText);
  const model = shoppingModel({ tasks, windows: windowPages.filter((w) => !w.archived && !w.in_trash).map(windowFromPage), pools, today });
  if (model.items.some((t) => t.projectIds.length)) {
    const names = await projectNames(env).catch(() => new Map());
    for (const t of model.items) t.project = t.projectIds.map((id) => names.get(id)).filter(Boolean).join(" / ") || null;
  }
  return { today, ...model, pools, poolsOk: Object.keys(pools).length > 0, windowsOk: windowPages.length > 0 };
}

// WIP (着手中) の件数 (Personal Kanban の WIP 制限, 2026-10-06): ステータスが 進行中 か 人対応 の未完了。上限を超えたら Kairos が警告する
const WIP_LIMIT = null; // 2026-11-27: 上限を持たない（利用者「着手中の上限は持たないことにしよう」）。件数と名前だけ返し、画面は警告を出さない
// 子が同じく着手中なら親は数えない (同じ仕事が 2 件に数えられていた, 2026-11-05)。画面の foldParents と同じ規則
function wipRows(rows) {
  const kidOf = new Set(rows.flatMap((t) => t.parentIds || []));
  return rows.filter((t) => !kidOf.has(t.id));
}
async function wipCount(env) {
  const r = await notion(env, `/data_sources/${env.TASKS_DATA_SOURCE_ID}/query`, {
    method: "POST",
    body: JSON.stringify({ filter: { and: [NOT_DONE, { or: [{ property: "ステータス", status: { equals: "進行中" } }, { property: "ステータス", status: { equals: "人対応" } }] }] }, page_size: 100 }),
  });
  const today = todayJst();
  const rows0 = (r.results ?? []).map(pageToTask).filter((t) => !t.owner && !(t.start && t.start > today)); // 委任中と開始日が先のものは WIP に数えない (2026-10-08)
  const rows = wipRows(rows0);
  return { count: rows.length, limit: WIP_LIMIT, names: rows.slice(0, 8).map((t) => t.name) };
}

// 検索 (2026-10-04): 語ごとに 名前 か 説明 に含まれるタスク (AND)。既定は未完了のみ、all=1 で完了も含める。
// Notion のフィルタは部分一致 (contains) なので、スペース区切りの各語を and で重ねる。最大 100 件
async function searchTasks(env, q, all) {
  const words = q.split(/[\s　]+/).filter(Boolean).slice(0, 5);
  if (!words.length) return [];
  const per = words.map((w) => ({ or: [
    { property: "名前", title: { contains: w } },
    { property: "説明", rich_text: { contains: w } },
  ] }));
  const filter = { and: [...(all ? [] : [NOT_DONE]), ...per] };
  const r = await notion(env, `/data_sources/${env.TASKS_DATA_SOURCE_ID}/query`, {
    method: "POST",
    // 未完了は期日の近い順、完了済みは新しい順 (all=1 は 100 件で切れるので古い完了から埋まらないように期日降順で取り、未完了だけ並べ直す)
    body: JSON.stringify({ filter, page_size: 100, sorts: [{ property: "完了", direction: "ascending" }, { property: "期日", direction: all ? "descending" : "ascending" }] }),
  });
  const out = (r.results ?? []).map(pageToTask);
  if (all) out.sort((a, b) => (a.done === b.done ? (a.done ? 0 : (a.due ?? "9").localeCompare(b.due ?? "9")) : a.done ? 1 : -1));
  // 同じページが 2 回返ることがある (並びに同値が多いときの Notion のページング)。id で重複を落とす (2026-10-06, 象限で発覚)
  const uniq = dedupeTasks(out);
  if (uniq.some((t) => t.projectIds.length)) {
    const names = await projectNames(env).catch(() => new Map());
    for (const t of uniq) t.project = t.projectIds.map((id) => names.get(id)).filter(Boolean).join(" / ") || null;
  }
  return uniq;
}

// タスクの概要 (2026-09-30): 説明プロパティ (BLUF) とページ本文の先頭をテキストで返す。
// 本文は上位ブロック 40 個まで。メニューを開いたときだけ呼ぶので一覧は重くならない
const RT = (b) => (b?.rich_text ?? []).map((t) => t.plain_text).join("");
function blockText(b) {
  const t = b.type, v = b[t] ?? {};
  switch (t) {
    case "paragraph": return RT(v);
    case "heading_1": case "heading_2": case "heading_3": return "■ " + RT(v);
    case "bulleted_list_item": return "・" + RT(v);
    case "numbered_list_item": return "・" + RT(v);
    case "to_do": return (v.checked ? "☑ " : "☐ ") + RT(v);
    case "quote": return "> " + RT(v);
    case "callout": return (v.icon?.emoji ? v.icon.emoji + " " : "") + RT(v);
    case "toggle": return "▸ " + RT(v);
    case "code": return RT(v);
    case "divider": return "―";
    case "child_page": return "📄 " + (v.title ?? "");
    default: return "";
  }
}
async function taskDetail(env, id) {
  const [page, blocks] = await Promise.all([
    notion(env, `/pages/${id}`),
    notion(env, `/blocks/${id}/children?page_size=40`).catch(() => ({ results: [] })),
  ]);
  const t = pageToTask(page);
  const body = (blocks.results ?? []).map(blockText).filter((x) => x.trim()).join("\n");
  // 関連ページ (2026-10-13): 決定・PJ の名前を引いて、Kairos のリーダーで開けるようにする (最大 6 件)
  const relIds = [
    ...(page.properties?.["決定"]?.relation ?? []).map((r) => ({ id: r.id, kind: "決定" })),
    ...(page.properties?.["関連プロジェクト"]?.relation ?? []).map((r) => ({ id: r.id, kind: "PJ" })),
  ].slice(0, 6);
  const related = await Promise.all(relIds.map(async (r) => {
    try { const pg = await notion(env, `/pages/${r.id}`); const title = Object.values(pg.properties ?? {}).find((p) => p.type === "title"); return { id: r.id, kind: r.kind, name: (title?.title ?? []).map((x) => x.plain_text).join("") || "(無題)", icon: pg.icon?.emoji ?? "" }; }
    catch (e) { return null; }
  }));
  // 🔗 関連リンク (2026-10-14 規約: 成果・決定事項は本文に、関連するノート・ファイル・URL は本文にリンクで): 説明と本文からリンクを集める
  const links = [], seen = new Set();
  const addLink = (url, title) => {
    url = String(url || "").trim(); if (!/^https?:\/\//.test(url) || seen.has(url)) return; seen.add(url);
    const nid = url.match(/(?:notion\.so|notion\.site|app\.notion\.com)\/(?:[^\s/?#]*-)?([0-9a-f]{32})(?:[?#]|$)/i) || url.match(/\/p\/(?:[^\s/?#]*-)?([0-9a-f]{32})/i);
    const kind = nid ? "notion" : /(docs|drive|sheets|slides)\.google\.com/.test(url) ? "drive" : /mail\.google\.com/.test(url) ? "gmail" : /github\.com/.test(url) ? "github" : "web";
    let label = String(title || "").trim();
    if (!label || label === url) { try { const u = new URL(url); label = u.hostname.replace(/^www\./, "") + (u.pathname.length > 1 ? u.pathname.slice(0, 24) : ""); } catch (e) { label = url.slice(0, 40); } }
    links.push({ url, title: label.slice(0, 60), kind, pageId: nid ? nid[1] : null });
  };
  for (const m of String(t.rawDesc || "").matchAll(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g)) addLink(m[2], m[1]);
  for (const m of String(t.rawDesc || "").matchAll(/https?:\/\/[^\s<）」\]]+/g)) addLink(m[0]);
  for (const b of blocks.results ?? []) {
    const v = b[b.type] ?? {};
    for (const x of v.rich_text ?? []) { if (x.href) addLink(x.href, x.plain_text); else if (x.type === "mention" && x.mention?.page?.id) addLink("https://www.notion.so/" + x.mention.page.id.replace(/-/g, ""), x.plain_text); }
    if (["bookmark", "link_preview", "embed"].includes(b.type) && v.url) addLink(v.url, (v.caption || []).map((c) => c.plain_text).join(""));
    if (["file", "pdf", "image", "video"].includes(b.type)) { const u = v.external?.url || v.file?.url; if (u) addLink(u, v.name || (v.caption || []).map((c) => c.plain_text).join("") || b.type); }
    if (b.type === "child_page") addLink("https://www.notion.so/" + b.id.replace(/-/g, ""), v.title);
  }
  return { id, desc: t.rawDesc || "", body, more: !!blocks.has_more, kind: page.properties?.["種類"]?.select?.name ?? null, labels: (page.properties?.["ラベル"]?.multi_select ?? []).map((o) => o.name), related: related.filter(Boolean), links: links.slice(0, 12) };
}

// 📄 Notion ページのリーダー表示 (2026-10-13): アプリを切り替えずに関連ページを読む。ブロックを簡約 JSON にして画面が描く。読み取り専用
const RT_HTML = (v) => (v?.rich_text ?? []).map((x) => {
  let t = String(x.plain_text ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  if (x.annotations?.code) t = `<code>${t}</code>`;
  if (x.annotations?.bold) t = `<b>${t}</b>`;
  if (x.annotations?.strikethrough) t = `<s>${t}</s>`;
  const href = x.href || (x.type === "mention" && x.mention?.page?.id ? `https://www.notion.so/${x.mention.page.id.replace(/-/g, "")}` : null);
  if (href && (/^https?:\/\//i.test(href) || href.startsWith("/"))) t = `<a href="${href.replace(/"/g, "")}">${t}</a>`;
  return t;
}).join("");
async function readerBlocks(env, id, depth) {
  const r = await notion(env, `/blocks/${id}/children?page_size=60`).catch(() => ({ results: [] }));
  const out = [];
  for (const b of r.results ?? []) {
    const t = b.type, v = b[t] ?? {};
    const row = { t, html: RT_HTML(v) };
    if (t === "to_do") row.checked = !!v.checked;
    if (t === "callout") row.icon = v.icon?.emoji ?? "";
    if (t === "code") row.html = (v.rich_text ?? []).map((x) => x.plain_text).join("").replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));
    if (t === "child_page") { row.html = v.title ?? ""; row.pageId = b.id; }
    if (t === "child_database") {
      row.html = v.title ?? "";
      if (env.DATA_BACKEND === "d1") {
        const saved = await env.DB.prepare("SELECT payload FROM entity_databases WHERE id=?").bind(b.id.replace(/-/g, "")).first();
        row.pages = [];
        for (const ds of saved ? JSON.parse(saved.payload).data_sources || [] : []) {
          let cursor;
          do { const pages = await notion(env, `/data_sources/${ds.id}/query`, { method: "POST", body: JSON.stringify({ page_size: 100, ...(cursor ? { start_cursor: cursor } : {}) }) }); row.pages.push(...pages.results.map((p) => ({ id: p.id, name: (Object.values(p.properties || {}).find((v) => v.type === "title")?.title || []).map((v) => v.plain_text).join("") }))); cursor = pages.has_more ? pages.next_cursor : null; } while (cursor);
        }
      }
    }
    if (t === "bookmark" || t === "embed" || t === "link_preview") { row.href = v.url ?? ""; row.html = v.url ?? ""; }
    if (t === "image") { row.href = v.file?.url || v.external?.url || ""; }
    if (t === "table") {
      const rows = []; let cursor;
      do { const cells = await notion(env, `/blocks/${b.id}/children?page_size=100${cursor ? "&start_cursor=" + encodeURIComponent(cursor) : ""}`); rows.push(...(cells.results || [])); cursor = cells.has_more ? cells.next_cursor : null; } while (cursor);
      row.html = '<div style="overflow-x:auto"><table style="border-collapse:collapse;width:100%">' + rows.map((r, i) => '<tr>' + (r.table_row?.cells || []).map((cell) => `<${i === 0 && v.has_column_header ? "th" : "td"} style="border:1px solid var(--sep);padding:6px">${RT_HTML({rich_text:cell})}</${i === 0 && v.has_column_header ? "th" : "td"}>`).join("") + '</tr>').join("") + '</table></div>';
    }
    if (["file", "pdf", "audio", "video"].includes(t)) { row.href = v.file?.url || v.external?.url || ""; row.html = v.name || t; }
    if (b.has_children && depth < 2 && t !== "child_page" && t !== "child_database" && t !== "table") row.children = await readerBlocks(env, b.id, depth + 1);
    out.push(row);
  }
  return { blocks: out, more: !!r.has_more };
}
// ---- 入口の切り分け (2026-10-29, launches.js) ----
// 本文を素の文字列で (表はセルを | でつなぐ)。深さ 1 まで。判定と使用率ログの読み取りに使う
async function bodyText(env, id, depth = 0) {
  const lines = []; let cursor, n = 0;
  do {
    const r = await notion(env, `/blocks/${id}/children?page_size=100${cursor ? "&start_cursor=" + encodeURIComponent(cursor) : ""}`).catch(() => ({ results: [] }));
    for (const b of r.results ?? []) {
      const v = b[b.type] ?? {};
      if (b.type === "table_row") lines.push((v.cells || []).map((c) => (c || []).map((x) => x.plain_text ?? "").join("")).join(" | "));
      else lines.push((v.rich_text ?? []).map((x) => x.plain_text ?? "").join(""));
      if (b.has_children && (depth < 1 || b.type === "table") && b.type !== "child_page" && b.type !== "child_database") lines.push(await bodyText(env, b.id, depth + 1));
    }
    cursor = r.has_more ? r.next_cursor : null;
  } while (cursor && ++n < 20);
  return lines.join("\n");
}
// 実行環境が空の未完了に、規則で Mac / クラウド を埋める。dry=1 なら書かずに候補だけ返す。夜間の tasks-undated-review が呼ぶ
async function entryFill(env, dry) {
  const rows = []; let cursor;
  do {
    const r = await notion(env, `/data_sources/${env.TASKS_DATA_SOURCE_ID}/query`, { method: "POST", body: JSON.stringify({ filter: NOT_DONE, page_size: 100, ...(cursor ? { start_cursor: cursor } : {}) }) });
    for (const page of r.results ?? []) { const t = pageToTask(page); if (!t.done && !t.env.length && !t.owner) rows.push(t); }
    cursor = r.has_more ? r.next_cursor : null;
  } while (cursor && rows.length < 400);
  const names = await projectNames(env).catch(() => new Map());
  // mac は 2026-11-17 に入口から外した (Cowork から Mac につなぐ)。saito-tools の棚卸しが読むので空の配列だけ残す
  const out = { dry: !!dry, rulesVersion: ENTRY_RULES.version, checked: rows.length, cloud: [], mac: [], cowork: 0, errors: [] };
  for (const t of rows.slice(0, 200)) {
    t.project = t.projectIds.map((pid) => names.get(pid)).filter(Boolean).join(" / ") || null;
    let c = classifyEntry(t);
    if (c.entry === "cowork") c = classifyEntry(t, await bodyText(env, t.id).catch(() => ""));
    if (c.entry === "cowork") { out.cowork++; continue; }
    const fill = ENTRY_RULES.cloud.fill;
    const item = { id: t.id, name: t.name, url: t.url, env: fill, why: c.why, ...(c.repo ? { repo: c.repo } : {}) };
    if (!dry) {
      try {
        const now = await getTask(env, t.id); // 書く直前に空のままかを確かめ直す (本人が手で付けたら上書きしない)
        if (now.env.length || now.done) continue;
        await patchTask(env, t.id, { "実行環境": { multi_select: [{ name: fill }] } });
      } catch (e) { out.errors.push({ id: t.id, error: String(e?.message ?? e).slice(0, 200) }); continue; }
    }
    out[c.entry].push(item);
  }
  out.summary = `クラウドに振った ${out.cloud.length} 本・Cowork のまま ${out.cowork} 本${dry ? " (dry)" : ""}`;
  return out;
}
// 週次: 入口別の本数と、使用率ログの週間% を週 (月曜 16:00 区切り) ごとに並べる
async function entryWeekly(env, weeks) {
  const n = Math.max(1, Math.min(26, weeks | 0 || 4));
  const since = weekStart(Date.now()) - (n - 1) * 7 * 86400000;
  const launches = await launchRows(env, since);
  const text = await bodyText(env, env.USAGE_LOG_TASK_ID || USAGE_LOG_TASK_ID).catch(() => "");
  const usage = parseUsageRows(text.split("\n").filter((l) => l.includes(" | ")).map((l) => l.split(" | ")));
  return { ...weeklyReport(launches, usage, n), usageLogTask: env.USAGE_LOG_TASK_ID || USAGE_LOG_TASK_ID, usageSamples: usage.filter((x) => Date.parse(x.at) >= since).length };
}
async function readerPage(env, id) {
  const pg = await notion(env, `/pages/${id}`);
  const title = Object.values(pg.properties ?? {}).find((p) => p.type === "title");
  const props = [];
  for (const [k, p] of Object.entries(pg.properties ?? {})) { // 短い基本プロパティだけ添える (select / status / date / checkbox)
    if (p.type === "select" && p.select) props.push([k, p.select.name]);
    else if (p.type === "status" && p.status) props.push([k, p.status.name]);
    else if (p.type === "date" && p.date?.start) props.push([k, p.date.start.slice(0, 10)]);
    else if (p.type === "checkbox" && p.checkbox) props.push([k, "✓"]);
  }
  const body = await readerBlocks(env, id, 0);
  return { id, url: pg.url, icon: pg.icon?.emoji ?? "", name: (title?.title ?? []).map((x) => x.plain_text).join("") || "(無題)", props: props.slice(0, 8), ...body };
}

async function patchTask(env, id, properties) {
  const page = await notion(env, `/pages/${id}`, { method: "PATCH", body: JSON.stringify({ properties }) });
  return pageToTask(page);
}

// 完了処理は必ずこの3点をまとめて立てる (Notion Tasks 操作規約 §4-1)。スキル側と同じ規約。
const doneProps = () => ({
  "完了": { checkbox: true },
  "完了日": { date: { start: todayJst() } },
  "ステータス": { status: { name: "完了" } },
});
const reopenProps = () => ({
  "完了": { checkbox: false },
  "完了日": { date: null },
  "ステータス": { status: { name: "未着手" } },
});

// タブごとの追加の既定 (2026-11-15): 追加したタスクがそのタブの条件 (passesView) を満たすように属性を足す。
// 今日やる=期日を今日 / 着手中=ステータス 進行中 / 委任=担当 / 買い物=種類 購入。受け付けるのはこの 4 つだけ
const ADD_TAB_DEFAULTS = {
  today: () => ({ due: true }),
  doing: () => ({ status: "進行中" }),
  delegated: (b) => ({ owner: String(b.owner ?? "").trim() || null }),
  shop: () => ({ kind: "購入" }),
};
function addDefaults(tab, body = {}) { const k = String(tab ?? ""); return Object.hasOwn(ADD_TAB_DEFAULTS, k) ? ADD_TAB_DEFAULTS[k](body) : {}; }
// 決める・習慣タブの追加 (2026-11-15): 追加欄からタスクではなく Decisions の未決／Habits の提案中を 1 件作る。
// 未決は案の行を持たないので、決めるタブでは「AI が先に調べる」に入る (規約: 案の行が無い未決は人に聞かない)
async function quickAddDecision(env, name) {
  const today = todayJst();
  const pg = await notion(env, "/pages", { method: "POST", body: JSON.stringify({
    parent: { type: "data_source_id", data_source_id: env.DECISIONS_DATA_SOURCE_ID },
    properties: {
      "名前": { title: [{ text: { content: name } }] },
      "状態": { select: { name: "提案中" } },
      "決定": { select: { name: "未決" } },
      "種別": { select: { name: "手動" } },
      "出所": { rich_text: [{ text: { content: "Kairos 決めるタブの追加欄" } }] },
      "日付": { date: { start: today } },
    },
  }) });
  return { id: pg.id, url: pg.url, name, db: "Decisions" };
}
// 習慣は 提案中 で起こす。有効化は月次の習慣棚卸しで本人が決める (mcp の kairos_create と同じ規則, 2026-11-05)
async function quickAddHabit(env, name) {
  const pg = await notion(env, "/pages", { method: "POST", body: JSON.stringify({
    parent: { type: "data_source_id", data_source_id: env.HABITS_DATA_SOURCE_ID },
    properties: {
      "名前": { title: [{ text: { content: name } }] },
      "状態": { select: { name: "提案中" } },
      "由来": { select: { name: "本人" } },
      "頻度": { select: { name: "毎日" } },
      "計測方法": { select: { name: "手動" } },
    },
  }) });
  return { id: pg.id, url: pg.url, name, db: "Habits" };
}
async function quickAdd(env, name, projectId, envTags, opts = {}) {
  const today = todayJst();
  const phoneEnv = await phoneEnvName(env); // スマホ (旧 iPhone) の実在する選択肢名
  let owner = null;
  if (opts.owner) { const list = await delegates(env).catch(() => []); if (!list.includes(opts.owner)) throw new Error(`担当の選択肢にありません: ${opts.owner}`); owner = opts.owner; }
  const page = await notion(env, "/pages", {
    method: "POST",
    body: JSON.stringify({
      parent: { type: "data_source_id", data_source_id: env.TASKS_DATA_SOURCE_ID },
      icon: { type: "emoji", emoji: env.QUICK_ADD_ICON || "📥" },
      properties: {
        "名前": { title: [{ text: { content: name } }] },
        "エリア": { select: { name: env.QUICK_ADD_AREA || "Inbox" } },
        "ソース": { select: { name: "手動" } },
        "ステータス": { status: { name: opts.status === "進行中" ? "進行中" : "未着手" } },
        "開始日": { date: { start: today } }, // 原則きょう＝着手可 (2026-08-31)
        ...(opts.due ? { "期日": { date: { start: today } } } : {}),
        ...(owner ? { "担当": { select: { name: owner } } } : {}),
        ...(opts.kind === "購入" ? { "種類": { select: { name: "購入" } } } : {}),
        "実行環境": { multi_select: normEnvTags(envTags && envTags.length ? envTags : [phoneEnv], phoneEnv).map((n) => ({ name: n })) }, // 既定は「いまの状況」(画面が渡す。2026-10-13)。無ければ スマホ
        // PJ別タブの「この PJ にタスクを足す」「次のアクションを1件決める」(Phase B, 2026-10-06) から来たときは PJ に紐づける
        ...(projectId ? { "関連プロジェクト": { relation: [{ id: projectId }] } } : {}),
      },
    }),
  });
  if (projectId) projStatCache.at = 0;
  const t = pageToTask(page);
  if (projectId) { const names = await projectNames(env).catch(() => new Map()); t.project = names.get(projectId) ?? null; }
  return t;
}

// ---------- HTTP ----------

const json = (data, status = 200, extra = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...extra },
  });

function getCookie(req, name) {
  const m = (req.headers.get("Cookie") ?? "").match(new RegExp(`(?:^|;\\s*)${name}=([^;]+)`));
  return m ? decodeURIComponent(m[1]) : null;
}

// 文字列の定数時間比較 (公開コードで比較順が読める前提, 2026-10-08)
function safeEq(a, b) {
  const x = new TextEncoder().encode(String(a)), y = new TextEncoder().encode(String(b));
  if (x.length !== y.length) return false;
  let d = 0; for (let i = 0; i < x.length; i++) d |= x[i] ^ y[i];
  return d === 0;
}
function authed(req, env) {
  if (!env.APP_TOKEN) return false;
  const bearer = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  return safeEq(bearer, env.APP_TOKEN) || safeEq(getCookie(req, COOKIE) ?? "", env.APP_TOKEN);
}

const kairosWorker = {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    const rawEnv = env; // MCP の内部呼び出し用 (revDB で包む前の env)
    env = { ...env, KAIROS_ORIGIN: url.origin, ...(env.DB ? { DB: revDB(env.DB) } : {}) }; // 書き込みごとに storage_control.rev を進める (2026-10-18)
    const path = url.pathname;

    if (path === "/health") return json({ ok: true, ts: new Date().toISOString() });
    if ((!env.NOTION_TOKEN && env.DATA_BACKEND !== "d1") || !env.APP_TOKEN) return json({ error: "secrets not configured" }, 503);

    // MCP コネクタ (2026-10-19, docs/mcp.md): /mcp・OAuth・.well-known。Cookie/APP_TOKEN の認証より前に置く (自前のトークンで守る)。
    // tools は Worker 自身の API を内部で呼ぶ。APP_TOKEN は Worker の外へ出ない
    if (isMcpPath(path)) {
      return await mcpRoute(req, rawEnv, url, {
        authed: (r) => authed(r, rawEnv),
        safeEq,
        // 2026-11-14: MCP の道具が中で呼ぶ API も要求ログに残す (失敗は道具のエラー文になって外側は 200 で返るので、ここで拾わないと追えない)
        call: async (method, p, body) => {
          const t0 = Date.now();
          const res = await kairosWorker.fetch(
            new Request(url.origin + p, {
              method,
              headers: { Authorization: `Bearer ${rawEnv.APP_TOKEN}`, "Content-Type": "application/json" },
              ...(body === undefined || method === "GET" ? {} : { body: JSON.stringify(body) }),
            }),
            rawEnv
          );
          reqNote(rawEnv, ctx, { method, path: p, status: res.status, ms: Date.now() - t0, src: "mcp", res });
          return res;
        },
      });
    }

    // 漢字書き取り (2026-11-07, docs/kanji.md): /kanji/ の殻と /api/kanji/*。PWA は子どもの iPad で Kairos の Cookie を持たないので、
    // APP_TOKEN から導いた合鍵 (X-Kanji-Key) で入る。認証より前に置く。D1 は rev を進めない素の DB を使う (Kairos のキャッシュを無駄に捨てない)
    if (path === "/kanji" || path.startsWith("/kanji/") || path.startsWith("/api/kanji/")) {
      const [{ kanjiRoute }, { KANJI_ASSETS }] = await Promise.all([import("./kanji.js"), import("./kanji-assets.js")]); // 動的 import: 既存テストの連結方式 (import 行を消す) に影響させない
      const r = await kanjiRoute(req, rawEnv, url, { admin: authed(req, rawEnv), json, assets: KANJI_ASSETS });
      if (r) return r;
    }
    // ドリル SRS の共通正本 (2026-11-12, docs/drill.md): /api/drill/*。漢字 (/api/kanji/*) 以外の紙ドリルの state。Kairos の認証のみ。
    if (path.startsWith("/api/drill/")) {
      const { drillRoute } = await import("./drill.js");
      const r = await drillRoute(req, rawEnv, url, { admin: authed(req, rawEnv), json });
      if (r) return r;
    }
    // 採点台帳 sheet_log の正本 (2026-12-03, docs/drill.md「採点台帳」): /api/sheet_log・/api/sheet_log/report。Kairos の認証のみ。
    if (path === "/api/sheet_log" || path.startsWith("/api/sheet_log/")) {
      const { sheetLogRoute } = await import("./sheetlog.js");
      const r = await sheetLogRoute(req, rawEnv, url, { admin: authed(req, rawEnv), json });
      if (r) return r;
    }
    // ?t=<APP_TOKEN> で来たら Cookie を焼いて / に戻す (PWA インストール前の初回だけ使う)
    const t = url.searchParams.get("t");
    if (t !== null) {
      if (!safeEq(t, env.APP_TOKEN)) return new Response("forbidden", { status: 403 });
      return new Response(null, {
        status: 302,
        headers: {
          Location: "/",
          "Set-Cookie": `${COOKIE}=${encodeURIComponent(t)}; Path=/; Max-Age=${COOKIE_MAX_AGE}; HttpOnly; Secure; SameSite=Lax`,
        },
      });
    }

    // 静的ファイル。manifest と sw は認証なしでも配る (インストール後に Cookie が切れても殻は動くように)
    if (path === "/manifest.webmanifest")
      return new Response(MANIFEST, { headers: { "Content-Type": "application/manifest+json" } });
    if (path === "/sw.js")
      return new Response(SW_JS, { headers: { "Content-Type": "text/javascript", "Cache-Control": "no-cache" } });
    if (path === "/icon-192.png" || path === "/icon-512.png") {
      const b64 = path.includes("192") ? ICON_192_B64 : ICON_512_B64;
      const bin = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      return new Response(bin, { headers: { "Content-Type": "image/png", "Cache-Control": "public, max-age=86400" } });
    }

    if (!authed(req, env)) {
      if (path.startsWith("/api/")) return json({ error: "unauthorized" }, 401);
      return new Response(
        "<!doctype html><meta charset=utf-8><meta name=viewport content='width=device-width'>" +
          "<p style='font-family:sans-serif;padding:24px'>このアプリはトークン付きの URL から開いてください (?t=…)。<br>配布されたリンクから開き直してください。</p>",
        { status: 401, headers: { "Content-Type": "text/html; charset=utf-8" } }
      );
    }

    if (path === "/" || path === "/index.html") {
      const preview = url.searchParams.get("preview") === "d1", backend = preview ? "d1" : env.DATA_BACKEND || "notion";
      let html = APP_HTML.replace('<script>', '<script>window.KAIROS_STORAGE=' + JSON.stringify(backend) + ';window.KAIROS_PREVIEW=' + JSON.stringify(preview) + ';');
      return new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-cache" } });
    }

    try {
      if (req.headers.get("X-Kairos-Validation") === "readonly" && req.method === "GET") env = { ...env, READ_ONLY_VALIDATION: true };
      if (req.headers.get("X-Kairos-Preview") === "d1") env = { ...env, DATA_BACKEND: "d1", D1_READ_ONLY: true };
      if (env.DATA_BACKEND === "d1") env = await d1Environment(env);
      if (path.startsWith("/api/storage/")) return await storageRoute(req, env, url, json);
      if (path.startsWith("/api/knowledge/")) return env.DATA_BACKEND === "d1" ? await knowledgeRoute(req, env, url, json) : json({ error: "Knowledge API needs the D1 backend" }, 409);
      if (path.startsWith("/api/data/") && env.DATA_BACKEND === "d1") {
        if (!(["GET", "POST", "PATCH"].includes(req.method) || (req.method === "DELETE" && path.startsWith("/api/data/blocks/")))) return json({ error: "method not allowed" }, 405);
        const raw = req.method === "GET" ? null : await req.text();
        const out = await d1Notion(env, path.slice('/api/data'.length) + url.search, { method: req.method, ...(raw === null ? {} : { body: raw }) });
        // 開始の打刻 (2026-11-14): AIセッション が書かれたら launch_log の session_at へ。MCP の kairos_begin／kairos_update もクラウドの直接 PATCH もここを通る。打刻は補助なので失敗しても応答は返す
        const sm = req.method === "PATCH" ? path.match(/^\/api\/data\/pages\/([0-9a-f-]{32,36})$/) : null;
        if (sm) { try { if (JSON.parse(raw).properties?.["AIセッション"]?.url) await launchStamp(env, sm[1]); } catch (e) { /* 打刻は補助 */ } }
        return json(out);
      }
      if (path.startsWith("/api/lab/")) return env.DATA_BACKEND === "d1" ? json({ error: "Legacy migration API is disabled after D1 cutover" }, 410) : await labRoute(req, env, url, json);
      if (path === "/api/tasks" && req.method === "GET") {
        // 応答は rev ごとに D1 へ置いて isolate をまたいで使い回す (2026-10-21, タブ切り替えの遅さ対策)
        const payload = (view) => cachedJson(env, "tasks:" + view, async () => {
          const [tasks, wip, dl, cp] = await Promise.all([listTasks(env, view), wipCount(env).catch(() => null), delegates(env), companions(env)]);
          return { view, today: todayJst(), tasks, wip, delegates: dl, companions: cp.list, companionsOk: cp.ok, phoneEnv: cp.ok ? (await phoneEnvName(env)) : undefined };
        }, { shouldStore: (d) => d.companionsOk !== false });
        // ?views=a,b,c: 画面のタブ件数用。6 本を別々に引くと別 isolate で全件読み込みが 6 回走るので、1 リクエストにまとめる
        const multi = url.searchParams.get("views");
        if (multi !== null) {
          const names = [...new Set(multi.split(",").map((s) => s.trim()).filter(Boolean))].slice(0, 12);
          const out = {};
          await Promise.all(names.map(async (n) => { out[n] = await payload(n); }));
          return json({ views: out });
        }
        const view = url.searchParams.get("view") ?? "today";
        const data = await payload(view);
        // ?ai=1: まとめて・自動進行・静かな時間の候補。同日着手と本人の手番を外す (2026-12-19)
        if (url.searchParams.get("ai") === "1" && typeof filterAiCandidates === "function") {
          return json({ ...data, tasks: filterAiCandidates(data.tasks), ai: true });
        }
        return json(data);
      }
      if (path === "/api/search" && req.method === "GET") {
        const q = (url.searchParams.get("q") ?? "").trim().slice(0, 100);
        const all = url.searchParams.get("all") === "1";
        return json({ q, all, today: todayJst(), tasks: await searchTasks(env, q, all) });
      }
      if (path === "/api/tasks" && req.method === "POST") {
        const body = await req.json().catch(() => ({}));
        const name = String(body.name ?? "").trim();
        if (!name) return json({ error: "name required" }, 400);
        const projectId = /^[0-9a-f-]{32,36}$/.test(String(body.projectId ?? "")) ? body.projectId : null;
        const envTags = Array.isArray(body.env) ? body.env.map((x) => String(x).trim()).filter(Boolean).slice(0, 6) : null;
        // 決める・習慣タブ (2026-11-15): タスクではなく判断・習慣を作る
        if (body.tab === "review") return json({ decision: await quickAddDecision(env, name) }, 201);
        if (body.tab === "habits") return json({ habit: await quickAddHabit(env, name) }, 201);
        // 役割タブ (2026-11-15): タスクを作ってその役割の 今週の目標 (今週の石) に置く。Tasks に役割の列は無いので、役割とタスクを結ぶのはこの石だけ
        if (body.tab === "roles") {
          const roleId = /^[0-9a-f-]{32,36}$/.test(String(body.roleId ?? "")) ? body.roleId : null;
          if (!roleId) return json({ error: "roleId required" }, 400);
          const known = (await rolesAll(env)).some((r) => r.id.replace(/-/g, "") === roleId.replace(/-/g, ""));
          if (!known) return json({ error: "unknown role" }, 400);
          const task = await quickAdd(env, name, projectId, envTags, {});
          // 石を置けなくてもタスクはできている。500 にすると画面が再送して同じタスクが 2 件になるので、201 で失敗を伝える
          try { return json({ task, role: await setRoleGoal(env, roleId, task.id) }, 201); }
          catch (e) { return json({ task, role: null, roleError: String(e.message || e).slice(0, 200) }, 201); }
        }
        const opts = addDefaults(body.tab, body);
        if (body.tab === "delegated" && !opts.owner) return json({ error: "owner required" }, 400);
        try { return json({ task: await quickAdd(env, name, projectId, envTags, opts) }, 201); }
        catch (e) { if (/担当の選択肢/.test(e.message)) return json({ error: e.message }, 400); throw e; }
      }
      // 📁 PJ別の見出し (Phase B-7/8, 2026-10-06): 進行中 PJ の ゴール・完了条件・件数・クローズ候補
      if (path === "/api/projects" && req.method === "GET") return json(await cachedJson(env, "projects", async () => { const projects = await projectsInfo(env); return { today: todayJst(), projects, diag: statsDiag }; }));
      const mpc = path.match(/^\/api\/projects\/([0-9a-f-]{32,36})\/close$/);
      if (mpc && req.method === "POST") {
        const b = await req.json().catch(() => ({}));
        return json(await closeProject(env, mpc[1], String(b.note ?? "").replace(/\s+/g, " ").trim().slice(0, 300)));
      }
      if (path === "/api/shopping" && req.method === "GET") return json(await cachedJson(env, "shopping", () => shopping(env)));
      if (path === "/api/quadrant" && req.method === "GET") return json(await quadrant(env));
      if (path === "/api/habits/due" && req.method === "GET") return json({ today: todayJst(), habits: await habitsDue(env) });
      if (path === "/api/habits" && req.method === "GET") return json(await cachedJson(env, "habits", () => habitsTracker(env)));
      const mhu = path.match(/^\/api\/habits\/log\/([0-9a-f-]{32,36})\/undo$/);
      if (mhu && req.method === "POST") return json(await habitLogUndo(env, mhu[1]));
      const mhl = path.match(/^\/api\/habits\/([0-9a-f-]{32,36})\/log$/);
      if (mhl && req.method === "POST") { const b = await req.json().catch(() => ({})); return json({ log: await habitLog(env, mhl[1], b.done !== false, String(b.note ?? "").trim()) }); }
      const mtg = path.match(/^\/api\/tasks\/([0-9a-f-]{32,36})\/graph$/);
      if (mtg && req.method === "GET") return json(await taskGraph(env, mtg[1]));
      // 🔗 PJ の依存 (Phase C-11): ガント／依存順タイムライン用
      const mpd = path.match(/^\/api\/projects\/([0-9a-f-]{32,36})\/deps$/);
      if (mpd && req.method === "GET") return json(await projectDeps(env, mpd[1]));
      // 🗂 見直し (Phase C-9): 問いの一覧と、答えの書き込み
      // 決めるタブ (2026-11-03 遅い件): 一覧と同じく応答を D1 に置いて使い回す。答える・タスクを動かすなど書き込みがあれば rev が進んで外れる
      if (path === "/api/review" && req.method === "GET") return json(await cachedJson(env, "review", () => reviewQuestions(env)));
      const mrv = path.match(/^\/api\/review\/(decision|verify|task-carry|habit|deps|dates)\/([0-9a-f-]{32,36})$/);
      if (mrv && req.method === "POST") {
        const b = await req.json().catch(() => ({}));
        return json(await reviewAnswer(env, mrv[1], mrv[2], String(b.answer ?? ""), String(b.note ?? "")));
      }
      // 🧭 役割タブ (Phase B-6): 読むだけ。書くのは 今週の目標 (今週の石) だけ
      if (path === "/api/roles" && req.method === "GET") return json(await cachedJson(env, "roles", () => rolesInfo(env)));
      if (path === "/api/where" && req.method === "GET") return json(await whereNow(env));
      // 📊 ボタンのタップ回数 (2026-10-20): シートのボタン配置を使用頻度で決めるための計測。日 × ボタン名 の回数だけを D1 に持つ (誰が・どのタスクかは持たない)
      // まとめてボタンの指紋 (2026-11-27, launches.js の metaFps): GET で key ごとの直近の指紋、POST {key, fp} で押した記録を 1 行
      if (path === "/api/meta/fp" && req.method === "GET") return json({ keys: await metaFps(env) });
      if (path === "/api/meta/fp" && req.method === "POST") {
        const b = await req.json().catch(() => ({}));
        const key = String(b.key || "").replace(/[^a-z0-9_-]/gi, "").slice(0, 20), fp = String(b.fp || "").replace(/[^0-9a-f]/g, "").slice(0, 16);
        if (!key || !fp) return json({ ok: false, error: "key と fp が要る" }, 400);
        return json(await launchAdd(env, { taskId: "meta:" + key, entry: "meta", rule: "fp:" + fp }));
      }
      if (path === "/api/reqlog" && req.method === "GET") return json(await reqLogReport(env, Number(url.searchParams.get("days")) || 1, Number(url.searchParams.get("limit")) || 200));
      if (path === "/api/taps" && req.method === "POST") return json(await tapsAdd(env, await req.json().catch(() => ({}))));
      if (path === "/api/taps" && req.method === "GET") return json(await tapsReport(env, Number(url.searchParams.get("days")) || 30));
      // 🔀 入口の切り分け (2026-10-29): 規則・空の実行環境の埋め込み・入口別の週次集計。規則は launches.js の 1 か所
      if (path === "/api/entry/rules" && req.method === "GET") return json(ENTRY_RULES);
      if (path === "/api/entry/fill" && req.method === "POST") return json(await entryFill(env, url.searchParams.get("dry") === "1"));
      if (path === "/api/entry/weekly" && req.method === "GET") return json(await entryWeekly(env, Number(url.searchParams.get("weeks")) || 4));
      if (path === "/api/entry/log" && req.method === "GET") return json({ rows: await launchRows(env, Date.now() - Math.max(1, Math.min(90, Number(url.searchParams.get("days")) || 7)) * 86400000) });
      const mpg = path.match(/^\/api\/page\/([0-9a-f-]{32,36})$/);
      if (mpg && req.method === "GET") return json(await readerPage(env, mpg[1]));
      const mrg = path.match(/^\/api\/roles\/([0-9a-f-]{32,36})\/goal$/);
      if (mrg && req.method === "POST") {
        const b = await req.json().catch(() => ({}));
        const taskId = /^[0-9a-f-]{32,36}$/.test(String(b.taskId ?? "")) ? b.taskId : null;
        return json({ role: await setRoleGoal(env, mrg[1], taskId) });
      }
      const mc = path.match(/^\/api\/tasks\/([0-9a-f-]{32,36})\/chain$/);
      if (mc && req.method === "GET") return json(await resolveChain(env, mc[1]));
      const md = path.match(/^\/api\/tasks\/([0-9a-f-]{32,36})\/detail$/);
      if (md && req.method === "GET") return json(await taskDetail(env, md[1]));
      // 🤖 起動前の空振り判定 (2026-12-19)。kairos_begin と画面が同じ結果を見る
      const mwf = path.match(/^\/api\/tasks\/([0-9a-f-]{32,36})\/whiff$/);
      if (mwf && req.method === "GET") {
        const cur = await getTask(env, mwf[1]);
        if (typeof attachWhiff === "function") try { await attachWhiff(env, [cur], todayJst()); } catch (e) { /* 印は補助 */ }
        const resume = url.searchParams.get("resume") === "1";
        const gate = typeof guardLaunch === "function" ? await guardLaunch(env, cur, { resume }) : { ok: true };
        return json({ ok: gate.ok !== false, error: gate.error || null, touchedToday: !!cur.touchedToday, userTurn: !!cur.userTurn, aiSkip: !!cur.aiSkip, aiTo: cur.aiTo, message: cur.whiffMessage || gate.error || null, reason: gate.reason || null });
      }
      // ⏭ 先行タスクを置き換える (2026-10-07, 依存の洗い出し A): body {ids:[...]} を 先行タスク にそのまま入れる (空で全部外す)。自分自身と循環は弾く
      const mpr = path.match(/^\/api\/tasks\/([0-9a-f-]{32,36})\/preds$/);
      if (mpr && req.method === "POST") {
        const b = await req.json().catch(() => ({}));
        const me = mpr[1].replace(/-/g, "");
        const ids = [...new Set((Array.isArray(b.ids) ? b.ids : []).map(String).filter((x) => /^[0-9a-f-]{32,36}$/.test(x)).map((x) => x.replace(/-/g, "")))].filter((x) => x !== me);
        for (const pid of ids) { // pid の先行を辿って自分に戻るなら循環
          const { chain, cycle } = await resolveChain(env, pid);
          if (cycle || chain.some((t) => t.id.replace(/-/g, "") === me)) return json({ error: "cycle", with: pid }, 400);
        }
        const task = await patchTask(env, mpr[1], { "先行タスク": { relation: ids.map((id) => ({ id })) } });
        projStatCache.at = 0;
        return json({ task });
      }

      // 取り消し (2026-10-02): Kairos が操作前の値を控えておき、↩ で渡してくる。渡された列だけ戻す
      const mr = path.match(/^\/api\/tasks\/([0-9a-f-]{32,36})\/restore$/);
      if (mr && req.method === "POST") {
        const b = await req.json().catch(() => ({}));
        const props = {};
        if (b.done === false) Object.assign(props, reopenProps());
        if ("due" in b) props["期日"] = { date: b.due ? { start: b.due } : null };
        if ("startRaw" in b) props["開始日"] = { date: b.startRaw ? { start: b.startRaw } : null };
        if ("status" in b && b.status) props["ステータス"] = { status: { name: b.status } };
        if ("owner" in b) props["担当"] = { select: b.owner ? { name: b.owner } : null };
        if ("desc" in b) props["説明"] = { rich_text: [{ text: { content: String(b.desc ?? "").slice(0, 1900) } }] };
        if ("mitRaw" in b) props["今日の3つ"] = { date: b.mitRaw ? { start: b.mitRaw } : null }; // 延期で外した ⭐ の取り消し (2026-10-23)
        if ("aiTo" in b && !b.aiTo && (await getTask(env, mr[1])).aiTo) Object.assign(props, duetClear()); // 📮 Duet に渡したのを取り消す (2026-12-22)
        if ("aiSince" in b) props["AI処理開始"] = { date: b.aiSince ? { start: b.aiSince } : null };
        if (Array.isArray(b.env)) props["実行環境"] = { multi_select: b.env.map((name) => ({ name })) }; // 🌅 早朝向き の付け外しの取り消し (2026-10-12)
        // PJ の付け替えの取り消し (2026-10-06)。控えと今が違うときだけ戻す (他の操作の取り消しで PJ を触らない)
        if (Array.isArray(b.projectIds)) {
          const cur = await getTask(env, mr[1]);
          const want = b.projectIds.map((x) => String(x).replace(/-/g, "")).sort().join(","), have = cur.projectIds.map((x) => x.replace(/-/g, "")).sort().join(",");
          if (want !== have) { props["関連プロジェクト"] = { relation: b.projectIds.map((id) => ({ id })) }; projStatCache.at = 0; }
        }
        if (Array.isArray(b.predIds)) { // 先行タスクの取り消し (2026-10-07)。控えと今が違うときだけ
          const cur = await getTask(env, mr[1]);
          const want = b.predIds.map((x) => String(x).replace(/-/g, "")).sort().join(","), have = cur.predIds.map((x) => x.replace(/-/g, "")).sort().join(",");
          if (want !== have) { props["先行タスク"] = { relation: b.predIds.map((id) => ({ id })) }; projStatCache.at = 0; }
        }
        if (!Object.keys(props).length) return json({ error: "nothing to restore" }, 400);
        return json({ task: await patchTask(env, mr[1], props) });
      }
      const m = path.match(/^\/api\/tasks\/([0-9a-f-]{32,36})\/(done|reopen|defer|wait|human|mac|start|skip|dup|evening|daytime|ai|ai-clear|duet-claim|delegate|mit|mit-clear|due|project|doing|todo|morning|morning-clear|env)$/);
      if (m && req.method === "POST") {
        const [, id, action] = m;
        // 🤖 を押した印。Claude を起動する直前に立て、Claude が終了時に空にする (§11)。ai-clear は人が手で外す用
        if (action === "ai") {
          const cur = await getTask(env, id);
          // resume=1 (2026-10-06): 「前回の Claude セッションを開く」。同じチャットの続きなので AIセッション は残し、種別も前回のまま。印だけ立て直す
          const resume = url.searchParams.get("resume") === "1";
          // 空振り防止 (2026-12-19): 同日の重ね開きと、本人の手番のままの再起動では AI処理開始 を立てない
          if (typeof guardLaunch === "function") {
            const gate = await guardLaunch(env, cur, { resume });
            if (!gate.ok) return json({ error: gate.error, userTurn: !!gate.userTurn, touchedToday: !!gate.touchedToday, reason: gate.reason }, gate.status || 409);
          }
          // AI処理種別 (2026-10-03)。resume でも mode= が来ていればそれに従う (2026-10-08: 前回のセッションで「更新」を頼むとき)
          const mq = url.searchParams.get("mode");
          const mode = mq === "update" ? "更新" : mq === "run" ? "実行" : (resume ? (cur.aiMode || "実行") : "実行");
          // 📮 Duet (2026-12-22): 外から起こす口が無いので、ここでは印を付けるだけ。AI処理開始・launch_log の打刻は便が取ったとき (duet-claim) に付ける。
          // 即時に知らせる方法ができたら、下の patchTask のあとに 1 行足す (印は残るので、知らせが届かなくても便が拾う)
          if (url.searchParams.get("provider") === "duet") {
            if (cur.done) return json({ error: "完了済みのタスクは渡せません" }, 409);
            if (cur.aiActive) return json({ error: "AI が処理中です。終わってから渡してください" }, 409);
            const b = await req.json().catch(() => ({}));
            const note = String(b?.note ?? "").trim().slice(0, 800);
            const props = { "AI渡し先": { select: { name: "Duet" } }, "AI渡し時刻": { date: { start: new Date().toISOString() } }, "AI追加指示": { rich_text: note ? [{ text: { content: note } }] : [] }, "AI処理開始": { date: null }, "AI処理種別": { select: { name: mode } } };
            if (cur.status === "人対応" || cur.status === MAC_WAIT) props["ステータス"] = { status: { name: "進行中" } };
            return json({ task: await patchTask(env, id, props) });
          }
          // AIセッション は前回の URL が残っていると新セッションと紛れるので空にしてから Claude に書かせる (resume のときは残す)
          const props = { "AI処理開始": { date: { start: new Date().toISOString() } }, "AI処理種別": { select: { name: mode } }, ...(resume ? {} : { "AIセッション": { url: null } }), ...(cur.aiTo ? duetClear() : {}) }; // Duet 待ちをほかの AI に渡し直したら、Duet の印は外す
          if (cur.status === "人対応" || cur.status === MAC_WAIT) props["ステータス"] = { status: { name: "進行中" } }; // 人対応・Mac待ち を Claude に渡し直したら進行中へ (Mac待ち は 2026-11-17)
          const task = await patchTask(env, id, props);
          // 入口の打刻 (2026-10-29): どの入口へ飛んだかを launch_log に 1 行。失敗しても 🤖 の印は返す
          try {
            if (cur.projectIds.length) { const names = await projectNames(env).catch(() => new Map()); cur.project = cur.projectIds.map((pid) => names.get(pid)).filter(Boolean).join(" / ") || null; }
            const entry = launchEntry(cur, url.searchParams.get("provider") || "claude", resume ? cur.aiSession : null);
            await launchAdd(env, { taskId: id, entry, repo: entry === "cloud" ? cloudRepo((cur.name || "") + " " + (cur.project || "")) : null, mode, resume, device: url.searchParams.get("dev"), rule: classifyEntry(cur).entry });
          } catch (e) { /* 打刻は補助 */ }
          return json({ task });
        }
        if (action === "ai-clear") {
          const queued = (await getTask(env, id)).aiTo; // 順番待ちの 📮 も「解除」で外す
          return json({ task: await patchTask(env, id, { "AI処理開始": { date: null }, "AI処理種別": { select: null }, ...(queued ? duetClear() : {}) }) });
        }
        // 📮 Duet の便がタスクを取る (2026-12-22)。便が重なっても 1 つだけが取れる。前の便が途中で落ちたもの (2 時間超) は取り直せるが、
        // 渡してから DUET_MAX_TRIES 回取っても終わらないものは、同じ所で落ち続けるので 人対応 にして本人へ返す
        if (action === "duet-claim") {
          const cur = await getTask(env, id);
          if (cur.aiTo !== "Duet" || cur.done) return json({ error: "Duet に渡されていないタスクです" }, 409);
          if (cur.aiActive) return json({ error: "Duet の別の便が処理中です", busy: true }, 409);
          const since = Date.parse(cur.aiToAt ?? "") || Date.now() - 7 * 86400000;
          const tries = (await launchRows(env, since)).filter((x) => x.entry === "duet" && x.task_id === id.replace(/-/g, "")).length;
          if (tries >= DUET_MAX_TRIES) {
            const why = `Duet 停止 (${todayJst()}): ${tries} 回取りかかって途中で止まったため、本人へ戻した`;
            const rest = (cur.rawDesc ?? "").replace(/^Duet 停止 \([^)]*\): .*\n?/m, "");
            await patchTask(env, id, { "ステータス": { status: { name: "人対応" } }, "AI処理開始": { date: null }, "AI処理種別": { select: null }, "説明": { rich_text: [{ text: { content: (why + (rest ? "\n" + rest : "")).slice(0, 1900) } }] } });
            return json({ error: `${tries} 回取りかかって途中で止まったため、人対応 に戻しました`, gaveUp: true }, 409);
          }
          if (!(await claimDuet(env, id, { staleMs: AI_ACTIVE_MS }))) return json({ error: "Duet の別の便が先に取りました", busy: true }, 409);
          try { await launchAdd(env, { taskId: id, entry: "duet", mode: cur.aiMode || "実行", device: null, rule: classifyEntry(cur).entry }); } catch (e) { /* 打刻は補助 */ }
          return json({ ok: true, mode: cur.aiMode || "実行", note: cur.aiNote, handedAt: cur.aiToAt, attempt: tries + 1 });
        }
        // 家族へ委任 (2026-10-01): 担当 を立てる。to= 空で自分に戻す。選択肢に無い名前は 400
        if (action === "delegate") {
          const to = (url.searchParams.get("to") ?? "").trim();
          const dl = await delegates(env);
          if (to && !dl.includes(to)) return json({ error: `to must be one of ${dl.join("/")} or empty` }, 400);
          return json({ task: await patchTask(env, id, { "担当": { select: to ? { name: to } : null } }) });
        }
        if (action === "done" || action === "skip" || action === "dup") {
          // 完了の前後で依存を見る: 先行が残っていれば pendingPreds (その場で聞く)、後続が着手可になれば unblocked (トースト)
          const before = await getTask(env, id);
          const pendingPreds = (await Promise.all(before.predIds.map((pid) => getTask(env, pid)))).filter((p) => !p.done);
          let props = doneProps();
          props["AI処理開始"] = { date: null }; props["AI処理種別"] = { select: null }; // 完了したら 🤖 処理中 の印は外す
          // 理由・メモ 1行 (2026-10-06): note= があれば 完了 でも説明欄の先頭に残す。見送り／重複は従来の根拠行の末尾に「: メモ」で続ける
          const memo = (url.searchParams.get("note") ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
          if (action === "skip" || action === "dup" || memo) {
            const desc = (before.rawDesc ?? "");
            const withName = (url.searchParams.get("with") ?? "").trim().slice(0, 120);
            const head = action === "skip" ? "見送り" : action === "dup" ? "重複のため完了" : "完了";
            const note = (action === "skip"
              ? `見送り (${todayJst()}, PWA)`
              : action === "dup" ? `重複のため完了 (${todayJst()}, PWA${withName ? `, 相手: ${withName}` : ""})` // 操作規約 §4-1 の「根拠1行」
              : `完了 (${todayJst()}, PWA)`) + (memo ? `: ${memo}` : "");
            props["説明"] = { rich_text: [{ text: { content: (!memo && desc.startsWith(head)) ? desc : (note + (desc ? "\n" + desc : "")).slice(0, 1900) } }] };
          }
          const task = await patchTask(env, id, props);
          const succs = await Promise.all(before.succIds.map((sid) => getTask(env, sid)));
          const unblocked = succs.filter((s) => !s.done && !s.blocked);
          // 関連タスクの見直し (2026-11-17, docs/rules.md §5-4): ?related=1 のときだけ、閉じたことで動く未完了 (親・兄弟・残った子・同じ PJ) を返す。
          // 画面の 1 タップは速さを優先して読まない (MCP の kairos_task_action が付ける)。読めなくても完了は返す
          let related;
          if (url.searchParams.get("related") === "1") { try { related = await relatedOnClose(env, before, id); } catch (e) { related = { error: String(e?.message ?? e).slice(0, 200) }; } }
          return json({ task, pendingPreds, unblocked, ...(related ? { related } : {}) });
        }
        // 今夜に送る = 開始日を「今日 18:00 (JST)」の日時に。今日に戻す = 日付だけの今日に
        if (action === "evening") return json({ task: await patchTask(env, id, { "開始日": { date: { start: `${todayJst()}T18:00:00+09:00` } } }) });
        if (action === "daytime") return json({ task: await patchTask(env, id, { "開始日": { date: { start: todayJst() } } }) });
        if (action === "reopen") return json({ task: await patchTask(env, id, reopenProps()) });
        // 待ちに (GTD の Waiting For, 2026-10-06): who= があれば説明欄の先頭に「待ち (日付, PWA): 相手」を1行。既に 待ち 行があれば置き換える
        if (action === "wait") {
          const props = { "ステータス": { status: { name: "待ち" } } };
          const who = (url.searchParams.get("who") ?? "").replace(/\s+/g, " ").trim().slice(0, 120);
          if (who) {
            const cur = await getTask(env, id);
            const rest = (cur.rawDesc ?? "").replace(/^待ち \([^)]*\): .*\n?/m, "");
            props["説明"] = { rich_text: [{ text: { content: (`待ち (${todayJst()}, PWA): ${who}` + (rest ? "\n" + rest : "")).slice(0, 1900) } }] };
          }
          return json({ task: await patchTask(env, id, props) });
        }
        // ⭐ 今日の3つ (MIT, 2026-10-06): 今日の日付を入れる／外す。4件目以降も入れられるが Kairos 側で件数を警告する
        if (action === "mit") { // 開始日が未来なら今日に戻す (今日やると決めたのだから, 2026-10-07)
          const cur = await getTask(env, id);
          const props = { "今日の3つ": { date: { start: todayJst() } } };
          if (cur.start && cur.start > todayJst()) props["開始日"] = { date: { start: todayJst() } };
          return json({ task: await patchTask(env, id, props) });
        }
        if (action === "mit-clear") return json({ task: await patchTask(env, id, { "今日の3つ": { date: null } }) });
        // PJ を付け替える (B-7 の残り, 2026-10-06): to= に PJ の id、空なら PJ から外す。1 件だけ持つ (複数 PJ は Claude で)
        if (action === "project") {
          const to = (url.searchParams.get("to") ?? "").trim();
          if (to && !/^[0-9a-f-]{32,36}$/.test(to)) return json({ error: "to must be a page id or empty" }, 400);
          const task = await patchTask(env, id, { "関連プロジェクト": { relation: to ? [{ id: to }] : [] } });
          projStatCache.at = 0;
          if (to) { const names = await projectNames(env).catch(() => new Map()); task.project = names.get(to) ?? null; }
          return json({ task });
        }
        // 期日を置き直す (Phase C-11, 2026-10-06): 依存の矛盾 (後続の期日 < 先行の期日) を「先行に揃える」で直すため。開始日が新しい期日より後なら同じ日に戻す
        if (action === "due") {
          const d = url.searchParams.get("date") ?? "";
          if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return json({ error: "date=YYYY-MM-DD required" }, 400);
          const cur = await getTask(env, id);
          const props = { "期日": { date: { start: d } } };
          if (cur.start && cur.start > d) props["開始日"] = { date: { start: d } };
          return json({ task: await patchTask(env, id, props), startMoved: !!props["開始日"] });
        }
        // 人対応 (2026-10-03, §11-6): Claude が「人の手が要る」で止めたときの印。手で付けるときは 🤖 の印も外す
        if (action === "human") return json({ task: await patchTask(env, id, { "ステータス": { status: { name: "人対応" } }, "AI処理開始": { date: null }, "AI処理種別": { select: null } }) });
        // 🖥 Mac待ち (2026-11-17): Mac・ブラウザに届かなかっただけで止めるときの印。人対応 と同じく 🤖 の印を外す。
        // note= があれば説明の先頭に「Mac待ち (日付): 理由」を 1 行 (待ち の行と同じ要領で、既にあれば置き換える)。人対応 などへ移すときは残っても害はないが、次に mac で止めると置き換わる
        if (action === "mac") {
          const props = { "ステータス": { status: { name: MAC_WAIT } }, "AI処理開始": { date: null }, "AI処理種別": { select: null } };
          const why = (url.searchParams.get("note") ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
          if (why) {
            const cur = await getTask(env, id);
            const rest = (cur.rawDesc ?? "").replace(/^Mac待ち \([^)]*\): .*\n?/m, "");
            props["説明"] = { rich_text: [{ text: { content: (`Mac待ち (${todayJst()}): ${why}` + (rest ? "\n" + rest : "")).slice(0, 1900) } }] };
          }
          return json({ task: await patchTask(env, id, props) });
        }
        // 状態の切替 (2026-10-07, 利用者「人対応に変更するボタンがあってもいいかも」): シートの 🚦 状態 から 未着手／進行中 にも戻せる。進行中 は WIP に数える
        if (action === "doing") return json({ task: await patchTask(env, id, { "ステータス": { status: { name: "進行中" } } }) });
        // 🌅 早朝向き (2026-10-12 利用者と決定): 実行環境 に「早朝」を足す／外す。家にいて家族は起きていない・音は出せない・時間はかけられる、という条件のタスク
        // 状況タグの付け替え (2026-10-13): set=カンマ区切り で 実行環境 を丸ごと置く。シートの「できる状況」のトグルが使う。選択肢はスキーマから読んで検証する
        if (action === "env") {
          const ds = await notion(env, `/data_sources/${env.TASKS_DATA_SOURCE_ID}`).catch(() => null);
          const allowed = new Set((ds?.properties?.["実行環境"]?.multi_select?.options ?? []).map((o) => o.name));
          const phone = PHONE_ENV_NAMES.find((n) => allowed.has(n)) ?? (await phoneEnvName(env));
          const set = normEnvTags((url.searchParams.get("set") ?? "").split(",").map((x) => x.trim()).filter(Boolean), phone).filter((x) => !allowed.size || allowed.has(x));
          return json({ task: await patchTask(env, id, { "実行環境": { multi_select: [...new Set(set)].map((name) => ({ name })) } }) });
        }
        if (action === "morning" || action === "morning-clear") {
          const cur = await getTask(env, id);
          const env2 = cur.env.filter((x) => x !== "早朝"); if (action === "morning") env2.push("早朝");
          return json({ task: await patchTask(env, id, { "実行環境": { multi_select: env2.map((name) => ({ name })) } }) });
        }
        if (action === "todo") return json({ task: await patchTask(env, id, { "ステータス": { status: { name: "未着手" } } }) });
        // 「明日へ」「週末に」「来週に」「開始日を選ぶ」はどれも **開始日** を動かす操作 (2026-09-27 決定)。
        // 期日 (2026-10-07 夜, 利用者と決定): 条件付きで一緒に動かす。
        //   (a) 期日が新しい開始日より前 (そのままだと期限切れで始まる) → 期日も同じ日に
        //   (b) 期日 ＝ 元の開始日 (「その日にやる」1 日タスク) → 期日も同じ日に
        //   それ以外 (先の締切) は触らない。常に揃えると来月締切のタスクを週末に送ったとき締切が土曜に縮む
        if (action === "start" || action === "defer") {
          let d;
          if (action === "start") {
            d = url.searchParams.get("date") ?? "";
            if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return json({ error: "date=YYYY-MM-DD required" }, 400);
          } else {
            const to = url.searchParams.get("to");
            if (to === "weekend" || to === "nextweek") d = deferTo(to);
            else {
              const days = Math.min(30, Math.max(1, parseInt(url.searchParams.get("days") ?? "1", 10) || 1));
              d = deferDate(days);
            }
          }
          const cur = await getTask(env, id);
          const props = { "開始日": { date: { start: d } } };
          if (cur.due && (cur.due < d || (cur.start && cur.due === cur.start))) props["期日"] = { date: { start: d } };
          // ⭐ 今日の3つ (2026-10-23 利用者「明日以降にスワイプしても今日の3つから消えない」): 開始日を未来へ送るなら ⭐ も外す。
          // 外さないと 今日やる の ⭐ 合流が拾い直し、開始日まで今日に書き戻して延期が打ち消される
          const mitCleared = cur.mit && d > todayJst();
          if (mitCleared) props["今日の3つ"] = { date: null };
          return json({ task: await patchTask(env, id, props), dueMoved: !!props["期日"], mitCleared });
        }
      }
      return json({ error: "not found" }, 404);
    } catch (e) {
      return json({ error: String(e?.message ?? e) }, 502);
    }
  },
};

// ---- 要求ログ (2026-11-14, docs/logging.md) ----
// 何が起きたかを後から追えるように残す。2 段:
//  1. 全要求を 1 行の JSON で console.log → Cloudflare の Workers Logs (wrangler.toml の observability。保持と入れ替えは Cloudflare 側)。D1 に負荷をかけない
//  2. 失敗 (5xx) と遅い要求 (REQLOG_SLOW_MS 以上、既定 3 秒) だけ D1 の req_log に残し、書くたびに REQLOG_KEEP_DAYS (既定 30 日) より古い行を捨てる (ローテーション)
// パスの ID は :id に丸め、クエリ文字列 (note= などの本文) は残さない。記録は補助で、失敗しても応答には影響させない
const REQLOG_SLOW_MS = 3000, REQLOG_KEEP_DAYS = 30;
const reqRoute = (path) => String(path).split("?")[0].replace(/[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}/gi, ":id").slice(0, 120);
let reqLogReady = null;
function reqLogInit(env) {
  return (reqLogReady ||= env.DB.prepare("CREATE TABLE IF NOT EXISTS req_log(ts TEXT NOT NULL, method TEXT NOT NULL, route TEXT NOT NULL, status INTEGER NOT NULL, ms INTEGER NOT NULL, src TEXT, err TEXT)").run()
    .then(() => env.DB.prepare("CREATE INDEX IF NOT EXISTS req_log_ts ON req_log(ts)").run())
    .catch((e) => { reqLogReady = null; throw e; }));
}
async function reqLogAdd(env, row) {
  await reqLogInit(env);
  const keep = Math.max(1, Number(env.REQLOG_KEEP_DAYS) || REQLOG_KEEP_DAYS);
  await env.DB.batch([
    env.DB.prepare("INSERT INTO req_log(ts,method,route,status,ms,src,err) VALUES(?,?,?,?,?,?,?)").bind(row.ts, row.method, row.route, row.status, row.ms, row.src, row.err),
    env.DB.prepare("DELETE FROM req_log WHERE ts<?").bind(new Date(Date.now() - keep * 86400000).toISOString()),
  ]);
}
function reqNote(env, ctx, { method, path, status, ms, src, res }) {
  try {
    const route = reqRoute(path), slowMs = Number(env.REQLOG_SLOW_MS ?? REQLOG_SLOW_MS);
    console.log(JSON.stringify({ kairos: "req", method, route, status, ms, src }));
    if (!env.DB || route === "/api/reqlog" || !(status >= 500 || ms >= slowMs)) return;
    const copy = status >= 500 && res ? res.clone() : null; // 本文が読まれる前に複製しておく
    const task = (async () => {
      let err = null;
      if (copy) { try { err = (await copy.text()).slice(0, 300); } catch (e) { /* 本文なし */ } }
      if (err) console.log(JSON.stringify({ kairos: "err", method, route, status, ms, src, err }));
      const row = { ts: new Date().toISOString(), method, route, status, ms, src, err };
      // D1 が過負荷で落ちた要求は、その記録の書き込みも同じ理由で落ちる。10 秒の窓が過ぎるのを待って 1 回だけやり直す
      try { await reqLogAdd(env, row); } catch (e) { await new Promise((r) => setTimeout(r, 12000)); await reqLogAdd(env, row); }
    })().catch(() => {});
    if (ctx?.waitUntil) ctx.waitUntil(task);
  } catch (e) { /* 記録は補助 */ }
}
async function reqLogReport(env, days, limit) {
  if (!env.DB) return { days, rows: [], routes: [] };
  await reqLogInit(env);
  const d = Math.max(1, Math.min(90, days | 0 || 1)), since = new Date(Date.now() - d * 86400000).toISOString();
  const rows = (await env.DB.prepare("SELECT ts, method, route, status, ms, src, err FROM req_log WHERE ts>=? ORDER BY ts DESC LIMIT ?").bind(since, Math.max(1, Math.min(1000, limit | 0 || 200))).all()).results || [];
  const routes = (await env.DB.prepare("SELECT method, route, COUNT(*) AS n, SUM(status>=500) AS errors, MAX(ms) AS maxMs, MAX(ts) AS last FROM req_log WHERE ts>=? GROUP BY method, route ORDER BY n DESC LIMIT 50").bind(since).all()).results || [];
  return { days: d, slowMs: Number(env.REQLOG_SLOW_MS ?? REQLOG_SLOW_MS), keepDays: Math.max(1, Number(env.REQLOG_KEEP_DAYS) || REQLOG_KEEP_DAYS), routes, rows };
}

export default {
  async fetch(req, env, ctx) {
    const t0 = Date.now();
    const response = await kairosWorker.fetch(req, env, ctx);
    reqNote(env, ctx, { method: req.method, path: new URL(req.url).pathname, status: response.status, ms: Date.now() - t0, src: "http", res: response });
    const headers = new Headers(response.headers);
    headers.set("X-Kairos-Storage", req.headers.get("X-Kairos-Preview") === "d1" ? "d1" : env.DATA_BACKEND || "notion");
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
  },
};
