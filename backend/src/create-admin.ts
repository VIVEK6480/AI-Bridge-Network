import 'dotenv/config';
import bcrypt from 'bcryptjs';
import { pool } from './db.js';

const email = process.env.ADMIN_EMAIL?.trim().toLowerCase();
const password = process.env.ADMIN_PASSWORD;
const displayName = process.env.ADMIN_NAME?.trim() || 'AI-Bridge Administrator';
if (!email || !password || password === 'replace-with-a-strong-unique-password') {
  throw new Error('Set ADMIN_EMAIL and a strong ADMIN_PASSWORD in backend/.env before creating the admin.');
}
if (password.length < 12) throw new Error('Admin password must be at least 12 characters.');
const hash = await bcrypt.hash(password, 12);
await pool.query(
  `INSERT INTO users (email,password_hash,role,display_name)
   VALUES ($1,$2,'admin',$3)
   ON CONFLICT (email) DO UPDATE SET password_hash=EXCLUDED.password_hash, role='admin', display_name=EXCLUDED.display_name, is_active=TRUE, updated_at=NOW()`,
  [email, hash, displayName]
);
console.log(`Admin account provisioned for ${email}. Keep the password private.`);
await pool.end();
