import type { TikzCoordinate } from '../utils/coordinatePick';

/**
 * Shared model for the visual TikZ editor: a parsed "scene" describing the
 * editable objects of a fence body, plus the exact source spans each object
 * occupies so edits can be written back as minimal patches.
 *
 * The model is deliberately conservative. A statement only becomes editable
 * when every coordinate is an explicit numeric pair (absolute, `+`, or `++`)
 * and every path operator is one this editor understands. Everything else is
 * kept as a locked object: preserved byte-for-byte in the source, rendered by
 * the authoritative LuaTikZ pipeline, and shown as a non-editable ghost.
 */

export type FloatingPreviewMode = 'preview' | 'edit';

/** Character offsets into the fence body (end-exclusive). */
export interface SourceSpan {
	from: number;
	to: number;
}

export type CoordinatePrefix = '' | '+' | '++';

/** One `(x, y)` token, optionally prefixed with `+`/`++`. */
/**
 * A reference to another object's position: `(Q1)` is a node's origin,
 * `(Q1.gate)` one of its named terminals.
 *
 * This is how a wire stays attached to a component. The editor writes it when
 * an endpoint is dropped on a pin, and circuitikz resolves it at compile time,
 * so moving the transistor moves the wire with it.
 */
export interface CoordinateRef {
	/** The referenced node's name, as written. */
	node: string;
	/** Anchor name, or null for the node's own origin. */
	anchor: string | null;
}

/**
 * A point that may name a terminal instead of a position.
 *
 * Structurally a {@link TikzCoordinate}, so every geometry, hit-test and
 * preview path treats it as the plain point it resolves to; only the writer
 * looks at `ref`, and writes `(Q1.gate)` in place of the numbers. That is why
 * the editor can carry an anchor from the pointer all the way to the source
 * without threading a second type through the drawing code.
 */
export type AnchoredPoint = TikzCoordinate & { ref?: CoordinateRef };

/**
 * A coordinate written as `(angle:radius)` rather than `(x, y)`.
 *
 * The token still carries the cartesian equivalent in `x`/`y`, so geometry,
 * snapping and hit testing never learn about polar form; only the writer
 * does, and it writes the same form back — converting a dragged `(30:2)` into
 * numbers would throw away the reason it was written that way.
 */
export interface PolarForm {
	/** Length unit as written (`cm`, `pt`, or empty for the xy unit vector). */
	unit: string;
}

export interface CoordinateToken {
	/** Span of the parenthesised pair, excluding any prefix. */
	span: SourceSpan;
	/** Span covering the `+`/`++` prefix; zero-length when absolute. */
	prefixSpan: SourceSpan;
	prefix: CoordinatePrefix;
	/**
	 * Raw values exactly as written (pre picture-scale). For a `ref` token
	 * these are the resolved offset, filled in once the referenced node is
	 * known — there are no numbers in the source to read.
	 */
	x: number;
	y: number;
	/** Set when the coordinate names another object instead of a position. */
	ref?: CoordinateRef;
	/** Set when the source wrote this point as `(angle:radius)`. */
	polar?: PolarForm;
	/** Absolute position after resolving `+`/`++` chains (pre picture-scale). */
	resolved: TikzCoordinate;
}

/** A numeric length literal with its unit preserved (`1`, `2.5cm`, `4pt`). */
export interface LengthToken {
	/** Span of the numeric literal only, so patches keep the unit text. */
	valueSpan: SourceSpan;
	value: number;
	unit: string;
	cm: number;
}

/** A numeric literal without a unit (angles). */
export interface NumberToken {
	valueSpan: SourceSpan;
	value: number;
}

export type PathElement =
	| { kind: 'coord'; coord: CoordinateToken }
	| { kind: 'lineTo' }
	| { kind: 'hvTo' }
	| { kind: 'vhTo' }
	/** `to` segment, including circuitikz bipoles (`to[R]`): the options are
	 * preserved verbatim and the canvas approximates a straight segment (the
	 * compiled underlay shows the real component/bend). `options` is the inner
	 * text of `optionsSpan`, kept for component recognition. */
	| { kind: 'toOp'; span: SourceSpan; optionsSpan: SourceSpan | null; options: string }
	| { kind: 'curveTo'; c1: CoordinateToken; c2: CoordinateToken | null }
	| { kind: 'rectangleTo' }
	| { kind: 'gridTo'; optionsSpan: SourceSpan | null }
	| {
		kind: 'circle';
		radius: LengthToken;
		/** Present for `ellipse` (or two-radius legacy form). */
		yRadius: LengthToken | null;
		span: SourceSpan;
	}
	| {
		kind: 'arc';
		startAngle: NumberToken;
		endAngle: NumberToken;
		radius: LengthToken;
		span: SourceSpan;
	}
	| { kind: 'cycle' }
	/** Native `plot (\x, {expr})` with a pgfmath expression this editor can
	 * evaluate; domain/samples come from the statement options. */
	| { kind: 'plot'; expr: string; exprSpan: SourceSpan; span: SourceSpan }
	/** Anything preserved verbatim inside an otherwise editable path (inline nodes). */
	| { kind: 'raw'; span: SourceSpan };

export interface SceneObjectBase {
	/** Positional id, stable for a given parse: `p<picture>:s<index>`. */
	id: string;
	pictureIndex: number;
	/** Span of the whole statement, including the trailing `;`. */
	span: SourceSpan;
	/**
	 * Composed transform of the `scope` environments around this statement,
	 * in the picture's coordinate system; absent when there are none.
	 *
	 * Kept beside the object rather than folded into the picture, because a
	 * scope changes where a statement *draws* without changing the numbers it
	 * is written with. An edit still patches coordinates in the scope's own
	 * frame, which is what the source says.
	 */
	scopeTransform?: PictureTransform;
}

export interface ScenePathObject extends SceneObjectBase {
	type: 'path';
	command: string;
	/** Inner text of the leading `[...]`; null when there is none. */
	optionsSpan: SourceSpan | null;
	options: string;
	/** `domain=a:b` from the options — the plot evaluation range. */
	plotDomain: { from: number; to: number } | null;
	/** `samples=n` from the options. */
	plotSamples: number | null;
	/** Statement-level `shift={(x,y)}` option; applied to all geometry and
	 * rewritten (instead of coordinate tokens) when dragging a plot. */
	optionShift: { x: number; y: number } | null;
	elements: PathElement[];
}

export interface SceneNodeObject extends SceneObjectBase {
	type: 'node';
	command: 'node' | 'coordinate';
	optionsSpan: SourceSpan | null;
	options: string;
	name: string | null;
	at: CoordinateToken;
	/** Inner text of the `{...}` body; null for `\coordinate`. */
	textSpan: SourceSpan | null;
	text: string;
}

export interface SceneLockedObject extends SceneObjectBase {
	type: 'locked';
	/** Human-readable reason the statement is not visually editable. */
	reason: string;
	/** Statement command when known (`draw`, `foreach`, …). */
	command: string | null;
}

export type SceneObject = ScenePathObject | SceneNodeObject | SceneLockedObject;

/**
 * Affine picture transform: display = [[a, c], [b, d]] · p + (tx, ty), in
 * TikZ cm with Y up. Built by composing the environment's transform options
 * (`scale`, `rotate`, `shift`, …) in their written order.
 */
export interface PictureTransform {
	a: number;
	b: number;
	c: number;
	d: number;
	tx: number;
	ty: number;
}

export interface ScenePicture {
	index: number;
	/** Span of the `\begin{tikzpicture}` token itself (no options). */
	beginSpan: SourceSpan;
	/**
	 * Span of the environment's `[...]` group including the brackets, or
	 * null when it has none. The picture-options panel rewrites exactly this
	 * range (or inserts at `beginSpan.to`), so nothing else in the fence
	 * moves when the picture's defaults change.
	 */
	optionsSpan: SourceSpan | null;
	/** Offset just after `\begin{tikzpicture}` and its options. */
	bodyFrom: number;
	/** Offset of `\end{tikzpicture}` (or source end for implicit pictures). */
	bodyTo: number;
	/** Inner text of the environment options `[...]`. */
	optionsText: string;
	/** Axis scale from `scale`/`xscale`/`yscale` only; geometry uses `transform`. */
	scale: { x: number; y: number };
	/** Full affine mapping from source coordinates to display cm. */
	transform: PictureTransform;
	/**
	 * False when the picture options change the coordinate system in a way
	 * this editor cannot mirror (`cm=`, unit-vector overrides, …); all
	 * contained objects stay source-only.
	 */
	editable: boolean;
	/** The option token that made the picture non-editable, when one did. */
	lockedOption: string | null;
	/** True when the fence body has no tikzpicture environment at all. */
	implicit: boolean;
}

export interface SceneDiagnostic {
	severity: 'info' | 'warning' | 'error';
	message: string;
	span: SourceSpan | null;
}

export interface TikzScene {
	source: string;
	pictures: ScenePicture[];
	objects: SceneObject[];
	diagnostics: SceneDiagnostic[];
}

/** A minimal replacement of one span of the fence body. */
export interface SourcePatch {
	oldSpan: SourceSpan;
	replacement: string;
}

export type EditorToolId =
	| 'select'
	| 'pan'
	| 'line'
	| 'dot'
	| 'arc-line'
	| 'arrow'
	| 'double-arrow'
	| 'arc-arrow'
	| 'path'
	| 'bezier'
	| 'freehand'
	| 'rect'
	| 'rounded-rect'
	| 'triangle'
	| 'circle'
	| 'ellipse'
	| 'arc'
	| 'grid-path'
	| 'diamond'
	| 'polygon'
	| 'star'
	| 'text'
	| 'math'
	| 'plot'
	| 'axes'
	| 'circuit';

export type DashStyle = 'solid' | 'dashed' | 'dotted';

/**
 * Arrow tip shape, written as an arrows.meta spec (`-{Stealth}`) for every
 * value except 'default', which keeps the plain `->` tip.
 */
export type ArrowTipKind =
	| 'default' | 'Stealth' | 'Latex' | 'Triangle' | 'Circle' | 'Square'
	| 'Diamond' | 'Bar' | 'Hooks';

export type ShadingKind = 'vertical' | 'horizontal' | 'radial' | 'ball';

/** A TikZ shading (`top color=`/`bottom color=`, `inner`/`outer`, `ball`). */
export interface ShadingStyle {
	kind: ShadingKind;
	/** Start color: top, left, inner, or the ball color. */
	from: string;
	/** End color: bottom, right, or outer; unused for 'ball'. */
	to: string;
	/** `shading angle` in degrees, when written. */
	angle?: number;
}

/** A fill pattern from the TikZ `patterns` library. */
export interface PatternStyle {
	name: string;
	/** `pattern color`; TikZ defaults to black when absent. */
	color?: string;
}

/** Style attributes the properties panel can read and write. */
export interface ObjectStyle {
	strokeColor?: string;
	fillColor?: string;
	lineWidth?: 'thin' | 'default' | 'thick' | 'very thick';
	dash?: DashStyle;
	arrows?: '' | '->' | '<-' | '<->';
	arrowTip?: ArrowTipKind;
	shading?: ShadingStyle;
	pattern?: PatternStyle;
	/** `opacity=`: both halves at once, TikZ's own shorthand. */
	opacity?: number;
	/** `draw opacity=`: the outline alone. */
	strokeOpacity?: number;
	/** `fill opacity=`: the interior alone. */
	fillOpacity?: number;
	roundedCorners?: boolean;
	anchor?: string;
	fontSize?: '' | 'small' | 'normal' | 'large';
}
