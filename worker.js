/**
 * Premiere Pro風 NLE 動画編集Webアプリ ＆ Cloudflare Workers 中継ルーター（完全統合版）
 */

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    // CORSヘッダー（外部のCloudflare Pagesやローカルのindex.htmlからの通信も完全許可）
    const corsHeaders = {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
      "Access-Control-Allow-Headers":
        "Content-Type, X-Target-GPU-URL, X-Target-Endpoint, ngrok-skip-browser-warning, Authorization",
      "Access-Control-Expose-Headers":
        "Content-Disposition, Content-Length, Content-Type, X-Worker-Status",
    };

    // 1. プリフライトリクエスト (OPTIONS) の処理
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders });
    }

    // 転送先GPUサーバーURLの取得（ヘッダー または クエリパラメータ ?target=...）
    const rawTargetUrl =
      request.headers.get("X-Target-GPU-URL") || url.searchParams.get("target");
    const targetEndpoint = request.headers.get("X-Target-Endpoint") || "";

    // URLを正規化してエンドポイントを結合するヘルパー関数
    const buildTargetUrl = (baseStr, endpointPath) => {
      let cleaned = baseStr.trim();
      if (!/^https?:\/\//i.test(cleaned)) {
        cleaned = "https://" + cleaned;
      }
      const targetObj = new URL(cleaned);
      if (
        (targetObj.pathname === "/" || targetObj.pathname === "") &&
        endpointPath &&
        endpointPath !== "/"
      ) {
        targetObj.pathname = endpointPath;
      }
      return targetObj.toString();
    };

    // 2. Colabサーバーの死活監視・接続テスト (GET /health または ヘッダー付きGET)
    if (
      request.method === "GET" &&
      (url.pathname === "/health" ||
        url.searchParams.get("action") === "ping" ||
        rawTargetUrl)
    ) {
      if (!rawTargetUrl) {
        return new Response(
          JSON.stringify({
            status: "ok",
            worker: "active",
            message: "Cloudflare Worker Router is running.",
          }),
          {
            status: 200,
            headers: { "Content-Type": "application/json", ...corsHeaders },
          }
        );
      }

      try {
        const pingUrl = buildTargetUrl(rawTargetUrl, "/");
        const resp = await fetch(pingUrl, {
          method: "GET",
          headers: {
            "ngrok-skip-browser-warning": "true",
            Accept: "application/json",
          },
        });
        const text = await resp.text();
        return new Response(text, {
          status: resp.status,
          headers: {
            "Content-Type":
              resp.headers.get("Content-Type") || "application/json",
            ...corsHeaders,
          },
        });
      } catch (err) {
        return new Response(
          JSON.stringify({
            status: "error",
            message: "GPUサーバーへの接続に失敗しました: " + err.message,
          }),
          {
            status: 502,
            headers: { "Content-Type": "application/json", ...corsHeaders },
          }
        );
      }
    }

    // 3. ブラウザで直接アクセスされた場合 (GET /) -> Premiere Pro風 NLE Webアプリ画面を配信
    if (request.method === "GET") {
      return new Response(PORTAL_HTML, {
        status: 200,
        headers: {
          "Content-Type": "text/html;charset=UTF-8",
          ...corsHeaders,
        },
      });
    }

    // 4. 動画編集・書き出しリクエストの中継 (POST)
    if (request.method === "POST") {
      if (!rawTargetUrl) {
        return new Response(
          JSON.stringify({
            error: "Missing X-Target-GPU-URL header",
            message:
              "転送先GPUサーバーURL (Google Colab / ngrok) が指定されていません。",
          }),
          {
            status: 400,
            headers: { "Content-Type": "application/json", ...corsHeaders },
          }
        );
      }

      try {
        const desiredPath =
          targetEndpoint || (url.pathname !== "/" ? url.pathname : "");
        const finalTargetUrl = buildTargetUrl(rawTargetUrl, desiredPath);

        const forwardHeaders = new Headers();
        const contentType = request.headers.get("Content-Type");
        if (contentType) {
          forwardHeaders.set("Content-Type", contentType);
        }
        forwardHeaders.set("ngrok-skip-browser-warning", "true");

        const proxyRequest = new Request(finalTargetUrl, {
          method: "POST",
          headers: forwardHeaders,
          body: request.body,
          redirect: "follow",
        });

        const response = await fetch(proxyRequest);

        const responseHeaders = new Headers(response.headers);
        Object.entries(corsHeaders).forEach(([k, v]) =>
          responseHeaders.set(k, v)
        );
        responseHeaders.set("X-Worker-Status", "proxied");

        return new Response(response.body, {
          status: response.status,
          statusText: response.statusText,
          headers: responseHeaders,
        });
      } catch (err) {
        return new Response(
          JSON.stringify({
            error: "Proxy Error",
            message:
              "GPUサーバーへの転送中にエラーが発生しました: " + err.message,
          }),
          {
            status: 502,
            headers: { "Content-Type": "application/json", ...corsHeaders },
          }
        );
      }
    }

    return new Response("Method Not Allowed", {
      status: 405,
      headers: corsHeaders,
    });
  },
};
