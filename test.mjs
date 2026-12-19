// 本地测试：node:sqlite 模拟 D1，跑通注册→发帖→评论→聊天→点赞→经验
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import worker from "./worker/src/index.js";

const db = new DatabaseSync(":memory:");
db.exec(readFileSync(new URL("./worker/schema.sql", import.meta.url), "utf8"));
function stmt(sql, params = []) {
  return {
    bind: (...p) => stmt(sql, p),
    async first() { return db.prepare(sql).get(...params) ?? null; },
    async all() { return { results: db.prepare(sql).all(...params) }; },
    async run() { const r = db.prepare(sql).run(...params);
      return { meta: { last_row_id: Number(r.lastInsertRowid), changes: r.changes } }; },
    _sql: sql, _params: params,
  };
}
const env = { DB: { prepare: (sql) => stmt(sql),
  async batch(list) { for (const s of list) await s.run(); } } };
const call = async (method, path, body, token) => {
  const res = await worker.fetch(new Request("http://x" + path, {
    method, headers: { "Content-Type": "application/json", Origin: "https://yehuo-square.pages.dev",
      ...(token ? { Authorization: "Bearer " + token } : {}) },
    body: body ? JSON.stringify(body) : undefined }), env);
  return { status: res.status, data: await res.json() };
};
let pass = 0, fail = 0;
const check = (name, cond) => { cond ? pass++ : fail++; console.log(cond ? "✓" : "✗", name); };

const reg = await call("POST", "/api/register", { username: "测试员", password: "password123" });
check("注册 201 + token", reg.status === 201 && !!reg.data.token && reg.data.user.level === 1);
const dup = await call("POST", "/api/register", { username: "测试员", password: "password123" });
check("重名拒绝 409", dup.status === 409);
const bad = await call("POST", "/api/login", { username: "测试员", password: "wrongwrong" });
check("错密码 401", bad.status === 401);
const login = await call("POST", "/api/login", { username: "测试员", password: "password123" });
check("登录成功", login.status === 200);
const tk = login.data.token;
const post = await call("POST", "/api/posts", { title: "第一帖", body: "大家好" }, tk);
check("发帖 +10 经验", post.status === 201 && post.data.gained === 10 && post.data.user.xp === 10);
const feed = await call("GET", "/api/posts", null, tk);
check("帖子流有帖+作者等级", feed.data.posts.length === 1 && feed.data.posts[0].author.level === 1);
const cmt = await call("POST", `/api/posts/${post.data.id}/comments`, { body: "沙发" }, tk);
check("评论 +5 经验", cmt.status === 201 && cmt.data.gained === 5 && cmt.data.user.xp === 15);
const chat1 = await call("POST", "/api/chat", { body: "有人吗" }, tk);
check("聊天 +2 经验", chat1.status === 201 && chat1.data.gained === 2 && chat1.data.user.xp === 17);
// 绕过 2 秒发言间隔测冷却：直接改 last message 时间
db.prepare("UPDATE chat_messages SET created_at='2020-01-01T00:00:00Z'").run();
const chat2 = await call("POST", "/api/chat", { body: "再来一句" }, tk);
check("聊天经验冷却内 +0", chat2.status === 201 && chat2.data.gained === 0);
const like1 = await call("POST", `/api/posts/${post.data.id}/like`, {}, tk);
const like2 = await call("POST", `/api/posts/${post.data.id}/like`, {}, tk);
check("点赞/取消防重复", like1.data.liked === true && like1.data.like_count === 1 &&
  like2.data.liked === false && like2.data.like_count === 0);
const prof = await call("PATCH", "/api/me", { nickname: "夜猫本猫", avatar_emoji: "🐱" }, tk);
check("改昵称头像", prof.data.user.nickname === "夜猫本猫" && prof.data.user.avatar_emoji === "🐱");
// 升级：直接给经验到 19，再评论 +5 跨过 Lv2 门槛 20
db.prepare("UPDATE users SET xp=19").run();
db.prepare("UPDATE comments SET created_at='2020-01-01T00:00:00Z'").run();
const up = await call("POST", `/api/posts/${post.data.id}/comments`, { body: "冲级" }, tk);
check("升级提示 Lv2", up.data.leveledUp === true && up.data.user.level === 2 && up.data.user.title === "冒泡选手");
const rank = await call("GET", "/api/leaderboard");
check("排行榜", rank.data.users.length === 1);
const out = await call("POST", "/api/logout", {}, tk);
const meAfter = await call("GET", "/api/me", null, tk);
check("退出后失效", out.status === 200 && meAfter.status === 401);
const raw = db.prepare("SELECT password_hash FROM users").get();
check("密码落库为哈希", raw.password_hash.length === 64 && !raw.password_hash.includes("password"));

console.log(`\n${pass} 过 / ${fail} 败`);
process.exit(fail ? 1 : 0);
