/**
 * Unused-export lint, with no new dependency.
 *
 * Twelve dead exported functions accumulated in this repo unnoticed, about
 * 100 lines of them. The fix for that category is not deleting them once —
 * it is a check that fails the next time it happens. `knip` or an ESLint
 * `no-unused-exports` rule would do it; so does this, in a repo that already
 * runs its tests as plain node scripts and has no ESLint config to hang a
 * rule on.
 *
 * Scope is deliberately narrow: exported *values* (functions, consts,
 * classes) in `src/`, counted across `src/` and `scripts/`. Types are left
 * alone — about 120 of them are file-local in practice, and an unused type
 * costs nothing at runtime. `default` exports and the plugin entry point are
 * the framework's surface, not ours, so they are skipped too.
 */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Exports the plugin's host, its build, or a generated file owns. Each needs
 * a reason: an entry here is a claim that something outside the repo's own
 * source reads the name.
 */
const ALLOWED = new Map([
	// Obsidian loads the default export of the entry module.
	['src/main.ts', 'the Obsidian plugin entry point'],
]);

function walk(dir) {
	const out = [];
	for (const name of readdirSync(dir)) {
		const path = join(dir, name);
		if (statSync(path).isDirectory()) {
			out.push(...walk(path));
		} else if (name.endsWith('.ts')) {
			out.push(path);
		}
	}
	return out;
}

const allSources = walk('src');
// Generated files are not scanned — nobody hand-writes their exports — but
// they still count as users of everything else, or a type only the generator
// needs would read as dead.
const sourceFiles = allSources.filter(path => !path.endsWith('.generated.ts'));
const scriptFiles = readdirSync('scripts')
	.filter(name => name.endsWith('.mjs'))
	.map(name => join('scripts', name));

const texts = new Map(
	[...allSources, ...scriptFiles, 'esbuild.config.mjs']
		.map(path => [path, readFileSync(path, 'utf8')]),
);

/** `export function f`, `export const C`, `export class K`, `export async function f`. */
const VALUE_EXPORT_RE =
	/^export (?:declare )?(?:async )?(?:function|const|let|class)\s+([A-Za-z_$][\w$]*)/gm;

const dead = [];
for (const path of sourceFiles) {
	if (ALLOWED.has(path)) {
		continue;
	}
	const text = texts.get(path);
	for (const match of text.matchAll(VALUE_EXPORT_RE)) {
		const name = match[1];
		const word = new RegExp(`\\b${name}\\b`, 'g');
		let uses = 0;
		for (const [, other] of texts) {
			uses += (other.match(word) ?? []).length;
		}
		// One use is the declaration itself. A re-export line in the same
		// file would be a second, so this under-reports rather than over.
		if (uses <= 1) {
			dead.push(`${path}: ${name}`);
		}
	}
}

assert.deepEqual(
	dead, [],
	`exported but never used anywhere in src/ or scripts/:\n  ${dead.join('\n  ')}\n`
	+ 'Delete it, use it, or — if something outside this repo reads it — add '
	+ 'the file to ALLOWED in scripts/test-unused-exports.mjs with a reason.',
);

console.log(`unused-exports: ok (${sourceFiles.length} files scanned)`);
