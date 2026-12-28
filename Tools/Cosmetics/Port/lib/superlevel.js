'use strict';
// 43.00 "SuperLevel" styles (MAT_LoneWolf_SL_Master instances, Spider-Man stages 4-6) recolour the whole suit in
// the shader: an SL_Mask texture splits it into the base suit (black), accent trims (R), web lines (G, a panning
// emissive) and panels (B), each coloured from the instance's tint vectors. 13.40 has no such shader, so the
// recolour is baked into a copy of the Diffuse texture. It is a still approximation of the animated effect.
const { decodeDxt1, encodeDxt1 } = require('./dxt');

const vector = (rows, name) => {
  const value = rows.find(row => row.ParameterInfo.Name === name)?.ParameterValue;
  return value && [value.r ?? value.R, value.g ?? value.G, value.b ?? value.B].map(Number);
};
const toLinear = v => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
const toSrgb = v => {
  v = Math.min(1, Math.max(0, v));
  return Math.round(255 * (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055));
};
const luminance = (r, g, b) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
const regionOf = (r, g, b) => g >= 0.5 ? 2 : b >= 0.5 ? 3 : r >= 0.5 ? 1 : 0;

/** Linear colours of one tier from the VectorParameterValues its instance chain resolves (child rows first), or
 * null when the instance is no SuperLevel tier. */
function superLevelColours(vectorRows = []) {
  const base = vector(vectorRows, 'BaseTint'), glow = vector(vectorRows, 'EmissiveTint1_Primary');
  if (!base || !glow) return null;
  const secondary = vector(vectorRows, 'BaseTint2_Strengh') || base;
  // The web lines are emissive: shown at full brightness in their hue, over a suit darkened so they stand out
  // without the bloom the 43.00 shader gives them.
  const peak = Math.max(...glow);
  return { base: base.map(v => v * 0.7), panel: base.map(v => v * 0.35), accent: secondary, web: peak > 0 ? glow.map(v => v / peak) : base };
}

/** Box-averages (or repeats, when smaller) an RGBA image to width x height. */
function resample(rgba, fromWidth, fromHeight, width, height) {
  if (fromWidth === width && fromHeight === height) return rgba;
  const out = Buffer.alloc(width * height * 4, 255);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const x0 = Math.floor(x * fromWidth / width), x1 = Math.max(x0 + 1, Math.floor((x + 1) * fromWidth / width));
    const y0 = Math.floor(y * fromHeight / height), y1 = Math.max(y0 + 1, Math.floor((y + 1) * fromHeight / height));
    const sum = [0, 0, 0];
    for (let sy = y0; sy < y1; sy++) for (let sx = x0; sx < x1; sx++)
      for (let c = 0; c < 3; c++) sum[c] += rgba[(sy * fromWidth + sx) * 4 + c];
    const n = (x1 - x0) * (y1 - y0);
    for (let c = 0; c < 3; c++) out[(y * width + x) * 4 + c] = Math.round(sum[c] / n);
  }
  return out;
}

/**
 * Recolours decoded diffuse pixels with a mask of the same size. Each region keeps the shading of the source
 * diffuse, relative to that region's mean luminance, so fabric folds and seams survive the new colour.
 */
function recolour(diffuse, mask, width, height, colours) {
  const count = width * height, light = new Float32Array(count), sums = [0, 0, 0, 0], totals = [0, 0, 0, 0];
  for (let i = 0; i < count; i++) {
    light[i] = luminance(toLinear(diffuse[i * 4]), toLinear(diffuse[i * 4 + 1]), toLinear(diffuse[i * 4 + 2]));
    const region = regionOf(mask[i * 4] / 255, mask[i * 4 + 1] / 255, mask[i * 4 + 2] / 255);
    sums[region] += light[i]; totals[region]++;
  }
  const means = sums.map((sum, region) => totals[region] ? Math.max(sum / totals[region], 1e-3) : 1);
  const out = Buffer.from(diffuse);
  for (let i = 0; i < count; i++) {
    const r = mask[i * 4] / 255, g = mask[i * 4 + 1] / 255, b = mask[i * 4 + 2] / 255;
    const shade = Math.min(1.4, Math.max(0.35, light[i] / means[regionOf(r, g, b)]));
    const accent = r, panel = Math.min(1 - accent, b);
    for (let c = 0; c < 3; c++) {
      const surface = (colours.base[c] * (1 - accent - panel) + colours.accent[c] * accent + colours.panel[c] * panel) * shade;
      out[i * 4 + c] = toSrgb(surface * (1 - g) + colours.web[c] * g);
    }
  }
  return out;
}

/**
 * A texture-tail mip hook baking the recolour into each DXT1 mip of the diffuse. mask: { rgba, width, height },
 * the decoded SL_Mask, resampled to every mip.
 */
function superLevelMip(mask, colours) {
  return (format, data, width, height) => {
    if (format !== 'PF_DXT1') throw Error('SuperLevel diffuse is not DXT1: ' + format);
    const w = Math.ceil(width / 4) * 4, h = Math.ceil(height / 4) * 4;
    if (data.length !== w * h / 2) throw Error(`SuperLevel mip ${width}x${height} has ${data.length} bytes`);
    const pixels = decodeDxt1(data, w, h);
    return encodeDxt1(recolour(pixels, resample(mask.rgba, mask.width, mask.height, w, h), w, h, colours), w, h);
  };
}

/**
 * A skin effect an instance switches on (Izuku's Full Cowl: MaterialCurveA/B at 1 over a SkinFX_Mask of lightning
 * veins) glows in its Emissive Color in the 43.00 shader. The veins (R) and their halo (G) are painted over the
 * diffuse in that colour: a still picture of the effect.
 */
function glow(diffuse, mask, width, height, colour) {
  const out = Buffer.from(diffuse), tint = colour.map(toSrgb);
  for (let i = 0; i < width * height; i++) {
    const amount = Math.min(1, Math.max(mask[i * 4] / 255, 0.6 * mask[i * 4 + 1] / 255));
    for (let c = 0; c < 3; c++) out[i * 4 + c] = Math.round(diffuse[i * 4 + c] * (1 - amount) + tint[c] * amount);
  }
  return out;
}
/** glowColour: the linear Emissive Color of the chain, normalised to its peak. */
function glowColour(vectorRows = []) {
  const value = vector(vectorRows, 'Emissive Color');
  if (!value) return null;
  const peak = Math.max(...value);
  return peak > 0 ? value.map(v => v / peak) : null;
}
function glowMip(mask, colour) {
  return (format, data, width, height) => {
    if (format !== 'PF_DXT1') throw Error('Skin effect diffuse is not DXT1: ' + format);
    const w = Math.ceil(width / 4) * 4, h = Math.ceil(height / 4) * 4;
    if (data.length !== w * h / 2) throw Error(`Skin effect mip ${width}x${height} has ${data.length} bytes`);
    return encodeDxt1(glow(decodeDxt1(data, w, h), resample(mask.rgba, mask.width, mask.height, w, h), w, h, colour), w, h);
  };
}

module.exports = { superLevelColours, superLevelMip, recolour, resample, glow, glowColour, glowMip };
