#!/usr/bin/env node
import esbuild from 'esbuild';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function loadTikzJaxSourceModule() {
	const outDir = mkdtempSync(path.join(tmpdir(), 'luatikz-norm-'));
	const outfile = path.join(outDir, 'tikzJaxSource.cjs');
	await esbuild.build({
		entryPoints: [path.join(projectRoot, 'src/latex/tikzJaxSource.ts')],
		bundle: true,
		outfile,
		format: 'cjs',
		platform: 'node',
		logLevel: 'silent',
	});
	return require(outfile);
}

function assert(condition, message) {
	if (!condition) {
		throw new Error(message);
	}
}

const TEST_A = String.raw`\pgfplotsset{compat=1.18}
\begin{tikzpicture}
\begin{axis}[
width=12cm,
height=8cm,
view={45}{28},
xlabel={$x$},
ylabel={$t$},
zlabel={$u(x,t)$},
domain=0:1,
y domain=0:2,
samples=45,
samples y=35,
colormap/viridis,
mesh/ordering=y varies,
title={Solution of the 1D Heat Equation},
zmin=0,
grid=major
]
\addplot3[
surf,
shader=interp,
]
{exp(-pi^2*y)*sin(deg(pi*x)) + 0.35*exp(-9*pi^2*y)*sin(deg(3*pi*x))};
\end{axis}
\end{tikzpicture}`;

const TEST_B = String.raw`\begin{tikzpicture}
\begin{axis}[
width=12cm,
height=6.5cm,
xlabel={Time},
ylabel={Amplitude},
xmin=0, xmax=6.28,
ymin=-1.6, ymax=1.6,
grid=major,
title={Chord as a Sum of Sine Waves}
]
\addplot[very thick, domain=0:6.28, samples=260]
{0.75*sin(deg(2*x)) + 0.45*sin(deg(2.5*x)) + 0.32*sin(deg(3*x))};
\addplot[dashed, domain=0:6.28, samples=160]
{0.75*sin(deg(2*x))};
\addplot[dotted, domain=0:6.28, samples=160]
{0.45*sin(deg(2.5*x))};
\node[anchor=west] at (axis cs:0.4,1.25) {$C + E + G$};
\end{axis}
\node[align=center] at (6,-1.2) {
A musical chord can be visualized as constructive and destructive interference.
};
\end{tikzpicture}`;

const { normalizeForTikzJax, isAdvancedPgfplotsDiagram } = await loadTikzJaxSourceModule();

const libraryInput = String.raw`\usetikzlibrary{arrows.meta, calc}
\begin{tikzpicture}
\draw[->] (0,0) -- (1,0);
\end{tikzpicture}`;

const libraryNorm = normalizeForTikzJax(libraryInput);
assert(libraryNorm.tex.startsWith('\\documentclass{standalone}'), 'library test must start with documentclass');
assert(!libraryNorm.tex.includes('\\usepackage{pgfplots}'), 'library-only test should not include pgfplots');
assert(!/\\begin\{document\}[\s\S]*\\usetikzlibrary/.test(libraryNorm.tex), 'usetikzlibrary must not remain in document body');
assert(libraryNorm.tex.includes('\\usetikzlibrary{arrows.meta, calc'), 'user libraries must be preserved');

const normA = normalizeForTikzJax(TEST_A);
assert(normA.tex.startsWith('\\documentclass{standalone}'), 'Test A must start with documentclass');
assert(normA.tex.includes('\\usepackage{pgfplots}'), 'Test A must include pgfplots');
assert(normA.tex.indexOf('\\usepackage{pgfplots}') < normA.tex.indexOf('\\begin{document}'), 'pgfplots must be in preamble');
assert(normA.tex.includes('\\pgfplotsset{compat=1.16}'), 'Test A must clamp pgfplots compat to 1.16 for TikZJax');
assert(!normA.tex.includes('compat=1.18'), 'Test A must not keep compat=1.18 in TikZJax output');
assert(normA.usesPgfplots, 'Test A must flag pgfplots usage');
assert(normA.isAdvancedPgfplots, 'Test A must flag advanced pgfplots');
assert(isAdvancedPgfplotsDiagram(TEST_A), 'Test A advanced detector');

const normB = normalizeForTikzJax(TEST_B);
assert(normB.tex.startsWith('\\documentclass{standalone}'), 'Test B must start with documentclass');
assert(normB.tex.includes('\\usepackage{pgfplots}'), 'Test B must include pgfplots');
assert(normB.usesPgfplots, 'Test B must flag pgfplots usage');
assert(!normB.isAdvancedPgfplots, 'Test B must not flag advanced pgfplots');

const englishNorm = normalizeForTikzJax(String.raw`\begin{tikzpicture}
\node {Flow};
\node at (0,-1) {Anatomy};
\node at (0,-2) {Airflow Path};
\node at (0,-3) {Signal Flow};
\end{tikzpicture}`);
assert(englishNorm.tex.includes('Airf{}low'), 'English test must disable fl ligature in Airflow');
assert(englishNorm.tex.includes('F{}low'), 'English test must disable Fl ligature in Flow');
assert(englishNorm.tex.includes('Signal F{}low'), 'English test must preserve Signal Flow label with Fl fix');

const rtlInput = String.raw`\begin{tikzpicture}
\node at (0,0) {\he{עברית}};
\end{tikzpicture}`;

const rtlNorm = normalizeForTikzJax(rtlInput);
assert(rtlNorm.addToPreamble.includes('\\newcommand{\\he}[1]{#1}'), 'RTL test must include \\he fallback macro');
assert(rtlNorm.addToPreamble.includes('\\newcommand{\\ar}[1]{#1}'), 'RTL test must include \\ar fallback macro');
assert(rtlNorm.tex.includes('\\he{עברית}'), 'RTL test must preserve \\he macro in body');
assert(rtlNorm.hebrewNote, 'RTL test must set fallback note');

/**
 * circuitikz is loaded from what the body uses, and the visual editor's
 * circuit tools are the main thing that produces such bodies. The "Dot
 * (junction)" tool writes `\node[circ] at (…) {};`, which the detector used
 * to miss entirely — a picture whose only circuit element was a junction dot
 * rendered on mobile with no circuitikz and died on an unknown `circ` shape.
 * The two negative cases are the reason the shape is not matched with a bare
 * \b word boundary: `circle` and `background` must stay plain TikZ.
 */
const loadsCircuitikz = statement => Object.keys(
	normalizeForTikzJax(`\\begin{tikzpicture}\n${statement}\n\\end{tikzpicture}`, '').texPackages,
).includes('circuitikz');

for (const [statement, expected, label] of [
	[String.raw`\node[circ] at (1,1) {};`, true, 'junction dot'],
	[String.raw`\node[ocirc] at (1,1) {};`, true, 'open junction dot'],
	[String.raw`\node[ground] at (1,1) {};`, true, 'ground'],
	[String.raw`\node[draw, circ] at (1,1) {};`, true, 'dot after another option'],
	[String.raw`\node[ground, anchor=north] at (1,1) {};`, true, 'ground before another option'],
	[String.raw`\draw (0,0) to[R] (2,0);`, true, 'bipole'],
	[String.raw`\begin{circuitikz}\end{circuitikz}`, true, 'explicit environment'],
	[String.raw`\node[circle] at (1,1) {x};`, false, 'plain circle shape'],
	[String.raw`\node[background] at (1,1) {x};`, false, 'the word background'],
	[String.raw`\draw (0,0) -- (1,1);`, false, 'plain draw'],
]) {
	assert(
		loadsCircuitikz(statement) === expected,
		`${label}: expected circuitikz ${expected ? 'loaded' : 'absent'} for ${statement}`,
	);
}

console.log('TikZJax normalization tests passed.');
