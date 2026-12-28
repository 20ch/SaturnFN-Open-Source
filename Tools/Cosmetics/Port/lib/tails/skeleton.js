'use strict';
// USkeleton native data, 17.40 → 13.40: the reference skeleton (bones as name + parent, reference pose as
// transforms, name → index map), the retarget source poses, the skeleton GUID and the smart name container (curve
// names with their material/morph flags, linked bones and max LOD), then a 2-byte terminator. Both builds lay it out
// the same way; only the names move to the 13.40 name table.
const int32 = n => { const b = Buffer.alloc(4); b.writeInt32LE(n); return b; };

function convertSkeletonTail(cursor, { names, boneAliases }) {
  const parts = [];
  const name = aliases => {
    const source = cursor.name();
    return names.fname(aliases?.get(source) ?? source);
  };
  const count = (limit = 1 << 16) => { const n = cursor.i32(); if (n < 0 || n > limit) throw Error('Invalid skeleton array size ' + n); parts.push(int32(n)); return n; };
  for (let i = count(); i--;) parts.push(name(boneAliases), cursor.take(4));                   // FMeshBoneInfo: name, parent
  for (let i = count(); i--;) parts.push(cursor.take(40));                                    // FTransform reference pose
  for (let i = count(); i--;) parts.push(name(boneAliases), cursor.take(4));                   // bone name → index
  for (let i = count(); i--;) {                                                                // retarget sources
    parts.push(name(), name());
    for (let j = count(); j--;) parts.push(cursor.take(40));
  }
  parts.push(cursor.take(16));                                                                 // skeleton GUID
  for (let i = count(); i--;) {                                                                // smart name mappings
    parts.push(name());
    for (let j = count(); j--;) {
      parts.push(name(), cursor.take(8));                                                      // curve name, bMaterial, bMorphtarget
      for (let k = count(); k--;) parts.push(name());                                          // linked bones
      parts.push(cursor.take(1));                                                              // max LOD
    }
  }
  const end = cursor.take(2);
  if (end.toString('hex') !== '0100') throw Error('Unexpected skeleton terminator ' + end.toString('hex'));
  parts.push(end);
  return Buffer.concat(parts);
}

module.exports = { convertSkeletonTail };
