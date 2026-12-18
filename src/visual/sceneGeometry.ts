import type { TikzCoordinate } from '../utils/coordinatePick';
import { buildTikzGeometryMap } from '../latex/tikzStatementGeometry';
import {
	applyToPoint,
	colXScale,
	colYScale,
	composeTransforms,
	isAxisAligned,
	rotationDeg,
	uniformScale,
} from './pictureTransform';
import { compileFunction } from './functionPlot';
import { commandFills } from './tikzOptions';
import { CIRCUIT_COMPONENTS_BY_ID } from './circuitCatalog';
import type { PinCandidate } from './snapping';
import {
	BIPOLE_GLYPHS,
	CIRCUIT_SYMBOL_ATLAS,
	NODE_GLYPHS,
	NODE_PINS,
	PLAIN_BIPOLES,
} from './circuitSymbolAtlas.generated';
import type {
	CoordinateToken,
	PictureTransform,
	SceneNodeObject,
	SceneObject,
	ScenePathObject,
	ScenePicture,
	TikzScene,
} from './sceneTypes';

/**
 * Resolved display geometry for scene objects: primitives in post-scale TikZ
 * cm (Y up) for the canvas renderer, handle descriptors for the Select tool,
 * and distance-based hit testing shared by mouse and touch (touch needs a
 * bigger tolerance than an SVG element's own hit area provides).
 */

export type ScenePrimitive =
	| { kind: 'segment'; a: TikzCoordinate; b: TikzCoordinate }
	| { kind: 'bezier'; a: TikzCoordinate; c1: TikzCoordinate; c2: TikzCoordinate; b: TikzCoordinate }
	| { kind: 'rect'; a: TikzCoordinate; b: TikzCoordinate }
	| { kind: 'grid'; a: TikzCoordinate; b: TikzCoordinate }
	| { kind: 'circle'; center: TikzCoordinate; rx: number; ry: number }
	| { kind: 'arc'; center: TikzCoordinate; radius: number; startDeg: number; endDeg: number }
	| { kind: 'nodeMark'; at: TikzCoordinate; text: string };

/** A draggable handle bound to one coordinate/length token of the object. */
export interface ObjectHandle {
	id: string;
	kind: 'vertex' | 'control' | 'radius';
	posCm: TikzCoordinate;
	/** Index into elements for paths; -1 for the node `at` token. */
	elementIndex: number;
	/** Which token of the element this handle drags. */
	token: 'coord' | 'c1' | 'c2' | 'at' | 'radius';
}

export interface ObjectGeometry {
	object: SceneObject;
	primitives: ScenePrimitive[];
	handles: ObjectHandle[];
	filled: boolean;
	bounds: { minX: number; minY: number; maxX: number; maxY: number } | null;
}

/**
 * Map one source-space primitive through the picture transform into display
 * cm. Rects and grids stay their own kinds under axis-aligned transforms;
 * under rotation/slant their corners become an explicit segment loop.
 * Circles map to axis-aligned ellipses and arcs pick up the rotation angle —
 * both exact for uniform scale + rotation, approximate under slant.
 */
function transformPrimitive(t: PictureTransform, primitive: ScenePrimitive): ScenePrimitive[] {
	const map = (point: TikzCoordinate) => applyToPoint(t, point);
	switch (primitive.kind) {
		case 'segment':
			return [{ kind: 'segment', a: map(primitive.a), b: map(primitive.b) }];
		case 'bezier':
			return [{
				kind: 'bezier',
				a: map(primitive.a),
				c1: map(primitive.c1),
				c2: map(primitive.c2),
				b: map(primitive.b),
			}];
		case 'rect':
		case 'grid': {
			if (isAxisAligned(t)) {
				return [{ kind: primitive.kind, a: map(primitive.a), b: map(primitive.b) }];
			}
			const corners = [
				primitive.a,
				{ x: primitive.b.x, y: primitive.a.y },
				primitive.b,
				{ x: primitive.a.x, y: primitive.b.y },
			].map(map);
			return corners.map((corner, index) => ({
				kind: 'segment' as const,
				a: corner,
				b: corners[(index + 1) % corners.length],
			}));
		}
		case 'circle':
			return [{
				kind: 'circle',
				center: map(primitive.center),
				rx: primitive.rx * colXScale(t),
				ry: primitive.ry * colYScale(t),
			}];
		case 'arc': {
			const rotation = rotationDeg(t);
			return [{
				kind: 'arc',
				center: map(primitive.center),
				radius: primitive.radius * uniformScale(t),
				startDeg: primitive.startDeg + rotation,
				endDeg: primitive.endDeg + rotation,
			}];
		}
		case 'nodeMark':
			return [{ kind: 'nodeMark', at: map(primitive.at), text: primitive.text }];
	}
}

/**
 * Which circuitikz `to[...]` spellings the canvas can draw, and the atlas
 * glyph each one uses. Generated: read out of circuitikz's own key table, so
 * `R`, `resistor` and `american resistor` all reach the same body, and a
 * synonym added upstream arrives with the next regenerate rather than being
 * noticed by someone opening a note where a component drew as a bare line.
 */
export { BIPOLE_GLYPHS };

/** Canonical bipole token of a `to[...]` option list, or null. */
/**
 * The bend angle a `to[...]` option group asks for, in degrees, positive to
 * the left of the direction of travel. Null when the segment is straight.
 *
 * `bend left`/`bend right` with no value are 30° — pgf's own default.
 */
export function toBendAngle(options: string): number | null {
	const match = /\bbend\s+(left|right)\s*(?:=\s*(-?\d+(?:\.\d+)?))?/.exec(options);
	if (!match) {
		return null;
	}
	const magnitude = match[2] === undefined ? 30 : Number.parseFloat(match[2]);
	if (!Number.isFinite(magnitude) || magnitude === 0) {
		return null;
	}
	return match[1] === 'left' ? magnitude : -magnitude;
}

/**
 * A bent `to` segment as one cubic Bézier.
 *
 * pgf turns `bend left=A` into a curve that leaves the start A° off the
 * chord and arrives A° off it at the other end — a circular arc whose
 * tangents make angle A with the chord. The exact cubic for such an arc puts
 * its control points at `(4/3)·R·tan(A/2)` along those tangents, which with
 * `R = L / (2 sin A)` is the distance below; at A → 0 it degenerates to the
 * familiar L/3 and the curve becomes the straight segment.
 */
export function bendPrimitive(
	pen: TikzCoordinate,
	point: TikzCoordinate,
	angleDeg: number,
): ScenePrimitive {
	const dx = point.x - pen.x;
	const dy = point.y - pen.y;
	const length = Math.hypot(dx, dy);
	const radians = (angleDeg * Math.PI) / 180;
	const sin = Math.sin(radians);
	const control = Math.abs(sin) < 1e-6
		? length / 3
		: (2 * length * Math.tan(radians / 2)) / (3 * sin);
	const chord = Math.atan2(dy, dx);
	const out = chord + radians;
	const into = chord + Math.PI - radians;
	return {
		kind: 'bezier',
		a: pen,
		c1: { x: pen.x + control * Math.cos(out), y: pen.y + control * Math.sin(out) },
		c2: { x: point.x + control * Math.cos(into), y: point.y + control * Math.sin(into) },
		b: point,
	};
}

/**
 * The `bend` angle of the circular arc through `a`, `through` and `b`.
 *
 * This is how the arc tools read a third click: the user puts the curve
 * where they want it instead of typing a number, which is the only way to
 * choose which side it bulges to without a sign convention nobody remembers.
 *
 * By the tangent-chord theorem the angle between the chord `a`→`b` and the
 * tangent at `a` equals the inscribed angle subtending that chord from the
 * *other* arc — so from `through`, which is on ours, it is the supplement:
 * `bend = 180° − ∠(a, through, b)`. A `through` on the chord gives 0 (a
 * straight segment), one at a distance L/2 above the midpoint gives 90° (a
 * semicircle). The sign follows the side of the chord `through` falls on,
 * positive to its left, which is what `bend left` means.
 *
 * Returns 0 for a degenerate triangle — a zero-length chord, or a `through`
 * that sits on one of the endpoints.
 */
export function bendThroughPoint(
	a: TikzCoordinate,
	b: TikzCoordinate,
	through: TikzCoordinate,
): number {
	const ax = a.x - through.x;
	const ay = a.y - through.y;
	const bx = b.x - through.x;
	const by = b.y - through.y;
	const lengths = Math.hypot(ax, ay) * Math.hypot(bx, by);
	if (lengths < 1e-9 || Math.hypot(b.x - a.x, b.y - a.y) < 1e-9) {
		return 0;
	}
	const inscribed = Math.acos(Math.max(-1, Math.min(1, (ax * bx + ay * by) / lengths)));
	const magnitude = 180 - (inscribed * 180) / Math.PI;
	const side = (b.x - a.x) * (through.y - a.y) - (b.y - a.y) * (through.x - a.x);
	return side < 0 ? -magnitude : magnitude;
}


export function circuitBipoleName(options: string): string | null {
	const first = options.split(',')[0]?.trim() ?? '';
	const base = first.split('=')[0].trim();
	return base in BIPOLE_GLYPHS || PLAIN_BIPOLES.has(base) ? base : null;
}

/**
 * The characters a lettered symbol carries, left to right.
 *
 * The atlas records where circuitikz puts each letter but not which letter it
 * is: a PDF places text by glyph reference, and nothing in the reference says
 * what character it was. The symbol does, so it lives here.
 */

/**
 * Wireframe primitives for a `to` segment: lead-in, the component's body,
 * lead-out — built from existing primitive kinds so hit testing, bounds, and
 * the flood filler need no special cases. Shared by the scene geometry and the
 * circuit tool's placement preview, so the preview shows exactly what lands.
 *
 * The body comes from CIRCUIT_SYMBOL_ATLAS, which is generated by compiling
 * each component with the real circuitikz (see
 * scripts/generate-circuit-symbol-atlas.mjs). This used to be ~190 lines of
 * hand-tuned path math per component — a resistor was "seven shallow teeth"
 * with an eyeballed amplitude — which only ever approximated what circuitikz
 * draws. That mattered most where it showed least: `updateUnderlay` replaces
 * the wireframe with the compiled PDF only once there is a LuaLaTeX
 * calibration bbox, and TikZJax emits none, so on mobile the approximation is
 * all the user ever sees.
 */
export function toSegmentPrimitives(
	pen: TikzCoordinate,
	point: TikzCoordinate,
	bipole: string | null,
): ScenePrimitive[] {
	const dx = point.x - pen.x;
	const dy = point.y - pen.y;
	const length = Math.hypot(dx, dy);
	// `short` is a wire and `open` a gap in one: both are real bipoles, and
	// drawing the fallback box for them would invent a component.
	const glyph = bipole && !PLAIN_BIPOLES.has(bipole) ? BIPOLE_GLYPHS[bipole] : undefined;
	// An unknown glyph falls back to the generic box rather than a bare line:
	// a named component the canvas cannot draw should still read as one.
	const symbol = glyph
		? CIRCUIT_SYMBOL_ATLAS[glyph] ?? CIRCUIT_SYMBOL_ATLAS.box
		: undefined;
	if (!glyph || !symbol || length < 0.35) {
		return [{ kind: 'segment', a: pen, b: point }];
	}
	const ux = dx / length;
	const uy = dy / length;
	const mid = { x: (pen.x + point.x) / 2, y: (pen.y + point.y) / 2 };
	// circuitikz draws a component at a fixed size whatever the span, and lets
	// the leads take up the slack — so the natural size is the default here
	// too. Only a span too short to hold the body with a lead either side
	// shrinks it, which is what keeps a 0.4cm hop from rendering as a symbol
	// wider than its own segment.
	const scale = Math.min(1, (length * 0.7) / (2 * symbol.halfCm));
	// Symbol frame to canvas: x runs along the segment from its centre, y
	// across it, both in cm, matching the atlas.
	const at = (x: number, y: number): TikzCoordinate => ({
		x: mid.x + (ux * x - uy * y) * scale,
		y: mid.y + (uy * x + ux * y) * scale,
	});

	const primitives: ScenePrimitive[] = [
		{ kind: 'segment', a: pen, b: at(-symbol.halfCm, 0) },
		{ kind: 'segment', a: at(symbol.halfCm, 0), b: point },
	];
	for (const line of symbol.polylines) {
		for (let index = 1; index < line.length; index++) {
			primitives.push({
				kind: 'segment',
				a: at(line[index - 1][0], line[index - 1][1]),
				b: at(line[index][0], line[index][1]),
			});
		}
	}
	for (const [cx, cy, radius] of symbol.circles ?? []) {
		// A true circle, not the flattened polygon the atlas generator found,
		// so it stays smooth however far the user zooms in.
		primitives.push({
			kind: 'circle',
			center: at(cx, cy),
			rx: radius * scale,
			ry: radius * scale,
		});
	}
	const letters = CIRCUIT_COMPONENTS_BY_ID[glyph]?.letters ?? [];
	(symbol.texts ?? []).forEach(([tx, ty], index) => {
		const text = letters[index];
		if (text !== undefined) {
			primitives.push({ kind: 'nodeMark', at: at(tx, ty), text });
		}
	});
	return primitives;
}

/**
 * Wireframe glyph for a circuitikz node shape placed at a point — a ground, a
 * supply rail, a junction dot, a transistor.
 *
 * The geometry is the compiled symbol's, in its own frame, where the origin is
 * the point a wire attaches to: a ground hangs below it and `vcc` rises above
 * it, which is why the atlas keeps the origin rather than centring the body.
 */
export function circuitNodeGlyphPrimitives(shape: string, at: TikzCoordinate): ScenePrimitive[] {
	const symbol = CIRCUIT_SYMBOL_ATLAS[NODE_GLYPHS[shape] ?? ''];
	if (!symbol) {
		// An uncatalogued shape still marks its point, so the object is
		// visible and selectable rather than silently absent.
		return [{ kind: 'circle', center: at, rx: 0.06, ry: 0.06 }];
	}
	const primitives: ScenePrimitive[] = [];
	for (const line of symbol.polylines) {
		for (let index = 1; index < line.length; index++) {
			primitives.push({
				kind: 'segment',
				a: { x: at.x + line[index - 1][0], y: at.y + line[index - 1][1] },
				b: { x: at.x + line[index][0], y: at.y + line[index][1] },
			});
		}
	}
	for (const [cx, cy, radius] of symbol.circles ?? []) {
		primitives.push({
			kind: 'circle',
			center: { x: at.x + cx, y: at.y + cy },
			rx: radius,
			ry: radius,
		});
	}
	return primitives;
}

function isFilledObject(object: SceneObject): boolean {
	if (object.type === 'locked') {
		return false;
	}
	if (object.type === 'path' && commandFills(object.command)) {
		return true;
	}
	const options = object.type === 'path' || object.type === 'node' ? object.options : '';
	return /(?:^|[,\s])fill\s*(?:=|,|$)/.test(options);
}

/**
 * How an object's own coordinates reach the canvas: the picture's transform,
 * then any `scope` frames it sits inside.
 *
 * Everything that maps between source and display goes through here, so a
 * scoped statement is drawn, hit-tested, dragged and patched in the frame it
 * was written in rather than the picture's.
 */
export function objectTransform(
	object: SceneObject,
	picture: ScenePicture,
): PictureTransform {
	return object.scopeTransform
		? composeTransforms(picture.transform, object.scopeTransform)
		: picture.transform;
}

function resolvePathGeometry(
	object: ScenePathObject,
	picture: ScenePicture,
): { primitives: ScenePrimitive[]; handles: ObjectHandle[] } {
	const base = objectTransform(object, picture);
	// A statement-level `shift={(x,y)}` option translates the whole path
	// inside the picture's coordinate system.
	const transform = object.optionShift
		? composeTransforms(base, {
			a: 1, b: 0, c: 0, d: 1,
			tx: object.optionShift.x, ty: object.optionShift.y,
		})
		: base;
	// Built in source coordinates; mapped through the picture transform at
	// the end so rotation/slant handling lives in one place.
	const primitives: ScenePrimitive[] = [];
	const handles: ObjectHandle[] = [];

	let pen: TikzCoordinate | null = null;
	let subpathStart: TikzCoordinate | null = null;
	let pendingOp:
		| { kind: 'lineTo' | 'hvTo' | 'vhTo' | 'rectangleTo' | 'gridTo' }
		| { kind: 'toOp'; component: string | null; bendDeg: number | null }
		| { kind: 'curveTo'; c1: CoordinateToken; c2: CoordinateToken | null }
		| null = null;

	const pushHandle = (
		kind: ObjectHandle['kind'],
		posCm: TikzCoordinate,
		elementIndex: number,
		token: ObjectHandle['token'],
	) => {
		handles.push({
			id: `${object.id}:${elementIndex}:${token}`,
			kind,
			posCm: applyToPoint(transform, posCm),
			elementIndex,
			token,
		});
	};

	for (let index = 0; index < object.elements.length; index++) {
		const element = object.elements[index];
		switch (element.kind) {
			case 'coord': {
				const point = element.coord.resolved;
				pushHandle('vertex', point, index, 'coord');
				if (pen && pendingOp) {
					switch (pendingOp.kind) {
						case 'lineTo':
							primitives.push({ kind: 'segment', a: pen, b: point });
							break;
						case 'hvTo': {
							const corner = { x: point.x, y: pen.y };
							primitives.push({ kind: 'segment', a: pen, b: corner });
							primitives.push({ kind: 'segment', a: corner, b: point });
							break;
						}
						case 'vhTo': {
							const corner = { x: pen.x, y: point.y };
							primitives.push({ kind: 'segment', a: pen, b: corner });
							primitives.push({ kind: 'segment', a: corner, b: point });
							break;
						}
						case 'rectangleTo':
							primitives.push({ kind: 'rect', a: pen, b: point });
							break;
						case 'gridTo':
							primitives.push({ kind: 'grid', a: pen, b: point });
							break;
						case 'toOp':
							// A bend and a component are mutually exclusive in
							// practice; the bend wins, since a curved lead-in
							// to a symbol is not something circuitikz draws.
							if (pendingOp.bendDeg !== null) {
								primitives.push(bendPrimitive(pen, point, pendingOp.bendDeg));
							} else {
								primitives.push(
									...toSegmentPrimitives(pen, point, pendingOp.component),
								);
							}
							break;
						case 'curveTo': {
							const c1 = pendingOp.c1.resolved;
							const c2 = pendingOp.c2 ? pendingOp.c2.resolved : c1;
							primitives.push({ kind: 'bezier', a: pen, c1, c2, b: point });
							break;
						}
					}
					pendingOp = null;
				} else {
					subpathStart = point;
				}
				if (element.coord.prefix !== '+') {
					pen = point;
				}
				if (!subpathStart) {
					subpathStart = point;
				}
				break;
			}
			case 'lineTo':
			case 'hvTo':
			case 'vhTo':
			case 'rectangleTo':
				pendingOp = { kind: element.kind };
				break;
			case 'gridTo':
				pendingOp = { kind: 'gridTo' };
				break;
			case 'toOp':
				pendingOp = {
					kind: 'toOp',
					component: circuitBipoleName(element.options),
					bendDeg: toBendAngle(element.options),
				};
				break;
			case 'curveTo': {
				pendingOp = { kind: 'curveTo', c1: element.c1, c2: element.c2 };
				pushHandle('control', element.c1.resolved, index, 'c1');
				if (element.c2) {
					pushHandle('control', element.c2.resolved, index, 'c2');
				}
				break;
			}
			case 'circle': {
				if (!pen) {
					break;
				}
				const rx = element.radius.cm;
				const ry = element.yRadius ? element.yRadius.cm : element.radius.cm;
				primitives.push({ kind: 'circle', center: pen, rx, ry });
				pushHandle('radius', { x: pen.x + rx, y: pen.y }, index, 'radius');
				break;
			}
			case 'arc': {
				if (!pen) {
					break;
				}
				const radius = element.radius.cm;
				const startRad = (element.startAngle.value * Math.PI) / 180;
				const endRad = (element.endAngle.value * Math.PI) / 180;
				const center: TikzCoordinate = {
					x: pen.x - radius * Math.cos(startRad),
					y: pen.y - radius * Math.sin(startRad),
				};
				primitives.push({
					kind: 'arc',
					center,
					radius,
					startDeg: element.startAngle.value,
					endDeg: element.endAngle.value,
				});
				pen = {
					x: center.x + radius * Math.cos(endRad),
					y: center.y + radius * Math.sin(endRad),
				};
				break;
			}
			case 'cycle': {
				if (pen && subpathStart) {
					primitives.push({ kind: 'segment', a: pen, b: subpathStart });
				}
				break;
			}
			case 'plot': {
				const compiled = compileFunction(element.expr, { tikz: true });
				if (!compiled) {
					break;
				}
				const domain = object.plotDomain ?? { from: -5, to: 5 };
				const samples = Math.min(Math.max(object.plotSamples ?? 25, 2), 160);
				let previous: TikzCoordinate | null = null;
				for (let step = 0; step <= samples; step++) {
					const x = domain.from + ((domain.to - domain.from) * step) / samples;
					let y: number;
					try {
						y = compiled.evaluate(x);
					} catch {
						y = Number.NaN;
					}
					if (!Number.isFinite(y) || Math.abs(y) > 1000) {
						previous = null;
						continue;
					}
					const point = { x, y };
					if (previous) {
						primitives.push({ kind: 'segment', a: previous, b: point });
					}
					previous = point;
					pen = point;
				}
				break;
			}
			case 'raw':
				break;
		}
	}

	return {
		primitives: primitives.flatMap(primitive => transformPrimitive(transform, primitive)),
		handles,
	};
}

/**
 * The circuitikz shape a node's options name, if any.
 *
 * `\node[ground] at (0,0) {};` has no text, so without this the wireframe drew
 * an empty mark for it — the symbol the editor had just placed was invisible
 * until the diagram was compiled, which on mobile is never (the underlay needs
 * the LuaLaTeX calibration bbox, and TikZJax does not emit one).
 */
export function circuitNodeShape(options: string): string | null {
	for (const option of options.split(',')) {
		const token = option.trim();
		if (token in NODE_GLYPHS) {
			return token;
		}
	}
	return null;
}

function resolveNodeGeometry(
	object: SceneNodeObject,
	picture: ScenePicture,
): { primitives: ScenePrimitive[]; handles: ObjectHandle[] } {
	const at = applyToPoint(objectTransform(object, picture), object.at.resolved);
	const shape = circuitNodeShape(object.options);
	const primitives: ScenePrimitive[] = shape
		// The glyph is in the symbol's own frame, in cm, so it is placed at the
		// transformed point rather than transformed itself: the picture's scale
		// does not change the size circuitikz draws a ground at.
		? circuitNodeGlyphPrimitives(shape, at)
		: [];
	// A component may still be labelled, and the label is the node's text.
	if (!shape || object.text) {
		primitives.push({ kind: 'nodeMark', at, text: object.text });
	}
	return {
		primitives,
		handles: [{
			id: `${object.id}:-1:at`,
			kind: 'vertex',
			posCm: at,
			elementIndex: -1,
			token: 'at',
		}],
	};
}

const BOUNDS_SAMPLES = 8;

function primitiveBoundsInto(
	primitive: ScenePrimitive,
	include: (point: TikzCoordinate, pad?: number) => void,
): void {
	switch (primitive.kind) {
		case 'segment':
			include(primitive.a);
			include(primitive.b);
			break;
		case 'bezier':
			// Sample the curve itself: the control-point hull can extend far
			// beyond what is visible, which made box selection feel wrong.
			include(primitive.a);
			include(primitive.b);
			for (let step = 1; step < BOUNDS_SAMPLES; step++) {
				include(bezierPoint(
					step / BOUNDS_SAMPLES,
					primitive.a, primitive.c1, primitive.c2, primitive.b,
				));
			}
			break;
		case 'rect':
		case 'grid':
			include(primitive.a);
			include(primitive.b);
			break;
		case 'circle':
			include(primitive.center, Math.max(primitive.rx, primitive.ry));
			break;
		case 'arc': {
			// Sample the swept range only, not the whole circle.
			const startRad = (primitive.startDeg * Math.PI) / 180;
			const endRad = (primitive.endDeg * Math.PI) / 180;
			for (let step = 0; step <= BOUNDS_SAMPLES; step++) {
				const angle = startRad + ((endRad - startRad) * step) / BOUNDS_SAMPLES;
				include({
					x: primitive.center.x + primitive.radius * Math.cos(angle),
					y: primitive.center.y + primitive.radius * Math.sin(angle),
				});
			}
			break;
		}
		case 'nodeMark':
			include(primitive.at, 0.4);
			break;
	}
}

export function resolveObjectGeometry(
	object: SceneObject,
	picture: ScenePicture,
): ObjectGeometry {
	let resolved: { primitives: ScenePrimitive[]; handles: ObjectHandle[] };
	if (object.type === 'path') {
		resolved = resolvePathGeometry(object, picture);
	} else if (object.type === 'node') {
		resolved = resolveNodeGeometry(object, picture);
	} else {
		resolved = { primitives: [], handles: [] };
	}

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
	for (const primitive of resolved.primitives) {
		primitiveBoundsInto(primitive, include);
	}

	return {
		object,
		primitives: resolved.primitives,
		handles: resolved.handles,
		filled: isFilledObject(object),
		bounds: Number.isFinite(minX) ? { minX, minY, maxX, maxY } : null,
	};
}

export function resolveSceneGeometry(scene: TikzScene): ObjectGeometry[] {
	return scene.objects.map(object =>
		resolveObjectGeometry(object, scene.pictures[object.pictureIndex]));
}

/** Rebuild a geometry with substitute primitives (locked-object ghosts). */
export function withGhostPrimitives(
	geometry: ObjectGeometry,
	primitives: ScenePrimitive[],
): ObjectGeometry {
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
	for (const primitive of primitives) {
		primitiveBoundsInto(primitive, include);
	}
	return {
		...geometry,
		primitives,
		bounds: Number.isFinite(minX) ? { minX, minY, maxX, maxY } : null,
	};
}

/* -------------------------------------------------------------------------- */
/* distances and hit testing                                                   */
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

function bezierPoint(
	t: number,
	a: TikzCoordinate,
	c1: TikzCoordinate,
	c2: TikzCoordinate,
	b: TikzCoordinate,
): TikzCoordinate {
	const mt = 1 - t;
	return {
		x: mt * mt * mt * a.x + 3 * mt * mt * t * c1.x + 3 * mt * t * t * c2.x + t * t * t * b.x,
		y: mt * mt * mt * a.y + 3 * mt * mt * t * c1.y + 3 * mt * t * t * c2.y + t * t * t * b.y,
	};
}

const CURVE_SAMPLES = 24;

function distanceToPrimitive(
	point: TikzCoordinate,
	primitive: ScenePrimitive,
	filled: boolean,
): number {
	switch (primitive.kind) {
		case 'segment':
			return distanceToSegment(point, primitive.a, primitive.b);
		case 'bezier': {
			let best = Number.POSITIVE_INFINITY;
			let previous = primitive.a;
			for (let step = 1; step <= CURVE_SAMPLES; step++) {
				const next = bezierPoint(step / CURVE_SAMPLES, primitive.a, primitive.c1, primitive.c2, primitive.b);
				best = Math.min(best, distanceToSegment(point, previous, next));
				previous = next;
			}
			return best;
		}
		case 'rect':
		case 'grid': {
			const minX = Math.min(primitive.a.x, primitive.b.x);
			const maxX = Math.max(primitive.a.x, primitive.b.x);
			const minY = Math.min(primitive.a.y, primitive.b.y);
			const maxY = Math.max(primitive.a.y, primitive.b.y);
			const outside = Math.hypot(
				Math.max(minX - point.x, 0, point.x - maxX),
				Math.max(minY - point.y, 0, point.y - maxY),
			);
			if (filled || outside > 0) {
				return outside;
			}
			return Math.min(point.x - minX, maxX - point.x, point.y - minY, maxY - point.y);
		}
		case 'circle': {
			const rx = Math.max(primitive.rx, 1e-6);
			const ry = Math.max(primitive.ry, 1e-6);
			// Scaled-space approximation: exact for circles, close for ellipses.
			const nx = (point.x - primitive.center.x) / rx;
			const ny = (point.y - primitive.center.y) / ry;
			const radial = Math.sqrt(nx * nx + ny * ny);
			const meanRadius = (rx + ry) / 2;
			if (filled) {
				return Math.max(0, (radial - 1) * meanRadius);
			}
			return Math.abs(radial - 1) * meanRadius;
		}
		case 'arc': {
			let best = Number.POSITIVE_INFINITY;
			const startRad = (primitive.startDeg * Math.PI) / 180;
			const endRad = (primitive.endDeg * Math.PI) / 180;
			let previous: TikzCoordinate | null = null;
			for (let step = 0; step <= CURVE_SAMPLES; step++) {
				const angle = startRad + ((endRad - startRad) * step) / CURVE_SAMPLES;
				const next = {
					x: primitive.center.x + primitive.radius * Math.cos(angle),
					y: primitive.center.y + primitive.radius * Math.sin(angle),
				};
				if (previous) {
					best = Math.min(best, distanceToSegment(point, previous, next));
				}
				previous = next;
			}
			return best;
		}
		case 'nodeMark': {
			const halfWidth = Math.max(0.35, primitive.text.length * 0.09);
			const dx = Math.max(Math.abs(point.x - primitive.at.x) - halfWidth, 0);
			const dy = Math.max(Math.abs(point.y - primitive.at.y) - 0.3, 0);
			return Math.hypot(dx, dy);
		}
	}
}

export function distanceToObject(point: TikzCoordinate, geometry: ObjectGeometry): number {
	let best = Number.POSITIVE_INFINITY;
	for (const primitive of geometry.primitives) {
		best = Math.min(best, distanceToPrimitive(point, primitive, geometry.filled));
		if (best === 0) {
			return 0;
		}
	}
	return best;
}

/**
 * Object under the pointer: the *nearest* object within `toleranceCm`, with a
 * bias toward later statements (they paint on top in TikZ) when distances are
 * comparable. Pure topmost-first-within-tolerance selected an object half the
 * tolerance away over one the pointer was touching.
 */
export function hitTestScene(
	geometries: readonly ObjectGeometry[],
	point: TikzCoordinate,
	toleranceCm: number,
	options: { includeLocked?: boolean } = {},
): ObjectGeometry | null {
	let best: ObjectGeometry | null = null;
	let bestDistance = Number.POSITIVE_INFINITY;
	const topmostBias = toleranceCm * 0.35;
	for (let index = geometries.length - 1; index >= 0; index--) {
		const geometry = geometries[index];
		if (geometry.object.type === 'locked' && !options.includeLocked) {
			continue;
		}
		const distance = distanceToObject(point, geometry);
		if (distance > toleranceCm) {
			continue;
		}
		// A lower object must beat the current winner by a clear margin.
		if (distance + topmostBias < bestDistance) {
			best = geometry;
			bestDistance = distance;
		}
		if (bestDistance === 0) {
			break;
		}
	}
	return best;
}

/** True when the horizontal ray from `point` toward +x crosses segment a–b. */
function rayCrossesEdge(point: TikzCoordinate, a: TikzCoordinate, b: TikzCoordinate): boolean {
	if ((a.y > point.y) === (b.y > point.y)) {
		return false;
	}
	const t = (point.y - a.y) / (b.y - a.y);
	return a.x + t * (b.x - a.x) > point.x;
}

/**
 * True when `point` lies inside the object's closed area: inside a rect/grid
 * box, inside a circle/ellipse, or — for paths ending in `cycle` — inside the
 * outline by even-odd ray casting. Open strokes have no inside.
 */
export function pointInsideGeometry(point: TikzCoordinate, geometry: ObjectGeometry): boolean {
	const bounds = geometry.bounds;
	if (
		!bounds
		|| point.x < bounds.minX || point.x > bounds.maxX
		|| point.y < bounds.minY || point.y > bounds.maxY
	) {
		return false;
	}
	for (const primitive of geometry.primitives) {
		if (primitive.kind === 'rect' || primitive.kind === 'grid') {
			if (
				point.x >= Math.min(primitive.a.x, primitive.b.x)
				&& point.x <= Math.max(primitive.a.x, primitive.b.x)
				&& point.y >= Math.min(primitive.a.y, primitive.b.y)
				&& point.y <= Math.max(primitive.a.y, primitive.b.y)
			) {
				return true;
			}
		} else if (primitive.kind === 'circle') {
			const nx = (point.x - primitive.center.x) / Math.max(primitive.rx, 1e-6);
			const ny = (point.y - primitive.center.y) / Math.max(primitive.ry, 1e-6);
			if (nx * nx + ny * ny <= 1) {
				return true;
			}
		}
	}
	const object = geometry.object;
	if (object.type !== 'path' || !object.elements.some(element => element.kind === 'cycle')) {
		return false;
	}
	let crossings = 0;
	for (const primitive of geometry.primitives) {
		if (primitive.kind === 'segment') {
			if (rayCrossesEdge(point, primitive.a, primitive.b)) {
				crossings++;
			}
		} else if (primitive.kind === 'bezier') {
			let previous = primitive.a;
			for (let step = 1; step <= CURVE_SAMPLES; step++) {
				const next = bezierPoint(step / CURVE_SAMPLES, primitive.a, primitive.c1, primitive.c2, primitive.b);
				if (rayCrossesEdge(point, previous, next)) {
					crossings++;
				}
				previous = next;
			}
		}
	}
	return crossings % 2 === 1;
}

/**
 * Object whose closed area contains `point`, preferring the smallest one so
 * nested shapes resolve to the innermost. Complements {@link hitTestScene}:
 * stroke proximity wins first; this catches clicks in a shape's hollow
 * interior, which users read as "on the object".
 */
export function containmentHit(
	geometries: readonly ObjectGeometry[],
	point: TikzCoordinate,
	options: { includeLocked?: boolean } = {},
): ObjectGeometry | null {
	let best: ObjectGeometry | null = null;
	let bestArea = Number.POSITIVE_INFINITY;
	for (const geometry of geometries) {
		if (geometry.object.type === 'locked' && !options.includeLocked) {
			continue;
		}
		if (!geometry.bounds || !pointInsideGeometry(point, geometry)) {
			continue;
		}
		const area = (geometry.bounds.maxX - geometry.bounds.minX)
			* (geometry.bounds.maxY - geometry.bounds.minY);
		if (area < bestArea) {
			bestArea = area;
			best = geometry;
		}
	}
	return best;
}

export interface HitCandidates {
	/** Objects whose stroke is within tolerance, best match first. */
	stroke: ObjectGeometry[];
	/** Objects whose closed interior contains the point, innermost first. */
	contained: ObjectGeometry[];
}

/**
 * Every object under the pointer, ranked: stroke hits by distance with a
 * topmost bias (as in {@link hitTestScene}), then interior containment hits
 * by area. Repeated taps can walk this list to reach objects buried under
 * others — without it, stacked objects are unselectable by pointer.
 */
export function hitTestCandidates(
	geometries: readonly ObjectGeometry[],
	point: TikzCoordinate,
	toleranceCm: number,
	options: { includeLocked?: boolean } = {},
): HitCandidates {
	const topmostBias = toleranceCm * 0.35;
	const strokes: Array<{ geometry: ObjectGeometry; distance: number; index: number }> = [];
	for (let index = 0; index < geometries.length; index++) {
		const geometry = geometries[index];
		if (geometry.object.type === 'locked' && !options.includeLocked) {
			continue;
		}
		const distance = distanceToObject(point, geometry);
		if (distance <= toleranceCm) {
			strokes.push({ geometry, distance, index });
		}
	}
	strokes.sort((a, b) => (Math.abs(a.distance - b.distance) < topmostBias
		? b.index - a.index
		: a.distance - b.distance));
	const seen = new Set(strokes.map(entry => entry.geometry.object.id));

	const contained: Array<{ geometry: ObjectGeometry; area: number }> = [];
	for (const geometry of geometries) {
		if (geometry.object.type === 'locked' && !options.includeLocked) {
			continue;
		}
		if (seen.has(geometry.object.id) || !geometry.bounds) {
			continue;
		}
		if (pointInsideGeometry(point, geometry)) {
			contained.push({
				geometry,
				area: (geometry.bounds.maxX - geometry.bounds.minX)
					* (geometry.bounds.maxY - geometry.bounds.minY),
			});
		}
	}
	contained.sort((a, b) => a.area - b.area);

	return {
		stroke: strokes.map(entry => entry.geometry),
		contained: contained.map(entry => entry.geometry),
	};
}

/** Handle within `toleranceCm` of `point`, preferring vertices over controls. */
export function hitTestHandles(
	handles: readonly ObjectHandle[],
	point: TikzCoordinate,
	toleranceCm: number,
): ObjectHandle | null {
	let best: ObjectHandle | null = null;
	let bestDistance = Number.POSITIVE_INFINITY;
	for (const handle of handles) {
		const distance = Math.hypot(point.x - handle.posCm.x, point.y - handle.posCm.y);
		if (distance > toleranceCm) {
			continue;
		}
		const biased = handle.kind === 'control' ? distance + 0.01 : distance;
		if (biased < bestDistance) {
			bestDistance = biased;
			best = handle;
		}
	}
	return best;
}

/** Snap candidates (endpoints and centers) from every editable object. */
/**
 * Every component terminal in the scene, in picture space, with the reference
 * that names it.
 *
 * Only named nodes count: `(Q1.gate)` needs a `Q1`, and a node the user never
 * named cannot be referred to. A single-terminal shape — a ground, a supply
 * rail, a junction dot — contributes its own origin, referenced as plain
 * `(Q1)`, since that is the one point a wire can attach to.
 */
export function pinCandidates(
	scene: TikzScene,
	excludeObjectId?: string,
): PinCandidate[] {
	const pins: PinCandidate[] = [];
	for (const object of scene.objects) {
		if (object.type !== 'node' || !object.name || object.id === excludeObjectId) {
			continue;
		}
		const shape = circuitNodeShape(object.options);
		if (!shape) {
			continue;
		}
		const at = applyToPoint(
			objectTransform(object, scene.pictures[object.pictureIndex]),
			object.at.resolved,
		);
		const terminals = NODE_PINS[NODE_GLYPHS[shape] ?? ''];
		if (!terminals?.length) {
			pins.push({ at, ref: { node: object.name, anchor: null } });
			continue;
		}
		for (const [name, dx, dy] of terminals) {
			pins.push({
				at: { x: at.x + dx, y: at.y + dy },
				ref: { node: object.name, anchor: name },
			});
		}
	}
	return pins;
}

export function snapCandidates(
	geometries: readonly ObjectGeometry[],
	excludeObjectId?: string,
): TikzCoordinate[] {
	const candidates: TikzCoordinate[] = [];
	for (const geometry of geometries) {
		if (geometry.object.id === excludeObjectId || geometry.object.type === 'locked') {
			continue;
		}
		for (const handle of geometry.handles) {
			if (handle.kind !== 'control') {
				candidates.push(handle.posCm);
			}
		}
		for (const primitive of geometry.primitives) {
			if (primitive.kind === 'circle') {
				candidates.push(primitive.center);
			} else if (primitive.kind === 'rect') {
				candidates.push({
					x: (primitive.a.x + primitive.b.x) / 2,
					y: (primitive.a.y + primitive.b.y) / 2,
				});
			}
		}
	}
	return candidates;
}

/**
 * Approximate display geometry for locked statements, keyed by object id.
 * Reuses the hover-highlight geometry map so locked `\draw`s still show a
 * ghost outline; statements the shallow parser cannot model simply get none
 * (they remain visible in the authoritative compiled preview).
 */
export function resolveLockedGhosts(scene: TikzScene): Map<string, ScenePrimitive[]> {
	const ghosts = new Map<string, ScenePrimitive[]>();
	const locked = scene.objects.filter(object => object.type === 'locked');
	if (!locked.length) {
		return ghosts;
	}

	const lineStarts = [0];
	for (let index = 0; index < scene.source.length; index++) {
		if (scene.source[index] === '\n') {
			lineStarts.push(index + 1);
		}
	}
	const lineOf = (offset: number): number => {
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
	};

	const map = buildTikzGeometryMap(scene.source);
	for (const object of locked) {
		const startLine = lineOf(object.span.from);
		const endLine = lineOf(Math.max(object.span.from, object.span.to - 1));
		const primitives: ScenePrimitive[] = [];
		for (const statement of map.statements) {
			if (statement.endLine < startLine || statement.startLine > endLine) {
				continue;
			}
			for (const shape of statement.shapes) {
				switch (shape.kind) {
					case 'point':
						primitives.push({ kind: 'circle', center: shape.at, rx: 0.08, ry: 0.08 });
						break;
					case 'segment':
						primitives.push({ kind: 'segment', a: shape.a, b: shape.b });
						break;
					case 'rect':
						primitives.push({ kind: 'rect', a: shape.a, b: shape.b });
						break;
					case 'circle':
						primitives.push({
							kind: 'circle',
							center: shape.center,
							rx: shape.radius,
							ry: shape.radius,
						});
						break;
				}
			}
		}
		if (primitives.length) {
			ghosts.set(object.id, primitives);
		}
	}
	return ghosts;
}

/** Union bounds of all objects, or null when the scene draws nothing. */
export function sceneBounds(
	geometries: readonly ObjectGeometry[],
): { minX: number; minY: number; maxX: number; maxY: number } | null {
	let minX = Number.POSITIVE_INFINITY;
	let minY = Number.POSITIVE_INFINITY;
	let maxX = Number.NEGATIVE_INFINITY;
	let maxY = Number.NEGATIVE_INFINITY;
	for (const geometry of geometries) {
		if (!geometry.bounds) {
			continue;
		}
		minX = Math.min(minX, geometry.bounds.minX);
		minY = Math.min(minY, geometry.bounds.minY);
		maxX = Math.max(maxX, geometry.bounds.maxX);
		maxY = Math.max(maxY, geometry.bounds.maxY);
	}
	return Number.isFinite(minX) ? { minX, minY, maxX, maxY } : null;
}
