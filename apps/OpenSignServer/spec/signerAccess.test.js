/* eslint-disable no-await-in-loop */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import axios from 'axios';

process.env.MASTER_KEY = 'test-master-key';

const { createAuthLoginAsMail } = await import('../cloud/parsefunction/AuthLoginAsMail.js');
const { createNotifyNextSigner } = await import('../cloud/parsefunction/notifyNextSigner.js');
const { default: addAdmin } = await import('../cloud/parsefunction/AddAdmin.js');
const { default: usersignup } = await import('../cloud/parsefunction/usersignup.js');
const { default: sendOtpMail } = await import('../cloud/parsefunction/SendMailOTPv1.js');
const { default: sendmailv3 } = await import('../cloud/parsefunction/sendMailv3.js');
const { buildLoginUrl } = await import('../cloud/parsefunction/remindDocument.helpers.js');
const otp = await import('../cloud/parsefunction/otp.js');
const { default: addUser } = await import('../cloud/parsefunction/addUser.js');
const { default: contactAfterSave } = await import('../cloud/parsefunction/ContactBookAftersave.js');
const { default: createBatchContact } = await import(
  '../cloud/parsefunction/createBatchContact.js'
);
const { default: createBatchDocs } = await import('../cloud/parsefunction/createBatchDocs.js');
const { default: declineDocument } = await import('../cloud/parsefunction/declinedocument.js');
const { default: editContact } = await import('../cloud/parsefunction/editContact.js');
const { default: linkContactToDoc } = await import('../cloud/parsefunction/linkContactToDoc.js');
const { default: triggerEvent } = await import('../cloud/parsefunction/triggerEvent.js');
const { default: signPdf } = await import('../cloud/parsefunction/pdf/PDF.js');
const { default: savecontact } = await import('../cloud/parsefunction/savecontact.js');
const { default: extUserBeforeSave } = await import('../cloud/parsefunction/ExtUserBeforesave.js');
const { default: userBeforeSave } = await import('../cloud/parsefunction/UserBeforesave.js');

const EMAIL = 'signer@example.test';
const START = new Date('2026-12-31T10:00:00Z');
const later = minutes => new Date(START.getTime() + minutes * 60 * 1000);

class ParseError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}
Object.assign(ParseError, {
  INTERNAL_SERVER_ERROR: 1,
  OBJECT_NOT_FOUND: 101,
  INVALID_QUERY: 102,
  OPERATION_FORBIDDEN: 119,
  REQUEST_LIMIT_EXCEEDED: 155,
  INVALID_SESSION_TOKEN: 209,
  DUPLICATE_VALUE: 137,
});

const sameValue = (left, right) => (right?.objectId ? left?.objectId === right.objectId : left === right);

// In-memory Parse with just what these functions use.
function installParse(t, rows = {}) {
  const previous = globalThis.Parse;
  const stored = className => (rows[className] ||= []);

  class ParseObject {
    constructor(className, values = {}) {
      this.className = className;
      this.id = values.id;
      this.values = { ...values };
    }
    static extend(className) {
      return class extends ParseObject { constructor() { super(className === 'User' ? '_User' : className); } };
    }
    get(key) { return this.values[key]; }
    toJSON() { return { ...this.values, objectId: this.id }; }
    set(key, value) { this.values[key] = value; }
    unset(key) { delete this.values[key]; }
    increment(key) { this.pendingIncrement = key; }
    setACL(acl) { this.acl = acl; }
    async save(_, options) {
      assert.ok(options?.useMasterKey || options?.sessionToken);
      const list = stored(this.className);
      let row = list.find(item => item.id === this.id);
      if (!row) {
        this.id = `${this.className}-${list.length + 1}`;
        row = { id: this.id };
        list.push(row);
      }
      if (this.pendingIncrement) {
        const key = this.pendingIncrement;
        this.pendingIncrement = undefined;
        row[key] = (row[key] || 0) + 1;
        this.values[key] = row[key];
      } else {
        for (const key of Object.keys(row)) if (!(key in this.values)) delete row[key];
        Object.assign(row, this.values, { id: this.id });
      }
      return this;
    }
    async destroy() {
      const list = stored(this.className);
      const index = list.findIndex(item => item.id === this.id);
      if (index === -1) throw new ParseError(ParseError.OBJECT_NOT_FOUND, 'Object not found.');
      list.splice(index, 1);
    }
  }

  class Query {
    constructor(className) {
      this.className = typeof className === 'string' ? className : '_User';
      this.filters = [];
    }
    static or(...queries) {
      const query = new Query(queries[0].className);
      query.filters.push(row => queries.some(item => item.filters.every(filter => filter(row))));
      return query;
    }
    equalTo(key, value) { this.filters.push(row => sameValue(row[key], value)); return this; }
    notEqualTo(key, value) { this.filters.push(row => !sameValue(row[key], value)); return this; }
    containedIn(key, values) { this.filters.push(row => values.includes(row[key])); return this; }
    ascending() { return this; }
    include() { return this; }
    select() { return this; }
    get(id, options) { return this.equalTo('id', id).first(options); }
    async first(options) {
      assert.ok(options?.useMasterKey || options?.sessionToken);
      const row = stored(this.className).find(item => this.filters.every(filter => filter(item)));
      return row && new ParseObject(this.className, row);
    }
  }

  globalThis.Parse = {
    ACL: class { setReadAccess() {} setWriteAccess() {} setPublicReadAccess() {} setPublicWriteAccess() {} },
    Error: ParseError,
    Object: ParseObject,
    Query,
    User: class extends ParseObject {
      constructor() { super('_User'); }
      signUp(_, options) { return this.save(null, options); }
      getSessionToken() { return 'session'; }
    },
  };
  t.after(() => { globalThis.Parse = previous; });
  return rows;
}

const wrongCode = code => (code === '000000' ? '000001' : '000000');
const hasCode = code => error => error.code === code;

test('a verification code has six digits, is not stored in clear and works once', async t => {
  const rows = installParse(t);
  const code = await otp.issueOtp(EMAIL, { now: () => START });

  assert.match(code, /^\d{6}$/);
  assert.ok(!JSON.stringify(rows.defaultdata_Otp).includes(code));
  assert.equal(await otp.consumeOtp(EMAIL, code, { now: () => later(9) }), true);
  assert.equal(await otp.consumeOtp(EMAIL, code, { now: () => later(9) }), false);
});

test('a verification code expires', async t => {
  installParse(t);
  const code = await otp.issueOtp(EMAIL, { now: () => START });
  assert.equal(await otp.consumeOtp(EMAIL, code, { now: () => later(10) }), false);
});

test('a verification code stops working after too many attempts', async t => {
  installParse(t);
  const code = await otp.issueOtp(EMAIL, { now: () => START });
  for (let attempt = 0; attempt < otp.OTP_MAX_ATTEMPTS; attempt += 1) {
    assert.equal(await otp.consumeOtp(EMAIL, wrongCode(code), { now: () => START }), false);
  }
  assert.equal(await otp.consumeOtp(EMAIL, code, { now: () => START }), false);
});

test('the last allowed attempt still accepts the right code', async t => {
  installParse(t);
  const code = await otp.issueOtp(EMAIL, { now: () => START });
  for (let attempt = 1; attempt < otp.OTP_MAX_ATTEMPTS; attempt += 1) {
    await otp.consumeOtp(EMAIL, wrongCode(code), { now: () => START });
  }
  assert.equal(await otp.consumeOtp(EMAIL, code, { now: () => START }), true);
});

test('a new code replaces the previous one and requests are limited per hour', async t => {
  installParse(t);
  const codes = [];
  for (let send = 0; send < otp.OTP_MAX_SENDS_PER_WINDOW; send += 1) {
    codes.push(await otp.issueOtp(EMAIL, { address: `192.0.2.${send % 3}`, now: () => START }));
  }
  await assert.rejects(
    otp.issueOtp(EMAIL, { now: () => later(59) }),
    hasCode(ParseError.REQUEST_LIMIT_EXCEEDED)
  );
  const latest = codes.at(-1);
  const older = codes.find(code => code !== latest);
  assert.equal(await otp.consumeOtp(EMAIL, older, { now: () => START }), false);
  assert.equal(await otp.consumeOtp(EMAIL, latest, { now: () => START }), true);
  assert.match(await otp.issueOtp(EMAIL, { now: () => later(61) }), /^\d{6}$/);
});

test('malformed codes and codes in the old format are rejected', async t => {
  installParse(t, { defaultdata_Otp: [{ id: 'old', Email: EMAIL, OTP: 1234 }] });
  for (const input of ['1234', 1234, undefined, { $ne: null }, '12345a']) {
    assert.equal(await otp.consumeOtp(EMAIL, input), false);
  }
});

test('the code is emailed only to addresses with an account and is never logged', async t => {
  installParse(t, { _User: [{ id: 'user-1', email: EMAIL }] });
  const mails = [];
  globalThis.Parse.Cloud = { sendEmail: async mail => { mails.push(mail); } };
  const log = t.mock.method(console, 'log', () => {});

  assert.equal(await sendOtpMail({ params: { email: 'unknown@example.test' } }), 'Otp send');
  assert.equal(mails.length, 0);
  assert.equal(await sendOtpMail({ params: { email: EMAIL } }), 'Otp send');
  assert.equal(mails.length, 1);
  assert.equal(mails[0].recipient, EMAIL);
  const [code] = mails[0].text.match(/\b\d{6}\b/);
  assert.ok(mails[0].html.includes(`>${code}<`));
  assert.ok(!JSON.stringify(log.mock.calls.map(call => call.arguments)).includes(code));
  assert.equal(await otp.consumeOtp(EMAIL, code), true);
});

for (const [role, allowed] of [
  ['contracts_Guest', true],
  ['contracts_User', true],
  ['contracts_OrgAdmin', false],
  ['contracts_Admin', false],
]) {
  test(`signing in with a code: ${role} allowed=${allowed}`, async t => {
    installParse(t, {
      _User: [{ id: 'user-1', email: EMAIL }],
      contracts_Users: [{ id: 'ext-1', UserId: { objectId: 'user-1' }, UserRole: role }],
    });
    const session = { objectId: 'user-1', sessionToken: 'session', emailVerified: true };
    const signIn = createAuthLoginAsMail({ verifyOtp: async () => true, login: async () => session });
    const result = await signIn({ params: { email: EMAIL, otp: '123456' } });
    assert.deepEqual(result, allowed ? session : 'user not found!');
  });
}

test('signing in with a wrong code never opens a session', async t => {
  installParse(t, { _User: [{ id: 'user-1', email: EMAIL }] });
  const signIn = createAuthLoginAsMail({
    verifyOtp: async () => false,
    login: async () => assert.fail('must not sign in'),
  });
  assert.equal(await signIn({ params: { email: EMAIL, otp: '000000' } }), 'Invalid Otp');
});

for (const [name, action] of Object.entries({ addAdmin, usersignup })) {
  test(`${name} needs the master key`, async t => {
    installParse(t);
    const request = { params: { userDetails: { email: EMAIL } }, user: { id: 'user-1' } };
    await assert.rejects(action(request), hasCode(ParseError.OPERATION_FORBIDDEN));
  });
}

test('sendmailv3 is not available without a platform account', async t => {
  installParse(t, {
    _Session: [{ id: 's', sessionToken: 'guest', user: { id: 'guest-1' } }],
    contracts_Users: [
      { id: 'off', UserId: { objectId: 'disabled-1' }, UserRole: 'contracts_User', IsDisabled: true },
    ],
  });
  const params = { recipient: EMAIL, subject: 'x', html: 'x' };
  await assert.rejects(sendmailv3({ params, headers: {} }), hasCode(209));
  await assert.rejects(sendmailv3({ params, headers: { sessiontoken: 'other' } }), hasCode(209));
  await assert.rejects(sendmailv3({ params, headers: { sessiontoken: 'guest' } }), hasCode(119));
  await assert.rejects(sendmailv3({ params, user: { id: 'disabled-1' } }), hasCode(119));
});

test('sendmailv3 lets only the server choose attachments', async t => {
  installParse(t, {
    contracts_Users: [
      { id: 'ext', UserId: { objectId: 'owner-1' }, UserRole: 'contracts_User' },
    ],
  });
  for (const extra of [{ url: 'https://example.test/a.pdf' }, { certificatePath: './a.pdf' }]) {
    const request = { params: { recipient: EMAIL, ...extra }, user: { id: 'owner-1' } };
    await assert.rejects(sendmailv3(request), hasCode(119));
  }
});

const signedBy = id => ({ Activity: 'Signed', UserPtr: { objectId: id } });
const orderedDocument = overrides => ({
  id: 'doc-1',
  objectId: 'doc-1',
  SendinOrder: true,
  ExpiryDate: { iso: '2027-01-15T00:00:00Z' },
  AuditTrail: [signedBy('contact-1')],
  Placeholders: [
    { Role: 'prefill' },
    { Role: 'one', signerObjId: 'contact-1' },
    { Role: 'two', signerObjId: 'contact-2' },
  ],
  ...overrides,
});

function nextSigner(t, document) {
  installParse(t, { contracts_Document: [document] });
  const calls = [];
  const notify = createNotifyNextSigner({
    now: () => START,
    remind: async request => {
      calls.push(request);
      return { status: 'success', objectId: 'doc-1', sent: 1 };
    },
  });
  return { calls, notify: params => notify({ params, headers: {} }) };
}

test('a signer who has finished gets the next one notified', async t => {
  const { calls, notify } = nextSigner(t, orderedDocument());
  const params = { docId: 'doc-1', contactId: 'contact-1', recipient: 'x@example.test', html: 'x' };
  assert.deepEqual(await notify(params), { status: 'success' });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].master, true);
  assert.deepEqual(Object.keys(calls[0].params), ['documentId', 'publicUrl', 'idempotencyKey']);
});

test('nobody is notified for a signer who has not signed or an unknown document', async t => {
  const { calls, notify } = nextSigner(t, orderedDocument());
  await assert.rejects(notify({ docId: 'doc-1', contactId: 'contact-2' }), hasCode(119));
  await assert.rejects(notify({ docId: 'doc-9', contactId: 'contact-1' }), hasCode(101));
  await assert.rejects(notify({ docId: 'doc-1' }), hasCode(102));
  assert.equal(calls.length, 0);
});

for (const [name, overrides] of Object.entries({
  'is not signed in order': { SendinOrder: false },
  'is completed': { IsCompleted: true },
  'was declined': { IsDeclined: true },
  'has expired': { ExpiryDate: { iso: '2026-12-30T00:00:00Z' } },
  'has nobody left': { AuditTrail: [signedBy('contact-1'), signedBy('contact-2')] },
})) {
  test(`nobody is notified when the document ${name}`, async t => {
    const { calls, notify } = nextSigner(t, orderedDocument(overrides));
    assert.deepEqual(await notify({ docId: 'doc-1', contactId: 'contact-1' }), { status: 'skipped' });
    assert.equal(calls.length, 0);
  });
}

test('buildLoginUrl keeps the format read by the sign-in page', () => {
  const url = buildLoginUrl('https://sign.example.test/api/app', 'doc-1', {
    email: EMAIL,
    signerObjId: 'contact-2',
  });
  const encoded = url.replace('https://sign.example.test/login/', '');
  assert.equal(Buffer.from(encoded, 'base64').toString(), `doc-1/${EMAIL}/contact-2`);
});

const pointer = (className, objectId) => ({ __type: 'Pointer', className, objectId });

for (const [name, createSigner] of [
  ['savecontact', user => savecontact({ params: { name: 'Signer', email: EMAIL }, user })],
  [
    'editcontact',
    user => editContact({ params: { contactId: 'c-0', name: 'Signer', email: EMAIL, tenantId: 't-1' }, user }),
  ],
  ['linkcontacttodoc', () => linkContactToDoc({ params: { docId: 'doc-1', name: 'Signer', email: EMAIL } })],
  [
    'imported contact',
    () => {
      const contact = new globalThis.Parse.Object('contracts_Contactbook', { Name: 'Signer', Email: EMAIL });
      contact.getACL = () => undefined;
      return contactAfterSave({ object: contact });
    },
  ],
]) {
  test(`signer created from ${name} gets a password nobody knows`, async t => {
    const rows = installParse(t, {
      contracts_Contactbook: [{ id: 'c-0' }],
      contracts_Document: [{ id: 'doc-1', Placeholders: [{ email: EMAIL }], CreatedBy: pointer('_User', 'owner') }],
    });
    globalThis.Parse.Object.prototype.getACL = () => new globalThis.Parse.ACL();
    globalThis.Parse.Object.prototype.toJSON = function toJSON() { return { ...this.values, objectId: this.id }; };
    globalThis.Parse.Query.prototype.get = function get(id, options) { return this.equalTo('id', id).first(options); };
    const log = t.mock.method(console, 'log', () => {});

    const result = await createSigner({ id: 'owner', getSessionToken: () => 'session' });

    const [account] = rows._User;
    assert.equal(account.email, EMAIL);
    assert.equal(account.username, EMAIL);
    assert.ok(account.password.length >= 40);
    assert.ok(!JSON.stringify(result ?? null).includes(account.password));
    assert.ok(!JSON.stringify(log.mock.calls.map(call => call.arguments)).includes(account.password));
  });
}

test('accounts can only be created by the server', t => {
  installParse(t);
  assert.throws(() => userBeforeSave({ master: false }), hasCode(ParseError.OPERATION_FORBIDDEN));
  assert.doesNotThrow(() => userBeforeSave({ master: true }));
  const object = { dirty: field => field === 'name' };
  assert.doesNotThrow(() => userBeforeSave({ master: false, original: {}, object }));
});

const TEAM = {
  contracts_Users: [
    ['admin', 'contracts_Admin', 't-1'],
    ['org-admin', 'contracts_OrgAdmin', 't-1'],
    ['member', 'contracts_User', 't-1'],
    ['other-admin', 'contracts_Admin', 't-2'],
    ['disabled-admin', 'contracts_Admin', 't-1', true],
  ].map(([id, UserRole, tenant, IsDisabled = false]) => ({
    id: `ext-${id}`,
    Email: `${id}@example.test`,
    UserId: pointer('_User', id),
    TenantId: { ...pointer('partners_Tenant', tenant), id: tenant },
    UserRole,
    IsDisabled,
  })),
};

for (const [title, { user, target = 'member', changes, master = false, created = false }, allowed] of [
  ['anonymous creation', { changes: ['UserRole'], created: true }, false],
  ['creation with a session', { user: 'member', changes: ['Name'], created: true }, false],
  ['creation by an administrator session', { user: 'admin', changes: ['Name'], created: true }, false],
  ['creation by the server', { changes: ['UserRole'], created: true, master: true }, true],
  ['tour flags without a session', { changes: ['TourStatus'] }, true],
  ['role without a session', { changes: ['UserRole'] }, false],
  ['tour flags and role without a session', { changes: ['TourStatus', 'UserRole'] }, false],
  ['own profile', { user: 'member', changes: ['Name', 'Phone', 'JobTitle', 'Company', 'Language'] }, true],
  ['own role', { user: 'member', changes: ['UserRole'] }, false],
  ['own permissions', { user: 'member', changes: ['ACL'] }, false],
  ['own link to an account', { user: 'member', changes: ['UserId'] }, false],
  ['own tenant', { user: 'member', changes: ['TenantId'] }, false],
  ['profile of someone else', { user: 'member', target: 'admin', changes: ['Name'] }, false],
  ['disabling a member as administrator', { user: 'admin', changes: ['IsDisabled'] }, true],
  ['disabling a member as organisation administrator', { user: 'org-admin', changes: ['IsDisabled'] }, true],
  ['disabling the administrator as organisation administrator', { user: 'org-admin', target: 'admin', changes: ['IsDisabled'] }, false],
  ['disabling a member as another member', { user: 'member', target: 'org-admin', changes: ['IsDisabled'] }, false],
  ['disabling a member from another tenant', { user: 'other-admin', changes: ['IsDisabled'] }, false],
  ['disabling a member as a disabled administrator', { user: 'disabled-admin', changes: ['IsDisabled'] }, false],
  ['changing a role as administrator', { user: 'admin', changes: ['UserRole'] }, false],
]) {
  test(`platform account: ${title} allowed=${allowed}`, async t => {
    installParse(t, structuredClone(TEAM));
    const row = TEAM.contracts_Users.find(item => item.id === `ext-${target}`);
    const values = { ...row, UserId: { id: target } };
    const outcome = extUserBeforeSave({
      master,
      user: user && { id: user },
      object: { dirtyKeys: () => changes },
      original: created ? undefined : { get: key => values[key] },
    });
    if (allowed) await outcome;
    else await assert.rejects(outcome, hasCode(ParseError.OPERATION_FORBIDDEN));
  });
}

const newMember = values => ({
  name: 'New',
  email: 'new@example.test',
  password: 'Chosen-1',
  organization: { objectId: 'org-1', company: 'Company' },
  team: 'team-1',
  tenantId: 't-1',
  role: 'User',
  ...values,
});

for (const [title, user, values, allowed] of [
  ['an administrator', 'admin', {}, true],
  ['an organisation administrator', 'org-admin', { role: 'OrgAdmin' }, true],
  ['a member', 'member', {}, false],
  ['a signer', 'guest', {}, false],
  ['a disabled administrator', 'disabled-admin', {}, false],
  ['an administrator of another tenant', 'other-admin', {}, false],
  ['an administrator, as main administrator', 'admin', { role: 'Admin' }, false],
]) {
  test(`team members can be added by ${title}: allowed=${allowed}`, async t => {
    const rows = installParse(t, structuredClone(TEAM));
    const outcome = addUser({ user: { id: user }, params: newMember(values) });
    if (allowed) await outcome;
    else await assert.rejects(outcome, hasCode(ParseError.OPERATION_FORBIDDEN));
    assert.equal(rows.contracts_Users.length, TEAM.contracts_Users.length + (allowed ? 1 : 0));
    assert.equal(rows._User?.length || 0, allowed ? 1 : 0);
  });
}

test('the password script also runs from a folder of symbolic links', () => {
  const folder = mkdtempSync(path.join(tmpdir(), 'opensign-scripts-'));
  try {
    symlinkSync(fileURLToPath(new URL('../scripts', import.meta.url)), path.join(folder, 'scripts'));
    const { status, stderr } = spawnSync(process.execPath, ['scripts/rotateGuestPasswords.js'], {
      cwd: folder,
      env: { PATH: process.env.PATH },
      encoding: 'utf8',
    });
    assert.equal(status, 1);
    assert.match(stderr, /DATABASE_URI or MONGODB_URI is required/);
  } finally {
    rmSync(folder, { recursive: true });
  }
});

test('one caller cannot use up the codes of a signer', async t => {
  installParse(t);
  const other = { address: '192.0.2.1', now: () => START };
  for (let send = 0; send < otp.OTP_MAX_SENDS_PER_ADDRESS; send += 1) {
    await otp.issueOtp(EMAIL, other);
  }
  await assert.rejects(otp.issueOtp(EMAIL, other), { code: ParseError.REQUEST_LIMIT_EXCEEDED });

  const code = await otp.issueOtp(EMAIL, { address: '192.0.2.2', now: () => START });
  assert.equal(await otp.consumeOtp(EMAIL, code, { now: () => START }), true);
});

test('the caller is the address added by the load balancer', () => {
  const headers = { 'x-forwarded-for': '203.0.113.9, 192.0.2.7' };
  assert.equal(otp.callerAddress({ headers, ip: '10.0.0.1' }), '192.0.2.7');
  assert.equal(otp.callerAddress({ headers: {}, ip: '10.0.0.1' }), '10.0.0.1');
});

test('quick send needs an active platform account', async t => {
  const account = {
    id: 'account',
    UserId: { __type: 'Pointer', className: '_User', objectId: 'user' },
    UserRole: 'contracts_User',
    IsDisabled: true,
  };
  installParse(t, { contracts_Users: [account] });
  const user = { id: 'user', getSessionToken: () => 'session' };
  const request = { user, headers: {}, params: { Documents: '[]' } };

  await assert.rejects(createBatchDocs(request), { code: ParseError.OPERATION_FORBIDDEN });
  account.IsDisabled = false;
  assert.equal(await createBatchDocs(request), undefined);
});

test('requests for a code are counted for each caller', async t => {
  installParse(t, { _User: [{ id: 'user-1', email: EMAIL }] });
  globalThis.Parse.Cloud = { sendEmail: async () => {} };
  t.mock.method(console, 'log', () => {});
  const from = address => ({ params: { email: EMAIL }, headers: { 'x-forwarded-for': address } });

  for (let send = 0; send < otp.OTP_MAX_SENDS_PER_ADDRESS; send += 1) {
    await sendOtpMail(from('192.0.2.1'));
  }
  await assert.rejects(sendOtpMail(from('192.0.2.1')), { code: ParseError.REQUEST_LIMIT_EXCEEDED });
  assert.equal(await sendOtpMail(from('192.0.2.2')), 'Otp send');
});

// Answers the HTTP calls that the server makes to itself.
function mockRequests(t, answer) {
  const calls = [];
  const sessions = [];
  calls.sessions = sessions;
  calls.bodies = [];
  const previous = axios.defaults.adapter;
  axios.defaults.adapter = async config => {
    calls.push(config.url);
    sessions.push(config.headers['X-Parse-Session-Token']);
    calls.bodies.push(typeof config.data === 'string' ? JSON.parse(config.data) : undefined);
    return { data: answer(config), status: 200, statusText: 'OK', headers: {}, config };
  };
  t.after(() => { axios.defaults.adapter = previous; });
  return calls;
}

test('quick send reports a document that could not be created and sends nothing', async t => {
  installParse(t, {
    contracts_Users: [
      { id: 'account', UserId: pointer('_User', 'user'), UserRole: 'contracts_User' },
    ],
  });
  t.mock.method(console, 'log', () => {});
  let batch = [{ error: { code: 119, error: 'rejected' } }];
  const calls = mockRequests(t, ({ url }) => (url === 'batch' ? batch : {}));
  const document = {
    Name: 'Contract',
    CreatedBy: pointer('_User', 'user'),
    ExtUserPtr: { className: 'contracts_Users', objectId: 'account', Name: 'Sender' },
    Placeholders: [{ email: EMAIL, signerPtr: {} }],
  };
  const request = {
    user: { id: 'user', getSessionToken: () => 'session-of-user' },
    headers: { public_url: 'https://sign.example.test', sessiontoken: 'another-session' },
    params: { Documents: JSON.stringify([document]) },
  };

  await assert.rejects(createBatchDocs(request), { code: 119, message: 'rejected' });
  assert.equal(calls.length, 1);
  assert.equal(calls[0], 'batch');
  assert.equal(calls.sessions[0], 'session-of-user');

  batch = [{ success: { objectId: 'doc', createdAt: START.toISOString() } }];
  assert.equal(await createBatchDocs(request), 'success');
  await new Promise(resolve => { setImmediate(resolve); });
  assert.equal(calls.filter(url => url.endsWith('/sendmailv3')).length, 1);
});

test('a document with a code is signed only by the person of the session', async t => {
  const signer = id => ({ objectId: `contact-${id}`, Name: id, UserId: pointer('_User', id) });
  const document = {
    id: 'doc',
    objectId: 'doc',
    IsEnableOTP: true,
    Signers: [signer('first'), signer('second')],
    ExtUserPtr: { objectId: 'account', Name: 'Owner', UserId: pointer('_User', 'owner') },
  };
  installParse(t, { contracts_Document: [document] });
  t.mock.method(console, 'log', () => {});
  mockRequests(t, () => ({}));
  const sign = (user, userId) =>
    signPdf({ user: user && { id: user }, headers: {}, params: { docId: 'doc', userId } });
  const denied = { code: ParseError.OPERATION_FORBIDDEN };
  // The next check after the identity: no file has been sent.
  const accepted = { message: 'Pdf file not present!' };

  await assert.rejects(sign('first', 'contact-second'), denied);
  await assert.rejects(sign('first', undefined), denied);
  await assert.rejects(sign('first', 'contact-unknown'), denied);
  await assert.rejects(sign(undefined, 'contact-first'), { code: ParseError.INVALID_SESSION_TOKEN });
  await assert.rejects(sign('first', 'contact-first'), accepted);
  await assert.rejects(sign('second', 'contact-second'), accepted);
  await assert.rejects(sign('owner', undefined), accepted);

  document.IsEnableOTP = false;
  await assert.rejects(sign(undefined, 'contact-first'), accepted);
  await assert.rejects(sign('first', 'contact-second'), accepted);
});

// The webhooks stay queued.
function withoutDatabase(t) {
  const client = Symbol.for('fiva.opensign.durableMongoClient');
  globalThis[client] = Promise.resolve({ db() { throw new Error('offline'); } });
  t.after(() => { delete globalThis[client]; });
}

test('a document with a code is declined only by its author or its signers', async t => {
  const document = {
    id: 'doc',
    objectId: 'doc',
    IsEnableOTP: true,
    CreatedBy: pointer('_User', 'author'),
    Signers: [{ objectId: 'contact', UserId: pointer('_User', 'signer') }],
  };
  const rows = installParse(t, { contracts_Document: [document] });
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'error', () => {});
  mockRequests(t, () => ({}));
  withoutDatabase(t);
  const decline = id =>
    declineDocument({ user: { id }, headers: {}, params: { docId: 'doc', userId: 'signer' } });

  await assert.rejects(decline('other'), { code: ParseError.OPERATION_FORBIDDEN });
  assert.equal(rows.contracts_Document[0].IsDeclined, undefined);
  for (const id of ['signer', 'author']) {
    assert.equal(await decline(id), 'document declined');
    assert.equal(rows.contracts_Document[0].DeclineBy.objectId, id);
  }
});

test('a contact is edited without a company', async t => {
  const rows = installParse(t, { contracts_Contactbook: [{ id: 'c-0' }] });
  t.mock.method(console, 'log', () => {});
  const user = { id: 'owner', getSessionToken: () => 'session' };

  await editContact({ params: { contactId: 'c-0', name: 'Signer', email: EMAIL }, user });
  const contact = rows.contracts_Contactbook.find(row => row.Email === EMAIL);
  assert.ok(contact);
  assert.ok(!('TenantId' in contact));
});

test('the server keeps the address added by the load balancer', async t => {
  Object.assign(process.env, {
    TESTING: 'true',
    USE_LOCAL: 'true',
    SERVER_URL: 'https://sign.example.test/api/app',
  });
  const { app } = await import('../index.js');
  app.get('/caller-address', (req, res) => res.json({ address: req.headers['x-real-ip'] }));
  const server = app.listen(0, '127.0.0.1');
  t.after(() => { server.close(); });
  await once(server, 'listening');
  const address = async forwarded => {
    const headers = { 'x-real-ip': '198.51.100.1' };
    if (forwarded) headers['x-forwarded-for'] = forwarded;
    const url = `http://127.0.0.1:${server.address().port}/caller-address`;
    const { data } = await axios.get(url, { headers });
    return data.address;
  };

  assert.equal(await address('203.0.113.9, 192.0.2.7'), '192.0.2.7');
  assert.equal(await address('192.0.2.7'), '192.0.2.7');
  assert.equal(await address(), '127.0.0.1');
});

test('a declined document names its signer, who is signed in or nobody', async t => {
  const signers = ['first', 'second'].map(id => ({
    objectId: `contact-${id}`,
    UserId: pointer('_User', id),
  }));
  const rows = installParse(t, { contracts_Document: [] });
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'error', () => {});
  const calls = mockRequests(t, () => ({}));
  withoutDatabase(t);
  const decline = async (user, userId, values = {}) => {
    const CreatedBy = pointer('_User', 'author');
    rows.contracts_Document[0] = { id: 'doc', CreatedBy, Signers: signers, ...values };
    const params = { docId: 'doc', userId };
    await declineDocument({ user: user && { id: user }, headers: {}, params });
    const { IsDeclined, DeclineBy } = rows.contracts_Document[0];
    assert.equal(IsDeclined, true);
    // A pointer without its id cannot be saved.
    assert.ok(!DeclineBy || DeclineBy.objectId);
    return DeclineBy?.objectId;
  };

  assert.equal(await decline(undefined, 'first'), 'first');
  assert.equal(await decline('second', 'first'), 'second');
  assert.equal(await decline('author', 'first'), 'author');
  assert.equal(await decline('other', 'first'), 'first');
  assert.equal(await decline(undefined, 'other'), undefined);
  assert.equal(await decline(undefined, undefined), undefined);
  assert.equal(await decline(undefined, undefined, { Signers: undefined }), undefined);
  // The email does not name a signer when nobody is known.
  calls.bodies.length = 0;
  await decline(undefined, undefined, {
    ExtUserPtr: { objectId: 'account', Name: 'Owner', Email: EMAIL },
    Placeholders: [{ signerPtr: { Name: 'Pending signer' } }],
  });
  assert.equal(calls.bodies.length, 1);
  assert.ok(!calls.bodies[0].html.includes('Pending signer'));
  await assert.rejects(decline('first', 'first', { IsCompleted: true }), {
    code: ParseError.OPERATION_FORBIDDEN,
  });
  assert.equal(rows.contracts_Document[0].IsDeclined, undefined);
});

test('only a signer marks a document as viewed', async t => {
  const rows = installParse(t, { contracts_Document: [] });
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'error', () => {});
  withoutDatabase(t);
  const signer = id =>
    new globalThis.Parse.Object('contracts_Contactbook', { id: `contact-${id}`, UserId: { id } });
  const view = async (contactId, { user, code = false } = {}) => {
    const Signers = [signer('first'), signer('second')];
    rows.contracts_Document[0] = { id: 'doc', IsEnableOTP: code, Signers };
    const params = { event: 'viewed', contactId, body: { objectId: 'doc' } };
    await triggerEvent({ user: user && { id: user }, headers: {}, params });
    return rows.contracts_Document[0].AuditTrail?.map(entry => entry.UserPtr.objectId);
  };

  assert.deepEqual(await view('contact-first'), ['contact-first']);
  assert.equal(await view('contact-other'), undefined);
  assert.deepEqual(await view('contact-first', { user: 'first', code: true }), ['contact-first']);
  assert.equal(await view('contact-first', { user: 'second', code: true }), undefined);
  assert.equal(await view('contact-first', { code: true }), undefined);
});

test('contacts are imported by an active account, also without a company', async t => {
  const account = { id: 'account', UserId: pointer('_User', 'user'), UserRole: 'contracts_Guest' };
  installParse(t, { contracts_Users: [account] });
  t.mock.method(console, 'log', () => {});
  const calls = mockRequests(t, () => [{ success: {} }, { success: {} }]);
  const contacts = JSON.stringify([
    { Name: 'One', Email: EMAIL },
    { Name: 'Two', Email: EMAIL, TenantId: 'company' },
  ]);
  const request = { user: { id: 'user' }, params: { contacts } };

  await assert.rejects(createBatchContact(request), { code: ParseError.OPERATION_FORBIDDEN });
  assert.equal(calls.length, 0);
  account.UserRole = 'contracts_User';
  assert.deepEqual(await createBatchContact(request), { success: 2, failed: 0 });
  const [first, second] = calls.bodies[0].requests.map(item => item.body);
  assert.ok(!('TenantId' in first));
  assert.equal(second.TenantId.objectId, 'company');
});

test('a document sent with a shared template belongs to who sends it', async t => {
  installParse(t, {
    contracts_Users: [
      { id: 'account', Name: 'Sender', UserId: pointer('_User', 'user'), UserRole: 'contracts_User' },
    ],
  });
  t.mock.method(console, 'log', () => {});
  const calls = mockRequests(t, ({ url }) =>
    url === 'batch' ? [{ success: { objectId: 'doc', createdAt: START.toISOString() } }] : {}
  );
  const template = {
    objectId: 'template',
    Name: 'Contract',
    CreatedBy: pointer('_User', 'colleague'),
    ExtUserPtr: { className: 'contracts_Users', objectId: 'other-account', Name: 'Colleague' },
    Placeholders: [{ email: EMAIL, signerPtr: {} }],
  };
  await createBatchDocs({
    user: { id: 'user', getSessionToken: () => 'session' },
    headers: { public_url: 'https://sign.example.test' },
    params: { Documents: JSON.stringify([template]) },
  });

  const { body } = calls.bodies[0].requests[0];
  assert.equal(body.CreatedBy.objectId, 'user');
  assert.equal(body.ExtUserPtr.objectId, 'account');
  assert.deepEqual(body.ACL, { user: { read: true, write: true } });
});

test('the final copy is not sent until every signer has signed', async t => {
  const signers = ['first', 'second'].map(id => ({
    objectId: id,
    Name: id,
    UserId: pointer('_User', id),
  }));
  const document = {
    id: 'doc',
    objectId: 'doc',
    Name: 'Contract',
    Signers: signers,
    Placeholders: signers.map(signer => ({ signerObjId: signer.objectId })),
    ExtUserPtr: { objectId: 'account', Name: 'Owner' },
  };
  installParse(t, { contracts_Document: [document] });
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'error', () => {});
  withoutDatabase(t);
  const previous = process.env.PFX_BASE64;
  process.env.PFX_BASE64 = 'cGZ4';
  t.after(() => {
    if (previous === undefined) delete process.env.PFX_BASE64;
    else process.env.PFX_BASE64 = previous;
  });
  const calls = mockRequests(t, () => ({ url: 'https://files.example.test/signed.pdf' }));

  const pdfFile = Buffer.from('pdf').toString('base64');
  const params = { docId: 'doc', userId: 'first', pdfFile };
  const result = await signPdf({ headers: {}, params });
  assert.equal(result.status, 'success');
  // Just the upload of the signed file and the update of the document.
  assert.equal(calls.length, 2);
  assert.equal(calls.bodies[1].IsCompleted, false);
});
