/**
 * Gives a random password to the signer accounts whose password is still the
 * default one, and closes the sessions opened with it. Signers keep signing in
 * with the code sent to their email.
 *
 *   node scripts/rotateGuestPasswords.js           only counts, writes nothing
 *   node scripts/rotateGuestPasswords.js --apply   rotates the passwords
 *
 * Accounts with any role other than signer are never modified. It can be run
 * as many times as needed. It prints totals only, never personal data.
 */
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { MongoClient } from 'mongodb';
import passwordCrypto from 'parse-server/lib/password.js';
import { randomPassword } from '../cloud/parsefunction/guestUser.js';

const GUEST_ROLE = 'contracts_Guest';
const POINTER_PREFIX = '_User$';
const normalizeEmail = value => String(value || '').toLowerCase().replace(/\s/g, '');

async function usesDefaultPassword(user) {
  const candidates = new Set(
    [user.email, user.username, normalizeEmail(user.email), normalizeEmail(user.username)].filter(
      Boolean
    )
  );
  for (const candidate of candidates) {
    if (await passwordCrypto.compare(candidate, user._hashed_password)) return true;
  }
  return false;
}

async function findPlatformAccounts(db) {
  const accounts = { userIds: new Set(), emails: new Set() };
  const rows = db
    .collection('contracts_Users')
    .find({ UserRole: { $ne: GUEST_ROLE } }, { projection: { _p_UserId: 1, Email: 1 } });
  for await (const row of rows) {
    if (row._p_UserId) accounts.userIds.add(row._p_UserId.slice(POINTER_PREFIX.length));
    if (row.Email) accounts.emails.add(normalizeEmail(row.Email));
  }
  return accounts;
}

export async function rotateGuestPasswords(db, { apply = false } = {}) {
  const totals = {
    accounts: 0,
    guests: 0,
    guestsWithDefaultPassword: 0,
    rotated: 0,
    sessionsClosed: 0,
    platformAccounts: 0,
    platformAccountsWithDefaultPassword: 0,
    unclassified: 0,
    unclassifiedWithDefaultPassword: 0,
  };
  const platform = await findPlatformAccounts(db);
  const users = db.collection('_User');
  const cursor = users.find(
    {},
    { projection: { _id: 1, email: 1, username: 1, _hashed_password: 1 } }
  );

  for await (const user of cursor) {
    totals.accounts += 1;
    const pointer = `${POINTER_PREFIX}${user._id}`;
    const isDefault = await usesDefaultPassword(user);

    if (platform.userIds.has(user._id) || platform.emails.has(normalizeEmail(user.email))) {
      totals.platformAccounts += 1;
      if (isDefault) totals.platformAccountsWithDefaultPassword += 1;
      continue;
    }
    const contact = await db
      .collection('contracts_Contactbook')
      .findOne({ _p_UserId: pointer }, { projection: { _id: 1 } });
    if (!contact) {
      totals.unclassified += 1;
      if (isDefault) totals.unclassifiedWithDefaultPassword += 1;
      continue;
    }

    totals.guests += 1;
    if (!isDefault) continue;
    totals.guestsWithDefaultPassword += 1;
    if (!apply) continue;

    // The previous hash is part of the filter so that a password changed in the
    // meantime is left alone.
    const { modifiedCount } = await users.updateOne(
      { _id: user._id, _hashed_password: user._hashed_password },
      {
        $set: {
          _hashed_password: await passwordCrypto.hash(randomPassword()),
          _updated_at: new Date(),
        },
      }
    );
    if (!modifiedCount) continue;
    totals.rotated += 1;
    // Sessions opened with the emailed code stay open.
    const { deletedCount } = await db
      .collection('_Session')
      .deleteMany({ _p_user: pointer, 'createdWith.authProvider': 'password' });
    totals.sessionsClosed += deletedCount;
  }
  return totals;
}

async function main() {
  dotenv.config({ quiet: true });
  const uri = process.env.DATABASE_URI || process.env.MONGODB_URI;
  if (!uri) throw new Error('DATABASE_URI or MONGODB_URI is required');
  const apply = process.argv.includes('--apply');
  const client = new MongoClient(uri);
  try {
    await client.connect();
    const totals = await rotateGuestPasswords(client.db(), { apply });
    console.log(JSON.stringify({ mode: apply ? 'apply' : 'count', ...totals }, null, 2));
  } finally {
    await client.close();
  }
}

// The container runs from a folder of symbolic links to the application.
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(err => {
    console.error('rotateGuestPasswords failed:', err.message);
    process.exitCode = 1;
  });
}
