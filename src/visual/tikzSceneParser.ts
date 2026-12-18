import { parsePictureScale, parseLengthCm } from '../latex/tikzStatementGeometry';
import {
	IDENTITY_TRANSFORM,
	composeTransforms,
	isIdentityTransform,
	parsePictureTransform,
} from './pictureTransform';
import { compileFunction } from './functionPlot';
import { NODE_GLYPHS, NODE_PINS } from './circuitSymbolAtlas.generated';
import { circuitNodeShape } from './sceneGeometry';
import type {
	CoordinatePrefix,
	CoordinateRef,
	CoordinateToken,
	LengthToken,
	NumberToken,
	PathElement,
	PictureTransform,
	SceneDiagnostic,
	SceneLockedObject,
	SceneNodeObject,
	SceneObject,
	ScenePathObject,
	ScenePicture,
	SourceSpan,
	TikzScene,
} from './sceneTypes';
import type { TikzCoordinate } from '../utils/coordinatePick';

/**
 * Structural parser for the visual editor.
 *
 * Turns a fence body into a {@link TikzScene}: pictures, statements, and —
 * for the subset of TikZ this editor can safely round-trip — full token spans
 * for every coordinate, radius, and angle so edits patch only those characters
 * and never reformat surrounding source.
 *
 * The guiding rule is "lock, don't guess": any statement containing syntax
 * outside the supported subset is preserved verbatim as a locked object. The
 * scanner follows the focused statement-level style of
 * tikzStatementGeometry.ts rather than a full grammar-based parse.
 */

/**
 * Path-producing commands whose statements this editor may edit.
 *
 * `\shade`, `\shadedraw` and `\pattern` are here because they are `\path`
 * with one option implied by the command name — the geometry parser needs no
 * extra cases, and the implied fill action is modelled in `tikzOptions` so
 * the canvas and the Style panel agree with what circuitikz will compile.
 */
const EDITABLE_PATH_COMMANDS = new Set([
	'draw', 'fill', 'filldraw', 'path', 'shade', 'shadedraw', 'pattern',
]);

/** Statement commands recognized by the scanner (superset of editable). */
const STATEMENT_COMMANDS = new Set([
	'draw', 'path', 'fill', 'filldraw', 'shade', 'shadedraw', 'pattern',
	'node', 'coordinate', 'pic', 'clip', 'graph', 'datavisualization',
	'useasboundingbox',
	// Not editable, but it has to be *seen*. Left out, `\matrix` produced no
	// object at all: nothing in the Objects panel, no ghost, no diagnostic —
	// the user's statement simply was not there as far as the editor was
	// concerned. The other commands that produce no object (\tikzset, \def,
	// \newcommand, \tikzstyle) are right to: they declare, they do not draw.
	'matrix',
]);

const BEGIN_PICTURE_RE = /\\begin\s*\{tikzpicture\}/g;

/**
 * The `scope` environments a statement is nested in, flattened.
 *
 * A scope is a transform frame, and the machinery for one already exists —
 * it is what a picture's own options build. So a scope contributes the same
 * kind of matrix, composed outwards, and its contents stay editable: the
 * numbers in the source are in the scope's frame, and that is the frame an
 * edit patches.
 */
interface ScopeFrame {
	transform: PictureTransform;
	/** The option that could not be mirrored, when one locks the contents. */
	locked: string | null;
}

interface RawStatement {
	command: string | null;
	from: number;
	to: number;
	/** The enclosing scopes, or null at picture level. */
	scope: ScopeFrame | null;
}

function isCommentStart(source: string, index: number): boolean {
	return source[index] === '%' && (index === 0 || source[index - 1] !== '\\');
}

function skipComment(source: string, index: number): number {
	let cursor = index;
	while (cursor < source.length && source[cursor] !== '\n') {
		cursor++;
	}
	return cursor;
}

function skipWhitespaceAndComments(source: string, index: number, end: number): number {
	let cursor = index;
	while (cursor < end) {
		const char = source[cursor];
		if (char === ' ' || char === '\t' || char === '\n' || char === '\r') {
			cursor++;
			continue;
		}
		if (isCommentStart(source, cursor)) {
			cursor = skipComment(source, cursor);
			continue;
		}
		break;
	}
	return cursor;
}

/** Index just past the `;` ending the statement, brace/bracket aware. */
function scanToSemicolon(source: string, index: number, end: number): number {
	let depth = 0;
	let cursor = index;
	while (cursor < end) {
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
	return end;
}

/** Index just past a balanced group opened by the bracket at `index`. */
function scanBalancedGroup(source: string, index: number, end: number): number {
	const open = source[index];
	const close = open === '{' ? '}' : open === '[' ? ']' : open === '(' ? ')' : null;
	if (!close) {
		return index;
	}
	let depth = 0;
	let cursor = index;
	while (cursor < end) {
		if (isCommentStart(source, cursor)) {
			cursor = skipComment(source, cursor);
			continue;
		}
		const char = source[cursor];
		if (char === '\\') {
			cursor += 2;
			continue;
		}
		if (char === open) {
			depth++;
		} else if (char === close) {
			depth--;
			if (depth === 0) {
				return cursor + 1;
			}
		}
		cursor++;
	}
	return end;
}

/**
 * End of a `\foreach` statement. Handles both the `\foreach … \draw …;` form
 * (ends at the depth-0 semicolon) and the braced-body form
 * `\foreach … { …; …; }` where no trailing semicolon exists.
 */
function scanForeach(source: string, index: number, end: number): number {
	let cursor = index;
	let lastGroupEnd = -1;
	while (cursor < end) {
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
			cursor = scanBalancedGroup(source, cursor, end);
			lastGroupEnd = cursor;
			continue;
		}
		if (char === ';') {
			return cursor + 1;
		}
		if (char === '\n' && lastGroupEnd > 0) {
			// A braced body already closed and the line ended without `;`.
			const rest = source.slice(lastGroupEnd, cursor).trim();
			if (!rest) {
				return lastGroupEnd;
			}
		}
		cursor++;
	}
	return lastGroupEnd > 0 ? lastGroupEnd : end;
}

/**
 * Scan the statements between `from` and `to`, carrying the transform frame
 * of any enclosing `scope` environments down to each statement.
 */
function scanStatements(source: string, from: number, to: number): RawStatement[] {
	const statements: RawStatement[] = [];
	const scopes: ScopeFrame[] = [];
	let cursor = from;
	const frame = (): ScopeFrame | null => scopes[scopes.length - 1] ?? null;

	while (cursor < to) {
		if (isCommentStart(source, cursor)) {
			cursor = skipComment(source, cursor);
			continue;
		}
		if (source[cursor] !== '\\') {
			cursor++;
			continue;
		}

		const rest = source.slice(cursor, Math.min(cursor + 64, to));
		const beginScope = /^\\begin\s*\{scope\}/.exec(rest);
		if (beginScope) {
			let after = cursor + beginScope[0].length;
			const afterBegin = skipWhitespaceAndComments(source, after, to);
			let optionsText = '';
			if (source[afterBegin] === '[') {
				const groupEnd = scanBalancedGroup(source, afterBegin, to);
				optionsText = source.slice(afterBegin + 1, groupEnd - 1);
				after = groupEnd;
			}
			// Style-only options (`thick`, `blue`, `on background layer`) are
			// not transform keys, so this comes back as the identity and the
			// contents are editable with no frame at all — the cheaper and
			// far more common half of scope support.
			const parsed = parsePictureTransform(optionsText.replace(/\n/g, ' '));
			const parent = frame();
			scopes.push({
				transform: parsed.transform
					? composeTransforms(parent?.transform ?? IDENTITY_TRANSFORM, parsed.transform)
					: parent?.transform ?? IDENTITY_TRANSFORM,
				// A scope this editor cannot mirror locks its contents, the
				// same refusal a picture option gets — and the lock is
				// inherited, since an inner scope sits in the outer frame.
				locked: parent?.locked ?? (parsed.transform ? null : parsed.offending),
			});
			cursor = after;
			continue;
		}
		const endScope = /^\\end\s*\{scope\}/.exec(rest);
		if (endScope) {
			scopes.pop();
			cursor += endScope[0].length;
			continue;
		}
		const beginOther = /^\\begin\s*\{([a-zA-Z*]+)\}/.exec(rest);
		if (beginOther) {
			// A nested non-scope environment (axis, …) is one locked statement.
			const envName = beginOther[1].replace(/\*/g, '\\*');
			const endRe = new RegExp(`\\\\end\\s*\\{${envName}\\}`);
			const endMatch = endRe.exec(source.slice(cursor, to));
			const stmtEnd = endMatch ? cursor + endMatch.index + endMatch[0].length : to;
			statements.push({ command: `env:${beginOther[1]}`, from: cursor, to: stmtEnd, scope: frame() });
			cursor = stmtEnd;
			continue;
		}

		const match = /^\\([a-zA-Z@]+)/.exec(rest);
		if (!match) {
			cursor += 2;
			continue;
		}
		const command = match[1];

		if (command === 'foreach') {
			const stmtEnd = scanForeach(source, cursor + match[0].length, to);
			statements.push({ command, from: cursor, to: stmtEnd, scope: frame() });
			cursor = stmtEnd;
			continue;
		}

		if (STATEMENT_COMMANDS.has(command)) {
			const stmtEnd = scanToSemicolon(source, cursor + match[0].length, to);
			statements.push({ command, from: cursor, to: stmtEnd, scope: frame() });
			cursor = stmtEnd;
			continue;
		}

		// Unknown command (\tikzset, \def, …): consume its balanced argument
		// groups so a `;` inside them never starts a bogus statement, but do
		// not model it — untouched source is preserved implicitly.
		cursor += match[0].length;
		let guard = 0;
		while (cursor < to && guard++ < 64) {
			const next = skipWhitespaceAndComments(source, cursor, to);
			const char = source[next];
			if (char === '{' || char === '[') {
				cursor = scanBalancedGroup(source, next, to);
				continue;
			}
			if (char === '=') {
				cursor = next + 1;
				continue;
			}
			if (char === ';') {
				cursor = next + 1;
			}
			break;
		}
	}

	return statements;
}

/* -------------------------------------------------------------------------- */
/* token parsing                                                               */
/* -------------------------------------------------------------------------- */

const NUMBER_RE = /^-?\d*\.?\d+/;

class TokenReader {
	cursor: number;

	constructor(
		readonly source: string,
		from: number,
		readonly end: number,
	) {
		this.cursor = from;
	}

	skipTrivia(): void {
		this.cursor = skipWhitespaceAndComments(this.source, this.cursor, this.end);
	}

	peek(): string {
		return this.source[this.cursor] ?? '';
	}

	/** Try to consume a literal string at the cursor. */
	eat(literal: string): boolean {
		if (this.source.startsWith(literal, this.cursor)) {
			this.cursor += literal.length;
			return true;
		}
		return false;
	}

	/** Try to consume a whole word (keyword followed by a non-letter). */
	eatWord(word: string): boolean {
		if (!this.source.startsWith(word, this.cursor)) {
			return false;
		}
		const after = this.source[this.cursor + word.length] ?? '';
		if (/[a-zA-Z]/.test(after)) {
			return false;
		}
		this.cursor += word.length;
		return true;
	}
}

/** Parse `(x, y)` with optional `+`/`++` prefix at the reader cursor. */
/**
 * `(name)` or `(name.anchor)`. Node names allow the characters TikZ allows in
 * one; an anchor is a lowercase word, possibly spaced (`in up`, `in 1`).
 */
const REF_RE = /^\s*([A-Za-z][A-Za-z0-9 _:-]*?)\s*(?:\.\s*([a-z][a-z0-9 ]*?))?\s*$/;

function readCoordinate(reader: TokenReader): Omit<CoordinateToken, 'resolved'> | null {
	reader.skipTrivia();
	const prefixFrom = reader.cursor;
	let prefix: CoordinatePrefix = '';
	if (reader.eat('++')) {
		prefix = '++';
	} else if (reader.eat('+')) {
		prefix = '+';
	}
	reader.skipTrivia();
	const parenFrom = reader.cursor;
	if (!reader.eat('(')) {
		return null;
	}
	const closeIndex = reader.source.indexOf(')', reader.cursor);
	if (closeIndex < 0 || closeIndex >= reader.end) {
		return null;
	}
	const inner = reader.source.slice(reader.cursor, closeIndex);
	// `(30:2)`, `(90:1.5cm)`: an angle in degrees and a radius. Stored as the
	// cartesian equivalent so nothing downstream has to know, with the form
	// remembered so the writer can put it back the way it was found.
	const polar = /^\s*(-?\d*\.?\d+)\s*:\s*(-?\d*\.?\d+)\s*([a-z]{0,2})\s*$/.exec(inner);
	if (polar) {
		const angle = Number.parseFloat(polar[1]);
		const radiusCm = parseLengthCm(`${polar[2]}${polar[3]}`);
		if (!Number.isFinite(angle) || radiusCm === null) {
			return null;
		}
		reader.cursor = closeIndex + 1;
		const radians = (angle * Math.PI) / 180;
		return {
			span: { from: parenFrom, to: reader.cursor },
			prefixSpan: { from: prefixFrom, to: prefixFrom + prefix.length },
			prefix,
			x: radiusCm * Math.cos(radians),
			y: radiusCm * Math.sin(radians),
			polar: { unit: polar[3] },
		};
	}
	const match = /^\s*(-?\d*\.?\d+)\s*,\s*(-?\d*\.?\d+)\s*$/.exec(inner);
	if (match) {
		const x = Number.parseFloat(match[1]);
		const y = Number.parseFloat(match[2]);
		if (!Number.isFinite(x) || !Number.isFinite(y)) {
			return null;
		}
		reader.cursor = closeIndex + 1;
		return {
			span: { from: parenFrom, to: reader.cursor },
			prefixSpan: { from: prefixFrom, to: prefixFrom + prefix.length },
			prefix,
			x,
			y,
		};
	}
	// `(Q1)` or `(Q1.gate)`: a position borrowed from another object. The
	// numbers are filled in by resolveCoordinateRefs once every node in the
	// picture has been read, since a reference may point at one declared
	// further down.
	const reference = REF_RE.exec(inner);
	if (!reference) {
		return null;
	}
	reader.cursor = closeIndex + 1;
	return {
		span: { from: parenFrom, to: reader.cursor },
		prefixSpan: { from: prefixFrom, to: prefixFrom + prefix.length },
		prefix,
		x: 0,
		y: 0,
		ref: { node: reference[1], anchor: reference[2]?.trim() ?? null },
	};
}

/** Parse a number literal, returning its span. */
function readNumber(reader: TokenReader): NumberToken | null {
	reader.skipTrivia();
	const match = NUMBER_RE.exec(reader.source.slice(reader.cursor, reader.end));
	if (!match) {
		return null;
	}
	const value = Number.parseFloat(match[0]);
	if (!Number.isFinite(value)) {
		return null;
	}
	const token: NumberToken = {
		valueSpan: { from: reader.cursor, to: reader.cursor + match[0].length },
		value,
	};
	reader.cursor += match[0].length;
	return token;
}

/** Parse a length literal (`1`, `2.5cm`, `4pt`), keeping the unit out of the span. */
function readLength(reader: TokenReader): LengthToken | null {
	const num = readNumber(reader);
	if (!num) {
		return null;
	}
	const unitMatch = /^[a-z]{0,2}/.exec(reader.source.slice(reader.cursor, reader.end));
	const unit = unitMatch ? unitMatch[0] : '';
	const cm = parseLengthCm(`${num.value}${unit}`);
	if (cm === null) {
		return null;
	}
	reader.cursor += unit.length;
	return { valueSpan: num.valueSpan, value: num.value, unit, cm };
}

interface KeyedLength {
	key: string;
	token: LengthToken;
}

/**
 * Parse the bracket arguments of `circle[...]` / `ellipse[...]` / `arc[...]`.
 * Only `radius`, `x radius`, `y radius`, `start angle`, `end angle` with plain
 * numeric values are supported; anything else fails the parse (→ locked).
 */
function readBracketArgs(
	reader: TokenReader,
): { lengths: KeyedLength[]; numbers: Array<{ key: string; token: NumberToken }>; to: number } | null {
	reader.skipTrivia();
	if (!reader.eat('[')) {
		return null;
	}
	const lengths: KeyedLength[] = [];
	const numbers: Array<{ key: string; token: NumberToken }> = [];
	for (; ;) {
		reader.skipTrivia();
		const keyMatch = /^([a-z ]+?)\s*=\s*/.exec(reader.source.slice(reader.cursor, reader.end));
		if (!keyMatch) {
			return null;
		}
		const key = keyMatch[1].trim();
		reader.cursor += keyMatch[0].length;
		if (key === 'radius' || key === 'x radius' || key === 'y radius') {
			const token = readLength(reader);
			if (!token) {
				return null;
			}
			lengths.push({ key, token });
		} else if (key === 'start angle' || key === 'end angle' || key === 'delta angle') {
			const token = readNumber(reader);
			if (!token) {
				return null;
			}
			numbers.push({ key, token });
		} else {
			return null;
		}
		reader.skipTrivia();
		if (reader.eat(',')) {
			continue;
		}
		if (reader.eat(']')) {
			return { lengths, numbers, to: reader.cursor };
		}
		return null;
	}
}

interface ParsedPath {
	elements: PathElement[];
}

/**
 * Resolve `+`/`++` chains into absolute positions, in place.
 *
 * Run twice: once while parsing, when a `(Q1.gate)` reference has no numbers
 * yet and contributes (0,0), and once more per picture after every node is
 * known. The second run is what makes a chain *after* a reference land in the
 * right place — `\draw (Q1.gate) -- ++(0,1);` cannot be resolved until the
 * pen position at the reference is.
 *
 * Returns whether the path had any coordinate at all.
 */
export function resolveCoordinateChain(elements: PathElement[]): boolean {
	let pen = { x: 0, y: 0 };
	let sawCoord = false;
	for (const element of elements) {
		if (element.kind === 'coord') {
			const token = element.coord;
			if (token.prefix === '++') {
				token.resolved = { x: pen.x + token.x, y: pen.y + token.y };
				pen = token.resolved;
			} else if (token.prefix === '+') {
				token.resolved = { x: pen.x + token.x, y: pen.y + token.y };
			} else {
				token.resolved = { x: token.x, y: token.y };
				pen = token.resolved;
			}
			sawCoord = true;
		} else if (element.kind === 'curveTo') {
			// Control points are absolute or relative to the pen position
			// before the curve target.
			for (const control of [element.c1, element.c2]) {
				if (!control) {
					continue;
				}
				if (control.prefix === '+' || control.prefix === '++') {
					control.resolved = { x: pen.x + control.x, y: pen.y + control.y };
				} else {
					control.resolved = { x: control.x, y: control.y };
				}
			}
		}
	}
	return sawCoord;
}

/**
 * Parse the path expression of a statement body (after command + options).
 * Returns null when any token falls outside the supported subset.
 */
function parsePathExpression(
	source: string,
	from: number,
	end: number,
): ParsedPath | null {
	const reader = new TokenReader(source, from, end);
	const elements: PathElement[] = [];

	for (; ;) {
		reader.skipTrivia();
		if (reader.cursor >= end) {
			break;
		}
		const char = reader.peek();

		if (char === ';') {
			reader.cursor++;
			break;
		}

		if (char === '(' || char === '+') {
			const coord = readCoordinate(reader);
			if (!coord) {
				return null;
			}
			elements.push({ kind: 'coord', coord: { ...coord, resolved: { x: 0, y: 0 } } });
			continue;
		}

		if (reader.eat('--')) {
			reader.skipTrivia();
			// `-|` / `|-` style corners spelled as `--` never occur; but the
			// plain `--` may be followed by `cycle`, handled in the next loop turn.
			elements.push({ kind: 'lineTo' });
			continue;
		}
		if (reader.eat('-|')) {
			elements.push({ kind: 'hvTo' });
			continue;
		}
		if (reader.eat('|-')) {
			elements.push({ kind: 'vhTo' });
			continue;
		}

		if (reader.eat('..')) {
			reader.skipTrivia();
			if (!reader.eatWord('controls')) {
				return null;
			}
			const c1 = readCoordinate(reader);
			if (!c1) {
				return null;
			}
			reader.skipTrivia();
			let c2: Omit<CoordinateToken, 'resolved'> | null = null;
			if (reader.eatWord('and')) {
				c2 = readCoordinate(reader);
				if (!c2) {
					return null;
				}
			}
			reader.skipTrivia();
			if (!reader.eat('..')) {
				return null;
			}
			elements.push({
				kind: 'curveTo',
				c1: { ...c1, resolved: { x: 0, y: 0 } },
				c2: c2 ? { ...c2, resolved: { x: 0, y: 0 } } : null,
			});
			continue;
		}

		if (reader.eatWord('rectangle')) {
			elements.push({ kind: 'rectangleTo' });
			continue;
		}

		if (reader.eatWord('grid')) {
			reader.skipTrivia();
			let optionsSpan: SourceSpan | null = null;
			if (reader.peek() === '[') {
				const optFrom = reader.cursor;
				const optTo = scanBalancedGroup(source, reader.cursor, end);
				optionsSpan = { from: optFrom, to: optTo };
				reader.cursor = optTo;
			}
			elements.push({ kind: 'gridTo', optionsSpan });
			continue;
		}

		const circleOpFrom = reader.cursor;
		if (reader.eatWord('circle') || reader.eatWord('ellipse')) {
			const opFrom = circleOpFrom;
			reader.skipTrivia();
			if (reader.peek() === '[') {
				const args = readBracketArgs(reader);
				if (!args || args.numbers.length) {
					return null;
				}
				const radius = args.lengths.find(entry => entry.key === 'radius' || entry.key === 'x radius');
				const yRadius = args.lengths.find(entry => entry.key === 'y radius');
				if (!radius) {
					return null;
				}
				elements.push({
					kind: 'circle',
					radius: radius.token,
					yRadius: yRadius ? yRadius.token : null,
					span: { from: opFrom, to: reader.cursor },
				});
				continue;
			}
			if (reader.eat('(')) {
				// Legacy `circle (1cm)` / `ellipse (1 and 0.5)`.
				const r1 = readLength(reader);
				if (!r1) {
					return null;
				}
				reader.skipTrivia();
				let r2: LengthToken | null = null;
				if (reader.eatWord('and')) {
					r2 = readLength(reader);
					if (!r2) {
						return null;
					}
					reader.skipTrivia();
				}
				if (!reader.eat(')')) {
					return null;
				}
				elements.push({
					kind: 'circle',
					radius: r1,
					yRadius: r2,
					span: { from: opFrom, to: reader.cursor },
				});
				continue;
			}
			return null;
		}

		const arcOpFrom = reader.cursor;
		if (reader.eatWord('arc')) {
			const opFrom = arcOpFrom;
			reader.skipTrivia();
			if (reader.peek() === '[') {
				const args = readBracketArgs(reader);
				if (!args) {
					return null;
				}
				const radius = args.lengths.find(entry => entry.key === 'radius' || entry.key === 'x radius');
				const start = args.numbers.find(entry => entry.key === 'start angle');
				const endAngle = args.numbers.find(entry => entry.key === 'end angle');
				if (!radius || !start || !endAngle || args.numbers.some(entry => entry.key === 'delta angle')) {
					return null;
				}
				elements.push({
					kind: 'arc',
					startAngle: start.token,
					endAngle: endAngle.token,
					radius: radius.token,
					span: { from: opFrom, to: reader.cursor },
				});
				continue;
			}
			if (reader.eat('(')) {
				// Legacy `arc (start:end:radius)`.
				const start = readNumber(reader);
				if (!start) {
					return null;
				}
				reader.skipTrivia();
				if (!reader.eat(':')) {
					return null;
				}
				const endAngle = readNumber(reader);
				if (!endAngle) {
					return null;
				}
				reader.skipTrivia();
				if (!reader.eat(':')) {
					return null;
				}
				const radius = readLength(reader);
				if (!radius) {
					return null;
				}
				reader.skipTrivia();
				if (!reader.eat(')')) {
					return null;
				}
				elements.push({
					kind: 'arc',
					startAngle: start,
					endAngle,
					radius,
					span: { from: opFrom, to: reader.cursor },
				});
				continue;
			}
			return null;
		}

		if (reader.eatWord('cycle')) {
			elements.push({ kind: 'cycle' });
			continue;
		}

		if (reader.eatWord('node')) {
			// Inline node: preserved verbatim. Consume [opts], (name), {text}.
			const rawFrom = reader.cursor - 4;
			let guard = 0;
			let sawBody = false;
			while (guard++ < 8) {
				reader.skipTrivia();
				const next = reader.peek();
				if (next === '[' || next === '(') {
					reader.cursor = scanBalancedGroup(source, reader.cursor, end);
					continue;
				}
				if (next === '{') {
					reader.cursor = scanBalancedGroup(source, reader.cursor, end);
					sawBody = true;
					break;
				}
				const word = /^(?:at|midway|pos\s*=\s*[\d.]+|above|below|left|right)/.exec(
					source.slice(reader.cursor, end),
				);
				if (word) {
					reader.cursor += word[0].length;
					continue;
				}
				break;
			}
			if (!sawBody) {
				return null;
			}
			elements.push({ kind: 'raw', span: { from: rawFrom, to: reader.cursor } });
			continue;
		}

		const plotOpFrom = reader.cursor;
		if (reader.eatWord('plot')) {
			// Native function plot: exactly `plot (\x, {expr})`. Other plot
			// forms (coordinates lists, files, [options]) stay source-only.
			reader.skipTrivia();
			if (!reader.eat('(')) {
				return null;
			}
			reader.skipTrivia();
			if (!(source[reader.cursor] === '\\' && source[reader.cursor + 1] === 'x')) {
				return null;
			}
			reader.cursor += 2;
			reader.skipTrivia();
			if (!reader.eat(',')) {
				return null;
			}
			reader.skipTrivia();
			if (reader.peek() !== '{') {
				return null;
			}
			const exprEnd = scanBalancedGroup(source, reader.cursor, end);
			const exprSpan = { from: reader.cursor + 1, to: exprEnd - 1 };
			reader.cursor = exprEnd;
			reader.skipTrivia();
			if (!reader.eat(')')) {
				return null;
			}
			elements.push({
				kind: 'plot',
				expr: source.slice(exprSpan.from, exprSpan.to),
				exprSpan,
				span: { from: plotOpFrom, to: reader.cursor },
			});
			continue;
		}

		const toFrom = reader.cursor;
		if (reader.eatWord('to')) {
			// `to` segments, including circuitikz bipoles (`to[R]`) and bends:
			// the option group is preserved verbatim (inner span). A bend is
			// drawn as the curve it is; anything else is approximated as a
			// straight segment between the coordinates.
			const wordTo = reader.cursor;
			reader.skipTrivia();
			let optionsSpan: SourceSpan | null = null;
			if (reader.peek() === '[') {
				const optFrom = reader.cursor;
				const optTo = scanBalancedGroup(source, reader.cursor, end);
				optionsSpan = { from: optFrom + 1, to: optTo - 1 };
				reader.cursor = optTo;
			} else {
				// No group: rewind the trivia so an inserted `[...]` lands
				// right after the keyword rather than after the spaces.
				reader.cursor = wordTo;
			}
			elements.push({
				kind: 'toOp',
				span: { from: toFrom, to: reader.cursor },
				optionsSpan,
				options: optionsSpan ? source.slice(optionsSpan.from, optionsSpan.to) : '',
			});
			continue;
		}

		// `edge`, polar coordinates, named coordinates, calc, …
		return null;
	}

	const sawCoord = resolveCoordinateChain(elements);
	const hasPlot = elements.some(element => element.kind === 'plot');
	if (!sawCoord && !hasPlot) {
		return null;
	}

	const first = elements[0];
	if (first.kind === 'coord') {
		if (first.coord.prefix !== '') {
			// A path must start at an absolute point for edits to be predictable.
			return null;
		}
	} else if (first.kind !== 'plot') {
		return null;
	}

	return { elements };
}

/* -------------------------------------------------------------------------- */
/* statement parsers                                                           */
/* -------------------------------------------------------------------------- */

/** Read the options `[...]` right after the statement command, if present. */
function readStatementOptions(
	source: string,
	from: number,
	end: number,
): { optionsSpan: SourceSpan | null; options: string; after: number } {
	const cursor = skipWhitespaceAndComments(source, from, end);
	if (source[cursor] !== '[') {
		return { optionsSpan: null, options: '', after: from };
	}
	const groupEnd = scanBalancedGroup(source, cursor, end);
	const optionsSpan = { from: cursor + 1, to: groupEnd - 1 };
	return {
		optionsSpan,
		options: source.slice(optionsSpan.from, optionsSpan.to),
		after: groupEnd,
	};
}

const DOMAIN_OPTION_RE = /(?:^|[,\s])domain\s*=\s*(-?\d*\.?\d+)\s*:\s*(-?\d*\.?\d+)/;
const SAMPLES_OPTION_RE = /(?:^|[,\s])samples\s*=\s*(\d+)/;
const SHIFT_OPTION_RE = /(?:^|[,\s])shift\s*=\s*\{\(\s*(-?\d*\.?\d+)\s*,\s*(-?\d*\.?\d+)\s*\)\}/;

function parsePathStatement(
	source: string,
	raw: RawStatement,
	commandLength: number,
): ScenePathObject | null {
	const bodyFrom = raw.from + 1 + commandLength;
	const { optionsSpan, options, after } = readStatementOptions(source, bodyFrom, raw.to);
	const parsed = parsePathExpression(source, after === bodyFrom ? bodyFrom : after, raw.to);
	if (!parsed) {
		return null;
	}
	// A plot is editable only when its expression is one this editor can
	// evaluate for the canvas — otherwise the statement locks like any other
	// unsupported syntax.
	for (const element of parsed.elements) {
		if (element.kind === 'plot' && !compileFunction(element.expr, { tikz: true })) {
			return null;
		}
	}
	const domainMatch = DOMAIN_OPTION_RE.exec(options);
	const samplesMatch = SAMPLES_OPTION_RE.exec(options);
	const shiftMatch = SHIFT_OPTION_RE.exec(options);
	return {
		id: '',
		pictureIndex: 0,
		span: { from: raw.from, to: raw.to },
		type: 'path',
		command: raw.command ?? 'draw',
		optionsSpan,
		options,
		plotDomain: domainMatch
			? { from: Number.parseFloat(domainMatch[1]), to: Number.parseFloat(domainMatch[2]) }
			: null,
		plotSamples: samplesMatch ? Number.parseInt(samplesMatch[1], 10) : null,
		optionShift: shiftMatch
			? { x: Number.parseFloat(shiftMatch[1]), y: Number.parseFloat(shiftMatch[2]) }
			: null,
		elements: parsed.elements,
	};
}

function parseNodeStatement(
	source: string,
	raw: RawStatement,
	commandLength: number,
): SceneNodeObject | null {
	const command = raw.command as 'node' | 'coordinate';
	const reader = new TokenReader(source, raw.from + 1 + commandLength, raw.to);

	let optionsSpan: SourceSpan | null = null;
	let options = '';
	let name: string | null = null;
	let at: Omit<CoordinateToken, 'resolved'> | null = null;

	let guard = 0;
	while (guard++ < 8) {
		reader.skipTrivia();
		const char = reader.peek();
		if (char === '[' && !optionsSpan) {
			const groupEnd = scanBalancedGroup(source, reader.cursor, raw.to);
			optionsSpan = { from: reader.cursor + 1, to: groupEnd - 1 };
			options = source.slice(optionsSpan.from, optionsSpan.to);
			reader.cursor = groupEnd;
			continue;
		}
		if (char === '(' && name === null && at === null) {
			const groupEnd = scanBalancedGroup(source, reader.cursor, raw.to);
			const inner = source.slice(reader.cursor + 1, groupEnd - 1);
			if (/^[a-zA-Z0-9 _:-]*$/.test(inner)) {
				name = inner;
				reader.cursor = groupEnd;
				continue;
			}
			return null;
		}
		if (reader.eatWord('at')) {
			at = readCoordinate(reader);
			if (!at || at.prefix !== '') {
				return null;
			}
			continue;
		}
		break;
	}

	if (!at) {
		return null;
	}

	reader.skipTrivia();
	let textSpan: SourceSpan | null = null;
	let text = '';
	if (command === 'node') {
		if (reader.peek() !== '{') {
			return null;
		}
		const groupEnd = scanBalancedGroup(source, reader.cursor, raw.to);
		textSpan = { from: reader.cursor + 1, to: groupEnd - 1 };
		text = source.slice(textSpan.from, textSpan.to);
		reader.cursor = groupEnd;
	}

	reader.skipTrivia();
	if (reader.peek() !== ';') {
		return null;
	}

	return {
		id: '',
		pictureIndex: 0,
		span: { from: raw.from, to: raw.to },
		type: 'node',
		command,
		optionsSpan,
		options,
		name,
		at: { ...at, resolved: { x: at.x, y: at.y } },
		textSpan,
		text,
	};
}

/* -------------------------------------------------------------------------- */
/* pictures                                                                    */
/* -------------------------------------------------------------------------- */

function scanPictures(source: string): ScenePicture[] {
	const pictures: ScenePicture[] = [];
	BEGIN_PICTURE_RE.lastIndex = 0;
	let match: RegExpExecArray | null;
	while ((match = BEGIN_PICTURE_RE.exec(source))) {
		const beginSpan = { from: match.index, to: match.index + match[0].length };
		let bodyFrom = beginSpan.to;
		const afterBegin = skipWhitespaceAndComments(source, bodyFrom, source.length);
		let optionsText = '';
		let optionsSpan: { from: number; to: number } | null = null;
		if (source[afterBegin] === '[') {
			const groupEnd = scanBalancedGroup(source, afterBegin, source.length);
			optionsText = source.slice(afterBegin + 1, groupEnd - 1);
			optionsSpan = { from: afterBegin, to: groupEnd };
			bodyFrom = groupEnd;
		}
		const endMatch = /\\end\s*\{tikzpicture\}/.exec(source.slice(bodyFrom));
		const bodyTo = endMatch ? bodyFrom + endMatch.index : source.length;

		// Rebuild a single-line begin so multi-line options still parse.
		const flatOptions = optionsText.replace(/\n/g, ' ');
		const scale = parsePictureScale(
			`\\begin{tikzpicture}[${flatOptions}]`,
		);
		const transformResult = parsePictureTransform(flatOptions);
		pictures.push({
			index: pictures.length,
			beginSpan,
			optionsSpan,
			bodyFrom,
			bodyTo,
			optionsText,
			scale,
			transform: transformResult.transform ?? IDENTITY_TRANSFORM,
			editable: transformResult.transform !== null,
			lockedOption: transformResult.offending,
			implicit: false,
		});
		BEGIN_PICTURE_RE.lastIndex = bodyTo;
	}

	if (!pictures.length) {
		pictures.push({
			index: 0,
			beginSpan: { from: 0, to: 0 },
			optionsSpan: null,
			bodyFrom: 0,
			bodyTo: source.length,
			optionsText: '',
			scale: { x: 1, y: 1 },
			transform: IDENTITY_TRANSFORM,
			editable: true,
			lockedOption: null,
			implicit: true,
		});
	}

	return pictures;
}

/* -------------------------------------------------------------------------- */
/* public API                                                                  */
/* -------------------------------------------------------------------------- */

const COMMAND_NAME_RE = /^\\([a-zA-Z@]+)/;

/** Every coordinate token a path object holds, in written order. */
function pathCoordinates(object: ScenePathObject): CoordinateToken[] {
	const tokens: CoordinateToken[] = [];
	for (const element of object.elements) {
		if (element.kind === 'coord') {
			tokens.push(element.coord);
		} else if (element.kind === 'curveTo') {
			for (const control of [element.c1, element.c2]) {
				if (control) {
					tokens.push(control);
				}
			}
		}
	}
	return tokens;
}

/**
 * Fill in the positions of `(Q1)` and `(Q1.gate)` references.
 *
 * A reference can only point at a node in the same picture, so each picture
 * resolves independently. Nodes come first and may themselves be placed at a
 * reference (`\node[ground] at (Q1.source) {};`), which is why this iterates:
 * each pass resolves the references whose targets became known in the last
 * one, and a chain deeper than the node count cannot exist without a cycle.
 *
 * An object whose reference never resolves is replaced by a locked one. That
 * is the honest outcome: the editor cannot say where the statement draws, and
 * moving its handles would be moving something it cannot see.
 */
function resolveCoordinateRefs(objects: SceneObject[]): SceneObject[] {
	const refObjects = objects.filter(object => object.type === 'node'
		? Boolean(object.at.ref)
		: object.type === 'path' && pathCoordinates(object).some(token => token.ref));
	if (!refObjects.length) {
		return objects;
	}

	const byPicture = new Map<number, Map<string, SceneNodeObject>>();
	for (const object of objects) {
		if (object.type !== 'node' || !object.name) {
			continue;
		}
		let names = byPicture.get(object.pictureIndex);
		if (!names) {
			names = new Map();
			byPicture.set(object.pictureIndex, names);
		}
		// First declaration wins, as it does in TikZ.
		if (!names.has(object.name)) {
			names.set(object.name, object);
		}
	}

	const settled = new Set<SceneNodeObject>();
	for (const object of objects) {
		if (object.type === 'node' && !object.at.ref) {
			settled.add(object);
		}
	}

	/** The absolute position a reference names, or null while unknown. */
	const locate = (pictureIndex: number, ref: CoordinateRef): TikzCoordinate | null => {
		const target = byPicture.get(pictureIndex)?.get(ref.node);
		if (!target || !settled.has(target)) {
			return null;
		}
		const at = target.at.resolved;
		if (!ref.anchor) {
			return at;
		}
		const pins = NODE_PINS[NODE_GLYPHS[circuitNodeShape(target.options) ?? ''] ?? ''];
		const pin = pins?.find(([name]) => name === ref.anchor);
		// An anchor the editor does not know about — every pgf shape has
		// `north`, `text`, dozens more, and circuitikz adds its own internals.
		// Those are real LaTeX and compile; they are just not something the
		// canvas can place, so the statement stays source-only.
		return pin ? { x: at.x + pin[1], y: at.y + pin[2] } : null;
	};

	// Nodes first: a path can only be drawn once the nodes it refers to are
	// placed, and a node may refer to another node.
	const nodeRefs = refObjects.filter(
		(object): object is SceneNodeObject => object.type === 'node',
	);
	for (let pass = 0; pass <= nodeRefs.length; pass++) {
		let progressed = false;
		for (const node of nodeRefs) {
			if (settled.has(node) || !node.at.ref) {
				continue;
			}
			const at = locate(node.pictureIndex, node.at.ref);
			if (at) {
				node.at.x = at.x;
				node.at.y = at.y;
				node.at.resolved = at;
				settled.add(node);
				progressed = true;
			}
		}
		if (!progressed) {
			break;
		}
	}

	const unresolved = new Set<SceneObject>();
	for (const node of nodeRefs) {
		if (!settled.has(node)) {
			unresolved.add(node);
		}
	}
	for (const object of refObjects) {
		if (object.type !== 'path') {
			continue;
		}
		let ok = true;
		for (const token of pathCoordinates(object)) {
			if (!token.ref) {
				continue;
			}
			const at = locate(object.pictureIndex, token.ref);
			if (!at) {
				ok = false;
				break;
			}
			// A reference is an absolute position, so it is what the `+`/`++`
			// chain downstream of it measures from.
			token.x = at.x;
			token.y = at.y;
		}
		if (ok) {
			resolveCoordinateChain(object.elements);
		} else {
			unresolved.add(object);
		}
	}

	if (!unresolved.size) {
		return objects;
	}
	return objects.map(object => unresolved.has(object)
		? {
			id: object.id,
			pictureIndex: object.pictureIndex,
			span: object.span,
			type: 'locked' as const,
			reason: 'refers to a coordinate the visual editor cannot resolve',
			command: object.type === 'locked' ? object.command : object.command,
		}
		: object);
}

export function parseTikzScene(source: string): TikzScene {
	const pictures = scanPictures(source);
	const objects: SceneObject[] = [];
	const diagnostics: SceneDiagnostic[] = [];
	/** Scope frame per statement id, applied once every object is built. */
	const scopeOf = new Map<string, PictureTransform>();

	for (const picture of pictures) {
		const raws = scanStatements(source, picture.bodyFrom, picture.bodyTo);
		let statementIndex = 0;
		for (const raw of raws) {
			const id = `p${picture.index}:s${statementIndex++}`;
			if (raw.scope) {
				scopeOf.set(id, raw.scope.transform);
			}
			const lock = (reason: string): SceneLockedObject => ({
				id,
				pictureIndex: picture.index,
				span: { from: raw.from, to: raw.to },
				type: 'locked',
				reason,
				command: raw.command,
			});

			if (!picture.editable) {
				const raw = picture.lockedOption ?? 'transform';
				const option = raw.length > 32 ? `${raw.slice(0, 32)}…` : raw;
				objects.push(lock(`the picture's "${option}" option isn't supported by the visual editor`));
				continue;
			}
			if (raw.scope?.locked) {
				const offending = raw.scope.locked.length > 32
					? `${raw.scope.locked.slice(0, 32)}…`
					: raw.scope.locked;
				objects.push(lock(`the scope's "${offending}" option isn't supported by the visual editor`));
				continue;
			}
			if (raw.command === 'foreach') {
				objects.push(lock('\\foreach loops are source-only'));
				continue;
			}
			if (raw.command?.startsWith('env:')) {
				objects.push(lock(`nested ${raw.command.slice(4)} environment`));
				continue;
			}

			const commandMatch = COMMAND_NAME_RE.exec(source.slice(raw.from));
			const commandLength = commandMatch ? commandMatch[1].length : 0;

			if (raw.command === 'node' || raw.command === 'coordinate') {
				const node = parseNodeStatement(source, raw, commandLength);
				if (node) {
					node.id = id;
					node.pictureIndex = picture.index;
					objects.push(node);
				} else {
					objects.push(lock('node syntax outside the supported subset'));
				}
				continue;
			}

			if (raw.command && EDITABLE_PATH_COMMANDS.has(raw.command)) {
				const path = parsePathStatement(source, raw, commandLength);
				if (path) {
					path.id = id;
					path.pictureIndex = picture.index;
					objects.push(path);
				} else {
					objects.push(lock('path syntax outside the supported subset'));
				}
				continue;
			}

			objects.push(lock(`\\${raw.command ?? '?'} statements are source-only`));
		}
	}

	// A statement inside a scope draws through that scope's frame. The
	// coordinates in the source stay in the frame they were written in, so
	// only geometry composes the two — editing still patches the numbers as
	// the author wrote them.
	for (const object of objects) {
		const scope = scopeOf.get(object.id);
		if (scope && !isIdentityTransform(scope)) {
			object.scopeTransform = scope;
		}
	}

	// Not in place: references can only be resolved once every node in the
	// fence has been read, and an unresolvable one turns its statement into a
	// locked object, which replaces rather than edits it.
	const resolvedObjects = resolveCoordinateRefs(objects);

	const lockedCount = resolvedObjects.filter(object => object.type === 'locked').length;
	if (lockedCount) {
		diagnostics.push({
			severity: 'info',
			message: `${lockedCount} statement${lockedCount === 1 ? '' : 's'} preserved as source-only (not visually editable).`,
			span: null,
		});
	}

	return { source, pictures, objects: resolvedObjects, diagnostics };
}

/** The picture that should receive newly drawn objects. */
export function insertionPicture(scene: TikzScene): ScenePicture {
	return scene.pictures[scene.pictures.length - 1];
}

/**
 * Offset + indentation for inserting a new statement at the end of a picture
 * body, matching the indentation of the statement above when there is one.
 */
export function statementInsertionPoint(
	scene: TikzScene,
	picture: ScenePicture,
): { offset: number; indent: string; needsLeadingNewline: boolean } {
	const objectsInPicture = scene.objects.filter(
		object => object.pictureIndex === picture.index,
	);
	const last = objectsInPicture[objectsInPicture.length - 1];

	let indent = '';
	if (last) {
		const lineStart = scene.source.lastIndexOf('\n', last.span.from - 1) + 1;
		const lineIndent = /^[ \t]*/.exec(scene.source.slice(lineStart, last.span.from));
		indent = lineIndent ? lineIndent[0] : '';
	}

	// Insert just before the line that carries \end{tikzpicture} (or at the
	// very end for implicit pictures), after the last existing newline.
	let offset = picture.bodyTo;
	const beforeEnd = scene.source.lastIndexOf('\n', Math.max(0, picture.bodyTo - 1));
	if (beforeEnd >= picture.bodyFrom) {
		const between = scene.source.slice(beforeEnd + 1, picture.bodyTo);
		if (!between.trim()) {
			offset = beforeEnd + 1;
			return { offset, indent, needsLeadingNewline: false };
		}
	}
	return { offset, indent, needsLeadingNewline: true };
}
