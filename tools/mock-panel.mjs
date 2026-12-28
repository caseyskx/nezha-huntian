// 本地模拟面板：按哪吒后端的规则托管两套前端，并提供演示接口。只监听 127.0.0.1，不连接任何真实面板。
// 用法：node tools/mock-panel.mjs [端口] [--guest] [--private] [--count=N] [--no-tsdb]
import http from "node:http"; import fs from "node:fs"; import path from "node:path"; import crypto from "node:crypto";
const A = process.argv.slice(2), has = (f) => A.includes(f), PORT = +(A.find((x) => /^\d+$/.test(x)) || 8790), COUNT = +(A.find((x) => x.startsWith("--count="))?.slice(8) ?? 5);
const root = path.dirname(new URL(import.meta.url).pathname.replace(/^\/(\w:)/, "$1"));
const guest = has("--guest") || has("--private"), G = 2 ** 30, iso = (t = Date.now()) => new Date(t).toISOString();
const base = [
  ["演示-国内A", "cn", "centos", "7.6.1810", "Intel Xeon Platinum 2 Virtual Core", 1842106368, 42135011328, 5369749504, 0.32, 445841408, 110190592, 26037010432, 70108873654, 62768596181, 4178, 4315, 52920995, [0, 0.01, 0.05], 35, 3, 95],
  ["演示-家里", "cn", "centos", "7.6.1810", "Intel Core i5-8250U 4 Physical Core", 13477363712, 38621679616, 4294963200, 4.44, 6769786880, 17833984, 16368947200, 24017549903, 28916757676, 3134, 3019, 2254985, [0.18, 0.16, 0.19], 1936, 3, 180],
  ["演示-海外A", "us", "ubuntu", "22.04", "Intel Xeon Platinum 8255C 2 Virtual Core", 2059096064, 42156257280, 4294959104, 3.66, 700698624, 244649984, 35300507136, 133798377655, 141320016016, 305, 460, 5610010, [0.26, 0.11, 0.03], 20, 17, 134],
  ["演示-国内B", "us", "ubuntu", "24.04", "AMD EPYC 7K83 4 Virtual Core", 7993511936, 190109507584, 0, 0.47, 1813856256, 0, 55647899648, 152200931467, 9553057062, 1012, 7159, 1477443, [0, 0.01, 0], 46, 6, 132],
  ["演示-海外B <b>x</b>", "", "debian", "13.8", "Intel Xeon E5-2699 v4 1 Virtual Core", 750702592, 10356146176, 1073737728, 3.04, 336265216, 23486464, 2806235136, 113870913208, 120192676572, 17470, 24488, 3939397, [0.14, 0.08, 0.02], 185, 13, 84]];
const off = (id) => (COUNT > 5 ? id % 9 === 0 : has("--offline") && id === 5);
const S = Array.from({ length: COUNT }, (_, i) => { const b = base[i % 5], id = i + 4; return { id, uuid: crypto.createHash("md5").update(String(id)).digest("hex"), name: i < 5 ? b[0] : `${b[0].split(" ")[0]}-${id}`, note: "", public_note: i === 3 ? JSON.stringify({ countryCode: "CN", billingDataMod: { startDate: "2026-01-01", endDate: iso(Date.now() + 9 * 864e5), cycle: "年", amount: "￥99" }, planDataMod: { bandwidth: "30Mbps", trafficVol: "500GB/月", networkRoute: "CN2,BGP" } }) : "", display_index: 0, hide_for_guest: i === 1, enable_ddns: false, last_active: off(id) ? iso(Date.now() - 7.2e6) : iso(), country_code: b[1], owner: { id: 1, username: "admin" }, geoip: { ip: { ipv4_addr: `203.0.113.${id}` }, country_code: b[1] },
  host: { platform: b[2], platform_version: b[3], cpu: [b[4]], mem_total: b[5], disk_total: b[6], swap_total: b[7], arch: "x86_64", boot_time: Math.floor(Date.now() / 1000) - b[16], version: "2.13.0" },
  state: { cpu: b[8], mem_used: b[9], swap_used: b[10], disk_used: b[11], net_in_transfer: b[12], net_out_transfer: b[13], net_in_speed: b[14], net_out_speed: b[15], uptime: b[16], load_1: b[17][0], load_5: b[17][1], load_15: b[17][2], tcp_conn_count: b[18], udp_conn_count: b[19], process_count: b[20] }, _b: b }; });
const tick = () => S.forEach((s) => { if (off(s.id)) return; s.last_active = iso(); const r = () => 1 + (Math.random() - 0.5) * 0.7; s.state.cpu = s._b[8] * r(); s.state.net_in_speed = Math.round(s._b[14] * r()); s.state.net_out_speed = Math.round(s._b[15] * r()); });
const vis = () => S.filter((s) => !(guest && s.hide_for_guest));
const frame = (first) => JSON.stringify({ now: Date.now(), online: vis().filter((s) => !off(s.id)).length, servers: vis().map(({ id, name, public_note, last_active, country_code, display_index, host, state }) => ({ id, name, ...(first ? { public_note } : {}), last_active, country_code, display_index, host, state })) });
const step = { "1d": [1, 9e5], "7d": [7, 36e5], "30d": [30, 216e5] };
const series = (p, f) => { const [d, st] = step[p], e = Math.floor(Date.now() / st) * st, o = []; for (let t = e - d * 864e5; t <= e; t += st) o.push([t, f((Math.sin(t / 36e5) + 1) / 2 + Math.abs(Math.sin(t / 7e6)) * 0.4)]); return o; };
const M = { cpu: (s, w) => s._b[8] * (0.5 + w), memory: (s, w) => s.state.mem_used * (0.95 + w * 0.05), net_in_speed: (s, w) => s._b[14] * (0.3 + w * 1.4), net_out_speed: (s, w) => s._b[15] * (0.3 + w * 1.4), load1: (s, w) => s._b[17][0] * (0.4 + w), tcp_conn: (s, w) => Math.round(s._b[18] * (0.7 + w * 0.5)) };
const d30 = (f) => Array.from({ length: 30 }, (_, i) => f(i));
const now = iso(), com = (id) => ({ id, created_at: now, updated_at: now });
const db = {
  "server-group": [{ group: { ...com(1), name: "国内" }, servers: [4, 5, 7] }, { group: { ...com(2), name: "海外" }, servers: [6, 8] }],
  "notification-group": [{ group: { ...com(1), name: "默认通知组" }, notifications: [1] }, { group: { ...com(2), name: "值班手机" }, notifications: [1] }],
  notification: [{ ...com(1), name: "Telegram", url: "https://example.com/hook", request_method: 2, request_type: 1, request_header: "", request_body: "{}", verify_tls: true, format_metric_units: true }],
  "alert-rule": [{ ...com(1), name: "服务器离线", rules: [{ type: "offline", duration: 20, cover: 0 }], enable: true, trigger_mode: 0, notification_group_id: 1, fail_trigger_tasks: [], recover_trigger_tasks: [] }, { ...com(2), name: "磁盘将满", rules: [{ type: "disk", max: 80, duration: 100, cover: 0 }], enable: true, trigger_mode: 0, notification_group_id: 1, fail_trigger_tasks: [], recover_trigger_tasks: [] }],
  cron: [{ ...com(1), task_type: 0, name: "每日清理日志", scheduler: "0 0 4 * * *", command: "journalctl --vacuum-time=7d", servers: [7, 8], cover: 0, push_successful: false, notification_group_id: 1, last_executed_at: now, last_result: true }, { ...com(2), task_type: 1, name: "告警时清理", scheduler: "", command: "docker image prune -f", servers: [], cover: 2, push_successful: true, notification_group_id: 1, last_executed_at: "0001-01-01T00:00:00Z", last_result: false }],
  ddns: [{ ...com(1), name: "家宽解析", provider: "cloudflare", domains: ["home.example.com"], enable_ipv4: true, enable_ipv6: false, max_retries: 3 }],
  nat: [{ ...com(1), name: "家里 NAS", server_id: 5, host: "192.168.1.10:5000", domain: "nas.example.com", enabled: true }],
  user: [{ ...com(1), username: "admin", role: 0 }, { ...com(2), username: "ops", role: 1 }],
  "service/list": [{ ...com(1), name: "官网首页", type: 1, target: "https://example.com", duration: 60, notification_group_id: 1, notify: true, cover: 0, skip_servers: {}, display_index: 0 }, { ...com(2), name: "上海电信", type: 2, target: "203.0.113.1", duration: 30, notification_group_id: 1, notify: false, cover: 0, skip_servers: {}, display_index: 0 }],
  transfer: [], "api-tokens": [{ id: 1, name: "MCP", scopes: ["nezha:*"], created_at: now }], frontend: null };
const page = { waf: [{ ip: "203.0.113.142", block_reason: 1, block_timestamp: Math.floor(Date.now() / 1000), block_identifier: 1, count: 7 }], "online-user": [{ user_id: 1, connected_at: now, ip: "198.51.100.24" }] };
const cfg = { site_name: "我的探针", language: "zh-CN", debug: false, user_template: "user-dist", admin_template: "admin-dist", custom_code: process.env.CUSTOM_CODE || "", custom_code_dashboard: "", install_host: "panel.example.com:443", tls: true, cover: 1, ip_change_notification_group_id: 1, enable_mcp: true, online_stats_days: 30 };
const tpl = [{ path: "user-dist", name: "Official", repository: "https://github.com/hamster1963/nezha-dash-v2", author: "hamster1963", version: "v2.8.0", is_official: true }, { path: "admin-dist", name: "OfficialAdmin", repository: "https://github.com/nezhahq/admin-frontend", author: "nezhahq", version: "v2.14.0", is_admin: true, is_official: true }];
const mons = [[1, "上海电信", 0], [2, "北京联通", 1], [3, "广州移动", 2]];
function get(p, q) {
  let m;
  if (p === "setting") return { config: cfg, version: "2.14.0", tsdb_enabled: !has("--no-tsdb"), frontend_templates: tpl };
  if (has("--private")) throw [401, "ApiErrorUnauthorized"];
  if (p === "profile") { if (guest) throw [401, "ApiErrorUnauthorized"]; return { ...com(1), username: "admin", role: 0, login_ip: "198.51.100.24", agent_secret: "demo-secret" }; }
  if (p === "server") return S.map(({ _b, ...s }) => s);
  if (p === "frontend") return { templates: tpl, user_template: cfg.user_template, admin_template: cfg.admin_template };
  if (p === "frontend/releases") return { releases: [{ tag_name: "v1.0.0", name: "v1.0.0", prerelease: false, assets: [{ name: "dist.zip", size: 2e6 }] }], page: 1, has_more: false };
  if (p === "backup") return [{ name: "nezha-20261228.bak", size: 4.2e6, sha256: "demo", trigger: "schedule", status: "success", created_at: now, nezha_version: "2.14.0", key_id: "k1", key_matches_current: true }];
  if (p === "backup/config") return { configured: true, storage_configured: true, schedule: { enabled: true, cron: "0 0 3 * * *", retention: 7, next_run_at: now }, s3: { endpoint: "https://s3.example.com", bucket: "nezha", region: "auto", prefix: "", use_path_style: true, access_key_id_masked: "AK***", secret_access_key_set: true, env_locked: [] }, encryption: { key_id: "k1", created_at: now }, upload_max_bytes: 1e9, password_min_length: 8, confirm_word_length: 4, reset_confirm_word: "RESET" };
  if (p === "backup/restore/status") return null;
  if (p === "database/usage") return { db_size: 3.4e7, free_pages_size: 2e6, disk_free: 9e9, disk_free_known: true, history_available: false, history_rows: 0, history_oldest_at: "", job: { state: "idle", retention_days: 0, vacuum: false, vacuum_mode: "", deleted_rows: 0, freed_size: 0, vacuum_skipped: "", started_at: "", finished_at: "", error: "" } };
  if (p === "mcp/oauth/grants") return { items: [{ id: "g1", client_id: "c1", client_name: "Claude", user_id: 1, username: "admin", scopes: ["nezha:inventory:read"], server_ids: [], created_at: now, expires_at: now, last_used_at: now }], total: 1 };
  if (p === "mcp/oauth/clients") return { items: [{ id: "c1", name: "Claude", redirect_uris: ["https://example.com/cb"], auth_method: "none", disabled: false, last_used_at: now, grant_count: 1 }], total: 1 };
  if (p === "service") return { services: { 1: { service_name: "官网首页", current_up: 30, current_down: 0, total_up: 43190, total_down: 10, delay: d30((i) => 38 + (i % 5)), up: d30(() => 1440), down: d30((i) => (i === 11 ? 40 : 0)) }, 2: { service_name: "上海电信", current_up: 9, current_down: 0, total_up: 9000, total_down: 100, delay: d30(() => 21), up: d30((i) => (i < 6 ? 0 : 900)), down: d30((i) => (i === 19 ? 100 : 0)) } }, cycle_transfer_stats: { 1: { name: "月流量", from: iso(Date.now() - 20 * 864e5), to: iso(Date.now() + 3 * 864e5), max: 1024 * G, min: 0, server_name: { 6: S[2]?.name }, transfer: { 6: 872 * G }, next_update: {} } } };
  if ((m = p.match(/^server\/(\d+)\/(metrics|service|online-history)$/))) {
    const s = S.find((x) => x.id === +m[1]); if (!s) throw [404, "server not found"];
    const P = q.get("period") || "1d"; if (guest && P !== "1d") throw [401, "unauthorized: only 1d data available for guests"];
    if (m[2] === "metrics") { const f = M[q.get("metric")]; if (!f) throw [400, "invalid metric"]; return { server_id: s.id, server_name: s.name, metric: q.get("metric"), data_points: series(P, (w) => f(s, w)).map(([ts, value]) => ({ ts, value })) }; }
    if (m[2] === "service") return mons.map(([id, n, i]) => { const b = (s.host.platform !== "centos" && s.id % 2 === 0 ? 150 : 9) + i * 6, a = series(P, (w) => b * (0.9 + w * 0.2)); return { monitor_id: id, monitor_name: n, display_index: 3 - i, server_id: s.id, server_name: s.name, created_at: a.map((x) => x[0]), avg_delay: a.map((x) => x[1]), packet_loss: a.map((_, k) => (i === 2 && k % 17 === 0 ? 100 : 0)) }; });
    const n = +(q.get("days") || 1); return { server_id: s.id, server_name: s.name, days: n, max_days: guest ? 1 : 30, window_start: iso(Date.now() - n * 864e5), window_end: iso(), online_rate: 99.87, currently_online: !off(s.id), periods: [], daily: Array.from({ length: n + 1 }, (_, i) => { const d = new Date(Date.now() - (n - i) * 864e5), t = i === n ? (Date.now() - new Date().setHours(0, 0, 0, 0)) / 1000 : i === 0 ? 86400 - (Date.now() - new Date().setHours(0, 0, 0, 0)) / 1000 : 86400; return { date: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, 0)}-${String(d.getDate()).padStart(2, 0)}`, online_seconds: i === 5 ? t * 0.9 : t }; }) };
  }
  if (page[p]) return { value: page[p], pagination: { offset: 0, limit: 10, total: page[p].length } };
  if (p === "ddns/providers") return ["dummy", "webhook", "cloudflare", "tencentcloud"];
  if (p in db) return db[p];
  throw [404, "404 Not Found"];
}
export const writes = [];
function write(method, p, body) {
  writes.push([method, p, body]); let m;
  if (p === "login") return { token: "demo", expire: iso(Date.now() + 36e5) };
  if (p === "setting") { Object.assign(cfg, body); return null; }
  if ((m = p.match(/^batch-delete\/(.+)$/))) { const k = m[1] === "service" ? "service/list" : m[1]; if (db[k]) db[k] = db[k].filter((x) => !body.includes((x.group || x).id)); return null; }
  if ((m = p.match(/^server\/(\d+)$/))) { Object.assign(S.find((s) => s.id === +m[1]), body); return null; }
  const k = p.replace(/\/\d+$/, ""), t = db[k === "service" ? "service/list" : k], id = +(p.match(/\/(\d+)$/)?.[1] || 0);
  if (Array.isArray(t)) { if (id) Object.assign(t.find((x) => x.id === id) || {}, body); else t.push({ ...com(Math.max(0, ...t.map((x) => (x.group || x).id)) + 1), ...body }); }
  return id || 1;
}
const mime = { html: "text/html; charset=utf-8", js: "text/javascript; charset=utf-8", css: "text/css; charset=utf-8", svg: "image/svg+xml", woff2: "font/woff2", png: "image/png", webp: "image/webp", json: "application/json" };
const pages = /^(\/|\/server\/\d*|\/dashboard\/((login|service|cron|notification|alert-rule|ddns|nat|server-group|notification-group|profile|transfer|mcp\/authorize|settings(\/(user|online-user|waf|api-tokens|mcp-oauth|frontends|backup|database))?)?))$/;
const send = (res, code, o) => { res.writeHead(code, { "Content-Type": mime.json, "Cache-Control": "no-store" }); res.end(JSON.stringify(o)); };
const srv = http.createServer(async (req, res) => {
  const u = new URL(req.url, "http://x");
  if (u.pathname === "/__writes") return send(res, 200, writes);
  if (u.pathname.startsWith("/api/v1/")) {
    let b = ""; for await (const c of req) b += c;
    try { const p = u.pathname.slice(8); return send(res, 200, { success: true, data: req.method === "GET" && !/\/manual$/.test(p) ? get(p, u.searchParams) : write(req.method, p, b ? JSON.parse(b) : null) }); }
    catch (e) { return Array.isArray(e) ? send(res, e[0], { success: false, error: e[1] }) : send(res, 500, { success: false, error: String(e) }); }
  }
  if (u.pathname === "/dashboard") { res.writeHead(301, { Location: "/dashboard/" }); return res.end(); }
  const adm = u.pathname.startsWith("/dashboard/"), dir = path.join(root, "..", adm ? "admin-dist" : "dist"), f = path.join(dir, decodeURIComponent(adm ? u.pathname.slice(11) : u.pathname));
  const file = f.startsWith(dir) && fs.existsSync(f) && fs.statSync(f).isFile() ? f : null, out = file || path.join(dir, "index.html");
  if (!fs.existsSync(out)) return send(res, 404, { success: false, error: "404 Not Found" });
  res.writeHead(file || pages.test(u.pathname) ? 200 : 404, { "Content-Type": mime[out.split(".").pop()] || "application/octet-stream", "Cache-Control": "no-cache" }); fs.createReadStream(out).pipe(res);
});
// 最小 WebSocket 实现：只下发文本帧
const pack = (s) => { const d = Buffer.from(s), n = d.length, h = n < 126 ? Buffer.from([129, n]) : n < 65536 ? Buffer.from([129, 126, n >> 8, n & 255]) : (() => { const x = Buffer.alloc(10); x[0] = 129; x[1] = 127; x.writeBigUInt64BE(BigInt(n), 2); return x; })(); return Buffer.concat([h, d]); };
const cs = new Set();
srv.on("upgrade", (req, so) => { if (!req.url.startsWith("/api/v1/ws/server") || has("--private")) return so.destroy(); so.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${crypto.createHash("sha1").update(req.headers["sec-websocket-key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64")}\r\n\r\n`); so.write(pack(frame(true))); cs.add(so); so.on("close", () => cs.delete(so)); so.on("error", () => cs.delete(so)); so.on("data", (d) => { if ((d[0] & 15) === 8) so.end(); }); });
setInterval(() => { tick(); const f = pack(frame(false)); cs.forEach((c) => c.write(f)); }, 2000);
srv.listen(PORT, "127.0.0.1", () => console.log(`模拟面板：http://127.0.0.1:${PORT}`));
