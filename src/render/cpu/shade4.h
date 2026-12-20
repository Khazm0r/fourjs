#ifndef FOUR_CPU_SHADE4_H
#define FOUR_CPU_SHADE4_H

// Include after shade.h and the F4/I4 typedefs. Each lane is a different
// pixel on the same flat face. Only the shadow gather changes lane order.
#include <wasm_simd128.h>

static inline F4 s4_splat(float x) { return (F4){x,x,x,x}; }
static inline F4 s4_sqrt(F4 x) { return __builtin_wasm_sqrt_f32x4(x); }
static inline F4 s4_max(F4 x,float a) { return __builtin_wasm_pmax_f32x4(s4_splat(a),x); }
static inline F4 s4_sat(F4 x) { return __builtin_wasm_pmin_f32x4(s4_splat(1.f),s4_max(x,0.f)); }

static inline I4 s4_srgb(F4 x) {
    x = s4_sat(x);
    F4 r = s4_sqrt(x), t = s4_sqrt(r);
    F4 a = -14.7334479f + 36.1993571f * t;
    F4 b = 345.4160254f - 210.4464042f * t;
    F4 c = 158.3555824f - 75.0331475f * t;
    F4 high = a + r * b + x * (c + r * 15.7422484f);
    F4 low = x * (12.92f * 255.0f) + 0.5f;
    return wasm_i32x4_trunc_sat_f32x4(wasm_v128_bitselect((I4)low,(I4)high,x <= 0.0031308f));
}

// One receiver. Compare the four columns of its PCF footprint at once
// using unaligned loads, and sum rows with the same fractional weights.
static inline F4 s4_columns(const float *p,float z,float ty) {
    I4 a = z < (F4)wasm_v128_load(p);
    I4 b = z < (F4)wasm_v128_load(p+2048);
    I4 c = z < (F4)wasm_v128_load(p+4096);
    I4 d = z < (F4)wasm_v128_load(p+6144);
    return (F4)(a & (I4)s4_splat(1.f-ty)) + (F4)(b & (I4)s4_splat(1.f))
         + (F4)(c & (I4)s4_splat(1.f)) + (F4)(d & (I4)s4_splat(ty));
}

// Partial footprints need clamping at every depth texel. Keep the scalar
// implementation for these uncommon edge cases.
static __attribute__((noinline)) F4 s4_border(const float *frame,const float *shadow,
                                               F4 px,F4 py,F4 pz,float nx,float ny,float nz) {
    F4 result;
    for (int k=0;k<4;k++) result[k]=shade_shadow(frame,shadow,px[k],py[k],pz[k],nx,ny,nz);
    return result;
}

static inline F4 s4_shadow(const float *frame,const float *shadow,
                            F4 px,F4 py,F4 pz,float nx,float ny,float nz) {
    const float *m=frame+88;
    float texel=frame[23];
    F4 sx=px+nx*(2.f*texel),sy=py+ny*(2.f*texel),sz=pz+nz*(2.f*texel);
    F4 u=m[0]*sx+m[4]*sy+m[8]*sz+m[12];
    F4 v=m[1]*sx+m[5]*sy+m[9]*sz+m[13];
    F4 z=m[2]*sx+m[6]*sy+m[10]*sz+m[14];
    F4 x=(u+1.f)*1024.f-.5f, y=(v+1.f)*1024.f-.5f;
    if (!wasm_i32x4_all_true((x>=1.f)&(x<2046.f)&(y>=1.f)&(y<2046.f)&(z>=0.f))) {
        if (!wasm_v128_any_true((x>=-.5f)&(x<=2047.5f)&(y>=-.5f)&(y<=2047.5f)&(z>=0.f)))
            return s4_splat(1.f);
        return s4_border(frame,shadow,px,py,pz,nx,ny,nz);
    }

    float bias=texel*__builtin_sqrtf(m[2]*m[2]+m[6]*m[6]+m[10]*m[10]);
    z=__builtin_wasm_pmin_f32x4(s4_splat(1.f),z)-bias;
    I4 ix=wasm_i32x4_trunc_sat_f32x4((I4)x), iy=wasm_i32x4_trunc_sat_f32x4((I4)y);
    F4 tx=x-__builtin_convertvector(ix,F4), ty=y-__builtin_convertvector(iy,F4);
    I4 start=ix+iy*2048-2049;
    F4 a=s4_columns(shadow+start[0],z[0],ty[0]);
    F4 b=s4_columns(shadow+start[1],z[1],ty[1]);
    F4 c=s4_columns(shadow+start[2],z[2],ty[2]);
    F4 d=s4_columns(shadow+start[3],z[3],ty[3]);
    // Transpose back to one pixel per lane for the horizontal weights.
    F4 ab0=__builtin_shufflevector(a,b,0,4,1,5), ab1=__builtin_shufflevector(a,b,2,6,3,7);
    F4 cd0=__builtin_shufflevector(c,d,0,4,1,5), cd1=__builtin_shufflevector(c,d,2,6,3,7);
    F4 c0=__builtin_shufflevector(ab0,cd0,0,1,4,5), c1=__builtin_shufflevector(ab0,cd0,2,3,6,7);
    F4 c2=__builtin_shufflevector(ab1,cd1,0,1,4,5), c3=__builtin_shufflevector(ab1,cd1,2,3,6,7);
    return ((1.f-tx)*c0+c1+c2+tx*c3)*(1.f/9.f);
}

static inline I4 shade4(const float *frame,const float *shadow,const float *material,
                        F4 px,F4 py,F4 pz,float nx,float ny,float nz) {
    F4 vx=frame[16]-px, vy=frame[17]-py, vz=frame[18]-pz;
    F4 inv=1.f/s4_sqrt(s4_max(vx*vx+vy*vy+vz*vz,1e-12f));
    vx*=inv; vy*=inv; vz*=inv;
    F4 nv=s4_sat(nx*vx+ny*vy+nz*vz);
    float rough=__builtin_fminf(1.f,__builtin_fmaxf(.045f,material[5]));
    float alpha=rough*rough, a2=alpha*alpha;
    F4 view=s4_sqrt(a2+(1.f-a2)*nv*nv);
    float metal=shade_sat(material[4]), dielectric=1.f-metal;
    float dr=material[0]*dielectric, dg=material[1]*dielectric, db=material[2]*dielectric;
    float fr=.04f*dielectric+material[0]*metal;
    float fg=.04f*dielectric+material[1]*metal;
    float fb=.04f*dielectric+material[2]*metal;
    F4 multiple=2.259f*a2*nv;
    F4 cr=1.f+multiple*fr, cg=1.f+multiple*fg, cb=1.f+multiple*fb;
    F4 r=s4_splat(frame[20]*dr), g=s4_splat(frame[20]*dg), b=s4_splat(frame[20]*db);
    int lights=(int)frame[21], caster=(int)frame[22];
    for (int i=0;i<lights;i++) {
        const float *light=frame+24+8*i;
        F4 lx=s4_splat(light[0]), ly=s4_splat(light[1]), lz=s4_splat(light[2]), atten=s4_splat(1.f);
        if (light[3]>0.f) {
            lx-=px; ly-=py; lz-=pz;
            F4 dist2=lx*lx+ly*ly+lz*lz;
            F4 scale=1.f/s4_sqrt(s4_max(dist2,1e-12f));
            lx*=scale; ly*=scale; lz*=scale;
            atten=1.f/s4_max(dist2,.01f);
        }
        F4 nl=s4_sat(nx*lx+ny*ly+nz*lz);
        if (!wasm_v128_any_true((I4)nl)) continue;
        if (i==caster) {
            atten*=s4_shadow(frame,shadow,px,py,pz,nx,ny,nz);
            if (!wasm_v128_any_true((I4)atten)) continue;
        }
        F4 hx=lx+vx, hy=ly+vy, hz=lz+vz;
        F4 h=1.f/s4_sqrt(s4_max(hx*hx+hy*hy+hz*hz,1e-12f));
        hx*=h; hy*=h; hz*=h;
        F4 nh=s4_sat(nx*hx+ny*hy+nz*hz);
        F4 grazing=1.f-s4_sat(vx*hx+vy*hy+vz*hz);
        F4 g2=grazing*grazing, f=g2*g2*grazing;
        F4 d=1.f-(1.f-a2)*nh*nh;
        F4 visibility=nl*view+nv*s4_sqrt(a2+(1.f-a2)*nl*nl);
        F4 spec=(.5f*a2)/(d*d*s4_max(visibility,1e-6f));
        // The scalar path skips lanes facing away from the light. Avoid
        // propagating invalid specular terms into those lanes.
        spec=(F4)((I4)spec & (nl>0.f) & (atten>0.f));
        F4 diffuse=.96f*(1.f-f), intensity=nl*atten;
        r+=(dr*diffuse+(fr*(1.f-f)+f)*cr*spec)*light[4]*intensity;
        g+=(dg*diffuse+(fg*(1.f-f)+f)*cg*spec)*light[5]*intensity;
        b+=(db*diffuse+(fb*(1.f-f)+f)*cb*spec)*light[6]*intensity;
    }
    return (-16777216) | s4_srgb(r) | (s4_srgb(g)<<8) | (s4_srgb(b)<<16);
}

#endif
