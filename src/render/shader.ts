// WGSL for the forward pass. The byte layouts below are mirrored by the
// globals in renderer.ts and the instance stream in instances.ts.
//
// Globals (group 0, binding 0), 416 bytes, every field is 16-byte aligned:
//     0  viewProj  mat4x4f
//    64  camPos    vec4f   xyz = camera position in world space
//    80  params    vec4f   x = ambient, y = light count, z = index of the light that casts
//                            shadows or -1, w = world size of one shadow map texel
//    96  lights    array<Light, 8>, stride 32
//          +0  posDir  vec4f  sun: xyz = unit vector towards the light, w = 0
//                             point: xyz = world position, w = 1
//         +16  color   vec4f  rgb = linear colour * intensity
//   352  shadowViewProj  mat4x4f  world to shadow map clip space
// Binding 1 is the shadow map, binding 2 its comparison sampler.
//
// Instance (vertex buffer 1, stepMode 'instance'), 160 bytes:
//     0  model     mat4x4f
//    64  normalMat mat4x4f  inverse transpose of model
//   128  color     vec4f    rgb = linear base colour
//   144  material  vec4f    x = metal, y = rough

import { MAX_LIGHTS } from '../schema';
export { MAX_LIGHTS };

export const SHADER = /* wgsl */ `
struct Light {
  posDir: vec4f,
  color: vec4f,
}

struct Globals {
  viewProj: mat4x4f,
  camPos: vec4f,
  params: vec4f,
  lights: array<Light, ${MAX_LIGHTS}>,
  shadowViewProj: mat4x4f,
}

@group(0) @binding(0) var<uniform> globals: Globals;
@group(0) @binding(1) var shadowMap: texture_depth_2d;
@group(0) @binding(2) var shadowSampler: sampler_comparison;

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
  let world = mat4x4f(m0, m1, m2, m3) * vec4f(position, 1.0);
  out.clip = globals.viewProj * world;
  out.worldPos = world.xyz;
  out.normal = (mat4x4f(n0, n1, n2, n3) * vec4f(normal, 0.0)).xyz;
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
  let texel = 1.0 / f32(textureDimensions(shadowMap).x);
  var sum = 0.0;
  for (var y = -1; y <= 1; y++) {
    for (var x = -1; x <= 1; x++) {
      let at = uv + vec2f(f32(x), f32(y)) * texel;
      sum += textureSampleCompareLevel(shadowMap, shadowSampler, at, min(clip.z, 1.0) - bias);
    }
  }
  return sum / 9.0;
}

@fragment
fn fs(in: VsOut) -> @location(0) vec4f {
  let base = in.color;
  let metal = clamp(in.material.x, 0.0, 1.0);
  let rough = clamp(in.material.y, 0.0, 1.0);

  let n = normalize(in.normal);
  let v = normalize(globals.camPos.xyz - in.worldPos);

  let diffuseColor = base * (1.0 - metal);
  let specColor = mix(vec3f(0.04), base, metal);

  // rough -> Blinn-Phong exponent: 1 at rough = 1, about 30 at .5, capped for mirrors.
  let a = max(rough * rough, 0.001);
  let shininess = clamp(2.0 / (a * a) - 2.0, 1.0, 2048.0);
  let specNorm = (shininess + 8.0) / 8.0;

  var color = globals.params.x * base;

  let count = min(u32(globals.params.y), ${MAX_LIGHTS}u);
  for (var i = 0u; i < count; i++) {
    let light = globals.lights[i];
    var l = light.posDir.xyz;
    var atten = 1.0;
    if (light.posDir.w > 0.5) {
      let d = light.posDir.xyz - in.worldPos;
      let dist2 = max(dot(d, d), 0.0001);
      l = d * inverseSqrt(dist2);
      atten = 1.0 / dist2;
    }
    let nDotL = max(dot(n, l), 0.0);
    if (f32(i) == globals.params.z && nDotL > 0.0) {
      atten *= shadow(in.worldPos, n);
    }
    let h = normalize(l + v);
    let nDotH = max(dot(n, h), 0.0);
    let spec = specNorm * pow(nDotH, shininess);
    color += (diffuseColor + specColor * spec) * light.color.rgb * (nDotL * atten);
  }

  let srgb = pow(clamp(color, vec3f(0.0), vec3f(1.0)), vec3f(1.0 / 2.2));
  return vec4f(srgb, 1.0);
}
`;

// Depth-only pass from the shadow-casting sun.
export const SHADOW_SHADER = /* wgsl */ `
@group(0) @binding(0) var<uniform> lightViewProj: mat4x4f;

@vertex
fn vs(@location(0) position: vec3f, @location(2) m0: vec4f, @location(3) m1: vec4f,
      @location(4) m2: vec4f, @location(5) m3: vec4f) -> @builtin(position) vec4f {
  return lightViewProj * mat4x4f(m0, m1, m2, m3) * vec4f(position, 1.0);
}
`;
