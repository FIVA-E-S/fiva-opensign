import axios from 'axios';
import { appName, cloudServerUrl, serverAppId } from '../../Utils.js';
import { addDurableWebhookEvent, flushDocumentWebhookEvents } from './webhookOutbox.js';
const serverUrl = cloudServerUrl;
const APPID = serverAppId;
const masterKEY = process.env.MASTER_KEY;
const headers = {
  'Content-Type': 'application/json',
  'X-Parse-Application-Id': APPID,
  'X-Parse-Master-Key': masterKEY,
};

async function sendDeclineMail(doc, publicUrl, userId, reason) {
  try {
    const TenantAppName = appName;
    const logo =
      "<img src='https://qikinnovation.ams3.digitaloceanspaces.com/logo.png' height='50' style='padding:20px'/>";
    const opurl = ` <a href=www.opensignlabs.com target=_blank>here</a>`;
    const removePrefill =
      doc?.Placeholders?.length > 0 && doc?.Placeholders?.filter(x => x?.Role !== 'prefill');
    const signUser =
      userId &&
      removePrefill?.length > 0 &&
      removePrefill?.find(x => x?.signerPtr?.UserId?.objectId === userId);

    const sender = doc.ExtUserPtr;
    const pdfName = doc.Name;
    const creatorName = doc.ExtUserPtr.Name;
    const creatorEmail = doc.ExtUserPtr.Email;
    const signerName = signUser?.signerPtr?.Name || '';
    const signerEmail = signUser?.signerPtr?.Email || signUser?.email || '';
    const viewDocUrl = `${publicUrl}/recipientSignPdf/${doc.objectId}`;
    const subject = `Document "${pdfName}" has been declined by ${signerName}`;
    const body =
      "<html><head><meta http-equiv='Content-Type' content='text/html; charset=UTF-8'/></head><body><div style='background-color:#f5f5f5;padding:20px'><div style='background-color:white'>" +
      `<div>${logo}</div><div style='padding:2px;font-family:system-ui;background-color:#47a3ad'><p style='font-size:20px;font-weight:400;color:white;padding-left:20px'>Document declined by ${signerName}</p>` +
      `</div><div style='padding:20px;font-family:system-ui;font-size:14px'><p>Dear ${creatorName},</p>` +
      `<p>${pdfName} has been declined by ${signerName} "${signerEmail}" on ${new Date().toLocaleDateString()}.</p>` +
      `<p>Decline Reason: ${reason || 'Not specified'}</p>` +
      `<p><a href=${viewDocUrl} target=_blank>View Document</a></p></div></div><div><p>This is an automated email from ${TenantAppName}. For any queries regarding this email, ` +
      `please contact the sender ${creatorEmail} directly. If you think this email is inappropriate or spam, you may file a complaint with ${TenantAppName}${opurl}.</p></div></div></body></html>`;

    const params = {
      extUserId: sender.objectId,
      from: TenantAppName,
      recipient: creatorEmail,
      subject: subject,
      pdfName: pdfName,
      html: body,
    };
    await axios.post(serverUrl + '/functions/sendmailv3', params, { headers });
  } catch (err) {
    console.log('err in sendnotifymail', err);
  }
}

// Whoever is signed in declines as themselves. Without a session, a document
// without code can only be declined on behalf of one of its signers.
function findDecliner(doc, sessionUserId, userId) {
  const signers = (doc.Signers || []).map(signer => signer?.UserId?.objectId).filter(Boolean);
  if (sessionUserId && [doc.CreatedBy?.objectId, ...signers].includes(sessionUserId)) {
    return sessionUserId;
  }
  if (doc.IsEnableOTP) {
    throw new Parse.Error(Parse.Error.OPERATION_FORBIDDEN, 'Document access denied');
  }
  return signers.find(signer => signer === userId);
}

export default async function declinedocument(request) {
  const docId = request.params.docId;
  const reason = request.params?.reason || '';
  const publicUrl = request.headers.public_url;
  if (!docId) {
    throw new Parse.Error(Parse.Error.SCRIPT_FAILED, 'missing parameter docId.');
  }
  try {
    const docCls = new Parse.Query('contracts_Document');
    docCls.include('ExtUserPtr.TenantId,Placeholders.signerPtr,Signers');
    const updateDoc = await docCls.get(docId, { useMasterKey: true });
    if (!updateDoc) {
      throw new Parse.Error(Parse.Error.OBJECT_NOT_FOUND, 'Document not found.');
    }
    const _doc = JSON.parse(JSON.stringify(updateDoc));
    if (_doc.IsEnableOTP && !request.user) {
      throw new Parse.Error(Parse.Error.INVALID_SESSION_TOKEN, 'User is not authenticated.');
    }
    const userId = findDecliner(_doc, request.user?.id, request.params.userId);
    if (_doc.IsCompleted) {
      throw new Parse.Error(Parse.Error.OPERATION_FORBIDDEN, 'Document already completed.');
    }
    updateDoc.set('IsDeclined', true);
    updateDoc.set('DeclineReason', reason);
    if (userId) {
      updateDoc.set('DeclineBy', { __type: 'Pointer', className: '_User', objectId: userId });
    }
    const webhookEvent = addDurableWebhookEvent(updateDoc, updateDoc.get('WebhookUrl'), {
      event: 'declined',
      document_id: docId,
      user_id: userId,
      idempotency_key: updateDoc.get('FivaIdempotencyKey') || undefined,
      reason,
      status: 'declined',
      timestamp: new Date().toISOString(),
    });
    await updateDoc.save(null, { useMasterKey: true });
    try {
      await flushDocumentWebhookEvents(docId, {
        deliveryKey: webhookEvent?.DeliveryKey,
      });
    } catch (error) {
      console.error('Declined webhook remains queued for durable retry:', error);
    }
    sendDeclineMail(_doc, publicUrl, userId, reason);
    return 'document declined';
  } catch (err) {
    console.log('err while decling doc', err);
    throw err;
  }
}
