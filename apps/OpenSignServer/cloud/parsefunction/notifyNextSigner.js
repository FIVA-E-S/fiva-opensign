import { createRemindDocument } from './remindDocument.js';
import { buildLoginUrl, isSignerAlreadySigned } from './remindDocument.helpers.js';

const remindNextSigner = createRemindDocument({
  buildUrl: buildLoginUrl,
  documentSenderName: document =>
    document.get('SenderName') || document.get('ExtUserPtr')?.get?.('Name'),
});

const SKIPPED = { status: 'skipped' };

function hasPendingSigner(document) {
  const auditTrail = document.get('AuditTrail') || [];
  return (document.get('Placeholders') || []).some(
    signer =>
      String(signer?.Role || '').toLowerCase() !== 'prefill' &&
      !isSignerAlreadySigned(auditTrail, signer)
  );
}

export function createNotifyNextSigner({ remind = remindNextSigner, now = () => new Date() } = {}) {
  // In documents signed in order, a signer who has just finished asks the server
  // to notify the next one. Recipient, content and link come from the document,
  // and each signer is notified only once.
  return async function notifyNextSigner(request) {
    const { docId, contactId } = request.params;
    if (!docId || typeof docId !== 'string' || !contactId || typeof contactId !== 'string') {
      throw new Parse.Error(Parse.Error.INVALID_QUERY, 'Missing docId or contactId');
    }

    const query = new Parse.Query('contracts_Document');
    query.equalTo('objectId', docId);
    query.notEqualTo('IsArchive', true);
    const document = await query.first({ useMasterKey: true });
    if (!document) {
      throw new Parse.Error(Parse.Error.OBJECT_NOT_FOUND, 'Document not found.');
    }
    if (!isSignerAlreadySigned(document.get('AuditTrail'), { signerObjId: contactId })) {
      throw new Parse.Error(Parse.Error.OPERATION_FORBIDDEN, 'Document access denied');
    }

    const expiry = document.get('ExpiryDate');
    const isExpired = expiry && new Date(expiry.iso || expiry).getTime() <= now().getTime();
    if (
      !document.get('SendinOrder') ||
      document.get('IsCompleted') ||
      document.get('IsDeclined') ||
      isExpired ||
      !hasPendingSigner(document)
    ) {
      return SKIPPED;
    }

    const { status } = await remind({
      master: true,
      headers: request.headers || {},
      params: {
        documentId: document.id,
        publicUrl: process.env.PUBLIC_URL,
        idempotencyKey: 'next-signer',
      },
    });
    return { status };
  };
}

export default createNotifyNextSigner();
