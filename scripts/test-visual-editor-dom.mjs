/**
 * VisualTikzEditor mounted in jsdom: DOM structure, tools, drawing through
 * the real gesture router, selection/move/delete, snapping, touch pan and
 * pinch, stylus priority, source-panel sync, compile-result handling, and
 * listener cleanup.
 *
 * jsdom has no SVG geometry, so the test installs a real affine CTM on the
 * canvas element derived from its viewBox and a fixed 900x600 rect. That
 * makes `clientPointToTikzCoordinate` — the same conversion the coordinate
 * picker uses — run its production math end to end, which is exactly the
 * "one conversion formula everywhere" property the feature depends on.
 */
import assert from 'node:assert/strict';
import { loadSrcModules, installObsidianDomHelpers, OBSIDIAN_STUB } from './loadSrc.mjs';

let JSDOM;
try {
	({ JSDOM } = await import('jsdom'));
} catch {
	console.log('visual-editor-dom: skipped (jsdom not installed)');
	process.exit(0);
}

const dom = new JSDOM('<!doctype html><body></body>', { pretendToBeVisual: true });
const { window } = dom;
installObsidianDomHelpers(window);

for (const key of [
	'window', 'document', 'HTMLElement', 'Element', 'Node', 'SVGElement',
	'SVGSVGElement', 'KeyboardEvent', 'Event', 'MutationObserver',
	'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame',
]) {
	Object.defineProperty(globalThis, key, { value: window[key], configurable: true, writable: true });
}

const { editor: editorModule, patcher, pick, sceneSvg, colors, geometry } = await loadSrcModules(
	{
		editor: 'src/visual/visualEditor.ts',
		geometry: 'src/visual/sceneGeometry.ts',
		patcher: 'src/visual/sourcePatches.ts',
		pick: 'src/utils/coordinatePick.ts',
		sceneSvg: 'src/visual/sceneSvg.ts',
		colors: 'src/visual/tikzColors.ts',
	},
	{ external: ['@codemirror/commands'], stubs: { obsidian: OBSIDIAN_STUB } },
);
const { VisualTikzEditor } = editorModule;
const { applySourcePatches } = patcher;
const { PT_PER_CM } = pick;
const { underlayCalibrationTransform } = sceneSvg;
const { resolveObjectGeometry } = geometry;

/* --- SVG geometry stub ------------------------------------------------------ */

const RECT = { left: 0, top: 0, width: 900, height: 600, right: 900, bottom: 600, x: 0, y: 0 };

function parseViewBox(svg) {
	const [x, y, w, h] = (svg.getAttribute('viewBox') ?? '0 0 1 1').split(' ').map(Number);
	return { x, y, w, h };
}

function installSvgGeometry(svg) {
	svg.getBoundingClientRect = () => ({ ...RECT });
	svg.createSVGPoint = () => ({
		x: 0,
		y: 0,
		matrixTransform(m) {
			return { x: m.a * this.x + m.c * this.y + m.e, y: m.b * this.x + m.d * this.y + m.f };
		},
	});
	svg.getScreenCTM = () => {
		const vb = parseViewBox(svg);
		const scale = RECT.width / vb.w;
		const matrix = {
			a: scale, b: 0, c: 0, d: scale,
			e: RECT.left - vb.x * scale,
			f: RECT.top - vb.y * scale,
			inverse() {
				return {
					a: 1 / this.a, b: 0, c: 0, d: 1 / this.d,
					e: -this.e / this.a, f: -this.f / this.d,
					inverse: this.inverse,
				};
			},
		};
		return matrix;
	};
}

/** Client pixel position of a TikZ cm coordinate under the stubbed CTM. */
function cmToClient(svg, cm) {
	const vb = parseViewBox(svg);
	const scale = RECT.width / vb.w;
	return {
		x: RECT.left + (cm.x * PT_PER_CM - vb.x) * scale,
		y: RECT.top + (-cm.y * PT_PER_CM - vb.y) * scale,
	};
}

/* --- host ------------------------------------------------------------------- */

function makeEditor(initialBody) {
	const state = { body: initialBody, applyCalls: 0, compiles: 0, exits: 0, undos: 0, redos: 0 };
	const host = {
		getBlock: () => ({
			source: state.body,
			startLine: 0,
			endLine: state.body.split('\n').length + 1,
		}),
		applyPatches: (expected, patches) => {
			if (expected !== state.body) {
				return false;
			}
			const result = applySourcePatches(state.body, patches);
			if (result.kind !== 'success') {
				return false;
			}
			state.body = result.source;
			state.applyCalls += 1;
			return true;
		},
		requestCompile: () => { state.compiles += 1; },
		requestExit: () => { state.exits += 1; },
		undo: () => { state.undos += 1; },
		redo: () => { state.redos += 1; },
	};
	const container = window.document.createElement('div');
	window.document.body.appendChild(container);
	const editor = new VisualTikzEditor(host, container, initialBody);
	const svg = editor.root.querySelector('svg.luatikz-ve-canvas');
	installSvgGeometry(svg);
	return { editor, state, svg, container };
}

const mouse = (id, cm, svg, extra = {}) => ({
	pointerId: id,
	pointerType: 'mouse',
	button: 0,
	clientX: cmToClient(svg, cm).x,
	clientY: cmToClient(svg, cm).y,
	...extra,
});
const touchAt = (id, cm, svg) => ({
	pointerId: id,
	pointerType: 'touch',
	clientX: cmToClient(svg, cm).x,
	clientY: cmToClient(svg, cm).y,
});
const penAt = (id, cm, svg) => ({
	pointerId: id,
	pointerType: 'pen',
	pressure: 0.6,
	clientX: cmToClient(svg, cm).x,
	clientY: cmToClient(svg, cm).y,
});

const EMPTY = '\\begin{tikzpicture}\n\\end{tikzpicture}';

/* --- DOM structure and accessibility ---------------------------------------- */

{
	const { editor } = makeEditor(EMPTY);
	const toolbar = editor.root.querySelector('.luatikz-ve-toolbar');
	assert.ok(toolbar);
	assert.equal(toolbar.getAttribute('role'), 'toolbar');
	const toolButtons = editor.root.querySelectorAll('.luatikz-ve-tool-btn');
	assert.equal(toolButtons.length, 14,
		'primary tools + Style, the Line/Arrow groups and the Shapes, Circuit and Order menus');
	// The painter is gone: a fill is a property of a shape, set in the panel.
	assert.equal(editor.root.querySelector('[data-tool="paint"]'), null, 'no paint tool');
	// Style sits with the drawing tools, between Pan and the Line group.
	const toolOrder = [...editor.root.querySelectorAll('.luatikz-ve-toolgroup > button')]
		.map(button => button.getAttribute('aria-label'));
	assert.deepEqual(toolOrder.slice(0, 5),
		['Select (V)', 'Pan (H)', 'Style panel', 'Line tools', 'Arrow tools'],
		`Style belongs between Pan and Line: ${toolOrder.join(', ')}`);
	for (const btn of toolButtons) {
		assert.ok(btn.getAttribute('aria-label'), 'icon buttons need aria-label');
		// A tool or panel toggle reports pressed; a pure menu button (Order)
		// reports expanded instead, which is what its role calls for.
		assert.ok(btn.hasAttribute('aria-pressed') || btn.hasAttribute('aria-expanded'),
			`tool button without state: ${btn.getAttribute('aria-label')}`);
		assert.ok(btn.querySelector('svg.luatikz-ve-icon'), `tool button without icon: ${btn.getAttribute('aria-label')}`);
	}
	// All shape tools live in the Shapes menu, triangle included. The Line and
	// Arrow tool groups reuse the menu markup, so they are excluded here.
	const shapeItems = editor.root.querySelectorAll(
		'.luatikz-ve-shape-menu:not(.luatikz-ve-circuit-menu):not(.luatikz-ve-group-menu):not(.luatikz-ve-order-menu) .luatikz-ve-shape-item',
	);
	assert.equal(shapeItems.length, 10, 'all shape tools in the menu');
	const shapeTools = [...shapeItems].map(item => item.dataset.tool);
	assert.ok(shapeTools.includes('triangle'), 'triangle tool present');
	// The menu opens from its button, picking an item activates the tool.
	const shapesBtn = editor.root.querySelector('.luatikz-ve-shapes-btn');
	assert.ok(shapesBtn, 'Shapes menu button present');
	assert.ok(editor.root.querySelector('.luatikz-ve-shape-menu:not(.luatikz-ve-group-menu):not(.luatikz-ve-order-menu)').classList.contains('luatikz-ve-hidden'));
	shapesBtn.dispatchEvent(new window.Event('click', { bubbles: true }));
	assert.equal(editor.shapeMenuOpen, true, 'menu opens');
	editor.root.querySelector('[data-tool="triangle"]').dispatchEvent(new window.Event('click', { bubbles: true }));
	assert.equal(editor.tool, 'triangle', 'menu item activates the tool');
	assert.equal(editor.shapeMenuOpen, false, 'menu closes after picking');
	assert.equal(shapesBtn.getAttribute('aria-pressed'), 'true', 'Shapes button reflects the active shape');
	// Done keeps a readable text label; the icon-only buttons carry tooltips.
	assert.equal(editor.root.querySelector('.luatikz-ve-done').textContent, 'Done');
	assert.ok(editor.root.querySelector('.luatikz-ve-undo svg'), 'action buttons use icons');
	assert.ok(editor.root.querySelector('.luatikz-ve-done'), 'Done stays visible');
	assert.equal(editor.root.getAttribute('dir'), 'ltr', 'editor UI must not inherit RTL');
	assert.ok(editor.root.querySelector('[role="status"]'), 'aria-live status area');
	// The canvas is an interactive inline SVG — also the mobile surface.
	assert.equal(editor.root.querySelector('.luatikz-ve-canvas').tagName.toLowerCase(), 'svg');
	// Empty picture still gets the stable default workspace (12x8 cm, aspect-fit).
	const vb = editor.currentViewBox;
	assert.ok(vb.w >= 12 * PT_PER_CM - 1e-6, `unusably small canvas: ${vb.w}`);
	editor.destroy();
}

/* --- keyboard tool selection -------------------------------------------------- */

{
	const { editor } = makeEditor(EMPTY);
	editor.root.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'l', bubbles: true }));
	assert.equal(editor.tool, 'line');
	// Line lives in a tool group now: the group button reflects the armed
	// member, the menu item is the radio.
	const lineGroupBtn = editor.root.querySelector('[data-tool-group="line"]');
	assert.equal(lineGroupBtn.getAttribute('aria-pressed'), 'true');
	const lineItem = editor.root.querySelector('.luatikz-ve-group-menu [data-tool="line"]');
	assert.equal(lineItem.getAttribute('aria-checked'), 'true');
	editor.root.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'f', bubbles: true }));
	assert.equal(editor.tool, 'freehand');
	editor.destroy();
}

/* --- drawing: line with grid snapping, one undo step -------------------------- */

{
	const { editor, state, svg } = makeEditor(EMPTY);
	editor.setTool('line');
	const router = editor.gestureRouter;
	router.handlePointerDown(mouse(1, { x: 1.02, y: 0.97 }, svg));
	// Pointer movement must not write anything.
	router.handlePointerMove(mouse(1, { x: 2, y: 1.5 }, svg));
	router.handlePointerMove(mouse(1, { x: 2.5, y: 1.8 }, svg));
	assert.equal(state.applyCalls, 0, 'moves must not touch the document');
	assert.equal(state.compiles, 0, 'moves must not compile');
	router.handlePointerUp(mouse(1, { x: 2.98, y: 2.04 }, svg));

	assert.equal(state.applyCalls, 1, 'one gesture = one transaction');
	assert.equal(state.compiles, 1, 'compile scheduled after the commit');
	// Grid snapping (0.5 cm default) makes the endpoints exact.
	assert.ok(state.body.includes('\\draw (1.00, 1.00) -- (3.00, 2.00);'), state.body);
	// The new object is selected.
	assert.equal(editor.selectionIds.length, 1);
	editor.destroy();
}

/* --- arrow, rectangle, circle ------------------------------------------------- */

{
	const { editor, state, svg } = makeEditor(EMPTY);
	const router = editor.gestureRouter;
	editor.setTool('arrow');
	router.handlePointerDown(mouse(1, { x: 0, y: 0 }, svg));
	router.handlePointerUp(mouse(1, { x: 2, y: 0 }, svg));
	assert.ok(state.body.includes('\\draw[->] (0.00, 0.00) -- (2.00, 0.00);'), state.body);

	editor.setTool('rect');
	router.handlePointerDown(mouse(2, { x: 0, y: 1 }, svg));
	router.handlePointerUp(mouse(2, { x: 2, y: 3 }, svg));
	assert.ok(state.body.includes('rectangle (2.00, 3.00);'), state.body);

	editor.setTool('circle');
	router.handlePointerDown(mouse(3, { x: -2, y: -2 }, svg));
	router.handlePointerUp(mouse(3, { x: -1, y: -2 }, svg));
	assert.ok(state.body.includes('circle[radius=1cm];'), state.body);
	editor.destroy();
}

/* --- freehand ------------------------------------------------------------------ */

{
	const { editor, state, svg } = makeEditor(EMPTY);
	editor.setTool('freehand');
	const router = editor.gestureRouter;
	router.handlePointerDown(mouse(1, { x: 0, y: 0 }, svg));
	for (let i = 1; i <= 30; i++) {
		router.handlePointerMove(mouse(1, { x: i / 6, y: Math.sin(i / 6) }, svg));
	}
	assert.equal(state.applyCalls, 0);
	router.handlePointerUp(mouse(1, { x: 5, y: Math.sin(5) }, svg));
	assert.equal(state.applyCalls, 1);
	assert.match(state.body, /\.\. controls /, 'freehand must fit Béziers');
	editor.destroy();
}

/* --- select, move, delete, duplicate ------------------------------------------- */

{
	const body = '\\begin{tikzpicture}\n\\draw (1,1) -- (3,2);\n\\end{tikzpicture}';
	const { editor, state, svg } = makeEditor(body);
	const router = editor.gestureRouter;
	editor.setTool('select');

	// Click the segment midpoint to select.
	router.handlePointerDown(mouse(1, { x: 2, y: 1.5 }, svg));
	router.handlePointerUp(mouse(1, { x: 2, y: 1.5 }, svg));
	assert.deepEqual(editor.selectionIds, ['p0:s0']);

	// Drag to move by (+0.5, 0): snapped translation, one transaction.
	router.handlePointerDown(mouse(2, { x: 2, y: 1.5 }, svg));
	router.handlePointerMove(mouse(2, { x: 2.52, y: 1.51 }, svg));
	router.handlePointerUp(mouse(2, { x: 2.52, y: 1.51 }, svg));
	assert.ok(state.body.includes('(1.50, 1.00) -- (3.50, 2.00)'), state.body);
	assert.equal(state.applyCalls, 1);

	// Selection survives the resync.
	assert.deepEqual(editor.selectionIds, ['p0:s0']);

	// Duplicate, then delete both.
	editor.duplicateSelection();
	assert.equal((state.body.match(/\\draw/g) ?? []).length, 2);

	editor.root.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Delete', bubbles: true }));
	assert.equal((state.body.match(/\\draw/g) ?? []).length, 1, 'delete removes the selection');

	// Cmd+Backspace (macOS delete) must also delete the selection.
	router.handlePointerDown(mouse(3, { x: 3, y: 1 }, svg));
	router.handlePointerUp(mouse(3, { x: 3, y: 1 }, svg));
	assert.equal(editor.selectionIds.length, 1, 'remaining duplicate is selectable');
	editor.root.dispatchEvent(new window.KeyboardEvent('keydown', {
		key: 'Backspace', metaKey: true, bubbles: true,
	}));
	assert.equal((state.body.match(/\\draw/g) ?? []).length, 0, 'Cmd+Backspace deletes the selection');
	editor.destroy();
}

/* --- marquee (box) selection ----------------------------------------------------- */

{
	const body = [
		'\\begin{tikzpicture}',
		'\\draw (1,1) -- (2,2);',
		'\\draw (4,-1) circle[radius=0.5cm];',
		'\\end{tikzpicture}',
	].join('\n');
	const { editor, state, svg } = makeEditor(body);
	editor.setTool('select');
	const router = editor.gestureRouter;

	// A box fully containing the line (but not the circle) selects only it.
	router.handlePointerDown(mouse(1, { x: 0.5, y: 0.5 }, svg));
	router.handlePointerMove(mouse(1, { x: 2.5, y: 2.5 }, svg));
	router.handlePointerUp(mouse(1, { x: 2.5, y: 2.5 }, svg));
	assert.deepEqual(editor.selectionIds, ['p0:s0'], 'fully contained object must be selected');

	// A box fully containing both selects both.
	router.handlePointerDown(mouse(2, { x: 0, y: -2.5 }, svg));
	router.handlePointerMove(mouse(2, { x: 5.5, y: 3 }, svg));
	router.handlePointerUp(mouse(2, { x: 5.5, y: 3 }, svg));
	assert.equal(editor.selectionIds.length, 2);

	// A box only partially covering the circle must not select it. (Starts
	// outside every shape: starting inside a selected shape would move it.)
	editor.root.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
	router.handlePointerDown(mouse(3, { x: 3.3, y: -1.9 }, svg));
	router.handlePointerMove(mouse(3, { x: 4.2, y: -0.2 }, svg));
	router.handlePointerUp(mouse(3, { x: 4.2, y: -0.2 }, svg));
	assert.deepEqual(editor.selectionIds, [], 'partially covered objects stay unselected');

	// A plain tap inside the circle's hollow interior selects it.
	router.handlePointerDown(mouse(4, { x: 4, y: -1 }, svg));
	router.handlePointerUp(mouse(4, { x: 4, y: -1 }, svg));
	assert.deepEqual(editor.selectionIds, ['p0:s1'], 'tap inside a shape must select it');

	// Dragging from inside the selected circle moves it (snapped by 0.5).
	router.handlePointerDown(mouse(5, { x: 4, y: -1 }, svg));
	router.handlePointerMove(mouse(5, { x: 4.52, y: -0.48 }, svg));
	router.handlePointerUp(mouse(5, { x: 4.52, y: -0.48 }, svg));
	assert.ok(
		state.body.includes('(4.50, -0.50) circle'),
		`interior drag must move the selected shape: ${state.body}`,
	);
	editor.destroy();
}

/* --- locked ghosts must not block box selection ----------------------------------- */

{
	// A scope whose option the editor cannot mirror keeps its statements
	// source-only, with a ghost. (A plain or style-only scope is editable
	// since Phase 5, so it no longer provides one.)
	const body = [
		'\\begin{tikzpicture}',
		'\\begin{scope}[cm={1,0,0,1,(0,0)}]',
		'\\draw (0,0) -- (6,0);',
		'\\end{scope}',
		'\\draw (1,1) -- (2,2);',
		'\\end{tikzpicture}',
	].join('\n');
	const { editor, state, svg } = makeEditor(body);
	editor.setTool('select');
	const router = editor.gestureRouter;

	// Start the box right on the locked ghost's geometry: the drag must still
	// become a box selection and pick up the editable line inside it.
	router.handlePointerDown(mouse(1, { x: 3, y: 0.02 }, svg));
	router.handlePointerMove(mouse(1, { x: 0.5, y: 2.5 }, svg));
	router.handlePointerUp(mouse(1, { x: 0.5, y: 2.5 }, svg));
	assert.deepEqual(editor.selectionIds, ['p0:s1'], 'marquee must work from a locked ghost');

	// A plain tap on the ghost selects it and explains its limits…
	router.handlePointerDown(mouse(2, { x: 3, y: 0.02 }, svg));
	router.handlePointerUp(mouse(2, { x: 3, y: 0.02 }, svg));
	assert.deepEqual(editor.selectionIds, ['p0:s0']);
	assert.match(
		editor.root.querySelector('[role="status"]').textContent,
		/Source panel/,
	);

	// …and Delete removes it like any other selected object.
	editor.root.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Delete', bubbles: true }));
	assert.ok(!state.body.includes('(0,0) -- (6,0)'), 'delete must remove source-only statements too');
	assert.ok(state.body.includes('(1,1) -- (2,2)'), 'other statements stay untouched');
	editor.destroy();
}

/* --- endpoint (handle) editing -------------------------------------------------- */

{
	const body = '\\begin{tikzpicture}\n\\draw (1,1) -- (3,2);\n\\end{tikzpicture}';
	const { editor, state, svg } = makeEditor(body);
	const router = editor.gestureRouter;
	editor.setTool('select');
	router.handlePointerDown(mouse(1, { x: 2, y: 1.5 }, svg));
	router.handlePointerUp(mouse(1, { x: 2, y: 1.5 }, svg));

	// Grab the (3,2) endpoint handle and drag it to (4,3).
	router.handlePointerDown(mouse(2, { x: 3, y: 2 }, svg));
	router.handlePointerMove(mouse(2, { x: 3.98, y: 3.02 }, svg));
	router.handlePointerUp(mouse(2, { x: 3.98, y: 3.02 }, svg));
	assert.ok(state.body.includes('(1,1) -- (4.00, 3.00)'), state.body);
	editor.destroy();
}

/* --- transformed pictures: drag maps back through the inverse -------------------- */

{
	// rotate=90 displays (1,0)--(2,0) vertically at x=0; dragging the line
	// 0.5 to the right on screen must translate the SOURCE by (0, -0.5).
	const body = '\\begin{tikzpicture}[rotate=90]\n\\draw (1,0) -- (2,0);\n\\end{tikzpicture}';
	const { editor, state, svg } = makeEditor(body);
	const router = editor.gestureRouter;
	editor.setTool('select');

	router.handlePointerDown(mouse(1, { x: 0, y: 1.5 }, svg));
	router.handlePointerUp(mouse(1, { x: 0, y: 1.5 }, svg));
	assert.equal(editor.selectionIds.length, 1, 'rotated-picture object must be selectable');

	router.handlePointerDown(mouse(2, { x: 0, y: 1.5 }, svg));
	router.handlePointerMove(mouse(2, { x: 0.52, y: 1.51 }, svg));
	router.handlePointerUp(mouse(2, { x: 0.52, y: 1.51 }, svg));
	assert.ok(
		state.body.includes('(1.00, -0.50) -- (2.00, -0.50)'),
		`rotated drag must inverse-map the delta: ${state.body}`,
	);
	editor.destroy();
}

{
	// scale=2 displays (1,1)--(2,1) at (2,2)--(4,2); a 0.5 display drag is a
	// 0.25 source translation.
	const body = '\\begin{tikzpicture}[scale=2]\n\\draw (1,1) -- (2,1);\n\\end{tikzpicture}';
	const { editor, state, svg } = makeEditor(body);
	const router = editor.gestureRouter;
	editor.setTool('select');

	router.handlePointerDown(mouse(1, { x: 3, y: 2 }, svg));
	router.handlePointerUp(mouse(1, { x: 3, y: 2 }, svg));
	router.handlePointerDown(mouse(2, { x: 3, y: 2 }, svg));
	router.handlePointerMove(mouse(2, { x: 3.52, y: 2.01 }, svg));
	router.handlePointerUp(mouse(2, { x: 3.52, y: 2.01 }, svg));
	assert.ok(
		state.body.includes('(1.25, 1.00) -- (2.25, 1.00)'),
		`scaled drag must divide the delta by the scale: ${state.body}`,
	);
	editor.destroy();
}

/* --- triangle tool ---------------------------------------------------------------- */

{
	const { editor, state, svg } = makeEditor(EMPTY);
	const router = editor.gestureRouter;
	editor.setTool('triangle');
	router.handlePointerDown(mouse(1, { x: 2, y: 2 }, svg));
	router.handlePointerMove(mouse(1, { x: 2, y: 3 }, svg));
	router.handlePointerUp(mouse(1, { x: 2, y: 3 }, svg));
	assert.ok(state.body.includes('-- cycle'), `triangle closes: ${state.body}`);
	const pairs = state.body.match(/\(-?\d+\.\d+, -?\d+\.\d+\)/g) ?? [];
	assert.equal(pairs.length, 3, `triangle has three vertices: ${state.body}`);
	assert.ok(state.body.includes('(2.00, 3.00)'), 'apex at the drag end');
	editor.destroy();
}

/* --- Hebrew auto-wrap in text nodes ---------------------------------------------- */

{
	const { editor, state, svg } = makeEditor(EMPTY);
	const router = editor.gestureRouter;
	const typeNode = (text, at) => {
		editor.setTool('text');
		router.handlePointerDown(mouse(9, at, svg));
		router.handlePointerUp(mouse(9, at, svg));
		const input = editor.root.querySelector('.luatikz-ve-text-input-field');
		input.value = text;
		input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
	};

	typeNode('שלום עולם', { x: 1, y: 1 });
	assert.ok(state.body.includes('{\\he{שלום עולם}}'), `hebrew wrapped: ${state.body}`);

	typeNode('abc שלום def', { x: 2, y: 2 });
	assert.ok(state.body.includes('{abc \\he{שלום} def}'), `mixed runs wrapped individually: ${state.body}`);

	typeNode('\\he{שלום} כבר עטוף', { x: 3, y: 3 });
	assert.ok(
		state.body.includes('{\\he{שלום} כבר עטוף}'),
		`manually wrapped text is left alone: ${state.body}`,
	);

	typeNode('plain latin', { x: 0.5, y: 0.5 });
	assert.ok(state.body.includes('{plain latin}'), 'latin text untouched');
	editor.destroy();
}

/* --- freehand hold-to-snap -------------------------------------------------------- */

{
	const { editor, state, svg } = makeEditor(EMPTY);
	const router = editor.gestureRouter;
	editor.setTool('freehand');
	router.handlePointerDown(penAt(1, { x: 0, y: 0 }, svg));
	for (let index = 1; index <= 20; index++) {
		router.handlePointerMove(penAt(1, {
			x: (3 * index) / 20,
			y: index % 2 ? 0.02 : -0.02,
		}, svg));
	}
	// The hold timer would fire this after FREEHAND_HOLD_MS of stillness.
	assert.equal(editor.recognizeFreehandNow(), true, 'wobbly straight stroke recognized');
	router.handlePointerUp(penAt(1, { x: 3, y: 0 }, svg));
	assert.match(
		state.body,
		/\\draw \(0\.00, 0\.00\) -- \(3\.00, -?0\.02\);/,
		`stroke snapped to a clean line: ${state.body}`,
	);
	assert.ok(!state.body.includes('controls'), 'no freehand bezier once snapped');
	editor.destroy();
}

/* --- freehand snaps on release, not only on hold ---------------------------------- */

// The recognizer scores well on its own (see test-shape-recognition.mjs) but
// used to be reachable only by holding the pointer still mid-stroke for
// FREEHAND_HOLD_MS. Drawing a shape and lifting — how a stroke normally ends —
// committed the raw wobble and never called it.
//
// These use a circle, not a straight stroke: generateFreehandStatement already
// collapses a near-straight wobble to a plain `--`, so a line cannot tell a
// snap apart from the raw stroke. A circle can — `circle[radius=…]` against a
// chain of Béziers.

/** Draw a wobbly circle and lift, without ever holding still. */
const drawCircleStroke = (editor, svg, id = 1) => {
	const router = editor.gestureRouter;
	editor.setTool('freehand');
	const at = index => {
		const t = (index / 24) * Math.PI * 2;
		const wobble = index % 2 ? 0.02 : -0.02;
		return { x: 1.5 + (1 + wobble) * Math.cos(t), y: 1.5 + (1 + wobble) * Math.sin(t) };
	};
	router.handlePointerDown(penAt(id, at(0), svg));
	for (let index = 1; index <= 24; index++) {
		router.handlePointerMove(penAt(id, at(index), svg));
	}
	router.handlePointerUp(penAt(id, at(24), svg));
};

{
	const { editor, state, svg } = makeEditor(EMPTY);
	drawCircleStroke(editor, svg);
	assert.match(state.body, /circle\[radius=/,
		`a released stroke must be offered a shape, not committed as ink: ${state.body}`);
	assert.ok(!state.body.includes('controls'), 'no Béziers once snapped');
	editor.destroy();
}

{
	// Escape puts the stroke back in place. It must not merely undo, which
	// would delete the shape and leave nothing behind.
	const { editor, state, svg } = makeEditor(EMPTY);
	drawCircleStroke(editor, svg);
	assert.match(state.body, /circle\[radius=/, 'precondition: the stroke snapped');
	editor.root.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
	assert.match(state.body, /\.\. controls /,
		`Escape restores the freehand stroke: ${state.body}`);
	assert.ok(!/circle\[radius=/.test(state.body), 'the snapped circle is gone');
	editor.destroy();
}

{
	// The offer expires: Escape long after must not rewrite a finished shape.
	const { editor, state, svg } = makeEditor(EMPTY);
	drawCircleStroke(editor, svg);
	const snapped = state.body;
	editor.root.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'v', bubbles: true }));
	editor.root.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
	assert.equal(state.body, snapped, 'a stale Escape must not touch the shape');
	editor.destroy();
}

{
	// Starting another gesture also ends the offer.
	const { editor, state, svg } = makeEditor(EMPTY);
	drawCircleStroke(editor, svg);
	const snapped = state.body;
	editor.setTool('select');
	editor.gestureRouter.handlePointerDown(mouse(9, { x: -3, y: -3 }, svg));
	editor.gestureRouter.handlePointerUp(mouse(9, { x: -3, y: -3 }, svg));
	editor.root.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
	assert.equal(state.body, snapped, 'drawing elsewhere ends the offer');
	editor.destroy();
}

{
	// Turning the preference off restores the old behaviour exactly.
	const { editor, state, svg } = makeEditor(EMPTY);
	// Through the real checkbox, so this covers the control's wiring too.
	const toggle = editor.propsControls.snapShapes;
	assert.ok(toggle, 'the Snap to shapes control must exist in the Style panel');
	assert.equal(toggle.checked, true, 'snapping is on by default');
	toggle.checked = false;
	toggle.dispatchEvent(new window.Event('change'));
	drawCircleStroke(editor, svg);
	assert.match(state.body, /\.\. controls /,
		`with snapping off the stroke stays freehand: ${state.body}`);
	assert.ok(!/circle\[radius=/.test(state.body), 'nothing snapped');
	editor.destroy();
}

{
	// A stroke that is not a shape is left alone. Snapping anything that
	// vaguely resembles a shape would make the pen tool useless for ink.
	const { editor, state, svg } = makeEditor(EMPTY);
	const router = editor.gestureRouter;
	editor.setTool('freehand');
	router.handlePointerDown(penAt(1, { x: 0, y: 0 }, svg));
	for (let index = 1; index <= 30; index++) {
		router.handlePointerMove(penAt(1, { x: index / 6, y: Math.sin(index) * 1.2 }, svg));
	}
	router.handlePointerUp(penAt(1, { x: 5, y: Math.sin(30) * 1.2 }, svg));
	assert.match(state.body, /\.\. controls /,
		`a scribble must stay freehand: ${state.body}`);
	editor.destroy();
}

{
	// A held snap was previewed and accepted on release, so it offers no
	// revert — Escape there means "clear selection", as it always did.
	const { editor, state, svg } = makeEditor(EMPTY);
	const router = editor.gestureRouter;
	editor.setTool('freehand');
	const at = index => {
		const t = (index / 24) * Math.PI * 2;
		return { x: 1.5 + Math.cos(t), y: 1.5 + Math.sin(t) };
	};
	router.handlePointerDown(penAt(1, at(0), svg));
	for (let index = 1; index <= 24; index++) {
		router.handlePointerMove(penAt(1, at(index), svg));
	}
	assert.equal(editor.recognizeFreehandNow(), true, 'the hold recognizes it');
	router.handlePointerUp(penAt(1, at(24), svg));
	const snapped = state.body;
	assert.match(snapped, /circle\[radius=/, 'precondition: the held stroke snapped');
	editor.root.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
	assert.equal(state.body, snapped, 'a held snap is already a choice; Escape must not undo it');
	editor.destroy();
}

/* --- function plotter ------------------------------------------------------------- */

{
	const { editor, state, svg } = makeEditor(EMPTY);
	const router = editor.gestureRouter;
	editor.setTool('plot');
	router.handlePointerDown(mouse(1, { x: 1, y: 1 }, svg));
	router.handlePointerUp(mouse(1, { x: 1, y: 1 }, svg));
	const overlay = editor.root.querySelector('.luatikz-ve-plot-input');
	assert.ok(overlay, 'plot dialog opens');
	const inputs = overlay.querySelectorAll('input');
	inputs[0].value = 'x^2';
	inputs[1].value = '-1';
	inputs[2].value = '1';
	overlay.querySelector('.luatikz-ve-text-confirm').dispatchEvent(new window.Event('click', { bubbles: true }));
	assert.ok(
		state.body.includes('\\draw[domain=-1:1, samples=120, smooth] plot (\\x, {\\x^2});'),
		`plot committed as native TikZ plot: ${state.body}`,
	);
	const plotObject = editor.currentScene.objects.find(object => object.type === 'path');
	assert.ok(plotObject, 'plot parses back as an editable path object');
	assert.equal(plotObject.elements[0].kind, 'plot');
	assert.deepEqual(plotObject.plotDomain, { from: -1, to: 1 });

	// Dragging the curve writes a shift option — expression and domain stay
	// exactly as written.
	editor.setTool('select');
	router.handlePointerDown(mouse(2, { x: 0, y: 0 }, svg));
	router.handlePointerMove(mouse(2, { x: 0.52, y: 0.01 }, svg));
	router.handlePointerUp(mouse(2, { x: 0.52, y: 0.01 }, svg));
	assert.ok(
		state.body.includes('shift={(0.50, 0.00)}'),
		`plot drag adds a shift option: ${state.body}`,
	);
	assert.ok(state.body.includes('plot (\\x, {\\x^2})'), 'expression untouched by the drag');
	editor.destroy();
}

/* --- rotation --------------------------------------------------------------------- */

{
	const body = '\\begin{tikzpicture}\n\\draw (1,0) -- (3,0);\n\\end{tikzpicture}';
	const { editor, state, svg } = makeEditor(body);
	const router = editor.gestureRouter;
	editor.setTool('select');
	router.handlePointerDown(mouse(1, { x: 2, y: 0 }, svg));
	router.handlePointerUp(mouse(1, { x: 2, y: 0 }, svg));
	assert.equal(editor.selectionIds.length, 1);

	// The rotate grip sits 26 px above the selection's top edge. The editor
	// derives px→cm from its internal viewBox (the svg attribute lags in
	// jsdom because rAF never flushes), so compute the offset from that.
	const gripOffsetCm = 26 / ((RECT.width / editor.currentViewBox.w) * PT_PER_CM);
	const grip = { x: 2, y: gripOffsetCm };
	// Dragging the grip a quarter turn (shift snaps to 15° steps).
	router.handlePointerDown(mouse(2, grip, svg));
	router.handlePointerMove(mouse(2, { x: 2 - gripOffsetCm, y: 0 }, svg, { shiftKey: true }));
	router.handlePointerUp(mouse(2, { x: 2 - gripOffsetCm, y: 0 }, svg, { shiftKey: true }));
	assert.ok(
		state.body.includes('(2.00, -1.00) -- (2.00, 1.00)'),
		`line rotated 90° about its center: ${state.body}`,
	);
	editor.destroy();
}

{
	// Rectangles cannot express their own rotation: the statement is
	// rewritten as a closed polyline through the rotated corners.
	const body = '\\begin{tikzpicture}\n\\draw[thick] (0,0) rectangle (2,1);\n\\end{tikzpicture}';
	const { editor, state, svg } = makeEditor(body);
	const router = editor.gestureRouter;
	editor.setTool('select');
	router.handlePointerDown(mouse(1, { x: 1, y: 1 }, svg));
	router.handlePointerUp(mouse(1, { x: 1, y: 1 }, svg));
	assert.equal(editor.selectionIds.length, 1, 'rectangle selected via its edge');

	const gripOffsetCm = 26 / ((RECT.width / editor.currentViewBox.w) * PT_PER_CM);
	const grip = { x: 1, y: 1 + gripOffsetCm };
	const radius = 0.5 + gripOffsetCm;
	router.handlePointerDown(mouse(2, grip, svg));
	router.handlePointerMove(mouse(2, { x: 1 - radius, y: 0.5 }, svg, { shiftKey: true }));
	router.handlePointerUp(mouse(2, { x: 1 - radius, y: 0.5 }, svg, { shiftKey: true }));
	assert.ok(!state.body.includes('rectangle'), `rectangle became a polyline: ${state.body}`);
	assert.ok(state.body.includes('[thick]'), 'options survive the rewrite');
	assert.ok(state.body.includes('-- cycle'), 'polyline closes');
	// 90° CCW about (1, 0.5): (0,0) → (1.5, -0.5); (2,1) → (0.5, 1.5).
	assert.ok(state.body.includes('(1.50, -0.50)'), state.body);
	assert.ok(state.body.includes('(0.50, 1.50)'), state.body);
	editor.destroy();
}

/* --- stacked objects: repeated tap cycles through candidates ---------------------- */

{
	const body = '\\begin{tikzpicture}\n\\draw (0,0) -- (2,0);\n\\draw (0,0) -- (2,0);\n\\end{tikzpicture}';
	const { editor, svg } = makeEditor(body);
	const router = editor.gestureRouter;
	editor.setTool('select');
	const tap = () => {
		router.handlePointerDown(mouse(1, { x: 1, y: 0 }, svg));
		router.handlePointerUp(mouse(1, { x: 1, y: 0 }, svg));
	};
	tap();
	const first = editor.selectionIds[0];
	tap();
	const second = editor.selectionIds[0];
	assert.notEqual(second, first, 'repeated tap selects the object underneath');
	tap();
	assert.equal(editor.selectionIds[0], first, 'third tap cycles back to the top');
	editor.destroy();
}

/* --- objects panel: list, hide/show, delete --------------------------------------- */

{
	const body = '\\begin{tikzpicture}\n\\draw (0,0) -- (1,0);\n\\draw (0,1) -- (1,1);\n\\end{tikzpicture}';
	const { editor, state } = makeEditor(body);
	editor.togglePanel('objects', true);
	let rows = editor.root.querySelectorAll('.luatikz-ve-object-row');
	assert.equal(rows.length, 2, 'both statements listed');

	// Untick the first row: the statement is commented out with %~ markers,
	// disappears from the scene, but stays listed as a hidden row.
	rows[0].querySelector('.luatikz-ve-object-visible')
		.dispatchEvent(new window.Event('change', { bubbles: true }));
	assert.ok(state.body.includes('%~\\draw (0,0) -- (1,0);'), `hidden via marker: ${state.body}`);
	assert.equal(editor.currentScene.objects.length, 1, 'hidden object leaves the scene');
	rows = editor.root.querySelectorAll('.luatikz-ve-object-row');
	assert.equal(rows.length, 2, 'hidden object still listed');
	assert.ok(rows[1].classList.contains('is-hidden'), 'hidden row marked');

	// Tick it back: the marker is stripped and the object returns.
	rows[1].querySelector('.luatikz-ve-object-visible')
		.dispatchEvent(new window.Event('change', { bubbles: true }));
	assert.ok(!state.body.includes('%~'), `restored: ${state.body}`);
	assert.equal(editor.currentScene.objects.length, 2);

	// Row click selects; the delete button removes the statement.
	rows = editor.root.querySelectorAll('.luatikz-ve-object-row');
	rows[0].querySelector('.luatikz-ve-object-label')
		.dispatchEvent(new window.Event('click', { bubbles: true }));
	assert.equal(editor.selectionIds.length, 1, 'row click selects the object');
	rows = editor.root.querySelectorAll('.luatikz-ve-object-row');
	rows[1].querySelector('.luatikz-ve-object-delete')
		.dispatchEvent(new window.Event('click', { bubbles: true }));
	assert.ok(!state.body.includes('(0,1) -- (1,1)'), `deleted from the panel: ${state.body}`);
	assert.equal(editor.currentScene.objects.length, 1);
	editor.destroy();
}

/* --- style updates through the properties panel --------------------------------- */

{
	const body = '\\begin{tikzpicture}\n\\draw (1,1) -- (3,2);\n\\end{tikzpicture}';
	const { editor, state, svg } = makeEditor(body);
	const router = editor.gestureRouter;
	router.handlePointerDown(mouse(1, { x: 2, y: 1.5 }, svg));
	router.handlePointerUp(mouse(1, { x: 2, y: 1.5 }, svg));

	const redSwatch = editor.root.querySelector(
		'.luatikz-ve-props-colorrow .luatikz-ve-swatch[data-color="red"]',
	);
	redSwatch.dispatchEvent(new window.Event('click', { bubbles: true }));
	assert.ok(state.body.includes('\\draw[red] (1,1) -- (3,2);'), state.body);

	// The inline picker's hex field writes an EXACT color, not an
	// approximation. It used to run a nearest-mix search over the base
	// xcolor names and write whatever came closest (`#123456` became
	// something like `violet!57!cyan`, off by a visible margin); now it
	// writes a name and the commit path declares it with \definecolor.
	const customInput = editor.root.querySelector(
		'.luatikz-ve-props-colorrow .luatikz-ve-colorpicker-hex',
	);
	assert.ok(customInput, 'the Style panel carries the picker inline');
	customInput.value = '#123456';
	customInput.dispatchEvent(new window.Event('change', { bubbles: true }));
	const colorMatch = state.body.match(/\\draw\[(?:draw=)?([^\],]+)\] \(1,1\) -- \(3,2\);/);
	assert.ok(colorMatch, `custom color written into options: ${state.body}`);
	assert.ok(!colorMatch[1].includes('{'), `a bare name, not inline rgb: ${colorMatch[1]}`);
	assert.match(colorMatch[1], /^[A-Za-z][A-Za-z0-9]*(![\d]+([A-Za-z][A-Za-z0-9]*)?)*$/, colorMatch[1]);
	// The declaration must land in the fence, exactly once, above the picture.
	const declarations = state.body.match(/\\definecolor\{luatikzC123456\}\{HTML\}\{123456\}/g);
	assert.equal(declarations?.length, 1, `exactly one declaration: ${state.body}`);
	assert.ok(
		state.body.indexOf('\\definecolor') < state.body.indexOf('\\begin{tikzpicture}'),
		`declaration sits above the picture: ${state.body}`,
	);
	// And it resolves back to precisely the picked value — no drift at all.
	colors.setDocumentColorSource(state.body);
	const writtenRgb = colors.tikzColorToRgb(colorMatch[1]);
	assert.deepEqual(writtenRgb, [18, 52, 86], `#123456 round-trips exactly, got ${writtenRgb}`);

	// Re-picking the same color must reuse the declaration, not append a second.
	customInput.value = '#123456';
	customInput.dispatchEvent(new window.Event('change', { bubbles: true }));
	assert.equal(
		state.body.match(/\\definecolor\{luatikzC123456\}/g)?.length,
		1,
		`re-picking reuses the existing declaration: ${state.body}`,
	);

	// A palette swatch writes its readable name and declares it once.
	const paletteSwatch = editor.root.querySelector(
		'.luatikz-ve-swatches-palette .luatikz-ve-swatch[data-color="luatikzBlue"]',
	);
	assert.ok(paletteSwatch, 'the palette band renders Okabe-Ito swatches');
	paletteSwatch.dispatchEvent(new window.Event('click', { bubbles: true }));
	assert.ok(
		state.body.includes('\\definecolor{luatikzBlue}{HTML}{0072B2}'),
		`palette color declared: ${state.body}`,
	);
	assert.ok(state.body.includes('luatikzBlue]'), `palette name used: ${state.body}`);

	// A base xcolor name still needs no declaration at all.
	assert.ok(
		!state.body.includes('\\definecolor{red}'),
		'base xcolor names must never be redeclared',
	);

	// The palette belongs to the Style panel as a whole, not just the two
	// main rows: gradient endpoints and pattern color reach the same colors.
	const stylePanel = editor.root.querySelector('.luatikz-ve-props');
	assert.ok(stylePanel, 'the Style panel exists');
	assert.equal(
		stylePanel.querySelector('.luatikz-ve-props-title').textContent,
		'Style',
	);
	for (const row of stylePanel.querySelectorAll('.luatikz-ve-props-row')) {
		if (!row.querySelector('input[type=color], .luatikz-ve-colorpicker')) {
			continue;
		}
		const label = row.querySelector('.luatikz-ve-props-label')?.textContent ?? '?';
		const swatches = row.querySelectorAll(
			'.luatikz-ve-swatches-palette .luatikz-ve-swatch, .luatikz-ve-swatches-mini .luatikz-ve-swatch',
		);
		assert.ok(swatches.length > 0, `"${label}" offers the palette`);
		assert.ok(
			stylePanel.contains(swatches[0]),
			`"${label}" palette renders inside the Style panel`,
		);
	}

	// A compact row must not be a <label> wrapping the color input: every
	// click inside such a label opens the OS picker, which would make the
	// palette swatches on that row impossible to press.
	for (const mini of editor.root.querySelectorAll('.luatikz-ve-props-minicolor')) {
		assert.notEqual(mini.tagName, 'LABEL', 'a mini color row is not a <label>');
		for (const swatch of mini.querySelectorAll('.luatikz-ve-swatches-mini .luatikz-ve-swatch')) {
			assert.equal(swatch.closest('label'), null, 'mini swatches sit outside the label');
		}
	}

	// A locked-only selection disables the style controls.
	const lockedBody = '\\begin{tikzpicture}\n\\begin{scope}[cm={1,0,0,1,(0,0)}]\n\\draw (0,0) -- (6,0);\n\\end{scope}\n\\end{tikzpicture}';
	const second = makeEditor(lockedBody);
	second.editor.setTool('select');
	second.editor.gestureRouter.handlePointerDown(mouse(1, { x: 3, y: 0.02 }, second.svg));
	second.editor.gestureRouter.handlePointerUp(mouse(1, { x: 3, y: 0.02 }, second.svg));
	assert.equal(second.editor.selectionIds.length, 1, 'tap must select the locked ghost');
	const lockedSwatch = second.editor.root.querySelector(
		'.luatikz-ve-props-colorrow .luatikz-ve-swatch[data-color="red"]',
	);
	assert.equal(lockedSwatch.disabled, true, 'locked selection must disable style swatches');
	second.editor.destroy();
	editor.destroy();
}

/* --- gradients, patterns, shades, and arrow tips through the panel --------------- */

function propsControlByLabel(editor, label) {
	for (const row of editor.root.querySelectorAll('.luatikz-ve-props-row')) {
		const labelEl = row.querySelector('.luatikz-ve-props-label');
		if (labelEl && labelEl.textContent === label) {
			return row.querySelector('select, input');
		}
	}
	return null;
}

{
	const body = '\\begin{tikzpicture}\n\\draw (0,0) rectangle (2,2);\n\\end{tikzpicture}';
	const { editor, state, svg } = makeEditor(body);
	const router = editor.gestureRouter;
	router.handlePointerDown(mouse(1, { x: 1, y: 2 }, svg));
	router.handlePointerUp(mouse(1, { x: 1, y: 2 }, svg));
	assert.equal(editor.selectionIds.length, 1, 'rectangle selected');

	// Vertical gradient from the Fill style select.
	const fillStyle = propsControlByLabel(editor, 'Fill style');
	assert.ok(fillStyle, 'Fill style select present');
	fillStyle.value = 'vertical';
	fillStyle.dispatchEvent(new window.Event('change', { bubbles: true }));
	assert.match(state.body, /\\draw\[top color=[^,\]]+, bottom color=[^\]]+\] \(0,0\) rectangle \(2,2\);/,
		`gradient written: ${state.body}`);

	// The contextual gradient rows only show for gradient modes.
	const fromRow = propsControlByLabel(editor, 'From color').closest('.luatikz-ve-props-row');
	assert.ok(!fromRow.classList.contains('luatikz-ve-hidden'), 'gradient rows visible');

	// Switching to a pattern replaces the gradient, loads the library, and —
	// for the editor's wide default — declares the pattern in the fence.
	fillStyle.value = 'pattern';
	fillStyle.dispatchEvent(new window.Event('change', { bubbles: true }));
	assert.ok(state.body.includes('pattern=north east lines wide'), `pattern written: ${state.body}`);
	assert.ok(!state.body.includes('top color='), 'gradient replaced by pattern');
	assert.ok(state.body.startsWith('\\usetikzlibrary{patterns}'),
		`patterns library auto-loaded: ${state.body}`);
	assert.ok(state.body.includes('\\pgfdeclarepatternformonly{north east lines wide}'),
		`wide-lines declaration auto-inserted: ${state.body}`);
	assert.ok(fromRow.classList.contains('luatikz-ve-hidden'), 'gradient rows hide for patterns');

	// The editor's own "diagonal stripes" pattern brings its declaration along.
	const patternSelect = propsControlByLabel(editor, 'Pattern');
	patternSelect.value = 'diagonal stripes';
	patternSelect.dispatchEvent(new window.Event('change', { bubbles: true }));
	assert.ok(state.body.includes('pattern=diagonal stripes'),
		`diagonal stripes written: ${state.body}`);
	assert.ok(state.body.includes('\\pgfdeclarepatternformonly{diagonal stripes}'),
		`stripes declaration auto-inserted: ${state.body}`);
	assert.equal(state.body.match(/pgfdeclarepatternformonly\{diagonal stripes\}/g).length, 1,
		'stripes declaration inserted once');
	// Re-applying does not duplicate the declaration or the library line.
	patternSelect.dispatchEvent(new window.Event('change', { bubbles: true }));
	assert.equal(state.body.match(/pgfdeclarepatternformonly\{diagonal stripes\}/g).length, 1,
		'stripes declaration stays single after re-apply');
	assert.equal(state.body.match(/pgfdeclarepatternformonly\{north east lines wide\}/g).length, 1,
		'wide-lines declaration stays single');
	assert.equal(state.body.match(/\\usetikzlibrary\{patterns\}/g).length, 1,
		'library line stays single');

	// Back to solid: pattern tokens go away again.
	fillStyle.value = 'solid';
	fillStyle.dispatchEvent(new window.Event('change', { bubbles: true }));
	assert.ok(!state.body.includes('pattern='), `solid clears the pattern: ${state.body}`);
	editor.destroy();
}

{
	const body = '\\begin{tikzpicture}\n\\draw (1,1) -- (3,2);\n\\end{tikzpicture}';
	const { editor, state, svg } = makeEditor(body);
	const router = editor.gestureRouter;
	router.handlePointerDown(mouse(1, { x: 2, y: 1.5 }, svg));
	router.handlePointerUp(mouse(1, { x: 2, y: 1.5 }, svg));

	// Stroke "None" writes draw=none; picking a color afterwards replaces it.
	const noneSwatch = editor.root.querySelector(
		'.luatikz-ve-props-colorrow .luatikz-ve-swatch-none',
	);
	assert.ok(noneSwatch, 'stroke row offers a None swatch');
	noneSwatch.dispatchEvent(new window.Event('click', { bubbles: true }));
	assert.ok(state.body.includes('\\draw[draw=none]'), `no-outline written: ${state.body}`);
	assert.ok(noneSwatch.classList.contains('is-active'), 'None swatch reflects selection');

	// Shade slider: red + lighten writes an xcolor shade of the base color.
	const redSwatch = editor.root.querySelector(
		'.luatikz-ve-props-colorrow .luatikz-ve-swatch[data-color="red"]',
	);
	redSwatch.dispatchEvent(new window.Event('click', { bubbles: true }));
	assert.ok(state.body.includes('\\draw[red]'), state.body);
	assert.ok(!state.body.includes('draw=none'), `picking a color clears draw=none: ${state.body}`);
	const shadeSlider = editor.root.querySelector('.luatikz-ve-props-shade');
	shadeSlider.value = '40';
	shadeSlider.dispatchEvent(new window.Event('change', { bubbles: true }));
	assert.ok(state.body.includes('\\draw[red!60]'), `lighter shade written: ${state.body}`);
	shadeSlider.value = '-40';
	shadeSlider.dispatchEvent(new window.Event('change', { bubbles: true }));
	assert.ok(state.body.includes('\\draw[red!60!black]'), `darker shade written: ${state.body}`);

	// There is no "Arrows" select any more: which ends carry a head is what
	// the Line and Arrow tools say, and a sticky value here rode along onto
	// everything drawn afterwards.
	assert.equal(propsControlByLabel(editor, 'Arrows'), null, 'no Arrows select');
	editor.destroy();
}

/* --- circuit components menu ------------------------------------------------------ */

{
	const { editor, state, svg } = makeEditor(EMPTY);
	const router = editor.gestureRouter;

	// The Circuit button opens its menu; picking Resistor activates the tool.
	const circuitBtn = editor.root.querySelector('.luatikz-ve-circuit-btn');
	assert.ok(circuitBtn, 'Circuit menu button present');
	circuitBtn.dispatchEvent(new window.Event('click', { bubbles: true }));
	assert.equal(editor.circuitMenuOpen, true, 'circuit menu opens');
	const items = editor.root.querySelectorAll('[data-component]');
	assert.ok(items.length >= 13, `all components listed, got ${items.length}`);
	editor.root.querySelector('[data-component="resistor"]')
		.dispatchEvent(new window.Event('click', { bubbles: true }));
	assert.equal(editor.tool, 'circuit', 'component item activates the circuit tool');
	assert.equal(editor.circuitMenuOpen, false, 'menu closes after picking');

	// A translucent preview follows the cursor before the drop.
	svg.dispatchEvent(new window.MouseEvent('pointermove', {
		clientX: cmToClient(svg, { x: 1, y: 0 }).x,
		clientY: cmToClient(svg, { x: 1, y: 0 }).y,
		bubbles: true,
	}));
	editor.renderNow();
	assert.ok(editor.root.querySelector('.luatikz-ve-circuit-preview'),
		'hover shows the component preview');

	// A single click drops the bipole (2cm span centered on the click) as a
	// native circuitikz statement — no drag needed.
	router.handlePointerDown(mouse(1, { x: 1, y: 0 }, svg));
	router.handlePointerUp(mouse(1, { x: 1, y: 0 }, svg));
	assert.ok(state.body.includes('\\draw (0.00, 0.00) to[R] (2.00, 0.00);'),
		`resistor written: ${state.body}`);
	assert.equal(editor.currentScene.objects.filter(object => object.type === 'locked').length, 0,
		'placed component stays editable');

	// A resistor brings no \ctikzset with it. The editor used to shrink the
	// zigzag to half its height so the canvas and the compile agreed; the
	// atlas is generated from circuitikz itself now, so they agree at stock
	// proportions — which is what the symbol's stroke weight is drawn for.
	assert.ok(!state.body.includes('bipoles/resistor'),
		`no resistor geometry override: ${state.body}`);

	// The endpoints are draggable like any line (tap the lead wire).
	editor.setTool('select');
	router.handlePointerDown(mouse(2, { x: 0.3, y: 0 }, svg));
	router.handlePointerUp(mouse(2, { x: 0.3, y: 0 }, svg));
	assert.equal(editor.selectionIds.length, 1, 'component selectable');
	router.handlePointerDown(mouse(3, { x: 2, y: 0 }, svg));
	router.handlePointerMove(mouse(3, { x: 3.02, y: 0.98 }, svg));
	router.handlePointerUp(mouse(3, { x: 3.02, y: 0.98 }, svg));
	assert.ok(state.body.includes('to[R] (3.00, 1.00);'),
		`endpoint drag rewrites only the coordinate: ${state.body}`);

	// A voltage source drops as the american (+/−) form and brings the
	// version-safe sign-rotation setting with it, once.
	editor.root.querySelector('.luatikz-ve-circuit-btn')
		.dispatchEvent(new window.Event('click', { bubbles: true }));
	editor.root.querySelector('[data-component="voltage-source"]')
		.dispatchEvent(new window.Event('click', { bubbles: true }));
	router.handlePointerDown(mouse(4, { x: 1, y: -1 }, svg));
	router.handlePointerUp(mouse(4, { x: 1, y: -1 }, svg));
	assert.ok(state.body.includes('to[american voltage source] (2.00, -1.00);'),
		`voltage source: ${state.body}`);
	assert.ok(state.body.includes('\\ctikzset{sources/symbol/sign rotation/.initial=auto}'),
		`sign-rotation setting inserted: ${state.body}`);
	router.handlePointerDown(mouse(6, { x: 1, y: -3 }, svg));
	router.handlePointerUp(mouse(6, { x: 1, y: -3 }, svg));
	assert.equal(state.body.match(/sign rotation/g).length, 1,
		'sign-rotation setting inserted once');

	editor.root.querySelector('.luatikz-ve-circuit-btn')
		.dispatchEvent(new window.Event('click', { bubbles: true }));
	editor.root.querySelector('[data-component="ground"]')
		.dispatchEvent(new window.Event('click', { bubbles: true }));
	router.handlePointerDown(mouse(5, { x: 1, y: -2 }, svg));
	router.handlePointerUp(mouse(5, { x: 1, y: -2 }, svg));
	// Named on placement: the name is what a wire can refer to later, and
	// `T1` is the first free terminal designator in this fence.
	assert.ok(state.body.includes('\\node[ground] (T1) at (1.00, -2.00) {};'),
		`ground node placed: ${state.body}`);

	// The junction dot and the rectangular resistor variant.
	editor.root.querySelector('.luatikz-ve-circuit-btn')
		.dispatchEvent(new window.Event('click', { bubbles: true }));
	editor.root.querySelector('[data-component="dot"]')
		.dispatchEvent(new window.Event('click', { bubbles: true }));
	router.handlePointerDown(mouse(7, { x: 2, y: -2 }, svg));
	router.handlePointerUp(mouse(7, { x: 2, y: -2 }, svg));
	assert.ok(state.body.includes('\\node[circ] (T2) at (2.00, -2.00) {};'),
		`junction dot placed: ${state.body}`);

	editor.root.querySelector('.luatikz-ve-circuit-btn')
		.dispatchEvent(new window.Event('click', { bubbles: true }));
	editor.root.querySelector('[data-component="resistor-box"]')
		.dispatchEvent(new window.Event('click', { bubbles: true }));
	router.handlePointerDown(mouse(8, { x: 1, y: -4 }, svg));
	router.handlePointerUp(mouse(8, { x: 1, y: -4 }, svg));
	assert.ok(state.body.includes('to[generic] (2.00, -4.00);'),
		`box resistor placed: ${state.body}`);
	editor.destroy();
}

/* --- component search, categories and recents ------------------------------------ */

{
	const { editor, state, svg } = makeEditor(EMPTY);
	const router = editor.gestureRouter;
	const hidden = element => element.classList.contains('luatikz-ve-hidden');
	const search = editor.root.querySelector('.luatikz-ve-circuit-search-input');
	const sections = () => [...editor.root.querySelectorAll('.luatikz-ve-circuit-section')];
	// Section items only: a recent is a second button for the same component.
	const listed = () => [...editor.root.querySelectorAll(
		'.luatikz-ve-circuit-list .luatikz-ve-circuit-section:not(.luatikz-ve-hidden) [data-component]',
	)].filter(item => !hidden(item));

	editor.root.querySelector('.luatikz-ve-circuit-btn')
		.dispatchEvent(new window.Event('click', { bubbles: true }));

	// The menu is grouped: a flat list of 200 components is unusable, and the
	// headings are what makes browsing one possible.
	assert.ok(sections().length >= 10, `categories present, got ${sections().length}`);
	assert.ok(
		[...editor.root.querySelectorAll('.luatikz-ve-circuit-heading')]
			.some(heading => heading.textContent === 'Transistors'),
		'category headings are labelled',
	);
	const everything = listed().length;
	assert.ok(everything > 150, `catalogue listed, got ${everything}`);

	// Search narrows by label, by keyword and by circuitikz key alike.
	const query = value => {
		search.value = value;
		search.dispatchEvent(new window.Event('input', { bubbles: true }));
		return listed().map(item => item.dataset.component);
	};
	assert.ok(query('zener').includes('zener'), 'matches a label');
	assert.ok(query('zener').length < 5, `"zener" should be narrow, got ${query('zener').length}`);
	assert.ok(query('ldr').includes('photoresistor'), 'matches a keyword');
	assert.ok(query('nmos').includes('nmos'), 'matches a node shape name');
	assert.ok(query('D*').includes('diode'), 'matches the circuitikz key');
	// Every term has to land somewhere, so two words narrow rather than widen.
	assert.ok(query('variable cap').includes('capacitor-var'), 'all terms must match');
	assert.ok(query('variable cap').length <= 2, 'and narrow the list');

	// A heading with nothing under it reads as an empty category.
	for (const section of sections()) {
		if (hidden(section)) {
			continue;
		}
		assert.ok(
			section.querySelectorAll('[data-component]:not(.luatikz-ve-hidden)').length > 0,
			'a visible section must have visible items',
		);
	}

	// No match says so rather than showing a blank panel.
	assert.deepEqual(query('zzzznotacomponent'), []);
	assert.ok(editor.root.querySelector('.luatikz-ve-circuit-menu').classList.contains('is-empty'));

	// Enter takes the first match, which is what makes search a two-key
	// gesture rather than type-then-hunt.
	query('nand');
	search.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
	assert.equal(editor.tool, 'circuit');
	assert.equal(editor.circuitComponent.id, 'nand-port', 'Enter picked the first match');

	// Escape clears the query first and only then closes: losing the menu on
	// the way to fixing a typo is the annoying one.
	editor.root.querySelector('.luatikz-ve-circuit-btn')
		.dispatchEvent(new window.Event('click', { bubbles: true }));
	query('xyz');
	search.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
	assert.equal(search.value, '', 'first Escape clears the query');
	assert.equal(editor.circuitMenuOpen, true, 'and keeps the menu open');
	search.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
	assert.equal(editor.circuitMenuOpen, false, 'a second Escape closes it');

	// A recents row: a diagram uses the same handful of components over and
	// over, and with 200 of them the handful should not need finding twice.
	const recents = editor.root.querySelector('.luatikz-ve-circuit-section');
	assert.equal(recents.querySelector('.luatikz-ve-circuit-heading').textContent, 'Recent');
	const recentIds = () => [...recents.querySelectorAll('[data-component]')]
		.filter(item => !hidden(item))
		.sort((one, other) => Number(one.style.order) - Number(other.style.order))
		.map(item => item.dataset.component);
	assert.deepEqual(recentIds(), ['nand-port'], 'the picked component is remembered');

	editor.root.querySelector('.luatikz-ve-circuit-btn')
		.dispatchEvent(new window.Event('click', { bubbles: true }));
	editor.root.querySelector(
		'.luatikz-ve-circuit-section:not(:first-child) [data-component="capacitor"]',
	).dispatchEvent(new window.Event('click', { bubbles: true }));
	assert.deepEqual(recentIds(), ['capacitor', 'nand-port'], 'most recent first');

	// Picking the same one again moves it to the front without duplicating.
	editor.root.querySelector('.luatikz-ve-circuit-btn')
		.dispatchEvent(new window.Event('click', { bubbles: true }));
	editor.root.querySelector(
		'.luatikz-ve-circuit-section:not(:first-child) [data-component="nand-port"]',
	).dispatchEvent(new window.Event('click', { bubbles: true }));
	assert.deepEqual(recentIds(), ['nand-port', 'capacitor']);

	// A recent button places the component just as the section one does.
	editor.root.querySelector('.luatikz-ve-circuit-btn')
		.dispatchEvent(new window.Event('click', { bubbles: true }));
	recents.querySelector('[data-component="capacitor"]')
		.dispatchEvent(new window.Event('click', { bubbles: true }));
	router.handlePointerDown(mouse(1, { x: 1, y: 0 }, svg));
	router.handlePointerUp(mouse(1, { x: 1, y: 0 }, svg));
	assert.ok(state.body.includes('to[C] (2.00, 0.00);'), `recent placed: ${state.body}`);
	editor.destroy();
}

/* --- recents persistence ---------------------------------------------------- */

{
	// jsdom's own localStorage is unavailable on an opaque origin, so the test
	// installs one. That is also the production fallback path: when storage
	// throws, recents must stay session-only rather than break the editor.
	const store = new Map();
	const fake = {
		getItem: key => (store.has(key) ? store.get(key) : null),
		setItem: (key, value) => { store.set(key, String(value)); },
		removeItem: key => { store.delete(key); },
		clear: () => store.clear(),
		key: index => [...store.keys()][index] ?? null,
		get length() { return store.size; },
	};
	const original = Object.getOwnPropertyDescriptor(window, 'localStorage');
	Object.defineProperty(window, 'localStorage', { value: fake, configurable: true });
	try {
		const hidden = element => element.classList.contains('luatikz-ve-hidden');
		const pick = editor => {
			editor.root.querySelector('.luatikz-ve-circuit-btn')
				.dispatchEvent(new window.Event('click', { bubbles: true }));
			editor.root.querySelector(
				'.luatikz-ve-circuit-section:not(:first-child) [data-component="zener"]',
			).dispatchEvent(new window.Event('click', { bubbles: true }));
		};
		const recentIds = editor => {
			const row = editor.root.querySelector('.luatikz-ve-circuit-section');
			return [...row.querySelectorAll('[data-component]')]
				.filter(item => !hidden(item))
				.sort((one, other) => Number(one.style.order) - Number(other.style.order))
				.map(item => item.dataset.component);
		};

		const first = makeEditor(EMPTY);
		pick(first.editor);
		assert.deepEqual(recentIds(first.editor), ['zener']);
		assert.deepEqual(
			JSON.parse(fake.getItem('luatikz:visual-editor:circuit-recents')),
			['zener'],
		);
		first.editor.destroy();

		// A second editor — a new note, or the same one reopened — starts with
		// the row already populated.
		const second = makeEditor(EMPTY);
		assert.deepEqual(recentIds(second.editor), ['zener'], 'recents survive a reopen');
		second.editor.destroy();

		// Unknown ids are dropped rather than left as dead buttons, and the
		// list is capped.
		fake.setItem(
			'luatikz:visual-editor:circuit-recents',
			JSON.stringify(['gone-in-a-later-version', 'capacitor', 7, 'zener']),
		);
		const third = makeEditor(EMPTY);
		assert.deepEqual(recentIds(third.editor), ['capacitor', 'zener']);
		third.editor.destroy();

		// Corrupt storage opens empty instead of throwing.
		fake.setItem('luatikz:visual-editor:circuit-recents', '{not json');
		const fourth = makeEditor(EMPTY);
		assert.deepEqual(recentIds(fourth.editor), []);
		fourth.editor.destroy();
	} finally {
		if (original) {
			Object.defineProperty(window, 'localStorage', original);
		} else {
			delete window.localStorage;
		}
	}
}

/* --- node-shape components ------------------------------------------------------- */

{
	// A node component is placed at a point and must be visible there. It has
	// no text, so the wireframe used to draw an empty mark for it: the symbol
	// the editor had just written was invisible until the diagram compiled,
	// which on mobile never happens.
	const { editor, state, svg } = makeEditor(EMPTY);
	const router = editor.gestureRouter;

	editor.root.querySelector('.luatikz-ve-circuit-btn')
		.dispatchEvent(new window.Event('click', { bubbles: true }));
	editor.root.querySelector(
		'.luatikz-ve-circuit-section:not(:first-child) [data-component="nmos"]',
	).dispatchEvent(new window.Event('click', { bubbles: true }));
	router.handlePointerDown(mouse(1, { x: 1, y: 1 }, svg));
	router.handlePointerUp(mouse(1, { x: 1, y: 1 }, svg));
	assert.ok(state.body.includes('\\node[nmos] (Q1) at (1.00, 1.00) {};'),
		`transistor placed as a node: ${state.body}`);

	const object = editor.currentScene.objects.find(candidate => candidate.type === 'node');
	assert.ok(object, 'the placed node parses back as an editable object');
	const geometryOf = candidate => resolveObjectGeometry(
		candidate,
		editor.currentScene.pictures[candidate.pictureIndex],
	).primitives;
	const primitives = geometryOf(object);
	const segments = primitives.filter(primitive => primitive.kind === 'segment');
	assert.ok(segments.length >= 4, `the transistor body is drawn, got ${segments.length} segments`);
	// Drawn around the point it was placed at, not at the origin.
	const xs = segments.flatMap(segment => [segment.a.x, segment.b.x]);
	assert.ok(Math.min(...xs) < 1 && Math.max(...xs) <= 1.2, `body straddles the point: ${xs}`);

	// A ground hangs below its point: that is the whole reason the atlas keeps
	// a node's origin instead of centring its body.
	editor.root.querySelector('.luatikz-ve-circuit-btn')
		.dispatchEvent(new window.Event('click', { bubbles: true }));
	editor.root.querySelector(
		'.luatikz-ve-circuit-section:not(:first-child) [data-component="ground"]',
	).dispatchEvent(new window.Event('click', { bubbles: true }));
	router.handlePointerDown(mouse(2, { x: -2, y: 0 }, svg));
	router.handlePointerUp(mouse(2, { x: -2, y: 0 }, svg));
	const ground = editor.currentScene.objects
		.find(candidate => candidate.type === 'node' && candidate.options.includes('ground'));
	assert.ok(ground, 'ground placed');
	const groundYs = geometryOf(ground)
		.filter(primitive => primitive.kind === 'segment')
		.flatMap(primitive => [primitive.a.y, primitive.b.y]);
	assert.ok(Math.max(...groundYs) <= 1e-9, `ground hangs below its point: ${groundYs}`);
	assert.ok(Math.min(...groundYs) < -0.3, 'and hangs a visible distance');
	editor.destroy();
}

/* --- pin anchors: wires attach to named terminals -------------------------------- */

{
	// The point of naming a component: a wire dropped on one of its terminals
	// is written as `(Q1.gate)`, so circuitikz keeps the two together when the
	// transistor moves. Numbers would silently come apart.
	const { editor, state, svg } = makeEditor(EMPTY);
	const router = editor.gestureRouter;
	const click = () => new window.Event('click', { bubbles: true });

	editor.root.querySelector('.luatikz-ve-circuit-btn').dispatchEvent(click());
	editor.root.querySelector(
		'.luatikz-ve-circuit-section:not(:first-child) [data-component="nmos"]',
	).dispatchEvent(click());
	router.handlePointerDown(mouse(1, { x: 1, y: 1 }, svg));
	router.handlePointerUp(mouse(1, { x: 1, y: 1 }, svg));
	assert.ok(state.body.includes('\\node[nmos] (Q1) at (1.00, 1.00) {};'),
		`transistor named on placement: ${state.body}`);

	// Its terminals become snap targets, positioned by the generated atlas.
	const pins = geometry.pinCandidates(editor.currentScene);
	const gate = pins.find(pin => pin.ref.anchor === 'gate');
	assert.ok(gate, `the gate is a snap target: ${JSON.stringify(pins.map(pin => pin.ref))}`);
	assert.equal(gate.ref.node, 'Q1', 'pins carry the name the editor wrote');
	assert.ok(gate.at.x < 1 && Math.abs(gate.at.y - 1) < 1e-6,
		`the gate sits left of the body: ${JSON.stringify(gate.at)}`);
	assert.ok(pins.some(pin => pin.ref.anchor === 'drain') && pins.some(pin => pin.ref.anchor === 'source'),
		'all three terminals, not just the one');

	// A wire dragged onto the gate is written as a reference.
	editor.setTool('line');
	router.handlePointerDown(mouse(2, { x: -2, y: 1 }, svg));
	router.handlePointerMove(mouse(2, gate.at, svg));
	router.handlePointerUp(mouse(2, gate.at, svg));
	assert.ok(state.body.includes('-- (Q1.gate);'),
		`wire anchored to the gate: ${state.body}`);
	assert.ok(!/-- \(0\.0\d, 1\.00\)/.test(state.body),
		`and not as the numbers it landed on: ${state.body}`);

	// Which parses back as a position, so the wireframe draws the wire where
	// the compiled diagram will put it.
	const wire = editor.currentScene.objects.find(object => object.type === 'path');
	assert.ok(wire, 'the anchored wire stays editable, not locked');
	const end = wire.elements.filter(element => element.kind === 'coord').at(-1).coord;
	assert.deepEqual(end.ref, { node: 'Q1', anchor: 'gate' }, 'the endpoint is a reference');
	assert.ok(Math.hypot(end.resolved.x - gate.at.x, end.resolved.y - gate.at.y) < 1e-9,
		`and resolves to the gate: ${JSON.stringify(end.resolved)}`);

	// Move the transistor and the wire goes with it — the whole purpose.
	const moved = makeEditor(state.body.replace('at (1.00, 1.00)', 'at (3.00, 1.00)'));
	const movedEnd = moved.editor.currentScene.objects
		.find(object => object.type === 'path')
		.elements.filter(element => element.kind === 'coord').at(-1).coord.resolved;
	assert.ok(Math.abs(movedEnd.x - (gate.at.x + 2)) < 1e-9,
		`endpoint follows the component: ${JSON.stringify(movedEnd)}`);
	moved.editor.destroy();

	// Dragging that endpoint off the pin gives the anchor up: the wire ends
	// where it was let go, and dropping it back on a terminal re-attaches.
	editor.setTool('select');
	router.handlePointerDown(mouse(3, { x: -1, y: 1 }, svg));
	router.handlePointerUp(mouse(3, { x: -1, y: 1 }, svg));
	assert.equal(editor.selectionIds.length, 1, 'wire selectable');
	router.handlePointerDown(mouse(4, gate.at, svg));
	router.handlePointerMove(mouse(4, { x: -1, y: 3 }, svg));
	router.handlePointerUp(mouse(4, { x: -1, y: 3 }, svg));
	assert.ok(!state.body.includes('(Q1.gate)'), `anchor released: ${state.body}`);
	assert.ok(state.body.includes('-- (-1.00, 3.00);'), `endpoint rewritten: ${state.body}`);
	editor.destroy();
}

{
	// A shape whose circuitikz name is not its atlas key: the pin table is
	// keyed by glyph id (`op-amp`), the source says `op amp`, and skipping
	// that indirection silently produces a component with no terminals.
	const { editor } = makeEditor(
		'\\begin{tikzpicture}\n\\node[op amp] (U1) at (0, 0) {};\n\\end{tikzpicture}',
	);
	const pins = geometry.pinCandidates(editor.currentScene);
	const named = pins.map(pin => pin.ref.anchor).sort();
	assert.deepEqual(named, ['down', 'in down', 'in up', 'out', 'up'],
		`op amp terminals: ${JSON.stringify(named)}`);
	assert.ok(pins.every(pin => pin.ref.node === 'U1'));
	const inputs = pins.filter(pin => pin.ref.anchor.startsWith('in '));
	assert.ok(inputs.every(pin => pin.at.x < 0), 'inputs on the left');
	assert.ok(pins.find(pin => pin.ref.anchor === 'out').at.x > 0, 'output on the right');

	// An unnamed component contributes nothing: there is no way to refer to it.
	const anonymous = makeEditor(
		'\\begin{tikzpicture}\n\\node[op amp] at (0, 0) {};\n\\end{tikzpicture}',
	);
	assert.deepEqual(geometry.pinCandidates(anonymous.editor.currentScene), []);
	anonymous.editor.destroy();
	editor.destroy();
}

/* --- moving a wire with one pinned end ------------------------------------------- */

{
	// The preview has to show what will be written. A pinned end does not
	// move, so sliding the whole group would promise a move the commit then
	// refuses — and the wire would appear to jump back on release.
	const PINNED = '\\begin{tikzpicture}\n'
		+ '\\node[nmos] (Q1) at (2, 1) {};\n'
		+ '\\draw (0, 1) -- (Q1.gate);\n'
		+ '\\end{tikzpicture}';
	const { editor, state, svg } = makeEditor(PINNED);
	const router = editor.gestureRouter;
	editor.setTool('select');

	const wireId = editor.currentScene.objects.find(object => object.type === 'path').id;
	const gate = geometry.pinCandidates(editor.currentScene)
		.find(pin => pin.ref.anchor === 'gate').at;

	router.handlePointerDown(mouse(1, { x: 0.5, y: 1 }, svg));
	router.handlePointerUp(mouse(1, { x: 0.5, y: 1 }, svg));
	assert.deepEqual(editor.selectionIds, [wireId], 'wire selected');

	const groupFor = id => editor.root.querySelector(`[data-luatikz-object-id="${id}"]`);
	/** Every point a group actually draws, back in cm. */
	const drawnPoints = id => {
		const numbers = [...groupFor(id).children].flatMap(el => el.tagName.toLowerCase() === 'line'
			? ['x1', 'y1', 'x2', 'y2'].map(name => el.getAttribute(name))
			: (el.getAttribute('d') ?? '').match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number);
		const points = [];
		for (let index = 1; index < numbers.length; index += 2) {
			points.push({ x: numbers[index - 1] / PT_PER_CM, y: -numbers[index] / PT_PER_CM });
		}
		return points;
	};

	router.handlePointerDown(mouse(2, { x: 0.5, y: 1 }, svg));
	router.handlePointerMove(mouse(2, { x: 0.5, y: 2 }, svg));
	assert.equal(groupFor(wireId).getAttribute('transform'), null,
		'a pinned wire is re-drawn, not slid');
	const preview = drawnPoints(wireId);
	// The rendered attributes are rounded to thousandths of a point.
	const near = (point, x, y) => Math.hypot(point.x - x, point.y - y) < 1e-3;
	assert.ok(
		preview.some(point => near(point, gate.x, gate.y)),
		`the pinned end stays on the gate: ${JSON.stringify(preview)}`,
	);
	assert.ok(
		preview.some(point => near(point, 0, 2)),
		`the free end follows the pointer: ${JSON.stringify(preview)}`,
	);

	router.handlePointerUp(mouse(2, { x: 0.5, y: 2 }, svg));
	assert.ok(state.body.includes('\\draw (0.00, 2.00) -- (Q1.gate);'),
		`committed what the preview showed: ${state.body}`);
	assert.equal(groupFor(wireId).getAttribute('transform'), null, 'no preview left behind');

	// Moving the component too is the other half: the reference carries the
	// end along by itself, so the whole selection slides as one piece and the
	// cheap SVG translate is still right.
	const nodeId = editor.currentScene.objects.find(object => object.type === 'node').id;
	const freshWireId = editor.currentScene.objects.find(object => object.type === 'path').id;
	editor.setSelection([nodeId, freshWireId]);
	// On the moved wire, which now runs (0, 2) to the gate — grabbing where
	// it used to be would miss it and start a marquee instead.
	const onWire = { x: gate.x / 2, y: 1 + (2 - gate.y) / 2 };
	router.handlePointerDown(mouse(3, onWire, svg));
	router.handlePointerMove(mouse(3, { x: onWire.x + 1, y: onWire.y }, svg));
	assert.ok(groupFor(freshWireId).getAttribute('transform'),
		'nothing pinned in place: the whole selection slides');
	router.handlePointerUp(mouse(3, { x: onWire.x + 1, y: onWire.y }, svg));
	assert.ok(state.body.includes('\\node[nmos] (Q1) at (3.00, 1.00) {};'),
		`component moved: ${state.body}`);
	assert.ok(state.body.includes('\\draw (1.00, 2.00) -- (Q1.gate);'),
		`and the wire moved with it, still attached: ${state.body}`);
	editor.destroy();
}

/* --- editing inside a scope ------------------------------------------------------- */

{
	// A scope is a transform frame: the statement draws where the frame puts
	// it, but its coordinates are written in the frame's own numbers. Drag a
	// vertex to display (4,1) inside a `shift={(2,0)}` scope and the source
	// has to say (2,1), not (4,1) — otherwise the first edit moves the shape
	// by the shift all over again.
	const body = [
		'\\begin{tikzpicture}',
		'\\begin{scope}[shift={(2,0)}]',
		'\\draw (0,0) -- (1,1);',
		'\\end{scope}',
		'\\end{tikzpicture}',
	].join('\n');
	const { editor, state, svg } = makeEditor(body);
	editor.setTool('select');
	const router = editor.gestureRouter;

	// Drawn through the frame: the line runs (2,0) to (3,1) on the canvas.
	const object = editor.currentScene.objects.find(candidate => candidate.type === 'path');
	assert.ok(object, 'a shift scope does not lock its contents');
	const drawn = resolveObjectGeometry(object, editor.currentScene.pictures[object.pictureIndex])
		.primitives.filter(primitive => primitive.kind === 'segment');
	assert.deepEqual([drawn[0].a, drawn[0].b], [{ x: 2, y: 0 }, { x: 3, y: 1 }]);

	// Grab the far vertex where it is drawn and drag it.
	router.handlePointerDown(mouse(1, { x: 2.5, y: 0.5 }, svg));
	router.handlePointerUp(mouse(1, { x: 2.5, y: 0.5 }, svg));
	assert.equal(editor.selectionIds.length, 1, 'scoped statement is selectable');
	router.handlePointerDown(mouse(2, { x: 3, y: 1 }, svg));
	router.handlePointerMove(mouse(2, { x: 4, y: 1 }, svg));
	router.handlePointerUp(mouse(2, { x: 4, y: 1 }, svg));
	assert.ok(state.body.includes('\\draw (0,0) -- (2.00, 1.00);'),
		`the patch is in the scope's frame: ${state.body}`);
	assert.ok(state.body.includes('shift={(2,0)}'), 'the scope itself is untouched');

	// Nudging moves it in the frame too.
	editor.root.dispatchEvent(new window.KeyboardEvent('keydown', {
		key: 'ArrowRight', shiftKey: true, bubbles: true,
	}));
	assert.ok(state.body.includes('\\draw (1.00, 0.00) -- (3.00, 1.00);'),
		`arrow nudge stays in the frame: ${state.body}`);
	editor.destroy();
}

{
	const { editor, state, svg } = makeEditor(EMPTY);
	const router = editor.gestureRouter;
	editor.setTool('path');
	for (const cm of [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }]) {
		router.handlePointerDown(mouse(9, cm, svg));
		router.handlePointerUp(mouse(9, cm, svg));
	}
	editor.root.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
	assert.ok(
		state.body.includes('(0.00, 0.00) -- (1.00, 0.00) -- (1.00, 1.00);'),
		state.body,
	);

	editor.setTool('bezier');
	for (const cm of [{ x: 2, y: 0 }, { x: 3, y: 1 }, { x: 4, y: 0 }]) {
		router.handlePointerDown(mouse(9, cm, svg));
		router.handlePointerUp(mouse(9, cm, svg));
	}
	editor.commitClickDraft(false);
	assert.match(state.body, /controls[^;]*controls/s, 'bezier path with chained segments');

	// Escape cancels a draft without writing.
	const writesBefore = state.applyCalls;
	editor.setTool('path');
	router.handlePointerDown(mouse(9, { x: 5, y: 5 }, svg));
	router.handlePointerUp(mouse(9, { x: 5, y: 5 }, svg));
	editor.root.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
	router.handlePointerDown(mouse(9, { x: 5.5, y: 5 }, svg));
	router.handlePointerUp(mouse(9, { x: 5.5, y: 5 }, svg));
	editor.root.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
	assert.equal(state.applyCalls, writesBefore, 'cancelled drafts must not write');
	editor.destroy();
}

/* --- text node tool -------------------------------------------------------------- */

{
	const { editor, state, svg } = makeEditor(EMPTY);
	const router = editor.gestureRouter;
	editor.setTool('math');
	router.handlePointerDown(mouse(1, { x: 2, y: 1 }, svg));
	router.handlePointerUp(mouse(1, { x: 2, y: 1 }, svg));
	const input = editor.root.querySelector('.luatikz-ve-text-input-field');
	assert.ok(input, 'text input overlay must open');
	input.value = '\\alpha';
	input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
	assert.ok(state.body.includes('\\node at (2.00, 1.00) {$\\alpha$};'), state.body);
	editor.destroy();
}

/* --- touch: pan (finger draw off), pinch zoom, finger draw on --------------------- */

{
	const { editor, state, svg } = makeEditor(EMPTY);
	editor.setTool('line');
	const router = editor.gestureRouter;
	assert.equal(editor.fingerDraw, false, 'finger draw must be off by default');

	// One-finger touch pans and creates nothing.
	const before = editor.currentViewBox;
	router.handlePointerDown(touchAt(10, { x: 0, y: 0 }, svg));
	router.handlePointerMove(touchAt(10, { x: 1, y: 0 }, svg));
	router.handlePointerUp(touchAt(10, { x: 1, y: 0 }, svg));
	assert.equal(state.applyCalls, 0, 'one finger must not draw');
	assert.ok(editor.currentViewBox.x < before.x, 'one finger must pan');

	// Two fingers pinch-zoom.
	const prePinch = editor.currentViewBox;
	router.handlePointerDown(touchAt(11, { x: -1, y: 0 }, svg));
	router.handlePointerDown(touchAt(12, { x: 1, y: 0 }, svg));
	router.handlePointerMove(touchAt(12, { x: 3, y: 0 }, svg));
	router.handlePointerUp(touchAt(11, { x: -1, y: 0 }, svg));
	router.handlePointerUp(touchAt(12, { x: 3, y: 0 }, svg));
	assert.ok(editor.currentViewBox.w < prePinch.w, 'pinch out must zoom in');

	// Finger draw on: one finger draws.
	const toggle = editor.root.querySelector('.luatikz-ve-finger-toggle');
	toggle.dispatchEvent(new window.Event('click', { bubbles: true }));
	assert.equal(editor.fingerDraw, true);
	assert.equal(toggle.getAttribute('aria-pressed'), 'true');
	router.handlePointerDown(touchAt(13, { x: 0, y: 0 }, svg));
	router.handlePointerUp(touchAt(13, { x: 1.5, y: 0 }, svg));
	assert.equal(state.applyCalls, 1, 'finger draw must draw');
	editor.destroy();
}

/* --- stylus draws even with finger draw off; palm ignored -------------------------- */

{
	const { editor, state, svg } = makeEditor(EMPTY);
	editor.setTool('line');
	const router = editor.gestureRouter;
	router.handlePointerDown(penAt(20, { x: 0, y: 0 }, svg), 1000);
	// Palm contact while the pen is down: no pan, no draw.
	const vbDuring = editor.currentViewBox;
	router.handlePointerDown(touchAt(21, { x: 2, y: 2 }, svg), 1050);
	router.handlePointerMove(touchAt(21, { x: 3, y: 2 }, svg));
	assert.deepEqual(editor.currentViewBox, vbDuring, 'palm must not pan');
	router.handlePointerUp(penAt(20, { x: 2, y: 1 }, svg), 1400);
	assert.equal(state.applyCalls, 1, 'pen stroke must commit');
	assert.ok(state.body.includes('\\draw (0.00, 0.00) -- (2.00, 1.00);'), state.body);
	editor.destroy();
}

/* --- unsupported source preserved through edits ------------------------------------ */

{
	const body = [
		'\\begin{tikzpicture}',
		'  % keep me',
		'  \\foreach \\x in {1,...,3} \\draw (\\x,0) circle[radius=2pt];',
		'  \\begin{scope}[cm={1,0,0,1,(0,0)}]',
		'  \\draw (0,1) -- (1,2);',
		'  \\end{scope}',
		'  \\draw (0,0) to[bend left] (2,2);',
		'\\end{tikzpicture}',
	].join('\n');
	const { editor, state, svg } = makeEditor(body);
	editor.renderNow();
	// Locked statements render as ghosts, not editable objects.
	assert.ok(editor.root.querySelector('.luatikz-ve-ghost'), 'locked ghost missing');

	editor.setTool('line');
	const router = editor.gestureRouter;
	router.handlePointerDown(mouse(1, { x: 4, y: 4 }, svg));
	router.handlePointerUp(mouse(1, { x: 5, y: 4 }, svg));
	assert.ok(state.body.includes('\\foreach \\x in {1,...,3} \\draw (\\x,0) circle[radius=2pt];'));
	assert.ok(state.body.includes('\\draw (0,0) to[bend left] (2,2);'));
	assert.ok(state.body.includes('% keep me'));
	assert.ok(state.body.includes('(4.00, 4.00) -- (5.00, 4.00)'));
	editor.destroy();
}

/* --- source panel sync --------------------------------------------------------------- */

{
	const body = '\\begin{tikzpicture}\n\\draw (0,0) -- (1,1);\n\\end{tikzpicture}';
	const { editor, state } = makeEditor(body);
	editor.togglePanel('source', true);
	const textarea = editor.root.querySelector('.luatikz-ve-source-text');
	assert.equal(textarea.value, body);

	// Typing in the panel writes through (debounced) as a minimal diff.
	textarea.value = body.replace('(1,1)', '(2,2)');
	textarea.dispatchEvent(new window.Event('input', { bubbles: true }));
	await new Promise(resolve => setTimeout(resolve, 700));
	assert.ok(state.body.includes('(2,2)'), state.body);
	assert.equal(editor.currentScene.source, state.body, 'scene must follow the panel');

	// External change (e.g. undo in the Markdown editor) refreshes the panel.
	state.body = body;
	editor.syncFromBlock({ source: body, startLine: 0, endLine: 4 });
	assert.equal(textarea.value, body);
	editor.destroy();
}

/* --- source panel: syntax colors + hover/selection tints ------------------------------ */

{
	const body = '\\begin{tikzpicture}\n\\draw (1,1) -- (3,2);\n\\draw (4,-1) circle[radius=0.5cm];\n\\end{tikzpicture}';
	const { editor, svg } = makeEditor(body);
	editor.togglePanel('source', true);
	const pre = editor.root.querySelector('.luatikz-ve-source-highlight');
	assert.ok(pre, 'highlight mirror must exist');
	assert.ok(pre.querySelector('.luatikz-tzk-command'), 'commands must be tinted');
	assert.ok(pre.querySelector('.luatikz-tzk-number'), 'numbers must be tinted');
	// The mirror text matches the textarea text exactly (plus trailing filler).
	const textarea = editor.root.querySelector('.luatikz-ve-source-text');
	assert.equal(pre.textContent.replace(/\n$/, ''), textarea.value);

	// Hovering the line on the canvas tints its statement in the panel.
	editor.setTool('select');
	svg.dispatchEvent(new window.MouseEvent('pointermove', {
		clientX: cmToClient(svg, { x: 2, y: 1.5 }).x,
		clientY: cmToClient(svg, { x: 2, y: 1.5 }).y,
		bubbles: true,
	}));
	const hovered = [...pre.querySelectorAll('.luatikz-tzk-hover')]
		.map(span => span.textContent).join('');
	assert.equal(hovered, '\\draw (1,1) -- (3,2);', 'hover must highlight the exact statement');
	assert.ok(svg.classList.contains('is-hover-object'));

	// Moving to empty canvas clears the tint.
	svg.dispatchEvent(new window.MouseEvent('pointermove', {
		clientX: cmToClient(svg, { x: -4, y: -3 }).x,
		clientY: cmToClient(svg, { x: -4, y: -3 }).y,
		bubbles: true,
	}));
	assert.equal(pre.querySelectorAll('.luatikz-tzk-hover').length, 0);

	// Selecting the circle tints it persistently.
	const router = editor.gestureRouter;
	router.handlePointerDown(mouse(1, { x: 4.5, y: -1 }, svg));
	router.handlePointerUp(mouse(1, { x: 4.5, y: -1 }, svg));
	const selected = [...pre.querySelectorAll('.luatikz-tzk-selected')]
		.map(span => span.textContent).join('');
	assert.equal(selected, '\\draw (4,-1) circle[radius=0.5cm];');
	editor.destroy();
}

/* --- compile results: last-good retained, error surfaced ------------------------------ */

{
	const { editor } = makeEditor(EMPTY);
	const card = editor.root.querySelector('.luatikz-ve-compiled');
	editor.setCompileResult({ ok: true, dataUrl: 'data:image/svg+xml,ok' }, false);
	assert.ok(card.classList.contains('has-output'));
	const img = card.querySelector('img');
	assert.equal(img.getAttribute('src'), 'data:image/svg+xml,ok');

	// While recompiling: indicator on, last-good stays visible.
	editor.setCompileResult(null, true);
	assert.ok(card.classList.contains('is-rendering'));
	assert.equal(img.getAttribute('src'), 'data:image/svg+xml,ok');

	// Failure: error class, last-good image still shown.
	editor.setCompileResult({ ok: false, error: 'Undefined control sequence', userLine: 2 }, false);
	assert.ok(card.classList.contains('has-error'));
	assert.equal(img.getAttribute('src'), 'data:image/svg+xml,ok', 'last good output must remain');
	const diagnostics = editor.root.querySelector('.luatikz-ve-source-diagnostics');
	assert.match(diagnostics.textContent, /Undefined control sequence/);
	editor.destroy();
}

/* --- compiled underlay: real diagram embedded in the canvas --------------------------- */

{
	const { editor, svg } = makeEditor(EMPTY);
	const compiledSvg = [
		'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 90" width="120pt" height="90pt"',
		' data-luatikz-bbox="-10 -20 30 20">',
		'<path fill="rgb(25.1%, 50.2%, 74.9%)" d="M5 80 l2 0"/>',
		'<path fill="rgb(74.9%, 50.2%, 25.1%)" d="M110 5 l2 0"/>',
		'<path d="M0 0 L50 50" stroke="black"/>',
		'</svg>',
	].join('');

	editor.setCompileResult({ ok: true, dataUrl: 'data:x', svgText: compiledSvg }, false);
	const layer = editor.root.querySelector('.luatikz-ve-layer-compiled');
	const nested = layer.querySelector('svg');
	assert.ok(nested, 'compiled SVG must embed into the canvas');
	assert.ok(svg.classList.contains('has-underlay'));
	// 1:1 embed: placed at its own viewBox coordinates in canvas user units.
	assert.equal(nested.getAttribute('x'), '0');
	assert.equal(nested.getAttribute('y'), '0');
	assert.equal(nested.getAttribute('width'), '120');
	assert.equal(nested.getAttribute('height'), '90');

	// Re-setting the same output must not duplicate the embed.
	editor.setCompileResult({ ok: true, dataUrl: 'data:x', svgText: compiledSvg }, false);
	assert.equal(layer.querySelectorAll(':scope > g').length, 1);

	// A failing recompile keeps the last-good underlay on the canvas.
	editor.setCompileResult({ ok: false, error: 'boom' }, false);
	assert.ok(layer.querySelector('svg'), 'underlay must survive a failed compile');
	assert.ok(svg.classList.contains('has-underlay'));
	editor.destroy();
}

// Circuit glyphs are approximations: once the underlay contains their
// statement the wireframe must hide entirely (the grey ghost behind the
// compiled symbol) — but a freshly dropped component stays visible until
// its own compile lands.
{
	const body = [
		'\\begin{tikzpicture}',
		'\\draw (0,0) to[R] (2,0);',
		'\\draw (0,1) -- (2,1);',
		'\\end{tikzpicture}',
	].join('\n');
	const { editor, svg } = makeEditor(body);
	const underlay = version => [
		'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 90" width="120pt" height="90pt"',
		' data-luatikz-bbox="-10 -20 30 20">',
		`<path d="M0 ${version} L50 50" stroke="black"/>`,
		'</svg>',
	].join('');

	editor.setCompileResult({ ok: true, dataUrl: 'data:x', svgText: underlay(0) }, false);
	editor.renderNow();
	const groupFor = id => editor.root.querySelector(`.luatikz-ve-layer-objects [data-luatikz-object-id="${id}"]`)
		?? editor.root.querySelector(`[data-luatikz-object-id="${id}"]`);
	assert.ok(groupFor('p0:s0').classList.contains('luatikz-ve-object-approx'),
		'compiled circuit wireframe must be marked approximate');
	assert.ok(!groupFor('p0:s1').classList.contains('luatikz-ve-object-approx'),
		'plain lines keep the normal dimmed wireframe');

	// Drop a new component: not yet in the underlay → wireframe stays.
	editor.root.querySelector('.luatikz-ve-circuit-btn')
		.dispatchEvent(new window.Event('click', { bubbles: true }));
	editor.root.querySelector('[data-component="capacitor"]')
		.dispatchEvent(new window.Event('click', { bubbles: true }));
	const router = editor.gestureRouter;
	router.handlePointerDown(mouse(1, { x: 1, y: -1 }, svg));
	router.handlePointerUp(mouse(1, { x: 1, y: -1 }, svg));
	editor.renderNow();
	const fresh = editor.currentScene.objects.find(object =>
		object.type === 'path' && object.options.includes('C') === false
		&& editor.currentScene.source.slice(object.span.from, object.span.to).includes('to[C]'))
		?? editor.currentScene.objects[editor.currentScene.objects.length - 1];
	assert.ok(!groupFor(fresh.id).classList.contains('luatikz-ve-object-approx'),
		'freshly placed component keeps its wireframe until its compile lands');

	// The next compile includes it → the wireframe hides.
	editor.setCompileResult({ ok: true, dataUrl: 'data:x', svgText: underlay(1) }, false);
	editor.renderNow();
	assert.ok(groupFor(fresh.id).classList.contains('luatikz-ve-object-approx'),
		'after its compile the approximate wireframe hides');
	editor.destroy();
}

// Output without the calibration bbox (TikZJax on mobile) must NOT embed:
// a 1:1 embed lands at arbitrary coordinates and shows every object twice
// (the iPad "everything I draw is duplicated beside itself" bug).
{
	const { editor, svg } = makeEditor(EMPTY);
	const tikzjaxSvg = [
		'<svg xmlns="http://www.w3.org/2000/svg" viewBox="-72 -72 144 144" width="144" height="144">',
		'<path d="M0 0 L50 50" stroke="black"/>',
		'</svg>',
	].join('');
	editor.setCompileResult({ ok: true, dataUrl: 'data:x', svgText: tikzjaxSvg }, false);
	const layer = editor.root.querySelector('.luatikz-ve-layer-compiled');
	assert.equal(layer.querySelector('svg'), null, 'uncalibratable output must not embed');
	assert.ok(!svg.classList.contains('has-underlay'), 'wireframe stays authoritative');
	editor.destroy();
}

// Marker-calibration math: measured marker centers map onto the bbox corners.
{
	const bbox = { minX: -10, minY: -20, maxX: 30, maxY: 20 };
	const t = underlayCalibrationTransform(bbox, { x: 0, y: 45 }, { x: 20, y: 25 });
	assert.ok(t);
	// min marker → (bbox.minX, -bbox.minY) = (-10, 20)
	assert.ok(Math.abs(t.s * 0 + t.tx - -10) < 1e-9);
	assert.ok(Math.abs(t.s * 45 + t.ty - 20) < 1e-9);
	// max marker → (bbox.maxX, -bbox.maxY) = (30, -20)
	assert.ok(Math.abs(t.s * 20 + t.tx - 30) < 1e-9);
	assert.ok(Math.abs(t.s * 25 + t.ty - -20) < 1e-9);
	// Degenerate measurements refuse instead of exploding.
	assert.equal(underlayCalibrationTransform(bbox, { x: 5, y: 5 }, { x: 5, y: 5 }), null);
}

/* --- undo/redo wiring ------------------------------------------------------------------ */

{
	const { editor, state } = makeEditor(EMPTY);
	editor.root.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true }));
	assert.equal(state.undos, 1);
	editor.root.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'z', ctrlKey: true, shiftKey: true, bubbles: true }));
	assert.equal(state.redos, 1);
	const undoBtn = editor.root.querySelector('.luatikz-ve-undo');
	undoBtn.dispatchEvent(new window.Event('click', { bubbles: true }));
	assert.equal(state.undos, 2);
	editor.destroy();
}

/* --- picture panel: tikzpicture defaults and note alignment ----------------------------- */

{
	const { editor, state } = makeEditor(EMPTY);
	const toggle = editor.root.querySelector('.luatikz-ve-picture-toggle');
	assert.ok(toggle, 'the toolbar must offer the Picture panel');
	assert.equal(editor.picturePanelOpen, false, 'the panel starts closed');
	toggle.dispatchEvent(new window.Event('click', { bubbles: true }));
	assert.equal(editor.picturePanelOpen, true);

	const panel = editor.root.querySelector('.luatikz-ve-picture');
	const selects = [...panel.querySelectorAll('select')];
	const [alignSelect, noteWidthSelect, arrowSelect, widthSelect, fontSelect] = selects;
	assert.equal(selects.length, 5, 'align, width in note, arrow tips, line width, node font');

	// Five alignment stops, including the quarter positions.
	assert.deepEqual(
		[...alignSelect.querySelectorAll('option')].map(option => option.value),
		['left', 'left-center', 'center', 'right-center', 'right'],
	);

	const change = (el, value) => {
		el.value = value;
		el.dispatchEvent(new window.Event('change', { bubbles: true }));
	};

	change(arrowSelect, 'latex');
	assert.ok(state.body.startsWith('\\begin{tikzpicture}[>=latex]'), state.body);

	change(widthSelect, 'thick');
	change(fontSelect, '\\Large');
	assert.ok(
		state.body.startsWith('\\begin{tikzpicture}[>=latex, thick, every node/.style={font=\\Large}]'),
		state.body,
	);

	// The panel reflects what the source says after each write.
	assert.equal(arrowSelect.value, 'latex');
	assert.equal(widthSelect.value, 'thick');
	assert.equal(fontSelect.value, '\\Large');

	// Clearing one option leaves the others alone.
	change(widthSelect, '');
	assert.ok(
		state.body.startsWith('\\begin{tikzpicture}[>=latex, every node/.style={font=\\Large}]'),
		state.body,
	);

	// Alignment is a plugin directive, so it never reaches the compiler.
	change(alignSelect, 'left');
	assert.ok(state.body.startsWith('% align=left\n'), state.body);
	change(alignSelect, 'right-center');
	assert.ok(state.body.startsWith('% align=right-center\n'), state.body);
	assert.equal(
		state.body.split('\n').filter(line => line.startsWith('% align=')).length,
		1,
		'the directive is rewritten, not stacked',
	);

	// Rendered width is the same kind of directive.
	change(noteWidthSelect, '100%');
	assert.ok(state.body.includes('% width=100%'), state.body);
	change(noteWidthSelect, '50%');
	assert.equal(
		state.body.split('\n').filter(line => line.startsWith('% width=')).length,
		1,
		'the width directive is rewritten, not stacked',
	);
	assert.ok(state.body.includes('% width=50%'), state.body);

	// Back to natural size: the directive line goes away entirely.
	change(noteWidthSelect, '');
	assert.ok(!state.body.includes('% width='), state.body);
	assert.ok(state.body.includes('% align=right-center'), 'the other directive survives');

	// Nudge X shifts the diagram away from whatever alignment put it there.
	const nudge = [...panel.querySelectorAll('input[type="number"]')][0];
	change(nudge, '-3');
	assert.ok(state.body.includes('% offset-x=-3em'), state.body);
	change(nudge, '2.5');
	assert.equal(
		state.body.split('\n').filter(line => line.startsWith('% offset-x=')).length,
		1,
		'the nudge directive is rewritten, not stacked',
	);
	change(nudge, '0');
	assert.ok(!state.body.includes('% offset-x='), 'zero removes the directive');
	assert.ok(state.body.includes('% align=right-center'), 'alignment is untouched');
	editor.destroy();
}

{
	// A hand-written width that is not a preset stays selectable.
	const { editor } = makeEditor('% width=420px\n\\begin{tikzpicture}\n\\end{tikzpicture}');
	editor.togglePanel('picture', true);
	const widthSelect = editor.root.querySelectorAll('.luatikz-ve-picture select')[1];
	assert.equal(widthSelect.value, '420px');
	assert.ok(
		[...widthSelect.querySelectorAll('option')].some(option => option.value === '420px'),
		'the source width is offered as an option',
	);
	editor.destroy();
}

{
	// Options the panel does not model survive a write and are surfaced.
	const { editor, state } = makeEditor(
		'\\begin{tikzpicture}[my style, rounded corners]\n\\end{tikzpicture}',
	);
	editor.togglePanel('picture', true);
	const panel = editor.root.querySelector('.luatikz-ve-picture');
	// align, width in note, arrow tips, …
	const arrowSelect = panel.querySelectorAll('select')[2];
	arrowSelect.value = 'Stealth';
	arrowSelect.dispatchEvent(new window.Event('change', { bubbles: true }));
	assert.ok(state.body.includes('my style, rounded corners'), state.body);
	assert.ok(state.body.includes('>={Stealth}'), state.body);
	assert.ok(
		panel.querySelector('.luatikz-ve-picture-extra code').textContent.includes('my style'),
		'unmodelled options are shown, not silently carried',
	);
	editor.destroy();
}

/* --- \shade / \shadedraw / \pattern ----------------------------------------- */

{
	const { editor, state } = makeEditor([
		'\\begin{tikzpicture}',
		'  \\shade (0,0) rectangle (2,1);',
		'\\end{tikzpicture}',
	].join('\n'));
	editor.togglePanel('props', true);
	const panel = editor.root.querySelector('.luatikz-ve-props');
	const fillStyle = panel.querySelector('select');
	const object = editor.scene.objects[0];
	assert.equal(object.type, 'path', 'no longer source-only');
	editor.setSelection([object.id]);

	// The panel reads the gradient the command implies, rather than showing
	// "Solid" for something that is plainly shaded.
	assert.equal(fillStyle.value, 'vertical');
	assert.ok(
		!editor.root.querySelector('.luatikz-ve-props-scope').textContent.includes('Source-only'),
	);

	// Switching to a solid fill rewrites the command, because the gradient
	// lives in the command name and an option cannot cancel it.
	fillStyle.value = 'solid';
	fillStyle.dispatchEvent(new window.Event('change', { bubbles: true }));
	assert.ok(state.body.includes('\\fill (0,0) rectangle (2,1);'), state.body);
	assert.ok(!state.body.includes('\\shade'), state.body);

	// It moves like any other path, coordinates and all.
	editor.setSelection([editor.scene.objects[0].id]);
	editor.root.dispatchEvent(new window.KeyboardEvent('keydown', {
		key: 'ArrowRight', shiftKey: true, bubbles: true,
	}));
	assert.ok(/\\fill \(1\.00, 0\.00\) rectangle \(3\.00, 1\.00\)/.test(state.body), state.body);
	editor.destroy();
}

{
	// A shadedraw keeps its outline when the gradient goes, and an explicit
	// option still wins over the implied one.
	const { editor, state } = makeEditor([
		'\\begin{tikzpicture}',
		'  \\shadedraw[left color=blue, right color=white] (0,0) rectangle (2,1);',
		'\\end{tikzpicture}',
	].join('\n'));
	editor.togglePanel('props', true);
	const fillStyle = editor.root.querySelector('.luatikz-ve-props select');
	editor.setSelection([editor.scene.objects[0].id]);
	assert.equal(fillStyle.value, 'horizontal', 'the written option wins');

	fillStyle.value = 'solid';
	fillStyle.dispatchEvent(new window.Event('change', { bubbles: true }));
	assert.ok(state.body.includes('\\filldraw'), state.body);
	assert.ok(!state.body.includes('left color'), state.body);
	editor.destroy();
}

/* --- keyboard selection ----------------------------------------------------- */

{
	// Without this the canvas needs a pointer: arrow-nudge, delete, style and
	// arrange all act on a selection that only a click could make.
	const { editor } = makeEditor([
		'\\begin{tikzpicture}',
		'  \\draw (0,0) -- (1,0);',
		'  \\draw (0,1) -- (1,1);',
		'  \\draw (0,2) -- (1,2);',
		'\\end{tikzpicture}',
	].join('\n'));
	const ids = editor.scene.objects.map(object => object.id);
	const tab = (shift = false) => {
		const event = new window.KeyboardEvent('keydown', {
			key: 'Tab', shiftKey: shift, bubbles: true, cancelable: true,
		});
		editor.root.dispatchEvent(event);
		return event.defaultPrevented;
	};

	// Tab from nothing selected takes the first object, then walks forward.
	assert.equal(tab(), true);
	assert.deepEqual([...editor.selection], [ids[0]]);
	tab();
	assert.deepEqual([...editor.selection], [ids[1]]);
	tab();
	assert.deepEqual([...editor.selection], [ids[2]]);

	// Past the end it falls through instead of trapping the keyboard on the
	// canvas, and leaves the selection alone.
	assert.equal(tab(), false, 'Tab past the last object must not be swallowed');
	assert.deepEqual([...editor.selection], [ids[2]]);

	// Shift+Tab walks back, and falls through before the first.
	assert.equal(tab(true), true);
	assert.deepEqual([...editor.selection], [ids[1]]);
	tab(true);
	assert.deepEqual([...editor.selection], [ids[0]]);
	assert.equal(tab(true), false);

	// A multi-selection restarts from one end rather than guessing a "next".
	editor.setSelection(ids);
	tab();
	assert.deepEqual([...editor.selection], [ids[0]]);
	editor.setSelection(ids);
	tab(true);
	assert.deepEqual([...editor.selection], [ids[2]]);
	editor.destroy();
}

{
	// Tabbing to an off-screen object pans to it — and only pans: changing
	// the zoom as a side effect of moving the selection is disorienting.
	const { editor } = makeEditor([
		'\\begin{tikzpicture}',
		'  \\draw (0,0) -- (1,0);',
		'  \\draw (40,0) -- (41,0);',
		'\\end{tikzpicture}',
	].join('\n'));
	const tab = () => editor.root.dispatchEvent(new window.KeyboardEvent('keydown', {
		key: 'Tab', bubbles: true, cancelable: true,
	}));
	// Start zoomed in on the origin so the far object is well outside.
	editor.viewBox = { x: -100, y: -70, w: 200, h: 140 };
	const before = { ...editor.viewBox };
	tab();
	tab();
	assert.equal(editor.viewBox.w, before.w, 'reveal must not zoom');
	assert.equal(editor.viewBox.h, before.h);
	assert.ok(editor.viewBox.x > before.x, 'the view followed the selection');
	// The object is inside the view now.
	const bounds = resolveObjectGeometry(
		editor.scene.objects[1], editor.scene.pictures[0],
	).bounds;
	assert.ok(bounds.maxX * PT_PER_CM <= editor.viewBox.x + editor.viewBox.w + 1e-6);
	assert.ok(bounds.minX * PT_PER_CM >= editor.viewBox.x - 1e-6);
	editor.destroy();
}

{
	// Tab inside a panel field is the field's own: it must move focus, not
	// the selection.
	const { editor } = makeEditor('\\begin{tikzpicture}\n  \\draw (0,0) -- (1,0);\n\\end{tikzpicture}');
	editor.togglePanel('source', true);
	const textarea = editor.root.querySelector('.luatikz-ve-source-text');
	const event = new window.KeyboardEvent('keydown', {
		key: 'Tab', bubbles: true, cancelable: true,
	});
	textarea.dispatchEvent(event);
	assert.equal(event.defaultPrevented, false);
	assert.equal(editor.selection.size, 0);
	editor.destroy();
}

/* --- arrange: z-order, align, distribute ------------------------------------ */

{
	// Z-order is statement order, so "to front" moves the whole line.
	const { editor, state } = makeEditor([
		'\\begin{tikzpicture}',
		'  \\draw (0,0) rectangle (3,2);',
		'  \\draw (1,0) -- (1,2);',
		'\\end{tikzpicture}',
	].join('\n'));
	const [rect, wire] = editor.scene.objects;
	editor.setSelection([rect.id]);
	editor.reorderSelection('front');
	assert.deepEqual(state.body.split('\n').slice(1, 3), [
		'  \\draw (1,0) -- (1,2);',
		'  \\draw (0,0) rectangle (3,2);',
	], state.body);
	// The moved object stays selected so a second press is possible.
	assert.equal(editor.selection.size, 1);

	// Already at the front: no write, no compile.
	const writes = state.applyCalls;
	editor.reorderSelection('front');
	assert.equal(state.applyCalls, writes, 'a no-op reorder must not touch the fence');

	// And back again.
	editor.setSelection([editor.scene.objects[1].id]);
	editor.reorderSelection('back');
	assert.deepEqual(state.body.split('\n').slice(1, 3), [
		'  \\draw (0,0) rectangle (3,2);',
		'  \\draw (1,0) -- (1,2);',
	], state.body);
	void wire;
	editor.destroy();
}

{
	// Z-order lives in the toolbar's Order menu now — it is a thing you do
	// to a shape that has just vanished under another, not a property of it
	// to go hunting for behind the Style toggle.
	const { editor, state } = makeEditor([
		'\\begin{tikzpicture}',
		'  \\draw (0,0) -- (1,0);',
		'  \\draw (0,1) -- (1,1);',
		'\\end{tikzpicture}',
	].join('\n'));
	assert.equal(editor.root.querySelector('.luatikz-ve-arrange-btn'), null,
		'the Style panel no longer carries an Arrange block');
	const orderBtn = editor.root.querySelector('.luatikz-ve-order-btn');
	assert.ok(orderBtn, 'Order menu button in the toolbar');
	assert.equal(orderBtn.getAttribute('aria-expanded'), 'false');
	orderBtn.dispatchEvent(new window.Event('click', { bubbles: true }));
	assert.equal(orderBtn.getAttribute('aria-expanded'), 'true', 'the menu opens');
	const items = [...editor.root.querySelectorAll('.luatikz-ve-order-menu .luatikz-ve-shape-item')];
	assert.deepEqual(items.map(item => item.textContent), ['Bring to front', 'Send to back']);

	editor.setSelection([editor.scene.objects[0].id]);
	items[0].dispatchEvent(new window.Event('click', { bubbles: true }));
	assert.ok(state.body.indexOf('(0,1) -- (1,1)') < state.body.indexOf('(0,0) -- (1,0)'), state.body);
	assert.equal(orderBtn.getAttribute('aria-expanded'), 'false', 'and closes after picking');

	// The keyboard still reaches it without opening anything.
	editor.setSelection([editor.scene.objects[1].id]);
	editor.root.dispatchEvent(new window.KeyboardEvent('keydown', {
		key: '[', metaKey: true, bubbles: true,
	}));
	assert.ok(state.body.indexOf('(0,0) -- (1,0)') < state.body.indexOf('(0,1) -- (1,1)'), state.body);
	editor.destroy();
}

/* --- tool groups: line/dot/arc and arrow/arc ---------------------------------------- */

{
	const { editor, state, svg } = makeEditor(EMPTY);
	const router = editor.gestureRouter;

	// Line and Arrow are menu buttons now, each with its own variants.
	const lineMenu = editor.root.querySelector('[data-tool-group="line"]')
		.parentElement.parentElement.querySelector('.luatikz-ve-group-menu');
	assert.ok(lineMenu, 'the Line group has a menu');
	const groupTools = [...editor.root.querySelectorAll('.luatikz-ve-group-menu')]
		.map(menu => [...menu.querySelectorAll('.luatikz-ve-shape-item')]
			.map(item => item.dataset.tool));
	assert.deepEqual(groupTools, [
		['line', 'dot', 'arc-line'],
		['arrow', 'double-arrow', 'arc-arrow'],
		['plot', 'axes'],
	], 'Line, Arrow and Plot each expand into their own variants');

	// The group button opens its menu, and only its own.
	const lineBtn = editor.root.querySelector('[data-tool-group="line"]');
	const arrowBtn = editor.root.querySelector('[data-tool-group="arrow"]');
	lineBtn.dispatchEvent(new window.Event('click', { bubbles: true }));
	assert.equal(lineBtn.getAttribute('aria-expanded'), 'true', 'Line menu opens');
	arrowBtn.dispatchEvent(new window.Event('click', { bubbles: true }));
	assert.equal(lineBtn.getAttribute('aria-expanded'), 'false', 'only one menu at a time');
	assert.equal(arrowBtn.getAttribute('aria-expanded'), 'true');

	// Picking a variant arms it and closes the menu.
	editor.root.querySelector('.luatikz-ve-group-menu [data-tool="arc-arrow"]')
		.dispatchEvent(new window.Event('click', { bubbles: true }));
	assert.equal(editor.tool, 'arc-arrow');
	assert.equal(arrowBtn.getAttribute('aria-expanded'), 'false', 'menu closes after picking');
	assert.equal(arrowBtn.getAttribute('aria-pressed'), 'true', 'the group button stays lit');

	// An arc takes three clicks: start, end, and a point it passes through.
	// A drag could only ever say where the curve ends, never which side it
	// bulges to — so the bend used to be a number typed in the Style panel.
	const click = (id, at) => {
		router.handlePointerDown(mouse(id, at, svg));
		router.handlePointerUp(mouse(id, at, svg));
	};
	click(1, { x: 0, y: 0 });
	assert.equal(state.body, EMPTY, 'one click writes nothing');
	click(2, { x: 2, y: 0 });
	assert.equal(state.body, EMPTY, 'two clicks write nothing either');

	// The curve is previewed while it is being placed, not after: the whole
	// point of a third click is seeing where it puts the bulge.
	svg.dispatchEvent(new window.MouseEvent('pointermove', {
		clientX: cmToClient(svg, { x: 1, y: 1 }).x,
		clientY: cmToClient(svg, { x: 1, y: 1 }).y,
		bubbles: true,
	}));
	editor.renderNow();
	const draftPath = editor.root.querySelector('.luatikz-ve-layer-draft path[d*="C"]');
	assert.ok(draftPath, 'the arc itself is previewed, as a curve');

	click(3, { x: 1, y: 1 });
	assert.ok(state.body.includes('to[bend left=90] (2.00, 0.00)'),
		`a point one chord-half above the middle is a semicircle: ${state.body}`);
	assert.ok(state.body.includes('[->]'), `arc arrow keeps its head: ${state.body}`);

	// Clicking through the other side bends the other way.
	click(4, { x: 0, y: 2 });
	click(5, { x: 2, y: 2 });
	click(6, { x: 1, y: 1 });
	assert.ok(state.body.includes('to[bend right=90] (2.00, 2.00)'),
		`through below the chord bends right: ${state.body}`);

	// And the bend is offered as a number straight after, pre-filled with
	// what was drawn, so dismissing it changes nothing.
	const bendField = editor.root.querySelector('.luatikz-ve-bend-input input');
	assert.ok(bendField, 'the bend prompt opens after the arc is drawn');
	assert.equal(bendField.value, '-90', 'pre-filled with the drawn bend');
	assert.equal(propsControlByLabel(editor, 'Arc bend (°)'), null,
		'and no longer sits in the Style panel');
	bendField.value = '30';
	bendField.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
	assert.ok(state.body.includes('to[bend left=30] (2.00, 2.00)'),
		`the prompt rewrites the bend: ${state.body}`);
	assert.equal(editor.root.querySelector('.luatikz-ve-bend-input'), null, 'the prompt closes');

	// The double arrow is a tool, not a panel setting.
	editor.root.querySelector('.luatikz-ve-group-menu [data-tool="double-arrow"]')
		.dispatchEvent(new window.Event('click', { bubbles: true }));
	router.handlePointerDown(mouse(7, { x: 0, y: -2 }, svg));
	router.handlePointerMove(mouse(7, { x: 2, y: -2 }, svg));
	router.handlePointerUp(mouse(7, { x: 2, y: -2 }, svg));
	assert.ok(state.body.includes('\\draw[<->] (0.00, -2.00) -- (2.00, -2.00);'),
		`double arrow: ${state.body}`);

	// The tip shape still comes from the panel, and still only applies to
	// something that has a head.
	const tipSelect = propsControlByLabel(editor, 'Arrow tip');
	tipSelect.value = 'Stealth';
	tipSelect.dispatchEvent(new window.Event('change', { bubbles: true }));
	assert.ok(state.body.includes('{Stealth}-{Stealth}'), `tip applied: ${state.body}`);

	// The dot tool drops a junction node on a single click.
	editor.root.querySelector('.luatikz-ve-group-menu [data-tool="dot"]')
		.dispatchEvent(new window.Event('click', { bubbles: true }));
	assert.equal(editor.tool, 'dot');
	router.handlePointerDown(mouse(2, { x: 3, y: 3 }, svg));
	router.handlePointerUp(mouse(2, { x: 3, y: 3 }, svg));
	assert.match(state.body, /\\node\[[^\]]*circ[^\]]*\] \(\w+\) at \(3\.00, 3\.00\) \{\};/,
		`dot placed as a circuitikz junction: ${state.body}`);
	editor.destroy();
}

/* --- the Plot group: a function, and the axes to draw it against ------------------- */

{
	const { editor, state, svg } = makeEditor(EMPTY);
	const router = editor.gestureRouter;
	// Axes were the one part of a plot you had to leave the editor to type.
	const plotBtn = editor.root.querySelector('[data-tool-group="plot"]');
	assert.ok(plotBtn, 'the Function button is a menu now');
	plotBtn.dispatchEvent(new window.Event('click', { bubbles: true }));
	editor.root.querySelector('.luatikz-ve-group-menu [data-tool="axes"]')
		.dispatchEvent(new window.Event('click', { bubbles: true }));
	assert.equal(editor.tool, 'axes');

	// Drag from the origin to the far corner. Each axis reaches back past
	// the origin by a stub, so the pair crosses instead of meeting in an L.
	router.handlePointerDown(mouse(1, { x: 1, y: 1 }, svg));
	router.handlePointerMove(mouse(1, { x: 5, y: 4 }, svg));
	// The preview shows both arrows before the drag is released.
	editor.renderNow();
	assert.equal(editor.root.querySelectorAll('.luatikz-ve-layer-draft line').length, 2,
		'both axes are previewed');
	router.handlePointerUp(mouse(1, { x: 5, y: 4 }, svg));
	assert.ok(state.body.includes('\\draw[->] (0.60, 1.00) -- (5.00, 1.00) node[right] {$x$};'),
		`x axis: ${state.body}`);
	assert.ok(state.body.includes('\\draw[->] (1.00, 0.60) -- (1.00, 4.00) node[above] {$y$};'),
		`y axis: ${state.body}`);
	// Two ordinary statements, editable like any other line — not a
	// pgfplots environment the editor could only ghost.
	assert.equal(editor.currentScene.objects.length, 2);
	assert.equal(editor.currentScene.objects.filter(object => object.type === 'locked').length, 0,
		'axes stay draggable');

	// Dragging the other way flips both the direction and the labels.
	router.handlePointerDown(mouse(2, { x: 1, y: -2 }, svg));
	router.handlePointerMove(mouse(2, { x: -2, y: -5 }, svg));
	router.handlePointerUp(mouse(2, { x: -2, y: -5 }, svg));
	assert.ok(state.body.includes('node[left] {$x$}'), `x label follows the drag: ${state.body}`);
	assert.ok(state.body.includes('node[below] {$y$}'), `y label follows the drag: ${state.body}`);

	// A flat drag has no second axis to draw, so it writes nothing.
	const before = state.body;
	router.handlePointerDown(mouse(3, { x: 0, y: -8 }, svg));
	router.handlePointerMove(mouse(3, { x: 4, y: -8 }, svg));
	router.handlePointerUp(mouse(3, { x: 4, y: -8 }, svg));
	assert.equal(state.body, before, 'a flat drag is not a pair of axes');

	// Function is still the other half of the menu, and still a click.
	editor.root.querySelector('.luatikz-ve-group-menu [data-tool="plot"]')
		.dispatchEvent(new window.Event('click', { bubbles: true }));
	assert.equal(editor.tool, 'plot');
	router.handlePointerDown(mouse(4, { x: 2, y: 2 }, svg));
	router.handlePointerUp(mouse(4, { x: 2, y: 2 }, svg));
	assert.ok(editor.root.querySelector('.luatikz-ve-plot-input'), 'the function prompt opens');
	editor.destroy();
}

/* --- a new object starts from a style that suits it -------------------------------- */

{
	// Draw an arrow, then drop a resistor: the resistor came out with an
	// arrowhead on one lead, because the panel's defaults were one set of
	// options handed to every tool regardless of what it was drawing.
	const { editor, state, svg } = makeEditor(EMPTY);
	const router = editor.gestureRouter;
	editor.setTool('arrow');
	router.handlePointerDown(mouse(1, { x: 0, y: 0 }, svg));
	router.handlePointerMove(mouse(1, { x: 2, y: 0 }, svg));
	router.handlePointerUp(mouse(1, { x: 2, y: 0 }, svg));
	assert.ok(state.body.includes('\\draw[->] (0.00, 0.00) -- (2.00, 0.00);'), state.body);

	// A fill picked for a shape must not ride along either.
	editor.setSelection([]);
	editor.root.querySelectorAll('.luatikz-ve-props-colorrow')[1]
		.querySelector('.luatikz-ve-swatch[data-color="red"]')
		.dispatchEvent(new window.Event('click', { bubbles: true }));

	editor.root.querySelector('.luatikz-ve-circuit-btn')
		.dispatchEvent(new window.Event('click', { bubbles: true }));
	editor.root.querySelector('[data-component="resistor"]')
		.dispatchEvent(new window.Event('click', { bubbles: true }));
	router.handlePointerDown(mouse(2, { x: 1, y: -2 }, svg));
	router.handlePointerUp(mouse(2, { x: 1, y: -2 }, svg));
	const resistor = state.body.split('\n').find(line => line.includes('to[R]'));
	assert.ok(resistor, state.body);
	assert.ok(!resistor.includes('->'), `a resistor has no arrowhead: ${resistor}`);
	assert.ok(!resistor.includes('fill='), `and no fill: ${resistor}`);

	// A plain line drawn afterwards has no head either.
	editor.setTool('line');
	router.handlePointerDown(mouse(3, { x: 0, y: -4 }, svg));
	router.handlePointerMove(mouse(3, { x: 2, y: -4 }, svg));
	router.handlePointerUp(mouse(3, { x: 2, y: -4 }, svg));
	assert.ok(state.body.includes('\\draw (0.00, -4.00) -- (2.00, -4.00);'),
		`a line is a line: ${state.body}`);

	// The stroke color, which does belong to everything, still carries.
	editor.setSelection([]);
	editor.root.querySelector('.luatikz-ve-props-colorrow .luatikz-ve-swatch[data-color="blue"]')
		.dispatchEvent(new window.Event('click', { bubbles: true }));
	router.handlePointerDown(mouse(4, { x: 0, y: -6 }, svg));
	router.handlePointerMove(mouse(4, { x: 2, y: -6 }, svg));
	router.handlePointerUp(mouse(4, { x: 2, y: -6 }, svg));
	assert.ok(state.body.includes('\\draw[blue] (0.00, -6.00) -- (2.00, -6.00);'),
		`the color is still a default: ${state.body}`);
	editor.destroy();
}

/* --- Style panel layout ------------------------------------------------------------- */

{
	const { editor, svg } = makeEditor('\\begin{tikzpicture}\n\\draw (0,0) -- (2,0);\n\\end{tikzpicture}');
	const rows = [...editor.root.querySelectorAll('.luatikz-ve-props-row')]
		.map(row => row.querySelector('.luatikz-ve-props-label')?.textContent ?? '');
	// Each opacity slider sits under the color it fades, below that color's
	// Shade row — not parked among the line options.
	assert.deepEqual(rows.slice(0, 6),
		['Stroke', 'Shade', 'Opacity', 'Fill', 'Shade', 'Opacity'],
		rows.join(' | '));
	// On screen it reads "Opacity" under its color; a screen reader still
	// gets told which one it is.
	assert.deepEqual(
		[...editor.root.querySelectorAll('.luatikz-ve-props-opacity')]
			.map(input => input.getAttribute('aria-label')),
		['Stroke opacity', 'Fill opacity'],
	);

	// Nothing selected says nothing: the panel is plainly the defaults.
	const scope = editor.root.querySelector('.luatikz-ve-props-scope');
	assert.equal(scope.textContent, '', 'no running commentary on an empty selection');
	assert.ok(scope.classList.contains('luatikz-ve-hidden'), 'and no empty gap either');
	const router = editor.gestureRouter;
	router.handlePointerDown(mouse(1, { x: 1, y: 0 }, svg));
	router.handlePointerUp(mouse(1, { x: 1, y: 0 }, svg));
	assert.equal(scope.textContent, 'Editing 1 selected object.');
	editor.destroy();
}

/* --- the resistor zigzag is thinner than its leads --------------------------------- */

{
	// circuitikz draws bipole shapes at twice the path's line width
	// (`bipoles/thickness`), which made the zigzag heavier than the wires
	// running into it. The per-class override thins the zigzag alone — the
	// leads keep the path's own width, which is what the user wants.
	const { editor, state, svg } = makeEditor(EMPTY);
	const router = editor.gestureRouter;
	editor.root.querySelector('.luatikz-ve-circuit-btn')
		.dispatchEvent(new window.Event('click', { bubbles: true }));
	editor.root.querySelector('[data-component="resistor"]')
		.dispatchEvent(new window.Event('click', { bubbles: true }));
	router.handlePointerDown(mouse(1, { x: 0, y: 0 }, svg));
	router.handlePointerUp(mouse(1, { x: 2, y: 0 }, svg));
	assert.ok(state.body.includes('\\ctikzset{resistors/thickness=1}'),
		`resistor thickness pinned: ${state.body}`);
	assert.ok(
		state.body.indexOf('\\ctikzset{resistors/thickness=1}')
			< state.body.indexOf('\\begin{tikzpicture}'),
		'the setting sits above the picture',
	);
	// Once per fence, however many resistors land.
	router.handlePointerDown(mouse(2, { x: 0, y: -1 }, svg));
	router.handlePointerUp(mouse(2, { x: 2, y: -1 }, svg));
	assert.equal(state.body.match(/resistors\/thickness/g).length, 1,
		'inserted once, not once per component');
	// Nothing global: the other bipoles keep their stock proportions.
	assert.ok(!state.body.includes('bipoles/thickness'),
		`no global thickness override: ${state.body}`);
	editor.destroy();
}

/* --- separate stroke and fill opacity ----------------------------------------------- */

{
	const body = '\\begin{tikzpicture}\n\\filldraw[fill=red] (0,0) circle[radius=1cm];\n\\end{tikzpicture}';
	const { editor, state, svg } = makeEditor(body);
	const router = editor.gestureRouter;
	router.handlePointerDown(mouse(1, { x: 0, y: 0 }, svg));
	router.handlePointerUp(mouse(1, { x: 0, y: 0 }, svg));

	// Fading the fill must leave the outline alone — a single `opacity` key
	// dimmed both, which is never what a filled shape with a border wants.
	const fillOpacity = editor.propsControls.fillOpacity;
	assert.ok(fillOpacity, 'the panel has a fill-opacity slider');
	fillOpacity.value = '0.3';
	fillOpacity.dispatchEvent(new window.Event('change', { bubbles: true }));
	assert.ok(state.body.includes('fill opacity=0.3'), `fill faded: ${state.body}`);
	assert.ok(!/(^|[^a-z ])opacity=/.test(state.body), `outline untouched: ${state.body}`);

	const strokeOpacity = editor.propsControls.strokeOpacity;
	assert.ok(strokeOpacity, 'the panel has a stroke-opacity slider');
	strokeOpacity.value = '0.6';
	strokeOpacity.dispatchEvent(new window.Event('change', { bubbles: true }));
	assert.ok(state.body.includes('draw opacity=0.6'), `outline faded: ${state.body}`);
	assert.ok(state.body.includes('fill opacity=0.3'), `fill kept: ${state.body}`);

	// And the two sliders read back apart on the next sync.
	editor.setSelection([editor.scene.objects[0].id]);
	assert.equal(editor.propsControls.fillOpacity.value, '0.3');
	assert.equal(editor.propsControls.strokeOpacity.value, '0.6');
	editor.destroy();
}

/* --- the Style panel's inline color picker ------------------------------------------ */

{
	const body = '\\begin{tikzpicture}\n\\draw (1,1) -- (3,2);\n\\end{tikzpicture}';
	const { editor, state, svg } = makeEditor(body);
	const router = editor.gestureRouter;
	router.handlePointerDown(mouse(1, { x: 2, y: 1.5 }, svg));
	router.handlePointerUp(mouse(1, { x: 2, y: 1.5 }, svg));

	// Sixteen wells, eight to a row, with the picker above them — not the
	// three stacked bands and an OS color window it used to be.
	const strokeRow = editor.root.querySelector('.luatikz-ve-props-colorrow');
	assert.equal(
		strokeRow.querySelectorAll('.luatikz-ve-swatches-palette .luatikz-ve-swatch').length,
		16,
		'sixteen swatches',
	);
	assert.equal(
		strokeRow.querySelectorAll('input[type=color]').length, 0,
		'no OS color input on the stroke row',
	);
	assert.ok(strokeRow.querySelector('.luatikz-ve-colorpicker-area'), 'the picker is inline');

	// The hex field writes an exact color, declared in the fence.
	const hue = strokeRow.querySelector('.luatikz-ve-colorpicker-hue');
	const hex = strokeRow.querySelector('.luatikz-ve-colorpicker-hex');
	hex.value = '#123456';
	hex.dispatchEvent(new window.Event('change', { bubbles: true }));
	assert.ok(state.body.includes('\\definecolor{luatikzC123456}{HTML}{123456}'),
		`exact color declared: ${state.body}`);
	assert.equal(hue.value, '210', 'the hue slider follows the picked color');

	// A color that IS a base xcolor name is written as that name, with no
	// declaration — the picker reaches those too.
	hex.value = '#00ff00';
	hex.dispatchEvent(new window.Event('change', { bubbles: true }));
	assert.ok(state.body.includes('\\draw[green]'), `base name used: ${state.body}`);
	assert.ok(!state.body.includes('\\definecolor{green}'), state.body);

	// The hue slider is a real control of its own: a release writes the
	// color under the square's current saturation and brightness.
	hue.value = '240';
	hue.dispatchEvent(new window.Event('change', { bubbles: true }));
	assert.ok(state.body.includes('\\draw[blue]'), `hue slider writes: ${state.body}`);

	// A swatch moves the picker with it, so the next drag starts from there.
	strokeRow.querySelector('.luatikz-ve-swatch[data-color="luatikzBlue"]')
		.dispatchEvent(new window.Event('click', { bubbles: true }));
	assert.equal(hex.value.toUpperCase(), '#0072B2', 'the picker follows the swatch');
	assert.ok(state.body.includes('luatikzBlue]'), state.body);

	// A malformed hex is refused, not written.
	const before = state.body;
	hex.value = 'nonsense';
	hex.dispatchEvent(new window.Event('change', { bubbles: true }));
	assert.equal(state.body, before, 'a bad hex changes nothing');
	assert.equal(hex.value.toUpperCase(), '#0072B2', 'and the field snaps back');
	editor.destroy();
}

/* --- Hebrew: \he{} must wrap the phrase, not the letters ---------------------------- */

{
	const { editor, state, svg } = makeEditor(EMPTY);
	const router = editor.gestureRouter;
	let at = 0;
	const typeNode = text => {
		at += 1;
		editor.setTool('text');
		const point = { x: at, y: at };
		router.handlePointerDown(mouse(20 + at, point, svg));
		router.handlePointerUp(mouse(20 + at, point, svg));
		const input = editor.root.querySelector('.luatikz-ve-text-input-field');
		input.value = text;
		input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
	};

	// Trailing punctuation belongs inside the wrapper: left outside, the
	// colon renders on the wrong side of a right-to-left phrase.
	typeNode('מעגל:');
	assert.ok(state.body.includes('{\\he{מעגל:}}'), `punctuation inside: ${state.body}`);

	// Parentheses are not a reason to break the phrase in three.
	typeNode('מעגל (טבעת)');
	assert.ok(state.body.includes('{\\he{מעגל (טבעת)}}'), `brackets inside: ${state.body}`);

	// A leading bracket is pulled in too.
	typeNode('(מעגל)');
	assert.ok(state.body.includes('{\\he{(מעגל)}}'), `leading bracket inside: ${state.body}`);

	// Latin either side still stays out of the wrapper.
	typeNode('resistor מעגל');
	assert.ok(state.body.includes('{resistor \\he{מעגל}}'), `latin stays out: ${state.body}`);

	// And a formula in the middle is not swallowed by the phrase.
	typeNode('V = 5');
	assert.ok(state.body.includes('{V = 5}'), `no wrapper at all: ${state.body}`);
	editor.destroy();
}

/* --- a small shape inside a big one stays visible ----------------------------------- */

{
	// The user's case: a small circle inside a big one. Darkening the big
	// circle's fill paints over the small one, because z-order in TikZ is
	// statement order and the big circle is written second. Bringing the
	// small one to the front has to move its statement, not its coordinates.
	const body = [
		'\\begin{tikzpicture}',
		'\\filldraw[fill=yellow] (0,0) circle[radius=0.5cm];',
		'\\filldraw[fill=blue] (0,0) circle[radius=2cm];',
		'\\end{tikzpicture}',
	].join('\n');
	const { editor, state, svg } = makeEditor(body);
	const router = editor.gestureRouter;
	editor.setTool('select');
	// Tapping inside the small circle picks one of the two; tapping again
	// cycles to the other, which is how the inner shape is reachable at all.
	const spot = { x: 0.3, y: 0.1 };
	const statementOf = id => {
		const object = editor.currentScene.objects.find(o => o.id === id);
		return editor.scene.source.slice(object.span.from, object.span.to);
	};
	router.handlePointerDown(mouse(1, spot, svg));
	router.handlePointerUp(mouse(1, spot, svg));
	if (!statementOf(editor.selectionIds[0]).includes('0.5cm')) {
		router.handlePointerDown(mouse(2, spot, svg));
		router.handlePointerUp(mouse(2, spot, svg));
	}
	assert.ok(statementOf(editor.selectionIds[0]).includes('0.5cm'),
		'the inner circle is reachable by tapping the same spot twice');
	// Selecting is not an edit: a tap that lands on a handle and never moves
	// used to rewrite the coordinate in the editor's own format — the same
	// point, spelled differently — dirtying the fence for nothing.
	assert.equal(state.body, body, 'selecting must not touch the source');
	assert.equal(state.applyCalls, 0, 'and must not spend an undo step');

	editor.root.dispatchEvent(new window.KeyboardEvent('keydown', {
		key: ']', metaKey: true, bubbles: true,
	}));
	assert.ok(state.body.indexOf('radius=2cm') < state.body.indexOf('radius=0.5cm'),
		`the small circle is drawn last: ${state.body}`);
	// The statements themselves are untouched — only their order changed.
	assert.ok(state.body.includes('\\filldraw[fill=yellow] (0,0) circle[radius=0.5cm];'), state.body);
	assert.ok(state.body.includes('\\filldraw[fill=blue] (0,0) circle[radius=2cm];'), state.body);
	editor.destroy();
}

/* --- Done button and cleanup ------------------------------------------------------------ */

{
	const { editor, state, svg, container } = makeEditor(EMPTY);
	const done = editor.root.querySelector('.luatikz-ve-done');
	done.dispatchEvent(new window.Event('click', { bubbles: true }));
	assert.equal(state.exits, 1);

	// Destroy detaches the DOM and disables all listeners and gestures.
	const router = editor.gestureRouter;
	router.handlePointerDown(mouse(1, { x: 0, y: 0 }, svg));
	editor.destroy();
	assert.equal(container.querySelector('.luatikz-visual-editor'), null, 'root must be removed');
	assert.equal(router.mode, 'idle', 'destroy must cancel active gestures');
	const writes = state.applyCalls;
	router.handlePointerUp(mouse(1, { x: 2, y: 0 }, svg));
	assert.equal(state.applyCalls, writes, 'no writes after destroy');
	editor.destroy(); // Second destroy is a no-op, not a crash.
}

console.log('visual-editor-dom: ok');
