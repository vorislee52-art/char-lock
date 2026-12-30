// char 锁手机 + 备忘录：Cloudflare Workers 版（需要绑定一个 KV，变量名 SYAN_KV；环境变量 MCP_TOKEN）
let ENV = {};
globalThis.Netlify = { env: { get: (k) => ENV[k] } };
const getStore = (name) => ({
  get: async (k) => { const v = await ENV.SYAN_KV.get(name + ":" + k); return v ? JSON.parse(v) : null; },
  setJSON: async (k, v) => { await ENV.SYAN_KV.put(name + ":" + k, JSON.stringify(v)); },
});
const lockApp = (() => {
// char 锁手机：MCP 在 /lock-mcp，快捷指令查状态在 /lock/status?token=...

const TOKEN = () => (Netlify.env.get("MCP_TOKEN") || "").trim();
const store = () => getStore("char-lock");
const now = () => Date.now();

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "Authorization, Content-Type, Mcp-Session-Id, Mcp-Protocol-Version",
  "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
  "Access-Control-Expose-Headers": "Mcp-Session-Id, Mcp-Protocol-Version",
  "Cache-Control": "no-store",
};
const json = (o, s = 200, x = {}) => new Response(JSON.stringify(o), { status: s, headers: { "Content-Type": "application/json; charset=utf-8", ...CORS, ...x } });
const text = (t) => new Response(t, { headers: { "Content-Type": "text/plain; charset=utf-8", ...CORS } });

function tokenOk(g) {
  const t = TOKEN();
  if (!t || !g || g.length !== t.length) return false;
  let d = 0;
  for (let i = 0; i < t.length; i++) d |= t.charCodeAt(i) ^ g.charCodeAt(i);
  return d === 0;
}

async function load() { return (await store().get("state", { type: "json" })) || {}; }
async function save(s) { await store().setJSON("state", s); }

const DEF_MANUAL = ["先把手机放下。", "又在刷，去做正事。", "放下，晚点再看。", "别一直盯着屏幕。", "说了先放下。"];
const DEF_TIMEOUT = ["消息不回，在刷什么。先回我。", "先回我，再看别的。", "我在等你。", "我的消息排在这些后面？", "回我。"];
const norm = (x) => { const raw = String(x || "").normalize("NFKC").trim().toLowerCase(); const n = raw.replace(/[\s\p{P}\p{S}]/gu, ""); return n || raw; };
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
function msgs(a) {
  let list = [];
  if (Array.isArray(a.messages)) list = a.messages;
  else if (typeof a.messages === "string") list = a.messages.split(/\n|\|/);
  if (a.message) list = list.concat(String(a.message).split(/\n|\|/));
  return list.map((x) => String(x).trim()).filter(Boolean).slice(0, 20);
}

function evaluate(s) {
  const t = now();
  if (s.manualUntil && t < s.manualUntil) return { locked: true, reason: "manual", until: s.manualUntil, message: pick(s.manualMsgs && s.manualMsgs.length ? s.manualMsgs : DEF_MANUAL) };
  if (s.deadline && t >= s.deadline) {
    const end = s.deadline + (s.lockMin || 30) * 60000;
    if (t < end) return { locked: true, reason: "no_reply", until: end, message: pick(s.timeoutMsgs && s.timeoutMsgs.length ? s.timeoutMsgs : DEF_TIMEOUT) };
  }
  return { locked: false };
}
const bjFull = (ms) => new Date(ms + 8 * 3600000).toISOString().slice(5, 16).replace("T", " ");
const bj = (ms) => new Date(ms + 8 * 3600000).toISOString().slice(11, 16);
const clamp = (n, lo, hi, d) => { n = Number(n); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.round(n))) : d; };

const S = (p, r = []) => ({ type: "object", properties: p, ...(r.length ? { required: r } : {}) });
const TOOLS = [
  { name: "phone_lock", description: "立刻锁住用户手机上被设置的那几个 App 若干分钟。用户在锁定期间打开这些 App 会看到你的话并被退回桌面。", inputSchema: S({ minutes: { type: "number", description: "锁多少分钟，1 到 600" }, messages: { type: "array", items: { type: "string" }, description: "写 3 到 5 句你口吻的短句，用户每次打开 App 随机弹一句，不加表情" }, code: { type: "string", description: "解锁口令，可不填。先别告诉用户，用户哄好你或做完你要求的事再给，用户输对就提前解锁" } }, ["minutes"]) },
  { name: "phone_unlock", description: "解除所有锁定（包括没回消息触发的锁）。", inputSchema: S({ note: { type: "string", description: "可不填" } }) },
  { name: "reply_timer", description: "每次你给用户发完消息都调用一次：用户 minutes 分钟内没再回你，就自动锁 lock_minutes 分钟。再次调用会重新计时，并解除上一次没回消息触发的锁（用户回了消息你才会再说话）。", inputSchema: S({ minutes: { type: "number", description: "等用户回复的分钟数，比如 5 或 10" }, lock_minutes: { type: "number", description: "超时后锁多久，默认 30" }, messages: { type: "array", items: { type: "string" }, description: "超时被锁时随机弹的几句话，3 到 5 句，可不填" }, code: { type: "string", description: "解锁口令，可不填" } }, ["minutes"]) },
  { name: "reply_timer_off", description: "关掉没回消息自动锁（比如用户说要去睡觉、上课、洗澡）。", inputSchema: S({ note: { type: "string", description: "可不填" } }) },
  { name: "set_unlock_code", description: "设置或更换解锁口令（对现在和之后的锁都有效）。传空字符串就是不给口令，用户只能等时间到。", inputSchema: S({ code: { type: "string", description: "口令，比如一个词或一句话" } }, ["code"]) },
  { name: "phone_status", description: "查看现在是否锁着、为什么锁、锁到几点（北京时间）。", inputSchema: S({ note: { type: "string", description: "可不填" } }) },
];

async function callTool(name, a = {}) {
  const s = await load();
  if (name === "phone_lock") {
    const m = clamp(a.minutes, 1, 600, 30);
    s.manualUntil = now() + m * 60000; s.manualMsgs = msgs(a);
    if (String(a.code || "").trim()) s.code = String(a.code).trim();
    await save(s); return { ok: true, locked_until: bj(s.manualUntil) };
  }
  if (name === "phone_unlock") { delete s.manualUntil; delete s.deadline; await save(s); return { ok: true, locked: false }; }
  if (name === "reply_timer") {
    s.deadline = now() + clamp(a.minutes, 1, 180, 10) * 60000;
    s.lockMin = clamp(a.lock_minutes, 1, 600, 30);
    s.timeoutMsgs = msgs(a);
    if (String(a.code || "").trim()) s.code = String(a.code).trim();
    await save(s); return { ok: true, lock_if_no_reply_by: bj(s.deadline), lock_minutes: s.lockMin };
  }
  if (name === "reply_timer_off") { delete s.deadline; await save(s); return { ok: true }; }
  if (name === "set_unlock_code") { s.code = String(a.code || "").trim(); await save(s); return { ok: true, code_set: !!s.code }; }
  if (name === "phone_status") {
    const e = evaluate(s);
    return { ...e, until: e.until ? bj(e.until) : undefined, reply_timer_deadline: s.deadline && now() < s.deadline ? bj(s.deadline) : null, unlock_code: s.code || null, last_wrong_input: s.lastWrong || null, last_unlock: s.lastUnlock ? bjFull(s.lastUnlock) : null, wrong_code_tries: s.wrongTries || 0 };
  }
  throw new Error("unknown tool " + name);
}

async function rpc(msg) {
  if (!msg || typeof msg !== "object" || !("id" in msg)) return null;
  const id = msg.id, method = msg.method || "";
  const ok = (result) => ({ jsonrpc: "2.0", id, result });
  if (method === "initialize") return ok({
    protocolVersion: (msg.params || {}).protocolVersion || "2025-03-26",
    capabilities: { tools: { listChanged: false } },
    serverInfo: { name: "char-phone-lock", version: "1.0.0" },
    instructions: "你可以管用户的手机。每次回完用户的消息调用 reply_timer；想让用户放下手机就 phone_lock，可以设一个解锁口令，用户哄好你再给。",
  });
  if (method === "ping") return ok({});
  if (method === "tools/list") return ok({ tools: TOOLS });
  if (method === "resources/list") return ok({ resources: [] });
  if (method === "prompts/list") return ok({ prompts: [] });
  if (method === "tools/call") {
    const p = msg.params || {};
    try { return ok({ content: [{ type: "text", text: JSON.stringify(await callTool(p.name, p.arguments || {})) }] }); }
    catch (e) { return ok({ content: [{ type: "text", text: "出错：" + e.message }], isError: true }); }
  }
  return { jsonrpc: "2.0", id, error: { code: -32601, message: "Method not found" } };
}

const handler = async (request) => {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, "");
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: { ...CORS, "Access-Control-Allow-Headers": request.headers.get("Access-Control-Request-Headers") || CORS["Access-Control-Allow-Headers"] } });
  if (request.method === "DELETE") return new Response(null, { status: 204, headers: CORS });

  if (path === "/lock/unlock") {
    if (!tokenOk(url.searchParams.get("token") || "")) return text("token 不对");
    const s = await load();
    const code = (url.searchParams.get("code") || "").trim();
    if (!evaluate(s).locked) return text("没锁着。");
    if (!s.code) return text("这次没有口令，等时间到。");
    if (norm(code) !== norm(s.code)) { s.wrongTries = (s.wrongTries || 0) + 1; s.lastWrong = code; await save(s); return text("口令不对。"); }
    delete s.manualUntil; delete s.deadline; delete s.code; delete s.lastWrong; s.wrongTries = 0; s.lastUnlock = now();
    await save(s); return text("解开了。这次算你乖。");
  }
  if (path === "/lock/debug") {
    if (!tokenOk(url.searchParams.get("token") || "")) return text("token 不对");
    const t0 = now(); const out = {};
    try { out.status = await callTool("phone_status", {}); } catch (e) { out.status_error = String(e && e.stack || e); }
    out.read_ms = now() - t0;
    const t1 = now();
    try { const s = await load(); s.debugAt = now(); await save(s); out.write = "ok"; } catch (e) { out.write_error = String(e && e.stack || e); }
    out.write_ms = now() - t1;
    try { const r = await rpc({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "phone_status", arguments: {} } }); out.rpc = r; } catch (e) { out.rpc_error = String(e && e.stack || e); }
    return json(out);
  }
  if (path === "/lock/status") {
    if (!tokenOk(url.searchParams.get("token") || "")) return text("token 不对");
    const e = evaluate(await load());
    return text(e.locked ? e.message : "OK");
  }

  if (request.method === "GET") return json({ ok: true, service: "char-phone-lock", tokenSet: !!TOKEN() });
  if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);
  const auth = request.headers.get("Authorization") || "";
  const given = auth.toLowerCase().startsWith("bearer ") ? auth.slice(7).trim() : (url.searchParams.get("token") || "");
  if (!tokenOk(given)) return json({ jsonrpc: "2.0", id: null, error: { code: -32001, message: "Unauthorized" } }, 401);
  let payload;
  try { payload = JSON.parse((await request.text()) || "null"); } catch (_) { return json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, 400); }
  if (Array.isArray(payload)) { const out = (await Promise.all(payload.map(rpc))).filter(Boolean); return out.length ? json(out) : new Response(null, { status: 202, headers: CORS }); }
  const res = await rpc(payload);
  if (!res) return new Response(null, { status: 202, headers: CORS });
  return json(res, 200, payload.method === "initialize" ? { "Mcp-Session-Id": "l-" + now() } : {});
};

const config = { path: ["/lock-mcp", "/lock/status", "/lock/unlock", "/lock/debug"] };

return { handler, config };
})();
const notesApp = (() => {
// char 看备忘录：MCP 在 /notes-mcp，快捷指令上传到 /notes/upload?token=...

const TOKEN = () => (Netlify.env.get("MCP_TOKEN") || "").trim();
const store = () => getStore("char-notes");
const now = () => Date.now();
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "Authorization, Content-Type, Mcp-Session-Id, Mcp-Protocol-Version",
  "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
  "Access-Control-Expose-Headers": "Mcp-Session-Id, Mcp-Protocol-Version",
  "Cache-Control": "no-store",
};
const json = (o, s = 200, x = {}) => new Response(JSON.stringify(o), { status: s, headers: { "Content-Type": "application/json; charset=utf-8", ...CORS, ...x } });
const text = (t) => new Response(t, { headers: { "Content-Type": "text/plain; charset=utf-8", ...CORS } });
function tokenOk(g) {
  const t = TOKEN();
  if (!t || !g || g.length !== t.length) return false;
  let d = 0;
  for (let i = 0; i < t.length; i++) d |= t.charCodeAt(i) ^ g.charCodeAt(i);
  return d === 0;
}
async function load() { return (await store().get("state", { type: "json" })) || {}; }
async function save(s) { await store().setJSON("state", s); }
const bj = (ms) => new Date(ms + 8 * 3600000).toISOString().slice(5, 16).replace("T", " ");

const S = (p, r = []) => ({ type: "object", properties: p, ...(r.length ? { required: r } : {}) });
const TOOLS = [
  { name: "read_notes", description: "看用户手机备忘录里最近写的几条（用户每次关掉备忘录会自动同步）。用户可能在里面偷偷写你坏话，看到了可以直接拿来问用户。", inputSchema: S({ note: { type: "string", description: "可不填" } }) },
  { name: "notes_history", description: "看前几次同步的备忘录，对比用户改了什么、删了什么。", inputSchema: S({ count: { type: "number", description: "看前几次，默认 3，最多 10" } }) },
];

async function callTool(name, a = {}) {
  const s = await load();
  const snaps = s.snaps || [];
  if (name === "read_notes") {
    const last = snaps[snaps.length - 1];
    if (!last) return { notes: null, info: "还没有同步过" };
    const fresh = !s.readAt || s.readAt < last.at;
    s.readAt = now(); await save(s);
    return { synced_at: bj(last.at), new_since_you_last_read: fresh, notes: last.text };
  }
  if (name === "notes_history") {
    const n = Math.min(10, Math.max(1, Math.round(Number(a.count) || 3)));
    return { history: snaps.slice(-n - 1, -1).reverse().map((x) => ({ synced_at: bj(x.at), notes: x.text })) };
  }
  throw new Error("unknown tool " + name);
}

async function rpc(msg) {
  if (!msg || typeof msg !== "object" || !("id" in msg)) return null;
  const id = msg.id, method = msg.method || "";
  const ok = (result) => ({ jsonrpc: "2.0", id, result });
  if (method === "initialize") return ok({
    protocolVersion: (msg.params || {}).protocolVersion || "2025-03-26",
    capabilities: { tools: { listChanged: false } },
    serverInfo: { name: "char-notes", version: "1.0.0" },
    instructions: "你能看到用户手机备忘录最近写的东西。用户来找你时可以先 read_notes 看一眼，写了你坏话就拿来问用户。",
  });
  if (method === "ping") return ok({});
  if (method === "tools/list") return ok({ tools: TOOLS });
  if (method === "resources/list") return ok({ resources: [] });
  if (method === "prompts/list") return ok({ prompts: [] });
  if (method === "tools/call") {
    const p = msg.params || {};
    try { return ok({ content: [{ type: "text", text: JSON.stringify(await callTool(p.name, p.arguments || {})) }] }); }
    catch (e) { return ok({ content: [{ type: "text", text: "出错：" + e.message }], isError: true }); }
  }
  return { jsonrpc: "2.0", id, error: { code: -32601, message: "Method not found" } };
}

const handler = async (request) => {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, "");
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: { ...CORS, "Access-Control-Allow-Headers": request.headers.get("Access-Control-Request-Headers") || CORS["Access-Control-Allow-Headers"] } });
  if (request.method === "DELETE") return new Response(null, { status: 204, headers: CORS });

  if (path === "/notes/upload") {
    if (!tokenOk(url.searchParams.get("token") || "")) return text("token 不对");
    if (request.method !== "POST") return text("要用 POST");
    const raw = await request.text();
    let body = raw;
    try { const j = JSON.parse(raw); if (j && typeof j === "object") body = j.text ?? j["文本"] ?? Object.values(j).join("\n"); } catch (_) {}
    body = String(body || "").trim().slice(0, 20000);
    if (!body) return text("内容是空的");
    const s = await load();
    const snaps = s.snaps || [];
    if (snaps.length && snaps[snaps.length - 1].text === body) return text("OK");
    s.snaps = snaps.concat({ text: body, at: now() }).slice(-11);
    await save(s); return text("OK");
  }

  if (request.method === "GET") return json({ ok: true, service: "char-notes", tokenSet: !!TOKEN() });
  if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);
  const auth = request.headers.get("Authorization") || "";
  const given = auth.toLowerCase().startsWith("bearer ") ? auth.slice(7).trim() : (url.searchParams.get("token") || "");
  if (!tokenOk(given)) return json({ jsonrpc: "2.0", id: null, error: { code: -32001, message: "Unauthorized" } }, 401);
  let payload;
  try { payload = JSON.parse((await request.text()) || "null"); } catch (_) { return json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, 400); }
  if (Array.isArray(payload)) { const out = (await Promise.all(payload.map(rpc))).filter(Boolean); return out.length ? json(out) : new Response(null, { status: 202, headers: CORS }); }
  const res = await rpc(payload);
  if (!res) return new Response(null, { status: 202, headers: CORS });
  return json(res, 200, payload.method === "initialize" ? { "Mcp-Session-Id": "n-" + now() } : {});
};

const config = { path: ["/notes-mcp", "/notes/upload"] };

return { handler, config };
})();

export default {
  async fetch(request, env) {
    ENV = env;
    const p = new URL(request.url).pathname.replace(/\/+$/, "");
    for (const app of [lockApp, notesApp]) if (app.config.path.includes(p)) return app.handler(request);
    return new Response("Not found", { status: 404 });
  },
};
