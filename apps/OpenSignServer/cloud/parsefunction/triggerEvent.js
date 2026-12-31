import { resolveRequestUser } from './requestAccess.js';
import { addDurableWebhookEvent, flushDocumentWebhookEvents } from './webhookOutbox.js';

export default async function triggerEvent(request) {
  const event = request.params.event;
  const body = request.params.body;
  const docId = body.objectId;
  const contactId = request.params.contactId;
  try {
    const docQuery = new Parse.Query('contracts_Document');
    docQuery.select([
      'Name',
      'IsEnableOTP',
      'SignedUrl',
      'AuditTrail',
      'WebhookUrl',
      'FivaIdempotencyKey',
      'Signers',
    ]);
    docQuery.include('Signers');
    const docRes = await docQuery.get(docId, { useMasterKey: true });
    const _docRes = docRes && docRes?.toJSON();
    const isEnableOTP = docRes?.get('IsEnableOTP') || false;

    let userId;
    if (isEnableOTP) {
      userId = (await resolveRequestUser(request))?.id;
      if (!userId) {
        return { message: 'User not found!' };
      }
    }

    if (event === 'viewed' && contactId) {
      // Only signers mark a document as viewed; with a code, their own session.
      const signer = docRes.get('Signers')?.find(x => x?.id === contactId);
      if (!signer || (isEnableOTP && signer.get('UserId')?.id !== userId)) {
        return { message: 'User not found!' };
      }
      const auditTrail = Array.isArray(_docRes.AuditTrail) ? _docRes.AuditTrail : [];
      const isUserExist = auditTrail.some(x => x?.UserPtr?.objectId === contactId && x?.ViewedOn);
      if (!isUserExist) {
        const contactPtr = {
          __type: 'Pointer',
          className: 'contracts_Contactbook',
          objectId: contactId,
        };

        const date = new Date().toISOString();
        const newEntry = {
          UserPtr: contactPtr,
          SignedUrl: _docRes?.SignedUrl || '',
          Activity: 'Viewed',
          ipAddress: request.headers['x-real-ip'],
          ViewedOn: date,
        };

        // update Audit trail entry
        const updateDoc = new Parse.Object('contracts_Document');
        updateDoc.id = docRes.id;
        updateDoc.set('AuditTrail', [...auditTrail, newEntry]);
        const webhookEvent = addDurableWebhookEvent(updateDoc, docRes.get('WebhookUrl'), {
          event: 'viewed',
          document_id: docId,
          contact_id: contactId,
          idempotency_key: docRes.get('FivaIdempotencyKey') || undefined,
          status: 'viewed',
          timestamp: date,
        });
        await updateDoc.save(null, { useMasterKey: true });

        try {
          await flushDocumentWebhookEvents(docId, {
            deliveryKey: webhookEvent?.DeliveryKey,
          });
        } catch (e) {
          console.error('Viewed webhook remains queued for durable retry:', e);
        }
      }
    }

    return { message: 'event called!' };
  } catch (err) {
    console.log(`Err in triggerEvent: ${err}`);
    return { message: 'Something went wrong!' };
  }
}
