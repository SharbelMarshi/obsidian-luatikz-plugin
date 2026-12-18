/**
 * The visual editor's curated color palette, and the `\definecolor`
 * machinery that lets a picked color be *exact* instead of approximated.
 *
 * Why this exists
 * ---------------
 * The custom color input used to run a nearest-mix search over the 19 base
 * xcolor names and write whatever came closest — `magenta!16!teal` for a
 * plain `#1f77b4`, or `lime!35!violet!93!black` for a brown. Two problems:
 * the result is only approximate (that blue lands on `#567c94`, visibly off),
 * and nobody reading the fence afterwards can tell what color it is.
 *
 * `\definecolor{name}{HTML}{RRGGBB}` fixes both. It is understood by every
 * engine this plugin targets — verified on LuaLaTeX and on the bundled
 * TikZJax runtime — and it works from inside the fence body, so the
 * declaration travels with the diagram when it is copied somewhere else.
 * The declaration is inserted by the editor the same way the `patterns`
 * library and the circuitikz tweaks already are.
 *
 * The palette itself is Okabe-Ito, the standard qualitative set chosen so
 * that no two entries collide under the common forms of color blindness.
 * The base xcolor names stay available beside it: pure `red` next to pure
 * `green` is exactly the pair this palette exists to avoid, but existing
 * diagrams use those names and must keep working.
 */

export interface PaletteColor {
	/** Stable id, also the swatch's `data-color` value. */
	id: string;
	/** Human label for the tooltip / aria-label. */
	label: string;
	/** The TikZ color name written into the source. */
	tex: string;
	/** Uppercase RRGGBB, as `\definecolor{...}{HTML}{...}` wants it. */
	hex: string;
}

/**
 * Okabe-Ito, the color-blind-safe qualitative palette.
 * Black is deliberately absent: plain `black` is already a base xcolor name
 * and needs no declaration.
 */
export const DIAGRAM_PALETTE: readonly PaletteColor[] = [
	{ id: 'ok-blue', label: 'Blue', tex: 'luatikzBlue', hex: '0072B2' },
	{ id: 'ok-sky', label: 'Sky blue', tex: 'luatikzSky', hex: '56B4E9' },
	{ id: 'ok-green', label: 'Green', tex: 'luatikzGreen', hex: '009E73' },
	{ id: 'ok-yellow', label: 'Yellow', tex: 'luatikzYellow', hex: 'F0E442' },
	{ id: 'ok-orange', label: 'Orange', tex: 'luatikzOrange', hex: 'E69F00' },
	{ id: 'ok-vermilion', label: 'Vermilion', tex: 'luatikzVermilion', hex: 'D55E00' },
	{ id: 'ok-purple', label: 'Purple', tex: 'luatikzPurple', hex: 'CC79A7' },
	// Two neutrals the Okabe-Ito set has no entry for, for rules and
	// annotation text that should recede without going flat black.
	{ id: 'neutral-slate', label: 'Slate', tex: 'luatikzSlate', hex: '4C566A' },
	{ id: 'neutral-mist', label: 'Mist', tex: 'luatikzMist', hex: 'D8DEE9' },
];

const PALETTE_BY_TEX = new Map(DIAGRAM_PALETTE.map(color => [color.tex, color]));
const PALETTE_BY_HEX = new Map(DIAGRAM_PALETTE.map(color => [color.hex.toUpperCase(), color]));


/** Normalize `#1f77b4` / `1F77B4` to the uppercase `1F77B4` form. */
export function normalizeHex(hex: string): string | null {
	const match = /^#?([0-9a-fA-F]{6})$/.exec(hex.trim());
	return match ? match[1].toUpperCase() : null;
}


/** `\definecolor{<name>}{HTML}{<RRGGBB>}`, or null for a malformed hex. */
export function defineColorLine(texName: string, hex: string): string | null {
	const normalized = normalizeHex(hex);
	if (!normalized || !texName) {
		return null;
	}
	return `\\definecolor{${texName}}{HTML}{${normalized}}`;
}

/**
 * Every color name this module would need a `\definecolor` for, with the hex
 * it should be declared as. A name is only ever declared once per fence.
 */
export function declarableColor(texName: string): { tex: string; hex: string } | null {
	const trimmed = texName.trim();
	const palette = PALETTE_BY_TEX.get(trimmed);
	if (palette) {
		return { tex: palette.tex, hex: palette.hex };
	}
	const custom = /^luatikzC([0-9A-F]{6})$/.exec(trimmed);
	return custom ? { tex: trimmed, hex: custom[1] } : null;
}

/**
 * The color names appearing in a TikZ expression that this plugin declares.
 * Mix expressions (`luatikzBlue!40!black`) are split, so a shaded palette
 * color still pulls in its declaration.
 */
export function declarableColorsIn(expression: string): Array<{ tex: string; hex: string }> {
	const found = new Map<string, { tex: string; hex: string }>();
	for (const token of expression.match(/[A-Za-z][A-Za-z0-9]*/g) ?? []) {
		const declarable = declarableColor(token);
		if (declarable) {
			found.set(declarable.tex, declarable);
		}
	}
	return [...found.values()];
}

/** A palette entry whose hex matches exactly, or null. */
export function paletteColorByHex(hex: string): PaletteColor | null {
	const normalized = normalizeHex(hex);
	return normalized ? PALETTE_BY_HEX.get(normalized) ?? null : null;
}

const DEFINECOLOR_RE =
	/\\definecolor\s*\{\s*([A-Za-z@][A-Za-z0-9@]*)\s*\}\s*\{\s*(HTML|RGB|rgb|gray|Gray)\s*\}\s*\{([^}]*)\}/g;

function parseColorModel(model: string, body: string): [number, number, number] | null {
	const raw = body.trim();
	if (model === 'HTML') {
		const normalized = normalizeHex(raw);
		if (!normalized) {
			return null;
		}
		const value = Number.parseInt(normalized, 16);
		return [(value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff];
	}
	const parts = raw.split(',').map(part => Number.parseFloat(part.trim()));
	if (model === 'gray' || model === 'Gray') {
		const [level] = parts;
		if (!Number.isFinite(level)) {
			return null;
		}
		const scaled = model === 'gray' ? level * 255 : level;
		return [scaled, scaled, scaled];
	}
	if (parts.length !== 3 || parts.some(part => !Number.isFinite(part))) {
		return null;
	}
	const scale = model === 'RGB' ? 1 : 255;
	return [parts[0] * scale, parts[1] * scale, parts[2] * scale];
}

/**
 * Every `\definecolor` in a fence body, as a name → sRGB map. The canvas
 * needs this to preview a color it did not itself pick — a declaration the
 * user wrote by hand resolves just as well as one the editor inserted.
 */
export function parseDefineColors(source: string): Map<string, [number, number, number]> {
	const colors = new Map<string, [number, number, number]>();
	DEFINECOLOR_RE.lastIndex = 0;
	let match = DEFINECOLOR_RE.exec(source);
	while (match !== null) {
		const rgb = parseColorModel(match[2], match[3]);
		if (rgb) {
			colors.set(match[1], rgb);
		}
		match = DEFINECOLOR_RE.exec(source);
	}
	return colors;
}


/**
 * HSV ↔ sRGB, for the Style panel's inline color picker.
 *
 * The picker is a saturation/value square over a hue slider — the shape
 * everybody recognises — so it needs a model where those three axes are
 * independent. Hue is in degrees (0–360, wrapping), saturation and value in
 * 0–1. Channels come back as 0–255 integers, the form `rgbToHex` wants.
 */
export function hsvToRgb(h: number, s: number, v: number): [number, number, number] {
	const hue = ((h % 360) + 360) % 360;
	const sat = Math.min(1, Math.max(0, s));
	const val = Math.min(1, Math.max(0, v));
	const c = val * sat;
	const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
	const m = val - c;
	const sector = Math.floor(hue / 60) % 6;
	const rgb: [number, number, number] = [
		[c, x, 0], [x, c, 0], [0, c, x], [0, x, c], [x, 0, c], [c, 0, x],
	][sector] as [number, number, number];
	return [
		Math.round((rgb[0] + m) * 255),
		Math.round((rgb[1] + m) * 255),
		Math.round((rgb[2] + m) * 255),
	];
}


/** The inverse of {@link hsvToRgb}. Gray keeps hue 0. */
export function rgbToHsv(rgb: [number, number, number]): { h: number; s: number; v: number } {
	const [r, g, b] = rgb.map(channel => Math.min(255, Math.max(0, channel)) / 255);
	const max = Math.max(r, g, b);
	const min = Math.min(r, g, b);
	const span = max - min;
	let h = 0;
	if (span > 0) {
		if (max === r) {
			h = 60 * (((g - b) / span) % 6);
		} else if (max === g) {
			h = 60 * ((b - r) / span + 2);
		} else {
			h = 60 * ((r - g) / span + 4);
		}
	}
	return { h: (h + 360) % 360, s: max === 0 ? 0 : span / max, v: max };
}
