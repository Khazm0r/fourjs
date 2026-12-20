// Four samples of coverage and depth per pixel, one light evaluation per
// visible primitive/pixel. The host gives each worker a private row buffer.
#include "shade.h"
typedef unsigned u32;
typedef float F4 __attribute__((vector_size(16)));
typedef int I4 __attribute__((vector_size(16)));
#include "shade4.h"
typedef struct { F4 depth; I4 face; } Pixel;
typedef struct { float x,y,z; } V3;
typedef struct { float x,y,z,w; } Clip;
typedef struct { Clip clip; V3 p, n, light; } Vertex;

// These layouts are also checked by the packer in first-frame.ts.
typedef struct {
    const float *model, *vertices;
    const unsigned short *indices;
    Vertex *out;
    int count, triangles, mirrored;
    float low, high, shadowLow, shadowHigh;
} Item;
typedef struct {
    int width, height, count;
    Item *items;
    const float *frame;
    float *shadow;
    u32 *image;
    u32 bg;
} Job;
_Static_assert(sizeof(Vertex)==52 && sizeof(Item)==44 && sizeof(Job)==32, "frame layout");

#define S 2048
#define minf __builtin_fminf
#define maxf __builtin_fmaxf
static inline float dot(const float *m, V3 p) {
    return m[0]*p.x + m[4]*p.y + m[8]*p.z;
}
static inline V3 vector(const float *m, V3 p) {
    return (V3){dot(m,p),dot(m+1,p),dot(m+2,p)};
}
static inline V3 point(const float *m, V3 p) {
    return (V3){dot(m,p)+m[12],dot(m+1,p)+m[13],dot(m+2,p)+m[14]};
}
static inline V3 normalize(V3 v) {
    float f = 1.f / __builtin_sqrtf(maxf(1e-30f,v.x*v.x+v.y*v.y+v.z*v.z));
    return (V3){v.x*f,v.y*f,v.z*f};
}
static inline float cross2(float ax,float ay,float bx,float by) {
    return ax*by-ay*bx;
}
static inline float min3(float a,float b,float c) { return minf(a,minf(b,c)); }
static inline float max3(float a,float b,float c) { return maxf(a,maxf(b,c)); }

void project(Job *job,int begin,int end) {
    const float *g=job->frame;
    for (int i=begin;i<end;i++) {
        Item *m=job->items+i;
        const float *model=m->model;
        int joint=(int)model[3];
        const float *bones=joint ? g+104+32*(joint-1) : 0;
        float lo=job->height,hi=0.f,slo=S,shi=0.f;
        for (int k=0;k<m->count;k++) {
            const float *v=m->vertices+6*k;
            Vertex *dst=m->out+k;
            V3 p=point(model,(V3){v[0],v[1],v[2]});
            V3 n=vector(model+16,(V3){v[3],v[4],v[5]});
            if (bones) { p=point(bones,p); n=vector(bones+16,n); }
            dst->p=p;
            dst->n=n;
            V3 c=point(g,p);
            float w=dot(g+3,p)+g[15];
            // Pixel coordinates in homogeneous space. Canvas rows go down.
            dst->clip=(Clip){(c.x+w)*(.5f*job->width),(w-c.y)*(.5f*job->height),c.z,w};
            if (c.z<=0.f || w<=0.f) {lo=0;hi=job->height;}
            else {
                float y=dst->clip.y/w;
                lo=minf(lo,y);hi=maxf(hi,y);
            }
            if (job->shadow) {
                V3 s=point(g+88,p);
                s.x=(s.x+1.f)*(S/2);
                s.y=(s.y+1.f)*(S/2);
                dst->light=s;
                slo=minf(slo,s.y);shi=maxf(shi,s.y);
            }
        }
        m->low=lo;m->high=hi;m->shadowLow=slo;m->shadowHigh=shi;
    }
}

static inline int lower(float x, int limit) {return (int)maxf(0.f,minf(x,limit));}
static inline int upper(float x, int limit) {return (int)maxf(0.f,minf(__builtin_ceilf(x),limit));}

// Enclose long, thin triangles between two lines parallel to their
// longest vertical edge. Limit the inner loops to this band at row y.
// Include the entire pixel height and a rounding margin on both sides.
typedef struct { float slope, x0, x1, y; } Band;
static inline Band band(V3 a,V3 b,V3 c) {
    if (b.y<a.y) { V3 t=a;a=b;b=t; }
    if (c.y<a.y) { V3 t=a;a=c;c=t; }
    if (b.y>c.y) { V3 t=b;b=c;c=t; }
    float slope=(c.x-a.x)/(c.y-a.y);
    float other=b.x-slope*(b.y-a.y);
    float pad=1.f+1e-5f*(max3(__builtin_fabsf(a.x),__builtin_fabsf(b.x),__builtin_fabsf(c.x))
                       +__builtin_fabsf(slope)*(1.f+maxf(__builtin_fabsf(a.y),__builtin_fabsf(c.y))));
    return (Band){slope,minf(a.x,other)+minf(slope,0.f)-pad,
                  maxf(a.x,other)+maxf(slope,0.f)+pad,a.y};
}

// Orthographic shadow pass, both windings, with polygon offset.
void shadowRows(Job *job,int y0,int y1) {
    float *map=job->shadow;
    for (int k=y0*S;k<y1*S;k++) map[k]=1.f;
    for (int i=0;i<job->count;i++) {
        const Item *m=job->items+i;
        if (m->shadowLow>=y1 || m->shadowHigh<y0) continue;
        for (int k=0;k<m->triangles;k++) {
            const unsigned short *ix=m->indices+3*k;
            V3 a=m->out[ix[0]].light,b=m->out[ix[1]].light,c=m->out[ix[2]].light;
            float top=min3(a.y,b.y,c.y),bottom=max3(a.y,b.y,c.y);
            if (top>=y1 || bottom<y0) continue;
            int x0=lower(min3(a.x,b.x,c.x),S),x1=upper(max3(a.x,b.x,c.x),S);
            if (x1<=x0) continue;
            int first=lower(maxf(top,y0),y1),last=upper(bottom,y1);
            float bx=b.x-a.x,by=b.y-a.y,cx=c.x-a.x,cy=c.y-a.y;
            float det=cross2(bx,by,cx,cy);
            if (__builtin_fabsf(det)<1e-8f) continue;
            float inv=1.f/det;
            float dx=((b.z-a.z)*cy-(c.z-a.z)*by)*inv;
            float dy=((c.z-a.z)*bx-(b.z-a.z)*cx)*inv;
            float bias=2.f*maxf(__builtin_fabsf(dx),__builtin_fabsf(dy))+1.2e-7f;
            int narrow=x1-x0>32 && bottom-top>4.f;
            Band span;
            if (narrow) span=band(a,b,c);
            // Work on aligned groups of four depth texels. The edge tests
            // also mask out lanes just outside the original bounding box.
            for (int y=first;y<last;y++) {
                float wy=y+.5f-a.y;
                int left=x0,right=x1;
                if (narrow) {
                    float shift=(y-span.y)*span.slope;
                    left=lower(maxf(x0,span.x0+shift),x1);
                    right=upper(span.x1+shift,x1);
                }
                for (int x=left&~3;x<right;x+=4) {
                    F4 wx=(F4){.5f,1.5f,2.5f,3.5f}+((float)x-a.x);
                    F4 u=(wx*cy-wy*cx)*inv;
                    F4 v=(wy*bx-wx*by)*inv;
                    F4 z=a.z+wx*dx+wy*dy+bias;
                    F4 *dst=(F4 *)(map+y*S+x);
                    I4 take=(u>=0.f)&(v>=0.f)&((u+v)<=1.f)&(z>=0.f)&(z<*dst);
                    *dst=(F4)(((I4)z&take)|((I4)*dst&~take));
                }
            }
        }
    }
}

static inline V3 divide(Clip q) {
    float iw=1.f/q.w;
    return (V3){q.x*iw,q.y*iw,iw};
}

// D3D 4x sample locations. Reciprocal w increases towards the eye.
static void cover(Pixel *rows,int width,int y0,int y1,V3 a,V3 b,V3 c,int index,int reverse) {
    float top=min3(a.y,b.y,c.y),bottom=max3(a.y,b.y,c.y);
    if (top>=y1 || bottom<y0) return;
    float bx=b.x-a.x,by=b.y-a.y,cx=c.x-a.x,cy=c.y-a.y;
    float det=cross2(bx,by,cx,cy);
    if (reverse ? det<=1e-8f : det>=-1e-8f) return;
    int x0=lower(min3(a.x,b.x,c.x),width),x1=upper(max3(a.x,b.x,c.x),width);
    if (x1<=x0) return;
    int first=lower(maxf(top,y0),y1),last=upper(bottom,y1);
    float inv=1.f/det;
    F4 ox=(F4){.375f,.875f,.125f,.625f}-a.x;
    F4 oy=(F4){.125f,.375f,.625f,.875f}-a.y;
    int narrow=x1-x0>16 && bottom-top>4.f;
    Band span;
    if (narrow) span=band(a,b,c);
    for (int y=first;y<last;y++) {
        Pixel *row=rows+(y-y0)*width;
        F4 wy=oy+(float)y;
        int left=x0,right=x1;
        if (narrow) {
            float shift=(y-span.y)*span.slope;
            left=lower(maxf(x0,span.x0+shift),x1);
            right=upper(span.x1+shift,x1);
        }
        for (int x=left;x<right;x++) {
            F4 wx=ox+(float)x;
            F4 u=(wx*cy-wy*cx)*inv;
            F4 v=(wy*bx-wx*by)*inv;
            F4 z=a.z+u*(b.z-a.z)+v*(c.z-a.z);
            I4 take=(u>=0.f)&(v>=0.f)&((u+v)<=1.f)&(z>row[x].depth);
            row[x].depth=(F4)(((I4)z&take)|((I4)row[x].depth&~take));
            row[x].face=(index&take)|(row[x].face&~take);
        }
    }
}

// Sutherland-Hodgman in homogeneous space for faces crossing near or far.
// The original face remains the interpolation reference after clipping.
static int clipPlane(const Clip *src,Clip *out,int n,int far) {
    int size=0;
    Clip a=src[n-1];
    float da=far ? a.w-a.z : a.z;
    for (int i=0;i<n;i++) {
        Clip b=src[i];
        float db=far ? b.w-b.z : b.z;
        if ((da<0.f)!=(db<0.f)) {
            float t=da/(da-db);
            out[size++]=(Clip){a.x+(b.x-a.x)*t,a.y+(b.y-a.y)*t,
                              a.z+(b.z-a.z)*t,a.w+(b.w-a.w)*t};
        }
        if (db>=0.f) out[size++]=b;
        a=b; da=db;
    }
    return size;
}

static void visibility(const Job *job,Pixel *buf,int y0,int y1) {
    const int width=job->width;
    __builtin_memset(buf,0,(y1-y0)*width*sizeof(Pixel));
    for (int i=0;i<job->count;i++) {
        const Item *m=job->items+i;
        if (m->low>=y1 || m->high<y0) continue;
        for (int k=0;k<m->triangles;k++) {
            const unsigned short *ix=m->indices+3*k;
            Clip a=m->out[ix[0]].clip,b=m->out[ix[1]].clip,c=m->out[ix[2]].clip;
            int face=((i+1)<<10)|k;
            if (min3(a.z,b.z,c.z)>=0.f && min3(a.w-a.z,b.w-b.z,c.w-c.z)>=0.f) {
                cover(buf,width,y0,y1,divide(a),divide(b),divide(c),face,m->mirrored);
            } else {
                Clip p[6]={a,b,c}, t[6];
                int n=clipPlane(p,t,3,0);
                if (n<3) continue;
                n=clipPlane(t,p,n,1);
                for (int j=2;j<n;j++)
                    cover(buf,width,y0,y1,divide(p[0]),divide(p[j-1]),divide(p[j]),face,m->mirrored);
            }
        }
    }
}
// Perspective-correct weights from the three homogeneous edge equations.
// Taking cofactors before the divide also handles a vertex behind the eye.
static inline V3 blend(V3 a,V3 b,V3 c,float u,float v) {
    return (V3){a.x+u*(b.x-a.x)+v*(c.x-a.x),a.y+u*(b.y-a.y)+v*(c.y-a.y),
                a.z+u*(b.z-a.z)+v*(c.z-a.z)};
}
static inline V3 weights(Clip a,Clip b,Clip c,float x,float y) {
    float ax=a.x-a.w*x,ay=a.y-a.w*y,bx=b.x-b.w*x,by=b.y-b.w*y,cx=c.x-c.w*x,cy=c.y-c.w*y;
    float t=cross2(bx,by,cx,cy),u=cross2(cx,cy,ax,ay),v=cross2(ax,ay,bx,by);
    // Coverage at a subsample does not guarantee a finite intersection
    // at the pixel centre or on the neighbouring derivative ray.
    float sum=t+u+v;
    float magnitude=__builtin_fabsf(t)+__builtin_fabsf(u)+__builtin_fabsf(v);
    if (__builtin_fabsf(sum)<=1e-7f*magnitude) return (V3){1.f/3,1.f/3,0};
    float d=1.f/sum;
    return (V3){u*d,v*d,0};
}
static inline float variation(V3 a,V3 b) {
    return max3(__builtin_fabsf(a.x-b.x),__builtin_fabsf(a.y-b.y),__builtin_fabsf(a.z-b.z));
}
static u32 fragment(const Job *job,int index,int x,int y) {
    if (!index) return job->bg;
    const Item *m=job->items+(index>>10)-1;
    const unsigned short *ix=m->indices+3*(index&1023);
    const Vertex *a=m->out+ix[0],*b=m->out+ix[1],*c=m->out+ix[2];
    V3 uv=weights(a->clip,b->clip,c->clip,x+.5f,y+.5f);
    V3 p=blend(a->p,b->p,c->p,uv.x,uv.y);
    V3 n=normalize(blend(a->n,b->n,c->n,uv.x,uv.y));
    float dn=0.f;
    if (variation(a->n,b->n)+variation(a->n,c->n)>0.f) {
        V3 dx=weights(a->clip,b->clip,c->clip,(x^1)+.5f,y+.5f);
        V3 dy=weights(a->clip,b->clip,c->clip,x+.5f,(y^1)+.5f);
        dn=maxf(variation(n,normalize(blend(a->n,b->n,c->n,dx.x,dx.y))),
                variation(n,normalize(blend(a->n,b->n,c->n,dy.x,dy.y))));
    }
    return shade(job->frame,job->shadow,m->model+32,p.x,p.y,p.z,n.x,n.y,n.z,dn);
}

static u32 resolveEdge(const Job *job,I4 ids,int x,int y) {
    u32 colors[4],rb=0,g=0;
    for (int i=0;i<4;i++) {
        int j=0;
        while (j<i && ids[j]!=ids[i]) j++;
        u32 v=colors[i]=j<i ? colors[j] : fragment(job,ids[i],x,y);
        rb+=v&0xff00ff; g+=v&0xff00;
    }
    return 0xff000000|(((rb+0x20002)>>2)&0xff00ff)|(((g+0x200)>>2)&0xff00);
}

// Shade runs of four pixels on a single flat triangle in parallel.
static int flat4(const Job *job,const Pixel *buf,int index,int x,int y,u32 *out) {
    I4 all=(buf[1].face==index)&(buf[2].face==index)&(buf[3].face==index);
    if (!wasm_i32x4_all_true(all)) return 0;
    const Item *m=job->items+(index>>10)-1;
    const unsigned short *ix=m->indices+3*(index&1023);
    const Vertex *a=m->out+ix[0],*b=m->out+ix[1],*c=m->out+ix[2];
    if (variation(a->n,b->n)+variation(a->n,c->n)>0.f) return 0;
    F4 sx=(F4){.5f,1.5f,2.5f,3.5f}+(float)x;
    float sy=y+.5f;
    F4 ax=a->clip.x-a->clip.w*sx,bx=b->clip.x-b->clip.w*sx,cx=c->clip.x-c->clip.w*sx;
    float ay=a->clip.y-a->clip.w*sy,by=b->clip.y-b->clip.w*sy,cy=c->clip.y-c->clip.w*sy;
    F4 t=bx*cy-cx*by,u=cx*ay-ax*cy,v=ax*by-bx*ay;
    F4 sum=t+u+v;
    F4 mag=__builtin_elementwise_abs(t)+__builtin_elementwise_abs(u)+__builtin_elementwise_abs(v);
    if (wasm_v128_any_true(__builtin_elementwise_abs(sum)<=1e-7f*mag)) return 0;
    F4 d=1.f/sum;
    u*=d;v*=d;
    F4 px=a->p.x+u*(b->p.x-a->p.x)+v*(c->p.x-a->p.x);
    F4 py=a->p.y+u*(b->p.y-a->p.y)+v*(c->p.y-a->p.y);
    F4 pz=a->p.z+u*(b->p.z-a->p.z)+v*(c->p.z-a->p.z);
    V3 n=normalize(a->n);
    wasm_v128_store(out,shade4(job->frame,job->shadow,m->model+32,px,py,pz,n.x,n.y,n.z));
    return 1;
}

void drawRows(Job *job,Pixel *buf,int y0,int y1) {
    visibility(job,buf,y0,y1);
    for (int y=y0;y<y1;y++) {
        u32 *out=job->image+y*job->width;
        for (int x=0;x<job->width;x++) {
            I4 f=buf->face;
            if (wasm_i32x4_all_true(f==f[0])) {
                if (f[0] && x+4<=job->width && flat4(job,buf,f[0],x,y,out+x)) {buf+=4;x+=3;continue;}
                out[x]=fragment(job,f[0],x,y);
            } else out[x]=resolveEdge(job,f,x,y);
            buf++;
        }
    }
}
