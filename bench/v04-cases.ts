// Fixed workload and Three.js baselines for 0.4. One empty scene per case.
// The viewer (lights and framing) is external, except for the optical test.
export interface Workload {
  id: string;
  name: string;
  task: string;
  count: number;
  times?: number[];
  eye: number[];
  target: number[];
  fov: number;
  three: string;
}

export const cases: Workload[] = [
  {
    id: 'blinds', name: 'Jalousie', count: 18,
    task: '18 blue slats 0.24 apart. Tilt from 0 to 75 degrees in two seconds and back, repeating.',
    times: [0, .125, .5, 1, 1.5, 2, 2.75, 3, 3.75, 4, 4.5, 6, 8.125],
    eye: [3, 3, 8], target: [0, 2.04, 0], fov: 36,
    three: `const g=new T.BoxGeometry(4,.2,.04)
const m=new T.MeshStandardMaterial({color:0x4488bb,roughness:.5})
for(let i=0;i<18;i++){
 const slat=new T.Mesh(g,m)
 slat.position.y=i*.24
 scene.add(slat)
}
return t=>{
 const angle=(2-Math.abs(t%4-2))*75*Math.PI/360
 for(const slat of scene.children)slat.rotation.x=angle
}`,
  },
  {
    id: 'chimes', name: 'Röhrenglocken', count: 12,
    task: '12 brass tubes with aligned tops, radius 0.12. Length decreases from 3 by 0.15 per tube.',
    eye: [3.8, 2.5, 7], target: [1.925, 0, 0], fov: 30,
    three: `const m=new T.MeshStandardMaterial({color:0xffcc66,roughness:.5})
for(let i=0;i<12;i++){
 const h=3-.15*i
 const tube=new T.Mesh(new T.CylinderGeometry(.12,.12,h),m)
 tube.position.set(.35*i,(3-h)/2,0)
 scene.add(tube)
}`,
  },
  {
    id: 'storage', name: 'Hochregallager', count: 120,
    task: '6 columns, 4 levels, 5 aisles of boxes spaced by 1, 0.8, 1.2. Mark slot 117 orange, counting from 0.',
    eye: [10, 7.5, 12], target: [2.5, 1.2, 2.4], fov: 34,
    three: `const g=new T.BoxGeometry(.9,.7,1.1)
const mat=color=>new T.MeshStandardMaterial({color,roughness:.5})
const blue=mat(0x88bbee)
for(let i=0;i<120;i++){
 const p=new T.Mesh(g,i===117?mat(0xff7733):blue)
 p.position.set(i%6,Math.floor(i/6)%4*.8,Math.floor(i/24)*1.2)
 scene.add(p)
}`,
  },
  {
    id: 'sound', name: 'Lautsprecherbogen', count: 9,
    task: 'Nine upright speakers spanning a closed half-circle from +X to -X, facing the centre at radius five.',
    eye: [0, 8, 13], target: [0, 0, 2.4], fov: 36,
    three: `const g=new T.BoxGeometry(.8,1.6,.6)
const m=new T.MeshStandardMaterial({color:0x44bbaa,roughness:.5})
for(let i=0;i<9;i++){
 const a=i*Math.PI/8
 const s=new T.Mesh(g,m)
 s.position.set(5*Math.cos(a),0,5*Math.sin(a))
 s.lookAt(0,0,0)
 scene.add(s)
}`,
  },
  {
    id: 'optics', name: 'Optischer Prüfstand', count: 7,
    task: 'Seven red plates along X. Cast a ray from the centre of a perspective camera at Z=6. Report hit id, distance and point to two decimals.',
    eye: [0, 0, 6], target: [0, 0, 0], fov: 50,
    three: `const g=new T.BoxGeometry(.8,1,.1)
const m=new T.MeshStandardMaterial({color:0xff6633,roughness:.5})
for(let i=0;i<7;i++){
 const p=new T.Mesh(g,m)
 p.position.x=i-3
 p.name=i?'p_'+i:'p'
 scene.add(p)
}
const cam=new T.PerspectiveCamera(50,1.5)
cam.position.z=6
cam.updateMatrixWorld()
scene.updateMatrixWorld()
const ray=new T.Raycaster()
ray.setFromCamera(new T.Vector2(),cam)
const [h]=ray.intersectObjects(scene.children)
return [h.object.name,...[h.distance,...h.point.toArray()].map(x=>+x.toFixed(2))]`,
  },
  {
    id: 'vials', name: 'Laborflaschen', count: 8,
    task: 'Four bottles of different heights and colors. Each body rests on the floor, with its own dark cap centred on top.',
    eye: [3.8, 4, 8], target: [0, 1.25, 0], fov: 32,
    three: `const lid=new T.CylinderGeometry(.38,.38,.2)
const mat=color=>new T.MeshStandardMaterial({color,roughness:.5})
const dark=mat(0x223355)
function bottle(x,h,c){
 const b=new T.Mesh(new T.CylinderGeometry(.5,.5,h),mat(c))
 const cap=new T.Mesh(lid,dark)
 b.position.set(x,h/2,0)
 cap.position.set(x,h+.1,0)
 scene.add(b,cap)
}
bottle(-2,2,0x44ccbb)
bottle(-.7,1,0xee9955)
bottle(.7,2.5,0x5588dd)
bottle(2,1.5,0xdd5577)`,
  },
  {
    id: 'pendulum', name: 'Schwingpendel', count: 2,
    task: 'Swing a two-unit rod with a golden ball at its tip between -30 and 30 degrees around Z. Linear, one second per stroke.',
    times: [0, .25, .5, .75, 1, 1.25, 1.5, 1.75, 2, 3.75, 5, 7.2],
    eye: [1, -.4, 5], target: [0, -1.1, 0], fov: 32,
    three: `const arm=new T.Group()
function add(g,color,y){
 const p=new T.Mesh(g,new T.MeshStandardMaterial({color,roughness:.5}))
 p.position.y=y
 arm.add(p)
}
add(new T.CylinderGeometry(.04,.04,2),0xaaaaaa,-1)
add(new T.SphereGeometry(.3),0xffbb33,-2)
scene.add(arm)
return t=>arm.rotation.z=(1-2*Math.abs(t%2-1))*Math.PI/6`,
  },
  {
    id: 'levels', name: 'Pegelanzeige', count: 12,
    task: 'Twelve floor-aligned bars from an irregular sequence. Heights are 2,6,3,8,7,5,4,9,6,2,1,5.',
    eye: [10, 9, 17], target: [5.5, 4.5, 0], fov: 36,
    three: `const m=new T.MeshStandardMaterial({color:0x55ccdd,roughness:.5})
for(const [i,h] of [2,6,3,8,7,5,4,9,6,2,1,5].entries()){
 const b=new T.Mesh(new T.BoxGeometry(.8,h,.5),m)
 b.position.set(i,h/2,0)
 scene.add(b)
}`,
  },
];
