import { databasePool, log, setting } from '@library/runtime';
import { credentials, hashPassword } from './credentials';

export async function seedLibrarian() {
  const { email, password } = credentials.parse({
    email: setting('LIBRARIAN_EMAIL'), password: setting('LIBRARIAN_PASSWORD'),
  });
  const hash = await hashPassword(password);
  const pool = databasePool('auth', 'library_dev');
  try {
    const inserted = await pool.query(
      `INSERT INTO auth.accounts(email,password_hash,role)
       VALUES ($1,$2,'librarian') ON CONFLICT(email) DO NOTHING`, [email, hash],
    );
    if (!inserted.rowCount) {
      const existing = await pool.query('SELECT role FROM auth.accounts WHERE email=$1', [email]);
      if (existing.rows[0]?.role !== 'librarian') throw new Error('Email already used');
    }
    log('auth', 'librarian.ready');
  } finally {
    await pool.end();
  }
}

if (require.main === module) void seedLibrarian().catch(() => {
  log('auth', 'librarian.failed');
  process.exitCode = 1;
});
