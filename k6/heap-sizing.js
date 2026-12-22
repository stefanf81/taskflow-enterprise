// Mixed load for sizing the backend heap (BENCHMARKS.md §98): k6/load.js's public reads plus
// logged-in customers (me, own bookings, slot lookups, new bookings, re-logins) and admins
// (paged/searched/filtered listings, calendar week, barber admin, notifications).
// Run against a local prod-profile backend with raised per-IP rate limits and simulated mail
// (APP_REQUIRE_NOTIFICATION_DELIVERY=false), as in the E2E stacks:
// ADMIN_PW=<SPRING_SECURITY_PASSWORD> [PEAK=1] [HOLD=3m] k6 run k6/heap-sizing.js
// PEAK multiplies every scenario's VUs (1 = 120 public + 30 customers + 10 admins).
import http from 'k6/http';
import { check, sleep } from 'k6';
import { Counter } from 'k6/metrics';

const BASE = __ENV.BASE_URL || 'http://127.0.0.1:8080';
// Same guard as k6/load.js: a local stack only, never production by accident.
const LOCAL_HOSTS = ['localhost', '127.0.0.1', '[::1]', 'host.docker.internal'];
const host = (/^https?:\/\/(\[[^\]]+\]|[^/:?#]+)/i.exec(BASE) || [])[1] || '';
if (!LOCAL_HOSTS.includes(host.toLowerCase()) && __ENV.ALLOW_REMOTE_LOAD !== 'true') {
  throw new Error(`heap-sizing.js only targets a local stack (BASE_URL host "${host}").`);
}
const ADMIN_PW = __ENV.ADMIN_PW;
const PEAK = Number(__ENV.PEAK || 1); // multiplies every scenario's VU count
const HOLD = __ENV.HOLD || '3m';
const CUSTOMERS = 40;
const PW = 'Loadtest2026x';
const BARBERS = ['Alex the Barber', 'Sara the Stylist', 'Marcus Master Blade'];
const SERVICES = ['Classic Haircut', 'Modern Skin Fade', 'Beard Trim & Shave', 'Royal Hot Towel Shave', 'The Executive Package'];
const SEARCH = ['Customer 1', 'customer42', '+32 470', 'example.com', 'Lt User', 'Customer 99'];
const STATUS = ['', 'PENDING', 'APPROVED', 'CANCELLED', 'DENIED'];
const statusCount = new Counter('status_codes');
const unexpected = new Counter('unexpected_status');

const ramp = (vus) => ({
  executor: 'ramping-vus',
  startVUs: 0,
  stages: [
    { duration: '30s', target: Math.max(1, Math.round(vus * PEAK)) },
    { duration: HOLD, target: Math.max(1, Math.round(vus * PEAK)) },
    { duration: '20s', target: 0 },
  ],
  gracefulRampDown: '10s',
});

export const options = {
  setupTimeout: '120s',
  scenarios: {
    public_reads: { ...ramp(120), exec: 'publicReads' },
    customers: { ...ramp(30), exec: 'customer' },
    admins: { ...ramp(10), exec: 'admin' },
  },
  thresholds: {
    http_req_failed: ['rate<0.05'],
    unexpected_status: ['count<1'],
    'status_codes{status:200}': ['count>=0'],
    'status_codes{status:201}': ['count>=0'],
    'status_codes{status:400}': ['count>=0'],
    'status_codes{status:409}': ['count>=0'],
  },
};

const json = { 'Content-Type': 'application/json', Accept: 'application/json' };
const pick = (a) => a[Math.floor(Math.random() * a.length)];
const day = (offset) => {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  return d.toISOString().slice(0, 10);
};
// The bookable grid of the seeded barbers; any other time is rejected with 400.
const SLOTS = ['09:00', '10:00', '11:00', '13:00', '14:00', '15:00', '16:00'];

function record(res, ok) {
  statusCount.add(1, { status: String(res.status) });
  if (!ok.includes(res.status)) unexpected.add(1, { status: String(res.status), url: res.request.url.split('?')[0] });
}

function login(username, password) {
  const res = http.post(`${BASE}/api/v1/auth/mobile/login`, JSON.stringify({ username, password }), { headers: json });
  record(res, [200]);
  return res.status === 200 ? res.json() : null;
}

// Customers see their bookings only with a verified address (ADR-025): read the code the
// registration e-mailed from the admin's outbox listing (newest first) and enter it.
function verifyEmail(admin, email, token) {
  const mails = http.get(`${BASE}/api/v1/notifications`, { headers: { ...json, Authorization: `Bearer ${admin}` } }).json();
  const mail = mails.find((m) => m.recipient === email && /Enter \d{6} to confirm/.test(m.message));
  if (!mail) throw new Error(`no verification code was sent to ${email} (at most 5 a day)`);
  const code = /Enter (\d{6}) to confirm/.exec(mail.message)[1];
  const res = http.post(`${BASE}/api/v1/auth/verify-email`, JSON.stringify({ code }), {
    headers: { ...json, Authorization: `Bearer ${token}` },
  });
  if (res.status !== 204) throw new Error(`could not verify ${email}: ${res.status}`);
}

export function setup() {
  const adminLogin = login('admin', ADMIN_PW);
  if (!adminLogin) throw new Error('admin login failed');
  const admin = adminLogin.accessToken;
  const customers = [];
  for (let i = 0; i < CUSTOMERS; i++) {
    const email = `lt.user${i}@example.com`;
    http.post(
      `${BASE}/api/v1/auth/register`,
      JSON.stringify({ fullName: `Lt User ${i}`, email, password: PW, phone: `+32 470 ${String(100000 + i)}` }),
      { headers: json },
    );
    const session = login(email, PW);
    if (!session) continue;
    if (!session.emailVerified) verifyEmail(admin, email, session.accessToken);
    customers.push({ email, token: session.accessToken, name: `Lt User ${i}` });
  }
  if (customers.length < CUSTOMERS / 2) throw new Error(`only ${customers.length} customers logged in`);
  return { admin, customers };
}

export function publicReads() {
  // Same mix as k6/load.js (cached catalog/barbers/ratings, busy-slots), plus the shop info.
  const r = Math.random();
  let url;
  if (r < 0.3) url = `${BASE}/api/v1/catalog`;
  else if (r < 0.6) url = `${BASE}/api/v1/barbers`;
  else if (r < 0.85)
    url = `${BASE}/api/v1/appointments/public/busy-slots?barberName=${encodeURIComponent(pick(BARBERS))}&bookingDate=${day(1 + Math.floor(Math.random() * 14))}&serviceType=${encodeURIComponent(pick(SERVICES))}`;
  else if (r < 0.95) url = `${BASE}/api/v1/reviews/public/barber-ratings`;
  else url = `${BASE}/api/v1/appointments/public/shop`;
  const res = http.get(url, { headers: { Accept: 'application/json' } });
  record(res, [200]);
  check(res, { 'public 200': (x) => x.status === 200 });
  sleep(0.1);
}

export function customer(data) {
  const c = data.customers[(__VU - 1) % data.customers.length];
  const auth = { ...json, Authorization: `Bearer ${c.token}` };
  record(http.get(`${BASE}/api/v1/auth/me`, { headers: auth }), [200]);
  record(http.get(`${BASE}/api/v1/customer/appointments?page=0&size=10`, { headers: auth }), [200]);
  const barber = pick(BARBERS);
  const date = day(1 + Math.floor(Math.random() * 85));
  const service = pick(SERVICES);
  const busyRes = http.get(
    `${BASE}/api/v1/appointments/public/busy-slots?barberName=${encodeURIComponent(barber)}&bookingDate=${date}&serviceType=${encodeURIComponent(service)}`,
    { headers: auth },
  );
  record(busyRes, [200]);
  const free = busyRes.status === 200 ? SLOTS.filter((s) => !busyRes.body.includes(s)) : [];
  if (free.length > 0 && Math.random() < 0.3) {
    // A guest booking with its own address: one e-mail may hold only 5 upcoming bookings
    // (app.booking.max-active-per-email), so reusing the 40 accounts stops the writes within
    // seconds. Another VU can still take the slot first (400 or 409).
    const res = http.post(
      `${BASE}/api/v1/appointments`,
      JSON.stringify({
        customerName: c.name,
        customerEmail: `lt.user.g${__VU}.${__ITER}@example.com`,
        customerPhone: '+32 470 123456',
        barberName: Math.random() < 0.2 ? 'No Preference (First Available)' : barber,
        bookingDate: date,
        bookingTime: pick(free),
        serviceType: service,
      }),
      { headers: json },
    );
    record(res, [201, 400, 409]);
  }
  if (Math.random() < 0.03) login(c.email, PW); // occasional re-login: BCrypt + RSA signing
  sleep(0.5 + Math.random());
}

export function admin(data) {
  const auth = { Accept: 'application/json', Authorization: `Bearer ${data.admin}` };
  const status = pick(STATUS);
  const search = Math.random() < 0.5 ? `&search=${encodeURIComponent(pick(SEARCH))}` : '';
  const size = Math.random() < 0.3 ? 100 : 20;
  const page = Math.floor(Math.random() * 20);
  record(
    http.get(`${BASE}/api/v1/appointments?page=${page}&size=${size}${status ? `&status=${status}` : ''}${search}`, { headers: auth }),
    [200],
  );
  const start = Math.floor(Math.random() * 60) - 30;
  record(http.get(`${BASE}/api/v1/appointments/calendar?from=${day(start)}&to=${day(start + 6)}`, { headers: auth }), [200]);
  if (Math.random() < 0.3) record(http.get(`${BASE}/api/v1/barbers/admin`, { headers: auth }), [200]);
  if (Math.random() < 0.3) record(http.get(`${BASE}/api/v1/notifications`, { headers: auth }), [200]);
  sleep(1 + Math.random());
}
