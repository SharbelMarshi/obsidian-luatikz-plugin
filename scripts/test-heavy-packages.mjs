/**
 * Conditional loading of circuitikz and pgfplots.
 *
 * The preamble used to load both on every compile, which cost about a third of
 * the run time (1.21s down to 0.84s here) for diagrams that touched neither.
 * Leaving a package out is only safe if three things hold, so each is tested:
 * detection sees every place a package can be asked for, the two engines agree
 * about what a source needs, and a miss degrades to a slower compile rather
 * than a broken one.
 */
import assert from 'node:assert/strict';
import { loadSrcModules } from './loadSrc.mjs';

const { core, tikzjax, heavy } = await loadSrcModules(
	{
		core: 'src/core/tikzSource.ts',
		tikzjax: 'src/latex/tikzJaxSource.ts',
		heavy: 'src/latex/heavyPackages.ts',
	},
	{ external: ['@codemirror/state', '@codemirror/view', 'obsidian'] },
);
const { buildLatexDocument, buildManagedPreamblePreview } = core;
const { detectHeavyPackages } = heavy;

const loaded = (source, options = {}) => {
	const { tex } = buildLatexDocument(source, options);
	return {
		circuitikz: tex.includes('\\usepackage{circuitikz}'),
		pgfplots: tex.includes('\\usepackage{pgfplots}'),
		compat: tex.includes('\\pgfplotsset{compat=1.18}'),
	};
};

/* ------------------------------------------------------------- the point */

{
	const plain = loaded('\\begin{tikzpicture}\\draw (0,0) -- (1,1);\\end{tikzpicture}');
	assert.equal(plain.circuitikz, false, 'a plain draw must not pay for circuitikz');
	assert.equal(plain.pgfplots, false, 'a plain draw must not pay for pgfplots');
	assert.equal(plain.compat, false, 'the compat line goes with the package');
}

/* ------------------------------------------------------- circuitikz triggers */

for (const source of [
	'\\begin{circuitikz}\\draw (0,0) to[R] (2,0);\\end{circuitikz}',
	'\\draw (0,0) to[R] (2,0);',
	'\\draw (0,0) to [american voltage source] (2,0);',
	'\\node[circ] at (0,0) {};',            // the visual editor's junction dot
	'\\node[ocirc] at (0,0) {};',
	'\\draw (0,0) node[ground] {};',
	'\\node[op amp] (A) at (0,0) {};',      // no `to[...]` anywhere in the picture
	'\\node[nmos] (M) at (0,0) {};',
	'\\ctikzset{bipoles/resistor/height=.16}',
	'\\usepackage{circuitikz}',
	'\\usetikzlibrary{circuitikz}',         // dropped as a library, still intent
]) {
	assert.equal(loaded(source).circuitikz, true, `circuitikz must load for: ${source}`);
}

/* --------------------------------------------------------- pgfplots triggers */

for (const source of [
	'\\begin{axis}\\addplot {x};\\end{axis}',
	'\\begin{semilogxaxis}\\end{semilogxaxis}',
	'\\begin{loglogaxis}\\end{loglogaxis}',
	'\\addplot3 {x*y};',
	'\\pgfplotsset{width=5cm}',
	'\\usepackage{pgfplots}',
	'\\usepgfplotslibrary{polar}',
	// Rewritten into \usepgfplotslibrary, which is the only reason the name
	// ever mentions pgfplots — the user never typed it.
	'\\usetikzlibrary{groupplots}',
]) {
	const result = loaded(source);
	assert.equal(result.pgfplots, true, `pgfplots must load for: ${source}`);
	assert.equal(result.compat, true, `the compat line must follow it for: ${source}`);
}

/* ------------------------------------------------- everything that reaches tex */

{
	// The extra preamble is appended after the body and is just as able to
	// use a package.
	assert.equal(
		loaded('\\draw (0,0) -- (1,1);', { extraPreamble: '\\ctikzset{foo}' }).circuitikz,
		true,
		'a package named only in the extra preamble still has to load',
	);
	assert.equal(
		loaded('\\draw (0,0) -- (1,1);', { extraPreamble: '\\pgfplotsset{width=5cm}' }).pgfplots,
		true,
	);
}

/* ----------------------------------------------------------- the two engines */

for (const source of [
	'\\draw (0,0) -- (1,1);',
	'\\draw (0,0) to[R] (2,0);',
	'\\node[circ] at (0,0) {};',
	'\\begin{circuitikz}\\end{circuitikz}',
	'\\node[op amp] at (0,0) {};',
]) {
	const desktop = loaded(source).circuitikz;
	const mobile = 'circuitikz' in tikzjax.normalizeForTikzJax(source).texPackages;
	assert.equal(
		mobile, desktop,
		`the engines disagree about circuitikz for: ${source} (desktop ${desktop}, mobile ${mobile})`,
	);
}

/* ------------------------------------------------------------ the retry path */

{
	// A shape the detector does not know about: the renderer's job is to make
	// this slow, not broken, so the document must report what it left out.
	// `magnetron` used to be the example here and is now in the component
	// catalogue, which the detector is built from, so it is detected; a
	// magnetron is still nobody's idea of a common diagram.
	const exotic = buildLatexDocument('\\node[magnetron] at (0,0) {};');
	assert.ok(
		exotic.omittedPackages.includes('circuitikz'),
		'an omitted package must be reported so the renderer knows a retry can help',
	);

	const forced = buildLatexDocument('\\node[magnetron] at (0,0) {};', { forceHeavyPackages: true });
	assert.ok(forced.tex.includes('\\usepackage{circuitikz}'), 'the retry loads it anyway');
	assert.ok(forced.tex.includes('\\usepackage{pgfplots}'));
	assert.deepEqual(forced.omittedPackages, [], 'nothing is omitted on the retry');

	// Nothing omitted means a retry would compile the identical document, so
	// the renderer must be able to tell that case apart and not bother.
	assert.deepEqual(
		buildLatexDocument('\\draw (0,0) to[R] (2,0); \\addplot {x};').omittedPackages,
		[],
	);

	// A custom preamble replaces the managed stack, so we omitted nothing from
	// it and retrying could not change the document.
	assert.deepEqual(
		buildLatexDocument('\\node[magnetron] at (0,0) {};',
			{ customPreamble: '\\usepackage{tikz}' }).omittedPackages,
		[],
		'a custom preamble is the user\'s to get right; a retry would be identical',
	);
}

/* --------------------------------------------------------------- the preview */

{
	// The settings "Load current preamble" button hands the user a template to
	// edit, so it has to show the whole stack rather than what some particular
	// diagram happened to need.
	const preview = buildManagedPreamblePreview();
	assert.ok(preview.includes('\\usepackage{circuitikz}'), 'the preview shows the full stack');
	assert.ok(preview.includes('\\usepackage{pgfplots}'));
	assert.ok(preview.includes('\\pgfplotsset{compat=1.18}'));
}

/* ------------------------------------------------------------- line offsets */

{
	// Error mapping runs on userLineOffset, and the preamble is now a
	// different length depending on what loaded. The offset has to be measured
	// from the document that was actually written, never assumed.
	for (const source of [
		'\\draw (0,0) -- (1,1);',
		'\\draw (0,0) to[R] (2,0);',
		'\\begin{axis}\\addplot {x};\\end{axis}',
	]) {
		const doc = buildLatexDocument(source);
		const prefix = doc.tex.slice(0, doc.tex.indexOf(doc.body));
		assert.equal(
			doc.userLineOffset, prefix.split('\n').length - 1,
			`offset must match the real preamble for: ${source}`,
		);
	}
}

/* ------------------------------------------------------- detector in isolation */

{
	assert.deepEqual(detectHeavyPackages(undefined, null, ''), { circuitikz: false, pgfplots: false });
	assert.deepEqual(
		detectHeavyPackages('\\draw (0,0) to[C] (1,0);', '\\addplot {x};'),
		{ circuitikz: true, pgfplots: true },
		'any one of the inputs is enough',
	);
}

console.log('heavy-packages: conditional loading, engine agreement + retry OK');
