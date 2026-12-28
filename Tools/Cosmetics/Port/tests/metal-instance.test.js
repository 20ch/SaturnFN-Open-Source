'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { parameterArray, parameterInfo } = require('../lib/metal-instance');
const { readProps } = require('../lib/tagged'), { R } = require('../lib/legacy');
const { arrayStructRows } = require('../properties');
function fixture() {
  const names = [], pkg = { nameIndex(s) { let i = names.indexOf(s); if (i < 0) { i = names.length; names.push(s); } return i; } };
  return { names, pkg };
}
const global = Name => ({ Name, Association: 'GlobalParameter', Index: -1 });
function rows(data, names) { return arrayStructRows({ body: data, names, ref: n => n }, { valueAt: 0, size: data.length }); }
test('material scalar array preserves original parameter names, values and expression GUID bytes', () => {
  const { pkg, names } = fixture(), guid = '0123456789abcdeffedcba9876543210';
  const data = parameterArray(pkg, 'ScalarParameterValues', 'Scalar', [
    { ParameterInfo: global('AnimCurve'), ParameterValue: 0, ExpressionGUID: guid },
    { ParameterInfo: global('SphereMaskRadius'), ParameterValue: 27, ExpressionGUID: {} },
  ]);
  const decoded = rows(data, names); assert.equal(decoded.length, 2);
  assert.equal(decoded[1].find(t => t.name === 'ParameterValue').value, 27);
  const info = decoded[1][0], nested = readProps(new R(data, info.valueAt), names, n => n);
  assert.equal(nested.props[0].value, 'SphereMaskRadius'); assert.equal(nested.props[1].value, 'GlobalParameter');
  const g = decoded[0].find(t => t.name === 'ExpressionGUID'); assert.equal(data.subarray(g.valueAt, g.valueAt + 16).toString('hex'), guid);
});
test('material texture array uses explicit imports while vector values retain all four channels', () => {
  const { pkg, names } = fixture(), texture = { path: '/Game/Original/Normal', className: 'Texture2D' };
  const data = parameterArray(pkg, 'TextureParameterValues', 'Texture', [{ ParameterInfo: global('NormalMap'), ParameterValue: texture }], t => { assert.equal(t, texture); return -42; });
  assert.equal(rows(data, names)[0][1].value, -42);
  const vector = parameterArray(pkg, 'VectorParameterValues', 'Vector', [{ ParameterInfo: global('RunesEmissive'), ParameterValue: { r: 3.5, g: 5.25, b: 7, a: 1 } }]);
  const v = rows(vector, names)[0][1]; assert.deepEqual(Array.from({ length: 4 }, (_, i) => vector.readFloatLE(v.valueAt + i * 4)), [3.5, 5.25, 7, 1]);
});
test('material serializer rejects unverified layered parameters and invalid values', () => {
  const { pkg } = fixture();
  assert.throws(() => parameterInfo(pkg, { Name: 'X', Association: 'LayerParameter', Index: 0 }), /global/);
  assert.throws(() => parameterArray(pkg, 'ScalarParameterValues', 'Scalar', [{ ParameterInfo: global('X'), ParameterValue: NaN }]), /scalar/);
  assert.throws(() => parameterArray(pkg, 'TextureParameterValues', 'Texture', [{ ParameterInfo: global('X') }]), /explicit/);
});
