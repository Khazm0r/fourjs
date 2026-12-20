#ifndef FOUR_CPU_SHADE_H
#define FOUR_CPU_SHADE_H

// Scalar counterpart of glsl.ts. Builtins lower directly to wasm f32 ops.
static inline float shade_sat(float x) {
    return __builtin_fminf(1.0f, __builtin_fmaxf(0.0f, x));
}

static inline unsigned shade_srgb(float x) {
    x = shade_sat(x);
    if (x <= 0.0031308f) return (unsigned)(x * (12.92f * 255.0f) + 0.5f);
    // Degree-six Chebyshev interpolation of 255*(1.055*t^(5/3)-.055)+.5
    // on [fourthRoot(.0031308), 1]. Error below .001 byte before rounding.
    float r = __builtin_sqrtf(x), t = __builtin_sqrtf(r);
    float a = -14.7334479f + 36.1993571f * t;
    float b = 345.4160254f - 210.4464042f * t;
    float c = 158.3555824f - 75.0331475f * t;
    return (unsigned)(a + r * b + x * (c + r * 15.7422484f));
}

static inline float shade_row(const float *row, int x0, int x1, int x2, int x3, float tx, float z) {
    return (1.0f - tx) * (z < row[x0]) + (z < row[x1]) + (z < row[x2]) + tx * (z < row[x3]);
}

static inline float shade_shadow(const float *frame, const float *shadow,
                                 float px, float py, float pz, float nx, float ny, float nz) {
    const float *m = frame + 88;
    float texel = frame[23];
    px += nx * (2.0f * texel);
    py += ny * (2.0f * texel);
    pz += nz * (2.0f * texel);
    float u = m[0] * px + m[4] * py + m[8]  * pz + m[12];
    float v = m[1] * px + m[5] * py + m[9]  * pz + m[13];
    float z = m[2] * px + m[6] * py + m[10] * pz + m[14];
    if (__builtin_fabsf(u) > 1.0f || __builtin_fabsf(v) > 1.0f || z < 0.0f) return 1.0f;
    float bias = texel * __builtin_sqrtf(m[2] * m[2] + m[6] * m[6] + m[10] * m[10]);
    z = __builtin_fminf(z, 1.0f) - bias;

    // Expand the GPU's four bilinear comparisons. On each axis the weights
    // are (1-t, 1, 1, t), with each texel address clamped independently.
    enum { size = 2048 };
    float x = (u + 1.0f) * (size * 0.5f) - 0.5f;
    float y = (v + 1.0f) * (size * 0.5f) - 0.5f;
    int ix = (int)__builtin_floorf(x), iy = (int)__builtin_floorf(y);
    float tx = x - ix, ty = y - iy;
    int x0 = ix > 0 ? ix - 1 : 0;
    int x1 = ix < 0 ? 0 : ix;
    int x2 = ix < size - 1 ? ix + 1 : size - 1;
    int x3 = ix < size - 2 ? ix + 2 : size - 1;
    int y0 = iy > 0 ? iy - 1 : 0;
    int y1 = iy < 0 ? 0 : iy;
    int y2 = iy < size - 1 ? iy + 1 : size - 1;
    int y3 = iy < size - 2 ? iy + 2 : size - 1;
    float a = shade_row(shadow + size * y0, x0, x1, x2, x3, tx, z);
    float b = shade_row(shadow + size * y1, x0, x1, x2, x3, tx, z);
    float c = shade_row(shadow + size * y2, x0, x1, x2, x3, tx, z);
    float d = shade_row(shadow + size * y3, x0, x1, x2, x3, tx, z);
    return ((1.0f - ty) * a + b + c + ty * d) * (1.0f / 9.0f);
}

// frame follows writeGlobals/writeShadow. material is the last 8 floats
// of the instance record. The rasterizer supplies a unit normal and its
// maximum screen-space change for specular antialiasing.
static inline unsigned shade(const float *frame, const float *shadow, const float *material,
                             float px, float py, float pz, float nx, float ny, float nz, float dn) {
    float vx = frame[16] - px, vy = frame[17] - py, vz = frame[18] - pz;
    float inv = 1.0f / __builtin_sqrtf(__builtin_fmaxf(1e-12f, vx * vx + vy * vy + vz * vz));
    vx *= inv; vy *= inv; vz *= inv;
    float nv = shade_sat(nx * vx + ny * vy + nz * vz);
    float rough = __builtin_fminf(1.0f, __builtin_fmaxf(0.045f, material[5]) + dn);
    float alpha = rough * rough, a2 = alpha * alpha;
    float view = __builtin_sqrtf(a2 + (1.0f - a2) * nv * nv);

    float metal = shade_sat(material[4]), dielectric = 1.0f - metal;
    float dr = material[0] * dielectric, dg = material[1] * dielectric, db = material[2] * dielectric;
    float fr = 0.04f * dielectric + material[0] * metal;
    float fg = 0.04f * dielectric + material[1] * metal;
    float fb = 0.04f * dielectric + material[2] * metal;
    float multiple = 2.259f * a2 * nv;
    float cr = 1.0f + multiple * fr, cg = 1.0f + multiple * fg, cb = 1.0f + multiple * fb;
    float r = frame[20] * dr, g = frame[20] * dg, b = frame[20] * db;

    int lights = (int)frame[21], caster = (int)frame[22];
    for (int i = 0; i < lights; ++i) {
        const float *light = frame + 24 + 8 * i;
        float lx = light[0], ly = light[1], lz = light[2], atten = 1.0f;
        if (light[3] > 0.0f) {
            lx -= px; ly -= py; lz -= pz;
            float dist2 = lx * lx + ly * ly + lz * lz;
            float scale = 1.0f / __builtin_sqrtf(__builtin_fmaxf(dist2, 1e-12f));
            lx *= scale; ly *= scale; lz *= scale;
            atten = 1.0f / __builtin_fmaxf(dist2, 0.01f);
        }
        float nl = shade_sat(nx * lx + ny * ly + nz * lz);
        if (nl <= 0.0f) continue;
        if (i == caster) {
            atten *= shade_shadow(frame, shadow, px, py, pz, nx, ny, nz);
            if (atten == 0.0f) continue;
        }
        float hx = lx + vx, hy = ly + vy, hz = lz + vz;
        float h = 1.0f / __builtin_sqrtf(__builtin_fmaxf(hx * hx + hy * hy + hz * hz, 1e-12f));
        hx *= h; hy *= h; hz *= h;
        float nh = shade_sat(nx * hx + ny * hy + nz * hz);
        float grazing = 1.0f - shade_sat(vx * hx + vy * hy + vz * hz);
        float g2 = grazing * grazing, f = g2 * g2 * grazing;

        // GGX distribution and height-correlated Smith visibility.
        float d = 1.0f - (1.0f - a2) * nh * nh;
        float visibility = nl * view + nv * __builtin_sqrtf(a2 + (1.0f - a2) * nl * nl);
        float spec = (0.5f * a2) / (d * d * __builtin_fmaxf(visibility, 1e-6f));
        float diffuse = 0.96f * (1.0f - f), intensity = nl * atten;
        r += (dr * diffuse + (fr * (1.0f - f) + f) * cr * spec) * light[4] * intensity;
        g += (dg * diffuse + (fg * (1.0f - f) + f) * cg * spec) * light[5] * intensity;
        b += (db * diffuse + (fb * (1.0f - f) + f) * cb * spec) * light[6] * intensity;
    }

    return 0xff000000u | shade_srgb(r) | (shade_srgb(g) << 8) | (shade_srgb(b) << 16);
}

#endif
