export const ADMIN_ROLES = ['contracts_Admin', 'contracts_OrgAdmin'];

const isExpired = date => Boolean(date) && new Date(date).getTime() <= Date.now();

// The web app identifies some requests with a `sessiontoken` header instead of
// the standard Parse one, so both have to be resolved.
export async function resolveRequestUser(request) {
  if (request.user) return request.user;
  const sessionToken = request.headers?.sessiontoken;
  if (typeof sessionToken !== 'string' || !sessionToken) return undefined;

  const query = new Parse.Query('_Session');
  query.equalTo('sessionToken', sessionToken);
  query.include('user');
  const session = await query.first({ useMasterKey: true });
  if (!session || isExpired(session.get('expiresAt'))) return undefined;
  return session.get('user');
}

export function requireMasterKey(request) {
  if (!request.master) {
    throw new Parse.Error(Parse.Error.OPERATION_FORBIDDEN, 'unauthorized.');
  }
}

// Returns the active administrator account that a user has in a tenant.
export async function findAdministrator(user, tenantId) {
  if (!user || typeof tenantId !== 'string' || !tenantId) return undefined;
  const query = new Parse.Query('contracts_Users');
  query.equalTo('UserId', { __type: 'Pointer', className: '_User', objectId: user.id });
  query.equalTo('TenantId', {
    __type: 'Pointer',
    className: 'partners_Tenant',
    objectId: tenantId,
  });
  query.containedIn('UserRole', ADMIN_ROLES);
  query.notEqualTo('IsDisabled', true);
  return query.first({ useMasterKey: true });
}

// Outside of the server, active accounts create their own records and only the
// author edits them.
export async function requireAuthor(request) {
  if (!request.original) await requirePlatformUser(request);
  const isAuthor = record => record.get('CreatedBy')?.id === request.user?.id;
  if (!request.user || ![request.original || request.object, request.object].every(isAuthor)) {
    throw new Parse.Error(Parse.Error.OPERATION_FORBIDDEN, 'Access denied');
  }
}

// Resolves the active platform account (not a guest signer) behind a request.
export async function requirePlatformUser(request) {
  const user = await resolveRequestUser(request);
  if (!user) {
    throw new Parse.Error(Parse.Error.INVALID_SESSION_TOKEN, 'User is not authenticated.');
  }
  const query = new Parse.Query('contracts_Users');
  query.equalTo('UserId', { __type: 'Pointer', className: '_User', objectId: user.id });
  query.notEqualTo('IsDisabled', true);
  const account = await query.first({ useMasterKey: true });
  if (!account || account.get('UserRole') === 'contracts_Guest') {
    throw new Parse.Error(Parse.Error.OPERATION_FORBIDDEN, 'unauthorized.');
  }
  return account;
}
