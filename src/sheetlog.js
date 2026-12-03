// 採点台帳 sheet_log の D1 正本 (2026-12-03, docs/drill.md「採点台帳」)。紙1枚 = 1行。
// これまで Mac ローカルの jsonl (saito-tools/night_drills/sheet_log.py) にしか無く、SRS (drill_state) と別管理だった。
// 行の中身は jsonl の1行と同じ JSON をそのまま data に持ち、絞り込みに使う列だけ外に出す。id は Mac 側の entry_id
// (child|subject|date|material|origin の sha1 先頭12桁) で、同じ id は足さない (force で上書き)。
// 表は初回に CREATE TABLE IF NOT EXISTS。Kairos 本体の表とは独立で、書き込みで storage_control.rev を進めない (drill.js と同じ)。

const MAX_ROW = 20000;
const MAX_BATCH = 1000;
const STATUSES = ['graded', 'pending', 'reflected'];
const readyFor = new WeakMap();

function init(env) {
  let ready = readyFor.get(env.DB);
  if (ready) return ready;
  ready = env.DB.batch([
    env.DB.prepare('CREATE TABLE IF NOT EXISTS sheet_log(id TEXT PRIMARY KEY, child TEXT NOT NULL, subject TEXT NOT NULL, date TEXT NOT NULL, source TEXT, status TEXT NOT NULL, data TEXT NOT NULL, updated_at TEXT NOT NULL)'),
    env.DB.prepare('CREATE INDEX IF NOT EXISTS sheet_log_child_date ON sheet_log(child, date)'),
  ]).catch((e) => { readyFor.delete(env.DB); throw e; });
  readyFor.set(env.DB, ready);
  return ready;
}

const nowIso = () => new Date().toISOString();
const isDate = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s + 'T00:00:00Z'));

/** 1行を検査する。返り値は理由の文字列 (問題なければ null)。数の補完と既定値は Mac 側 add() が済ませてから送る前提 */
export function sheetLogProblem(e) {
  if (!e || typeof e !== 'object' || Array.isArray(e)) return 'not-object';
  if (typeof e.id !== 'string' || !/^[0-9a-f]{6,40}$/.test(e.id)) return 'id';
  for (const k of ['child', 'subject', 'material']) if (typeof e[k] !== 'string' || !e[k]) return k;
  if (!isDate(e.date)) return 'date';
  const status = e.status || 'graded';
  if (!STATUSES.includes(status)) return 'status';
  if (status === 'graded') {
    const c = Number(e.correct), t = Number(e.total);
    if (!Number.isInteger(c) || !Number.isInteger(t) || t <= 0 || c < 0 || c > t) return 'correct/total';
  } else if (!e.note) return 'note';
  if (JSON.stringify(e).length > MAX_ROW) return 'too-large';
  return null;
}

/** entries を足す。同じ id は飛ばす (force=true なら上書き)。返り値 {added, updated, duplicate, invalid:[{i,id,reason}]} */
export async function sheetLogAdd(env, entries, { force = false } = {}) {
  await init(env);
  if (!Array.isArray(entries)) entries = [];
  const out = { ok: true, added: 0, updated: 0, duplicate: 0, invalid: [] };
  const at = nowIso(), good = [];
  entries.slice(0, MAX_BATCH).forEach((e, i) => {
    const reason = sheetLogProblem(e);
    if (reason) out.invalid.push({ i, id: e?.id ?? null, reason }); else good.push(e);
  });
  if (entries.length > MAX_BATCH) out.invalid.push({ i: MAX_BATCH, id: null, reason: 'batch-limit' });
  const seen = new Set(), existing = new Set();
  for (let i = 0; i < good.length; i += 90) {
    const ids = good.slice(i, i + 90).map((e) => e.id);
    const r = await env.DB.prepare(`SELECT id FROM sheet_log WHERE id IN (${ids.map(() => '?').join(',')})`).bind(...ids).all();
    for (const x of r.results || []) existing.add(x.id);
  }
  const stmts = [];
  for (const e of good) {
    if (seen.has(e.id)) { out.duplicate++; continue; }
    seen.add(e.id);
    if (existing.has(e.id) && !force) { out.duplicate++; continue; }
    const row = { ...e, status: e.status || 'graded' };
    stmts.push(env.DB.prepare('INSERT INTO sheet_log(id,child,subject,date,source,status,data,updated_at) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET child=excluded.child, subject=excluded.subject, date=excluded.date, source=excluded.source, status=excluded.status, data=excluded.data, updated_at=excluded.updated_at')
      .bind(row.id, row.child, row.subject, row.date, row.source || null, row.status, JSON.stringify(row), at));
    if (existing.has(e.id)) out.updated++; else out.added++;
  }
  for (let i = 0; i < stmts.length; i += 50) await env.DB.batch(stmts.slice(i, i + 50));
  return out;
}

function where(q) {
  const cond = [], args = [];
  for (const k of ['child', 'subject', 'source', 'status']) if (q[k]) { cond.push(`${k}=?`); args.push(q[k]); }
  if (q.date) { cond.push('date=?'); args.push(q.date); }
  if (q.since) { cond.push('date>=?'); args.push(q.since); }
  if (q.until) { cond.push('date<=?'); args.push(q.until); }
  return { sql: cond.length ? ' WHERE ' + cond.join(' AND ') : '', args };
}

/** 一覧。q: child, subject, source, status, date, since, until, limit (既定 500・最大 5000) */
export async function sheetLogList(env, q = {}) {
  await init(env);
  const w = where(q), limit = Math.min(Math.max(parseInt(q.limit, 10) || 500, 1), 5000);
  const r = await env.DB.prepare(`SELECT data FROM sheet_log${w.sql} ORDER BY date, id LIMIT ?`).bind(...w.args, limit).all();
  const rows = [];
  for (const x of r.results || []) { try { rows.push(JSON.parse(x.data)); } catch (e) { /* 壊れた行は飛ばす */ } }
  return { rows, count: rows.length };
}

const weekStart = (d) => { const t = new Date(d + 'T00:00:00Z'); t.setUTCDate(t.getUTCDate() - ((t.getUTCDay() + 6) % 7)); return t.toISOString().slice(0, 10); };

/** 集計。Mac 側 report() と同じく graded かつ partial でない行だけを、子・教科・日付 (weekly なら月曜) ごとに数える */
export async function sheetLogReport(env, q = {}) {
  await init(env);
  const w = where({ ...q, status: 'graded' });
  const r = await env.DB.prepare(`SELECT data FROM sheet_log${w.sql}`).bind(...w.args).all();
  const agg = new Map();
  for (const x of r.results || []) {
    let e; try { e = JSON.parse(x.data); } catch (err) { continue; }
    if (e.partial) continue;
    const period = q.weekly ? weekStart(e.date) : e.date;
    const key = [e.child, e.subject, period].join('\u0000');
    const a = agg.get(key) || { child: e.child, subject: e.subject, period, sheets: 0, correct: 0, total: 0, skipped: 0 };
    a.sheets++; a.correct += Number(e.correct) || 0; a.total += Number(e.total) || 0; a.skipped += (e.skip || []).length;
    agg.set(key, a);
  }
  const rows = [...agg.values()].sort((a, b) => (a.child + a.subject + a.period).localeCompare(b.child + b.subject + b.period))
    .map((a) => ({ ...a, rate: a.total ? Math.round(1000 * a.correct / a.total) / 10 : null }));
  return { weekly: !!q.weekly, rows };
}

/** /api/sheet_log/*。admin (Kairos の Cookie/APP_TOKEN) だけ。返り値 null = ここの担当ではない。
 *  POST /api/sheet_log {entries:[...], force?} 追加 / GET /api/sheet_log?child=&subject=&since=… 一覧 / GET /api/sheet_log/report?…&weekly=1 集計 */
export async function sheetLogRoute(req, env, url, { admin, json }) {
  const path = url.pathname;
  if (path !== '/api/sheet_log' && !path.startsWith('/api/sheet_log/')) return null;
  if (!env.DB) return json({ error: 'no-db' }, 503);
  if (!admin) return json({ error: 'unauthorized' }, 401);
  const q = Object.fromEntries(url.searchParams);
  if (q.weekly !== undefined) q.weekly = q.weekly === '1' || q.weekly === 'true';
  if (path === '/api/sheet_log' && req.method === 'POST') {
    const body = await req.json().catch(() => null);
    if (!body || !Array.isArray(body.entries)) return json({ error: 'entries' }, 400);
    return json(await sheetLogAdd(env, body.entries, { force: !!body.force }));
  }
  if (path === '/api/sheet_log' && req.method === 'GET') return json(await sheetLogList(env, q));
  if (path === '/api/sheet_log/report' && req.method === 'GET') return json(await sheetLogReport(env, q));
  return json({ error: 'not found' }, 404);
}
