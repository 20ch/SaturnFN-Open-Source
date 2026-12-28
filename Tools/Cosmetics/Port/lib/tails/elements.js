'use strict';
const { readPayload, readSection, writePayload } = require('./bone-palettes');

// The 43.00 anime shaders hide whole groups of a mesh section ("Hide Element 01".."09") when the static switch
// "Use Vertex Colors for Mask" is on: the vertex colour red holds the group (red 25 = 01, 51 = 02… round(red / 25.5)).
// Styles use it for Yoruichi's outfits, Spike's glasses and Ace's hat. The 13.40 cartoon shader has no such mask, so
// each group's triangles move to a section of their own, which takes its own material slot (a style then swaps that
// slot between a visible and an invisible material) or is disabled when no style ever shows it.
//
// slots: Map<material index, [{ element, material, disabled }]>. A triangle belongs to a group when at least two of
// its corners carry that group's red. Its indices move to the end of the section's index range and a copy of the
// section header covers them, so the groups share the section's vertices, bone map and overlap buffers. The group
// sections are appended after every source section: LODMaterialMap rows stay on their section index.
function elementOf(colors, vertex) {
  return Math.round(colors.data[vertex * 4 + 2] / 25.5); // FColor is stored B, G, R, A
}

function triangleElement(elements) {
  if (elements[0] === elements[1] || elements[0] === elements[2]) return elements[0];
  return elements[1] === elements[2] ? elements[1] : -1;
}

function splitElements(sections, data, slots, hasColors) {
  if (!slots?.size || !hasColors) return { sections, data, split: [] };
  const p = readPayload(data, hasColors);
  if (!p.colors || p.colors.stride !== 4 || p.colors.n !== p.positions.n) throw Error('Unexpected vertex colours for the element split');
  const stride = p.indices.stride, readIndex = at => p.indices.data.readUIntLE(at * stride, stride);
  const heads = [], groups = [], split = [];
  for (const original of sections) {
    const plan = slots.get(original.readUInt16LE(2));
    if (!plan) { heads.push(original); continue; }
    const s = readSection(original);
    const byElement = new Map(plan.map(group => [group.element, []])), kept = [];
    for (let at = s.baseIndex; at < s.baseIndex + s.triangles * 3; at += 3) {
      const corners = [readIndex(at), readIndex(at + 1), readIndex(at + 2)];
      (byElement.get(triangleElement(corners.map(vertex => elementOf(p.colors, vertex)))) || kept).push(corners);
    }
    if (kept.length === s.triangles) { heads.push(original); continue; }
    let at = s.baseIndex;
    const write = triangles => { for (const corners of triangles) for (const vertex of corners) p.indices.data.writeUIntLE(vertex, (at++) * stride, stride); };
    write(kept);
    const head = Buffer.from(original);
    head.writeUInt32LE(kept.length, 8);
    if (!kept.length) head.writeUInt32LE(1, head.length - 4); // every triangle moved: nothing left to draw
    heads.push(head);
    for (const group of plan) {
      const triangles = byElement.get(group.element);
      if (!triangles.length) continue;
      const header = Buffer.from(original);
      header.writeUInt16LE(group.material, 2);
      header.writeUInt32LE(at, 4);
      header.writeUInt32LE(triangles.length, 8);
      header.writeUInt32LE(group.disabled ? 1 : 0, header.length - 4);
      write(triangles);
      groups.push(header);
      split.push({ slot: original.readUInt16LE(2), element: group.element, material: group.material, triangles: triangles.length, ...(group.disabled && { disabled: true }) });
    }
  }
  if (!groups.length) return { sections, data, split };
  return { sections: heads.concat(groups), data: writePayload(p), split };
}

module.exports = { splitElements, elementOf, triangleElement };
