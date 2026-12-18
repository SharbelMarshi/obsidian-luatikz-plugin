/**
 * End-to-end compiles through the real wrapper. Skips when LuaLaTeX is not
 * installed, so contributors without a TeX distribution can still run the suite.
 *
 * The load-bearing case is "every font chain misses": that is the Linux/Windows
 * bug where a hardcoded macOS font name aborted every render, and it is the one
 * thing unit tests cannot prove.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildSync } from 'esbuild';

const LUALATEX_CANDIDATES = [
	'/Library/TeX/texbin/lualatex',
	'/usr/local/bin/lualatex',
	'/usr/bin/lualatex',
];

function findLuaLatex() {
	for (const candidate of LUALATEX_CANDIDATES) {
		if (existsSync(candidate)) {
			return candidate;
		}
	}
	try {
		return execFileSync('which', ['lualatex'], { stdio: 'pipe' }).toString().trim() || null;
	} catch {
		return null;
	}
}

const lualatex = findLuaLatex();
if (!lualatex) {
	console.log('lualatex-compile: skipped (LuaLaTeX not installed)');
	process.exit(0);
}

const outDir = mkdtempSync(join(tmpdir(), 'luatikz-compile-'));
for (const [entry, name] of [
	['src/core/tikzSource.ts', 'tikzSource'],
	['src/latex/latexErrorMapping.ts', 'latexErrorMapping'],
	['src/visual/circuitCatalog.ts', 'circuitCatalog'],
	['src/visual/circuitSymbolAtlas.generated.ts', 'circuitSymbolAtlas'],
]) {
	buildSync({ entryPoints: [entry], bundle: true, format: 'esm', outfile: join(outDir, `${name}.mjs`), logLevel: 'silent' });
}
const { buildLatexDocument, prepareTikzRenderSource } = await import(pathToFileURL(join(outDir, 'tikzSource.mjs')).href);
const { formatLatexErrorWithLineMapping } = await import(pathToFileURL(join(outDir, 'latexErrorMapping.mjs')).href);
const { CIRCUIT_CATALOG } = await import(pathToFileURL(join(outDir, 'circuitCatalog.mjs')).href);
const { NODE_PINS, NODE_GLYPHS } = await import(pathToFileURL(join(outDir, 'circuitSymbolAtlas.mjs')).href);
rmSync(outDir, { recursive: true, force: true });

function compile(tex) {
	const work = mkdtempSync(join(tmpdir(), 'luatikz-job-'));
	writeFileSync(join(work, 'job.tex'), tex);
	try {
		// Same flags LuaLatexRenderer ships, -no-shell-escape included, so this
		// e2e compile cannot pass under looser settings than a real render.
		execFileSync(lualatex, ['-no-shell-escape', '-interaction=nonstopmode', '-halt-on-error', 'job.tex'], {
			cwd: work,
			stdio: 'pipe',
			timeout: 120000,
		});
		return { ok: existsSync(join(work, 'job.pdf')), log: '' };
	} catch (error) {
		return { ok: false, log: `${error.stdout ?? ''}${error.stderr ?? ''}` };
	} finally {
		rmSync(work, { recursive: true, force: true });
	}
}

const wrap = (src, options = {}) =>
	buildLatexDocument(prepareTikzRenderSource(src).renderSource, options);

const PLAIN = '\\begin{tikzpicture}\n\\draw (0,0) -- (2,1);\n\\node at (1,1) {Hello};\n\\end{tikzpicture}';
const HEBREW = '\\begin{tikzpicture}\n\\node at (0,0) {\\he{שלום}};\n\\end{tikzpicture}';
const ARABIC = '\\begin{tikzpicture}\n\\node at (0,0) {\\ar{مرحبا}};\n\\end{tikzpicture}';

let compiled = 0;
for (const [label, src, options] of [
	['plain diagram', PLAIN, {}],
	['hebrew macro', HEBREW, {}],
	['arabic macro', ARABIC, {}],
	['custom preamble', PLAIN, { customPreamble: '\\documentclass[tikz,border=5pt]{standalone}\n\\usepackage{tikz}' }],
	['extra preamble', PLAIN, { extraPreamble: '\\usepackage{amsfonts}' }],
	// The reported bug: on Linux none of the configured fonts exist.
	['no font available at all', PLAIN, { mainFont: 'No Such Font ZZ' }],
	['no font available + hebrew', HEBREW, { mainFont: 'No Such Font ZZ', hebrewFont: 'No Such Hebrew ZZ' }],
	// Reported: a library list spread over several lines was left in the body,
	// where \usetikzlibrary is illegal.
	['multi-line \\usetikzlibrary', [
		'\\usetikzlibrary{',
		'backgrounds,',
		'fit, intersections,',
		'decorations.markings,',
		'matrix,',
		'patterns,',
		'groupplots }',
		'\\begin{tikzpicture}',
		'\\node[draw, fill=white] (a) at (0,0) {A};',
		'\\begin{scope}[on background layer]',
		'\\node[fit=(a), draw, dashed] {};',
		'\\end{scope}',
		'\\end{tikzpicture}',
	].join('\n'), {}],
	// circuitikz and pgfplots are no longer in every preamble — they load only
	// when the source looks like it needs them. These are the cases that have
	// to still compile, and `plain diagram` above is now also the case that
	// compiles with neither of them loaded.
	['circuit bipoles', [
		'\\begin{tikzpicture}',
		'\\draw (0,0) to[R=$R_1$] (2,0) to[C] (2,-2);',
		'\\node[circ] at (0,0) {};',
		'\\draw (2,-2) to[short] (0,-2) node[ground] {};',
		'\\end{tikzpicture}',
	].join('\n'), {}],
	['circuitikz environment', [
		'\\begin{circuitikz}',
		'\\draw (0,0) to[american voltage source] (0,2);',
		'\\end{circuitikz}',
	].join('\n'), {}],
	['pgfplots axis', [
		'\\begin{tikzpicture}',
		'\\begin{axis}[width=6cm]',
		'\\addplot {x^2};',
		'\\end{axis}',
		'\\end{tikzpicture}',
	].join('\n'), {}],
	['pgfplots via \\usepgfplotslibrary', [
		'\\usepgfplotslibrary{groupplots}',
		'\\begin{tikzpicture}',
		'\\begin{groupplot}[group style={group size=2 by 1}, width=4cm]',
		'\\nextgroupplot \\addplot {x};',
		'\\nextgroupplot \\addplot {-x};',
		'\\end{groupplot}',
		'\\end{tikzpicture}',
	].join('\n'), {}],
	// What the visual editor writes for an arc and for a resistor: a bend on
	// a `to` path, and the per-class thickness key that thins the zigzag
	// without touching the leads. Both are editor output, so a circuitikz or
	// pgf release that renamed either key has to fail here, not in a diagram.
	['editor arcs and resistor thickness', [
		'\\ctikzset{resistors/thickness=1}',
		'\\begin{tikzpicture}',
		'\\draw (0,0) to[bend left=30] (2,0);',
		'\\draw[->] (0,-1) to[bend right=45] (2,-1);',
		'\\draw (0,-2) to[R] (2,-2);',
		'\\end{tikzpicture}',
	].join('\n'), {}],
	// A package the user asks for themselves must still arrive, and must not
	// clash with the copy the preamble adds after detecting the name.
	['user loads circuitikz', [
		'\\usepackage{circuitikz}',
		'\\begin{tikzpicture}\\draw (0,0) to[L] (2,0);\\end{tikzpicture}',
	].join('\n'), {}],
	// The retry path the renderer takes when detection misses: whatever the
	// source, forcing both packages on has to produce a valid document.
	['forced heavy packages', PLAIN, { forceHeavyPackages: true }],
]) {
	const result = compile(wrap(src, options).tex);
	assert.ok(result.ok, `${label} must compile — ${(result.log.split('\n').find(l => l.startsWith('!')) ?? '').slice(0, 120)}`);
	compiled++;
}

// Every component the Circuit menu offers, in one picture.
//
// The atlas generator checks each name against circuitikz's own key table
// before it compiles anything, so a typo cannot reach the committed catalogue
// through that route — but the catalogue is committed, the generator needs a
// TeX installation to run, and nothing else proves the file on disk still
// compiles. This does, in one document: a bad row fails here rather than in
// somebody's note.
{
	// A grid, not a column: 200 components stacked 2cm apart is 400cm of page,
	// and TeX gives up on the dimension long before the components do.
	const COLUMNS = 16;
	const body = CIRCUIT_CATALOG.map((component, index) => {
		const x = 5 * (index % COLUMNS);
		const y = -3 * Math.floor(index / COLUMNS);
		return component.bipole
			? `\\draw (${x},${y}) to[${component.bipole}] (${x + 2},${y});`
			: `\\node[${component.nodeShape}] at (${x},${y}) {};`;
	});
	const source = ['\\begin{tikzpicture}', ...body, '\\end{tikzpicture}'].join('\n');
	const doc = wrap(source);
	// Detection has to fire on the catalogue's own output, or the components
	// would be in a document that never loads circuitikz.
	assert.ok(doc.tex.includes('\\usepackage{circuitikz}'), 'the catalogue must pull in circuitikz');
	const result = compile(doc.tex);
	assert.ok(
		result.ok,
		`every catalogue component must compile — ${(result.log.split('\n').find(line => line.startsWith('!')) ?? '').slice(0, 160)}`,
	);
	compiled++;
	console.log(`  catalogue: ${CIRCUIT_CATALOG.length} components compiled in one picture`);
}

// Every pin the editor can snap a wire to, referenced the way the editor
// writes it.
//
// A wrong anchor name is the worst failure this feature has: the wire draws
// on the canvas, the source looks right, and the note fails to compile. The
// generator only emits anchors `\\ifcsname` confirmed exist, so this is here to
// keep the committed table honest — and to prove the `(Q1.gate)` form itself,
// which no unit test can.
{
	const COLUMNS = 8;
	const body = [];
	let pins = 0;
	// Keyed by glyph id, so the circuitikz shape has to come back through
	// NODE_GLYPHS — `and-port` is the atlas's name for the `and port` shape,
	// and writing the former into a node's options is a compile error.
	const shapes = Object.entries(NODE_GLYPHS)
		.filter(([, glyph]) => NODE_PINS[glyph]?.length);
	shapes.forEach(([shape, glyph], index) => {
		const x = 6 * (index % COLUMNS);
		const y = -6 * Math.floor(index / COLUMNS);
		const name = `N${index}`;
		body.push(`\\node[${shape}] (${name}) at (${x},${y}) {};`);
		for (const [anchorName] of NODE_PINS[glyph]) {
			body.push(`\\draw (${x - 2},${y}) -- (${name}.${anchorName});`);
			pins += 1;
		}
	});
	const source = ['\\begin{tikzpicture}', ...body, '\\end{tikzpicture}'].join('\n');
	const result = compile(wrap(source).tex);
	assert.ok(
		result.ok,
		`every pin anchor must compile — ${(result.log.split('\n').find(line => line.startsWith('!')) ?? '').slice(0, 160)}`,
	);
	compiled++;
	console.log(`  pins: ${pins} anchors across ${shapes.length} node shapes wired up`);
}

// The saving is the whole point: a plain diagram must really not be carrying
// the two packages, not merely be expected not to.
{
	const plain = wrap(PLAIN, {}).tex;
	assert.ok(!plain.includes('\\usepackage{circuitikz}'), 'plain diagram still loads circuitikz');
	assert.ok(!plain.includes('\\usepackage{pgfplots}'), 'plain diagram still loads pgfplots');
}

// Control: without the \IfFontExistsTF guard, a missing font really does abort.
// If this ever compiles, the guard above is proving nothing.
{
	const unguarded = [
		'\\documentclass[tikz,border=5pt]{standalone}',
		'\\usepackage{fontspec}',
		'\\setmainfont{No Such Font ZZ}',
		'\\usepackage{tikz}',
		'\\begin{document}',
		'\\begin{tikzpicture}\\draw (0,0)--(1,1);\\end{tikzpicture}',
		'\\end{document}',
		'',
	].join('\n');
	const result = compile(unguarded);
	assert.equal(result.ok, false, 'unguarded missing font should abort — the guard is what fixes it');
	assert.ok(result.log.includes('cannot be found'), 'expected the fontspec "cannot be found" error');
}

// Error line numbers must survive the offset refactor, against real compiler
// output. `expectedFix` is the label of the autofix offered on that line, or
// null when the failure is not something we can repair.
for (const [label, src, expectedLine, expectedFix] of [
	['undefined control sequence, body line 2', '\\begin{tikzpicture}\n\\notacommand\n\\draw (0,0) -- (1,1);\n\\end{tikzpicture}', 2, null],
	['undefined control sequence, body line 4', '\\begin{tikzpicture}\n\\draw (0,0) -- (1,1);\n\\draw (1,1) -- (2,2);\n\\bogusmacro\n\\end{tikzpicture}', 4, null],
	// An unclosed brace swallows \end{tikzpicture}, so TeX only notices on the
	// following line. The report is relocated back onto the line that is
	// actually wrong — otherwise the highlight, and the Fix button anchored to
	// it, would sit on a line with nothing to repair.
	['unclosed brace relocates to body line 3', '\\begin{tikzpicture}\n\\draw (0,0) -- (1,1);\n\\node at (2,2) {oops;\n\\end{tikzpicture}', 3, 'Add missing closing brace (})'],
	// Same story for a missing semicolon: TeX blames the next statement.
	['missing semicolon relocates to body line 2', '\\begin{tikzpicture}\n\\draw (0,0) -- (2,2)\n\\draw (0,2) -- (2,0);\n\\end{tikzpicture}', 2, 'Add missing semicolon (;)'],
]) {
	const doc = wrap(src);
	const result = compile(doc.tex);
	assert.equal(result.ok, false, `${label}: expected a compile failure`);
	const mapped = formatLatexErrorWithLineMapping(result.log, doc.body, doc.userLineOffset);
	assert.equal(mapped.userLine, expectedLine, `${label}: reported line ${mapped.userLine}`);
	assert.equal(
		mapped.autofix?.label ?? null,
		expectedFix,
		`${label}: offered ${JSON.stringify(mapped.autofix?.label ?? null)}`,
	);
	if (expectedFix) {
		// The line the fix lands on has to be the line it was computed for.
		const target = doc.body.split('\n')[expectedLine - 1];
		assert.equal(mapped.lineContent, target, `${label}: lineContent does not match body line ${expectedLine}`);
	}
}

console.log(`lualatex-compile: ${compiled} documents compiled, guard control + 4 line mappings OK`);
