import { createHmac, randomInt, timingSafeEqual } from 'node:crypto';

const OTP_CLASS = 'defaultdata_Otp';
const OTP_DIGITS = 6;
const SEND_WINDOW_MS = 60 * 60 * 1000;

export const OTP_TTL_MINUTES = 10;
export const OTP_MAX_ATTEMPTS = 5;
export const OTP_MAX_SENDS_PER_WINDOW = 20;
export const OTP_MAX_SENDS_PER_ADDRESS = 10;

const hash = text => createHmac('sha256', process.env.MASTER_KEY).update(text).digest('hex');
const hashCode = (email, code) => hash(`otp:${email}:${code}`);

// The load balancer appends the caller's address to X-Forwarded-For; anything
// before it was sent by the caller.
export function callerAddress({ headers, ip } = {}) {
  const forwarded = headers?.['x-forwarded-for'];
  const last = typeof forwarded === 'string' ? forwarded.split(',').pop().trim() : '';
  return last || ip || 'unknown';
}

function matchesHash(expected, actual) {
  const left = Buffer.from(String(expected), 'hex');
  const right = Buffer.from(actual, 'hex');
  return left.length === right.length && timingSafeEqual(left, right);
}

function findOtp(email) {
  const query = new Parse.Query(OTP_CLASS);
  query.equalTo('Email', email);
  query.ascending('createdAt');
  return query.first({ useMasterKey: true });
}

// Creates a new code for the email; any previous one stops being valid. Sends
// are also counted per caller, so that one cannot use up the signer's own.
export async function issueOtp(email, { tenantId, address, now = () => new Date() } = {}) {
  const currentTime = now();
  const record = (await findOtp(email)) || new Parse.Object(OTP_CLASS);

  const windowStart = record.get('SendWindowStart');
  const isWindowOpen =
    Boolean(windowStart) && currentTime.getTime() - windowStart.getTime() < SEND_WINDOW_MS;
  const sends = isWindowOpen ? record.get('SendCount') || 0 : 0;
  const addressKey = hash(`otp-address:${address || 'unknown'}`).slice(0, 16);
  const sendsByAddress = isWindowOpen ? { ...record.get('SendsByAddress') } : {};
  const addressSends = sendsByAddress[addressKey] || 0;
  if (sends >= OTP_MAX_SENDS_PER_WINDOW || addressSends >= OTP_MAX_SENDS_PER_ADDRESS) {
    throw new Parse.Error(
      Parse.Error.REQUEST_LIMIT_EXCEEDED,
      'Too many verification codes requested. Please try again later.'
    );
  }

  const code = String(randomInt(0, 10 ** OTP_DIGITS)).padStart(OTP_DIGITS, '0');
  record.set('Email', email);
  record.set('CodeHash', hashCode(email, code));
  record.set('ExpiresAt', new Date(currentTime.getTime() + OTP_TTL_MINUTES * 60 * 1000));
  record.set('Attempts', 0);
  record.set('SendCount', sends + 1);
  record.set('SendsByAddress', { ...sendsByAddress, [addressKey]: addressSends + 1 });
  record.set('SendWindowStart', isWindowOpen ? windowStart : currentTime);
  if (tenantId) record.set('TenantId', tenantId);
  record.unset('OTP');
  record.setACL(new Parse.ACL());
  await record.save(null, { useMasterKey: true });
  return code;
}

// Checks a code and uses it up. Every check counts, so the limit also holds
// when several requests arrive at the same time.
export async function consumeOtp(email, input, { now = () => new Date() } = {}) {
  const code = String(input ?? '').trim();
  if (typeof email !== 'string' || !email || !/^\d{6}$/.test(code)) return false;

  const record = await findOtp(email);
  const codeHash = record?.get('CodeHash');
  const expiresAt = record?.get('ExpiresAt');
  if (!codeHash || !expiresAt || expiresAt.getTime() <= now().getTime()) return false;

  record.increment('Attempts');
  await record.save(null, { useMasterKey: true });
  if (record.get('Attempts') > OTP_MAX_ATTEMPTS) return false;
  if (!matchesHash(codeHash, hashCode(email, code))) return false;

  try {
    await record.destroy({ useMasterKey: true });
  } catch (error) {
    if (error?.code === Parse.Error.OBJECT_NOT_FOUND) return false;
    throw error;
  }
  return true;
}
