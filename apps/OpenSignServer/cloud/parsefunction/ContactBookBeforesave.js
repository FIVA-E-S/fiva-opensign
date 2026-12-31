// Contacts are created by the server. Outside of it, only their author edits
// them, and signers can mark the tour as seen.
export default function ContactBookBeforesave({ master, original, object, user }) {
  if (master) return;
  const isAuthor = Boolean(user) && original?.get('CreatedBy')?.id === user.id;
  const isTour = Boolean(original) && object.dirtyKeys().every(key => key === 'TourStatus');
  if (!isAuthor && !isTour) {
    throw new Parse.Error(Parse.Error.OPERATION_FORBIDDEN, 'Contact access denied');
  }
}
