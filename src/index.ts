/**
 * Cloudflare Worker entry point. Cloudflare calls `fetch` for every web request
 * (Twilio, the AI company, the dashboard) and `scheduled` every 5 minutes (see wrangler.toml).
 */
import { type App, createApp } from './app';
import { buildDeps } from './deps';
import type { Env } from './settings';
import type { D1Database } from './store/d1';

interface ExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
}

type WorkerEnv = Env & { DB?: D1Database };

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
};
