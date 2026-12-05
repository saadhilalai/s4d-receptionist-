import { describe, expect, it } from 'vitest';
import { Simulator } from '../../sim/simulator';
import demo from '../../src/clients/demo-heating-air';
import { defineClient } from '../../src/config/define-client';

const BASE = 'https://nmaj.example.test';
const NOW = new Date('2026-07-14T14:00:00Z');

const other = defineClient({
  id: 'other-plumbing',
  businessName: 'Other Plumbing (example business)',
  trades: ['plumbing'],
  phone: { twilioNumber: '+17135550160', businessNumber: '+17135550161' },
  owner: { name: 'Olu', cellPhone: '+17135550169', email: 'olu@example.com' },
  hours: { mon: ['08:00', '17:00'], tue: ['08:00', '17:00'], wed: null, thu: null, fri: null, sat: null, sun: null },
  serviceArea: { description: 'Houston.', cities: ['Houston'] },
  services: { offered: ['drain cleaning'] },
});

function newSim() {
  return new Simulator({
    now: NOW,
    clients: [demo, other],
    env: { DASHBOARD_PASSWORD: 'staff-password-123', DASHBOARD_PASSWORD_DEMO_HEATING_AIR: 'demo-owner-pass' },
  });
}

async function login(sim: Simulator, password: string): Promise<string | null> {
  const res = await sim.request(
    new Request(`${BASE}/dashboard/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: BASE },
      body: new URLSearchParams({ password, next: '/dashboard' }).toString(),
    }),
  );
  const cookie = res.headers.get('set-cookie');
  return res.status === 303 && cookie ? cookie.split(';')[0]! : null;
}

function get(sim: Simulator, path: string, cookie?: string) {
  return sim.request(new Request(`${BASE}${path}`, { headers: cookie ? { Cookie: cookie } : {} }));
}

describe('dashboard', () => {
  it('requires a login', async () => {
    const sim = newSim();
    const res = await get(sim, '/dashboard');
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe('/dashboard/login?next=%2Fdashboard');
  });

  it('rejects a wrong password', async () => {
    const sim = newSim();
    expect(await login(sim, 'nope')).toBeNull();
  });

  it('staff see every client, with calls, transcripts and texts', async () => {
    const sim = newSim();
    const run = await sim.call({ from: '+18325550111', callerLines: [] });
    await sim.call({ from: '+18325550112', clientId: 'other-plumbing', callerLines: [] });
    const cookie = await login(sim, 'staff-password-123');
    expect(cookie).toBeTruthy();

    const list = await (await get(sim, '/dashboard', cookie!)).text();
    expect(list).toContain('(832) 555-0111');
    expect(list).toContain('(832) 555-0112');
    expect(list).toContain('Other Plumbing (example business)');
    expect(list).toContain('TEST MODE');

    const detail = await get(sim, `/dashboard/calls/${run.call.id}`, cookie!);
    expect(detail.headers.get('cache-control')).toBe('no-store');
    const html = await detail.text();
    expect(html).toContain('Missed');
    expect(html).toContain('Sorry we missed your call'); // the text-back thread
    expect(html).toContain('Not sent: texts are only being recorded'); // test mode: no text reached a phone
    expect(html).toContain('href="tel:+18325550111"');
  });

  it('a client password only sees that client', async () => {
    const sim = newSim();
    await sim.call({ from: '+18325550111', callerLines: [] });
    const theirs = await sim.call({ from: '+18325550112', clientId: 'other-plumbing', callerLines: [] });
    const cookie = (await login(sim, 'demo-owner-pass'))!;
    const list = await (await get(sim, '/dashboard', cookie)).text();
    expect(list).toContain('(832) 555-0111');
    expect(list).not.toContain('(832) 555-0112');
    expect((await get(sim, `/dashboard/calls/${theirs.call.id}`, cookie)).status).toBe(404);
  });

  it('updates the status of a call', async () => {
    const sim = newSim();
    const run = await sim.call({ from: '+18325550111', callerLines: [] });
    const cookie = (await login(sim, 'staff-password-123'))!;
    const res = await sim.request(
      new Request(`${BASE}/dashboard/calls/${run.call.id}/status`, {
        method: 'POST',
        headers: { Cookie: cookie, Origin: BASE, 'Content-Type': 'application/x-www-form-urlencoded' },
        body: 'status=booked',
      }),
    );
    expect(res.status).toBe(303);
    expect((await sim.store.getCall(run.call.id))?.status).toBe('booked');
  });

  it('blocks status changes from another website', async () => {
    const sim = newSim();
    const run = await sim.call({ from: '+18325550111', callerLines: [] });
    const cookie = (await login(sim, 'staff-password-123'))!;
    const res = await sim.request(
      new Request(`${BASE}/dashboard/calls/${run.call.id}/status`, {
        method: 'POST',
        headers: { Cookie: cookie, Origin: 'https://evil.example', 'Content-Type': 'application/x-www-form-urlencoded' },
        body: 'status=booked',
      }),
    );
    expect(res.status).toBe(403);
    expect((await sim.store.getCall(run.call.id))?.status).toBe('new');
  });

  it('a tampered cookie is rejected', async () => {
    const sim = newSim();
    const cookie = (await login(sim, 'demo-owner-pass'))!;
    const forged = cookie.replace(/=([^.]+)\./, `=${btoa(JSON.stringify({ s: 'admin', e: Date.now() * 2 }))}.`);
    expect((await get(sim, '/dashboard', forged)).status).toBe(303);
  });

  it('filters: missed, urgent, needs a call back', async () => {
    const sim = newSim();
    await sim.call({ from: '+18325550111', callerLines: [] });
    await sim.call({
      from: '+18325550113',
      callerLines: ['No AC and it is 96 degrees inside', 'Kim Lee', 'yes', '1 Example St, Houston 77002', 'today'],
    });
    const cookie = (await login(sim, 'staff-password-123'))!;
    const missed = await (await get(sim, '/dashboard?view=missed', cookie)).text();
    expect(missed).toContain('(832) 555-0111');
    expect(missed).not.toContain('Kim Lee');
    const urgent = await (await get(sim, '/dashboard?view=urgent', cookie)).text();
    expect(urgent).toContain('Kim Lee');
    expect(urgent).not.toContain('(832) 555-0111');
  });

  it('escapes caller-provided text (no HTML injection)', async () => {
    const sim = newSim();
    await sim.call({
      from: '+18325550111',
      callerLines: ['<script>alert(1)</script> my AC is noisy', '<b>Evil</b>', 'yes', 'x', 'y'],
    });
    const cookie = (await login(sim, 'staff-password-123'))!;
    const html = await (await get(sim, '/dashboard', cookie)).text();
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).toContain('&lt;b&gt;Evil&lt;/b&gt;');
  });

  it("lets real browsers log in (no 'no-referrer' policy, which makes them send Origin: null)", async () => {
    const sim = newSim();
    const page = await get(sim, '/dashboard/login');
    expect(page.headers.get('referrer-policy')).toBe('same-origin');
    const res = await sim.request(
      new Request(`${BASE}/dashboard/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: 'null' },
        body: 'password=staff-password-123',
      }),
    );
    expect(res.status).toBe(403); // an opaque origin is still refused
  });

  it('logs out', async () => {
    const sim = newSim();
    const cookie = (await login(sim, 'staff-password-123'))!;
    const res = await sim.request(new Request(`${BASE}/dashboard/logout`, { method: 'POST', headers: { Cookie: cookie, Origin: BASE } }));
    expect(res.headers.get('set-cookie')).toContain('Max-Age=0');
  });
});
