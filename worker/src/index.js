// 夜火广场后端：Cloudflare Worker + D1
// 认证沿用骨架：PBKDF2-SHA256 加盐哈希、token 只存 SHA-256、30 天过期。
const ALLOWED_ORIGINS = new Set([
  "https://yehuo-square.pages.dev",
  "https://daoyidle.com",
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

function publicUser(u) {
  if (!u) return null;
  return { id: u.id, username: u.username, nickname: u.nickname || u.username,
    avatar_emoji: u.avatar_emoji || "🦊", created_at: u.created_at, ...levelOf(u.xp || 0) };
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
     WHERE s.token_hash=? AND s.expires_at>?`)
    .bind(await sha256Hex(auth.slice(7)), nowIso()).first() || null;
}
// 发经验（防刷：每日上限 + 聊天冷却），返回 {gained, leveledUp, user}
async function grantXp(env, user, kind) {
  const rule = XP_RULES[kind];
  const before = levelOf(user.xp || 0).level;
  if (kind === "chat" && Date.now() - (user.last_chat_xp_at || 0) < rule.cooldownMs)
    return { gained: 0, leveledUp: false, user: publicUser(user) };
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
  return { gained, leveledUp: levelOf(user.xp).level > before, user: publicUser(user) };
}
const AUTHOR = `u.id AS author_id, u.username AS author_username, u.nickname AS author_nickname,
  u.avatar_emoji AS author_avatar, u.xp AS author_xp`;
function withAuthor(row) {
  const { author_id, author_username, author_nickname, author_avatar, author_xp, ...rest } = row;
  return { ...rest, author: publicUser({ id: author_id, username: author_username,
    nickname: author_nickname, avatar_emoji: author_avatar, xp: author_xp }) };
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method;
    if (method === "OPTIONS") return new Response(null, { headers: corsHeaders(request) });
    try {
      if (path === "/api/health" && method === "GET")
        return json(request, { ok: true, name: "夜火广场", levels: LEVELS, xpRules: XP_RULES });

      if (path === "/api/register" && method === "POST") {
        const body = await readJson(request);
        const err = validCredentials(body); if (err) return json(request, { error: err }, 400);
        const username = String(body.username).trim();
        if (await env.DB.prepare("SELECT id FROM users WHERE username=?").bind(username).first())
          return json(request, { error: "用户名已被注册" }, 409);
        const salt = randomHex(16);
        const emojis = ["🦊","🐱","🐼","🐰","🦉","🐯","🐸","🦄","🐙","🍑"];
        const result = await env.DB.prepare(
          `INSERT INTO users (username,nickname,avatar_emoji,password_salt,password_hash,created_at)
           VALUES (?,?,?,?,?,?)`).bind(username, username, emojis[Math.floor(Math.random()*emojis.length)],
           salt, await hashPassword(String(body.password), salt), nowIso()).run();
        const user = await env.DB.prepare("SELECT * FROM users WHERE id=?").bind(result.meta.last_row_id).first();
        return json(request, { token: await createSession(env, user.id), user: publicUser(user) }, 201);
      }

      if (path === "/api/login" && method === "POST") {
        const body = await readJson(request);
        const err = validCredentials(body); if (err) return json(request, { error: err }, 400);
        const user = await env.DB.prepare("SELECT * FROM users WHERE username=?")
          .bind(String(body.username).trim()).first();
        const candidate = await hashPassword(String(body.password), user ? user.password_salt : "00".repeat(16));
        if (!user || !timingSafeEqual(candidate, user.password_hash))
          return json(request, { error: "用户名或密码不对" }, 401);
        return json(request, { token: await createSession(env, user.id), user: publicUser(user) });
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
             EXISTS(SELECT 1 FROM likes l WHERE l.post_id=p.id AND l.user_id=?) AS liked
           FROM posts p JOIN users u ON u.id=p.user_id
           WHERE (?=0 OR p.id<?) ORDER BY p.id DESC LIMIT ?`)
          .bind(me ? me.id : -1, before, before, limit + 1).all()).results;
        const hasMore = rows.length > limit;
        return json(request, { posts: rows.slice(0, limit).map(withAuthor), hasMore });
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
          "SELECT id,username,nickname,avatar_emoji,xp,created_at FROM users ORDER BY xp DESC, id ASC LIMIT 20").all()).results;
        return json(request, { users: rows.map(publicUser) });
      }

      const postMatch = path.match(/^\/api\/posts\/(\d+)(\/(comments|like))?$/);
      if (postMatch && method === "GET" && !postMatch[2]) {
        const me = await currentUser(request, env);
        const post = await env.DB.prepare(
          `SELECT p.id,p.title,p.body,p.created_at, ${AUTHOR},
             (SELECT COUNT(*) FROM likes l WHERE l.post_id=p.id) AS like_count,
             EXISTS(SELECT 1 FROM likes l WHERE l.post_id=p.id AND l.user_id=?) AS liked
           FROM posts p JOIN users u ON u.id=p.user_id WHERE p.id=?`)
          .bind(me ? me.id : -1, postMatch[1]).first();
        if (!post) return json(request, { error: "帖子不存在" }, 404);
        const comments = (await env.DB.prepare(
          `SELECT c.id,c.body,c.created_at, ${AUTHOR} FROM comments c
           JOIN users u ON u.id=c.user_id WHERE c.post_id=? ORDER BY c.id ASC LIMIT 200`)
          .bind(postMatch[1]).all()).results;
        return json(request, { post: withAuthor(post), comments: comments.map(withAuthor) });
      }

      // 以下需登录
      const me = await currentUser(request, env);
      if (!me) return json(request, { error: "请先登录" }, 401);

      if (path === "/api/me" && method === "GET") return json(request, { user: publicUser(me) });

      if (path === "/api/me" && method === "PATCH") {
        const body = await readJson(request) || {};
        const nickname = String(body.nickname ?? me.nickname).trim();
        const avatar = String(body.avatar_emoji ?? me.avatar_emoji).trim();
        if (nickname.length < 1 || nickname.length > 20) return json(request, { error: "昵称需 1-20 个字" }, 400);
        if (!/^[\p{Extended_Pictographic}\uFE0F]{1,4}$/u.test(avatar)) return json(request, { error: "头像请选一个 emoji" }, 400);
        await env.DB.prepare("UPDATE users SET nickname=?, avatar_emoji=? WHERE id=?").bind(nickname, avatar, me.id).run();
        me.nickname = nickname; me.avatar_emoji = avatar;
        return json(request, { user: publicUser(me) });
      }

      if (path === "/api/me/posts" && method === "GET") {
        const rows = (await env.DB.prepare(
          `SELECT p.id,p.title,p.body,p.created_at, ${AUTHOR},
             (SELECT COUNT(*) FROM comments c WHERE c.post_id=p.id) AS comment_count,
             (SELECT COUNT(*) FROM likes l WHERE l.post_id=p.id) AS like_count,
             EXISTS(SELECT 1 FROM likes l WHERE l.post_id=p.id AND l.user_id=?) AS liked
           FROM posts p JOIN users u ON u.id=p.user_id WHERE p.user_id=? ORDER BY p.id DESC LIMIT 50`)
          .bind(me.id, me.id).all()).results;
        return json(request, { posts: rows.map(withAuthor) });
      }

      if (path === "/api/posts" && method === "POST") {
        const body = await readJson(request) || {};
        const title = String(body.title || "").trim();
        const text = String(body.body || "").trim();
        if (title.length > 60) return json(request, { error: "标题最多 60 个字" }, 400);
        if (text.length < 1 || text.length > 2000) return json(request, { error: "正文需 1-2000 个字" }, 400);
        const last = await env.DB.prepare("SELECT created_at FROM posts WHERE user_id=? ORDER BY id DESC LIMIT 1").bind(me.id).first();
        if (last && Date.now() - Date.parse(last.created_at) < 10000)
          return json(request, { error: "发帖太快啦，歇 10 秒再发" }, 429);
        const r = await env.DB.prepare("INSERT INTO posts (user_id,title,body,created_at) VALUES (?,?,?,?)")
          .bind(me.id, title, text, nowIso()).run();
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
        }
        const count = await env.DB.prepare("SELECT COUNT(*) AS n FROM likes WHERE post_id=?").bind(postMatch[1]).first();
        return json(request, { liked: !existing, like_count: count.n });
      }

      if (postMatch && !postMatch[2] && method === "DELETE") {
        const post = await env.DB.prepare("SELECT user_id FROM posts WHERE id=?").bind(postMatch[1]).first();
        if (!post) return json(request, { error: "帖子不存在" }, 404);
        if (post.user_id !== me.id) return json(request, { error: "只能删自己的帖子" }, 403);
        await env.DB.batch([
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

      return json(request, { error: "接口不存在" }, 404);
    } catch (e) {
      return json(request, { error: "服务器开小差了，稍后再试" }, 500);
    }
  },
};
