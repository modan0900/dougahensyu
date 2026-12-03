/**
 * Premiere Pro風 動画編集Webアプリ用 Cloudflare Workers 中継ルーター (最新版)
 */

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    // 1. CORS（クロスオリジン）ヘッダー定義
    const origin = request.headers.get("Origin") || "*";
    const RequestHeaders = request.headers.get("Access-Control-Request-Headers");
    const corsHeaders = {
      "Access-Control-Allow-Origin": origin,
      "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
      "Access-Control-Allow-Headers":
        RequestHeaders ||
        "Content-Type, X-Target-GPU-URL, ngrok-skip-browser-warning, Accept, Authorization",
      "Access-Control-Expose-Headers":
        "Content-Disposition, Content-Length, Content-Type, X-Render-Time",
      "Access-Control-Max-Age": "86400",
    };

    // 2. プリフライトリクエスト (OPTIONS) への即時応答
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders });
    }

    // 3. 転送先GPUサーバー (Google Colab / ngrok) URLの取得
    let targetGpuUrl =
      request.headers.get("X-Target-GPU-URL") ||
      url.searchParams.get("target") ||
      url.searchParams.get("gpu_url") ||
      (env && env.DEFAULT_GPU_URL ? env.DEFAULT_GPU_URL : "");

    targetGpuUrl = targetGpuUrl.trim();

    // 4. ブラウザで直接開かれた場合 (GETリクエスト かつ 転送先指定なし)
    if (request.method === "GET" && !targetGpuUrl) {
      if (url.pathname === "/health" || url.searchParams.get("format") === "json") {
        return new Response(
          JSON.stringify({
            status: "ok",
            service: "Pro Video Editor - Cloudflare Workers GPU Router",
            timestamp: new Date().toISOString(),
          }),
          {
            status: 200,
            headers: { "Content-Type": "application/json;charset=UTF-8", ...corsHeaders },
          }
        );
      }

      // ブラウザ確認用のルーターステータス＆疎通テスト画面を返す
      return new Response(getStatusPageHtml(url.origin), {
        status: 200,
        headers: { "Content-Type": "text/html;charset=UTF-8", ...corsHeaders },
      });
    }

    // 5. 転送先URLが未指定の場合のエラーハンドリング
    if (!targetGpuUrl) {
      return new Response(
        JSON.stringify({
          error: "Missing Target GPU URL",
          message:
            "転送先のGoogle Colab (ngrok) URLが指定されていません。X-Target-GPU-URL ヘッダー、または ?target=https://xxxx.ngrok-free.dev クエリパラメータを指定してください。",
        }),
        {
          status: 400,
          headers: { "Content-Type": "application/json;charset=UTF-8", ...corsHeaders },
        }
      );
    }

    // URLのバリデーションとサブパス引き継ぎ
    let parsedTarget;
    try {
      parsedTarget = new URL(targetGpuUrl);
      if (
        url.pathname !== "/" &&
        (parsedTarget.pathname === "/" || parsedTarget.pathname === "")
      ) {
        parsedTarget.pathname = url.pathname;
      }
    } catch (e) {
      return new Response(
        JSON.stringify({
          error: "Invalid Target GPU URL",
          message: `指定された転送先URLの形式が正しくありません: ${targetGpuUrl}`,
        }),
        {
          status: 400,
          headers: { "Content-Type": "application/json;charset=UTF-8", ...corsHeaders },
        }
      );
    }

    // 6. Google Colab (FastAPI / ngrok) へのリクエスト中継処理
    try {
      const forwardHeaders = new Headers();

      const contentType = request.headers.get("Content-Type");
      if (contentType) {
        forwardHeaders.set("Content-Type", contentType);
      }

      const accept = request.headers.get("Accept");
      if (accept) {
        forwardHeaders.set("Accept", accept);
      }

      // ngrok の無料版ブラウザ警告画面を確実にバイパスするヘッダー
      forwardHeaders.set("ngrok-skip-browser-warning", "true");
      forwardHeaders.set("User-Agent", "Cloudflare-Workers-Video-Router/2.0");

      const fetchOptions = {
        method: request.method,
        headers: forwardHeaders,
        redirect: "follow",
      };

      // POST / PUT などの場合はボディ（動画・BGM・編集JSON）をストリーム転送
      if (request.method !== "GET" && request.method !== "HEAD") {
        fetchOptions.body = request.body;
        fetchOptions.duplex = "half";
      }

      const backendResponse = await fetch(parsedTarget.toString(), fetchOptions);

      // バックエンドからのレスポンスヘッダーをコピーし、CORSヘッダーを上書き付与
      const responseHeaders = new Headers(backendResponse.headers);
      Object.entries(corsHeaders).forEach(([key, value]) => {
        responseHeaders.set(key, value);
      });

      return new Response(backendResponse.body, {
        status: backendResponse.status,
        statusText: backendResponse.statusText,
        headers: responseHeaders,
      });
    } catch (err) {
      return new Response(
        JSON.stringify({
          error: "Bad Gateway / GPU Connection Failed",
          message:
            "Google Colab (GPUサーバー) への接続に失敗しました。Colabが起動しているか、ngrokのURLが最新か確認してください。",
          detail: err.message,
          target: parsedTarget.toString(),
        }),
        {
          status: 502,
          headers: { "Content-Type": "application/json;charset=UTF-8", ...corsHeaders },
        }
      );
    }
  },
};

function getStatusPageHtml(workerOrigin) {
  return `<!DOCTYPE html>
<html lang="ja">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>GPU Router Status - Premiere Pro Web Editor</title>
  <script src="https://cdn.tailwindcss.com"></script>
</head>
<body class="bg-zinc-950 text-zinc-200 min-h-screen flex items-center justify-center p-4 font-sans">
  <div class="max-w-lg w-full bg-zinc-900 border border-zinc-800 rounded-xl shadow-2xl p-6 space-y-5">
    <div class="flex items-center justify-between border-b border-zinc-800 pb-4">
      <div class="flex items-center space-x-3">
        <span class="w-3 h-3 rounded-full bg-emerald-400 animate-pulse"></span>
        <h1 class="text-lg font-bold text-white">Cloudflare Workers 中継ルーター稼働中</h1>
      </div>
      <span class="text-xs bg-pink-500/20 text-pink-400 border border-pink-500/30 px-2.5 py-1 rounded-md font-mono">v2.0 NLE Ready</span>
    </div>

    <div class="space-y-2 text-xs text-zinc-400 leading-relaxed">
      <p>このURLは Premiere Pro風 動画編集Webアプリ（<code class="text-zinc-200">index.html</code>）と Google Colab（FastAPI / FFmpeg）を繋ぐ中継ルーターです。</p>
      <div class="bg-zinc-950 p-3 rounded-lg border border-zinc-800 space-y-1 font-mono text-[11px]">
        <div class="text-zinc-500">// エディタに設定するルーターURL:</div>
        <div class="text-pink-400 select-all break-all">${workerOrigin}</div>
      </div>
    </div>

    <div class="space-y-3 bg-zinc-950/60 p-4 rounded-lg border border-zinc-800">
      <label class="block text-xs font-semibold text-zinc-300">Google Colab (ngrok) 疎通テスト</label>
      <div class="flex space-x-2">
        <input type="text" id="testUrl" placeholder="https://xxxx.ngrok-free.dev" 
               class="flex-1 bg-zinc-900 border border-zinc-700 rounded-lg px-3 py-2 text-xs text-white focus:outline-none focus:border-pink-500">
        <button onclick="checkConnection()" id="testBtn"
                class="bg-pink-600 hover:bg-pink-500 text-white text-xs font-bold px-4 py-2 rounded-lg transition">
          接続確認
        </button>
      </div>
      <pre id="testResult" class="hidden text-[11px] font-mono p-3 rounded bg-zinc-900 border border-zinc-800 overflow-x-auto text-emerald-400"></pre>
    </div>
  </div>

  <script>
    async function checkConnection() {
      const target = document.getElementById('testUrl').value.trim();
      const resBox = document.getElementById('testResult');
      const btn = document.getElementById('testBtn');
      if (!target) { alert('ngrokのURLを入力してください'); return; }
      btn.disabled = true;
      btn.textContent = '確認中...';
      resBox.classList.remove('hidden', 'text-red-400', 'text-emerald-400');
      resBox.textContent = 'Connecting via Cloudflare Worker...';
      try {
        const res = await fetch(window.location.origin + '/?target=' + encodeURIComponent(target), {
          method: 'GET',
          headers: { 'X-Target-GPU-URL': target }
        });
        const text = await res.text();
        resBox.classList.add(res.ok ? 'text-emerald-400' : 'text-amber-400');
        resBox.textContent = 'HTTP ' + res.status + ' ' + res.statusText + '\\n' + text.slice(0, 500);
      } catch (e) {
        resBox.classList.add('text-red-400');
        resBox.textContent = 'Error: ' + e.message;
      } finally {
        btn.disabled = false;
        btn.textContent = '接続確認';
      }
    }
  </script>
</body>
</html>`;
}
