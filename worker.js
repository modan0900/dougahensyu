export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const corsHeaders = {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, X-Target-GPU-URL, ngrok-skip-browser-warning",
    };

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders });
    }

    // 接続テスト用
    if (url.pathname === "/health") {
      return new Response(JSON.stringify({ status: "ok", message: "Router active" }), {
        headers: { "Content-Type": "application/json", ...corsHeaders }
      });
    }

    // 動画編集データの転送中継 (POST)
    const targetUrl = request.headers.get("X-Target-GPU-URL");
    if (!targetUrl) {
      return new Response("Missing X-Target-GPU-URL header", { status: 400, headers: corsHeaders });
    }

    try {
      const proxyReq = new Request(targetUrl, {
        method: "POST",
        headers: {
          "Content-Type": request.headers.get("Content-Type"),
          "ngrok-skip-browser-warning": "true"
        },
        body: request.body,
        redirect: "follow"
      });

      const res = await fetch(proxyReq);
      const resHeaders = new Headers(res.headers);
      Object.entries(corsHeaders).forEach(([k, v]) => resHeaders.set(k, v));

      return new Response(res.body, {
        status: res.status,
        headers: resHeaders
      });
    } catch (err) {
      return new Response("Proxy Error: " + err.message, { status: 502, headers: corsHeaders });
    }
  }
};
