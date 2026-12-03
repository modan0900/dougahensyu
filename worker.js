export default {
  async fetch(request, env, ctx) {
    // CORS（ブラウザからのアクセス許可）対応
    const corsHeaders = {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, X-Target-GPU-URL",
    };

    if (request.method === "OPTIONS") {
      return new Response(null, { headers: corsHeaders });
    }

    if (request.method !== "POST") {
      return new Response("Method Not Allowed", { status: 405, headers: corsHeaders });
    }

    // フロントエンドから指定された転送先GPUサーバーのURLを取得
    const targetGpuUrl = request.headers.get("X-Target-GPU-URL");
    if (!targetGpuUrl) {
      return new Response("Missing X-Target-GPU-URL header", { status: 400, headers: corsHeaders });
    }

    try {
      // リクエストボディ（動画データ）をそのまま外部GPUサーバーへ転送（ストリーム中継）
      const proxyRequest = new Request(targetGpuUrl, {
        method: "POST",
        headers: {
          "Content-Type": request.headers.get("Content-Type"),
          // ngrokの警告画面をスキップするためのヘッダー
          "ngrok-skip-browser-warning": "true"
        },
        body: request.body,
      });

      const response = await fetch(proxyRequest);

      // GPUサーバーからの完成動画レスポンスにCORSヘッダーを付与して返す
      const newHeaders = new Headers(response.headers);
      Object.entries(corsHeaders).forEach(([key, value]) => {
        newHeaders.set(key, value);
      });

      return new Response(response.body, {
        status: response.status,
        headers: newHeaders,
      });
    } catch (err) {
      return new Response("Proxy Error: " + err.message, { status: 502, headers: corsHeaders });
    }
  },
};
