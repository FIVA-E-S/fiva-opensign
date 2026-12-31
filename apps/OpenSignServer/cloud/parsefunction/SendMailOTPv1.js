import { appName, smtpenable, updateMailCount } from '../../Utils.js';
import { callerAddress, issueOtp, OTP_TTL_MINUTES } from './otp.js';

async function getDocument(docId) {
  try {
    const query = new Parse.Query('contracts_Document');
    query.equalTo('objectId', docId);
    query.include('ExtUserPtr');
    query.include('CreatedBy');
    query.include('Signers');
    query.include('AuditTrail.UserPtr');
    query.include('ExtUserPtr.TenantId');
    query.include('Placeholders');
    query.notEqualTo('IsArchive', true);
    const res = await query.first({ useMasterKey: true });
    const _res = res?.toJSON();
    return _res?.ExtUserPtr?.objectId;
  } catch (err) {
    console.log('err ', err);
  }
}

async function hasAccount(email) {
  const query = new Parse.Query(Parse.User);
  query.equalTo('email', email);
  return Boolean(await query.first({ useMasterKey: true }));
}

async function sendMailOTPv1(request) {
  const { email, docId, TenantId } = request.params;
  if (typeof email !== 'string' || !email) return 'Please Enter valid email';

  try {
    if (!(await hasAccount(email))) return 'Otp send';

    const code = await issueOtp(email, { tenantId: TenantId, address: callerAddress(request) });
    const mailsender = smtpenable ? process.env.SMTP_USER_EMAIL : process.env.MAILGUN_SENDER;
    await Parse.Cloud.sendEmail({
      sender: appName + ' <' + mailsender + '>',
      recipient: email,
      subject: `Your ${appName} OTP`,
      text: `Your OTP for ${appName} verification is: ${code}. This code expires in ${OTP_TTL_MINUTES} minutes.`,
      html:
        `<html><head><meta http-equiv='Content-Type' content='text/html;charset=UTF-8' /></head><body><div style='background-color:#f5f5f5;padding:20px'><div style='background-color:white;'><div style='background-color:red;padding:2px;font-family:system-ui;background-color:#47a3ad;'><p style='font-size:20px;font-weight:400;color:white;padding-left:20px;'>OTP Verification</p></div><div style='padding:20px;'><p style='font-family:system-ui;font-size:14px;'>Your OTP for ${appName} verification is:</p><p style='text-decoration:none;font-weight:bolder;color:blue;font-size:45px;margin:20px;'>` +
        code +
        `</p><p style='font-family:system-ui;font-size:14px;'>This code expires in ${OTP_TTL_MINUTES} minutes.</p></div></div></div></body></html>`,
    });
    if (docId) {
      const extUserId = await getDocument(docId);
      if (extUserId) updateMailCount(extUserId);
    }
    return 'Otp send';
  } catch (err) {
    console.log('err in sendMailOTPv1', err?.message);
    throw err instanceof Parse.Error
      ? err
      : new Parse.Error(Parse.Error.INTERNAL_SERVER_ERROR, 'The code could not be sent.');
  }
}
export default sendMailOTPv1;
