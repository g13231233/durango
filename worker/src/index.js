// 夜火广场后端：Cloudflare Worker + D1
// 认证沿用骨架：PBKDF2-SHA256 加盐哈希、token 只存 SHA-256、30 天过期。
const ALLOWED_ORIGINS = new Set([
  "https://yehuo-square.pages.dev",
  "https://daoyidle.com",
  "https://chat.daoyidle.com",
  "https://www.daoyidle.com",
  "http://localhost:8788",
  "http://127.0.0.1:8788",
]);
const SESSION_DAYS = 30;
const PBKDF2_ITERATIONS = 100000;

// 等级阶梯：累计经验门槛 + 称号（前端同表）
export const LEVELS = [
  { lv: 1, xp: 0, title: "新来的" },
  { lv: 2, xp: 20, title: "冒泡选手" },
  { lv: 3, xp: 50, title: "话痨预备役" },
  { lv: 4, xp: 100, title: "夜猫子" },
  { lv: 5, xp: 180, title: "气氛组" },
  { lv: 6, xp: 300, title: "老熟人" },
  { lv: 7, xp: 500, title: "话题制造机" },
  { lv: 8, xp: 800, title: "广场红人" },
  { lv: 9, xp: 1200, title: "夜火达人" },
  { lv: 10, xp: 1800, title: "传奇夜行者" },
];
// 经验规则：发帖+10（每日上限50）评论+5（每日上限50）聊天+2（30秒冷却，每日上限40）
const XP_RULES = {
  post: { gain: 10, dailyCap: 50 },
  comment: { gain: 5, dailyCap: 50 },
  chat: { gain: 2, dailyCap: 40, cooldownMs: 30000 },
};
// 金币规则（与经验并行）：发帖+20/日上限100，评论+5/50，聊天+2/40（同冷却），被赞+1/50，签到+30起连签递增封顶+80
const COIN_RULES = {
  post: { gain: 20, dailyCap: 100 },
  comment: { gain: 5, dailyCap: 50 },
  chat: { gain: 2, dailyCap: 40 },
  like_received: { gain: 1, dailyCap: 50 },
};
const WELCOME_COINS = 100;
// 装饰商城目录（Steam 点数商店式：头像框/名字特效/资料背景，CSS 动画实现）
export const SHOP_ITEMS = [
  { id:"frame-minimal", cat:"frame", name:"极简银环", price:200, desc:"干净利落的银色细环" },
  { id:"frame-gold", cat:"frame", name:"鎏金流光", price:800, desc:"金色流光绕框旋转" },
  { id:"frame-neon", cat:"frame", name:"霓虹脉冲", price:1000, desc:"霓虹光晕呼吸闪烁" },
  { id:"frame-flame", cat:"frame", name:"夜火烈焰", price:1500, desc:"火焰光晕跳动燃烧" },
  { id:"frame-electric", cat:"frame", name:"电光疾走", price:2000, desc:"电弧沿框疾走" },
  { id:"frame-star", cat:"frame", name:"星空璀璨", price:3000, desc:"星点在框上明灭" },
  { id:"name-coral", cat:"name", name:"珊瑚橙名", price:200, desc:"醒目的珊瑚橙名字" },
  { id:"name-gold", cat:"name", name:"鎏金名", price:800, desc:"金色渐变名字" },
  { id:"name-ice", cat:"name", name:"冰蓝名", price:800, desc:"清冷冰蓝渐变" },
  { id:"name-glow", cat:"name", name:"霓虹发光名", price:1200, desc:"名字带霓虹光晕" },
  { id:"name-flow", cat:"name", name:"流光溢彩名", price:2000, desc:"彩虹流光滚动名字" },
  { id:"bg-carbon", cat:"bg", name:"碳黑纹理", price:500, desc:"低调碳纤维质感背景" },
  { id:"bg-dusk", cat:"bg", name:"暮色渐变", price:800, desc:"黄昏橙紫渐变背景" },
  { id:"bg-aurora", cat:"bg", name:"极光流动", price:1800, desc:"极光色带缓缓流动" },
  { id:"bg-starry", cat:"bg", name:"深空星野", price:2200, desc:"深空星点闪烁背景" },
  { id:"bg-flame", cat:"bg", name:"夜火熔岩", price:3000, desc:"熔岩火焰动态背景" },
];
const itemById = (id) => SHOP_ITEMS.find((i) => i.id === id) || null;
export function levelOf(xp) {
  let cur = LEVELS[0];
  for (const l of LEVELS) if (xp >= l.xp) cur = l;
  const next = LEVELS.find((l) => l.lv === cur.lv + 1) || null;
  return { level: cur.lv, title: cur.title, xp, nextXp: next ? next.xp : null,
    progress: next ? Math.min(1, (xp - cur.xp) / (next.xp - cur.xp)) : 1 };
}

function corsHeaders(request) {
  const origin = request.headers.get("Origin") || "";
  const ok = ALLOWED_ORIGINS.has(origin) || /^https:\/\/[a-z0-9-]+\.yehuo-square\.pages\.dev$/.test(origin);
  return {
    "Access-Control-Allow-Origin": ok ? origin : "https://yehuo-square.pages.dev",
    "Access-Control-Allow-Methods": "GET,POST,PATCH,DELETE,OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type,Authorization",
    "Vary": "Origin",
  };
}
function json(request, data, status = 200) {
  return new Response(JSON.stringify(data), { status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...corsHeaders(request) } });
}
const enc = new TextEncoder();
const toHex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
function fromHex(hex) { const o = new Uint8Array(hex.length / 2);
  for (let i = 0; i < o.length; i++) o[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16); return o; }
async function hashPassword(password, saltHex) {
  const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  return toHex(await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt: fromHex(saltHex), iterations: PBKDF2_ITERATIONS }, key, 256));
}
const sha256Hex = async (t) => toHex(await crypto.subtle.digest("SHA-256", enc.encode(t)));
function randomHex(n) { const a = new Uint8Array(n); crypto.getRandomValues(a); return toHex(a.buffer); }
function timingSafeEqual(a, b) { if (a.length !== b.length) return false;
  let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i); return d === 0; }
async function readJson(request) { try { return await request.json(); } catch { return null; } }
const nowIso = () => new Date().toISOString();
const beijingDay = () => new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);

const AVATAR_STYLES = ["c0","c1","c2","c3","c4","c5","c6","c7"];
function avatarStyleOf(u) {
  if (AVATAR_STYLES.includes(u.avatar_emoji)) return u.avatar_emoji;
  // 老账号存的是 emoji：按用户名稳定映射到色块样式，不报错
  let h = 0; for (const ch of String(u.username || "")) h = (h * 31 + ch.codePointAt(0)) >>> 0;
  return AVATAR_STYLES[h % AVATAR_STYLES.length];
}
function publicUser(u) {
  if (!u) return null;
  return { id: u.id, username: u.username, nickname: u.nickname || u.username,
    avatar_style: avatarStyleOf(u), avatar_image_id: u.avatar_image_id || null,
    frame_id: u.frame_id || null, name_fx_id: u.name_fx_id || null, bg_id: u.bg_id || null,
    role: u.role || "user",
    created_at: u.created_at, ...levelOf(u.xp || 0) };
}
// 图片：前端压缩后 base64 上传，存 D1 images 表（R2 需绑卡不用）
const MAX_IMAGE_B64 = 420000; // 约 315KB 二进制
function sniffImage(b64) {
  let bin; try { bin = atob(b64.slice(0, 64)); } catch { return null; }
  const b = [...bin].map((c) => c.charCodeAt(0));
  if (b[0] === 0xFF && b[1] === 0xD8 && b[2] === 0xFF) return "image/jpeg";
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4E && b[3] === 0x47) return "image/png";
  if (bin.slice(0,4) === "RIFF" && bin.slice(8,12) === "WEBP") return "image/webp";
  return null;
}
async function attachImages(env, postRows) {
  if (!postRows.length) return postRows;
  const ids = postRows.map((r) => r.id);
  const rows = (await env.DB.prepare(
    `SELECT id, post_id FROM images WHERE post_id IN (${ids.map(() => "?").join(",")}) ORDER BY sort ASC, id ASC`)
    .bind(...ids).all()).results;
  const byPost = new Map();
  for (const r of rows) { if (!byPost.has(r.post_id)) byPost.set(r.post_id, []); byPost.get(r.post_id).push(r.id); }
  return postRows.map((r) => ({ ...r, image_ids: byPost.get(r.id) || [] }));
}
function validCredentials(body) {
  if (!body) return "请求格式不对";
  const username = String(body.username || "").trim();
  const password = String(body.password || "");
  if (!/^[A-Za-z0-9_\u4e00-\u9fa5]{2,32}$/.test(username)) return "用户名需 2-32 位（中文/字母/数字/下划线）";
  if (password.length < 8 || password.length > 128) return "密码需 8-128 位";
  return null;
}
async function createSession(env, userId) {
  const token = randomHex(32);
  await env.DB.prepare("INSERT INTO sessions (token_hash,user_id,expires_at) VALUES (?,?,?)")
    .bind(await sha256Hex(token), userId, new Date(Date.now() + SESSION_DAYS * 86400000).toISOString()).run();
  return token;
}
async function currentUser(request, env) {
  const auth = request.headers.get("Authorization") || "";
  if (!auth.startsWith("Bearer ")) return null;
  return await env.DB.prepare(
    `SELECT u.* FROM sessions s JOIN users u ON u.id=s.user_id
     WHERE s.token_hash=? AND s.expires_at>? AND COALESCE(u.banned,0)=0`)
    .bind(await sha256Hex(auth.slice(7)), nowIso()).first() || null;
}
// 发经验（防刷：每日上限 + 聊天冷却），返回 {gained, leveledUp, user}
async function grantXp(env, user, kind) {
  const rule = XP_RULES[kind];
  const before = levelOf(user.xp || 0).level;
  if (kind === "chat" && Date.now() - (user.last_chat_xp_at || 0) < rule.cooldownMs)
    return { gained: 0, coinsGained: 0, coins: user.coins || 0, leveledUp: false, user: publicUser(user) };
  const day = beijingDay();
  const row = await env.DB.prepare("SELECT amount FROM xp_daily WHERE user_id=? AND day=? AND kind=?")
    .bind(user.id, day, kind).first();
  const used = row ? row.amount : 0;
  const gained = Math.max(0, Math.min(rule.gain, rule.dailyCap - used));
  if (gained > 0) {
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO xp_daily (user_id,day,kind,amount) VALUES (?,?,?,?)
        ON CONFLICT(user_id,day,kind) DO UPDATE SET amount=amount+excluded.amount`)
        .bind(user.id, day, kind, gained),
      env.DB.prepare("UPDATE users SET xp=xp+? WHERE id=?").bind(gained, user.id),
    ]);
    user.xp = (user.xp || 0) + gained;
  }
  if (kind === "chat") {
    await env.DB.prepare("UPDATE users SET last_chat_xp_at=? WHERE id=?").bind(Date.now(), user.id).run();
    user.last_chat_xp_at = Date.now();
  }
  const coinsGained = await grantCoinsDaily(env, user, kind);
  return { gained, coinsGained, coins: user.coins || 0,
    leveledUp: levelOf(user.xp).level > before, user: publicUser(user) };
}
async function addCoins(env, userId, delta, kind, note = "") {
  await env.DB.batch([
    env.DB.prepare("UPDATE users SET coins=coins+? WHERE id=?").bind(delta, userId),
    env.DB.prepare("INSERT INTO coin_ledger (user_id,delta,kind,note,created_at) VALUES (?,?,?,?,?)")
      .bind(userId, delta, kind, note, nowIso()),
  ]);
}
// 按日上限发金币，返回实际到账
async function grantCoinsDaily(env, user, kind) {
  const rule = COIN_RULES[kind]; if (!rule) return 0;
  const day = beijingDay();
  const row = await env.DB.prepare("SELECT amount FROM coin_daily WHERE user_id=? AND day=? AND kind=?")
    .bind(user.id, day, kind).first();
  const gained = Math.max(0, Math.min(rule.gain, rule.dailyCap - (row ? row.amount : 0)));
  if (gained > 0) {
    await env.DB.prepare(`INSERT INTO coin_daily (user_id,day,kind,amount) VALUES (?,?,?,?)
      ON CONFLICT(user_id,day,kind) DO UPDATE SET amount=amount+excluded.amount`)
      .bind(user.id, day, kind, gained).run();
    await addCoins(env, user.id, gained, kind);
    user.coins = (user.coins || 0) + gained;
  }
  return gained;
}
// 管理员后台
async function adminLog(env, admin, action, targetType, targetId, detail = "") {
  await env.DB.prepare(
    "INSERT INTO admin_logs (admin_id,admin_username,action,target_type,target_id,detail,created_at) VALUES (?,?,?,?,?,?,?)")
    .bind(admin.id, admin.username, action, targetType, targetId == null ? null : String(targetId),
      String(detail).slice(0, 300), nowIso()).run();
}
function tempPassword() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789";
  const a = new Uint8Array(10); crypto.getRandomValues(a);
  return "Yh" + [...a].map((b) => chars[b % chars.length]).join("");
}
const beijingDayStartIso = () => new Date(beijingDay() + "T00:00:00+08:00").toISOString();

const AUTHOR = `u.id AS author_id, u.username AS author_username, u.nickname AS author_nickname,
  u.avatar_emoji AS author_avatar, u.avatar_image_id AS author_avatar_image,
  u.frame_id AS author_frame, u.name_fx_id AS author_name_fx, u.bg_id AS author_bg, u.xp AS author_xp`;
function withAuthor(row) {
  const { author_id, author_username, author_nickname, author_avatar, author_avatar_image,
    author_frame, author_name_fx, author_bg, author_xp, ...rest } = row;
  return { ...rest, author: publicUser({ id: author_id, username: author_username,
    nickname: author_nickname, avatar_emoji: author_avatar, avatar_image_id: author_avatar_image,
    frame_id: author_frame, name_fx_id: author_name_fx, bg_id: author_bg, xp: author_xp }) };
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method;
    if (method === "OPTIONS") return new Response(null, { headers: corsHeaders(request) });
    try {
      if (path === "/api/health" && method === "GET")
        return json(request, { ok: true, name: "夜火广场", levels: LEVELS, xpRules: XP_RULES, coinRules: COIN_RULES });

      // 在线人数心跳（公开，游客也算）：前端每 30 秒上报，统计最近 2 分钟活跃
      if (path === "/api/presence" && method === "POST") {
        const body = await readJson(request) || {};
        const visitorId = String(body.visitor_id || "");
        if (!/^[A-Za-z0-9_-]{8,64}$/.test(visitorId))
          return json(request, { error: "visitor_id 不对" }, 400);
        const meNow = await currentUser(request, env);
        const key = meNow ? `u:${meNow.id}` : `g:${visitorId}`;
        const nowMs = Date.now();
        await env.DB.prepare(
          `INSERT INTO presence (visitor_key,user_id,last_seen) VALUES (?,?,?)
           ON CONFLICT(visitor_key) DO UPDATE SET user_id=excluded.user_id, last_seen=excluded.last_seen`)
          .bind(key, meNow ? meNow.id : null, nowMs).run();
        // 登录后清掉同一浏览器的游客记录，避免一人算两个
        if (meNow) await env.DB.prepare("DELETE FROM presence WHERE visitor_key=?").bind(`g:${visitorId}`).run();
        // 顺手清理 10 分钟前的过期记录，表不会无限涨
        await env.DB.prepare("DELETE FROM presence WHERE last_seen<?").bind(nowMs - 600000).run();
        const row = await env.DB.prepare("SELECT COUNT(*) AS n FROM presence WHERE last_seen>=?")
          .bind(nowMs - 120000).first();
        return json(request, { online: Math.max(1, row ? row.n : 1) });
      }

      if (path === "/api/register" && method === "POST") {
        const body = await readJson(request);
        const err = validCredentials(body); if (err) return json(request, { error: err }, 400);
        const username = String(body.username).trim();
        if (await env.DB.prepare("SELECT id FROM users WHERE username=?").bind(username).first())
          return json(request, { error: "用户名已被注册" }, 409);
        const salt = randomHex(16);
        const styles = AVATAR_STYLES;
        const result = await env.DB.prepare(
          `INSERT INTO users (username,nickname,avatar_emoji,password_salt,password_hash,coins,created_at)
           VALUES (?,?,?,?,?,0,?)`).bind(username, username, styles[Math.floor(Math.random()*styles.length)],
           salt, await hashPassword(String(body.password), salt), nowIso()).run();
        const user = await env.DB.prepare("SELECT * FROM users WHERE id=?").bind(result.meta.last_row_id).first();
        await addCoins(env, user.id, WELCOME_COINS, "welcome", "新用户启动金币");
        user.coins = (user.coins || 0) + WELCOME_COINS;
        return json(request, { token: await createSession(env, user.id),
          user: { ...publicUser(user), coins: user.coins } }, 201);
      }

      if (path === "/api/login" && method === "POST") {
        const body = await readJson(request);
        const err = validCredentials(body); if (err) return json(request, { error: err }, 400);
        const user = await env.DB.prepare("SELECT * FROM users WHERE username=?")
          .bind(String(body.username).trim()).first();
        const candidate = await hashPassword(String(body.password), user ? user.password_salt : "00".repeat(16));
        if (!user || !timingSafeEqual(candidate, user.password_hash))
          return json(request, { error: "用户名或密码不对" }, 401);
        if (user.banned) return json(request, { error: "账号已被封禁，如有疑问请联系管理员" }, 403);
        return json(request, { token: await createSession(env, user.id),
          user: { ...publicUser(user), coins: user.coins || 0 } });
      }

      if (path === "/api/logout" && method === "POST") {
        const auth = request.headers.get("Authorization") || "";
        if (auth.startsWith("Bearer "))
          await env.DB.prepare("DELETE FROM sessions WHERE token_hash=?").bind(await sha256Hex(auth.slice(7))).run();
        return json(request, { ok: true });
      }

      // 帖子流（公开可看，登录后带 liked 状态）
      if (path === "/api/posts" && method === "GET") {
        const me = await currentUser(request, env);
        const before = parseInt(url.searchParams.get("before") || "0", 10);
        const limit = Math.min(30, Math.max(1, parseInt(url.searchParams.get("limit") || "20", 10)));
        const rows = (await env.DB.prepare(
          `SELECT p.id,p.title,p.body,p.created_at, ${AUTHOR},
             (SELECT COUNT(*) FROM comments c WHERE c.post_id=p.id) AS comment_count,
             (SELECT COUNT(*) FROM likes l WHERE l.post_id=p.id) AS like_count,
             EXISTS(SELECT 1 FROM likes l WHERE l.post_id=p.id AND l.user_id=?) AS liked,
             (SELECT COALESCE(SUM(amount),0) FROM tips t WHERE t.post_id=p.id) AS tip_total,
             (SELECT COUNT(DISTINCT from_user_id) FROM tips t WHERE t.post_id=p.id) AS tip_count
           FROM posts p JOIN users u ON u.id=p.user_id
           WHERE (?=0 OR p.id<?) ORDER BY p.id DESC LIMIT ?`)
          .bind(me ? me.id : -1, before, before, limit + 1).all()).results;
        const hasMore = rows.length > limit;
        return json(request, { posts: (await attachImages(env, rows.slice(0, limit))).map(withAuthor), hasMore });
      }

      if (path === "/api/chat" && method === "GET") {
        const after = parseInt(url.searchParams.get("after") || "0", 10);
        let rows;
        if (after > 0) {
          rows = (await env.DB.prepare(
            `SELECT m.id,m.body,m.created_at, ${AUTHOR} FROM chat_messages m
             JOIN users u ON u.id=m.user_id WHERE m.id>? ORDER BY m.id ASC LIMIT 100`).bind(after).all()).results;
        } else {
          rows = (await env.DB.prepare(
            `SELECT m.id,m.body,m.created_at, ${AUTHOR} FROM chat_messages m
             JOIN users u ON u.id=m.user_id ORDER BY m.id DESC LIMIT 50`).all()).results.reverse();
        }
        return json(request, { messages: rows.map(withAuthor) });
      }

      if (path === "/api/leaderboard" && method === "GET") {
        const rows = (await env.DB.prepare(
          "SELECT id,username,nickname,avatar_emoji,avatar_image_id,frame_id,name_fx_id,bg_id,xp,created_at FROM users ORDER BY xp DESC, id ASC LIMIT 20").all()).results;
        return json(request, { users: rows.map(publicUser) });
      }

      const imageMatch = path.match(/^\/api\/images\/(\d+)$/);
      if (imageMatch && method === "GET") {
        const img = await env.DB.prepare("SELECT mime, data_b64 FROM images WHERE id=?").bind(imageMatch[1]).first();
        if (!img) return json(request, { error: "图片不存在" }, 404);
        const bin = atob(img.data_b64);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        return new Response(bytes, { headers: { "Content-Type": img.mime,
          "Cache-Control": "public, max-age=31536000, immutable", ...corsHeaders(request) } });
      }

      const postMatch = path.match(/^\/api\/posts\/(\d+)(\/(comments|like))?$/);
      if (postMatch && method === "GET" && !postMatch[2]) {
        const me = await currentUser(request, env);
        const post = await env.DB.prepare(
          `SELECT p.id,p.title,p.body,p.created_at, ${AUTHOR},
             (SELECT COUNT(*) FROM likes l WHERE l.post_id=p.id) AS like_count,
             EXISTS(SELECT 1 FROM likes l WHERE l.post_id=p.id AND l.user_id=?) AS liked,
             (SELECT COALESCE(SUM(amount),0) FROM tips t WHERE t.post_id=p.id) AS tip_total,
             (SELECT COUNT(DISTINCT from_user_id) FROM tips t WHERE t.post_id=p.id) AS tip_count
           FROM posts p JOIN users u ON u.id=p.user_id WHERE p.id=?`)
          .bind(me ? me.id : -1, postMatch[1]).first();
        if (!post) return json(request, { error: "帖子不存在" }, 404);
        const comments = (await env.DB.prepare(
          `SELECT c.id,c.body,c.created_at, ${AUTHOR} FROM comments c
           JOIN users u ON u.id=c.user_id WHERE c.post_id=? ORDER BY c.id ASC LIMIT 200`)
          .bind(postMatch[1]).all()).results;
        return json(request, { post: withAuthor((await attachImages(env, [post]))[0]), comments: comments.map(withAuthor) });
      }

      // 以下需登录
      const me = await currentUser(request, env);
      if (!me) return json(request, { error: "请先登录" }, 401);


      // ===== 管理员后台（role=admin 才能调用，普通用户 403） =====
      if (path.startsWith("/api/admin/")) {
        if (me.role !== "admin") return json(request, { error: "无权限：仅管理员可访问后台" }, 403);

        if (path === "/api/admin/overview" && method === "GET") {
          const dayStart = beijingDayStartIso();
          const stats = await env.DB.prepare(`SELECT
            (SELECT COUNT(*) FROM users) AS users,
            (SELECT COUNT(*) FROM users WHERE created_at>=?) AS users_today,
            (SELECT COUNT(*) FROM users WHERE COALESCE(banned,0)=1) AS banned_users,
            (SELECT COUNT(*) FROM posts) AS posts,
            (SELECT COUNT(*) FROM posts WHERE created_at>=?) AS posts_today,
            (SELECT COUNT(*) FROM comments) AS comments,
            (SELECT COALESCE(SUM(coins),0) FROM users) AS coins_total`).bind(dayStart, dayStart).first();
          const logs = (await env.DB.prepare(
            "SELECT admin_username,action,target_type,target_id,detail,created_at FROM admin_logs ORDER BY id DESC LIMIT 20").all()).results;
          return json(request, { stats, logs });
        }

        if (path === "/api/admin/users" && method === "GET") {
          const q = "%" + String(url.searchParams.get("q") || "").trim() + "%";
          const rows = (await env.DB.prepare(
            `SELECT id,username,nickname,avatar_emoji,avatar_image_id,frame_id,name_fx_id,bg_id,
                    xp,coins,role,COALESCE(banned,0) AS banned,created_at,
                    (SELECT COUNT(*) FROM posts p WHERE p.user_id=users.id) AS post_count
             FROM users WHERE username LIKE ? OR nickname LIKE ?
             ORDER BY id ASC LIMIT 100`).bind(q, q).all()).results;
          return json(request, { users: rows.map((u) => ({ ...publicUser(u), coins: u.coins || 0,
            banned: !!u.banned, post_count: u.post_count })) });
        }

        const adminUserMatch = path.match(/^\/api\/admin\/users\/(\d+)(\/(ban|coins|reset-password))?$/);
        if (adminUserMatch) {
          const target = await env.DB.prepare("SELECT * FROM users WHERE id=?").bind(adminUserMatch[1]).first();
          if (!target) return json(request, { error: "用户不存在" }, 404);
          const action = adminUserMatch[3];

          if (action === "ban" && method === "POST") {
            const body = await readJson(request) || {};
            const banned = body.banned ? 1 : 0;
            if (target.id === me.id) return json(request, { error: "不能封禁自己" }, 400);
            if (target.role === "admin") return json(request, { error: "不能封禁管理员账号" }, 400);
            await env.DB.prepare("UPDATE users SET banned=? WHERE id=?").bind(banned, target.id).run();
            if (banned) await env.DB.prepare("DELETE FROM sessions WHERE user_id=?").bind(target.id).run();
            await adminLog(env, me, banned ? "ban_user" : "unban_user", "user", target.id,
              `${target.username}（${target.nickname || ""}）`);
            return json(request, { ok: true, banned: !!banned });
          }

          if (action === "coins" && method === "POST") {
            const body = await readJson(request) || {};
            const delta = parseInt(body.delta, 10);
            if (!Number.isInteger(delta) || delta === 0 || Math.abs(delta) > 100000)
              return json(request, { error: "调整数量需为非零整数（±100000 内）" }, 400);
            if ((target.coins || 0) + delta < 0)
              return json(request, { error: `金币不够扣，该用户只有 ${target.coins || 0}` }, 400);
            const note = String(body.note || "管理员调整").slice(0, 60);
            await addCoins(env, target.id, delta, "admin_adjust", note);
            await adminLog(env, me, "adjust_coins", "user", target.id,
              `${target.username} ${delta > 0 ? "+" : ""}${delta} 金币（${note}）`);
            return json(request, { ok: true, coins: (target.coins || 0) + delta });
          }

          if (action === "reset-password" && method === "POST") {
            if (target.role === "admin" && target.id !== me.id)
              return json(request, { error: "不能重置其他管理员的密码" }, 400);
            const temp = tempPassword();
            const salt = randomHex(16);
            await env.DB.prepare("UPDATE users SET password_salt=?, password_hash=? WHERE id=?")
              .bind(salt, await hashPassword(temp, salt), target.id).run();
            await env.DB.prepare("DELETE FROM sessions WHERE user_id=?").bind(target.id).run();
            await adminLog(env, me, "reset_password", "user", target.id, target.username);
            return json(request, { ok: true, temp_password: temp });
          }

          if (!action && method === "DELETE") {
            if (target.id === me.id) return json(request, { error: "不能删除自己" }, 400);
            if (target.role === "admin") return json(request, { error: "不能删除管理员账号" }, 400);
            await env.DB.batch([
              env.DB.prepare("DELETE FROM images WHERE user_id=? OR post_id IN (SELECT id FROM posts WHERE user_id=?)").bind(target.id, target.id),
              env.DB.prepare("DELETE FROM comments WHERE user_id=? OR post_id IN (SELECT id FROM posts WHERE user_id=?)").bind(target.id, target.id),
              env.DB.prepare("DELETE FROM likes WHERE user_id=? OR post_id IN (SELECT id FROM posts WHERE user_id=?)").bind(target.id, target.id),
              env.DB.prepare("DELETE FROM tips WHERE from_user_id=? OR to_user_id=? OR post_id IN (SELECT id FROM posts WHERE user_id=?)").bind(target.id, target.id, target.id),
              env.DB.prepare("DELETE FROM like_rewards WHERE liker_id=? OR post_id IN (SELECT id FROM posts WHERE user_id=?)").bind(target.id, target.id),
              env.DB.prepare("DELETE FROM chat_messages WHERE user_id=?").bind(target.id),
              env.DB.prepare("DELETE FROM coin_ledger WHERE user_id=?").bind(target.id),
              env.DB.prepare("DELETE FROM coin_daily WHERE user_id=?").bind(target.id),
              env.DB.prepare("DELETE FROM checkins WHERE user_id=?").bind(target.id),
              env.DB.prepare("DELETE FROM user_items WHERE user_id=?").bind(target.id),
              env.DB.prepare("DELETE FROM xp_daily WHERE user_id=?").bind(target.id),
              env.DB.prepare("DELETE FROM sessions WHERE user_id=?").bind(target.id),
              env.DB.prepare("DELETE FROM posts WHERE user_id=?").bind(target.id),
              env.DB.prepare("DELETE FROM users WHERE id=?").bind(target.id),
            ]);
            await adminLog(env, me, "delete_user", "user", target.id,
              `${target.username}（${target.nickname || ""}）连带帖子评论已删`);
            return json(request, { ok: true });
          }
          return json(request, { error: "接口不存在" }, 404);
        }

        if (path === "/api/admin/posts" && method === "GET") {
          const q = "%" + String(url.searchParams.get("q") || "").trim() + "%";
          const rows = (await env.DB.prepare(
            `SELECT p.id,p.title,p.body,p.created_at, ${AUTHOR},
               (SELECT COUNT(*) FROM images i WHERE i.post_id=p.id) AS image_count,
               (SELECT COUNT(*) FROM comments c WHERE c.post_id=p.id) AS comment_count,
               (SELECT COUNT(*) FROM likes l WHERE l.post_id=p.id) AS like_count,
               (SELECT COALESCE(SUM(amount),0) FROM tips t WHERE t.post_id=p.id) AS tip_total
             FROM posts p JOIN users u ON u.id=p.user_id
             WHERE p.body LIKE ? OR p.title LIKE ? OR u.username LIKE ? OR u.nickname LIKE ?
             ORDER BY p.id DESC LIMIT 100`).bind(q, q, q, q).all()).results;
          return json(request, { posts: rows.map(withAuthor) });
        }

        const adminPostMatch = path.match(/^\/api\/admin\/posts\/(\d+)$/);
        if (adminPostMatch && method === "DELETE") {
          const post = await env.DB.prepare(
            "SELECT p.id,p.body,u.username FROM posts p JOIN users u ON u.id=p.user_id WHERE p.id=?")
            .bind(adminPostMatch[1]).first();
          if (!post) return json(request, { error: "帖子不存在" }, 404);
          await env.DB.batch([
            env.DB.prepare("DELETE FROM images WHERE post_id=?").bind(post.id),
            env.DB.prepare("DELETE FROM comments WHERE post_id=?").bind(post.id),
            env.DB.prepare("DELETE FROM likes WHERE post_id=?").bind(post.id),
            env.DB.prepare("DELETE FROM tips WHERE post_id=?").bind(post.id),
            env.DB.prepare("DELETE FROM like_rewards WHERE post_id=?").bind(post.id),
            env.DB.prepare("DELETE FROM posts WHERE id=?").bind(post.id),
          ]);
          await adminLog(env, me, "delete_post", "post", post.id,
            `作者 ${post.username}：${String(post.body || "").slice(0, 60)}`);
          return json(request, { ok: true });
        }

        if (path === "/api/admin/comments" && method === "GET") {
          const q = "%" + String(url.searchParams.get("q") || "").trim() + "%";
          const rows = (await env.DB.prepare(
            `SELECT c.id,c.post_id,c.body,c.created_at, ${AUTHOR}
             FROM comments c JOIN users u ON u.id=c.user_id
             WHERE c.body LIKE ? OR u.username LIKE ? OR u.nickname LIKE ?
             ORDER BY c.id DESC LIMIT 100`).bind(q, q, q).all()).results;
          return json(request, { comments: rows.map(withAuthor) });
        }

        const adminCommentMatch = path.match(/^\/api\/admin\/comments\/(\d+)$/);
        if (adminCommentMatch && method === "DELETE") {
          const c = await env.DB.prepare(
            "SELECT c.id,c.body,u.username FROM comments c JOIN users u ON u.id=c.user_id WHERE c.id=?")
            .bind(adminCommentMatch[1]).first();
          if (!c) return json(request, { error: "评论不存在" }, 404);
          await env.DB.prepare("DELETE FROM comments WHERE id=?").bind(c.id).run();
          await adminLog(env, me, "delete_comment", "comment", c.id,
            `作者 ${c.username}：${String(c.body || "").slice(0, 60)}`);
          return json(request, { ok: true });
        }

        return json(request, { error: "接口不存在" }, 404);
      }

      if (path === "/api/me" && method === "GET")
        return json(request, { user: { ...publicUser(me), coins: me.coins || 0 } });

      if (path === "/api/me" && method === "PATCH") {
        const body = await readJson(request) || {};
        const nickname = String(body.nickname ?? me.nickname).trim();
        const avatar = String(body.avatar_style ?? avatarStyleOf(me)).trim();
        if (nickname.length < 1 || nickname.length > 20) return json(request, { error: "昵称需 1-20 个字" }, 400);
        if (!AVATAR_STYLES.includes(avatar)) return json(request, { error: "头像样式不对" }, 400);
        await env.DB.prepare("UPDATE users SET nickname=?, avatar_emoji=? WHERE id=?").bind(nickname, avatar, me.id).run();
        me.nickname = nickname; me.avatar_emoji = avatar;
        return json(request, { user: publicUser(me) });
      }

      if (path === "/api/me/password" && method === "POST") {
        const body = await readJson(request) || {};
        const oldPw = String(body.old_password || ""), newPw = String(body.new_password || "");
        if (newPw.length < 8 || newPw.length > 128) return json(request, { error: "新密码需 8-128 位" }, 400);
        const candidate = await hashPassword(oldPw, me.password_salt);
        if (!timingSafeEqual(candidate, me.password_hash)) return json(request, { error: "原密码不对" }, 401);
        const salt = randomHex(16);
        await env.DB.prepare("UPDATE users SET password_salt=?, password_hash=? WHERE id=?")
          .bind(salt, await hashPassword(newPw, salt), me.id).run();
        // 旧 token 失效：只保留当前会话
        const auth = request.headers.get("Authorization") || "";
        await env.DB.prepare("DELETE FROM sessions WHERE user_id=? AND token_hash<>?")
          .bind(me.id, await sha256Hex(auth.slice(7))).run();
        return json(request, { ok: true });
      }

      if (path === "/api/me/posts" && method === "GET") {
        const rows = (await env.DB.prepare(
          `SELECT p.id,p.title,p.body,p.created_at, ${AUTHOR},
             (SELECT COUNT(*) FROM comments c WHERE c.post_id=p.id) AS comment_count,
             (SELECT COUNT(*) FROM likes l WHERE l.post_id=p.id) AS like_count,
             EXISTS(SELECT 1 FROM likes l WHERE l.post_id=p.id AND l.user_id=?) AS liked,
             (SELECT COALESCE(SUM(amount),0) FROM tips t WHERE t.post_id=p.id) AS tip_total,
             (SELECT COUNT(DISTINCT from_user_id) FROM tips t WHERE t.post_id=p.id) AS tip_count
           FROM posts p JOIN users u ON u.id=p.user_id WHERE p.user_id=? ORDER BY p.id DESC LIMIT 50`)
          .bind(me.id, me.id).all()).results;
        return json(request, { posts: (await attachImages(env, rows)).map(withAuthor) });
      }

      if (path === "/api/images" && method === "POST") {
        const body = await readJson(request) || {};
        const data = String(body.data || "").replace(/^data:[^;]+;base64,/, "");
        if (!data) return json(request, { error: "没收到图片" }, 400);
        if (data.length > MAX_IMAGE_B64) return json(request, { error: "图片太大了，换张小一点的图" }, 413);
        const mime = sniffImage(data);
        if (!mime) return json(request, { error: "只支持 JPG / PNG / WebP 图片" }, 400);
        const dayCount = await env.DB.prepare("SELECT COUNT(*) AS n FROM images WHERE user_id=? AND created_at>=?")
          .bind(me.id, beijingDay() + "T00:00:00").first();
        if (dayCount.n >= 60) return json(request, { error: "今天传图太多了，明天再传" }, 429);
        const r = await env.DB.prepare("INSERT INTO images (user_id,post_id,mime,data_b64,created_at) VALUES (?,NULL,?,?,?)")
          .bind(me.id, mime, data, nowIso()).run();
        return json(request, { id: r.meta.last_row_id }, 201);
      }

      if (path === "/api/me/avatar" && method === "POST") {
        const body = await readJson(request) || {};
        const imageId = body.image_id == null ? null : parseInt(body.image_id, 10);
        if (imageId != null) {
          const img = await env.DB.prepare("SELECT id FROM images WHERE id=? AND user_id=? AND post_id IS NULL")
            .bind(imageId, me.id).first();
          if (!img) return json(request, { error: "头像图片不存在" }, 404);
        }
        const oldId = me.avatar_image_id || null;
        await env.DB.prepare("UPDATE users SET avatar_image_id=? WHERE id=?").bind(imageId, me.id).run();
        if (oldId && oldId !== imageId)
          await env.DB.prepare("DELETE FROM images WHERE id=? AND user_id=? AND post_id IS NULL").bind(oldId, me.id).run();
        me.avatar_image_id = imageId;
        return json(request, { user: publicUser(me) });
      }

      if (path === "/api/posts" && method === "POST") {
        const body = await readJson(request) || {};
        const title = String(body.title || "").trim();
        const text = String(body.body || "").trim();
        if (title.length > 60) return json(request, { error: "标题最多 60 个字" }, 400);
        const imageIds = Array.isArray(body.image_ids) ? body.image_ids.slice(0, 6).map((n) => parseInt(n, 10)).filter(Boolean) : [];
        if (text.length > 2000) return json(request, { error: "正文最多 2000 个字" }, 400);
        if (text.length < 1 && !imageIds.length) return json(request, { error: "写点内容或加张图片再发" }, 400);
        const last = await env.DB.prepare("SELECT created_at FROM posts WHERE user_id=? ORDER BY id DESC LIMIT 1").bind(me.id).first();
        if (last && Date.now() - Date.parse(last.created_at) < 10000)
          return json(request, { error: "发帖太快啦，歇 10 秒再发" }, 429);
        const r = await env.DB.prepare("INSERT INTO posts (user_id,title,body,created_at) VALUES (?,?,?,?)")
          .bind(me.id, title, text, nowIso()).run();
        for (let i = 0; i < imageIds.length; i++)
          await env.DB.prepare("UPDATE images SET post_id=?, sort=? WHERE id=? AND user_id=? AND post_id IS NULL")
            .bind(r.meta.last_row_id, i, imageIds[i], me.id).run();
        const xp = await grantXp(env, me, "post");
        return json(request, { id: r.meta.last_row_id, ...xp }, 201);
      }

      if (postMatch && postMatch[3] === "comments" && method === "POST") {
        const body = await readJson(request) || {};
        const text = String(body.body || "").trim();
        if (text.length < 1 || text.length > 500) return json(request, { error: "评论需 1-500 个字" }, 400);
        if (!await env.DB.prepare("SELECT id FROM posts WHERE id=?").bind(postMatch[1]).first())
          return json(request, { error: "帖子不存在" }, 404);
        const last = await env.DB.prepare("SELECT created_at FROM comments WHERE user_id=? ORDER BY id DESC LIMIT 1").bind(me.id).first();
        if (last && Date.now() - Date.parse(last.created_at) < 3000)
          return json(request, { error: "评论太快啦，歇 3 秒" }, 429);
        const r = await env.DB.prepare("INSERT INTO comments (post_id,user_id,body,created_at) VALUES (?,?,?,?)")
          .bind(postMatch[1], me.id, text, nowIso()).run();
        const xp = await grantXp(env, me, "comment");
        return json(request, { id: r.meta.last_row_id, ...xp }, 201);
      }

      if (postMatch && postMatch[3] === "like" && method === "POST") {
        if (!await env.DB.prepare("SELECT id FROM posts WHERE id=?").bind(postMatch[1]).first())
          return json(request, { error: "帖子不存在" }, 404);
        const existing = await env.DB.prepare("SELECT 1 AS x FROM likes WHERE post_id=? AND user_id=?")
          .bind(postMatch[1], me.id).first();
        if (existing) {
          await env.DB.prepare("DELETE FROM likes WHERE post_id=? AND user_id=?").bind(postMatch[1], me.id).run();
        } else {
          await env.DB.prepare("INSERT INTO likes (post_id,user_id,created_at) VALUES (?,?,?)")
            .bind(postMatch[1], me.id, nowIso()).run();
          // 作者得币：同一人对同一帖只首次给，取消再赞不重复，自己赞自己不给
          const postRow = await env.DB.prepare("SELECT user_id FROM posts WHERE id=?").bind(postMatch[1]).first();
          if (postRow && postRow.user_id !== me.id) {
            const ins = await env.DB.prepare(
              "INSERT OR IGNORE INTO like_rewards (post_id,liker_id,created_at) VALUES (?,?,?)")
              .bind(postMatch[1], me.id, nowIso()).run();
            if (ins.meta.changes > 0) {
              const author = await env.DB.prepare("SELECT id,coins FROM users WHERE id=?").bind(postRow.user_id).first();
              if (author) await grantCoinsDaily(env, author, "like_received");
            }
          }
        }
        const count = await env.DB.prepare("SELECT COUNT(*) AS n FROM likes WHERE post_id=?").bind(postMatch[1]).first();
        return json(request, { liked: !existing, like_count: count.n });
      }

      if (postMatch && !postMatch[2] && method === "DELETE") {
        const post = await env.DB.prepare("SELECT user_id FROM posts WHERE id=?").bind(postMatch[1]).first();
        if (!post) return json(request, { error: "帖子不存在" }, 404);
        if (post.user_id !== me.id) return json(request, { error: "只能删自己的帖子" }, 403);
        await env.DB.batch([
          env.DB.prepare("DELETE FROM images WHERE post_id=?").bind(postMatch[1]),
          env.DB.prepare("DELETE FROM comments WHERE post_id=?").bind(postMatch[1]),
          env.DB.prepare("DELETE FROM likes WHERE post_id=?").bind(postMatch[1]),
          env.DB.prepare("DELETE FROM posts WHERE id=?").bind(postMatch[1]),
        ]);
        return json(request, { ok: true });
      }

      if (path === "/api/chat" && method === "POST") {
        const body = await readJson(request) || {};
        const text = String(body.body || "").trim();
        if (text.length < 1 || text.length > 300) return json(request, { error: "消息需 1-300 个字" }, 400);
        const last = await env.DB.prepare("SELECT created_at FROM chat_messages WHERE user_id=? ORDER BY id DESC LIMIT 1").bind(me.id).first();
        if (last && Date.now() - Date.parse(last.created_at) < 2000)
          return json(request, { error: "发太快啦，歇 2 秒" }, 429);
        const r = await env.DB.prepare("INSERT INTO chat_messages (user_id,body,created_at) VALUES (?,?,?)")
          .bind(me.id, text, nowIso()).run();
        const xp = await grantXp(env, me, "chat");
        return json(request, { id: r.meta.last_row_id, ...xp }, 201);
      }

      if (path === "/api/checkin" && method === "POST") {
        const day = beijingDay();
        const yesterday = new Date(Date.now() + 8 * 3600000 - 86400000).toISOString().slice(0, 10);
        if (await env.DB.prepare("SELECT 1 AS x FROM checkins WHERE user_id=? AND day=?").bind(me.id, day).first())
          return json(request, { error: "今天已经签到啦，明天再来" }, 409);
        const prev = await env.DB.prepare("SELECT streak FROM checkins WHERE user_id=? AND day=?").bind(me.id, yesterday).first();
        const streak = prev ? prev.streak + 1 : 1;
        const reward = Math.min(80, 30 + (streak - 1) * 10);
        await env.DB.prepare("INSERT INTO checkins (user_id,day,streak) VALUES (?,?,?)").bind(me.id, day, streak).run();
        await addCoins(env, me.id, reward, "checkin", `签到第 ${streak} 天`);
        me.coins = (me.coins || 0) + reward;
        return json(request, { reward, streak, coins: me.coins });
      }

      if (path === "/api/me/coins" && method === "GET") {
        const ledger = (await env.DB.prepare(
          "SELECT delta,kind,note,created_at FROM coin_ledger WHERE user_id=? ORDER BY id DESC LIMIT 50")
          .bind(me.id).all()).results;
        const today = await env.DB.prepare("SELECT streak FROM checkins WHERE user_id=? AND day=?")
          .bind(me.id, beijingDay()).first();
        const yesterday = new Date(Date.now() + 8 * 3600000 - 86400000).toISOString().slice(0, 10);
        const prev = today ? null : await env.DB.prepare("SELECT streak FROM checkins WHERE user_id=? AND day=?")
          .bind(me.id, yesterday).first();
        const checkinDays = (await env.DB.prepare(
          "SELECT day FROM checkins WHERE user_id=? ORDER BY day DESC LIMIT 70").bind(me.id).all()).results.map((r) => r.day);
        return json(request, { coins: me.coins || 0, ledger,
          checkedInToday: !!today, streak: today ? today.streak : (prev ? prev.streak : 0),
          checkinDays, coinRules: COIN_RULES });
      }

      if (path === "/api/me/badges" && method === "GET") {
        const stats = await env.DB.prepare(`SELECT
          (SELECT COUNT(*) FROM posts WHERE user_id=?) AS posts,
          (SELECT COALESCE(MAX(streak),0) FROM checkins WHERE user_id=?) AS max_streak,
          (SELECT COALESCE(SUM(amount),0) FROM tips WHERE from_user_id=?) AS tipped,
          (SELECT COUNT(*) FROM likes l JOIN posts p ON p.id=l.post_id WHERE p.user_id=?) AS likes_received,
          (SELECT COUNT(*) FROM user_items WHERE user_id=?) AS items`)
          .bind(me.id, me.id, me.id, me.id, me.id).first();
        const badges = [
          { id:"first-post", name:"初来乍到", desc:"发布第一篇帖子", icon:"pen-line", earned: stats.posts >= 1 },
          { id:"poster-10", name:"广场常客", desc:"累计发帖 10 篇", icon:"flame", earned: stats.posts >= 10 },
          { id:"checkin-7", name:"签到达人", desc:"连续签到 7 天", icon:"calendar-check", earned: stats.max_streak >= 7 },
          { id:"tipper", name:"打赏大户", desc:"累计打赏 500 金币", icon:"gift", earned: stats.tipped >= 500 },
          { id:"popular", name:"人气之星", desc:"帖子累计被赞 20 次", icon:"heart", earned: stats.likes_received >= 20 },
          { id:"collector", name:"装饰收藏家", desc:"拥有 3 件装饰", icon:"palette", earned: stats.items >= 3 },
          { id:"level-5", name:"夜猫子", desc:"等级达到 Lv.5", icon:"sparkles", earned: levelOf(me.xp || 0).level >= 5 },
          { id:"level-10", name:"传奇夜行者", desc:"等级达到 Lv.10", icon:"crown", earned: levelOf(me.xp || 0).level >= 10 },
        ];
        return json(request, { badges });
      }

      if (path === "/api/shop" && method === "GET") {
        const owned = (await env.DB.prepare("SELECT item_id FROM user_items WHERE user_id=?").bind(me.id).all())
          .results.map((r) => r.item_id);
        return json(request, { items: SHOP_ITEMS, owned, coins: me.coins || 0,
          equipped: { frame: me.frame_id || null, name: me.name_fx_id || null, bg: me.bg_id || null } });
      }

      if (path === "/api/shop/buy" && method === "POST") {
        const body = await readJson(request) || {};
        const item = itemById(String(body.item_id || ""));
        if (!item) return json(request, { error: "这件装饰不存在" }, 404);
        if (await env.DB.prepare("SELECT 1 AS x FROM user_items WHERE user_id=? AND item_id=?").bind(me.id, item.id).first())
          return json(request, { error: "已经拥有这件装饰啦" }, 409);
        if ((me.coins || 0) < item.price)
          return json(request, { error: `金币不够，还差 ${item.price - (me.coins || 0)}，去发帖签到赚一点` }, 400);
        await env.DB.prepare("INSERT INTO user_items (user_id,item_id,created_at) VALUES (?,?,?)")
          .bind(me.id, item.id, nowIso()).run();
        await addCoins(env, me.id, -item.price, "buy", `购买「${item.name}」`);
        me.coins -= item.price;
        // 购买即自动装备，买完立刻全站显示，不用再点一次装备
        const col = { frame: "frame_id", name: "name_fx_id", bg: "bg_id" }[item.cat];
        await env.DB.prepare(`UPDATE users SET ${col}=? WHERE id=?`).bind(item.id, me.id).run();
        me[col] = item.id;
        return json(request, { ok: true, coins: me.coins, item, equipped: true,
          user: { ...publicUser(me), coins: me.coins } });
      }

      if (path === "/api/shop/equip" && method === "POST") {
        const body = await readJson(request) || {};
        const cat = String(body.category || "");
        const col = { frame: "frame_id", name: "name_fx_id", bg: "bg_id" }[cat];
        if (!col) return json(request, { error: "分类不对" }, 400);
        const itemId = body.item_id == null ? null : String(body.item_id);
        if (itemId) {
          const item = itemById(itemId);
          if (!item || item.cat !== cat) return json(request, { error: "这件装饰不存在" }, 404);
          if (!await env.DB.prepare("SELECT 1 AS x FROM user_items WHERE user_id=? AND item_id=?").bind(me.id, itemId).first())
            return json(request, { error: "还没买这件装饰" }, 403);
        }
        await env.DB.prepare(`UPDATE users SET ${col}=? WHERE id=?`).bind(itemId, me.id).run();
        me[col] = itemId;
        return json(request, { ok: true, user: { ...publicUser(me), coins: me.coins || 0 } });
      }

      const tipMatch = path.match(/^\/api\/posts\/(\d+)\/tip$/);
      if (tipMatch && method === "POST") {
        const body = await readJson(request) || {};
        const amount = parseInt(body.amount, 10);
        if (!Number.isInteger(amount) || amount < 1 || amount > 10000)
          return json(request, { error: "打赏金额需 1-10000 金币" }, 400);
        const post = await env.DB.prepare("SELECT user_id,title FROM posts WHERE id=?").bind(tipMatch[1]).first();
        if (!post) return json(request, { error: "帖子不存在" }, 404);
        if (post.user_id === me.id) return json(request, { error: "不能给自己打赏" }, 400);
        if ((me.coins || 0) < amount) return json(request, { error: "金币不够，先去赚一点" }, 400);
        await env.DB.prepare("INSERT INTO tips (post_id,from_user_id,to_user_id,amount,created_at) VALUES (?,?,?,?,?)")
          .bind(tipMatch[1], me.id, post.user_id, amount, nowIso()).run();
        await addCoins(env, me.id, -amount, "tip_out", `打赏帖子 #${tipMatch[1]}`);
        await addCoins(env, post.user_id, amount, "tip_in", `帖子 #${tipMatch[1]} 收到打赏`);
        me.coins -= amount;
        const totals = await env.DB.prepare(
          "SELECT COALESCE(SUM(amount),0) AS total, COUNT(DISTINCT from_user_id) AS n FROM tips WHERE post_id=?")
          .bind(tipMatch[1]).first();
        return json(request, { ok: true, coins: me.coins, tip_total: totals.total, tip_count: totals.n });
      }

      return json(request, { error: "接口不存在" }, 404);
    } catch (e) {
      return json(request, { error: "服务器开小差了，稍后再试" }, 500);
    }
  },
};
