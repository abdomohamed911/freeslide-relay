// Freeslide relay: the phone dials out to this, and an AI calls it.
// No dependencies: Node's http module only.
const http = require('http');
const crypto = require('crypto');

const PORT = process.env.PORT || 8080;
const AI_KEY = process.env.AI_KEY || '';
const PHONE_TOKEN = process.env.PHONE_TOKEN || '';

const PHONE_WAIT_MS = 25000;
const AI_WAIT_MS = 20000;
const CONNECTED_MS = 45000;

const phone = { seen: 0, state: 'unknown', status: '' };
// The phone is the authority for the AI key: it sends the current one with every poll, so
// revoking in the app cuts a caller off without touching Render.
let expectedAi = '';
const queue = [];
const pollers = [];
const waiters = new Map();

const now = () => Date.now();
const rid = () => crypto.randomBytes(8).toString('hex');

function json(res, code, obj) {
  const b = Buffer.from(JSON.stringify(obj));
  res.writeHead(code, { 'Content-Type': 'application/json', 'Content-Length': b.length, 'Cache-Control': 'no-store' });
  res.end(b);
}

function readBody(req) {
  return new Promise((resolve) => {
    let d = '';
    req.on('data', (c) => {
      d += c;
      if (d.length > 400000) req.destroy();
    });
    req.on('end', () => {
      try { resolve(d ? JSON.parse(d) : {}); } catch (e) { resolve({}); }
    });
  });
}

const bearer = (req) => String(req.headers['authorization'] || '').replace(/^Bearer\s+/i, '').trim();
const authed = (req, key) => Boolean(key) && bearer(req) === key;
const aiOk = (req) => authed(req, expectedAi || AI_KEY);

function deliver() {
  while (queue.length && pollers.length) {
    const p = pollers.shift();
    clearTimeout(p.timer);
    json(p.res, 200, queue.shift());
  }
}

function phonePoll(req, res, url) {
  phone.seen = now();
  const ai = req.headers['x-freeslide-ai'];
  if (ai && String(ai).length >= 16) expectedAi = String(ai);
  const s = url.searchParams.get('state');
  if (s) phone.state = s.slice(0, 40);
  const st = url.searchParams.get('status');
  if (st) phone.status = st.slice(0, 200);
  if (queue.length) {
    json(res, 200, queue.shift());
    return;
  }
  const p = { res, timer: null };
  p.timer = setTimeout(() => {
    const i = pollers.indexOf(p);
    if (i >= 0) pollers.splice(i, 1);
    json(res, 200, { id: null });
  }, PHONE_WAIT_MS);
  pollers.push(p);
  req.on('close', () => {
    clearTimeout(p.timer);
    const i = pollers.indexOf(p);
    if (i >= 0) pollers.splice(i, 1);
  });
}

async function phoneResult(req, res) {
  const b = await readBody(req);
  const w = waiters.get(b.id);
  if (w) {
    clearTimeout(w.timer);
    waiters.delete(b.id);
    json(w.res, 200, { ok: b.ok !== false, result: b.result === undefined ? null : b.result });
  }
  json(res, 200, { ok: true });
}

async function doCommand(req, res, given) {
  const b = given || (await readBody(req));
  const action = String(b.action || '').trim();
  if (!action) {
    json(res, 400, { ok: false, error: 'send {"action":"tap","args":{"x":540,"y":1830}}' });
    return;
  }
  if (queue.length > 100) {
    json(res, 429, { ok: false, error: 'the phone is behind on commands, try again' });
    return;
  }
  const id = rid();
  const cmd = { id, action, args: action === 'goal' ? b : (b.args || {}) };
  if (action === 'goal') {
    queue.push(cmd);
    deliver();
    json(res, 200, { ok: true, started: true, id });
    return;
  }
  const timer = setTimeout(() => {
    waiters.delete(id);
    json(res, 504, { ok: false, error: 'the phone did not answer in ' + Math.round(AI_WAIT_MS / 1000) + 's, check that it is connected' });
  }, AI_WAIT_MS);
  waiters.set(id, { res, timer });
  queue.push(cmd);
  deliver();
}

function status(res) {
  json(res, 200, {
    ok: true,
    phone: {
      connected: phone.seen > 0 && now() - phone.seen < CONNECTED_MS,
      last_seen_seconds: phone.seen ? Math.round((now() - phone.seen) / 1000) : null,
      state: phone.state,
      status: phone.status,
    },
    queue: queue.length,
  });
}

function page(res) {
  const connected = phone.seen > 0 && now() - phone.seen < CONNECTED_MS;
  const dot = connected ? '#4ADE80' : '#F87171';
  const word = connected ? 'connected' : phone.seen ? 'not connected' : 'never connected';
  const html = `<!doctype html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Freeslide relay</title>
<style>
body{background:#0B0D10;color:#E8EDF2;font:15px/1.5 -apple-system,system-ui,sans-serif;margin:0;padding:28px;max-width:720px}
h1{font-size:22px;margin:0 0 4px}p.sub{color:#8A94A0;margin:0 0 22px}
.card{background:#14181D;border:1px solid #232B34;border-radius:16px;padding:18px;margin-bottom:14px}
.dot{display:inline-block;width:9px;height:9px;border-radius:50%;background:${dot};margin-right:8px}
code,pre{font-family:ui-monospace,monospace;font-size:12.5px;color:#7DD3FC}
pre{background:#0E1216;border:1px solid #232B34;border-radius:10px;padding:12px;overflow:auto}
.k{color:#8A94A0}
</style></head><body>
<h1>Freeslide relay</h1>
<p class="sub">The phone dials out to this address. An AI calls it.</p>
<div class="card"><span class="dot"></span><b>Phone ${word}</b>
<p class="k">state: ${phone.state || 'unknown'}${phone.status ? ' · ' + phone.status.replace(/[<>&]/g, '') : ''}
${phone.seen ? ' · last seen ' + Math.round((now() - phone.seen) / 1000) + 's ago' : ''}</p></div>
<div class="card"><b>Send one command</b>
<pre>curl -s -X POST https://$HOST/v1/do \\
  -H "Authorization: Bearer $AI_KEY_HIDDEN" \\
  -H "Content-Type: application/json" \\
  -d '{"action":"state"}'</pre>
<b>Hand over a whole task</b>
<pre>curl -s -X POST https://$HOST/v1/goal \\
  -H "Authorization: Bearer $AI_KEY_HIDDEN" \\
  -d '{"text":"open notes and write hello"}'</pre>
<p class="k">Actions: state, shot, tap, press, long, type, enter, swipe, drag, scroll, key, open, apps, notifications, stop, goal.</p></div>
</body></html>`;
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(html.replace(/\$HOST/g, String(req_host)).replace(/\$AI_KEY_HIDDEN/g, 'YOUR-AI-KEY'));
}


// An OpenAPI document, so a custom GPT Action (or any tool that reads OpenAPI) can be pointed
// at https://<this host>/openapi.json instead of having the schema typed in by hand.
function openapi(host) {
  const answer = {
    description: 'The phone answer, or an error',
    content: { 'application/json': { schema: { type: 'object', additionalProperties: true } } },
  };
  return {
    openapi: '3.0.3',
    info: {
      title: 'Freeslide phone control',
      version: '1.0.0',
      description: 'Read and act on an Android phone running Freeslide. Use /v1/status first to see whether the phone is connected.',
    },
    servers: [{ url: 'https://' + host }],
    security: [{ bearerAuth: [] }],
    components: { securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer' } } },
    paths: {
      '/v1/status': {
        get: {
          operationId: 'phoneStatus',
          summary: 'Whether the phone is connected, and what it is doing right now',
          responses: { '200': answer },
        },
      },
      '/v1/do': {
        post: {
          operationId: 'phoneCommand',
          summary: 'Send one command to the phone and return its answer',
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['action'],
                  properties: {
                    action: {
                      type: 'string',
                      enum: ['state', 'shot', 'tap', 'press', 'long', 'type', 'enter', 'swipe', 'drag', 'scroll', 'key', 'open', 'apps', 'notifications', 'stop'],
                      description: 'state reads the screen and lists the elements; tap needs x,y; press needs id; type needs text and id; swipe and drag need x1,y1,x2,y2; scroll takes down; key takes name (back, home, recents, notifications, quick, lock); open takes package; apps takes query.',
                    },
                    args: { type: 'object', additionalProperties: true, description: 'Arguments for the action.' },
                  },
                },
              },
            },
          },
          responses: { '200': answer, '504': answer },
        },
      },
      '/v1/goal': {
        post: {
          operationId: 'phoneGoal',
          summary: 'Hand the phone a whole task in plain words and return at once',
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['text'],
                  properties: { text: { type: 'string', description: 'What to do, in words.' } },
                },
              },
            },
          },
          responses: { '200': answer },
        },
      },
    },
  };
}

let req_host = 'this-host';

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const path = url.pathname;
  req_host = req.headers.host || 'this-host';
  try {
    if (path === '/health') return json(res, 200, { ok: true });
    if (path === '/openapi.json') {
      const doc = JSON.stringify(openapi(req_host), null, 2);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(doc);
    }
    if (path === '/' && req.method === 'GET') return page(res);

    if (path === '/phone/poll' && req.method === 'GET') {
      if (!authed(req, PHONE_TOKEN)) return json(res, 401, { ok: false, error: 'phone token wrong' });
      return phonePoll(req, res, url);
    }
    if (path === '/phone/result' && req.method === 'POST') {
      if (!authed(req, PHONE_TOKEN)) return json(res, 401, { ok: false, error: 'phone token wrong' });
      return phoneResult(req, res);
    }

    if (path === '/v1/status' && req.method === 'GET') {
      if (!aiOk(req)) return json(res, 401, { ok: false, error: 'ai key wrong' });
      return status(res);
    }
    if ((path === '/v1/do' || path === '/v1/goal') && req.method === 'POST') {
      if (!aiOk(req)) return json(res, 401, { ok: false, error: 'ai key wrong' });
      if (path === '/v1/goal') {
        const b = await readBody(req);
        b.action = 'goal';
        return doCommand(req, res, b);
      }
      return doCommand(req, res);
    }
    json(res, 404, { ok: false, error: 'no such path' });
  } catch (e) {
    json(res, 500, { ok: false, error: String(e && e.message) });
  }
});

server.listen(PORT, () => console.log('freeslide relay on ' + PORT));
