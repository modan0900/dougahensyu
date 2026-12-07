/**
 * Pro Video Clipper NLE - Secure Cloudflare Workers Router (v3)
 *
 * 改善点:
 * - 古い PORTAL_HTML の二重管理を完全廃止 (静的アセット配信 ./public に一本化)
 * - オープンプロキシ (SSRF) 対策: 転送先ホストを許可ドメインのみに厳格制限
 * - 共有APIキー (X-API-Key / ?key=) による認証チェック
 * - HTTP Range リクエスト (206 Partial Content) 透過対応による長尺プロキシのストリーミング再生
 */

const ALLOWED_HOST_SUFFIXES = [
  '.ngrok-free.app',
  '.ngrok-free.dev',
  '.ngrok.io',
  '.trycloudflare.com',
];

const API_PATH_PREFIXES = [
  '/health',
  '/make-proxy',
  '/stream-proxy',
  '/proxy-peaks',
  '/transcribe',
  '/jetcut-detect',
  '/render',
  '/jobs/',
];

function isApiPath(pathname) {
  return API_PATH_PREFIXES.some((prefix) =>
    prefix.endsWith('/') ? pathname.startsWith(prefix) : pathname === prefix
  );
}

function isAllowedTargetUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return ALLOWED_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix));
  } catch {
    return false;
  }
}

function corsHeaders(request) {
  const origin = request.headers.get('Origin') || '*';
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-Target-GPU-URL, X-API-Key, Range',
    'Access-Control-Expose-Headers': 'Content-Range, Accept-Ranges, Content-Length, Content-Type',
    'Access-Control-Max-Age': '86400',
  };
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    // CORS プリフライト
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders(request) });
    }

    // API以外のパスは Cloudflare Assets (index.html 等) に委譲
    if (!isApiPath(url.pathname)) {
      if (env && env.ASSETS) {
        return env.ASSETS.fetch(request);
      }
      return new Response(
        JSON.stringify({
          status: 'router_ready',
          message: 'Pro Video Clipper API Router v3. Deploy index.html to Cloudflare Pages or ./public assets.',
        }),
        {
          status: 200,
          headers: { 'Content-Type': 'application/json', ...corsHeaders(request) },
        }
      );
    }

    // 転送先URLとAPIキーを取得 (<video> 要素はカスタムヘッダー不可のためクエリパラメータも許可)
    const targetBase = (
      request.headers.get('X-Target-GPU-URL') ||
      url.searchParams.get('target') ||
      ''
    )
      .trim()
      .replace(/\/+$/, '');

    const clientApiKey = (
      request.headers.get('X-API-Key') ||
      url.searchParams.get('key') ||
      ''
    ).trim();

    // 1. SSRF防止: 許可ドメイン検証
    if (!targetBase || !isAllowedTargetUrl(targetBase)) {
      return new Response(
        JSON.stringify({
          error: 'Forbidden target URL. Only trusted HTTPS tunnel domains (ngrok / trycloudflare) are allowed.',
        }),
        { status: 403, headers: { 'Content-Type': 'application/json', ...corsHeaders(request) } }
      );
    }

    // 2. Worker環境変数に API_SECRET が設定されている場合はここでも認証
    if (env && env.API_SECRET && clientApiKey !== env.API_SECRET) {
      return new Response(
        JSON.stringify({ error: 'Unauthorized: Invalid API Key.' }),
        { status: 401, headers: { 'Content-Type': 'application/json', ...corsHeaders(request) } }
      );
    }

    // 転送用クエリパラメータから router専用の target / key を除外
    const forwardParams = new URLSearchParams(url.searchParams);
    forwardParams.delete('target');
    forwardParams.delete('key');
    const qs = forwardParams.toString();
    const forwardUrl = `${targetBase}${url.pathname}${qs ? '?' + qs : ''}`;

    // 転送ヘッダーの構築 (Rangeヘッダーを必ず透過させる)
    const forwardHeaders = new Headers();
    forwardHeaders.set('ngrok-skip-browser-warning', 'true');
    if (clientApiKey) {
      forwardHeaders.set('X-API-Key', clientApiKey);
    }
    const contentType = request.headers.get('Content-Type');
    if (contentType) forwardHeaders.set('Content-Type', contentType);

    const rangeHeader = request.headers.get('Range');
    if (rangeHeader) forwardHeaders.set('Range', rangeHeader);

    const upstreamRequest = new Request(forwardUrl, {
      method: request.method,
      headers: forwardHeaders,
      body: ['GET', 'HEAD'].includes(request.method) ? undefined : request.body,
      redirect: 'follow',
    });

    try {
      const upstreamResponse = await fetch(upstreamRequest);
      const responseHeaders = new Headers(upstreamResponse.headers);
      const cors = corsHeaders(request);
      for (const [k, v] of Object.entries(cors)) {
        responseHeaders.set(k, v);
      }
      // HTML警告ページではなく純粋なレスポンスとして返す
      return new Response(upstreamResponse.body, {
        status: upstreamResponse.status,
        statusText: upstreamResponse.statusText,
        headers: responseHeaders,
      });
    } catch (err) {
      return new Response(
        JSON.stringify({ error: 'Upstream connection failed', detail: String(err) }),
        { status: 502, headers: { 'Content-Type': 'application/json', ...corsHeaders(request) } }
      );
    }
  },
};
