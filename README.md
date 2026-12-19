# 夜火广场 🔥

关总的社交小站：发帖、评论、公共聊天室，聊天涨经验升级。2026-12-19 上线。

- 正式地址：https://chat.daoyidle.com （Cloudflare Pages，`frontend/index.html` 单页应用，原生 JS）
- 备用地址：https://yehuo-square.pages.dev
- 后端：Cloudflare Worker + D1（`worker/`）；浏览器只访问本站域名，`/api/*` 由 `frontend/_worker.js`（Pages 高级模式）同域代理转发到后端 Worker，国内直连不用挂 VPN
- GitHub 本仓库只存代码

## 功能
注册/登录/退出、发帖（标题可选）+帖子流加载更多、帖子评论、公共聊天室（4 秒轮询）、
点赞（可取消、防重复）、个人中心（改昵称/emoji 头像、我的帖子）、等级排行榜。

## 等级规则
| 等级 | 累计经验 | 称号 |
|---|---|---|
| Lv.1 | 0 | 新来的 |
| Lv.2 | 20 | 冒泡选手 |
| Lv.3 | 50 | 话痨预备役 |
| Lv.4 | 100 | 夜猫子 |
| Lv.5 | 180 | 气氛组 |
| Lv.6 | 300 | 老熟人 |
| Lv.7 | 500 | 话题制造机 |
| Lv.8 | 800 | 广场红人 |
| Lv.9 | 1200 | 夜火达人 |
| Lv.10 | 1800 | 传奇夜行者 |

经验：发帖 +10（每日上限 50）、评论 +5（每日上限 50）、聊天 +2（30 秒冷却、每日上限 40）。
防刷另有发言间隔：发帖 10 秒、评论 3 秒、聊天 2 秒。

## 安全
密码 PBKDF2-SHA256 加盐哈希（10 万轮）；登录 token 随机 32 字节、库里只存 SHA-256、30 天过期；
CORS 只允许本站域名。

## 部署
- 后端：`worker/schema.sql` 建表（D1 `yehuo-square-db`），Worker 名 `yehuo-square-api`，绑定 D1 为 `DB`。
  有 wrangler 时在 `worker/` 下 `wrangler deploy`。
- 前端：把 `frontend/`（index.html + _worker.js + _routes.json）部署到 Cloudflare Pages 项目 `yehuo-square`（Direct Upload，部署表单需带 `_worker.bundle` 与 `_routes.json`）。
- 域名绑定：阿里云只加一条 CNAME——主机记录 `chat`，记录值 `yehuo-square.pages.dev`；再在 Pages 项目里添加自定义域名 `chat.daoyidle.com`，等状态 active 后 https://chat.daoyidle.com 即可访问（2026-12-19 已绑定生效）。
- 本地测试：`node test.mjs`（node:sqlite 模拟 D1，15 项）。

## 旧页面
仓库原 `index.html`（弹弓锥度配珠计算器）已备份为 `old-index-backup.html`，提交历史也可恢复。
