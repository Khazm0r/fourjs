// All definitions, dimensions, materials, queries and edits count.
export const inputs: Readonly<Record<string, string>> = {
  blinds: `box 4 .2 .04 #48b rx~75/2 *18 y.24`,
  chimes: `cylinder .12 3 #fc6 *12 .35 h-.15 top`,
  storage: `+b box .9 .7 1.1 #8be *6,4,5 1,.8,1.2
=b_117 #f73`,
  sound: `box .8 1.6 .6 #4ba arc 9 5 in`,
  optics: `+p box .8 1 .1 #f63 x-3 *7
camera 0 0 6
pick .5,.5`,
  vials: `def jar h c | stack | cylinder .5 $h $c | cylinder .38 .2 #235
jar 2 #4cb x-2
jar 1 #e95 x-.7
jar 2.5 #58d x.7
jar 1.5 #d57 x2`,
  pendulum: `group rz~-30:30 | cylinder .04 2 #aaa y-1 | sphere .3 #fb3 y-2`,
  levels: `box .8 1 .5 #5cd heights 263875496215`,
};
