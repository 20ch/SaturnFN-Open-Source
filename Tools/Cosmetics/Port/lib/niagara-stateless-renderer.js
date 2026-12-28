'use strict';
const { convertStatelessCurve } = require('./niagara-stateless');

const CURVES = new Set(['UniformCurve', 'NonUniformCurve', 'ColorGradient']);

/** Supply the legacy renderer's attribute values from the authored Niagara
 * distributions. The uniform buffer layout of each material is independent. */
function statelessRendererAttributes(writer, module, { age, previousAge, lifetime, parameter, random }) {
  const initialize = module('InitializeParticle');
  const times = [age, previousAge].map(time => writer.op('div', time, lifetime));
  const f = value => writer.literal(value);
  const mul = (a, b) => writer.op('mul', a, b);
  const curve = (distribution, channels, time) => {
    const { properties: { ShaderLUT: samples, LUTMinTime: start, LUTInvTimeRange: scale, LUTNumSamplesMinusOne: last } } = convertStatelessCurve(distribution);
    const normalized = mul(writer.op('sub', time, f(start)), f(scale));
    const x = mul(writer.op('clamp', normalized, f(0), f(1)), f(last));
    return Array.from({ length: channels }, (_, channel) => {
      let result = f(samples[last * channels + channel]);
      for (let interval = last - 1; interval >= 0; interval--) {
        const left = samples[interval * channels + channel], right = samples[(interval + 1) * channels + channel];
        const intervalValue = writer.op('mad', writer.op('sub', x, f(interval)), f(right - left), f(left));
        result = writer.op('select', writer.op('cmplt', x, f(interval + 1)), intervalValue, result);
      }
      return result;
    });
  };
  const distribution = (data, channels, time, order, call = 0) => {
    const mode = data?.Mode?.name;
    if (mode === 'Binding') {
      const name = data.ParameterBinding?.name;
      if (!name || name === 'None') throw Error('Missing stateless renderer parameter binding');
      return parameter(name, channels.length);
    }
    if (CURVES.has(mode)) return curve(data, channels.length, time);
    const [minimum, maximum] = [data?.Min ?? data?.Values?.[0] ?? 0, data?.Max ?? data?.Values?.[1] ?? data?.Min ?? 0];
    const components = input => channels.map(key => key ? input[key] : input);
    const lo = components(minimum), hi = components(maximum);
    if (!lo.every(Number.isFinite) || !hi.every(Number.isFinite)) throw Error('Invalid stateless renderer distribution');
    if (lo.every((value, i) => value === hi[i])) return lo.map(f);
    const samples = random(order, call, mode === 'UniformRange' ? 1 : channels.length);
    return lo.map((value, i) => writer.op('mad', samples[mode === 'UniformRange' ? 0 : i], f(hi[i] - value), f(value)));
  };
  const size = (mod, attribute, data, channels, call) => {
    const numbers = Buffer.from(mod.properties.ScaleCurveRange?.DefaultValue ?? []);
    if (numbers.length !== 4 * channels.length) throw Error('Missing stateless size curve scale');
    const scale = channels.map((_, i) => f(numbers.readFloatLE(i * 4)));
    const initial = distribution(data, channels, times[0], initialize.order + 1, call);
    const evaluate = time => distribution(mod.properties.ScaleDistribution, channels, time, mod.order + 1)
      .map((value, i) => mul(initial[i], mul(value, scale[i])));
    return { [attribute]: evaluate(times[0]), ['Previous' + attribute]: evaluate(times[1]) };
  };
  const color = module('ScaleColor'), camera = module('CameraOffset'), output = {};
  const rgba = ['r', 'g', 'b', 'a'];
  const initialColor = distribution(initialize.properties.ColorDistribution, rgba, times[0], initialize.order + 1, 1);
  const colorScale = distribution(color.properties.ScaleDistribution, rgba, times[0], color.order + 1);
  output.Color = initialColor.map((value, i) => mul(value, colorScale[i]));
  [output.CameraOffset, output.PreviousCameraOffset] = times.map(time =>
    distribution(camera.properties.CameraOffsetDistribution, [null], time, camera.order + 1));
  const sprite = module('ScaleSpriteSize'), mesh = module('ScaleMeshSize');
  if (sprite) Object.assign(output, size(sprite, 'SpriteSize', initialize.properties.SpriteSizeDistribution, ['x', 'y'], 3));
  if (mesh) Object.assign(output, size(mesh, 'Scale', initialize.properties.MeshScaleDistribution, ['x', 'y', 'z'], 5));
  const dynamic = module('DynamicMaterialParameters');
  if (dynamic) {
    output.DynamicMaterialParameter = ['X', 'Y', 'Z', 'W'].map((channel, i) =>
      distribution(dynamic.properties.Parameter0[channel + 'ChannelDistribution'], [null], times[0], dynamic.order + 1, i)[0]);
  }
  return output;
}

module.exports = { statelessRendererAttributes };
