// WGSL for the forward pass. The byte layouts below are mirrored by the
// offset constants in renderer.ts; change both together.
//
// Globals (group 0, binding 0), 224 bytes, every field is 16-byte aligned:
//     0  viewProj  mat4x4f
//    64  camPos    vec4f   xyz = camera position in world space
//    80  params    vec4f   x = ambient, y = light count
//    96  lights    array<Light, 4>, stride 32
//          +0  posDir  vec4f  sun: xyz = unit vector towards the light, w = 0
//                             point: xyz = world position, w = 1
//         +16  color   vec4f  rgb = linear colour * intensity
//
// Object (group 1, binding 0, dynamic offset, 256-byte stride), 160 bytes:
//     0  model     mat4x4f
//    64  normalMat mat4x4f  inverse transpose of model
//   128  color     vec4f    rgb = linear base colour
//   144  material  vec4f    x = metal, y = rough

export const MAX_LIGHTS = 4;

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
}

struct Object {
  model: mat4x4f,
  normalMat: mat4x4f,
  color: vec4f,
  material: vec4f,
}

@group(0) @binding(0) var<uniform> globals: Globals;
@group(1) @binding(0) var<uniform> object: Object;

struct VsOut {
  @builtin(position) clip: vec4f,
  @location(0) worldPos: vec3f,
  @location(1) normal: vec3f,
}

@vertex
fn vs(@location(0) position: vec3f, @location(1) normal: vec3f) -> VsOut {
  var out: VsOut;
  let world = object.model * vec4f(position, 1.0);
  out.clip = globals.viewProj * world;
  out.worldPos = world.xyz;
  out.normal = (object.normalMat * vec4f(normal, 0.0)).xyz;
  return out;
}

@fragment
fn fs(in: VsOut) -> @location(0) vec4f {
  let base = object.color.rgb;
  let metal = clamp(object.material.x, 0.0, 1.0);
  let rough = clamp(object.material.y, 0.0, 1.0);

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
    let h = normalize(l + v);
    let nDotH = max(dot(n, h), 0.0);
    let spec = specNorm * pow(nDotH, shininess);
    color += (diffuseColor + specColor * spec) * light.color.rgb * (nDotL * atten);
  }

  let srgb = pow(clamp(color, vec3f(0.0), vec3f(1.0)), vec3f(1.0 / 2.2));
  return vec4f(srgb, 1.0);
}
`;
