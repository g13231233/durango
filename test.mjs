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
check("注册 201 + token + 启动金币100", reg.status === 201 && !!reg.data.token && reg.data.user.level === 1 && reg.data.user.coins === 100);
const dup = await call("POST", "/api/register", { username: "测试员", password: "password123" });
check("重名拒绝 409", dup.status === 409);
const bad = await call("POST", "/api/login", { username: "测试员", password: "wrongwrong" });
check("错密码 401", bad.status === 401);
const login = await call("POST", "/api/login", { username: "测试员", password: "password123" });
check("登录成功", login.status === 200);
const tk = login.data.token;
const post = await call("POST", "/api/posts", { title: "第一帖", body: "大家好" }, tk);
check("发帖 +10 经验 +20 金币", post.status === 201 && post.data.gained === 10 && post.data.coinsGained === 20 && post.data.coins === 120);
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
const prof = await call("PATCH", "/api/me", { nickname: "夜猫本猫", avatar_style: "c3" }, tk);
check("改昵称+色块头像", prof.data.user.nickname === "夜猫本猫" && prof.data.user.avatar_style === "c3");
// 图片：1x1 JPEG base64
const jpg = "/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////2wBDAf//////////////////////////////////////////////////////////////////////////////////////wAARCAABAAEDASIAAhEBAxEB/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/xAAUAQEAAAAAAAAAAAAAAAAAAAAA/8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAwDAQACEQMRAD8AvwH/2Q==";
const upImg = await call("POST", "/api/images", { data: jpg }, tk);
check("上传图片", upImg.status === 201 && !!upImg.data.id);
const badImg = await call("POST", "/api/images", { data: Buffer.from("not an image").toString("base64") }, tk);
check("假图片拒绝", badImg.status === 400);
db.prepare("UPDATE posts SET created_at='2020-01-01T00:00:00Z'").run();
const imgPost = await call("POST", "/api/posts", { title: "", body: "带图帖", image_ids: [upImg.data.id] }, tk);
check("发带图帖", imgPost.status === 201);
const feed2 = await call("GET", "/api/posts", null, tk);
check("帖子流带图片id", feed2.data.posts[0].image_ids?.[0] === upImg.data.id);
const imgRes = await worker.fetch(new Request("http://x/api/images/" + upImg.data.id), env);
check("图片输出+缓存头", imgRes.status === 200 && imgRes.headers.get("content-type") === "image/jpeg" && (imgRes.headers.get("cache-control")||"").includes("immutable"));
// 照片头像
const avUp = await call("POST", "/api/images", { data: jpg }, tk);
const avSet = await call("POST", "/api/me/avatar", { image_id: avUp.data.id }, tk);
check("设照片头像", avSet.data.user.avatar_image_id === avUp.data.id);
const feed3 = await call("GET", "/api/posts", null, tk);
check("帖子作者带照片头像", feed3.data.posts[0].author.avatar_image_id === avUp.data.id);
const avDel = await call("POST", "/api/me/avatar", { image_id: null }, tk);
check("删头像恢复默认", avDel.data.user.avatar_image_id === null);
// 删帖连图片一起删
const delPost = await call("DELETE", `/api/posts/${imgPost.data.id}`, null, tk);
const imgGone = await worker.fetch(new Request("http://x/api/images/" + upImg.data.id), env);
check("删帖图片一并删", delPost.status === 200 && imgGone.status === 404);
// 升级：直接给经验到 19，再评论 +5 跨过 Lv2 门槛 20
db.prepare("UPDATE users SET xp=19").run();
db.prepare("UPDATE comments SET created_at='2020-01-01T00:00:00Z'").run();
const up = await call("POST", `/api/posts/${post.data.id}/comments`, { body: "冲级" }, tk);
check("升级提示 Lv2", up.data.leveledUp === true && up.data.user.level === 2 && up.data.user.title === "冒泡选手");
const rank = await call("GET", "/api/leaderboard");
check("排行榜", rank.data.users.length === 1);
// 金币经济
const checkin1 = await call("POST", "/api/checkin", {}, tk);
check("签到 +30", checkin1.status === 200 && checkin1.data.reward === 30 && checkin1.data.streak === 1);
const checkin2 = await call("POST", "/api/checkin", {}, tk);
check("重复签到拒绝", checkin2.status === 409);
const shop = await call("GET", "/api/shop", null, tk);
check("商城目录", shop.data.items.length >= 12 && shop.data.coins > 0);
db.prepare("UPDATE users SET coins=coins+500 WHERE username='测试员'").run();
const shop2 = await call("GET", "/api/shop", null, tk);
const buy = await call("POST", "/api/shop/buy", { item_id: "frame-minimal" }, tk);
check("买头像框扣币", buy.status === 200 && buy.data.coins === shop2.data.coins - 200);
check("购买即自动装备", buy.data.equipped === true && buy.data.user.frame_id === "frame-minimal");
const feedAfterBuy = await call("GET", "/api/posts", null, tk);
check("帖子作者带已装备头像框", feedAfterBuy.data.posts.some(p => p.author.frame_id === "frame-minimal"));
const buyDup = await call("POST", "/api/shop/buy", { item_id: "frame-minimal" }, tk);
check("重复购买拒绝", buyDup.status === 409);
const buyPoor = await call("POST", "/api/shop/buy", { item_id: "frame-star" }, tk);
check("金币不够拒绝", buyPoor.status === 400);
const equip = await call("POST", "/api/shop/equip", { category: "frame", item_id: "frame-minimal" }, tk);
check("装备头像框", equip.data.user.frame_id === "frame-minimal");
const selfTip = await call("POST", `/api/posts/${post.data.id}/tip`, { amount: 10 }, tk);
check("给自己打赏拒绝", selfTip.status === 400);
const reg2 = await call("POST", "/api/register", { username: "打赏员", password: "password123" });
const tk2 = reg2.data.token;
const tip = await call("POST", `/api/posts/${post.data.id}/tip`, { amount: 50 }, tk2);
check("打赏转账", tip.status === 200 && tip.data.coins === 50 && tip.data.tip_total === 50 && tip.data.tip_count === 1);
const authorCoins = await call("GET", "/api/me/coins", null, tk);
check("作者收到打赏+流水", authorCoins.data.ledger.some(l => l.kind === "tip_in" && l.delta === 50));
const likeCoin = await call("POST", `/api/posts/${post.data.id}/like`, {}, tk2);
const likeCoin2a = await call("POST", `/api/posts/${post.data.id}/like`, {}, tk2);
const likeCoin2b = await call("POST", `/api/posts/${post.data.id}/like`, {}, tk2);
const authorCoins2 = await call("GET", "/api/me/coins", null, tk);
check("被赞得币只首次", authorCoins2.data.ledger.filter(l => l.kind === "like_received").length === 1);
const badges = await call("GET", "/api/me/badges", null, tk);
check("徽章列表", badges.data.badges.length === 8 && badges.data.badges[0].earned === true);
const pwBad = await call("POST", "/api/me/password", { old_password: "wrongwrong", new_password: "newpassword1" }, tk);
check("改密码原密码错拒绝", pwBad.status === 401);
const pwOk = await call("POST", "/api/me/password", { old_password: "password123", new_password: "newpassword1" }, tk);
check("改密码成功", pwOk.status === 200);
const loginNew = await call("POST", "/api/login", { username: "测试员", password: "newpassword1" });
check("新密码可登录", loginNew.status === 200);
const out = await call("POST", "/api/logout", {}, tk);
const meAfter = await call("GET", "/api/me", null, tk);
check("退出后失效", out.status === 200 && meAfter.status === 401);
const raw = db.prepare("SELECT password_hash FROM users").get();
check("密码落库为哈希", raw.password_hash.length === 64 && !raw.password_hash.includes("password"));


// 管理员后台
const regAdmin = await call("POST", "/api/register", { username: "站长", password: "password123" });
db.prepare("UPDATE users SET role='admin' WHERE username='站长'").run();
const adminLogin = await call("POST", "/api/login", { username: "站长", password: "password123" });
const atk = adminLogin.data.token;
check("管理员 role 返回", adminLogin.data.user.role === "admin");
const forbidden = await call("GET", "/api/admin/overview", null, tk2);
check("普通用户调管理接口 403", forbidden.status === 403);
const ov = await call("GET", "/api/admin/overview", null, atk);
check("后台概览数字", ov.status === 200 && ov.data.stats.users === 3 && ov.data.stats.posts >= 1 && ov.data.stats.coins_total > 0);
const userList = await call("GET", "/api/admin/users?q=" + encodeURIComponent("打赏"), null, atk);
check("后台搜用户", userList.data.users.length === 1 && userList.data.users[0].username === "打赏员");
const targetId = userList.data.users[0].id;
const adj = await call("POST", `/api/admin/users/${targetId}/coins`, { delta: 200, note: "测试奖励" }, atk);
check("管理员加金币", adj.status === 200 && adj.data.coins === userList.data.users[0].coins + 200);
const adjBad = await call("POST", `/api/admin/users/${targetId}/coins`, { delta: -99999 }, atk);
check("扣币超余额拒绝", adjBad.status === 400);
const banSelf = await call("POST", `/api/admin/users/${regAdmin.data.user.id}/ban`, { banned: true }, atk);
check("不能封禁自己", banSelf.status === 400);
const ban = await call("POST", `/api/admin/users/${targetId}/ban`, { banned: true }, atk);
const bannedLogin = await call("POST", "/api/login", { username: "打赏员", password: "password123" });
const bannedMe = await call("GET", "/api/me", null, tk2);
check("封禁后登录被拒+旧token失效", ban.status === 200 && bannedLogin.status === 403 && bannedMe.status === 401);
await call("POST", `/api/admin/users/${targetId}/ban`, { banned: false }, atk);
const unbanLogin = await call("POST", "/api/login", { username: "打赏员", password: "password123" });
check("解封后可登录", unbanLogin.status === 200);
const reset = await call("POST", `/api/admin/users/${targetId}/reset-password`, {}, atk);
const tempLogin = await call("POST", "/api/login", { username: "打赏员", password: reset.data.temp_password });
check("重置密码临时密码可登录", reset.status === 200 && !!reset.data.temp_password && tempLogin.status === 200);
const adminPosts = await call("GET", "/api/admin/posts", null, atk);
check("后台帖子列表", adminPosts.data.posts.length >= 1 && adminPosts.data.posts[0].author.username);
const adminComments = await call("GET", "/api/admin/comments", null, atk);
check("后台评论列表", adminComments.data.comments.length >= 1);
const delCmt = await call("DELETE", `/api/admin/comments/${adminComments.data.comments[0].id}`, null, atk);
check("管理员删评论", delCmt.status === 200);
const delUser = await call("DELETE", `/api/admin/users/${targetId}`, null, atk);
const goneLogin = await call("POST", "/api/login", { username: "打赏员", password: reset.data.temp_password });
check("管理员删用户", delUser.status === 200 && goneLogin.status === 401);
const ov2 = await call("GET", "/api/admin/overview", null, atk);
check("管理日志记录", ov2.data.logs.length >= 5 && ov2.data.logs.some(l => l.action === "delete_user"));

// 在线人数心跳
const pres1 = await call("POST", "/api/presence", { visitor_id: "guest-aaaa1111" });
check("游客心跳在线=1", pres1.status === 200 && pres1.data.online === 1);
const pres2 = await call("POST", "/api/presence", { visitor_id: "guest-bbbb2222" });
check("第二个游客在线=2", pres2.data.online === 2);
const pres3 = await call("POST", "/api/presence", { visitor_id: "guest-aaaa1111" }, atk);
check("登录后同浏览器不重复计数", pres3.data.online === 2);
const presBad = await call("POST", "/api/presence", { visitor_id: "x" });
check("坏 visitor_id 拒绝", presBad.status === 400);
db.prepare("UPDATE presence SET last_seen=? WHERE visitor_key='g:guest-bbbb2222'").run(Date.now() - 180000);
const pres4 = await call("POST", "/api/presence", { visitor_id: "guest-aaaa1111" }, atk);
check("3分钟没心跳自动掉线", pres4.data.online === 1);

console.log(`\n${pass} 过 / ${fail} 败`);
process.exit(fail ? 1 : 0);
