'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const { swapGreenBlue } = require('../lib/tails/texture');

function colorBlock(a, b, selectors) {
  const result = Buffer.alloc(8);
  result.writeUInt16LE(a);
  result.writeUInt16LE(b, 2);
  result.writeUInt32LE(selectors, 4);
  return result;
}

test('BC1 specular channel conversion keeps four-colour and transparent block selectors in their proper modes', () => {
  const green = 0x07e0, blue = 0x001f, selectors = 0xe4e4e4e4;
  assert.deepEqual(swapGreenBlue('PF_DXT1', colorBlock(green, blue, selectors)), colorBlock(green, blue, 0xb1b1b1b1));
  assert.deepEqual(swapGreenBlue('PF_DXT1', colorBlock(blue, green, selectors)), colorBlock(blue, green, 0xe1e1e1e1));
  assert.deepEqual(swapGreenBlue('PF_DXT1', colorBlock(0x0020, 0, selectors)), colorBlock(0, 0, 0));
});

test('BC3 specular channel conversion leaves the original alpha block intact', () => {
  const alpha = Buffer.from('fe1270077f0054b1', 'hex');
  const input = Buffer.concat([alpha, colorBlock(0x001f, 0x07e0, 0xe4e4e4e4)]);
  assert.deepEqual(swapGreenBlue('PF_DXT5', input), Buffer.concat([alpha, colorBlock(0x07e0, 0x001f, 0xe4e4e4e4)]));
  assert.throws(() => swapGreenBlue('PF_BC5', input), /Unsupported packed mask format/);
});
