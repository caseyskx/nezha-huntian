// 混天 · 哪吒监控用户前台。无构建步骤，直接由面板静态托管。
import { BG, paintSilk } from "./silk.js";

const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
// 所有来自接口的文本在拼入 HTML 前都必须经过转义
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const num = (v) => (Number.isFinite(+v) ? +v : 0);

/* ---------- 格式化 ---------- */
const pct = (a, b) => (num(b) > 0 ? (num(a) / num(b)) * 100 : 0);
const fb = (b, d = 1) => {
  const u = ["B", "KB", "MB", "GB", "TB", "PB"];
  let i = 0;
  b = num(b);
  // 1023.5 起四舍五入会显示成 1024，直接进位到下一个单位
  while (b >= 1023.5 && i < 5) { b /= 1024; i++; }
  return `${b.toFixed(i && b < 100 ? d : 0)} ${u[i]}`;
};
const fs = (b) => `${fb(b)}/s`;
const p1 = (v) => `${num(v).toFixed(num(v) < 10 ? 1 : 0)}%`;
const upText = (s) => {
  s = num(s);
  if (s >= 86400) return `${Math.floor(s / 86400)} 天`;
  if (s >= 3600) return `${Math.floor(s / 3600)} 小时`;
  return `${Math.max(1, Math.floor(s / 60))} 分钟`;
};
const agoText = (ms) => {
  const s = Math.max(0, ms / 1000);
  return s < 60 ? "刚刚" : `${upText(s)}前`;
};
const pad = (n) => String(n).padStart(2, "0");
const clock = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
const stamp = (t, long) => {
  const d = new Date(t);
  return long ? `${d.getMonth() + 1} 月 ${d.getDate()} 日 ${clock(d)}` : clock(d);
};

/* ---------- 接口 ---------- */
class ApiError extends Error {
  constructor(message, status) { super(message); this.status = status; }
}
async function api(path, init) {
  const r = await fetch(`/api/v1/${path}`, { credentials: "same-origin", ...init });
  let j;
  try { j = await r.json(); } catch { throw new ApiError(`接口返回异常（${r.status}）`, r.status); }
  if (!r.ok || !j.success) {
    const m = j.error || `请求失败（${r.status}）`;
    throw new ApiError(m, /unauthorized/i.test(m) ? 401 : r.status);
  }
  return j.data;
}

/* ---------- 状态 ---------- */
const N = 60; // 实时曲线保留的采样点数
const OFFLINE_MS = 30000; // 与官方前台一致：30 秒无上报视为离线
const st = { servers: [], groups: [], setting: null, user: null, now: 0, got: false, denied: false, live: false, run: true };
const ui = { g: "all", q: "", sort: "d", mode: "card" };
const buf = new Map(); // serverId -> 实时采样
const total = { t: [], d: [], u: [] };

const noteCache = new Map();
function parseNote(s) {
  // 面板只在首帧下发 public_note，之后缺省时沿用上次的值
  if (s.public_note) noteCache.set(s.id, s.public_note);
  const raw = noteCache.get(s.id);
  if (!raw) return {};
  try {
    const n = JSON.parse(raw);
    return n && typeof n === "object" ? n : {};
  } catch { return {}; }
}

/** Agent 把每种型号上报为“型号 数量 Physical/Virtual Core”；多种型号相加，识别不出时为 0，界面不显示 */
const coreCount = (list) => (list || []).reduce((n, c) => n + num(/(\d+)\s+(?:\w+\s+)?Core\s*$/i.exec(c)?.[1]), 0);

function normalize(s, now) {
  const h = s.host || {}, x = s.state || {}, note = parseNote(s);
  const last = Date.parse(s.last_active) || 0;
  return {
    id: s.id, name: s.name || `#${s.id}`, note, last,
    on: last > 0 && now - last <= OFFLINE_MS,
    // GeoIP 可能误判，公开备注里的 countryCode 优先
    cc: String(note.countryCode || s.country_code || "").toUpperCase().slice(0, 2),
    os: [h.platform, h.platform_version].filter(Boolean).join(" "),
    cpuN: (h.cpu || []).join("、"), cores: coreCount(h.cpu), arch: h.arch || "", ver: h.version || "", gpuN: h.gpu || [],
    mt: num(h.mem_total), dt: num(h.disk_total), swt: num(h.swap_total), boot: num(h.boot_time),
    cpu: num(x.cpu), mu: num(x.mem_used), su: num(x.swap_used), du: num(x.disk_used),
    ti: num(x.net_in_transfer), to: num(x.net_out_transfer), di: num(x.net_in_speed), uo: num(x.net_out_speed),
    up: num(x.uptime), l: [num(x.load_1), num(x.load_5), num(x.load_15)],
    tcp: num(x.tcp_conn_count), udp: num(x.udp_conn_count), pr: num(x.process_count),
    gpu: x.gpu || [], temp: (x.temperatures || []).map((t) => num(t.Temperature)).filter((t) => t > 0),
  };
}
const mem = (s) => pct(s.mu, s.mt), dsk = (s) => pct(s.du, s.dt), swp = (s) => pct(s.su, s.swt);
const worst = (s) => Math.max(s.cpu, mem(s), dsk(s));
const warn = (s) => s.on && worst(s) >= 80;
const byId = (id) => st.servers.find((s) => s.id === +id);

/* ---------- 实时连接 ---------- */
let ws, wsTimer, wsTry = 0;
function connect() {
  clearTimeout(wsTimer);
  ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/api/v1/ws/server`);
  ws.onopen = () => { wsTry = 0; setLive(true); };
  ws.onmessage = (e) => {
    let m;
    try { m = JSON.parse(e.data); } catch { return; }
    if (typeof m?.now !== "number") return;
    receive(m);
  };
  ws.onclose = () => {
    setLive(false);
    // 退避重连，最长 15 秒，避免面板重启时被大量请求打满
    wsTimer = setTimeout(connect, Math.min(15000, 1500 * 1.6 ** wsTry++));
    if (!st.got) { st.got = true; boot(); draw(true); }
  };
  ws.onerror = () => ws.close();
}
function setLive(v) { st.live = v; $("#conn").hidden = v || !st.got; }

function receive(m) {
  st.now = m.now;
  st.servers = (m.servers || []).map((s) => normalize(s, m.now));
  const alive = new Set(st.servers.map((s) => s.id));
  for (const id of buf.keys()) if (!alive.has(id)) buf.delete(id);
  let d = 0, u = 0;
  for (const s of st.servers) {
    if (!s.on) continue;
    d += s.di; u += s.uo;
    let b = buf.get(s.id);
    if (!b) buf.set(s.id, (b = { t: [], cpu: [], mem: [], di: [], uo: [], tcp: [], load: [] }));
    push(b, { t: m.now, cpu: s.cpu, mem: mem(s), di: s.di, uo: s.uo, tcp: s.tcp, load: s.l[0] });
  }
  push(total, { t: m.now, d, u });
  const first = !st.got || st.denied;
  st.got = true; st.denied = false;
  if (st.run || first) draw(first);
}
function push(b, o) { for (const k in o) { b[k].push(o[k]); if (b[k].length > N) b[k].shift(); } }

/* ---------- 图表 ---------- */
const FLOW_MS = 60000; // 实时曲线显示最近 60 秒
let ro, uid = 0;
function chart(el, ser, t, fmt, o = {}) {
  if (!el) return;
  el._c = [ser, t, fmt, o];
  ro ??= new ResizeObserver((es) => es.forEach((e) => e.target._c && e.target.isConnected && chart(e.target, ...e.target._c)));
  if (!el._ro) { el._ro = 1; ro.observe(el); }
  const w = el.clientWidth, h = el.clientHeight;
  if (!w || !h) return;
  const L = o.spark ? 0 : 72, B = o.spark ? 2 : 24, T = 6;
  if (o.flow) { const n = Math.max(0, t.findIndex((v) => v >= t[t.length - 1] - FLOW_MS) - 1); t = t.slice(n); ser = ser.map((q) => ({ ...q, d: q.d.slice(n) })); }
  const vals = ser.flatMap((s) => s.d).filter((v) => v != null);
  if (t.length < 2 || !vals.length) {
    el.innerHTML = o.spark ? "" : `<text x="${w / 2}" y="${h / 2}" text-anchor="middle" font-size="14" fill="var(--dim)">${o.wait || "这段时间没有数据"}</text>`;
    el.onpointermove = null;
    return;
  }
  const mx = o.max || Math.max(...vals) * 1.15 || 1, t1 = t[t.length - 1] || t[0] + 1, t0 = o.flow ? t1 - FLOW_MS : t[0];
  const x = (i) => L + ((t[i] - t0) / (t1 - t0 || 1)) * (w - L - 4), y = (v) => T + (1 - Math.min(v, mx) / mx) * (h - T - B);
  let s = "";
  if (!o.spark) {
    for (const f of [0, 0.5, 1]) s += `<line x1="${L}" x2="${w}" y1="${y(mx * f)}" y2="${y(mx * f)}" stroke="rgba(255,255,255,.12)"/><text x="${L - 8}" y="${y(mx * f) + (f === 1 ? 8 : 4)}" text-anchor="end" font-size="13" fill="var(--dim)">${fmt(mx * f)}</text>`;
    const long = t1 - t0 > 864e5 * 1.1;
    s += `<text x="${L}" y="${h - 4}" font-size="13" fill="var(--dim)">${o.flow ? `${FLOW_MS / 1000} 秒前` : stamp(t0, long)}</text><text x="${w}" y="${h - 4}" text-anchor="end" font-size="13" fill="var(--dim)">${o.flow ? "现在" : stamp(t1, long)}</text>`;
  }
  if (o.flow) s += `<clipPath id="k${(el._id ??= ++uid)}"><rect x="${L}" y="0" width="${w - L}" height="${h - B + 2}"/></clipPath><g clip-path="url(#k${el._id})"><g class="flow" style="transform-origin:0 ${y(0)}px">`;
  for (const q of ser) {
    let d = "", pen = false;
    q.d.forEach((v, i) => { if (v == null) { pen = false; return; } d += `${pen ? "L" : "M"}${x(i).toFixed(1)} ${y(v).toFixed(1)}`; pen = true; });
    if (ser.length < 3 && !o.spark && !q.d.includes(null)) s += `<path d="${d}L${x(t.length - 1)} ${y(0)}L${x(0)} ${y(0)}Z" fill="${q.c}" opacity=".12"/>`;
    s += `<path d="${d}" fill="none" stroke="${q.c}" stroke-width="${ser.length > 3 ? 1.6 : 2}" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke"/>`;
  }
  if (o.flow) s += "</g></g>";
  const old = el._last;
  el._last = { t1, mx };
  el.innerHTML = s + (o.spark ? "" : `<line class="cx" y1="${T}" y2="${h - B}" stroke="#fff" opacity=".5" visibility="hidden"/>`);
  // 上一帧的位置和纵轴比例作为起点，曲线会连续流动而不是整张跳变
  if (o.flow && old && t1 > old.t1 && t1 - old.t1 < 10000 && moving()) el.querySelector(".flow").animate([{ transform: `translateX(${((t1 - old.t1) / FLOW_MS) * (w - L - 4)}px) scaleY(${mx / old.mx})` }, { transform: "none" }], { duration: Math.min(3000, t1 - old.t1), easing: "linear" });
  if (o.spark) return;
  el.onpointermove = (e) => {
    const px = e.clientX - el.getBoundingClientRect().left;
    let i = 0, best = 1e9;
    t.forEach((_, k) => { const dd = Math.abs(x(k) - px); if (dd < best) { best = dd; i = k; } });
    const c = el.querySelector(".cx");
    c.setAttribute("visibility", "visible"); c.setAttribute("x1", x(i)); c.setAttribute("x2", x(i));
    tip(e, [stamp(t[i], true), ...ser.map((q) => `${q.n}  ${q.d[i] == null ? "无数据" : fmt(q.d[i])}`)].join("\n"));
  };
  el.onpointerleave = () => { el.querySelector(".cx")?.setAttribute("visibility", "hidden"); tip(); };
}
function tip(e, text) {
  const k = $("#tip");
  if (!e) { k.hidden = true; return; }
  // 弹层位于浏览器顶层，提示框必须挂进弹层内部才能显示在其上方
  const host = e.target.closest("dialog") || document.body;
  if (k.parentNode !== host) host.append(k);
  k.hidden = false; k.textContent = text;
  const r = host === document.body ? { left: 0, top: 0 } : host.getBoundingClientRect();
  const sc = host === document.body ? 0 : host.scrollTop;
  k.style.left = `${Math.max(8, Math.min(e.clientX + 14, innerWidth - k.offsetWidth - 10)) - r.left}px`;
  k.style.top = `${Math.max(8, e.clientY - k.offsetHeight - 12) - r.top + sc}px`;
}
document.addEventListener("pointermove", (e) => { const x = e.target.closest?.("[data-t]"); if (x) tip(e, x.dataset.t); else if (!e.target.closest?.("svg")) tip(); });

/* ---------- 动态效果 ---------- */
const moving = () => document.documentElement.dataset.motion !== "off" && !document.hidden;
/** 数字从旧值平滑过渡到新值；vals 为数组，由 fmt 负责拼成文字 */
function roll(el, vals, fmt) {
  const from = el._v || vals.map(() => 0);
  cancelAnimationFrame(el._f);
  el._v = vals;
  if (!moving() || vals.every((v, i) => v === from[i])) { el.textContent = fmt(...vals); return; }
  const t0 = performance.now();
  const step = (t) => {
    const p = Math.max(0, Math.min(1, (t - t0) / 700)), e = 1 - (1 - p) ** 3;
    el.textContent = fmt(...vals.map((v, i) => (p < 1 ? from[i] + (v - from[i]) * e : v)));
    if (p < 1) el._f = requestAnimationFrame(step);
  };
  step(t0);
}

/* ---------- 服务器状态带 ---------- */
function fleet() {
  const a = st.servers, on = a.filter((s) => s.on), el = $("#fleet");
  // 服务器较多时逐台分段会过窄，改为按状态汇总，点击可筛选
  const seg = a.length > 24
    ? [["ok", "正常", on.filter((s) => !warn(s)).length], ["warn", "需留意", on.filter(warn).length], ["off", "离线", a.length - on.length]].filter((x) => x[2]).map(([c, n, v]) => ({ c, n, grow: v, v: 100, txt: `${v} 台`, at: `data-f="${c}"`, tip: `${n} ${v} 台，点击筛选` }))
    : a.map((s) => ({ c: s.on ? (warn(s) ? "warn" : "ok") : "off", n: s.name, grow: 1, v: s.on ? Math.min(100, worst(s)) : 100, txt: s.on ? p1(worst(s)) : "离线", at: `data-s="${s.id}"`, tip: s.on ? `${s.name}\nCPU ${p1(s.cpu)}${s.cores ? `（${V.core(s)}）` : ""}\n内存 ${p1(mem(s))}\n磁盘 ${p1(dsk(s))}` : `${s.name}\n${s.last > 0 ? `离线，${agoText(st.now - s.last)}` : "从未上线"}` }));
  const key = JSON.stringify(seg.map((x) => [x.at, x.n]));
  if (el._k !== key) {
    el._k = key;
    el.classList.toggle("slim", seg.length > 8); el.classList.toggle("many", seg.length > 3);
    el.innerHTML = seg.map((x) => `<button ${x.at} aria-label="${esc(x.n)}"><span class="fb"><i></i></span><span class="fn"><span>${esc(x.n)}</span><b></b></span></button>`).join("");
  }
  [...el.children].forEach((b, i) => {
    const x = seg[i];
    b.className = x.c; b.style.flexGrow = x.grow; b.dataset.t = x.tip;
    b.querySelector("i").style.width = `${x.v}%`; b.querySelector("b").textContent = x.txt;
  });
}

/* ---------- 总览 ---------- */
function top() {
  const a = st.servers, on = a.filter((s) => s.on), off = a.filter((s) => !s.on);
  const lost = !a.length && !st.live;
  $("#ttl").textContent = lost ? "连接不上面板" : !a.length ? "还没有可显示的服务器" : off.length ? `${off.length} 台服务器离线` : `${a.length} 台服务器全部在线`;
  let lead = "";
  const link = (s) => `<button data-o="${s.id}">${esc(s.name)}</button>`;
  if (lost) lead = "正在自动重试。如果一直连不上，请检查反向代理是否放行了 WebSocket。";
  else if (!a.length) lead = st.user ? "在后台添加服务器后，它会自动出现在这里。" : "登录后可以看到对游客隐藏的服务器。";
  else if (off.length) lead = `${off.slice(0, 3).map(link).join("、")}${off.length > 3 ? ` 等 ${off.length} 台` : ""}已停止上报。${on.length ? `其余 ${on.length} 台在线。` : ""}`;
  else {
    const w = [...on].sort((x, y) => worst(y) - worst(x))[0], v = worst(w);
    const [n, left] = v === dsk(w) ? ["磁盘", `，还剩 ${fb(w.dt - w.du)}`] : v === mem(w) ? ["内存", `，还剩 ${fb(w.mt - w.mu)}`] : ["CPU", ""];
    lead = `${v >= 80 ? "最该留意的" : "占用最高的"}是 ${link(w)} 的${n}，已用 ${p1(v)}${left}。`;
  }
  if ($("#lead")._h !== lead) { $("#lead").innerHTML = lead; $("#lead")._h = lead; }
  const sum = (k) => a.reduce((n, s) => n + s[k], 0);
  const K = [["累计流量", [sum("ti") + sum("to")], (v) => fb(v, 0)], ["内存占用", [sum("mu"), sum("mt")], (u, t) => `${fb(u)} / ${fb(t)}`], ["磁盘占用", [sum("du"), sum("dt")], (u, t) => `${fb(u, 0)} / ${fb(t, 0)}`], ["TCP 连接", [sum("tcp")], (v) => Math.round(v).toLocaleString()]];
  if (!$("#kpi").children.length) $("#kpi").innerHTML = K.map((x) => `<div><b></b><small>${x[0]}</small></div>`).join("");
  K.forEach((x, n) => roll($("#kpi").children[n].firstChild, x[1], x[2]));
  const i = total.t.length - 1;
  roll($("#bd"), [num(total.d[i])], fs); roll($("#bu"), [num(total.u[i])], fs);
  chart($("#liveC"), [{ n: "下行", d: total.d, c: "var(--down)" }, { n: "上行", d: total.u, c: "var(--up)" }], total.t, fs, { wait: "正在收集实时数据", flow: 1 });
  fleet();
}

const lvl = (v) => (v >= 90 ? "b" : v >= 80 ? "w" : "");
const bar = (v, k = "") => `<div class="t"><i ${k && `data-b="${k}"`} class="${lvl(v)}" style="width:${Math.min(100, v)}%"></i></div>`;
const pill = (s) => (!s.on ? '<span class="pill b">× 离线</span>' : warn(s) ? '<span class="pill w">! 需留意</span>' : '<span class="pill">✓ 在线</span>');
const flag = (s) => `<span class="cc" ${s.cc ? "" : 'data-t="地区未知"'}>${esc(s.cc || "—")}</span>`;
const V = {
  core: (s) => (s.cores ? `${s.cores} 核` : ""), cpu: (s) => p1(s.cpu), di: (s) => fs(s.di), uo: (s) => fs(s.uo), tr: (s) => fb(s.ti + s.to, 0), ld: (s) => s.l[0].toFixed(2), tcp: (s) => s.tcp.toLocaleString(), pr: (s) => s.pr,
  up: (s) => (s.on ? upText(s.up) : "—"), memt: (s) => `${fb(s.mu)} / ${fb(s.mt)}`, dskt: (s) => `${fb(s.du)} / ${fb(s.dt)}`, swpt: (s) => (s.swt ? `${fb(s.su)} / ${fb(s.swt)}` : "未启用"), memp: (s) => p1(mem(s)), dskp: (s) => p1(dsk(s)),
  sub: (s) => [s.on ? `运行 ${upText(s.up)}` : s.last > 0 ? `最后上线 ${agoText(st.now - s.last)}` : "从未上线", s.os].filter(Boolean).join(" · "),
};
const BV = { mem, dsk, swp, cpu: (s) => s.cpu };
const k = (n, s) => `<span data-k="${n}">${esc(V[n](s))}</span>`;

/** 距账单到期的天数；没有填写返回 NaN，长期有效返回 Infinity */
const daysLeft = (s) => {
  const e = s.note.billingDataMod?.endDate;
  return !e ? NaN : String(e).startsWith("0000") ? Infinity : Math.ceil((Date.parse(e) - Date.now()) / 864e5);
};
const daysText = (d) => (d < 0 ? `已过期 ${-d} 天` : `剩余 ${d} 天`);
/** 官方约定的套餐/账单备注：planDataMod、billingDataMod */
function tags(s) {
  const p = s.note.planDataMod || {}, b = s.note.billingDataMod || {}, out = [], d = daysLeft(s);
  if (d === Infinity) out.push(["长期有效", ""]);
  else if (Number.isFinite(d)) out.push([daysText(d), d < 0 ? "b" : d <= 14 ? "w" : ""]);
  if (b.amount && b.amount !== "0") out.push([b.amount === "-1" ? "按量付费" : `${b.amount}${b.cycle ? ` / ${b.cycle}` : ""}`, ""]);
  for (const key of ["bandwidth", "trafficVol"]) if (p[key]) out.push([p[key], ""]);
  for (const key of ["networkRoute", "extra"]) for (const t of String(p[key] || "").split(",")) if (t.trim()) out.push([t.trim(), ""]);
  return out.length ? `<div class="tags">${out.slice(0, 6).map(([t, c]) => `<span class="pill n ${c}">${esc(t)}</span>`).join("")}</div>` : "";
}
function card(s) {
  const m = (n, key, tk) => `<div><p><span class="dim">${n}${key === "cpu" ? ` ${k("core", s)}` : ""}</span>${k(tk, s)}</p>${bar(BV[key](s), key)}</div>`;
  return `<article class="glass card ${s.on ? "" : "off"}" tabindex="0" role="button" data-o="${s.id}" data-id="${s.id}" aria-label="${esc(s.name)} 详情"><div class="row">${flag(s)}<div class="grow"><h3>${esc(s.name)}</h3><span class="dim sm one">${k("sub", s)}</span></div>${pill(s)}</div>
<div class="m">${m("CPU", "cpu", "cpu")}${m("内存", "mem", "memt")}${m("磁盘", "dsk", "dskt")}${m("Swap", "swp", "swpt")}</div>
<div class="net"><div class="stack"><span class="key" style="--c:var(--down)"><i></i>下行 <b>${k("di", s)}</b></span><span class="key" style="--c:var(--up)"><i></i>上行 <b>${k("uo", s)}</b></span></div><svg data-sp></svg></div>${tags(s)}
<div class="foot"><div><b>${k("tr", s)}</b><small>累计流量</small></div><div><b>${k("ld", s)}</b><small>负载</small></div><div><b>${k("tcp", s)}</b><small>TCP</small></div><div><b>${k("pr", s)}</b><small>进程</small></div></div></article>`;
}
/* ---------- 最接近上限 ---------- */
/** CPU 瞬时值跳动大，用最近 1 分钟的平均值显示和排名，避免服务器来回换位 */
const cpuAvg = (s) => { const a = buf.get(s.id)?.cpu.filter(Number.isFinite); return a?.length ? a.reduce((n, v) => n + v, 0) / a.length : s.cpu; };
const spare = (used, all) => (s) => [`剩 ${fb(Math.max(0, s[all] - s[used]))}`, `共 ${fb(s[all])}`];
// 按硬件分组：名称、占用百分比、进度条下方的左右两段说明
const HARD = [["CPU", cpuAvg, (s) => [V.core(s), `负载 ${V.ld(s)}`]], ["内存", mem, spare("mu", "mt")], ["磁盘", dsk, spare("du", "dt")]];
// 名称、排序依据、显示文字
const TOPS = [["负载最高", (s) => s.l[0], V.ld], ["Swap 最高", swp, (s) => p1(swp(s))], ["下行最快", (s) => s.di, V.di], ["上行最快", (s) => s.uo, V.uo], ["流量最多", (s) => s.ti + s.to, V.tr], ["连接最多", (s) => s.tcp, V.tcp]];
const EXPIRE = ["最近到期", (s) => -daysLeft(s), (s) => daysText(daysLeft(s))];
/** 结构只在行数变化时重建，其余时候原地改数值，否则进度条的入场动画会随每次上报重播 */
function tight() {
  const e = $("#tight");
  if (!e) return;
  const on = st.servers.filter((s) => s.on), span = e._span || 1;
  if (!on.length) return;
  // 三组排名的数值变化平缓，始终按当前值排序
  e._rank = HARD.map((h) => [...on].sort((x, y) => h[1](y) - h[1](x)).slice(0, 3).map((s) => s.id));
  // 「各项最高」含瞬时网速，鼠标或键盘停在上面时保持不变，避免点击时目标被换掉
  const held = e._tops && e.querySelector(".tops")?.matches(":hover,:focus-within") && e._tops.every((r) => byId(r[0])?.on);
  if (!held) {
    const dated = on.filter((s) => Number.isFinite(daysLeft(s)));
    e._tops = (dated.length ? [...TOPS.slice(0, 5), EXPIRE] : TOPS).map((t) => [(t === EXPIRE ? dated : on).reduce((m, s) => (t[1](s) > t[1](m) ? s : m)).id, t]);
  }
  // 只占一列时空间有限，每组列 2 台
  const rank = e._rank.map((ids) => ids.slice(0, span < 2 ? 2 : 3)), tops = e._tops;
  const key = `${rank.map((r) => r.length)}/${tops.length}`;
  if (e._key !== key) {
    e._key = key;
    e.innerHTML = `<div class="lim"><div class="row"><h2 class="grow">最接近上限</h2><span class="sm" data-over></span></div><div class="hw">${HARD.map((h, i) => `<section class="rk"><h3>${h[0]}${i ? "" : "<span> 1 分钟平均</span>"}</h3>${rank[i].map(() => `<button><span class="one"></span><b></b>${bar(0)}<small></small><small></small></button>`).join("")}</section>`).join("")}</div></div>
<div class="tops"><h2>各项最高</h2>${tops.map(() => '<button><span class="dim"></span><span class="one"></span><b></b></button>').join("")}</div>`;
  }
  const set = (el, v) => { if (el.textContent !== v) el.textContent = v; };
  const over = on.flatMap((s) => HARD.map((h) => h[1](s))).filter((v) => v >= 80).length, o = e.querySelector("[data-over]");
  set(o, over ? `${over} 项超过 80%` : "全部低于 80%"); o.className = `sm ${over ? "wtx" : "dim"}`;
  e.querySelectorAll(".rk").forEach((g, n) => g.querySelectorAll("button").forEach((b, i) => {
    const s = byId(rank[n][i]), v = HARD[n][1](s), fillBar = b.querySelector(".t i"), sm = b.querySelectorAll("small"), note = HARD[n][2](s);
    b.dataset.o = s.id;
    set(b.children[0], s.name); set(b.children[1], p1(v));
    fillBar.style.width = `${Math.min(100, v)}%`; fillBar.className = lvl(v);
    set(sm[0], note[0]); set(sm[1], note[1]);
  }));
  e.querySelectorAll(".tops button").forEach((b, i) => {
    const [id, [n, , text]] = tops[i], s = byId(id);
    b.dataset.o = id; set(b.children[0], n); set(b.children[1], s.name); set(b.children[2], text(s));
  });
}

const filters = () => {
  const f = [["all", "全部", () => true]];
  for (const g of st.groups) { const set = new Set(g.servers || []); if (st.servers.some((s) => set.has(s.id))) f.push([`g${g.group.id}`, g.group.name, (s) => set.has(s.id)]); }
  if (st.servers.some(warn) || ui.g === "warn") f.push(["warn", "需留意", warn]);
  if (st.servers.some((s) => !s.on) || ui.g === "off") f.push(["off", "离线", (s) => !s.on]);
  if (ui.g === "ok") f.push(["ok", "正常", (s) => s.on && !warn(s)]);
  return f;
};
/** 「最接近上限」占满最后一行剩余的列，避免右下角留空 */
function fill() {
  const e = $("#tight");
  if (!e) return;
  // 先还原再测量：旧的跨列会撑出多余的列，窗口变窄后算出的列数会偏大
  e.style.gridColumn = "";
  const cols = getComputedStyle(e.parentNode).gridTemplateColumns.split(" ").length;
  e._span = cols - ((e.parentNode.children.length - 1) % cols);
  e.style.gridColumn = `span ${e._span}`;
  // 与其他卡片并排且只占一列时精简内容；手机上独占一行，可以完整显示
  e.classList.toggle("thin", e._span < 2 && cols > 1);
  e.classList.toggle("solo", cols < 2);
  // 占两列时宽度只够放下三组排名
  e.classList.toggle("mid", e._span === 2);
}
addEventListener("resize", () => { fill(); tight(); });
// 列表各列的固定宽度，按最长的数值预留；名称列占用剩余空间。若由内容决定列宽，网速变化会让整张表抽动
const COLS = [["名称"], ["状态", 104], ["CPU", 104], ["内存", 104], ["磁盘", 104], ["下行", 100], ["上行", 100], ["累计流量", 92], ["负载", 76], ["运行", 88]];
let order = [], orderAt = 0, sig = "";
function list(force, enter = force) {
  const f = filters();
  if (!f.some((x) => x[0] === ui.g)) ui.g = "all";
  const key = { cpu: (s) => s.cpu, mem, disk: dsk, net: (s) => s.di + s.uo, up: (s) => s.up }[ui.sort];
  const q = ui.q.trim().toLowerCase(), pick = f.find((x) => x[0] === ui.g)[2];
  let a = st.servers.filter(pick).filter((s) => !q || `${s.name} ${s.os} ${s.cpuN} ${s.cc}`.toLowerCase().includes(q));
  // 动态指标排序每 10 秒才重排一次，避免卡片在鼠标下乱跳
  if (key && (force || Date.now() - orderAt > 10000)) { order = [...st.servers].sort((x, y) => y.on - x.on || key(y) - key(x)).map((s) => s.id); orderAt = Date.now(); }
  if (key) a.sort((x, y) => order.indexOf(x.id) - order.indexOf(y.id));

  const chips = f.map((x) => `<button data-g="${esc(x[0])}" aria-pressed="${x[0] === ui.g}">${esc(x[1])} ${st.servers.filter(x[2]).length}</button>`).join("");
  if ($("#grp")._h !== chips) { $("#grp").innerHTML = chips; $("#grp")._h = chips; }
  const now = JSON.stringify([ui.mode, a.map((s) => [s.id, s.on, warn(s), s.name, s.cc])]);
  if (force || now !== sig) {
    sig = now;
    document.body.classList.toggle("lite", st.servers.length > 60);
    const none = `<div class="glass empty">${st.servers.length ? "没有符合条件的服务器，换个关键词或分组试试。" : "暂时没有服务器数据。"}</div>`;
    if (!a.length) $("#list").innerHTML = none;
    else if (ui.mode === "table") $("#list").innerHTML = `<div class="glass tbl"><table class="fixed"><thead><tr>${COLS.map(([t, w]) => `<th${w ? ` style="width:${w}px"` : ""}>${t}</th>`).join("")}</tr></thead><tbody>${a.map((s) => `<tr class="go" data-o="${s.id}" data-id="${s.id}"><td class="nmc"><button data-o="${s.id}"><b>${esc(s.name)}</b></button> <span class="dim sm">${esc(s.os)}</span></td><td>${pill(s)}</td><td>${k("cpu", s)} <span class="dim sm">${k("core", s)}</span>${bar(s.cpu, "cpu")}</td><td>${k("memp", s)}${bar(mem(s), "mem")}</td><td>${k("dskp", s)}${bar(dsk(s), "dsk")}</td><td>${k("di", s)}</td><td>${k("uo", s)}</td><td>${k("tr", s)}</td><td>${k("ld", s)}</td><td>${k("up", s)}</td></tr>`).join("")}</tbody></table></div>`;
    else $("#list").innerHTML = `<div class="cards ${ui.mode === "compact" ? "compact" : ""}">${a.map(card).join("")}${ui.g === "all" && !q && st.servers.some((s) => s.on) ? '<section class="glass card tight" id="tight"></section>' : ""}</div>`;
  }
  if (enter && moving()) {
    const box = $("#list").firstElementChild;
    [...box.querySelectorAll(".card,tbody tr")].slice(0, 16).forEach((e, i) => { e.style.setProperty("--i", i); e.classList.add("enter"); });
  }
  // 结构未变时只更新数值，保留焦点与悬停状态
  for (const el of $$("#list [data-id]")) {
    const s = byId(el.dataset.id);
    if (!s) continue;
    el.querySelectorAll("[data-k]").forEach((e) => { const v = String(V[e.dataset.k](s)); if (e.textContent !== v) e.textContent = v; });
    el.querySelectorAll("[data-b]").forEach((e) => { const v = BV[e.dataset.b](s); e.style.width = `${Math.min(100, v)}%`; e.className = lvl(v); });
    const sp = el.querySelector("[data-sp]"), b = buf.get(s.id);
    if (sp && b && sp.clientWidth) chart(sp, [{ d: b.di, c: "var(--down)" }, { d: b.uo, c: "var(--up)" }], b.t, fs, { spark: 1, flow: 1 });
  }
  fill(); tight();
}

/* ---------- 详情 ---------- */
let cur = null, rg = "live", seq = 0;
const cache = new Map();
async function cached(path, ttl = 60000) {
  const c = cache.get(path);
  if (c && Date.now() - c.t < ttl) return c.p;
  const p = api(path);
  cache.set(path, { t: Date.now(), p });
  p.catch(() => cache.delete(path));
  return p;
}
const ranges = () => {
  const r = [["live", "实时"]];
  if (st.setting?.tsdb_enabled) { r.push(["1d", "24 小时"]); if (st.user) r.push(["7d", "7 天"], ["30d", "30 天"]); }
  return r;
};
const COL = ["var(--down)", "var(--up)", "var(--third)", "#d28e05", "#e24d8b", "#0aac23", "#9887ef", "#eb6263"];
function specs(s) {
  const sp = (a, b) => (b ? `<div><small>${a}</small><b>${esc(b)}</b></div>` : "");
  return sp("系统", s.os) + sp("CPU 核心", V.core(s)) + sp("已运行", s.on ? upText(s.up) : "离线") + sp("负载 1 / 5 / 15", s.l.map((v) => v.toFixed(2)).join(" / ")) + sp("进程", String(s.pr))
    + sp("内存", V.memt(s)) + sp("磁盘", V.dskt(s)) + sp("累计下行 / 上行", `${fb(s.ti, 0)} / ${fb(s.to, 0)}`) + sp("TCP / UDP", `${s.tcp} / ${s.udp}`)
    + sp("Swap", V.swpt(s)) + sp("架构", s.arch) + sp("启动时间", s.boot ? new Date(s.boot * 1000).toLocaleString("zh-CN", { hour12: false }) : "") + sp("Agent", s.ver)
    + (s.temp.length ? sp("最高温度", `${Math.max(...s.temp).toFixed(0)} °C`) : "") + (s.gpuN.length ? sp("GPU", s.gpuN.map((n, i) => `${n}${s.gpu[i] != null ? ` ${p1(s.gpu[i])}` : ""}`).join("、")) : "");
}
function detail(id, nav = true) {
  const s = byId(id);
  if (!s) return;
  cur = s.id;
  if (!ranges().some((r) => r[0] === rg)) rg = "live";
  const path = `/server/${s.id}`;
  if (nav && location.pathname !== path) history.pushState({ d: 1 }, "", path + location.hash);
  const sec = (i, h, keys) => `<section class="ch"><div class="row wrapf"><h2>${h}</h2><div class="grow"></div>${keys.map((x) => `<span class="key" style="--c:${x[1]}"><i></i>${x[0]}</span>`).join("")}</div><svg id="c${i}"></svg></section>`;
  $("#det").innerHTML = `<div class="row dh">${flag(s)}<div class="grow"><h2 class="big">${esc(s.name)}</h2><span class="dim">${esc(s.cpuN)}</span></div>${pill(s)}<button class="x" data-step="-1" aria-label="上一台"><svg class="i" viewBox="0 0 24 24"><path d="m14 6-6 6 6 6"/></svg></button><button class="x" data-step="1" aria-label="下一台"><svg class="i" viewBox="0 0 24 24"><path d="m10 6 6 6-6 6"/></svg></button><button class="x" data-close aria-label="关闭"><svg class="i" viewBox="0 0 24 24"><path d="m6 6 12 12M18 6 6 18"/></svg></button></div>${tags(s)}
<div class="spec" id="spec">${specs(s)}</div>
<div class="seg flat">${ranges().map((r) => `<button data-r="${r[0]}" aria-pressed="${r[0] === rg}">${r[1]}</button>`).join("")}</div><p class="err" id="derr" hidden></p>
${sec(0, "CPU 与内存", [["CPU", "var(--gold)"], ["内存", "var(--third)"]])}${sec(1, "网络", [["下行", "var(--down)"], ["上行", "var(--up)"]])}${sec(2, "负载", [["1 分钟负载", "var(--gold)"]])}${sec(3, "TCP 连接", [["连接数", "var(--down)"]])}
<section class="ch" id="lat" hidden><div class="row wrapf"><h2>网络延迟</h2><div class="grow"></div><span id="latk" class="row wrapf"></span></div><svg id="c4"></svg></section>
<section id="onl" hidden></section>`;
  if (!$("#sheet").open) $("#sheet").showModal();
  $("#sheet").scrollTop = 0;
  dcharts(); latency(); online();
}
async function dcharts() {
  const s = byId(cur);
  if (!s || !$("#sheet").open) return;
  const pc = (v) => `${v.toFixed(v && v < 10 ? 1 : 0)}%`, n1 = (v) => (v < 10 ? v.toFixed(2) : v.toFixed(0)), n0 = (v) => Math.round(v).toLocaleString();
  const put = (cm, nt, ld, tc, o) => {
    chart($("#c0"), [{ n: "CPU", d: cm[1], c: "var(--gold)" }, { n: "内存", d: cm[2], c: "var(--third)" }], cm[0], pc, { max: 100, ...o });
    chart($("#c1"), [{ n: "下行", d: nt[1], c: "var(--down)" }, { n: "上行", d: nt[2], c: "var(--up)" }], nt[0], fs, o);
    chart($("#c2"), [{ n: "负载", d: ld[1], c: "var(--gold)" }], ld[0], n1, o);
    chart($("#c3"), [{ n: "连接数", d: tc[1], c: "var(--down)" }], tc[0], n0, o);
  };
  if (rg === "live") {
    const b = buf.get(s.id) || { t: [], cpu: [], mem: [], di: [], uo: [], tcp: [], load: [] };
    $("#derr").hidden = true;
    put([b.t, b.cpu, b.mem], [b.t, b.di, b.uo], [b.t, b.load], [b.t, b.tcp], { wait: s.on ? "正在收集实时数据" : "服务器离线，没有实时数据" });
    return;
  }
  const my = ++seq, id = s.id, P = rg;
  put([[], [], []], [[], [], []], [[], []], [[], []], { wait: "正在读取…" });
  try {
    const [cpu, m, di, uo, ld, tc] = await Promise.all(["cpu", "memory", "net_in_speed", "net_out_speed", "load1", "tcp_conn"].map((x) => cached(`server/${id}/metrics?metric=${x}&period=${P}`)));
    if (my !== seq || cur !== id || rg !== P) return;
    // 两条曲线的采样时间可能不完全一致，按时间戳合并后缺口留空
    const join = (a, b, f = (v) => v) => {
      const A = new Map((a.data_points || []).map((p) => [p.ts, p.value])), B = new Map((b?.data_points || []).map((p) => [p.ts, p.value]));
      const t = [...new Set([...A.keys(), ...B.keys()])].sort((x, y) => x - y);
      return [t, t.map((x) => A.get(x) ?? null), t.map((x) => (B.has(x) ? f(B.get(x)) : null))];
    };
    $("#derr").hidden = true;
    put(join(cpu, m, (v) => pct(v, s.mt)), join(di, uo), join(ld), join(tc), {});
  } catch (e) {
    if (my !== seq) return;
    $("#derr").hidden = false; $("#derr").textContent = `读取历史数据失败：${e.message}`;
  }
}
const latOf = (m) => ({ t: m.created_at || [], d: (m.avg_delay || []).map((v, i) => (v == null || m.packet_loss?.[i] === 100 ? null : v)) });
async function latency() {
  const id = cur, P = rg === "live" || !st.user ? "1d" : rg;
  try {
    const all = (await cached(`server/${id}/service?period=${P}`)) || [];
    if (cur !== id || !$("#lat")) return;
    const a = [...all].sort((x, y) => num(y.display_index) - num(x.display_index)).slice(0, 8);
    $("#lat").hidden = !a.length;
    if (!a.length) return;
    $("#latk").innerHTML = a.map((m, i) => `<span class="key" style="--c:${COL[i]}"><i></i>${esc(m.monitor_name)}</span>`).join("");
    const L = a.map(latOf), t = [...new Set(L.flatMap((x) => x.t))].sort((x, y) => x - y);
    chart($("#c4"), a.map((m, i) => { const at = new Map(L[i].t.map((x, j) => [x, L[i].d[j]])); let last = null, lt = 0; return { n: m.monitor_name, c: COL[i], d: t.map((x) => { if (at.has(x)) { last = at.get(x); lt = x; return last; } return last != null && x - lt < 36e5 ? last : null; }) }; }), t, (v) => `${v.toFixed(0)} ms`);
  } catch { if ($("#lat")) $("#lat").hidden = true; }
}
async function online() {
  const id = cur;
  try {
    const o = await cached(`server/${id}/online-history?days=${st.user ? 30 : 1}`);
    if (cur !== id || !$("#onl") || !o) return;
    $("#onl").hidden = false;
    const cells = o.daily || [];
    $("#onl").innerHTML = `<div class="row"><h2>在线历史</h2><div class="grow"></div><span class="dim">${num(o.days)} 天在线率 <b class="ink">${num(o.online_rate).toFixed(2)}%</b></span></div>${cells.length > 1 ? `<div class="days mt">${cells.map((c, i) => {
      // 首日和今天不是完整的一天，按窗口内的实际时长折算
      const a = Date.parse(`${c.date}T00:00:00`), len = (Math.min(a + 864e5, Date.parse(o.window_end)) - Math.max(a, Date.parse(o.window_start))) / 1000;
      const r = Math.min(100, len > 0 ? (num(c.online_seconds) / len) * 100 : 100);
      return `<i class="${r < 95 ? "b" : r < 99.5 ? "w" : ""}" data-t="${esc(c.date)}\n在线率 ${r.toFixed(1)}%"></i>`;
    }).join("")}</div>` : ""}`;
  } catch { /* 旧版面板没有这个接口，保持隐藏即可 */ }
}
function closeSheet(nav = true) {
  if ($("#sheet").open) $("#sheet").close();
  cur = null;
  if (nav && location.pathname !== "/") history.pushState({}, "", `/${location.hash}`);
}
$("#sheet").addEventListener("close", () => { if (cur != null) closeSheet(); });

/* ---------- 服务监控 ---------- */
let svcAt = 0;
async function services() {
  if (Date.now() - svcAt > 30000) $("#svcT").textContent ||= "正在读取服务监控…";
  svcAt = Date.now();
  let data;
  try { data = await api("service"); } catch (e) {
    $("#svcT").textContent = e.status === 401 ? "登录后才能查看服务监控" : "暂时无法读取服务监控";
    $("#svcP").textContent = e.status === 401 ? "" : e.message;
    $("#svc").hidden = $("#quotaBox").hidden = true;
    return;
  }
  const a = Object.values(data?.services || {}).sort((x, y) => num(y.display_index) - num(x.display_index));
  const day = (i) => { const d = new Date(); d.setDate(d.getDate() - 29 + i); return `${d.getMonth() + 1} 月 ${d.getDate()} 日`; };
  const down = a.filter((s) => num(s.current_down) > 0 && num(s.current_up) === 0).length;
  $("#svcT").textContent = !a.length ? "还没有服务监控" : down ? `${down} 项服务当前不可用` : `${a.length} 项服务都在正常运行`;
  $("#svcP").textContent = a.length ? "每一格是一天，悬停查看当天可用率和延迟。" : "在后台新建服务监控后，结果会显示在这里。";
  $("#svc").hidden = !a.length;
  $("#svc").innerHTML = a.map((s) => {
    const all = num(s.total_up) + num(s.total_down), dl = (s.delay || []).filter((v) => v > 0);
    const cells = Array.from({ length: 30 }, (_, i) => {
      const u = num(s.up?.[i]), d = num(s.down?.[i]), r = u + d ? (u / (u + d)) * 100 : null;
      return `<i class="${r == null ? "n" : r < 95 ? "b" : r < 100 ? "w" : ""}" data-t="${day(i)}\n${r == null ? "没有数据" : `可用率 ${r.toFixed(2)}%\n延迟 ${num(s.delay?.[i]).toFixed(0)} ms`}"></i>`;
    }).join("");
    return `<div><div><b class="nm">${esc(s.service_name)}</b></div><div class="days">${cells}</div><div><b>${all ? `${((num(s.total_up) / all) * 100).toFixed(2)}%` : "—"}</b><br><span class="dim sm">可用率</span></div><div><b>${dl.length ? `${(dl.reduce((x, y) => x + y, 0) / dl.length).toFixed(0)} ms` : "—"}</b><br><span class="dim sm">平均延迟</span></div></div>`;
  }).join("");
  const q = Object.values(data?.cycle_transfer_stats || {}).flatMap((c) => Object.entries(c.transfer || {}).map(([id, used]) => {
    const at = (v) => (v && typeof v === "object" ? v[id] : v);
    return { rule: c.name, name: c.server_name?.[id] || byId(id)?.name || `#${id}`, used: num(used), max: num(at(c.max)), to: at(c.to) };
  })).filter((x) => x.max > 0).sort((x, y) => y.used / y.max - x.used / x.max);
  $("#quotaBox").hidden = !q.length;
  $("#quota").innerHTML = q.map((x) => `<div><p class="row wrapf"><b>${esc(x.name)}</b><span class="dim">${esc(x.rule)}</span><span class="grow"></span><span>${fb(x.used)} / ${fb(x.max)}</span></p>${bar(pct(x.used, x.max))}${x.to ? `<small class="dim">${stamp(x.to, true)}重置</small>` : ""}</div>`).join("");
}

/* ---------- 网络质量 ---------- */
let netN = 20, netSeq = 0;
async function network() {
  const my = ++netSeq, a = st.servers.filter((s) => s.on), show = a.slice(0, netN), rows = new Map();
  if (!a.length) { $("#netT").textContent = "没有在线的服务器"; $("#net").hidden = true; return; }
  $("#netT").textContent ||= "正在读取延迟数据…";
  let fail = null;
  const queue = [...show];
  // 每台服务器一个请求，限制并发为 4，避免一次打满面板
  await Promise.all(Array.from({ length: 4 }, async () => { for (let s; (s = queue.shift());) { try { rows.set(s.id, (await cached(`server/${s.id}/service?period=1d`)) || []); } catch (e) { fail = e; } } }));
  if (my !== netSeq) return;
  const mon = new Map();
  for (const r of rows.values()) for (const m of r) mon.set(m.monitor_id, m);
  const cols = [...mon.values()].sort((x, y) => num(y.display_index) - num(x.display_index));
  $("#net").hidden = !cols.length;
  if (!cols.length) { $("#netT").textContent = fail ? "暂时无法读取延迟数据" : "还没有延迟数据"; $("#netP").textContent = fail ? fail.message : "在后台新建 ICMP 或 TCP 服务监控后，这里会显示各服务器到目标的延迟。"; return; }
  let slow = null;
  const cell = (s, c) => {
    const m = rows.get(s.id)?.find((x) => x.monitor_id === c.monitor_id);
    if (!m) return '<td><span class="dim">—</span></td>';
    const v = latOf(m).d.filter((x) => x != null), last = v[v.length - 1], loss = (m.packet_loss || []).filter((x) => x != null), ls = loss.length ? loss.reduce((x, y) => x + y, 0) / loss.length : 0;
    if (last != null && (!slow || last > slow.v)) slow = { v: last, s, c };
    return `<td><div class="cell"><div><b class="ms">${last == null ? "超时" : last.toFixed(0)}</b>${last == null ? "" : ' <span class="sm dim">ms</span>'}${last > 150 ? '<br><span class="sm wtx">偏高</span>' : ""}${ls >= 1 ? `<br><span class="sm wtx">丢包 ${ls.toFixed(0)}%</span>` : ""}</div><svg data-l="${s.id},${c.monitor_id}"></svg></div></td>`;
  };
  $("#net").innerHTML = `<table><thead><tr><th>服务器</th>${cols.map((c) => `<th>${esc(c.monitor_name)}</th>`).join("")}</tr></thead><tbody>${show.map((s) => `<tr class="go" data-o="${s.id}"><td class="wrapn"><button data-o="${s.id}"><b>${esc(s.name)}</b></button></td>${cols.map((c) => cell(s, c)).join("")}</tr>`).join("")}</tbody></table>${a.length > netN ? `<button class="btn more" id="more">再显示 ${Math.min(20, a.length - netN)} 台</button>` : ""}`;
  $("#netT").textContent = slow && slow.v > 150 ? `${slow.s.name} 到 ${slow.c.monitor_name} 延迟最高` : "所有线路延迟都在 150 ms 以内";
  $("#netP").textContent = "数字为最近一次延迟，曲线为近 24 小时走势。超过 150 ms 标为偏高。";
  for (const e of $$("[data-l]")) {
    const [i, m] = e.dataset.l.split(",").map(Number), x = latOf(rows.get(i).find((y) => y.monitor_id === m)), last = x.d.filter((v) => v != null).pop();
    chart(e, [{ d: x.d, c: last > 150 ? "var(--warn)" : "var(--ok)" }], x.t, String, { spark: 1 });
  }
}

/* ---------- 路由与渲染 ---------- */
const VIEWS = ["overview", "services", "network"];
let view = "overview";
function draw(first) {
  if (first) { $("#boot").hidden = true; route(); }
  $("#gate").hidden = !st.denied;
  if (st.denied) { VIEWS.forEach((v) => { $(`#${v}`).hidden = true; }); return; }
  if (view === "overview") { top(); list(first); }
  if (cur != null) {
    const s = byId(cur);
    if (!s) closeSheet();
    else { const h = specs(s); if ($("#spec") && $("#spec")._h !== h) { $("#spec").innerHTML = h; $("#spec")._h = h; } if (rg === "live") dcharts(); }
  }
}
function route() {
  const h = location.hash.slice(1);
  view = VIEWS.includes(h) ? h : "overview";
  VIEWS.forEach((v) => { $(`#${v}`).hidden = v !== view || st.denied || !st.got; });
  $$("nav a").forEach((a) => (a.hash === `#${view}` ? a.setAttribute("aria-current", "page") : a.removeAttribute("aria-current")));
  if (!st.got || st.denied) return;
  if (view === "services") services();
  if (view === "network") network();
  if (view === "overview") { top(); list(true); }
  const m = location.pathname.match(/^\/server\/(\d+)$/);
  if (m) { if (byId(m[1])) { if (cur !== +m[1]) detail(m[1], false); } else history.replaceState({}, "", `/${location.hash}`); } else if (cur != null) closeSheet(false);
}
addEventListener("popstate", route);
addEventListener("hashchange", () => { route(); scrollTo(0, 0); });
setInterval(() => { if (document.hidden || st.denied) return; if (view === "services") services(); if (view === "network") { cache.clear(); network(); } }, 60000);

document.addEventListener("click", (e) => {
  const t = e.target, c = (a) => t.closest(`[${a}]`);
  let x;
  if ((x = c("data-close"))) { const d = x.closest("dialog"); d.id === "sheet" ? closeSheet() : d.close(); }
  else if ((x = c("data-g"))) { ui.g = x.dataset.g; list(true); }
  else if ((x = c("data-r"))) { rg = x.dataset.r; $$("[data-r]").forEach((b) => b.setAttribute("aria-pressed", b === x)); dcharts(); latency(); }
  else if ((x = c("data-step"))) { const a = st.servers, i = a.findIndex((s) => s.id === cur); detail(a[(i + +x.dataset.step + a.length) % a.length].id); }
  else if ((x = c("data-s"))) detail(x.dataset.s);
  else if ((x = c("data-f"))) { ui.g = x.dataset.f; list(true); $("#list").scrollIntoView({ block: "start" }); }
  else if (t.id === "more") { netN += 20; network(); }
  else if ((x = c("data-o"))) { if (!getSelection().toString()) detail(x.dataset.o); }
  else if (t.matches("dialog")) t.id === "sheet" ? closeSheet() : t.close();
});
document.addEventListener("keydown", (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") { e.preventDefault(); palette(); }
  else if (e.target.matches?.(".card[role=button]") && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); detail(e.target.dataset.o); }
});
$("#q").oninput = (e) => { ui.q = e.target.value; list(true, false); };
$("#sort").onchange = (e) => { ui.sort = e.target.value; list(true); };
$("#mode").onclick = (e) => { const v = e.target.dataset.v; if (v) { ui.mode = v; modes(); list(true); save(); } };
const modes = () => $$("#mode button").forEach((b) => b.setAttribute("aria-pressed", b.dataset.v === ui.mode));
$("#pause").onclick = (e) => { st.run = !st.run; e.target.textContent = st.run ? "暂停" : "继续"; if (st.run) draw(); };

/* ---------- 快速跳转 ---------- */
let sel = 0, pi = [];
function palette() {
  if ($("#palette").open) return;
  if (cur != null) closeSheet();
  $$("dialog[open]").forEach((d) => d.close());
  $("#pq").value = ""; sel = 0; plist(); $("#palette").showModal(); $("#pq").focus();
}
function plist() {
  const q = $("#pq").value.trim().toLowerCase(), go = (h) => () => { location.hash = h; };
  const a = [...st.servers.map((s) => [s.name, s.on ? s.os : "离线", () => detail(s.id)]), ["总览", "页面", go("overview")], ["服务监控", "页面", go("services")], ["网络质量", "页面", go("network")], ["管理后台", "页面", () => location.assign("/dashboard/")], ["调整外观", "操作", () => $("#look").showModal()]];
  pi = a.filter((x) => `${x[0]} ${x[1]}`.toLowerCase().includes(q)).slice(0, 50);
  $("#pl").innerHTML = pi.map((x, i) => `<li><button data-i="${i}" class="${i === sel ? "on" : ""}"><span>${esc(x[0])}</span><span class="dim">${esc(x[1])}</span></button></li>`).join("") || '<li class="dim none">没有匹配项</li>';
  $("#pl .on")?.scrollIntoView({ block: "nearest" });
}
const pgo = (i) => { $("#palette").close(); pi[i]?.[2](); };
$("#pq").oninput = () => { sel = 0; plist(); };
$("#pq").onkeydown = (e) => {
  if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); sel = (sel + (e.key === "ArrowDown" ? 1 : -1) + pi.length) % (pi.length || 1); plist(); }
  else if (e.key === "Enter" && !e.isComposing) { e.preventDefault(); pgo(sel); }
};
$("#pl").onclick = (e) => { const b = e.target.closest("[data-i]"); if (b) { e.stopPropagation(); pgo(+b.dataset.i); } };
$("#openP").onclick = palette;
$("#openL").onclick = () => $("#look").showModal();

/* ---------- 外观（与后台共用 localStorage.huntian） ---------- */
// own：访客主动选过内置背景，此后不再使用站点统一的背景图
// motion：null 表示跟随系统的“减少动态效果”设置
const DEF = { bg: "silk", blur: 26, alpha: 50, rad: 18, own: false, motion: null };
let L = { ...DEF }, photo = "";
function load() {
  L = { ...DEF }; photo = "";
  try {
    const o = JSON.parse(localStorage.huntian || "{}");
    for (const key in DEF) if (typeof o[key] === typeof DEF[key]) L[key] = o[key];
    if (typeof o.motion === "boolean") L.motion = o.motion;
    if (!BG[L.bg]) L.bg = "silk";
    if (["card", "compact", "table"].includes(o.mode)) ui.mode = o.mode;
    photo = localStorage.huntianPhoto || "";
  } catch { /* 本地存储不可用时使用默认外观 */ }
}
load();
const save = () => { try { localStorage.huntian = JSON.stringify({ ...L, mode: ui.mode }); } catch { /* 同上 */ } };
const setPhoto = (u) => { const p = $("#photo"); p.hidden = !u; p.style.backgroundImage = u ? `linear-gradient(rgba(5,14,20,.4),rgba(5,14,20,.4)),url("${String(u).replace(/["\\\n]/g, encodeURIComponent)}")` : ""; };
const bgImg = () => photo || (L.own ? "" : siteBg());
const siteBg = () => (innerWidth < 760 && window.CustomMobileBackgroundImage) || window.CustomBackgroundImage || "";
const calm = matchMedia("(prefers-reduced-motion: reduce)");
let painted = "";
function look() {
  const r = document.documentElement.style, on = L.motion ?? !calm.matches;
  document.documentElement.dataset.motion = on ? "on" : "off"; $("#motion").checked = on;
  r.setProperty("--blur", `${L.blur}px`); r.setProperty("--glass-a", L.alpha / 100); r.setProperty("--r", `${L.rad}px`);
  $("#blur").value = L.blur; $("#alpha").value = L.alpha; $("#rad").value = L.rad;
  $("#sw").innerHTML = Object.entries(BG).map(([key, v]) => `<button data-bg="${key}" aria-pressed="${key === L.bg && !bgImg()}"><i style="background:linear-gradient(135deg,rgb(${v[2]}),rgb(${v[3]}) 60%,rgb(${v[4]}))"></i>${v[0]}</button>`).join("");
  if (painted !== L.bg) {
    paintSilk($("#bg"), L.bg);
    if (painted && moving()) $("#bg").animate([{ opacity: 0.2 }, { opacity: 1 }], { duration: 600, easing: "ease-out" });
    painted = L.bg;
  }
  setPhoto(bgImg());
}
$("#sw").onclick = (e) => { const b = e.target.closest("[data-bg]"); if (!b) return; L.bg = b.dataset.bg; L.own = true; photo = ""; try { localStorage.removeItem("huntianPhoto"); } catch { /* 忽略 */ } look(); save(); };
for (const [id, key] of [["blur", "blur"], ["alpha", "alpha"], ["rad", "rad"]]) $(`#${id}`).oninput = (e) => { L[key] = +e.target.value; look(); save(); };
$("#motion").onchange = (e) => { L.motion = e.target.checked; look(); save(); };
// 后台或其他标签页修改外观后立即同步
addEventListener("storage", (e) => { if (!e.key || e.key.startsWith("huntian")) { load(); look(); } });
calm.addEventListener("change", look);
$("#img").onchange = async (e) => {
  const f = e.target.files[0];
  if (!f) return;
  try {
    // 压缩到 1920px 以内再存本地，避免超出 localStorage 配额
    const b = await createImageBitmap(f), z = Math.min(1, 1920 / Math.max(b.width, b.height)), c = document.createElement("canvas");
    c.width = b.width * z; c.height = b.height * z; c.getContext("2d").drawImage(b, 0, 0, c.width, c.height);
    photo = c.toDataURL("image/jpeg", 0.82); look();
    try { localStorage.huntianPhoto = photo; $("#imgm").textContent = "只保存在这台设备的浏览器里。"; } catch { $("#imgm").textContent = "图片太大，刷新后会恢复原背景。"; }
  } catch { $("#imgm").textContent = "无法读取这张图片，请换一张。"; }
  e.target.value = "";
};
$("#reset").onclick = () => { L = { ...DEF }; photo = ""; try { localStorage.removeItem("huntianPhoto"); } catch { /* 忽略 */ } look(); save(); };
let rz, rw = innerWidth;
addEventListener("resize", () => { clearTimeout(rz); rz = setTimeout(() => { if (innerWidth !== rw) { rw = innerWidth; paintSilk($("#bg"), L.bg); setPhoto(bgImg()); } }, 150); });

/* ---------- 站点设置与自定义代码 ---------- */
/** 按文档顺序执行后台「自定义代码」，与官方前台行为一致；这段代码由面板管理员填写 */
async function inject(html) {
  const box = document.createElement("div");
  box.innerHTML = html;
  for (const n of [...box.childNodes]) {
    if (n.nodeName === "SCRIPT") {
      const s = document.createElement("script");
      for (const a of n.attributes) s.setAttribute(a.name, a.value);
      s.textContent = n.textContent; s.async = false;
      if (s.src) await new Promise((r) => { s.onload = s.onerror = r; setTimeout(r, 15000); document.head.append(s); });
      else document.body.append(s);
    } else (/^(STYLE|LINK|META)$/.test(n.nodeName) ? document.head : document.body).append(n);
  }
}
function site() {
  const c = st.setting?.config || {}, name = c.site_name || "哪吒监控";
  document.title = name; $("#site").textContent = name;
  $("#desc").textContent = typeof window.CustomDesc === "string" ? window.CustomDesc : "";
  if (window.CustomLogo) { const i = new Image(28, 28); i.alt = ""; i.src = String(window.CustomLogo); i.onload = () => $("#logo").replaceChildren(i); }
  try {
    const l = typeof window.CustomLinks === "string" ? JSON.parse(window.CustomLinks) : window.CustomLinks;
    if (Array.isArray(l)) $("#links").innerHTML = l.filter((x) => /^(https?:|\/)/i.test(x?.link || "")).map((x) => `<a href="${esc(x.link)}" target="_blank" rel="noopener">${esc(x.name)}</a>`).join("");
  } catch { console.warn("CustomLinks 不是有效的 JSON"); }
  $("#ver").textContent = st.setting?.version ? `哪吒 ${st.setting.version}` : "";
}
async function boot() {
  const [s, g, u] = await Promise.allSettled([api("setting"), api("server-group"), api("profile")]);
  if (s.status === "fulfilled") {
    const fresh = !st.setting;
    st.setting = s.value;
    if (fresh && s.value?.config?.custom_code) { try { await inject(s.value.config.custom_code); } catch (e) { console.error("自定义代码执行失败", e); } }
    site(); setPhoto(bgImg());
  }
  if (g.status === "fulfilled") st.groups = g.value || [];
  st.denied = !st.servers.length && g.status === "rejected" && g.reason.status === 401;
  st.user = u.status === "fulfilled" ? u.value : null;
  $("#adm").textContent = st.user ? "后台" : "登录";
  if (st.user) {
    const csrf = document.cookie.split("; ").find((x) => x.startsWith("nz-csrf="));
    api("refresh-token", { method: "POST", headers: { "X-CSRF-Token": csrf ? decodeURIComponent(csrf.slice(8)) : "" } }).catch(() => {});
  }
  if (st.got) draw(true);
  // 直接打开详情链接时，弹层可能早于设置和登录状态渲染，补画一次才会出现历史时间范围
  if (cur != null) detail(cur, false);
}
const tick = () => { $("#clock").textContent = new Date().toLocaleTimeString("zh-CN", { hour12: false }); };
setInterval(tick, 1000); tick();
modes(); look(); route(); boot(); connect();
