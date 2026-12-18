#!/usr/bin/env node
/**
 * Build the circuit symbol atlas: compile every component the Circuit menu
 * offers with the real circuitikz, and record its geometry.
 *
 * Why
 * ---
 * The canvas used to draw each symbol from hand-tuned path math — a resistor
 * was "seven shallow teeth" with an amplitude someone eyeballed, and the
 * comment above it admitted every revision had gone the same way. That math
 * only ever approximated what circuitikz actually draws, and on mobile it is
 * what users permanently see: the compiled underlay needs the LuaLaTeX
 * calibration bbox, which TikZJax does not emit, so the approximation never
 * gets replaced by the real thing there.
 *
 * This script removes the guesswork. Each symbol is compiled once, at build
 * time, with the same \ctikzset tweaks the editor writes into a fence, and
 * the resulting outline is stored as polylines in the symbol's own frame.
 *
 * Output: src/visual/circuitSymbolAtlas.generated.ts
 *
 * Unlike generated/tikzjaxTexAssets.ts — which is rebuilt from node_modules on
 * every `npm run build` — this needs a TeX installation and pdftocairo, which
 * a CI runner does not have. So the output is COMMITTED, and this script is
 * run by hand when a symbol changes. `npm run build` does not invoke it.
 *
 * Usage: node scripts/generate-circuit-symbol-atlas.mjs [--only <glyph>]
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadSrcModules } from './loadSrc.mjs';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT_FILE = join(projectRoot, 'src/visual/circuitSymbolAtlas.generated.ts');
// esbuild resolves the catalogue entry point against the cwd, and this script
// is run by hand from wherever happens to be convenient.
process.chdir(projectRoot);

/** Terminal-to-terminal span each symbol is compiled at, in cm. */
const SPAN_CM = 2;
/** A point this close to the axis counts as "on" it. */
const AXIS_EPS_CM = 0.012;
/** Curve flattening: maximum segments per cubic. */
const CURVE_STEPS = 10;

/**
 * Half-width, in cm, of the reference rectangle a node shape is compiled
 * inside. Big enough for every catalogued shape with room to spare — the
 * widest is a transmitting antenna at 2.8cm from its origin — and the
 * generator fails loudly if one reaches the edge.
 */
const NODE_BOX_CM = 3;

/**
 * The catalogue is the single source of truth: every component the editor
 * offers, with the circuitikz name it compiles to. This script reads it, so a
 * new component is one row in circuitCatalog.ts plus a regenerate.
 */
const { catalog } = await loadSrcModules({ catalog: 'src/visual/circuitCatalog.ts' });
const {
	CIRCUIT_CATALOG,
	CIRCUIT_COMPONENTS_BY_ID,
	PIN_FAMILY_ANCHORS,
	CATEGORY_PIN_FAMILY,
} = catalog;

/** TeX's own conversion, so a pin lands where circuitikz puts it. */
const PT_PER_CM = 28.45274;

/**
 * The same \ctikzset lines the editor inserts into a fence when it commits a
 * component (see patternLibraryPatches in visualEditor.ts). The atlas has to
 * be generated under them or the canvas would show one symbol and the
 * compile would produce another.
 *
 * A resistor override used to live here, shrinking the zigzag to roughly half
 * its height. circuitikz draws the symbol at a stroke weight meant for the
 * full height, so squashing it left a thick squiggle that barely rose above
 * its own leads. Stock proportions it is.
 */
const CTIKZSET = [
	'\\ctikzset{sources/symbol/sign rotation/.initial=auto}',
];

function which(command, probeArgs) {
	for (const candidate of command) {
		if (existsSync(candidate)) return candidate;
	}
	try {
		const found = execFileSync('which', [command[command.length - 1]], { stdio: 'pipe' })
			.toString().trim();
		if (found) return found;
	} catch { /* not on PATH */ }
	return null;
}

const lualatex = which([
	'/Library/TeX/texbin/lualatex', '/usr/local/bin/lualatex', '/usr/bin/lualatex', 'lualatex',
]);
const pdftocairo = which([
	'/opt/homebrew/bin/pdftocairo', '/usr/local/bin/pdftocairo', '/usr/bin/pdftocairo', 'pdftocairo',
]);

if (!lualatex || !pdftocairo) {
	console.error('Needs LuaLaTeX and pdftocairo (brew install poppler).');
	console.error(`  lualatex:   ${lualatex ?? 'NOT FOUND'}`);
	console.error(`  pdftocairo: ${pdftocairo ?? 'NOT FOUND'}`);
	process.exit(1);
}

/* --- SVG path parsing ------------------------------------------------------ */

/** Split a `d` attribute into absolute-coordinate polylines (curves flattened). */
function pathToPolylines(d) {
	const tokens = d.match(/[MmLlHhVvCcSsZz]|-?\d*\.?\d+(?:e-?\d+)?/g) ?? [];
	const polylines = [];
	let current = null;
	let x = 0, y = 0, startX = 0, startY = 0;
	let command = '';
	let index = 0;

	const push = (px, py) => {
		if (!current) {
			current = [];
			polylines.push(current);
		}
		current.push([px, py]);
	};
	const num = () => Number.parseFloat(tokens[index++]);

	while (index < tokens.length) {
		const token = tokens[index];
		if (/^[MmLlHhVvCcSsZz]$/.test(token)) {
			command = token;
			index++;
		} else if (command === 'M') {
			command = 'L';
		} else if (command === 'm') {
			command = 'l';
		}

		switch (command) {
			case 'M': case 'm': {
				const nx = num(), ny = num();
				x = command === 'M' ? nx : x + nx;
				y = command === 'M' ? ny : y + ny;
				startX = x; startY = y;
				current = null;      // a new subpath
				push(x, y);
				break;
			}
			case 'L': case 'l': {
				const nx = num(), ny = num();
				x = command === 'L' ? nx : x + nx;
				y = command === 'L' ? ny : y + ny;
				push(x, y);
				break;
			}
			case 'H': case 'h': {
				const nx = num();
				x = command === 'H' ? nx : x + nx;
				push(x, y);
				break;
			}
			case 'V': case 'v': {
				const ny = num();
				y = command === 'V' ? ny : y + ny;
				push(x, y);
				break;
			}
			case 'C': case 'c': {
				const rel = command === 'c';
				const x1 = (rel ? x : 0) + num(), y1 = (rel ? y : 0) + num();
				const x2 = (rel ? x : 0) + num(), y2 = (rel ? y : 0) + num();
				const x3 = (rel ? x : 0) + num(), y3 = (rel ? y : 0) + num();
				const x0 = x, y0 = y;
				for (let step = 1; step <= CURVE_STEPS; step++) {
					const t = step / CURVE_STEPS, u = 1 - t;
					push(
						u * u * u * x0 + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * x3,
						u * u * u * y0 + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * y3,
					);
				}
				x = x3; y = y3;
				break;
			}
			case 'Z': case 'z': {
				push(startX, startY);
				x = startX; y = startY;
				current = null;
				break;
			}
			default:
				index++;   // unknown command: skip the token
		}
	}
	return polylines.filter(line => line.length > 1);
}

/** Drawn paths of a pdftocairo SVG, with their transform applied. */
function drawnPolylines(svg) {
	// Two kinds of non-ink have to go first.
	//
	// clipPath: pdftocairo emits a clip rectangle per group, and including
	// them would bound every symbol in a box.
	//
	// defs: a letter inside a symbol (a meter's A/V, a source's +/-) is stored
	// there as a glyph outline in FONT units and placed by a later <use>. Left
	// in, its coordinates are read as device space, which moves the extremes
	// and so corrupts the scale for the whole symbol.
	const withoutClips = svg
		.replace(/<clipPath[\s\S]*?<\/clipPath>/g, '')
		.replace(/<defs[\s\S]*?<\/defs>/g, '');
	const out = [];
	for (const match of withoutClips.matchAll(/<path\b([^>]*)\/?>/g)) {
		const attrs = match[1];
		const d = /\sd="([^"]*)"/.exec(attrs)?.[1];
		if (!d) continue;
		const matrix = /transform="matrix\(([^)]*)\)"/.exec(attrs)?.[1];
		const [a, b, c, dd, e, f] = matrix
			? matrix.split(',').map(value => Number.parseFloat(value.trim()))
			: [1, 0, 0, 1, 0, 0];
		for (const line of pathToPolylines(d)) {
			out.push(line.map(([px, py]) => [a * px + c * py + e, b * px + dd * py + f]));
		}
	}
	return out;
}

/**
 * Ramer-Douglas-Peucker, in cm. Flattening a cubic into CURVE_STEPS pieces
 * is uniform in the parameter, not in curvature, so an inductor's coils come
 * out as ~180 near-collinear points. Every one of those becomes a `segment`
 * primitive the canvas renders, hit-tests and bounds, so the straight stretches
 * are worth collapsing. SIMPLIFY_EPS_CM is well under a stroke width.
 */
const SIMPLIFY_EPS_CM = 0.004;

function simplify(points, eps) {
	if (points.length < 3) return points;
	if (eps === undefined) {
		// A fixed tolerance is fine for a 0.8cm coil and ruinous for a 0.1cm
		// arrowhead, whose corners it folds together. Scale it to the shape.
		let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
		for (const [px, py] of points) {
			if (px < minX) minX = px;
			if (px > maxX) maxX = px;
			if (py < minY) minY = py;
			if (py > maxY) maxY = py;
		}
		eps = Math.min(SIMPLIFY_EPS_CM, Math.hypot(maxX - minX, maxY - minY) * 0.02);
	}
	const [ax, ay] = points[0];
	const [bx, by] = points[points.length - 1];
	const dx = bx - ax, dy = by - ay;
	const norm = Math.hypot(dx, dy);

	let worst = 0, worstAt = -1;
	for (let i = 1; i < points.length - 1; i++) {
		const [px, py] = points[i];
		// Degenerate chord (a closed loop): fall back to distance from the end.
		const distance = norm < 1e-9
			? Math.hypot(px - ax, py - ay)
			: Math.abs(dx * (ay - py) - dy * (ax - px)) / norm;
		if (distance > worst) { worst = distance; worstAt = i; }
	}
	if (worst <= eps) return [points[0], points[points.length - 1]];
	return [
		...simplify(points.slice(0, worstAt + 1), eps).slice(0, -1),
		...simplify(points.slice(worstAt), eps),
	];
}

/**
 * Is this closed polyline a flattened circle?
 *
 * Worth asking because the canvas has a `circle` primitive that renders and
 * hit-tests as a true ellipse, so it stays smooth however far the user zooms.
 * A 40-gon does not, and six of these symbols are built around a circle.
 *
 * A circle's bounding box is centred on it, so the box gives the centre
 * without a fit. The point count guard is what keeps a diamond or a square
 * out: their corners are equidistant from the centre too.
 */
function asCircle(points) {
	if (points.length < 12) return null;
	const [fx, fy] = points[0];
	const [lx, ly] = points[points.length - 1];
	if (Math.hypot(lx - fx, ly - fy) > 1e-6) return null;   // not closed

	let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
	for (const [px, py] of points) {
		if (px < minX) minX = px;
		if (px > maxX) maxX = px;
		if (py < minY) minY = py;
		if (py > maxY) maxY = py;
	}
	const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;
	const radius = ((maxX - minX) + (maxY - minY)) / 4;
	if (radius < 0.02) return null;

	for (const [px, py] of points) {
		if (Math.abs(Math.hypot(px - cx, py - cy) - radius) > radius * 0.02) return null;
	}
	return [cx, cy, radius];
}

/**
 * Centre of each glyph outline in <defs>, keyed by its id.
 *
 * pdftocairo stores a letter's outline once, at the origin, and places it with
 * a <use x y>. The outline is already in device units, so the centre of its
 * bounding box plus the <use> offset is where the letter actually sits — which
 * is what the canvas needs, since it centres a nodeMark on the point it is
 * given rather than setting it on a baseline.
 */
function glyphCentres(svg) {
	const centres = {};
	const defs = /<defs[\s\S]*?<\/defs>/.exec(svg)?.[0] ?? '';
	for (const group of defs.matchAll(/<g id="([^"]+)">([\s\S]*?)<\/g>/g)) {
		let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
		for (const path of group[2].matchAll(/<path\b[^>]*?\sd="([^"]*)"[^>]*>/g)) {
			for (const line of pathToPolylines(path[1])) {
				for (const [px, py] of line) {
					if (px < minX) minX = px;
					if (px > maxX) maxX = px;
					if (py < minY) minY = py;
					if (py > maxY) maxY = py;
				}
			}
		}
		if (Number.isFinite(minX)) {
			centres[group[1]] = [
				(minX + maxX) / 2, (minY + maxY) / 2, maxX - minX, maxY - minY,
			];
		}
	}
	return centres;
}

/** Where each letter of a symbol sits, in device space. */
function textAnchors(svg) {
	const centres = glyphCentres(svg);
	const out = [];
	for (const use of svg.matchAll(/<use\b[^>]*>/g)) {
		const id = /xlink:href="#([^"]+)"/.exec(use[0])?.[1];
		const centre = id ? centres[id] : undefined;
		if (!centre) continue;
		const x = Number.parseFloat(/\sx="([^"]+)"/.exec(use[0])?.[1] ?? 'NaN');
		const y = Number.parseFloat(/\sy="([^"]+)"/.exec(use[0])?.[1] ?? 'NaN');
		if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
		out.push([x + centre[0], y + centre[1], centre[2], centre[3]]);
	}
	return out;
}

/* --- asking circuitikz what it defines ------------------------------------- */

/**
 * The complete list of names circuitikz defines, read out of LuaTeX's own hash
 * table rather than guessed at.
 *
 * This matters twice over. It validates the catalogue — a typo is a build
 * failure here instead of a diagram that draws on the canvas and then refuses
 * to compile, which is exactly how `to[oscilloscope]` shipped. And it gives
 * every *alias* of a component: circuitikz spells a resistor `R`, `resistor`
 * and `american resistor`, all of which have to reach the same glyph when the
 * editor reads a fence somebody else wrote.
 *
 * A bipole style's body names the symbol it draws, one of three ways:
 * `to path=\csname pgf@circ@<sym>@path\endcsname` for its own path macro, or
 * the generic `\pgf@circ@bipole@path{<sym>}` / `\pgf@circ@trans@path{<sym>}{}`
 * which take it as an argument. An alias style just expands to another style.
 * So the symbol name — not the path macro — is what identifies a body, and
 * grouping on it puts `R`, `resistor` and `american resistor` together while
 * keeping `american resistor` (symbol `resistor`) apart from `european
 * resistor` (symbol `generic`), which share the generic path macro.
 *
 * One flag changes the body without changing the symbol name: a "stroke"
 * variant is the empty body plus a bar across it, so it joins the key.
 */
function symbolOf(body) {
	const own = body.match(/to path=\\csname\s+pgf@circ@([\w@]+)@path\\endcsname/);
	const bipole = body.match(/to path=\\pgf@circ@bipole@path\s*\{([^}]*)\}/);
	const trans = body.match(/to path=\\pgf@circ@trans@path\s*\{([^}]*)\}/);
	let symbol = own?.[1] ?? bipole?.[1] ?? (trans ? `trans:${trans[1]}` : null);
	if (symbol === null) return null;
	if (body.includes('is strokedsymbol=true')) symbol += '|stroked';
	return symbol;
}

function dumpCircuitikzNames(workDir) {
	writeFileSync(join(workDir, 'dump.lua'), [
		'local out = assert(io.open("names.txt", "w"))',
		'local seen = {}',
		'for _, tok in ipairs(tex.hashtokens()) do',
		'  local n = type(tok) == "table" and tok[1] or tok',
		'  if type(n) == "string" then',
		'    local style = n:match("^pgfk@/tikz/(.+)/%.@body$")',
		'    if style and not style:find("/") and not seen[n] then',
		'      seen[n] = true',
		'      local ok, body = pcall(token.get_macro, n)',
		'      body = ((ok and body) or ""):gsub("[\\n\\r\\t]", " ")',
		'      out:write("S\\t", style, "\\t", body, "\\n")',
		'    end',
		'    local shape = n:match("^pgf@sh@s@(.+)$")',
		'    if shape and not seen[n] then seen[n] = true; out:write("N\\t", shape, "\\n") end',
		'  end',
		'end',
		'out:close()',
		'',
	].join('\n'));
	writeFileSync(join(workDir, 'dump.tex'), [
		'\\documentclass[tikz,border=0pt]{standalone}',
		'\\usepackage{circuitikz}',
		'\\begin{document}',
		'\\directlua{dofile("dump.lua")}',
		'\\begin{tikzpicture}\\draw (0,0)--(1,0);\\end{tikzpicture}',
		'\\end{document}',
		'',
	].join('\n'));
	execFileSync(lualatex, ['-no-shell-escape', '-interaction=nonstopmode', 'dump.tex'],
		{ cwd: workDir, stdio: 'pipe', timeout: 180000 });

	const shapes = new Set();
	const bodies = new Map();
	for (const line of readFileSync(join(workDir, 'names.txt'), 'utf8').split('\n')) {
		const [tag, name, body] = line.split('\t');
		if (tag === 'N') shapes.add(name);
		else if (tag === 'S') bodies.set(name, body ?? '');
	}

	// A style either names a symbol itself or forwards to another style.
	const direct = new Map();
	const forwards = new Map();
	for (const [name, body] of bodies) {
		const symbol = symbolOf(body);
		if (symbol) {
			direct.set(name, symbol);
			continue;
		}
		// `voltage source`, `current source` and the two controlled ones pick
		// their body from circuitikz's american/european option:
		//   \comnpatname \ifpgf@circuit@europeanvoltage european \else american \fi voltage source
		// The preamble never sets that option, so the \else branch is what
		// compiles — and resolving to it is what keeps plain `to[V]` drawing a
		// symbol instead of a bare line.
		const resolved = body.replace(
			/\\ifpgf@circuit@\w+\s*(.*?)\s*\\else\s*(.*?)\s*\\fi\s*/,
			'$2 ',
		);
		const alias = resolved.trim().match(/^\\pgfkeysalso \{\\comnpatname ([^=,}]+?)\s*(?:=\{##1\}|,[^}]*)\}$/);
		if (alias) forwards.set(name, alias[1].trim());
	}
	const resolve = (name, depth = 0) => depth > 8
		? null
		: direct.get(name) ?? (forwards.has(name) ? resolve(forwards.get(name), depth + 1) : null);

	const bipoles = new Map();        // key -> symbol
	const spellings = new Map();      // symbol -> [keys]
	for (const name of bodies.keys()) {
		const symbol = resolve(name);
		if (!symbol) continue;
		bipoles.set(name, symbol);
		if (!spellings.has(symbol)) spellings.set(symbol, []);
		spellings.get(symbol).push(name);
	}
	return { shapes, bipoles, spellings };
}

/* --- asking circuitikz where the pins are ---------------------------------- */

/**
 * The terminals of every node shape in the catalogue, in cm from its origin.
 *
 * Asked of circuitikz rather than measured off the drawing: `\pgfpointanchor`
 * gives the exact point the compiled diagram will connect to, and a wire the
 * editor writes as `(Q1.gate)` has to land on that point on the canvas too, or
 * the wireframe and the output disagree about where a transistor's gate is.
 *
 * Only the family's anchors are asked for. circuitikz defines `base`,
 * `collector` and `emitter` on an `nmos` as well — at the same points as
 * `gate`, `drain` and `source` — so asking for everything would offer two
 * names for one pin and no way to tell which belongs on a MOSFET.
 */
function dumpNodePins(workDir, components) {
	const wanted = components
		.filter(component => component.nodeShape)
		.map(component => ({
			component,
			anchors: PIN_FAMILY_ANCHORS[
				component.pins ?? CATEGORY_PIN_FAMILY[component.category] ?? 'none'
			],
		}))
		.filter(entry => entry.anchors.length);
	if (!wanted.length) {
		return new Map();
	}

	const lines = [
		'\\documentclass[tikz,border=0pt]{standalone}',
		'\\usepackage{circuitikz}',
		'\\begin{document}',
		// `@` is a letter only inside a package; \pgf@x is how pgfpointanchor
		// returns its result, and without this it reads as \pgf followed by x.
		'\\makeatletter',
	];
	for (const { component, anchors } of wanted) {
		lines.push('\\begin{tikzpicture}');
		lines.push(`\\node[${component.nodeShape}] (probe) at (0,0) {};`);
		for (const anchor of anchors) {
			// Not every family member has every anchor: a NOT gate has one
			// input, an op amp has no `in 3`. Asking for one that does not
			// exist is a TeX error, so the shape is asked first.
			lines.push(
				`\\ifcsname pgf@anchor@${component.nodeShape}@${anchor}\\endcsname`
				+ `\\pgfpointanchor{probe}{${anchor}}`
				+ `\\typeout{PIN|${component.id}|${anchor}|\\the\\pgf@x|\\the\\pgf@y}`
				+ '\\fi',
			);
		}
		lines.push('\\end{tikzpicture}');
	}
	lines.push('\\end{document}', '');
	writeFileSync(join(workDir, 'pins.tex'), lines.join('\n'));
	execFileSync(lualatex, ['-no-shell-escape', '-interaction=nonstopmode', 'pins.tex'],
		{ cwd: workDir, stdio: 'pipe', timeout: 300000 });

	const pins = new Map();
	for (const line of readFileSync(join(workDir, 'pins.log'), 'utf8').split('\n')) {
		const match = /^PIN\|([^|]+)\|([^|]+)\|(-?[\d.]+)pt\|(-?[\d.]+)pt$/.exec(line.trim());
		if (!match) {
			continue;
		}
		const [, id, anchor, x, y] = match;
		if (!pins.has(id)) {
			pins.set(id, []);
		}
		const px = Number(x) / PT_PER_CM;
		const py = Number(y) / PT_PER_CM;
		// A pin at the origin is the node's own centre, not a terminal you can
		// land a wire on — `bulk` on a MOSFET drawn without a bulk connection
		// reports (0,0). The origin is already a snap target in its own right.
		if (Math.abs(px) < 1e-4 && Math.abs(py) < 1e-4) {
			continue;
		}
		pins.get(id).push([anchor, px, py]);
	}
	return pins;
}

/* --- compiling ------------------------------------------------------------- */

/** The picture for one catalogue entry. */
function symbolPicture(component) {
	if (component.bipole) {
		return `\\begin{tikzpicture}\n\\draw (0,0) to[${component.bipole}] (${SPAN_CM},0);\n\\end{tikzpicture}`;
	}
	// A node shape has no leads, so there is nothing in the picture whose
	// length is known — and without that there is no scale. A fixed bounding
	// box supplies one: with border=0pt the page *is* the box, so the SVG's
	// own width gives units-per-cm and the page centre is the node's origin.
	// Keeping the origin matters: a ground hangs below the point it attaches
	// to, and `vcc` sits above it.
	// A reference rectangle of known size, drawn around the node. The page
	// cannot supply the scale and origin on its own: it comes out exactly 2B
	// wide, but pdftocairo places the picture origin half a point off its
	// centre, which is enough to shift a junction dot off the wire it sits on.
	// A drawn path has no such slack — its corners are at exactly +/-B — and
	// normalizeNode strips it again.
	return [
		'\\begin{tikzpicture}',
		`\\node[${component.nodeShape}] at (0,0) {};`,
		`\\draw (${-NODE_BOX_CM},${-NODE_BOX_CM}) rectangle (${NODE_BOX_CM},${NODE_BOX_CM});`,
		'\\end{tikzpicture}',
	].join('\n');
}

/**
 * Compile every symbol in one LuaLaTeX run, one page each.
 *
 * At 19 components a run per component was fine; at 200 it is three minutes of
 * reloading circuitikz. `standalone` with the `tikz` option already puts each
 * picture on its own page, so one run does the lot and pdftocairo pulls the
 * pages out individually.
 */
function compileBatch(workDir, components) {
	writeFileSync(join(workDir, 'atlas.tex'), [
		'\\documentclass[tikz,border=0pt]{standalone}',
		'\\usepackage{circuitikz}',
		...CTIKZSET,
		'\\begin{document}',
		...components.map(symbolPicture),
		'\\end{document}',
		'',
	].join('\n'));
	// No -halt-on-error: a symbol that misbehaves should still leave a page,
	// so the failure stays that symbol's rather than the whole atlas's.
	try {
		execFileSync(lualatex, ['-no-shell-escape', '-interaction=nonstopmode', 'atlas.tex'],
			{ cwd: workDir, stdio: 'pipe', timeout: 600000 });
	} catch { /* page count is the real check */ }
	execFileSync(pdftocairo, ['-svg', '-f', '1', '-l', '1', 'atlas.pdf', 'page-1.svg'],
		{ cwd: workDir, stdio: 'pipe' });

	const svgs = [];
	for (let page = 1; page <= components.length; page++) {
		execFileSync(pdftocairo, ['-svg', '-f', String(page), '-l', String(page), 'atlas.pdf', `page-${page}.svg`],
			{ cwd: workDir, stdio: 'pipe' });
		svgs.push(readFileSync(join(workDir, `page-${page}.svg`), 'utf8'));
	}
	return svgs;
}

/**
 * Normalize a compiled symbol into its own frame:
 *  - x in cm, measured from the component's centre;
 *  - y in cm, positive up (TikZ's convention, not the SVG's);
 *  - the two lead segments removed, and the body's half-width recorded.
 *
 * The leads run exactly terminal to terminal, so their extremes give the
 * scale: whatever SPAN_CM maps to in SVG units.
 */
function normalize(polylines, texts = []) {
	let minX = Infinity, maxX = -Infinity;
	for (const line of polylines) {
		for (const [px] of line) {
			if (px < minX) minX = px;
			if (px > maxX) maxX = px;
		}
	}
	const unitsPerCm = (maxX - minX) / SPAN_CM;
	if (!Number.isFinite(unitsPerCm) || unitsPerCm <= 0) {
		throw new Error('could not establish a scale');
	}
	const centreX = (minX + maxX) / 2;
	// The axis is the y of the point at the far left terminal.
	let axisY = 0;
	for (const line of polylines) {
		for (const [px, py] of line) {
			if (Math.abs(px - minX) < 1e-6) axisY = py;
		}
	}

	const toCm = ([px, py]) => [
		(px - centreX) / unitsPerCm,
		-(py - axisY) / unitsPerCm,
	];

	const body = [];
	const circles = [];
	let halfCm = 0;
	for (const line of polylines) {
		const cm = line.map(toCm);
		const flat = cm.every(([, cy]) => Math.abs(cy) < AXIS_EPS_CM);
		const touchesTerminal = cm.some(([cx]) => Math.abs(Math.abs(cx) - SPAN_CM / 2) < AXIS_EPS_CM);
		// A lead: flat on the axis AND reaching a terminal. A symbol's own
		// horizontal strokes (a capacitor's plates are vertical, but a
		// battery's short plate is not on the axis) never satisfy both.
		if (flat && touchesTerminal) continue;

		const circle = asCircle(cm);
		if (circle) {
			circles.push(circle);
			halfCm = Math.max(halfCm, Math.abs(circle[0]) + circle[2]);
		} else {
			const line2 = simplify(cm);
			body.push(line2);
			for (const [cx] of line2) halfCm = Math.max(halfCm, Math.abs(cx));
		}
	}
	if (!body.length && !circles.length) {
		throw new Error('everything looked like a lead');
	}
	// An arrowhead that circuitikz both fills and strokes reaches us as two
	// identical outlines; a diode's triangle is the common case.
	// Compared with a tolerance, not exactly: the fill and the stroke of one
	// arrowhead are the same outline, but PDF rounding leaves them differing
	// in the last few microns.
	const same = (one, other) => one.length === other.length
		&& one.every(([ax, ay], index) =>
			Math.abs(ax - other[index][0]) < 0.002 && Math.abs(ay - other[index][1]) < 0.002);
	const unique = body.filter((line, index) =>
		!body.slice(0, index).some(earlier => same(line, earlier)));

	// Left to right, so the caller can pair them with the characters it knows
	// the symbol carries (a source's + then -, a meter's single letter).
	const letters = texts
		.map(([tx, ty, tw, th]) => [...toCm([tx, ty]), tw / unitsPerCm, th / unitsPerCm])
		.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
	return {
		halfCm,
		polylines: unique,
		...(circles.length ? { circles } : {}),
		...(letters.length ? { letters } : {}),
	};
}

/**
 * Normalize a compiled node shape into its own frame, in cm with y up.
 *
 * Unlike a bipole there is nothing to strip: a node has no leads, and its
 * origin is meaningful rather than being the midpoint of a span. The fixed
 * bounding box gives both — the page is the box, so its width is a known
 * number of centimetres and its centre is the node's origin.
 */
function normalizeNode(polylines, texts) {
	// The reference rectangle is the outermost thing in the picture, so the
	// extremes are its corners: they give the scale and the origin at once.
	let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY2 = -Infinity;
	for (const line of polylines) {
		for (const [px, py] of line) {
			if (px < minX) minX = px;
			if (px > maxX) maxX = px;
			if (py < minY) minY = py;
			if (py > maxY2) maxY2 = py;
		}
	}
	const unitsPerCm = (maxX - minX) / (2 * NODE_BOX_CM);
	if (!Number.isFinite(unitsPerCm) || unitsPerCm <= 0) {
		throw new Error('could not establish a scale');
	}
	const originX = (minX + maxX) / 2;
	const originY = (minY + maxY2) / 2;
	const toCm = ([px, py]) => [
		(px - originX) / unitsPerCm,
		-(py - originY) / unitsPerCm,
	];
	// Four corners of the reference rectangle, whatever order and repetition
	// pdftocairo emitted them in.
	const isReference = cm => cm.length <= 5 && cm.every(([cx, cy]) =>
		Math.abs(Math.abs(cx) - NODE_BOX_CM) < 0.01 && Math.abs(Math.abs(cy) - NODE_BOX_CM) < 0.01);

	const body = [];
	const circles = [];
	let halfCm = 0;
	let maxY = 0;
	for (const line of polylines) {
		const cm = line.map(toCm);
		if (isReference(cm)) continue;
		const circle = asCircle(cm);
		if (circle) {
			circles.push(circle);
			halfCm = Math.max(halfCm, Math.abs(circle[0]) + circle[2]);
			maxY = Math.max(maxY, Math.abs(circle[1]) + circle[2]);
			continue;
		}
		const simplified = simplify(cm);
		body.push(simplified);
		for (const [cx, cy] of simplified) {
			halfCm = Math.max(halfCm, Math.abs(cx));
			maxY = Math.max(maxY, Math.abs(cy));
		}
	}
	if (!body.length && !circles.length) {
		throw new Error('the node drew nothing');
	}
	// Anything reaching the box edge was clipped by the page, so the geometry
	// stored would be a truncated symbol. Better to fail and widen the box.
	if (halfCm > NODE_BOX_CM - 0.02 || maxY > NODE_BOX_CM - 0.02) {
		throw new Error(`outgrew the ${NODE_BOX_CM}cm box (${halfCm.toFixed(2)} x ${maxY.toFixed(2)}cm)`);
	}
	const same = (one, other) => one.length === other.length
		&& one.every(([ax, ay], index) =>
			Math.abs(ax - other[index][0]) < 0.002 && Math.abs(ay - other[index][1]) < 0.002);
	const unique = body.filter((line, index) =>
		!body.slice(0, index).some(earlier => same(line, earlier)));

	const letters = texts
		.map(([tx, ty, tw, th]) => [...toCm([tx, ty]), tw / unitsPerCm, th / unitsPerCm])
		.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
	return {
		kind: 'node',
		halfCm,
		polylines: unique,
		...(circles.length ? { circles } : {}),
		...(letters.length ? { letters } : {}),
	};
}

/* --- toolbar icons -------------------------------------------------------- */

/**
 * Every catalogue component gets a 24x24 toolbar icon named `c-<id>`, derived
 * from the same compiled geometry the canvas draws. Hand-drawing 200 icons was
 * never on, and a hand-drawn icon can disagree with the symbol it labels —
 * which the old `c-cell`/`c-battery` pair did, each showing the other's body.
 */
const iconName = component => `c-${component.id}`;


/**
 * Stroke recipes for the few characters a symbol can carry, in a unit box
 * centred on the origin with y up. A toolbar icon is 24px, where a real font
 * glyph would be mud, so the letters are drawn as strokes like the rest.
 */
const LETTER_STROKES = {
	'+': [[[-0.5, 0], [0.5, 0]], [[0, -0.5], [0, 0.5]]],
	'-': [[[-0.5, 0], [0.5, 0]]],
	A: [[[-0.5, -0.5], [0, 0.5], [0.5, -0.5]], [[-0.26, -0.1], [0.26, -0.1]]],
	V: [[[-0.5, 0.5], [0, -0.5], [0.5, 0.5]]],
};

const ICON_SIZE = 24;
/** The body is fitted into this much of the box; the leads take the rest. */
const ICON_BODY_WIDTH = 14;
const ICON_BODY_HEIGHT = 16;

/**
 * The `d` attributes for one toolbar icon, derived from the same compiled
 * geometry the canvas uses.
 *
 * The body is scaled to fit ICON_BODY_WIDTH x ICON_BODY_HEIGHT with its aspect
 * ratio intact, rather than drawn at true scale: at 24px a faithfully
 * proportioned resistor is a 1.2px-deep ripple. Fitting the box is what the
 * hand-drawn icons were converging on by eye — the old comment records four,
 * then six, then seven teeth — and the aspect ratio is what carries the
 * symbol's identity.
 */
function iconPaths(entry, glyph) {
	let halfX = entry.halfCm;
	let maxY = 0;
	for (const line of entry.polylines) {
		for (const [cx, cy] of line) {
			halfX = Math.max(halfX, Math.abs(cx));
			maxY = Math.max(maxY, Math.abs(cy));
		}
	}
	for (const [cx, cy, r] of entry.circles ?? []) {
		halfX = Math.max(halfX, Math.abs(cx) + r);
		maxY = Math.max(maxY, Math.abs(cy) + r);
	}
	// For a node, extent is measured across the body; for a bipole, about the
	// axis it sits on (which is what keeps leads lined up between icons).
	let spanX = 2 * halfX;
	let spanY = 2 * maxY;
	if (entry.kind === 'node') {
		const xs = [];
		const ys = [];
		for (const line of entry.polylines) {
			for (const [cx, cy] of line) { xs.push(cx); ys.push(cy); }
		}
		for (const [cx, cy, r] of entry.circles ?? []) {
			xs.push(cx - r, cx + r); ys.push(cy - r, cy + r);
		}
		spanX = Math.max(...xs) - Math.min(...xs);
		spanY = Math.max(...ys) - Math.min(...ys);
	}
	const scale = Math.min(
		spanX > 0 ? ICON_BODY_WIDTH / spanX : Infinity,
		spanY > 0 ? ICON_BODY_HEIGHT / spanY : Infinity,
	);
	const centre = ICON_SIZE / 2;
	const fix = value => Number(value.toFixed(2));
	// A node's geometry hangs off its origin rather than straddling it — a
	// ground is entirely below the point it attaches to — so an icon that
	// centred on the origin would sit in a corner of the box. Shift by the
	// body's own middle instead.
	let shiftX = 0;
	let shiftY = 0;
	if (entry.kind === 'node') {
		const xs = [];
		const ys = [];
		for (const line of entry.polylines) {
			for (const [cx, cy] of line) { xs.push(cx); ys.push(cy); }
		}
		for (const [cx, cy, r] of entry.circles ?? []) {
			xs.push(cx - r, cx + r); ys.push(cy - r, cy + r);
		}
		shiftX = (Math.min(...xs) + Math.max(...xs)) / 2;
		shiftY = (Math.min(...ys) + Math.max(...ys)) / 2;
	}
	// y flips: the atlas has y up, an SVG box has it down.
	const X = cx => fix(centre + (cx - shiftX) * scale);
	const Y = cy => fix(centre - (cy - shiftY) * scale);

	const paths = [];
	// Leads are the bipole's: they say "this drops onto a wire". A node does
	// not, so its icon is the body alone.
	const lead = X(-halfX + shiftX);
	paths.push(entry.kind === 'node'
		? ''
		: `M1 ${centre}H${lead}M${X(halfX + shiftX)} ${centre}H${ICON_SIZE - 1}`);
	for (const line of entry.polylines) {
		// Simplified again, in icon units: the canvas keeps an inductor's coils
		// smooth under zoom with 78 points, and at 24px a fifth of a pixel of
		// deviation is free.
		paths.push(simplify(line.map(([cx, cy]) => [X(cx), Y(cy)]), 0.2)
			.map(([ix, iy], index) => `${index ? 'L' : 'M'}${ix} ${iy}`)
			.join(''));
	}
	for (const [cx, cy, r] of entry.circles ?? []) {
		// Two half-arcs: a stroked arc path renders exactly as <circle> would,
		// and keeps every icon a plain list of `d` strings.
		const radius = fix(r * scale);
		paths.push(
			`M${X(cx - r)} ${Y(cy)}`
			+ `A${radius} ${radius} 0 1 0 ${X(cx + r)} ${Y(cy)}`
			+ `A${radius} ${radius} 0 1 0 ${X(cx - r)} ${Y(cy)}`,
		);
	}
	const characters = CIRCUIT_COMPONENTS_BY_ID[glyph]?.letters ?? [];
	(entry.letters ?? []).forEach(([lx, ly, lw, lh], index) => {
		const strokes = LETTER_STROKES[characters[index]];
		if (!strokes) return;
		for (const stroke of strokes) {
			paths.push(stroke
				.map(([sx, sy], at) =>
					`${at ? 'L' : 'M'}${X(lx + sx * lw)} ${Y(ly + sy * lh)}`)
				.join(''));
		}
	});
	return paths.filter(Boolean);
}

/* --- main ------------------------------------------------------------------ */

const onlyIndex = process.argv.indexOf('--only');
const only = onlyIndex !== -1 ? process.argv[onlyIndex + 1] : null;
// A plain bipole has no body to compile — `short` is a wire and `open` a gap —
// so it is carried through to the alias table without any geometry.
const components = CIRCUIT_CATALOG
	.filter(component => !only || component.id === only)
	.filter(component => !component.plain);
const plainComponents = CIRCUIT_CATALOG.filter(component => component.plain);

const workDir = mkdtempSync(join(tmpdir(), 'luatikz-atlas-'));
const atlas = {};
const failures = [];
const round = value => Math.round(value * 1000) / 1000;

process.stdout.write('Reading circuitikz’s own name table… ');
const { shapes, bipoles, spellings } = dumpCircuitikzNames(workDir);
console.log(`${bipoles.size} bipole keys, ${shapes.size} node shapes.`);

// Validate before compiling: a bad name is the catalogue's bug, and saying so
// plainly beats a pdftocairo error two minutes later.
const unknown = [...components, ...plainComponents].filter(component => component.bipole
	? !bipoles.has(component.bipole)
	: !shapes.has(component.nodeShape));
if (unknown.length) {
	console.error(`\n${unknown.length} catalogue entr${unknown.length === 1 ? 'y names a' : 'ies name'} name circuitikz does not define:`);
	for (const component of unknown) {
		console.error(`  ${component.id.padEnd(22)} ${component.bipole ? `to[${component.bipole}]` : `node[${component.nodeShape}]`}`);
	}
	rmSync(workDir, { recursive: true, force: true });
	process.exit(1);
}

process.stdout.write('Asking circuitikz where the pins are… ');
const pins = dumpNodePins(workDir, components);
console.log(`${[...pins.values()].reduce((sum, list) => sum + list.length, 0)} pins `
	+ `on ${pins.size} shapes.`);

process.stdout.write(`Compiling ${components.length} symbols in one run… `);
let svgs;
try {
	svgs = compileBatch(workDir, components);
	console.log('done.\n');
} catch (error) {
	console.error(`\nThe batch compile failed outright: ${error.message.split('\n')[0]}`);
	rmSync(workDir, { recursive: true, force: true });
	process.exit(1);
}

components.forEach((component, index) => {
	const svg = svgs[index];
	try {
		// A letter inside a symbol (a source's +/-, a meter's A/V) is a font
		// glyph reference, not an outline we can store as strokes. The atlas
		// records where each one sits and the caller supplies the characters.
		const entry = component.bipole
			? normalize(drawnPolylines(svg), textAnchors(svg))
			: normalizeNode(drawnPolylines(svg), textAnchors(svg));
		atlas[component.id] = entry;
		const points = entry.polylines.reduce((sum, line) => sum + line.length, 0);
		console.log(
			`  ${component.id.padEnd(20)}${component.bipole ? `to[${component.bipole}]` : `node[${component.nodeShape}]`}`.padEnd(62)
			+ `half=${entry.halfCm.toFixed(3)}cm  `
			+ `${entry.polylines.length} polyline(s), ${points} pts`
			+ (entry.circles ? `, ${entry.circles.length} circle(s)` : '')
			+ (entry.letters ? `, ${entry.letters.length} letter(s)` : ''),
		);
	} catch (error) {
		failures.push([component.id, error.message.split('\n')[0]]);
		console.error(`  ${component.id.padEnd(20)}FAILED: ${error.message.split('\n')[0].slice(0, 80)}`);
	}
});
rmSync(workDir, { recursive: true, force: true });

if (failures.length) {
	console.error(`\n${failures.length} symbol(s) failed; atlas not written.`);
	process.exit(1);
}

/*
 * Every circuitikz spelling of a catalogued component, mapped to its glyph.
 *
 * The editor reads fences other people wrote, where a resistor may be `R`,
 * `resistor`, `american resistor` or `vR`. Listing those by hand got 40 of
 * them; grouping the key table by the path macro each style resolves to gets
 * all of them, and cannot drift when circuitikz adds a synonym.
 */
const aliases = {};
for (const component of components) {
	if (!component.bipole) continue;
	aliases[component.bipole] = component.id;
	for (const spelling of spellings.get(bipoles.get(component.bipole)) ?? []) {
		aliases[spelling] ??= component.id;
	}
}
const nodeGlyphs = {};
for (const component of components) {
	if (component.nodeShape) nodeGlyphs[component.nodeShape] = component.id;
}
// Plain bipoles get their spellings too: the editor has to recognize
// `to[short]` as a component rather than refuse to parse it, and then draw a
// bare line for it instead of falling back to the generic box.
const plain = new Set();
for (const component of plainComponents) {
	plain.add(component.bipole);
	for (const spelling of spellings.get(bipoles.get(component.bipole)) ?? []) {
		plain.add(spelling);
	}
}

const key = name => (/^[a-zA-Z][a-zA-Z0-9]*$/.test(name) ? name : `'${name.replace(/'/g, "\\'")}'`);

const body = Object.entries(atlas).map(([glyph, entry]) => {
	const lines = entry.polylines
		.map(line => `\t\t\t[${line.map(([cx, cy]) => `[${round(cx)}, ${round(cy)}]`).join(', ')}],`)
		.join('\n');
	const circles = (entry.circles ?? [])
		.map(([cx, cy, r]) => `[${round(cx)}, ${round(cy)}, ${round(r)}]`)
		.join(', ');
	const texts = (entry.letters ?? [])
		.map(([cx, cy]) => `[${round(cx)}, ${round(cy)}]`)
		.join(', ');
	return [
		`\t${key(glyph)}: {`,
		...(entry.kind === 'node' ? ["\t\tkind: 'node',"] : []),
		`\t\thalfCm: ${round(entry.halfCm)},`,
		...(lines ? ['\t\tpolylines: [', lines, '\t\t],'] : ['\t\tpolylines: [],']),
		...(circles ? [`\t\tcircles: [${circles}],`] : []),
		...(texts ? [`\t\ttexts: [${texts}],`] : []),
		'\t},',
	].join('\n');
}).join('\n');

const icons = components
	.filter(component => atlas[component.id])
	.map(component => `\t'${iconName(component)}': [\n`
		+ iconPaths(atlas[component.id], component.id).map(d => `\t\t'${d}',`).join('\n')
		+ '\n\t],')
	.join('\n');

const aliasBody = Object.entries(aliases).sort(([one], [other]) => one.localeCompare(other))
	.map(([spelling, glyph]) => `\t${key(spelling)}: '${glyph}',`).join('\n');
const nodeBody = Object.entries(nodeGlyphs).sort(([one], [other]) => one.localeCompare(other))
	.map(([shape, glyph]) => `\t${key(shape)}: '${glyph}',`).join('\n');
const pinBody = [...pins.entries()]
	.filter(([id, list]) => atlas[id] && list.length)
	.sort(([one], [other]) => one.localeCompare(other))
	.map(([id, list]) => `\t${key(id)}: [${
		list.map(([name, x, y]) => `['${name}', ${round(x)}, ${round(y)}]`).join(', ')
	}],`)
	.join('\n');

const plainBody = [...plain].sort((one, other) => one.localeCompare(other))
	.map(spelling => `\t'${spelling.replace(/'/g, "\\'")}',`).join('\n');

writeFileSync(OUT_FILE, `// Generated by scripts/generate-circuit-symbol-atlas.mjs. Do not edit.
//
// Each entry is one circuitikz component as it actually compiles, measured in
// centimetres in the symbol's own frame. A bipole's frame has x from the
// centre of the body and the leads removed, so \`halfCm\` says where the leads
// should stop; a node's frame is centred on the node's own origin, which is
// the point a wire attaches to (a ground hangs below it, \`vcc\` sits above).
// y is positive up in both, as in TikZ.
//
// Regenerate with: node scripts/generate-circuit-symbol-atlas.mjs
// (needs a local TeX installation and pdftocairo — see the script's header).

export interface CircuitSymbolEntry {
	/** A node shape placed at a point, rather than a bipole on a wire. */
	kind?: 'node';
	/**
	 * For a bipole, half the body width in cm, which is where its leads stop.
	 *
	 * For a node it is the furthest the body reaches from the origin, which is
	 * not half of anything: a node's origin is the point a wire attaches to,
	 * and that is rarely its middle. A logic port's origin is its output pin,
	 * so the body is entirely to the left of it.
	 */
	halfCm: number;
	/** Polylines in cm: x from the centre, y positive up. */
	polylines: ReadonlyArray<ReadonlyArray<readonly [number, number]>>;
	/** Circles the symbol is built around, as [cx, cy, r] in cm. */
	circles?: ReadonlyArray<readonly [number, number, number]>;
	/**
	 * Where the symbol's letters sit, left to right, as [x, y] in cm. The
	 * characters themselves are the caller's: a glyph reference in the PDF
	 * does not say which character it is, but the symbol does.
	 */
	texts?: ReadonlyArray<readonly [number, number]>;
}

export const CIRCUIT_SYMBOL_ATLAS: Record<string, CircuitSymbolEntry> = {
${body}
};

/**
 * Every circuitikz \`to[...]\` spelling of a catalogued component, mapped to its
 * atlas glyph — read out of circuitikz's own key table, so \`R\`, \`resistor\`,
 * \`american resistor\` and \`vR\` all reach the same body when the editor opens
 * a fence somebody else wrote.
 */
export const BIPOLE_GLYPHS: Record<string, string> = {
${aliasBody}
};

/**
 * The terminals of each multi-terminal node shape, as [anchor, x, y] in cm
 * from the node's origin, in the order the family lists them.
 *
 * These are circuitikz's own anchor positions, read with \\pgfpointanchor — not
 * measured off the drawn outline. A wire the editor writes as \`(Q1.gate)\` has
 * to land on the same point on the canvas as it will in the compiled diagram.
 *
 * A shape absent here is single-terminal: its one connection is its origin,
 * written as plain \`(Q1)\`.
 */
export const NODE_PINS: Record<string, ReadonlyArray<readonly [string, number, number]>> = {
${pinBody}
};

/** pgf node shape -> atlas glyph, for the components placed at a point. */
export const NODE_GLYPHS: Record<string, string> = {
${nodeBody}
};

/**
 * Bipoles with no body: \`short\` is a plain wire and \`open\` a gap in one. They
 * are real \`to[...]\` keys, so the editor must accept them, but drawing the
 * generic box for them would invent a component that is not there.
 */
export const PLAIN_BIPOLES: ReadonlySet<string> = new Set([
${plainBody}
]);

// Toolbar icons for the same components, fitted to a 24x24 box. Consumed by
// EDITOR_ICONS in icons.ts, so a menu icon and the canvas cannot drift apart.
export const CIRCUIT_ICON_PATHS: Record<string, readonly string[]> = {
${icons}
};
`);
console.log(`\nWrote ${OUT_FILE}`);
console.log(`  ${Object.keys(atlas).length} symbols, `
	+ `${Object.keys(aliases).length} bipole spellings, `
	+ `${Object.keys(nodeGlyphs).length} node shapes, `
	+ `${plain.size} plain, `
	+ `${[...pins.values()].reduce((sum, list) => sum + list.length, 0)} pins, `
	+ `${components.length} icons`);
