import { parseAllNumericCoordinates, type TikzCoordinate } from '../utils/coordinatePick';
import { NODE_GLYPHS, NODE_PINS } from '../visual/circuitSymbolAtlas.generated';

/**
 * Approximate geometry for the drawing statements of a TikZ block, used to map
 * a point picked in the rendered preview back to the line that drew it.
 *
 * The model is deliberately shallow: explicit numeric coordinates, `--`-style
 * connectors, `rectangle`/`grid`, `circle`/`ellipse`, picture-level `scale`,
 * and references to nodes declared with a numeric position. Anything it cannot
 * understand simply yields no shapes, in which case the statement is never
 * matched (the feature degrades to doing nothing rather than highlighting the
 * wrong line).
 */

/** Commands that begin a drawing statement terminated by `;`. */
const STATEMENT_COMMANDS = new Set([
	'draw',
	'path',
	'fill',
	'filldraw',
	'shade',
	'shadedraw',
	'pattern',
	'node',
	'coordinate',
	'pic',
	'clip',
]);

const FILLING_COMMANDS = new Set(['fill', 'filldraw', 'shade', 'shadedraw', 'pattern']);

/** Half-extent assumed for a bare node/coordinate anchor, in cm. */
const ANCHOR_RADIUS_CM = 0.25;

export type TikzShape =
	| { kind: 'point'; at: TikzCoordinate }
	| { kind: 'segment'; a: TikzCoordinate; b: TikzCoordinate }
	| { kind: 'rect'; a: TikzCoordinate; b: TikzCoordinate; filled: boolean }
	| { kind: 'circle'; center: TikzCoordinate; radius: number; filled: boolean };

export interface TikzStatement {
	/** 0-based line index within the block source. */
	startLine: number;
	/** 0-based line index within the block source, inclusive. */
	endLine: number;
	shapes: TikzShape[];
}

export interface TikzGeometryMap {
	statements: TikzStatement[];
	/** Bounding box of every shape, in TikZ cm; null when nothing was parsed. */
	bounds: { minX: number; minY: number; maxX: number; maxY: number } | null;
}

/* -------------------------------------------------------------------------- */
/* statement scanning                                                          */
/* -------------------------------------------------------------------------- */

function skipComment(source: string, index: number): number {
	let cursor = index;
	while (cursor < source.length && source[cursor] !== '\n') {
		cursor++;
	}
	return cursor;
}

function isCommentStart(source: string, index: number): boolean {
	return source[index] === '%' && (index === 0 || source[index - 1] !== '\\');
}

/** Index just past the `;` that ends the statement starting at `index`. */
function scanToSemicolon(source: string, index: number): number {
	let depth = 0;
	let cursor = index;

	while (cursor < source.length) {
		if (isCommentStart(source, cursor)) {
			cursor = skipComment(source, cursor);
			continue;
		}

		const char = source[cursor];
		if (char === '\\') {
			cursor += 2;
			continue;
		}
		if (char === '{' || char === '[') {
			depth++;
		} else if (char === '}' || char === ']') {
			depth = Math.max(0, depth - 1);
		} else if (char === ';' && depth === 0) {
			return cursor + 1;
		}
		cursor++;
	}

	return source.length;
}

interface RawStatement {
	command: string;
	from: number;
	to: number;
}

function scanStatements(source: string): RawStatement[] {
	const statements: RawStatement[] = [];
	let cursor = 0;

	while (cursor < source.length) {
		if (isCommentStart(source, cursor)) {
			cursor = skipComment(source, cursor);
			continue;
		}

		if (source[cursor] !== '\\') {
			cursor++;
			continue;
		}

		const match = /^\\([a-zA-Z]+)/.exec(source.slice(cursor));
		if (!match) {
			cursor += 2;
			continue;
		}

		if (!STATEMENT_COMMANDS.has(match[1])) {
			cursor += match[0].length;
			continue;
		}

		const to = scanToSemicolon(source, cursor + match[0].length);
		statements.push({ command: match[1], from: cursor, to });
		cursor = to;
	}

	return statements;
}

/* -------------------------------------------------------------------------- */
/* lengths and picture scale                                                   */
/* -------------------------------------------------------------------------- */

export const UNIT_TO_CM: Record<string, number> = {
	cm: 1,
	mm: 0.1,
	pt: 1 / 28.452756,
	bp: 1 / 28.346457,
	in: 2.54,
	em: 0.35,
	ex: 0.2,
};

/** Parse a TikZ length such as `0.5`, `5pt`, `3mm` into cm (cm is the default). */
export function parseLengthCm(raw: string): number | null {
	const match = raw.trim().match(/^(-?\d*\.?\d+)\s*([a-z]*)$/i);
	if (!match) {
		return null;
	}
	const value = Number.parseFloat(match[1]);
	if (!Number.isFinite(value)) {
		return null;
	}
	const unit = match[2].toLowerCase();
	if (!unit) {
		return value;
	}
	const factor = UNIT_TO_CM[unit];
	return factor === undefined ? null : value * factor;
}

export interface PictureScale {
	x: number;
	y: number;
}

/** Uniform/axis scale declared on `\begin{tikzpicture}[...]`, defaulting to 1. */
export function parsePictureScale(source: string): PictureScale {
	const options = source.match(/\\begin\s*\{tikzpicture\}\s*\[([^\]]*)\]/);
	if (!options) {
		return { x: 1, y: 1 };
	}

	const readKey = (key: string): number | null => {
		const match = options[1].match(new RegExp(`(?:^|[,\\s])${key}\\s*=\\s*(-?\\d*\\.?\\d+)`));
		if (!match) {
			return null;
		}
		const value = Number.parseFloat(match[1]);
		return Number.isFinite(value) && value !== 0 ? value : null;
	};

	const uniform = readKey('scale') ?? 1;
	return {
		x: readKey('xscale') ?? uniform,
		y: readKey('yscale') ?? uniform,
	};
}

/* -------------------------------------------------------------------------- */
/* shape extraction                                                            */
/* -------------------------------------------------------------------------- */

const RECT_CONNECTOR_RE = /\b(?:rectangle|grid)\b/;
const LINE_CONNECTOR_RE = /--|\.\.|\bto\b|\bedge\b|\|-|-\|/;
const CYCLE_RE = /\bcycle\b/;

function optionsOf(body: string): string {
	const match = body.match(/^\\[a-zA-Z]+\s*\[([^\]]*)\]/);
	return match ? match[1] : '';
}

function isFilled(command: string, body: string): boolean {
	if (FILLING_COMMANDS.has(command)) {
		return true;
	}
	const options = optionsOf(body);
	return /(?:^|[,\s])fill\s*=/.test(options) || /(?:^|[,\s])fill(?:\s*,|\s*$)/.test(options);
}

function add(a: TikzCoordinate, b: TikzCoordinate): TikzCoordinate {
	return { x: a.x + b.x, y: a.y + b.y };
}

/** Radius in cm for a `circle`/`ellipse` operator written at `offset`. */
function radiusFromOperator(body: string, offset: number): number | null {
	const rest = body.slice(offset);
	const bracket = rest.match(/^\s*\[([^\]]*)\]/);
	if (bracket) {
		const radius = bracket[1].match(/(?:x\s+)?radius\s*=\s*([^,\]]+)/);
		return radius ? parseLengthCm(radius[1]) : null;
	}

	const paren = rest.match(/^\s*\(([^)]*)\)/);
	if (!paren) {
		return null;
	}

	const parts = paren[1].split(/\band\b/);
	const lengths = parts.map(part => parseLengthCm(part)).filter((value): value is number =>
		value !== null);
	if (!lengths.length) {
		return null;
	}
	return lengths.reduce((sum, value) => sum + value, 0) / lengths.length;
}

/**
 * `(a)` or `(a.north)` — a position borrowed from a node declared elsewhere.
 *
 * Deliberately not `(0,0)`: the name has to start with a letter, which is
 * what keeps this from swallowing every numeric pair in the body.
 */
const REFERENCE_RE = /\(\s*([A-Za-z][A-Za-z0-9 _:-]*?)\s*(?:\.\s*([a-z][a-z0-9 ]*?))?\s*\)/g;

/** The shape a node's options name, when the atlas knows it. */
function nodeShapeOf(options: string): string | null {
	for (const option of options.split(',')) {
		const token = option.trim();
		if (token in NODE_GLYPHS) {
			return token;
		}
	}
	return null;
}

interface NamedPosition {
	at: TikzCoordinate;
	/** Terminal offsets, for a node whose shape the atlas knows. */
	pins: ReadonlyArray<readonly [string, number, number]>;
}

/**
 * Positions of every `\coordinate (a) at (…)` and `\node (b) at (…)` in the
 * block, so a statement that refers to one can be placed.
 *
 * Without this, `\draw (a) -- (b);` produced no shapes at all — and a
 * flowchart is nodes plus named edges, so the preview drew the boxes and not
 * one connection between them. On mobile that is the whole picture: the
 * compiled underlay is skipped when there is no calibration bbox, and TikZJax
 * emits none.
 *
 * Only nodes placed at numbers are collected. One placed at another node's
 * position needs a resolution pass this module does not have; it is left
 * unknown, which costs a statement its shapes rather than putting it in the
 * wrong place.
 */
/** Directions the `positioning` library offers, as unit vectors. */
const PLACEMENT_DIRECTIONS: Record<string, readonly [number, number]> = {
	right: [1, 0],
	left: [-1, 0],
	above: [0, 1],
	below: [0, -1],
	'above right': [Math.SQRT1_2, Math.SQRT1_2],
	'above left': [-Math.SQRT1_2, Math.SQRT1_2],
	'below right': [Math.SQRT1_2, -Math.SQRT1_2],
	'below left': [-Math.SQRT1_2, -Math.SQRT1_2],
};

/**
 * `right=1cm of a`, `below right=of b`, and the `right of=a` spelling that
 * predates the positioning library.
 *
 * The distance is taken centre to centre. TikZ measures it border to border
 * when the `positioning` library is loaded, and this module has no idea how
 * wide a node's text is — so a placed node lands close to where it compiles
 * rather than exactly on it. For deciding which statement a click belongs
 * to, that is the difference between a usable answer and no answer at all.
 */
const PLACEMENT_RE = new RegExp(
	`(?:^|,)\\s*(${Object.keys(PLACEMENT_DIRECTIONS).join('|')})`
	+ `\\s*(?:of\\s*=\\s*([^,\\]]+)|=\\s*([^,\\]]*?)\\s*(?:of\\s+([^,\\]]+))?)\\s*(?:,|$)`,
);

interface Placement {
	direction: readonly [number, number];
	distanceCm: number;
	target: string;
}

function parsePlacement(options: string, defaultDistanceCm: number): Placement | null {
	const match = PLACEMENT_RE.exec(options);
	if (!match) {
		return null;
	}
	const target = (match[2] ?? match[4] ?? '').trim();
	if (!target) {
		return null;
	}
	// `right=2cm of a` gives a distance; `right=of a` and `right of=a` do not
	// and fall back to the picture's node distance.
	const written = (match[3] ?? '').trim();
	const distance = written ? parseLengthCm(written) : null;
	return {
		direction: PLACEMENT_DIRECTIONS[match[1]],
		distanceCm: distance ?? defaultDistanceCm,
		target,
	};
}

/** `node distance=2cm` from the picture options, in cm; TikZ's default is 1. */
function nodeDistanceCm(source: string): number {
	const match = /node\s+distance\s*=\s*([^,\]]+)/.exec(source);
	const parsed = match ? parseLengthCm(match[1].split(' and ')[0]) : null;
	return parsed ?? 1;
}

function collectNames(source: string, scale: PictureScale): Map<string, NamedPosition> {
	const names = new Map<string, NamedPosition>();
	const defaultDistance = nodeDistanceCm(source);
	const pending: { name: string; placement: Placement; pins: NamedPosition['pins'] }[] = [];

	for (const raw of scanStatements(source)) {
		if (raw.command !== 'node' && raw.command !== 'coordinate') {
			continue;
		}
		const body = source.slice(raw.from, raw.to);
		const declaration = declaredName(body);
		if (!declaration) {
			continue;
		}
		const options = optionsOf(body);
		const pins = NODE_PINS[NODE_GLYPHS[nodeShapeOf(options) ?? ''] ?? ''] ?? [];
		// The position is the first numeric pair after `at`.
		const atIndex = body.search(/\bat\b/);
		const numeric = atIndex >= 0
			? parseAllNumericCoordinates(body).find(span => span.from > atIndex)
			: undefined;
		if (numeric) {
			names.set(declaration.name, {
				at: { x: numeric.coord.x * scale.x, y: numeric.coord.y * scale.y },
				pins,
			});
			continue;
		}
		// Otherwise it may be placed relative to another node.
		const placement = parsePlacement(options, defaultDistance);
		if (placement) {
			pending.push({ name: declaration.name, placement, pins });
		}
	}

	// Relative placements chain — `b` right of `a`, `c` right of `b` — so
	// resolve until nothing new lands. A cycle simply stops making progress
	// and its nodes stay unknown, which costs them their shapes rather than
	// putting them somewhere invented.
	for (let pass = 0; pass <= pending.length; pass++) {
		let progressed = false;
		for (const entry of pending) {
			if (names.has(entry.name)) {
				continue;
			}
			const anchor = names.get(entry.placement.target);
			if (!anchor) {
				continue;
			}
			names.set(entry.name, {
				at: {
					x: anchor.at.x + entry.placement.direction[0] * entry.placement.distanceCm * scale.x,
					y: anchor.at.y + entry.placement.direction[1] * entry.placement.distanceCm * scale.y,
				},
				pins: entry.pins,
			});
			progressed = true;
		}
		if (!progressed) {
			break;
		}
	}
	return names;
}

/** The `(name)` a node/coordinate statement declares, with its span. */
function declaredName(body: string): { name: string; from: number; to: number } | null {
	for (const match of body.matchAll(REFERENCE_RE)) {
		const from = match.index ?? 0;
		// `\node[circle] (a) at …` — the declaration is the first name-shaped
		// group, and it is never preceded by `at`.
		if (/\bat\s*$/.test(body.slice(0, from))) {
			return null;
		}
		return { name: match[1], from, to: from + match[0].length };
	}
	return null;
}

interface PointSpan {
	coord: TikzCoordinate;
	from: number;
	to: number;
	/** A reference is an absolute position; a `+`/`++` before it is ignored. */
	absolute: boolean;
}

/** Numeric pairs and resolvable references, in the order they are written. */
function pointSpans(
	command: string,
	body: string,
	scale: PictureScale,
	names: Map<string, NamedPosition>,
): PointSpan[] {
	const spans: PointSpan[] = parseAllNumericCoordinates(body).map(span => ({
		coord: { x: span.coord.x * scale.x, y: span.coord.y * scale.y },
		from: span.from,
		to: span.to,
		absolute: false,
	}));
	// Only a node or coordinate declares a name. On a path, every name-shaped
	// group is a point to draw — treating the first one as a declaration lost
	// the start of every `\draw (a) -- (b);` in the block.
	const own = command === 'node' || command === 'coordinate' ? declaredName(body) : null;
	for (const match of body.matchAll(REFERENCE_RE)) {
		const from = match.index ?? 0;
		if (own && from === own.from) {
			// The statement's own name is a declaration, not a point to draw.
			continue;
		}
		const target = names.get(match[1]);
		if (!target) {
			continue;
		}
		const anchor = match[2]?.trim();
		const pin = anchor ? target.pins.find(([name]) => name === anchor) : undefined;
		spans.push({
			coord: pin
				? { x: target.at.x + pin[1], y: target.at.y + pin[2] }
				: target.at,
			from,
			to: from + match[0].length,
			absolute: true,
		});
	}
	return spans.sort((one, other) => one.from - other.from);
}

function parseShapes(
	command: string,
	body: string,
	scale: PictureScale,
	names: Map<string, NamedPosition>,
): TikzShape[] {
	const scaled = pointSpans(command, body, scale, names);
	if (!scaled.length) {
		// A node placed by `right=of a` carries no coordinate of its own, so
		// it used to produce nothing: invisible to the preview, and the one
		// kind of node a flowchart is mostly made of.
		if (command === 'node' || command === 'coordinate') {
			const own = declaredName(body);
			const placed = own ? names.get(own.name) : undefined;
			if (placed) {
				return [{ kind: 'point', at: placed.at }];
			}
		}
		return [];
	}

	const filled = isFilled(command, body);
	const shapes: TikzShape[] = [];
	const resolved: TikzCoordinate[] = [];

	let pen: TikzCoordinate = { x: 0, y: 0 };
	let previous: TikzCoordinate | null = null;

	for (let index = 0; index < scaled.length; index++) {
		const span = scaled[index];
		const prefix = body.slice(Math.max(0, span.from - 2), span.from);

		let point: TikzCoordinate;
		if (span.absolute) {
			point = span.coord;
			pen = point;
		} else if (prefix.endsWith('++')) {
			point = add(pen, span.coord);
			pen = point;
		} else if (prefix.endsWith('+')) {
			point = add(pen, span.coord);
		} else {
			point = span.coord;
			pen = point;
		}
		resolved.push(point);

		if (previous) {
			const connector = body.slice(scaled[index - 1].to, span.from);
			if (RECT_CONNECTOR_RE.test(connector)) {
				shapes.push({ kind: 'rect', a: previous, b: point, filled });
			} else if (LINE_CONNECTOR_RE.test(connector)) {
				shapes.push({ kind: 'segment', a: previous, b: point });
			}
		}
		previous = point;
	}

	for (const match of body.matchAll(/\b(?:circle|ellipse)\b/g)) {
		const at = match.index ?? 0;
		let centerIndex = -1;
		for (let index = 0; index < scaled.length; index++) {
			if (scaled[index].to <= at) {
				centerIndex = index;
			}
		}
		if (centerIndex < 0) {
			continue;
		}
		const radius = radiusFromOperator(body, at + match[0].length);
		if (radius === null || radius <= 0) {
			continue;
		}
		const axisScale = (Math.abs(scale.x) + Math.abs(scale.y)) / 2;
		shapes.push({
			kind: 'circle',
			center: resolved[centerIndex],
			radius: radius * axisScale,
			filled,
		});
	}

	const tail = body.slice(scaled[scaled.length - 1].to);
	if (CYCLE_RE.test(tail) && resolved.length > 2) {
		shapes.push({ kind: 'segment', a: resolved[resolved.length - 1], b: resolved[0] });
	}

	if (!shapes.length) {
		shapes.push({ kind: 'point', at: resolved[0] });
	}

	return shapes;
}

/* -------------------------------------------------------------------------- */
/* distances                                                                   */
/* -------------------------------------------------------------------------- */

function distanceToSegment(p: TikzCoordinate, a: TikzCoordinate, b: TikzCoordinate): number {
	const dx = b.x - a.x;
	const dy = b.y - a.y;
	const lengthSq = dx * dx + dy * dy;
	if (lengthSq === 0) {
		return Math.hypot(p.x - a.x, p.y - a.y);
	}
	const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lengthSq));
	return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

function distanceToRect(
	p: TikzCoordinate,
	a: TikzCoordinate,
	b: TikzCoordinate,
	filled: boolean,
): number {
	const minX = Math.min(a.x, b.x);
	const maxX = Math.max(a.x, b.x);
	const minY = Math.min(a.y, b.y);
	const maxY = Math.max(a.y, b.y);

	const outside = Math.hypot(
		Math.max(minX - p.x, 0, p.x - maxX),
		Math.max(minY - p.y, 0, p.y - maxY),
	);
	if (filled || outside > 0) {
		return outside;
	}

	return Math.min(p.x - minX, maxX - p.x, p.y - minY, maxY - p.y);
}

function distanceToShape(shape: TikzShape, p: TikzCoordinate): number {
	switch (shape.kind) {
		case 'point':
			return Math.max(0, Math.hypot(p.x - shape.at.x, p.y - shape.at.y) - ANCHOR_RADIUS_CM);
		case 'segment':
			return distanceToSegment(p, shape.a, shape.b);
		case 'rect':
			return distanceToRect(p, shape.a, shape.b, shape.filled);
		case 'circle': {
			const distance = Math.hypot(p.x - shape.center.x, p.y - shape.center.y);
			return shape.filled
				? Math.max(0, distance - shape.radius)
				: Math.abs(distance - shape.radius);
		}
	}
}

export function distanceToStatement(statement: TikzStatement, p: TikzCoordinate): number {
	let best = Number.POSITIVE_INFINITY;
	for (const shape of statement.shapes) {
		best = Math.min(best, distanceToShape(shape, p));
		if (best === 0) {
			return 0;
		}
	}
	return best;
}

/* -------------------------------------------------------------------------- */
/* public API                                                                  */
/* -------------------------------------------------------------------------- */

function lineIndexAt(lineStarts: number[], offset: number): number {
	let low = 0;
	let high = lineStarts.length - 1;
	while (low < high) {
		const mid = Math.ceil((low + high) / 2);
		if (lineStarts[mid] <= offset) {
			low = mid;
		} else {
			high = mid - 1;
		}
	}
	return low;
}

function shapeBounds(statements: TikzStatement[]): TikzGeometryMap['bounds'] {
	let minX = Number.POSITIVE_INFINITY;
	let minY = Number.POSITIVE_INFINITY;
	let maxX = Number.NEGATIVE_INFINITY;
	let maxY = Number.NEGATIVE_INFINITY;

	const include = (point: TikzCoordinate, pad = 0) => {
		minX = Math.min(minX, point.x - pad);
		minY = Math.min(minY, point.y - pad);
		maxX = Math.max(maxX, point.x + pad);
		maxY = Math.max(maxY, point.y + pad);
	};

	for (const statement of statements) {
		for (const shape of statement.shapes) {
			switch (shape.kind) {
				case 'point':
					include(shape.at);
					break;
				case 'segment':
				case 'rect':
					include(shape.a);
					include(shape.b);
					break;
				case 'circle':
					include(shape.center, shape.radius);
					break;
			}
		}
	}

	if (!Number.isFinite(minX)) {
		return null;
	}
	return { minX, minY, maxX, maxY };
}

/** Parse the drawing statements of a TikZ block body into hoverable geometry. */
export function buildTikzGeometryMap(blockSource: string): TikzGeometryMap {
	const scale = parsePictureScale(blockSource);

	const lineStarts = [0];
	for (let index = 0; index < blockSource.length; index++) {
		if (blockSource[index] === '\n') {
			lineStarts.push(index + 1);
		}
	}

	const names = collectNames(blockSource, scale);
	const statements: TikzStatement[] = [];
	for (const raw of scanStatements(blockSource)) {
		const body = blockSource.slice(raw.from, raw.to);
		const shapes = parseShapes(raw.command, body, scale, names);
		if (!shapes.length) {
			continue;
		}
		statements.push({
			startLine: lineIndexAt(lineStarts, raw.from),
			endLine: lineIndexAt(lineStarts, Math.max(raw.from, raw.to - 1)),
			shapes,
		});
	}

	return { statements, bounds: shapeBounds(statements) };
}

/**
 * Sanity check that the parsed geometry lands where the compiled picture did.
 * Guards against transforms this parser does not model (scoped `scale`, shifts,
 * changed `x`/`y` unit vectors) silently highlighting the wrong statement.
 */
export function geometryFitsPicture(
	map: TikzGeometryMap,
	picture: { minX: number; minY: number; maxX: number; maxY: number },
): boolean {
	if (!map.bounds) {
		return false;
	}
	const tolerance = Math.max(picture.maxX - picture.minX, picture.maxY - picture.minY) * 0.6 + 0.5;
	const dx = (map.bounds.minX + map.bounds.maxX) / 2 - (picture.minX + picture.maxX) / 2;
	const dy = (map.bounds.minY + map.bounds.maxY) / 2 - (picture.minY + picture.maxY) / 2;
	return Math.hypot(dx, dy) <= tolerance;
}

/** Closest statement to `point`, or null when nothing is within `toleranceCm`. */
export function findStatementAt(
	map: TikzGeometryMap,
	point: TikzCoordinate,
	toleranceCm: number,
): TikzStatement | null {
	let best: TikzStatement | null = null;
	let bestDistance = Number.POSITIVE_INFINITY;

	for (const statement of map.statements) {
		const distance = distanceToStatement(statement, point);
		if (distance < bestDistance) {
			bestDistance = distance;
			best = statement;
		}
	}

	return bestDistance <= toleranceCm ? best : null;
}
