/**
 * Which of the two expensive packages a source actually needs.
 *
 * circuitikz and pgfplots together cost about 0.38s of every LuaLaTeX compile
 * — roughly a third of it — and most diagrams use neither. The preamble used
 * to load both unconditionally, so a three-line `\draw` paid for a circuit
 * library and a plotting engine it never touched.
 *
 * One detector, shared by both engines on purpose. The LuaLaTeX preamble and
 * the TikZJax `texPackages` map are built in different modules, and when they
 * disagreed about what a source needs, the same note rendered on the desktop
 * and failed on mobile.
 *
 * Detection errs toward loading. A false positive costs 0.19s; a false
 * negative is a compile error, so anything that even mentions a package by
 * name pulls it in. Every node shape the component catalogue offers is matched
 * exactly, since those are the ones the editor itself writes; a shape only
 * circuitikz knows about still falls to the generic patterns, and failing
 * that, to the renderer's one retry with both packages forced on — so missing
 * one costs a second compile, not a broken diagram.
 */
import { NODE_GLYPHS } from '../visual/circuitSymbolAtlas.generated';

/**
 * `node[<shape>]` for any shape the catalogue offers, as one alternation.
 *
 * Listing a handful of families by hand covered the editor's own output when
 * it offered two node shapes. It offers seventy-nine, so the list is built
 * from the generated table instead and cannot fall behind it.
 */
const CATALOG_NODE_SHAPES = new RegExp(
	`node\\s*\\[(?:[^\\]]*[,\\s])?(?:${
		Object.keys(NODE_GLYPHS)
			.sort((one, other) => other.length - one.length)
			.map(shape => shape.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
			.join('|')
	})\\s*(?:,|\\])`,
);

export interface HeavyPackageUsage {
	circuitikz: boolean;
	pgfplots: boolean;
}

const CIRCUITIKZ_MARKERS: readonly RegExp[] = [
	// Any mention by name: \begin{circuitikz}, \usepackage{circuitikz}, and a
	// stray \usetikzlibrary{circuitikz} (which is dropped as a library but is
	// still a clear statement of intent).
	/circuitikz/,
	/\\ctikzset\b/,
	// Every bipole: `to[R]`, `to[C=1uF]`, `to[american voltage source]`. Also
	// matches a plain TikZ `to[bend left]`, which is why this is listed as
	// erring toward loading rather than as a precise test.
	/\bto\s*\[/,
	// Every node shape the editor can place — its "Dot (junction)" tool writes
	// `\node[circ] at (…) {};`, with no `to[...]` anywhere in the picture.
	CATALOG_NODE_SHAPES,
	// The wider families, for shapes written by hand that the catalogue does
	// not offer: grounds, amplifiers and transistors are where that happens.
	// The ground family by prefix, not `[a-z]*ground` — which matched
	// `\node[background]`, a plain TikZ option, and pulled circuitikz into
	// every diagram using the backgrounds library.
	/node\s*\[(?:[^\]]*[,\s])?(?:tl|[erstnpc])?ground2?\s*(?:,|\])/,
	/node\s*\[(?:[^\]]*[,\s])?(?:op|inst|plain|gm|en|fd)\s+(?:op\s+)?amp\b/,
	/node\s*\[(?:[^\]]*[,\s])?[np](?:mos|jfet|igfete|igfetd|igbt|fet|n|p)d?\b/,
	/node\s*\[(?:[^\]]*[,\s])?(?:american|european|ieeestd)\s+\w+\s+port\b/,
];

const PGFPLOTS_MARKERS: readonly RegExp[] = [
	// Covers \usepackage{pgfplots}, \pgfplotsset, \usepgfplotslibrary and
	// \pgfplotstabletypeset in one, including the converted form a stray
	// \usetikzlibrary{groupplots} is rewritten into.
	/pgfplots/,
	/\\begin\{(?:semilogx|semilogy|loglog)?axis\}/,
	/\\addplot3?\b/,
];

const matches = (markers: readonly RegExp[], text: string): boolean =>
	markers.some(marker => marker.test(text));

/**
 * Inspect every piece of text that ends up in the document — body, hoisted
 * `\usepackage` and `\usetikzlibrary` lines, the user's extra preamble. A
 * package named in any of them has to be loaded, whichever part named it.
 */
export function detectHeavyPackages(
	...sources: ReadonlyArray<string | undefined | null>
): HeavyPackageUsage {
	const text = sources.filter(Boolean).join('\n');
	return {
		circuitikz: matches(CIRCUITIKZ_MARKERS, text),
		pgfplots: matches(PGFPLOTS_MARKERS, text),
	};
}
