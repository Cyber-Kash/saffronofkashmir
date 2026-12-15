/* The site's only server code (CLAUDE.md: server code lives in worker/ and
   answers /api/* and nothing else).

   wrangler.jsonc sets run_worker_first to ["/api/*"], so this runs for API
   paths only. Every other request is a static file served by the assets
   binding without this code running at all; the final ASSETS.fetch is a
   safety net, not the normal path.

   /api/geo  The visitor's country as Cloudflare sees it, for currency,
             WhatsApp routing and the consent banner. It replaces the
             third-party lookup at ipapi.co, so the visitor's IP address is no
             longer sent to anyone but the host. Run guide step P2-07. */

const JSON_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'private, no-store',
  'X-Content-Type-Options': 'nosniff'
};

function json(body, status) {
  return new Response(JSON.stringify(body), { status: status || 200, headers: JSON_HEADERS });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === '/api/geo') {
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        return json({ error: 'method not allowed' }, 405);
      }
      // Two-letter ISO code, or null when Cloudflare cannot tell (XX, or a
      // local request with no cf object). Tor exits come back as T1.
      const country = (request.cf && request.cf.country) || null;
      return json({ country: country === 'XX' ? null : country });
    }

    if (url.pathname.startsWith('/api/')) {
      return json({ error: 'not found' }, 404);
    }

    return env.ASSETS.fetch(request);
  }
};
