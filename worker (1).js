/**
 * Premiere Pro風 NLE 動画編集Webアプリ ＆ Cloudflare Workers 中継ルーター（完全統合版）
 *
 * 【機能】
 * 1. GET /           : Premiere Pro風 4ペイン動画編集Webアプリ（HTML/JS）を直接配信
 * 2. GET /health     : X-Target-GPU-URL で指定されたGoogle Colab (FastAPI/ngrok) の稼働確認を中継
 * 3. POST /*         : 動画・BGM・タイムライン編集データ(JSON)をGoogle Colabへストリーミング中継
 *                      （外部の index.html から中継ルーターとして呼び出された場合もCORS完全対応）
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
      // もし転送先URLがルート("/")のみで、リクエスト側にパス(/process-video や /transcribe 等)がある場合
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

    // 4. 動画編集・書き出し・AI文字起こしリクエストの中継 (POST)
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

        // リクエストヘッダーの引き継ぎ（Content-Typeのboundaryを維持）
        const forwardHeaders = new Headers();
        const contentType = request.headers.get("Content-Type");
        if (contentType) {
          forwardHeaders.set("Content-Type", contentType);
        }
        forwardHeaders.set("ngrok-skip-browser-warning", "true");

        // 大容量の動画・音声マルチパートデータをストリームのまま転送
        const proxyRequest = new Request(finalTargetUrl, {
          method: "POST",
          headers: forwardHeaders,
          body: request.body,
          redirect: "follow",
        });

        const response = await fetch(proxyRequest);

        // GPUサーバーからのレスポンスヘッダーをコピーし、CORSヘッダーを付与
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

// ============================================================================
// Premiere Pro風 NLE 動画編集フロントエンド HTML (GETアクセス時に配信)
// ============================================================================
const PORTAL_HTML = `<!DOCTYPE html>
<html lang="ja">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Premiere Clipper Pro - Cloud NLE</title>
  <script src="https://cdn.tailwindcss.com"></script>
  <style>
    :root {
      --bg-darkest: #121316;
      --bg-panel: #1d1f24;
      --bg-header: #262930;
      --border-col: #32363f;
      --accent-blue: #3b82f6;
      --accent-pink: #ec4899;
    }
    body { background: var(--bg-darkest); color: #e2e8f0; font-family: 'Hiragino Kaku Gothic ProN', 'Meiryo', sans-serif; user-select: none; overflow: hidden; }
    ::-webkit-scrollbar { width: 6px; height: 6px; }
    ::-webkit-scrollbar-track { background: #15171b; }
    ::-webkit-scrollbar-thumb { background: #3b404c; border-radius: 3px; }
    .panel { background: var(--bg-panel); border: 1px solid var(--border-col); }
    .panel-header { background: var(--bg-header); border-bottom: 1px solid var(--border-col); font-size: 11px; font-weight: 700; letter-spacing: 0.03em; }
    .clip-v1 { background: linear-gradient(180deg, #2563eb 0%, #1d4ed8 100%); border: 1px solid #60a5fa; }
    .clip-t1 { background: linear-gradient(180deg, #db2777 0%, #be185d 100%); border: 1px solid #f472b6; }
    .clip-a1 { background: linear-gradient(180deg, #059669 0%, #047857 100%); border: 1px solid #34d399; }
    .clip-a2 { background: linear-gradient(180deg, #7c3aed 0%, #6d28d9 100%); border: 1px solid #a78bfa; }
    .clip-selected { outline: 2px solid #facc15 !important; z-index: 20; }
  </style>
</head>
<body class="h-screen w-screen flex flex-col text-xs">

  <!-- トップメニューバー -->
  <header class="h-10 bg-[#181a1f] border-b border-[#32363f] px-3 flex items-center justify-between shrink-0">
    <div class="flex items-center space-x-4">
      <div class="flex items-center space-x-2">
        <span class="bg-pink-600 text-white font-black px-1.5 py-0.5 rounded text-[11px]">Pr</span>
        <span class="font-bold text-slate-100 text-sm">Premiere Clipper Pro</span>
        <span class="text-[10px] bg-slate-800 text-slate-400 px-2 py-0.5 rounded border border-slate-700">Cloudflare Worker 統合版</span>
      </div>
      <div class="hidden md:flex items-center space-x-2 text-[11px] text-slate-400">
        <span>シーケンス:</span>
        <select id="aspectSelect" onchange="changeAspect()" class="bg-[#262930] border border-slate-700 rounded px-2 py-0.5 text-slate-200">
          <option value="9:16" selected>9:16 ショート縦型 (1080x1920)</option>
          <option value="16:9">16:9 横型ワイド (1920x1080)</option>
        </select>
      </div>
    </div>

    <!-- Colab / GPU サーバー設定 & 書き出しボタン -->
    <div class="flex items-center space-x-2">
      <div class="flex items-center bg-[#121316] border border-slate-700 rounded px-2 py-1 space-x-1.5">
        <span id="connDot" class="w-2 h-2 rounded-full bg-amber-400"></span>
        <input id="gpuServerUrl" type="text" placeholder="Colab URL (https://xxxx.ngrok-free.dev)"
               class="bg-transparent text-[11px] text-slate-200 w-52 focus:outline-none" />
        <button onclick="testConnection()" class="text-[10px] bg-slate-800 hover:bg-slate-700 px-1.5 py-0.5 rounded text-slate-300">接続確認</button>
      </div>
      <button onclick="exportBrowserWebM()" class="bg-slate-700 hover:bg-slate-600 text-white font-semibold px-3 py-1.5 rounded text-[11px] transition">
        ブラウザ即時書き出し
      </button>
      <button onclick="exportViaColab()" id="colabExportBtn" class="bg-gradient-to-r from-pink-600 to-blue-600 hover:opacity-90 text-white font-bold px-3.5 py-1.5 rounded text-[11px] shadow transition">
        Colab GPUで書き出し (MP4)
      </button>
    </div>
  </header>

  <!-- 上段 3ペイン (Project Bin / Program Monitor / Inspector) -->
  <div class="flex-1 flex min-h-0">

    <!-- 1. 左ペイン: Project (素材ビン) -->
    <aside class="w-64 panel flex flex-col shrink-0">
      <div class="panel-header px-3 py-1.5 flex justify-between items-center">
        <span>PROJECT: 素材メディア</span>
        <span id="mediaCount" class="text-[10px] text-slate-400">0 items</span>
      </div>
      <div class="p-2.5 space-y-2 border-b border-[#32363f]">
        <label class="block w-full bg-blue-600/20 hover:bg-blue-600/30 border border-blue-500/40 text-blue-300 text-center py-1.5 rounded cursor-pointer font-semibold transition">
          ＋ メイン動画を追加 (V1)
          <input type="file" id="videoInput" accept="video/*" class="hidden" onchange="loadVideoFile(event)" />
        </label>
        <label class="block w-full bg-purple-600/20 hover:bg-purple-600/30 border border-purple-500/40 text-purple-300 text-center py-1.5 rounded cursor-pointer font-semibold transition">
          ＋ BGM音声を追加 (A2)
          <input type="file" id="bgmInput" accept="audio/*" class="hidden" onchange="loadBgmFile(event)" />
        </label>
      </div>
      <div class="flex-1 overflow-y-auto p-2 space-y-1.5 text-[11px]" id="projectBinList">
        <div class="text-slate-500 text-center py-8">動画とBGMを読み込んでください</div>
      </div>
    </aside>

    <!-- 2. 中央ペイン: Program Monitor (プレビュー画面) -->
    <main class="flex-1 panel flex flex-col min-w-0">
      <div class="panel-header px-3 py-1.5 flex justify-between items-center">
        <span>PROGRAM: シーケンスプレビュー</span>
        <span id="timecodeDisplay" class="font-mono text-blue-400 text-xs">00:00:00.00 / 00:00:00.00</span>
      </div>

      <!-- Canvas 合成モニター -->
      <div class="flex-1 bg-[#0b0c0e] flex items-center justify-center p-2 relative overflow-hidden">
        <canvas id="previewCanvas" width="540" height="960" class="max-h-full max-w-full bg-black shadow-2xl border border-slate-800"></canvas>
        <!-- 非表示のソース要素 -->
        <video id="hiddenVideo" class="hidden" playsinline crossorigin="anonymous"></video>
        <audio id="hiddenBgm" class="hidden" crossorigin="anonymous"></audio>
      </div>

      <!-- トランスポート・操作バー -->
      <div class="h-11 bg-[#181a1f] border-t border-[#32363f] px-4 flex items-center justify-between">
        <div class="flex items-center space-x-2">
          <button onclick="seekTo(0)" class="px-2 py-1 bg-slate-800 hover:bg-slate-700 rounded" title="先頭へ">⏮</button>
          <button onclick="stepFrame(-1/30)" class="px-2 py-1 bg-slate-800 hover:bg-slate-700 rounded" title="1フレーム戻る">◀|</button>
          <button onclick="togglePlay()" id="playBtn" class="px-4 py-1 bg-blue-600 hover:bg-blue-500 text-white font-bold rounded">▶ 再生</button>
          <button onclick="stepFrame(1/30)" class="px-2 py-1 bg-slate-800 hover:bg-slate-700 rounded" title="1フレーム進む">|▶</button>
        </div>
        <div class="flex items-center space-x-2">
          <button onclick="splitClipAtPlayhead()" class="px-2.5 py-1 bg-amber-600/20 hover:bg-amber-600/30 border border-amber-500/40 text-amber-300 rounded font-semibold" title="ショートカット: C">
            ✂ レーザー分割 (C)
          </button>
          <button onclick="deleteSelectedItem()" class="px-2.5 py-1 bg-red-600/20 hover:bg-red-600/30 border border-red-500/40 text-red-300 rounded font-semibold">
            🗑 選択削除 (リップル)
          </button>
          <button onclick="addSubtitleAtPlayhead()" class="px-2.5 py-1 bg-pink-600/20 hover:bg-pink-600/30 border border-pink-500/40 text-pink-300 rounded font-semibold">
            ＋ テロップ追加
          </button>
        </div>
      </div>
    </main>

    <!-- 3. 右ペイン: Essential Graphics & Sound (インスペクター) -->
    <aside class="w-72 panel flex flex-col shrink-0">
      <div class="panel-header px-3 py-1.5">INSPECTOR: テロップ・音声・AI設定</div>
      <div class="flex-1 overflow-y-auto p-3 space-y-4">

        <!-- テロップ編集 (Essential Graphics) -->
        <div class="space-y-2 bg-[#15171c] p-2.5 rounded border border-slate-800">
          <div class="font-bold text-pink-400 flex justify-between">
            <span>ESSENTIAL GRAPHICS (T1)</span>
            <span id="selectedSubLabel" class="text-[10px] text-slate-400">未選択</span>
          </div>
          <input id="subTextInput" type="text" placeholder="テロップ文字を入力..."
                 oninput="updateSelectedSubtitle()"
                 class="w-full bg-[#0e1013] border border-slate-700 rounded px-2 py-1.5 text-slate-100 focus:outline-none focus:border-pink-500" />
          <div class="grid grid-cols-2 gap-2">
            <div>
              <label class="text-[10px] text-slate-400">カラープリセット</label>
              <select id="subColorSelect" onchange="updateSelectedSubtitle()" class="w-full bg-[#0e1013] border border-slate-700 rounded p-1 text-slate-200">
                <option value="#ff4da6">けいふぉんとピンク</option>
                <option value="#facc15">強調イエロー</option>
                <option value="#ffffff">純白ホワイト</option>
                <option value="#38bdf8">ツッコミ水色</option>
              </select>
            </div>
            <div>
              <label class="text-[10px] text-slate-400">サイズ / 高さ(%)</label>
              <div class="flex space-x-1">
                <input id="subSizeInput" type="number" value="44" min="18" max="96" onchange="updateSelectedSubtitle()" class="w-1/2 bg-[#0e1013] border border-slate-700 rounded p-1 text-center" />
                <input id="subYInput" type="number" value="82" min="10" max="95" onchange="updateSelectedSubtitle()" class="w-1/2 bg-[#0e1013] border border-slate-700 rounded p-1 text-center" />
              </div>
            </div>
          </div>
        </div>

        <!-- オーディオミキサー (Essential Sound) -->
        <div class="space-y-2 bg-[#15171c] p-2.5 rounded border border-slate-800">
          <div class="font-bold text-emerald-400">ESSENTIAL SOUND (A1 / A2)</div>
          <div>
            <div class="flex justify-between text-[11px]">
              <span>メイン動画音量 (A1)</span>
              <span id="mainVolLabel">100%</span>
            </div>
            <input id="mainVolSlider" type="range" min="0" max="1.5" step="0.05" value="1" oninput="updateAudioMix()" class="w-full accent-emerald-500" />
          </div>
          <div>
            <div class="flex justify-between text-[11px]">
              <span>BGM音量バランス (A2)</span>
              <span id="bgmVolLabel">25%</span>
            </div>
            <input id="bgmVolSlider" type="range" min="0" max="1" step="0.05" value="0.25" oninput="updateAudioMix()" class="w-full accent-purple-500" />
          </div>
        </div>

        <!-- Colab AI 自動処理オプション -->
        <div class="space-y-2 bg-[#15171c] p-2.5 rounded border border-slate-800">
          <div class="font-bold text-blue-400">COLAB GPU AIオプション</div>
          <label class="flex items-center justify-between cursor-pointer">
            <span>ジェットカット (無音自動削除)</span>
            <input type="checkbox" id="doJetcut" class="accent-pink-500 w-4 h-4" />
          </label>
          <label class="flex items-center justify-between cursor-pointer">
            <span>Whisper AI 自動文字起こしを追加</span>
            <input type="checkbox" id="doSubtitle" checked class="accent-pink-500 w-4 h-4" />
          </label>
          <p class="text-[10px] text-slate-400 leading-relaxed">
            ※タイムラインで手動配置したカット区間・テロップ・BGM設定も同時にColabへ送信されます。
          </p>
        </div>

        <!-- ステータスメッセージ -->
        <div id="statusBox" class="hidden bg-blue-950/60 border border-blue-500/40 text-blue-200 p-2.5 rounded text-[11px] space-y-1">
          <div class="font-bold" id="statusTitle">処理中...</div>
          <div id="statusMsg" class="text-[10px] text-blue-300">サーバーと通信しています</div>
        </div>
      </div>
    </aside>
  </div>

  <!-- 下段: マルチトラックタイムライン & オーディオメーター -->
  <section class="h-60 panel flex shrink-0">
    <div class="flex-1 flex flex-col min-w-0">
      <div class="panel-header px-3 py-1 flex justify-between items-center">
        <span>TIMELINE: マルチトラック (T1 / V1 / A1 / A2) — ルーラーをクリックでシーク</span>
        <span class="text-[10px] text-slate-400">ショートカット: [Space] 再生/停止 | [C] 再生ヘッドで分割 | [Delete] 選択削除</span>
      </div>

      <div class="flex-1 flex min-h-0 relative">
        <!-- トラックヘッダー -->
        <div class="w-28 bg-[#181a1f] border-r border-[#32363f] flex flex-col text-[11px] shrink-0">
          <div class="h-6 border-b border-[#32363f] px-2 flex items-center text-slate-500">Time</div>
          <div class="h-11 border-b border-[#32363f] px-2 flex items-center font-bold text-pink-400">T1 テロップ</div>
          <div class="h-12 border-b border-[#32363f] px-2 flex items-center font-bold text-blue-400">V1 映像</div>
          <div class="h-11 border-b border-[#32363f] px-2 flex items-center font-bold text-emerald-400">A1 主音声</div>
          <div class="h-11 px-2 flex items-center font-bold text-purple-400">A2 BGM</div>
        </div>

        <!-- トラックレーン群 -->
        <div class="flex-1 bg-[#14161a] relative overflow-hidden" id="timelineArea" onmousedown="seekByTimelineClick(event)">
          <!-- 時間ルーラー -->
          <div class="h-6 border-b border-[#32363f] bg-[#191c22] relative" id="rulerTrack"></div>
          <!-- T1: テロップトラック -->
          <div class="h-11 border-b border-[#262930] relative" id="trackT1"></div>
          <!-- V1: ビデオトラック -->
          <div class="h-12 border-b border-[#262930] relative" id="trackV1"></div>
          <!-- A1: オーディオトラック -->
          <div class="h-11 border-b border-[#262930] relative" id="trackA1"></div>
          <!-- A2: BGMトラック -->
          <div class="h-11 relative" id="trackA2"></div>

          <!-- 再生ヘッド (Playhead) -->
          <div id="playheadLine" class="absolute top-0 bottom-0 w-0.5 bg-red-500 pointer-events-none z-30" style="left: 0%;">
            <div class="w-3 h-3 -ml-[5px] bg-red-500 rotate-45"></div>
          </div>
        </div>
      </div>
    </div>

    <!-- 右端: オーディオレベルメーター -->
    <div class="w-14 bg-[#15171c] border-l border-[#32363f] flex flex-col items-center p-2 shrink-0">
      <span class="text-[9px] text-slate-400 font-bold mb-1">dB</span>
      <div class="flex-1 w-full flex justify-center space-x-1.5 bg-[#0d0e11] p-1.5 rounded border border-slate-800">
        <div class="w-2.5 h-full bg-slate-900 flex flex-col justify-end overflow-hidden rounded-sm">
          <div id="meterL" class="w-full bg-gradient-to-t from-emerald-500 via-yellow-400 to-red-500 transition-all duration-75" style="height: 5%;"></div>
        </div>
        <div class="w-2.5 h-full bg-slate-900 flex flex-col justify-end overflow-hidden rounded-sm">
          <div id="meterR" class="w-full bg-gradient-to-t from-emerald-500 via-yellow-400 to-red-500 transition-all duration-75" style="height: 5%;"></div>
        </div>
      </div>
      <span class="text-[9px] text-slate-500 mt-1">L / R</span>
    </div>
  </section>

  <script>
    // --- 状態管理 ---
    const videoEl = document.getElementById('hiddenVideo');
    const bgmEl = document.getElementById('hiddenBgm');
    const canvas = document.getElementById('previewCanvas');
    const ctx = canvas.getContext('2d');

    let rawVideoFile = null;
    let rawBgmFile = null;
    let totalDuration = 15; // 初期デフォルト尺
    let isPlaying = false;

    // V1 カットセグメント配列 [{ id, start, end }]
    let videoSegments = [];
    // T1 テロップ配列 [{ id, start, end, text, color, size, y }]
    let subtitles = [
      { id: 'sub-1', start: 0.5, end: 4.0, text: 'Premiere風 手動カット＆テロップ編集', color: '#ff4da6', size: 42, y: 82 }
    ];
    let selectedItem = { type: 'sub', id: 'sub-1' };

    window.addEventListener('DOMContentLoaded', () => {
      const savedUrl = localStorage.getItem('gpu_server_url');
      if (savedUrl) document.getElementById('gpuServerUrl').value = savedUrl;
      renderTimeline();
      selectItem('sub', 'sub-1');
      requestAnimationFrame(renderLoop);
    });

    // キーボードショートカット (Space: 再生/停止, C: 分割, Delete: 削除)
    window.addEventListener('keydown', (e) => {
      if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') return;
      if (e.code === 'Space') { e.preventDefault(); togglePlay(); }
      if (e.key === 'c' || e.key === 'C') { e.preventDefault(); splitClipAtPlayhead(); }
      if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); deleteSelectedItem(); }
    });

    function changeAspect() {
      const val = document.getElementById('aspectSelect').value;
      if (val === '9:16') { canvas.width = 540; canvas.height = 960; }
      else { canvas.width = 960; canvas.height = 540; }
    }

    function loadVideoFile(e) {
      const file = e.target.files[0];
      if (!file) return;
      rawVideoFile = file;
      videoEl.src = URL.createObjectURL(file);
      videoEl.onloadedmetadata = () => {
        totalDuration = Math.max(1, videoEl.duration);
        videoSegments = [{ id: 'seg-' + Date.now(), start: 0, end: totalDuration }];
        updateProjectBin();
        renderTimeline();
      };
    }

    function loadBgmFile(e) {
      const file = e.target.files[0];
      if (!file) return;
      rawBgmFile = file;
      bgmEl.src = URL.createObjectURL(file);
      updateProjectBin();
      renderTimeline();
    }

    function updateProjectBin() {
      const bin = document.getElementById('projectBinList');
      const items = [];
      if (rawVideoFile) items.push(`<div class="p-1.5 bg-blue-950/40 border border-blue-800/50 rounded flex justify-between"><span>🎬 ${rawVideoFile.name}</span><span class="text-slate-400">${totalDuration.toFixed(1)}s</span></div>`);
      if (rawBgmFile) items.push(`<div class="p-1.5 bg-purple-950/40 border border-purple-800/50 rounded flex justify-between"><span>🎵 ${rawBgmFile.name}</span><span class="text-slate-400">BGM</span></div>`);
      subtitles.forEach(s => items.push(`<div onclick="selectItem('sub','${s.id}')" class="p-1.5 bg-pink-950/30 border border-pink-800/40 rounded cursor-pointer truncate">💬 ${s.text}</div>`));
      bin.innerHTML = items.join('');
      document.getElementById('mediaCount').textContent = items.length + ' items';
    }

    function togglePlay() {
      if (!rawVideoFile) { alert('先に左上の「＋ メイン動画を追加 (V1)」から動画を読み込んでください。'); return; }
      if (videoEl.paused) {
        videoEl.play();
        if (rawBgmFile) { bgmEl.currentTime = videoEl.currentTime; bgmEl.play(); }
        isPlaying = true;
        document.getElementById('playBtn').textContent = '⏸ 停止';
      } else {
        videoEl.pause();
        bgmEl.pause();
        isPlaying = false;
        document.getElementById('playBtn').textContent = '▶ 再生';
      }
    }

    function seekTo(sec) {
      const clamped = Math.max(0, Math.min(totalDuration, sec));
      videoEl.currentTime = clamped;
      if (rawBgmFile) bgmEl.currentTime = clamped;
    }

    function stepFrame(delta) {
      videoEl.pause(); bgmEl.pause(); isPlaying = false;
      document.getElementById('playBtn').textContent = '▶ 再生';
      seekTo((videoEl.currentTime || 0) + delta);
    }

    function seekByTimelineClick(e) {
      const rect = document.getElementById('timelineArea').getBoundingClientRect();
      const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
      seekTo(ratio * totalDuration);
    }

    // レーザー分割 (Cキー)
    function splitClipAtPlayhead() {
      const t = videoEl.currentTime || 0;
      const idx = videoSegments.findIndex(seg => t > seg.start + 0.15 && t < seg.end - 0.15);
      if (idx === -1) return;
      const target = videoSegments[idx];
      const leftSeg = { id: 'seg-' + Date.now() + 'a', start: target.start, end: t };
      const rightSeg = { id: 'seg-' + Date.now() + 'b', start: t, end: target.end };
      videoSegments.splice(idx, 1, leftSeg, rightSeg);
      selectItem('seg', rightSeg.id);
      renderTimeline();
    }

    // 選択アイテムの削除
    function deleteSelectedItem() {
      if (!selectedItem) return;
      if (selectedItem.type === 'sub') {
        subtitles = subtitles.filter(s => s.id !== selectedItem.id);
      } else if (selectedItem.type === 'seg') {
        if (videoSegments.length <= 1) { alert('最後の1クリップは削除できません。分割してから不要部分を選択してください。'); return; }
        videoSegments = videoSegments.filter(s => s.id !== selectedItem.id);
      }
      selectedItem = null;
      updateProjectBin();
      renderTimeline();
    }

    // 再生ヘッド位置にテロップ追加
    function addSubtitleAtPlayhead() {
      const t = videoEl.currentTime || 0;
      const newSub = {
        id: 'sub-' + Date.now(),
        start: t,
        end: Math.min(totalDuration, t + 3.0),
        text: '新規テロップ',
        color: '#ff4da6',
        size: 44,
        y: 82
      };
      subtitles.push(newSub);
      selectItem('sub', newSub.id);
      updateProjectBin();
      renderTimeline();
    }

    function selectItem(type, id) {
      selectedItem = { type, id };
      if (type === 'sub') {
        const sub = subtitles.find(s => s.id === id);
        if (sub) {
          document.getElementById('selectedSubLabel').textContent = `${sub.start.toFixed(1)}s - ${sub.end.toFixed(1)}s`;
          document.getElementById('subTextInput').value = sub.text;
          document.getElementById('subColorSelect').value = sub.color;
          document.getElementById('subSizeInput').value = sub.size;
          document.getElementById('subYInput').value = sub.y;
        }
      }
      renderTimeline();
    }

    function updateSelectedSubtitle() {
      if (!selectedItem || selectedItem.type !== 'sub') return;
      const sub = subtitles.find(s => s.id === selectedItem.id);
      if (!sub) return;
      sub.text = document.getElementById('subTextInput').value;
      sub.color = document.getElementById('subColorSelect').value;
      sub.size = Number(document.getElementById('subSizeInput').value) || 44;
      sub.y = Number(document.getElementById('subYInput').value) || 82;
      updateProjectBin();
      renderTimeline();
    }

    function updateAudioMix() {
      const mainVol = Number(document.getElementById('mainVolSlider').value);
      const bgmVol = Number(document.getElementById('bgmVolSlider').value);
      videoEl.volume = Math.min(1, mainVol);
      bgmEl.volume = Math.min(1, bgmVol);
      document.getElementById('mainVolLabel').textContent = Math.round(mainVol * 100) + '%';
      document.getElementById('bgmVolLabel').textContent = Math.round(bgmVol * 100) + '%';
    }

    // タイムライン描画
    function renderTimeline() {
      const t1 = document.getElementById('trackT1');
      const v1 = document.getElementById('trackV1');
      const a1 = document.getElementById('trackA1');
      const a2 = document.getElementById('trackA2');

      t1.innerHTML = subtitles.map(s => {
        const left = (s.start / totalDuration) * 100;
        const width = Math.max(2, ((s.end - s.start) / totalDuration) * 100);
        const sel = selectedItem?.id === s.id ? 'clip-selected' : '';
        return `<div onclick="event.stopPropagation();selectItem('sub','${s.id}')"
                     style="left:${left}%;width:${width}%"
                     class="absolute top-1 bottom-1 clip-t1 ${sel} rounded px-1.5 flex items-center truncate text-[10px] font-bold text-white cursor-pointer shadow">
                  ${s.text}
                </div>`;
      }).join('');

      v1.innerHTML = videoSegments.map(seg => {
        const left = (seg.start / totalDuration) * 100;
        const width = Math.max(1, ((seg.end - seg.start) / totalDuration) * 100);
        const sel = selectedItem?.id === seg.id ? 'clip-selected' : '';
        return `<div onclick="event.stopPropagation();selectItem('seg','${seg.id}')"
                     style="left:${left}%;width:${width}%"
                     class="absolute top-1 bottom-1 clip-v1 ${sel} rounded px-2 flex items-center truncate text-[10px] font-semibold text-white cursor-pointer">
                  V1 (${seg.start.toFixed(1)}s - ${seg.end.toFixed(1)}s)
                </div>`;
      }).join('');

      a1.innerHTML = videoSegments.map(seg => {
        const left = (seg.start / totalDuration) * 100;
        const width = Math.max(1, ((seg.end - seg.start) / totalDuration) * 100);
        return `<div style="left:${left}%;width:${width}%" class="absolute top-1.5 bottom-1.5 clip-a1 rounded px-2 flex items-center text-[10px] text-emerald-100 pointer-events-none">A1 Waveform</div>`;
      }).join('');

      a2.innerHTML = rawBgmFile
        ? `<div class="absolute inset-y-1.5 left-0 right-0 clip-a2 rounded px-2 flex items-center text-[10px] text-purple-100 pointer-events-none">🎵 BGM: ${rawBgmFile.name}</div>`
        : '';
    }

    // 毎フレームのCanvasプレビュー合成ループ
    function renderLoop() {
      const t = videoEl.currentTime || 0;

      // カット削除された区間を自動スキップ再生
      if (isPlaying && videoSegments.length > 0) {
        const inSeg = videoSegments.find(s => t >= s.start && t <= s.end);
        if (!inSeg) {
          const nextSeg = videoSegments.find(s => s.start > t);
          if (nextSeg) { seekTo(nextSeg.start); }
          else { videoEl.pause(); bgmEl.pause(); isPlaying = false; document.getElementById('playBtn').textContent = '▶ 再生'; }
        }
      }

      // 背景クリア & 映像描画 (カバーフィット)
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      if (rawVideoFile && videoEl.readyState >= 2) {
        const vw = videoEl.videoWidth || 1280;
        const vh = videoEl.videoHeight || 720;
        const scale = Math.max(canvas.width / vw, canvas.height / vh);
        const dw = vw * scale;
        const dh = vh * scale;
        ctx.drawImage(videoEl, (canvas.width - dw) / 2, (canvas.height - dh) / 2, dw, dh);
      }

      // テロップ合成 (けいふぉんと風・極太黒縁＋カラー文字)
      const activeSubs = subtitles.filter(s => t >= s.start && t <= s.end);
      activeSubs.forEach(s => {
        ctx.save();
        ctx.font = `900 ${s.size}px "Hiragino Maru Gothic ProN", "Rounded Mplus 1c", sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        const x = canvas.width / 2;
        const y = (canvas.height * s.y) / 100;
        ctx.lineWidth = Math.max(6, s.size * 0.22);
        ctx.strokeStyle = '#000000';
        ctx.lineJoin = 'round';
        ctx.strokeText(s.text, x, y);
        ctx.fillStyle = s.color;
        ctx.fillText(s.text, x, y);
        ctx.restore();
      });

      // タイムコードと再生ヘッド更新
      const pct = totalDuration > 0 ? (t / totalDuration) * 100 : 0;
      document.getElementById('playheadLine').style.left = `${Math.min(100, pct)}%`;
      document.getElementById('timecodeDisplay').textContent = `${formatTC(t)} / ${formatTC(totalDuration)}`;

      // オーディオメーター演出
      const meterHeight = isPlaying ? Math.min(95, 25 + Math.random() * 65) : 4;
      document.getElementById('meterL').style.height = meterHeight + '%';
      document.getElementById('meterR').style.height = Math.max(4, meterHeight - 8) + '%';

      requestAnimationFrame(renderLoop);
    }

    function formatTC(sec) {
      const m = String(Math.floor(sec / 60)).padStart(2, '0');
      const s = String(Math.floor(sec % 60)).padStart(2, '0');
      const ms = String(Math.floor((sec % 1) * 100)).padStart(2, '0');
      return `00:${m}:${s}.${ms}`;
    }

    // Colab サーバー死活確認 (Workerの /health エンドポイント経由)
    async function testConnection() {
      const gpuUrl = document.getElementById('gpuServerUrl').value.trim();
      if (!gpuUrl) { alert('Colabのngrok URLを入力してください'); return; }
      localStorage.setItem('gpu_server_url', gpuUrl);
      const dot = document.getElementById('connDot');
      try {
        const res = await fetch('/health', { headers: { 'X-Target-GPU-URL': gpuUrl } });
        if (res.ok) {
          dot.className = 'w-2 h-2 rounded-full bg-emerald-400';
          alert('Colab GPUサーバーと正常に接続できました！');
        } else {
          dot.className = 'w-2 h-2 rounded-full bg-red-500';
          alert('サーバーからエラー応答が返りました: HTTP ' + res.status);
        }
      } catch (e) {
        dot.className = 'w-2 h-2 rounded-full bg-red-500';
        alert('接続失敗: ' + e.message);
      }
    }

    // ブラウザ単体での即時書き出し (WebM)
    function exportBrowserWebM() {
      if (!rawVideoFile) { alert('動画を読み込んでください'); return; }
      const stream = canvas.captureStream(30);
      const recorder = new MediaRecorder(stream, { mimeType: 'video/webm;codecs=vp9' });
      const chunks = [];
      recorder.ondataavailable = e => { if (e.data.size > 0) chunks.push(e.data); };
      recorder.onstop = () => {
        const blob = new Blob(chunks, { type: 'video/webm' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = 'premiere_browser_export.webm';
        a.click();
      };
      seekTo(0);
      videoEl.play();
      isPlaying = true;
      recorder.start();
      videoEl.onended = () => { if (recorder.state === 'recording') recorder.stop(); };
    }

    // Cloudflare Worker ルーター経由で Colab GPUサーバーへ送信してMP4書き出し
    async function exportViaColab() {
      const gpuUrl = document.getElementById('gpuServerUrl').value.trim();
      if (!gpuUrl) { alert('右上の入力欄にColabのngrok URLを入力してください。'); return; }
      if (!rawVideoFile) { alert('メイン動画ファイルを選択してください。'); return; }

      localStorage.setItem('gpu_server_url', gpuUrl);

      const statusBox = document.getElementById('statusBox');
      const statusMsg = document.getElementById('statusMsg');
      const btn = document.getElementById('colabExportBtn');
      statusBox.classList.remove('hidden');
      btn.disabled = true;

      // タイムライン編集データ (JSON) を組み立て
      const timelineData = {
        aspect_ratio: document.getElementById('aspectSelect').value,
        segments: videoSegments,
        subtitles: subtitles,
        main_volume: Number(document.getElementById('mainVolSlider').value),
        bgm_volume: Number(document.getElementById('bgmVolSlider').value),
        do_jetcut: document.getElementById('doJetcut').checked,
        do_subtitle: document.getElementById('doSubtitle').checked
      };

      const formData = new FormData();
      // 既存のColabコード互換の 'file' と拡張版のフィールドを両方セット
      formData.append('file', rawVideoFile);
      if (rawBgmFile) formData.append('bgm', rawBgmFile);
      formData.append('do_jetcut', timelineData.do_jetcut);
      formData.append('do_subtitle', timelineData.do_subtitle);
      formData.append('font_color', 'pink');
      formData.append('timeline_json', JSON.stringify(timelineData));

      try {
        statusMsg.textContent = 'Cloudflare Worker経由でColab GPUへ動画とタイムライン情報を転送中...';
        const response = await fetch(window.location.pathname, {
          method: 'POST',
          headers: { 'X-Target-GPU-URL': gpuUrl },
          body: formData
        });

        if (!response.ok) {
          const errText = await response.text();
          throw new Error(`HTTP ${response.status}: ${errText}`);
        }

        statusMsg.textContent = 'レンダリング完了！MP4をダウンロードしています...';
        const blob = await response.blob();
        const dlUrl = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = dlUrl;
        a.download = 'premiere_colab_clipped.mp4';
        a.click();
        statusMsg.textContent = '書き出し完了！';
      } catch (err) {
        alert('Colab書き出しエラー:\n' + err.message);
        statusMsg.textContent = 'エラーが発生しました';
      } finally {
        btn.disabled = false;
      }
    }
  </script>
</body>
</html>`;
