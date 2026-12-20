// WGSL for the forward pass. The byte layouts below are mirrored by the
// globals in renderer.ts and the instance stream in instances.ts.
//
// Globals (group 0, binding 0), 416 bytes + palette, 16-byte aligned:
//     0  viewProj  mat4x4f
//    64  camPos    vec4f   xyz = camera position in world space
//    80  params    vec4f   x = ambient, y = light count, z = index of the light that casts
//                            shadows or -1, w = world size of one shadow map texel
//    96  lights    array<Light, 8>, stride 32
//          +0  posDir  vec4f  sun: xyz = unit vector towards the light, w = 0
//                             point: xyz = world position, w = 1
//         +16  color   vec4f  rgb = linear colour * intensity
//   352  shadowViewProj  mat4x4f  world to shadow map clip space
//   416  joints array<Joint, 64>, stride 128
// Binding 1 is the shadow map, binding 2 its comparison sampler.
//
// Instance (vertex buffer 1, stepMode 'instance'), 160 bytes:
//     0  model     mat4x4f  first column w = joint index, 0 for world space
//    64  normalMat mat4x4f  inverse transpose of model
//   128  color     vec4f    rgb = linear base colour
//   144  material  vec4f    x = metal, y = rough

import { MAX_LIGHTS } from '../schema';
import { MAX_JOINTS } from './motion';
export { MAX_LIGHTS };

const FRAME = /* wgsl */ `
struct Light {
  posDir: vec4f,
  color: vec4f,
}

struct Joint {
  world: mat4x4f,
  normal: mat4x4f,
}

struct Globals {
  viewProj: mat4x4f,
  camPos: vec4f,
  params: vec4f,
  lights: array<Light, ${MAX_LIGHTS}>,
  shadowViewProj: mat4x4f,
  joints: array<Joint, ${MAX_JOINTS}>,
}

@group(0) @binding(0) var<uniform> globals: Globals;
`;

export const SHADER = /* wgsl */ `
${FRAME}
@group(0) @binding(1) var shadowMap: texture_depth_2d;
@group(0) @binding(2) var shadowSampler: sampler_comparison;
override lightCount: u32;
override pointMask: u32;

struct VsOut {
  @builtin(position) clip: vec4f,
  @location(0) worldPos: vec3f,
  @location(1) normal: vec3f,
  @location(2) @interpolate(flat) color: vec3f,
  @location(3) @interpolate(flat) material: vec2f,
}

@vertex
fn vs(@location(0) position: vec3f, @location(1) normal: vec3f,
      @location(2) m0: vec4f, @location(3) m1: vec4f, @location(4) m2: vec4f, @location(5) m3: vec4f,
      @location(6) n0: vec4f, @location(7) n1: vec4f, @location(8) n2: vec4f, @location(9) n3: vec4f,
      @location(10) color: vec4f, @location(11) material: vec4f) -> VsOut {
  var out: VsOut;
  var world = mat4x4f(vec4f(m0.xyz, 0.0), m1, m2, m3) * vec4f(position, 1.0);
  var norm = mat4x4f(n0, n1, n2, n3) * vec4f(normal, 0.0);
  if (m0.w > 0.0) {
    let index = u32(m0.w) - 1u;
    world = globals.joints[index].world * world;
    norm = globals.joints[index].normal * norm;
  }
  out.clip = globals.viewProj * world;
  out.worldPos = world.xyz;
  out.normal = norm.xyz;
  out.color = color.rgb;
  out.material = material.xy;
  return out;
}

// 1 where the shadow-casting sun reaches the point, 0 where something is in the way.
// The lookup point is pushed off the surface along its normal so a surface does not
// shadow itself; the 3x3 average softens the edge by about one texel.
// The map is fitted to the solids only. A receiver further from the sun than the map
// reaches (the ground behind them) is compared at the map's far end, so it is still shadowed.
// The depth bias is one texel in world units, whatever depth range the map spans.
fn shadow(worldPos: vec3f, n: vec3f) -> f32 {
  let p = worldPos + n * (globals.params.w * 2.0);
  let clip = globals.shadowViewProj * vec4f(p, 1.0);
  let m = globals.shadowViewProj;
  let bias = globals.params.w * length(vec3f(m[0].z, m[1].z, m[2].z));
  let uv = vec2f(clip.x * 0.5 + 0.5, 0.5 - clip.y * 0.5);
  if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0 || clip.z < 0.0) {
    return 1.0;
  }
  // The same 3x3 PCF kernel needs just four bilinear comparisons. On each
  // axis the weights on the four neighbouring texels are (1-t, 1, 1, t).
  // Combine each adjacent pair into one weighted linear sample.
  let size = vec2f(textureDimensions(shadowMap));
  let t = fract(uv * size - 0.5);
  let lo = 2.0 - t;
  let hi = 1.0 + t;
  let centre = uv - t / size;
  let a = centre + (1.0 / lo - 1.0) / size;
  let b = centre + (2.0 - 1.0 / hi) / size;
  let depth = min(clip.z, 1.0) - bias;
  let x0 = textureSampleCompareLevel(shadowMap, shadowSampler, a, depth) * lo.x
         + textureSampleCompareLevel(shadowMap, shadowSampler, vec2f(b.x, a.y), depth) * hi.x;
  let x1 = textureSampleCompareLevel(shadowMap, shadowSampler, vec2f(a.x, b.y), depth) * lo.x
         + textureSampleCompareLevel(shadowMap, shadowSampler, b, depth) * hi.x;
  return (x0 * lo.y + x1 * hi.y) / 9.0;
}

// Keep the direct light model and colour transfer in sync with trace.ts.
@fragment
fn fs(in: VsOut) -> @location(0) vec4f {
  let base = in.color;
  let metal = clamp(in.material.x, 0.0, 1.0);
  let n = normalize(in.normal);
  let v = normalize(globals.camPos.xyz - in.worldPos);
  let nv = saturate(dot(n, v));
  // Broaden highlights where the normal varies over a pixel (specular AA).
  let dn = max(abs(dpdx(n)), abs(dpdy(n)));
  let rough = min(1.0, max(0.045, in.material.y) + max(dn.x, max(dn.y, dn.z)));
  let alpha = rough * rough;
  let a2 = alpha * alpha;
  let viewTerm = sqrt(a2 + (1.0 - a2) * nv * nv);

  let diffuseColor = base * (1.0 - metal);
  let f0 = mix(vec3f(0.04), base, metal);
  // Approximate multiple scattering from the rough GGX limit at normal
  // incidence. Its single-scatter energy is 1 - ln(2), so 1/E - 1 = 2.259.
  let compensation = 1.0 + f0 * (2.259 * a2 * nv);
  var color = globals.params.x * diffuseColor;

  for (var i = 0u; i < lightCount; i++) {
    let light = globals.lights[i];
    var l = light.posDir.xyz;
    var atten = 1.0;
    if ((pointMask & (1u << i)) != 0u) {
      let d = light.posDir.xyz - in.worldPos;
      let dist2 = dot(d, d);
      l = d * inverseSqrt(max(dist2, 1e-12));
      atten = 1.0 / max(dist2, 0.01);
    }
    let nl = saturate(dot(n, l));
    if (nl <= 0.0) { continue; }
    if (f32(i) == globals.params.z) {
      atten *= shadow(in.worldPos, n);
    }
    let sum = l + v;
    let h = sum * inverseSqrt(max(dot(sum, sum), 1e-12));
    let nh = saturate(dot(n, h));
    let grazing = 1.0 - saturate(dot(v, h));
    let g2 = grazing * grazing;
    let f = g2 * g2 * grazing;
    let fresnel = mix(f0, vec3f(1.0), f);
    // GGX distribution and height-correlated Smith visibility. Light
    // intensities already include the Lambertian 1/pi normalization.
    let d = 1.0 - (1.0 - a2) * nh * nh;
    let visibility = nl * viewTerm + nv * sqrt(a2 + (1.0 - a2) * nl * nl);
    let spec = (0.5 * a2) / (d * d * max(visibility, 1e-6));
    let diffuse = diffuseColor * (0.96 * (1.0 - f));
    color += (diffuse + fresnel * compensation * spec) * light.color.rgb * (nl * atten);
  }

  let linear = saturate(color);
  let srgb = select(1.055 * pow(linear, vec3f(1.0 / 2.4)) - 0.055,
                    12.92 * linear, linear <= vec3f(0.0031308));
  return vec4f(srgb, 1.0);
}
`;

// Depth-only pass from the shadow-casting sun.
export const SHADOW_SHADER = /* wgsl */ `
${FRAME}

@vertex
fn vs(@location(0) position: vec3f, @location(2) m0: vec4f, @location(3) m1: vec4f,
      @location(4) m2: vec4f, @location(5) m3: vec4f) -> @builtin(position) vec4f {
  var world = mat4x4f(vec4f(m0.xyz, 0.0), m1, m2, m3) * vec4f(position, 1.0);
  if (m0.w > 0.0) {
    world = globals.joints[u32(m0.w) - 1u].world * world;
  }
  return globals.shadowViewProj * world;
}
`;
