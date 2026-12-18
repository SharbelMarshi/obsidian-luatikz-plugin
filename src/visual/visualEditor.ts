import {
	CATEGORY_NODE_PREFIX,
	CIRCUIT_CATALOG,
	CIRCUIT_CATEGORY_LABELS,
	CIRCUIT_CATEGORY_ORDER,
	type CircuitComponent,
} from './circuitCatalog';
import { DIAGRAM_PALETTE, hsvToRgb, normalizeHex, rgbToHsv } from './colorPalette';
import {
	CAL_MARKER_MAX_RGB,
	CAL_MARKER_MIN_RGB,
	clientPointToTikzCoordinate,
	fillMatchesMarker,
	PT_PER_CM,
	type TikzCoordinate,
} from '../utils/coordinatePick';
import type { TikzBlock, RenderImageResult } from '../core/types';
import { parseTikzScene, insertionPicture, resolveCoordinateChain } from './tikzSceneParser';
import {
	bendPrimitive,
	bendThroughPoint,
	circuitBipoleName,
	containmentHit,
	circuitNodeGlyphPrimitives,
	hitTestCandidates,
	hitTestHandles,
	hitTestScene,
	objectTransform,
	pinCandidates,
	pointInsideGeometry,
	resolveLockedGhosts,
	resolveObjectGeometry,
	resolveSceneGeometry,
	sceneBounds,
	snapCandidates,
	toSegmentPrimitives,
	withGhostPrimitives,
	type ObjectGeometry,
	type ObjectHandle,
	type ScenePrimitive,
} from './sceneGeometry';
import {
	DEFAULT_VIEWPORT_CM,
	fitViewBox,
	formatViewBox,
	matchAspect,
	panViewBox,
	pinchViewBox,
	revealViewBox,
	viewBoxFromCmBounds,
	zoomViewBox,
	type PinchState,
	type ViewBox,
} from './editorViewport';
import {
	buildCompiledUnderlay,
	renderGhostGroup,
	renderGridLayer,
	renderObjectGroup,
	renderSelectionOverlay,
	svgEl,
	cmToPt,
	underlayCalibrationTransform,
	type CompiledUnderlay,
	type RenderContext,
} from './sceneSvg';
import { GestureRouter, type PointerLike } from './pointerGestures';
import { iconEl, type EditorIconName } from './icons';
import { buildHighlightSegments, type HighlightRange } from './tikzHighlight';
import { axisConstrain, snapPoint, snapTranslation, type SnapContext } from './snapping';
import {
	appendFreehandPoint,
	createFreehandDraft,
	freehandPreviewSegments,
	generateFreehandStatement,
	FREEHAND_SMOOTHING_DEFAULT_PX,
	type FreehandDraft,
} from './freehand';
import {
	buildOptionsPrefix,
	coordinateTokenPatch,
	deleteObjectPatches,
	duplicateObjectPatches,
	formatPoint,
	numberTokenPatch,
	generateArc,
	generateCircle,
	generateCircuitComponent,
	generateCurvePath,
	generateEllipse,
	generateGridPath,
	generateCircuitNode,
	generateLine,
	generateNode,
	generatePolyline,
	generateRectangle,
	commandRewritePatches,
	diamondPoints,
	fillModeCommand,
	generateAxis,
	generateBend,
	insertStatementPatches,
	lengthTokenPatch,
	nextNodeName,
	pathBendDeg,
	penPositionsBefore,
	polygonPoints,
	setBendPatches,
	reorderObjectsPatches,
	starPoints,
	styleEditPatches,
	translateObjectPatches,
	translatedStatementText,
} from './tikzWriter';
import { catmullRomToBezier } from './freehand';
import {
	ARROW_TIP_KINDS,
	commandImpliedStyle,
	EDITOR_PATTERN_DECLARATIONS,
	parseOptionStyle,
	PATTERN_NAMES,
	type StyleEdit,
} from './tikzOptions';
import {
	applyPictureOptionEdit,
	formatPictureOptionGroup,
	parsePictureOptions,
	PICTURE_ARROW_TIPS,
	PICTURE_FONT_SIZES,
	PICTURE_LINE_WIDTHS,
	type PictureArrowTip,
	type PictureFontSize,
	type PictureLineWidth,
	type PictureOptionEdit,
} from './pictureOptions';
import {
	alignDirectiveSpan,
	formatAlignDirective,
	parseDiagramAlign,
	type DiagramAlign,
} from '../utils/diagramAlign';

import {
	formatOffsetXDirective,
	formatWidthDirective,
	normalizeDiagramOffsetX,
	normalizeDiagramWidth,
	offsetXDirectiveSpan,
	parseDiagramOffsetX,
	parseDiagramWidth,
	widthDirectiveSpan,
} from '../utils/diagramSize';

/** The five alignment stops, in reading order left → right. */
const DIAGRAM_ALIGN_LABELS: ReadonlyArray<[DiagramAlign, string]> = [
	['left', 'Left'],
	['left-center', 'Left of centre'],
	['center', 'Centered'],
	['right-center', 'Right of centre'],
	['right', 'Right'],
];
import {
	applyColorShade,
	hexToTikzColor,
	rgbToHex,
	splitColorShade,
	tikzColorToRgb,
	clearDocumentColors,
	documentColorEntries,
	missingColorDeclarations,
	setDocumentColorSource,
	XCOLOR_RGB,
} from './tikzColors';
import {
	applyLinear,
	applyToPoint,
	colXScale,
	colYScale,
	invertTransform,
	rotationDeg,
	uniformScale,
} from './pictureTransform';
import { recognizeStroke, type RecognizedShape } from './shapeRecognition';
import { compileFunction, describeFunctionProblem, sampleFunctionRuns } from './functionPlot';
import type {
	AnchoredPoint,
	ArrowTipKind,
	CoordinateRef,
	CoordinateToken,
	EditorToolId,
	ObjectStyle,
	PictureTransform,
	SceneNodeObject,
	SceneObject,
	ScenePathObject,
	ScenePicture,
	ShadingKind,
	SourcePatch,
	TikzScene,
} from './sceneTypes';

/**
 * The expanded Edit-mode surface of the floating preview: a complete visual
 * TikZ editor working against the active fence as its only source of truth.
 *
 * The InlinePreviewManager owns the lifecycle (enter/exit, sizing, compile
 * scheduling, writing patches into the Markdown editor); this class owns the
 * canvas, tools, panels, and all pointer/keyboard interaction. Interaction
 * never triggers a LaTeX compile — the canvas updates immediately from local
 * scene geometry, and the authoritative compiled preview refreshes through
 * the host's existing debounced pipeline after each committed change.
 */

export interface VisualEditorHost {
	/** Current fence body + location; null when the block disappeared. */
	getBlock(): TikzBlock | null;
	/**
	 * Apply patches (computed against `expectedBody`) to the fence as one
	 * undoable transaction. Returns false when the body changed underneath.
	 */
	applyPatches(expectedBody: string, patches: SourcePatch[]): boolean;
	/** Schedule the authoritative debounced recompile. */
	requestCompile(): void;
	/** Leave edit mode (Done). */
	requestExit(): void;
	undo(): void;
	redo(): void;
}

/** How many recently used circuit components the menu keeps. */
const CIRCUIT_RECENTS_MAX = 8;
const CIRCUIT_RECENTS_KEY = 'luatikz:visual-editor:circuit-recents';

interface ToolButtonSpec {
	tool: EditorToolId;
	label: string;
	icon: EditorIconName;
	key?: string;
}

const TOOL_BUTTONS: ToolButtonSpec[] = [
	{ tool: 'select', label: 'Select', icon: 'select', key: 'V' },
	{ tool: 'pan', label: 'Pan', icon: 'pan', key: 'H' },
	{ tool: 'path', label: 'Path', icon: 'path', key: 'P' },
	{ tool: 'bezier', label: 'Bézier', icon: 'bezier', key: 'B' },
	{ tool: 'freehand', label: 'Freehand', icon: 'freehand', key: 'F' },
	{ tool: 'text', label: 'Text node', icon: 'text', key: 'T' },
	{ tool: 'math', label: 'Math node', icon: 'math' },
];

/**
 * Tools that share one toolbar button and expand into a small menu.
 *
 * Line and Arrow each gained variants that belong with them rather than in
 * Shapes: a junction dot is the thing you place *on* a line, and an arc is
 * the same two-point gesture with a bend. The button adopts the active
 * member's icon, and the single-key shortcut still arms the plain one, so
 * the common case costs no extra click.
 */
interface ToolGroupSpec {
	id: string;
	label: string;
	icon: EditorIconName;
	/** The flat tool this group's button is inserted before; null puts it last. */
	before: EditorToolId | null;
	members: ToolButtonSpec[];
}

const TOOL_GROUPS: ToolGroupSpec[] = [
	{
		id: 'line',
		label: 'Line',
		icon: 'line',
		before: 'path',
		members: [
			{ tool: 'line', label: 'Line', icon: 'line', key: 'L' },
			{ tool: 'dot', label: 'Dot (junction)', icon: 'dot' },
			{ tool: 'arc-line', label: 'Arc line', icon: 'arc-line' },
		],
	},
	{
		id: 'arrow',
		label: 'Arrow',
		icon: 'arrow',
		before: 'path',
		members: [
			{ tool: 'arrow', label: 'Arrow', icon: 'arrow', key: 'A' },
			{ tool: 'double-arrow', label: 'Double arrow', icon: 'double-arrow' },
			{ tool: 'arc-arrow', label: 'Arc arrow', icon: 'arc-arrow' },
		],
	},
	{
		// A plot and the axes it is drawn against are two halves of the same
		// job, and the axes were the piece you had to leave the editor and
		// type by hand.
		id: 'plot',
		label: 'Plot',
		icon: 'plot',
		before: null,
		members: [
			{ tool: 'plot', label: 'Function', icon: 'plot' },
			{ tool: 'axes', label: 'Axes', icon: 'axes' },
		],
	},
];

/** Shape tools grouped behind the single Shapes menu button. */
const SHAPE_TOOL_BUTTONS: ToolButtonSpec[] = [
	{ tool: 'rect', label: 'Rectangle', icon: 'rect', key: 'R' },
	{ tool: 'rounded-rect', label: 'Rounded rectangle', icon: 'rounded-rect' },
	{ tool: 'triangle', label: 'Triangle', icon: 'triangle' },
	{ tool: 'circle', label: 'Circle', icon: 'circle', key: 'C' },
	{ tool: 'ellipse', label: 'Ellipse', icon: 'ellipse', key: 'E' },
	{ tool: 'arc', label: 'Arc', icon: 'arc' },
	{ tool: 'diamond', label: 'Diamond', icon: 'diamond' },
	{ tool: 'polygon', label: 'Polygon', icon: 'polygon' },
	{ tool: 'star', label: 'Star', icon: 'star' },
	{ tool: 'grid-path', label: 'Grid path', icon: 'grid-path' },
];


/**
 * Rendered-width presets for the Picture panel. A width the fence already
 * carries but that is not in this list (`420px`, `12cm`) is added to the
 * select at refresh time, so hand-written directives stay visible and
 * selectable instead of silently snapping to the nearest preset.
 */
const PICTURE_WIDTH_PRESETS: ReadonlyArray<[string, string]> = [
	['', 'Natural size'],
	['100%', 'Full width (100%)'],
	['90%', '90%'],
	['75%', '75%'],
	['60%', '60%'],
	['50%', 'Half width (50%)'],
	['40%', '40%'],
	['25%', '25%'],
];

/**
 * Line width of a resistor's zigzag, as a multiple of the path's own width.
 * See {@link VisualEditor.patternLibraryPatches}.
 */
const RESISTOR_THICKNESS = 1;

/**
 * The bipoles drawn as a zigzag: plain, variable, potentiometer,
 * photoresistor and the resistive sensor. `generic` — the European box — is
 * deliberately absent: it has no zigzag to thin.
 */
const RESISTOR_BIPOLE_RE = /\bto\[\s*(?:v|p|ph|s)?R\s*[,=\]]/;

/**
 * The Style panel's two swatch rows: eight base xcolor names, then eight
 * Okabe-Ito palette entries. Sixteen wells, eight to a row.
 *
 * It used to be three stacked bands — the full nine-entry palette, all
 * nineteen xcolor names, and the fence's own colors — which took more
 * vertical room than the rest of the panel put together. The inline picker
 * above reaches every other color exactly, so the rows only have to carry
 * the ones worth one click: neutrals and primaries that need no
 * declaration, and the color-blind-safe set for anything that has to be
 * told apart.
 */
const SWATCH_ROWS: ReadonlyArray<{ name: string; hex: string; title: string }> = [
	...(['black', 'darkgray', 'gray', 'lightgray', 'white', 'red', 'green', 'blue'] as const)
		.map(name => ({ name, hex: rgbToHex(XCOLOR_RGB[name]), title: name })),
	...(['luatikzBlue', 'luatikzSky', 'luatikzGreen', 'luatikzYellow',
		'luatikzOrange', 'luatikzVermilion', 'luatikzPurple', 'luatikzSlate'] as const)
		.map(tex => {
			const color = DIAGRAM_PALETTE.find(entry => entry.tex === tex)!;
			return { name: color.tex, hex: `#${color.hex}`, title: color.label };
		}),
];


const KEY_TO_TOOL: Record<string, EditorToolId> = {
	v: 'select', h: 'pan', l: 'line', a: 'arrow', p: 'path', b: 'bezier',
	f: 'freehand', r: 'rect', c: 'circle', e: 'ellipse', t: 'text',
};

type DragShapeTool =
	| 'line' | 'arrow' | 'double-arrow' | 'axes'
	| 'rect' | 'rounded-rect' | 'triangle' | 'circle'
	| 'ellipse' | 'arc' | 'grid-path' | 'diamond' | 'polygon' | 'star';

/** Default terminal-to-terminal span of a freshly placed circuit bipole. */
const CIRCUIT_SPAN_CM = 2;

type ActiveGesture =
	| { kind: 'shape'; tool: DragShapeTool; start: AnchoredPoint; current: AnchoredPoint; shift: boolean }
	| { kind: 'freehand'; draft: FreehandDraft; recognized: RecognizedShape | null }
	| { kind: 'pen-click' }
	| {
		kind: 'move';
		start: TikzCoordinate;
		delta: { dx: number; dy: number };
		objectIds: string[];
		moved: boolean;
		/** Every object under the pointer at drag start, best match first. */
		candidates: string[];
		/** The candidate that was (or became) selected on pointer-down. */
		hitId: string | null;
		/** True when the hit was already the sole selection — a repeated tap
		 * then cycles to the next candidate underneath. */
		wasSelected: boolean;
	}
	| {
		kind: 'handle';
		objectId: string;
		handle: ObjectHandle;
		current: AnchoredPoint;
		shift: boolean;
		/** True once the pointer has left the handle it grabbed. */
		moved: boolean;
	}
	| {
		kind: 'rotate';
		pivot: TikzCoordinate;
		/** Pointer angle at drag start, radians. */
		startAngle: number;
		/** Accumulated rotation, degrees CCW. */
		angleDeg: number;
	}
	| {
		kind: 'marquee';
		start: TikzCoordinate;
		current: TikzCoordinate;
		additive: boolean;
		/**
		 * Object under the pointer at drag start (a locked ghost, or a shape
		 * whose hollow interior was grabbed); selected on a tap without drag.
		 */
		tapCandidate: string | null;
	}
	| null;

/** Bends past this read as a loop, and pgf's own curve stops behaving. */
const BEND_LIMIT_DEG = 170;

const clampBend = (deg: number): number =>
	Math.round(Math.max(-BEND_LIMIT_DEG, Math.min(BEND_LIMIT_DEG, deg)));

/**
 * The two arrows of a coordinate frame, from a drag that starts at the
 * origin and ends at the far corner.
 *
 * Each axis reaches back past the origin by a short stub, so the pair reads
 * as a crossed frame and not as an L. The stub is capped at a quarter of
 * that axis's own length, or a small frame would be mostly stub.
 *
 * Null when the drag is flat in either direction: an axis of zero length is
 * not something to write into somebody's note.
 */
function axesEndpoints(
	origin: TikzCoordinate,
	corner: TikzCoordinate,
): {
	x: { from: TikzCoordinate; to: TikzCoordinate; anchor: 'right' | 'left' };
	y: { from: TikzCoordinate; to: TikzCoordinate; anchor: 'above' | 'below' };
} | null {
	const dx = corner.x - origin.x;
	const dy = corner.y - origin.y;
	if (Math.abs(dx) < 1e-3 || Math.abs(dy) < 1e-3) {
		return null;
	}
	const stub = (span: number) => Math.sign(span) * Math.min(AXES_STUB_CM, Math.abs(span) / 4);
	return {
		x: {
			from: { x: origin.x - stub(dx), y: origin.y },
			to: { x: corner.x, y: origin.y },
			anchor: dx > 0 ? 'right' : 'left',
		},
		y: {
			from: { x: origin.x, y: origin.y - stub(dy) },
			to: { x: origin.x, y: corner.y },
			anchor: dy > 0 ? 'above' : 'below',
		},
	};
}

/** How far each axis reaches back past the origin. */
const AXES_STUB_CM = 0.4;

const CLICK_DRAG_THRESHOLD_CM = 0.06;
const GRID_STEPS = [0.1, 0.25, 0.5, 1, 2];

/** Hold the pointer still this long at the end of a freehand stroke to snap
 * the stroke into the recognized shape. */
export const FREEHAND_HOLD_MS = 600;

/** Hebrew letters, including the presentation forms block. */
const HEBREW_CLASS = '\u0590-\u05FF\uFB1D-\uFB4F';
/**
 * Direction-neutral characters a Hebrew run may absorb: digits and the
 * punctuation that belongs to the sentence rather than to either script.
 *
 * TeX-significant characters (`{ } \ $ % & # _ ^ ~`) are deliberately absent
 * — swallowing one into `\he{…}` would break the macro or the fence.
 */
const NEUTRAL_CLASS = '0-9.,:;!?\u2026\u0027"\u201C\u201D\u201E\u00AB\u00BB()\\[\\]\u2013\u2014/\\-';
/**
 * Brackets and quotes that may open a run, taken in only when they are not
 * glued to a Latin word — `f(` keeps its bracket outside, a bare `(` before
 * Hebrew comes in so it pairs with the closing one.
 */
const OPENER_CLASS = '(\\[{\u00AB\u201C\u201E\u0027"';

/**
 * A Hebrew run: the letters, any neutral punctuation and spaces *between*
 * them, trailing neutrals that are not whitespace, and a leading opener.
 *
 * The in-between and trailing parts are what make a run a phrase rather than
 * a word: `מעגל:` keeps its colon and `מעגל (טבעת)` is one run instead of two
 * with bare parentheses stranded between them. Stranded neutrals are not
 * cosmetic — outside `\he{…}` they are typeset left to right, so the colon
 * of `מעגל:` lands on the wrong side of the word.
 */
const HEBREW_RUN_RE = new RegExp(
	`(?:(?<![\\p{L}\\p{N}])[${OPENER_CLASS}]+)?`
	+ `[${HEBREW_CLASS}]`
	+ `(?:[${HEBREW_CLASS}${NEUTRAL_CLASS}\\s]*[${HEBREW_CLASS}])?`
	+ `[${NEUTRAL_CLASS}]*`,
	'gu',
);

/**
 * Wrap every Hebrew run in `\he{…}` so RTL text renders without the user
 * knowing the macro. Text that already uses `\he{` is left alone — the user
 * has taken manual control.
 */
export function wrapHebrewRuns(text: string): string {
	if (text.includes('\\he{')) {
		return text;
	}
	return text.replace(HEBREW_RUN_RE, run => `\\he{${run}}`);
}

/**
 * A statement hidden by the Objects panel: every line commented out with a
 * `%~` marker, so it survives in the source (and in git) but neither compiles
 * nor renders. `text` is the statement with the markers stripped.
 */
export interface HiddenObjectEntry {
	from: number;
	to: number;
	text: string;
}

const HIDDEN_LINE_RE = /^(\s*)%~(.*)$/;

/** Find `%~`-marked statements; consecutive lines group until a `;`. */
export function scanHiddenObjects(source: string): HiddenObjectEntry[] {
	const entries: HiddenObjectEntry[] = [];
	let current: { from: number; to: number; parts: string[] } | null = null;
	const flush = () => {
		if (current) {
			entries.push({ from: current.from, to: current.to, text: current.parts.join('\n') });
			current = null;
		}
	};
	let offset = 0;
	for (const line of source.split('\n')) {
		const match = HIDDEN_LINE_RE.exec(line);
		if (match) {
			const content = match[1] + match[2];
			if (!current) {
				current = { from: offset, to: offset + line.length, parts: [content] };
			} else {
				current.to = offset + line.length;
				current.parts.push(content);
			}
			if (match[2].trimEnd().endsWith(';')) {
				flush();
			}
		} else {
			flush();
		}
		offset += line.length + 1;
	}
	flush();
	return entries;
}

/** Stroke/fill color picker: named swatches plus a free color input. */
interface ColorControl {
	/** Reflect a TikZ color expression (or null for default/none) in the UI. */
	set(value: string | null | undefined): void;
	setDisabled(disabled: boolean): void;
}

/** The inline saturation/value picker inside a {@link ColorControl}. */
interface InlinePicker {
	/** Move the picker to an `#RRGGBB` value, without reporting a pick. */
	set(hex: string | null): void;
	/** Mark the picker as holding the active color (no swatch matches it). */
	setActive(active: boolean): void;
	setDisabled(disabled: boolean): void;
}

/** Compact single-input color control for gradient/pattern colors. */
interface MiniColorControl {
	row: HTMLElement;
	get(): string | null;
	set(value: string | null): void;
	setDisabled(disabled: boolean): void;
}

export class VisualTikzEditor {
	readonly root: HTMLElement;

	private readonly doc: Document;
	/** From the canvas's own window so jsdom accepts the listener signals. */
	private readonly ac: AbortController;

	private scene: TikzScene;
	private geometries: ObjectGeometry[] = [];
	private ghosts = new Map<string, ScenePrimitive[]>();
	private selection = new Set<string>();

	tool: EditorToolId = 'select';
	fingerDraw = false;
	gridOn = true;
	snapOn = true;
	gridStepCm = 0.5;
	private styleDefaults: ObjectStyle = {};
	private polygonSides = 5;
	private starSpikes = 5;
	private freehandSmoothingPx = FREEHAND_SMOOTHING_DEFAULT_PX;
	/** Snap a released freehand stroke to a clean shape when one is recognized. */
	private snapFreehandShapes = true;
	/**
	 * The stroke a release-snap replaced, so Escape can put it back.
	 *
	 * Only set for a snap the user did not ask for. Holding still mid-stroke
	 * previews the shape and says "release to keep it", so that one is already
	 * a choice; a snap on release is not, and silently discarding someone's ink
	 * because it happened to look like a circle is worse than not snapping.
	 */
	private pendingFreehandSnap: { objectId: string; freehandStatement: string } | null = null;

	private viewBox: ViewBox;
	private pinch: PinchState | null = null;
	private pinchStartMidpoint = { x: 0, y: 0 };
	private pinchStartPxPerPt = 1;
	private panLast: { x: number; y: number } | null = null;

	private gesture: ActiveGesture = null;
	private freehandHoldTimer: number | null = null;
	private freehandHoldAnchor: TikzCoordinate | null = null;
	/** Multi-click path/bezier draft, persists across clicks. */
	/**
	 * A multi-click drawing in progress. Paths and Béziers take any number
	 * of points; the arc tools take exactly three — start, end, and a point
	 * the curve has to pass through.
	 */
	private clickDraft: {
		tool: 'path' | 'bezier' | 'arc-line' | 'arc-arrow';
		points: AnchoredPoint[];
		hover: AnchoredPoint | null;
	} | null = null;
	private pendingSync: TikzBlock | null = null;

	private readonly router: GestureRouter;

	// DOM
	private svg!: SVGSVGElement;
	private layerGrid!: SVGGElement;
	private layerCompiled!: SVGGElement;
	private layerGhost!: SVGGElement;
	private layerObjects!: SVGGElement;
	private layerDraft!: SVGGElement;
	private layerOverlay!: SVGGElement;
	private canvasWrap!: HTMLElement;
	private toolButtons = new Map<EditorToolId, HTMLButtonElement>();
	private shapesButton!: HTMLButtonElement;
	private shapesButtonIconName: EditorIconName = 'shapes';
	/** The Order menu (bring to front / send to back) and its button. */
	private orderButton: HTMLButtonElement | null = null;
	private orderMenu: HTMLElement | null = null;
	private shapeMenu!: HTMLElement;
	private shapeMenuItems = new Map<EditorToolId, HTMLButtonElement>();
	/** Line/Arrow menu buttons, by group id. */
	private toolGroups = new Map<string, {
		spec: ToolGroupSpec;
		button: HTMLButtonElement;
		menu: HTMLElement;
		items: Map<EditorToolId, HTMLButtonElement>;
		iconName: EditorIconName;
	}>();
	private circuitButton!: HTMLButtonElement;
	private circuitButtonIconName: EditorIconName = 'circuit';
	private circuitMenu!: HTMLElement;
	private circuitMenuItems = new Map<string, HTMLButtonElement>();
	private circuitComponent: CircuitComponent = CIRCUIT_CATALOG[0];
	/** The component search box, and the ids most recently placed. */
	private circuitSearch!: HTMLInputElement;
	private circuitRecents: string[] = [];
	private circuitRecentsSection!: HTMLElement;
	/** Section heading per category, so an empty section can be hidden. */
	private circuitSections = new Map<string, HTMLElement>();
	private circuitRecentItems = new Map<string, HTMLButtonElement>();
	/** Snapped cursor position while the circuit tool hovers the canvas. */
	private circuitHover: AnchoredPoint | null = null;
	/**
	 * Whether the move preview replaced rendered groups instead of sliding
	 * them, which only clearing transforms cannot undo.
	 */
	private movePreviewRendered = false;
	private propsPanel!: HTMLElement;
	private picturePanel!: HTMLElement;
	private pictureControls: {
		align?: HTMLSelectElement;
		offsetX?: HTMLInputElement;
		width?: HTMLSelectElement;
		arrowTip?: HTMLSelectElement;
		lineWidth?: HTMLSelectElement;
		nodeFont?: HTMLSelectElement;
		scale?: HTMLInputElement;
		nodeDistance?: HTMLInputElement;
		extra?: HTMLElement;
	} = {};
	private objectsPanel!: HTMLElement;
	private objectsList!: HTMLElement;
	private sourcePanel!: HTMLElement;
	private sourceTextarea!: HTMLTextAreaElement;
	private sourceHighlightCode!: HTMLElement;
	private sourceHighlightPre!: HTMLElement;
	private sourceDiagnostics!: HTMLElement;
	private lastHighlightKey = '';
	private hoveredObjectId: string | null = null;
	private statusEl!: HTMLElement;
	private finishButton!: HTMLButtonElement;
	private compiledCard!: HTMLElement;
	private compiledImg!: HTMLImageElement;
	private textInputOverlay: HTMLElement | null = null;

	private renderQueued = false;
	private dirtyScene = true;
	private dirtyView = true;
	private dirtyOverlay = true;
	private rafHandle: number | null = null;
	private sourceEditTimer: number | null = null;
	private resizeObserver: ResizeObserver | null = null;

	private clipboard: string[] = [];
	private destroyed = false;
	private underlayText: string | null = null;
	private underlayBoundsCm: { minX: number; minY: number; maxX: number; maxY: number } | null = null;
	/** Fence body at the time the current underlay was applied. */
	private underlaySourceSnapshot: string | null = null;

	constructor(
		private readonly host: VisualEditorHost,
		container: HTMLElement,
		initialBody: string,
	) {
		this.doc = container.ownerDocument;
		const win = this.doc.defaultView;
		this.ac = new (win?.AbortController ?? AbortController)();
		this.scene = parseTikzScene(initialBody);
		this.viewBox = viewBoxFromCmBounds(DEFAULT_VIEWPORT_CM);
		this.root = this.buildDom(container);
		this.loadCircuitRecents();
		this.refreshCircuitRecents();
		this.setTool('select');
		this.togglePanel('props', false);
		this.togglePanel('picture', false);
		this.togglePanel('objects', false);
		this.togglePanel('source', false);
		this.router = new GestureRouter(this.buildGestureHost(), {
			fingerDraw: () => this.fingerDraw,
			panToolActive: () => this.tool === 'pan',
		});
		this.attachCanvasListeners();
		this.attachKeyboard();
		this.rebuildFromScene();
		this.fitView();
		this.observeResize();
		this.requestRender();
	}

	/* ---------------------------------------------------------------------- */
	/* DOM construction                                                        */
	/* ---------------------------------------------------------------------- */

	private el<K extends keyof HTMLElementTagNameMap>(
		tag: K,
		cls?: string,
		parent?: HTMLElement,
	): HTMLElementTagNameMap[K] {
		// Obsidian's createEl helper — always present in the app; the test
		// harness installs the same augmentation on jsdom.
		const host = parent ?? this.doc.body;
		const node = host.createEl(tag, cls ? { cls } : undefined);
		if (!parent) {
			node.remove();
		}
		return node;
	}

	private button(
		parent: HTMLElement,
		label: string,
		cls: string,
		onClick: () => void,
		options: { toggle?: boolean; title?: string; icon?: EditorIconName } = {},
	): HTMLButtonElement {
		const btn = this.el('button', `luatikz-ve-btn ${cls}`, parent);
		btn.type = 'button';
		const icon = options.icon ? iconEl(this.doc, options.icon) : null;
		if (icon) {
			btn.appendChild(icon);
			btn.classList.add('luatikz-ve-btn-icon');
		} else {
			btn.textContent = label;
		}
		btn.setAttribute('aria-label', options.title ?? label);
		btn.title = options.title ?? label;
		if (options.toggle) {
			btn.setAttribute('aria-pressed', 'false');
		}
		btn.addEventListener('click', onClick, { signal: this.ac.signal });
		return btn;
	}

	private buildDom(container: HTMLElement): HTMLElement {
		const root = this.el('div', 'luatikz-visual-editor');
		root.setAttribute('role', 'region');
		root.setAttribute('aria-label', 'Visual TikZ editor');
		root.setAttribute('dir', 'ltr');
		root.tabIndex = 0;
		container.appendChild(root);

		// Toolbar -------------------------------------------------------------
		const toolbar = this.el('div', 'luatikz-ve-toolbar', root);
		toolbar.setAttribute('role', 'toolbar');
		toolbar.setAttribute('aria-label', 'Drawing tools');
		const toolGroup = this.el('div', 'luatikz-ve-toolgroup', toolbar);
		const groupsBefore = (tool: EditorToolId) =>
			TOOL_GROUPS.filter(group => group.before === tool);
		for (const spec of TOOL_BUTTONS) {
			// Style sits with the drawing tools rather than with the other
			// panel toggles: it is the panel you reach for while drawing,
			// and on a narrow pane the toggles at the far end wrap away.
			if (spec.tool === 'path') {
				this.button(
					toolGroup, 'Style', 'luatikz-ve-tool-btn luatikz-ve-props-toggle',
					() => this.togglePanel('props'),
					{ toggle: true, icon: 'style', title: 'Style panel' },
				);
				// Line and Arrow keep their place in the row, as menu buttons.
				for (const group of groupsBefore('path')) {
					this.buildToolGroupMenu(toolbar, toolGroup, group);
				}
			}
			// The Shapes, Circuit and Order menu buttons sit between the
			// drawing tools and the text tools.
			if (spec.tool === 'text') {
				this.buildShapeMenu(toolbar, toolGroup);
				this.buildCircuitMenu(toolbar, toolGroup);
				this.buildOrderMenu(toolbar, toolGroup);
			}
			const btn = this.button(
				toolGroup,
				spec.label,
				'luatikz-ve-tool-btn',
				() => this.setTool(spec.tool),
				{
					toggle: true,
					icon: spec.icon,
					title: spec.key ? `${spec.label} (${spec.key})` : spec.label,
				},
			);
			btn.dataset.tool = spec.tool;
			this.toolButtons.set(spec.tool, btn);
		}
		// Plot closes the row, where the single Function button used to be.
		for (const group of TOOL_GROUPS.filter(entry => entry.before === null)) {
			this.buildToolGroupMenu(toolbar, toolGroup, group);
		}

		const actionGroup = this.el('div', 'luatikz-ve-actiongroup', toolbar);
		this.button(actionGroup, 'Undo', 'luatikz-ve-undo', () => this.host.undo(), { icon: 'undo', title: 'Undo (Ctrl/Cmd+Z)' });
		this.button(actionGroup, 'Redo', 'luatikz-ve-redo', () => this.host.redo(), { icon: 'redo', title: 'Redo (Ctrl/Cmd+Shift+Z)' });
		this.button(actionGroup, 'Duplicate', 'luatikz-ve-duplicate', () => this.duplicateSelection(), { icon: 'duplicate', title: 'Duplicate selection (Ctrl/Cmd+D)' });
		this.button(actionGroup, 'Delete', 'luatikz-ve-delete', () => this.deleteSelection(), { icon: 'delete', title: 'Delete selection (Del)' });
		this.button(actionGroup, 'Picture', 'luatikz-ve-picture-toggle', () => this.togglePanel('picture'), { toggle: true, icon: 'picture', title: 'Picture options (tikzpicture defaults, alignment)' });
		this.button(actionGroup, 'Objects', 'luatikz-ve-objects-toggle', () => this.togglePanel('objects'), { toggle: true, icon: 'objects', title: 'Objects panel' });
		this.button(actionGroup, 'Source', 'luatikz-ve-source-toggle', () => this.togglePanel('source'), { toggle: true, icon: 'source', title: 'TikZ source panel' });
		this.button(actionGroup, 'Done', 'luatikz-ve-done mod-cta', () => this.host.requestExit(), { title: 'Return to preview (Done)' });

		// Main area ------------------------------------------------------------
		const main = this.el('div', 'luatikz-ve-main', root);

		this.propsPanel = this.el('div', 'luatikz-ve-props', main);
		this.propsPanel.setAttribute('aria-label', 'Style and properties');
		this.buildPropsPanel();

		this.picturePanel = this.el('div', 'luatikz-ve-props luatikz-ve-picture', main);
		this.picturePanel.setAttribute('aria-label', 'Picture options');
		this.buildPicturePanel();

		this.canvasWrap = this.el('div', 'luatikz-ve-canvas-wrap', main);
		this.svg = svgEl(this.doc, 'svg', {
			class: 'luatikz-ve-canvas',
			preserveAspectRatio: 'xMidYMid slice',
		});
		this.svg.setAttribute('viewBox', formatViewBox(this.viewBox));
		this.canvasWrap.appendChild(this.svg);
		this.layerGrid = svgEl(this.doc, 'g', { class: 'luatikz-ve-layer-grid' });
		this.layerCompiled = svgEl(this.doc, 'g', { class: 'luatikz-ve-layer-compiled' });
		this.layerGhost = svgEl(this.doc, 'g', { class: 'luatikz-ve-layer-ghost' });
		this.layerObjects = svgEl(this.doc, 'g', { class: 'luatikz-ve-layer-objects' });
		this.layerDraft = svgEl(this.doc, 'g', { class: 'luatikz-ve-layer-draft' });
		this.layerOverlay = svgEl(this.doc, 'g', { class: 'luatikz-ve-layer-overlay' });
		this.svg.append(
			this.layerGrid, this.layerCompiled, this.layerGhost,
			this.layerObjects, this.layerDraft, this.layerOverlay,
		);

		this.compiledCard = this.el('div', 'luatikz-ve-compiled', this.canvasWrap);
		this.compiledCard.setAttribute('aria-label', 'Compiled preview');
		this.compiledImg = this.el('img', 'luatikz-ve-compiled-img', this.compiledCard);
		this.compiledImg.alt = 'Compiled TikZ output';

		this.objectsPanel = this.el('div', 'luatikz-ve-objects', main);
		this.objectsPanel.setAttribute('aria-label', 'Objects in the diagram');
		this.el('div', 'luatikz-ve-objects-title', this.objectsPanel).textContent = 'Objects';
		this.objectsList = this.el('div', 'luatikz-ve-objects-list', this.objectsPanel);

		this.sourcePanel = this.el('div', 'luatikz-ve-source', main);
		this.sourcePanel.setAttribute('aria-label', 'TikZ source');
		// Textarea for input; a mirrored <pre> behind it carries the colors
		// and the hover/selection tints.
		const sourceEditor = this.el('div', 'luatikz-ve-source-editor', this.sourcePanel);
		this.sourceHighlightPre = this.el('pre', 'luatikz-ve-source-highlight', sourceEditor);
		this.sourceHighlightPre.setAttribute('aria-hidden', 'true');
		this.sourceHighlightCode = this.el('code', undefined, this.sourceHighlightPre);
		this.sourceTextarea = this.el('textarea', 'luatikz-ve-source-text', sourceEditor);
		this.sourceTextarea.spellcheck = false;
		this.sourceTextarea.setAttribute('wrap', 'off');
		this.sourceTextarea.setAttribute('aria-label', 'TikZ source of the active fence');
		this.sourceDiagnostics = this.el('div', 'luatikz-ve-source-diagnostics', this.sourcePanel);
		this.sourceTextarea.addEventListener('input', () => {
			this.renderSourceHighlight();
			this.onSourcePanelInput();
		}, { signal: this.ac.signal });
		this.sourceTextarea.addEventListener('scroll', () => {
			this.sourceHighlightPre.scrollTop = this.sourceTextarea.scrollTop;
			this.sourceHighlightPre.scrollLeft = this.sourceTextarea.scrollLeft;
		}, { signal: this.ac.signal });

		// Status bar -----------------------------------------------------------
		const statusbar = this.el('div', 'luatikz-ve-statusbar', root);
		const gridBtn = this.button(statusbar, 'Grid', 'luatikz-ve-grid-toggle', () => {
			this.gridOn = !this.gridOn;
			gridBtn.setAttribute('aria-pressed', String(this.gridOn));
			gridBtn.classList.toggle('is-active', this.gridOn);
			this.dirtyView = true;
			this.requestRender();
		}, { toggle: true, icon: 'grid', title: 'Toggle grid' });
		gridBtn.setAttribute('aria-pressed', 'true');
		gridBtn.classList.add('is-active');

		const snapBtn = this.button(statusbar, 'Snap', 'luatikz-ve-snap-toggle', () => {
			this.snapOn = !this.snapOn;
			snapBtn.setAttribute('aria-pressed', String(this.snapOn));
			snapBtn.classList.toggle('is-active', this.snapOn);
		}, { toggle: true, icon: 'snap', title: 'Toggle snapping' });
		snapBtn.setAttribute('aria-pressed', 'true');
		snapBtn.classList.add('is-active');

		const stepSelect = this.el('select', 'luatikz-ve-grid-step', statusbar);
		stepSelect.setAttribute('aria-label', 'Grid interval in centimeters');
		for (const step of GRID_STEPS) {
			const option = this.el('option', undefined, stepSelect);
			option.value = String(step);
			option.textContent = `${step} cm`;
			if (step === this.gridStepCm) {
				option.selected = true;
			}
		}
		stepSelect.addEventListener('change', () => {
			const value = Number.parseFloat(stepSelect.value);
			if (Number.isFinite(value) && value > 0) {
				this.gridStepCm = value;
				this.dirtyView = true;
				this.requestRender();
			}
		}, { signal: this.ac.signal });

		const fingerBtn = this.button(statusbar, 'Finger draw', 'luatikz-ve-finger-toggle', () => {
			this.fingerDraw = !this.fingerDraw;
			fingerBtn.setAttribute('aria-pressed', String(this.fingerDraw));
			fingerBtn.classList.toggle('is-active', this.fingerDraw);
			this.announce(this.fingerDraw
				? 'Finger draw on: one finger draws, two fingers pan and zoom.'
				: 'Finger draw off: one finger pans, two fingers pinch zoom.');
		}, { toggle: true, icon: 'finger', title: 'One-finger touch drawing' });

		this.button(statusbar, 'Zoom out', 'luatikz-ve-zoom-out', () => this.zoomBy(1 / 1.25), { icon: 'zoom-out', title: 'Zoom out' });
		this.button(statusbar, 'Zoom in', 'luatikz-ve-zoom-in', () => this.zoomBy(1.25), { icon: 'zoom-in', title: 'Zoom in' });
		this.button(statusbar, 'Fit', 'luatikz-ve-fit', () => {
			this.fitView();
			this.requestRender();
		}, { icon: 'fit', title: 'Fit diagram' });

		this.finishButton = this.button(statusbar, '✓ Finish path', 'luatikz-ve-finish', () => this.commitClickDraft(false), { title: 'Finish the current path (Enter)' });
		this.finishButton.classList.add('luatikz-ve-hidden');

		this.statusEl = this.el('div', 'luatikz-ve-status', statusbar);
		this.statusEl.setAttribute('role', 'status');
		this.statusEl.setAttribute('aria-live', 'polite');

		return root;
	}

	/** One toolbar button for every shape tool, expanding into a menu. */
	/**
	 * One toolbar button standing for a small family of tools, expanding into
	 * a menu — the same shape as the Shapes button, for Line and Arrow.
	 */
	private buildToolGroupMenu(
		toolbar: HTMLElement,
		toolGroup: HTMLElement,
		spec: ToolGroupSpec,
	): void {
		const button = this.button(
			toolGroup,
			spec.label,
			`luatikz-ve-tool-btn luatikz-ve-group-btn luatikz-ve-group-${spec.id}`,
			() => this.toggleToolGroupMenu(spec.id),
			{ toggle: true, icon: spec.icon, title: `${spec.label} tools` },
		);
		button.setAttribute('aria-haspopup', 'menu');
		button.setAttribute('aria-expanded', 'false');
		button.dataset.toolGroup = spec.id;

		const menu = this.el('div', 'luatikz-ve-shape-menu luatikz-ve-group-menu luatikz-ve-hidden', toolbar);
		menu.setAttribute('role', 'menu');
		menu.setAttribute('aria-label', `${spec.label} tools`);
		const items = new Map<EditorToolId, HTMLButtonElement>();
		for (const member of spec.members) {
			const item = this.el('button', 'luatikz-ve-shape-item', menu);
			item.type = 'button';
			item.setAttribute('role', 'menuitemradio');
			item.setAttribute('aria-checked', 'false');
			const icon = iconEl(this.doc, member.icon);
			if (icon) {
				item.appendChild(icon);
			}
			this.el('span', 'luatikz-ve-shape-item-label', item).textContent = member.label;
			item.title = member.key ? `${member.label} (${member.key})` : member.label;
			item.dataset.tool = member.tool;
			item.addEventListener('click', () => this.setTool(member.tool), { signal: this.ac.signal });
			items.set(member.tool, item);
		}
		this.toolGroups.set(spec.id, { spec, button, menu, items, iconName: spec.icon });

		this.doc.addEventListener('pointerdown', event => {
			if (!menu.classList.contains('luatikz-ve-hidden')
				&& event.target instanceof this.doc.defaultView!.Node
				&& !menu.contains(event.target) && !button.contains(event.target)) {
				this.toggleToolGroupMenu(spec.id, false);
			}
		}, { signal: this.ac.signal, capture: true });
	}

	toggleToolGroupMenu(id: string, force?: boolean): void {
		const group = this.toolGroups.get(id);
		if (!group) {
			return;
		}
		const open = force ?? group.menu.classList.contains('luatikz-ve-hidden');
		for (const [other, entry] of this.toolGroups) {
			const show = open && other === id;
			entry.menu.classList.toggle('luatikz-ve-hidden', !show);
			entry.button.setAttribute('aria-expanded', String(show));
			if (show) {
				entry.menu.style.left = `${entry.button.offsetLeft}px`;
			}
		}
	}

	/**
	 * Z-order for the selection: bring to front, send to back.
	 *
	 * A toolbar menu rather than a block in the Style panel. Order is not a
	 * property of an object, it is a thing you do to one — usually the
	 * moment you notice a shape has vanished under another — and hunting for
	 * it behind the Style toggle took longer than the action itself.
	 */
	private buildOrderMenu(toolbar: HTMLElement, toolGroup: HTMLElement): void {
		const button = this.button(
			toolGroup,
			'Order',
			'luatikz-ve-tool-btn luatikz-ve-order-btn',
			() => this.toggleOrderMenu(),
			{ icon: 'order', title: 'Order: bring to front, send to back' },
		);
		button.setAttribute('aria-haspopup', 'menu');
		button.setAttribute('aria-expanded', 'false');

		const menu = this.el('div', 'luatikz-ve-shape-menu luatikz-ve-order-menu luatikz-ve-hidden', toolbar);
		menu.setAttribute('role', 'menu');
		menu.setAttribute('aria-label', 'Order');
		const item = (label: string, to: 'front' | 'back', title: string) => {
			const entry = this.el('button', 'luatikz-ve-shape-item', menu);
			entry.type = 'button';
			entry.setAttribute('role', 'menuitem');
			const icon = iconEl(this.doc, 'order');
			if (icon) {
				entry.appendChild(icon);
			}
			this.el('span', 'luatikz-ve-shape-item-label', entry).textContent = label;
			entry.title = title;
			entry.setAttribute('aria-label', label);
			entry.dataset.order = to;
			entry.addEventListener('click', () => {
				this.toggleOrderMenu(false);
				this.reorderSelection(to);
			}, { signal: this.ac.signal });
		};
		item('Bring to front', 'front', 'Draw last, over everything else (Cmd/Ctrl+])');
		item('Send to back', 'back', 'Draw first, under everything else (Cmd/Ctrl+[)');

		this.orderButton = button;
		this.orderMenu = menu;
		this.doc.addEventListener('pointerdown', event => {
			if (!menu.classList.contains('luatikz-ve-hidden')
				&& event.target instanceof this.doc.defaultView!.Node
				&& !menu.contains(event.target) && !button.contains(event.target)) {
				this.toggleOrderMenu(false);
			}
		}, { signal: this.ac.signal, capture: true });
	}

	toggleOrderMenu(force?: boolean): void {
		if (!this.orderMenu || !this.orderButton) {
			return;
		}
		const open = force ?? this.orderMenu.classList.contains('luatikz-ve-hidden');
		this.orderMenu.classList.toggle('luatikz-ve-hidden', !open);
		this.orderButton.setAttribute('aria-expanded', String(open));
		if (open) {
			this.orderMenu.style.left = `${this.orderButton.offsetLeft}px`;
		}
	}

	private buildShapeMenu(toolbar: HTMLElement, toolGroup: HTMLElement): void {
		this.shapesButton = this.button(
			toolGroup,
			'Shapes',
			'luatikz-ve-tool-btn luatikz-ve-shapes-btn',
			() => this.toggleShapeMenu(),
			{ toggle: true, icon: 'shapes', title: 'Shapes' },
		);
		this.shapesButton.setAttribute('aria-haspopup', 'menu');
		this.shapesButton.setAttribute('aria-expanded', 'false');

		this.shapeMenu = this.el('div', 'luatikz-ve-shape-menu luatikz-ve-hidden', toolbar);
		this.shapeMenu.setAttribute('role', 'menu');
		this.shapeMenu.setAttribute('aria-label', 'Shape tools');
		for (const spec of SHAPE_TOOL_BUTTONS) {
			const item = this.el('button', 'luatikz-ve-shape-item', this.shapeMenu);
			item.type = 'button';
			item.setAttribute('role', 'menuitemradio');
			item.setAttribute('aria-checked', 'false');
			const icon = iconEl(this.doc, spec.icon);
			if (icon) {
				item.appendChild(icon);
			}
			this.el('span', 'luatikz-ve-shape-item-label', item).textContent = spec.label;
			item.title = spec.key ? `${spec.label} (${spec.key})` : spec.label;
			item.dataset.tool = spec.tool;
			item.addEventListener('click', () => this.setTool(spec.tool), { signal: this.ac.signal });
			this.shapeMenuItems.set(spec.tool, item);
		}

		// Any pointer press outside the menu and its button dismisses it.
		this.doc.addEventListener('pointerdown', event => {
			if (this.shapeMenuOpen
				&& event.target instanceof this.doc.defaultView!.Node
				&& !this.shapeMenu.contains(event.target)
				&& !this.shapesButton.contains(event.target)) {
				this.toggleShapeMenu(false);
			}
		}, { signal: this.ac.signal, capture: true });
	}

	/** One toolbar button for the circuit components, expanding into a menu. */
	private buildCircuitMenu(toolbar: HTMLElement, toolGroup: HTMLElement): void {
		this.circuitButton = this.button(
			toolGroup,
			'Circuit components',
			'luatikz-ve-tool-btn luatikz-ve-circuit-btn',
			() => this.toggleCircuitMenu(),
			{ toggle: true, icon: 'circuit', title: 'Circuit components' },
		);
		this.circuitButton.setAttribute('aria-haspopup', 'menu');
		this.circuitButton.setAttribute('aria-expanded', 'false');

		this.circuitMenu = this.el('div', 'luatikz-ve-shape-menu luatikz-ve-circuit-menu luatikz-ve-hidden', toolbar);
		this.circuitMenu.setAttribute('role', 'menu');
		this.circuitMenu.setAttribute('aria-label', 'Circuit components');

		// A flat list of 200 components is a wall. Search comes first because
		// it is how anyone who knows what they want gets there; the categories
		// below are for browsing.
		const search = this.el('div', 'luatikz-ve-circuit-search', this.circuitMenu);
		this.circuitSearch = this.el('input', 'luatikz-ve-circuit-search-input', search);
		this.circuitSearch.type = 'search';
		this.circuitSearch.placeholder = 'Search components…';
		this.circuitSearch.setAttribute('aria-label', 'Search circuit components');
		this.circuitSearch.addEventListener('input', () => this.filterCircuitMenu(), { signal: this.ac.signal });
		this.circuitSearch.addEventListener('keydown', event => {
			if (event.key === 'Escape') {
				// First Escape clears a query, a second closes the menu: losing
				// the menu on the way to clearing a typo is the annoying one.
				if (this.circuitSearch.value) {
					this.circuitSearch.value = '';
					this.filterCircuitMenu();
				} else {
					this.toggleCircuitMenu(false);
					this.circuitButton.focus();
				}
				event.preventDefault();
				event.stopPropagation();
				return;
			}
			if (event.key === 'Enter') {
				// Enter takes the first match, so a search is a two-step
				// gesture: type a few letters, press Enter.
				const first = [...this.circuitMenuItems.values()]
					.find(item => !item.classList.contains('luatikz-ve-hidden'));
				first?.click();
				event.preventDefault();
			}
		}, { signal: this.ac.signal });

		const list = this.el('div', 'luatikz-ve-circuit-list', this.circuitMenu);

		this.circuitRecentsSection = this.el('div', 'luatikz-ve-circuit-section luatikz-ve-hidden', list);
		this.el('div', 'luatikz-ve-circuit-heading', this.circuitRecentsSection).textContent = 'Recent';
		const recentGrid = this.el('div', 'luatikz-ve-circuit-grid', this.circuitRecentsSection);

		const addItem = (component: CircuitComponent, parent: HTMLElement): HTMLButtonElement => {
			const item = this.el('button', 'luatikz-ve-shape-item', parent);
			item.type = 'button';
			item.setAttribute('role', 'menuitemradio');
			item.setAttribute('aria-checked', 'false');
			const icon = iconEl(this.doc, `c-${component.id}`);
			if (icon) {
				item.appendChild(icon);
			}
			this.el('span', 'luatikz-ve-shape-item-label', item).textContent = component.label;
			// The circuitikz name is what ends up in the fence, and seeing it
			// is how someone learns the key they can type next time.
			item.title = `${component.label} — ${component.bipole ? `to[${component.bipole}]` : `node[${component.nodeShape}]`}`;
			item.dataset.component = component.id;
			item.addEventListener('click', () => {
				this.circuitComponent = component;
				this.noteCircuitRecent(component.id);
				this.setTool('circuit');
			}, { signal: this.ac.signal });
			return item;
		};

		for (const category of CIRCUIT_CATEGORY_ORDER) {
			const members = CIRCUIT_CATALOG.filter(component => component.category === category);
			if (!members.length) {
				continue;
			}
			const section = this.el('div', 'luatikz-ve-circuit-section', list);
			this.el('div', 'luatikz-ve-circuit-heading', section).textContent =
				CIRCUIT_CATEGORY_LABELS[category];
			const grid = this.el('div', 'luatikz-ve-circuit-grid', section);
			for (const component of members) {
				this.circuitMenuItems.set(component.id, addItem(component, grid));
			}
			this.circuitSections.set(category, section);
		}

		// The recents row holds its own copies of the buttons: one element
		// cannot sit in two places, and a recent is meant to stay reachable
		// while a search narrows the sections below.
		this.circuitRecentItems = new Map(
			CIRCUIT_CATALOG.map(component => [component.id, addItem(component, recentGrid)]),
		);
		for (const item of this.circuitRecentItems.values()) {
			item.classList.add('luatikz-ve-hidden');
		}

		// Any pointer press outside the menu and its button dismisses it.
		this.doc.addEventListener('pointerdown', event => {
			if (this.circuitMenuOpen
				&& event.target instanceof this.doc.defaultView!.Node
				&& !this.circuitMenu.contains(event.target)
				&& !this.circuitButton.contains(event.target)) {
				this.toggleCircuitMenu(false);
			}
		}, { signal: this.ac.signal, capture: true });
	}

	get circuitMenuOpen(): boolean {
		return !this.circuitMenu.classList.contains('luatikz-ve-hidden');
	}

	toggleCircuitMenu(force?: boolean): void {
		const open = force ?? !this.circuitMenuOpen;
		this.circuitMenu.classList.toggle('luatikz-ve-hidden', !open);
		this.circuitButton.setAttribute('aria-expanded', String(open));
		if (open) {
			this.toggleShapeMenu(false);
			this.circuitMenu.style.left = `${this.circuitButton.offsetLeft}px`;
			// Opening the menu puts the caret in the search box: with this many
			// components, typing is the fastest way in, and it costs a browsing
			// user nothing.
			this.circuitSearch.focus();
			this.circuitSearch.select();
		}
	}

	/** Match text for one component: everything a search should look at. */
	private circuitHaystack(component: CircuitComponent): string {
		return [
			component.label,
			component.id,
			component.bipole ?? component.nodeShape ?? '',
			...(component.keywords ?? []),
		].join(' ').toLowerCase();
	}

	/**
	 * Narrow the menu to the search query. Every term has to match somewhere,
	 * so "var cap" finds the variable capacitor without "varcap" having to be
	 * one of its keywords.
	 */
	private filterCircuitMenu(): void {
		const terms = this.circuitSearch.value.toLowerCase().split(/\s+/).filter(Boolean);
		let shown = 0;
		for (const component of CIRCUIT_CATALOG) {
			const haystack = this.circuitHaystack(component);
			const match = terms.every(term => haystack.includes(term));
			this.circuitMenuItems.get(component.id)?.classList.toggle('luatikz-ve-hidden', !match);
			if (match) {
				shown++;
			}
		}
		// A heading over nothing reads as a section with no components in it.
		for (const [category, section] of this.circuitSections) {
			const any = CIRCUIT_CATALOG.some(component => component.category === category
				&& !this.circuitMenuItems.get(component.id)?.classList.contains('luatikz-ve-hidden'));
			section.classList.toggle('luatikz-ve-hidden', !any);
		}
		// Recents are the browsing aid, not a search result: a query is already
		// the user saying what they are looking for.
		this.circuitRecentsSection.classList.toggle(
			'luatikz-ve-hidden',
			terms.length > 0 || !this.circuitRecents.length,
		);
		this.circuitMenu.classList.toggle('is-empty', shown === 0);
	}

	/**
	 * Remember a component as recently used, most recent first.
	 *
	 * Persisted in `localStorage` rather than plugin settings: it is a UI
	 * preference, not configuration — nobody wants it in a synced settings
	 * file, and a vault that has never opened the editor should not carry the
	 * key at all. Unreadable or corrupt storage just means no recents.
	 */
	private noteCircuitRecent(id: string): void {
		this.circuitRecents = [id, ...this.circuitRecents.filter(other => other !== id)]
			.slice(0, CIRCUIT_RECENTS_MAX);
		this.saveCircuitRecents();
		this.refreshCircuitRecents();
	}

	/** Paint the recents row from {@link circuitRecents}. */
	private refreshCircuitRecents(): void {
		for (const [other, item] of this.circuitRecentItems) {
			const at = this.circuitRecents.indexOf(other);
			item.classList.toggle('luatikz-ve-hidden', at === -1);
			// Flex order puts them back in most-recent-first order without the
			// DOM having to be reshuffled.
			item.style.order = String(at);
		}
		this.circuitRecentsSection.classList.toggle(
			'luatikz-ve-hidden',
			!this.circuitRecents.length || this.circuitSearch.value.length > 0,
		);
	}

	/** The window's localStorage, or null when it is unavailable. */
	private storage(): Storage | null {
		try {
			return this.doc.defaultView?.localStorage ?? null;
		} catch {
			// Storage can throw outright when it is disabled by policy.
			return null;
		}
	}

	private loadCircuitRecents(): void {
		const raw = (() => {
			try {
				return this.storage()?.getItem(CIRCUIT_RECENTS_KEY) ?? null;
			} catch {
				return null;
			}
		})();
		if (!raw) {
			return;
		}
		try {
			const parsed: unknown = JSON.parse(raw);
			if (!Array.isArray(parsed)) {
				return;
			}
			// Ids are validated against the catalog: a component renamed in a
			// later version must not leave a dead button behind.
			this.circuitRecents = parsed
				.filter((id): id is string => typeof id === 'string'
					&& this.circuitRecentItems.has(id))
				.slice(0, CIRCUIT_RECENTS_MAX);
		} catch {
			// Corrupt value: start empty rather than refusing to open.
		}
	}

	private saveCircuitRecents(): void {
		try {
			this.storage()?.setItem(CIRCUIT_RECENTS_KEY, JSON.stringify(this.circuitRecents));
		} catch {
			// Quota or private mode: recents stay session-only.
		}
	}

	get shapeMenuOpen(): boolean {
		return !this.shapeMenu.classList.contains('luatikz-ve-hidden');
	}

	toggleShapeMenu(force?: boolean): void {
		const open = force ?? !this.shapeMenuOpen;
		this.shapeMenu.classList.toggle('luatikz-ve-hidden', !open);
		this.shapesButton.setAttribute('aria-expanded', String(open));
		if (open) {
			this.shapeMenu.style.left = `${this.shapesButton.offsetLeft}px`;
		}
	}

	private propsControls: {
		stroke?: ColorControl;
		fill?: ColorControl;
		fillStyle?: HTMLSelectElement;
		shadeFrom?: MiniColorControl;
		shadeTo?: MiniColorControl;
		shadeAngle?: HTMLInputElement;
		patternName?: HTMLSelectElement;
		patternColor?: MiniColorControl;
		width?: HTMLSelectElement;
		dash?: HTMLSelectElement;
		arrowTip?: HTMLSelectElement;
		strokeOpacity?: HTMLInputElement;
		fillOpacity?: HTMLInputElement;
		rounded?: HTMLInputElement;
		nodeText?: HTMLInputElement;
		sides?: HTMLInputElement;
		smoothing?: HTMLInputElement;
		snapShapes?: HTMLInputElement;
	} = {};

	private propsScopeEl: HTMLElement | null = null;
	/** Contextual fill rows, shown per fill-style selection. */
	private shadeRows: HTMLElement[] = [];
	private shadeToRow: HTMLElement | null = null;
	private shadeAngleRow: HTMLElement | null = null;
	private patternRows: HTMLElement[] = [];

	private propsSelect(
		parent: HTMLElement,
		label: string,
		values: Array<[string, string]>,
		onChange: (value: string) => void,
	): HTMLSelectElement {
		const row = this.el('label', 'luatikz-ve-props-row', parent);
		this.el('span', 'luatikz-ve-props-label', row).textContent = label;
		const select = this.el('select', 'luatikz-ve-props-select', row);
		for (const [value, text] of values) {
			const option = this.el('option', undefined, select);
			option.value = value;
			option.textContent = text;
		}
		select.addEventListener('change', () => onChange(select.value), { signal: this.ac.signal });
		return select;
	}

	/**
	 * The inline color picker: a saturation/value square over a hue slider,
	 * plus a hex field. Lives in the Style panel itself.
	 *
	 * It replaces an `<input type=color>`, which opened the operating
	 * system's own color window — a modal panel on top of the editor, with
	 * its own idea of where the colors are, and on mobile a full-screen
	 * sheet. Picking a shade meant leaving the diagram. Everything here is
	 * ordinary DOM: the square is three stacked CSS gradients over the hue,
	 * so there is no canvas and nothing to repaint.
	 *
	 * The square and the slider report on release, not on every move: a
	 * pointer drag would otherwise rewrite the fence a hundred times and
	 * bury the undo history. The thumb, the preview well and the hex field
	 * follow the pointer live, so the delay is invisible.
	 */
	private buildInlinePicker(
		parent: HTMLElement,
		label: string,
		onPick: (hex: string) => void,
	): InlinePicker {
		const picker = this.el('div', 'luatikz-ve-colorpicker', parent);
		const area = this.el('div', 'luatikz-ve-colorpicker-area', picker);
		area.setAttribute('role', 'application');
		area.setAttribute('aria-label', `${label}: saturation and brightness`);
		area.tabIndex = 0;
		const thumb = this.el('div', 'luatikz-ve-colorpicker-thumb', area);
		const sliders = this.el('div', 'luatikz-ve-colorpicker-sliders', picker);
		const hue = this.el('input', 'luatikz-ve-colorpicker-hue', sliders);
		hue.type = 'range';
		hue.min = '0';
		hue.max = '359';
		hue.step = '1';
		hue.value = '0';
		hue.setAttribute('aria-label', `${label}: hue`);
		const hex = this.el('input', 'luatikz-ve-colorpicker-hex', sliders);
		hex.type = 'text';
		hex.spellcheck = false;
		hex.placeholder = '#RRGGBB';
		hex.setAttribute('aria-label', `${label}: hex value`);

		let h = 0;
		let s = 0;
		let v = 0;

		const currentHex = (): string => rgbToHex(hsvToRgb(h, s, v));

		/** Thumb, square tint and hex field, without touching the source. */
		const reflect = (): void => {
			area.style.setProperty('--luatikz-picker-hue', rgbToHex(hsvToRgb(h, 1, 1)));
			thumb.style.left = `${s * 100}%`;
			thumb.style.top = `${(1 - v) * 100}%`;
			thumb.style.setProperty('--luatikz-swatch', currentHex());
			hue.value = String(Math.round(h));
			hex.value = currentHex();
		};
		reflect();

		const fromPoint = (event: PointerEvent): void => {
			const box = area.getBoundingClientRect();
			if (box.width <= 0 || box.height <= 0) {
				return;
			}
			s = Math.min(1, Math.max(0, (event.clientX - box.left) / box.width));
			v = 1 - Math.min(1, Math.max(0, (event.clientY - box.top) / box.height));
			reflect();
		};

		let dragging = false;
		area.addEventListener('pointerdown', event => {
			dragging = true;
			area.setPointerCapture?.(event.pointerId);
			fromPoint(event);
			event.preventDefault();
		}, { signal: this.ac.signal });
		area.addEventListener('pointermove', event => {
			if (dragging) {
				fromPoint(event);
			}
		}, { signal: this.ac.signal });
		const endDrag = (event: PointerEvent): void => {
			if (!dragging) {
				return;
			}
			dragging = false;
			area.releasePointerCapture?.(event.pointerId);
			onPick(currentHex());
		};
		area.addEventListener('pointerup', endDrag, { signal: this.ac.signal });
		area.addEventListener('pointercancel', endDrag, { signal: this.ac.signal });

		// Keyboard: the square is a 2-D control, so the arrows move it in
		// both axes. 2% a press, 10% with Shift.
		area.addEventListener('keydown', event => {
			const step = event.shiftKey ? 0.1 : 0.02;
			const delta: Record<string, [number, number]> = {
				ArrowLeft: [-step, 0], ArrowRight: [step, 0],
				ArrowUp: [0, step], ArrowDown: [0, -step],
			};
			const move = delta[event.key];
			if (!move) {
				return;
			}
			event.preventDefault();
			s = Math.min(1, Math.max(0, s + move[0]));
			v = Math.min(1, Math.max(0, v + move[1]));
			reflect();
			onPick(currentHex());
		}, { signal: this.ac.signal });

		hue.addEventListener('input', () => {
			h = Number.parseFloat(hue.value) || 0;
			reflect();
		}, { signal: this.ac.signal });
		hue.addEventListener('change', () => {
			h = Number.parseFloat(hue.value) || 0;
			reflect();
			onPick(currentHex());
		}, { signal: this.ac.signal });

		hex.addEventListener('change', () => {
			const normalized = normalizeHex(hex.value);
			if (!normalized) {
				reflect();
				return;
			}
			const hsv = rgbToHsv([
				Number.parseInt(normalized.slice(0, 2), 16),
				Number.parseInt(normalized.slice(2, 4), 16),
				Number.parseInt(normalized.slice(4, 6), 16),
			]);
			// A gray has no hue of its own; keep the slider where it was so
			// the square stays in the hue the user was working in.
			h = hsv.s > 0 ? hsv.h : h;
			s = hsv.s;
			v = hsv.v;
			reflect();
			onPick(currentHex());
		}, { signal: this.ac.signal });

		return {
			set: value => {
				const normalized = value === null ? null : normalizeHex(value);
				if (!normalized) {
					return;
				}
				const hsv = rgbToHsv([
					Number.parseInt(normalized.slice(0, 2), 16),
					Number.parseInt(normalized.slice(2, 4), 16),
					Number.parseInt(normalized.slice(4, 6), 16),
				]);
				h = hsv.s > 0 ? hsv.h : h;
				s = hsv.s;
				v = hsv.v;
				reflect();
			},
			setActive: active => {
				picker.classList.toggle('is-active', active);
			},
			setDisabled: disabled => {
				picker.classList.toggle('is-disabled', disabled);
				hue.disabled = disabled;
				hex.disabled = disabled;
				area.tabIndex = disabled ? -1 : 0;
			},
		};
	}

	/**
	 * A color row: the inline picker, then sixteen swatches in two rows of
	 * eight, then the colors this fence already declares.
	 *
	 * The swatch rows are {@link SWATCH_ROWS} — eight base xcolor names and
	 * the eight-entry Okabe-Ito set, chosen so no two entries collide under
	 * the common forms of color blindness. Palette colors are written as
	 * `\definecolor` names, which the commit path declares in the fence.
	 *
	 * The "in this diagram" band holds every color the fence declares that
	 * is not already a swatch, so a second object can reuse the first one's
	 * color by eye.
	 *
	 * A shade slider sits under the row, mixing the picked color toward
	 * black or white (`red!60`, `red!60!black`).
	 */
	private propsColorRow(
		parent: HTMLElement,
		label: string,
		clearLabel: string,
		onChange: (value: string | null) => void,
		options: { noneLabel?: string } = {},
	): ColorControl {
		const row = this.el('div', 'luatikz-ve-props-row luatikz-ve-props-colorrow', parent);
		const head = this.el('div', 'luatikz-ve-colorhead', row);
		this.el('span', 'luatikz-ve-props-label', head).textContent = label;

		const clearBtn = this.el('button', 'luatikz-ve-swatch luatikz-ve-swatch-clear', head);
		clearBtn.type = 'button';
		clearBtn.title = clearLabel;
		clearBtn.setAttribute('aria-label', `${label}: ${clearLabel}`);

		// Optional "none" well (stroke only): writes `draw=none`, an outline
		// that really is transparent — unlike the clear well, which restores
		// the TikZ default (black).
		let noneBtn: HTMLButtonElement | null = null;
		if (options.noneLabel) {
			noneBtn = this.el('button', 'luatikz-ve-swatch luatikz-ve-swatch-none', head);
			noneBtn.type = 'button';
			noneBtn.title = options.noneLabel;
			noneBtn.setAttribute('aria-label', `${label}: ${options.noneLabel}`);
		}

		const swatches = new Map<string, HTMLButtonElement>();

		// The picked base color and the shade applied on top of it. Slider
		// moves re-derive the expression from the stored base, so repeated
		// adjustments never stack mixes onto mixes.
		let base: string | null = null;
		let shade = 0;

		const emit = () => {
			onChange(base === null ? null : applyColorShade(base, shade));
		};

		const picker = this.buildInlinePicker(row, label, hex => {
			const color = hexToTikzColor(hex);
			if (!color) {
				return;
			}
			base = color;
			setActive(swatches.has(color) ? color : '__custom__');
			emit();
		});

		const bands = this.el('div', 'luatikz-ve-swatch-bands', row);
		const grid = this.el('div', 'luatikz-ve-swatches luatikz-ve-swatches-palette', bands);
		grid.setAttribute('role', 'group');
		grid.setAttribute('aria-label', `${label}: palette`);

		const shadeRow = this.el('div', 'luatikz-ve-props-row luatikz-ve-props-shaderow', parent);
		this.el('span', 'luatikz-ve-props-label', shadeRow).textContent = 'Shade';
		const slider = this.el('input', 'luatikz-ve-props-shade', shadeRow);
		slider.type = 'range';
		slider.min = '-90';
		slider.max = '90';
		slider.step = '5';
		slider.value = '0';
		slider.title = 'Shade: darker ← 0 → lighter';
		slider.setAttribute('aria-label', `${label}: shade (darker to lighter)`);

		const setActive = (active: string | null) => {
			clearBtn.classList.toggle('is-active', active === null);
			noneBtn?.classList.toggle('is-active', active === '__none__');
			for (const [name, btn] of swatches) {
				btn.classList.toggle('is-active', active === name);
			}
			picker.setActive(active === '__custom__');
		};

		clearBtn.addEventListener('click', () => {
			base = null;
			shade = 0;
			slider.value = '0';
			setActive(null);
			onChange(null);
		}, { signal: this.ac.signal });

		noneBtn?.addEventListener('click', () => {
			base = null;
			shade = 0;
			slider.value = '0';
			setActive('__none__');
			onChange('none');
		}, { signal: this.ac.signal });

		// One factory for both bands: every swatch registers in the same
		// `swatches` map, so active-state sync, `set` and `setDisabled` treat
		// a document color exactly like a palette one.
		const addSwatch = (
			into: HTMLElement,
			name: string,
			hex: string,
			title: string,
			extraClass = '',
		): HTMLButtonElement => {
			const btn = this.el('button', `luatikz-ve-swatch${extraClass ? ` ${extraClass}` : ''}`, into);
			btn.type = 'button';
			btn.title = title;
			btn.dataset.color = name;
			btn.dataset.hex = hex;
			btn.setAttribute('aria-label', `${label}: ${title}`);
			btn.style.setProperty('--luatikz-swatch', hex);
			btn.addEventListener('click', () => {
				base = name;
				setActive(name);
				picker.set(hex);
				emit();
			}, { signal: this.ac.signal });
			swatches.set(name, btn);
			return btn;
		};

		for (const swatch of SWATCH_ROWS) {
			addSwatch(grid, swatch.name, swatch.hex, swatch.title);
		}

		// Colors the fence already declares that are not a swatch above.
		// Rebuilt on every panel sync, because the set changes as the user
		// edits — including declarations typed by hand in the source panel.
		const diagramGrid = this.el('div', 'luatikz-ve-swatches luatikz-ve-swatches-diagram', bands);
		diagramGrid.setAttribute('role', 'group');
		diagramGrid.setAttribute('aria-label', `${label}: colors used in this diagram`);
		const diagramSwatches = new Set<string>();
		const refreshDiagramBand = (): void => {
			const entries = documentColorEntries()
				.filter(entry => diagramSwatches.has(entry.name) || !swatches.has(entry.name));
			const wanted = entries.map(entry => entry.name).join('\u0000');
			if (wanted === diagramGrid.dataset.names) {
				return;
			}
			diagramGrid.dataset.names = wanted;
			for (const name of diagramSwatches) {
				swatches.delete(name);
			}
			diagramSwatches.clear();
			diagramGrid.textContent = '';
			diagramGrid.classList.toggle('is-empty', entries.length === 0);
			for (const entry of entries) {
				addSwatch(
					diagramGrid,
					entry.name,
					rgbToHex(entry.rgb),
					`${entry.name} (in this diagram)`,
					'luatikz-ve-swatch-diagram',
				);
				diagramSwatches.add(entry.name);
			}
		};
		refreshDiagramBand();

		slider.addEventListener('change', () => {
			const value = Number.parseFloat(slider.value);
			shade = Number.isFinite(value) ? value : 0;
			if (base !== null) {
				emit();
			}
		}, { signal: this.ac.signal });

		return {
			set: value => {
				refreshDiagramBand();
				if (!value || (value === 'none' && noneBtn)) {
					base = null;
					shade = 0;
					slider.value = '0';
					setActive(value === 'none' && noneBtn ? '__none__' : null);
					return;
				}
				const split = splitColorShade(value);
				base = split.base;
				shade = split.shade;
				slider.value = String(split.shade);
				const rgb = tikzColorToRgb(split.base) ?? tikzColorToRgb(value);
				if (rgb) {
					picker.set(rgbToHex(rgb));
				}
				setActive(swatches.has(split.base) ? split.base : rgb ? '__custom__' : null);
			},
			setDisabled: disabled => {
				clearBtn.disabled = disabled;
				slider.disabled = disabled;
				picker.setDisabled(disabled);
				if (noneBtn) {
					noneBtn.disabled = disabled;
				}
				for (const btn of swatches.values()) {
					btn.disabled = disabled;
				}
			},
		};
	}

	/**
	 * A compact color row for the secondary colors — gradient endpoints and
	 * pattern color: an `<input type=color>`, an optional clear button, and
	 * the same palette as the Stroke/Fill rows in a single compact strip.
	 *
	 * The palette is here too because the Style panel should offer one set of
	 * colors, not two: picking a gradient endpoint used to drop you into the
	 * OS color wheel with no way to reach the palette entry you had just used
	 * for the stroke. The basic-xcolor and "in this diagram" bands are left
	 * out deliberately — three full three-band grids would dominate the panel,
	 * and the free input still reaches any color at all.
	 *
	 * A `div`, not a `label`: a `<label>` wrapping the color input means every
	 * click inside it opens the OS picker, which would make the palette
	 * swatches unusable.
	 */
	private propsMiniColor(
		parent: HTMLElement,
		label: string,
		clearLabel: string | null,
		initial: string | null,
		onChange: () => void,
	): MiniColorControl {
		const row = this.el('div', 'luatikz-ve-props-row luatikz-ve-props-minicolor', parent);
		const labelEl = this.el('label', 'luatikz-ve-props-label', row);
		labelEl.textContent = label;
		const input = this.el('input', 'luatikz-ve-swatch-custom', row);
		input.type = 'color';
		input.setAttribute('aria-label', label);
		const inputId = `luatikz-ve-mini-${label.replace(/[^a-zA-Z0-9]+/g, '-').toLowerCase()}`;
		input.id = inputId;
		labelEl.htmlFor = inputId;
		let paletteButtons: HTMLButtonElement[] = [];
		let value: string | null = initial;
		const reflect = () => {
			const rgb = value !== null ? tikzColorToRgb(value) : null;
			if (rgb) {
				input.value = rgbToHex(rgb);
			}
			row.classList.toggle('is-clear', value === null);
			for (const btn of paletteButtons) {
				btn.classList.toggle('is-active', btn.dataset.color === value);
			}
		};
		reflect();
		input.addEventListener('change', () => {
			const color = hexToTikzColor(input.value);
			if (color) {
				value = color;
				reflect();
				onChange();
			}
		}, { signal: this.ac.signal });
		let clearBtn: HTMLButtonElement | null = null;
		if (clearLabel) {
			clearBtn = this.el('button', 'luatikz-ve-minicolor-clear', row);
			clearBtn.type = 'button';
			clearBtn.textContent = '×';
			clearBtn.title = clearLabel;
			clearBtn.setAttribute('aria-label', `${label}: ${clearLabel}`);
			clearBtn.addEventListener('click', event => {
				event.preventDefault();
				value = null;
				reflect();
				onChange();
			}, { signal: this.ac.signal });
		}
		const strip = this.el('div', 'luatikz-ve-swatches luatikz-ve-swatches-mini', row);
		strip.setAttribute('role', 'group');
		strip.setAttribute('aria-label', `${label}: palette`);
		paletteButtons = DIAGRAM_PALETTE.map(color => {
			const btn = this.el('button', 'luatikz-ve-swatch', strip);
			btn.type = 'button';
			btn.title = color.label;
			btn.dataset.color = color.tex;
			btn.setAttribute('aria-label', `${label}: ${color.label}`);
			btn.style.setProperty('--luatikz-swatch', `#${color.hex}`);
			btn.addEventListener('click', event => {
				event.preventDefault();
				value = color.tex;
				reflect();
				onChange();
			}, { signal: this.ac.signal });
			return btn;
		});
		reflect();

		return {
			row,
			get: () => value,
			set: next => {
				value = next;
				reflect();
			},
			setDisabled: disabled => {
				input.disabled = disabled;
				if (clearBtn) {
					clearBtn.disabled = disabled;
				}
				for (const btn of paletteButtons) {
					btn.disabled = disabled;
				}
			},
		};
	}

	private buildPropsPanel(): void {
		const panel = this.propsPanel;
		this.el('div', 'luatikz-ve-props-title', panel).textContent = 'Style';
		this.propsScopeEl = this.el('div', 'luatikz-ve-props-scope', panel);

		// Two sliders, not one: an outline and an interior are routinely
		// wanted at different opacities (a translucent fill under a solid
		// border is the common case), and TikZ has had the separate keys all
		// along. Each one sits directly under the color it fades, below that
		// color's Shade slider — grouped with its color rather than parked
		// among the line options, where "Stroke opacity" and "Fill opacity"
		// read as two more selects.
		const opacitySlider = (label: string, apply: (value: number) => void) => {
			const row = this.el('label', 'luatikz-ve-props-row luatikz-ve-props-opacityrow', panel);
			// "Opacity" on screen, under the color it belongs to; the full
			// name is still what a screen reader announces.
			this.el('span', 'luatikz-ve-props-label', row).textContent = 'Opacity';
			const input = this.el('input', 'luatikz-ve-props-opacity', row);
			input.setAttribute('aria-label', label);
			input.type = 'range';
			input.min = '0';
			input.max = '1';
			input.step = '0.05';
			input.value = '1';
			input.addEventListener('change', () => {
				apply(Number.parseFloat(input.value));
			}, { signal: this.ac.signal });
			return input;
		};

		this.propsControls.stroke = this.propsColorRow(panel, 'Stroke', 'Default (black)',
			value => this.applyStyle({ strokeColor: value }),
			{ noneLabel: 'None — no outline' });
		this.propsControls.strokeOpacity = opacitySlider('Stroke opacity',
			value => this.applyStyle({ strokeOpacity: value }));
		this.propsControls.fill = this.propsColorRow(panel, 'Fill', 'None',
			value => this.applyStyle({ fillColor: value }));
		this.propsControls.fillOpacity = opacitySlider('Fill opacity',
			value => this.applyStyle({ fillOpacity: value }));

		this.propsControls.fillStyle = this.propsSelect(panel, 'Fill style', [
			['solid', 'Solid'],
			['vertical', 'Gradient: vertical'],
			['horizontal', 'Gradient: horizontal'],
			['radial', 'Gradient: radial'],
			['ball', 'Ball shade'],
			['pattern', 'Pattern'],
		], () => this.applyFillStyle());

		this.propsControls.shadeFrom = this.propsMiniColor(panel, 'From color', null,
			'blue!60', () => this.applyFillStyle());
		this.propsControls.shadeTo = this.propsMiniColor(panel, 'To color', null,
			'white', () => this.applyFillStyle());
		const angleRow = this.el('label', 'luatikz-ve-props-row', panel);
		this.el('span', 'luatikz-ve-props-label', angleRow).textContent = 'Shading angle';
		const angle = this.el('input', 'luatikz-ve-props-sides', angleRow);
		angle.type = 'number';
		angle.min = '-180';
		angle.max = '180';
		angle.step = '15';
		angle.value = '0';
		angle.addEventListener('change', () => this.applyFillStyle(), { signal: this.ac.signal });
		this.propsControls.shadeAngle = angle;
		this.shadeRows = [this.propsControls.shadeFrom.row];
		this.shadeToRow = this.propsControls.shadeTo.row;
		this.shadeAngleRow = angleRow;

		this.propsControls.patternName = this.propsSelect(
			panel,
			'Pattern',
			PATTERN_NAMES.map(name => [name, name] as [string, string]),
			() => this.applyFillStyle(),
		);
		this.propsControls.patternColor = this.propsMiniColor(panel, 'Pattern color', 'Default (black)',
			null, () => this.applyFillStyle());
		// `closest` instead of instanceof checks: elements from a popout
		// window's document are not instances of this realm's HTMLElement.
		const patternNameRow = this.propsControls.patternName.closest('.luatikz-ve-props-row');
		this.patternRows = [
			...(patternNameRow ? [patternNameRow as HTMLElement] : []),
			this.propsControls.patternColor.row,
		];
		this.updateFillStyleRows('solid');

		this.propsControls.width = this.propsSelect(panel, 'Width', [
			['default', 'Default'], ['thin', 'Thin'], ['thick', 'Thick'], ['very thick', 'Very thick'],
		], value => this.applyStyle({ lineWidth: value as ObjectStyle['lineWidth'] }));
		this.propsControls.dash = this.propsSelect(panel, 'Dash', [
			['solid', 'Solid'], ['dashed', 'Dashed'], ['dotted', 'Dotted'],
		], value => this.applyStyle({ dash: value as StyleEdit['dash'] }));
		// No "Arrows" select: which ends carry a head is what the Line and
		// Arrow tools are for, and a sticky value here was inherited by
		// everything drawn afterwards — including circuit components, which
		// came out with an arrowhead on one lead.
		this.propsControls.arrowTip = this.propsSelect(
			panel,
			'Arrow tip',
			ARROW_TIP_KINDS.map(kind =>
				[kind, kind === 'default' ? 'Arrow (default)' : kind] as [string, string]),
			value => this.applyStyle({
				arrowTip: value === 'default' ? null : value as ArrowTipKind,
			}),
		);

		const roundedRow = this.el('label', 'luatikz-ve-props-row', panel);
		const rounded = this.el('input', undefined, roundedRow);
		rounded.type = 'checkbox';
		this.el('span', 'luatikz-ve-props-label', roundedRow).textContent = 'Rounded corners';
		rounded.addEventListener('change', () => {
			this.applyStyle({ roundedCorners: rounded.checked });
		}, { signal: this.ac.signal });
		this.propsControls.rounded = rounded;

		const textRow = this.el('label', 'luatikz-ve-props-row luatikz-ve-props-node-text', panel);
		this.el('span', 'luatikz-ve-props-label', textRow).textContent = 'Node text';
		const nodeText = this.el('input', 'luatikz-ve-props-text', textRow);
		nodeText.type = 'text';
		nodeText.addEventListener('change', () => this.applyNodeText(nodeText.value), { signal: this.ac.signal });
		this.propsControls.nodeText = nodeText;

		const sidesRow = this.el('label', 'luatikz-ve-props-row', panel);
		this.el('span', 'luatikz-ve-props-label', sidesRow).textContent = 'Polygon sides / star points';
		const sides = this.el('input', 'luatikz-ve-props-sides', sidesRow);
		sides.type = 'number';
		sides.min = '3';
		sides.max = '12';
		sides.value = String(this.polygonSides);
		sides.addEventListener('change', () => {
			const value = Number.parseInt(sides.value, 10);
			if (Number.isFinite(value) && value >= 3 && value <= 12) {
				this.polygonSides = value;
				this.starSpikes = value;
			}
		}, { signal: this.ac.signal });
		this.propsControls.sides = sides;

		const smoothingRow = this.el('label', 'luatikz-ve-props-row', panel);
		this.el('span', 'luatikz-ve-props-label', smoothingRow).textContent = 'Freehand smoothing';
		const smoothing = this.el('input', 'luatikz-ve-props-smoothing', smoothingRow);
		smoothing.type = 'range';
		smoothing.min = '2';
		smoothing.max = '32';
		smoothing.step = '1';
		smoothing.value = String(this.freehandSmoothingPx);
		smoothing.addEventListener('change', () => {
			const value = Number.parseFloat(smoothing.value);
			if (Number.isFinite(value)) {
				this.freehandSmoothingPx = value;
			}
		}, { signal: this.ac.signal });
		this.propsControls.smoothing = smoothing;

		const snapRow = this.el('label', 'luatikz-ve-props-row', panel);
		const snapShapes = this.el('input', undefined, snapRow);
		snapShapes.type = 'checkbox';
		snapShapes.checked = this.snapFreehandShapes;
		this.el('span', 'luatikz-ve-props-label', snapRow).textContent = 'Snap to shapes';
		snapRow.title = 'Turn a released freehand stroke into a clean line, '
			+ 'rectangle, circle or polygon when it clearly is one.';
		snapShapes.addEventListener('change', () => {
			this.snapFreehandShapes = snapShapes.checked;
		}, { signal: this.ac.signal });
		this.propsControls.snapShapes = snapShapes;

	}

	/* ---------------------------------------------------------------------- */
	/* picture panel                                                           */
	/* ---------------------------------------------------------------------- */

	/**
	 * Options that belong to the whole picture rather than one object: the
	 * `\begin{tikzpicture}[...]` defaults every diagram ends up retyping
	 * (`>=latex`, `thick`, `every node/.style={font=\Large}`, `scale=`) plus
	 * where the finished image sits in the note.
	 */
	private buildPicturePanel(): void {
		const panel = this.picturePanel;
		this.el('div', 'luatikz-ve-props-title', panel).textContent = 'Picture';
		this.el('div', 'luatikz-ve-props-scope', panel).textContent =
			'Applies to the whole tikzpicture.';

		this.pictureControls.align = this.propsSelect(
			panel,
			'Align in note',
			DIAGRAM_ALIGN_LABELS.map(([value, label]) => [value, label] as [string, string]),
			value => this.applyDiagramAlignment(value as DiagramAlign),
		);

		const offsetRow = this.el('label', 'luatikz-ve-props-row', panel);
		this.el('span', 'luatikz-ve-props-label', offsetRow).textContent = 'Nudge X (em)';
		const offsetX = this.el('input', 'luatikz-ve-props-sides', offsetRow);
		offsetX.type = 'number';
		offsetX.min = '-40';
		offsetX.max = '40';
		offsetX.step = '0.5';
		offsetX.placeholder = '0';
		offsetX.title = 'Shift the diagram sideways from its alignment, in em';
		offsetX.addEventListener('change', () => {
			this.applyDiagramOffsetX(offsetX.value);
		}, { signal: this.ac.signal });
		this.pictureControls.offsetX = offsetX;

		this.pictureControls.width = this.propsSelect(
			panel,
			'Width in note',
			PICTURE_WIDTH_PRESETS.map(([value, label]) => [value, label] as [string, string]),
			value => this.applyDiagramWidth(value),
		);

		this.pictureControls.arrowTip = this.propsSelect(
			panel,
			'Arrow tips',
			PICTURE_ARROW_TIPS.map(([value, label]) => [value, label] as [string, string]),
			value => this.applyPictureOptions({ arrowTip: value as PictureArrowTip }),
		);

		this.pictureControls.lineWidth = this.propsSelect(
			panel,
			'Line width',
			PICTURE_LINE_WIDTHS.map(([value, label]) => [value, label] as [string, string]),
			value => this.applyPictureOptions({ lineWidth: value as PictureLineWidth }),
		);

		this.pictureControls.nodeFont = this.propsSelect(
			panel,
			'Node font',
			PICTURE_FONT_SIZES.map(([value, label]) => [value, label] as [string, string]),
			value => this.applyPictureOptions({ nodeFont: value as PictureFontSize }),
		);

		const scaleRow = this.el('label', 'luatikz-ve-props-row', panel);
		this.el('span', 'luatikz-ve-props-label', scaleRow).textContent = 'Scale';
		const scale = this.el('input', 'luatikz-ve-props-sides', scaleRow);
		scale.type = 'number';
		scale.min = '0.1';
		scale.max = '10';
		scale.step = '0.1';
		scale.placeholder = '1';
		scale.addEventListener('change', () => {
			const parsed = Number.parseFloat(scale.value);
			this.applyPictureOptions({
				scale: Number.isFinite(parsed) && parsed > 0 ? parsed : null,
			});
		}, { signal: this.ac.signal });
		this.pictureControls.scale = scale;

		const distanceRow = this.el('label', 'luatikz-ve-props-row', panel);
		this.el('span', 'luatikz-ve-props-label', distanceRow).textContent = 'Node distance';
		const distance = this.el('input', 'luatikz-ve-props-text', distanceRow);
		distance.type = 'text';
		distance.placeholder = '2cm';
		distance.addEventListener('change', () => {
			this.applyPictureOptions({ nodeDistance: distance.value });
		}, { signal: this.ac.signal });
		this.pictureControls.nodeDistance = distance;

		// Everything the panel does not model is shown, not hidden: the user
		// needs to know those options are still on the picture.
		this.pictureControls.extra = this.el('div', 'luatikz-ve-picture-extra', panel);
	}

	/** The picture the panel reads and writes: the first real one in the fence. */
	private panelPicture(): ScenePicture {
		return this.scene.pictures[0] ?? insertionPicture(this.scene);
	}

	refreshPicturePanel(): void {
		const controls = this.pictureControls;
		if (!controls.align) {
			return;
		}
		const picture = this.panelPicture();
		const state = parsePictureOptions(picture.optionsText);

		controls.align.value = parseDiagramAlign(this.scene.source);
		if (controls.width) {
			this.syncWidthOptions(controls.width, parseDiagramWidth(this.scene.source) ?? '');
		}
		if (controls.offsetX) {
			const offset = parseDiagramOffsetX(this.scene.source);
			// The directive is a CSS length; the control edits the em number.
			controls.offsetX.value = offset ? offset.replace(/[a-z%]+$/i, '') : '';
		}
		if (controls.arrowTip) controls.arrowTip.value = state.arrowTip;
		if (controls.lineWidth) controls.lineWidth.value = state.lineWidth;
		if (controls.nodeFont) controls.nodeFont.value = state.nodeFont;
		if (controls.scale) {
			controls.scale.value = state.scale === null ? '' : String(state.scale);
		}
		if (controls.nodeDistance) controls.nodeDistance.value = state.nodeDistance;

		if (controls.extra) {
			// textContent, not innerHTML: the leftover tokens are user text.
			controls.extra.textContent = '';
			if (state.rest.length) {
				this.el('span', 'luatikz-ve-props-label', controls.extra).textContent = 'Also set';
				this.el('code', undefined, controls.extra).textContent = state.rest.join(', ');
			}
		}
	}

	/**
	 * Rewrite the environment's `[...]` group only. A fence with no
	 * `\begin{tikzpicture}` at all is wrapped in one first — the options have
	 * to live somewhere, and the wrapper is what the renderer adds anyway.
	 */
	private applyPictureOptions(edit: PictureOptionEdit): void {
		const picture = this.panelPicture();
		const nextOptions = applyPictureOptionEdit(picture.optionsText, edit);

		if (picture.implicit) {
			const body = this.scene.source;
			const group = formatPictureOptionGroup(nextOptions);
			const trimmedEnd = body.replace(/\s+$/, '');
			this.commitPatches([{
				oldSpan: { from: 0, to: body.length },
				replacement: `\\begin{tikzpicture}${group}\n${trimmedEnd}\n\\end{tikzpicture}\n`,
			}]);
			this.announce('Wrapped the fence in a tikzpicture to hold its options.');
			return;
		}

		const span = picture.optionsSpan ?? { from: picture.beginSpan.to, to: picture.beginSpan.to };
		this.commitPatches([{
			oldSpan: span,
			replacement: formatPictureOptionGroup(nextOptions),
		}]);
	}

	/**
	 * Keep the preset list and the fence in agreement: a width written by
	 * hand that is not a preset is offered as one, so selecting something
	 * else and coming back does not lose it.
	 */
	private syncWidthOptions(select: HTMLSelectElement, current: string): void {
		const presets = PICTURE_WIDTH_PRESETS.map(([value]) => value);
		const extra = select.querySelector<HTMLOptionElement>('option[data-custom="true"]');
		if (current && !presets.includes(current)) {
			const option = extra ?? this.el('option', undefined, select);
			option.dataset.custom = 'true';
			option.value = current;
			option.textContent = `${current} (from the source)`;
		} else {
			extra?.remove();
		}
		select.value = current;
	}

	/**
	 * How wide the finished diagram is drawn in the note, written as the
	 * plugin's `% width=` directive. TikZ sizes a picture in absolute LaTeX
	 * units, which says nothing about the reading column, so this is the one
	 * control that can make a diagram fill the note on every screen.
	 */
	private applyDiagramWidth(raw: string): void {
		const body = this.scene.source;
		const width = normalizeDiagramWidth(raw);
		const existing = widthDirectiveSpan(body);

		if (!width) {
			if (existing) {
				// Drop the whole line, newline included, rather than leaving
				// an empty comment behind.
				const to = Math.min(body.length, existing.to + 1);
				this.commitPatches([{ oldSpan: { from: existing.from, to }, replacement: '' }]);
			}
			this.announce('Diagram shown at its natural size.');
			return;
		}

		const directive = formatWidthDirective(width);
		this.commitPatches(existing
			? [{ oldSpan: existing, replacement: directive }]
			: [{ oldSpan: { from: 0, to: 0 }, replacement: `${directive}\n` }]);
		this.announce(`Diagram width ${width}.`);
	}

	/**
	 * Horizontal nudge away from the alignment, as `% offset-x=`. Alignment
	 * puts the diagram in one of five places; this moves it from there, so
	 * "centered, three em to the left" is expressible without giving up
	 * centering altogether.
	 */
	private applyDiagramOffsetX(raw: string): void {
		const body = this.scene.source;
		const offset = normalizeDiagramOffsetX(raw);
		const existing = offsetXDirectiveSpan(body);

		if (!offset) {
			if (existing) {
				const to = Math.min(body.length, existing.to + 1);
				this.commitPatches([{ oldSpan: { from: existing.from, to }, replacement: '' }]);
			}
			this.announce('Diagram back on its alignment.');
			return;
		}

		const directive = formatOffsetXDirective(offset);
		this.commitPatches(existing
			? [{ oldSpan: existing, replacement: directive }]
			: [{ oldSpan: { from: 0, to: 0 }, replacement: `${directive}\n` }]);
		this.announce(`Diagram nudged ${offset}.`);
	}

	/**
	 * Where the rendered diagram sits in the note, written as the plugin's
	 * `% align=` directive line: a comment to TikZ, so it never reaches the
	 * compiler, and the one place both the reading view and the floating
	 * preview already read alignment from.
	 */
	private applyDiagramAlignment(align: DiagramAlign): void {
		const body = this.scene.source;
		const directive = formatAlignDirective(align);
		const existing = alignDirectiveSpan(body);

		if (existing) {
			this.commitPatches([{ oldSpan: existing, replacement: directive }]);
		} else {
			this.commitPatches([{ oldSpan: { from: 0, to: 0 }, replacement: `${directive}\n` }]);
		}
		this.announce(`Diagram aligned ${align}.`);
	}

	/* ---------------------------------------------------------------------- */
	/* lifecycle                                                               */
	/* ---------------------------------------------------------------------- */

	destroy(): void {
		if (this.destroyed) {
			return;
		}
		this.destroyed = true;
		this.router.cancelActive();
		this.clearFreehandHold();
		this.closeTextInput(false);
		if (this.rafHandle !== null) {
			const win = this.doc.defaultView;
			win?.cancelAnimationFrame(this.rafHandle);
			this.rafHandle = null;
		}
		if (this.sourceEditTimer !== null) {
			const win = this.doc.defaultView;
			win?.clearTimeout(this.sourceEditTimer);
			this.sourceEditTimer = null;
		}
		this.resizeObserver?.disconnect();
		this.resizeObserver = null;
		this.ac.abort();
		clearDocumentColors();
		this.root.remove();
	}

	private observeResize(): void {
		const win = this.doc.defaultView;
		if (!win || typeof win.ResizeObserver !== 'function') {
			return;
		}
		this.resizeObserver = new win.ResizeObserver(() => {
			const rect = this.canvasWrap.getBoundingClientRect();
			if (rect.width > 0 && rect.height > 0) {
				this.viewBox = matchAspect(this.viewBox, rect.width / rect.height);
				this.dirtyView = true;
				this.requestRender();
			}
		});
		this.resizeObserver.observe(this.canvasWrap);
	}

	/** Re-read the fence body (after external edits, undo, or our own write). */
	syncFromBlock(block: TikzBlock): void {
		if (this.gesture || this.router.mode !== 'idle') {
			this.pendingSync = block;
			return;
		}
		if (block.source === this.scene.source) {
			return;
		}
		this.scene = parseTikzScene(block.source);
		this.rebuildFromScene();
		this.requestRender();
	}

	private flushPendingSync(): void {
		if (!this.pendingSync) {
			return;
		}
		const block = this.pendingSync;
		this.pendingSync = null;
		this.syncFromBlock(block);
	}

	private rebuildFromScene(): void {
		// Every path that replaces `this.scene` lands here, so this is the one
		// place the color resolver needs to learn the fence's \definecolor
		// names — without them a palette color previews as the fallback text
		// color on the canvas while compiling correctly.
		setDocumentColorSource(this.scene.source);
		this.geometries = resolveSceneGeometry(this.scene);
		this.ghosts = resolveLockedGhosts(this.scene);
		// Fold ghost primitives into locked geometries so hit testing, fit,
		// and marquee bounds see them.
		this.geometries = this.geometries.map(geometry => {
			if (geometry.object.type !== 'locked') {
				return geometry;
			}
			const ghost = this.ghosts.get(geometry.object.id);
			return ghost ? withGhostPrimitives(geometry, ghost) : geometry;
		});
		const alive = new Set(this.scene.objects.map(object => object.id));
		for (const id of [...this.selection]) {
			if (!alive.has(id)) {
				this.selection.delete(id);
			}
		}
		this.dirtyScene = true;
		this.dirtyOverlay = true;
		this.hoveredObjectId = null;
		if (this.doc.activeElement !== this.sourceTextarea) {
			this.sourceTextarea.value = this.scene.source;
		}
		this.renderSourceHighlight();
		this.renderDiagnostics();
		this.updatePropsFromSelection();
		this.refreshObjectsPanel();
		this.refreshPicturePanel();
	}

	/** Compiled result from the authoritative pipeline (or an error). */
	setCompileResult(result: RenderImageResult | null, rendering: boolean): void {
		this.compiledCard.classList.toggle('is-rendering', rendering);
		if (result?.ok && result.dataUrl) {
			this.compiledImg.src = result.dataUrl;
			this.compiledCard.classList.remove('has-error');
			this.compiledCard.classList.add('has-output');
			if (result.svgText) {
				this.updateUnderlay(result.svgText);
			}
		} else if (result && !result.ok) {
			this.compiledCard.classList.add('has-error');
			const message = result.error ?? 'Render failed';
			this.announce(`Compile error: ${message}`);
			this.renderDiagnostics(message, result.userLine);
		}
	}

	/**
	 * Refresh the compiled background layer. The user draws on top of the
	 * real diagram; the wireframe object layer dims to an affordance and the
	 * approximate ghosts disappear entirely while an underlay is present.
	 */
	private updateUnderlay(svgText: string): void {
		if (svgText === this.underlayText) {
			return;
		}
		const firstUnderlay = this.underlayText === null;
		const built = buildCompiledUnderlay(this.doc, svgText);
		this.layerCompiled.textContent = '';
		if (!built || !built.bbox) {
			// Output without the calibration bbox (TikZJax on mobile) cannot
			// be aligned to the canvas coordinate system — a 1:1 embed lands
			// at arbitrary DVI coordinates and reads as a duplicate of every
			// object beside the wireframe. Skip the underlay entirely; the
			// compiled card still shows the real render.
			this.underlayText = built ? svgText : null;
			this.underlaySourceSnapshot = null;
			this.underlayBoundsCm = null;
			this.svg.classList.remove('has-underlay');
			return;
		}
		this.layerCompiled.appendChild(built.wrapper);
		this.underlayText = svgText;
		// Statements present in the source this underlay was compiled from can
		// drop their approximate circuit wireframes: the real symbol is on the
		// canvas now. Freshly placed components stay wireframe-visible until
		// their own compile lands.
		this.underlaySourceSnapshot = this.scene.source;
		this.underlayBoundsCm = built.bbox
			? {
				minX: built.bbox.minX / PT_PER_CM,
				minY: built.bbox.minY / PT_PER_CM,
				maxX: built.bbox.maxX / PT_PER_CM,
				maxY: built.bbox.maxY / PT_PER_CM,
			}
			: null;
		this.svg.classList.add('has-underlay');
		this.alignUnderlay(built);
		this.dirtyScene = true;
		// The first compiled output can reveal the diagram's true extent;
		// refit unless the user is mid-gesture.
		if (firstUnderlay && !this.gesture && this.router.mode === 'idle' && !this.clickDraft) {
			this.fitView();
		}
		this.requestRender();
	}

	/**
	 * Exact placement for LuaLaTeX output: measure the calibration markers'
	 * on-screen centers, convert them into canvas user space through the same
	 * CTM path the coordinate picker uses, and solve the uniform transform
	 * that puts them on the bbox corners they mark. Alignment is measured
	 * once per compile and is zoom-invariant (the underlay lives inside the
	 * canvas user space). SVGs without markers (TikZJax) keep the 1:1 embed,
	 * matching the assumption the mobile pick fallback already makes.
	 */
	private alignUnderlay(underlay: CompiledUnderlay): void {
		if (!underlay.bbox) {
			return;
		}
		try {
			underlay.wrapper.removeAttribute('transform');
			let minCenter: { x: number; y: number } | null = null;
			let maxCenter: { x: number; y: number } | null = null;
			for (const path of Array.from(underlay.nested.querySelectorAll('path[fill]'))) {
				const fill = path.getAttribute('fill') ?? '';
				const isMin = !minCenter && fillMatchesMarker(fill, CAL_MARKER_MIN_RGB);
				const isMax = !maxCenter && fillMatchesMarker(fill, CAL_MARKER_MAX_RGB);
				if (!isMin && !isMax) {
					continue;
				}
				const rect = path.getBoundingClientRect();
				const cm = this.clientToCm(rect.left + rect.width / 2, rect.top + rect.height / 2);
				if (!cm) {
					continue;
				}
				const center = { x: cm.x * PT_PER_CM, y: -cm.y * PT_PER_CM };
				if (isMin) {
					minCenter = center;
				} else {
					maxCenter = center;
				}
				if (minCenter && maxCenter) {
					break;
				}
			}
			if (!minCenter || !maxCenter) {
				return;
			}
			const transform = underlayCalibrationTransform(underlay.bbox, minCenter, maxCenter);
			if (transform) {
				underlay.wrapper.setAttribute(
					'transform',
					`translate(${transform.tx} ${transform.ty}) scale(${transform.s})`,
				);
			}
		} catch {
			// No layout engine (jsdom) or detached canvas: keep the 1:1 embed.
		}
	}

	/* ---------------------------------------------------------------------- */
	/* view                                                                    */
	/* ---------------------------------------------------------------------- */

	private aspect(): number {
		const rect = this.canvasWrap.getBoundingClientRect();
		return rect.width > 0 && rect.height > 0 ? rect.width / rect.height : 1.5;
	}

	private pxPerPt(): number {
		const rect = this.svg.getBoundingClientRect();
		return rect.width > 0 ? rect.width / this.viewBox.w : 1;
	}

	fitView(): void {
		const scene = sceneBounds(this.geometries);
		const compiled = this.underlayBoundsCm;
		let bounds = scene ?? compiled;
		if (scene && compiled) {
			bounds = {
				minX: Math.min(scene.minX, compiled.minX),
				minY: Math.min(scene.minY, compiled.minY),
				maxX: Math.max(scene.maxX, compiled.maxX),
				maxY: Math.max(scene.maxY, compiled.maxY),
			};
		}
		this.viewBox = fitViewBox(bounds, this.aspect());
		this.dirtyView = true;
	}

	private zoomBy(factor: number): void {
		const focus = {
			x: this.viewBox.x + this.viewBox.w / 2,
			y: this.viewBox.y + this.viewBox.h / 2,
		};
		this.viewBox = zoomViewBox(this.viewBox, factor, focus);
		this.dirtyView = true;
		this.requestRender();
	}

	private clientToCm(clientX: number, clientY: number): TikzCoordinate | null {
		return clientPointToTikzCoordinate(this.svg, clientX, clientY);
	}

	private pxToCm(px: number): number {
		return px / Math.max(this.pxPerPt() * PT_PER_CM, 1e-6);
	}

	/* ---------------------------------------------------------------------- */
	/* rendering                                                               */
	/* ---------------------------------------------------------------------- */

	private requestRender(): void {
		if (this.renderQueued || this.destroyed) {
			return;
		}
		this.renderQueued = true;
		const win = this.doc.defaultView;
		if (!win || typeof win.requestAnimationFrame !== 'function') {
			this.renderQueued = false;
			this.renderNow();
			return;
		}
		this.rafHandle = win.requestAnimationFrame(() => {
			this.rafHandle = null;
			this.renderQueued = false;
			this.renderNow();
		});
	}

	private renderContext(): RenderContext {
		return { doc: this.doc, pxPerPt: this.pxPerPt() };
	}

	renderNow(): void {
		if (this.destroyed) {
			return;
		}
		const context = this.renderContext();
		if (this.dirtyView) {
			this.svg.setAttribute('viewBox', formatViewBox(this.viewBox));
			if (this.gridOn) {
				renderGridLayer(context, this.layerGrid, this.viewBox, this.gridStepCm);
			} else {
				this.layerGrid.textContent = '';
			}
			// Handle/hairline sizes depend on zoom.
			this.dirtyScene = true;
			this.dirtyOverlay = true;
			this.dirtyView = false;
		}
		if (this.dirtyScene) {
			this.layerObjects.textContent = '';
			this.layerGhost.textContent = '';
			for (const geometry of this.geometries) {
				if (geometry.object.type === 'locked') {
					const primitives = this.ghosts.get(geometry.object.id);
					if (primitives) {
						this.layerGhost.appendChild(
							renderGhostGroup(context, geometry.object.id, primitives),
						);
					}
					continue;
				}
				const group = renderObjectGroup(context, geometry);
				// A circuit glyph is an approximation; once the compiled
				// underlay includes its statement, the real symbol replaces
				// it and the wireframe would only double-draw ("grey ghost
				// behind the component"). Hide it entirely in that case.
				if (this.isApproxCircuitObject(geometry.object)
					&& this.underlaySourceSnapshot !== null
					&& this.underlaySourceSnapshot.includes(
						this.scene.source.slice(geometry.object.span.from, geometry.object.span.to))) {
					group.classList.add('luatikz-ve-object-approx');
				}
				this.layerObjects.appendChild(group);
			}
			this.dirtyScene = false;
		}
		if (this.dirtyOverlay) {
			this.renderOverlay(context);
			this.dirtyOverlay = false;
		}
	}

	/**
	 * Objects whose wireframe is an approximation of a circuitikz symbol —
	 * `to[...]` bipoles and empty point nodes (ground, junction dot). Their
	 * wireframes hide once the compiled underlay shows the real symbol.
	 */
	private isApproxCircuitObject(object: SceneObject): boolean {
		if (object.type === 'path') {
			return object.elements.some(element =>
				element.kind === 'toOp' && circuitBipoleName(element.options) !== null);
		}
		if (object.type === 'node') {
			return object.text.trim() === ''
				&& /(?:^|[,\s])(?:ground|circ|ocirc)\s*(?:,|$)/.test(object.options);
		}
		return false;
	}

	private selectedGeometries(): ObjectGeometry[] {
		return this.geometries.filter(geometry => this.selection.has(geometry.object.id));
	}

	private renderOverlay(context: RenderContext): void {
		const selected = this.selectedGeometries();
		const handles = this.tool === 'select'
			? selected.flatMap(geometry => geometry.handles)
			: [];
		renderSelectionOverlay(
			context, this.layerOverlay, selected, handles,
			this.rotateHandleInfo()?.grip ?? null,
		);
		this.renderDraft(context);
	}

	/**
	 * Rotation grip above the selection: position plus the pivot (selection
	 * center). Null when the Select tool is inactive or nothing rotatable is
	 * selected.
	 */
	private rotateHandleInfo(
		geometries: readonly ObjectGeometry[] = this.selectedGeometries(),
	): { grip: TikzCoordinate; pivot: TikzCoordinate } | null {
		if (this.tool !== 'select') {
			return null;
		}
		const selected = geometries
			.filter(geometry => geometry.object.type !== 'locked' && geometry.bounds);
		if (!selected.length) {
			return null;
		}
		let minX = Number.POSITIVE_INFINITY;
		let minY = Number.POSITIVE_INFINITY;
		let maxX = Number.NEGATIVE_INFINITY;
		let maxY = Number.NEGATIVE_INFINITY;
		for (const geometry of selected) {
			const bounds = geometry.bounds!;
			minX = Math.min(minX, bounds.minX);
			minY = Math.min(minY, bounds.minY);
			maxX = Math.max(maxX, bounds.maxX);
			maxY = Math.max(maxY, bounds.maxY);
		}
		const pivot = { x: (minX + maxX) / 2, y: (minY + maxY) / 2 };
		return {
			pivot,
			grip: { x: pivot.x, y: maxY + this.pxToCm(26) },
		};
	}

	/** The circuit tool's follow-the-cursor glyph, when one should show. */
	private circuitPreviewPrimitives(): ScenePrimitive[] | null {
		if (this.tool !== 'circuit' || !this.circuitHover || this.gesture || this.clickDraft) {
			return null;
		}
		const at = this.circuitHover;
		const spec = this.circuitComponent;
		if (!spec.bipole) {
			return circuitNodeGlyphPrimitives(spec.nodeShape ?? 'ground', at);
		}
		const half = CIRCUIT_SPAN_CM / 2;
		return toSegmentPrimitives(
			{ x: at.x - half, y: at.y },
			{ x: at.x + half, y: at.y },
			spec.bipole,
		);
	}

	private draftPrimitives(): ScenePrimitive[] {
		const gesture = this.gesture;
		const primitives: ScenePrimitive[] = [];
		const circuitPreview = this.circuitPreviewPrimitives();
		if (circuitPreview) {
			return circuitPreview;
		}
		if (this.clickDraft) {
			const { points, hover } = this.clickDraft;
			const all = hover ? [...points, hover] : points;
			if (this.clickDraft.tool === 'arc-line' || this.clickDraft.tool === 'arc-arrow') {
				// One click: the chord follows the pointer. Two: the curve
				// itself does, bending through wherever the pointer is — so
				// the arc is visible before it is committed, not after.
				const [start, end] = points;
				if (end) {
					primitives.push(hover
						? bendPrimitive(start, end, clampBend(bendThroughPoint(start, end, hover)))
						: { kind: 'segment', a: start, b: end });
				} else if (hover) {
					primitives.push({ kind: 'segment', a: start, b: hover });
				}
				for (const point of points) {
					primitives.push({ kind: 'circle', center: point, rx: 0.05, ry: 0.05 });
				}
				return primitives;
			}
			if (this.clickDraft.tool === 'path') {
				for (let index = 1; index < all.length; index++) {
					primitives.push({ kind: 'segment', a: all[index - 1], b: all[index] });
				}
			} else if (all.length >= 2) {
				let previous = all[0];
				for (const segment of catmullRomToBezier(all)) {
					primitives.push({ kind: 'bezier', a: previous, c1: segment.c1, c2: segment.c2, b: segment.to });
					previous = segment.to;
				}
			}
			for (const point of points) {
				primitives.push({ kind: 'circle', center: point, rx: 0.05, ry: 0.05 });
			}
			return primitives;
		}
		if (!gesture) {
			return primitives;
		}
		if (gesture.kind === 'freehand') {
			if (gesture.recognized) {
				return this.recognizedPrimitives(gesture.recognized);
			}
			for (const segment of freehandPreviewSegments(
				gesture.draft, this.freehandSmoothingPx, this.pxToCm(1),
			)) {
				if (segment.kind === 'line') {
					primitives.push({ kind: 'segment', a: segment.from, b: segment.to });
				} else {
					primitives.push({ kind: 'bezier', a: segment.from, c1: segment.c1, c2: segment.c2, b: segment.to });
				}
			}
			return primitives;
		}
		if (gesture.kind === 'marquee') {
			primitives.push({ kind: 'rect', a: gesture.start, b: gesture.current });
			return primitives;
		}
		if (gesture.kind === 'shape') {
			const { tool, start } = gesture;
			const current = gesture.shift
				&& (tool === 'line' || tool === 'arrow' || tool === 'double-arrow')
				? axisConstrain(gesture.current, start)
				: gesture.current;
			switch (tool) {
				case 'line':
				case 'arrow':
				case 'double-arrow':
					primitives.push({ kind: 'segment', a: start, b: current });
					break;
				case 'rect':
				case 'rounded-rect':
				case 'grid-path':
					primitives.push({ kind: 'rect', a: start, b: current });
					break;
				case 'axes': {
					const axes = axesEndpoints(start, current);
					if (axes) {
						primitives.push({ kind: 'segment', a: axes.x.from, b: axes.x.to });
						primitives.push({ kind: 'segment', a: axes.y.from, b: axes.y.to });
					}
					break;
				}
				case 'circle': {
					const radius = Math.hypot(current.x - start.x, current.y - start.y);
					primitives.push({ kind: 'circle', center: start, rx: radius, ry: radius });
					break;
				}
				case 'ellipse':
				case 'diamond': {
					const rx = Math.abs(current.x - start.x);
					const ry = Math.abs(current.y - start.y);
					if (tool === 'ellipse') {
						primitives.push({ kind: 'circle', center: start, rx, ry });
					} else {
						const points = diamondPoints(start, rx || 0.01, ry || 0.01);
						for (let index = 0; index < points.length; index++) {
							primitives.push({
								kind: 'segment',
								a: points[index],
								b: points[(index + 1) % points.length],
							});
						}
					}
					break;
				}
				case 'triangle':
				case 'polygon':
				case 'star': {
					const radius = Math.hypot(current.x - start.x, current.y - start.y);
					if (radius > 1e-3) {
						const points = tool === 'triangle'
							? polygonPoints(start, radius, 3)
							: tool === 'polygon'
								? polygonPoints(start, radius, this.polygonSides)
								: starPoints(start, radius, 0.5, this.starSpikes);
						for (let index = 0; index < points.length; index++) {
							primitives.push({
								kind: 'segment',
								a: points[index],
								b: points[(index + 1) % points.length],
							});
						}
					}
					break;
				}
				case 'arc': {
					const arc = this.arcFromChord(start, current);
					if (arc) {
						primitives.push({
							kind: 'arc',
							center: arc.center,
							radius: arc.radius,
							startDeg: arc.startAngle,
							endDeg: arc.endAngle,
						});
					}
					break;
				}
			}
		}
		return primitives;
	}

	/**
	 * The point a gesture is currently about to commit, if any.
	 *
	 * Only interesting for its anchor: the position is already drawn by the
	 * draft itself.
	 */
	private livePoint(): AnchoredPoint | null {
		const gesture = this.gesture;
		if (gesture && (gesture.kind === 'handle' || gesture.kind === 'shape')) {
			return gesture.current;
		}
		if (this.clickDraft?.hover) {
			return this.clickDraft.hover;
		}
		return this.tool === 'circuit' ? this.circuitHover : null;
	}

	/**
	 * A ring on the terminal a gesture is about to attach to.
	 *
	 * Landing on a pin and landing a hair off it look identical otherwise —
	 * both draw a wire ending in the same place — and the difference only
	 * shows up later, when the component is moved and one of them follows.
	 */
	private pinIndicatorPrimitives(): ScenePrimitive[] {
		const live = this.livePoint();
		if (!live?.ref) {
			return [];
		}
		const radius = this.pxToCm(7);
		return [{ kind: 'circle', center: { x: live.x, y: live.y }, rx: radius, ry: radius }];
	}

	private renderDraft(context: RenderContext): void {
		this.layerDraft.textContent = '';
		const primitives = [...this.draftPrimitives(), ...this.pinIndicatorPrimitives()];
		if (!primitives.length) {
			return;
		}
		const group = svgEl(this.doc, 'g', { class: 'luatikz-ve-draft' });
		if (this.circuitPreviewPrimitives()) {
			group.classList.add('luatikz-ve-circuit-preview');
		}
		const strokePt = Math.max(0.4, 1 / Math.max(context.pxPerPt, 1e-6));
		group.setAttribute('stroke-width', String(strokePt));
		group.setAttribute('fill', 'none');
		for (const primitive of primitives) {
			const el = this.primitiveForDraft(context, primitive);
			if (el) {
				group.appendChild(el);
			}
		}
		this.layerDraft.appendChild(group);
	}

	private primitiveForDraft(context: RenderContext, primitive: ScenePrimitive): SVGElement | null {
		const geometry: ObjectGeometry = {
			object: { id: '__draft__', pictureIndex: 0, span: { from: 0, to: 0 }, type: 'locked', reason: '', command: null },
			primitives: [primitive],
			handles: [],
			filled: false,
			bounds: null,
		};
		const group = renderGhostGroup(context, '__draft__', geometry.primitives);
		group.classList.remove('luatikz-ve-ghost');
		group.classList.add('luatikz-ve-draft-shape');
		// The ± / meter letters of a circuit preview (nodeMark text) are
		// filled via the .luatikz-ve-draft-shape stylesheet rule.
		return group;
	}

	/* ---------------------------------------------------------------------- */
	/* tools and selection                                                     */
	/* ---------------------------------------------------------------------- */

	setTool(tool: EditorToolId): void {
		if (this.clickDraft && (tool as string) !== this.clickDraft.tool) {
			this.cancelClickDraft();
		}
		this.tool = tool;
		this.circuitHover = null;
		for (const [id, btn] of this.toolButtons) {
			const active = id === tool;
			btn.classList.toggle('is-active', active);
			btn.setAttribute('aria-pressed', String(active));
		}
		for (const [, group] of this.toolGroups) {
			const member = group.spec.members.find(spec => spec.tool === tool);
			group.button.classList.toggle('is-active', !!member);
			group.button.setAttribute('aria-pressed', String(!!member));
			// The button adopts the active member's icon, so the row shows
			// which variant is armed without opening the menu.
			const name = member ? member.icon : group.spec.icon;
			if (name !== group.iconName) {
				group.iconName = name;
				group.button.querySelector('svg')?.remove();
				const icon = iconEl(this.doc, name);
				if (icon) {
					group.button.insertBefore(icon, group.button.firstChild);
				}
			}
			for (const [id, item] of group.items) {
				const active = id === tool;
				item.classList.toggle('is-active', active);
				item.setAttribute('aria-checked', String(active));
			}
			this.toggleToolGroupMenu(group.spec.id, false);
		}

		const shapeSpec = SHAPE_TOOL_BUTTONS.find(spec => spec.tool === tool);
		this.shapesButton.classList.toggle('is-active', !!shapeSpec);
		this.shapesButton.setAttribute('aria-pressed', String(!!shapeSpec));
		// The Shapes button adopts the active shape's icon.
		const iconName: EditorIconName = shapeSpec ? shapeSpec.icon : 'shapes';
		if (iconName !== this.shapesButtonIconName) {
			this.shapesButtonIconName = iconName;
			this.shapesButton.querySelector('svg')?.remove();
			const icon = iconEl(this.doc, iconName);
			if (icon) {
				this.shapesButton.insertBefore(icon, this.shapesButton.firstChild);
			}
		}
		for (const [id, item] of this.shapeMenuItems) {
			const active = id === tool;
			item.classList.toggle('is-active', active);
			item.setAttribute('aria-checked', String(active));
		}
		this.toggleShapeMenu(false);

		// The Circuit button adopts the active component's icon.
		const isCircuit = tool === 'circuit';
		this.circuitButton.classList.toggle('is-active', isCircuit);
		this.circuitButton.setAttribute('aria-pressed', String(isCircuit));
		const circuitIcon: EditorIconName = isCircuit ? `c-${this.circuitComponent.id}` : 'circuit';
		if (circuitIcon !== this.circuitButtonIconName) {
			this.circuitButtonIconName = circuitIcon;
			this.circuitButton.querySelector('svg')?.remove();
			const icon = iconEl(this.doc, circuitIcon);
			if (icon) {
				this.circuitButton.insertBefore(icon, this.circuitButton.firstChild);
			}
		}
		for (const items of [this.circuitMenuItems, this.circuitRecentItems]) {
			for (const [id, item] of items) {
				const active = isCircuit && id === this.circuitComponent.id;
				item.classList.toggle('is-active', active);
				item.setAttribute('aria-checked', String(active));
			}
		}
		this.toggleCircuitMenu(false);

		this.svg.classList.toggle('is-pan-tool', tool === 'pan');
		this.dirtyOverlay = true;
		this.requestRender();
		this.announce(isCircuit ? `${this.circuitComponent.label} circuit tool` : `${tool} tool`);
	}

	get selectionIds(): string[] {
		return [...this.selection];
	}

	private setSelection(ids: Iterable<string>): void {
		this.selection = new Set(ids);
		this.dirtyOverlay = true;
		this.updatePropsFromSelection();
		this.renderSourceHighlight();
		this.refreshObjectsPanel();
		this.requestRender();
	}

	/**
	 * Move the selection one object forward or back in source order, panning
	 * the view to it.
	 *
	 * Returns false at the ends of the list, where the caller must let Tab
	 * fall through to the normal focus order — a canvas that swallows Tab in
	 * both directions traps the keyboard, which is worse than having no
	 * keyboard selection at all. Multi-selections restart from one end: there
	 * is no sensible "next" from several at once.
	 */
	private cycleSelection(direction: 1 | -1): boolean {
		const objects = this.scene.objects;
		if (!objects.length) {
			return false;
		}
		const from = this.selection.size === 1
			? objects.findIndex(object => this.selection.has(object.id))
			: -1;
		const next = from === -1
			? (direction === 1 ? 0 : objects.length - 1)
			: from + direction;
		if (next < 0 || next >= objects.length) {
			return false;
		}
		const object = objects[next];
		this.setSelection([object.id]);
		const bounds = this.geometries
			.find(geometry => geometry.object.id === object.id)?.bounds;
		if (bounds) {
			this.viewBox = revealViewBox(this.viewBox, bounds);
			this.dirtyView = true;
			this.requestRender();
		}
		this.announce(`${this.objectLabel(
			this.scene.source.slice(object.span.from, object.span.to),
		)} — ${next + 1} of ${objects.length}.`);
		return true;
	}

	private updatePropsFromSelection(): void {
		const controls = this.propsControls;
		const selected = this.selectedGeometries();
		const editable = selected.filter(geometry => geometry.object.type !== 'locked');
		const lockedOnly = selected.length > 0 && editable.length === 0;

		// Nothing is said about an empty selection: the panel is then the
		// defaults for the next object, which is what it looks like, and a
		// line of explanation sat above the colors on every single open.
		if (this.propsScopeEl) {
			this.propsScopeEl.textContent = selected.length === 0
				? ''
				: lockedOnly
					? 'Source-only statement — style it in the Source panel.'
					: `Editing ${editable.length} selected object${editable.length === 1 ? '' : 's'}.`;
			this.propsScopeEl.classList.toggle('luatikz-ve-hidden', selected.length === 0);
		}
		controls.stroke?.setDisabled(lockedOnly);
		controls.fill?.setDisabled(lockedOnly);
		controls.shadeFrom?.setDisabled(lockedOnly);
		controls.shadeTo?.setDisabled(lockedOnly);
		controls.patternColor?.setDisabled(lockedOnly);
		for (const control of [
			controls.width, controls.dash, controls.arrowTip,
			controls.fillStyle, controls.shadeAngle, controls.patternName,
			controls.strokeOpacity, controls.fillOpacity,
			controls.rounded, controls.nodeText,
		]) {
			if (control) {
				control.disabled = lockedOnly;
			}
		}

		const first = editable[0]?.object;
		// With a selection the panel mirrors its first editable object; with
		// none it mirrors the defaults that edits would change.
		// A `\shade`/`\shadedraw`/`\pattern` statement says what it fills with
		// in its command name, so the panel has to read that too — otherwise
		// it would show "Solid" for a gradient and quietly flatten it on the
		// next edit.
		const style = first && first.type !== 'locked'
			? {
				...commandImpliedStyle(first.type === 'path' ? first.command : null),
				...parseOptionStyle(first.options),
			}
			: selected.length ? {} : { ...this.styleDefaults };
		controls.stroke?.set(style.strokeColor ?? null);
		controls.fill?.set(style.fillColor ?? null);
		const fillMode = style.shading ? style.shading.kind : style.pattern ? 'pattern' : 'solid';
		if (controls.fillStyle) {
			controls.fillStyle.value = fillMode;
		}
		this.updateFillStyleRows(fillMode);
		if (style.shading) {
			controls.shadeFrom?.set(style.shading.from);
			if (style.shading.kind !== 'ball') {
				controls.shadeTo?.set(style.shading.to);
			}
			if (controls.shadeAngle) {
				controls.shadeAngle.value = String(style.shading.angle ?? 0);
			}
		}
		if (style.pattern && controls.patternName) {
			const known = (PATTERN_NAMES as readonly string[]).includes(style.pattern.name);
			if (known) {
				controls.patternName.value = style.pattern.name;
			}
			controls.patternColor?.set(style.pattern.color ?? null);
		}
		if (controls.width) {
			controls.width.value = style.lineWidth ?? 'default';
		}
		if (controls.dash) {
			controls.dash.value = style.dash ?? 'solid';
		}
		if (controls.arrowTip) {
			controls.arrowTip.value = style.arrowTip ?? 'default';
		}
		// A statement written with the combined `opacity=` shows that value in
		// both sliders; the specific keys win where they are present.
		if (controls.strokeOpacity) {
			controls.strokeOpacity.value = String(style.strokeOpacity ?? style.opacity ?? 1);
		}
		if (controls.fillOpacity) {
			controls.fillOpacity.value = String(style.fillOpacity ?? style.opacity ?? 1);
		}
		if (controls.rounded) {
			controls.rounded.checked = !!style.roundedCorners;
		}
		if (controls.nodeText) {
			controls.nodeText.value = first && first.type === 'node' ? first.text : '';
		}
	}

	/** Visibility of the contextual gradient/pattern rows for a fill mode. */
	private updateFillStyleRows(mode: string): void {
		const gradient = mode === 'vertical' || mode === 'horizontal'
			|| mode === 'radial' || mode === 'ball';
		for (const row of this.shadeRows) {
			row.classList.toggle('luatikz-ve-hidden', !gradient);
		}
		this.shadeToRow?.classList.toggle('luatikz-ve-hidden', !gradient || mode === 'ball');
		this.shadeAngleRow?.classList.toggle(
			'luatikz-ve-hidden',
			mode !== 'vertical' && mode !== 'horizontal',
		);
		for (const row of this.patternRows) {
			row.classList.toggle('luatikz-ve-hidden', mode !== 'pattern');
		}
	}

	/** Apply the Fill-style select and its contextual inputs as one edit. */
	private applyFillStyle(): void {
		const controls = this.propsControls;
		const mode = controls.fillStyle?.value ?? 'solid';
		this.updateFillStyleRows(mode);
		// `\shade`, `\shadedraw` and `\pattern` carry the fill action in the
		// command, so changing the fill style changes the command with it.
		const retarget = (want: 'solid' | 'shading' | 'pattern') =>
			(object: SceneObject) => object.type === 'path'
				? fillModeCommand(object.command, want)
				: null;
		if (mode === 'solid') {
			this.applyStyle({ shading: null, pattern: null }, retarget('solid'));
			return;
		}
		if (mode === 'pattern') {
			const name = controls.patternName?.value || PATTERN_NAMES[0];
			const color = controls.patternColor?.get() ?? null;
			this.applyStyle({
				pattern: { name, ...(color ? { color } : {}) },
				shading: null,
			}, retarget('pattern'));
			return;
		}
		const angleValue = Number.parseFloat(controls.shadeAngle?.value ?? '0');
		const angle = Number.isFinite(angleValue) && angleValue !== 0 ? angleValue : undefined;
		this.applyStyle({
			shading: {
				kind: mode as ShadingKind,
				from: controls.shadeFrom?.get() ?? 'blue!60',
				to: controls.shadeTo?.get() ?? 'white',
				...(angle !== undefined ? { angle } : {}),
			},
			pattern: null,
		}, retarget('shading'));
	}

	/* ---------------------------------------------------------------------- */
	/* committing changes                                                      */
	/* ---------------------------------------------------------------------- */

	/**
	 * Prerequisites inserted at the top of the fence when a committed change
	 * starts needing them: the `patterns` TikZ library (hoisted into the
	 * preamble by the compile pipeline), declarations for the editor's own
	 * patterns (diagonal stripes, the wide line variants), and the circuitikz
	 * setting that keeps american source +/− signs upright. The `.initial`
	 * form is deliberate: the mobile engine bundles an older circuitikz where
	 * the plain key would be an unknown-key error.
	 */
	private patternLibraryPatches(patches: readonly SourcePatch[]): SourcePatch[] {
		const replacements = patches.map(patch => patch.replacement).join('\n');
		// Palette and custom colors are written as names (`luatikzBlue`,
		// `luatikzC1F77B4`) so the source stays readable and the color stays
		// exact; each needs its \definecolor the first time it is used here.
		const lines: string[] = missingColorDeclarations(replacements, this.scene.source);
		if (/\bpattern(?: color)?=/.test(replacements)) {
			if (!/\\usetikzlibrary\s*\{[^}]*\bpatterns\b/.test(this.scene.source)) {
				lines.push('\\usetikzlibrary{patterns}');
			}
			for (const [name, declaration] of Object.entries(EDITOR_PATTERN_DECLARATIONS)) {
				if (replacements.includes(`pattern=${name}`)
					&& !this.scene.source.includes(`\\pgfdeclarepatternformonly{${name}}`)) {
					lines.push(declaration);
				}
			}
		}
		// Every source drawn with +/- signs needs the rotation fix, the
		// dependent (controlled) voltage source included.
		if (/american (?:controlled )?voltage source/.test(replacements)
			&& !this.scene.source.includes('sources/symbol/sign rotation')) {
			lines.push('\\ctikzset{sources/symbol/sign rotation/.initial=auto}');
		}
		// circuitikz draws bipole bodies at `bipoles/thickness` times the
		// path's line width — 2 by default — so a resistor's zigzag came out
		// visibly heavier than the leads running into it. The per-class key
		// thins the zigzag alone: the leads are part of the path and keep its
		// own width. 1, not less: below the path's width the zigzag starts
		// looking like a different pen from the wire it sits on.
		if (RESISTOR_BIPOLE_RE.test(replacements)
			&& !this.scene.source.includes('resistors/thickness')) {
			lines.push(`\\ctikzset{resistors/thickness=${RESISTOR_THICKNESS}}`);
		}
		if (!lines.length) {
			return [];
		}
		return [{ oldSpan: { from: 0, to: 0 }, replacement: `${lines.join('\n')}\n` }];
	}

	/** Apply patches to the fence, resync, and schedule the compile. */
	private commitPatches(patches: SourcePatch[]): boolean {
		if (!patches.length) {
			return false;
		}
		patches = [...this.patternLibraryPatches(patches), ...patches];
		const ok = this.host.applyPatches(this.scene.source, patches);
		if (!ok) {
			this.announce('Edit skipped: the source changed underneath.');
			const block = this.host.getBlock();
			if (block) {
				this.scene = parseTikzScene(block.source);
				this.rebuildFromScene();
				this.requestRender();
			}
			return false;
		}
		const block = this.host.getBlock();
		if (block) {
			this.scene = parseTikzScene(block.source);
			this.rebuildFromScene();
		}
		this.requestRender();
		this.host.requestCompile();
		return true;
	}

	/** Insert a generated statement and select the resulting object. */
	private commitNewStatement(statementText: string): void {
		const picture = insertionPicture(this.scene);
		const patches = insertStatementPatches(this.scene, picture, statementText);
		const beforeIds = new Set(this.scene.objects.map(object => object.id));
		if (this.commitPatches(patches)) {
			const added = this.scene.objects.filter(object =>
				object.pictureIndex === picture.index && !beforeIds.has(object.id));
			const last = added[added.length - 1]
				?? this.scene.objects[this.scene.objects.length - 1];
			if (last) {
				this.setSelection([last.id]);
			}
		}
	}

	deleteSelection(): void {
		// Every selected object can be deleted — including source-only ones:
		// deletion is span-based, needs no understanding of the statement, and
		// is one normal undo step.
		const selected = this.selectedGeometries();
		if (!selected.length) {
			return;
		}
		const patches = selected.flatMap(geometry =>
			deleteObjectPatches(this.scene.source, geometry.object));
		this.setSelection([]);
		this.commitPatches(patches);
		this.announce(`Deleted ${selected.length} object${selected.length === 1 ? '' : 's'}.`);
	}

	duplicateSelection(): void {
		const selected = this.selectedGeometries()
			.filter(geometry => geometry.object.type !== 'locked');
		if (!selected.length) {
			return;
		}
		const patches = selected.flatMap(geometry =>
			duplicateObjectPatches(this.scene.source, geometry.object));
		this.commitPatches(patches);
		this.announce('Duplicated selection.');
	}

	/**
	 * Send the selection to the front or the back of its picture.
	 *
	 * In TikZ z-order *is* statement order, so this moves whole statements
	 * rather than setting a property. Selections spanning several pictures
	 * are reordered within each one; the patches stay disjoint, so it is a
	 * single undo step.
	 */
	reorderSelection(to: 'front' | 'back'): void {
		const selected = this.selectedGeometries()
			.filter(geometry => geometry.object.type !== 'locked');
		if (!selected.length) {
			this.announce('Select something first.');
			return;
		}
		const byPicture = new Map<number, SceneObject[]>();
		for (const geometry of selected) {
			const list = byPicture.get(geometry.object.pictureIndex) ?? [];
			list.push(geometry.object);
			byPicture.set(geometry.object.pictureIndex, list);
		}
		const patches: SourcePatch[] = [];
		for (const [pictureIndex, objects] of byPicture) {
			const siblings = this.scene.objects
				.filter(object => object.pictureIndex === pictureIndex);
			const order = new Map(siblings.map((object, index) => [object.id, index]));
			objects.sort((one, other) =>
				(order.get(one.id) ?? 0) - (order.get(other.id) ?? 0));
			patches.push(...reorderObjectsPatches(
				this.scene.source, objects, siblings, to,
			));
		}
		if (!patches.length) {
			this.announce(`Already at the ${to}.`);
			return;
		}
		// Object ids are positional (`p0:s3`), so reordering renames them.
		// The moved statements land as a run at one end of each picture, which
		// is how the selection is found again after the re-parse.
		const counts = [...byPicture].map(([pictureIndex, objects]) =>
			[pictureIndex, objects.length] as const);
		if (this.commitPatches(patches)) {
			const kept: string[] = [];
			for (const [pictureIndex, count] of counts) {
				const siblings = this.scene.objects
					.filter(object => object.pictureIndex === pictureIndex);
				const run = to === 'front' ? siblings.slice(-count) : siblings.slice(0, count);
				kept.push(...run.map(object => object.id));
			}
			this.setSelection(kept);
			this.announce(`Moved to the ${to}.`);
		}
	}

	copySelection(): void {
		const selected = this.selectedGeometries()
			.filter(geometry => geometry.object.type !== 'locked');
		if (!selected.length) {
			return;
		}
		this.clipboard = selected.map(geometry =>
			this.scene.source.slice(geometry.object.span.from, geometry.object.span.to));
		const fragment = this.clipboard.join('\n');
		const win = this.doc.defaultView;
		void win?.navigator?.clipboard?.writeText?.(fragment)?.catch(() => {
			// System clipboard is best-effort; the internal buffer always works.
		});
		this.announce(`Copied ${selected.length} object${selected.length === 1 ? '' : 's'} as TikZ.`);
	}

	pasteClipboard(): void {
		if (!this.clipboard.length) {
			return;
		}
		const scratchScene = parseTikzScene(this.clipboard.join('\n'));
		const shifted = scratchScene.objects
			.filter(object => object.type !== 'locked')
			.map(object => translatedStatementText(scratchScene.source, object, 0.5, -0.5));
		const texts = shifted.length ? shifted : this.clipboard;
		// One insert = one undo step, however many objects were copied.
		this.commitNewStatement(texts.map(text => text.trim()).join('\n'));
	}

	/**
	 * Apply a style edit to the selection, or to the defaults for new objects
	 * when nothing is selected.
	 *
	 * `commandFor` is for the handful of commands that are an option in
	 * disguise: it returns the command a statement should carry after the
	 * edit, or null to leave it alone.
	 */
	private applyStyle(
		edit: StyleEdit,
		commandFor?: (object: SceneObject) => string | null,
	): void {
		const selected = this.selectedGeometries()
			.filter(geometry => geometry.object.type !== 'locked');
		// The panel always shows "the current style", so an edit sets the
		// defaults for what comes next even when it also restyles a
		// selection. Without this, picking a color with a shape selected left
		// the painter and the next drawn object on the previous color — the
		// panel said red and the bucket poured black.
		this.mergeStyleDefaults(edit);
		if (!selected.length) {
			return;
		}
		const patches = selected.flatMap(geometry => {
			const command = commandFor?.(geometry.object) ?? null;
			return [
				...(command ? commandRewritePatches(geometry.object, command) : []),
				...styleEditPatches(this.scene.source, geometry.object, edit),
			];
		});
		this.commitPatches(patches);
	}

	private mergeStyleDefaults(edit: StyleEdit): void {
		const defaults = this.styleDefaults;
		if (edit.strokeColor !== undefined) {
			defaults.strokeColor = edit.strokeColor ?? undefined;
		}
		if (edit.fillColor !== undefined) {
			defaults.fillColor = edit.fillColor ?? undefined;
			// Mirror the option-level rules: a solid fill replaces a gradient,
			// and clearing the fill drops the pattern too.
			defaults.shading = undefined;
			if (!edit.fillColor) {
				defaults.pattern = undefined;
			}
		}
		if (edit.lineWidth !== undefined) {
			defaults.lineWidth = edit.lineWidth ?? undefined;
		}
		if (edit.dash !== undefined) {
			defaults.dash = edit.dash ?? undefined;
		}
		if (edit.arrows !== undefined) {
			defaults.arrows = edit.arrows ?? undefined;
		}
		if (edit.arrowTip !== undefined) {
			defaults.arrowTip = edit.arrowTip ?? undefined;
		}
		if (edit.shading !== undefined) {
			defaults.shading = edit.shading ?? undefined;
			if (edit.shading) {
				defaults.fillColor = undefined;
				defaults.pattern = undefined;
			}
		}
		if (edit.pattern !== undefined) {
			defaults.pattern = edit.pattern ?? undefined;
			if (edit.pattern) {
				defaults.shading = undefined;
			}
		}
		if (edit.strokeOpacity !== undefined) {
			defaults.strokeOpacity = edit.strokeOpacity ?? undefined;
		}
		if (edit.fillOpacity !== undefined) {
			defaults.fillOpacity = edit.fillOpacity ?? undefined;
		}
		if (edit.roundedCorners !== undefined) {
			defaults.roundedCorners = edit.roundedCorners ?? undefined;
		}
	}

	/**
	 * The Style panel's defaults, cut down to what the thing being drawn can
	 * actually use.
	 *
	 * The panel is one set of defaults for every tool, which is right for a
	 * color and wrong for everything that only belongs to one kind of
	 * object. Drawing an arrow and then dropping a resistor gave the
	 * resistor an arrowhead on one lead; a fill picked for a circle rode
	 * along into the next wire. What a new object carries is now decided by
	 * what it is, not by what was drawn before it.
	 *
	 *  - `stroke`: color, width, dash and opacity. For wires and components,
	 *    which have no interior and never carry a head of their own.
	 *  - `shape`: everything except the arrow keys.
	 */
	private styleFor(kind: 'stroke' | 'shape'): ObjectStyle {
		const {
			arrows, arrowTip, fillColor, fillOpacity, shading, pattern, roundedCorners,
			...rest
		} = this.styleDefaults;
		if (kind === 'stroke') {
			return rest;
		}
		return {
			...rest,
			...(fillColor !== undefined ? { fillColor } : {}),
			...(fillOpacity !== undefined ? { fillOpacity } : {}),
			...(shading !== undefined ? { shading } : {}),
			...(pattern !== undefined ? { pattern } : {}),
			...(roundedCorners !== undefined ? { roundedCorners } : {}),
		};
	}

	/**
	 * Set the bend on every selected `to` path.
	 *
	 * Nothing is remembered between arcs: each is drawn through a point of
	 * its own, so the previous one's angle is not a useful default.
	 */
	private applyBend(bendDeg: number): void {
		const selected = this.selectedGeometries()
			.filter(geometry => geometry.object.type === 'path');
		const patches = selected.flatMap(geometry =>
			setBendPatches(this.scene.source, geometry.object, bendDeg));
		if (patches.length) {
			this.commitPatches(patches);
		}
	}

	private applyNodeText(text: string): void {
		const selected = this.selectedGeometries();
		const node = selected.find(geometry => geometry.object.type === 'node');
		if (!node) {
			return;
		}
		const object = node.object as SceneNodeObject;
		if (!object.textSpan) {
			return;
		}
		// Math bodies keep their $…$ untouched; plain text gets Hebrew runs
		// wrapped in \he{} automatically.
		const replacement = text.includes('$') ? text : wrapHebrewRuns(text);
		this.commitPatches([{ oldSpan: object.textSpan, replacement }]);
	}

	/* ---------------------------------------------------------------------- */
	/* snapping                                                                */
	/* ---------------------------------------------------------------------- */

	private snapContext(excludeObjectId?: string): SnapContext {
		return {
			gridStepCm: this.gridStepCm,
			snapToGrid: this.snapOn,
			snapToObjects: this.snapOn,
			candidates: snapCandidates(this.geometries, excludeObjectId),
			pins: pinCandidates(this.scene, excludeObjectId),
			toleranceCm: this.pxToCm(8),
		};
	}

	/**
	 * The point a draw gesture should use: axis-constrained if Shift is held,
	 * then snapped.
	 *
	 * Returns the terminal's name alongside the position when the point landed
	 * on a pin, so whatever commits the gesture can write `(Q1.gate)`. The
	 * constraint runs first: a Shift-drag that ends up on a pin is still on
	 * that pin, and one that does not is plain numbers.
	 */
	private snapDrawPoint(raw: TikzCoordinate, shift: boolean, anchor?: TikzCoordinate): AnchoredPoint {
		let point = raw;
		if (shift && anchor) {
			point = axisConstrain(point, anchor);
		}
		const snapped = snapPoint(point, this.snapContext());
		return snapped.pin ? { ...snapped.point, ref: snapped.pin.ref } : snapped.point;
	}

	/** Display point → picture coordinates, keeping any terminal anchor. */
	private toSourceAnchored(transform: PictureTransform, point: AnchoredPoint): AnchoredPoint {
		const source = this.toPictureSpace(transform, point);
		return point.ref ? { ...source, ref: point.ref } : source;
	}

	/* ---------------------------------------------------------------------- */
	/* gesture host                                                            */
	/* ---------------------------------------------------------------------- */

	private buildGestureHost() {
		return {
			onToolStart: (pointer: PointerLike) => this.toolStart(pointer),
			onToolMove: (pointer: PointerLike) => this.toolMove(pointer),
			onToolEnd: (pointer: PointerLike) => this.toolEnd(pointer),
			onToolCancel: () => this.toolCancel(),
			onPanStart: (pointer: PointerLike) => {
				this.panLast = { x: pointer.clientX, y: pointer.clientY };
				this.svg.classList.add('is-panning');
			},
			onPanMove: (pointer: PointerLike) => {
				if (!this.panLast) {
					return;
				}
				const dx = pointer.clientX - this.panLast.x;
				const dy = pointer.clientY - this.panLast.y;
				this.panLast = { x: pointer.clientX, y: pointer.clientY };
				this.viewBox = panViewBox(this.viewBox, dx, dy, this.pxPerPt());
				this.dirtyView = true;
				this.requestRender();
			},
			onPanEnd: () => {
				this.panLast = null;
				this.svg.classList.remove('is-panning');
				this.flushPendingSync();
			},
			onPinchStart: (a: PointerLike, b: PointerLike) => {
				const rect = this.svg.getBoundingClientRect();
				const midX = (a.clientX + b.clientX) / 2;
				const midY = (a.clientY + b.clientY) / 2;
				this.pinchStartMidpoint = { x: midX, y: midY };
				this.pinchStartPxPerPt = this.pxPerPt();
				this.pinch = {
					baseBox: { ...this.viewBox },
					baseDistance: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY),
					baseFocus: {
						x: this.viewBox.x + ((midX - rect.left) / Math.max(rect.width, 1)) * this.viewBox.w,
						y: this.viewBox.y + ((midY - rect.top) / Math.max(rect.height, 1)) * this.viewBox.h,
					},
				};
			},
			onPinchMove: (a: PointerLike, b: PointerLike) => {
				if (!this.pinch) {
					return;
				}
				const distance = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
				const midpoint = {
					x: (a.clientX + b.clientX) / 2,
					y: (a.clientY + b.clientY) / 2,
				};
				this.viewBox = pinchViewBox(
					this.pinch, distance, midpoint, this.pinchStartMidpoint, this.pinchStartPxPerPt,
				);
				this.dirtyView = true;
				this.requestRender();
			},
			onPinchEnd: () => {
				this.pinch = null;
				this.flushPendingSync();
			},
			capturePointer: (pointerId: number) => {
				try {
					this.svg.setPointerCapture(pointerId);
				} catch {
					// jsdom and detached nodes have no pointer capture.
				}
			},
			releasePointer: (pointerId: number) => {
				try {
					this.svg.releasePointerCapture(pointerId);
				} catch {
					// Already released.
				}
			},
		};
	}

	private hitToleranceCm(pointerType: string): number {
		return this.pxToCm(pointerType === 'touch' ? 14 : 7);
	}

	private toolStart(pointer: PointerLike): void {
		this.pendingFreehandSnap = null;
		this.root.focus({ preventScroll: true });
		const point = this.clientToCm(pointer.clientX, pointer.clientY);
		if (!point) {
			return;
		}

		if (this.tool === 'select') {
			this.selectStart(pointer, point);
			return;
		}
		if (this.tool === 'text' || this.tool === 'math' || this.tool === 'plot'
			|| this.tool === 'circuit' || this.tool === 'dot') {
			// Circuit components drop with a click at the previewed position;
			// their endpoints are draggable afterwards. The dot is one of
			// them, reached from the Line menu because that is where someone
			// looks for the thing they put on a wire.
			this.gesture = { kind: 'pen-click' };
			return;
		}
		if (this.tool === 'path' || this.tool === 'bezier'
			|| this.tool === 'arc-line' || this.tool === 'arc-arrow') {
			// Arcs are drawn with three clicks, not a drag: a drag can only
			// say where the curve ends, never which way it bulges.
			this.gesture = { kind: 'pen-click' };
			return;
		}
		if (this.tool === 'freehand') {
			this.gesture = {
				kind: 'freehand',
				draft: createFreehandDraft(point, this.pxToCm(1), pointer.pressure ?? 0.5),
				recognized: null,
			};
			this.armFreehandHold(point);
			this.dirtyOverlay = true;
			this.requestRender();
			return;
		}
		const start = this.snapDrawPoint(point, false);
		this.gesture = {
			kind: 'shape',
			tool: this.tool as DragShapeTool,
			start,
			current: start,
			shift: !!pointer.shiftKey,
		};
		this.dirtyOverlay = true;
		this.requestRender();
	}

	private selectStart(pointer: PointerLike, point: TikzCoordinate): void {
		const tolerance = this.hitToleranceCm(pointer.pointerType);
		const rotateInfo = this.rotateHandleInfo();
		if (rotateInfo && Math.hypot(point.x - rotateInfo.grip.x, point.y - rotateInfo.grip.y)
			< Math.max(tolerance, this.pxToCm(12))) {
			this.gesture = {
				kind: 'rotate',
				pivot: rotateInfo.pivot,
				startAngle: Math.atan2(point.y - rotateInfo.pivot.y, point.x - rotateInfo.pivot.x),
				angleDeg: 0,
			};
			return;
		}
		const selectedHandles = this.selectedGeometries().flatMap(geometry => geometry.handles);
		const handle = hitTestHandles(selectedHandles, point, Math.max(tolerance, this.pxToCm(10)));
		if (handle) {
			const objectId = handle.id.split(':').slice(0, 2).join(':');
			this.gesture = {
				kind: 'handle',
				objectId,
				handle,
				current: handle.posCm,
				shift: !!pointer.shiftKey,
				moved: false,
			};
			return;
		}

		// Editable objects win over locked ghosts occupying the same spot.
		const candidateSet = hitTestCandidates(this.geometries, point, tolerance);
		const cycleIds = [...candidateSet.stroke, ...candidateSet.contained]
			.map(geometry => geometry.object.id);
		const hit = candidateSet.stroke[0]
			?? hitTestScene(this.geometries, point, tolerance, { includeLocked: true });
		if (hit && hit.object.type !== 'locked') {
			const id = hit.object.id;
			const wasSelected = !pointer.shiftKey && this.selection.size === 1 && this.selection.has(id);
			if (pointer.shiftKey) {
				const next = new Set(this.selection);
				if (next.has(id)) {
					next.delete(id);
				} else {
					next.add(id);
				}
				this.setSelection(next);
			} else if (!this.selection.has(id)) {
				this.setSelection([id]);
			}
			this.gesture = {
				kind: 'move',
				start: point,
				delta: { dx: 0, dy: 0 },
				objectIds: [...this.selection].filter(objectId =>
					this.geometries.find(geometry => geometry.object.id === objectId)?.object.type !== 'locked'),
				moved: false,
				candidates: cycleIds,
				hitId: id,
				wasSelected,
			};
			return;
		}

		// Grabbing the inside of an already-selected shape moves the selection
		// instead of starting a box selection over it.
		if (!pointer.shiftKey) {
			const insideSelected = this.selectedGeometries().some(geometry =>
				geometry.object.type !== 'locked' && pointInsideGeometry(point, geometry));
			if (insideSelected) {
				const soleId = this.selection.size === 1 ? [...this.selection][0] : null;
				this.gesture = {
					kind: 'move',
					start: point,
					delta: { dx: 0, dy: 0 },
					objectIds: [...this.selection].filter(objectId =>
						this.geometries.find(geometry => geometry.object.id === objectId)?.object.type !== 'locked'),
					moved: false,
					candidates: cycleIds,
					hitId: soleId,
					wasSelected: soleId !== null,
				};
				return;
			}
		}

		// Empty canvas, a locked ghost, or a shape's hollow interior: a drag
		// becomes a box selection; a plain tap (no drag) selects what is under
		// the pointer — including a shape grabbed by its interior — and
		// explains the lock for locked ghosts.
		const contained = hit
			?? containmentHit(this.geometries, point)
			?? containmentHit(this.geometries, point, { includeLocked: true });
		this.gesture = {
			kind: 'marquee',
			start: point,
			current: point,
			additive: !!pointer.shiftKey,
			tapCandidate: contained ? contained.object.id : null,
		};
		if (!pointer.shiftKey && !contained) {
			this.setSelection([]);
		}
	}

	private toolMove(pointer: PointerLike): void {
		const gesture = this.gesture;
		if (!gesture) {
			return;
		}
		const point = this.clientToCm(pointer.clientX, pointer.clientY);
		if (!point) {
			return;
		}
		switch (gesture.kind) {
			case 'shape':
				gesture.current = this.snapDrawPoint(point, !!pointer.shiftKey, gesture.start);
				gesture.shift = !!pointer.shiftKey;
				break;
			case 'freehand': {
				appendFreehandPoint(gesture.draft, point, pointer.pressure ?? 0.5);
				// A real move re-arms the hold-to-snap timer and discards any
				// already-recognized shape — the user was not done after all.
				const anchor = this.freehandHoldAnchor;
				if (!anchor || Math.hypot(point.x - anchor.x, point.y - anchor.y) > this.pxToCm(9)) {
					this.armFreehandHold(point);
					if (gesture.recognized) {
						gesture.recognized = null;
						this.announce('Shape snap cancelled — keep drawing.');
					}
				}
				break;
			}
			case 'move': {
				const raw = { dx: point.x - gesture.start.x, dy: point.y - gesture.start.y };
				if (!gesture.moved
					&& Math.hypot(raw.dx, raw.dy) < CLICK_DRAG_THRESHOLD_CM) {
					return;
				}
				gesture.moved = true;
				const reference = this.moveReferencePoint(gesture.objectIds);
				gesture.delta = reference
					? snapTranslation(reference, raw.dx, raw.dy, this.snapContext())
					: raw;
				this.applyMovePreview(gesture.objectIds, gesture.delta);
				return;
			}
			case 'handle': {
				const snapped = this.snapDrawPoint(point, !!pointer.shiftKey, gesture.handle.posCm);
				gesture.current = snapped;
				gesture.moved = gesture.moved
					|| Math.hypot(point.x - gesture.handle.posCm.x, point.y - gesture.handle.posCm.y)
						> CLICK_DRAG_THRESHOLD_CM;
				this.applyHandlePreview(gesture);
				return;
			}
			case 'rotate': {
				const angle = Math.atan2(point.y - gesture.pivot.y, point.x - gesture.pivot.x);
				let deg = ((angle - gesture.startAngle) * 180) / Math.PI;
				while (deg > 180) {
					deg -= 360;
				}
				while (deg < -180) {
					deg += 360;
				}
				if (pointer.shiftKey) {
					deg = Math.round(deg / 15) * 15;
				}
				gesture.angleDeg = deg;
				this.applyRotatePreview(gesture);
				this.announce(`Rotate ${Math.round(deg)}°`);
				return;
			}
			case 'marquee':
				gesture.current = point;
				break;
			case 'pen-click':
				return;
		}
		this.dirtyOverlay = true;
		this.requestRender();
	}

	private moveReferencePoint(objectIds: string[]): TikzCoordinate | null {
		for (const id of objectIds) {
			const geometry = this.geometries.find(entry => entry.object.id === id);
			const vertex = geometry?.handles.find(handle => handle.kind === 'vertex');
			if (vertex) {
				return vertex.posCm;
			}
		}
		// Handle-less objects (native plots) snap by their bounds corner.
		for (const id of objectIds) {
			const geometry = this.geometries.find(entry => entry.object.id === id);
			if (geometry?.bounds) {
				return { x: geometry.bounds.minX, y: geometry.bounds.minY };
			}
		}
		return null;
	}

	/**
	 * The names of the nodes moving in this gesture.
	 *
	 * A reference to one of them is carried along by that node's own move, so
	 * the statement holding it moves whole, like any other. Only a reference
	 * to something staying behind holds an endpoint back.
	 */
	private movingNodeNames(objectIds: readonly string[]): Set<string> {
		const names = new Set<string>();
		for (const id of objectIds) {
			const object = this.geometries.find(entry => entry.object.id === id)?.object;
			if (object?.type === 'node' && object.name) {
				names.add(object.name);
			}
		}
		return names;
	}

	/**
	 * A copy of `object` moved by `delta` (picture space), with anchored
	 * points left where they are — what {@link translateObjectPatches} will
	 * actually write.
	 *
	 * `held` says whether anything stayed behind. When nothing did, the caller
	 * keeps the one-attribute SVG translate, which is every move in a diagram
	 * with no pinned wires.
	 */
	private previewObjectMoved(
		object: SceneObject,
		delta: TikzCoordinate,
		staying: (ref: CoordinateRef) => boolean,
	): { object: SceneObject; held: boolean } | null {
		if (object.type === 'locked') {
			return null;
		}
		let held = false;
		// A resolved reference carries its absolute position in x/y, so a
		// token that is not held moves exactly like a numeric one — and a
		// relative token is never patched, because its base moves for it.
		const move = (token: CoordinateToken): CoordinateToken => {
			if (token.ref && staying(token.ref)) {
				held = true;
				return { ...token };
			}
			return token.prefix === ''
				? { ...token, x: token.x + delta.x, y: token.y + delta.y }
				: { ...token };
		};

		if (object.type === 'node') {
			const at = move(object.at);
			return { object: { ...object, at: { ...at, resolved: { x: at.x, y: at.y } } }, held };
		}
		if (object.type !== 'path') {
			return null;
		}
		const elements = object.elements.map(element => {
			if (element.kind === 'coord') {
				return { ...element, coord: move(element.coord) };
			}
			if (element.kind === 'curveTo') {
				return {
					...element,
					c1: move(element.c1),
					c2: element.c2 ? move(element.c2) : element.c2,
				};
			}
			return element;
		});
		// Re-walk the `+`/`++` chain: a held point is the base the rest of the
		// path measures from, so holding one end bends the path rather than
		// sliding it.
		resolveCoordinateChain(elements);
		return { object: { ...object, elements }, held };
	}

	/** A display-space delta in the frame one object's coordinates live in. */
	private objectDelta(object: SceneObject, delta: { dx: number; dy: number }): TikzCoordinate {
		const inverse = invertTransform(this.frameOf(object));
		return inverse
			? applyLinear(inverse, { x: delta.dx, y: delta.dy })
			: { x: delta.dx, y: delta.dy };
	}

	private applyMovePreview(objectIds: string[], delta: { dx: number; dy: number }): void {
		const staying = (() => {
			const moving = this.movingNodeNames(objectIds);
			return (ref: CoordinateRef) => !moving.has(ref.node);
		})();
		const previews = objectIds.map(id => {
			const geometry = this.geometries.find(entry => entry.object.id === id);
			if (!geometry) {
				return null;
			}
			const picture = this.scene.pictures[geometry.object.pictureIndex];
			const moved = this.previewObjectMoved(
				geometry.object, this.objectDelta(geometry.object, delta), staying,
			);
			return moved ? { id, picture, ...moved } : null;
		});

		const dxPt = delta.dx * PT_PER_CM;
		const dyPt = -delta.dy * PT_PER_CM;
		if (!previews.some(preview => preview?.held)) {
			// Nothing is pinned: slide the rendered groups, which costs one
			// attribute per frame instead of a re-render.
			for (const id of objectIds) {
				const group = this.layerObjects.querySelector(`[data-luatikz-object-id="${id}"]`);
				group?.setAttribute('transform', `translate(${dxPt} ${dyPt})`);
				group?.classList.add('is-live');
			}
			this.layerOverlay.setAttribute('transform', `translate(${dxPt} ${dyPt})`);
			return;
		}

		// Something is pinned, so the selection no longer moves as one piece
		// and a translate would show a move that is not what gets written.
		// Draw each object where it is really going.
		const context = this.renderContext();
		this.movePreviewRendered = true;
		const geometries: ObjectGeometry[] = [];
		for (const preview of previews) {
			if (!preview) {
				continue;
			}
			const geometry = resolveObjectGeometry(preview.object, preview.picture);
			geometries.push(geometry);
			const fresh = renderObjectGroup(context, geometry);
			fresh.classList.add('is-live');
			const old = this.layerObjects.querySelector(`[data-luatikz-object-id="${preview.id}"]`);
			if (old) {
				old.replaceWith(fresh);
			} else {
				this.layerObjects.appendChild(fresh);
			}
		}
		this.layerOverlay.removeAttribute('transform');
		renderSelectionOverlay(
			context,
			this.layerOverlay,
			geometries,
			this.tool === 'select' ? geometries.flatMap(geometry => geometry.handles) : [],
			this.rotateHandleInfo(geometries)?.grip ?? null,
		);
	}

	private clearMovePreview(): void {
		for (const group of Array.from(this.layerObjects.children)) {
			group.removeAttribute('transform');
			group.classList.remove('is-live');
		}
		this.layerOverlay.removeAttribute('transform');
		if (this.movePreviewRendered) {
			// Those groups are drawings of a preview object, not of the
			// scene. Only a re-render puts the real ones back — a cancelled
			// move would otherwise leave the preview on screen.
			this.movePreviewRendered = false;
			this.dirtyScene = true;
		}
	}

	/** Live rotation preview: SVG rotate about the pivot (pt space, y down). */
	private applyRotatePreview(
		gesture: Extract<NonNullable<ActiveGesture>, { kind: 'rotate' }>,
	): void {
		const cx = gesture.pivot.x * PT_PER_CM;
		const cy = -gesture.pivot.y * PT_PER_CM;
		const transform = `rotate(${-gesture.angleDeg} ${cx} ${cy})`;
		for (const id of this.selection) {
			const group = this.layerObjects.querySelector(`[data-luatikz-object-id="${id}"]`);
			group?.setAttribute('transform', transform);
			group?.classList.add('is-live');
		}
		this.layerOverlay.setAttribute('transform', transform);
	}

	private applyHandlePreview(gesture: Extract<NonNullable<ActiveGesture>, { kind: 'handle' }>): void {
		const geometry = this.geometries.find(entry => entry.object.id === gesture.objectId);
		if (!geometry || geometry.object.type === 'locked') {
			return;
		}
		const preview = this.previewObjectWithHandle(geometry.object, gesture.handle, gesture.current);
		if (!preview) {
			return;
		}
		const picture = this.scene.pictures[geometry.object.pictureIndex];
		const previewGeometry = resolveObjectGeometry(preview, picture);
		const context = this.renderContext();
		const old = this.layerObjects.querySelector(
			`[data-luatikz-object-id="${gesture.objectId}"]`,
		);
		const fresh = renderObjectGroup(context, previewGeometry);
		fresh.classList.add('is-live');
		if (old) {
			old.replaceWith(fresh);
		} else {
			this.layerObjects.appendChild(fresh);
		}
		renderSelectionOverlay(context, this.layerOverlay, [previewGeometry], previewGeometry.handles);
	}

	/**
	 * The frame an object's own coordinates are written in: the picture's,
	 * composed with any `scope` it sits inside.
	 */
	private frameOf(object: SceneObject): PictureTransform {
		return objectTransform(object, this.scene.pictures[object.pictureIndex]);
	}

	/** Display point → the picture's source coordinates (inverse transform). */
	private toPictureSpace(transform: PictureTransform, point: TikzCoordinate): TikzCoordinate {
		const inverse = invertTransform(transform);
		return inverse ? applyToPoint(inverse, point) : point;
	}

	/** Clone the object with one dragged token updated (display-only). */
	private previewObjectWithHandle(
		object: SceneObject,
		handle: ObjectHandle,
		target: TikzCoordinate,
	): SceneObject | null {
		let source = this.toPictureSpace(this.frameOf(object), target);
		if (object.type === 'path' && object.optionShift) {
			source = { x: source.x - object.optionShift.x, y: source.y - object.optionShift.y };
		}
		if (object.type === 'node') {
			return {
				...object,
				at: { ...object.at, resolved: source },
			};
		}
		if (object.type !== 'path') {
			return null;
		}
		const elements = object.elements.map((element, index) => {
			if (index !== handle.elementIndex) {
				return element;
			}
			if (element.kind === 'coord' && handle.token === 'coord') {
				return { ...element, coord: { ...element.coord, resolved: source } };
			}
			if (element.kind === 'curveTo' && handle.token === 'c1') {
				return { ...element, c1: { ...element.c1, resolved: source } };
			}
			if (element.kind === 'curveTo' && handle.token === 'c2' && element.c2) {
				return { ...element, c2: { ...element.c2, resolved: source } };
			}
			if (element.kind === 'circle' && handle.token === 'radius') {
				const geometry = this.geometries.find(entry => entry.object.id === object.id);
				const center = geometry?.handles
					.filter(h => h.kind === 'vertex' && h.elementIndex < handle.elementIndex)
					.pop();
				if (!center) {
					return element;
				}
				const scaleAvg = uniformScale(this.frameOf(object)) || 1;
				const displayRadius = Math.hypot(target.x - center.posCm.x, target.y - center.posCm.y);
				const cm = Math.max(displayRadius / scaleAvg, 0.02);
				return {
					...element,
					radius: { ...element.radius, cm },
					yRadius: element.yRadius ? { ...element.yRadius, cm } : null,
				};
			}
			return element;
		});
		return { ...object, elements };
	}

	private toolEnd(pointer: PointerLike): void {
		const gesture = this.gesture;
		this.gesture = null;
		const point = this.clientToCm(pointer.clientX, pointer.clientY);

		if (!gesture) {
			this.flushPendingSync();
			return;
		}

		switch (gesture.kind) {
			case 'shape': {
				const current = point
					? this.snapDrawPoint(point, !!pointer.shiftKey || gesture.shift, gesture.start)
					: gesture.current;
				this.commitShape(gesture.tool, gesture.start, current);
				break;
			}
			case 'freehand': {
				this.clearFreehandHold();
				const transform = insertionPicture(this.scene).transform;
				const draft = {
					...gesture.draft,
					points: gesture.draft.points.map(sample => ({
						...sample,
						...this.toPictureSpace(transform, sample),
					})),
				};
				// Built whether or not the stroke snaps: it is either what we
				// commit, or what Escape puts back.
				const statement = generateFreehandStatement(
					draft,
					this.freehandSmoothingPx,
					this.pxToCm(1) / (uniformScale(transform) || 1),
					this.styleDefaults,
				);

				// Recognition used to run from the hold timer alone, so a
				// stroke that was simply drawn and released was never offered
				// a shape — you had to keep the pointer down and hold still
				// for FREEHAND_HOLD_MS to see any of it. Releasing is how a
				// stroke normally ends, so it has to try too.
				const held = gesture.recognized;
				const shape = held
					?? (this.snapFreehandShapes
						? recognizeStroke(gesture.draft.points, this.pxToCm(8))
						: null);
				if (shape) {
					this.commitRecognizedShape(shape, { offerRevert: !held });
					// A held snap was previewed and accepted on release, so it
					// needs no way back. One found on release did not ask, and
					// plain undo would drop the stroke rather than restore it.
					if (!held && statement) {
						const objectId = [...this.selection][0];
						this.pendingFreehandSnap = objectId
							? { objectId, freehandStatement: statement }
							: null;
					}
					break;
				}
				if (statement) {
					this.commitNewStatement(statement);
					this.announce('Freehand stroke added.');
				}
				break;
			}
			case 'move': {
				this.clearMovePreview();
				// A repeated tap on the same spot digs through stacked
				// objects: select the next candidate under the pointer.
				if (!gesture.moved && gesture.wasSelected && gesture.hitId
					&& gesture.candidates.length > 1) {
					const index = gesture.candidates.indexOf(gesture.hitId);
					const next = gesture.candidates[(index + 1) % gesture.candidates.length];
					if (next && next !== gesture.hitId) {
						this.setSelection([next]);
						const position = gesture.candidates.indexOf(next) + 1;
						this.announce(`Selected object ${position} of ${gesture.candidates.length} under the pointer — tap again for the next one.`);
					}
					break;
				}
				if (gesture.moved
					&& (Math.abs(gesture.delta.dx) > 1e-6 || Math.abs(gesture.delta.dy) > 1e-6)) {
					const patches: SourcePatch[] = [];
					for (const id of gesture.objectIds) {
						const geometry = this.geometries.find(entry => entry.object.id === id);
						if (!geometry) {
							continue;
						}
						const delta = this.objectDelta(geometry.object, gesture.delta);
						patches.push(...translateObjectPatches(geometry.object, delta.x, delta.y));
					}
					this.commitPatches(patches);
				}
				break;
			}
			case 'handle':
				this.commitHandleDrag(gesture);
				break;
			case 'rotate': {
				this.clearMovePreview();
				if (Math.abs(gesture.angleDeg) > 0.5) {
					this.rotateSelection(gesture.angleDeg, gesture.pivot);
				}
				break;
			}
			case 'marquee': {
				const minX = Math.min(gesture.start.x, gesture.current.x);
				const maxX = Math.max(gesture.start.x, gesture.current.x);
				const minY = Math.min(gesture.start.y, gesture.current.y);
				const maxY = Math.max(gesture.start.y, gesture.current.y);
				const dragged = maxX - minX > CLICK_DRAG_THRESHOLD_CM
					|| maxY - minY > CLICK_DRAG_THRESHOLD_CM;
				if (dragged) {
					// Box selection: an object joins only when its whole
					// bounds sit inside the box.
					const inside = this.geometries.filter(geometry =>
						geometry.object.type !== 'locked'
						&& geometry.bounds
						&& geometry.bounds.minX >= minX - 1e-6
						&& geometry.bounds.maxX <= maxX + 1e-6
						&& geometry.bounds.minY >= minY - 1e-6
						&& geometry.bounds.maxY <= maxY + 1e-6);
					const next = gesture.additive ? new Set(this.selection) : new Set<string>();
					for (const geometry of inside) {
						next.add(geometry.object.id);
					}
					this.setSelection(next);
				} else if (gesture.tapCandidate) {
					const id = gesture.tapCandidate;
					const target = this.geometries.find(geometry => geometry.object.id === id);
					if (gesture.additive) {
						const next = new Set(this.selection);
						if (next.has(id)) {
							next.delete(id);
						} else {
							next.add(id);
						}
						this.setSelection(next);
					} else {
						this.setSelection([id]);
					}
					if (target && target.object.type === 'locked') {
						this.announce(`${target.object.reason}. You can delete it, or edit it in the Source panel.`);
					}
				} else if (!gesture.additive) {
					this.setSelection([]);
				}
				break;
			}
			case 'pen-click': {
				if (!point) {
					break;
				}
				if (this.tool === 'text' || this.tool === 'math') {
					this.openTextInput(this.snapDrawPoint(point, false), this.tool === 'math');
				} else if (this.tool === 'plot') {
					this.openPlotInput(point);
				} else if (this.tool === 'circuit') {
					this.placeCircuitComponent(this.snapDrawPoint(point, false));
				} else if (this.tool === 'dot') {
					this.placeJunctionDot(this.snapDrawPoint(point, false));
				} else if (this.tool === 'path' || this.tool === 'bezier'
					|| this.tool === 'arc-line' || this.tool === 'arc-arrow') {
					this.clickDraftAddPoint(this.snapDrawPoint(point, !!pointer.shiftKey, this.clickDraft?.points.at(-1)));
				}
				break;
			}
		}
		this.dirtyOverlay = true;
		this.requestRender();
		this.flushPendingSync();
	}

	private toolCancel(): void {
		const gesture = this.gesture;
		this.gesture = null;
		this.clearFreehandHold();
		if (gesture?.kind === 'move' || gesture?.kind === 'rotate') {
			this.clearMovePreview();
		}
		if (gesture?.kind === 'handle') {
			// Restore the untouched object rendering.
			this.dirtyScene = true;
		}
		this.dirtyOverlay = true;
		this.requestRender();
		this.flushPendingSync();
	}

	private commitShape(tool: DragShapeTool, start: AnchoredPoint, end: AnchoredPoint): void {
		const size = Math.hypot(end.x - start.x, end.y - start.y);
		if (size < CLICK_DRAG_THRESHOLD_CM) {
			return;
		}
		// The user draws in display space; the statement is written in the
		// insertion picture's own coordinates so scale/rotate/shift options
		// re-place it exactly where it was drawn.
		const transform = insertionPicture(this.scene).transform;
		const toSource = (point: TikzCoordinate) => this.toPictureSpace(transform, point);
		// Only the two-point wire tools carry anchors through: a rectangle or
		// a star corner that happened to land on a gate is a coincidence, and
		// writing `(Q1.gate)` there would move the whole shape with the
		// transistor.
		const toWireSource = (point: AnchoredPoint) => this.toSourceAnchored(transform, point);
		const lengthScale = uniformScale(transform) || 1;
		const style = this.styleFor('shape');
		// Heads come from the tool, never from the panel's defaults: a
		// sticky `arrows` value is how a resistor ended up with an
		// arrowhead on one of its leads. The tip *shape* still comes from
		// the panel, since that is the only place it is set.
		const wireStyle = (arrows: NonNullable<ObjectStyle['arrows']>): ObjectStyle => ({
			...this.styleFor('stroke'),
			arrows,
			...(this.styleDefaults.arrowTip && arrows
				? { arrowTip: this.styleDefaults.arrowTip }
				: {}),
		});
		let statement: string | null = null;
		switch (tool) {
			case 'line':
				statement = generateLine(toWireSource(start), toWireSource(end), wireStyle(''));
				break;
			case 'arrow':
				statement = generateLine(toWireSource(start), toWireSource(end), wireStyle('->'));
				break;
			case 'double-arrow':
				statement = generateLine(toWireSource(start), toWireSource(end), wireStyle('<->'));
				break;
			case 'rect':
				statement = generateRectangle(toSource(start), toSource(end), style);
				break;
			case 'rounded-rect':
				statement = generateRectangle(toSource(start), toSource(end), { ...style, roundedCorners: true });
				break;
			case 'circle':
				statement = generateCircle(toSource(start), size / lengthScale, style);
				break;
			case 'ellipse': {
				const rx = Math.abs(end.x - start.x) / (colXScale(transform) || 1);
				const ry = Math.abs(end.y - start.y) / (colYScale(transform) || 1);
				if (rx > 1e-3 && ry > 1e-3) {
					statement = generateEllipse(toSource(start), rx, ry, style);
				}
				break;
			}
			case 'arc': {
				const arc = this.arcFromChord(start, end);
				if (arc) {
					const rotation = rotationDeg(transform);
					statement = generateArc(
						toSource(start),
						arc.startAngle - rotation,
						arc.endAngle - rotation,
						arc.radius / lengthScale,
						style,
					);
				}
				break;
			}
			case 'grid-path':
				statement = generateGridPath(toSource(start), toSource(end), Math.max(this.gridStepCm, 0.25), style);
				break;
			case 'axes': {
				// Drag from the origin to the far corner: the axes run that
				// way, each with a short stub behind the origin so the two
				// arrows cross rather than meet in a corner.
				const axes = axesEndpoints(start, end);
				if (axes) {
					const axisStyle = this.styleFor('stroke');
					statement = [
						generateAxis(toWireSource(axes.x.from), toWireSource(axes.x.to),
							'x', axes.x.anchor, axisStyle),
						generateAxis(toWireSource(axes.y.from), toWireSource(axes.y.to),
							'y', axes.y.anchor, axisStyle),
					].join('\n');
				}
				break;
			}
			case 'diamond': {
				const rx = Math.abs(end.x - start.x);
				const ry = Math.abs(end.y - start.y);
				if (rx > 1e-3 && ry > 1e-3) {
					statement = generatePolyline(diamondPoints(start, rx, ry).map(toSource), true, style);
				}
				break;
			}
			case 'triangle':
				statement = generatePolyline(polygonPoints(start, size, 3).map(toSource), true, style);
				break;
			case 'polygon':
				statement = generatePolyline(polygonPoints(start, size, this.polygonSides).map(toSource), true, style);
				break;
			case 'star':
				statement = generatePolyline(starPoints(start, size, 0.5, this.starSpikes).map(toSource), true, style);
				break;
		}
		if (statement) {
			this.commitNewStatement(statement);
		}
	}

	/**
	 * Drop the active circuit component at the clicked (snapped) point — the
	 * same position the hover preview showed. Bipoles get a horizontal
	 * {@link CIRCUIT_SPAN_CM} span centered on the click; endpoints stay
	 * draggable afterwards. Ground hangs its symbol from the point itself.
	 */
	/**
	 * Drop a circuitikz junction dot (`circ`) at the click.
	 *
	 * The same node the Circuit menu's Dot places, and deliberately so: it
	 * has to match the dots in a circuit drawn beside it, down to the radius
	 * circuitikz picks from the current line width.
	 */
	private placeJunctionDot(point: AnchoredPoint): void {
		const transform = insertionPicture(this.scene).transform;
		const name = nextNodeName(this.scene.source, CATEGORY_NODE_PREFIX.terminal);
		this.commitNewStatement(generateCircuitNode(
			this.toSourceAnchored(transform, point),
			'circ',
			this.styleFor('stroke'),
			name,
		));
		this.announce(`Junction dot placed as ${name}.`);
	}

	private placeCircuitComponent(point: TikzCoordinate): void {
		const spec = this.circuitComponent;
		// The drop replaces the preview: only the placed component remains
		// until the pointer moves again.
		this.circuitHover = null;
		const transform = insertionPicture(this.scene).transform;
		const toSource = (p: TikzCoordinate) => this.toPictureSpace(transform, p);
		if (!spec.bipole) {
			// Named on the way in. Wiring to a terminal needs a name to refer
			// to, and allocating it later would mean rewriting the statement
			// the first time a wire wanted it.
			const name = nextNodeName(this.scene.source, CATEGORY_NODE_PREFIX[spec.category]);
			this.commitNewStatement(generateCircuitNode(
				this.toSourceAnchored(transform, point),
				spec.nodeShape ?? 'ground',
				this.styleFor('stroke'),
				name,
			));
			this.announce(`${spec.label} placed as ${name}.`);
			return;
		}
		const half = CIRCUIT_SPAN_CM / 2;
		this.commitNewStatement(generateCircuitComponent(
			toSource({ x: point.x - half, y: point.y }),
			toSource({ x: point.x + half, y: point.y }),
			spec.bipole,
			this.styleFor('stroke'),
		));
		this.announce(`${spec.label} placed — drag its endpoints to reroute.`);
	}

	/* ---------------------------------------------------------------------- */
	/* rotation                                                                */
	/* ---------------------------------------------------------------------- */

	/**
	 * Rotate the selection by `thetaDeg` CCW around `pivot` (display cm) by
	 * rewriting coordinate tokens: each point maps display→rotated→back
	 * through the picture transform, so rotation works inside transformed
	 * pictures too. Arcs rotate via their angle tokens; `rectangle` paths
	 * become explicit closed polylines (an axis-aligned rectangle cannot
	 * represent its own rotation).
	 */
	private rotateSelection(thetaDeg: number, pivot: TikzCoordinate): void {
		const rad = (thetaDeg * Math.PI) / 180;
		const cos = Math.cos(rad);
		const sin = Math.sin(rad);
		const patches: SourcePatch[] = [];
		let skipped = 0;

		for (const geometry of this.selectedGeometries()) {
			const object = geometry.object;
			if (object.type === 'locked') {
				skipped++;
				continue;
			}
			const picture = this.scene.pictures[object.pictureIndex];
			const transform = picture.transform;
			const inverse = invertTransform(transform);
			const mapPoint = (source: TikzCoordinate): TikzCoordinate => {
				const display = applyToPoint(transform, source);
				const rotated = {
					x: pivot.x + (display.x - pivot.x) * cos - (display.y - pivot.y) * sin,
					y: pivot.y + (display.x - pivot.x) * sin + (display.y - pivot.y) * cos,
				};
				return inverse ? applyToPoint(inverse, rotated) : rotated;
			};

			if (object.type === 'node') {
				patches.push(coordinateTokenPatch(object.at, mapPoint(object.at.resolved), { x: 0, y: 0 }));
				continue;
			}
			if (object.elements.some(element => element.kind === 'plot')) {
				// A plot's shape lives in its expression; rotation cannot be
				// expressed by rewriting coordinates.
				skipped++;
				continue;
			}
			if (object.elements.some(element => element.kind === 'rectangleTo' || element.kind === 'gridTo')) {
				const rewritten = this.rotatedRectStatement(object, mapPoint);
				if (rewritten) {
					patches.push({ oldSpan: object.span, replacement: rewritten });
				} else {
					skipped++;
				}
				continue;
			}
			const bases = penPositionsBefore(object);
			object.elements.forEach((element, index) => {
				const base = mapPoint(bases[index] ?? { x: 0, y: 0 });
				if (element.kind === 'coord') {
					patches.push(coordinateTokenPatch(element.coord, mapPoint(element.coord.resolved), base));
				} else if (element.kind === 'curveTo') {
					patches.push(coordinateTokenPatch(element.c1, mapPoint(element.c1.resolved), base));
					if (element.c2) {
						patches.push(coordinateTokenPatch(element.c2, mapPoint(element.c2.resolved), base));
					}
				} else if (element.kind === 'arc') {
					patches.push(numberTokenPatch(element.startAngle, element.startAngle.value + thetaDeg));
					patches.push(numberTokenPatch(element.endAngle, element.endAngle.value + thetaDeg));
				}
			});
		}

		if (patches.length && this.commitPatches(patches)) {
			this.announce(`Rotated by ${Math.round(thetaDeg)}°${skipped ? ` (${skipped} object${skipped === 1 ? '' : 's'} skipped)` : ''}.`);
		} else if (skipped) {
			this.announce('Selection could not be rotated — grids and source-only objects stay as they are.');
		}
	}

	/** `(a) rectangle (b)` rewritten as the rotated closed polyline. */
	private rotatedRectStatement(
		object: ScenePathObject,
		mapPoint: (point: TikzCoordinate) => TikzCoordinate,
	): string | null {
		const elements = object.elements;
		if (elements.length !== 3
			|| elements[0].kind !== 'coord'
			|| elements[1].kind !== 'rectangleTo'
			|| elements[2].kind !== 'coord') {
			return null;
		}
		const a = elements[0].coord.resolved;
		const b = elements[2].coord.resolved;
		const corners = [a, { x: b.x, y: a.y }, b, { x: a.x, y: b.y }]
			.map(mapPoint)
			.map(point => ({
				x: Math.round(point.x * 100) / 100,
				y: Math.round(point.y * 100) / 100,
			}));
		const options = object.options ? `[${object.options}]` : '';
		const command = object.command ?? 'draw';
		return `\\${command}${options} ${corners.map(formatPoint).join(' -- ')} -- cycle;`;
	}

	/* ---------------------------------------------------------------------- */
	/* freehand hold-to-snap                                                   */
	/* ---------------------------------------------------------------------- */

	private armFreehandHold(anchor: TikzCoordinate): void {
		this.freehandHoldAnchor = anchor;
		const win = this.doc.defaultView;
		if (!win) {
			return;
		}
		if (this.freehandHoldTimer !== null) {
			win.clearTimeout(this.freehandHoldTimer);
		}
		this.freehandHoldTimer = win.setTimeout(() => {
			this.freehandHoldTimer = null;
			this.recognizeFreehandNow();
		}, FREEHAND_HOLD_MS);
	}

	private clearFreehandHold(): void {
		if (this.freehandHoldTimer !== null) {
			this.doc.defaultView?.clearTimeout(this.freehandHoldTimer);
			this.freehandHoldTimer = null;
		}
		this.freehandHoldAnchor = null;
	}

	/**
	 * Try to snap the in-flight freehand stroke into a clean shape. Fired by
	 * the hold timer; also callable directly (tests). Returns whether a shape
	 * was recognized.
	 */
	recognizeFreehandNow(): boolean {
		const gesture = this.gesture;
		if (!gesture || gesture.kind !== 'freehand') {
			return false;
		}
		const shape = recognizeStroke(gesture.draft.points, this.pxToCm(8));
		if (!shape) {
			return false;
		}
		gesture.recognized = shape;
		this.announce(`${this.shapeLabel(shape)} detected — release to keep it, move to keep drawing.`);
		this.dirtyOverlay = true;
		this.requestRender();
		return true;
	}

	private recognizedPrimitives(shape: RecognizedShape): ScenePrimitive[] {
		switch (shape.kind) {
			case 'line':
				return [{ kind: 'segment', a: shape.a, b: shape.b }];
			case 'rect':
				return [{ kind: 'rect', a: shape.a, b: shape.b }];
			case 'circle':
				return [{ kind: 'circle', center: shape.center, rx: shape.radius, ry: shape.radius }];
			case 'ellipse':
				return [{ kind: 'circle', center: shape.center, rx: shape.rx, ry: shape.ry }];
			case 'polygon':
				return shape.points.map((point, index) => ({
					kind: 'segment' as const,
					a: point,
					b: shape.points[(index + 1) % shape.points.length],
				}));
		}
	}

	/** "triangle" reads better than "polygon" for the three-corner case. */
	private shapeLabel(shape: RecognizedShape): string {
		return shape.kind === 'polygon' && shape.points.length === 3 ? 'triangle' : shape.kind;
	}

	private commitRecognizedShape(
		shape: RecognizedShape,
		options: { offerRevert?: boolean } = {},
	): void {
		const transform = insertionPicture(this.scene).transform;
		const toSource = (point: TikzCoordinate) => this.toPictureSpace(transform, point);
		const lengthScale = uniformScale(transform) || 1;
		const style = this.styleDefaults;
		let statement: string | null = null;
		switch (shape.kind) {
			case 'line':
				statement = generateLine(toSource(shape.a), toSource(shape.b), { ...style, arrows: style.arrows ?? '' });
				break;
			case 'rect':
				statement = generateRectangle(toSource(shape.a), toSource(shape.b), style);
				break;
			case 'circle':
				statement = generateCircle(toSource(shape.center), shape.radius / lengthScale, style);
				break;
			case 'ellipse':
				statement = generateEllipse(
					toSource(shape.center),
					shape.rx / (colXScale(transform) || 1),
					shape.ry / (colYScale(transform) || 1),
					style,
				);
				break;
			case 'polygon':
				statement = generatePolyline(shape.points.map(toSource), true, style);
				break;
		}
		if (statement) {
			this.commitNewStatement(statement);
			this.announce(options.offerRevert
				? `Snapped to ${this.shapeLabel(shape)} — press Escape to keep the freehand stroke.`
				: `Freehand stroke snapped to ${this.shapeLabel(shape)}.`);
		}
	}

	/**
	 * Put back the stroke a release-snap replaced, in place, as its own edit.
	 * Not an undo: undo would remove the shape and leave nothing, which is the
	 * opposite of what someone pressing Escape here wants.
	 */
	private revertFreehandSnap(): boolean {
		const pending = this.pendingFreehandSnap;
		this.pendingFreehandSnap = null;
		if (!pending) {
			return false;
		}
		const object = this.scene.objects.find(candidate => candidate.id === pending.objectId);
		if (!object) {
			return false;
		}
		if (this.commitPatches([{ oldSpan: object.span, replacement: pending.freehandStatement }])) {
			this.announce('Kept the freehand stroke.');
			return true;
		}
		return false;
	}

	/** Arc through a dragged chord with a fixed 90° counter-clockwise sweep. */
	private arcFromChord(
		a: TikzCoordinate,
		b: TikzCoordinate,
	): { center: TikzCoordinate; radius: number; startAngle: number; endAngle: number } | null {
		const chord = Math.hypot(b.x - a.x, b.y - a.y);
		if (chord < 1e-3) {
			return null;
		}
		const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
		const normal = { x: (a.y - b.y) / chord, y: (b.x - a.x) / chord };
		const half = chord / 2;
		const center = { x: mid.x + normal.x * half, y: mid.y + normal.y * half };
		const radius = chord / Math.SQRT2;
		const startAngle = (Math.atan2(a.y - center.y, a.x - center.x) * 180) / Math.PI;
		return { center, radius, startAngle, endAngle: startAngle + 90 };
	}

	private commitHandleDrag(
		gesture: Extract<NonNullable<ActiveGesture>, { kind: 'handle' }>,
	): void {
		// A tap that never left the handle is not a drag. Committing it
		// anyway rewrote the coordinate in the editor's own format — the
		// same point, spelled differently — which dirtied the fence and
		// spent an undo step on nothing.
		if (!gesture.moved) {
			this.clearMovePreview();
			this.dirtyScene = true;
			this.requestRender();
			return;
		}
		const geometry = this.geometries.find(entry => entry.object.id === gesture.objectId);
		if (!geometry || geometry.object.type === 'locked') {
			return;
		}
		const object = geometry.object;
		let source: AnchoredPoint = this.toPictureSpace(this.frameOf(object), gesture.current);
		if (object.type === 'path' && object.optionShift) {
			// A shifted statement's coordinates are measured from the shift,
			// so a reference would land the endpoint somewhere else entirely.
			source = { x: source.x - object.optionShift.x, y: source.y - object.optionShift.y };
		} else if (
			gesture.current.ref
			// Never anchor a node to itself: `\node (G1) at (G1)` has no
			// position to resolve, and the parser would only lock it.
			&& !(object.type === 'node' && object.name === gesture.current.ref.node)
		) {
			source = { ...source, ref: gesture.current.ref };
		}

		if (object.type === 'node') {
			this.commitPatches([coordinateTokenPatch(object.at, source, { x: 0, y: 0 })]);
			return;
		}
		if (object.type !== 'path') {
			return;
		}
		const element = object.elements[gesture.handle.elementIndex];
		if (!element) {
			this.dirtyScene = true;
			this.requestRender();
			return;
		}
		const bases = penPositionsBefore(object);
		const base = bases[gesture.handle.elementIndex] ?? { x: 0, y: 0 };
		if (element.kind === 'coord' && gesture.handle.token === 'coord') {
			this.commitPatches([coordinateTokenPatch(element.coord, source, base)]);
			return;
		}
		if (element.kind === 'curveTo' && gesture.handle.token === 'c1') {
			this.commitPatches([coordinateTokenPatch(element.c1, source, base)]);
			return;
		}
		if (element.kind === 'curveTo' && gesture.handle.token === 'c2' && element.c2) {
			this.commitPatches([coordinateTokenPatch(element.c2, source, base)]);
			return;
		}
		if (element.kind === 'circle' && gesture.handle.token === 'radius') {
			// Radius handle sits on the rim; new radius = display distance to
			// the center, mapped back through the picture's length scale.
			const centerHandle = geometry.handles
				.filter(handle => handle.kind === 'vertex' && handle.elementIndex < gesture.handle.elementIndex)
				.pop();
			const center = centerHandle?.posCm ?? { x: 0, y: 0 };
			const displayRadius = Math.hypot(gesture.current.x - center.x, gesture.current.y - center.y);
			const radius = displayRadius / (uniformScale(this.frameOf(object)) || 1);
			if (radius > 0.02) {
				this.commitPatches([lengthTokenPatch(element.radius, radius)]);
			}
			return;
		}
		this.dirtyScene = true;
		this.requestRender();
	}

	/* ---------------------------------------------------------------------- */
	/* click-draft (path / bézier)                                             */
	/* ---------------------------------------------------------------------- */

	private clickDraftAddPoint(point: AnchoredPoint): void {
		const tool = this.tool;
		const arcTool = tool === 'arc-line' || tool === 'arc-arrow';
		if (!this.clickDraft) {
			this.clickDraft = {
				tool: arcTool ? tool : tool === 'bezier' ? 'bezier' : 'path',
				points: [point],
				hover: null,
			};
			this.finishButton.classList.remove('luatikz-ve-hidden');
			this.announce(arcTool
				? 'Arc started. Click where it ends, then click a point the curve passes through.'
				: 'Path started. Click to add points; Finish or double-click to commit; near the first point closes it.');
		} else if (arcTool) {
			this.clickDraft.points.push(point);
			if (this.clickDraft.points.length === 2) {
				this.announce('Now click a point the curve should pass through.');
			}
			if (this.clickDraft.points.length >= 3) {
				this.commitClickDraft(false);
				return;
			}
		} else {
			const first = this.clickDraft.points[0];
			if (
				this.clickDraft.points.length >= 3
				&& Math.hypot(point.x - first.x, point.y - first.y) < this.pxToCm(12)
			) {
				this.commitClickDraft(true);
				return;
			}
			this.clickDraft.points.push(point);
		}
		this.dirtyOverlay = true;
		this.requestRender();
	}

	commitClickDraft(closed: boolean): void {
		const draft = this.clickDraft;
		this.clickDraft = null;
		this.finishButton.classList.add('luatikz-ve-hidden');
		if (!draft || draft.points.length < 2) {
			this.dirtyOverlay = true;
			this.requestRender();
			return;
		}
		const transform = insertionPicture(this.scene).transform;
		const toSource = (point: TikzCoordinate) => this.toPictureSpace(transform, point);
		if (draft.tool === 'arc-line' || draft.tool === 'arc-arrow') {
			const [start, end, through] = draft.points;
			const bendDeg = clampBend(through ? bendThroughPoint(start, end, through) : 0);
			const arrows = draft.tool === 'arc-arrow' ? '->' : '';
			this.commitNewStatement(generateBend(
				this.toSourceAnchored(transform, start),
				this.toSourceAnchored(transform, end),
				bendDeg,
				{
					...this.styleFor('stroke'),
					arrows,
					...(this.styleDefaults.arrowTip && arrows
						? { arrowTip: this.styleDefaults.arrowTip }
						: {}),
				},
			));
			// The three clicks place the curve; the popup is for the times
			// you know the number — a 30° elbow to match the one above it.
			// It reads the bend back off the committed statement rather than
			// reusing the computed one, so the field shows what is actually
			// in the source, rounding included.
			const written = this.currentScene.objects
				.find(object => object.id === this.selectionIds[0]);
			if (written) {
				this.openBendInput(
					through ?? end,
					written.type === 'path' ? pathBendDeg(written) : bendDeg,
				);
			}
			this.dirtyOverlay = true;
			this.requestRender();
			return;
		}
		if (draft.tool === 'path') {
			// The path tool is the wire tool, so its vertices keep their
			// anchors. A bezier's on-curve points do not: its control points
			// are numeric, so an anchored end would slide away from its own
			// handles when the component moved.
			this.commitNewStatement(generatePolyline(
				draft.points.map(point => this.toSourceAnchored(transform, point)),
				closed,
				this.styleDefaults,
			));
		} else {
			const segments = catmullRomToBezier(draft.points);
			this.commitNewStatement(generateCurvePath(
				draft.points.map(toSource),
				segments.map(segment => ({ c1: toSource(segment.c1), c2: toSource(segment.c2) })),
				this.styleDefaults,
			));
		}
		this.dirtyOverlay = true;
		this.requestRender();
	}

	private cancelClickDraft(): void {
		this.clickDraft = null;
		this.finishButton.classList.add('luatikz-ve-hidden');
		this.dirtyOverlay = true;
		this.requestRender();
	}

	/* ---------------------------------------------------------------------- */
	/* text input overlay                                                      */
	/* ---------------------------------------------------------------------- */

	private openTextInput(
		at: TikzCoordinate,
		math: boolean,
		existing?: SceneNodeObject,
	): void {
		this.closeTextInput(false);
		const overlay = this.el('div', 'luatikz-ve-text-input', this.canvasWrap);
		const input = this.el('input', 'luatikz-ve-text-input-field', overlay);
		input.type = 'text';
		input.setAttribute('aria-label', math ? 'Math node text' : 'Text node text');
		input.placeholder = math ? 'e.g. \\alpha^2' : 'Node text';
		if (existing) {
			input.value = existing.text.replace(/^\$|\$$/g, '');
		}
		const confirm = this.el('button', 'luatikz-ve-btn luatikz-ve-text-confirm', overlay);
		confirm.type = 'button';
		confirm.textContent = 'OK';
		confirm.setAttribute('aria-label', 'Confirm text');

		const pt = cmToPt(at);
		const rect = this.svg.getBoundingClientRect();
		const wrapRect = this.canvasWrap.getBoundingClientRect();
		const scale = this.pxPerPt();
		const left = rect.left - wrapRect.left + (pt.x - this.viewBox.x) * scale;
		const top = rect.top - wrapRect.top + (pt.y - this.viewBox.y) * scale;
		overlay.style.left = `${Math.max(4, Math.min(left, wrapRect.width - 180))}px`;
		overlay.style.top = `${Math.max(4, Math.min(top, wrapRect.height - 44))}px`;

		const commit = () => {
			const value = input.value.trim();
			this.closeTextInput(false);
			if (!value) {
				return;
			}
			if (existing && existing.textSpan) {
				const isMathBody = math || /^\$.*\$$/.test(existing.text);
				const body = isMathBody ? `$${value}$` : wrapHebrewRuns(value);
				this.commitPatches([{ oldSpan: existing.textSpan, replacement: body }]);
			} else {
				const transform = insertionPicture(this.scene).transform;
				this.commitNewStatement(generateNode(
					this.toPictureSpace(transform, at),
					math ? value : wrapHebrewRuns(value),
					math,
					this.styleDefaults,
				));
			}
		};

		input.addEventListener('keydown', event => {
			if (event.key === 'Enter') {
				event.preventDefault();
				commit();
			} else if (event.key === 'Escape') {
				event.preventDefault();
				this.closeTextInput(false);
			}
			event.stopPropagation();
		}, { signal: this.ac.signal });
		confirm.addEventListener('click', commit, { signal: this.ac.signal });

		this.textInputOverlay = overlay;
		input.focus();
	}

	/**
	 * The arc's bend, as a number, right after it is drawn.
	 *
	 * Three clicks put the curve where it looks right; this is for when it
	 * has to *be* a number — 30° to match the elbow above it, 90° for a
	 * semicircle. It opens pre-filled with what was drawn, so dismissing it
	 * changes nothing, and it edits the arc that is still selected, so it is
	 * the same edit as reshaping one later.
	 */
	private openBendInput(at: TikzCoordinate, bendDeg: number): void {
		this.closeTextInput(false);
		const overlay = this.el('div', 'luatikz-ve-text-input luatikz-ve-bend-input', this.canvasWrap);
		this.el('span', 'luatikz-ve-bend-label', overlay).textContent = 'Arc bend';
		const input = this.el('input', 'luatikz-ve-plot-range', overlay);
		input.type = 'number';
		input.min = String(-BEND_LIMIT_DEG);
		input.max = String(BEND_LIMIT_DEG);
		input.step = '5';
		input.value = String(bendDeg);
		input.title = 'Degrees: positive bends left of the direction of travel, negative right, 0 is straight';
		input.setAttribute('aria-label', 'Arc bend in degrees');
		const confirm = this.el('button', 'luatikz-ve-btn luatikz-ve-text-confirm', overlay);
		confirm.type = 'button';
		confirm.textContent = 'OK';
		confirm.setAttribute('aria-label', 'Apply the bend');

		const pt = cmToPt(at);
		const rect = this.svg.getBoundingClientRect();
		const wrapRect = this.canvasWrap.getBoundingClientRect();
		const scale = this.pxPerPt();
		const left = rect.left - wrapRect.left + (pt.x - this.viewBox.x) * scale;
		const top = rect.top - wrapRect.top + (pt.y - this.viewBox.y) * scale;
		overlay.style.left = `${Math.max(4, Math.min(left, wrapRect.width - 190))}px`;
		overlay.style.top = `${Math.max(4, Math.min(top, wrapRect.height - 44))}px`;

		const commit = () => {
			const value = Number.parseFloat(input.value);
			this.closeTextInput(false);
			if (Number.isFinite(value)) {
				this.applyBend(clampBend(value));
			}
		};
		input.addEventListener('keydown', event => {
			if (event.key === 'Enter') {
				event.preventDefault();
				commit();
			} else if (event.key === 'Escape') {
				event.preventDefault();
				this.closeTextInput(false);
			}
			event.stopPropagation();
		}, { signal: this.ac.signal });
		confirm.addEventListener('click', commit, { signal: this.ac.signal });

		this.textInputOverlay = overlay;
		input.focus();
		input.select();
	}

	private closeTextInput(commit: boolean): void {
		void commit;
		if (this.textInputOverlay) {
			this.textInputOverlay.remove();
			this.textInputOverlay = null;
		}
	}

	/**
	 * Function plotter: f(x) plus a domain — the curve is committed as an
	 * ordinary editable Bézier path, so it drags and restyles like anything
	 * else. Discontinuities split the plot into separate paths.
	 */
	private openPlotInput(at: TikzCoordinate): void {
		this.closeTextInput(false);
		const overlay = this.el('div', 'luatikz-ve-text-input luatikz-ve-plot-input', this.canvasWrap);
		const fnInput = this.el('input', 'luatikz-ve-text-input-field', overlay);
		fnInput.type = 'text';
		fnInput.placeholder = 'f(x) — e.g. sin(x), 0.02cos(200t)';
		fnInput.setAttribute('aria-label', 'Function of one variable');
		const fromInput = this.el('input', 'luatikz-ve-plot-range', overlay);
		fromInput.type = 'number';
		fromInput.value = '-2';
		fromInput.setAttribute('aria-label', 'Domain start');
		const toInput = this.el('input', 'luatikz-ve-plot-range', overlay);
		toInput.type = 'number';
		toInput.value = '2';
		toInput.setAttribute('aria-label', 'Domain end');
		const confirm = this.el('button', 'luatikz-ve-btn luatikz-ve-text-confirm', overlay);
		confirm.type = 'button';
		confirm.textContent = 'Plot';
		confirm.setAttribute('aria-label', 'Insert the plot');

		const rect = this.svg.getBoundingClientRect();
		const wrapRect = this.canvasWrap.getBoundingClientRect();
		const pt = cmToPt(at);
		const scale = this.pxPerPt();
		const left = rect.left - wrapRect.left + (pt.x - this.viewBox.x) * scale;
		const top = rect.top - wrapRect.top + (pt.y - this.viewBox.y) * scale;
		overlay.style.left = `${Math.max(4, Math.min(left, wrapRect.width - 260))}px`;
		overlay.style.top = `${Math.max(4, Math.min(top, wrapRect.height - 44))}px`;

		const commit = () => {
			const fn = compileFunction(fnInput.value);
			if (!fn) {
				this.announce(describeFunctionProblem(fnInput.value)
					?? 'Could not read the function — try e.g. sin(x), x^2 - 1, or exp(-x).');
				return;
			}
			const from = Number.parseFloat(fromInput.value);
			const to = Number.parseFloat(toInput.value);
			if (!Number.isFinite(from) || !Number.isFinite(to) || from === to) {
				this.announce('The range needs two different finite numbers.');
				return;
			}
			// Sampling is only used to find the finite sub-domains (poles,
			// sqrt of negatives); the committed source is a native TikZ plot
			// that the compiler evaluates at full resolution.
			const runs = sampleFunctionRuns(fn, from, to, 48);
			if (!runs.length) {
				this.announce('The function has no finite values in that range.');
				return;
			}
			this.closeTextInput(false);
			const expr = fn.toTikz();
			const styleOptions = buildOptionsPrefix(this.styleDefaults);
			const styleInner = styleOptions ? `${styleOptions.slice(1, -1)}, ` : '';
			const round = (value: number) => Math.round(value * 100) / 100;
			const statements = runs.map(run => {
				const a = round(run[0].x);
				const b = round(run[run.length - 1].x);
				return `\\draw[${styleInner}domain=${a}:${b}, samples=120, smooth] plot (\\x, {${expr}});`;
			});
			this.commitNewStatement(statements.join('\n'));
			this.announce(`Plotted ${fnInput.value.trim()} from ${Math.min(from, to)} to ${Math.max(from, to)}.`);
		};

		const keyHandler = (event: KeyboardEvent) => {
			if (event.key === 'Enter') {
				event.preventDefault();
				commit();
			} else if (event.key === 'Escape') {
				event.preventDefault();
				this.closeTextInput(false);
			}
			event.stopPropagation();
		};
		fnInput.addEventListener('keydown', keyHandler, { signal: this.ac.signal });
		fromInput.addEventListener('keydown', keyHandler, { signal: this.ac.signal });
		toInput.addEventListener('keydown', keyHandler, { signal: this.ac.signal });
		confirm.addEventListener('click', commit, { signal: this.ac.signal });

		this.textInputOverlay = overlay;
		fnInput.focus();
	}

	/* ---------------------------------------------------------------------- */
	/* canvas + keyboard listeners                                             */
	/* ---------------------------------------------------------------------- */

	private attachCanvasListeners(): void {
		const signal = this.ac.signal;
		this.svg.addEventListener('pointerdown', event => {
			if (this.textInputOverlay) {
				this.closeTextInput(false);
			}
			event.preventDefault();
			this.router.handlePointerDown(event);
		}, { signal });
		this.svg.addEventListener('pointermove', event => {
			if (this.clickDraft && this.router.mode === 'idle') {
				const point = this.clientToCm(event.clientX, event.clientY);
				if (point) {
					this.clickDraft.hover = this.snapDrawPoint(point, event.shiftKey, this.clickDraft.points.at(-1));
					this.dirtyOverlay = true;
					this.requestRender();
				}
			}
			// The circuit tool shows a translucent preview of the component
			// under the cursor; a click drops it exactly there.
			if (this.tool === 'circuit' && this.router.mode === 'idle' && !this.gesture) {
				const point = this.clientToCm(event.clientX, event.clientY);
				this.circuitHover = point ? this.snapDrawPoint(point, false) : null;
				this.dirtyOverlay = true;
				this.requestRender();
			}
			if (this.router.mode === 'idle' && !this.gesture && !this.clickDraft) {
				this.updateHoverObject(event.clientX, event.clientY);
			}
			this.router.handlePointerMove(event);
		}, { signal });
		this.svg.addEventListener('pointerleave', () => {
			// Keep the last hover tint in the source panel so the user can
			// carry the pointer over to read the highlighted statement; only
			// the canvas cursor affordance resets.
			this.svg.classList.remove('is-hover-object');
			if (this.circuitHover) {
				this.circuitHover = null;
				this.dirtyOverlay = true;
				this.requestRender();
			}
		}, { signal });
		this.svg.addEventListener('pointerup', event => {
			this.router.handlePointerUp(event);
		}, { signal });
		this.svg.addEventListener('pointercancel', event => {
			this.router.handlePointerCancel(event);
		}, { signal });
		this.svg.addEventListener('lostpointercapture', () => {
			// Safety net: a capture lost outside up/cancel must not leave a
			// half-finished gesture behind.
			if (this.router.mode !== 'idle' && !this.gesture) {
				this.router.cancelActive();
			}
		}, { signal });
		this.svg.addEventListener('wheel', event => {
			event.preventDefault();
			const rect = this.svg.getBoundingClientRect();
			const focus = {
				x: this.viewBox.x + ((event.clientX - rect.left) / Math.max(rect.width, 1)) * this.viewBox.w,
				y: this.viewBox.y + ((event.clientY - rect.top) / Math.max(rect.height, 1)) * this.viewBox.h,
			};
			const intensity = event.ctrlKey ? 0.01 : 0.002;
			const factor = Math.exp(-event.deltaY * intensity);
			this.viewBox = zoomViewBox(this.viewBox, factor, focus);
			this.dirtyView = true;
			this.requestRender();
		}, { signal, passive: false });
		this.svg.addEventListener('dblclick', event => {
			event.preventDefault();
			if (this.clickDraft) {
				this.commitClickDraft(false);
				return;
			}
			const point = this.clientToCm(event.clientX, event.clientY);
			if (!point) {
				return;
			}
			const hit = hitTestScene(this.geometries, point, this.hitToleranceCm('mouse'));
			if (hit && hit.object.type === 'node') {
				const object = hit.object;
				const isMath = /^\s*\$.*\$\s*$/.test(object.text);
				this.setSelection([object.id]);
				this.openTextInput(
					applyToPoint(this.frameOf(object), object.at.resolved),
					isMath,
					object,
				);
			}
		}, { signal });
	}

	private isTextEntryTarget(target: EventTarget | null): boolean {
		if (!target || !(target instanceof this.doc.defaultView!.HTMLElement)) {
			return false;
		}
		const tag = target.tagName;
		return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
	}

	private attachKeyboard(): void {
		this.root.addEventListener('keydown', event => {
			if (this.isTextEntryTarget(event.target)) {
				return;
			}
			const meta = event.metaKey || event.ctrlKey;
			const key = event.key;
			if (key !== 'Escape') {
				// The offer to put the stroke back lasts only until the user
				// does something else; a stale Escape must not rewrite a shape
				// drawn minutes ago.
				this.pendingFreehandSnap = null;
			}

			// Tab walks the objects in source order, so the canvas is usable
			// without a pointer. It falls through at the ends of the list
			// rather than trapping focus on the canvas.
			if (key === 'Tab' && !meta && !event.altKey) {
				if (this.cycleSelection(event.shiftKey ? -1 : 1)) {
					event.preventDefault();
				}
				return;
			}
			if (meta && (key === 'z' || key === 'Z')) {
				event.preventDefault();
				if (event.shiftKey) {
					this.host.redo();
				} else {
					this.host.undo();
				}
				return;
			}
			if (meta && (key === 'd' || key === 'D')) {
				event.preventDefault();
				this.duplicateSelection();
				return;
			}
			if (meta && (key === 'c' || key === 'C')) {
				event.preventDefault();
				this.copySelection();
				return;
			}
			if (meta && (key === 'v' || key === 'V')) {
				event.preventDefault();
				this.pasteClipboard();
				return;
			}
			// Z-order on the usual bracket shortcuts: in TikZ this reorders
			// statements, so it is as undoable as any other edit.
			if (meta && (key === ']' || key === '}')) {
				event.preventDefault();
				this.reorderSelection('front');
				return;
			}
			if (meta && (key === '[' || key === '{')) {
				event.preventDefault();
				this.reorderSelection('back');
				return;
			}
			// Before the meta bail-out: on macOS "delete" is Cmd+Backspace for
			// many users, and plain Backspace/Delete must keep working too.
			if (key === 'Delete' || key === 'Backspace') {
				event.preventDefault();
				this.deleteSelection();
				return;
			}
			if (meta) {
				return;
			}

			if (key === 'Escape') {
				event.preventDefault();
				// Before every other meaning of Escape: this one is only live
				// for the moment right after a snap nobody asked for, and the
				// canvas is idle then anyway.
				if (this.revertFreehandSnap()) {
					return;
				}
				if (this.shapeMenuOpen) {
					this.toggleShapeMenu(false);
				} else if (this.textInputOverlay) {
					this.closeTextInput(false);
				} else if (this.clickDraft) {
					this.cancelClickDraft();
				} else if (this.router.mode !== 'idle') {
					this.router.cancelActive();
					this.toolCancel();
				} else if (this.selection.size) {
					this.setSelection([]);
				}
				return;
			}
			if (key === 'Enter' && this.clickDraft) {
				event.preventDefault();
				this.commitClickDraft(false);
				return;
			}
			if ((key === 'ArrowLeft' || key === 'ArrowRight' || key === 'ArrowUp' || key === 'ArrowDown')
				&& this.selection.size) {
				event.preventDefault();
				const step = event.shiftKey ? 1 : 0.1;
				const dx = key === 'ArrowLeft' ? -step : key === 'ArrowRight' ? step : 0;
				const dy = key === 'ArrowDown' ? -step : key === 'ArrowUp' ? step : 0;
				const patches: SourcePatch[] = [];
				for (const geometry of this.selectedGeometries()) {
					if (geometry.object.type === 'locked') {
						continue;
					}
					const delta = this.objectDelta(geometry.object, { dx, dy });
					patches.push(...translateObjectPatches(geometry.object, delta.x, delta.y));
				}
				this.commitPatches(patches);
				return;
			}
			const tool = KEY_TO_TOOL[key.toLowerCase()];
			if (tool && !event.altKey) {
				event.preventDefault();
				this.setTool(tool);
			}
		}, { signal: this.ac.signal });
	}

	/* ---------------------------------------------------------------------- */
	/* panels                                                                  */
	/* ---------------------------------------------------------------------- */

	togglePanel(panel: 'props' | 'picture' | 'source' | 'objects', force?: boolean): void {
		const target = panel === 'props' ? this.propsPanel
			: panel === 'picture' ? this.picturePanel
				: panel === 'objects' ? this.objectsPanel
					: this.sourcePanel;
		const toggle = this.root.querySelector<HTMLButtonElement>(`.luatikz-ve-${panel}-toggle`);
		const open = force ?? target.classList.contains('luatikz-ve-hidden');
		target.classList.toggle('luatikz-ve-hidden', !open);
		toggle?.setAttribute('aria-pressed', String(open));
		toggle?.classList.toggle('is-active', open);
		if (panel === 'source' && open) {
			this.sourceTextarea.value = this.scene.source;
			this.lastHighlightKey = '';
			this.renderSourceHighlight();
		}
		if (panel === 'objects' && open) {
			this.refreshObjectsPanel();
		}
		if (panel === 'picture' && open) {
			this.refreshPicturePanel();
		}
	}

	get picturePanelOpen(): boolean {
		return !this.picturePanel.classList.contains('luatikz-ve-hidden');
	}

	get sourcePanelOpen(): boolean {
		return !this.sourcePanel.classList.contains('luatikz-ve-hidden');
	}

	get propsPanelOpen(): boolean {
		return !this.propsPanel.classList.contains('luatikz-ve-hidden');
	}

	get objectsPanelOpen(): boolean {
		return !this.objectsPanel.classList.contains('luatikz-ve-hidden');
	}

	/* ---------------------------------------------------------------------- */
	/* objects panel                                                           */
	/* ---------------------------------------------------------------------- */

	private objectLabel(text: string): string {
		const flat = text.replace(/\s+/g, ' ').trim();
		return flat.length > 34 ? `${flat.slice(0, 34)}…` : flat;
	}

	refreshObjectsPanel(): void {
		if (!this.objectsList || !this.objectsPanelOpen) {
			return;
		}
		this.objectsList.textContent = '';
		for (const object of this.scene.objects) {
			this.appendObjectRow(object);
		}
		for (const hidden of scanHiddenObjects(this.scene.source)) {
			this.appendHiddenRow(hidden);
		}
		if (!this.objectsList.childElementCount) {
			this.el('div', 'luatikz-ve-objects-empty', this.objectsList).textContent = 'Nothing drawn yet.';
		}
	}

	private appendObjectRow(object: SceneObject): void {
		const row = this.el('div', 'luatikz-ve-object-row', this.objectsList);
		if (this.selection.has(object.id)) {
			row.classList.add('is-selected');
		}
		const visible = this.el('input', 'luatikz-ve-object-visible', row);
		visible.type = 'checkbox';
		visible.checked = true;
		visible.setAttribute('aria-label', 'Visible — untick to hide');
		visible.addEventListener('change', () => this.hideObject(object), { signal: this.ac.signal });
		const label = this.el('button', 'luatikz-ve-object-label', row);
		label.type = 'button';
		label.textContent = this.objectLabel(
			this.scene.source.slice(object.span.from, object.span.to),
		);
		label.title = 'Select this object';
		label.addEventListener('click', () => this.setSelection([object.id]), { signal: this.ac.signal });
		const remove = this.button(row, 'Delete', 'luatikz-ve-object-delete', () => {
			this.selection.delete(object.id);
			this.commitPatches(deleteObjectPatches(this.scene.source, object));
			this.announce('Deleted 1 object.');
		}, { icon: 'delete', title: 'Delete this object' });
		remove.classList.add('luatikz-ve-btn-icon');
	}

	private appendHiddenRow(hidden: HiddenObjectEntry): void {
		const row = this.el('div', 'luatikz-ve-object-row is-hidden', this.objectsList);
		const visible = this.el('input', 'luatikz-ve-object-visible', row);
		visible.type = 'checkbox';
		visible.checked = false;
		visible.setAttribute('aria-label', 'Hidden — tick to show');
		visible.addEventListener('change', () => {
			this.commitPatches([{ oldSpan: { from: hidden.from, to: hidden.to }, replacement: hidden.text }]);
			this.announce('Object visible again.');
		}, { signal: this.ac.signal });
		const label = this.el('span', 'luatikz-ve-object-label is-muted', row);
		label.textContent = this.objectLabel(hidden.text);
		this.button(row, 'Delete', 'luatikz-ve-object-delete', () => {
			let to = hidden.to;
			if (this.scene.source[to] === '\n') {
				to += 1;
			}
			this.commitPatches([{ oldSpan: { from: hidden.from, to }, replacement: '' }]);
			this.announce('Hidden object deleted.');
		}, { icon: 'delete', title: 'Delete this hidden object' });
	}

	/** Comment the statement out with `%~` markers — hidden but preserved. */
	private hideObject(object: SceneObject): void {
		const text = this.scene.source.slice(object.span.from, object.span.to);
		const replacement = text.split('\n').map(line => `%~${line}`).join('\n');
		this.selection.delete(object.id);
		this.commitPatches([{ oldSpan: { ...object.span }, replacement }]);
		this.announce('Object hidden — tick it in the Objects panel to bring it back.');
	}

	private onSourcePanelInput(): void {
		const win = this.doc.defaultView;
		if (!win) {
			return;
		}
		if (this.sourceEditTimer !== null) {
			win.clearTimeout(this.sourceEditTimer);
		}
		this.sourceEditTimer = win.setTimeout(() => {
			this.sourceEditTimer = null;
			this.commitSourcePanel();
		}, 500);
	}

	/** Write the source panel's content back as one minimal diff patch. */
	private commitSourcePanel(): void {
		const next = this.sourceTextarea.value;
		const previous = this.scene.source;
		if (next === previous) {
			return;
		}
		let prefix = 0;
		const maxPrefix = Math.min(previous.length, next.length);
		while (prefix < maxPrefix && previous[prefix] === next[prefix]) {
			prefix++;
		}
		let suffix = 0;
		while (
			suffix < maxPrefix - prefix
			&& previous[previous.length - 1 - suffix] === next[next.length - 1 - suffix]
		) {
			suffix++;
		}
		const patch: SourcePatch = {
			oldSpan: { from: prefix, to: previous.length - suffix },
			replacement: next.slice(prefix, next.length - suffix),
		};
		this.commitPatches([patch]);
	}

	/**
	 * Repaint the source panel's highlight mirror: syntax colors always, plus
	 * hover/selection tints when the panel text matches the parsed scene
	 * (they are span-based and would land on wrong characters otherwise).
	 */
	private renderSourceHighlight(): void {
		if (!this.sourcePanelOpen) {
			return;
		}
		const value = this.sourceTextarea.value;
		const ranges: HighlightRange[] = [];
		if (value === this.scene.source) {
			for (const id of this.selection) {
				const object = this.scene.objects.find(entry => entry.id === id);
				if (object) {
					ranges.push({ from: object.span.from, to: object.span.to, cls: 'luatikz-tzk-selected' });
				}
			}
			if (this.hoveredObjectId && !this.selection.has(this.hoveredObjectId)) {
				const object = this.scene.objects.find(entry => entry.id === this.hoveredObjectId);
				if (object) {
					ranges.push({ from: object.span.from, to: object.span.to, cls: 'luatikz-tzk-hover' });
				}
			}
		}
		const key = `${value} ${ranges.map(range => `${range.from}:${range.to}:${range.cls}`).join(',')}`;
		if (key === this.lastHighlightKey) {
			return;
		}
		this.lastHighlightKey = key;
		// Rebuild as text nodes and spans — never via markup strings.
		this.sourceHighlightCode.textContent = '';
		for (const segment of buildHighlightSegments(value, ranges)) {
			if (!segment.classes.length) {
				this.sourceHighlightCode.appendChild(this.doc.createTextNode(segment.text));
				continue;
			}
			const span = this.el('span', segment.classes.join(' '), this.sourceHighlightCode);
			span.textContent = segment.text;
		}
		this.sourceHighlightCode.appendChild(this.doc.createTextNode('\n'));
	}

	/** Track the object under an idle pointer and tint its source range. */
	private updateHoverObject(clientX: number, clientY: number): void {
		const point = this.clientToCm(clientX, clientY);
		const hit = point
			? hitTestScene(this.geometries, point, this.hitToleranceCm('mouse'), { includeLocked: true })
				?? containmentHit(this.geometries, point, { includeLocked: true })
			: null;
		const id = hit ? hit.object.id : null;
		if (id === this.hoveredObjectId) {
			return;
		}
		this.hoveredObjectId = id;
		this.svg.classList.toggle('is-hover-object', !!id && this.tool === 'select');
		this.renderSourceHighlight();
		if (id) {
			this.scrollSourceRangeIntoView(id);
		}
	}

	/** Keep the hovered statement visible in the source panel. */
	private scrollSourceRangeIntoView(objectId: string): void {
		if (!this.sourcePanelOpen || this.doc.activeElement === this.sourceTextarea) {
			return;
		}
		const object = this.scene.objects.find(entry => entry.id === objectId);
		if (!object || this.sourceTextarea.value !== this.scene.source) {
			return;
		}
		const area = this.sourceTextarea;
		if (!area.clientHeight) {
			return;
		}
		const line = this.scene.source.slice(0, object.span.from).split('\n').length - 1;
		const win = this.doc.defaultView;
		const lineHeightRaw = win
			? Number.parseFloat(win.getComputedStyle(area).lineHeight)
			: NaN;
		const lineHeight = Number.isFinite(lineHeightRaw) && lineHeightRaw > 0 ? lineHeightRaw : 16;
		const top = line * lineHeight;
		if (top < area.scrollTop || top > area.scrollTop + area.clientHeight - lineHeight * 2) {
			area.scrollTop = Math.max(0, top - area.clientHeight / 2);
			this.sourceHighlightPre.scrollTop = area.scrollTop;
		}
	}

	private renderDiagnostics(compileError?: string, compileLine?: number): void {
		this.sourceDiagnostics.textContent = '';
		for (const diagnostic of this.scene.diagnostics) {
			const row = this.el('div', `luatikz-ve-diagnostic is-${diagnostic.severity}`, this.sourceDiagnostics);
			row.textContent = diagnostic.message;
		}
		if (compileError) {
			const row = this.el('div', 'luatikz-ve-diagnostic is-error', this.sourceDiagnostics);
			row.textContent = compileLine !== undefined
				? `Line ${compileLine}: ${compileError}`
				: compileError;
		}
	}

	announce(message: string): void {
		if (this.statusEl) {
			this.statusEl.textContent = message;
		}
	}

	/* Test hooks ------------------------------------------------------------ */

	get currentScene(): TikzScene {
		return this.scene;
	}

	get currentViewBox(): ViewBox {
		return { ...this.viewBox };
	}

	get gestureRouter(): GestureRouter {
		return this.router;
	}
}
