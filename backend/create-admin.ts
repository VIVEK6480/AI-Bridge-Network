
import 'dotenv/config';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { pool } from './src/db.js';

async function main() {
  const email = process.env.ADMIN_EMAIL?.trim().toLowerCase();
  const password = process.env.ADMIN_PASSWORD;
  const displayName = process.env.ADMIN_NAME?.trim() || 'Platform Admin';

  if (!email || !password) {
    throw new Error(
      'Set ADMIN_EMAIL and ADMIN_PASSWORD in backend/.env first.'
    );
  }

  z.string().email().parse(email);

  z.string()
    .min(8)
    .max(72)
    .regex(/[A-Z]/)
    .regex(/[a-z]/)
    .regex(/[0-9]/)
    .regex(/[^A-Za-z0-9]/)
    .parse(password);

  const existing = await pool.query(
    'SELECT id, role FROM users WHERE email = $1',
    [email]
  );

  if (existing.rows.length > 0) {
    throw new Error(
      `This email already exists with role "${existing.rows[0].role}". No changes made.`
    );
  }

  const passwordHash = await bcrypt.hash(password, 12);

  await pool.query(
    `INSERT INTO users
      (email, password_hash, role, display_name, is_active, approval_status)
     VALUES ($1, $2, 'admin', $3, TRUE, 'approved')`,
    [email, passwordHash, displayName]
  );

  console.log(`Admin account created for: ${email}`);
}

main()
  .catch((error) => {
    console.error('Admin creation failed:', error.message);
    process.exitCode = 1;
  })
  .finally(async () => {
    await pool.end();
  });
