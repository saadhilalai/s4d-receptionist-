/**
 * Cloudflare Worker entry point. Cloudflare calls `fetch` for every web request
 * (Twilio, the AI company, the dashboard), `scheduled` every 5 minutes (see wrangler.toml), and
 * `email` when an email arrives at the lead address (Cloudflare Email Routing, see SETUP.md).
 */
import { type App, createApp } from './app';
import { buildDeps } from './deps';
import type { Env } from './settings';
import type { D1Database } from './store/d1';

interface ExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
}

type WorkerEnv = Env & { DB?: D1Database };

/** The part of Cloudflare's incoming-email message that we use. */
interface InboundEmailMessage {
  readonly from: string;
  readonly to: string;
  readonly raw: ReadableStream<Uint8Array>;
  readonly rawSize?: number;
  setReject(reason: string): void;
}

const MAX_EMAIL_BYTES = 1024 * 1024;

let cached: { env: WorkerEnv; app: App } | null = null;

function appFor(env: WorkerEnv): App {
  if (!cached || cached.env !== env) cached = { env, app: createApp(buildDeps(env)) };
  return cached.app;
}

export default {
  async fetch(request: Request, env: WorkerEnv, ctx: ExecutionContext): Promise<Response> {
    return appFor(env).fetch(request, (p) => ctx.waitUntil(p));
  },

  async scheduled(_event: unknown, env: WorkerEnv, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(appFor(env).scheduled((p) => ctx.waitUntil(p)));
  },

  async email(message: InboundEmailMessage, env: WorkerEnv, _ctx: ExecutionContext): Promise<void> {
    if ((message.rawSize ?? 0) > MAX_EMAIL_BYTES) {
      message.setReject('Message too large');
      return;
    }
    const raw = await new Response(message.raw).text();
    const accepted = await appFor(env).inboundEmail({ to: message.to, raw });
    if (!accepted) message.setReject('Address not found');
  },
};
