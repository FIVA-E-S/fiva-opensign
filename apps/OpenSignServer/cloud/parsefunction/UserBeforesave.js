const SERVER_FIELDS = ['username', 'email', 'emailVerified'];

// Accounts are created by the server (signers, team members, administrators),
// and their email identifies who signs, so only the server changes it.
export default function UserBeforesave(request) {
  if (request.master) return;
  if (!request.original || SERVER_FIELDS.some(field => request.object.dirty(field))) {
    throw new Parse.Error(Parse.Error.OPERATION_FORBIDDEN, 'unauthorized.');
  }
}
