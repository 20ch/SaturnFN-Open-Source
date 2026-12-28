'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { cityHash64, objectIndex } = require('../lib/cityhash');

test('CityHash64 matches the reference values for every length branch', () => {
  // Reference values of CityHash v1.1; the long paths were checked against the 61 938 script ids of 17.40.
  const cases = [['', 0x9ae16a3b2f90404fn], ['a', 0xb3454265b6df75e3n], ['abcd', 0x1a5502de4a1f8101n], ['abcdefgh', 0xfee9d22990c82909n],
    ['0123456789abcdefg', 0xa6ddff87a449d24an], ['0123456789abcdef0123456789abcdef0123', 0x53931b5f7a7d5995n], ['x'.repeat(65), 0xfdf0f1abca453515n],
    ['/game/a/b'.repeat(20), 0x9b477ec8153dc246n]];
  for (const [text, expected] of cases) assert.equal(cityHash64(Buffer.from(text)), expected, JSON.stringify(text));
});

test('an import id hashes the lowercase object path with outers joined by slashes', () => {
  const skeleton = '/Game/Characters/Player/Male/Medium/Bodies/M_MED_Ninja_Wolf/Meshes/Parts/M_MED_Ninja_Wolf_FaceAcc_Skeleton';
  // Read from the 17.40 import map of M_MED_Ninja_Wolf_FaceAcc_AnimBP.
  assert.equal(objectIndex(skeleton + '.M_MED_Ninja_Wolf_FaceAcc_Skeleton'), 0x91e2cd48796dc7abn);
  assert.equal(objectIndex(skeleton + '/M_MED_Ninja_Wolf_FaceAcc_Skeleton'), 0x91e2cd48796dc7abn);
  assert.equal(objectIndex('/Script/Engine.Actor') >> 62n, 1n);
});
