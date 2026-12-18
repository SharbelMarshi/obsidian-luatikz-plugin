/**
 * TikZ generation and minimal-patch editing: every visual operation must
 * produce native, readable TikZ and touch only the characters it has to.
 *
 * The round-trip half of the file is the important one: statements the
 * editor generates must parse back into editable objects, and patched
 * sources must stay byte-identical outside the edited tokens — comments,
 * indentation, and unsupported statements included.
 */
import assert from 'node:assert/strict';
import { loadSrcModules } from './loadSrc.mjs';

const { writer, parser, patcher, options, colors, palette, geometry } = await loadSrcModules({
	writer: 'src/visual/tikzWriter.ts',
	parser: 'src/visual/tikzSceneParser.ts',
	patcher: 'src/visual/sourcePatches.ts',
	options: 'src/visual/tikzOptions.ts',
	colors: 'src/visual/tikzColors.ts',
	palette: 'src/visual/colorPalette.ts',
	geometry: 'src/visual/sceneGeometry.ts',
});

const { parseTikzScene, insertionPicture } = parser;
const { applySourcePatches } = patcher;

// --- statement generation ---------------------------------------------------

assert.equal(
	writer.generateLine({ x: 0, y: 0 }, { x: 3, y: 2 }, {}),
	'\\draw (0.00, 0.00) -- (3.00, 2.00);',
);
assert.equal(
	writer.generateLine({ x: 0, y: 0 }, { x: 3, y: 2 }, { arrows: '->' }),
	'\\draw[->] (0.00, 0.00) -- (3.00, 2.00);',
);
assert.equal(
	writer.generateRectangle({ x: 1, y: 1 }, { x: 2, y: 3 }, { roundedCorners: true }),
	'\\draw[rounded corners] (1.00, 1.00) rectangle (2.00, 3.00);',
);
assert.equal(
	writer.generateCircle({ x: 2, y: 2 }, 1, {}),
	'\\draw (2.00, 2.00) circle[radius=1cm];',
);
assert.equal(
	writer.generateEllipse({ x: 2, y: 2 }, 2, 1, {}),
	'\\draw (2.00, 2.00) ellipse[x radius=2cm, y radius=1cm];',
);
assert.equal(
	writer.generateArc({ x: 1, y: 0 }, 0, 90, 1.5, {}),
	'\\draw (1.00, 0.00) arc[start angle=0, end angle=90, radius=1.5cm];',
);
assert.equal(
	writer.generateGridPath({ x: 0, y: 0 }, { x: 4, y: 3 }, 1, {}),
	'\\draw[step=1cm] (0.00, 0.00) grid (4.00, 3.00);',
);
assert.equal(
	writer.generateNode({ x: 2, y: 1 }, '\\alpha', true, {}),
	'\\node at (2.00, 1.00) {$\\alpha$};',
);
assert.equal(
	writer.generateNode({ x: 2, y: 1 }, 'label', false, { anchor: 'west' }),
	'\\node[anchor=west] at (2.00, 1.00) {label};',
);
assert.equal(
	writer.generatePolyline([{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }], true, {}),
	'\\draw (0.00, 0.00) -- (1.00, 0.00) -- (1.00, 1.00) -- cycle;',
);

const curve = writer.generateCurvePath(
	[{ x: 0, y: 0 }, { x: 4, y: 0 }],
	[{ c1: { x: 1, y: 2 }, c2: { x: 3, y: 2 } }],
	{},
);
assert.match(curve, /\.\. controls \(1\.00, 2\.00\) and \(3\.00, 2\.00\) \.\. \(4\.00, 0\.00\);/);

// Shape helpers produce closed native paths.
assert.equal(writer.diamondPoints({ x: 0, y: 0 }, 1, 2).length, 4);
assert.equal(writer.polygonPoints({ x: 0, y: 0 }, 1, 6).length, 6);
assert.equal(writer.starPoints({ x: 0, y: 0 }, 1, 0.5, 5).length, 10);

// Everything the editor generates must round-trip into an editable object.
for (const statement of [
	writer.generateLine({ x: 0, y: 0 }, { x: 3, y: 2 }, { arrows: '->', strokeColor: 'red' }),
	writer.generateRectangle({ x: 1, y: 1 }, { x: 2, y: 3 }, {}),
	writer.generateCircle({ x: 2, y: 2 }, 1.25, {}),
	writer.generateEllipse({ x: 0, y: 0 }, 2, 1, {}),
	writer.generateArc({ x: 1, y: 0 }, 0, 90, 1.5, {}),
	writer.generateGridPath({ x: 0, y: 0 }, { x: 4, y: 3 }, 0.5, {}),
	writer.generateNode({ x: 2, y: 1 }, 'x^2', true, {}),
	curve,
	writer.generatePolyline(writer.starPoints({ x: 0, y: 0 }, 2, 0.5, 5), true, {}),
]) {
	const roundTrip = parseTikzScene(`\\begin{tikzpicture}\n${statement}\n\\end{tikzpicture}`);
	assert.equal(roundTrip.objects.length, 1, statement);
	assert.notEqual(roundTrip.objects[0].type, 'locked', `not editable: ${statement}`);
}

// --- option handling --------------------------------------------------------

assert.deepEqual(
	options.splitOptionTokens('->, thick, fill=red!20, my style={a,b}').map(t => t.text),
	['->', 'thick', 'fill=red!20', 'my style={a,b}'],
);

const parsedStyle = options.parseOptionStyle('->, very thick, dashed, blue!50, fill=red, opacity=0.5');
assert.equal(parsedStyle.arrows, '->');
assert.equal(parsedStyle.lineWidth, 'very thick');
assert.equal(parsedStyle.dash, 'dashed');
assert.equal(parsedStyle.strokeColor, 'blue!50');
assert.equal(parsedStyle.fillColor, 'red');
assert.equal(parsedStyle.opacity, 0.5);

// Unknown tokens survive a style edit untouched and in order.
assert.equal(
	options.applyStyleEdit('decorate, my style, ->, thick', { arrows: '<->', dash: 'dotted' }),
	'decorate, my style, <->, thick, dotted',
);
// Clearing a property removes its token without touching the rest.
assert.equal(
	options.applyStyleEdit('red, dashed', { dash: null }),
	'red',
);

// --- arrow tip shapes (arrows.meta) -----------------------------------------

assert.equal(
	options.applyStyleEdit('', { arrows: '->', arrowTip: 'Stealth' }),
	'-{Stealth}',
);
// Changing the direction keeps the tip that is already written.
assert.equal(
	options.applyStyleEdit('-{Stealth}, thick', { arrows: '<->' }),
	'{Stealth}-{Stealth}, thick',
);
// Changing the tip keeps the direction.
assert.equal(
	options.applyStyleEdit('<-', { arrowTip: 'Latex' }),
	'{Latex}-',
);
// Legacy pgf tips upgrade to their arrows.meta names on edit.
assert.equal(
	options.applyStyleEdit('-latex', { arrowTip: 'Triangle' }),
	'-{Triangle}',
);
// Clearing the tip returns to the plain arrow.
assert.equal(
	options.applyStyleEdit('-{Stealth}', { arrowTip: null }),
	'->',
);
// A tip on an arrow-less path implies an end arrow.
assert.equal(
	options.applyStyleEdit('thick', { arrowTip: 'Diamond' }),
	'thick, -{Diamond}',
);
// Removing the arrows removes the tip spec with them.
assert.equal(
	options.applyStyleEdit('{Stealth}-{Stealth}', { arrows: '' }),
	'',
);
const stealthStyle = options.parseOptionStyle('-{Stealth}, thick');
assert.equal(stealthStyle.arrows, '->');
assert.equal(stealthStyle.arrowTip, 'Stealth');
const legacyStyle = options.parseOptionStyle('-stealth');
assert.equal(legacyStyle.arrows, '->');
assert.equal(legacyStyle.arrowTip, 'Stealth');
// Specs outside the model stay raw and untouched by unrelated edits.
const rawStyle = options.parseOptionStyle('o-o');
assert.equal(rawStyle.rawArrowToken, 'o-o');
assert.equal(rawStyle.arrows, undefined);

// --- shadings (gradients) ---------------------------------------------------

assert.equal(
	options.applyStyleEdit('', { shading: { kind: 'vertical', from: 'red', to: 'blue' } }),
	'top color=red, bottom color=blue',
);
assert.equal(
	options.applyStyleEdit('', { shading: { kind: 'horizontal', from: 'red', to: 'blue', angle: 30 } }),
	'left color=red, right color=blue, shading angle=30',
);
assert.equal(
	options.applyStyleEdit('', { shading: { kind: 'radial', from: 'yellow', to: 'black' } }),
	'inner color=yellow, outer color=black',
);
assert.equal(
	options.applyStyleEdit('', { shading: { kind: 'ball', from: 'green', to: '' } }),
	'ball color=green',
);
// A gradient replaces the solid fill; unrelated tokens survive.
assert.equal(
	options.applyStyleEdit('thick, fill=green', {
		shading: { kind: 'vertical', from: 'red', to: 'white' },
	}),
	'thick, top color=red, bottom color=white',
);
// Switching gradient kinds replaces the old axis tokens completely.
assert.equal(
	options.applyStyleEdit('top color=red, bottom color=blue', {
		shading: { kind: 'radial', from: 'red', to: 'blue' },
	}),
	'inner color=red, outer color=blue',
);
// A solid fill clears the gradient…
assert.equal(
	options.applyStyleEdit('top color=red, bottom color=blue, thick', { fillColor: 'green' }),
	'thick, fill=green',
);
// …and clearing the fill entirely also drops patterns.
assert.equal(
	options.applyStyleEdit('fill=green, pattern=dots, thick', { fillColor: null }),
	'thick',
);
const shadingStyle = options.parseOptionStyle('top color=red!60, bottom color=blue, shading angle=45');
assert.equal(shadingStyle.shading.kind, 'vertical');
assert.equal(shadingStyle.shading.from, 'red!60');
assert.equal(shadingStyle.shading.to, 'blue');
assert.equal(shadingStyle.shading.angle, 45);
assert.equal(options.parseOptionStyle('ball color=cyan').shading.kind, 'ball');

// --- patterns ---------------------------------------------------------------

assert.equal(
	options.applyStyleEdit('', { pattern: { name: 'north east lines', color: 'red' } }),
	'pattern=north east lines, pattern color=red',
);
// A pattern keeps a solid fill as its background, but replaces a gradient.
assert.equal(
	options.applyStyleEdit('fill=yellow', { pattern: { name: 'dots' } }),
	'fill=yellow, pattern=dots',
);
assert.equal(
	options.applyStyleEdit('top color=red, bottom color=blue', { pattern: { name: 'bricks' } }),
	'pattern=bricks',
);
assert.equal(
	options.applyStyleEdit('pattern=dots, pattern color=red', { pattern: null }),
	'',
);
const patternStyle = options.parseOptionStyle('fill=yellow, pattern=crosshatch, pattern color=blue');
assert.equal(patternStyle.pattern.name, 'crosshatch');
assert.equal(patternStyle.pattern.color, 'blue');
assert.equal(patternStyle.fillColor, 'yellow');

// --- stroke "none" (no outline) ---------------------------------------------

assert.equal(
	options.applyStyleEdit('', { strokeColor: 'none' }),
	'draw=none',
);
assert.equal(options.parseOptionStyle('draw=none, pattern=dots').strokeColor, 'none');
// Picking a color afterwards replaces draw=none in place.
assert.equal(
	options.applyStyleEdit('draw=none, thick', { strokeColor: 'red' }),
	'red, thick',
);
// Clearing back to default removes the token entirely.
assert.equal(
	options.applyStyleEdit('draw=none', { strokeColor: null }),
	'',
);

// --- color shades -----------------------------------------------------------

assert.equal(colors.applyColorShade('red', 40), 'red!60');
assert.equal(colors.applyColorShade('red', -40), 'red!60!black');
assert.equal(colors.applyColorShade('red', 0), 'red');
// A base ending in a bare percentage is completed before appending.
assert.equal(colors.applyColorShade('red!75', -20), 'red!75!white!80!black');
assert.deepEqual(colors.splitColorShade('red!60'), { base: 'red', shade: 40 });
assert.deepEqual(colors.splitColorShade('red!60!black'), { base: 'red', shade: -40 });
assert.deepEqual(colors.splitColorShade('red!50!blue'), { base: 'red!50!blue', shade: 0 });
// Every slider output resolves to a real RGB value.
for (const shade of [-90, -45, 0, 45, 90]) {
	const rgb = colors.tikzColorToRgb(colors.applyColorShade('teal!80', shade));
	assert.ok(rgb, `applyColorShade must stay parseable at ${shade}`);
}

// --- generation with the new style fields -----------------------------------

assert.equal(
	writer.generateLine({ x: 0, y: 0 }, { x: 2, y: 0 }, { arrows: '->', arrowTip: 'Stealth' }),
	'\\draw[-{Stealth}] (0.00, 0.00) -- (2.00, 0.00);',
);
assert.equal(
	writer.generateRectangle({ x: 0, y: 0 }, { x: 1, y: 1 }, {
		shading: { kind: 'vertical', from: 'red', to: 'white' },
	}),
	'\\draw[top color=red, bottom color=white] (0.00, 0.00) rectangle (1.00, 1.00);',
);
assert.equal(
	writer.generateCircle({ x: 0, y: 0 }, 1, {
		fillColor: 'yellow',
		pattern: { name: 'dots', color: 'red' },
	}),
	'\\draw[fill=yellow, pattern=dots, pattern color=red] (0.00, 0.00) circle[radius=1cm];',
);
// Circuit components: circuitikz bipoles and the ground node.
assert.equal(
	writer.generateCircuitComponent({ x: 0, y: 0 }, { x: 2, y: 0 }, 'R', {}),
	'\\draw (0.00, 0.00) to[R] (2.00, 0.00);',
);
assert.equal(
	writer.generateCircuitComponent({ x: 0, y: 0 }, { x: 2, y: 0 }, 'battery1', { strokeColor: 'blue' }),
	'\\draw[blue] (0.00, 0.00) to[battery1] (2.00, 0.00);',
);
assert.equal(
	writer.generateGroundNode({ x: 1, y: -2 }, {}),
	'\\node[ground] at (1.00, -2.00) {};',
);

// The generated statements parse back as editable objects.
{
	const generated = [
		'\\draw[-{Stealth}] (0.00, 0.00) -- (2.00, 0.00);',
		'\\draw[top color=red, bottom color=white] (0.00, 0.00) rectangle (1.00, 1.00);',
		'\\fill[red!60] (0.00, 0.00) -- (2.00, 0.00) -- (1.00, 1.00) -- cycle;',
		'\\draw (0.00, 0.00) to[R] (2.00, 0.00);',
		'\\node[ground] at (1.00, -2.00) {};',
	].join('\n');
	const reparsed = parseTikzScene(generated);
	for (const object of reparsed.objects) {
		assert.notEqual(object.type, 'locked', `must stay editable: ${object.reason ?? ''}`);
	}
	const arrowStyle = options.parseOptionStyle(reparsed.objects[0].options);
	assert.equal(arrowStyle.arrowTip, 'Stealth');
}

// --- minimal patches --------------------------------------------------------

const body = [
	'\\begin{tikzpicture}',
	'  % important comment',
	'  \\draw[->] (0,0) -- (3,2); % trailing note',
	'  \\foreach \\x in {1,2} \\draw (\\x,0) circle[radius=2pt];',
	'  \\node at (1,1) {hi};',
	'\\end{tikzpicture}',
].join('\n');
const scene = parseTikzScene(body);
const line = scene.objects[0];
const node = scene.objects[2];

// Translating touches only the two coordinate tokens.
const movePatches = writer.translateObjectPatches(line, 0.5, -0.5);
assert.equal(movePatches.length, 2);
const moved = applySourcePatches(body, movePatches);
assert.equal(moved.kind, 'success');
assert.ok(moved.source.includes('\\draw[->] (0.50, -0.50) -- (3.50, 1.50); % trailing note'));
// Everything outside the statement is byte-identical.
assert.ok(moved.source.includes('  % important comment'));
assert.ok(moved.source.includes('\\foreach \\x in {1,2} \\draw (\\x,0) circle[radius=2pt];'));

// Relative coordinates are translation-invariant.
const relScene = parseTikzScene('\\draw (1,1) -- ++(2,0);');
const relPatches = writer.translateObjectPatches(relScene.objects[0], 1, 1);
assert.equal(relPatches.length, 1);
assert.equal(
	applySourcePatches(relScene.source, relPatches).source,
	'\\draw (2.00, 2.00) -- ++(2,0);',
);

// Endpoint edit rewrites one token; a ++ token gets the delta from its base.
const endpoints = relScene.objects[0].elements.filter(element => element.kind === 'coord');
const relPatch = writer.coordinateTokenPatch(endpoints[1].coord, { x: 4, y: 2 }, { x: 1, y: 1 });
assert.equal(
	applySourcePatches(relScene.source, [relPatch]).source,
	'\\draw (1,1) -- ++(3.00, 1.00);',
);

// Length token edits preserve the written unit.
const circleScene = parseTikzScene('\\draw (0,0) circle[radius=10pt];');
const circleEl = circleScene.objects[0].elements.find(element => element.kind === 'circle');
const radiusPatch = writer.lengthTokenPatch(circleEl.radius, 1);
const patchedCircle = applySourcePatches(circleScene.source, [radiusPatch]).source;
assert.match(patchedCircle, /radius=28\.45pt/);

const bareScene = parseTikzScene('\\draw (0,0) circle[radius=1];');
const bareEl = bareScene.objects[0].elements.find(element => element.kind === 'circle');
assert.equal(
	applySourcePatches(bareScene.source, [writer.lengthTokenPatch(bareEl.radius, 2.5)]).source,
	'\\draw (0,0) circle[radius=2.5];',
);

// Style edits patch the existing bracket in place, or insert a new one.
const styled = applySourcePatches(body, writer.styleEditPatches(body, line, { strokeColor: 'red' }));
assert.ok(styled.source.includes('\\draw[->, red] (0,0) -- (3,2);'));
const noOptScene = parseTikzScene('\\draw (0,0) -- (1,1);');
const inserted = applySourcePatches(
	noOptScene.source,
	writer.styleEditPatches(noOptScene.source, noOptScene.objects[0], { dash: 'dashed' }),
);
assert.equal(inserted.source, '\\draw[dashed] (0,0) -- (1,1);');

// Node text patch.
const textPatch = writer.nodeTextPatch(node, '$\\beta$');
assert.ok(applySourcePatches(body, [textPatch]).source.includes('{$\\beta$}'));

// Deleting removes the whole line when the statement is alone on it.
const deleted = applySourcePatches(body, writer.deleteObjectPatches(body, node));
assert.ok(!deleted.source.includes('\\node'));
assert.ok(!/\n\s*\n\s*\\end\{tikzpicture\}/.test(deleted.source), 'left a blank line behind');

// Duplication inserts a shifted copy below, matching indentation.
const dup = applySourcePatches(body, writer.duplicateObjectPatches(body, node, 0.5, -0.5));
assert.ok(dup.source.includes('  \\node at (1,1) {hi};\n  \\node at (1.50, 0.50) {hi};'));

// Insertion lands before \end{tikzpicture} with surrounding lines intact.
const insertPatches = writer.insertStatementPatches(
	scene, insertionPicture(scene), '\\draw (9, 9) -- (8, 8);',
);
const withInsert = applySourcePatches(body, insertPatches).source;
assert.ok(withInsert.includes('  \\node at (1,1) {hi};\n  \\draw (9, 9) -- (8, 8);\n\\end{tikzpicture}'));

// penPositionsBefore feeds relative-token bases.
const penScene = parseTikzScene('\\draw (1,1) -- ++(2,0) -- ++(0,3);');
const bases = writer.penPositionsBefore(penScene.objects[0]);
const coordIndexes = penScene.objects[0].elements
	.map((element, index) => (element.kind === 'coord' ? index : -1))
	.filter(index => index >= 0);
assert.deepEqual(bases[coordIndexes[1]], { x: 1, y: 1 });
assert.deepEqual(bases[coordIndexes[2]], { x: 3, y: 1 });

// --- exact colors via \definecolor -------------------------------------------

/**
 * The custom picker used to approximate: it searched the 19 base xcolor
 * names for the closest `!` mix and wrote that. `#1f77b4` came out as
 * `magenta!16!teal` — unreadable in the source and visibly the wrong blue.
 * Now a picked color is written as a name and declared exactly.
 */
{
	// 1. A hex that IS a base xcolor name stays that name: most portable,
	//    needs no declaration.
	assert.equal(colors.hexToTikzColor('#ff0000'), 'red');
	assert.equal(colors.hexToTikzColor('#000000'), 'black');
	assert.deepEqual(colors.missingColorDeclarations('red!50!blue', ''), []);

	// 2. A palette hex becomes its readable palette name.
	assert.equal(colors.hexToTikzColor('#0072B2'), 'luatikzBlue');
	assert.equal(colors.hexToTikzColor('#0072b2'), 'luatikzBlue', 'case-insensitive');

	// 3. Anything else gets a name derived from the value, so the same color
	//    always yields the same name and never stacks duplicate declarations.
	assert.equal(colors.hexToTikzColor('#1f77b4'), 'luatikzC1F77B4');
	assert.equal(colors.hexToTikzColor('#1F77B4'), 'luatikzC1F77B4');
	assert.equal(colors.hexToTikzColor('nonsense'), null);

	// Declarations: emitted once, skipped when already present, and found
	// through a shade mix so `luatikzBlue!40!black` still pulls its color in.
	assert.deepEqual(
		colors.missingColorDeclarations('luatikzC1F77B4', ''),
		['\\definecolor{luatikzC1F77B4}{HTML}{1F77B4}'],
	);
	assert.deepEqual(
		colors.missingColorDeclarations('luatikzBlue!40!black', ''),
		['\\definecolor{luatikzBlue}{HTML}{0072B2}'],
	);
	assert.deepEqual(
		colors.missingColorDeclarations(
			'luatikzBlue',
			'\\definecolor{luatikzBlue}{HTML}{0072B2}\n\\begin{tikzpicture}',
		),
		[],
	);

	// Round-trip: the written color resolves back to the picked value exactly.
	for (const hex of ['#1f77b4', '#123456', '#0072B2', '#ff0000', '#8c564b']) {
		const expression = colors.hexToTikzColor(hex);
		const declarations = colors.missingColorDeclarations(expression, '').join('\n');
		colors.setDocumentColorSource(declarations);
		assert.deepEqual(
			colors.tikzColorToRgb(expression),
			colors.hexToRgb(hex),
			`${hex} -> ${expression} must round-trip exactly`,
		);
	}
	colors.clearDocumentColors();
}

// --- reading \definecolor out of a fence --------------------------------------

{
	const parsed = palette.parseDefineColors([
		'\\definecolor{fromHtml}{HTML}{1F77B4}',
		'\\definecolor{fromRGB}{RGB}{18,52,86}',
		'\\definecolor{fromRgb}{rgb}{1,0,0}',
		'\\definecolor{fromGray}{gray}{0.5}',
		'\\definecolor{bad}{HTML}{ZZZZZZ}',
	].join('\n'));
	assert.deepEqual(parsed.get('fromHtml'), [31, 119, 180]);
	assert.deepEqual(parsed.get('fromRGB'), [18, 52, 86]);
	assert.deepEqual(parsed.get('fromRgb'), [255, 0, 0]);
	assert.deepEqual(parsed.get('fromGray'), [127.5, 127.5, 127.5]);
	assert.ok(!parsed.has('bad'), 'a malformed value is skipped, not stored');

	// A hand-written declaration resolves on the canvas just like ours.
	colors.setDocumentColorSource('\\definecolor{myOwn}{HTML}{ABCDEF}');
	assert.deepEqual(colors.tikzColorToRgb('myOwn'), [0xab, 0xcd, 0xef]);
	assert.equal(colors.documentColorEntries().length, 1);
	colors.clearDocumentColors();
	assert.equal(colors.tikzColorToRgb('myOwn'), null, 'cleared on editor teardown');
}

// --- palette integrity -------------------------------------------------------

/**
 * Okabe-Ito is shipped because it is the published color-blind-safe
 * qualitative set; that property comes from the palette itself, not from
 * anything asserted here, so this does NOT re-derive it (a CVD simulation
 * is easy to get subtly wrong, and a wrong one is worse than none).
 *
 * What is checked is what a future edit could actually break: the entries
 * stay perceptually far apart, the names stay unique and declarable, and the
 * hexes stay in the normalized form `\definecolor{...}{HTML}{...}` needs.
 */
{
	const srgb = u => (u <= 0.04045 ? u / 12.92 : Math.pow((u + 0.055) / 1.055, 2.4));
	const oklab = ([r8, g8, b8]) => {
		const [r, g, b] = [r8, g8, b8].map(v => srgb(v / 255));
		const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
		const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
		const s2 = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
		return [
			0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s2,
			1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s2,
			0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s2,
		];
	};
	const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

	const entries = palette.DIAGRAM_PALETTE.map(color => ({
		tex: color.tex,
		lab: oklab(colors.hexToRgb(`#${color.hex}`)),
	}));
	for (let i = 0; i < entries.length; i++) {
		for (let j = i + 1; j < entries.length; j++) {
			const separation = dist(entries[i].lab, entries[j].lab);
			assert.ok(
				separation > 0.1,
				`${entries[i].tex} and ${entries[j].tex} are too close to tell apart `
				+ `(OKLab ${separation.toFixed(3)})`,
			);
		}
	}

	const names = palette.DIAGRAM_PALETTE.map(color => color.tex);
	assert.equal(new Set(names).size, names.length, 'palette names are unique');
	for (const color of palette.DIAGRAM_PALETTE) {
		assert.match(color.hex, /^[0-9A-F]{6}$/, `${color.tex} hex is normalized uppercase`);
		assert.deepEqual(
			palette.declarableColor(color.tex),
			{ tex: color.tex, hex: color.hex },
			`${color.tex} is declarable`,
		);
		// Every palette name must survive the round-trip the picker relies on.
		assert.equal(colors.hexToTikzColor(`#${color.hex}`), color.tex);
	}
	// A name this plugin does not own is never declared on the user's behalf.
	assert.equal(palette.declarableColor('red'), null);
	assert.equal(palette.declarableColor('myOwnColor'), null);
}

// --- anchored points: terminals are written by name -------------------------

{
	const gate = { x: 0.02, y: 1, ref: { node: 'Q1', anchor: 'gate' } };
	const body = { x: 1, y: 1, ref: { node: 'Q1', anchor: null } };
	assert.equal(writer.formatPoint(gate), '(Q1.gate)');
	assert.equal(writer.formatPoint(body), '(Q1)', 'a bare name is the node origin');
	assert.equal(
		writer.generateLine({ x: -2, y: 1 }, gate, {}),
		'\\draw (-2.00, 1.00) -- (Q1.gate);',
		'only the anchored end becomes a reference',
	);
	assert.equal(
		writer.generatePolyline([{ x: -2, y: 1 }, { x: 0, y: 1 }, gate], false, {}),
		'\\draw (-2.00, 1.00) -- (0.00, 1.00) -- (Q1.gate);',
	);
	assert.equal(
		writer.generateCircuitNode({ x: 1, y: -1 }, 'ground', {}, 'T1'),
		'\\node[ground] (T1) at (1.00, -1.00) {};',
	);
	assert.equal(
		writer.generateCircuitNode(gate, 'ground', {}, 'T2'),
		'\\node[ground] (T2) at (Q1.gate) {};',
		'a component can hang off another one',
	);
	// Still the old output when nothing is anchored and nothing is named.
	assert.equal(
		writer.generateCircuitNode({ x: 0, y: 0 }, 'circ', {}),
		'\\node[circ] at (0.00, 0.00) {};',
	);

	// Names are allocated against the raw source, so a `\coordinate` or a
	// locked statement can never be shadowed.
	assert.equal(writer.nextNodeName('', 'Q'), 'Q1');
	assert.equal(writer.nextNodeName('\\node[nmos] (Q1) at (0,0) {};', 'Q'), 'Q2');
	assert.equal(
		writer.nextNodeName('\\coordinate (T1) at (0,0); \\draw (T2.north) -- (1,1);', 'T'),
		'T3',
	);
	assert.equal(writer.nextNodeName('\\node[nmos] (Q10) at (0,0) {};', 'Q'), 'Q1',
		'Q10 does not take Q1');

	// An endpoint dragged onto a terminal is patched to the reference; the
	// same drag on a relative token keeps numbers, since `++(Q1)` would mean
	// something else entirely.
	const source = '\\draw (0,0) -- (2,0);\n';
	const scene = parseTikzScene(source);
	const path = scene.objects.find(object => object.type === 'path');
	const token = path.elements.filter(element => element.kind === 'coord').at(-1).coord;
	assert.equal(
		applySourcePatches(source, [writer.coordinateTokenPatch(token, gate, { x: 0, y: 0 })]).source,
		'\\draw (0,0) -- (Q1.gate);\n',
	);
	const relative = parseTikzScene('\\draw (0,0) -- ++(2,0);\n')
		.objects.find(object => object.type === 'path')
		.elements.filter(element => element.kind === 'coord').at(-1).coord;
	assert.equal(relative.prefix, '++');
	assert.equal(
		writer.coordinateTokenPatch(relative, gate, { x: 0, y: 0 }).replacement,
		'(0.02, 1.00)',
		'a relative token stays relative',
	);

	// Moving a statement never resolves one of its references into numbers:
	// the anchored end stays attached while the rest moves, and the same
	// patches get a group move right — the transistor's own move carries its
	// wire, so offsetting the wire's anchored end too would move it twice.
	const anchored = '\\draw (0, 0) -- (Q1.gate);\n\\node[nmos] (Q1) at (1, 1) {};\n';
	const anchoredScene = parseTikzScene(anchored);
	const anchoredPath = anchoredScene.objects.find(object => object.type === 'path');
	assert.equal(anchoredPath.type, 'path', 'a reference does not lock the statement');
	assert.equal(
		applySourcePatches(anchored, writer.translateObjectPatches(anchoredPath, 0, 1)).source,
		'\\draw (0.00, 1.00) -- (Q1.gate);\n\\node[nmos] (Q1) at (1, 1) {};\n',
	);
	// A node whose own position is a reference moves the same way: it stays
	// where the thing it hangs off is.
	const hung = '\\node[ground] (T1) at (Q1.source) {};\n\\node[nmos] (Q1) at (1, 1) {};\n';
	const hungNode = parseTikzScene(hung).objects
		.find(object => object.type === 'node' && object.options.includes('ground'));
	assert.deepEqual(writer.translateObjectPatches(hungNode, 1, 0), [],
		'nothing to patch: the position is a reference');
}

// --- polar coordinates survive an edit --------------------------------------

{
	// A diagram using polar coordinates uses them for a reason. Dragging a
	// point must not quietly convert the statement to cartesian.
	const source = '\\draw (0,0) -- (0:2);\n';
	const path = parseTikzScene(source).objects.find(object => object.type === 'path');
	const token = path.elements.filter(element => element.kind === 'coord').at(-1).coord;
	assert.equal(
		applySourcePatches(source, [writer.coordinateTokenPatch(token, { x: 0, y: 3 }, { x: 0, y: 0 })]).source,
		'\\draw (0,0) -- (90:3);\n',
	);
	// Moving the statement keeps the form too, and the cartesian point beside
	// it is still written as numbers.
	assert.equal(
		applySourcePatches(source, writer.translateObjectPatches(path, 1, 0)).source,
		'\\draw (1.00, 0.00) -- (0:3);\n',
	);
	// The unit as written is kept.
	const metric = '\\draw (0,0) -- (90:2cm);\n';
	const metricToken = parseTikzScene(metric).objects.find(object => object.type === 'path')
		.elements.filter(element => element.kind === 'coord').at(-1).coord;
	assert.equal(
		writer.coordinateTokenPatch(metricToken, { x: 3, y: 0 }, { x: 0, y: 0 }).replacement,
		'(0:3cm)',
	);
	// Angles come back inside [0, 360): a drag below the axis must not leave
	// a negative angle behind.
	assert.equal(writer.formatPolar({ x: 0, y: -2 }, { unit: '' }), '(270:2)');
	assert.equal(writer.formatPolar({ x: -2, y: 0 }, { unit: '' }), '(180:2)');

	// A relative polar offset stays relative and stays polar.
	const relative = '\\draw (1,1) -- ++(0:2);\n';
	const relativeToken = parseTikzScene(relative).objects.find(object => object.type === 'path')
		.elements.filter(element => element.kind === 'coord').at(-1).coord;
	assert.equal(
		writer.coordinateTokenPatch(relativeToken, { x: 1, y: 3 }, { x: 1, y: 1 }).replacement,
		'(90:2)',
	);
}

// --- z-order: reordering statements -----------------------------------------
{
	const source = [
		'\\begin{tikzpicture}',
		'  \\draw (0,0) -- (1,0); % first',
		'  \\draw (0,1) -- (1,1);',
		'  \\draw (0,2) -- (1,2);',
		'\\end{tikzpicture}',
		'',
	].join('\n');
	const scene = parseTikzScene(source);
	const objects = scene.objects;
	assert.equal(objects.length, 3);

	// To front: the statement's whole line moves, trailing comment and all.
	const front = applySourcePatches(
		source, writer.reorderObjectPatches(source, objects[0], objects, 'front'),
	);
	assert.equal(front.kind, 'success');
	assert.deepEqual(front.source.split('\n').slice(1, 4), [
		'  \\draw (0,1) -- (1,1);',
		'  \\draw (0,2) -- (1,2);',
		'  \\draw (0,0) -- (1,0); % first',
	]);

	// To back.
	const back = applySourcePatches(
		source, writer.reorderObjectPatches(source, objects[2], objects, 'back'),
	);
	assert.deepEqual(back.source.split('\n').slice(1, 4), [
		'  \\draw (0,2) -- (1,2);',
		'  \\draw (0,0) -- (1,0); % first',
		'  \\draw (0,1) -- (1,1);',
	]);

	// Already there: no patches, so no spurious undo step and no compile.
	assert.deepEqual(writer.reorderObjectPatches(source, objects[2], objects, 'front'), []);
	assert.deepEqual(writer.reorderObjectPatches(source, objects[0], objects, 'back'), []);

	// Several objects move as a block and keep their relative order.
	const pair = applySourcePatches(
		source, writer.reorderObjectsPatches(source, [objects[0], objects[1]], objects, 'front'),
	);
	assert.equal(pair.kind, 'success');
	assert.deepEqual(pair.source.split('\n').slice(1, 4), [
		'  \\draw (0,2) -- (1,2);',
		'  \\draw (0,0) -- (1,0); % first',
		'  \\draw (0,1) -- (1,1);',
	]);
	// A block already at the front is a no-op even when it is interleaved in
	// selection order.
	assert.deepEqual(
		writer.reorderObjectsPatches(source, [objects[1], objects[2]], objects, 'front'), [],
	);
	// Nothing to move past.
	assert.deepEqual(writer.reorderObjectsPatches(source, objects, objects, 'front'), []);

	// A statement with no trailing newline still ends up on its own line.
	const unterminated = '\\draw (0,0) -- (1,0);\n\\draw (0,1) -- (1,1);';
	const bare = parseTikzScene(unterminated);
	const moved = applySourcePatches(
		unterminated,
		writer.reorderObjectPatches(unterminated, bare.objects[1], bare.objects, 'back'),
	);
	assert.equal(moved.kind, 'success');
	assert.equal(moved.source, '\\draw (0,1) -- (1,1);\n\\draw (0,0) -- (1,0);\n');
}

// --- commands that are an option in disguise --------------------------------
{
	// `\shade` carries its fill action in the name, so switching to a solid
	// fill has to rewrite the command — leaving `\shade[fill=red]` would
	// compile as a gradient with a dead option.
	assert.equal(writer.fillModeCommand('shade', 'solid'), 'fill');
	assert.equal(writer.fillModeCommand('shade', 'pattern'), 'fill');
	assert.equal(writer.fillModeCommand('shade', 'shading'), null);
	// A `\shadedraw` keeps its outline.
	assert.equal(writer.fillModeCommand('shadedraw', 'solid'), 'filldraw');
	assert.equal(writer.fillModeCommand('shadedraw', 'shading'), null);
	assert.equal(writer.fillModeCommand('pattern', 'solid'), 'fill');
	assert.equal(writer.fillModeCommand('pattern', 'shading'), 'fill');
	assert.equal(writer.fillModeCommand('pattern', 'pattern'), null);
	// Commands that imply nothing about the fill are left exactly as written:
	// `\fill[top color=…]` is valid TikZ and the option carries the change.
	for (const command of ['draw', 'fill', 'filldraw', 'path']) {
		for (const mode of ['solid', 'shading', 'pattern']) {
			assert.equal(writer.fillModeCommand(command, mode), null, `${command}/${mode}`);
		}
	}

	// The rewrite touches the command word and nothing else.
	const source = '\\shade[top color=red] (0,0) rectangle (2,1); % keep\n';
	const object = parseTikzScene(source).objects[0];
	assert.equal(
		applySourcePatches(source, writer.commandRewritePatches(object, 'fill')).source,
		'\\fill[top color=red] (0,0) rectangle (2,1); % keep\n',
	);
	// No patch when it is already that command.
	assert.deepEqual(writer.commandRewritePatches(object, 'shade'), []);
}

// --- arcs: `to[bend left=...]` ----------------------------------------------
{
	// An arc is a bend on a `to` path, not an explicit control-point curve:
	// the bend survives an endpoint move and stays one editable number.
	assert.equal(
		writer.generateBend({ x: 0, y: 0 }, { x: 2, y: 0 }, 30, {}),
		'\\draw (0.00, 0.00) to[bend left=30] (2.00, 0.00);',
	);
	assert.equal(
		writer.generateBend({ x: 0, y: 0 }, { x: 2, y: 0 }, -45, { arrows: '->' }),
		'\\draw[->] (0.00, 0.00) to[bend right=45] (2.00, 0.00);',
	);
	// Zero bend is a straight `to`, with no dead option left behind.
	assert.equal(writer.formatBendOption(0), '');
	assert.equal(writer.formatBendOption(30), '[bend left=30]');
	assert.equal(writer.formatBendOption(-30), '[bend right=30]');

	// Reading the bend back off a parsed statement.
	const straight = parseTikzScene('\\draw (0,0) to (2,0);\n').objects[0];
	assert.equal(writer.pathBendDeg(straight), 0);
	const bent = parseTikzScene('\\draw (0,0) to[bend left=40] (2,0);\n').objects[0];
	assert.equal(writer.pathBendDeg(bent), 40);
	const right = parseTikzScene('\\draw (0,0) to[bend right] (2,0);\n').objects[0];
	assert.equal(writer.pathBendDeg(right), -30, 'a bare `bend right` is TikZ’s 30 degrees');

	// Changing it rewrites the bend token in place and nothing else.
	const source = '\\draw[red] (0,0) to[bend left=40, looseness=1] (2,0); % keep\n';
	const object = parseTikzScene(source).objects[0];
	assert.equal(
		applySourcePatches(source, writer.setBendPatches(source, object, -20)).source,
		'\\draw[red] (0,0) to[bend right=20, looseness=1] (2,0); % keep\n',
	);
	// Straightening drops the token; the rest of the option group stays.
	assert.equal(
		applySourcePatches(source, writer.setBendPatches(source, object, 0)).source,
		'\\draw[red] (0,0) to[looseness=1] (2,0); % keep\n',
	);
	// An option group emptied of its bend goes away with it, brackets and all.
	const only = '\\draw (0,0) to[bend left=40] (2,0);\n';
	const onlyObject = parseTikzScene(only).objects[0];
	assert.equal(
		applySourcePatches(only, writer.setBendPatches(only, onlyObject, 0)).source,
		'\\draw (0,0) to (2,0);\n',
	);
	// Bending a straight `to` inserts the group.
	const plain = '\\draw (0,0) to (2,0);\n';
	const plainObject = parseTikzScene(plain).objects[0];
	assert.equal(
		applySourcePatches(plain, writer.setBendPatches(plain, plainObject, 25)).source,
		'\\draw (0,0) to[bend left=25] (2,0);\n',
	);
	// A no-op change writes nothing at all.
	assert.deepEqual(writer.setBendPatches(source, object, 40), []);
}

// --- the bend of an arc drawn through a point -------------------------------
{
	const { bendThroughPoint } = geometry;
	const a = { x: 0, y: 0 };
	const b = { x: 2, y: 0 };
	// On the chord: a straight segment, whichever point of it.
	assert.equal(Math.round(bendThroughPoint(a, b, { x: 1, y: 0 })), 0);
	assert.equal(Math.round(bendThroughPoint(a, b, { x: 0.3, y: 0 })), 0);
	// Half a chord above the middle: a semicircle, bending left.
	assert.equal(Math.round(bendThroughPoint(a, b, { x: 1, y: 1 })), 90);
	// And below it, the same arc the other way.
	assert.equal(Math.round(bendThroughPoint(a, b, { x: 1, y: -1 })), -90);
	// A shallow bulge — a quarter of the half-chord — is the familiar 30°
	// elbow, which is what `bend left` means on its own.
	assert.equal(Math.round(bendThroughPoint(a, b, { x: 1, y: 0.268 })), 30);
	// Degenerate input is a straight segment, not a NaN.
	assert.equal(bendThroughPoint(a, a, { x: 1, y: 1 }), 0);
	assert.equal(bendThroughPoint(a, b, a), 0);

	// The canvas preview and the compiled curve must agree: the Bézier the
	// editor draws for that bend has to pass through the clicked point.
	for (const through of [{ x: 1, y: 1 }, { x: 1, y: 0.5 }, { x: 1, y: -0.75 }]) {
		const bend = bendThroughPoint(a, b, through);
		const curve = geometry.bendPrimitive(a, b, bend);
		// Cubic at t = 1/2.
		const mid = axis => (curve.a[axis] + 3 * curve.c1[axis] + 3 * curve.c2[axis] + curve.b[axis]) / 8;
		assert.ok(Math.abs(mid('x') - through.x) < 0.02, `${JSON.stringify(through)} x`);
		assert.ok(Math.abs(mid('y') - through.y) < 0.02, `${JSON.stringify(through)} y`);
	}
}

// --- separate stroke and fill opacity ---------------------------------------
{
	// One `opacity=` key dims the outline and the fill together, which is
	// never what you want for a filled shape with a visible border. The two
	// are separate controls now, and the writer expands them into the two
	// specific TikZ keys.
	assert.equal(
		writer.buildOptionsPrefix({ strokeOpacity: 0.5 }),
		'[draw opacity=0.5]',
	);
	assert.equal(
		writer.buildOptionsPrefix({ fillOpacity: 0.25 }),
		'[fill opacity=0.25]',
	);
	assert.equal(
		writer.buildOptionsPrefix({ strokeOpacity: 0.8, fillOpacity: 0.4 }),
		'[draw opacity=0.8, fill opacity=0.4]',
	);
	// Fully opaque is the TikZ default, so it is never written out.
	assert.equal(writer.buildOptionsPrefix({ strokeOpacity: 1, fillOpacity: 1 }), '');
	// The combined key multiplies with the specific ones, so an edit has to
	// replace it rather than sit beside it: `opacity=0.5, fill opacity=0.2`
	// would compile as a tenth.
	const edited = options.applyStyleEdit('fill=red, opacity=0.5', { fillOpacity: 0.2 });
	assert.ok(!/(^|[^a-z ])opacity=/.test(edited), `shorthand replaced: ${edited}`);
	assert.ok(edited.includes('fill opacity=0.2'), edited);
	// The half it does not name becomes explicit, so the shorthand's effect
	// on the outline is kept rather than silently dropped.
	assert.ok(edited.includes('draw opacity=0.5'), edited);
	// Reading them back apart.
	const parsed = options.parseOptionStyle('draw opacity=0.3, fill opacity=0.7');
	assert.equal(parsed.strokeOpacity, 0.3);
	assert.equal(parsed.fillOpacity, 0.7);
}

// --- a declared color name is a color token ---------------------------------
{
	// A bare color name sets the stroke color. Only the base xcolor table
	// counted, so `luatikzBlue` and `luatikzC123456` were classified as
	// "some other option" and the next pick was appended rather than
	// replacing: `[luatikzBlue, luatikzC123456, red]`, growing on every
	// click, with the panel unable to say what color the object had.
	colors.setDocumentColorSource('\\definecolor{luatikzC123456}{HTML}{123456}\n');
	for (const existing of ['red', 'luatikzBlue', 'luatikzC123456']) {
		assert.equal(
			options.applyStyleEdit(existing, { strokeColor: 'green' }),
			'green',
			`${existing} replaced, not appended`,
		);
		assert.equal(options.parseOptionStyle(existing).strokeColor, existing);
	}
	// Mixes of a declared name too.
	assert.equal(options.parseOptionStyle('luatikzBlue!60!black').strokeColor, 'luatikzBlue!60!black');
	// And an option that merely looks like a word is still not a color.
	for (const other of ['thick', 'dashed', 'rounded corners', 'very thin']) {
		assert.equal(options.parseOptionStyle(other).strokeColor, undefined, other);
	}
	colors.clearDocumentColors();
}

// --- HSV, for the inline color picker ---------------------------------------
{
	assert.deepEqual(palette.hsvToRgb(0, 1, 1), [255, 0, 0]);
	assert.deepEqual(palette.hsvToRgb(120, 1, 1), [0, 255, 0]);
	assert.deepEqual(palette.hsvToRgb(240, 1, 1), [0, 0, 255]);
	assert.deepEqual(palette.hsvToRgb(0, 0, 1), [255, 255, 255]);
	assert.deepEqual(palette.hsvToRgb(0, 0, 0), [0, 0, 0]);
	// Out-of-range hue wraps instead of clamping, so dragging past the end of
	// the hue slider is not a wall of magenta.
	assert.deepEqual(palette.hsvToRgb(360, 1, 1), [255, 0, 0]);
	assert.deepEqual(palette.hsvToRgb(-120, 1, 1), [0, 0, 255]);
	// Every channel triple the picker can hold must survive the round trip,
	// or a drag would creep as the value is re-read on each panel sync.
	for (const rgb of [[18, 52, 86], [255, 128, 0], [0, 158, 115], [77, 77, 77]]) {
		const hsv = palette.rgbToHsv(rgb);
		assert.deepEqual(palette.hsvToRgb(hsv.h, hsv.s, hsv.v), rgb, `${rgb}`);
	}
	// Gray has no hue of its own.
	assert.equal(palette.rgbToHsv([128, 128, 128]).s, 0);
}

// --- axes: two ordinary draws, labelled and arrowed -------------------------
{
	assert.equal(
		writer.generateAxis({ x: -0.4, y: 0 }, { x: 4, y: 0 }, 'x', 'right', {}),
		'\\draw[->] (-0.40, 0.00) -- (4.00, 0.00) node[right] {$x$};',
	);
	// The axis carries the current stroke style, but the arrow tip is not
	// optional: an axis without one is just a line.
	assert.equal(
		writer.generateAxis({ x: 0, y: -0.4 }, { x: 0, y: 3 }, 'y', 'above', { strokeColor: 'blue' }),
		'\\draw[->, blue] (0.00, -0.40) -- (0.00, 3.00) node[above] {$y$};',
	);
	assert.equal(
		writer.generateAxis({ x: 0, y: 0 }, { x: 1, y: 0 }, 'x', 'right', { arrows: '' }),
		'\\draw[->] (0.00, 0.00) -- (1.00, 0.00) node[right] {$x$};',
		'an axis keeps its arrow even when the current style has none',
	);
	// An unlabelled axis writes no node at all rather than an empty one.
	assert.equal(
		writer.generateAxis({ x: 0, y: 0 }, { x: 1, y: 0 }, '', 'right', {}),
		'\\draw[->] (0.00, 0.00) -- (1.00, 0.00);',
	);
	// Both axes must parse back as paths the editor can drag, labels and all.
	const axes = [
		writer.generateAxis({ x: -0.4, y: 0 }, { x: 4, y: 0 }, 'x', 'right', {}),
		writer.generateAxis({ x: 0, y: -0.4 }, { x: 0, y: 3 }, 'y', 'above', {}),
	].join('\n');
	const scene = parseTikzScene(axes);
	assert.equal(scene.objects.length, 2);
	for (const object of scene.objects) {
		assert.equal(object.type, 'path');
		assert.equal(options.parseOptionStyle(object.options).arrows, '->');
	}
}

console.log('visual-writer: ok');