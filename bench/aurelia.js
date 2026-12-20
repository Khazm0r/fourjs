export function createClock(T,aspect=1.5){
 const scene=new T.Scene(),camera=new T.PerspectiveCamera(26.9,aspect,.1,1000)
 camera.position.set(7.8,12.35,26)
 camera.lookAt(0,4.93,0)
 scene.background=new T.Color(0x101925)
 const pi=Math.PI,d=pi/180
 scene.add(new T.AmbientLight(0xffffff,.205*pi))
 function sun(x,y,z,c,i){
  const light=new T.DirectionalLight(c,i*pi)
  light.position.set(x,y,z).normalize().multiplyScalar(260)
  light.target.position.set(0,5.44,.2823)
  light.position.add(light.target.position)
  scene.add(light,light.target)
  return light
 }
 const key=sun(-5,8,5,0xffe2bd,1.04)
 key.castShadow=true
 key.shadow.mapSize.set(2048,2048)
 key.shadow.normalBias=.0186
 key.shadow.bias=-.000034
 const r=9.501
 Object.assign(key.shadow.camera,{left:-r,right:r,top:r,bottom:-r,near:.01,far:269.51})
 key.shadow.camera.updateProjectionMatrix()
 sun(4,2,3,0x99c5ff,.44)
 sun(2,4,-5,0xffebc5,1.04)
 function point(x,y,z,c,i){
  const light=new T.PointLight(c,i*pi)
  light.position.set(x,y,z)
  scene.add(light)
 }
 point(-10,6,-29,0x60bfff,540)
 point(3,3,4,0xffab58,2.7)

 const box=new T.BoxGeometry(),cyl=new T.CylinderGeometry(1,1,1,32)
 const ball=new T.SphereGeometry(1,32,16),cone=new T.ConeGeometry(1,1,32)
 const plane=new T.PlaneGeometry().rotateX(-pi/2)
 const root={object:scene,matrix:new T.Matrix4()},batches=new Map(),tracks=[]
 const mat=(x=0,y=0,z=0,rx=0,ry=0,rz=0,sx=1,sy=1,sz=1)=>
  new T.Matrix4().makeRotationFromEuler(new T.Euler(rx*d,ry*d,rz*d))
   .scale(new T.Vector3(sx,sy,sz)).setPosition(x,y,z)
 const G=(p,...args)=>({object:p.object,matrix:p.matrix.clone().multiply(mat(...args))})
 function spin(p,from,period,tilt=0){
  const mount=new T.Group(),pivot=new T.Group()
  mount.matrixAutoUpdate=false
  mount.matrix.copy(p.matrix)
  p.object.add(mount)
  mount.add(pivot)
  pivot.rotation.z=tilt*d
  tracks.push(t=>pivot.rotation.y=(from+360*(t%Math.abs(period))/period)*d)
  return {object:pivot,matrix:new T.Matrix4()}
 }
 function part(p,g,c,m,metal=0,rough=.5){
  const k=[p.object.id,g.id,metal,rough].join('/')
  if(!batches.has(k))batches.set(k,{parent:p.object,g,metal,rough,items:[]})
  batches.get(k).items.push([m.premultiply(p.matrix),c])
 }
 const B=(p,w,h,l,c,x=0,y=0,z=0,ry=0,rz=0,m=0)=>part(p,box,c,mat(x,y,z,0,ry,rz,w,h,l),m)
 const C=(p,r,h,c,y=0,m=0,sz=1,x=0,z=0)=>part(p,cyl,c,mat(x,y,z,0,0,0,r,h,r*sz),m)
 const S=(p,r,c,x=0,y=0,z=0,sy=1,a=.5,m=0)=>part(p,ball,c,mat(x,y,z,0,0,0,r,r*sy,r),m,a)
 const K=(p,r,h,c,y,z=0,rx=0)=>part(p,cone,c,mat(0,y,z,rx,0,0,r,h,r))
 function layers(p,y,rows){
  for(const [r,h,c,m,sz] of rows){
   C(p,r,h,c,y+h/2,m,sz)
   y+=h
  }
  return y
 }
 function radial(p,n,draw,start=0){
  for(let i=0;i<n;i++)draw(G(p,0,0,0,0,start+i*360/n))
 }
 function ring(p,n,r,y,draw,half=false,face=true){
  for(let i=0;i<n;i++){
   const a=half?180+180*i/(n-1):360*i/n
   draw(G(p,r*Math.cos(a*d),y,r*Math.sin(a*d),0,face?90-a:0))
  }
 }

 part(root,plane,0x101a2d,mat(0,0,0,0,0,0,1200,1,1200),0,.28)
 for(const x of [-5.8,0,5.8])for(const z of [-1.08,1.08]){
  const p=G(root,x,0,z)
  layers(p,0,[[.45,.09,0x9d5a28],[.39,.08,0xf2c272,.48]])
  S(p,.36,0x193345,0,.3608,0,.53)
  C(p,.36,.09,0xe2a35a,.5966)
 }
 for(const [w,h,l,c,y,m] of [
  [13.9,.18,3.35,0x152334,.73],[13.8,.07,3.33,0xebba6d,.85,.5],
  [13.6,.37,3.15,0x18354a,1.07],[13.82,.08,3.22,0x995028,1.29],
  [13.87,.09,3.28,0xffcf78,1.375,.53],[13.6,.12,3.1,0x203d54,1.48],
  [13.15,.02,3.17,0xcf8940,.946],[13.15,.02,3.17,0xcf8940,1.19]
 ])B(root,w,h,l,c,0,y,0,0,0,m)
 for(let i=0;i<43;i++){
  const p=G(root,-6.3+i*.3,1.065,1.59)
  B(p,.135,.135,.041,0xd69446,0,0,0,0,45)
  S(p,.041,0xffdb86,0,0,.026)
 }
 for(const x of [-6.62,6.62])for(let i=0;i<10;i++){
  const p=G(root,x,1.07,-1.35+i*.3)
  B(p,.4,.24,.094,0x90552e)
  for(const x of [-.2,.2])S(p,.05,0xffce75,x)
 }
 layers(root,1.54,[[2.67,.14,0x9a5e28,0,.49],[2.61,.16,0xf1c778,0,.48],[2.54,.23,0x13273c,0,.47]])
 B(root,3.92,.75,1.94,0x172c41,0,2.14)
 const f=G(root,0,4.58,0,90)
 C(f,3.1,1.9,0x122338)
 C(f,3.14,.17,0xbd7d3e,-.88)
 radial(f,96,p=>{
  B(p,.106,1.5,.094,0x336073,0,0,-3.1)
  B(p,.068,.7,.06,0xba7c37,0,0,-3.156)
 })
 layers(f,.84,[
  [3.21,.13,0x9d592a],[3.23,.07,0xeabc72,.42],[3.18,.12,0x132536],
  [3.11,.04,0xd69544],[3.06,.06,0x226070],[2.89,.045,0xedc17a,.44],
  [2.82,.05,0x182e47],[2.565,.022,0xdc9953],[2.516,.025,0xf5dfb2],
  [1.897,.021,0x995736],[1.862,.022,0xffcc72],[1.805,.022,0x102236],
  [1.64,.02,0x194358],[1.605,.016,0x0d2339]
 ])
 ring(f,144,2.986,1.265,p=>S(p,.047,0xffd487),false,false)
 radial(f,12,p=>{
  C(p,.105,.075,0xad6d36,1.28,0,1,0,-2.99)
  C(p,.083,.09,0xffd280,1.3,0,1,0,-2.99)
  B(p,.018,.012,.126,0x4f3425,0,1.349,-2.99,30)
  B(p,.091,.038,.202,0xffbd51,0,1.387,-2.682)
  B(p,.047,.016,.12,0xb06931,0,1.41,-2.682)
 })
 radial(f,60,p=>B(p,.026,.026,.13,0xeaca96,0,1.368,-2.682))
 ring(f,72,1.721,1.51,p=>S(p,.024,0xd6a863),false,false)

 const ink=0x192333
 const romans=['XII','I','II','III','IV','V','VI','VII','VIII','IX','X','XI']
 const offsets=[[-.145,.066,.197],[0],[-.074,.074],[-.145,0,.145],[-.16,.059],[0],
  [-.059,.16],[-.122,.096,.228],[-.196,.024,.158,.292],[-.159,.068],[0],[-.105,.104]]
 romans.forEach((s,i)=>{
  const dial=G(f,0,1.411,0,0,-30*i)
  for(let j=0;j<s.length;j++){
   const p=G(dial,offsets[i][j],0,-2.2)
   if(s[j]==='I'){
    B(p,.049,.024,.4,ink)
    for(const z of [-.188,.188])B(p,.104,.024,.037,ink,0,0,z)
   }else if(s[j]==='V'){
    B(p,.054,.023,.42,ink,-.056,0,0,16)
    B(p,.045,.023,.42,ink,.056,0,0,-16)
   }else{
    B(p,.05,.023,.45,ink,0,0,0,30)
    B(p,.049,.023,.45,ink,0,0,0,-30)
   }
  }
 })
 radial(f,8,p=>{
  K(p,.128,1.18,0xe3a459,1.535,-.89,-90)
  K(p,.072,1.1,0xffde8a,1.602,-.89,-90)
  S(p,.039,0xfbd477,0,1.535,-1.487)
 })
 radial(f,8,p=>{
  K(p,.061,.79,0x4d9d9a,1.54,-.83,-90)
  B(p,.113,.055,.113,0xffd477,0,1.54,-1.389,45)
 },22.5)
 radial(f,16,p=>{
  S(p,.024,0xf4da92,0,1.535,-1.26)
  S(p,.021,0xd6af6b,0,1.535,-1.43)
  S(p,.017,0xfff3da,0,1.535,-1.02)
 },11.25)
 const sub=G(f,0,1.66,1.04)
 C(sub,.48,.08,0xb97738)
 C(sub,.442,.027,0xffd37f,.051)
 C(sub,.405,.02,0x124a55,.07)
 radial(sub,24,p=>B(p,.017,.012,.071,0xffe4a0,0,.088,-.334))
 const pointer=spin(G(sub,0,.132),-38,-12)
 B(pointer,.035,.024,.34,0xfcd780,0,0,-.113)
 S(pointer,.073,0xce6940)
 layers(f,1.49,[[.45,.126,0xad682e],[.39,.058,0xe4b46e],[.321,.044,0x102536],[.261,.051,0x409190]])
 const h=spin(G(f,0,1.866),54.2,-43200)
 B(h,.172,.048,1.36,0xdb9844,0,0,-.57)
 B(h,.089,.024,1.187,0x182d46,0,.033,-.59)
 B(h,.269,.055,.269,0xf8c770,0,0,-1.414,45)
 K(h,.127,.357,0xffdc8a,0,-1.631,-90)
 S(h,.09,0x17aeb7,0,.021,-1.416,.49)
 const min=spin(G(f,0,1.958),-69.6,-3600)
 B(min,.114,.047,2.21,0xffd786,0,0,-.875)
 B(min,.048,.02,1.889,0x18314b,0,.03,-.924)
 K(min,.103,.475,0xffca70,0,-2.147,-90)
 S(min,.135,0xffce75,0,0,-1.953,.36)
 S(min,.076,0x1b4764,0,.051,-1.953,.34)
 const sec=spin(G(f,0,2.057),-216,-60)
 B(sec,.031,.027,3.28,0xe55037,0,0,-1.024)
 C(sec,.14,.04,0xd63322,0,0,1,0,.565)
 C(sec,.076,.029,0xffba67,.03,0,1,0,.565)
 layers(f,1.78,[[.161,.31,0xbe7433],[.17,.052,0xf5cd80]])
 S(f,.113,0x0c8b93,0,2.2098,0,.6,.24)

 function gear(p,x,z,small){
  const g=spin(G(p,x,0,z,0,0,0,small?.5:1,1,small?.5:1),small?11:0,small?-12:24)
  radial(g,6,a=>{
   B(a,.122,.104,.609,0xdb9040,0,0,-.47,0,0,.42)
   B(a,.057,.024,.56,0xffe19a,0,.062,-.448)
   C(a,.056,.211,0xe9b65b,0,0,1,0,-.695)
   C(a,.028,.037,0x143a53,.112,0,1,0,-.695)
  })
  layers(g,-.434,[[.128,.352,0x75452a],[.255,.193,0xbe7236],[.214,.036,0xf4be64],[.151,.069,0x17384c],[.092,.039,0xf8da8e]])
  B(g,.123,.013,.026,0x654127,0,.2615)
  if(small)radial(g,12,a=>{
   B(a,.186,.185,.236,0xffc465,0,0,-.865,0,0,.42)
   B(a,.413,.174,.15,0xdc8841,0,0,-.669,0,0,.42)
   B(a,.373,.02,.05,0xffcb71,0,.091,-.687)
  })
  else radial(g,24,a=>{
   B(a,.096,.185,.137,0xebae58,0,0,-.865,0,0,.42)
   B(a,.218,.174,.116,0xdb9040,0,0,-.756,0,0,.42)
   B(a,.204,.02,.031,0xffe291,0,.091,-.765)
  })
 }
 for(const x of [-4.715,4.715]){
  const w=G(root,x,1.54)
  layers(w,0,[[1.87,.12,0xaf622c,0,.711],[1.78,.08,0xebbe72,0,.7],[1.657,.16,0x123045,0,.68]])
  B(w,2.68,3.32,.96,0x102438,0,1.91,-.21)
  C(G(w,0,3.57,-.21,90),1.34,.96,0x102438)
  B(w,2.3,3.28,.08,0x215168,0,1.98,.286)
  C(G(w,0,3.62,.286,90),1.15,.08,0x215168)
  for(const a of [-.94,.94])B(w,.038,3.42,.015,0xd59648,a,2.053,.33)
  for(let i=0;i<13;i++)B(w,.045,3.39,.012,0x103446,-.84+i*.14,2.045,.33)
  for(const a of [-1.232,1.232]){
   const p=G(w,a,.36,.514)
   layers(p,0,[[.329,.1,0xedc873],[.283,.128,0x99562f],[.217,.099,0xfebf64],[.188,2.67,0x153246],
    [.214,.063,0xf8c65c],[.245,.089,0xbf7a37],[.292,.079,0xfbd07a],[.321,.095,0x102b41],[.302,.087,0xdb9246]])
   S(p,.208,0x33acaa,0,3.618)
   K(p,.122,.34,0xffcf74,3.996)
   ring(p,12,.19,1.67,q=>C(q,.024,2.54,0xcc8a42),false,false)
   for(const y of [.424,2.9])C(p,.21,.032,0xffce79,y)
  }
  const hood=G(w,0,3.55,.635,90)
  ring(hood,43,1.28,0,p=>B(p,.115,.22,.116,0xdb9645),true)
  ring(hood,29,1.28,.132,p=>S(p,.045,0xffce74),true,false)
  const seal=G(hood,0,0,-.434,0,0,0,.73,1,.73)
  C(seal,.655,.101,0xb37436)
  C(seal,.592,.058,0xeabe71,.07)
  C(seal,.542,.035,0x162941,.115)
  radial(seal,16,p=>K(p,.066,.249,0xe3a757,.145,-.371,-90))
  S(seal,.251,0x40bfc6,0,.157,0,.57,.22)
  layers(w,4.882,[[.298,.145,0xc18240],[.242,.056,0xf4c368]])
  S(w,.209,0x163853,0,5.292)
  C(w,.113,.088,0xdc8644,5.545)
  K(w,.094,.309,0xffe495,5.7435)
  const mech=G(w,0,2.032,.748,90)
  gear(mech,0,0,false)
  gear(mech,-.48,1.23,true)
  gear(mech,.48,-1.23,true)
 }
 layers(root,7.485,[[.91,.212,0x9e5e2c],[.829,.073,0xffcf77],[.66,.114,0x17364b],[.47,.088,0xdc8841]])
 const sky=G(root,0,9.01),outer=G(sky,0,0,0,90)
 ring(outer,60,1.314,0,p=>B(p,.162,.152,.108,0xe8ad61,0,0,0,0,0,.42))
 ring(outer,30,1.314,.096,p=>S(p,.047,0xffe39a),false,false)
 const pole=spin(sky,0,112,-22)
 C(pole,.049,2.934,0xdc963f)
 for(const y of [-1.47,1.47])S(pole,.127,0xffc97a,0,y)
 S(pole,.783,0x107690,0,0,0,1,.29,.24)
 C(pole,.79,.055,0xfbc267)
 for(const sign of [-1,1]){
  C(pole,.696,.033,0xf1b553,sign*.387)
  C(pole,.428,.046,0xe0a351,sign*.662)
 }
 for(let i=0;i<6;i++)ring(G(G(pole,0,0,0,0,30*i),0,0,0,90),32,.785,0,p=>B(p,.158,.018,.012,0xebac4c))
 const orbit=spin(pole,-11,22)
 ring(orbit,48,1.66,0,p=>B(p,.227,.077,.075,0xeeaf5b))
 ring(orbit,48,1.449,0,p=>B(p,.196,.036,.039,0xcd7533))
 radial(orbit,12,p=>{
  B(p,.051,.056,.231,0xe6a650,0,0,-1.558)
  S(p,.053,0xffdb77,0,0,-1.66)
 })
 S(orbit,.266,0xf48636,1.66,0,0,1,.32)
 C(orbit,.27,.034,0xffe495,0,0,1,1.66)
 S(orbit,.181,0xffdfa7,-1.66)
 C(sky,.181,.081,0xd0863e,1.3505)
 S(sky,.143,0xffcf74,0,1.534)
 K(sky,.071,.193,0xffc768,1.7735)

 const materials=new Map()
 for(const {parent,g,metal,rough,items} of batches.values()){
  const key=metal+'/'+rough
  if(!materials.has(key))materials.set(key,new T.MeshStandardMaterial({metalness:metal,roughness:rough}))
  const mesh=new T.InstancedMesh(g,materials.get(key),items.length)
  items.forEach(([m,c],i)=>{
   mesh.setMatrixAt(i,m)
   mesh.setColorAt(i,new T.Color(c))
  })
  mesh.castShadow=mesh.receiveShadow=true
  parent.add(mesh)
 }
 function update(t){for(const track of tracks)track(t)}
 update(0)
 return {scene,camera,update}
}
