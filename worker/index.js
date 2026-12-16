/* The site's only server code (CLAUDE.md: server code lives in worker/ and
   answers /api/* and nothing else).

   wrangler.jsonc sets run_worker_first to ["/api/*"], so this runs for API
   paths only. Every other request is a static file served by the assets
   binding without this code running at all; the final ASSETS.fetch is a
   safety net, not the normal path.

   /api/geo                 The visitor's country as Cloudflare sees it, for
                            currency, WhatsApp routing and the consent banner.
                            Run guide step P2-07.
   /api/order               The order form. Run guide step P2-09.
   /api/admin/*             The operations console (worker/console.js),
                            behind Cloudflare Access. The Access token is
                            checked again here, then console.js checks the
                            person is on the team and what their role allows.

   scheduled()              Daily cron in wrangler.jsonc: deletes orders and
                            customers past the retention period, and IP
                            addresses after 90 days, as the privacy policy says. */

import { json, handleOrder, purgeOld } from './orders.js';
import { handleAdmin } from './console.js';
import { verifyAccess } from './access.js';

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname;

    if (path === '/api/geo') {
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        return json({ error: 'method not allowed' }, 405);
      }
      // Two-letter ISO code, or null when Cloudflare cannot tell (XX, or a
      // local request with no cf object). Tor exits come back as T1.
      const country = (request.cf && request.cf.country) || null;
      return json({ country: country === 'XX' ? null : country });
    }

    if (path === '/api/order') return handleOrder(request, env, ctx);

    if (path === '/api/admin' || path.startsWith('/api/admin/')) {
      const who = await verifyAccess(request, env);
      if (!who.ok) return json({ error: 'forbidden' }, 403);
      return handleAdmin(request, env, path, who.email);
    }

    if (path.startsWith('/api/')) {
      return json({ error: 'not found' }, 404);
    }

    return env.ASSETS.fetch(request);
  },

  async scheduled(event, env, ctx) {
    ctx.waitUntil(purgeOld(env));
  }
};
