/**
 * Circuit components, against the real src modules.
 *
 * Nothing here is hand-drawn any more. A component is one row in
 * circuitCatalog.ts; its geometry comes from compiling it with the real
 * circuitikz, and its icon, its `to[...]` spellings and the package detector's
 * node-shape list are all derived from that. So what has to be tested is not
 * whether someone's path math looks like a resistor — it is that the four
 * generated tables agree with the catalogue and reach the canvas intact, and
 * that the decisions still made in code are right: how a body scales into a
 * short span, where a node's origin sits, which letters a symbol carries.
 */
import assert from 'node:assert/strict';
import { loadSrcModules } from './loadSrc.mjs';

const { geometry, icons, atlas, catalog } = await loadSrcModules(
	{
		geometry: 'src/visual/sceneGeometry.ts',
		icons: 'src/visual/icons.ts',
		atlas: 'src/visual/circuitSymbolAtlas.generated.ts',
		catalog: 'src/visual/circuitCatalog.ts',
	},
	{ external: ['@codemirror/state', '@codemirror/view'] },
);
const { circuitBipoleName, toSegmentPrimitives, circuitNodeGlyphPrimitives } = geometry;
const {
	CIRCUIT_SYMBOL_ATLAS, CIRCUIT_ICON_PATHS, BIPOLE_GLYPHS, NODE_GLYPHS, PLAIN_BIPOLES,
} = atlas;
const { CIRCUIT_CATALOG, CIRCUIT_CATEGORY_LABELS, CIRCUIT_CATEGORY_ORDER } = catalog;

const A = { x: 0, y: 0 };
const B = { x: 2, y: 0 };

const kinds = name => {
	const counts = {};
	for (const primitive of toSegmentPrimitives(A, B, name)) {
		counts[primitive.kind] = (counts[primitive.kind] ?? 0) + 1;
	}
	return counts;
};

const marks = name => toSegmentPrimitives(A, B, name)
	.filter(primitive => primitive.kind === 'nodeMark')
	.map(primitive => primitive.text);

const extent = entry => {
	const xs = [];
	const ys = [];
	for (const [px, py] of entry.polylines.flat()) {
		xs.push(px);
		ys.push(py);
	}
	for (const [cx, cy, r] of entry.circles ?? []) {
		xs.push(cx - r, cx + r);
		ys.push(cy - r, cy + r);
	}
	return {
		minX: Math.min(...xs), maxX: Math.max(...xs),
		minY: Math.min(...ys), maxY: Math.max(...ys),
	};
};

/* ------------------------------------------------------ catalogue integrity */

assert.ok(CIRCUIT_CATALOG.length > 150, `catalogue has only ${CIRCUIT_CATALOG.length} components`);

{
	const ids = CIRCUIT_CATALOG.map(component => component.id);
	assert.equal(new Set(ids).size, ids.length, 'duplicate component id');
}

for (const component of CIRCUIT_CATALOG) {
	// Exactly one placement: a component either drops onto a wire or sits at a
	// point, and the editor branches on which.
	assert.equal(
		Number(Boolean(component.bipole)) + Number(Boolean(component.nodeShape)),
		1,
		`${component.id} must set exactly one of bipole and nodeShape`,
	);
	assert.ok(component.label.length > 1, `${component.id} needs a label`);
	assert.ok(
		CIRCUIT_CATEGORY_ORDER.includes(component.category),
		`${component.id} is in category "${component.category}", which the menu never shows`,
	);
	assert.ok(CIRCUIT_CATEGORY_LABELS[component.category], `${component.category} has no label`);
	assert.ok(!component.plain || component.bipole, `${component.id}: only a bipole can be plain`);
}

// Every category in the menu order must have members, or the menu builds a
// heading over nothing.
for (const category of CIRCUIT_CATEGORY_ORDER) {
	assert.ok(
		CIRCUIT_CATALOG.some(component => component.category === category),
		`category "${category}" is in the menu order but has no components`,
	);
}

/* ----------------------------------------------- the generated tables agree */

for (const component of CIRCUIT_CATALOG) {
	if (component.plain) {
		// No geometry to generate, but the name still has to be recognized.
		assert.ok(PLAIN_BIPOLES.has(component.bipole), `${component.id} missing from PLAIN_BIPOLES`);
		assert.ok(!CIRCUIT_SYMBOL_ATLAS[component.id], `${component.id} should have no body`);
		continue;
	}
	const entry = CIRCUIT_SYMBOL_ATLAS[component.id];
	// Without this, adding a component and forgetting to regenerate degrades
	// silently: the name parses and the canvas quietly draws a bare line.
	assert.ok(entry, `${component.id} has no atlas entry — regenerate the atlas`);
	assert.ok(
		entry.polylines.length || entry.circles?.length,
		`${component.id} has no geometry at all`,
	);
	for (const line of entry.polylines) {
		assert.ok(line.length >= 2, `${component.id} has a polyline with one point`);
	}
	assert.ok(entry.halfCm > 0, `${component.id} half-extent ${entry.halfCm}`);
	// The generator compiles a node inside a 3cm box and fails if the symbol
	// reaches the edge, so nothing here should be near it.
	assert.ok(entry.halfCm < 3, `${component.id} reaches ${entry.halfCm}cm from its origin`);

	// A bipole's body sits between its terminals; a node's hangs off a point.
	assert.equal(
		entry.kind === 'node',
		Boolean(component.nodeShape),
		`${component.id}: atlas kind and catalogue placement disagree`,
	);

	// Every component gets an icon, named after its id.
	const paths = CIRCUIT_ICON_PATHS[`c-${component.id}`];
	assert.ok(paths?.length, `${component.id} has no icon`);
	assert.ok(icons.EDITOR_ICONS.circuit.length, 'the tool button icon must exist');

	// A letter can only be drawn where the compiled symbol says one sits.
	if (component.letters) {
		assert.ok(
			(entry.texts ?? []).length >= component.letters.length,
			`${component.id} names ${component.letters.length} letter(s) but the symbol has ${(entry.texts ?? []).length}`,
		);
	}
}

{
	// Node shapes reach the canvas by shape name, bipoles by `to[...]` key.
	const nodeIds = new Set(Object.values(NODE_GLYPHS));
	for (const component of CIRCUIT_CATALOG) {
		if (component.nodeShape) {
			assert.equal(NODE_GLYPHS[component.nodeShape], component.id,
				`${component.nodeShape} does not map to ${component.id}`);
		} else if (!component.plain) {
			assert.equal(BIPOLE_GLYPHS[component.bipole], component.id,
				`to[${component.bipole}] does not map to ${component.id}`);
			assert.ok(!nodeIds.has(component.id), `${component.id} is both a node and a bipole`);
		}
	}
}

for (const [spelling, glyph] of Object.entries(BIPOLE_GLYPHS)) {
	assert.ok(CIRCUIT_SYMBOL_ATLAS[glyph], `to[${spelling}] -> "${glyph}", which has no body`);
	assert.ok(toSegmentPrimitives(A, B, spelling).length > 1, `${spelling} must draw a body`);
}

/* ------------------------------------------------------------- the aliases */

{
	// The point of reading circuitikz's own key table: every spelling of one
	// component reaches the same body. Hand-listing these got 40 of them.
	assert.ok(
		Object.keys(BIPOLE_GLYPHS).length > Object.keys(NODE_GLYPHS).length + 100,
		`only ${Object.keys(BIPOLE_GLYPHS).length} spellings — the alias table did not expand`,
	);
	for (const spelling of ['R', 'resistor', 'american resistor']) {
		assert.equal(BIPOLE_GLYPHS[spelling], 'resistor', `${spelling} is a resistor`);
		assert.equal(circuitBipoleName(spelling), spelling);
	}
	for (const spelling of ['C', 'capacitor']) {
		assert.equal(BIPOLE_GLYPHS[spelling], 'capacitor');
	}
	// `european resistor` is the rectangular body, and shares circuitikz's
	// generic bipole path with `american resistor`. Grouping on the path macro
	// instead of the symbol name would have collapsed the two.
	assert.equal(BIPOLE_GLYPHS['european resistor'], 'resistor-box');
	assert.notEqual(BIPOLE_GLYPHS['american resistor'], BIPOLE_GLYPHS['european resistor']);
	// Same story for the stroke/empty/full diode variants, which differ only
	// by a flag on the same symbol name.
	assert.equal(BIPOLE_GLYPHS['D*'], 'diode');
	assert.equal(BIPOLE_GLYPHS.Do, 'diode-empty');
	assert.equal(BIPOLE_GLYPHS['D-'], 'diode-stroke');
	assert.equal(new Set(['D*', 'Do', 'D-'].map(key => BIPOLE_GLYPHS[key])).size, 3);

	// A name circuitikz does not define must not be smuggled into `to[...]`.
	assert.equal(circuitBipoleName('dependent voltage source'), null);
	// `oscilloscope` is one of those: it used to map to a glyph here, so the
	// canvas drew a circle and the compile then failed on the name. The real
	// key is `oscope`, and the alias table is now generated from circuitikz's
	// own, so an invented name cannot creep back in.
	assert.equal(circuitBipoleName('oscope'), 'oscope');
	assert.equal(circuitBipoleName('oscilloscope'), null);
}

{
	// Three distinct circuitikz symbols that were drawn as one or two cells
	// before, so `to[battery]` showed a symbol the compile did not produce.
	assert.equal(BIPOLE_GLYPHS.battery, 'battery');
	assert.equal(CIRCUIT_SYMBOL_ATLAS.battery.polylines.length, 4, 'plain `battery` is a stack');
	assert.equal(new Set(['battery', 'battery1', 'battery2'].map(key => BIPOLE_GLYPHS[key])).size, 3);
}

/* -------------------------------------------------------- plain bipoles */

for (const name of ['short', 'open']) {
	// Real `to[...]` keys with no body. Falling through to the generic box
	// would invent a component that is not in the source.
	assert.equal(circuitBipoleName(name), name, `${name} must be recognized`);
	assert.deepEqual(
		toSegmentPrimitives(A, B, name),
		[{ kind: 'segment', a: A, b: B }],
		`to[${name}] must draw a bare wire`,
	);
}

/* ------------------------------------------- dependent (controlled) sources */

for (const name of [
	'american controlled voltage source',
	'controlled voltage source',
	'cV',
	'cvsourceAM',
]) {
	assert.equal(circuitBipoleName(name), name, `${name} must be a recognized bipole`);
	assert.equal(kinds(name).circle, undefined, `${name} is a rhombus, never a circle`);
	assert.deepEqual(marks(name), ['+', '−'], `${name} carries the +/- signs`);
	// 2 leads + the 4 rhombus edges.
	assert.equal(kinds(name).segment, 6, `${name} draws a closed four-sided body`);
}

for (const name of ['american controlled current source', 'controlled current source', 'cI', 'cisourceAM']) {
	assert.equal(circuitBipoleName(name), name);
	assert.equal(kinds(name).circle, undefined, `${name} is a rhombus, never a circle`);
	assert.deepEqual(marks(name), [], `${name} carries an arrow, not signs`);
}

{
	assert.equal(kinds('empty controlled source').segment, 6, 'the blank one is just the rhombus');
	assert.deepEqual(marks('empty controlled source'), []);
}

// Independent sources keep their circles — the distinction is the whole point.
assert.equal(kinds('american voltage source').circle, 1);
assert.equal(kinds('american current source').circle, 1);
assert.deepEqual(marks('american voltage source'), ['+', '−']);

// Meters carry their letter, and the two are told apart by it alone: circuitikz
// draws the same circle and needle for both.
assert.deepEqual(marks('ammeter'), ['A']);
assert.deepEqual(marks('voltmeter'), ['V']);

/* ------------------------------------------------------------- the atlas reaches */

{
	// The canvas must draw the atlas, not something derived from it. At a 2cm
	// span the body is at its natural size, so every atlas point should appear
	// verbatim among the primitives.
	const entry = CIRCUIT_SYMBOL_ATLAS.resistor;
	const drawn = new Set(toSegmentPrimitives(A, B, 'R')
		.filter(primitive => primitive.kind === 'segment')
		.flatMap(primitive => [primitive.a, primitive.b])
		.map(point => `${point.x.toFixed(4)},${point.y.toFixed(4)}`));
	for (const [cx, cy] of entry.polylines[0]) {
		// Segment runs along +x from (0,0), so the symbol frame lands at x+1.
		assert.ok(
			drawn.has(`${(cx + 1).toFixed(4)},${cy.toFixed(4)}`),
			`resistor point ${cx},${cy} missing from the canvas`,
		);
	}
}

/* ------------------------------------------------------- bipole bodies */

{
	const primitives = toSegmentPrimitives(A, B, 'R');
	const segments = primitives.filter(primitive => primitive.kind === 'segment');

	// The body never reaches past the terminals it sits between.
	const xs = segments.flatMap(segment => [segment.a.x, segment.b.x]);
	assert.ok(Math.min(...xs) >= A.x - 1e-9 && Math.max(...xs) <= B.x + 1e-9);

	// Both leads are still drawn, so the component connects to the wire.
	assert.ok(segments.some(segment => segment.a.x === A.x && segment.a.y === A.y));
	assert.ok(segments.some(segment => segment.b.x === B.x && segment.b.y === B.y));

	// The zigzag alternates about the axis rather than drifting off it.
	const peaks = CIRCUIT_SYMBOL_ATLAS.resistor.polylines[0]
		.map(([, cy]) => cy).filter(cy => Math.abs(cy) > 1e-6);
	for (let index = 1; index < peaks.length; index++) {
		assert.ok(peaks[index] * peaks[index - 1] < 0, 'teeth must alternate');
	}
}

{
	// A span too short to hold the body shrinks it, so a symbol never spills
	// out of its own segment or swallows both leads.
	const short = { x: 0.5, y: 0 };
	for (const spelling of Object.keys(BIPOLE_GLYPHS)) {
		const xs = toSegmentPrimitives(A, short, spelling)
			.flatMap(primitive => primitive.kind === 'segment'
				? [primitive.a.x, primitive.b.x]
				: primitive.kind === 'circle'
					? [primitive.center.x - primitive.rx, primitive.center.x + primitive.rx]
					: [primitive.at.x]);
		assert.ok(
			Math.min(...xs) >= -1e-9 && Math.max(...xs) <= short.x + 1e-9,
			`${spelling} spills outside a ${short.x}cm span`,
		);
	}

	// Below the cutoff it is a plain wire: a symbol there would be unreadable.
	assert.deepEqual(
		toSegmentPrimitives(A, { x: 0.2, y: 0 }, 'R'),
		[{ kind: 'segment', a: A, b: { x: 0.2, y: 0 } }],
	);
}

{
	// A diagonal component is the same body, rotated — not an axis-aligned one
	// dropped onto a slanted segment.
	const diagonal = toSegmentPrimitives(A, { x: 2, y: 2 }, 'R')
		.filter(primitive => primitive.kind === 'segment');
	const mid = { x: 1, y: 1 };
	const across = diagonal.flatMap(segment => [segment.a, segment.b])
		// distance from the segment's own axis, which runs at 45 degrees
		.map(point => ((point.x - mid.x) - (point.y - mid.y)) / Math.SQRT2);
	assert.ok(Math.max(...across.map(Math.abs)) > 0.1, 'the zigzag must survive rotation');
}

/* --------------------------------------------------------- node geometry */

{
	// A node's origin is the point a wire attaches to, not the middle of its
	// body. Keeping that is the whole reason the generator measures a node
	// against a reference rectangle instead of centring it.
	const ground = CIRCUIT_SYMBOL_ATLAS.ground;
	assert.equal(ground.kind, 'node');
	const groundBox = extent(ground);
	assert.equal(groundBox.maxY, 0, 'a ground hangs entirely below the point it attaches to');
	assert.ok(groundBox.minY < -0.3, 'and hangs a visible distance');

	const vcc = CIRCUIT_SYMBOL_ATLAS.vcc;
	assert.equal(extent(vcc).minY, 0, 'a supply rail rises entirely above its point');

	// A junction dot is centred on the point: it marks the wire it sits on.
	const dot = CIRCUIT_SYMBOL_ATLAS.dot;
	assert.equal(dot.polylines.length, 0);
	assert.equal(dot.circles.length, 1);
	const [cx, cy, r] = dot.circles[0];
	assert.equal(cx, 0);
	assert.equal(cy, 0);
	assert.ok(r > 0.02 && r < 0.12, `junction dot radius ${r}cm`);

	// A logic port's origin is its output pin, so the body is to the left.
	const port = CIRCUIT_SYMBOL_ATLAS['and-port'];
	const portBox = extent(port);
	assert.ok(portBox.minX < -1, 'the gate body sits left of its output pin');
	assert.ok(portBox.maxX < 0.3, 'and barely reaches past it');
}

{
	// The canvas places node geometry at the point, unchanged.
	const at = { x: 3, y: -1.5 };
	const primitives = circuitNodeGlyphPrimitives('ground', at);
	assert.ok(primitives.length >= 4, 'a ground draws a stem and its bars');
	const ys = primitives.flatMap(primitive => [primitive.a.y, primitive.b.y]);
	assert.ok(Math.max(...ys) <= at.y + 1e-9, 'nothing above the attachment point');
	assert.ok(primitives.some(primitive =>
		Math.abs(primitive.a.x - at.x) < 1e-9 && Math.abs(primitive.a.y - at.y) < 1e-9),
	'the stem starts at the point itself');

	// A shape with no entry still marks its point, so the object stays
	// selectable rather than vanishing from the wireframe.
	const unknown = circuitNodeGlyphPrimitives('no such shape', at);
	assert.equal(unknown.length, 1);
	assert.equal(unknown[0].kind, 'circle');
}

/* ------------------------------------------------------------ toolbar icons */

for (const name of ['c-dep-voltage-source', 'c-dep-current-source', 'c-resistor', 'c-ground', 'c-nmos']) {
	assert.ok(CIRCUIT_ICON_PATHS[name]?.length, `${name} icon must exist`);
}

{
	// Every generated icon belongs to a catalogue row, and vice versa.
	const expected = new Set(CIRCUIT_CATALOG
		.filter(component => !component.plain)
		.map(component => `c-${component.id}`));
	assert.deepEqual(new Set(Object.keys(CIRCUIT_ICON_PATHS)), expected);
}

{
	// The resistor icon and the Circuit tool button draw the same zigzag.
	const resistor = CIRCUIT_ICON_PATHS['c-resistor'][1];
	assert.equal(icons.EDITOR_ICONS.circuit[1].d, resistor);

	// It has to read as a zigzag at 24px: tall enough to see, short enough not
	// to look like a spike train. The old hand-drawn icon went through four,
	// six and then seven teeth chasing this by eye.
	//
	// The bounds are a sanity check on circuitikz's own proportions now, not
	// a target to tune to — the icon is traced from the same compiled symbol
	// the canvas draws, so moving them means the symbol itself changed.
	const ys = [...resistor.matchAll(/[ML]\s*(-?[\d.]+)\s+(-?[\d.]+)/g)].map(match => Number(match[2]));
	const swing = Math.max(...ys.map(value => Math.abs(value - 12)));
	assert.ok(swing <= 3.5, `icon zigzag swings ${swing} units off centre — too tall`);
	assert.ok(swing >= 1.5, 'the zigzag must still read as a zigzag');
}

{
	// A bipole icon carries its leads, spanning the full 24-unit box so the
	// icons line up with each other. A node icon must not: leads would say it
	// drops onto a wire, which it does not.
	for (const component of CIRCUIT_CATALOG) {
		if (component.plain) {
			continue;
		}
		const paths = CIRCUIT_ICON_PATHS[`c-${component.id}`];
		const leads = /^M1 12H[\d.-]+M[\d.-]+ 12H23$/;
		if (component.bipole) {
			assert.match(paths[0], leads, `${component.id} icon leads`);
		} else {
			for (const d of paths) {
				assert.doesNotMatch(d, leads, `${component.id} is a node and must not draw leads`);
			}
		}
		// Nothing may escape the box, or icons clip against their neighbours.
		for (const value of [...paths.join(' ').matchAll(/-?\d+(?:\.\d+)?/g)].map(Number)) {
			assert.ok(value >= -1 && value <= 25, `${component.id} icon coordinate ${value} off-box`);
		}
	}
}

console.log(`circuit-symbols: ${CIRCUIT_CATALOG.length} catalogue rows, `
	+ `${Object.keys(CIRCUIT_SYMBOL_ATLAS).length} bodies, `
	+ `${Object.keys(BIPOLE_GLYPHS).length} spellings, `
	+ `${Object.keys(NODE_GLYPHS).length} node shapes, icons + scaling OK`);
