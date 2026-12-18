import { formatTikzCoordinate, type TikzCoordinate } from '../utils/coordinatePick';
import { UNIT_TO_CM } from '../latex/tikzStatementGeometry';
import { applyStyleEdit, type StyleEdit } from './tikzOptions';
import { applySourcePatches } from './sourcePatches';
import { statementInsertionPoint } from './tikzSceneParser';
import type {
	AnchoredPoint,
	CoordinateRef,
	CoordinateToken,
	PolarForm,
	LengthToken,
	NumberToken,
	ObjectStyle,
	SceneNodeObject,
	SceneObject,
	ScenePathObject,
	ScenePicture,
	SourcePatch,
	TikzScene,
} from './sceneTypes';

/**
 * TikZ generation and minimal-patch computation for visual edits.
 *
 * Every function here returns either statement text (for newly drawn objects)
 * or {@link SourcePatch} lists targeting only the coordinate/length/option
 * tokens that actually changed — surrounding formatting, comments, and any
 * unsupported syntax stay byte-identical.
 */

/** Format a number for TikZ output: up to `decimals`, no trailing zeros. */
export function formatTikzNumber(value: number, decimals = 2): string {
	const scale = 10 ** decimals;
	const rounded = Math.round(value * scale) / scale;
	const normalized = Object.is(rounded, -0) || Math.abs(rounded) < 1e-9 ? 0 : rounded;
	return String(normalized);
}

/**
 * `(angle:radius)` for a point that was written in polar form.
 *
 * A diagram that uses polar coordinates uses them for a reason — points on a
 * circle, spokes of a wheel — and rewriting a dragged one as `(1.73, 1.00)`
 * destroys that. The angle is normalised into [0, 360) so a drag never leaves
 * `(-270:1)` behind.
 */
export function formatPolar(point: TikzCoordinate, form: PolarForm): string {
	const radiusCm = Math.hypot(point.x, point.y);
	const degrees = (Math.atan2(point.y, point.x) * 180) / Math.PI;
	const angle = formatTikzNumber(((degrees % 360) + 360) % 360, 1);
	return `(${angle}:${formatTikzNumber(cmToLengthValue(radiusCm, form.unit))}${form.unit})`;
}

/** `(Q1)` or `(Q1.gate)` — how a terminal is named in TikZ. */
export function formatCoordinateRef(ref: CoordinateRef): string {
	return ref.anchor ? `(${ref.node}.${ref.anchor})` : `(${ref.node})`;
}

/**
 * `(x, y)` in the same shape the coordinate picker inserts — or the terminal's
 * name, when the point is anchored to one.
 *
 * Every statement in this module formats its points through here, so an
 * anchored endpoint is written as a reference wherever one is legal without
 * each generator having to know about it.
 */
export function formatPoint(point: AnchoredPoint): string {
	return point.ref ? formatCoordinateRef(point.ref) : formatTikzCoordinate(point);
}

/** Convert a cm value into a length literal in `unit` (empty unit = cm). */
export function cmToLengthValue(cm: number, unit: string): number {
	const factor = unit ? UNIT_TO_CM[unit] : 1;
	if (!factor) {
		return cm;
	}
	return cm / factor;
}

function round2(value: number): number {
	const rounded = Math.round(value * 100) / 100;
	return Object.is(rounded, -0) ? 0 : rounded;
}

/* -------------------------------------------------------------------------- */
/* statement generation                                                        */
/* -------------------------------------------------------------------------- */

/** `[...]` prefix for a generated statement; empty string when no options. */
export function buildOptionsPrefix(style: ObjectStyle, extraTokens: string[] = []): string {
	const edit: StyleEdit = {};
	if (style.arrows) {
		edit.arrows = style.arrows;
		if (style.arrowTip && style.arrowTip !== 'default') {
			edit.arrowTip = style.arrowTip;
		}
	}
	if (style.strokeColor && style.strokeColor !== 'black') {
		edit.strokeColor = style.strokeColor;
	}
	if (style.fillColor) {
		edit.fillColor = style.fillColor;
	}
	if (style.shading) {
		edit.shading = style.shading;
	}
	if (style.pattern) {
		edit.pattern = style.pattern;
	}
	if (style.lineWidth && style.lineWidth !== 'default') {
		edit.lineWidth = style.lineWidth;
	}
	if (style.dash && style.dash !== 'solid') {
		edit.dash = style.dash;
	}
	// The combined `opacity=` shorthand is expanded into the two halves the
	// editor models, so a copied style survives as the same two keys.
	const strokeOpacity = style.strokeOpacity ?? style.opacity;
	const fillOpacity = style.fillOpacity ?? style.opacity;
	if (strokeOpacity !== undefined && strokeOpacity < 1) {
		edit.strokeOpacity = strokeOpacity;
	}
	if (fillOpacity !== undefined && fillOpacity < 1) {
		edit.fillOpacity = fillOpacity;
	}
	if (style.roundedCorners) {
		edit.roundedCorners = true;
	}
	if (style.anchor) {
		edit.anchor = style.anchor;
	}
	if (style.fontSize && style.fontSize !== 'normal') {
		edit.fontSize = style.fontSize;
	}
	const merged = applyStyleEdit(extraTokens.join(', '), edit);
	return merged ? `[${merged}]` : '';
}

export function generateLine(
	a: AnchoredPoint,
	b: AnchoredPoint,
	style: ObjectStyle,
): string {
	return `\\draw${buildOptionsPrefix(style)} ${formatPoint(a)} -- ${formatPoint(b)};`;
}

/**
 * One axis of a coordinate frame: an arrow with a label at its tip.
 *
 * `\draw[->] (-0.4,0) -- (4,0) node[right] {$x$};` — the plainest TikZ there
 * is, two of which are what everybody retypes at the top of a plot. Not a
 * pgfplots `axis` environment: that brings its own package, its own
 * coordinate system and a wrapper this editor could only treat as
 * source-only, where these two statements stay draggable like any other
 * line.
 *
 * The head is part of what an axis is, so it is set here rather than taken
 * from the panel.
 */
export function generateAxis(
	from: AnchoredPoint,
	to: AnchoredPoint,
	label: string,
	anchor: 'right' | 'left' | 'above' | 'below',
	style: ObjectStyle,
): string {
	const node = label ? ` node[${anchor}] {$${label}$}` : '';
	const options = buildOptionsPrefix({ ...style, arrows: '->' });
	return `\\draw${options} ${formatPoint(from)} -- ${formatPoint(to)}${node};`;
}


/**
 * A curved connector: `\draw (a) to[bend left=30] (b);`.
 *
 * `to[bend …]` rather than an explicit `.. controls ..`: it is what someone
 * writing this by hand would use, it survives moving either endpoint without
 * the control points drifting, and the bend stays a number anyone can edit.
 * Positive angles bend to the left of the direction of travel.
 */
export function generateBend(
	a: AnchoredPoint,
	b: AnchoredPoint,
	bendDeg: number,
	style: ObjectStyle,
): string {
	const option = formatBendOption(bendDeg);
	return `\\draw${buildOptionsPrefix(style)} ${formatPoint(a)} to${option} ${formatPoint(b)};`;
}

/** `[bend left=30]`, or an empty string for a straight segment. */
export function formatBendOption(bendDeg: number): string {
	const rounded = Math.round(bendDeg * 10) / 10;
	if (!Number.isFinite(rounded) || rounded === 0) {
		return '';
	}
	const side = rounded > 0 ? 'left' : 'right';
	return `[bend ${side}=${formatTikzNumber(Math.abs(rounded), 1)}]`;
}

export function generatePolyline(
	points: readonly AnchoredPoint[],
	closed: boolean,
	style: ObjectStyle,
): string {
	const parts = points.map(formatPoint);
	const path = parts.join(' -- ');
	return `\\draw${buildOptionsPrefix(style)} ${path}${closed ? ' -- cycle' : ''};`;
}

export function generateRectangle(
	a: TikzCoordinate,
	b: TikzCoordinate,
	style: ObjectStyle,
): string {
	return `\\draw${buildOptionsPrefix(style)} ${formatPoint(a)} rectangle ${formatPoint(b)};`;
}

export function generateCircle(
	center: TikzCoordinate,
	radiusCm: number,
	style: ObjectStyle,
): string {
	return `\\draw${buildOptionsPrefix(style)} ${formatPoint(center)} circle[radius=${formatTikzNumber(radiusCm)}cm];`;
}

export function generateEllipse(
	center: TikzCoordinate,
	rxCm: number,
	ryCm: number,
	style: ObjectStyle,
): string {
	return `\\draw${buildOptionsPrefix(style)} ${formatPoint(center)} ellipse[x radius=${formatTikzNumber(rxCm)}cm, y radius=${formatTikzNumber(ryCm)}cm];`;
}

export function generateArc(
	start: TikzCoordinate,
	startAngle: number,
	endAngle: number,
	radiusCm: number,
	style: ObjectStyle,
): string {
	return `\\draw${buildOptionsPrefix(style)} ${formatPoint(start)} arc[start angle=${formatTikzNumber(startAngle, 1)}, end angle=${formatTikzNumber(endAngle, 1)}, radius=${formatTikzNumber(radiusCm)}cm];`;
}

export function generateGridPath(
	a: TikzCoordinate,
	b: TikzCoordinate,
	stepCm: number,
	style: ObjectStyle,
): string {
	const prefix = buildOptionsPrefix(style, [`step=${formatTikzNumber(stepCm)}cm`]);
	return `\\draw${prefix} ${formatPoint(a)} grid ${formatPoint(b)};`;
}

export function generateNode(
	at: AnchoredPoint,
	text: string,
	math: boolean,
	style: ObjectStyle,
): string {
	const body = math ? `$${text}$` : text;
	return `\\node${buildOptionsPrefix(style)} at ${formatPoint(at)} {${body}};`;
}

/** circuitikz bipole between two points: `\draw (a) to[R] (b);`. */
export function generateCircuitComponent(
	a: AnchoredPoint,
	b: AnchoredPoint,
	bipole: string,
	style: ObjectStyle,
): string {
	return `\\draw${buildOptionsPrefix(style)} ${formatPoint(a)} to[${bipole}] ${formatPoint(b)};`;
}

/**
 * circuitikz point symbol (`ground`, `circ` junction dot, a transistor): an
 * empty node, optionally named.
 *
 * The name is what makes the symbol wirable. `(Q1.gate)` needs a `Q1`, so a
 * component placed without a name can never be attached to — which is why the
 * editor allocates one at placement time rather than when a wire first wants
 * it (renaming after the fact would mean rewriting every reference).
 */
export function generateCircuitNode(
	at: AnchoredPoint,
	shape: string,
	style: ObjectStyle,
	name?: string,
): string {
	const named = name ? ` (${name})` : '';
	return `\\node${buildOptionsPrefix(style, [shape])}${named} at ${formatPoint(at)} {};`;
}

/**
 * The first free `<prefix><n>` in a fence body.
 *
 * Tested against the raw source, not the parsed objects: a name can also come
 * from a `\coordinate`, or from a statement the editor keeps locked and never
 * modelled, and reusing one of those would silently re-point someone else's
 * reference.
 */
export function nextNodeName(source: string, prefix: string): string {
	for (let index = 1; index <= 999; index += 1) {
		const name = `${prefix}${index}`;
		if (!new RegExp(`\\(\\s*${name}\\s*[).]`).test(source)) {
			return name;
		}
	}
	return `${prefix}${Math.floor(Math.random() * 1e6)}`;
}

/** circuitikz ground symbol: an empty node with the `ground` shape. */
export function generateGroundNode(at: TikzCoordinate, style: ObjectStyle): string {
	return generateCircuitNode(at, 'ground', style);
}

/** Multi-segment cubic path: `(p0) .. controls (c) and (c) .. (p1) …`. */
export function generateCurvePath(
	points: readonly AnchoredPoint[],
	controls: ReadonlyArray<{ c1: TikzCoordinate; c2: TikzCoordinate }>,
	style: ObjectStyle,
): string {
	if (points.length < 2 || controls.length !== points.length - 1) {
		throw new Error('generateCurvePath: mismatched points/controls');
	}
	const parts: string[] = [formatPoint(points[0])];
	for (let index = 0; index < controls.length; index++) {
		const { c1, c2 } = controls[index];
		parts.push(
			`.. controls ${formatPoint(c1)} and ${formatPoint(c2)} .. ${formatPoint(points[index + 1])}`,
		);
	}
	return `\\draw${buildOptionsPrefix(style)}\n  ${parts.join('\n  ')};`;
}

/** Regular polygon vertices, flat-bottom orientation. */
export function polygonPoints(
	center: TikzCoordinate,
	radiusCm: number,
	sides: number,
): TikzCoordinate[] {
	const points: TikzCoordinate[] = [];
	const startAngle = Math.PI / 2;
	for (let index = 0; index < sides; index++) {
		const angle = startAngle + (2 * Math.PI * index) / sides;
		points.push({
			x: round2(center.x + radiusCm * Math.cos(angle)),
			y: round2(center.y + radiusCm * Math.sin(angle)),
		});
	}
	return points;
}

/** Star vertices alternating outer/inner radius. */
export function starPoints(
	center: TikzCoordinate,
	outerCm: number,
	innerRatio: number,
	spikes: number,
): TikzCoordinate[] {
	const points: TikzCoordinate[] = [];
	const startAngle = Math.PI / 2;
	for (let index = 0; index < spikes * 2; index++) {
		const radius = index % 2 === 0 ? outerCm : outerCm * innerRatio;
		const angle = startAngle + (Math.PI * index) / spikes;
		points.push({
			x: round2(center.x + radius * Math.cos(angle)),
			y: round2(center.y + radius * Math.sin(angle)),
		});
	}
	return points;
}

/** Diamond (rhombus) vertices from center and half-extents. */
export function diamondPoints(
	center: TikzCoordinate,
	rxCm: number,
	ryCm: number,
): TikzCoordinate[] {
	return [
		{ x: round2(center.x), y: round2(center.y + ryCm) },
		{ x: round2(center.x + rxCm), y: round2(center.y) },
		{ x: round2(center.x), y: round2(center.y - ryCm) },
		{ x: round2(center.x - rxCm), y: round2(center.y) },
	];
}

/* -------------------------------------------------------------------------- */
/* patch builders                                                              */
/* -------------------------------------------------------------------------- */

/** Rewrite one coordinate token so it resolves to `target` (pre-scale cm). */
export function coordinateTokenPatch(
	token: CoordinateToken,
	target: AnchoredPoint,
	/** Pen position the token's `+`/`++` prefix is measured from. */
	base: TikzCoordinate,
): SourcePatch {
	// A reference has no numeric value to offset, so it can only replace an
	// absolute token. A `+`/`++` token keeps its relative form and falls back
	// to numbers — dropping the prefix there would move every point after it.
	if (target.ref && token.prefix === '') {
		return { oldSpan: token.span, replacement: formatCoordinateRef(target.ref) };
	}
	const value = token.prefix === ''
		? target
		: { x: target.x - base.x, y: target.y - base.y };
	// A point written in polar form is rewritten in polar form, whether it is
	// absolute or an offset — `++(30:1)` is as deliberate as `(30:1)`.
	if (token.polar) {
		return { oldSpan: token.span, replacement: formatPolar(value, token.polar) };
	}
	return {
		oldSpan: token.span,
		replacement: formatPoint({ x: round2(value.x), y: round2(value.y) }),
	};
}

export function lengthTokenPatch(token: LengthToken, newCm: number): SourcePatch {
	return {
		oldSpan: token.valueSpan,
		replacement: formatTikzNumber(cmToLengthValue(newCm, token.unit)),
	};
}

export function numberTokenPatch(token: NumberToken, value: number): SourcePatch {
	return {
		oldSpan: token.valueSpan,
		replacement: formatTikzNumber(value, 1),
	};
}

/**
 * Translate a whole object. Only absolute coordinate tokens move; `+`/`++`
 * tokens are translation-invariant and stay untouched, which keeps the patch
 * minimal and the relative structure of the path intact.
 */
const SHIFT_TOKEN_RE = /(?:^|[,\s])(shift\s*=\s*\{\(\s*-?\d*\.?\d+\s*,\s*-?\d*\.?\d+\s*\)\})/;

/**
 * Translate a path whose geometry has no coordinate tokens to rewrite (a
 * native `plot`): update or insert the statement's `shift={(x,y)}` option.
 */
function shiftOptionPatch(
	object: ScenePathObject,
	dxCm: number,
	dyCm: number,
): SourcePatch {
	const current = object.optionShift ?? { x: 0, y: 0 };
	const token = `shift={${formatPoint({
		x: round2(current.x + dxCm),
		y: round2(current.y + dyCm),
	})}}`;
	if (object.optionsSpan) {
		const match = SHIFT_TOKEN_RE.exec(object.options);
		if (match) {
			const start = object.optionsSpan.from + match.index + match[0].indexOf(match[1]);
			return {
				oldSpan: { from: start, to: start + match[1].length },
				replacement: token,
			};
		}
		return {
			oldSpan: { from: object.optionsSpan.to, to: object.optionsSpan.to },
			replacement: object.options.trim() ? `, ${token}` : token,
		};
	}
	// No option group at all: insert one right after the command name.
	const insertAt = object.span.from + 1 + object.command.length;
	return {
		oldSpan: { from: insertAt, to: insertAt },
		replacement: `[${token}]`,
	};
}

export function translateObjectPatches(
	object: SceneObject,
	dxCm: number,
	dyCm: number,
): SourcePatch[] {
	if (object.type === 'locked') {
		return [];
	}
	const patches: SourcePatch[] = [];
	const moveToken = (token: CoordinateToken) => {
		if (token.prefix !== '') {
			return;
		}
		// An anchored point is left exactly as written. Resolving it to
		// numbers here would be a silent disconnection — the wire looks the
		// same until the component is moved and no longer takes it along.
		//
		// It is also the only answer that gets a group move right: select a
		// transistor and its wire together and the anchored end follows the
		// transistor by itself, so offsetting it as well would move it twice.
		// A lone wire's pinned end instead stays put while the rest moves,
		// which is what an attachment looks like. Dragging that endpoint is
		// how you detach it.
		if (token.ref) {
			return;
		}
		const moved = { x: token.x + dxCm, y: token.y + dyCm };
		patches.push({
			oldSpan: token.span,
			replacement: token.polar
				? formatPolar(moved, token.polar)
				: formatPoint({ x: round2(moved.x), y: round2(moved.y) }),
		});
	};

	if (object.type === 'node') {
		moveToken(object.at);
		return patches;
	}

	// Plot statements move through their shift option — the expression and
	// domain stay exactly as written. The shift moves the whole statement, so
	// coordinate tokens (if any share the path) are left untouched.
	if (object.elements.some(element => element.kind === 'plot')) {
		return [shiftOptionPatch(object, dxCm, dyCm)];
	}

	for (const element of object.elements) {
		if (element.kind === 'coord') {
			moveToken(element.coord);
		} else if (element.kind === 'curveTo') {
			moveToken(element.c1);
			if (element.c2) {
				moveToken(element.c2);
			}
		}
	}
	return patches;
}

/** Patch replacing the node's text body. */
export function nodeTextPatch(object: SceneNodeObject, newText: string): SourcePatch | null {
	if (!object.textSpan) {
		return null;
	}
	return { oldSpan: object.textSpan, replacement: newText };
}

/**
 * Apply a style edit to a statement, patching its existing `[...]` group or
 * inserting a fresh one right after the command name.
 */
export function styleEditPatches(
	source: string,
	object: SceneObject,
	edit: StyleEdit,
): SourcePatch[] {
	if (object.type === 'locked') {
		return [];
	}
	if (object.optionsSpan) {
		const current = source.slice(object.optionsSpan.from, object.optionsSpan.to);
		const next = applyStyleEdit(current, edit);
		if (next === current) {
			return [];
		}
		return [{ oldSpan: object.optionsSpan, replacement: next }];
	}
	const merged = applyStyleEdit('', edit);
	if (!merged) {
		return [];
	}
	const commandMatch = /^\\[a-zA-Z@]+/.exec(source.slice(object.span.from));
	const insertAt = object.span.from + (commandMatch ? commandMatch[0].length : 1);
	return [{ oldSpan: { from: insertAt, to: insertAt }, replacement: `[${merged}]` }];
}

/**
 * Delete a statement. When it sits alone on its line(s) the whole lines go,
 * including the trailing newline, so no blank line is left behind.
 */
export function deleteObjectPatches(source: string, object: SceneObject): SourcePatch[] {
	let { from, to } = object.span;
	const lineStart = source.lastIndexOf('\n', from - 1) + 1;
	const before = source.slice(lineStart, from);
	const lineEndIndex = source.indexOf('\n', Math.max(to - 1, 0));
	const lineEnd = lineEndIndex < 0 ? source.length : lineEndIndex;
	const after = source.slice(to, lineEnd);

	if (!before.trim() && !after.trim()) {
		from = lineStart;
		to = lineEndIndex < 0 ? source.length : lineEnd + 1;
	}
	return [{ oldSpan: { from, to }, replacement: '' }];
}

/** Statement text of `object` translated by (dx, dy), for duplication. */
export function translatedStatementText(
	source: string,
	object: SceneObject,
	dxCm: number,
	dyCm: number,
): string {
	const statement = source.slice(object.span.from, object.span.to);
	const patches = translateObjectPatches(object, dxCm, dyCm).map(patch => ({
		oldSpan: {
			from: patch.oldSpan.from - object.span.from,
			to: patch.oldSpan.to - object.span.from,
		},
		replacement: patch.replacement,
	}));
	const applied = applySourcePatches(statement, patches);
	return applied.kind === 'success' ? applied.source : statement;
}

/** The whole lines a statement occupies, including its trailing newline. */
function statementLines(source: string, object: SceneObject): { from: number; to: number } {
	const from = source.lastIndexOf('\n', object.span.from - 1) + 1;
	const newline = source.indexOf('\n', Math.max(object.span.to - 1, 0));
	return { from, to: newline < 0 ? source.length : newline + 1 };
}

/**
 * Move one or more statements to the front or the back of their picture.
 *
 * In TikZ z-order *is* statement order — the last thing drawn is on top — so
 * this is a reordering of lines rather than a property to set. Which makes it
 * unusually cheap here: the span-based patcher moves each statement's text
 * verbatim, comments on the line and all, and nothing else in the fence
 * shifts.
 *
 * `objects` and `siblings` must both be in source order, and `siblings` must
 * be the whole picture's objects. The moved statements keep their relative
 * order. Returns no patches when they are already where they are being sent,
 * or when there is nothing left to move past.
 */
export function reorderObjectsPatches(
	source: string,
	objects: readonly SceneObject[],
	siblings: readonly SceneObject[],
	to: 'front' | 'back',
): SourcePatch[] {
	const moving = new Set(objects.map(object => object.id));
	const others = siblings.filter(sibling => !moving.has(sibling.id));
	if (!objects.length || !others.length) {
		return [];
	}
	// Already in place: the moved statements are the last (front) or first
	// (back) run of the picture, so reordering would be a no-op edit.
	const tail = siblings.slice(-objects.length);
	const head = siblings.slice(0, objects.length);
	const inPlace = (run: readonly SceneObject[]) =>
		run.length === objects.length && run.every(object => moving.has(object.id));
	if (inPlace(to === 'front' ? tail : head)) {
		return [];
	}

	const neighbour = to === 'front' ? others[others.length - 1] : others[0];
	const insertAt = to === 'front'
		? statementLines(source, neighbour).to
		: statementLines(source, neighbour).from;

	const removals: SourcePatch[] = [];
	let body = '';
	for (const object of objects) {
		const lines = statementLines(source, object);
		const text = source.slice(lines.from, lines.to);
		// A statement at the end of a fence may have no trailing newline; one
		// is added when it moves up, and removed from whatever it displaces.
		body += text.endsWith('\n') ? text : `${text}\n`;
		removals.push({ oldSpan: lines, replacement: '' });
	}
	return [
		...removals,
		{ oldSpan: { from: insertAt, to: insertAt }, replacement: body },
	].sort((one, other) => one.oldSpan.from - other.oldSpan.from);
}

/** Move a single statement to the front or the back of its picture. */
export function reorderObjectPatches(
	source: string,
	object: SceneObject,
	siblings: readonly SceneObject[],
	to: 'front' | 'back',
): SourcePatch[] {
	return reorderObjectsPatches(source, [object], siblings, to);
}

/**
 * The path command to use once a statement's fill mode changes.
 *
 * `\shade`, `\shadedraw` and `\pattern` carry their fill action in the
 * command name, so switching one of them to a solid fill (or a solid fill to
 * a gradient) is a change to the command, not just to the options. Commands
 * that imply nothing about the fill — `\draw`, `\fill`, `\filldraw`,
 * `\path` — are left exactly as the author wrote them; the option carries
 * the change, and `\fill[shading=axis]` is valid TikZ.
 *
 * Returns null when nothing needs to change.
 */
export function fillModeCommand(
	command: string,
	mode: 'solid' | 'shading' | 'pattern',
): string | null {
	// `top color=`/`pattern=` and friends set the fill action themselves, so
	// the replacement only has to say whether the path is stroked.
	switch (command) {
		case 'shade':
			return mode === 'shading' ? null : 'fill';
		case 'shadedraw':
			return mode === 'shading' ? null : 'filldraw';
		case 'pattern':
			return mode === 'pattern' ? null : 'fill';
		default:
			return null;
	}
}

/** Replace a statement's command word, keeping everything else. */
export function commandRewritePatches(
	object: SceneObject,
	command: string,
): SourcePatch[] {
	if (object.type === 'locked' || !object.command || object.command === command) {
		return [];
	}
	const from = object.span.from + 1; // past the backslash
	return [{
		oldSpan: { from, to: from + object.command.length },
		replacement: command,
	}];
}

/** `bend left=…` / `bend right=…` anywhere in a `to` option group. */
const BEND_TOKEN_RE = /\s*,?\s*\bbend\s+(?:left|right)\s*(?:=\s*-?\d+(?:\.\d+)?)?/g;

/**
 * Set (or clear) the bend on every `to` segment of a path.
 *
 * Only the bend token is touched: a `to[bend left=20, red]` keeps its color,
 * and a `to` with no option group at all grows one. Zero removes the bend
 * and, with it, an option group that held nothing else — the statement comes
 * back to the plain `to` it would have been written as.
 */
export function setBendPatches(
	source: string,
	object: SceneObject,
	bendDeg: number,
): SourcePatch[] {
	if (object.type !== 'path') {
		return [];
	}
	const option = formatBendOption(bendDeg);
	const token = option.slice(1, -1); // `bend left=30`
	const patches: SourcePatch[] = [];
	for (const element of object.elements) {
		if (element.kind !== 'toOp') {
			continue;
		}
		if (!element.optionsSpan) {
			if (token) {
				patches.push({
					oldSpan: { from: element.span.to, to: element.span.to },
					replacement: option,
				});
			}
			continue;
		}
		const rest = element.options.replace(BEND_TOKEN_RE, '').replace(/^\s*,\s*/, '').trim();
		const inner = token ? (rest ? `${token}, ${rest}` : token) : rest;
		// An option group emptied of its bend goes away with it.
		const span = inner
			? element.optionsSpan
			: { from: element.optionsSpan.from - 1, to: element.optionsSpan.to + 1 };
		if (source.slice(span.from, span.to) !== inner) {
			patches.push({ oldSpan: span, replacement: inner });
		}
	}
	return patches;
}

/** The bend a path's first `to` segment carries, in degrees; 0 when straight. */
export function pathBendDeg(object: SceneObject): number {
	if (object.type !== 'path') {
		return 0;
	}
	for (const element of object.elements) {
		if (element.kind !== 'toOp') {
			continue;
		}
		const match = /\bbend\s+(left|right)\s*(?:=\s*(-?\d+(?:\.\d+)?))?/.exec(element.options);
		if (match) {
			const magnitude = match[2] === undefined ? 30 : Number.parseFloat(match[2]);
			return match[1] === 'left' ? magnitude : -magnitude;
		}
	}
	return 0;
}

/** Insert a copy of `object`, offset by (dx, dy), right below it. */
export function duplicateObjectPatches(
	source: string,
	object: SceneObject,
	dxCm = 0.5,
	dyCm = -0.5,
): SourcePatch[] {
	const copy = translatedStatementText(source, object, dxCm, dyCm);
	const lineStart = source.lastIndexOf('\n', object.span.from - 1) + 1;
	const indentMatch = /^[ \t]*/.exec(source.slice(lineStart, object.span.from));
	const indent = indentMatch ? indentMatch[0] : '';
	const lineEndIndex = source.indexOf('\n', Math.max(object.span.to - 1, 0));
	const insertAt = lineEndIndex < 0 ? source.length : lineEndIndex;
	return [{
		oldSpan: { from: insertAt, to: insertAt },
		replacement: `\n${indent}${copy}`,
	}];
}

/** Insert a freshly generated statement at the end of `picture`. */
export function insertStatementPatches(
	scene: TikzScene,
	picture: ScenePicture,
	statementText: string,
): SourcePatch[] {
	const point = statementInsertionPoint(scene, picture);
	const indented = statementText
		.split('\n')
		.map((line, index) => (index === 0 ? line : `${point.indent}${line}`))
		.join('\n');
	const replacement = point.needsLeadingNewline
		? `\n${point.indent}${indented}\n`
		: `${point.indent}${indented}\n`;
	return [{ oldSpan: { from: point.offset, to: point.offset }, replacement }];
}

/* -------------------------------------------------------------------------- */
/* pen-position helpers (bases for relative-coordinate patches)                */
/* -------------------------------------------------------------------------- */

/**
 * Pen position (pre-scale) in effect *before* each element index; used to
 * convert an absolute drag target back into a `+`/`++` relative value.
 */
export function penPositionsBefore(object: ScenePathObject): TikzCoordinate[] {
	const positions: TikzCoordinate[] = [];
	let pen: TikzCoordinate = { x: 0, y: 0 };
	for (const element of object.elements) {
		positions.push(pen);
		if (element.kind === 'coord' && element.coord.prefix !== '+') {
			pen = element.coord.resolved;
		}
	}
	return positions;
}
