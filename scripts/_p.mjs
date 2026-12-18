import { loadSrcModules } from './loadSrc.mjs';
const { g, parser } = await loadSrcModules({ g:'src/visual/sceneGeometry.ts', parser:'src/visual/tikzSceneParser.ts' });
for (const o of ['bend left','bend left=45','bend right=20','bend right','R','bend left=0','']) console.log(JSON.stringify(o),'->',g.toBendAngle(o));
const scene = parser.parseTikzScene('\\begin{tikzpicture}\n\\draw (0,0) to[bend left=30] (3,0);\n\\end{tikzpicture}');
const geo = g.resolveSceneGeometry(scene);
console.log(JSON.stringify(geo[0].primitives, null, 1));
console.log('bounds', geo[0].bounds);
