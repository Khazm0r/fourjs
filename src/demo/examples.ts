import starter from '../../examples/starter.four?raw';
import bay from '../../examples/beacon-bay.four?raw';
import forest from '../../examples/forest.four?raw';
import checks from '../../examples/checks.four?raw';

interface Example {
  title: string;
  source: string;
  note: string;
  actions: { label: string; command: string; edit?: boolean }[];
}

export const REPAIR = '=amber pos.x=-1.5\n=orb bottom=0\n=gem xz=4.8,0\ncheck';

export const recipes: Readonly<Record<string, Example>> = {
  starter: { title: 'Starter', source: starter.trim(), note: '', actions: [] },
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
};
