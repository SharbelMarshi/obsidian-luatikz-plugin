/**
 * TikZ/xcolor color handling shared by the visual editor's canvas renderer
 * and its style panel.
 *
 * Two families of expressions are supported:
 * - named colors and `!` mixes (`red`, `blue!30`, `red!50!blue`) — also what
 *   the custom color picker writes, via a nearest-mix search, and
 * - inline xcolor RGB values in the `{rgb,255:red,R;green,G;blue,B}` form
 *   (parsed for backward compatibility; never written anymore).
 */

import {
	declarableColor,
	declarableColorsIn,
	defineColorLine,
	normalizeHex,
	paletteColorByHex,
	parseDefineColors,
} from './colorPalette';

/**
 * Colors declared by `\definecolor` in the fence currently being edited.
 *
 * Module-level rather than threaded through every call: `tikzColorToCss` is
 * reached from deep inside the SVG builders (gradient stops, pattern tiles)
 * that have no handle on the scene, and the alternative was widening five
 * signatures to carry a lookup that only the canvas preview uses. One visual
 * editor is open at a time, the editor refreshes this on every parse, and a
 * stale entry can only mis-tint a preview — the compiled render is still the
 * authority on color.
 */
let documentColors: ReadonlyMap<string, [number, number, number]> = new Map();

/** Re-read the fence's own `\definecolor` declarations. */
export function setDocumentColorSource(source: string): void {
	documentColors = parseDefineColors(source);
}

export function clearDocumentColors(): void {
	documentColors = new Map();
}

/** The colors the current fence declares, for the "in this diagram" row. */
export function documentColorEntries(): Array<{ name: string; rgb: [number, number, number] }> {
	return [...documentColors.entries()].map(([name, rgb]) => ({ name, rgb }));
}

/** Colors TikZ understands without any library, in panel display order. */
export const TIKZ_COLOR_NAMES = [
	'black', 'gray', 'darkgray', 'lightgray', 'white', 'red', 'orange',
	'yellow', 'lime', 'green', 'olive', 'teal', 'cyan', 'blue', 'violet',
	'purple', 'magenta', 'pink', 'brown',
] as const;

export const XCOLOR_RGB: Record<string, [number, number, number]> = {
	black: [0, 0, 0],
	white: [255, 255, 255],
	red: [255, 0, 0],
	green: [0, 255, 0],
	blue: [0, 0, 255],
	cyan: [0, 255, 255],
	magenta: [255, 0, 255],
	yellow: [255, 255, 0],
	orange: [255, 128, 0],
	purple: [191, 0, 64],
	brown: [191, 128, 64],
	gray: [128, 128, 128],
	grey: [128, 128, 128],
	darkgray: [64, 64, 64],
	darkgrey: [64, 64, 64],
	lightgray: [191, 191, 191],
	lightgrey: [191, 191, 191],
	pink: [255, 191, 191],
	lime: [191, 255, 0],
	olive: [128, 128, 0],
	teal: [0, 128, 128],
	violet: [128, 0, 128],
};

function mix(
	a: [number, number, number],
	b: [number, number, number],
	pct: number,
): [number, number, number] {
	const t = Math.max(0, Math.min(100, pct)) / 100;
	return [
		a[0] * t + b[0] * (1 - t),
		a[1] * t + b[1] * (1 - t),
		a[2] * t + b[2] * (1 - t),
	];
}

const INLINE_RGB_RE = /^\{?\s*rgb\s*,\s*(\d+(?:\.\d+)?)\s*:\s*red\s*,\s*(\d+(?:\.\d+)?)\s*;\s*green\s*,\s*(\d+(?:\.\d+)?)\s*;\s*blue\s*,\s*(\d+(?:\.\d+)?)\s*\}?$/i;

const clamp255 = (value: number): number => Math.max(0, Math.min(255, value));

/**
 * Is this bare word a color name rather than some other TikZ option?
 *
 * The option parser needs this to tell `luatikzBlue` from `thick`: a bare
 * color token sets the stroke color, so a name it fails to recognise means
 * the next color pick is appended instead of replacing — `[luatikzBlue,
 * luatikzC123456, red]`, growing on every click, with the Style panel unable
 * to say which color the object actually has.
 *
 * Three sources, in order of certainty: the names the fence declares, the
 * base xcolor table, and the names this plugin declares itself (palette
 * entries and `luatikzC<hex>`) — the last of these because a freshly written
 * color is classified before its declaration has been parsed back.
 */
export function isKnownColorName(name: string): boolean {
	const trimmed = name.trim();
	return documentColors.has(trimmed)
		|| XCOLOR_RGB[trimmed] !== undefined
		|| declarableColor(trimmed) !== null;
}


/**
 * Resolve a TikZ color expression to sRGB, or null when the expression uses
 * syntax (or color names) this editor does not model.
 */
export function tikzColorToRgb(expression: string): [number, number, number] | null {
	const trimmed = expression.trim();
	const inline = INLINE_RGB_RE.exec(trimmed);
	if (inline) {
		const denominator = Number.parseFloat(inline[1]);
		if (!Number.isFinite(denominator) || denominator <= 0) {
			return null;
		}
		const scale = 255 / denominator;
		return [
			clamp255(Number.parseFloat(inline[2]) * scale),
			clamp255(Number.parseFloat(inline[3]) * scale),
			clamp255(Number.parseFloat(inline[4]) * scale),
		];
	}
	const parts = trimmed.split('!').map(part => part.trim());
	// A `\definecolor` name in the fence wins over the built-in table, so a
	// palette color (or one the user declared by hand) previews correctly.
	const lookup = (name: string): [number, number, number] | undefined =>
		documentColors.get(name) ?? XCOLOR_RGB[name];
	let rgb = lookup(parts[0]);
	if (!rgb) {
		return null;
	}
	for (let index = 1; index < parts.length; index += 2) {
		const pct = Number.parseFloat(parts[index]);
		if (!Number.isFinite(pct)) {
			return null;
		}
		const other = lookup(parts[index + 1] ?? 'white');
		if (!other) {
			return null;
		}
		rgb = mix(rgb, other, pct);
	}
	return rgb;
}

/**
 * Approximate CSS color for a TikZ color expression. Unknown expressions fall
 * back to the theme text color so the object stays visible; the compiled
 * preview shows the real color. Plain black also maps to the theme text color
 * for dark-mode legibility.
 */
export function tikzColorToCss(expression: string | undefined): string {
	if (!expression) {
		return 'var(--text-normal)';
	}
	const rgb = tikzColorToRgb(expression);
	if (!rgb) {
		return 'var(--text-normal)';
	}
	if (rgb[0] === 0 && rgb[1] === 0 && rgb[2] === 0) {
		return 'var(--text-normal)';
	}
	return `rgb(${Math.round(rgb[0])}, ${Math.round(rgb[1])}, ${Math.round(rgb[2])})`;
}

export function rgbToHex(rgb: [number, number, number]): string {
	const part = (value: number): string =>
		Math.round(clamp255(value)).toString(16).padStart(2, '0');
	return `#${part(rgb[0])}${part(rgb[1])}${part(rgb[2])}`;
}

export function hexToRgb(hex: string): [number, number, number] | null {
	const match = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
	if (!match) {
		return null;
	}
	const value = Number.parseInt(match[1], 16);
	return [(value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff];
}

/**
 * Append a light/dark shade to a color expression: positive `shade` mixes
 * toward white (`red!60`), negative toward black (`red!60!black`), 0 returns
 * the base unchanged. Works on mix expressions too — a base ending in a bare
 * percentage (`red!75`, xcolor's toward-white shorthand) is completed to
 * `red!75!white` first so the appended pair keeps the color!pct!color
 * alternation every renderer parses.
 */
export function applyColorShade(base: string, shade: number): string {
	const clamped = Math.round(Math.max(-95, Math.min(95, shade)));
	const trimmed = base.trim();
	if (!clamped || !trimmed) {
		return trimmed;
	}
	const parts = trimmed.split('!');
	const normalized = parts.length % 2 === 0 ? `${trimmed}!white` : trimmed;
	return clamped > 0
		? `${normalized}!${100 - clamped}`
		: `${normalized}!${100 + clamped}!black`;
}

/**
 * Inverse of {@link applyColorShade} for the simple forms the shade slider
 * writes: `base!p` → shade `100-p`, `base!p!black` → shade `-(100-p)`.
 * Anything else is its own base with shade 0.
 */
export function splitColorShade(expression: string): { base: string; shade: number } {
	const trimmed = expression.trim();
	const dark = /^(.+)!(\d{1,3})!black$/.exec(trimmed);
	if (dark) {
		const pct = Number.parseInt(dark[2], 10);
		if (pct > 0 && pct < 100) {
			return { base: dark[1], shade: -(100 - pct) };
		}
	}
	const light = /^(.+)!(\d{1,3})$/.exec(trimmed);
	if (light) {
		const pct = Number.parseInt(light[2], 10);
		if (pct > 0 && pct < 100) {
			return { base: light[1], shade: 100 - pct };
		}
	}
	return { base: trimmed, shade: 0 };
}

/** A base xcolor name whose value is exactly this hex, or null. */
function baseColorNameForHex(normalizedHex: string): string | null {
	for (const name of TIKZ_COLOR_NAMES) {
		if (rgbToHex(XCOLOR_RGB[name]).slice(1).toUpperCase() === normalizedHex) {
			return name;
		}
	}
	return null;
}

/**
 * TikZ color expression for a picker hex value — **exact**, not approximate.
 *
 * Order of preference, most portable first:
 *  1. a base xcolor name that is already exactly this color (`red`), which
 *     needs no declaration at all;
 *  2. a palette entry's name (`luatikzBlue`);
 *  3. a name derived from the value itself (`luatikzC1F77B4`).
 *
 * Cases 2 and 3 need a `\definecolor`, which the editor inserts into the
 * fence when it commits the change — see `declarableColorsIn`. This replaced
 * a nearest-mix search that wrote things like `lime!35!violet!93!black` and
 * still missed the target by a visible margin.
 */
export function hexToTikzColor(hex: string): string | null {
	const normalized = normalizeHex(hex);
	if (!normalized) {
		return null;
	}
	const base = baseColorNameForHex(normalized);
	if (base) {
		return base;
	}
	const palette = paletteColorByHex(normalized);
	if (palette) {
		return palette.tex;
	}
	return `luatikzC${normalized}`;
}

/**
 * The `\definecolor` lines an expression needs that the given source does
 * not already carry. Empty when every color in it is a base xcolor name.
 */
export function missingColorDeclarations(expression: string, source: string): string[] {
	const lines: string[] = [];
	for (const { tex, hex } of declarableColorsIn(expression)) {
		if (new RegExp(`\\\\definecolor\\s*\\{\\s*${tex}\\s*\\}`).test(source)) {
			continue;
		}
		const line = defineColorLine(tex, hex);
		if (line) {
			lines.push(line);
		}
	}
	return lines;
}
