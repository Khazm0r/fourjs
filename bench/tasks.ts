// The same jobs written twice: as four.js commands and as the three.js code an
// agent would send to a running page. Both sides assume a live host: four.js has
// a Scene, three.js has `THREE`, `scene`, `camera` and `renderer` in scope. Renderer
// setup and resize handling are left out on both sides. A render loop is counted
// only where the job is about motion, because three.js needs one for that.
//
// The three.js code is written compactly on purpose (shared materials, loops,
// no comments). Padding it would make four.js look better than it is.

export interface Task {
  name: string;
  what: string;
  /** Start from an empty scene. Otherwise the task continues on the previous one. */
  fresh: boolean;
  four: string;
  three: string;
  /**
   * 'build'  compare the world bounds of both scenes afterwards.
   * 'reply'  the answer is the point: count reply tokens too. For three.js the last
   *          statement is an expression whose value is the reply.
   */
  kind: 'build' | 'reply';
}

export const TASKS: Task[] = [
  {
    name: 'table',
    what: 'A table: a top and four legs.',
    fresh: true,
    kind: 'build',
    four: `+top box pos=0,.75,0 size=1.6,.1,.9 color=brown
+l1 box pos=-.7,.35,-.35 size=.1,.7,.1 color=brown
+l2 pos.x=.7
+l3 pos=-.7,.35,.35
+l4 pos.x=.7`,
    three: `const wood = new THREE.MeshStandardMaterial({ color: 0x885533 });
const top = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.1, 0.9), wood);
top.position.set(0, 0.75, 0);
top.name = 'top';
scene.add(top);
const legGeo = new THREE.BoxGeometry(0.1, 0.7, 0.1);
[[-0.7, -0.35], [0.7, -0.35], [-0.7, 0.35], [0.7, 0.35]].forEach(([x, z], i) => {
  const leg = new THREE.Mesh(legGeo, wood);
  leg.position.set(x, 0.35, z);
  leg.name = 'l' + (i + 1);
  scene.add(leg);
});`,
  },
  {
    name: 'street',
    what: 'Ground, five houses in a row, a sun, a warm point light, camera and background.',
    fresh: true,
    kind: 'build',
    four: `+floor plane size=20 color=#444 rough=.9
+h1 box pos=-4,.5,0 size=1.2,1,1.2 color=#c66
+h2 pos=-2,.75,0 size.y=1.5 color=#6a6
+h3 pos=0,1,0 size.y=2 color=#66c
+h4 ^h2 pos.x=2 color=#cc6
+h5 ^h1 pos.x=4 color=#6cc
+sun light intensity=1.5
+lamp light kind=point pos=0,3,2 color=#fa0 intensity=5
+cam camera pos=8,5,10 target=0,1,0 fov=40
=scene cam=cam bg=#124`,
    three: `const floor = new THREE.Mesh(
  new THREE.PlaneGeometry(20, 20),
  new THREE.MeshStandardMaterial({ color: 0x444444, roughness: 0.9 }),
);
floor.rotation.x = -Math.PI / 2;
floor.name = 'floor';
scene.add(floor);
const heights = [1, 1.5, 2, 1.5, 1];
const colors = [0xcc6666, 0x66aa66, 0x6666cc, 0xcccc66, 0x66cccc];
heights.forEach((h, i) => {
  const house = new THREE.Mesh(
    new THREE.BoxGeometry(1.2, h, 1.2),
    new THREE.MeshStandardMaterial({ color: colors[i] }),
  );
  house.position.set(-4 + i * 2, h / 2, 0);
  house.name = 'h' + (i + 1);
  scene.add(house);
});
const sun = new THREE.DirectionalLight(0xffffff, 1.5);
sun.position.set(1, 2, 1);
sun.name = 'sun';
scene.add(sun);
const lamp = new THREE.PointLight(0xffaa00, 5);
lamp.position.set(0, 3, 2);
lamp.name = 'lamp';
scene.add(lamp);
camera.position.set(8, 5, 10);
camera.lookAt(0, 1, 0);
camera.fov = 40;
camera.updateProjectionMatrix();
scene.background = new THREE.Color(0x112244);`,
  },
  {
    name: 'car',
    what: 'A car as a group: body, cabin, four wheels, placed and turned as one.',
    fresh: true,
    kind: 'build',
    four: `+car group pos=2,0,1 rot=0,30,0
+car/body box pos.y=.5 size=2,.5,1 color=red rough=.3
+car/cabin box pos=-.2,.95,0 size=1,.4,.9 color=#ddd
+car/w1 cylinder pos=-.7,.25,.5 rot.x=90 r=.25 h=.2 color=black
+w2 pos.x=.7
+w3 pos=-.7,.25,-.5
+w4 pos.x=.7`,
    three: `const car = new THREE.Group();
car.position.set(2, 0, 1);
car.rotation.y = Math.PI / 6;
car.name = 'car';
scene.add(car);
const body = new THREE.Mesh(
  new THREE.BoxGeometry(2, 0.5, 1),
  new THREE.MeshStandardMaterial({ color: 0xff0000, roughness: 0.3 }),
);
body.position.y = 0.5;
body.name = 'body';
const cabin = new THREE.Mesh(
  new THREE.BoxGeometry(1, 0.4, 0.9),
  new THREE.MeshStandardMaterial({ color: 0xdddddd }),
);
cabin.position.set(-0.2, 0.95, 0);
cabin.name = 'cabin';
car.add(body, cabin);
const wheelGeo = new THREE.CylinderGeometry(0.25, 0.25, 0.2);
const rubber = new THREE.MeshStandardMaterial({ color: 0x000000 });
[[-0.7, 0.5], [0.7, 0.5], [-0.7, -0.5], [0.7, -0.5]].forEach(([x, z], i) => {
  const wheel = new THREE.Mesh(wheelGeo, rubber);
  wheel.position.set(x, 0.25, z);
  wheel.rotation.x = Math.PI / 2;
  wheel.name = 'w' + (i + 1);
  car.add(wheel);
});`,
  },
  {
    name: 'edit',
    what: 'Edit the car: paint the body blue, move the car, remove two wheels, make the cabin taller.',
    fresh: false,
    kind: 'build',
    four: `=body color=blue
=car pos.x=-3
-w1,w3
=cabin size.y=.6 pos.y=1.05`,
    three: `scene.getObjectByName('body').material.color.set(0x0000ff);
scene.getObjectByName('car').position.x = -3;
for (const n of ['w1', 'w3']) scene.getObjectByName(n).removeFromParent();
const cabin = scene.getObjectByName('cabin');
cabin.geometry.dispose();
cabin.geometry = new THREE.BoxGeometry(1, 0.6, 0.9);
cabin.position.y = 1.05;`,
  },
  {
    name: 'measure',
    what: 'Ask where the car is and how big it is.',
    fresh: false,
    kind: 'reply',
    four: `bounds car`,
    three: `const b = new THREE.Box3().setFromObject(scene.getObjectByName('car'));
const r = (v) => v.toArray().map((n) => +n.toFixed(4));
JSON.stringify({ min: r(b.min), max: r(b.max) })`,
  },
  {
    name: 'read back',
    what: 'Read the whole scene back to see what is in it.',
    fresh: false,
    kind: 'reply',
    four: `get`,
    three: `const out = [];
const r = (a) => a.map((n) => +n.toFixed(4));
scene.traverse((o) => {
  if (!o.name) return;
  const e = { name: o.name, type: o.geometry?.type ?? o.type };
  if (o.parent?.name) e.parent = o.parent.name;
  if (o.position.lengthSq()) e.pos = r(o.position.toArray());
  if (o.rotation.x || o.rotation.y || o.rotation.z) e.rot = r(o.rotation.toArray().slice(0, 3));
  if (o.geometry) e.params = o.geometry.parameters;
  if (o.material) e.color = '#' + o.material.color.getHexString();
  out.push(e);
});
JSON.stringify(out)`,
  },
  {
    name: 'animate',
    what: 'Make the car turn in place forever and its cabin bob up and down.',
    fresh: false,
    kind: 'build',
    four: `+spin anim target=car prop=rot.y from=30 to=390 dur=4
+bob anim target=cabin prop=pos.y from=1.05 to=1.3 loop=pingpong`,
    three: `const car = scene.getObjectByName('car');
const cabin = scene.getObjectByName('cabin');
const timer = new THREE.Timer();
renderer.setAnimationLoop(() => {
  const t = timer.update().getElapsed();
  car.rotation.y = Math.PI / 6 + ((t / 4) % 1) * Math.PI * 2;
  const p = t % 2;
  cabin.position.y = 1.05 + 0.25 * (p < 1 ? p : 2 - p);
  renderer.render(scene, camera);
});`,
  },
];
