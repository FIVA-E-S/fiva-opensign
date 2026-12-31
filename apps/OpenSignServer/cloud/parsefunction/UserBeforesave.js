// Accounts are created by the server (signers, team members, administrators).
export default function UserBeforesave(request) {
  if (!request.original && !request.master) {
    throw new Parse.Error(Parse.Error.OPERATION_FORBIDDEN, 'unauthorized.');
  }
}
