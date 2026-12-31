import { ADMIN_ROLES, findAdministrator } from './requestAccess.js';

// The web app updates the tour flags without a session.
const TOUR_FIELDS = ['TourStatus'];
const PROFILE_FIELDS = [...TOUR_FIELDS, 'Name', 'Phone', 'JobTitle', 'Company', 'Language'];
const STATUS_FIELDS = ['IsDisabled'];

const forbidden = () => new Parse.Error(Parse.Error.OPERATION_FORBIDDEN, 'unauthorized.');

// Platform accounts are created by the server. Outside of it, people can edit
// their own profile and administrators can enable or disable their team.
export default async function ExtUserBeforesave(request) {
  if (request.master) return;
  const { original, object, user } = request;
  if (!original) throw forbidden();

  const changes = object.dirtyKeys();
  const onlyChanges = fields => changes.every(key => fields.includes(key));
  if (onlyChanges(TOUR_FIELDS)) return;
  if (!user) throw forbidden();
  if (original.get('UserId')?.id === user.id && onlyChanges(PROFILE_FIELDS)) return;

  if (onlyChanges(STATUS_FIELDS)) {
    const administrator = await findAdministrator(user, original.get('TenantId')?.id);
    const role = administrator?.get('UserRole');
    if (role === 'contracts_Admin') return;
    if (role && !ADMIN_ROLES.includes(original.get('UserRole'))) return;
  }
  throw forbidden();
}
