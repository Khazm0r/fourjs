// Self-contained inputs. Keep the two original columns frozen for comparisons.
// The Three.js snippets are trusted fixtures, with T and an empty scene supplied.
export const sceneCases = [
  {
    name: 'Barbell', count: 7, times: [0],
    three: `function disc(x,r,h,color){
 const m=new T.Mesh(new T.CylinderGeometry(r,r,h),new T.MeshStandardMaterial({color,roughness:.5}))
 m.rotation.z=Math.PI/2
 m.position.x=x
 scene.add(m)
}
disc(0,.065,3,0xcccccc)
for(const i of [-1,1]){
 disc(.92*i,.5,.16,0x3366cc)
 disc(1.08*i,.43,.16,0xffcc44)
 disc(1.24*i,.36,.16,0xff5533)
}`,
    original: `+bar cylinder r=.065 h=3 rot.z=90
+a pos.x=.92 r=.5 h=.16 color=#36c
+b pos.x=1.08 r=.43 color=#fc4
+c pos.x=1.24 r=.36 color=#f53
+d ^a pos.x=-.92
+e ^b pos.x=-1.08
+f ^c pos.x=-1.24`,
    short: `+bar cylinder .065 3 rz90
+a x.92 r=.5 h=.16 #36c
+b x1.08 r=.43 #fc4
+c x1.24 r=.36 #f53
+d ^a x-.92
+e ^b x-1.08
+f ^c x-1.24`,
  },
  {
    name: 'Clock', count: 16, times: [0],
    three: `function add(g,color,x,y,z,a=0){
 const m=new T.Mesh(g,new T.MeshStandardMaterial({color,roughness:.5}))
 m.position.set(x,y,z)
 m.rotation.y=a
 scene.add(m)
}
add(new T.CylinderGeometry(2,2,.1),0x223344,0,0,0)
const mark=new T.BoxGeometry(.08,.06,.26)
for(let i=0;i<12;i++){
 const a=i*Math.PI/6
 add(mark,0xeeeeee,1.7*Math.sin(a),.08,1.7*Math.cos(a),a)
}
function hand(d,w,l,y,c){
 const a=d*Math.PI/180
 add(new T.BoxGeometry(w,.06,l),c,-l/2*Math.sin(a),y,-l/2*Math.cos(a),a)
}
hand(55,.13,1.1,.15,0xeeeeee)
hand(-60,.08,1.5,.23,0xff6644)
add(new T.CylinderGeometry(.13,.13,.3),0xffcc44,0,.15,0)`,
    original: `+dial cylinder r=2 h=.1 color=#234
+m box size=.08,.06,.26 pos.y=.08 color=#eee
circle m 12 radius=1.7 face=out
+a group rot.y=55
+a/h box size=.13,.06,1.1 pos=0,.15,-.55 color=#eee
+b group rot.y=-60
+b/l box size=.08,.06,1.5 pos=0,.23,-.75 color=#f64
+hub cylinder r=.13 h=.3 pos.y=.15 color=#fc4`,
    short: `+dial cylinder 2 .1 #234
+m box .08,.06,.26 y.08 #eee
circle m 12 1.7 out
+a group ry55
+a/h box .13,.06,1.1 @0,.15,-.55 #eee
+b group ry-60
+b/l box .08,.06,1.5 @0,.23,-.75 #f64
+hub cylinder .13 .3 y.15 #fc4`,
  },
  {
    name: 'Draughts', count: 88, times: [0],
    three: `const tile=new T.BoxGeometry(1,.12,1),piece=new T.CylinderGeometry(.39,.39,.18)
function add(g,color,x,y,z){
 const m=new T.Mesh(g,new T.MeshStandardMaterial({color,roughness:.5}))
 m.position.set(x,y,z)
 scene.add(m)
}
for(let z=0;z<8;z++)for(let x=0;x<8;x++){
 const dark=(x+z)%2
 add(tile,dark?0x335555:0xddbb88,x,0,z)
 if(dark&&(z<3||z>4))add(piece,z<3?0xee4433:0xffeedd,x,.15,z)
}`,
    original: `+u group
+u/a box size=1,.12,1 color=#db8
+b pos.x=1 color=#355
+c pos.z=1 color=#db8
+d pos.x=0 color=#355
grid u 4,4 step=2,2
+p cylinder r=.39 h=.18 pos=1,.15,0 color=#e43
grid p 4,2 step=2,2
+q ^p pos=0,.15,1
repeat q 4 step=2
+r ^p pos=0,.15,5 color=#fed
grid r 4,2 step=2,2
+s ^r pos=1,.15,6
repeat s 4 step=2`,
    short: `+tile box 1,.12,1
grid tile 8,8 palette=#db8,#355
+p cylinder .39 .18 y.15 #e43
grid p 8,3 mask=odd
+r ^p x0 z5 #fed
grid r 8,3 mask=even`,
  },
  {
    name: 'Double helix', count: 72, times: [0],
    three: `const g=new T.Group()
function add(geo,color,x){
 const m=new T.Mesh(geo,new T.MeshStandardMaterial({color,roughness:.5}))
 m.position.x=x
 g.add(m)
 return m
}
const ball=new T.SphereGeometry(.13)
add(ball,0x44ccdd,-1)
add(ball,0xff6633,1)
add(new T.CylinderGeometry(.045,.045,2),0xcccccc,0).rotation.z=Math.PI/2
for(let i=0;i<24;i++){
 const p=g.clone()
 p.position.y=.3*i
 p.rotation.y=i*Math.PI/6
 scene.add(p)
}`,
    original: `+turn group
+turn/h group
+h/q group
+q/r group
+r/l sphere r=.13 pos.x=-1 color=#4cd
+b pos.x=1 color=#f63
+r/m cylinder r=.045 h=2 rot.z=90
+q/s ^r pos.y=.3 rot.y=30
+q/t ^r pos.y=.6 rot.y=60
+h/v ^q pos.y=.9 rot.y=90
+turn/j ^h pos.y=1.8 rot.y=180
repeat turn 2 step=0,3.6,0`,
    short: `+r group
+r/l sphere .13 x-1 #4cd
+b x1 #f63
+r/m cylinder .045 2 rz90
repeat r 24 0,.3,0 30`,
  },
  {
    name: 'Sliding door', count: 5, times: [0,0.25,0.5,1,1.25,1.5,2,2.25,2.5,3,3.75,4,5.25,6,8,10.75],
    three: `function box(parent,x,y,z,w,h,d,color){
 const m=new T.Mesh(new T.BoxGeometry(w,h,d),new T.MeshStandardMaterial({color,roughness:.5}))
 m.position.set(x,y,z)
 parent.add(m)
}
box(scene,0,2.9,0,6.6,.2,.3,0x334455)
const a=new T.Group()
box(a,0,1.4,0,1.6,2.8,.12,0x4488bb)
box(a,.64,1.4,.1,.07,.7,.08,0xffcc44)
const b=a.clone()
b.scale.x=-1
scene.add(a,b)
return t=>{
 b.position.x=.8+.8*(2-Math.abs(t%4-2))
 a.position.x=-b.position.x
}`,
    original: `+rail box pos.y=2.9 size=6.6,.2,.3 color=#345
+a group
+a/p box pos.y=1.4 size=1.6,2.8,.12 color=#48b
+a/g box pos=.64,1.4,.1 size=.07,.7,.08 color=#fc4
+b ^a scale.x=-1
+left anim target=a prop=pos.x from=-.8 to=-2.4 dur=2 loop=pingpong
+right anim target=b prop=pos.x from=.8 to=2.4 dur=2 loop=pingpong`,
    short: `+rail box 6.6,.2,.3 y2.9 #345
+a group
+a/p box 1.6,2.8,.12 y1.4 #48b
+a/g box .07,.7,.08 @.64,1.4,.1 #fc4
+b ^a sx-1
+left anim a x -.8 -2.4 2 pingpong
+right anim b x .8 2.4 2 pingpong`,
  },
  {
    name: 'Billiards', count: 16, times: [0],
    three: `const g=new T.SphereGeometry(.49)
function ball(name,x,z,color){
 const m=new T.Mesh(g,new T.MeshStandardMaterial({color,roughness:.5}))
 m.position.set(x,0,z)
 m.name=name
 scene.add(m)
 return m
}
const w=ball('w',0,6,0xffffff)
let d=Infinity,id
for(let i=0;i<5;i++)for(let j=0;j<=i;j++){
 const m=ball('abcde'[i]+(j?'_'+j:''),j-i/2,-.866*i,i==2&&j==1?0x222222:0xdd3333)
 const r=w.position.distanceTo(m.position)
 if(r<d){d=r;id=m.name}
}
return [id,d,d-2*g.parameters.radius]`,
    original: `+a sphere r=.49 color=#d33
+b pos=-.5,0,-.866
repeat b 2
+c ^a pos=-1,0,-1.732
repeat c 3
+d ^a pos=-1.5,0,-2.598
repeat d 4
+e ^a pos=-2,0,-3.464
repeat e 5
=c_1 color=#222
+w ^a pos.z=6 color=white
nearest w`,
    short: `+a sphere .49 #d33
grid a 1,5 1,-.866 grow=1 rows=a,b,c,d,e
=c_1 #222
+w ^a z6 #fff
nearest w`,
  },
];
