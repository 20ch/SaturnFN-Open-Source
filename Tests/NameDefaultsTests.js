'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { deflateSync, inflateSync } = require('node:zlib');
const { AccountStore } = require('../Server/Multiplayer/store');
const { nameDefaults } = require('../Server/Multiplayer/name-defaults');

function save(a, b) {
  const tag = (name, value) => Buffer.from(String.fromCharCode(name.length + 1) + '\0\0\0' + name +
    '\0\r\0\0\0BoolProperty\0\0\0\0\0\0\0\0\0' + String.fromCharCode(value) + '\0');
  const raw = Buffer.concat([Buffer.from('a009188c', 'hex'), tag('bAnonymousMode', a),
    tag('bHideOtherPlayerNames', b), tag('bOtherOption', 1)]);
  const envelope = Buffer.from('4543464419f600000100000000000000', 'hex');
  envelope.writeUInt32LE(raw.length, 12);
  return Buffer.concat([envelope, deflateSync(raw)]);
}
test('name defaults only change two exact booleans, once', () => {
  for (const [a,b] of [[0,0],[0,1],[1,0],[1,1]]) {
    const result = nameDefaults(save(a,b));
    assert.equal(result.changes, a+b);
    assert.deepEqual(inflateSync(result.data.subarray(16)), inflateSync(save(0,0).subarray(16)));
    assert.equal(nameDefaults(result.data).changes, 0);
  }
  for (const file of [save(2,1), save(1,1).subarray(0,21), Buffer.alloc(10)]) assert.equal(nameDefaults(file), null);
});
test('first cloud save uses defaults, later opt-in persists', () => {
  const store = new AccountStore(':memory:');
  try {
    const { accountId } = store.register({ username:'Example', invite:store.createInvite(), passwordHash:'h' });
    const name = 'ClientSettings.Sav';
    store.putCloudFile(accountId, name, save(1,1));
    assert.deepEqual(store.cloudFile(accountId, name).data, save(0,0));
    store.putCloudFile(accountId, name, save(1,1));
    assert.deepEqual(store.cloudFile(accountId, name).data, save(1,1));
  } finally { store.close(); }
});
