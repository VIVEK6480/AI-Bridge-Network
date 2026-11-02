import 'dotenv/config';

import express, { NextFunction, Request, Response } from 'express';

import cors from 'cors';

import helmet from 'helmet';

import cookieParser from 'cookie-parser';

import bcrypt from 'bcryptjs';

import jwt from 'jsonwebtoken';

import { z } from 'zod';

import { pool } from './db.js';



const app = express();

const port = Number(process.env.PORT || 4000);

const origin = process.env.FRONTEND_ORIGIN || 'http://localhost:5173';

const cookieName = process.env.COOKIE_NAME || 'ai_bridge_session';

const jwtSecret = process.env.JWT_SECRET || '';

if (jwtSecret.length < 32) throw new Error('JWT_SECRET must be at least 32 characters. Set a secure value in backend/.env.');



// AI scanner settings (set GEMINI_API_KEY in backend/.env)

const geminiKey = process.env.GEMINI_API_KEY || '';

// gemini-3.5-flash-lite is fast and made for classification/extraction. gemini-3.6-flash is the backup.

const geminiModel = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';

const geminiFallbackModel = process.env.GEMINI_FALLBACK_MODEL || 'gemini-3.6-flash';



type Role = 'donor' | 'ngo' | 'admin';

type SessionUser = { id: string; email: string; role: Role; displayName: string };

type AuthedRequest = Request & { auth?: SessionUser };



app.disable('x-powered-by');



// Run database setup before accepting requests. This prevents requests from

// racing the approval_status migration or donations table creation.

async function initializeDatabase(): Promise<void> {

  await pool.query(`

    ALTER TABLE users

    ADD COLUMN IF NOT EXISTS approval_status TEXT NOT NULL DEFAULT 'approved'

    CHECK (approval_status IN ('pending', 'approved', 'rejected'))

  `);

  console.log('User approval status schema ready.');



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

  // Delivery proof: once the NGO confirms a pickup, the donor uploads pickup/delivery photos and the NGO marks it received.

  await pool.query(`ALTER TABLE pickup_schedules ADD COLUMN IF NOT EXISTS received_at TIMESTAMPTZ NULL`);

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

  console.log('Pickup schedules and delivery proofs schema ready.');

}

app.use(helmet());

app.use(cors({ origin, credentials: true }));

// Small body limit for normal routes. /api/scan carries a base64 image, so it

// skips this parser and uses its own larger limit (see the route below).

const smallJson = express.json({ limit: '20kb' });

// Routes that carry a base64 photo (/api/scan and delivery-proof uploads) use their own larger limit.

const bigBodyPath = (p: string) => p === '/api/scan' || /^\/api\/donor\/matches\/[^/]+\/proofs$/.test(p);

app.use((req, res, next) => (bigBodyPath(req.path) ? next() : smallJson(req, res, next)));

app.use(cookieParser());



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

async function authenticate(req: AuthedRequest, res: Response, next: NextFunction) {

  const token = req.cookies?.[cookieName];

  if (!token) return res.status(401).json({ message: 'Please sign in to continue.' });

  try {

    const payload = jwt.verify(token, jwtSecret, { issuer: 'ai-bridge-network', audience: 'ai-bridge-client' }) as jwt.JwtPayload;

    if (typeof payload.sub !== 'string' || typeof payload.email !== 'string' || !['donor', 'ngo', 'admin'].includes(String(payload.role))) {

      clearSessionCookie(res);

      return res.status(401).json({ message: 'Invalid session. Please sign in again.' });

    }



    // Re-check current database status on every authenticated request. This prevents

    // an old session from continuing to work after a donor/NGO is rejected or pending.

    if (payload.role === 'donor' || payload.role === 'ngo') {

      const accountResult = await pool.query(

        'SELECT is_active, approval_status FROM users WHERE id = $1 AND role = $2',

        [payload.sub, payload.role]

      );

      const account = accountResult.rows[0];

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

  condition: z.enum(['New', 'Like new', 'Good', 'Fair']),

  pickupAddress: z.string().trim().min(5).max(300),

  pickupDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD date format'),

});



// Each donation also carries its latest pickup schedule (if any), including the NGO's

// confirm/reject answer, so the donor's Matches page can show the outcome.

app.get('/api/donations', authenticate, requireRole('donor'), async (req: AuthedRequest, res, next) => {

  try {

    const result = await pool.query(

      `SELECT d.id, d.item_name AS "itemName", d.category AS type, d.quantity, d.item_condition AS condition,

              d.pickup_address AS "pickupAddress", TO_CHAR(d.pickup_date, 'YYYY-MM-DD') AS "pickupDate",

              d.status, d.created_at AS "createdAt",

              CASE WHEN ps.id IS NULL THEN NULL ELSE json_build_object(

                'id', ps.id,

                'requestId', ps.request_id,

                'pickupAddress', ps.pickup_address,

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

       LEFT JOIN LATERAL (

         SELECT s.* FROM pickup_schedules s

         WHERE s.donation_id = d.id

         ORDER BY s.updated_at DESC LIMIT 1

       ) ps ON TRUE

       WHERE d.donor_id = $1 ORDER BY d.created_at DESC`,

      [req.auth!.id]

    );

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

      `INSERT INTO donations (donor_id, item_name, category, quantity, item_condition, pickup_address, pickup_date)

       VALUES ($1,$2,$3,$4,$5,$6,$7)

       RETURNING id, item_name AS "itemName", category AS type, quantity, item_condition AS condition,

                 pickup_address AS "pickupAddress", TO_CHAR(pickup_date, 'YYYY-MM-DD') AS "pickupDate", status, created_at AS "createdAt"`,

      [req.auth!.id, data.itemName, data.category, data.quantity, data.condition, data.pickupAddress, data.pickupDate]

    );

    return res.status(201).json({ message: 'Donation submitted successfully and is awaiting review.', donation: result.rows[0] });

  } catch (error) { next(error); }

});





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

const SCAN_SYSTEM = `You identify the main item in a photo for a charity donation platform.

Reply with ONLY a JSON object, no markdown, with these keys:

"itemName": exactly one of ${JSON.stringify(SCAN_ITEMS)}, or "Others" if none fits,

"customName": short name of the item when itemName is "Others", otherwise "",

"condition": one of ${JSON.stringify(SCAN_CONDITIONS)},

"quantity": whole number, how many separate units of this item are visible (count each book, shirt, pair, bottle...). Minimum 1. Count carefully and do not guess high,

"confidence": a number from 0 to 1,

"description": one short sentence describing what you see.

If the photo has no donatable item, use "Others", confidence below 0.3, and explain in description.`;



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

    // Google returns 503/429 during demand spikes. Retry a few times (and optionally

    // fall back to GEMINI_FALLBACK_MODEL) before giving up.

    const retryable = [429, 500, 503];

    const models = geminiFallbackModel && geminiFallbackModel !== geminiModel ? [geminiModel, geminiFallbackModel] : [geminiModel];

    let aiResponse: any = null;

    let aiData: any = {};

    for (const model of models) {

      for (let attempt = 0; attempt < 3; attempt++) {

        const startedAt = Date.now();

        try {

          aiResponse = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {

            method: 'POST',

            headers: { 'content-type': 'application/json', 'x-goog-api-key': geminiKey },

            body: requestBody,

            signal: AbortSignal.timeout(25000), // never hang: give up after 25s

          });

          aiData = await aiResponse.json().catch(() => ({}));

          console.log(`Gemini ${model} answered ${aiResponse.status} in ${Date.now() - startedAt} ms`);

        } catch (e: any) {

          console.warn(`Gemini ${model} request failed after ${Date.now() - startedAt} ms:`, e?.name || e);

          aiResponse = { ok: false, status: 504 };

          aiData = {};

        }

        if (aiResponse.ok || !retryable.includes(aiResponse.status)) break;

        console.warn(`Gemini ${aiResponse.status} on ${model} (attempt ${attempt + 1}/3), retrying...`);

        await new Promise((resolve) => setTimeout(resolve, 1000 * (attempt + 1)));

      }

      if (aiResponse.ok || !retryable.includes(aiResponse.status)) break;

    }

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

    return res.json({

      result: {

        itemName,

        customName: itemName === 'Others' ? String(parsed.customName || parsed.itemName || '').slice(0, 80) : '',

        condition: SCAN_CONDITIONS.includes(parsed.condition) ? parsed.condition : 'Good',

        quantity: Math.max(1, Math.min(10000, Math.round(Number(parsed.quantity) || 1))),

        confidence: Math.max(0, Math.min(1, Number(parsed.confidence) || 0)),

        description: String(parsed.description || '').slice(0, 240),

      },

    });

  } catch (error) { next(error); }

});





// Donor-facing verified NGO needs and direct pledges against a specific request.

// ngoPhone is the only contact detail exposed; no email or personal name is returned.

app.get('/api/donor/ngo-requests', authenticate, requireRole('donor'), async (_req: AuthedRequest, res, next) => {

  try {

    const result = await pool.query(

      `SELECT r.id, r.item_name AS "itemName", r.category, r.quantity,

              r.received_quantity AS "receivedQuantity",

              GREATEST(r.quantity - r.received_quantity, 0) AS "remainingQuantity",

              r.urgency, TO_CHAR(r.needed_by, 'YYYY-MM-DD') AS "neededBy",

              r.location, r.notes, r.status, r.created_at AS "createdAt",

              u.display_name AS "ngoName", COALESCE(NULLIF(r.contact_phone, ''), u.phone) AS "ngoPhone"

       FROM ngo_requests r

       INNER JOIN users u ON u.id = r.ngo_id

       WHERE u.role = 'ngo' AND u.approval_status = 'approved'

         AND r.status IN ('Pending', 'Approved')

         AND r.quantity > r.received_quantity

       ORDER BY CASE r.urgency WHEN 'Critical' THEN 1 WHEN 'High' THEN 2 WHEN 'Medium' THEN 3 ELSE 4 END,

                r.created_at DESC`

    );

    return res.json({ requests: result.rows });

  } catch (error) { next(error); }

});



const ngoPledgeSchema = z.object({

  quantity: z.coerce.number().int().min(1).max(10000),

  pickupAddress: z.string().trim().min(5).max(300),

  pickupDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD date format'),

});



app.post('/api/donor/ngo-requests/:id/donate', authenticate, requireRole('donor'), async (req: AuthedRequest, res, next) => {

  const client = await pool.connect();

  try {

    const parsed = ngoPledgeSchema.safeParse(req.body);

    if (!parsed.success) return res.status(400).json({ message: 'Enter a valid quantity, pickup address and pickup date.' });

    const data = parsed.data;

    if (!isRealIsoDate(data.pickupDate)) return res.status(400).json({ message: 'Enter a valid pickup date.' });

    const dateCheck = await client.query('SELECT $1::date >= CURRENT_DATE AS valid', [data.pickupDate]);

    if (!dateCheck.rows[0]?.valid) return res.status(400).json({ message: 'Pickup date must be today or a future date.' });



    await client.query('BEGIN');

    const requestResult = await client.query(

      `SELECT r.id, r.item_name, r.category, r.quantity, r.received_quantity, r.status, u.approval_status

       FROM ngo_requests r INNER JOIN users u ON u.id = r.ngo_id

       WHERE r.id = $1 FOR UPDATE OF r`, [req.params.id]

    );

    const request = requestResult.rows[0];

    if (!request || request.approval_status !== 'approved' || !['Pending', 'Approved'].includes(request.status)) {

      await client.query('ROLLBACK');

      return res.status(404).json({ message: 'This NGO request is no longer available.' });

    }

    const remaining = Number(request.quantity) - Number(request.received_quantity);

    if (remaining < 1 || data.quantity > remaining) {

      await client.query('ROLLBACK');

      return res.status(409).json({ message: `Only ${Math.max(remaining, 0)} unit(s) are still required. Refresh and try again.` });

    }

    const donationResult = await client.query(

      `INSERT INTO donations (donor_id, item_name, category, quantity, item_condition, pickup_address, pickup_date)

       VALUES ($1,$2,$3,$4,'Good',$5,$6)

       RETURNING id, item_name AS "itemName", category AS type, quantity, item_condition AS condition,

                 pickup_address AS "pickupAddress", TO_CHAR(pickup_date, 'YYYY-MM-DD') AS "pickupDate", status, created_at AS "createdAt"`,

      [req.auth!.id, request.item_name, request.category, data.quantity, data.pickupAddress, data.pickupDate]

    );

    const donation = donationResult.rows[0];

    await client.query(

      `INSERT INTO ngo_request_donations (request_id, donation_id, donor_id, quantity) VALUES ($1,$2,$3,$4)`,

      [request.id, donation.id, req.auth!.id, data.quantity]

    );

    await client.query(

      `UPDATE ngo_requests SET received_quantity = received_quantity + $2,

       status = CASE WHEN received_quantity + $2 >= quantity THEN 'Fulfilled' ELSE status END,

       updated_at = NOW() WHERE id = $1`, [request.id, data.quantity]

    );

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

const uuidSchema = z.string().uuid();

const scheduleSchema = z.object({

  donationId: uuidSchema,

  requestId: uuidSchema,

  pickupAddress: z.string().trim().min(5).max(300),

  pickupDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD date format'),

  pickupTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM time format'),

  note: z.string().trim().max(200).optional().default(''),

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

      `SELECT r.id, r.ngo_id, r.item_name, r.quantity, r.received_quantity, r.status, u.approval_status, u.is_active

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

      `INSERT INTO pickup_schedules (donation_id, request_id, donor_id, ngo_id, pickup_address, pickup_date, pickup_time, note)

       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)

       ON CONFLICT (donation_id, request_id) DO UPDATE SET

         pickup_address = EXCLUDED.pickup_address, pickup_date = EXCLUDED.pickup_date,

         pickup_time = EXCLUDED.pickup_time, note = EXCLUDED.note,

         status = 'Pending', ngo_response_note = NULL, responded_at = NULL, updated_at = NOW()

       RETURNING id, request_id AS "requestId", pickup_address AS "pickupAddress",

                 TO_CHAR(pickup_date, 'YYYY-MM-DD') AS "pickupDate", TO_CHAR(pickup_time, 'HH24:MI') AS "pickupTime",

                 note, status, ngo_response_note AS "ngoResponseNote", responded_at AS "respondedAt"`,

      [data.donationId, data.requestId, req.auth!.id, request.ngo_id, data.pickupAddress, data.pickupDate, data.pickupTime, data.note || null]

    );

    // A previously confirmed (Scheduled) donation goes back to waiting for the NGO's new answer.

    if (donation.status === 'Scheduled') {

      await client.query(`UPDATE donations SET status = 'Approved', updated_at = NOW() WHERE id = $1`, [donation.id]);

    }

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

  urgency: z.enum(['Low', 'Medium', 'High', 'Critical']).default('Medium'),

  neededBy: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),

  location: z.string().trim().min(3).max(300),

  phone: z.string().trim().regex(/^\d{10}$/, 'Enter a valid 10-digit phone number.'),

  notes: z.string().trim().max(2000).nullable().optional(),

});



app.get('/api/ngo/requests', authenticate, requireRole('ngo'), async (req: AuthedRequest, res, next) => {

  try {

    const result = await pool.query(

      `SELECT id, item_name AS "itemName", category, quantity, received_quantity AS "receivedQuantity", urgency,

              TO_CHAR(needed_by, 'YYYY-MM-DD') AS "neededBy", location, notes, status,

              created_at AS "createdAt"

       FROM ngo_requests WHERE ngo_id = $1 ORDER BY created_at DESC`,

      [req.auth!.id]

    );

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

      `INSERT INTO ngo_requests (ngo_id, item_name, category, quantity, urgency, needed_by, location, contact_phone, notes)

       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)

       RETURNING id, item_name AS "itemName", category, quantity, urgency,

                 TO_CHAR(needed_by, 'YYYY-MM-DD') AS "neededBy", location, contact_phone AS "phone", notes, status,

                 created_at AS "createdAt"`,

      [req.auth!.id, data.itemName, data.category, data.quantity, data.urgency, data.neededBy || null, data.location, data.phone, data.notes || null]

    );

    return res.status(201).json({ message: 'Donation request saved successfully.', request: result.rows[0] });

  } catch (error) { next(error); }

});



app.delete('/api/ngo/requests/:id', authenticate, requireRole('ngo'), async (req: AuthedRequest, res, next) => {

  try {

    const result = await pool.query(

      `UPDATE ngo_requests SET status = 'Cancelled', updated_at = NOW()

       WHERE id = $1 AND ngo_id = $2 AND status = 'Pending' RETURNING id`,

      [req.params.id, req.auth!.id]

    );

    if (!result.rowCount) return res.status(404).json({ message: 'Pending request not found, or it cannot be cancelled.' });

    return res.json({ message: 'Request cancelled.' });

  } catch (error) { next(error); }

});



// Donations that matter to this NGO:

//  (a) donations pledged directly against one of this NGO's requests (any status except Rejected), and

//  (b) open donor donations (Pending/Approved/Scheduled) whose category matches an active request of this NGO

//      and that are not already pledged to a different request.

// Each row also carries the donor's pickup schedule for this NGO (if one was sent) so the NGO can

// confirm or reject it, and the delivery proof photos the donor uploaded. No donor contact details are shared with the NGO.

app.get('/api/ngo/matched-donations', authenticate, requireRole('ngo'), async (req: AuthedRequest, res, next) => {

  try {

    const result = await pool.query(

      `SELECT d.id, d.item_name AS "itemName", d.category, d.quantity,

              d.item_condition AS condition, d.pickup_address AS "pickupAddress",

              TO_CHAR(d.pickup_date, 'YYYY-MM-DD') AS "pickupDate", d.status,

              d.created_at AS "createdAt",

              CASE WHEN mine.request_id IS NOT NULL THEN 'pledged' ELSE 'category' END AS "matchType",

              mine.request_item AS "requestItem",

              sch.id AS "scheduleId", sch.request_id AS "scheduleRequestId",

              sch.pickup_address AS "schedulePickupAddress",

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

    return res.json({ matches: result.rows });

  } catch (error) { next(error); }

});



// Pickup requests sent to this NGO by donors, newest first (Pending ones are listed first).

app.get('/api/ngo/pickup-requests', authenticate, requireRole('ngo'), async (req: AuthedRequest, res, next) => {

  try {

    const result = await pool.query(

      `SELECT s.id, s.donation_id AS "donationId", s.request_id AS "requestId",

              d.item_name AS "itemName", d.category, d.quantity, d.item_condition AS condition,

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

// Reject:  schedule -> Rejected; the donor sees the answer on the Matches page and can schedule again.

const pickupResponseSchema = z.object({

  action: z.enum(['confirm', 'reject']),

  note: z.string().trim().max(300).optional().default(''),

});



app.patch('/api/ngo/pickup-requests/:id/respond', authenticate, requireRole('ngo'), async (req: AuthedRequest, res, next) => {

  const client = await pool.connect();

  try {

    if (!uuidSchema.safeParse(req.params.id).success) return res.status(404).json({ message: 'Pickup request not found.' });

    const parsed = pickupResponseSchema.safeParse(req.body);

    if (!parsed.success) return res.status(400).json({ message: 'Action must be confirm or reject.' });

    const { action, note } = parsed.data;



    await client.query('BEGIN');

    const found = await client.query(

      `SELECT id, donation_id, pickup_address, pickup_date, status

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

      `UPDATE pickup_schedules SET status = $2, ngo_response_note = $3, responded_at = NOW(), updated_at = NOW()

       WHERE id = $1

       RETURNING id, status, ngo_response_note AS "responseNote", responded_at AS "respondedAt"`,

      [schedule.id, newStatus, note || null]

    );

    if (action === 'confirm') {

      await client.query(

        `UPDATE donations SET status = 'Scheduled', pickup_address = $2, pickup_date = $3, updated_at = NOW()

         WHERE id = $1 AND status NOT IN ('Rejected', 'Completed')`,

        [schedule.donation_id, schedule.pickup_address, schedule.pickup_date]

      );

    }

    await client.query('COMMIT');

    return res.json({

      message: action === 'confirm' ? 'Pickup confirmed. The donor has been notified.' : 'Pickup rejected. The donor has been notified and can schedule a new time.',

      pickup: updated.rows[0],

    });

  } catch (error) {

    try { await client.query('ROLLBACK'); } catch { /* transaction may not have started */ }

    next(error);

  } finally { client.release(); }

});



// ---------------------------------------------------------------------------

// Delivery proof

//  - Donor uploads pickup / delivery photos for a CONFIRMED pickup:  POST /api/donor/matches/:scheduleId/proofs

//    { kind: 'Pickup' | 'Delivered', image: "data:image/jpeg;base64,..." }   (max 6 photos, 3 MB each)

//  - Donor can remove a photo until the NGO marks the pickup received:  DELETE /api/donor/proofs/:id

//  - The donor and the NGO involved can view a photo:                   GET /api/proofs/:id/image

//  - NGO marks the pickup as received (donation -> Completed):          PATCH /api/ngo/pickup-requests/:id/received

// ---------------------------------------------------------------------------

const proofSchema = z.object({ kind: z.enum(['Pickup', 'Delivered']), image: z.string().min(40) });

const MAX_PROOFS_PER_PICKUP = 6;

const MAX_PROOF_BYTES = 3 * 1024 * 1024;



app.post('/api/donor/matches/:scheduleId/proofs', authenticate, requireRole('donor'), express.json({ limit: '6mb' }), async (req: AuthedRequest, res, next) => {

  try {

    if (!uuidSchema.safeParse(req.params.scheduleId).success) return res.status(404).json({ message: 'Pickup not found.' });

    const parsed = proofSchema.safeParse(req.body);

    if (!parsed.success) return res.status(400).json({ message: 'Choose a photo and say whether it is a pickup or delivery photo.' });

    const match = parsed.data.image.match(/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/);

    if (!match) return res.status(400).json({ message: 'Upload a JPG, PNG or WebP image.' });

    const buffer = Buffer.from(match[2], 'base64');

    if (!buffer.length || buffer.length > MAX_PROOF_BYTES) return res.status(413).json({ message: 'The photo is too large. Please use a photo under 3 MB.' });



    const found = await pool.query(

      `SELECT s.id, s.donation_id, s.ngo_id, s.status, s.received_at,

              (SELECT COUNT(*) FROM delivery_proofs p WHERE p.schedule_id = s.id) AS proof_count

       FROM pickup_schedules s WHERE s.id = $1 AND s.donor_id = $2`,

      [req.params.scheduleId, req.auth!.id]

    );

    const schedule = found.rows[0];

    if (!schedule) return res.status(404).json({ message: 'Pickup not found.' });

    if (schedule.status !== 'Confirmed') return res.status(409).json({ message: 'You can upload proof after the NGO confirms the pickup.' });

    if (schedule.received_at) return res.status(409).json({ message: 'The NGO already marked this pickup as received.' });

    if (Number(schedule.proof_count) >= MAX_PROOFS_PER_PICKUP) return res.status(409).json({ message: `You can upload up to ${MAX_PROOFS_PER_PICKUP} photos for one pickup.` });



    const saved = await pool.query(

      `INSERT INTO delivery_proofs (schedule_id, donation_id, donor_id, ngo_id, kind, mime, image)

       VALUES ($1,$2,$3,$4,$5,$6,$7)

       RETURNING id, kind, created_at AS "createdAt"`,

      [schedule.id, schedule.donation_id, req.auth!.id, schedule.ngo_id, parsed.data.kind, match[1], buffer]

    );

    return res.status(201).json({ message: 'Photo uploaded. The NGO can now see it.', proof: saved.rows[0] });

  } catch (error) { next(error); }

});



app.delete('/api/donor/proofs/:id', authenticate, requireRole('donor'), async (req: AuthedRequest, res, next) => {

  try {

    if (!uuidSchema.safeParse(req.params.id).success) return res.status(404).json({ message: 'Photo not found.' });

    const result = await pool.query(

      `DELETE FROM delivery_proofs p USING pickup_schedules s

       WHERE p.id = $1 AND p.donor_id = $2 AND s.id = p.schedule_id AND s.received_at IS NULL

       RETURNING p.id`,

      [req.params.id, req.auth!.id]

    );

    if (!result.rowCount) return res.status(404).json({ message: 'Photo not found, or the NGO already marked this pickup as received.' });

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



app.patch('/api/ngo/pickup-requests/:id/received', authenticate, requireRole('ngo'), async (req: AuthedRequest, res, next) => {

  const client = await pool.connect();

  try {

    if (!uuidSchema.safeParse(req.params.id).success) return res.status(404).json({ message: 'Pickup request not found.' });

    await client.query('BEGIN');

    const found = await client.query(

      `SELECT id, donation_id, status, received_at FROM pickup_schedules WHERE id = $1 AND ngo_id = $2 FOR UPDATE`,

      [req.params.id, req.auth!.id]

    );

    const schedule = found.rows[0];

    if (!schedule) { await client.query('ROLLBACK'); return res.status(404).json({ message: 'Pickup request not found.' }); }

    if (schedule.status !== 'Confirmed') { await client.query('ROLLBACK'); return res.status(409).json({ message: 'Confirm the pickup before marking it as received.' }); }

    if (schedule.received_at) { await client.query('ROLLBACK'); return res.status(409).json({ message: 'This pickup was already marked as received.' }); }

    await client.query(`UPDATE pickup_schedules SET received_at = NOW(), updated_at = NOW() WHERE id = $1`, [schedule.id]);

    await client.query(`UPDATE donations SET status = 'Completed', updated_at = NOW() WHERE id = $1 AND status <> 'Rejected'`, [schedule.donation_id]);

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

    const result = await pool.query(

      `UPDATE users SET approval_status = $1, updated_at = NOW()

       WHERE id = $2 AND role = 'donor' AND approval_status = 'pending'

       RETURNING id, email, display_name, approval_status`,

      [parsed.data.status, req.params.id]

    );

    if (!result.rowCount) return res.status(404).json({ message: 'Pending donor account not found.' });

    return res.json({ message: parsed.data.status === 'approved' ? 'Donor account approved. The donor can now log in.' : 'Donor account rejected.', donor: result.rows[0] });

  } catch (error) { next(error); }

});



app.use((error: any, _req: Request, res: Response, _next: NextFunction) => {

  console.error('API error:', error?.message || error);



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

initializeDatabase()

  .then(() => {

    app.listen(port, () => console.log(`AI-Bridge auth API listening on http://localhost:${port}`));

  })

  .catch((error) => {

    console.error('Database initialization failed. API server was not started:', error?.message || error);

    process.exit(1);

  });
