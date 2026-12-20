/** Keep the initial tool description small. Full grammar and defaults are
 * still available per topic or in one call via "help all". */
export const guide = `Edit a 3D scene, Y up, metres, degrees. Newline or ; batches, atomic edits.
+id type k=v | +parent/id childType | +id ^src copy | +id #abc copy previous
=id,id2 x2 ry90 #abc | -id | undo | redo
+b box 2,1,3 @0,.5,0 #abd | sphere r | cylinder|cone r h | group | camera | light
Omit +id for _0,_1... Try box 2 .2 .1 rx~75/2 *8 y.3
prefab id
grid id X,Z or X,Y,Z [step] [palette=red,blue]
repeat id n [dx,dy,dz turnY]
circle id n radius [in|out]
path id x,z x,z ...
scatter id n width,depth [seed=n spacing=d]
check [collisions|floating|visibility]
distance a b
nearest id
ls | get | pack (short snapshot) | bounds | view | pick u,v | diff rev
help [patterns|def|mat|metric|short|type|command|all]
Separate in-memory worlds: world help. No shot, live viewer or disk save for worlds.`;
