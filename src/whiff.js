// 空振り防止 (2026-12-19, Decisions a7ee4e82 / ed981848)
// A: 同じ JST 日に本文追記・AI処理開始・🤖 打刻があったタスクは、AI の候補から外す／後ろへ回す
// B: 先頭の未完了の子が 人対応、または 人対応 にしてから本文・子・期日が変わっていなければ 🤖 を起動しない
// 画面の一覧の件数・並びは変えず、印 (touchedToday / userTurn / aiSkip) だけ付ける。MCP の候補 view と ?ai=1 は aiSkip を外す。

export const HUMAN_SNAP_TABLE = `CREATE TABLE IF NOT EXISTS task_human_snap(id TEXT PRIMARY KEY, at TEXT NOT NULL, due TEXT, children TEXT NOT NULL, body TEXT)`;

const clean = (x) => String(x || "").replace(/-/g, "").toLowerCase();

/** ISO 時刻の JST 日付 (YYYY-MM-DD)。JST は UTC+9 固定 */
export function whiffJstDay(iso) {
  const t = Date.parse(iso ?? "");
  if (!t) return null;
  return new Date(t + 9 * 3600000).toISOString().slice(0, 10);
}

export function whiffTodayJst(now = Date.now()) {
  return new Date(now + 9 * 3600000).toISOString().slice(0, 10);
}

/** Check A: 当日 (JST) に本文編集・AI処理開始・launch_log の打刻がある */
export function touchedToday({ aiSince, bodyEdited, launchedToday } = {}, today) {
  if (launchedToday) return true;
  if (whiffJstDay(aiSince) === today) return true;
  if (whiffJstDay(bodyEdited) === today) return true;
  return false;
}

/** 子の指紋。完了・状態・更新時刻が変われば別物 */
export function childrenSig(children) {
  return (children || []).map((c) => [clean(c.id), c.done ? "1" : "0", c.status || "", c.edited || "", c.name || ""].join(":")).join("|");
}

/** サブアイテム順で最初の未完了の子。いなければ null */
export function firstOpenChild(children) {
  for (const c of children || []) if (c && !c.done) return c;
  return null;
}

/**
 * Check B。
 * children は親の サブアイテム 順。snap は 人対応 にした時点の {due, children, body}。
 * 戻り: { block, reason, message }。通すときは block=false。
 */
export function userTurnGuard({ status, due, bodyEdited, children, snap } = {}) {
  const first = firstOpenChild(children);
  if (first && first.status === "人対応") {
    return { block: true, reason: "child", message: "本人の手番: " + (first.name || "(無題)") };
  }
  if (status !== "人対応") return { block: false, reason: null, message: null };
  // 控えが無い 人対応 は、変わったことが分からないので起動しない（出荷直後の既存行）
  if (!snap) return { block: true, reason: "unchanged", message: "本人の手番: 人対応のまま変更なし" };
  const dueNow = due || "";
  const dueWas = snap.due || "";
  const bodyNow = bodyEdited || "";
  const bodyWas = snap.body || "";
  const kidsNow = childrenSig(children);
  const kidsWas = snap.children || "";
  if (dueNow !== dueWas || bodyNow !== bodyWas || kidsNow !== kidsWas) {
    return { block: false, reason: null, message: null };
  }
  return { block: true, reason: "unchanged", message: "本人の手番: 人対応のまま変更なし" };
}

export function skipMessage({ touched, turn }) {
  if (turn?.block) return turn.message;
  if (touched) return "今日は別のセッションが着手済み";
  return null;
}

let snapReady = null;
export function ensureHumanSnap(env) {
  if (!env?.DB) return Promise.resolve();
  return (snapReady ||= env.DB.prepare(HUMAN_SNAP_TABLE).run().catch((e) => { snapReady = null; throw e; }));
}

async function bodyEditedOf(env, id) {
  try {
    const r = await env.DB.prepare("SELECT edited FROM entity_body_edits WHERE id=?").bind(clean(id)).first();
    return r?.edited ?? null;
  } catch { return null; }
}

function pageBits(page) {
  const p = page?.properties || {};
  return {
    id: page.id,
    name: (p["名前"]?.title ?? []).map((t) => t.plain_text).join("") || "(無題)",
    done: p["完了"]?.checkbox === true,
    status: p["ステータス"]?.status?.name ?? null,
    due: (p["期日"]?.date?.start ?? "").slice(0, 10) || null,
    edited: page.last_edited_time ?? null,
    childIds: (p["サブアイテム"]?.relation ?? []).map((r) => r.id),
    aiSince: p["AI処理開始"]?.date?.start ?? null,
  };
}

async function loadPages(env, ids) {
  const uniq = [...new Set((ids || []).map(clean).filter(Boolean))];
  const map = new Map();
  if (!uniq.length || !env?.DB) return map;
  const rows = (await env.DB.prepare("SELECT id, payload FROM entities WHERE id IN (SELECT value FROM json_each(?))").bind(JSON.stringify(uniq)).all()).results || [];
  for (const r of rows) {
    try { map.set(r.id, pageBits(JSON.parse(r.payload))); } catch { /* 壊れた行は飛ばす */ }
  }
  return map;
}

function childrenOf(task, pages) {
  return (task.childIds || []).map((id) => pages.get(clean(id))).filter(Boolean);
}

/** 人対応 にした時点の本文・子・期日を控える。human / PATCH のあとで呼ぶ */
export async function recordHumanSnap(env, id) {
  if (!env?.DB) return;
  await ensureHumanSnap(env);
  const pages = await loadPages(env, [id]);
  const task = pages.get(clean(id));
  if (!task) return;
  const kids = await loadPages(env, task.childIds);
  const children = childrenOf(task, kids);
  const body = await bodyEditedOf(env, id);
  await env.DB.prepare("INSERT INTO task_human_snap(id,at,due,children,body) VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET at=excluded.at,due=excluded.due,children=excluded.children,body=excluded.body")
    .bind(clean(id), new Date().toISOString(), task.due, childrenSig(children), body).run();
}

async function loadSnaps(env, ids) {
  const map = new Map();
  if (!ids.length || !env?.DB) return map;
  try {
    await ensureHumanSnap(env);
    const rows = (await env.DB.prepare("SELECT id, at, due, children, body FROM task_human_snap WHERE id IN (SELECT value FROM json_each(?))").bind(JSON.stringify(ids.map(clean))).all()).results || [];
    for (const r of rows) map.set(r.id, r);
  } catch { /* 表が無くても判定は続ける */ }
  return map;
}

async function loadBodies(env, ids) {
  const map = new Map();
  if (!ids.length || !env?.DB) return map;
  try {
    const rows = (await env.DB.prepare("SELECT id, edited FROM entity_body_edits WHERE id IN (SELECT value FROM json_each(?))").bind(JSON.stringify(ids.map(clean))).all()).results || [];
    for (const r of rows) map.set(r.id, r.edited);
  } catch { /* 表が無くても判定は続ける */ }
  return map;
}

async function loadLaunchedToday(env, today) {
  const set = new Set();
  if (!env?.DB) return set;
  try {
    const rows = (await env.DB.prepare("SELECT DISTINCT task_id FROM launch_log WHERE day=? AND task_id NOT LIKE 'meta:%'").bind(today).all()).results || [];
    for (const r of rows) set.add(clean(r.task_id));
  } catch { /* 打刻が無くても判定は続ける */ }
  return set;
}

/**
 * 一覧の各タスクに印を付ける。D1 は本文・控え・子・当日の打刻をまとめて引く (N+1 にしない)。
 * 画面の件数は変えない。
 */
export async function attachWhiff(env, tasks, today = whiffTodayJst()) {
  if (!tasks?.length) return tasks;
  if (!env?.DB) {
    for (const t of tasks) { t.touchedToday = false; t.userTurn = false; t.aiSkip = false; t.whiffMessage = null; }
    return tasks;
  }
  const ids = tasks.map((t) => clean(t.id));
  const childIds = tasks.flatMap((t) => t.childIds || []);
  const [bodies, snaps, launched, childPages] = await Promise.all([
    loadBodies(env, ids),
    loadSnaps(env, ids),
    loadLaunchedToday(env, today),
    loadPages(env, childIds),
  ]);
  for (const t of tasks) {
    const id = clean(t.id);
    const children = childrenOf(t, childPages);
    const bodyEdited = bodies.get(id) ?? null;
    const touched = touchedToday({ aiSince: t.aiSince, bodyEdited, launchedToday: launched.has(id) }, today);
    const turn = userTurnGuard({ status: t.status, due: t.due, bodyEdited, children, snap: snaps.get(id) || null });
    t.touchedToday = touched;
    t.userTurn = !!turn.block;
    t.whiffMessage = skipMessage({ touched, turn });
    t.aiSkip = !!(touched || turn.block);
  }
  return tasks;
}

/**
 * 🤖 で渡された当の AI が kairos_begin を呼んだか (2026-12-23)。押した打刻と AI処理開始 が「今日の着手」に数えられ、渡された本人が弾かれていた。
 * 直近 2 時間の打刻のうち、まだ誰も始めていない (session_at が空の) 新規起動があれば通す。始めたあとに同じチャットが呼び直すのも通す
 */
async function handedOver(env, task, session, now = Date.now()) {
  if (session && task.aiSession && session === task.aiSession) return true;
  try {
    return !!(await env.DB.prepare("SELECT 1 AS ok FROM launch_log WHERE task_id=? AND resume=0 AND session_at IS NULL AND ts>=? LIMIT 1")
      .bind(clean(task.id), new Date(now - 2 * 3600000).toISOString()).first());
  } catch { return false; }
}

/** 1 件の起動前判定。resume でも Check B は見る。Check A は resume では見ない（同じチャットの続き） */
export async function guardLaunch(env, task, { resume = false, begin = false, session = null, today = whiffTodayJst() } = {}) {
  if (!env?.DB) return { ok: true };
  if (begin && await handedOver(env, task, session)) return { ok: true };
  const [bodies, snaps, launched, childPages] = await Promise.all([
    loadBodies(env, [task.id]),
    loadSnaps(env, [task.id]),
    loadLaunchedToday(env, today),
    loadPages(env, task.childIds || []),
  ]);
  const id = clean(task.id);
  const children = childrenOf(task, childPages);
  const bodyEdited = bodies.get(id) ?? null;
  const turn = userTurnGuard({ status: task.status, due: task.due, bodyEdited, children, snap: snaps.get(id) || null });
  if (turn.block) return { ok: false, status: 409, error: turn.message, userTurn: true, reason: turn.reason };
  if (!resume) {
    const touched = touchedToday({ aiSince: task.aiSince, bodyEdited, launchedToday: launched.has(id) }, today);
    if (touched) return { ok: false, status: 409, error: "今日は別のセッションが着手済み", touchedToday: true, reason: "overlap" };
  }
  return { ok: true };
}

/** MCP の候補 view。doing などは 全量把握のため残す */
export const AI_CANDIDATE_VIEWS = new Set(["today", "can", "phone", "cloud", "mac"]);

export function filterAiCandidates(tasks) {
  return (tasks || []).filter((t) => !t.aiSkip);
}

export function deprioritizeAiSkip(tasks) {
  const keep = [], skip = [];
  for (const t of tasks || []) (t.aiSkip ? skip : keep).push(t);
  return keep.concat(skip);
}
