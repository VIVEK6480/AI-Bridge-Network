import 'dotenv/config';
import { setDefaultResultOrder } from 'node:dns';
import { Pool } from 'pg';

// Prefer IPv4 results first. This avoids selecting an IPv6 route when the
// local network/ISP has inconsistent IPv6 connectivity to the Neon endpoint.
// The hostname remains in DATABASE_URL, so TLS still validates the real host.
setDefaultResultOrder('ipv4first');

const databaseUrl = process.env.DATABASE_URL;

if (!databaseUrl) {
  throw new Error(
    'DATABASE_URL is required. Configure it in backend/.env.'
  );
}

export const pool = new Pool({
  connectionString: databaseUrl,
  ssl: {
    rejectUnauthorized: false,
  },
  max: 10,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 10_000,
  keepAlive: true,
  keepAliveInitialDelayMillis: 10_000,
});

pool.on('error', (error) => {
  console.error(
    'Unexpected PostgreSQL pool error:',
    error.message,
    'Code:',
    (error as NodeJS.ErrnoException).code || 'UNKNOWN'
  );
});
