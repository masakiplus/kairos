import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import {
  latestLocation, parsePointLine, pickLatestPoint, tstToJstIso, ageMinutesOf, freshnessOf,
  matchKnownPlace, jstDateDaysAgo, haversineM,
} from '../src/location.js';
import { isMcpPath, mcpRoute } from '../src/mcp.js';
import { initD1 } from '../src/d1.js';

// ダミー座標。実在の地点は使わない
const LAT = 10.0, LON = 20.0;
const TOPIC = 'owntracks/demo/device1';

const jsonl = (...pts) => pts.map((p) => JSON.stringify(p)).join('\n') + '\n';
const point = (over = {}) => ({
  _type: 'location', lat: LAT, lon: LON, tst: 1_700_000_000, acc: 18, vel: 4, batt: 80,
  topic: TOPIC, SSID: 'secret-ssid', BSSID: 'aa:bb:cc:dd:ee:ff', ...over,
});

function r2(files, { fail = false } = {}) {
  return {
    async get(key) {
      if (fail) throw new Error('r2 down');
      if (!(key in files) || files[key] == null) return null;
      const body = files[key];
      return { text: async () => body, json: async () => JSON.parse(body) };
    },
  };
}

function d1(rowsByCollection = {}, { fail = false } = {}) {
  return {
    prepare(sql) {
      let args = [];
      return {
        bind(...v) { args = v; return this; },
        async all() {
          if (fail) throw new Error('d1 down');
          const coll = args[0];
          return { results: (rowsByCollection[coll] ?? []).map((payload) => ({ payload: typeof payload === 'string' ? payload : JSON.stringify(payload) })) };
        },
        async first() {
          if (fail) throw new Error('d1 down');
          const coll = args[0];
          const list = rowsByCollection[coll] ?? [];
          if (!list.length) return null;
          if (coll === 'move_log') {
            const sorted = [...list].sort((a, b) => String(b.properties?.['開始']?.date?.start ?? '').localeCompare(String(a.properties?.['開始']?.date?.start ?? '')));
            return { payload: JSON.stringify(sorted[0]) };
          }
          return { payload: JSON.stringify(list[0]) };
        },
      };
    },
  };
}

const page = (properties) => ({ properties });
const title = (s) => ({ type: 'title', title: [{ plain_text: s }] });
const num = (n) => ({ type: 'number', number: n });
const sel = (s) => ({ type: 'select', select: { name: s } });
const date = (s) => ({ type: 'date', date: { start: s } });
const check = (v) => ({ type: 'checkbox', checkbox: v });

const knownPage = (over = {}) => page({
  名前: title(over.name ?? 'テスト地点A'),
  緯度: num(over.lat ?? LAT),
  経度: num(over.lon ?? LON),
  半径m: num(over.radius ?? 80),
  カテゴリ: sel(over.category ?? '施設'),
  扱い: sel(over.treatment ?? '通常'),
  有効: check(over.enabled ?? true),
});

const presencePage = () => page({
  名前: title('いま'),
  区分: sel('外出'),
  前の区分: sel('拠点'),
  変化時刻: date('2026-12-19T01:00:00+09:00'),
  最終受信: date('2026-12-19T01:10:00+09:00'),
});

const stayPage = (over = {}) => page({
  場所: title(over.name ?? 'テスト滞在'),
  開始: date(over.start ?? '2026-12-18T10:00:00+09:00'),
  終了: date(over.end ?? '2026-12-18T11:00:00+09:00'),
  滞在分: num(over.min ?? 60),
  種別: sel(over.kind ?? '滞在'),
  対象日: date(over.date ?? '2026-12-18'),
});

// 2026-12-19 12:00:00 JST = 2026-12-19 03:00:00 UTC
const NOW = Date.parse('2026-12-19T03:00:00Z');
const tstAt = (isoJst) => Math.floor(Date.parse(isoJst) / 1000);

function envOf({ files = {}, db, r2fail = false, d1fail = false, noR2 = false } = {}) {
  return {
    ...(noR2 ? {} : { LOCATION_RAW: r2(files, { fail: r2fail }) }),
    ...(db === undefined ? { DB: d1({ current_place: [presencePage()], move_log: [stayPage()] }, { fail: d1fail }) } : db ? { DB: db } : {}),
  };
}

test('JSONL: 壊れた行と数値でない座標は捨て、acc>1000 も捨てる', () => {
  assert.equal(parsePointLine('not-json'), null);
  assert.equal(parsePointLine(JSON.stringify({ lat: '10', lon: LON, tst: 1 })), null);
  assert.equal(parsePointLine(JSON.stringify(point({ acc: 1001 }))), null);
  assert.ok(parsePointLine(JSON.stringify(point({ acc: 1000 }))));
  assert.ok(parsePointLine(JSON.stringify(point({ acc: undefined }))));
});

test('同じ tst は後勝ち、最大 tst を選ぶ', () => {
  const a = point({ tst: 100, lat: 10.1 });
  const b = point({ tst: 200, lat: 10.2 });
  const c = point({ tst: 200, lat: 10.3 });
  const got = pickLatestPoint([JSON.stringify(a), JSON.stringify(b), '{', JSON.stringify(c)]);
  assert.equal(got.lat, 10.3);
});

test('JST 変換と鮮度の境界', () => {
  assert.equal(tstToJstIso(tstAt('2026-12-19T00:14:00+09:00')), '2026-12-19T00:14:00+09:00');
  const now = Date.parse('2026-12-19T03:00:00Z');
  assert.equal(ageMinutesOf(now / 1000 - 15 * 60, now), 15);
  assert.equal(freshnessOf(15), 'fresh');
  assert.equal(freshnessOf(16), 'recent');
  assert.equal(freshnessOf(60), 'recent');
  assert.equal(freshnessOf(61), 'stale');
  assert.equal(ageMinutesOf(now / 1000 + 30, now), 0);
});

test('今日の JSONL から最新 tst を選び、JST・経過・鮮度を返す', async () => {
  const today = jstDateDaysAgo(0, NOW);
  const older = point({ tst: tstAt('2026-12-19T11:50:00+09:00'), lat: 10.01 });
  const newer = point({ tst: tstAt('2026-12-19T11:58:00+09:00'), lat: 10.02, acc: 18 });
  const env = envOf({
    files: {
      [`days/${today}.jsonl`]: jsonl(newer, older),
      'meta/known_places.json': JSON.stringify({ places: [{ name: 'テスト地点A', lat: LAT, lon: LON, radiusM: 5000, category: '施設', treatment: '通常' }] }),
    },
  });
  const out = await latestLocation(env, NOW);
  assert.equal(out.found, true);
  assert.equal(out.lat, 10.02);
  assert.equal(out.measuredAtJst, '2026-12-19T11:58:00+09:00');
  assert.equal(out.ageMinutes, 2);
  assert.equal(out.freshness, 'fresh');
  assert.equal(out.accuracyM, 18);
  assert.equal(out.device, 'device1');
  assert.equal(out.speedKmh, 4);
  assert.equal(out.battery, 80);
  assert.equal(out.knownPlace.name, 'テスト地点A');
  assert.equal(out.presence.category, '外出');
  assert.equal(out.recentStay.name, 'テスト滞在');
  assert.match(out.summary, /11:58 JST 時点（2分前・fresh）/);
  const dumped = JSON.stringify(out);
  assert.equal(dumped.includes('SSID'), false);
  assert.equal(dumped.includes('BSSID'), false);
  assert.equal(dumped.includes('secret-ssid'), false);
  assert.equal(dumped.includes('aa:bb:cc:dd:ee:ff'), false);
});

test('今日が空／未存在なら前日・前々日へさかのぼる', async () => {
  const today = jstDateDaysAgo(0, NOW), y = jstDateDaysAgo(1, NOW), d2 = jstDateDaysAgo(2, NOW);
  const yest = point({ tst: tstAt('2026-12-18T21:00:00+09:00'), lat: 10.5 });
  const env1 = envOf({ files: { [`days/${today}.jsonl`]: '', [`days/${y}.jsonl`]: jsonl(yest) } });
  const a = await latestLocation(env1, NOW);
  assert.equal(a.found, true);
  assert.equal(a.lat, 10.5);

  const old = point({ tst: tstAt('2026-12-17T08:00:00+09:00'), lat: 10.6 });
  const env2 = envOf({ files: { [`days/${d2}.jsonl`]: jsonl(old) } });
  const b = await latestLocation(env2, NOW);
  assert.equal(b.found, true);
  assert.equal(b.lat, 10.6);
});

test('3日とも点が無ければ found:false。presence と recentStay は付ける', async () => {
  const out = await latestLocation(envOf({ files: {} }), NOW);
  assert.equal(out.found, false);
  assert.match(out.reason, /有効な位置がありません/);
  assert.equal(out.presence.category, '外出');
  assert.equal(out.recentStay.name, 'テスト滞在');
});

test('JST 0時台は当日ファイルを見に行き、遅着の古い点より新しい tst を採る', async () => {
  const midnight = Date.parse('2026-12-18T15:10:00Z'); // 2026-12-19 00:10 JST
  const today = jstDateDaysAgo(0, midnight);
  const y = jstDateDaysAgo(1, midnight);
  assert.equal(today, '2026-12-19');
  assert.equal(y, '2026-12-18');
  const lateOld = point({ tst: tstAt('2026-12-18T23:50:00+09:00'), lat: 10.7 });
  const afterMidnight = point({ tst: tstAt('2026-12-19T00:08:00+09:00'), lat: 10.8 });
  const unordered = point({ tst: tstAt('2026-12-19T00:05:00+09:00'), lat: 10.9 });
  const env = envOf({
    files: {
      [`days/${y}.jsonl`]: jsonl(lateOld),
      [`days/${today}.jsonl`]: jsonl(afterMidnight, unordered),
    },
  });
  const out = await latestLocation(env, midnight);
  assert.equal(out.lat, 10.8);
  assert.equal(out.measuredAtJst, '2026-12-19T00:08:00+09:00');
  assert.equal(out.ageMinutes, 2);
});

test('acc>1000 と壊れた行を飛ばし、残った最新を採る', async () => {
  const today = jstDateDaysAgo(0, NOW);
  const badAcc = point({ tst: tstAt('2026-12-19T11:59:00+09:00'), acc: 1500, lat: 11.1 });
  const good = point({ tst: tstAt('2026-12-19T11:40:00+09:00'), acc: 20, lat: 11.2 });
  const env = envOf({ files: { [`days/${today}.jsonl`]: '{oops\n' + jsonl(badAcc, good) } });
  const out = await latestLocation(env, NOW);
  assert.equal(out.found, true);
  assert.equal(out.lat, 11.2);
});

test('freshness 境界を latestLocation でも返す', async () => {
  const today = jstDateDaysAgo(0, NOW);
  for (const [min, fresh] of [[15, 'fresh'], [16, 'recent'], [60, 'recent'], [61, 'stale']]) {
    const tst = NOW / 1000 - min * 60;
    const env = envOf({ files: { [`days/${today}.jsonl`]: jsonl(point({ tst })) } });
    const out = await latestLocation(env, NOW);
    assert.equal(out.ageMinutes, min, String(min));
    assert.equal(out.freshness, fresh, String(min));
  }
});

test('既知地点は半径内の最寄り。半径外は null', async () => {
  const near = { name: '近い', lat: LAT, lon: LON, radiusM: 200, category: '施設', treatment: '通常' };
  const far = { name: '遠い', lat: LAT + 1, lon: LON, radiusM: 50, category: '施設', treatment: '通常' };
  const overlapA = { name: '重複A', lat: LAT, lon: LON + 0.001, radiusM: 500, category: '施設', treatment: '通常' };
  const overlapB = { name: '重複B', lat: LAT, lon: LON, radiusM: 500, category: '店', treatment: '除外' };
  assert.equal(matchKnownPlace(LAT, LON, [far]), null);
  assert.equal(matchKnownPlace(LAT, LON, [near]).name, '近い');
  const hit = matchKnownPlace(LAT, LON, [overlapA, overlapB]);
  assert.equal(hit.name, '重複B');
  assert.equal(hit.treatment, '除外');
  assert.ok(hit.distanceM < matchKnownPlace(LAT, LON, [overlapA]).distanceM);
  assert.ok(haversineM(LAT, LON, LAT, LON) < 1);

  const today = jstDateDaysAgo(0, NOW);
  const env = envOf({
    files: {
      [`days/${today}.jsonl`]: jsonl(point({ tst: NOW / 1000 - 60 })),
      'meta/known_places.json': JSON.stringify({ places: [far] }),
    },
  });
  const out = await latestLocation(env, NOW);
  assert.equal(out.knownPlace, null);
});

test('meta/known_places.json が無ければ D1 known_places に落ちる', async () => {
  const today = jstDateDaysAgo(0, NOW);
  const env = envOf({
    files: { [`days/${today}.jsonl`]: jsonl(point({ tst: NOW / 1000 - 30 })) },
    db: d1({
      known_places: [knownPage({ name: 'D1地点', radius: 300 })],
      current_place: [presencePage()],
      move_log: [stayPage()],
    }),
  });
  const out = await latestLocation(env, NOW);
  assert.equal(out.found, true);
  assert.equal(out.knownPlace.name, 'D1地点');
  assert.equal(out.knownPlace.category, '施設');
  assert.equal(out.knownPlace.treatment, '通常');
});

test('LOCATION_RAW 未設定・R2/D1 エラーでも例外にしない', async () => {
  const missing = await latestLocation(envOf({ noR2: true }), NOW);
  assert.equal(missing.found, false);
  assert.match(missing.reason, /LOCATION_RAW/);
  assert.equal(missing.presence.category, '外出');

  const r2err = await latestLocation(envOf({ r2fail: true }), NOW);
  assert.equal(r2err.found, false);
  assert.ok(r2err.reason);

  const d1err = await latestLocation(envOf({
    files: { [`days/${jstDateDaysAgo(0, NOW)}.jsonl`]: jsonl(point({ tst: NOW / 1000 - 10 })) },
    d1fail: true,
  }), NOW);
  assert.equal(d1err.found, true);
  assert.equal(d1err.presence, null);
  assert.equal(d1err.recentStay, null);

  const both = await latestLocation({ LOCATION_RAW: r2({}, { fail: true }), DB: d1({}, { fail: true }) }, NOW);
  assert.equal(both.found, false);
  assert.equal(both.presence, null);
});

test('応答に SSID / BSSID を含めない', async () => {
  const today = jstDateDaysAgo(0, NOW);
  const out = await latestLocation(envOf({ files: { [`days/${today}.jsonl`]: jsonl(point({ tst: NOW / 1000 })) } }), NOW);
  const text = JSON.stringify(out);
  assert.doesNotMatch(text, /SSID|BSSID|secret-ssid|aa:bb:cc/);
  assert.equal('SSID' in out, false);
  assert.equal('topic' in out, false);
});

// ---------- MCP tools/list と tools/call ----------
const ORIGIN = 'https://kairos.test';
const TOKEN = 'test-only-token';
const REDIRECT = 'https://claude.ai/api/mcp/auth_callback';
const b64u = (buf) => Buffer.from(buf).toString('base64url');
const cookieAuth = (req) => (req.headers.get('Cookie') ?? '').includes('tp=' + TOKEN);

async function mcpSetup(envExtra) {
  const env = { APP_TOKEN: TOKEN, ...envExtra };
  const deps = { call: async () => new Response('{}', { status: 404 }), authed: cookieAuth, safeEq: (a, b) => a === b };
  const send = (path, init = {}) => mcpRoute(new Request(ORIGIN + path, init), env, new URL(ORIGIN + path), deps);
  const reg = await send('/oauth/register', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ client_name: 't', redirect_uris: [REDIRECT] }) });
  const client = await reg.json();
  const verifier = b64u(randomBytes(40)), challenge = b64u(createHash('sha256').update(verifier).digest());
  const q = new URLSearchParams({ response_type: 'code', client_id: client.client_id, redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: 'S256' });
  const pageHtml = await (await send('/authorize?' + q, { headers: { Cookie: 'tp=' + TOKEN } })).text();
  const areq = pageHtml.match(/name="areq" value="([^"]+)"/)[1];
  const approve = await send('/authorize', { method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: ORIGIN, Cookie: 'tp=' + TOKEN }, body: new URLSearchParams({ areq, decision: 'allow' }).toString() });
  const code = new URL(approve.headers.get('Location')).searchParams.get('code');
  const tok = await (await send('/oauth/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'authorization_code', code, client_id: client.client_id, redirect_uri: REDIRECT, code_verifier: verifier }).toString() })).json();
  const rpc = async (method, params) => {
    const r = await send('/mcp', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + tok.access_token }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
    return r.json();
  };
  return { rpc };
}

test('MCP tools/list と tools/call で kairos_latest_location が読める', async () => {
  assert.equal(isMcpPath('/mcp'), true);
  const today = jstDateDaysAgo(0, Date.now());
  const tst = Math.floor(Date.now() / 1000) - 120;
  const { rpc } = await mcpSetup({
    LOCATION_RAW: r2({
      [`days/${today}.jsonl`]: jsonl(point({ tst, lat: LAT, lon: LON })),
      'meta/known_places.json': JSON.stringify({ places: [{ name: 'テスト地点A', lat: LAT, lon: LON, radiusM: 200, category: '施設', treatment: '通常' }] }),
    }),
    DB: d1({ current_place: [presencePage()], move_log: [stayPage()] }),
  });
  const list = await rpc('tools/list');
  const tool = list.result.tools.find((t) => t.name === 'kairos_latest_location');
  assert.ok(tool);
  assert.equal(tool.annotations.readOnlyHint, true);
  assert.deepEqual(tool.inputSchema.properties, {});
  assert.match(tool.description, /OwnTracks の最新 GPS 座標・取得時刻（JST）・経過分数・鮮度・精度・既知地点照合・居場所区分・直近の移動ログを返す（現在地が必要なときに使う）/);
  const call = await rpc('tools/call', { name: 'kairos_latest_location', arguments: {} });
  assert.equal(call.result.isError, undefined);
  const data = JSON.parse(call.result.content[0].text);
  assert.equal(data.found, true);
  assert.equal(data.lat, LAT);
  assert.equal(data.device, 'device1');
  assert.equal(data.knownPlace.name, 'テスト地点A');
  assert.doesNotMatch(call.result.content[0].text, /SSID|BSSID|secret-ssid/);
});

test('MCP: LOCATION_RAW 未設定でも tools/call は found:false を返す', async () => {
  const { rpc } = await mcpSetup({});
  const call = await rpc('tools/call', { name: 'kairos_latest_location', arguments: {} });
  const data = JSON.parse(call.result.content[0].text);
  assert.equal(data.found, false);
  assert.match(data.reason, /LOCATION_RAW/);
});

test('D1 実テーブル形式でも known_places / current_place / move_log を読める', async () => {
  const sql = new DatabaseSync(':memory:');
  const DB = {
    prepare(query) {
      let args = [];
      return {
        bind(...v) { args = v; return this; },
        async run() { return sql.prepare(query).run(...args); },
        async all() { return { results: sql.prepare(query).all(...args) }; },
        async first() { return sql.prepare(query).get(...args) ?? null; },
      };
    },
    async batch(stmts) { const out = []; for (const s of stmts) out.push(await s.all()); return out; },
  };
  await initD1({ DB });
  const put = (id, coll, properties) => sql.prepare('INSERT INTO entities(id,ds,collection,payload) VALUES(?,?,?,?)').run(id, 'd'.repeat(32), coll, JSON.stringify({ properties }));
  put('a'.repeat(32), 'known_places', knownPage({ name: 'SQL地点', radius: 250 }).properties);
  put('b'.repeat(32), 'current_place', presencePage().properties);
  put('c'.repeat(32), 'move_log', stayPage({ name: '古い滞在', start: '2026-12-17T10:00:00+09:00' }).properties);
  put('d'.repeat(32), 'move_log', stayPage({ name: '新しい滞在', start: '2026-12-18T18:00:00+09:00' }).properties);
  const today = jstDateDaysAgo(0, NOW);
  const out = await latestLocation({
    LOCATION_RAW: r2({ [`days/${today}.jsonl`]: jsonl(point({ tst: NOW / 1000 - 90 })) }),
    DB,
  }, NOW);
  sql.close();
  assert.equal(out.knownPlace.name, 'SQL地点');
  assert.equal(out.presence.category, '外出');
  assert.equal(out.recentStay.name, '新しい滞在');
});
