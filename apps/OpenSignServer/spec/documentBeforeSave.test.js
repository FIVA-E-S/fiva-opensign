import assert from 'node:assert/strict';
import test from 'node:test';

import Parse from 'parse/node.js';

import ContactBookBeforesave from '../cloud/parsefunction/ContactBookBeforesave.js';
import DocumentBeforesave from '../cloud/parsefunction/DocumentBeforesave.js';
import TemplateBeforesave from '../cloud/parsefunction/TemplateBeforesave.js';
import UserBeforesave from '../cloud/parsefunction/UserBeforesave.js';

// The real Parse objects, with the active account that the query finds.
function useParse(t, account) {
  const previousParse = globalThis.Parse;
  class Query {
    equalTo() { return this; }
    notEqualTo() { return this; }
    async first() { return account; }
  }
  globalThis.Parse = { Error: Parse.Error, Object: Parse.Object, Query };
  t.after(() => { globalThis.Parse = previousParse; });
}

const platformAccount = role => ({ get: key => (key === 'UserRole' ? role : undefined) });
const member = platformAccount('contracts_User');
const author = { id: 'author' };
const user = id => ({ __type: 'Pointer', className: '_User', objectId: id });
const stored = (className = 'contracts_Document') =>
  Parse.Object.fromJSON({ className, objectId: 'doc', CreatedBy: user(author.id) });
const created = (className = 'contracts_Document') =>
  new Parse.Object(className, { CreatedBy: Parse.User.createWithoutData(author.id) });

for (const [name, object, original] of [
  ['create', created, undefined],
  ['update', stored, stored()],
]) {
  for (const [field, value] of [
    ['FivaSenderName', 'Brand'],
    ['FivaIdempotencyKey', 'key'],
    ['FivaWebhookEvents', [{ DeliveryKey: 'one' }]],
    ['FivaInitialDeliveryCompletedAt', new Date()],
    ['WebhookUrl', 'https://hooks.example.test'],
    ['IsCompleted', false],
    ['AuditTrail', []],
    ['CertificateUrl', 'https://files.example.test/c.pdf'],
    ['DocumentHash', 'hash'],
  ]) {
    test(`only the server sets ${field}: ${name}`, async t => {
      useParse(t, member);
      const managed = object();
      managed.set(field, value);

      await assert.rejects(
        DocumentBeforesave({ master: false, user: author, original, object: managed }),
        { code: Parse.Error.OPERATION_FORBIDDEN, message: `${field} is managed by the server` }
      );
      await DocumentBeforesave({ master: true, original, object: managed });
    });
  }

  test(`an active account saves its own document: ${name}`, async t => {
    useParse(t, member);
    const plain = object();
    plain.set('Name', 'Contract');
    await DocumentBeforesave({ master: false, user: author, original, object: plain });
  });
}

test('only the server or an active platform account creates documents', async t => {
  const object = created();
  object.set('Name', 'Contract');

  useParse(t, member);
  await assert.rejects(DocumentBeforesave({ object }), {
    code: Parse.Error.INVALID_SESSION_TOKEN,
  });
  await DocumentBeforesave({ master: true, object });
  const denied = { code: Parse.Error.OPERATION_FORBIDDEN };
  useParse(t);
  await assert.rejects(DocumentBeforesave({ user: author, object }), denied);
  useParse(t, platformAccount('contracts_Guest'));
  await assert.rejects(DocumentBeforesave({ user: author, object }), denied);
});

test('only the author or the server edits a document', async t => {
  useParse(t);
  const object = stored();
  object.set('Note', 'Changed');
  const original = stored();
  const denied = { code: Parse.Error.OPERATION_FORBIDDEN, message: 'Access denied' };

  await assert.rejects(DocumentBeforesave({ user: { id: 'signer' }, original, object }), denied);
  await assert.rejects(DocumentBeforesave({ original, object }), denied);
  await DocumentBeforesave({ user: author, original, object });
  await DocumentBeforesave({ master: true, original, object });
});

for (const [className, beforeSave] of [
  ['contracts_Document', DocumentBeforesave],
  ['contracts_Template', TemplateBeforesave],
]) {
  test(`the author of a record is who creates it: ${className}`, async t => {
    t.mock.method(console, 'log', () => {});
    const denied = { code: Parse.Error.OPERATION_FORBIDDEN, message: 'Access denied' };
    const object = created(className);
    const nobody = new Parse.Object(className);

    useParse(t, member);
    await beforeSave({ user: author, object });
    await beforeSave({ master: true, object: nobody });
    await assert.rejects(beforeSave({ user: { id: 'other' }, object }), denied);
    await assert.rejects(beforeSave({ user: author, object: nobody }), denied);
    await assert.rejects(beforeSave({ object }), { code: Parse.Error.INVALID_SESSION_TOKEN });
    useParse(t, platformAccount('contracts_Guest'));
    await assert.rejects(beforeSave({ user: author, object }), {
      code: Parse.Error.OPERATION_FORBIDDEN,
    });
  });

  test(`only the author edits a record and stays as its author: ${className}`, async t => {
    useParse(t);
    const denied = { code: Parse.Error.OPERATION_FORBIDDEN, message: 'Access denied' };
    const original = stored(className);
    const renamed = stored(className);
    renamed.set('Name', 'Other');
    const given = stored(className);
    given.set('CreatedBy', Parse.User.createWithoutData('other'));

    await beforeSave({ user: author, original, object: renamed });
    await beforeSave({ master: true, original, object: given });
    await assert.rejects(beforeSave({ user: { id: 'other' }, original, object: renamed }), denied);
    await assert.rejects(beforeSave({ original, object: renamed }), denied);
    await assert.rejects(beforeSave({ user: author, original, object: given }), denied);
    await assert.rejects(beforeSave({ user: { id: 'other' }, original, object: given }), denied);
  });
}

const contact = () =>
  Parse.Object.fromJSON({
    className: 'contracts_Contactbook',
    objectId: 'contact',
    Name: 'Signer',
    CreatedBy: { __type: 'Pointer', className: '_User', objectId: author.id },
  });

test('only the server creates contacts and only their author edits them', t => {
  useParse(t);
  const denied = { code: Parse.Error.OPERATION_FORBIDDEN, message: 'Contact access denied' };
  const change = values => {
    const object = contact();
    object.set(values);
    return { original: contact(), object };
  };
  const signer = { id: 'signer' };
  const fresh = new Parse.Object('contracts_Contactbook', { Name: 'New' });

  for (const values of [
    { Name: 'Other' },
    { Email: 'other@example.test' },
    { UserId: signer },
    { TourStatus: [], Name: 'Other' },
  ]) {
    assert.throws(() => ContactBookBeforesave({ ...change(values), user: signer }), denied);
    assert.throws(() => ContactBookBeforesave(change(values)), denied);
    ContactBookBeforesave({ ...change(values), user: author });
    ContactBookBeforesave({ ...change(values), master: true });
  }
  ContactBookBeforesave({ ...change({ TourStatus: [{ requestSign: true }] }), user: signer });
  assert.throws(() => ContactBookBeforesave({ object: fresh, user: author }), denied);
  assert.throws(() => ContactBookBeforesave({ object: fresh }), denied);
  ContactBookBeforesave({ object: fresh, master: true });
});

test('only the server changes the email of an account', t => {
  useParse(t);
  const account = () => Parse.Object.fromJSON({ className: '_User', objectId: 'user' });
  const save = (values, master = false) => {
    const object = account();
    object.set(values);
    return () => UserBeforesave({ master, original: account(), object });
  };

  for (const values of [
    { username: 'other@example.test' },
    { email: 'other@example.test' },
    { emailVerified: true },
  ]) {
    assert.throws(save(values), { code: Parse.Error.OPERATION_FORBIDDEN });
    assert.doesNotThrow(save(values, true));
  }
  assert.doesNotThrow(save({ password: 'New-password-1' }));
  assert.doesNotThrow(save({ name: 'New name' }));
});
