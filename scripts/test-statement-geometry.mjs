import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildSync } from 'esbuild';

const outDir = mkdtempSync(join(tmpdir(), 'luatikz-geometry-'));
const outFile = join(outDir, 'tikzStatementGeometry.mjs');
buildSync({
	entryPoints: ['src/latex/tikzStatementGeometry.ts'],
	bundle: true,
	format: 'esm',
	outfile: outFile,
	logLevel: 'silent',
});
const geometry = await import(pathToFileURL(outFile).href);
rmSync(outDir, { recursive: true, force: true });

const { buildTikzGeometryMap, findStatementAt, geometryFitsPicture, parseLengthCm, parsePictureScale } = geometry;

// Body of a ```tikz block: line 0 is \begin{tikzpicture}.
const BLOCK = String.raw`\begin{tikzpicture}
\draw (0,0) -- (2,0);
\draw[->] (0,1) -- (2,1);
\draw[red] (3,0) circle (0.5);
\node at (1,2) {Hello};
\fill[blue] (4,0) rectangle (5,1);
\draw (0,-1) -- (1,-2) -- (2,-1);
\end{tikzpicture}`;

const map = buildTikzGeometryMap(BLOCK);
assert.equal(map.statements.length, 6, 'one statement per drawing command');
assert.deepEqual(
	map.statements.map(s => s.startLine),
	[1, 2, 3, 4, 5, 6],
);

function lineAt(x, y, tolerance = 0.2) {
	const found = findStatementAt(map, { x, y }, tolerance);
	return found ? found.startLine : null;
}

// on the ink of each statement
assert.equal(lineAt(1, 0), 1, 'midpoint of the first segment');
assert.equal(lineAt(1, 1), 2, 'midpoint of the arrow segment');
assert.equal(lineAt(3, 0.5), 3, 'top of the circle');
assert.equal(lineAt(3.5, 0), 3, 'right of the circle');
assert.equal(lineAt(1, 2), 4, 'the node anchor');
assert.equal(lineAt(4.5, 0.5), 5, 'inside the filled rectangle');
assert.equal(lineAt(1, -2), 6, 'the polyline vertex');

// an unstroked circle interior is not part of the statement
assert.equal(lineAt(3, 0), null, 'centre of an unfilled circle is empty space');

// nothing matches far away from every shape
assert.equal(lineAt(20, 20), null, 'far from the picture');

// the arrow tip sits past the segment end but still belongs to its own line
assert.equal(lineAt(2.05, 1), 2, 'arrow head near (2,1)');

// picture-level scale
assert.deepEqual(parsePictureScale(String.raw`\begin{tikzpicture}[scale=2]`), { x: 2, y: 2 });
assert.deepEqual(
	parsePictureScale(String.raw`\begin{tikzpicture}[xscale=3, yscale=0.5]`),
	{ x: 3, y: 0.5 },
);
assert.deepEqual(parsePictureScale(String.raw`\begin{tikzpicture}`), { x: 1, y: 1 });

const scaled = buildTikzGeometryMap(String.raw`\begin{tikzpicture}[scale=2]
\draw (0,0) -- (1,0);
\end{tikzpicture}`);
assert.equal(findStatementAt(scaled, { x: 2, y: 0 }, 0.2)?.startLine, 1, 'scaled endpoint');
assert.equal(findStatementAt(scaled, { x: 3, y: 0 }, 0.2), null, 'past the scaled endpoint');

// relative coordinates
const relative = buildTikzGeometryMap(String.raw`\begin{tikzpicture}
\draw (1,1) -- ++(2,0) -- ++(0,2);
\end{tikzpicture}`);
assert.equal(findStatementAt(relative, { x: 3, y: 2 }, 0.2)?.startLine, 1, '++ chain');
assert.equal(findStatementAt(relative, { x: 2, y: 3 }, 0.2), null, 'not a mirror of the chain');

// multi-line statements cover every line they span
const wrapped = buildTikzGeometryMap(String.raw`\begin{tikzpicture}
\draw (0,0)
  -- (2,0)
  -- (2,2);
\end{tikzpicture}`);
assert.equal(wrapped.statements.length, 1);
assert.equal(wrapped.statements[0].startLine, 1);
assert.equal(wrapped.statements[0].endLine, 3);

// comments never start a statement
const commented = buildTikzGeometryMap(String.raw`\begin{tikzpicture}
% \draw (9,9) -- (9,0);
\draw (0,0) -- (1,0);
\end{tikzpicture}`);
assert.equal(commented.statements.length, 1);
assert.equal(commented.statements[0].startLine, 2);

// statements without parseable coordinates are skipped rather than guessed at
const symbolic = buildTikzGeometryMap(String.raw`\begin{tikzpicture}
\node (a) [right of=b] {x};
\end{tikzpicture}`);
assert.equal(symbolic.statements.length, 0);
assert.equal(symbolic.bounds, null);

// lengths
assert.equal(parseLengthCm('0.5'), 0.5);
assert.equal(parseLengthCm('3mm'), 0.30000000000000004);
assert.ok(Math.abs(parseLengthCm('28.452756pt') - 1) < 1e-6);
assert.equal(parseLengthCm('nonsense'), null);

// picture-fit guard
assert.equal(geometryFitsPicture(map, { minX: -0.2, minY: -2.2, maxX: 5.2, maxY: 2.4 }), true);
assert.equal(geometryFitsPicture(map, { minX: 40, minY: 40, maxX: 41, maxY: 41 }), false);
assert.equal(geometryFitsPicture(symbolic, { minX: 0, minY: 0, maxX: 1, maxY: 1 }), false);

// --- named coordinates ------------------------------------------------------

// A flowchart is nodes plus named edges. This module used to draw the nodes
// and not one edge between them, which on mobile is the whole picture: the
// compiled underlay is skipped without a calibration bbox and TikZJax emits
// none.
{
	const flow = buildTikzGeometryMap(String.raw`\begin{tikzpicture}
\node[draw, rectangle] (a) at (0,0) {Start};
\node[draw, rectangle] (b) at (4,0) {End};
\draw[->] (a) -- (b);
\draw (a.north) -- (b);
\node[nmos] (Q1) at (0,-3) {};
\draw (-3,-3) -- (Q1.gate);
\draw (missing) -- (1,1);
\end{tikzpicture}`);
	const segmentsOn = line => flow.statements
		.filter(statement => statement.startLine === line)
		.flatMap(statement => statement.shapes)
		.filter(shape => shape.kind === 'segment');

	const edge = segmentsOn(3);
	assert.equal(edge.length, 1, 'the named edge is drawn');
	assert.deepEqual([edge[0].a, edge[0].b], [{ x: 0, y: 0 }, { x: 4, y: 0 }]);

	// An anchor this module does not know falls back to the node's own
	// position — wrong by millimetres beats absent.
	const anchored = segmentsOn(4);
	assert.deepEqual([anchored[0].a, anchored[0].b], [{ x: 0, y: 0 }, { x: 4, y: 0 }]);

	// A circuit terminal it does know lands on the real pin, which is a
	// centimetre out from the node — far enough to matter for hit testing.
	const pin = segmentsOn(6);
	assert.equal(pin.length, 1);
	assert.ok(Math.abs(pin[0].b.x - -0.98) < 1e-6 && pin[0].b.y === -3,
		`gate pin: ${JSON.stringify(pin[0].b)}`);

	// A name nothing declares is not invented: the statement keeps only the
	// point it really has, rather than a segment to nowhere.
	assert.equal(segmentsOn(7).length, 0);

	// The declaration itself is not a point to draw — a node must not pick up
	// a second shape from its own `(a)`.
	const nodeShapes = flow.statements.filter(statement => statement.startLine === 1)[0].shapes;
	assert.equal(nodeShapes.length, 1);
	assert.deepEqual(nodeShapes[0], { kind: 'point', at: { x: 0, y: 0 } });
}

{
	// Picture scale applies to a named position exactly as to a numeric one.
	const scaled = buildTikzGeometryMap(String.raw`\begin{tikzpicture}[scale=2]
\coordinate (a) at (1,0);
\draw (a) -- (2,0);
\end{tikzpicture}`);
	const segment = scaled.statements.flatMap(statement => statement.shapes)
		.find(shape => shape.kind === 'segment');
	assert.deepEqual([segment.a, segment.b], [{ x: 2, y: 0 }, { x: 4, y: 0 }]);
}

// --- relative node placement ------------------------------------------------

{
	// `right=of a` is how most flowcharts are written, and a node placed that
	// way carries no coordinate of its own — it used to produce nothing at
	// all, which is most of the picture in a diagram built this way.
	const placed = buildTikzGeometryMap(String.raw`\begin{tikzpicture}[node distance=2cm]
\node[draw] (a) at (0,0) {A};
\node[draw, right=of a] (b) {B};
\node[draw, below=1cm of b] (c) {C};
\node[draw, right of=c] (d) {D};
\node[draw, above right=of a] (e) {E};
\draw (a) -- (b) -- (c) -- (d);
\node[draw, right=of nowhere] (z) {Z};
\end{tikzpicture}`);
	const pointOn = line => placed.statements
		.filter(statement => statement.startLine === line)
		.flatMap(statement => statement.shapes)
		.find(shape => shape.kind === 'point');

	// The picture's node distance is used when the option gives none, and an
	// explicit one wins.
	assert.deepEqual(pointOn(2).at, { x: 2, y: 0 }, 'right=of a, node distance 2cm');
	assert.deepEqual(pointOn(3).at, { x: 2, y: -1 }, 'below=1cm of b');
	// The pre-positioning spelling `right of=` is understood too.
	assert.deepEqual(pointOn(4).at, { x: 4, y: -1 }, 'right of=c');
	const diagonal = pointOn(5).at;
	assert.ok(Math.abs(diagonal.x - 1.414) < 1e-2 && Math.abs(diagonal.y - 1.414) < 1e-2,
		`above right=of a: ${JSON.stringify(diagonal)}`);

	// And the edges between them are drawn, which is the point of all this.
	const edges = placed.statements.filter(statement => statement.startLine === 6)
		.flatMap(statement => statement.shapes);
	assert.equal(edges.length, 3);
	assert.deepEqual([edges[0].a, edges[0].b], [{ x: 0, y: 0 }, { x: 2, y: 0 }]);

	// A target nothing declares stays unknown rather than being invented.
	assert.equal(pointOn(7), undefined);
}

console.log('statement-geometry: fixtures OK');
