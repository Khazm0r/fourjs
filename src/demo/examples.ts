import starter from '../../examples/starter.four?raw';
import bay from '../../examples/beacon-bay.four?raw';
import forest from '../../examples/forest.four?raw';
import checks from '../../examples/checks.four?raw';
import stairs from '../../examples/stairs.four?raw';
import pavilion from '../../examples/pavilion.four?raw';
import aurelia from '../../examples/aurelia.four?raw';

interface Example {
  title: string;
  source: string;
  note: string;
  actions: { label: string; command: string; edit?: boolean }[];
}

export const REPAIR = '=amber pos.x=-1.5\n=orb bottom=0\n=gem xz=4.8,0\ncheck';

export const recipes: Readonly<Record<string, Example>> = {
  starter: { title: 'Starter', source: starter.trim(), note: '', actions: [] },
  aurelia: {
    title: 'Aurelia',
    source: aurelia,
    note: 'An astronomical clock with 2,159 parts and 12 moving assemblies. Each gear, hand and planet can be edited.',
    actions: [
      { label: 'Metric syntax', command: 'help metric' },
      { label: 'Inspect the camera', command: 'get cam' },
      { label: 'See the gears', command: '=cam pos=7.15,4.64,6.6 target=4.7,3.55,.61 fov=30.3', edit: true },
    ],
  },
  pavilion: {
    title: 'Lantern pavilion', source: pavilion,
    note: 'One definition builds 20 lanterns on two arcs. The sphere rises for three seconds, then descends.',
    actions: [
      { label: 'Part syntax', command: 'help def' },
      { label: 'Pattern syntax', command: 'help patterns' },
      { label: 'Change the lights', command: '=gem #89ffed; =key color=#d4d8ff', edit: true },
    ],
  },
  bay: {
    title: 'Beacon Bay', source: bay,
    note: 'Follow the stepping stones to the lighthouse. Its railings use circle, the pier uses repeat and grid, and the pines share a prefab.',
    actions: [
      { label: 'Measure the gap', command: 'distance beacon cottage' },
      { label: 'Inspect the sail', command: 'view sail jib' },
      { label: 'Find the closest building', command: 'nearest boat beacon cottage by=gap' },
    ],
  },
  forest: {
    title: 'Seeded forest', source: forest,
    note: 'One tree, 500 placements. The seed reproduces the same layout with at least two metres between trunk centres.',
    actions: [
      { label: 'Check collisions', command: 'check collisions' },
      { label: 'Check support', command: 'check floating' },
      { label: 'Find a neighbour', command: 'nearest tree by=gap' },
    ],
  },
  checks: {
    title: 'Scene checks', source: checks,
    note: 'Two shapes overlap, one floats and one is hidden. Run the checks, then try the repair. Undo restores the original arrangement.',
    actions: [
      { label: 'Run checks', command: 'check' },
      { label: 'Repair and check', command: REPAIR, edit: true },
    ],
  },
  stairs: {
    title: 'Spiral staircase', source: stairs,
    note: 'Each step rises 18 cm and turns 20 degrees. The posts and handrail follow the same pattern. Try changing a single tread.',
    actions: [
      { label: 'Measure height', command: 'bounds' },
      { label: 'Short syntax', command: 'help short' },
      { label: 'Highlight step 13', command: '=step_12_tread #26d7ab', edit: true },
    ],
  },
};
