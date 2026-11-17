import 'dotenv/config';
import dns from 'node:dns';
import express, { NextFunction, Request, Response } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { pool } from './db.js';

// Prefer IPv4 addresses. Some routers (e.g. JioFiber) return only IPv6 records for Neon, which caused ENOTFOUND.
dns.setDefaultResultOrder('ipv4first');

// ---------------------------------------------------------------------------
// Database resilience (applied here so db.ts does not need to change).
// - An idle connection dropped by Neon/network must not crash Node.
// - DNS / connection-refused errors happen BEFORE a connection exists, so retrying them can never
//   run a statement twice. pool.query() and pool.connect() are retried up to 3 times.
// ---------------------------------------------------------------------------
(pool as any).on('error', (error: any) => {
  console.warn('Idle database connection error (ignored, a new one will be opened):', error?.code || error?.message || error);
});
const DB_RETRYABLE = new Set(['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED']);
const DB_RETRY_DELAYS_MS = [300, 800, 1500];
async function withDbRetry<T>(run: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await run();
    } catch (error: any) {
      if (!DB_RETRYABLE.has(String(error?.code || '')) || attempt >= DB_RETRY_DELAYS_MS.length) throw error;
      console.warn(`Database connection problem (${error.code}), retrying (${attempt + 1}/${DB_RETRY_DELAYS_MS.length})...`);
      await new Promise((resolve) => setTimeout(resolve, DB_RETRY_DELAYS_MS[attempt]));
    }
  }
}
const originalPoolQuery = (pool as any).query.bind(pool);
const originalPoolConnect = (pool as any).connect.bind(pool);
(pool as any).query = (...args: any[]) =>
  typeof args[args.length - 1] === 'function' ? originalPoolQuery(...args) : withDbRetry(() => originalPoolQuery(...args));
(pool as any).connect = (...args: any[]) =>
  typeof args[0] === 'function' ? originalPoolConnect(...args) : withDbRetry(() => originalPoolConnect());

const app = express();
const port = Number(process.env.PORT || 4000);
// FRONTEND_ORIGIN can hold one origin or several separated by commas, e.g. "http://localhost:5173,http://127.0.0.1:5173".
const origins = (process.env.FRONTEND_ORIGIN || 'http://localhost:5173').split(',').map((o) => o.trim()).filter(Boolean);
const cookieName = process.env.COOKIE_NAME || 'ai_bridge_session';
const jwtSecret = process.env.JWT_SECRET || '';
if (jwtSecret.length < 32) throw new Error('JWT_SECRET must be at least 32 characters. Set a secure value in backend/.env.');

// AI scanner settings (set GEMINI_API_KEY in backend/.env)
const geminiKey = process.env.GEMINI_API_KEY || '';
// gemini-3.5-flash-lite is fast and made for classification/extraction. gemini-3.6-flash is the backup.
const geminiModel = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
const geminiFallbackModel = process.env.GEMINI_FALLBACK_MODEL || 'gemini-3.6-flash';
// Time allowed for ONE Gemini request attempt (milliseconds).
const geminiTimeoutMs = Number(process.env.GEMINI_TIMEOUT_MS || 25000);

type Role = 'donor' | 'ngo' | 'admin';
type SessionUser = { id: string; email: string; role: Role; displayName: string };
type AuthedRequest = Request & { auth?: SessionUser };

// Units a quantity can be measured in (same list as the dashboards).
const UNITS = ['pcs', 'kg', 'g', 'litre', 'ml', 'packets', 'boxes', 'pairs', 'sets', 'dozen'] as const;
const unitSchema = z.enum(UNITS).default('pcs');
const UNIT_SQL_LIST = UNITS.map((u) => `'${u}'`).join(',');

app.disable('x-powered-by');
// Set TRUST_PROXY=1 in .env when the API runs behind Render / Nginx / Cloudflare so req.ip is the real visitor IP
// (needed for correct per-IP rate limits).
if (process.env.TRUST_PROXY) app.set('trust proxy', Number(process.env.TRUST_PROXY) || process.env.TRUST_PROXY);

// ---------------------------------------------------------------------------
// Fulfilled quantity of an NGO request. It is calculated LIVE from the real records, so it can
// never get out of date:
//   + units pledged directly against the request (ngo_request_donations), and
//   + units of donations whose pickup the NGO CONFIRMED for this request. A pickup stays
//     "Confirmed" after the NGO marks it received (donation Completed), so completed donations count too.
// A donation is counted only once, even if it was pledged AND has a pickup schedule.
// Example: request 30 pairs, donor donates 20 and the NGO confirms/receives -> fulfilled 20, remaining 10.
// Usage in a query: "FROM ngo_requests r ${RECEIVED_JOIN}" and then read rc.got.
// ---------------------------------------------------------------------------
const RECEIVED_JOIN = `
  LEFT JOIN LATERAL (
    SELECT LEAST(r.quantity,
      COALESCE((SELECT SUM(n.quantity)
                  FROM ngo_request_donations n
                  INNER JOIN donations pledged ON pledged.id = n.donation_id
                  WHERE n.request_id = r.id AND pledged.status IN ('Scheduled', 'Completed')), 0)
      + COALESCE((SELECT SUM(dd.quantity)
                  FROM pickup_schedules s
                  INNER JOIN donations dd ON dd.id = s.donation_id
                  WHERE s.request_id = r.id AND s.status = 'Confirmed' AND dd.status <> 'Rejected'
                    AND NOT EXISTS (SELECT 1 FROM ngo_request_donations x WHERE x.donation_id = s.donation_id AND x.request_id = r.id)), 0)
    )::int AS got
  ) rc ON TRUE`;

type Queryable = { query: (text: string, params?: any[]) => Promise<any> };

async function getReceived(db: Queryable, requestId: string): Promise<number> {
  const result = await db.query(`SELECT rc.got FROM ngo_requests r ${RECEIVED_JOIN} WHERE r.id = $1`, [requestId]);
  return Number(result.rows[0]?.got || 0);
}

// Keep ngo_requests.received_quantity and status in step with the live value.
// Reaching the target -> 'Fulfilled'. Dropping below it again (pickup rescheduled/rejected, donation edited/deleted) -> 'Approved'.
async function syncRequestStatus(db: Queryable, requestId: string): Promise<void> {
  const got = await getReceived(db, requestId);
  await db.query(
    `UPDATE ngo_requests SET received_quantity = $2::int,
            status = CASE
              WHEN $2::int >= quantity AND status IN ('Pending','Approved') THEN 'Fulfilled'
              WHEN $2::int < quantity AND status = 'Fulfilled' THEN 'Approved'
              ELSE status END,
            updated_at = NOW()
     WHERE id = $1`,
    [requestId, got]
  );
}

// Run database setup before accepting requests. This prevents requests from
// racing the approval_status migration or donations table creation.
async function initializeDatabase(): Promise<void> {
  await pool.query(`
    ALTER TABLE users
    ADD COLUMN IF NOT EXISTS approval_status TEXT NOT NULL DEFAULT 'approved'
    CHECK (approval_status IN ('pending', 'approved', 'rejected'))
  `);
  await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS location_latitude DOUBLE PRECISION NULL`);
  await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS location_longitude DOUBLE PRECISION NULL`);
  console.log('User approval and geolocation schema ready.');

  await pool.query(`
    CREATE TABLE IF NOT EXISTS donations (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      donor_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      item_name TEXT NOT NULL CHECK (char_length(item_name) BETWEEN 2 AND 180),
      category TEXT NOT NULL CHECK (category IN ('Clothing','Food','Books','Electronics','Other')),
      quantity INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 10000),
      item_condition TEXT NOT NULL CHECK (item_condition IN ('New','Like new','Good','Fair')),
      pickup_address TEXT NOT NULL CHECK (char_length(pickup_address) BETWEEN 5 AND 300),
      pickup_date DATE NOT NULL,
      status TEXT NOT NULL DEFAULT 'Pending' CHECK (status IN ('Pending','Approved','Scheduled','Completed','Rejected')),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  // Unit of the quantity (kg, litre, pcs...). Old rows default to 'pcs'.
  await pool.query(`ALTER TABLE donations ADD COLUMN IF NOT EXISTS unit TEXT NOT NULL DEFAULT 'pcs' CHECK (unit IN (${UNIT_SQL_LIST}))`);
  await pool.query(`ALTER TABLE donations ADD COLUMN IF NOT EXISTS pickup_latitude DOUBLE PRECISION NULL`);
  await pool.query(`ALTER TABLE donations ADD COLUMN IF NOT EXISTS pickup_longitude DOUBLE PRECISION NULL`);
  await pool.query(`CREATE INDEX IF NOT EXISTS donations_donor_created_idx ON donations(donor_id, created_at DESC)`);
  console.log('Donations schema ready.');

  await pool.query(`
    CREATE TABLE IF NOT EXISTS ngo_requests (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      ngo_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      item_name TEXT NOT NULL CHECK (char_length(item_name) BETWEEN 2 AND 180),
      category TEXT NOT NULL CHECK (category IN ('Clothing','Food','Books','Electronics','Other')),
      quantity INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 10000),
      urgency TEXT NOT NULL DEFAULT 'Medium' CHECK (urgency IN ('Low','Medium','High','Critical')),
      needed_by DATE NULL,
      location TEXT NOT NULL CHECK (char_length(location) BETWEEN 3 AND 300),
      notes TEXT NULL,
      status TEXT NOT NULL DEFAULT 'Pending' CHECK (status IN ('Pending','Approved','Rejected','Fulfilled','Cancelled')),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS ngo_requests_owner_created_idx ON ngo_requests(ngo_id, created_at DESC)`);
  await pool.query(`ALTER TABLE ngo_requests ADD COLUMN IF NOT EXISTS received_quantity INTEGER NOT NULL DEFAULT 0 CHECK (received_quantity >= 0)`);
  // Request-specific phone, saved from the NGO request form.
  await pool.query(`ALTER TABLE ngo_requests ADD COLUMN IF NOT EXISTS contact_phone TEXT NULL`);
  // Unit of the requested quantity (kg, litre, pcs...). Old rows default to 'pcs'.
  await pool.query(`ALTER TABLE ngo_requests ADD COLUMN IF NOT EXISTS unit TEXT NOT NULL DEFAULT 'pcs' CHECK (unit IN (${UNIT_SQL_LIST}))`);
  // Persist the selected NGO request destination coordinates for map display and proximity matching.
  await pool.query(`ALTER TABLE ngo_requests ADD COLUMN IF NOT EXISTS location_latitude DOUBLE PRECISION NULL`);
  await pool.query(`ALTER TABLE ngo_requests ADD COLUMN IF NOT EXISTS location_longitude DOUBLE PRECISION NULL`);
  await pool.query(`CREATE INDEX IF NOT EXISTS ngo_requests_category_status_idx ON ngo_requests(category, status)`);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS ngo_request_donations (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      request_id UUID NOT NULL REFERENCES ngo_requests(id) ON DELETE CASCADE,
      donation_id UUID NOT NULL UNIQUE REFERENCES donations(id) ON DELETE CASCADE,
      donor_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      quantity INTEGER NOT NULL CHECK (quantity > 0),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS ngo_request_donations_request_idx ON ngo_request_donations(request_id)`);
  console.log('NGO requests schema ready.');

  // Pickup schedules: a donor schedules delivery for a matched donation, the NGO confirms or rejects it.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS pickup_schedules (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      donation_id UUID NOT NULL REFERENCES donations(id) ON DELETE CASCADE,
      request_id UUID NOT NULL REFERENCES ngo_requests(id) ON DELETE CASCADE,
      donor_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      ngo_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      pickup_address TEXT NOT NULL CHECK (char_length(pickup_address) BETWEEN 5 AND 300),
      pickup_date DATE NOT NULL,
      pickup_time TIME NOT NULL,
      note TEXT NULL CHECK (note IS NULL OR char_length(note) <= 200),
      status TEXT NOT NULL DEFAULT 'Pending' CHECK (status IN ('Pending','Confirmed','Rejected')),
      ngo_response_note TEXT NULL CHECK (ngo_response_note IS NULL OR char_length(ngo_response_note) <= 300),
      responded_at TIMESTAMPTZ NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (donation_id, request_id)
    )
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS pickup_schedules_ngo_status_idx ON pickup_schedules(ngo_id, status, updated_at DESC)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS pickup_schedules_donor_idx ON pickup_schedules(donor_id, updated_at DESC)`);

  // Delivery proof: the NGO uploads pickup/delivery photos when it schedules (confirms) the pickup,
  // and can add more until it marks the pickup received. The donor sees them in My Donations > View details.
  await pool.query(`ALTER TABLE pickup_schedules ADD COLUMN IF NOT EXISTS received_at TIMESTAMPTZ NULL`);
  // Persist the donor's exact pickup coordinates independently from the NGO destination.
  await pool.query(`ALTER TABLE pickup_schedules ADD COLUMN IF NOT EXISTS pickup_latitude DOUBLE PRECISION NULL`);
  await pool.query(`ALTER TABLE pickup_schedules ADD COLUMN IF NOT EXISTS pickup_longitude DOUBLE PRECISION NULL`);
  await pool.query(`ALTER TABLE pickup_schedules ADD COLUMN IF NOT EXISTS ngo_pickup_location_address TEXT NULL`);
  await pool.query(`ALTER TABLE pickup_schedules ADD COLUMN IF NOT EXISTS ngo_pickup_location_latitude DOUBLE PRECISION NULL`);
  await pool.query(`ALTER TABLE pickup_schedules ADD COLUMN IF NOT EXISTS ngo_pickup_location_longitude DOUBLE PRECISION NULL`);
  // Remove obsolete live-GPS tracking data and columns; NGO destination is stored separately above.
  await pool.query(`ALTER TABLE pickup_schedules DROP COLUMN IF EXISTS tracking_latitude, DROP COLUMN IF EXISTS tracking_longitude, DROP COLUMN IF EXISTS tracking_accuracy, DROP COLUMN IF EXISTS tracking_active, DROP COLUMN IF EXISTS tracking_updated_at`);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS delivery_proofs (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      schedule_id UUID NOT NULL REFERENCES pickup_schedules(id) ON DELETE CASCADE,
      donation_id UUID NOT NULL REFERENCES donations(id) ON DELETE CASCADE,
      donor_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      ngo_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK (kind IN ('Pickup','Delivered')),
      mime TEXT NOT NULL CHECK (mime IN ('image/jpeg','image/png','image/webp')),
      image BYTEA NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS delivery_proofs_schedule_idx ON delivery_proofs(schedule_id, created_at)`);
  // Extra indexes that speed up the dashboard queries and the live fulfilled-quantity calculation.
  await pool.query(`CREATE INDEX IF NOT EXISTS pickup_schedules_donation_idx ON pickup_schedules(donation_id, updated_at DESC)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS pickup_schedules_request_idx ON pickup_schedules(request_id, status)`);
  console.log('Pickup schedules and delivery proofs schema ready.');
}

// One-time repair: bring every request's stored received_quantity / status in line with the live value,
// so donations that were already completed before this fix show up straight away.
// It runs in the background AFTER the server is listening, so it never delays startup.
async function repairRequestQuantities(): Promise<void> {
  try {
    const all = await pool.query(`SELECT id FROM ngo_requests`);
    for (const row of all.rows) await syncRequestStatus(pool, row.id);
    console.log('NGO request fulfilled quantities recalculated.');
  } catch (error: any) {
    console.warn('Background quantity repair failed:', error?.message || error);
  }
}

app.use(helmet());
// PUT and DELETE are listed explicitly so browsers allow edit/delete requests from the dashboard origin.
app.use(cors({ origin: origins, credentials: true, methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'] }));

// Small body limit for normal routes. /api/scan carries a base64 image, so it
// skips this parser and uses its own larger limit (see the route below).
const smallJson = express.json({ limit: '20kb' });
// Routes that carry a base64 photo (/api/scan and NGO delivery-proof uploads) use their own larger limit.
const bigBodyPath = (p: string) => p === '/api/scan' || /^\/api\/ngo\/pickup-requests\/[^/]+\/proofs$/.test(p);
app.use((req, res, next) => (bigBodyPath(req.path) ? next() : smallJson(req, res, next)));
app.use(cookieParser());

const uuidSchema = z.string().uuid();

// Password policy: 8-72 characters, at least one uppercase, one lowercase,
// one digit, and one special character. Enforced by the backend (not just UI).
const passwordSchema = z.string()
  .min(8, 'Password must be at least 8 characters.')
  .max(72, 'Password must not exceed 72 characters.')
  .regex(/[A-Z]/, 'Password must contain at least one uppercase letter.')
  .regex(/[a-z]/, 'Password must contain at least one lowercase letter.')
  .regex(/[0-9]/, 'Password must contain at least one number.')
  .regex(/[^A-Za-z0-9]/, 'Password must contain at least one special character.');

const signupSchema = z.object({
  email: z.string().trim().email().max(254),
  password: passwordSchema,
  role: z.enum(['donor', 'ngo']),
  displayName: z.string().trim().min(2).max(120),
  phone: z.string().trim().max(30).optional().default(''),
  address: z.string().trim().max(300).optional().default(''),
  registrationNumber: z.string().trim().max(100).optional(),
});
const loginSchema = z.object({
  email: z.string().trim().email().max(254),
  password: z.string().min(1).max(72),
  role: z.enum(['donor', 'ngo', 'admin']),
});

function publicUser(row: any): SessionUser {
  return { id: row.id, email: row.email, role: row.role, displayName: row.display_name };
}
function signSession(user: SessionUser) {
  return jwt.sign({ sub: user.id, email: user.email, role: user.role, displayName: user.displayName }, jwtSecret, { expiresIn: '2h', issuer: 'ai-bridge-network', audience: 'ai-bridge-client' });
}
function setSessionCookie(res: Response, token: string) {
  res.cookie(cookieName, token, {
    httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax',
    path: '/', maxAge: 2 * 60 * 60 * 1000,
  });
}
function clearSessionCookie(res: Response) {
  res.clearCookie(cookieName, { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax', path: '/' });
}

// Short-lived cache of the donor/NGO account status. Without it, every single API call runs an extra
// database query just to re-check approval. A 5 second cache keeps the security check but removes
// most of those queries. It is cleared immediately whenever an admin approves, rejects, blocks or activates an account.
type AccountStatus = { is_active: boolean; approval_status: string } | null;
const ACCOUNT_CACHE_MS = 5000;
const accountCache = new Map<string, { account: AccountStatus; at: number }>();
function clearAccountCache() { accountCache.clear(); }
async function getAccountStatus(id: string, role: string): Promise<AccountStatus> {
  const key = `${id}:${role}`;
  const hit = accountCache.get(key);
  if (hit && Date.now() - hit.at < ACCOUNT_CACHE_MS) return hit.account;
  const accountResult = await pool.query('SELECT is_active, approval_status FROM users WHERE id = $1 AND role = $2', [id, role]);
  const account: AccountStatus = accountResult.rows[0] || null;
  accountCache.set(key, { account, at: Date.now() });
  if (accountCache.size > 5000) accountCache.clear();
  return account;
}

async function authenticate(req: AuthedRequest, res: Response, next: NextFunction) {
  const token = req.cookies?.[cookieName];
  if (!token) return res.status(401).json({ message: 'Please sign in to continue.' });
  try {
    const payload = jwt.verify(token, jwtSecret, { issuer: 'ai-bridge-network', audience: 'ai-bridge-client' }) as jwt.JwtPayload;
    if (typeof payload.sub !== 'string' || typeof payload.email !== 'string' || !['donor', 'ngo', 'admin'].includes(String(payload.role))) {
      clearSessionCookie(res);
      return res.status(401).json({ message: 'Invalid session. Please sign in again.' });
    }

    // Re-check current database status (cached for a few seconds). This prevents
    // an old session from continuing to work after a donor/NGO is rejected or pending.
    if (payload.role === 'donor' || payload.role === 'ngo') {
      const account = await getAccountStatus(payload.sub, String(payload.role));
      if (!account || !account.is_active || account.approval_status !== 'approved') {
        clearSessionCookie(res);
        const status = account?.approval_status || 'rejected';
        return res.status(403).json({
          message: status === 'pending'
            ? 'Your account is pending admin approval. You can access the portal after approval.'
            : status === 'rejected'
              ? 'Your account has not been approved. Please contact the platform administrator.'
              : 'This account is inactive. Please contact the platform administrator.',
          approvalStatus: status,
        });
      }
    }

    req.auth = { id: payload.sub, email: String(payload.email), role: payload.role as Role, displayName: String(payload.displayName || '') };
    return next();
  } catch (error) {
    if (error instanceof jwt.JsonWebTokenError || error instanceof jwt.TokenExpiredError) {
      clearSessionCookie(res);
      return res.status(401).json({ message: 'Your session has expired. Please sign in again.' });
    }
    return next(error);
  }
}
function requireRole(...roles: Role[]) {
  return (req: AuthedRequest, res: Response, next: NextFunction) => {
    if (!req.auth || !roles.includes(req.auth.role)) return res.status(403).json({ message: 'You do not have permission to access this resource.' });
    next();
  };
}

app.get('/api/health', async (_req, res) => {
  try { await pool.query('SELECT 1'); res.json({ status: 'ok', database: 'connected' }); }
  catch { res.status(503).json({ status: 'error', database: 'unavailable' }); }
});

// ---------------------------------------------------------------------------
// Address autocomplete + reverse geocoding (FREE providers, cached, automatic fallback).
//   GET /api/geocode/search?q=...&lat=..&lon=..
//   GET /api/geocode/reverse?lat=..&lon=..        (used by the "Live location" button)
// Optional .env: GEOCODE_CONTACT_EMAIL, GEOCODE_COUNTRY, GEOAPIFY_API_KEY, PHOTON_URL, NOMINATIM_URL,
//                GEOCODE_PROVIDERS, GEOCODE_HEDGE_MS
//
// Live location (reverse) is tuned for speed AND accuracy:
//   - all enabled providers are queried IN PARALLEL (no waiting for a slow one to fail first),
//   - every answer is scored by how precise it is (house number > street > area > city),
//   - as soon as a street-level answer arrives the others get a very short grace time (REVERSE_GRACE_MS),
//     then the MOST precise answer wins,
//   - results are cached by ~1 metre (5 decimals) and live-location bursts have their own higher rate limit.
// ---------------------------------------------------------------------------
const COUNTRY = (process.env.GEOCODE_COUNTRY || 'in').toLowerCase();
const CONTACT = process.env.GEOCODE_CONTACT_EMAIL || '';
const GEOAPIFY_KEY = process.env.GEOAPIFY_API_KEY || '';
const PHOTON_URL = (process.env.PHOTON_URL || 'https://photon.komoot.io').replace(/\/+$/, '');
const NOMINATIM_URL = (process.env.NOMINATIM_URL || 'https://nominatim.openstreetmap.org').replace(/\/+$/, '');
const HEDGE_MS = Number(process.env.GEOCODE_HEDGE_MS || 1400);
const TIMEOUT_MS = 4500;
// Reverse (live location) timings: hard timeout per provider, and how long to wait for a more precise
// answer after the first street-level answer has already arrived.
const REVERSE_TIMEOUT_MS = 3500;
const REVERSE_GRACE_MS = 350;
const INDIA_BBOX = '68.1,6.5,97.4,35.8'; // minLon,minLat,maxLon,maxLat
const USER_AGENT = `AI-Bridge-Network/1.0 (address search${CONTACT ? `; ${CONTACT}` : ''})`;

type Bias = { lat: number; lon: number } | null;
type Feature = {
  type: 'Feature';
  geometry: { type: 'Point'; coordinates: [number, number] };
  properties: Record<string, any>;
};
type Provider = {
  name: string;
  enabled: boolean;
  search: (q: string, bias: Bias, signal: AbortSignal) => Promise<Feature[]>;
  reverse: (lat: number, lon: number, signal: AbortSignal) => Promise<Feature[]>;
};

// ---------------------------------------------------------------- helpers
function buildLabel(p: Record<string, any>): string {
  const line1 = [p.housenumber, p.street].filter(Boolean).join(' ');
  const parts = [p.name, line1, p.district, p.city, p.state, p.postcode, p.country]
    .map((x) => String(x || '').trim()).filter(Boolean);
  const seen = new Set<string>();
  return parts.filter((x) => { const k = x.toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; }).join(', ');
}

function makeFeature(lon: number, lat: number, p: Record<string, any>): Feature | null {
  if (!Number.isFinite(lon) || !Number.isFinite(lat) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  const props = { ...p };
  props.label = String(props.label || '').trim() || buildLabel(props);
  return { type: 'Feature', geometry: { type: 'Point', coordinates: [lon, lat] }, properties: props };
}
const clean = (list: (Feature | null)[]): Feature[] => list.filter((f): f is Feature => !!f);

async function getJson(url: string, signal: AbortSignal): Promise<any> {
  const r = await fetch(url, { headers: { Accept: 'application/json', 'User-Agent': USER_AGENT }, signal });
  if (!r.ok) throw Object.assign(new Error(`HTTP ${r.status}`), { status: r.status });
  return r.json();
}

function distanceKm(aLat: number, aLon: number, bLat: number, bLon: number): number {
  const R = 6371, rad = Math.PI / 180;
  const dLat = (bLat - aLat) * rad, dLon = (bLon - aLon) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(aLat * rad) * Math.cos(bLat * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

// ---------------------------------------------------------------- Photon
const mapPhoton = (f: any): Feature | null => {
  const p = f?.properties || {};
  const c = f?.geometry?.coordinates;
  if (!Array.isArray(c)) return null;
  if (COUNTRY && p.countrycode && String(p.countrycode).toLowerCase() !== COUNTRY) return null; // keep results inside the target country
  return makeFeature(Number(c[0]), Number(c[1]), {
    name: p.name || '', street: p.street || '', housenumber: p.housenumber || '',
    district: p.district || p.locality || '', city: p.city || p.county || '', state: p.state || '',
    postcode: p.postcode || '', country: p.country || '', source: 'photon',
  });
};
const photon: Provider = {
  name: 'photon',
  enabled: true,
  async search(q, bias, signal) {
    const b = bias ? `&lat=${bias.lat}&lon=${bias.lon}` : '';
    const bbox = COUNTRY === 'in' ? `&bbox=${INDIA_BBOX}` : '';
    const data = await getJson(`${PHOTON_URL}/api/?q=${encodeURIComponent(q)}&lang=en&limit=10${b}${bbox}`, signal);
    return clean((data.features || []).map(mapPhoton));
  },
  async reverse(lat, lon, signal) {
    // limit=3 keeps the answer small and fast; the closest hit is always first.
    const data = await getJson(`${PHOTON_URL}/reverse?lat=${lat}&lon=${lon}&lang=en&limit=3`, signal);
    return clean((data.features || []).map(mapPhoton));
  },
};

// ---------------------------------------------------------------- Nominatim (throttled: max 1 request/second)
let nominatimGate: Promise<void> = Promise.resolve();
let nominatimLast = 0;
function nominatimSlot(signal: AbortSignal): Promise<void> {
  const next = nominatimGate.then(async () => {
    const wait = Math.max(0, nominatimLast + 1100 - Date.now());
    if (wait) await new Promise((r) => setTimeout(r, wait));
    nominatimLast = Date.now();
  });
  nominatimGate = next.catch(() => undefined);
  return new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true });
    next.then(resolve, reject);
  });
}
const mapNominatim = (r: any): Feature | null => {
  const a = r?.address || {};
  return makeFeature(Number(r.lon), Number(r.lat), {
    name: r.name || a.amenity || a.building || a.shop || '',
    street: a.road || a.pedestrian || '', housenumber: a.house_number || '',
    district: a.suburb || a.neighbourhood || a.quarter || '',
    city: a.city || a.town || a.village || a.county || '', state: a.state || '',
    postcode: a.postcode || '', country: a.country || '', label: r.display_name, source: 'nominatim',
  });
};
const nominatim: Provider = {
  name: 'nominatim',
  enabled: true,
  async search(q, bias, signal) {
    await nominatimSlot(signal);
    const cc = COUNTRY ? `&countrycodes=${COUNTRY}` : '';
    const email = CONTACT ? `&email=${encodeURIComponent(CONTACT)}` : '';
    const data = await getJson(`${NOMINATIM_URL}/search?q=${encodeURIComponent(q)}&format=jsonv2&addressdetails=1&limit=8&accept-language=en${cc}${email}`, signal);
    return clean((Array.isArray(data) ? data : []).map(mapNominatim));
  },
  async reverse(lat, lon, signal) {
    await nominatimSlot(signal);
    const email = CONTACT ? `&email=${encodeURIComponent(CONTACT)}` : '';
    const data = await getJson(`${NOMINATIM_URL}/reverse?lat=${lat}&lon=${lon}&format=jsonv2&addressdetails=1&zoom=18&accept-language=en${email}`, signal);
    return data && !data.error ? clean([mapNominatim(data)]) : [];
  },
};

// ---------------------------------------------------------------- Geoapify (optional, free plan)
const mapGeoapify = (f: any): Feature | null => {
  const p = f?.properties || {};
  return makeFeature(Number(p.lon), Number(p.lat), {
    name: p.name || p.address_line1 || '', street: p.street || '', housenumber: p.housenumber || '',
    district: p.suburb || p.district || '', city: p.city || p.town || p.village || p.county || '',
    state: p.state || '', postcode: p.postcode || '', country: p.country || '', label: p.formatted, source: 'geoapify',
  });
};
const geoapify: Provider = {
  name: 'geoapify',
  enabled: !!GEOAPIFY_KEY,
  async search(q, bias, signal) {
    const b = bias ? `&bias=proximity:${bias.lon},${bias.lat}` : '';
    const data = await getJson(`https://api.geoapify.com/v1/geocode/autocomplete?text=${encodeURIComponent(q)}&filter=countrycode:${COUNTRY}${b}&limit=8&lang=en&format=geojson&apiKey=${GEOAPIFY_KEY}`, signal);
    return clean((data.features || []).map(mapGeoapify));
  },
  async reverse(lat, lon, signal) {
    const data = await getJson(`https://api.geoapify.com/v1/geocode/reverse?lat=${lat}&lon=${lon}&lang=en&format=geojson&apiKey=${GEOAPIFY_KEY}`, signal);
    return clean((data.features || []).map(mapGeoapify));
  },
};

const REGISTRY: Record<string, Provider> = { photon, nominatim, geoapify };
const chain: Provider[] = (process.env.GEOCODE_PROVIDERS || 'photon,nominatim,geoapify')
  .split(',').map((s) => REGISTRY[s.trim()]).filter((p): p is Provider => !!p && p.enabled);
if (!chain.length) chain.push(photon);

// ---------------------------------------------------------------- circuit breaker
// 3 failures in a row -> provider is skipped for 60 seconds, then it gets another chance.
const breaker = new Map<string, { fails: number; openUntil: number }>();
const isOpen = (name: string) => (breaker.get(name)?.openUntil || 0) > Date.now();
function recordOk(name: string) { breaker.set(name, { fails: 0, openUntil: 0 }); }
function recordFail(name: string) {
  const b = breaker.get(name) || { fails: 0, openUntil: 0 };
  b.fails += 1;
  if (b.fails >= 3) { b.openUntil = Date.now() + 60_000; b.fails = 0; console.warn(`Geocode provider ${name} paused for 60 s after repeated failures.`); }
  breaker.set(name, b);
}

// ---------------------------------------------------------------- hedged execution
// Start the best provider. If it is slow (HEDGE_MS) or fails, start the next in parallel.
// The first provider that returns at least one result wins and the others are cancelled.
async function runChain(call: (p: Provider, s: AbortSignal) => Promise<Feature[]>, providerOrder: Provider[] = chain): Promise<{ features: Feature[]; provider: string }> {
  const live = providerOrder.filter((p) => !isOpen(p.name));
  const order = live.length ? live : providerOrder; // if everything is paused, try anyway
  const controllers: AbortController[] = [];
  return new Promise((resolve, reject) => {
    let started = 0, finished = 0, done = false;
    let lastEmpty: { features: Feature[]; provider: string } | null = null;
    let timer: NodeJS.Timeout | undefined;
    const finish = (fn: () => void) => { if (done) return; done = true; clearTimeout(timer); controllers.forEach((c) => c.abort()); fn(); };
    const settle = () => {
      finished++;
      if (done) return;
      if (started < order.length) return startNext();
      if (finished >= started) finish(() => (lastEmpty ? resolve(lastEmpty) : reject(new Error('All geocode providers failed'))));
    };
    const startNext = () => {
      if (done || started >= order.length) return;
      const provider = order[started++];
      const ctrl = new AbortController();
      controllers.push(ctrl);
      const t = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
      call(provider, ctrl.signal).then((features) => {
        clearTimeout(t);
        recordOk(provider.name);
        if (features.length) return finish(() => resolve({ features, provider: provider.name }));
        lastEmpty = { features, provider: provider.name };
        settle();
      }).catch((e) => {
        clearTimeout(t);
        if (!done) { recordFail(provider.name); console.warn(`Geocode provider ${provider.name} failed:`, e?.name === 'AbortError' ? 'timeout' : e?.message || e); }
        settle();
      });
      clearTimeout(timer);
      if (started < order.length) timer = setTimeout(startNext, HEDGE_MS);
    };
    startNext();
  });
}

// ---------------------------------------------------------------- parallel search (fast response + multi-provider accuracy)
// Search all healthy providers together. Return after a short merge window once a useful
// answer arrives, so Photon/Geoapify can provide speed while Nominatim can improve coverage.
function searchPrecisionScore(f: Feature, q: string): number {
  const p = f.properties || {};
  const label = String(p.label || '').toLowerCase();
  const name = String(p.name || '').toLowerCase();
  const query = q.toLowerCase();
  let score = 0;
  if (name === query) score += 9;
  else if (name.startsWith(query)) score += 6;
  else if (name.includes(query)) score += 3;
  if (label.includes(query)) score += 2;
  if (p.housenumber) score += 3;
  if (p.street) score += 2;
  if (p.postcode) score += 1.5;
  if (p.city) score += 1;
  if (p.state) score += 0.5;
  return score;
}
async function searchBest(q: string, bias: Bias): Promise<{ features: Feature[]; provider: string }> {
  const live = chain.filter((p) => !isOpen(p.name));
  const providers = live.length ? live : chain;
  const controllers = providers.map(() => new AbortController());
  const answers: { provider: string; features: Feature[] }[] = [];
  const startedAt = Date.now();
  let firstUsefulAt = 0;
  await Promise.race([
    Promise.all(providers.map(async (provider, index) => {
      const ctrl = controllers[index];
      const timeout = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
      try {
        const features = await provider.search(q, bias, ctrl.signal);
        recordOk(provider.name);
        if (features.length) {
          answers.push({ provider: provider.name, features });
          if (!firstUsefulAt) firstUsefulAt = Date.now();
        }
      } catch (error: any) {
        recordFail(provider.name);
        if (error?.name !== 'AbortError') console.warn(`Geocode provider ${provider.name} failed:`, error?.message || error);
      } finally { clearTimeout(timeout); }
    })),
    (async () => {
      while (!firstUsefulAt && Date.now() - startedAt < TIMEOUT_MS) await new Promise((r) => setTimeout(r, 40));
      if (firstUsefulAt) await new Promise((r) => setTimeout(r, 260));
      else await new Promise((r) => setTimeout(r, TIMEOUT_MS));
    })(),
  ]);
  controllers.forEach((controller) => controller.abort());
  if (!answers.length) throw new Error('All geocode providers failed or returned no results');
  const merged: Feature[] = [];
  const seen = new Set<string>();
  for (const answer of answers) for (const feature of answer.features) {
    const [lon, lat] = feature.geometry.coordinates;
    const key = `${String(feature.properties.label || '').toLowerCase()}|${lon.toFixed(4)},${lat.toFixed(4)}`;
    if (!seen.has(key)) { seen.add(key); merged.push(feature); }
  }
  const provider = answers.sort((a, b) => Math.max(...b.features.map((f) => searchPrecisionScore(f, q))) - Math.max(...a.features.map((f) => searchPrecisionScore(f, q)) ))[0].provider;
  return { features: merged, provider };
}

// ---------------------------------------------------------------- precise reverse geocoding (live location)
// How precise is one address? house number > street > area > city. Used to pick the best answer.
function precisionScore(f: Feature): number {
  const p = f.properties || {};
  let score = 0;
  if (p.housenumber) score += 4;
  if (p.street) score += 3;
  if (p.name) score += 1;
  if (p.district) score += 1.5;
  if (p.city) score += 1;
  if (p.postcode) score += 0.5;
  return score;
}

// Query ALL healthy providers at the same moment. The most precise answer wins:
//  - a street-level answer arrives -> wait only REVERSE_GRACE_MS for a possibly better one, then answer,
//  - otherwise wait for the remaining providers (up to REVERSE_TIMEOUT_MS) and use the best they gave.
async function reverseBest(lat: number, lon: number): Promise<{ features: Feature[]; provider: string }> {
  const live = chain.filter((p) => !isOpen(p.name));
  const order = live.length ? live : chain;
  const controllers: AbortController[] = [];
  return new Promise((resolve, reject) => {
    const answers: { features: Feature[]; provider: string; score: number }[] = [];
    let finished = 0, done = false;
    let graceTimer: NodeJS.Timeout | undefined;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(graceTimer);
      controllers.forEach((c) => c.abort());
      if (!answers.length) return reject(new Error('All geocode providers failed'));
      answers.sort((a, b) => b.score - a.score);
      const best = answers[0];
      // The most precise provider's results come first; other providers' results follow as extra suggestions.
      const seen = new Set<string>();
      const merged: Feature[] = [];
      for (const a of answers) {
        for (const f of a.features) {
          const key = String(f.properties.label || '').toLowerCase();
          if (seen.has(key)) continue;
          seen.add(key);
          merged.push(f);
        }
      }
      resolve({ features: merged.slice(0, 5), provider: best.provider });
    };
    for (const provider of order) {
      const ctrl = new AbortController();
      controllers.push(ctrl);
      const t = setTimeout(() => ctrl.abort(), REVERSE_TIMEOUT_MS);
      provider.reverse(lat, lon, ctrl.signal).then((features) => {
        clearTimeout(t);
        recordOk(provider.name);
        if (features.length && !done) {
          const score = Math.max(...features.map(precisionScore));
          answers.push({ features, provider: provider.name, score });
          if (score >= 7) finish(); // house number + street: cannot get more precise, answer immediately
          else if (score >= 3 && !graceTimer) graceTimer = setTimeout(finish, REVERSE_GRACE_MS); // street level: brief grace for a better one
        }
      }).catch((e) => {
        clearTimeout(t);
        if (!done) { recordFail(provider.name); console.warn(`Reverse geocode provider ${provider.name} failed:`, e?.name === 'AbortError' ? 'timeout' : e?.message || e); }
      }).finally(() => {
        finished++;
        if (finished >= order.length) finish();
      });
    }
  });
}

// ---------------------------------------------------------------- ranking + de-duplication
function rank(features: Feature[], q: string, bias: Bias): Feature[] {
  const query = q.toLowerCase();
  const seen = new Set<string>();
  const scored = features.map((f, i) => {
    const [lon, lat] = f.geometry.coordinates;
    const name = String(f.properties.name || '').toLowerCase();
    const label = String(f.properties.label || '').toLowerCase();
    let score = -i * 0.6; // keep the provider's own order as the base
    if (name.startsWith(query)) score += 3;
    else if (name.includes(query)) score += 1.5;
    if (label.includes(query)) score += 1;
    if (bias) score -= Math.min(distanceKm(bias.lat, bias.lon, lat, lon) / 40, 6); // nearer = better
    return { f, score };
  }).sort((a, b) => b.score - a.score);
  const out: Feature[] = [];
  for (const { f } of scored) {
    const key = `${String(f.properties.label).toLowerCase()}|${f.geometry.coordinates[0].toFixed(4)},${f.geometry.coordinates[1].toFixed(4)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(f);
    if (out.length >= 7) break;
  }
  return out;
}

// ---------------------------------------------------------------- cache (LRU + TTL + in-flight de-duplication)
type Entry = { data: any; fresh: number; stale: number };
const FRESH_MS = 30 * 60 * 1000;
const STALE_MS = 24 * 60 * 60 * 1000;
const MAX_ENTRIES = 4000;
const cache = new Map<string, Entry>();
const inflight = new Map<string, Promise<any>>();
function cacheGet(key: string, allowStale = false) {
  const e = cache.get(key);
  if (!e) return null;
  const now = Date.now();
  if (now > e.stale) { cache.delete(key); return null; }
  if (now > e.fresh && !allowStale) return null;
  cache.delete(key); cache.set(key, e);
  return e.data;
}
function cacheSet(key: string, data: any) {
  cache.set(key, { data, fresh: Date.now() + FRESH_MS, stale: Date.now() + STALE_MS });
  if (cache.size > MAX_ENTRIES) cache.delete(cache.keys().next().value as string);
}
async function cached<T>(key: string, load: () => Promise<T>): Promise<T> {
  const hit = cacheGet(key);
  if (hit) return hit;
  const running = inflight.get(key);
  if (running) return running;
  const p = load()
    .then((v) => { cacheSet(key, v); return v; })
    .catch((e) => { const stale = cacheGet(key, true); if (stale) return stale; throw e; })
    .finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

// ---------------------------------------------------------------- rate limit (per IP, 1 minute window)
const hits = new Map<string, number[]>();
function allow(ip: string): boolean {
  const now = Date.now();
  const recent = (hits.get(ip) || []).filter((t) => now - t < 60_000);
  if (recent.length >= 90) { hits.set(ip, recent); return false; }
  recent.push(now); hits.set(ip, recent);
  if (hits.size > 10000) hits.clear();
  return true;
}
// Separate, higher limit for the live-location button so repeated GPS taps never block address search.
const reverseHits = new Map<string, number[]>();
function allowReverse(ip: string): boolean {
  const now = Date.now();
  const recent = (reverseHits.get(ip) || []).filter((t) => now - t < 60_000);
  if (recent.length >= 240) { reverseHits.set(ip, recent); return false; }
  recent.push(now); reverseHits.set(ip, recent);
  if (reverseHits.size > 10000) reverseHits.clear();
  return true;
}

// ---------------------------------------------------------------- routes
function registerGeocodeRoutes(server: express.Express): void {
  console.log(`Geocoding providers (priority order): ${chain.map((p) => p.name).join(' > ')}`);

  // GET /api/geocode/search?q=...&lat=..&lon=..   (lat/lon optional: the user's location, ranks nearby results first)
  server.get('/api/geocode/search', async (req, res) => {
    const q = String(req.query.q || '').trim().replace(/\s+/g, ' ').slice(0, 180);
    if (q.length < 3) return res.json({ features: [] });
    if (!allow(String(req.ip || req.socket.remoteAddress || 'unknown'))) {
      return res.status(429).json({ message: 'Too many address searches. Please wait a moment and try again.' });
    }
    const lat = Number(req.query.lat), lon = Number(req.query.lon);
    const bias: Bias = Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180 && (lat || lon) ? { lat, lon } : null;
    const key = `s:${q.toLowerCase()}|${bias ? `${bias.lat.toFixed(1)},${bias.lon.toFixed(1)}` : '-'}`;
    try {
      const result = await cached(key, async () => {
        const { features, provider } = await searchBest(q, bias);
        return { features: rank(features, q, bias), provider };
      });
      res.set('Cache-Control', 'public, max-age=300');
      return res.json(result);
    } catch {
      console.warn('Address search failed for query:', q, 'Providers:', chain.map((p) => p.name).join(', '));
      return res.status(503).json({ message: 'Address suggestions are temporarily unavailable. Check backend internet access and geocoding provider configuration, then try again.' });
    }
  });

  // GET /api/geocode/reverse?lat=..&lon=..   (live location button: exact GPS point -> most precise street address)
  server.get('/api/geocode/reverse', async (req, res) => {
    const lat = Number(req.query.lat), lon = Number(req.query.lon);
    if (!Number.isFinite(lat) || lat < -90 || lat > 90 || !Number.isFinite(lon) || lon < -180 || lon > 180) {
      return res.status(400).json({ message: 'Valid latitude and longitude are required.' });
    }
    if (!allowReverse(String(req.ip || req.socket.remoteAddress || 'unknown'))) {
      return res.status(429).json({ message: 'Too many requests. Please wait a moment.' });
    }
    // 5 decimals is about 1 metre, so the cached address is still exact for the same spot.
    const key = `r:${lat.toFixed(5)},${lon.toFixed(5)}`;
    try {
      const result = await cached(key, () => reverseBest(lat, lon));
      res.set('Cache-Control', 'public, max-age=300');
      return res.json(result);
    } catch {
      console.warn('Reverse geocoding failed for coordinates:', lat, lon);
      return res.status(503).json({ message: 'Could not resolve a street address for this GPS point. The coordinates are still available.' });
    }
  });
}

registerGeocodeRoutes(app);

app.post('/api/auth/signup', async (req, res, next) => {
  try {
    const parsed = signupSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: 'Please check your details. Password must be at least 8 characters.', errors: parsed.error.flatten().fieldErrors });
    const data = parsed.data;
    if (data.role === 'ngo' && !data.registrationNumber?.trim()) return res.status(400).json({ message: 'NGO registration number is required.' });
    const passwordHash = await bcrypt.hash(data.password, 12);
    const email = data.email.toLowerCase();
    await pool.query(
      `INSERT INTO users (email, password_hash, role, display_name, phone, address, ngo_registration_number, approval_status)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [email, passwordHash, data.role, data.displayName, data.phone || null, data.address || null, data.role === 'ngo' ? data.registrationNumber!.trim() : null, 'pending']
    );
    // Donor and NGO accounts must both be approved by an administrator.
    // Never issue a session cookie while the account is pending.
    return res.status(201).json({
      message: data.role === 'ngo'
        ? 'NGO registration submitted successfully. Your account is pending admin approval; you can log in after approval.'
        : 'Donor account created successfully. Your account is pending admin approval; you can log in after approval.',
      approvalRequired: true,
      approvalStatus: 'pending',
    });
  } catch (error: any) {
    if (error?.code === '23505') return res.status(409).json({ message: 'An account with this email already exists.' });
    next(error);
  }
});

app.post('/api/auth/login', async (req, res, next) => {
  try {
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: 'Enter a valid email and password.' });
    const { email: rawEmail, password, role } = parsed.data;
    const result = await pool.query('SELECT id,email,password_hash,role,display_name,is_active,approval_status FROM users WHERE email=$1', [rawEmail.toLowerCase()]);
    const row = result.rows[0];
    if (!row || !row.is_active || row.role !== role || !(await bcrypt.compare(password, row.password_hash))) {
      return res.status(401).json({ message: 'Invalid email, password, or portal selection.' });
    }
    if ((row.role === 'donor' || row.role === 'ngo') && row.approval_status !== 'approved') {
      const accountType = row.role === 'ngo' ? 'NGO' : 'Donor';
      if (row.approval_status === 'rejected') {
        return res.status(403).json({ message: `Your ${accountType} account was not approved. Please contact the platform administrator.`, approvalStatus: 'rejected' });
      }
      return res.status(403).json({ message: `Your ${accountType} account is pending admin approval. You can log in after an admin approves it.`, approvalStatus: 'pending' });
    }
    const user = publicUser(row);
    setSessionCookie(res, signSession(user));
    return res.json({ message: 'Signed in successfully.', user });
  } catch (error) { next(error); }
});

app.post('/api/auth/logout', (_req, res) => { clearSessionCookie(res); res.status(200).json({ message: 'Signed out successfully.' }); });
app.get('/api/auth/me', authenticate, (req: AuthedRequest, res) => res.json({ user: req.auth }));
app.get('/api/portal/donor', authenticate, requireRole('donor'), (req: AuthedRequest, res) => res.json({ message: 'Donor portal access granted.', user: req.auth }));
app.get('/api/portal/ngo', authenticate, requireRole('ngo'), (req: AuthedRequest, res) => res.json({ message: 'NGO portal access granted.', user: req.auth }));
app.get('/api/portal/admin', authenticate, requireRole('admin'), (req: AuthedRequest, res) => res.json({ message: 'Admin portal access granted.', user: req.auth }));

// Reject impossible dates such as 2026-02-30, not just malformed strings.
function isRealIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return parsed.getUTCFullYear() === year &&
    parsed.getUTCMonth() === month - 1 &&
    parsed.getUTCDate() === day;
}

// Donor donation records. Every query is scoped to the authenticated donor.
const donationSchema = z.object({
  itemName: z.string().trim().min(2).max(180),
  category: z.enum(['Clothing', 'Food', 'Books', 'Electronics', 'Other']),
  quantity: z.coerce.number().int().min(1).max(10000),
  unit: unitSchema,
  condition: z.enum(['New', 'Like new', 'Good', 'Fair']),
  pickupAddress: z.string().trim().min(5).max(300),
  pickupLatitude: z.number().finite().min(-90).max(90).nullable().optional(),
  pickupLongitude: z.number().finite().min(-180).max(180).nullable().optional(),
  pickupDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD date format'),
});

// Each donation also carries its latest pickup schedule (if any), including the NGO's
// confirm/reject answer, the received time and the delivery proof photos uploaded by the NGO,
// so the donor's My Donations > View details can show the outcome.
// pledgedRequestId is set when the donation was pledged directly to an NGO request.
app.get('/api/donations', authenticate, requireRole('donor'), async (req: AuthedRequest, res, next) => {
  try {
    const result = await pool.query(
      `SELECT d.id, d.item_name AS "itemName", d.category AS type, d.quantity, d.unit, d.item_condition AS condition,
              d.pickup_address AS "pickupAddress", d.pickup_latitude AS "pickupLatitude", d.pickup_longitude AS "pickupLongitude", TO_CHAR(d.pickup_date, 'YYYY-MM-DD') AS "pickupDate",
              d.status, d.created_at AS "createdAt", d.updated_at AS "updatedAt",
              nrd.request_id AS "pledgedRequestId",
              CASE WHEN ps.id IS NULL THEN NULL ELSE json_build_object(
                'id', ps.id,
                'requestId', ps.request_id,
                'pickupAddress', ps.pickup_address,
                'pickupLatitude', ps.pickup_latitude,
                'pickupLongitude', ps.pickup_longitude,
                'ngoPickupLocationAddress', ps.ngo_pickup_location_address,
                'ngoPickupLocationLatitude', ps.ngo_pickup_location_latitude,
                'ngoPickupLocationLongitude', ps.ngo_pickup_location_longitude,
                'pickupDate', TO_CHAR(ps.pickup_date, 'YYYY-MM-DD'),
                'pickupTime', TO_CHAR(ps.pickup_time, 'HH24:MI'),
                'note', ps.note,
                'status', ps.status,
                'ngoResponseNote', ps.ngo_response_note,
                'respondedAt', ps.responded_at,
                'receivedAt', ps.received_at,
                'proofs', (SELECT COALESCE(json_agg(json_build_object('id', p.id, 'kind', p.kind, 'createdAt', p.created_at) ORDER BY p.created_at), '[]'::json)
                           FROM delivery_proofs p WHERE p.schedule_id = ps.id)
              ) END AS schedule
       FROM donations d
       LEFT JOIN ngo_request_donations nrd ON nrd.donation_id = d.id
       LEFT JOIN LATERAL (
         SELECT s.* FROM pickup_schedules s
         WHERE s.donation_id = d.id
         ORDER BY s.updated_at DESC LIMIT 1
       ) ps ON TRUE
       WHERE d.donor_id = $1 ORDER BY d.created_at DESC`,
      [req.auth!.id]
    );
    res.set('Cache-Control', 'no-store');
    return res.json({ donations: result.rows });
  } catch (error) { next(error); }
});

app.post('/api/donations', authenticate, requireRole('donor'), async (req: AuthedRequest, res, next) => {
  try {
    const parsed = donationSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: 'Please check all donation details.', errors: parsed.error.flatten().fieldErrors });
    const data = parsed.data;
    if (!isRealIsoDate(data.pickupDate)) {
      return res.status(400).json({ message: 'Enter a valid pickup date in YYYY-MM-DD format.' });
    }
    const dateCheck = await pool.query(
      'SELECT $1::date >= CURRENT_DATE AS valid',
      [data.pickupDate]
    );
    if (!dateCheck.rows[0]?.valid) {
      return res.status(400).json({ message: 'Pickup date must be today or a future date.' });
    }
    const result = await pool.query(
      `INSERT INTO donations (donor_id, item_name, category, quantity, unit, item_condition, pickup_address, pickup_date, pickup_latitude, pickup_longitude)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
       RETURNING id, item_name AS "itemName", category AS type, quantity, unit, item_condition AS condition,
                 pickup_address AS "pickupAddress", pickup_latitude AS "pickupLatitude", pickup_longitude AS "pickupLongitude", TO_CHAR(pickup_date, 'YYYY-MM-DD') AS "pickupDate", status, created_at AS "createdAt"`,
      [req.auth!.id, data.itemName, data.category, data.quantity, data.unit, data.condition, data.pickupAddress, data.pickupDate, data.pickupLatitude ?? null, data.pickupLongitude ?? null]
    );
    return res.status(201).json({ message: 'Donation submitted successfully and is awaiting review.', donation: result.rows[0] });
  } catch (error) { next(error); }
});

// ---------------------------------------------------------------------------
// Edit / delete a donation. Only the donor's own donation, and only while it is still
// 'Pending' and has no pickup schedule yet (once a pickup is arranged it is locked).
// A donation pledged to an NGO request keeps its item, category and unit; changing its quantity
// (or deleting it) also updates the request's fulfilled quantity so the NGO's numbers stay correct.
// ---------------------------------------------------------------------------
const DONATION_LOCK_MESSAGE = 'Only a Pending donation that has no pickup schedule can be changed.';

app.put('/api/donations/:id', authenticate, requireRole('donor'), async (req: AuthedRequest, res, next) => {
  const client = await pool.connect();
  try {
    if (!uuidSchema.safeParse(req.params.id).success) return res.status(404).json({ message: 'Donation not found.' });
    const parsed = donationSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: 'Please check all donation details.', errors: parsed.error.flatten().fieldErrors });
    const data = parsed.data;
    if (!isRealIsoDate(data.pickupDate)) return res.status(400).json({ message: 'Enter a valid pickup date in YYYY-MM-DD format.' });

    await client.query('BEGIN');
    const found = await client.query(
      `SELECT d.id, d.status, d.item_name, d.category, d.unit,
              TO_CHAR(d.pickup_date, 'YYYY-MM-DD') AS pickup_date_str,
              nrd.request_id, nrd.quantity AS pledged_quantity,
              EXISTS (SELECT 1 FROM pickup_schedules s WHERE s.donation_id = d.id) AS has_schedule
       FROM donations d
       LEFT JOIN ngo_request_donations nrd ON nrd.donation_id = d.id
       WHERE d.id = $1 AND d.donor_id = $2
       FOR UPDATE OF d`,
      [req.params.id, req.auth!.id]
    );
    const current = found.rows[0];
    if (!current) { await client.query('ROLLBACK'); return res.status(404).json({ message: 'Donation not found.' }); }
    if (current.status !== 'Pending' || current.has_schedule) {
      await client.query('ROLLBACK');
      return res.status(409).json({ message: DONATION_LOCK_MESSAGE });
    }
    // Only a changed date has to be today or later (an unchanged date may already be in the past).
    if (data.pickupDate !== current.pickup_date_str) {
      const dateCheck = await client.query('SELECT $1::date >= CURRENT_DATE AS valid', [data.pickupDate]);
      if (!dateCheck.rows[0]?.valid) { await client.query('ROLLBACK'); return res.status(400).json({ message: 'Pickup date must be today or a future date.' }); }
    }

    let itemName = data.itemName, category: string = data.category, unit: string = data.unit;
    if (current.request_id) {
      // Pledged to an NGO request: item, category and unit stay as pledged.
      itemName = current.item_name; category = current.category; unit = current.unit;
      const delta = data.quantity - Number(current.pledged_quantity);
      if (delta !== 0) {
        const reqResult = await client.query(`SELECT id, quantity FROM ngo_requests WHERE id = $1 FOR UPDATE`, [current.request_id]);
        const request = reqResult.rows[0];
        if (request && delta > 0) {
          const remaining = Number(request.quantity) - await getReceived(client, request.id);
          if (delta > remaining) {
            await client.query('ROLLBACK');
            return res.status(409).json({ message: `The NGO needs only ${Math.max(remaining, 0)} more ${unit}. Lower the quantity.` });
          }
        }
        await client.query(`UPDATE ngo_request_donations SET quantity = $2 WHERE donation_id = $1`, [current.id, data.quantity]);
      }
    }

    const updated = await client.query(
      `UPDATE donations SET item_name = $3, category = $4, quantity = $5, unit = $6, item_condition = $7,
              pickup_address = $8, pickup_date = $9, pickup_latitude = $10, pickup_longitude = $11, updated_at = NOW()
       WHERE id = $1 AND donor_id = $2
       RETURNING id, item_name AS "itemName", category AS type, quantity, unit, item_condition AS condition,
                 pickup_address AS "pickupAddress", pickup_latitude AS "pickupLatitude", pickup_longitude AS "pickupLongitude", TO_CHAR(pickup_date, 'YYYY-MM-DD') AS "pickupDate", status, created_at AS "createdAt"`,
      [current.id, req.auth!.id, itemName, category, data.quantity, unit, data.condition, data.pickupAddress, data.pickupDate, data.pickupLatitude ?? null, data.pickupLongitude ?? null]
    );
    if (current.request_id) await syncRequestStatus(client, current.request_id);
    await client.query('COMMIT');
    return res.json({ message: 'Donation updated successfully.', donation: updated.rows[0] });
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch { /* transaction may not have started */ }
    next(error);
  } finally { client.release(); }
});

app.delete('/api/donations/:id', authenticate, requireRole('donor'), async (req: AuthedRequest, res, next) => {
  const client = await pool.connect();
  try {
    if (!uuidSchema.safeParse(req.params.id).success) return res.status(404).json({ message: 'Donation not found.' });
    await client.query('BEGIN');
    const found = await client.query(
      `SELECT d.id, d.status, nrd.request_id,
              EXISTS (SELECT 1 FROM pickup_schedules s WHERE s.donation_id = d.id) AS has_schedule
       FROM donations d
       LEFT JOIN ngo_request_donations nrd ON nrd.donation_id = d.id
       WHERE d.id = $1 AND d.donor_id = $2
       FOR UPDATE OF d`,
      [req.params.id, req.auth!.id]
    );
    const current = found.rows[0];
    if (!current) { await client.query('ROLLBACK'); return res.status(404).json({ message: 'Donation not found.' }); }
    if (current.status !== 'Pending' || current.has_schedule) {
      await client.query('ROLLBACK');
      return res.status(409).json({ message: DONATION_LOCK_MESSAGE });
    }
    if (current.request_id) await client.query(`SELECT id FROM ngo_requests WHERE id = $1 FOR UPDATE`, [current.request_id]);
    await client.query(`DELETE FROM donations WHERE id = $1 AND donor_id = $2`, [current.id, req.auth!.id]);
    // The pledge row is removed with the donation, so the quantity goes back to the NGO request.
    if (current.request_id) await syncRequestStatus(client, current.request_id);
    await client.query('COMMIT');
    return res.json({ message: 'Donation deleted.' });
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch { /* transaction may not have started */ }
    next(error);
  } finally { client.release(); }
});

// ---------------------------------------------------------------------------
// Gemini helper shared by the image scanner and the voice extractor.
// - Tries GEMINI_MODEL first, then GEMINI_FALLBACK_MODEL.
// - 429 / 500 / 503: retried on the same model with a short backoff (2 attempts per model).
// - Timeout (504) or 404 (unknown model): moves straight on to the fallback model, because
//   retrying the same slow/unknown model would only make the donor wait longer.
// Returns the last response/data (ok or not) so the caller can build a friendly error message.
// ---------------------------------------------------------------------------
async function callGemini(requestBody: string): Promise<{ response: any; data: any }> {
  const models = geminiFallbackModel && geminiFallbackModel !== geminiModel ? [geminiModel, geminiFallbackModel] : [geminiModel];
  const retrySameModel = [429, 500, 503];
  const skipToNextModel = [504, 404];
  let response: any = { ok: false, status: 504 };
  let data: any = {};
  for (const model of models) {
    for (let attempt = 0; attempt < 2; attempt++) {
      const startedAt = Date.now();
      try {
        response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-goog-api-key': geminiKey },
          body: requestBody,
          signal: AbortSignal.timeout(geminiTimeoutMs), // keep scanner responsive
        });
        data = await response.json().catch(() => ({}));
        console.log(`Gemini ${model} answered ${response.status} in ${Date.now() - startedAt} ms`);
      } catch (e: any) {
        console.warn(`Gemini ${model} request failed after ${Date.now() - startedAt} ms:`, e?.name || e);
        response = { ok: false, status: 504 };
        data = {};
      }
      if (response.ok) return { response, data };
      if (skipToNextModel.includes(response.status)) break; // go to the fallback model
      if (!retrySameModel.includes(response.status)) return { response, data }; // e.g. 400/403: another model will not help
      console.warn(`Gemini ${response.status} on ${model} (attempt ${attempt + 1}/2), retrying...`);
      await new Promise((resolve) => setTimeout(resolve, 500 * (attempt + 1)));
    }
  }
  return { response, data };
}

// ---------------------------------------------------------------------------
// AI Item Scanner: POST /api/scan  { image: "data:image/jpeg;base64,..." }
// Identifies the main donation item in a photo using the Google Gemini API.
// The API key stays on the server and is never sent to the browser.
// ---------------------------------------------------------------------------
const SCAN_ITEMS = [
  'T-Shirts', 'Shirts', 'Trousers', 'Jeans', 'Sweaters', 'Jackets', 'Blankets', 'School Uniforms', 'Shoes', 'Sarees',
  'Rice', 'Wheat Flour', 'Pulses (Dal)', 'Cooking Oil', 'Sugar', 'Salt', 'Packaged Food', 'Canned Food', 'Baby Food', 'Dry Fruits',
  'School Textbooks', 'Story Books', 'Notebooks', 'Dictionaries', 'Competitive Exam Books', 'Children Books', 'Reference Books', 'Workbooks', 'Encyclopedias', 'Drawing Books',
  'Laptops', 'Desktop Computers', 'Tablets', 'Smartphones', 'Keyboards', 'Computer Mouse', 'Monitors', 'Printers', 'Headphones', 'Chargers',
  'School Bags', 'Stationery Kits', 'Pens and Pencils', 'Water Bottles', 'Utensils', 'Cookware', 'Furniture', 'Chairs', 'Tables', 'First Aid Kits',
];
const SCAN_CONDITIONS = ['New', 'Like new', 'Good', 'Fair'];
const SCAN_SYSTEM = `You are a strict visual classifier for a charity donation intake scanner.
The only valid target classes are these exact supported donation items: ${JSON.stringify(SCAN_ITEMS)}.
Inspect the image itself. Only identify an item that is visibly present and clearly matches one supported class. Do not infer from background, labels, context, or imagined contents. If the image is unrelated, blank, blurry, obstructed, contains no clearly identifiable supported donated item, or the item is not in the supported list, set itemName to "Others", confidence to 0, quantity to 0, customName to "", and description to a short reason. Do NOT force a nearest class.
Return ONLY valid JSON with keys:
"itemName": exact supported class or "Others",
"customName": always "",
"condition": one of ${JSON.stringify(SCAN_CONDITIONS)} (use "Good" only if a supported item is clearly identified),
"quantity": count only distinct visible units of the identified supported item; use 0 when unknown or invalid; do not estimate unseen items,
"unit": one of ${JSON.stringify(UNITS)} (natural unit),
"confidence": calibrated number 0-1 for correct supported-class identification,
"description": concise visual summary.
For ambiguous class or low confidence, use Others and confidence below 0.55. Never claim accuracy is certain.`;

// Simple per-donor limit (10 scans per minute) to protect API cost.
const scanHits = new Map<string, number[]>();
function scanRateLimited(userId: string): boolean {
  const now = Date.now();
  const recent = (scanHits.get(userId) || []).filter((t) => now - t < 60_000);
  if (recent.length >= 10) { scanHits.set(userId, recent); return true; }
  recent.push(now); scanHits.set(userId, recent); return false;
}

app.post('/api/scan', authenticate, requireRole('donor'), express.json({ limit: '8mb' }), async (req: AuthedRequest, res, next) => {
  try {
    if (!geminiKey) return res.status(503).json({ message: 'AI scanning is not configured on the server. Add GEMINI_API_KEY to backend/.env and restart.' });
    if (scanRateLimited(req.auth!.id)) return res.status(429).json({ message: 'Too many scans. Please wait a minute and try again.' });

    const image = String(req.body?.image || '');
    const match = image.match(/^data:(image\/(?:jpeg|png|webp|gif));base64,([A-Za-z0-9+/=]+)$/);
    if (!match) return res.status(400).json({ message: 'Send a JPG, PNG or WebP image.' });

    const requestBody = JSON.stringify({
      systemInstruction: { parts: [{ text: SCAN_SYSTEM }] },
      contents: [{
        role: 'user',
        parts: [
          { inline_data: { mime_type: match[1], data: match[2] } },
          { text: 'Identify the main donation item in this photo.' },
        ],
      }],
      generationConfig: { responseMimeType: 'application/json', maxOutputTokens: 1024 },
    });
    // Google returns 503/429 during demand spikes and can time out. callGemini retries and
    // falls back to GEMINI_FALLBACK_MODEL before giving up.
    const { response: aiResponse, data: aiData } = await callGemini(requestBody);
    if (!aiResponse.ok) {
      console.error('Gemini API error:', aiResponse.status, JSON.stringify(aiData));
      const reason = aiResponse.status === 400 || aiResponse.status === 403 ? 'Check the GEMINI_API_KEY value.' : aiResponse.status === 404 ? 'Check the GEMINI_MODEL name.' : aiResponse.status === 429 ? 'The Gemini quota is exhausted; try again later.' : aiResponse.status === 503 ? 'Google is busy right now; please try again in a minute.' : aiResponse.status === 504 ? 'The AI took too long to respond. Please try again.' : 'Please try again.';
      return res.status(502).json({ message: `The AI service could not analyze this image. ${reason}` });
    }

    const text = (aiData.candidates?.[0]?.content?.parts || []).map((p: any) => p.text || '').join('');
    let parsed: any;
    try { parsed = JSON.parse(text.replace(/```json|```/g, '').trim()); }
    catch { return res.status(502).json({ message: 'The AI returned an unreadable answer. Please try another photo.' }); }

    const itemName = SCAN_ITEMS.includes(parsed.itemName) ? parsed.itemName : 'Others';
    const confidence = Math.max(0, Math.min(1, Number(parsed.confidence) || 0));
    if (itemName === 'Others' || confidence < 0.55 || Number(parsed.quantity) < 1) {
      return res.status(422).json({
        message: 'No supported donated item could be identified in this image. Please upload or capture a clear photo showing a listed donation item.',
        code: 'DONATION_ITEM_NOT_DETECTED',
      });
    }
    return res.json({
      result: {
        valid: true,
        itemName,
        customName: itemName === 'Others' ? String(parsed.customName || parsed.itemName || '').slice(0, 80) : '',
        condition: SCAN_CONDITIONS.includes(parsed.condition) ? parsed.condition : 'Good',
        quantity: Math.max(1, Math.min(10000, Math.round(Number(parsed.quantity) || 1))),
        // Empty when the AI gave no valid unit; the dashboard then picks the usual unit for the item.
        unit: (UNITS as readonly string[]).includes(parsed.unit) ? parsed.unit : '',
        confidence,
        description: String(parsed.description || '').slice(0, 240),
      },
    });
  } catch (error) { next(error); }
});

// ---------------------------------------------------------------------------
// Voice donation extraction: POST /api/scan/speech { transcript }
// The browser performs speech-to-text; this endpoint securely extracts structured
// donation fields with Gemini. It does not create a donation or bypass review.
// ---------------------------------------------------------------------------
const speechDonationSchema = z.object({
  transcript: z.string().trim().min(4).max(1200),
});

// Built per request so "today" / "tomorrow" are always resolved against the CURRENT date
// (a constant built at startup would go stale while the server keeps running).
function buildSpeechScanSystem(): string {
  return `Extract donation details only when the transcript explicitly describes donating a supported item.
Supported item names are exactly: ${JSON.stringify(SCAN_ITEMS)}.
Do not invent an item, quantity, address, date, condition, or category. If this is not a donation or the item is unsupported/unclear, return itemName "Others", customName "", category "Other", quantity 0, confidence 0, and a short explanation in description.
Return ONLY valid JSON with keys:
itemName: exactly one of ${JSON.stringify(SCAN_ITEMS)}, or "Others" if not listed.
customName: short name if itemName is Others, otherwise empty string.
category: one of "Clothing","Food","Books","Electronics","Other" matching the item.
quantity: integer 1-10000; if not spoken, use 1.
unit: one of ${JSON.stringify(UNITS)}; choose natural unit.
condition: one of ${JSON.stringify(SCAN_CONDITIONS)}; if not spoken use "Good".
pickupAddress: explicit pickup address from transcript, otherwise empty string.
pickupDate: date in YYYY-MM-DD only when an unambiguous calendar date is stated; otherwise empty string. Resolve "today" and "tomorrow" relative to current date ${new Date().toISOString().slice(0,10)}.
confidence: number 0-1.
description: short summary.
Never invent an address or date. If item is clearly named but quantity is not spoken, use 1. Confidence must be calibrated; use below 0.55 if the supported item is uncertain.`;
}

app.post('/api/scan/speech', authenticate, requireRole('donor'), async (req: AuthedRequest, res, next) => {
  try {
    const parsedBody = speechDonationSchema.safeParse(req.body);
    if (!parsedBody.success) return res.status(400).json({ message: 'Please provide the spoken donation details (maximum 1200 characters).' });
    if (!geminiKey) return res.status(503).json({ message: 'Voice extraction is not configured. Add GEMINI_API_KEY to backend/.env and restart.' });
    if (scanRateLimited(req.auth!.id)) return res.status(429).json({ message: 'Too many AI scans. Please wait a minute and try again.' });

    const prompt = JSON.stringify({
      systemInstruction: { parts: [{ text: buildSpeechScanSystem() }] },
      contents: [{ role: 'user', parts: [{ text: `Extract donation fields from this transcript: ${parsedBody.data.transcript}` }] }],
      generationConfig: { responseMimeType: 'application/json', maxOutputTokens: 1024 },
    });
    const { response: aiResponse, data: aiData } = await callGemini(prompt);
    if (!aiResponse?.ok) {
      const status = aiResponse?.status;
      console.error('Gemini speech API error:', status, JSON.stringify(aiData));
      const message = status === 429 ? 'The Gemini quota is exhausted; try again later.' : status === 404 ? 'Check the GEMINI_MODEL name.' : status === 504 ? 'AI speech extraction timed out. Please try again.' : 'The AI service could not understand the speech. Please try again.';
      return res.status(502).json({ message });
    }

    const responseText = (aiData.candidates?.[0]?.content?.parts || []).map((part: any) => part.text || '').join('');
    let extracted: any;
    try { extracted = JSON.parse(responseText.replace(/```json|```/g, '').trim()); }
    catch { return res.status(502).json({ message: 'The AI returned an unreadable result. Please edit the transcript and retry.' }); }

    const itemName = SCAN_ITEMS.includes(extracted.itemName) ? extracted.itemName : 'Others';
    const confidence = Math.max(0, Math.min(1, Number(extracted.confidence) || 0));
    if (itemName === 'Others' || confidence < 0.55 || Number(extracted.quantity) < 1) {
      return res.status(422).json({
        message: 'I could not identify a supported donation item from the voice input. Please clearly say the item name and quantity, then try again.',
        code: 'DONATION_ITEM_NOT_DETECTED',
      });
    }
    const category = ['Clothing', 'Food', 'Books', 'Electronics', 'Other'].includes(extracted.category)
      ? extracted.category
      : (itemName === 'Others' ? 'Other' : (SCAN_ITEMS.indexOf(itemName) < 10 ? 'Clothing' : SCAN_ITEMS.indexOf(itemName) < 20 ? 'Food' : SCAN_ITEMS.indexOf(itemName) < 30 ? 'Books' : SCAN_ITEMS.indexOf(itemName) < 40 ? 'Electronics' : 'Other'));
    const pickupDate = typeof extracted.pickupDate === 'string' && isRealIsoDate(extracted.pickupDate) ? extracted.pickupDate : '';
    return res.json({ result: {
      itemName,
      customName: itemName === 'Others' ? String(extracted.customName || extracted.itemName || '').slice(0, 80) : '',
      category,
      quantity: Math.max(1, Math.min(10000, Math.round(Number(extracted.quantity) || 1))),
      unit: (UNITS as readonly string[]).includes(extracted.unit) ? extracted.unit : '',
      condition: SCAN_CONDITIONS.includes(extracted.condition) ? extracted.condition : 'Good',
      pickupAddress: String(extracted.pickupAddress || '').slice(0, 300),
      pickupDate,
      confidence,
      description: String(extracted.description || '').slice(0, 240),
    }});
  } catch (error) { next(error); }
});

// Donor-facing verified NGO needs and direct pledges against a specific request.
// ngoPhone is the only contact detail exposed; no email or personal name is returned.
// receivedQuantity / remainingQuantity are the live values (pledged + NGO-confirmed donations).
app.get('/api/donor/ngo-requests', authenticate, requireRole('donor'), async (_req: AuthedRequest, res, next) => {
  try {
    const result = await pool.query(
      `SELECT r.id, r.item_name AS "itemName", r.category, r.quantity, r.unit,
              rc.got AS "receivedQuantity",
              GREATEST(r.quantity - rc.got, 0) AS "remainingQuantity",
              r.urgency, TO_CHAR(r.needed_by, 'YYYY-MM-DD') AS "neededBy",
              r.location, r.notes, r.status, r.created_at AS "createdAt",
              u.display_name AS "ngoName", COALESCE(NULLIF(BTRIM(r.contact_phone), ''), NULLIF(BTRIM(u.phone), '')) AS "ngoPhone"
       FROM ngo_requests r
       INNER JOIN users u ON u.id = r.ngo_id
       ${RECEIVED_JOIN}
       WHERE u.role = 'ngo' AND u.approval_status = 'approved'
         AND r.status IN ('Pending', 'Approved')
         AND r.quantity > rc.got
       ORDER BY CASE r.urgency WHEN 'Critical' THEN 1 WHEN 'High' THEN 2 WHEN 'Medium' THEN 3 ELSE 4 END,
                r.created_at DESC`
    );
    res.set('Cache-Control', 'no-store');
    return res.json({ requests: result.rows });
  } catch (error) { next(error); }
});

const ngoPledgeSchema = z.object({
  quantity: z.coerce.number().int().min(1).max(10000),
  pickupAddress: z.string().trim().min(5).max(300),
  pickupLatitude: z.number().finite().min(-90).max(90).nullable().optional(),
  pickupLongitude: z.number().finite().min(-180).max(180).nullable().optional(),
  pickupDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD date format'),
  // The donor NGO-need form currently collects a date but not a time.
  // Use a reasonable default while keeping the existing frontend contract intact.
  pickupTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM time format').optional().default('10:00'),
});

app.post('/api/donor/ngo-requests/:id/donate', authenticate, requireRole('donor'), async (req: AuthedRequest, res, next) => {
  const client = await pool.connect();
  try {
    if (!uuidSchema.safeParse(req.params.id).success) return res.status(404).json({ message: 'This NGO request is no longer available.' });
    const parsed = ngoPledgeSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: 'Enter a valid quantity, pickup address and pickup date.' });
    const data = parsed.data;
    if (!isRealIsoDate(data.pickupDate)) return res.status(400).json({ message: 'Enter a valid pickup date.' });
    const dateCheck = await client.query('SELECT $1::date >= CURRENT_DATE AS valid', [data.pickupDate]);
    if (!dateCheck.rows[0]?.valid) return res.status(400).json({ message: 'Pickup date must be today or a future date.' });

    await client.query('BEGIN');
    const requestResult = await client.query(
      `SELECT r.id, r.ngo_id, r.item_name, r.category, r.quantity, r.unit, r.status, u.approval_status
       FROM ngo_requests r INNER JOIN users u ON u.id = r.ngo_id
       WHERE r.id = $1 FOR UPDATE OF r`, [req.params.id]
    );
    const request = requestResult.rows[0];
    if (!request || request.approval_status !== 'approved' || !['Pending', 'Approved'].includes(request.status)) {
      await client.query('ROLLBACK');
      return res.status(404).json({ message: 'This NGO request is no longer available.' });
    }
    const remaining = Number(request.quantity) - await getReceived(client, request.id);
    if (remaining < 1 || data.quantity > remaining) {
      await client.query('ROLLBACK');
      return res.status(409).json({ message: `Only ${Math.max(remaining, 0)} ${request.unit} are still required. Refresh and try again.` });
    }
    // The donation uses the same unit as the NGO request it is pledged to.
    const donationResult = await client.query(
      `INSERT INTO donations (donor_id, item_name, category, quantity, unit, item_condition, pickup_address, pickup_date, pickup_latitude, pickup_longitude)
       VALUES ($1,$2,$3,$4,$5,'Good',$6,$7,$8,$9)
       RETURNING id, item_name AS "itemName", category AS type, quantity, unit, item_condition AS condition,
                 pickup_address AS "pickupAddress", pickup_latitude AS "pickupLatitude", pickup_longitude AS "pickupLongitude", TO_CHAR(pickup_date, 'YYYY-MM-DD') AS "pickupDate", status, created_at AS "createdAt"`,
      [req.auth!.id, request.item_name, request.category, data.quantity, request.unit, data.pickupAddress, data.pickupDate, data.pickupLatitude ?? null, data.pickupLongitude ?? null]
    );
    const donation = donationResult.rows[0];
    await client.query(
      `INSERT INTO ngo_request_donations (request_id, donation_id, donor_id, quantity) VALUES ($1,$2,$3,$4)`,
      [request.id, donation.id, req.auth!.id, data.quantity]
    );
    // A pledge from the donor's NGO Requests page is a pickup request, not fulfillment.
    // The NGO sees it in Matched Donations with Pending status and must confirm/reject it.
    // Fulfilled quantity is counted only after that confirmation.
    await client.query(
      `INSERT INTO pickup_schedules
         (donation_id, request_id, donor_id, ngo_id, pickup_address, pickup_latitude, pickup_longitude, pickup_date, pickup_time, note)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,NULL)
       ON CONFLICT (donation_id, request_id) DO UPDATE SET
         pickup_address = EXCLUDED.pickup_address,
         pickup_latitude = EXCLUDED.pickup_latitude, pickup_longitude = EXCLUDED.pickup_longitude,
         pickup_date = EXCLUDED.pickup_date, pickup_time = EXCLUDED.pickup_time,
         status = 'Pending', ngo_response_note = NULL, responded_at = NULL, updated_at = NOW()`,
      [donation.id, request.id, req.auth!.id, request.ngo_id, data.pickupAddress,
       data.pickupLatitude ?? null, data.pickupLongitude ?? null, data.pickupDate, data.pickupTime]
    );
    await syncRequestStatus(client, request.id);
    await client.query('COMMIT');
    return res.status(201).json({ message: 'Your donation pledge was saved and is awaiting review.', donation });
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch { /* transaction may not have started */ }
    next(error);
  } finally { client.release(); }
});

// ---------------------------------------------------------------------------
// Matches: donor schedules the delivery of a matched donation, and the request goes to the NGO.
// POST /api/donor/matches/schedule
//   { donationId, requestId, pickupAddress, pickupDate, pickupTime (HH:MM), note? }
// A donation matches a request when the item names are the same (case-insensitive).
// Re-scheduling the same pair resets the answer to Pending so the NGO must respond again.
// ---------------------------------------------------------------------------
const scheduleSchema = z.object({
  donationId: uuidSchema,
  requestId: uuidSchema,
  pickupAddress: z.string().trim().min(5).max(300),
  pickupLatitude: z.number().finite().min(-90).max(90).nullable().optional(),
  pickupLongitude: z.number().finite().min(-180).max(180).nullable().optional(),
  pickupDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD date format'),
  pickupTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM time format'),
  note: z.string().trim().max(200).optional().default(''),
}).superRefine((value, ctx) => {
  const hasLatitude = value.pickupLatitude !== undefined && value.pickupLatitude !== null;
  const hasLongitude = value.pickupLongitude !== undefined && value.pickupLongitude !== null;
  if (hasLatitude !== hasLongitude) ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Pickup latitude and longitude must be provided together.' });
});

app.post('/api/donor/matches/schedule', authenticate, requireRole('donor'), async (req: AuthedRequest, res, next) => {
  const client = await pool.connect();
  try {
    const parsed = scheduleSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: 'Enter a valid pickup location, date and time.', errors: parsed.error.flatten().fieldErrors });
    const data = parsed.data;
    if (!isRealIsoDate(data.pickupDate)) return res.status(400).json({ message: 'Enter a valid pickup date.' });
    const dateCheck = await client.query('SELECT $1::date >= CURRENT_DATE AS valid', [data.pickupDate]);
    if (!dateCheck.rows[0]?.valid) return res.status(400).json({ message: 'Pickup date must be today or a future date.' });

    await client.query('BEGIN');
    const donationResult = await client.query(
      `SELECT id, item_name, status FROM donations WHERE id = $1 AND donor_id = $2 FOR UPDATE`,
      [data.donationId, req.auth!.id]
    );
    const donation = donationResult.rows[0];
    if (!donation) { await client.query('ROLLBACK'); return res.status(404).json({ message: 'Donation not found.' }); }
    if (['Rejected', 'Completed'].includes(donation.status)) {
      await client.query('ROLLBACK');
      return res.status(409).json({ message: `A ${donation.status.toLowerCase()} donation cannot be scheduled.` });
    }

    const requestResult = await client.query(
      `SELECT r.id, r.ngo_id, r.item_name, r.quantity, r.status, u.approval_status, u.is_active
       FROM ngo_requests r INNER JOIN users u ON u.id = r.ngo_id
       WHERE r.id = $1`, [data.requestId]
    );
    const request = requestResult.rows[0];
    if (!request || request.approval_status !== 'approved' || !request.is_active || !['Pending', 'Approved', 'Fulfilled'].includes(request.status)) {
      await client.query('ROLLBACK');
      return res.status(404).json({ message: 'This NGO request is no longer available.' });
    }
    if (String(request.item_name).trim().toLowerCase() !== String(donation.item_name).trim().toLowerCase()) {
      await client.query('ROLLBACK');
      return res.status(409).json({ message: 'This donation does not match the NGO request.' });
    }

    const saved = await client.query(
      `INSERT INTO pickup_schedules
         (donation_id, request_id, donor_id, ngo_id, pickup_address, pickup_latitude, pickup_longitude, pickup_date, pickup_time, note)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
       ON CONFLICT (donation_id, request_id) DO UPDATE SET
         pickup_address = EXCLUDED.pickup_address,
         pickup_latitude = EXCLUDED.pickup_latitude, pickup_longitude = EXCLUDED.pickup_longitude,
         pickup_date = EXCLUDED.pickup_date, pickup_time = EXCLUDED.pickup_time, note = EXCLUDED.note,
         status = 'Pending', ngo_response_note = NULL, responded_at = NULL, updated_at = NOW()
       RETURNING id, request_id AS "requestId", pickup_address AS "pickupAddress",
                 pickup_latitude AS "pickupLatitude", pickup_longitude AS "pickupLongitude",
                 TO_CHAR(pickup_date, 'YYYY-MM-DD') AS "pickupDate", TO_CHAR(pickup_time, 'HH24:MI') AS "pickupTime",
                 note, status, ngo_response_note AS "ngoResponseNote", responded_at AS "respondedAt"`,
      [data.donationId, data.requestId, req.auth!.id, request.ngo_id, data.pickupAddress,
       data.pickupLatitude ?? null, data.pickupLongitude ?? null, data.pickupDate, data.pickupTime, data.note || null]
    );
    // A previously confirmed (Scheduled) donation goes back to waiting for the NGO's new answer.
    if (donation.status === 'Scheduled') {
      await client.query(`UPDATE donations SET status = 'Approved', updated_at = NOW() WHERE id = $1`, [donation.id]);
    }
    // A re-sent schedule is Pending again, so it no longer counts until the NGO confirms it.
    await syncRequestStatus(client, data.requestId);
    await client.query('COMMIT');
    return res.status(201).json({ message: 'Pickup schedule sent. The NGO has received your request and will confirm or reject it.', schedule: saved.rows[0] });
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch { /* transaction may not have started */ }
    next(error);
  } finally { client.release(); }
});

// NGO request endpoints. Every query is scoped to the authenticated NGO.
const ngoRequestSchema = z.object({
  itemName: z.string().trim().min(2).max(180),
  category: z.enum(['Clothing', 'Food', 'Books', 'Electronics', 'Other']),
  quantity: z.coerce.number().int().min(1).max(10000),
  unit: unitSchema,
  urgency: z.enum(['Low', 'Medium', 'High', 'Critical']).default('Medium'),
  neededBy: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  location: z.string().trim().min(3).max(300),
  latitude: z.number().finite().min(-90).max(90).nullable().optional(),
  longitude: z.number().finite().min(-180).max(180).nullable().optional(),
  phone: z.string().trim().regex(/^\d{10}$/, 'Enter a valid 10-digit phone number.'),
  notes: z.string().trim().max(2000).nullable().optional(),
}).superRefine((value, ctx) => {
  const hasLat = value.latitude !== undefined && value.latitude !== null;
  const hasLon = value.longitude !== undefined && value.longitude !== null;
  if (hasLat !== hasLon) ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Location latitude and longitude must be provided together.' });
});

app.get('/api/ngo/requests', authenticate, requireRole('ngo'), async (req: AuthedRequest, res, next) => {
  try {
    const result = await pool.query(
      `SELECT r.id, r.item_name AS "itemName", r.category, r.quantity, r.unit,
              rc.got AS "receivedQuantity", GREATEST(r.quantity - rc.got, 0) AS "remainingQuantity", r.urgency,
              TO_CHAR(r.needed_by, 'YYYY-MM-DD') AS "neededBy", r.location, r.location_latitude AS latitude, r.location_longitude AS longitude, r.contact_phone AS "phone", r.notes, r.status,
              r.created_at AS "createdAt"
       FROM ngo_requests r ${RECEIVED_JOIN}
       WHERE r.ngo_id = $1 ORDER BY r.created_at DESC`,
      [req.auth!.id]
    );
    res.set('Cache-Control', 'no-store');
    return res.json({ requests: result.rows });
  } catch (error) { next(error); }
});

app.post('/api/ngo/requests', authenticate, requireRole('ngo'), async (req: AuthedRequest, res, next) => {
  try {
    const parsed = ngoRequestSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: 'Please check the item, category, quantity, urgency and location.' });
    const data = parsed.data;
    if (data.neededBy) {
      if (!isRealIsoDate(data.neededBy)) return res.status(400).json({ message: 'Enter a valid needed-by date.' });
      const dateCheck = await pool.query('SELECT $1::date >= CURRENT_DATE AS valid', [data.neededBy]);
      if (!dateCheck.rows[0]?.valid) return res.status(400).json({ message: 'Needed-by date must be today or a future date.' });
    }
    const result = await pool.query(
      `INSERT INTO ngo_requests (ngo_id, item_name, category, quantity, unit, urgency, needed_by, location, location_latitude, location_longitude, contact_phone, notes)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
       RETURNING id, item_name AS "itemName", category, quantity, unit, 0 AS "receivedQuantity", quantity AS "remainingQuantity", urgency,
                 TO_CHAR(needed_by, 'YYYY-MM-DD') AS "neededBy", location, location_latitude AS latitude, location_longitude AS longitude, contact_phone AS "phone", notes, status,
                 created_at AS "createdAt"`,
      [req.auth!.id, data.itemName, data.category, data.quantity, data.unit, data.urgency, data.neededBy || null, data.location, data.latitude ?? null, data.longitude ?? null, data.phone, data.notes || null]
    );
    return res.status(201).json({ message: 'Donation request saved successfully.', request: result.rows[0] });
  } catch (error) { next(error); }
});

// Edit an NGO request. Allowed while the request is Pending or Approved.
// Once donors have pledged to it (or a pickup was scheduled against it), the item, category and unit are
// locked because those donations were made for exactly that item and unit, and the quantity cannot go
// below what was already received.
app.put('/api/ngo/requests/:id', authenticate, requireRole('ngo'), async (req: AuthedRequest, res, next) => {
  const client = await pool.connect();
  try {
    if (!uuidSchema.safeParse(req.params.id).success) return res.status(404).json({ message: 'Request not found.' });
    const parsed = ngoRequestSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: 'Please check the item, category, quantity, urgency, location and phone number.' });
    const data = parsed.data;
    if (data.neededBy && !isRealIsoDate(data.neededBy)) return res.status(400).json({ message: 'Enter a valid needed-by date.' });

    await client.query('BEGIN');
    const found = await client.query(
      `SELECT r.id, r.item_name, r.category, r.unit, r.quantity, r.status,
              TO_CHAR(r.needed_by, 'YYYY-MM-DD') AS needed_by_str,
              EXISTS (SELECT 1 FROM pickup_schedules s WHERE s.request_id = r.id) AS has_schedule
       FROM ngo_requests r WHERE r.id = $1 AND r.ngo_id = $2 FOR UPDATE`,
      [req.params.id, req.auth!.id]
    );
    const current = found.rows[0];
    if (!current) { await client.query('ROLLBACK'); return res.status(404).json({ message: 'Request not found.' }); }
    if (!['Pending', 'Approved', 'Fulfilled'].includes(current.status)) {
      await client.query('ROLLBACK');
      return res.status(409).json({ message: `A ${String(current.status).toLowerCase()} request cannot be edited.` });
    }
    const received = await getReceived(client, current.id);
    const locked = received > 0 || current.has_schedule;
    if (locked && (
      String(data.itemName).trim().toLowerCase() !== String(current.item_name).trim().toLowerCase() ||
      data.category !== current.category || data.unit !== current.unit
    )) {
      await client.query('ROLLBACK');
      return res.status(409).json({ message: 'Donors have already pledged to this request, so the item, category and unit cannot be changed. You can still change the quantity, urgency, date, location, phone and notes.' });
    }
    if (data.quantity < received) {
      await client.query('ROLLBACK');
      return res.status(409).json({ message: `${received} ${current.unit} were already received, so the quantity cannot be lower than that.` });
    }
    // Only a changed needed-by date has to be today or later.
    if (data.neededBy && data.neededBy !== current.needed_by_str) {
      const dateCheck = await client.query('SELECT $1::date >= CURRENT_DATE AS valid', [data.neededBy]);
      if (!dateCheck.rows[0]?.valid) { await client.query('ROLLBACK'); return res.status(400).json({ message: 'Needed-by date must be today or a future date.' }); }
    }

    await client.query(
      `UPDATE ngo_requests SET item_name = $3, category = $4, quantity = $5, unit = $6, urgency = $7,
              needed_by = $8, location = $9, location_latitude = $10, location_longitude = $11, contact_phone = $12, notes = $13, updated_at = NOW()
       WHERE id = $1 AND ngo_id = $2`,
      [current.id, req.auth!.id, data.itemName, data.category, data.quantity, data.unit, data.urgency, data.neededBy || null, data.location, data.latitude ?? null, data.longitude ?? null, data.phone, data.notes || null]
    );
    // The target quantity may have changed, so recheck Fulfilled / open.
    await syncRequestStatus(client, current.id);
    const updated = await client.query(
      `SELECT r.id, r.item_name AS "itemName", r.category, r.quantity, r.unit,
              rc.got AS "receivedQuantity", GREATEST(r.quantity - rc.got, 0) AS "remainingQuantity", r.urgency,
              TO_CHAR(r.needed_by, 'YYYY-MM-DD') AS "neededBy", r.location, r.location_latitude AS latitude, r.location_longitude AS longitude, r.contact_phone AS "phone", r.notes, r.status,
              r.created_at AS "createdAt"
       FROM ngo_requests r ${RECEIVED_JOIN} WHERE r.id = $1`,
      [current.id]
    );
    await client.query('COMMIT');
    return res.json({ message: 'Request updated successfully.', request: updated.rows[0] });
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch { /* transaction may not have started */ }
    next(error);
  } finally { client.release(); }
});

app.delete('/api/ngo/requests/:id', authenticate, requireRole('ngo'), async (req: AuthedRequest, res, next) => {
  const client = await pool.connect();
  try {
    if (!uuidSchema.safeParse(req.params.id).success) return res.status(404).json({ message: 'Request not found.' });
    await client.query('BEGIN');
    const found = await client.query(
      `SELECT r.id, r.status,
              EXISTS (SELECT 1 FROM ngo_request_donations nrd WHERE nrd.request_id = r.id) AS has_donations,
              EXISTS (SELECT 1 FROM pickup_schedules s WHERE s.request_id = r.id) AS has_schedule
       FROM ngo_requests r WHERE r.id = $1 AND r.ngo_id = $2 FOR UPDATE`,
      [req.params.id, req.auth!.id]
    );
    const current = found.rows[0];
    if (!current) { await client.query('ROLLBACK'); return res.status(404).json({ message: 'Request not found.' }); }
    if (current.status !== 'Pending') {
      await client.query('ROLLBACK');
      return res.status(409).json({ message: 'Only pending requests can be cancelled and deleted.' });
    }
    if (current.has_donations || current.has_schedule || (await getReceived(client, current.id)) > 0) {
      await client.query('ROLLBACK');
      return res.status(409).json({ message: 'This request has donation or pickup activity and cannot be deleted. Please edit it instead.' });
    }
    await client.query('DELETE FROM ngo_requests WHERE id = $1 AND ngo_id = $2', [current.id, req.auth!.id]);
    await client.query('COMMIT');
    return res.json({ message: 'Request cancelled and permanently deleted.' });
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch { /* transaction may not have started */ }
    next(error);
  } finally { client.release(); }
});

// NGO base location: manually entered by the NGO and used for nearby matching.
const ngoLocationSchema = z.object({
  address: z.string().trim().min(5).max(300),
  latitude: z.number().finite().min(-90).max(90),
  longitude: z.number().finite().min(-180).max(180),
});
app.get('/api/ngo/location', authenticate, requireRole('ngo'), async (req: AuthedRequest, res, next) => {
  try {
    const result = await pool.query(
      `SELECT address, location_latitude AS latitude, location_longitude AS longitude
       FROM users WHERE id = $1 AND role = 'ngo'`, [req.auth!.id]
    );
    return res.json({ location: result.rows[0] || null });
  } catch (error) { next(error); }
});
app.put('/api/ngo/location', authenticate, requireRole('ngo'), async (req: AuthedRequest, res, next) => {
  try {
    const parsed = ngoLocationSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: 'Enter a valid NGO address and map coordinates.', errors: parsed.error.flatten().fieldErrors });
    const { address, latitude, longitude } = parsed.data;
    const result = await pool.query(
      `UPDATE users SET address = $2, location_latitude = $3, location_longitude = $4
       WHERE id = $1 AND role = 'ngo'
       RETURNING address, location_latitude AS latitude, location_longitude AS longitude`,
      [req.auth!.id, address, latitude, longitude]
    );
    if (!result.rows[0]) return res.status(404).json({ message: 'NGO account not found.' });
    return res.json({ message: 'NGO location saved successfully.', location: result.rows[0] });
  } catch (error) { next(error); }
});

// Donations that matter to this NGO:
//  (a) donations pledged directly against one of this NGO's requests (any status except Rejected), and
//  (b) open donor donations (Pending/Approved/Scheduled) whose category matches an active request of this NGO
//      and that are not already pledged to a different request.
// Each row also carries the donor's pickup schedule for this NGO (if one was sent) so the NGO can
// confirm or reject it, and the delivery proof photos the NGO uploaded. No donor contact details are shared with the NGO.
// requestId is the NGO request the donation belongs to (pledged request or the request of its pickup schedule).
app.get('/api/ngo/matched-donations', authenticate, requireRole('ngo'), async (req: AuthedRequest, res, next) => {
  try {
    const result = await pool.query(
      `SELECT d.id, d.item_name AS "itemName", d.category, d.quantity, d.unit,
              d.item_condition AS condition, d.pickup_address AS "pickupAddress",
              d.pickup_latitude AS "pickupLatitude", d.pickup_longitude AS "pickupLongitude",
              TO_CHAR(d.pickup_date, 'YYYY-MM-DD') AS "pickupDate", d.status,
              d.created_at AS "createdAt",
              CASE WHEN mine.request_id IS NOT NULL THEN 'pledged' ELSE 'category' END AS "matchType",
              mine.request_item AS "requestItem",
              COALESCE(mine.request_id, sch.request_id) AS "requestId",
              sch.id AS "scheduleId", sch.request_id AS "scheduleRequestId",
              sch.pickup_address AS "schedulePickupAddress",
              sch.ngo_pickup_location_address AS "ngoPickupLocationAddress",
              sch.ngo_pickup_location_latitude AS "ngoPickupLocationLatitude",
              sch.ngo_pickup_location_longitude AS "ngoPickupLocationLongitude",
              TO_CHAR(sch.pickup_date, 'YYYY-MM-DD') AS "schedulePickupDate",
              TO_CHAR(sch.pickup_time, 'HH24:MI') AS "schedulePickupTime",
              sch.note AS "scheduleNote", sch.status AS "scheduleStatus",
              sch.ngo_response_note AS "scheduleResponseNote", sch.responded_at AS "scheduleRespondedAt",
              sch.received_at AS "scheduleReceivedAt",
              CASE WHEN sch.id IS NULL THEN '[]'::json ELSE (
                SELECT COALESCE(json_agg(json_build_object('id', p.id, 'kind', p.kind, 'createdAt', p.created_at) ORDER BY p.created_at), '[]'::json)
                FROM delivery_proofs p WHERE p.schedule_id = sch.id
              ) END AS "scheduleProofs"
       FROM donations d
       LEFT JOIN LATERAL (
         SELECT nrd.request_id, r.item_name AS request_item
         FROM ngo_request_donations nrd
         INNER JOIN ngo_requests r ON r.id = nrd.request_id
         WHERE nrd.donation_id = d.id AND r.ngo_id = $1
         LIMIT 1
       ) mine ON TRUE
       LEFT JOIN LATERAL (
         SELECT s.* FROM pickup_schedules s
         WHERE s.donation_id = d.id AND s.ngo_id = $1
         ORDER BY s.updated_at DESC LIMIT 1
       ) sch ON TRUE
       WHERE d.status <> 'Rejected'
         AND (
           mine.request_id IS NOT NULL
           OR sch.id IS NOT NULL
           OR (
             d.status IN ('Pending', 'Approved', 'Scheduled')
             AND NOT EXISTS (SELECT 1 FROM ngo_request_donations x WHERE x.donation_id = d.id)
             AND EXISTS (
               SELECT 1 FROM ngo_requests r2
               WHERE r2.ngo_id = $1 AND r2.category = d.category
                 AND r2.status IN ('Pending', 'Approved') AND r2.quantity > r2.received_quantity
             )
           )
         )
       ORDER BY (sch.status = 'Pending') DESC NULLS LAST, (mine.request_id IS NOT NULL) DESC, d.created_at DESC`,
      [req.auth!.id]
    );
    res.set('Cache-Control', 'no-store');
    return res.json({ matches: result.rows });
  } catch (error) { next(error); }
});

// Pickup requests sent to this NGO by donors, newest first (Pending ones are listed first).
app.get('/api/ngo/pickup-requests', authenticate, requireRole('ngo'), async (req: AuthedRequest, res, next) => {
  try {
    const result = await pool.query(
      `SELECT s.id, s.donation_id AS "donationId", s.request_id AS "requestId",
              d.item_name AS "itemName", d.category, d.quantity, d.unit, d.item_condition AS condition,
              s.pickup_address AS "pickupAddress", TO_CHAR(s.pickup_date, 'YYYY-MM-DD') AS "pickupDate",
              TO_CHAR(s.pickup_time, 'HH24:MI') AS "pickupTime", s.note,
              s.status, s.ngo_response_note AS "responseNote", s.responded_at AS "respondedAt",
              s.received_at AS "receivedAt",
              (SELECT COALESCE(json_agg(json_build_object('id', p.id, 'kind', p.kind, 'createdAt', p.created_at) ORDER BY p.created_at), '[]'::json)
               FROM delivery_proofs p WHERE p.schedule_id = s.id) AS proofs,
              s.created_at AS "createdAt", s.updated_at AS "updatedAt"
       FROM pickup_schedules s
       INNER JOIN donations d ON d.id = s.donation_id
       WHERE s.ngo_id = $1
       ORDER BY (s.status = 'Pending') DESC, s.updated_at DESC`,
      [req.auth!.id]
    );
    return res.json({ pickups: result.rows });
  } catch (error) { next(error); }
});

// NGO confirms or rejects a donor's pickup schedule.
// PATCH /api/ngo/pickup-requests/:id/respond  { action: 'confirm' | 'reject', note? }
// Confirm: schedule -> Confirmed and the donation -> Scheduled with the agreed pickup address/date.
//          The donated quantity now counts towards the request (fulfilled / remaining).
//          (The NGO may upload delivery proof photos right after, see the proofs routes below.)
// Reject:  schedule -> Rejected; the donor sees the answer on the Matches page and can schedule again.
const pickupResponseSchema = z.object({
  action: z.enum(['confirm', 'reject']),
  note: z.string().trim().max(300).optional().default(''),
  ngoPickupLocationAddress: z.string().trim().min(5).max(300).optional(),
  ngoPickupLocationLatitude: z.number().finite().min(-90).max(90).optional(),
  ngoPickupLocationLongitude: z.number().finite().min(-180).max(180).optional(),
}).superRefine((value, ctx) => {
  if (value.action === 'confirm' && (!value.ngoPickupLocationAddress || value.ngoPickupLocationLatitude === undefined || value.ngoPickupLocationLongitude === undefined)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'A valid NGO pickup address and map coordinates are required to confirm.' });
  }
});

app.patch('/api/ngo/pickup-requests/:id/respond', authenticate, requireRole('ngo'), async (req: AuthedRequest, res, next) => {
  const client = await pool.connect();
  try {
    if (!uuidSchema.safeParse(req.params.id).success) return res.status(404).json({ message: 'Pickup request not found.' });
    const parsed = pickupResponseSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: 'Action must be confirm or reject.' });
    const { action, note, ngoPickupLocationAddress, ngoPickupLocationLatitude, ngoPickupLocationLongitude } = parsed.data;

    await client.query('BEGIN');
    const found = await client.query(
      `SELECT id, donation_id, request_id, pickup_address, pickup_date, status
       FROM pickup_schedules WHERE id = $1 AND ngo_id = $2 FOR UPDATE`,
      [req.params.id, req.auth!.id]
    );
    const schedule = found.rows[0];
    if (!schedule) { await client.query('ROLLBACK'); return res.status(404).json({ message: 'Pickup request not found.' }); }
    if (schedule.status !== 'Pending') {
      await client.query('ROLLBACK');
      return res.status(409).json({ message: `This pickup request was already ${String(schedule.status).toLowerCase()}.` });
    }

    const newStatus = action === 'confirm' ? 'Confirmed' : 'Rejected';
    const updated = await client.query(
      `UPDATE pickup_schedules
          SET status = $2, ngo_response_note = $3, responded_at = NOW(),
              ngo_pickup_location_address = CASE WHEN $2 = 'Confirmed' THEN $4 ELSE ngo_pickup_location_address END,
              ngo_pickup_location_latitude = CASE WHEN $2 = 'Confirmed' THEN $5 ELSE ngo_pickup_location_latitude END,
              ngo_pickup_location_longitude = CASE WHEN $2 = 'Confirmed' THEN $6 ELSE ngo_pickup_location_longitude END,
              updated_at = NOW()
        WHERE id = $1
        RETURNING id, status, ngo_response_note AS "responseNote", responded_at AS "respondedAt",
                  ngo_pickup_location_address AS "ngoPickupLocationAddress",
                  ngo_pickup_location_latitude AS "ngoPickupLocationLatitude",
                  ngo_pickup_location_longitude AS "ngoPickupLocationLongitude"`,
      [schedule.id, newStatus, note || null, ngoPickupLocationAddress || null, ngoPickupLocationLatitude ?? null, ngoPickupLocationLongitude ?? null]
    );
    if (action === 'confirm') {
      await client.query(
        `UPDATE donations SET status = 'Scheduled', pickup_address = $2, pickup_date = $3, updated_at = NOW()
         WHERE id = $1 AND status NOT IN ('Rejected', 'Completed')`,
        [schedule.donation_id, schedule.pickup_address, schedule.pickup_date]
      );
    }
    await syncRequestStatus(client, schedule.request_id);
    await client.query('COMMIT');
    return res.json({
      message: action === 'confirm' ? 'Pickup confirmed and marked as scheduled. The donor has been notified.' : 'Pickup rejected. The donor has been notified and can schedule a new time.',
      pickup: updated.rows[0],
    });
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch { /* transaction may not have started */ }
    next(error);
  } finally { client.release(); }
});

// ---------------------------------------------------------------------------
// Delivery proof (uploaded by the NGO)
//  - NGO uploads pickup / delivery photos for a CONFIRMED pickup:  POST /api/ngo/pickup-requests/:id/proofs
//    { kind: 'Pickup' | 'Delivered', image: "data:image/jpeg;base64,..." }   (max 6 photos, 3 MB each)
//    It is used right after the NGO confirms (schedules) a pickup, and can be repeated until the pickup is marked received.
//  - NGO can remove a photo until the pickup is marked received:    DELETE /api/ngo/proofs/:id
//  - The donor and the NGO involved can view a photo:               GET /api/proofs/:id/image
//    (the donor sees the photos in My Donations > View details, from the "proofs" list of /api/donations)
//  - NGO marks the pickup as received (donation -> Completed):      PATCH /api/ngo/pickup-requests/:id/received
// ---------------------------------------------------------------------------
const proofSchema = z.object({ kind: z.enum(['Pickup', 'Delivered']), image: z.string().min(40) });
const MAX_PROOFS_PER_PICKUP = 6;
const MAX_PROOF_BYTES = 3 * 1024 * 1024;

app.post('/api/ngo/pickup-requests/:id/proofs', authenticate, requireRole('ngo'), express.json({ limit: '6mb' }), async (req: AuthedRequest, res, next) => {
  try {
    if (!uuidSchema.safeParse(req.params.id).success) return res.status(404).json({ message: 'Pickup request not found.' });
    const parsed = proofSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: 'Choose a photo and say whether it is a pickup or delivery photo.' });
    const match = parsed.data.image.match(/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/);
    if (!match) return res.status(400).json({ message: 'Upload a JPG, PNG or WebP image.' });
    const buffer = Buffer.from(match[2], 'base64');
    if (!buffer.length || buffer.length > MAX_PROOF_BYTES) return res.status(413).json({ message: 'The photo is too large. Please use a photo under 3 MB.' });

    const found = await pool.query(
      `SELECT s.id, s.donation_id, s.donor_id, s.status, s.received_at,
              (SELECT COUNT(*) FROM delivery_proofs p WHERE p.schedule_id = s.id) AS proof_count
       FROM pickup_schedules s WHERE s.id = $1 AND s.ngo_id = $2`,
      [req.params.id, req.auth!.id]
    );
    const schedule = found.rows[0];
    if (!schedule) return res.status(404).json({ message: 'Pickup request not found.' });
    if (schedule.status !== 'Confirmed') return res.status(409).json({ message: 'Confirm the pickup before uploading proof photos.' });
    if (schedule.received_at) return res.status(409).json({ message: 'This pickup was already marked as received, so photos can no longer be added.' });
    if (Number(schedule.proof_count) >= MAX_PROOFS_PER_PICKUP) return res.status(409).json({ message: `You can upload up to ${MAX_PROOFS_PER_PICKUP} photos for one pickup.` });

    const saved = await pool.query(
      `INSERT INTO delivery_proofs (schedule_id, donation_id, donor_id, ngo_id, kind, mime, image)
       VALUES ($1,$2,$3,$4,$5,$6,$7)
       RETURNING id, kind, created_at AS "createdAt"`,
      [schedule.id, schedule.donation_id, schedule.donor_id, req.auth!.id, parsed.data.kind, match[1], buffer]
    );
    return res.status(201).json({ message: 'Photo uploaded. The donor can see it in My Donations.', proof: saved.rows[0] });
  } catch (error) { next(error); }
});

app.delete('/api/ngo/proofs/:id', authenticate, requireRole('ngo'), async (req: AuthedRequest, res, next) => {
  try {
    if (!uuidSchema.safeParse(req.params.id).success) return res.status(404).json({ message: 'Photo not found.' });
    const result = await pool.query(
      `DELETE FROM delivery_proofs p USING pickup_schedules s
       WHERE p.id = $1 AND p.ngo_id = $2 AND s.id = p.schedule_id AND s.received_at IS NULL
       RETURNING p.id`,
      [req.params.id, req.auth!.id]
    );
    if (!result.rowCount) return res.status(404).json({ message: 'Photo not found, or this pickup was already marked as received.' });
    return res.json({ message: 'Photo removed.' });
  } catch (error) { next(error); }
});

app.get('/api/proofs/:id/image', authenticate, requireRole('donor', 'ngo', 'admin'), async (req: AuthedRequest, res, next) => {
  try {
    if (!uuidSchema.safeParse(req.params.id).success) return res.status(404).json({ message: 'Photo not found.' });
    const result = await pool.query('SELECT mime, image, donor_id, ngo_id FROM delivery_proofs WHERE id = $1', [req.params.id]);
    const row = result.rows[0];
    const role = req.auth!.role;
    if (!row || (role === 'donor' && row.donor_id !== req.auth!.id) || (role === 'ngo' && row.ngo_id !== req.auth!.id)) {
      return res.status(404).json({ message: 'Photo not found.' });
    }
    // The dashboard runs on another origin, so allow this image to be embedded there (helmet defaults to same-origin).
    res.set('Cross-Origin-Resource-Policy', 'cross-origin');
    res.set('Cache-Control', 'private, max-age=3600');
    res.type(row.mime);
    return res.send(row.image);
  } catch (error) { next(error); }
});

// NGO marks a confirmed pickup as received -> donation becomes Completed.
// The pickup stays "Confirmed", so its quantity keeps counting as fulfilled for the request.
app.patch('/api/ngo/pickup-requests/:id/received', authenticate, requireRole('ngo'), async (req: AuthedRequest, res, next) => {
  const client = await pool.connect();
  try {
    if (!uuidSchema.safeParse(req.params.id).success) return res.status(404).json({ message: 'Pickup request not found.' });
    await client.query('BEGIN');
    const found = await client.query(
      `SELECT id, donation_id, request_id, status, received_at FROM pickup_schedules WHERE id = $1 AND ngo_id = $2 FOR UPDATE`,
      [req.params.id, req.auth!.id]
    );
    const schedule = found.rows[0];
    if (!schedule) { await client.query('ROLLBACK'); return res.status(404).json({ message: 'Pickup request not found.' }); }
    if (schedule.status !== 'Confirmed') { await client.query('ROLLBACK'); return res.status(409).json({ message: 'Confirm the pickup before marking it as received.' }); }
    if (schedule.received_at) { await client.query('ROLLBACK'); return res.status(409).json({ message: 'This pickup was already marked as received.' }); }
    await client.query(`UPDATE pickup_schedules SET received_at = NOW(), updated_at = NOW() WHERE id = $1`, [schedule.id]);
    await client.query(`UPDATE donations SET status = 'Completed', updated_at = NOW() WHERE id = $1 AND status <> 'Rejected'`, [schedule.donation_id]);
    await syncRequestStatus(client, schedule.request_id);
    await client.query('COMMIT');
    return res.json({ message: 'Marked as received. The donation is now completed.' });
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch { /* transaction may not have started */ }
    next(error);
  } finally { client.release(); }
});

// Admin account directory: include pending, approved, and rejected donor/NGO accounts.
app.get('/api/admin/accounts', authenticate, requireRole('admin'), async (_req, res, next) => {
  try {
    const result = await pool.query(
      `SELECT id, email, role, display_name, phone, address, ngo_registration_number,
              approval_status, is_active, created_at
       FROM users
       WHERE role IN ('donor', 'ngo')
       ORDER BY created_at DESC`
    );
    return res.json({ accounts: result.rows });
  } catch (error) { next(error); }
});

// Admin-only queue for all pending donor and NGO registrations.
app.get('/api/admin/accounts/pending', authenticate, requireRole('admin'), async (_req, res, next) => {
  try {
    const result = await pool.query(
      `SELECT id, email, role, display_name, phone, address, ngo_registration_number,
              approval_status, is_active, created_at
       FROM users
       WHERE role IN ('donor', 'ngo') AND approval_status = 'pending'
       ORDER BY created_at ASC`
    );
    return res.json({ accounts: result.rows });
  } catch (error) { next(error); }
});

// Admin can activate or block a donor/NGO account. This is persisted in the database,
// and the login endpoint checks users.is_active before issuing a session.
app.patch('/api/admin/accounts/:id/active', authenticate, requireRole('admin'), async (req, res, next) => {
  try {
    const parsed = z.object({ active: z.boolean() }).safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: 'Active must be true or false.' });
    if (!uuidSchema.safeParse(req.params.id).success) return res.status(404).json({ message: 'Donor or NGO account not found.' });

    const result = await pool.query(
      `UPDATE users
       SET is_active = $1, updated_at = NOW()
       WHERE id = $2 AND role IN ('donor', 'ngo')
       RETURNING id, email, role, display_name, is_active`,
      [parsed.data.active, req.params.id]
    );

    if (!result.rowCount) {
      return res.status(404).json({ message: 'Donor or NGO account not found.' });
    }

    clearAccountCache(); // a blocked/activated account must take effect immediately
    const account = result.rows[0];
    return res.json({
      message: `${account.role === 'ngo' ? 'NGO' : 'Donor'} account ${account.is_active ? 'activated' : 'blocked'} successfully.`,
      account,
    });
  } catch (error) { next(error); }
});

// Admin can approve/reject a pending donor OR NGO registration.
app.patch('/api/admin/accounts/:id/approval', authenticate, requireRole('admin'), async (req, res, next) => {
  try {
    const parsed = z.object({ status: z.enum(['approved', 'rejected']) }).safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: 'Status must be approved or rejected.' });
    if (!uuidSchema.safeParse(req.params.id).success) return res.status(404).json({ message: 'Pending donor or NGO registration not found.' });

    const result = await pool.query(
      `UPDATE users
       SET approval_status = $1, updated_at = NOW()
       WHERE id = $2
         AND role IN ('donor', 'ngo')
         AND approval_status = 'pending'
       RETURNING id, email, role, display_name, approval_status`,
      [parsed.data.status, req.params.id]
    );

    if (!result.rowCount) {
      return res.status(404).json({ message: 'Pending donor or NGO registration not found.' });
    }

    clearAccountCache();
    const account = result.rows[0];
    const action = parsed.data.status === 'approved' ? 'approved' : 'rejected';
    return res.json({
      message: `${account.role === 'ngo' ? 'NGO' : 'Donor'} account ${action}.`,
      account,
    });
  } catch (error) { next(error); }
});

// Admin-only donor approval workflow.
app.get('/api/admin/donors/pending', authenticate, requireRole('admin'), async (_req, res, next) => {
  try {
    const result = await pool.query(
      `SELECT id, email, display_name, phone, address, created_at
       FROM users WHERE role = 'donor' AND approval_status = 'pending'
       ORDER BY created_at ASC`
    );
    return res.json({ donors: result.rows });
  } catch (error) { next(error); }
});

app.patch('/api/admin/donors/:id/approval', authenticate, requireRole('admin'), async (req, res, next) => {
  try {
    const parsed = z.object({ status: z.enum(['approved', 'rejected']) }).safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: 'Status must be approved or rejected.' });
    if (!uuidSchema.safeParse(req.params.id).success) return res.status(404).json({ message: 'Pending donor account not found.' });
    const result = await pool.query(
      `UPDATE users SET approval_status = $1, updated_at = NOW()
       WHERE id = $2 AND role = 'donor' AND approval_status = 'pending'
       RETURNING id, email, display_name, approval_status`,
      [parsed.data.status, req.params.id]
    );
    if (!result.rowCount) return res.status(404).json({ message: 'Pending donor account not found.' });
    clearAccountCache();
    return res.json({ message: parsed.data.status === 'approved' ? 'Donor account approved. The donor can now log in.' : 'Donor account rejected.', donor: result.rows[0] });
  } catch (error) { next(error); }
});

app.use((error: any, req: Request, res: Response, _next: NextFunction) => {
  const errorCode = String(error?.code || '');
  const errorMessage = String(error?.message || error || 'Unknown error');

  // Keep enough context to identify which NGO dashboard request triggered a
  // database/network failure, without logging request bodies or credentials.
  console.error('API error:', {
    method: req.method,
    path: req.path,
    code: errorCode || undefined,
    hostname: error?.hostname || undefined,
    syscall: error?.syscall || undefined,
    message: errorMessage,
  });

  // DNS/network failures are temporary infrastructure errors, not validation
  // or application errors. Return 503 so the frontend can show a retry message.
  if (['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'ETIMEDOUT', 'ECONNRESET'].includes(errorCode)) {
    return res.status(503).json({
      message: 'Database connection is temporarily unavailable. Please retry in a few moments.',
      code: errorCode,
    });
  }

  // Image upload bigger than the 8 MB scan limit.
  if (error?.type === 'entity.too.large') {
    return res.status(413).json({ message: 'The request is too large. Please use a smaller image.' });
  }

  // express.json() throws a SyntaxError for malformed JSON request bodies.
  if (error instanceof SyntaxError && error && (error as any).status === 400 && 'body' in error) {
    return res.status(400).json({ message: 'Invalid JSON request body.' });
  }

  return res.status(500).json({ message: 'An unexpected server error occurred.' });
});

// Do not start listening until required schema setup succeeds.
// A temporary network/DNS problem (ENOTFOUND, timeout...) is retried up to 6 times before giving up.
// app.listen(port) with no host listens on both IPv4 and IPv6, so http://localhost:4000 works everywhere.
async function startServer(): Promise<void> {
  const transient = ['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'ETIMEDOUT', 'ECONNRESET'];
  for (let attempt = 1; attempt <= 6; attempt++) {
    try {
      await initializeDatabase();
      break;
    } catch (error: any) {
      const retryable = transient.includes(String(error?.code || ''));
      if (!retryable || attempt === 6) {
        console.error('Database initialization failed. API server was not started:', error?.message || error);
        process.exit(1);
      }
      console.warn(`Database not reachable (${error?.code}), retrying in ${attempt * 2}s (attempt ${attempt}/6)...`);
      await new Promise((resolve) => setTimeout(resolve, attempt * 2000));
    }
  }
  app.listen(port, () => {
    console.log(`AI-Bridge auth API listening on http://localhost:${port}`);
    void repairRequestQuantities();
  });
}
void startServer();