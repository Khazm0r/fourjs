// WebGL2 equivalent of shader.ts. The std140 block and instance attributes
// read the same bytes as the WebGPU passes, including the joint palette.
import { MAX_LIGHTS } from '../schema';
import { MAX_JOINTS } from './motion';

const HEADER = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
`;

const FRAME = /* glsl */ `${HEADER}
struct Light {
  vec4 posDir;
  vec4 color;
};

struct Joint {
  mat4 world;
  mat4 normal;
};

layout(std140) uniform Globals {
  mat4 viewProj;
  vec4 camPos;
  vec4 params;
  Light lights[${MAX_LIGHTS}];
  mat4 shadowViewProj;
  Joint joints[${MAX_JOINTS}];
};
`;

const VERTEX = /* glsl */ `${FRAME}
layout(location=0) in vec3 position;
layout(location=2) in vec4 m0;
layout(location=3) in vec4 m1;
layout(location=4) in vec4 m2;
layout(location=5) in vec4 m3;

vec4 worldPosition() {
  vec4 world = mat4(vec4(m0.xyz, 0.0), m1, m2, m3) * vec4(position, 1.0);
  if (m0.w > 0.0) {
    world = joints[int(m0.w) - 1].world * world;
  }
  return world;
}

// Shared projections produce WebGPU depth [0, w]. Only rasterization
// needs the GL range [-w, w]. Winding and shadow comparison depth stay intact.
vec4 glClip(vec4 clip) {
  clip.z = 2.0 * clip.z - clip.w;
  return clip;
}
`;

export const GLSL_VERTEX = /* glsl */ `${VERTEX}
layout(location=1) in vec3 normal;
layout(location=6) in vec4 n0;
layout(location=7) in vec4 n1;
layout(location=8) in vec4 n2;
layout(location=9) in vec4 n3;
layout(location=10) in vec4 color;
layout(location=11) in vec4 material;

out vec3 worldPos;
out vec3 worldNormal;
flat out vec3 base;
flat out vec2 surface;

void main() {
  vec4 world = worldPosition();
  vec4 norm = mat4(n0, n1, n2, n3) * vec4(normal, 0.0);
  if (m0.w > 0.0) {
    norm = joints[int(m0.w) - 1].normal * norm;
  }
  gl_Position = glClip(viewProj * world);
  worldPos = world.xyz;
  worldNormal = norm.xyz;
  base = color.rgb;
  surface = material.xy;
}
`;

export const GLSL_FRAGMENT = /* glsl */ `${FRAME}
uniform highp sampler2DShadow shadowMap;
in vec3 worldPos;
in vec3 worldNormal;
flat in vec3 base;
flat in vec2 surface;
layout(location=0) out vec4 fragColor;

float shadow(vec3 n) {
  vec3 p = worldPos + n * (params.w * 2.0);
  vec4 clip = shadowViewProj * vec4(p, 1.0);
  float bias = params.w * length(vec3(shadowViewProj[0].z, shadowViewProj[1].z, shadowViewProj[2].z));
  // Both GL framebuffer and texture coordinates start at the bottom left.
  vec2 uv = (clip.xy + 1.0) * 0.5;
  if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0 || clip.z < 0.0) {
    return 1.0;
  }
  // Match the 3x3 PCF kernel using four bilinear depth comparisons.
  vec2 size = vec2(textureSize(shadowMap, 0));
  vec2 t = fract(uv * size - 0.5);
  vec2 lo = 2.0 - t;
  vec2 hi = 1.0 + t;
  vec2 centre = uv - t / size;
  vec2 a = centre + (1.0 / lo - 1.0) / size;
  vec2 b = centre + (2.0 - 1.0 / hi) / size;
  float depth = min(clip.z, 1.0) - bias;
  float x0 = textureLod(shadowMap, vec3(a, depth), 0.0) * lo.x
           + textureLod(shadowMap, vec3(b.x, a.y, depth), 0.0) * hi.x;
  float x1 = textureLod(shadowMap, vec3(a.x, b.y, depth), 0.0) * lo.x
           + textureLod(shadowMap, vec3(b, depth), 0.0) * hi.x;
  return (x0 * lo.y + x1 * hi.y) / 9.0;
}

void main() {
  float metal = clamp(surface.x, 0.0, 1.0);
  vec3 n = normalize(worldNormal);
  vec3 v = normalize(camPos.xyz - worldPos);
  float nv = clamp(dot(n, v), 0.0, 1.0);
  vec3 dn = max(abs(dFdx(n)), abs(dFdy(n)));
  float rough = min(1.0, max(0.045, surface.y) + max(dn.x, max(dn.y, dn.z)));
  float alpha = rough * rough;
  float a2 = alpha * alpha;
  float viewTerm = sqrt(a2 + (1.0 - a2) * nv * nv);

  vec3 diffuseColor = base * (1.0 - metal);
  vec3 f0 = mix(vec3(0.04), base, metal);
  vec3 compensation = 1.0 + f0 * (2.259 * a2 * nv);
  vec3 color = params.x * diffuseColor;

  // One program handles all light configurations via the frame data.
  for (int i = 0; i < int(params.y); ++i) {
    Light light = lights[i];
    vec3 l = light.posDir.xyz;
    float atten = 1.0;
    if (light.posDir.w > 0.0) {
      vec3 delta = light.posDir.xyz - worldPos;
      float dist2 = dot(delta, delta);
      l = delta * inversesqrt(max(dist2, 1e-12));
      atten = 1.0 / max(dist2, 0.01);
    }
    float nl = clamp(dot(n, l), 0.0, 1.0);
    if (nl <= 0.0) continue;
    if (float(i) == params.z) atten *= shadow(n);
    vec3 sum = l + v;
    vec3 h = sum * inversesqrt(max(dot(sum, sum), 1e-12));
    float nh = clamp(dot(n, h), 0.0, 1.0);
    float grazing = 1.0 - clamp(dot(v, h), 0.0, 1.0);
    float g2 = grazing * grazing;
    float f = g2 * g2 * grazing;
    vec3 fresnel = mix(f0, vec3(1.0), f);
    float d = 1.0 - (1.0 - a2) * nh * nh;
    float visibility = nl * viewTerm + nv * sqrt(a2 + (1.0 - a2) * nl * nl);
    float spec = (0.5 * a2) / (d * d * max(visibility, 1e-6));
    vec3 diffuse = diffuseColor * (0.96 * (1.0 - f));
    color += (diffuse + fresnel * compensation * spec) * light.color.rgb * (nl * atten);
  }

  vec3 rgb = clamp(color, 0.0, 1.0);
  vec3 srgb = mix(1.055 * pow(rgb, vec3(1.0 / 2.4)) - 0.055,
                  12.92 * rgb, lessThanEqual(rgb, vec3(0.0031308)));
  fragColor = vec4(srgb, 1.0);
}
`;

export const GLSL_SHADOW_VERTEX = /* glsl */ `${VERTEX}
void main() {
  gl_Position = glClip(shadowViewProj * worldPosition());
}
`;

export const GLSL_SHADOW_FRAGMENT = /* glsl */ `${HEADER}
void main() {}
`;
