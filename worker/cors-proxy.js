// Optional Cloudflare Worker, only needed if a data source blocks browser requests (CORS).
// Deploy: dash.cloudflare.com -> Workers -> Create -> paste this -> Deploy.
// Then put "https://<your-worker>.workers.dev/?url=" in the app under Advanced -> CORS proxy.
const ALLOWED = ['json.edhrec.com', 'api.scryfall.com', 'backend.commanderspellbook.com', 'edhtop16.com'];

export default {
  async fetch(request) {
    const cors = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
    };
    if (request.method === 'OPTIONS') return new Response(null, { headers: cors });
    const target = new URL(request.url).searchParams.get('url');
    let url;
    try { url = new URL(target); } catch { return new Response('Missing ?url=', { status: 400, headers: cors }); }
    if (!ALLOWED.includes(url.hostname)) return new Response('Host not allowed', { status: 403, headers: cors });
    const res = await fetch(url, {
      method: request.method,
      headers: { 'Content-Type': request.headers.get('Content-Type') || 'application/json', 'User-Agent': 'MTGD-deckbuilder/1.0', Accept: 'application/json' },
      body: request.method === 'POST' ? await request.text() : undefined,
    });
    const out = new Response(res.body, res);
    for (const [k, v] of Object.entries(cors)) out.headers.set(k, v);
    return out;
  },
};
