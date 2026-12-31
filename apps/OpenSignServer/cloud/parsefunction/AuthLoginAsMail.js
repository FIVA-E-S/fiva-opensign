import axios from 'axios';
import { cloudServerUrl, serverAppId } from '../../Utils.js';
import { consumeOtp } from './otp.js';
import { ADMIN_ROLES } from './requestAccess.js';

async function isAdministrator(user, email) {
  const byUser = new Parse.Query('contracts_Users');
  byUser.equalTo('UserId', { __type: 'Pointer', className: '_User', objectId: user.id });
  const byEmail = new Parse.Query('contracts_Users');
  byEmail.equalTo('Email', email);
  const query = Parse.Query.or(byUser, byEmail);
  query.containedIn('UserRole', ADMIN_ROLES);
  return Boolean(await query.first({ useMasterKey: true }));
}

async function loginAs(userId) {
  const { data } = await axios({
    method: 'POST',
    url: `${cloudServerUrl}/loginAs`,
    headers: {
      'Content-Type': 'application/json;charset=utf-8',
      'X-Parse-Application-Id': serverAppId,
      'X-Parse-Master-Key': process.env.MASTER_KEY,
    },
    params: { userId },
  });
  return data;
}

export function createAuthLoginAsMail({ verifyOtp = consumeOtp, login = loginAs } = {}) {
  // Signs a signer in with the code sent to their email, without their password.
  return async function AuthLoginAsMail(request) {
    const { email, otp } = request.params;
    try {
      if (!(await verifyOtp(email, otp))) return 'Invalid Otp';

      const userQuery = new Parse.Query(Parse.User);
      userQuery.equalTo('email', email);
      const user = await userQuery.first({ useMasterKey: true });
      // Administrators always sign in with their password.
      if (!user || (await isAdministrator(user, email))) return 'user not found!';

      const session = await login(user.id);
      if (!session?.emailVerified) {
        user.set('emailVerified', true);
        await user.save(null, { useMasterKey: true });
      }
      return session;
    } catch (err) {
      console.log('err in Auth', err?.message);
      return 'Result not found';
    }
  };
}

export default createAuthLoginAsMail();
