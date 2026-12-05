/**
 * Runs the app on your computer at http://localhost:8787, in TEST MODE (nothing is really sent).
 *
 *   npm run demo:dashboard   Plays the fake demo day first, then lets you click through it.
 *   npm run local            Empty dashboard saved in .local/local.sqlite. In a second terminal,
 *                            add fake calls with:  npm run sim -- missed --save
 *
 * Dashboard password: demo-password-123 (local only).
 * This is a test tool. The real app runs on Cloudflare (see SETUP.md).
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { DEMO_DAY_START, runDemoDay } from '../sim/demo-day';
import { Simulator } from '../sim/simulator';
import { ensureLocalDir, LOCAL_BASE_URL, LOCAL_DB, LOCAL_PORT } from './lib/local';

const demoDay = process.argv.includes('--demo-day');
const SKIP_HEADERS = new Set(['host', 'connection', 'content-length', 'transfer-encoding', 'keep-alive']);

async function toRequest(req: IncomingMessage): Promise<Request> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    if (SKIP_HEADERS.has(name) || value === undefined) continue;
    for (const v of Array.isArray(value) ? value : [value]) headers.append(name, v);
  }
  const method = req.method ?? 'GET';
  // Use the address the browser used (localhost or 127.0.0.1) so the dashboard's same-site check passes.
  const url = new URL(req.url ?? '/', `http://${req.headers.host ?? `localhost:${LOCAL_PORT}`}`);
  return new Request(url, {
    method,
    headers,
    body: method === 'GET' || method === 'HEAD' ? undefined : Buffer.concat(chunks),
  });
}

async function send(res: ServerResponse, response: Response): Promise<void> {
  const headers: Record<string, string | string[]> = {};
  response.headers.forEach((value, name) => {
    if (name !== 'set-cookie') headers[name] = value;
  });
  const cookies = response.headers.getSetCookie();
  if (cookies.length) headers['set-cookie'] = cookies;
  res.writeHead(response.status, headers);
  res.end(Buffer.from(await response.arrayBuffer()));
}

async function main() {
  let sim: Simulator;
  if (demoDay) {
    sim = (await runDemoDay(new Simulator({ now: DEMO_DAY_START, env: { PUBLIC_BASE_URL: LOCAL_BASE_URL } }))).sim;
  } else {
    ensureLocalDir();
    sim = new Simulator({ dbPath: LOCAL_DB, now: new Date(), env: { PUBLIC_BASE_URL: LOCAL_BASE_URL } });
    // Like the 5-minute job on Cloudflare: tidy up stuck calls and delete old data.
    setInterval(() => {
      sim.clock.set(new Date());
      sim.runCron().catch((e) => console.error('sweep failed', e));
    }, 5 * 60_000).unref();
  }

  const server = createServer((req, res) => {
    if (!demoDay) sim.clock.set(new Date());
    toRequest(req)
      .then((request) => sim.request(request))
      .then((response) => send(res, response))
      .catch((e) => {
        console.error(e);
        res.writeHead(500, { 'content-type': 'text/plain' });
        res.end('Something went wrong. See the terminal.');
      });
  });

  server.listen(LOCAL_PORT, () => {
    console.log('');
    console.log('Never Miss a Job: local test server (TEST MODE: no real calls, texts or emails)');
    console.log(`  Dashboard: ${LOCAL_BASE_URL}/dashboard`);
    console.log('  Password:  demo-password-123  (local only)');
    if (demoDay) {
      console.log('  Showing:   the fake demo day for Demo Heating & Air (example business), July 14');
    } else {
      console.log(`  Saving to: ${LOCAL_DB}`);
      console.log('  Add fake calls from a second terminal, for example:  npm run sim -- missed --save');
    }
    console.log('  Stop:      press Ctrl+C');
    console.log('');
  });
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
