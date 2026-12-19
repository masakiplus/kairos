// OwnTracks の最新 GPS を R2 location-raw から読む (読み取り専用)。MCP の kairos_latest_location が使う。
// days/YYYY-MM-DD.jsonl は計測時刻 tst の JST 日で切ってある。SSID / BSSID / 生ペイロードは返さない。

const JST_OFFSET_SEC = 9 * 3600;
const LOOKBACK_DAYS = 3;
const ACC_MAX_M = 1000;
const DEFAULT_RADIUS_M = 80;
const EARTH_M = 6371000;

const pad = (n) => String(n).padStart(2, "0");

/** epoch ミリ秒 → JST の暦日 YYYY-MM-DD。JST は UTC+9 固定 */
export function jstDateFromMs(ms) {
  return new Date(ms + JST_OFFSET_SEC * 1000).toISOString().slice(0, 10);
}

/** JST の今日から daysAgo 日前の暦日 */
export function jstDateDaysAgo(daysAgo, nowMs = Date.now()) {
  return jstDateFromMs(nowMs - daysAgo * 86400_000);
}

/** tst (epoch 秒) → YYYY-MM-DDTHH:mm:ss+09:00 */
export function tstToJstIso(tst) {
  const d = new Date((Number(tst) + JST_OFFSET_SEC) * 1000);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}+09:00`;
}

/** 現在と tst の差 (分)。0 以上の整数に丸める */
export function ageMinutesOf(tst, nowMs = Date.now()) {
  return Math.max(0, Math.round((nowMs / 1000 - Number(tst)) / 60));
}

export function freshnessOf(ageMinutes) {
  if (ageMinutes <= 15) return "fresh";
  if (ageMinutes <= 60) return "recent";
  return "stale";
}

export function haversineM(lat1, lon1, lat2, lon2) {
  const r = Math.PI / 180;
  const dLat = (lat2 - lat1) * r, dLon = (lon2 - lon1) * r;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_M * Math.asin(Math.min(1, Math.sqrt(a)));
}

const finiteNum = (v) => typeof v === "number" && Number.isFinite(v);

/** JSONL 1 行を位置点にする。壊れた行・数値でない lat/lon/tst・acc>1000 は null */
export function parsePointLine(line) {
  const s = String(line ?? "").trim();
  if (!s) return null;
  let o;
  try { o = JSON.parse(s); } catch { return null; }
  if (!o || typeof o !== "object" || Array.isArray(o)) return null;
  if (o._type !== undefined && o._type !== "location") return null;
  if (!finiteNum(o.lat) || !finiteNum(o.lon) || !finiteNum(o.tst)) return null;
  if (o.acc !== undefined && o.acc !== null && (!finiteNum(o.acc) || o.acc > ACC_MAX_M)) return null;
  return o;
}

/** 有効点のうち tst 最大。同じ tst なら後勝ち */
export function pickLatestPoint(lines) {
  let best = null;
  for (const line of lines) {
    const p = parsePointLine(line);
    if (!p) continue;
    if (!best || p.tst >= best.tst) best = p;
  }
  return best;
}

export function deviceFromTopic(topic) {
  const s = String(topic ?? "").trim();
  if (!s) return null;
  const parts = s.split("/").filter(Boolean);
  return parts.length ? parts[parts.length - 1] : null;
}

function numOrNull(v) {
  return finiteNum(v) ? v : null;
}

function notionPlain(p) {
  const t = p?.type, v = p?.[t];
  if (t === "title" || t === "rich_text") return (v ?? []).map((x) => x.plain_text ?? x.text?.content ?? "").join("") || null;
  if (t === "select" || t === "status") return v?.name ?? null;
  if (t === "date") return v?.start ?? null;
  if (t === "number") return finiteNum(v) ? v : null;
  if (t === "checkbox") return v === true;
  return v ?? null;
}

function pageProps(payload) {
  try {
    const page = typeof payload === "string" ? JSON.parse(payload) : payload;
    return page?.properties ?? {};
  } catch {
    return {};
  }
}

function radiusOf(raw) {
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_RADIUS_M;
}

/** R2 / D1 どちらの既知地点も { name, lat, lon, radiusM, category, treatment } に揃える */
export function normalizePlace(raw) {
  if (!raw || typeof raw !== "object") return null;
  const name = String(raw.name ?? raw["名前"] ?? raw.label ?? "").trim();
  const lat = raw.lat ?? raw["緯度"];
  const lon = raw.lon ?? raw["経度"];
  if (!name || !finiteNum(Number(lat)) || !finiteNum(Number(lon))) return null;
  const enabled = raw.enabled ?? raw["有効"];
  if (enabled === false) return null;
  return {
    name,
    lat: Number(lat),
    lon: Number(lon),
    radiusM: radiusOf(raw.radiusM ?? raw.radius_m ?? raw["半径m"] ?? raw.radius),
    category: raw.category ?? raw["カテゴリ"] ?? null,
    treatment: raw.treatment ?? raw["扱い"] ?? null,
  };
}

export function placeFromD1Payload(payload) {
  const p = pageProps(payload);
  if (p["有効"] && p["有効"].checkbox === false) return null;
  return normalizePlace({
    name: notionPlain(p["名前"]),
    lat: notionPlain(p["緯度"]),
    lon: notionPlain(p["経度"]),
    radiusM: notionPlain(p["半径m"]),
    category: notionPlain(p["カテゴリ"]),
    treatment: notionPlain(p["扱い"]),
    enabled: p["有効"] ? p["有効"].checkbox !== false : true,
  });
}

/** 半径内で最も近い既知地点。該当なしは null */
export function matchKnownPlace(lat, lon, places) {
  let best = null;
  for (const raw of places ?? []) {
    const pl = raw?.lat !== undefined && raw?.name ? raw : normalizePlace(raw);
    if (!pl || !finiteNum(pl.lat) || !finiteNum(pl.lon)) continue;
    const distanceM = haversineM(lat, lon, pl.lat, pl.lon);
    if (distanceM > pl.radiusM) continue;
    if (!best || distanceM < best.distanceM) {
      best = { name: pl.name, category: pl.category ?? null, distanceM: Math.round(distanceM), treatment: pl.treatment ?? null };
    }
  }
  return best;
}

function placesFromMeta(data) {
  const list = Array.isArray(data) ? data : Array.isArray(data?.places) ? data.places : null;
  if (!list) return null;
  return list.map(normalizePlace).filter(Boolean);
}

async function r2Text(bucket, key) {
  const obj = await bucket.get(key);
  if (!obj) return null;
  if (typeof obj.text === "function") return await obj.text();
  if (typeof obj === "string") return obj;
  return null;
}

async function loadKnownPlaces(env) {
  const bucket = env?.LOCATION_RAW;
  if (bucket) {
    try {
      const text = await r2Text(bucket, "meta/known_places.json");
      if (text) {
        const parsed = placesFromMeta(JSON.parse(text));
        if (parsed) return parsed;
      }
    } catch { /* D1 へ落とす */ }
  }
  if (!env?.DB) return [];
  try {
    const rows = (await env.DB.prepare(
      "SELECT payload FROM entities WHERE collection=? AND COALESCE(json_extract(payload,'$.archived'),0)=0 AND COALESCE(json_extract(payload,'$.in_trash'),0)=0"
    ).bind("known_places").all()).results || [];
    return rows.map((r) => placeFromD1Payload(r.payload)).filter(Boolean);
  } catch {
    return [];
  }
}

async function loadPresence(env) {
  if (!env?.DB) return null;
  try {
    const row = await env.DB.prepare(
      "SELECT payload FROM entities WHERE collection=? AND COALESCE(json_extract(payload,'$.archived'),0)=0 AND COALESCE(json_extract(payload,'$.in_trash'),0)=0 LIMIT 1"
    ).bind("current_place").first();
    if (!row) return null;
    const p = pageProps(row.payload);
    return {
      category: notionPlain(p["区分"]),
      previousCategory: notionPlain(p["前の区分"]),
      changedAt: notionPlain(p["変化時刻"]),
      lastReceivedAt: notionPlain(p["最終受信"]),
      name: notionPlain(p["名前"]),
    };
  } catch {
    return null;
  }
}

async function loadRecentStay(env) {
  if (!env?.DB) return null;
  try {
    const row = await env.DB.prepare(
      `SELECT payload FROM entities WHERE collection=? AND COALESCE(json_extract(payload,'$.archived'),0)=0 AND COALESCE(json_extract(payload,'$.in_trash'),0)=0
       ORDER BY json_extract(payload,'$.properties."開始".date.start') DESC LIMIT 1`
    ).bind("move_log").first();
    if (!row) return null;
    const p = pageProps(row.payload);
    return {
      name: notionPlain(p["場所"]),
      startedAt: notionPlain(p["開始"]),
      endedAt: notionPlain(p["終了"]),
      stayMinutes: notionPlain(p["滞在分"]),
      kind: notionPlain(p["種別"]),
      date: notionPlain(p["対象日"]),
    };
  } catch {
    return null;
  }
}

function hhmmJst(measuredAtJst) {
  const m = String(measuredAtJst ?? "").match(/T(\d{2}:\d{2})/);
  return m ? m[1] : "";
}

export function buildSummary({ measuredAtJst, ageMinutes, freshness, accuracyM, knownPlace, presence }) {
  const acc = finiteNum(accuracyM) ? `精度${Math.round(accuracyM)}m` : "精度不明";
  const place = knownPlace ? `既知地点=${knownPlace.name}（${knownPlace.distanceM}m）` : "既知地点=なし";
  const cat = presence?.category ? `区分=${presence.category}` : "区分=不明";
  return `${hhmmJst(measuredAtJst)} JST 時点（${ageMinutes}分前・${freshness}）、${acc}、${place}、${cat}`;
}

function publicPoint(point, nowMs, knownPlace, presence, recentStay) {
  const measuredAtJst = tstToJstIso(point.tst);
  const ageMinutes = ageMinutesOf(point.tst, nowMs);
  const freshness = freshnessOf(ageMinutes);
  const accuracyM = numOrNull(point.acc);
  return {
    found: true,
    lat: point.lat,
    lon: point.lon,
    accuracyM,
    measuredAtJst,
    ageMinutes,
    freshness,
    device: deviceFromTopic(point.topic),
    speedKmh: numOrNull(point.vel),
    battery: numOrNull(point.batt),
    knownPlace,
    presence,
    recentStay,
    summary: buildSummary({ measuredAtJst, ageMinutes, freshness, accuracyM, knownPlace, presence }),
  };
}

/**
 * 最新の OwnTracks 点を返す。R2 / D1 が無くても例外にしない。
 * nowMs は検査用。省略時は現在時刻。
 */
export async function latestLocation(env, nowMs = Date.now()) {
  try {
    return await latestLocationInner(env, nowMs);
  } catch {
    return { found: false, reason: "位置情報を読めませんでした", presence: null, recentStay: null };
  }
}

async function latestLocationInner(env, nowMs) {
  const [presence, recentStay] = await Promise.all([loadPresence(env), loadRecentStay(env)]);
  const miss = (reason) => ({ found: false, reason, presence, recentStay });

  if (!env?.LOCATION_RAW) return miss("LOCATION_RAW が未設定です");

  const dates = [];
  for (let i = 0; i < LOOKBACK_DAYS; i++) dates.push(jstDateDaysAgo(i, nowMs));

  let best = null;
  let readError = null;
  // 古い日から読み、同じ tst は後勝ち (新しい日・後の行)
  for (const date of [...dates].reverse()) {
    let text;
    try {
      text = await r2Text(env.LOCATION_RAW, `days/${date}.jsonl`);
    } catch (e) {
      readError = e;
      continue;
    }
    if (text == null) continue;
    for (const line of String(text).split(/\r?\n/)) {
      const p = parsePointLine(line);
      if (!p) continue;
      if (!best || p.tst >= best.tst) best = p;
    }
  }

  if (!best) {
    if (readError) return miss("位置ログを読めませんでした");
    return miss("直近3日分の OwnTracks 記録に有効な位置がありません");
  }

  let knownPlace = null;
  try {
    knownPlace = matchKnownPlace(best.lat, best.lon, await loadKnownPlaces(env));
  } catch {
    knownPlace = null;
  }
  return publicPoint(best, nowMs, knownPlace, presence, recentStay);
}
