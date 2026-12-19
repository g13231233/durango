// Pages 高级模式（等效 Pages Functions）：
// 浏览器只访问本站域名（chat.daoyidle.com / yehuo-square.pages.dev），
// /api/* 由这里在 Cloudflare 内部转发到后端 Worker，避免国内直连 workers.dev 连不上；
// 其余请求交给静态资源。
const UPSTREAM = "https://yehuo-square-api.wasteland-dulan.workers.dev";

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith("/api/")) {
      return env.ASSETS.fetch(request);
    }
    const headers = new Headers(request.headers);
    headers.delete("host");
    const init = { method: request.method, headers, redirect: "manual" };
    if (request.method !== "GET" && request.method !== "HEAD") {
      init.body = await request.arrayBuffer();
    }
    const upstreamRes = await fetch(UPSTREAM + url.pathname + url.search, init);
    const resHeaders = new Headers(upstreamRes.headers);
    resHeaders.delete("access-control-allow-origin");
    resHeaders.delete("access-control-allow-methods");
    resHeaders.delete("access-control-allow-headers");
    return new Response(upstreamRes.body, {
      status: upstreamRes.status,
      statusText: upstreamRes.statusText,
      headers: resHeaders,
    });
  },
};
