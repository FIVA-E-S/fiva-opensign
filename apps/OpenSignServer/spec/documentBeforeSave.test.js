import assert from 'node:assert/strict';
import test from 'node:test';

import Parse from 'parse/node.js';

import DocumentBeforesave from '../cloud/parsefunction/DocumentBeforesave.js';

function useParse(t) {
  const previousParse = globalThis.Parse;
  globalThis.Parse = Parse;
  t.after(() => { globalThis.Parse = previousParse; });
}

const author = { id: 'author' };
const stored = () =>
  Parse.Object.fromJSON({
    className: 'contracts_Document',
    objectId: 'doc',
    CreatedBy: { __type: 'Pointer', className: '_User', objectId: author.id },
  });
const created = () => new Parse.Object('contracts_Document');

for (const [name, object, original] of [
  ['create', created, undefined],
  ['update', stored, stored()],
]) {
  test(`only the server sets the sender brand: ${name}`, async t => {
    useParse(t);
    const branded = object();
    branded.set('FivaSenderName', 'Brand');
    const plain = object();
    plain.set('Name', 'Contract');

    await assert.rejects(DocumentBeforesave({ master: false, original, object: branded }), {
      code: Parse.Error.OPERATION_FORBIDDEN,
      message: 'FivaSenderName is managed by the server',
    });
    await DocumentBeforesave({ master: true, original, object: branded });
    await DocumentBeforesave({ master: false, user: author, original, object: plain });
  });
}

test('only the author or the server edits a document', async t => {
  useParse(t);
  const object = stored();
  object.set('Note', 'Changed');
  const original = stored();
  const denied = { code: Parse.Error.OPERATION_FORBIDDEN, message: 'Document access denied' };

  await assert.rejects(DocumentBeforesave({ user: { id: 'signer' }, original, object }), denied);
  await assert.rejects(DocumentBeforesave({ original, object }), denied);
  await DocumentBeforesave({ user: author, original, object });
  await DocumentBeforesave({ master: true, original, object });
});

test('a non-master update cannot replace the Fiva creation correlation key', async t => {
  class ParseError extends Error {
    constructor(code, message) {
      super(message);
      this.code = code;
    }
  }
  ParseError.OPERATION_FORBIDDEN = 119;
  globalThis.Parse = { Error: ParseError };
  t.after(() => {
    delete globalThis.Parse;
  });

  await assert.rejects(
    DocumentBeforesave({
      master: false,
      original: {},
      object: {
        dirty: field => field === 'FivaIdempotencyKey',
      },
    }),
    error =>
      error.code === ParseError.OPERATION_FORBIDDEN &&
      error.message === 'FivaIdempotencyKey is managed by the server'
  );
});
