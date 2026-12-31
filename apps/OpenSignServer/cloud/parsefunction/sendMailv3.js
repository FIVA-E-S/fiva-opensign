import fs from 'node:fs';
import https from 'https';
import formData from 'form-data';
import Mailgun from 'mailgun.js';
import { smtpenable, smtpsecure, updateMailCount } from '../../Utils.js';
import { createTransport } from 'nodemailer';
import axios from 'axios';
import { signatureMailHeaders } from './signatureMailHeaders.js';
import { plainTextBody } from './mailText.js';
import { requirePlatformUser } from './requestAccess.js';

function buildFromHeader(displayName, email) {
  const name = (displayName || '').trim();
  const addr = (email || '').trim();

  if (!addr) return name;
  if (!name) return addr;

  const safeName = name.replace(/"/g, '\\"');
  return `"${safeName}" <${addr}>`;
}

function getBaseHeaders(disableClickTracking = false) {
  if (disableClickTracking) return signatureMailHeaders();
  const pool = process.env.SENDGRID_IP_POOL;
  return pool ? { 'X-SMTPAPI': JSON.stringify({ ip_pool: pool }) } : undefined;
}

async function sendMailProvider(req, plan, monthchange) {
  const mailgunApiKey = process.env.MAILGUN_API_KEY;
  try {
    let transporterSMTP;
    let mailgunClient;
    let mailgunDomain;
    if (smtpenable) {
      let transporterConfig = {
        host: process.env.SMTP_HOST,
        port: process.env.SMTP_PORT || 465,
        secure: smtpsecure,
      };

      // ✅ Add auth only if BOTH username & password exist
      const smtpUser = process.env.SMTP_USERNAME;
      const smtpPass = process.env.SMTP_PASS;

      if (smtpUser && smtpPass) {
        transporterConfig.auth = {
          user: process.env.SMTP_USERNAME ? process.env.SMTP_USERNAME : process.env.SMTP_USER_EMAIL,
          pass: smtpPass,
        };
      }
      transporterSMTP = createTransport(transporterConfig);
    } else {
      if (mailgunApiKey) {
        const mailgun = new Mailgun(formData);
        mailgunClient = mailgun.client({ username: 'api', key: mailgunApiKey });
        mailgunDomain = process.env.MAILGUN_DOMAIN;
      }
    }
    if (req.params.url) {
      const randomNumber = Math.floor(Math.random() * 5000);
      const testPdf = `test_${randomNumber}.pdf`;
      try {
        let Pdf = fs.createWriteStream(testPdf);
        const writeToLocalDisk = () => {
          return new Promise((resolve, reject) => {
            const isSecure =
              new URL(req.params.url)?.protocol === 'https:' &&
              new URL(req.params.url)?.hostname !== 'localhost';
            if (isSecure) {
              https
                .get(req.params.url, async function (response) {
                  response.pipe(Pdf);
                  response.on('end', () => resolve('success'));
                })
                .on('error', e => {
                  console.error(`error: ${e.message}`);
                  resolve('error');
                });
            } else {
              const httpsAgent = new https.Agent({ rejectUnauthorized: false }); // Disable SSL validation
              axios
                .get(req.params.url, { responseType: 'stream', httpsAgent })
                .then(response => {
                  response.data.pipe(Pdf);
                  Pdf.on('finish', () => resolve('success'));
                  Pdf.on('error', () => resolve('error'));
                })
                .catch(e => {
                  console.log('error', e.message);
                  resolve('error');
                });
            }
          });
        };
        // `writeToLocalDisk` is used to create pdf file from doc url
        const ress = await writeToLocalDisk();
        if (ress) {
          function readTolocal() {
            return new Promise((resolve, reject) => {
              setTimeout(() => {
                let PdfBuffer = fs.readFileSync(Pdf.path);
                resolve(PdfBuffer);
              }, 100);
            });
          }
          //  `PdfBuffer` used to create buffer from pdf file
          let PdfBuffer = await readTolocal();
          const pdfName = req.params.pdfName && `${req.params.pdfName}.pdf`;
          const filename = req.params.filename;
          const file = {
            filename: filename || pdfName || 'exported.pdf',
            content: smtpenable ? PdfBuffer : undefined,
            data: smtpenable ? undefined : PdfBuffer,
          };

          let attachment;
          const certificatePath = req.params.certificatePath || `./exports/certificate.pdf`;
          if (fs.existsSync(certificatePath)) {
            try {
              //  `certificateBuffer` used to create buffer from pdf file
              const certificateBuffer = fs.readFileSync(certificatePath);
              const certificate = {
                filename: 'certificate.pdf',
                content: smtpenable ? certificateBuffer : undefined,
                data: smtpenable ? undefined : certificateBuffer,
              };
              attachment = [file, certificate];
            } catch (err) {
              attachment = [file];
              console.log('Err in read certificate sendmailv3', err);
            }
          } else {
            attachment = [file];
          }

          const replyto = req.params?.replyto || '';

          // Keep existing behavior as fallback
          const requestFromName = req.params.from || '';

          let fromName = requestFromName || process.env.SMTP_FROM_NAME || '';

          // Try to fetch user's configured display name if not explicitly provided in request
          if (!requestFromName) {
            try {
              let user;
              if (req.user) {
                user = req.user;
              } else if (req.params.extUserId) {
                const userQuery = new Parse.Query('contracts_Users');
                const extUser = await userQuery.get(req.params.extUserId, { useMasterKey: true });
                if (extUser) {
                  const userPtr = extUser.get('UserId');
                  if (userPtr) {
                    const _userQuery = new Parse.Query(Parse.User);
                    user = await _userQuery.get(userPtr.id, { useMasterKey: true });
                  }
                }
              }

              if (user) {
                const mailDisplaySender = user.get('mailDisplaySender');
                if (mailDisplaySender) {
                  fromName = mailDisplaySender;
                }
              }
            } catch (err) {
              console.log('Error fetching user mailDisplaySender:', err);
            }
          }


          // For SMTP, allow overriding From email separately (useful for SendGrid)
          const smtpMailFrom = process.env.SMTP_MAIL_FROM || process.env.SMTP_USER_EMAIL;

          const mailsender = smtpenable ? smtpMailFrom : process.env.MAILGUN_SENDER;

          // SendGrid IP Pool header (SMTP only)
          const headers = smtpenable ? getBaseHeaders(req.params.disableClickTracking === true) : undefined;

          const messageParams = {
            from: smtpenable
              ? buildFromHeader(fromName, mailsender)
              : requestFromName + ' <' + mailsender + '>',
            to: req.params.recipient,
            subject: req.params.subject,
            text: plainTextBody(req.params),
            html: req.params.html || '',
            ...(headers ? { headers } : {}),
            attachments: smtpenable ? attachment : undefined,
            attachment: smtpenable ? undefined : attachment,
            bcc: req.params.bcc ? req.params.bcc : undefined,
            replyTo: replyto ? replyto : undefined,
          };
          if (transporterSMTP) {
            const res = await transporterSMTP.sendMail(messageParams);
            console.log('smtp transporter res: ', res?.response);
            if (!res.err) {
              if (req.params?.extUserId) {
                await updateMailCount(req.params.extUserId, plan, monthchange);
              }
              if (fs.existsSync(certificatePath)) {
                try {
                  fs.unlinkSync(certificatePath);
                } catch (err) {
                  console.log('Err in unlink certificate sendmailv3');
                }
              }
              if (fs.existsSync(testPdf)) {
                try {
                  fs.unlinkSync(testPdf);
                } catch (err) {
                  console.log('Err in unlink pdf sendmailv3');
                }
              }
              return { status: 'success' };
            }
          } else {
            if (mailgunApiKey) {
              const res = await mailgunClient.messages.create(mailgunDomain, messageParams);
              console.log('mailgun res: ', res?.status);
              if (res.status === 200) {
                if (req.params?.extUserId) {
                  await updateMailCount(req.params.extUserId, plan, monthchange);
                }
                if (fs.existsSync(certificatePath)) {
                  try {
                    fs.unlinkSync(certificatePath);
                  } catch (err) {
                    console.log('Err in unlink certificate sendmailv3');
                  }
                }
                if (fs.existsSync(testPdf)) {
                  try {
                    fs.unlinkSync(testPdf);
                  } catch (err) {
                    console.log('Err in unlink pdf sendmailv3');
                  }
                }
                return { status: 'success' };
              }
            } else {
              if (fs.existsSync(certificatePath)) {
                try {
                  fs.unlinkSync(certificatePath);
                } catch (err) {
                  console.log('Err in unlink certificate sendmailv3');
                }
              }
              if (fs.existsSync(testPdf)) {
                try {
                  fs.unlinkSync(testPdf);
                } catch (err) {
                  console.log('Err in unlink pdf sendmailv3');
                }
              }
              return { status: 'error' };
            }
          }
        }
      } catch (err) {
        console.log(`Error in sendmailv3: ${err}`);
        if (fs.existsSync(testPdf)) {
          try {
            fs.unlinkSync(testPdf);
          } catch (err) {
            console.log('Err in unlink pdf sendmailv3');
          }
        }
        if (err) {
          return { status: 'error' };
        }
      }
    } else {
      const replyto = req.params?.replyto || '';

      const requestFromName = req.params.from || '';
      let fromName = requestFromName || process.env.SMTP_FROM_NAME || '';

      // Try to fetch user's configured display name if not explicitly provided in request
      if (!requestFromName) {
        try {
          let user;
          if (req.user) {
            user = req.user;
          } else if (req.params.extUserId) {
            const userQuery = new Parse.Query('contracts_Users');
            const extUser = await userQuery.get(req.params.extUserId, { useMasterKey: true });
            if (extUser) {
              const userPtr = extUser.get('UserId');
              if (userPtr) {
                const _userQuery = new Parse.Query(Parse.User);
                user = await _userQuery.get(userPtr.id, { useMasterKey: true });
              }
            }
          }

          if (user) {
            const mailDisplaySender = user.get('mailDisplaySender');
            if (mailDisplaySender) {
              fromName = mailDisplaySender;
            }
          }
        } catch (err) {
          console.log('Error fetching user mailDisplaySender:', err);
        }
      }

      const smtpMailFrom = process.env.SMTP_MAIL_FROM || process.env.SMTP_USER_EMAIL;

      const mailsender = smtpenable ? smtpMailFrom : process.env.MAILGUN_SENDER;

      const headers = smtpenable ? getBaseHeaders(req.params.disableClickTracking === true) : undefined;

      const messageParams = {
        from: smtpenable
          ? buildFromHeader(fromName, mailsender)
          : requestFromName + ' <' + mailsender + '>',
        to: req.params.recipient,
        subject: req.params.subject,
        text: plainTextBody(req.params),
        html: req.params.html || '',
        ...(headers ? { headers } : {}),
        bcc: req.params.bcc ? req.params.bcc : undefined,
        replyTo: replyto ? replyto : undefined,
      };

      if (transporterSMTP) {
        const res = await transporterSMTP.sendMail(messageParams);
        console.log('smtp transporter res: ', res?.response);
        if (!res.err) {
          if (req.params?.extUserId) {
            await updateMailCount(req.params.extUserId, plan, monthchange);
          }
          return { status: 'success' };
        }
      } else {
        if (mailgunApiKey) {
          const res = await mailgunClient.messages.create(mailgunDomain, messageParams);
          console.log('mailgun res: ', res?.status);
          if (res.status === 200) {
            if (req.params?.extUserId) {
              await updateMailCount(req.params.extUserId, plan, monthchange);
            }
            return { status: 'success' };
          }
        } else {
          return { status: 'error' };
        }
      }
    }
  } catch (err) {
    console.log(`Error in sendmailv3: ${err}`);
    if (err) {
      return { status: 'error' };
    }
  }
}

// Delivers a message prepared by the server itself.
export async function deliverMail(req) {
  return sendMailProvider(req);
}

// Attachments are read by the server, so only its own calls may choose them.
const SERVER_ONLY_PARAMS = ['url', 'certificatePath'];

export default async function sendmailv3(req) {
  if (!req.master) {
    await requirePlatformUser(req);
    if (SERVER_ONLY_PARAMS.some(name => req.params[name])) {
      throw new Parse.Error(Parse.Error.OPERATION_FORBIDDEN, 'unauthorized.');
    }
  }
  return deliverMail(req);
}
