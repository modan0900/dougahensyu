export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const corsHeaders = {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, X-Target-GPU-URL",
    };

    if (request.method === "OPTIONS") {
      return new Response(null, { headers: corsHeaders });
    }

    // 1. ブラウザでURLに直接アクセスされた場合（GET）は、操作画面（HTML）を返す
    if (request.method === "GET") {
      const html = `<!DOCTYPE html>
<html lang="ja">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>切り抜き動画ジェネレーター（統合版）</title>
    <script src="https://cdn.tailwindcss.com"></script>
</head>
<body class="bg-slate-900 text-slate-100 min-h-screen flex flex-col items-center p-4">
    <div class="w-full max-w-md bg-slate-800 rounded-2xl shadow-xl p-6 space-y-6">
        <div class="text-center space-y-1">
            <h1 class="text-2xl font-bold text-pink-400">切り抜き動画メーカー</h1>
            <p class="text-xs text-slate-400">統合Workers ＆ 外部GPU連携版</p>
        </div>

        <div class="space-y-3 bg-slate-900/60 p-4 rounded-xl border border-slate-700">
            <div class="space-y-1">
                <label class="text-xs font-semibold text-slate-300">転送先GPUサーバーURL (Google Colab / ngrok等)</label>
                <input type="text" id="gpuServerUrl" value="" 
                       placeholder="https://xxxx-xx-xx.ngrok-free.app/process-video"
                       class="w-full bg-slate-950 border border-slate-700 rounded-lg p-2.5 text-xs text-slate-200 focus:outline-none focus:border-pink-500">
                <p class="text-[11px] text-slate-400">※Colab起動時に発行されたURLを入力</p>
            </div>
        </div>

        <div class="space-y-2">
            <label class="text-sm font-semibold text-slate-300">動画ファイル（画面録画など）</label>
            <input type="file" id="videoFile" accept="video/*" 
                   class="w-full text-sm text-slate-400 file:mr-4 file:py-2.5 file:px-4 file:rounded-lg file:border-0 file:text-sm file:font-semibold file:bg-pink-500 file:text-white hover:file:bg-pink-600 cursor-pointer">
        </div>

        <div class="space-y-3 bg-slate-900/50 p-4 rounded-xl border border-slate-700/50">
            <div class="flex items-center justify-between">
                <span class="text-sm font-medium">ジェットカット（無音自動削除）</span>
                <input type="checkbox" id="doJetcut" checked class="w-5 h-5 accent-pink-500 rounded">
            </div>
            <div class="flex items-center justify-between">
                <span class="text-sm font-medium">自動テロップ（けいふぉんと）</span>
                <input type="checkbox" id="doSubtitle" checked class="w-5 h-5 accent-pink-500 rounded">
            </div>
            <div class="flex items-center justify-between pt-2 border-t border-slate-800">
                <span class="text-sm font-medium">テロップ文字色</span>
                <select id="fontColor" class="bg-slate-950 border border-slate-700 rounded-lg px-3 py-1.5 text-xs text-slate-200">
                    <option value="pink" selected>ピンク（黒縁）</option>
                    <option value="white">ホワイト（黒縁）</option>
                    <option value="yellow">イエロー（黒縁）</option>
                </select>
            </div>
        </div>

        <button onclick="routeAndProcess()" id="submitBtn" 
                class="w-full bg-pink-500 hover:bg-pink-600 text-white font-bold py-3.5 rounded-xl transition duration-200 shadow-lg shadow-pink-500/20">
            動画を作成する
        </button>

        <div id="status" class="hidden space-y-2 text-center bg-slate-900/80 p-3 rounded-lg">
            <div class="animate-spin inline-block w-5 h-5 border-2 border-pink-400 border-t-transparent rounded-full"></div>
            <p class="text-xs text-slate-300" id="statusText">GPUサーバーへ送信中...</p>
        </div>

        <div id="resultContainer" class="hidden space-y-4 pt-4 border-t border-slate-700">
            <p class="text-sm font-semibold text-green-400 text-center">処理が完了しました！</p>
            <video id="previewVideo" controls class="w-full rounded-lg bg-black max-h-80"></video>
            <a id="downloadLink" href="#" download="output_clipped.mp4" 
               class="block text-center bg-green-600 hover:bg-green-700 text-white font-bold py-3 rounded-xl transition duration-200">
                完成動画を保存（ダウンロード）
            </a>
        </div>
    </div>

    <script>
        window.addEventListener('DOMContentLoaded', () => {
            const savedGpu = localStorage.getItem('gpu_server_url');
            if (savedGpu) document.getElementById('gpuServerUrl').value = savedGpu;
        });

        async function routeAndProcess() {
            const fileInput = document.getElementById('videoFile');
            const gpuServerUrl = document.getElementById('gpuServerUrl').value.trim();
            const doJetcut = document.getElementById('doJetcut').checked;
            const doSubtitle = document.getElementById('doSubtitle').checked;
            const fontColor = document.getElementById('fontColor').value;

            const submitBtn = document.getElementById('submitBtn');
            const statusDiv = document.getElementById('status');
            const statusText = document.getElementById('statusText');
            const resultContainer = document.getElementById('resultContainer');
            const previewVideo = document.getElementById('previewVideo');
            const downloadLink = document.getElementById('downloadLink');

            if (!gpuServerUrl) {
                alert('転送先GPUサーバーURLを入力してください。');
                return;
            }
            if (fileInput.files.length === 0) {
                alert('動画ファイルを選択してください。');
                return;
            }

            localStorage.setItem('gpu_server_url', gpuServerUrl);

            const formData = new FormData();
            formData.append('file', fileInput.files[0]);
            formData.append('do_jetcut', doJetcut);
            formData.append('do_subtitle', doSubtitle);
            formData.append('font_color', fontColor);

            submitBtn.disabled = true;
            submitBtn.classList.add('opacity-50');
            statusDiv.classList.remove('hidden');
            resultContainer.classList.add('hidden');
            statusText.textContent = 'GPUサーバーへ動画データを転送中...';

            try {
                // 自分自身のWorkers（このファイル）のPOSTエンドポイントに送る
                const response = await fetch(window.location.href, {
                    method: 'POST',
                    headers: {
                        'X-Target-GPU-URL': gpuServerUrl
                    },
                    body: formData
                });

                if (!response.ok) {
                    const errText = await response.text();
                    throw new Error(\`サーバーエラー (\${response.status}): \${errText}\`);
                }

                statusText.textContent = '完成動画を受信中...';
                const blob = await response.blob();
                const videoUrl = URL.createObjectURL(blob);
                
                previewVideo.src = videoUrl;
                downloadLink.href = videoUrl;
                resultContainer.classList.remove('hidden');
            } catch (error) {
                alert('エラーが発生しました:\\n' + error.message);
            } finally {
                submitBtn.disabled = false;
                submitBtn.classList.remove('opacity-50');
                statusDiv.classList.add('hidden');
            }
        }
    </script>
</body>
</html>`;

      return new Response(html, {
        headers: { "Content-Type": "text/html;charset=UTF-8", ...corsHeaders }
      });
    }

    // 2. 動画データが送られてきた場合（POST）は、指定されたGPUサーバーへ中継する
    if (request.method === "POST") {
      const targetGpuUrl = request.headers.get("X-Target-GPU-URL");
      if (!targetGpuUrl) {
        return new Response("Missing X-Target-GPU-URL header", { status: 400, headers: corsHeaders });
      }

      try {
        const proxyRequest = new Request(targetGpuUrl, {
          method: "POST",
          headers: {
            "Content-Type": request.headers.get("Content-Type"),
            "ngrok-skip-browser-warning": "true"
          },
          body: request.body,
        });

        const response = await fetch(proxyRequest);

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
    }

    return new Response("Method Not Allowed", { status: 405, headers: corsHeaders });
  },
};
