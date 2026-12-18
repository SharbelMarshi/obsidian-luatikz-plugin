import { MarkdownView, Notice, type Plugin } from 'obsidian';
import type { InlinePreviewManager } from './inlinePreview';
import { TIKZ_TEMPLATE_CATALOG } from '../latex/tikzSnippets';
import { isOpenTikzFenceLine, primaryTikzFenceLanguage } from './tikzFences';

export function registerTikzRibbon(plugin: Plugin, preview: InlinePreviewManager): void {
	plugin.addRibbonIcon('pen-tool', 'Open TikZ visual editor', () => {
		const view = plugin.app.workspace.getActiveViewOfType(MarkdownView);
		if (!view?.file || view.getMode() !== 'source') {
			new Notice('Open a Markdown note in editing mode to draw a TikZ picture.');
			return;
		}
		const editor = view.editor;
		const { line } = editor.getCursor();

		// Include both fence lines. Never nest a picture inside another code block.
		let fence = '';
		let start = -1;
		for (let i = 0; i <= line; i++) {
			const value = editor.getLine(i).trim();
			if (i === 0 && value === '---') {
				fence = '---';
			} else if (!fence) {
				fence = value.match(/^(`{3,}|~{3,})/)?.[0] ?? '';
				if (fence) start = i;
			} else if (i < line && value.startsWith(fence) && value === fence[0].repeat(value.length)) {
				fence = '';
			}
		}

		if (fence) {
			if (start < 0 || !isOpenTikzFenceLine(editor.getLine(start).trim())) {
				new Notice('Move the cursor outside this code block to add a TikZ picture.');
				return;
			}
			let end = start + 1;
			while (end < editor.lineCount() && editor.getLine(end).trim() !== '```') end++;
			if (end === editor.lineCount()) {
				new Notice('Close the TikZ code block before opening the visual editor.');
				return;
			}
			if (end === start + 1) {
				editor.replaceRange('\n', { line: end, ch: 0 });
				end++;
			}
			if (line === start || line === end) editor.setCursor({ line: start + 1, ch: 0 });
		} else {
			const template = TIKZ_TEMPLATE_CATALOG.find(item => item.id === 'blank-tikzpicture');
			if (!template) return;
			const current = editor.getLine(line);
			const prefix = current.length ? '\n' : '';
			const block = ['```' + primaryTikzFenceLanguage(), template.body, '```'].join('\n');
			editor.replaceRange(prefix + block, { line, ch: current.length });
			editor.setCursor({ line: line + (prefix ? 3 : 2), ch: 0 });
		}

		editor.focus();
		if (!preview.enabled) preview.enable();
		if (preview.mode === 'edit') {
			void preview.updateFromActiveEditor();
		} else {
			preview.enterEditMode();
		}
	});
}
