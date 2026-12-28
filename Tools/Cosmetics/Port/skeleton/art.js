'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { Properties } = require('../properties');
const { writeInlineTexture: texture } = require('../lib/textures');
const { readPng } = require('../lib/png');
const { encodeDxt1 } = require('../lib/dxt');
const { textureParameterValues } = require('../series');

// BC3 stores the same RGB blocks as BC1 with an additional interpolated alpha block.
function portrait(size, white = false) {
  const { width, height, rgba } = readPng(fs.readFileSync(path.join(__dirname, 'portrait.png')));
  if (width !== 512 || height !== width || ![128, 512].includes(size)) throw Error('Unexpected portrait dimensions');
  const step = width / size, pixels = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const sum = [0, 0, 0, 0], out = (y*size + x)*4;
    for (let j = 0; j < step; j++) for (let i = 0; i < step; i++) {
      const at = ((y*step + j)*width + x*step + i)*4, a = rgba[at + 3];
      for (let c = 0; c < 3; c++) sum[c] += a*rgba[at + c];
      sum[3] += a;
    }
    for (let c = 0; c < 3; c++) pixels[out+c] = Math.round(sum[c]/(sum[3] || 1));
    if (white && sum[3]) {
      const light = Math.round(120 + Math.sqrt(pixels[out+1] / 255) * 128);
      pixels.set([light - 6, light - 2, Math.min(255, light + 6)], out);
    }
    pixels[out+3] = Math.round(sum[3]/(step*step));
  }
  const colors = encodeDxt1(pixels, size, size), blocks = Buffer.alloc(size * size);
  for (let by = 0; by < size; by += 4) for (let bx = 0; bx < size; bx += 4) {
    const at = by*size + bx*4;
    const alpha = Array.from({ length: 16 }, (_, k) => pixels[((by + (k >> 2))*size + bx + (k & 3))*4 + 3]);
    const hi = Math.max(...alpha), lo = Math.min(...alpha);
    blocks[at] = hi;
    blocks[at+1] = lo;
    let indices = 0;
    if (hi !== lo) for (let k = 15; k >= 0; k--) {
      const v = Math.round(7*(hi - alpha[k])/(hi - lo));
      indices = indices*8 + (v === 0 ? 0 : v === 7 ? 1 : v+1);
    }
    blocks.writeUIntLE(indices, at+2, 6);
    colors.copy(blocks, at+8, at/2, at/2 + 8);
  }
  return blocks;
}

function carbon(mask, white = false) {
  const rgba = Buffer.alloc(512*512*4);
  for (let y = 0; y < 512; y++) for (let x = 0; x < 512; x++) {
    const warp = ((x >> 3) + (y >> 3)) % 4 < 2;
    const grain = Math.sin((warp ? x : y)*Math.PI/4);
    const shade = Math.round((white ? (warp ? 230 : 219) : (warp ? 47 : 35)) + grain*4);
    // CharacterShader uses Specular, Metallic, Roughness in RGB.
    rgba.set(mask ? [128, 110, warp ? 82 : 95, 255] : [shade, shade+5, shade+12, 255], (y*512+x)*4);
  }
  return encodeDxt1(rgba, 512, 512);
}

function buildArt(clone, output, root) {
  const icon = '/Game/UI/Foundation/Textures/Icons/Heroes/Athena/Soldier/T-Soldier-HID-005-Athena-Commando-M';
  const template = '/Game/Athena/UI/Series/Art/DCU-Series/T_Ui_CreatorsCollab_Bg';
  const small = root + 'T_Skeleton', large = small + '_L', material = root + 'MI_Skeleton_Carbon';
  const diffuse = root + 'T_Skeleton_D', masks = root + 'T_Skeleton_S';
  texture(clone(icon, small), output(small), portrait(128), 'PF_DXT5');
  texture(clone(icon + '-L', large), output(large), portrait(512), 'PF_DXT5');
  texture(clone(template, diffuse), output(diffuse), carbon(false), 'PF_DXT1');
  texture(clone(template, masks), output(masks), carbon(true), 'PF_DXT1', true);
  const pkg = clone('/Game/Characters/Player/Male/Medium/Heads/M_MED_Training_Dummy_Head/Material/M_MED_TrainingDummy_Head', material);
  const props = new Properties(pkg);
  const shared = '/Game/Packages/Fortress_SharedMaterials/Textures/';
  const parameters = Object.entries({ Diffuse: diffuse, SpecularMasks: masks, M: shared + 'Black_MASK', Normals: shared + 'FlatNormalBlue' })
    .map(([name, asset]) => {
      const texture = pkg.assetImport(asset, path.basename(asset), 'Texture2D');
      pkg.addDependency(0, 1, texture);
      return { name, texture };
    });
  props.remove('CachedReferencedTextures').remove('TextureStreamingData');
  props.set('TextureParameterValues', 'ArrayProperty', textureParameterValues(pkg, parameters), 'StructProperty');
  props.finish().write(output(material));
  return { small, large, material };
}
module.exports = { buildArt, portrait, carbon };
