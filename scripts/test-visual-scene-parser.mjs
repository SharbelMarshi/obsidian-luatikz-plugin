/**
 * Scene parser for the visual editor: editable subset recognition, exact
 * statement spans, safe locking of unsupported syntax, multi-picture and
 * implicit-picture handling, and insertion-point computation.
 *
 * Every assertion runs against the shipped src modules — the parser's span
 * arithmetic is exactly the kind of logic that drifts silently when a test
 * keeps its own copy.
 */
import assert from 'node:assert/strict';
import { loadSrcModules } from './loadSrc.mjs';

const { parser } = await loadSrcModules({ parser: 'src/visual/tikzSceneParser.ts' });
const { parseTikzScene, insertionPicture, statementInsertionPoint } = parser;

// --- editable statements ----------------------------------------------------

const body = `\\begin{tikzpicture}
  % keep this comment
  \\draw[->, thick] (0,0) -- (3,2);
  \\draw (1,1) rectangle (2,3);
  \\draw (2,2) circle[radius=1cm];
  \\draw (2,2) ellipse[x radius=2cm, y radius=1cm];
  \\draw (0,0) arc[start angle=0, end angle=90, radius=1cm];
  \\draw (1,0) arc (0:45:2);
  \\draw (0,0) .. controls (1,2) and (3,2) .. (4,0);
  \\node[anchor=west] (label) at (2,1) {$\\alpha$};
  \\coordinate (origin) at (0,0);
  \\draw (5,5) -- ++(1,0) -- +(0,1) -- cycle;
  \\draw (0,0) -| (2,2);
  \\filldraw[blue] (1,1) circle (2pt);
\\end{tikzpicture}`;

const scene = parseTikzScene(body);
assert.equal(scene.pictures.length, 1);
assert.equal(scene.pictures[0].implicit, false);
assert.equal(scene.pictures[0].editable, true);

const types = scene.objects.map(object => object.type);
assert.deepEqual(types, [
	'path', 'path', 'path', 'path', 'path', 'path', 'path',
	'node', 'node', 'path', 'path', 'path',
]);

// Spans slice back to the exact statement text, including the semicolon.
for (const object of scene.objects) {
	const text = body.slice(object.span.from, object.span.to);
	assert.ok(text.startsWith('\\'), `span start off: ${JSON.stringify(text)}`);
	assert.ok(text.endsWith(';'), `span end off: ${JSON.stringify(text)}`);
}

// Options span excludes the brackets.
const arrow = scene.objects[0];
assert.equal(body.slice(arrow.optionsSpan.from, arrow.optionsSpan.to), '->, thick');

// Coordinate tokens carry resolved absolute positions; ++ chains resolve.
const relPath = scene.objects[9];
const coords = relPath.elements.filter(element => element.kind === 'coord');
assert.deepEqual(coords.map(element => element.coord.prefix), ['', '++', '+']);
assert.deepEqual(coords[1].coord.resolved, { x: 6, y: 5 });
assert.deepEqual(coords[2].coord.resolved, { x: 6, y: 6 });

// Node parse: name, options, at, text span.
const node = scene.objects[7];
assert.equal(node.command, 'node');
assert.equal(node.name, 'label');
assert.equal(node.text, '$\\alpha$');
assert.deepEqual(node.at.resolved, { x: 2, y: 1 });
assert.equal(body.slice(node.textSpan.from, node.textSpan.to), '$\\alpha$');

const coordStmt = scene.objects[8];
assert.equal(coordStmt.command, 'coordinate');
assert.equal(coordStmt.textSpan, null);

// Legacy circle radius keeps its unit out of the value span.
const legacyCircle = scene.objects[11];
const circleEl = legacyCircle.elements.find(element => element.kind === 'circle');
assert.equal(body.slice(circleEl.radius.valueSpan.from, circleEl.radius.valueSpan.to), '2');
assert.equal(circleEl.radius.unit, 'pt');

// Arc via options and via legacy colon form.
const arcOptions = scene.objects[4].elements.find(element => element.kind === 'arc');
assert.equal(arcOptions.startAngle.value, 0);
assert.equal(arcOptions.endAngle.value, 90);
const arcLegacy = scene.objects[5].elements.find(element => element.kind === 'arc');
assert.equal(arcLegacy.endAngle.value, 45);
assert.equal(arcLegacy.radius.cm, 2);

// --- locking, never guessing ------------------------------------------------

const lockedBody = `\\begin{tikzpicture}[cm={1,0,0,1,(0,0)}]
  \\draw (0,0) -- (1,1);
\\end{tikzpicture}
\\begin{tikzpicture}
  \\foreach \\x in {0,1,2} { \\draw (\\x,0) -- (\\x,1); }
  \\draw (0,0) to[bend left] (2,2);
  \\draw (a) -- (b);
  \\draw (0,0) -- (30:1);
  \\begin{scope}[shift={(1,1)}]
    \\draw (0,0) -- (1,0);
  \\end{scope}
  \\tikzset{my/.style={thick}}
  \\draw[my] (0,0) -- (1,0);
\\end{tikzpicture}`;

const lockedScene = parseTikzScene(lockedBody);
assert.equal(lockedScene.pictures.length, 2);
assert.equal(lockedScene.pictures[0].editable, false, 'cm= must lock the picture');

const p0 = lockedScene.objects.filter(object => object.pictureIndex === 0);
assert.equal(p0[0].type, 'locked');
assert.match(p0[0].reason, /"cm=/, 'lock reason must name the offending option');

// Mappable transforms no longer lock: rotate/shift/scale pictures are editable
// and carry the full affine transform.
const rotated = parseTikzScene(
	'\\begin{tikzpicture}[rotate=90]\n\\draw (1,0) -- (2,0);\n\\end{tikzpicture}',
);
assert.equal(rotated.pictures[0].editable, true, 'rotate must stay editable');
assert.equal(rotated.objects[0].type, 'path');
const rt = rotated.pictures[0].transform;
assert.ok(Math.abs(rt.a) < 1e-9 && Math.abs(rt.b - 1) < 1e-9, 'rotate=90 transform');

const shifted = parseTikzScene(
	'\\begin{tikzpicture}[shift={(1,2)}, scale=2]\n\\draw (0,0) -- (1,0);\n\\end{tikzpicture}',
);
assert.equal(shifted.pictures[0].editable, true, 'shift must stay editable');
assert.deepEqual(
	{ tx: shifted.pictures[0].transform.tx, ty: shifted.pictures[0].transform.ty },
	{ tx: 1, ty: 2 },
);
assert.equal(shifted.pictures[0].transform.a, 2);

// Unit-vector overrides are affine too: x=1cm/y=1cm is exactly the default,
// x=0.5cm halves the x axis, and coordinate forms set full columns.
const unitDefault = parseTikzScene(
	'\\begin{tikzpicture}[x=1cm, y=1cm]\n\\draw (0,0) -- (1,0);\n\\end{tikzpicture}',
);
assert.equal(unitDefault.pictures[0].editable, true, 'x=1cm must stay editable');
assert.deepEqual(unitDefault.pictures[0].transform, { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 });
assert.equal(unitDefault.objects[0].type, 'path');

const unitHalf = parseTikzScene(
	'\\begin{tikzpicture}[x=0.5cm, y={(0cm,2cm)}]\n\\draw (0,0) -- (1,0);\n\\end{tikzpicture}',
);
assert.equal(unitHalf.pictures[0].editable, true);
assert.equal(unitHalf.pictures[0].transform.a, 0.5);
assert.equal(unitHalf.pictures[0].transform.d, 2);

// Native function plots are editable path objects: the expression must
// compile under pgfmath semantics, domain/samples/shift come from options.
const plotScene = parseTikzScene(
	'\\begin{tikzpicture}\n\\draw[thick, domain=0:2, samples=40, shift={(1, -0.5)}] plot (\\x, {0.5*sin(deg(\\x))});\n\\end{tikzpicture}',
);
assert.equal(plotScene.objects[0].type, 'path', 'supported plot form is editable');
assert.equal(plotScene.objects[0].elements[0].kind, 'plot');
assert.deepEqual(plotScene.objects[0].plotDomain, { from: 0, to: 2 });
assert.equal(plotScene.objects[0].plotSamples, 40);
assert.deepEqual(plotScene.objects[0].optionShift, { x: 1, y: -0.5 });

const plotLocked = parseTikzScene(
	'\\begin{tikzpicture}\n\\draw plot coordinates {(0,0) (1,1)};\n\\draw plot (\\x, {undefinedfn(\\x)});\n\\end{tikzpicture}',
);
assert.equal(plotLocked.objects[0].type, 'locked', 'coordinate-list plots stay source-only');
assert.equal(plotLocked.objects[1].type, 'locked', 'unknown functions stay source-only');

const rotateAround = parseTikzScene(
	'\\begin{tikzpicture}[rotate around={90:(1,1)}]\n\\draw (1,1) -- (2,1);\n\\end{tikzpicture}',
);
assert.equal(rotateAround.pictures[0].editable, true, 'rotate around must stay editable');
const ra = rotateAround.pictures[0].transform;
// (1,1) is the fixed point of the rotation.
assert.ok(Math.abs(ra.a * 1 + ra.c * 1 + ra.tx - 1) < 1e-9);
assert.ok(Math.abs(ra.b * 1 + ra.d * 1 + ra.ty - 1) < 1e-9);

const p1 = lockedScene.objects.filter(object => object.pictureIndex === 1);
const reasons = p1.map(object => (object.type === 'locked' ? object.reason : 'editable'));
assert.match(reasons[0], /foreach/);
// `to[...]` segments are editable since the circuit tools landed: options are
// preserved verbatim and the endpoints stay draggable.
assert.equal(reasons[1], 'editable'); // to[bend left]
// `(a)` and `(b)` are names no node in the picture declares. The statement is
// still source-only, but the reason now says which part the editor could not
// place rather than blaming the syntax — the syntax is fine.
assert.equal(reasons[2], 'refers to a coordinate the visual editor cannot resolve');
// Polar is editable since Phase 3.2: `(30:2)` is as numeric as `(1.73, 1)`,
// and the writer puts a dragged one back in polar form.
assert.equal(reasons[3], 'editable'); // polar
// A `shift={(1,1)}` scope is a transform frame the editor can mirror, so its
// contents are editable since Phase 5 — drawn through the frame, patched in
// the coordinates the source actually writes.
assert.equal(reasons[4], 'editable');
const scoped = p1[4];
assert.ok(scoped.scopeTransform, 'the scope frame rides along with the object');
assert.deepEqual(
	[scoped.scopeTransform.tx, scoped.scopeTransform.ty],
	[1, 1],
	'and it is the shift the scope asked for',
);
// The custom user style is preserved and the statement stays editable —
// unknown option tokens are not a reason to lock.
assert.equal(reasons[5], 'editable');

// The foreach span covers the braced body without a trailing semicolon.
const foreachObject = p1[0];
const foreachText = lockedBody.slice(foreachObject.span.from, foreachObject.span.to);
assert.ok(foreachText.startsWith('\\foreach'));
assert.ok(foreachText.trimEnd().endsWith('}'));

// A diagnostic reports the locked statements without failing the parse.
assert.ok(lockedScene.diagnostics.some(diagnostic => /source-only/.test(diagnostic.message)));

// --- `to` segments and circuitikz bipoles ------------------------------------

const circuitScene = parseTikzScene([
	'\\begin{tikzpicture}',
	'\\draw (0,0) to[R] (2,0);',
	'\\draw[blue] (0,-1) to[battery1, l=$U$] (2,-1);',
	'\\draw (0,-2) to (2,-2);',
	'\\node[ground] at (1,-3) {};',
	'\\end{tikzpicture}',
].join('\n'));
assert.equal(circuitScene.objects.filter(object => object.type === 'locked').length, 0,
	'circuit statements parse as editable objects');
const resistor = circuitScene.objects[0];
assert.equal(resistor.elements[1].kind, 'toOp');
assert.equal(resistor.elements[1].options, 'R', 'bipole options captured');
const battery = circuitScene.objects[1];
assert.equal(battery.elements[1].options, 'battery1, l=$U$');
assert.equal(circuitScene.objects[2].elements[1].kind, 'toOp');
assert.equal(circuitScene.objects[2].elements[1].optionsSpan, null, 'plain `to` supported');
assert.equal(circuitScene.objects[3].type, 'node', 'ground is an editable node');

// --- implicit picture (no environment) --------------------------------------

const implicitScene = parseTikzScene('\\draw (0,0) -- (1,1);\n');
assert.equal(implicitScene.pictures.length, 1);
assert.equal(implicitScene.pictures[0].implicit, true);
assert.equal(implicitScene.objects.length, 1);
assert.equal(implicitScene.objects[0].type, 'path');

// --- insertion points -------------------------------------------------------

const emptyScene = parseTikzScene('\\begin{tikzpicture}\n\\end{tikzpicture}');
const emptyPoint = statementInsertionPoint(emptyScene, insertionPicture(emptyScene));
assert.equal(emptyScene.source.slice(0, emptyPoint.offset).endsWith('\n'), true);
assert.equal(emptyPoint.needsLeadingNewline, false);

const indented = parseTikzScene('\\begin{tikzpicture}\n    \\draw (0,0) -- (1,1);\n\\end{tikzpicture}');
const indentedPoint = statementInsertionPoint(indented, insertionPicture(indented));
assert.equal(indentedPoint.indent, '    ');

// Insertion goes to the last picture when several exist.
const multi = parseTikzScene([
	'\\begin{tikzpicture}', '\\draw (0,0) -- (1,1);', '\\end{tikzpicture}',
	'middle prose stays untouched',
	'\\begin{tikzpicture}', '\\draw (2,2) -- (3,3);', '\\end{tikzpicture}',
].join('\n'));
assert.equal(multi.pictures.length, 2);
assert.equal(insertionPicture(multi).index, 1);
assert.equal(multi.objects.length, 2);
assert.equal(multi.objects[0].pictureIndex, 0);
assert.equal(multi.objects[1].pictureIndex, 1);

// Picture scale is read from the environment options.
const scaled = parseTikzScene('\\begin{tikzpicture}[scale=2, yscale=0.5]\n\\draw (1,1) -- (2,2);\n\\end{tikzpicture}');
assert.deepEqual(scaled.pictures[0].scale, { x: 2, y: 0.5 });
assert.equal(scaled.pictures[0].editable, true);


/* --- coordinates borrowed from another object ------------------------------ */

{
	// A wire dropped on a transistor's gate is written as `(Q1.gate)`, so the
	// wire follows the transistor when it moves. The editor has to be able to
	// read that back: without it the statement would lock and the wire would
	// vanish from the canvas the moment it was drawn.
	const scene = parseTikzScene([
		'\\begin{tikzpicture}',
		'\\node[nmos] (Q1) at (2,1) {};',
		'\\draw (Q1.gate) -- (0,1);',
		'\\draw (Q1.drain) -- ++(0,1);',
		'\\end{tikzpicture}',
	].join('\n'));
	assert.equal(scene.objects.filter(object => object.type === 'locked').length, 0);

	const [, gate, drain] = scene.objects;
	const at = object => object.elements
		.filter(element => element.kind === 'coord')
		.map(element => element.coord.resolved);
	// circuitikz puts an nmos gate 0.98cm left of the node's origin.
	assert.ok(Math.abs(at(gate)[0].x - 1.02) < 0.01, `gate x ${at(gate)[0].x}`);
	assert.ok(Math.abs(at(gate)[0].y - 1) < 1e-9);
	// A `++` chain measures from the reference, which is only known after the
	// node is: the chain is resolved a second time once it is.
	assert.ok(Math.abs(at(drain)[0].y - 1.77) < 0.01, `drain y ${at(drain)[0].y}`);
	assert.ok(Math.abs(at(drain)[1].y - 2.77) < 0.01, 'the ++ hop follows the reference');
	// The reference is recorded, so an editor can tell an anchored endpoint
	// from one that merely happens to sit on a pin.
	assert.deepEqual(
		scene.objects[1].elements.find(element => element.kind === 'coord').coord.ref,
		{ node: 'Q1', anchor: 'gate' },
	);
}

{
	// A node may be placed at another node's pin, and a third may refer to it:
	// resolution iterates rather than assuming one level.
	const scene = parseTikzScene([
		'\\begin{tikzpicture}',
		'\\node[nmos] (Q1) at (2,1) {};',
		'\\node[ground] (G) at (Q1.source) {};',
		'\\draw (G) -- (0,0);',
		'\\end{tikzpicture}',
	].join('\n'));
	assert.equal(scene.objects.filter(object => object.type === 'locked').length, 0);
	const ground = scene.objects[1];
	assert.ok(Math.abs(ground.at.resolved.y - 0.23) < 0.01, `ground y ${ground.at.resolved.y}`);
	assert.deepEqual(ground.at.ref, { node: 'Q1', anchor: 'source' });
	const wire = scene.objects[2].elements.filter(element => element.kind === 'coord');
	assert.ok(Math.abs(wire[0].coord.resolved.y - 0.23) < 0.01, 'the wire starts at the ground');
}

{
	// A plain `\coordinate` is a node too, so `(a)` resolves the same way.
	const scene = parseTikzScene(
		'\\begin{tikzpicture}\n\\coordinate (a) at (1,2);\n\\draw (a) -- (3,4);\n\\end{tikzpicture}',
	);
	assert.equal(scene.objects.filter(object => object.type === 'locked').length, 0);
	const start = scene.objects[1].elements.find(element => element.kind === 'coord').coord;
	assert.deepEqual(start.resolved, { x: 1, y: 2 });
}

{
	// An anchor that is real LaTeX but not one the editor knows where to put
	// (every pgf shape has `north`, `text` and a dozen internals) locks the
	// statement rather than guessing at a position.
	const scene = parseTikzScene([
		'\\begin{tikzpicture}',
		'\\node[nmos] (Q1) at (2,1) {};',
		'\\draw (Q1.north) -- (0,1);',
		'\\end{tikzpicture}',
	].join('\n'));
	const locked = scene.objects.filter(object => object.type === 'locked');
	assert.equal(locked.length, 1);
	assert.match(locked[0].reason, /cannot resolve/);
	// The node itself is untouched: one bad reference is not the picture's bug.
	assert.equal(scene.objects[0].type, 'node');
}

{
	// A reference cannot reach into another picture, where TikZ could not
	// resolve it either.
	const scene = parseTikzScene([
		'\\begin{tikzpicture}\n\\node[nmos] (Q1) at (0,0) {};\n\\end{tikzpicture}',
		'\\begin{tikzpicture}\n\\draw (Q1.gate) -- (1,0);\n\\end{tikzpicture}',
	].join('\n'));
	assert.equal(scene.objects.filter(object => object.type === 'locked').length, 1);
}

// --- polar coordinates ------------------------------------------------------

{
	// `(angle:radius)` resolves to a position like any other point, so a
	// statement using it is drawn and editable rather than locked.
	const scene = parseTikzScene('\\begin{tikzpicture}\n\\draw (0:2) -- (90:2) -- (210:1.5cm);\n\\end{tikzpicture}');
	const path = scene.objects.find(object => object.type === 'path');
	assert.ok(path, 'a polar path is not locked');
	const points = path.elements.filter(element => element.kind === 'coord').map(element => element.coord);
	assert.ok(points.every(point => point.polar), 'every point remembers it was polar');
	const near = (point, x, y) => Math.hypot(point.resolved.x - x, point.resolved.y - y) < 1e-3;
	assert.ok(near(points[0], 2, 0), `0:2 → (2,0): ${JSON.stringify(points[0].resolved)}`);
	assert.ok(near(points[1], 0, 2), `90:2 → (0,2): ${JSON.stringify(points[1].resolved)}`);
	assert.ok(near(points[2], -1.299, -0.75), `210:1.5cm: ${JSON.stringify(points[2].resolved)}`);
	assert.equal(points[2].polar.unit, 'cm', 'the unit is kept for the write-back');
	assert.equal(points[0].polar.unit, '', 'a bare radius has no unit');

	// Relative polar offsets chain like relative cartesian ones.
	const chained = parseTikzScene('\\begin{tikzpicture}\n\\draw (1,1) -- ++(0:2) -- ++(90:1);\n\\end{tikzpicture}')
		.objects.find(object => object.type === 'path')
		.elements.filter(element => element.kind === 'coord')
		.map(element => element.coord.resolved);
	assert.ok(Math.hypot(chained[1].x - 3, chained[1].y - 1) < 1e-3, JSON.stringify(chained[1]));
	assert.ok(Math.hypot(chained[2].x - 3, chained[2].y - 2) < 1e-3, JSON.stringify(chained[2]));

	// A malformed one still locks rather than guessing.
	const bad = parseTikzScene('\\begin{tikzpicture}\n\\draw (0:) -- (1,1);\n\\end{tikzpicture}');
	assert.equal(bad.objects.filter(object => object.type === 'locked').length, 1);
}

// --- \matrix is seen ---------------------------------------------------------

{
	// It used to produce no object at all: nothing in the Objects panel, no
	// ghost, no diagnostic. The user's statement was invisible to the editor
	// and they were never told.
	const scene = parseTikzScene([
		'\\begin{tikzpicture}',
		'\\matrix[row sep=3mm] (m) at (0,0) { \\node {a}; & \\node {b}; \\\\ };',
		'\\draw (0,0) -- (1,1);',
		'\\end{tikzpicture}',
	].join('\n'));
	const matrix = scene.objects.find(object => object.command === 'matrix');
	assert.ok(matrix, 'the matrix is an object now');
	assert.equal(matrix.type, 'locked', 'and a locked one — it is not editable');
	assert.match(matrix.reason, /source-only/);
	// Its span covers the whole statement, semicolons inside the body and all.
	assert.ok(scene.source.slice(matrix.span.from, matrix.span.to).endsWith('};'),
		'the span ends at the statement, not at the first inner semicolon');
	// And the statement after it still parses, which is the real risk of
	// scanning a body full of `;` and `&`.
	assert.ok(scene.objects.some(object => object.type === 'path'), 'the next statement survives');
	assert.ok(scene.diagnostics.some(diagnostic => /source-only/.test(diagnostic.message)),
		'the user is told');
}

// --- scopes -----------------------------------------------------------------

{
	// A scope is a transform frame, and a style-only scope is no frame at
	// all: `[thick, blue]` names no transform key, so the contents are drawn
	// and edited exactly as they would be at picture level.
	const style = parseTikzScene([
		'\\begin{tikzpicture}',
		'\\begin{scope}[thick, blue]',
		'\\draw (0,0) -- (1,1);',
		'\\end{scope}',
		'\\end{tikzpicture}',
	].join('\n'));
	const styled = style.objects[0];
	assert.equal(styled.type, 'path', 'a style scope does not lock its contents');
	assert.equal(styled.scopeTransform, undefined, 'and carries no frame');

	// Transform scopes compose outwards, so a shift around a scale puts the
	// contents where TikZ would.
	const nested = parseTikzScene([
		'\\begin{tikzpicture}',
		'\\begin{scope}[shift={(2,0)}]',
		'\\begin{scope}[scale=2]',
		'\\draw (0,0) -- (1,1);',
		'\\end{scope}',
		'\\end{scope}',
		'\\draw (0,0) -- (3,0);',
		'\\end{tikzpicture}',
	].join('\n'));
	const inner = nested.objects[0];
	assert.equal(inner.type, 'path');
	assert.deepEqual(
		[inner.scopeTransform.a, inner.scopeTransform.d, inner.scopeTransform.tx],
		[2, 2, 2],
		'scale inside shift',
	);
	// The coordinates themselves are untouched: a scope changes where a
	// statement draws, not what it says.
	const written = inner.elements.filter(element => element.kind === 'coord')
		.map(element => [element.coord.x, element.coord.y]);
	assert.deepEqual(written, [[0, 0], [1, 1]]);
	// And `\end{scope}` really ends it.
	assert.equal(nested.objects[1].scopeTransform, undefined, 'the frame is popped');

	// A scope option the editor cannot mirror locks its contents, with the
	// same kind of reason a picture option gets.
	const refused = parseTikzScene([
		'\\begin{tikzpicture}',
		'\\begin{scope}[cm={1,0,0,1,(0,0)}]',
		'\\draw (0,0) -- (1,1);',
		'\\begin{scope}[scale=2]',
		'\\draw (0,0) -- (1,0);',
		'\\end{scope}',
		'\\end{scope}',
		'\\end{tikzpicture}',
	].join('\n'));
	assert.equal(refused.objects.length, 2);
	for (const object of refused.objects) {
		assert.equal(object.type, 'locked', 'the lock is inherited by inner scopes');
		assert.match(object.reason, /scope's "cm=/);
	}
}

// --- \shade, \shadedraw and \pattern are paths, not source-only -------------
{
	const scene = parseTikzScene([
		'\\begin{tikzpicture}',
		'  \\shade (0,0) rectangle (2,1);',
		'  \\shadedraw[top color=red, bottom color=white] (0,2) rectangle (2,3);',
		'  \\pattern[pattern=bricks] (3,0) rectangle (5,1);',
		'\\end{tikzpicture}',
	].join('\n'));
	assert.deepEqual(
		scene.objects.map(object => object.type), ['path', 'path', 'path'],
		scene.objects.map(object => object.reason).join(' | '),
	);
	assert.deepEqual(
		scene.objects.map(object => object.command), ['shade', 'shadedraw', 'pattern'],
	);
	// The geometry is read, so they move, align and snap like any other path.
	assert.deepEqual(
		scene.objects[0].elements.filter(element => element.kind === 'coord')
			.map(element => [element.coord.x, element.coord.y]),
		[[0, 0], [2, 1]],
	);
	// And nothing is reported as preserved-but-uneditable.
	assert.deepEqual(scene.diagnostics, []);
}

console.log('visual-scene-parser: ok');