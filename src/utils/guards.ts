export function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null;
}

export function isCallable(value: unknown): value is (...args: unknown[]) => unknown {
	return typeof value === 'function';
}

export function asString(value: unknown, fallback = ''): string {
	return typeof value === 'string' ? value : fallback;
}

export function asBoolean(value: unknown, fallback: boolean): boolean {
	return typeof value === 'boolean' ? value : fallback;
}

export function asNumber(value: unknown, fallback: number): number {
	return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

import { containsRtl } from './rtlDetection';

export function containsRtlText(text: string): boolean {
	return containsRtl(text);
}


// The binary is spawned directly (shell: false), so path separators, spaces,
// and Windows-style "C:\Program Files (x86)\..." characters are safe; only
// reject characters that could smuggle commands if a shell ever got involved.
const SHELL_METACHAR_RE = /[;&|`$<>'"\n\r\0]/;

export function validateLualatexPath(pathValue: string): string | null {
	const trimmed = pathValue.trim();
	if (!trimmed) {
		return 'LuaLaTeX path must not be empty.';
	}
	if (trimmed.includes('\0')) {
		return 'LuaLaTeX path contains invalid characters.';
	}
	if (SHELL_METACHAR_RE.test(trimmed)) {
		return 'LuaLaTeX path must be a direct executable path without shell metacharacters.';
	}
	return null;
}

export function sanitizeCacheFilename(name: string): string {
	return name.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 128);
}
