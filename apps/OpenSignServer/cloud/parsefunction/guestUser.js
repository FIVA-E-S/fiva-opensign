import { randomBytes } from 'node:crypto';

export const randomPassword = () => randomBytes(32).toString('base64url');

// Creates the account behind a signer. Signers sign in with the code sent to
// their email, so the password is never returned, logged or needed by anyone.
export async function createGuestUser({ name, email, phone }) {
  const user = new Parse.User();
  user.set('name', name);
  user.set('username', email);
  user.set('email', email);
  user.set('password', randomPassword());
  if (phone) {
    user.set('phone', phone);
  }
  await user.save(null, { useMasterKey: true });
  return { __type: 'Pointer', className: '_User', objectId: user.id };
}
