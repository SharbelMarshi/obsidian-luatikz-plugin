# LuaTikZ

Fast LuaLaTeX TikZ rendering with full library support, live preview, a visual touch/stylus TikZ editor, RTL support, and simple diagram helpers.

Render `tikz` and `luatikz` fenced code blocks in Obsidian. Desktop can use local LuaLaTeX or TikZJax; mobile uses TikZJax. Enable **LuaTikZ** under Settings → Community plugins and choose your prefered Renderer.

![Floating live preview](<floating preview feature.png>)

#### What's new

- **Arcs are drawn through a point** the Line button is a menu now — Line, **Dot** (a circuitikz junction dot), **Arc line** — and the Arrow button holds Arrow, **Double arrow** and **Arc arrow**. An arc takes three clicks: start, end, and a point the curve passes through. The curve follows the pointer from the second click on, so you see the bend before you commit it and choose which side it bulges to; a small **Arc bend** prompt opens afterwards, pre-filled, for when it has to be an exact angle. It is written as `to[bend left=30]` and drawn on the canvas as the arc TikZ actually compiles. [Details](https://github.com/SharbelMarshi/obsidian-LuaTikz-plugin/blob/main/docs/features/visual-editor.md)
- **A toolbar that fits what it does** Style moved into the tool row between Pan and Line, each color's opacity slider sits under that color, the Arrows select is gone (the Arrow menu says which ends carry a head), and so is the paint bucket. Z-order moved out of the Style panel into an **Order** menu in the toolbar. [Details](https://github.com/SharbelMarshi/obsidian-LuaTikz-plugin/blob/main/docs/features/visual-editor.md)
- **Axes without leaving the editor** the Function button is a menu now — **Function** and **Axes**. Drag from the origin to the far corner and you get the labelled, arrowed pair a plot is read against, each axis stubbed back past the origin so the two cross; direction and labels follow the drag. They are two ordinary `\draw` statements, so both stay draggable. [Details](https://github.com/SharbelMarshi/obsidian-LuaTikz-plugin/blob/main/docs/features/visual-editor.md)
- **A new object no longer inherits what it should not** drawing an arrow and then dropping a resistor gave the resistor an arrowhead on one lead; a fill picked for a circle rode onto the next wire. Color, width and dash still carry over — heads and fills belong to the thing being drawn. [Details](https://github.com/SharbelMarshi/obsidian-LuaTikz-plugin/blob/main/docs/features/visual-editor.md)
- **The color picker is in the Style panel** a saturation/brightness square, a hue slider and a hex field sit in the panel itself, so picking a shade no longer opens the operating system's color window over the editor — a full-screen sheet on mobile. Under it, sixteen swatches in two rows of eight: the neutrals and primaries, then the color-blind-safe Okabe-Ito set. [Details](https://github.com/SharbelMarshi/obsidian-LuaTikz-plugin/blob/main/docs/features/visual-editor.md)
- **Stroke and fill fade separately** two opacity sliders instead of one: `draw opacity=` and `fill opacity=`. A combined `opacity=` key found in your source is replaced by the two explicit ones rather than added to. [Details](https://github.com/SharbelMarshi/obsidian-LuaTikz-plugin/blob/main/docs/features/visual-editor.md)
- **Hebrew wraps the phrase, not the letters** `מעגל:` is written as `\he{מעגל:}` and `מעגל (טבעת)` as `\he{מעגל (טבעת)}`; the colon and the parentheses used to be left outside the wrapper, which rendered them on the wrong side of the phrase. [Details](https://github.com/SharbelMarshi/obsidian-LuaTikz-plugin/blob/main/docs/features/visual-editor.md)
- **A small shape inside a big one** tap the same spot twice to select the inner one, then `Ctrl/Cmd+]` to bring it to the front so the outer fill stops covering it. Tapping a shape at its own centre used to count as a zero-length drag of its centre handle and rewrite the coordinate for nothing; selecting never touches your source now. [Details](https://github.com/SharbelMarshi/obsidian-LuaTikz-plugin/blob/main/docs/features/visual-editor.md)
- **Hebrew and Arabic on TikZJax** `\he{…}` and `\ar{…}` labels used to be deleted outright on the mobile engine, because TikZJax has no font that can set them. TeX now reserves the space and the plugin draws the text into the SVG with a real font. [Details](https://github.com/SharbelMarshi/obsidian-LuaTikz-plugin/blob/main/docs/features/renderers.md#hebrew-and-arabic-on-tikzjax)
- **TikZJax math renders correctly** TeX font positions are decoded back to Unicode through the real font encodings, at every size — `\Rightarrow` no longer comes out as `)`, superscripts and fractions keep their symbols, and math variables are italic again. [Details](https://github.com/SharbelMarshi/obsidian-LuaTikz-plugin/blob/main/docs/features/renderers.md#tikzjax-and-math-symbols)
- **Picture options in the visual editor** a **Picture** panel sets the whole `\begin{tikzpicture}[...]` header — arrow tips (`>=latex`), line width, one font for every node (`every node/.style={font=\Large}`), scale, node distance — instead of styling each statement by hand, and places the diagram left/centered/right in the note. [Details](https://github.com/SharbelMarshi/obsidian-LuaTikz-plugin/blob/main/docs/features/visual-editor.md)
- **Diagram width and placement** `% width=100%` (a preset in the Picture panel, or a vault-wide default) scales a rendered diagram to the note's column instead of its absolute LaTeX size, and alignment now has five stops including the two quarter positions. [Details](https://github.com/SharbelMarshi/obsidian-LuaTikz-plugin/blob/main/docs/features/basic-diagram-features.md#rendered-width)
- **Configurable code block languages** if another plugin already renders ```` ```tikz ````, LuaTikZ now reports the clash and keeps working on its remaining fences instead of failing to load; the language list is a setting. [Details](https://github.com/SharbelMarshi/obsidian-LuaTikz-plugin/blob/main/docs/features/settings.md)
- **Order, and keyboard selection, in the visual editor** an **Order** menu in the toolbar brings the selection to the front or sends it to the back (`Ctrl/Cmd+]` and `[`), and **Tab**/**Shift+Tab** walk the objects without a pointer. Z-order in TikZ *is* statement order, so bringing an object forward moves its statement — the line, its comment and nothing else. [Details](https://github.com/SharbelMarshi/obsidian-LuaTikz-plugin/blob/main/docs/features/visual-editor.md)
- **Far fewer source-only statements** `scope` environments are editable, with their transform composed onto the picture's, so an edit inside one writes coordinates in the scope's own frame; so are polar coordinates (`(30:2cm)`, kept polar when you drag), named and relatively placed nodes (`(a)`, `(b.north)`, `[right=1cm of a]`), and `\shade`/`\shadedraw`/`\pattern` paths. `\matrix` is at least listed and ghosted now instead of silently vanishing. [Details](https://github.com/SharbelMarshi/obsidian-LuaTikz-plugin/blob/main/docs/features/visual-editor.md)
- **Resistors look right** the zigzag is no longer shrunk to half its height, which left a thick squiggle barely rising above its own leads. Symbols are drawn at circuitikz's own proportions, with one `\ctikzset{resistors/thickness=1}` line per fence to stop circuitikz drawing the zigzag at twice the path's width — the zigzag thins, the leads keep the width of the wire they are part of.
- **Wires stay attached** drop a wire on a transistor's gate, an op amp's input or a logic gate's output and it is written as `(Q1.gate)`, not as a pair of numbers — move the component and the wire goes with it. Components are named as they are placed (`Q1`, `D1`, `V1`, `T1`), terminals snap ahead of any other nearby point and show a ring as you approach, and the pin positions come from circuitikz itself: 175 pins across 54 shapes, measured at build time. Dragging an endpoint off a terminal detaches it; nothing else does — move the wire and the pinned end stays put, move the component with it and they travel together. [Details](https://github.com/SharbelMarshi/obsidian-LuaTikz-plugin/blob/main/docs/features/visual-editor.md)
- **218 circuit components** the Circuit menu is now a searchable library in twelve categories — the full passive, diode, transistor, switch, meter, ground, logic, amplifier, RF, transducer and block sets, with the transistors, gates and op amps placed as node shapes. Search matches labels, keywords and the circuitikz key itself; a Recent row keeps what you are actually using to hand. Every symbol on the canvas is the real one: each component is compiled once with circuitikz at build time and the outline stored, so the wireframe matches the compiled output — which is all you ever see on mobile. Reading other people's diagrams improved too: 241 `to[...]` spellings are recognised, read out of circuitikz's own key table. [Details](https://github.com/SharbelMarshi/obsidian-LuaTikz-plugin/blob/main/docs/features/visual-editor.md)
- **Shape snap on freehand** a freehand stroke that was meant to be a line, rectangle, circle, ellipse or polygon is snapped to it on release, and Escape puts the stroke back. [Details](https://github.com/SharbelMarshi/obsidian-LuaTikz-plugin/blob/main/docs/features/visual-editor.md)
- **Faster compiles** circuitikz and pgfplots load only when a diagram needs them, detected from the source on both engines — about 0.38s off every compile that uses neither.
- **Dependent sources** the Circuit menu gained the american rhombus controlled sources (voltage, current, blank).
- **Read-only floating preview** clicking the preview no longer inserts coordinates into your note — the visual editor covers that, better.
- **Visual TikZ editor** the floating preview now has an **Edit** mode which opens a full window with the editor filling the pane: which contains shapes, selection tools, function plotter, circuit components, handwriting, styiling and much more. [Details](https://github.com/SharbelMarshi/obsidian-LuaTikz-plugin/blob/main/docs/features/visual-editor.md)
- **Freehand ink** strokes are smoothed, simplified, and fitted to editable Bézier paths, with an adjustable smoothing setting.
- **Touch, stylus, and Apple Pencil** one finger pans, two fingers pinch-zoom; an explicit **Finger draw** toggle makes one finger draw; a pen always draws, with practical palm rejection while it's near the glass.
- **Floating preview on mobile** the inline live preview (and the Edit mode) now works on iPad, Android tablets, and phones, rendering through TikZJax. [Details](https://github.com/SharbelMarshi/obsidian-LuaTikz-plugin/blob/main/docs/features/live-preview.md)

![Visual Editor](<visual-editor.png>)
## Requirements

**Mobile (iOS / Android)**

LuaTikZ runs on Obsidian mobile. Diagrams render in reading view through the bundled TikZJax runtime so there is no need for a local TeX install and no shell access required.

**Desktop**

For a full support of libraries, a Local LuaLatex (recommended) is required and choose **Local Lualatex renderer** through plugin's settings

- LuaLaTeX (MacTeX or TeX Live)
- `pdftocairo` for PDF → SVG (`brew install poppler` on macOS)

For regular use keep **TikzJax Renderer** and there is no need for a local TeX install.

## Usage

````markdown
```tikz or ```luatikz
\begin{tikzpicture}
.
.  -> tikz code here
.
\end{tikzpicture}
```
````

If you are interested in learning to code with TikZ, I suggest this website: [Tikz.org](https://tikz.org)

# Features

- **Placement and size:** Align a diagram left, centered, or right, and scale it to the note's width with `% width=100%`. [Details](https://github.com/SharbelMarshi/obsidian-LuaTikz-plugin/blob/main/docs/features/basic-diagram-features.md#alignment)
- **Background grid:** Add an optional centimeter-based grid behind rendered diagrams. [Details](https://github.com/SharbelMarshi/obsidian-LuaTikz-plugin/blob/main/docs/features/basic-diagram-features.md#background-grid)
- **RTL labels:** Use Hebrew and Arabic labels with LuaLaTeX shaping and a TikZJax fallback. [Details](https://github.com/SharbelMarshi/obsidian-LuaTikz-plugin/blob/main/docs/features/basic-diagram-features.md#rtl-labels)
- **Built-in helpers:** Use diagram macros, autocomplete, snippets, node anchors, and relative-coordinate suggestions. [Details](https://github.com/SharbelMarshi/obsidian-LuaTikz-plugin/blob/main/docs/features/basic-diagram-features.md#built-in-helpers)
- **Live preview:** Preview diagrams while editing and locate source statements from rendered shapes. [Details](https://github.com/SharbelMarshi/obsidian-LuaTikz-plugin/blob/main/docs/features/live-preview.md)
- **Visual editor (Edit mode):** Draw and edit native TikZ visually with shapes, circuits, styling, freehand input, touch and stylus support, and two-way source sync. [Details](https://github.com/SharbelMarshi/obsidian-LuaTikz-plugin/blob/main/docs/features/visual-editor.md)
- **Editor assistance and export:** Get line-aware editing, linting, templates, formatting, auto-close helpers, and SVG or PNG export. [Details](https://github.com/SharbelMarshi/obsidian-LuaTikz-plugin/blob/main/docs/features/editor-and-export.md)
- **Errors and editing:** LuaTikZ maps compile failures back to the diagram, highlights affected lines, and offers plain-language explanations and suggested fixes when possible. [Details](https://github.com/SharbelMarshi/obsidian-LuaTikz-plugin/blob/main/docs/features/errors-and-editing.md)
- **Settings:** Choose renderers, fonts, preambles, caching, dark-mode behavior, editor assistance, and environment checks. [Details](https://github.com/SharbelMarshi/obsidian-LuaTikz-plugin/blob/main/docs/features/settings.md)
- **Renderers:** Use local LuaLaTeX for the full TeX toolchain or bundled TikZJax for shell-free and mobile rendering. [Details](https://github.com/SharbelMarshi/obsidian-LuaTikz-plugin/blob/main/docs/features/renderers.md)
- **Security and permissions:** Local rendering is opt-in and narrowly scoped; the detailed guide explains shell execution, what a TikZ block in a note can and cannot do, temporary files, clipboard access, and bundled dependencies. [Details](https://github.com/SharbelMarshi/obsidian-LuaTikz-plugin/blob/main/docs/features/security-and-permissions.md)
- **Hover-to-locate**: moving the pointer over a shape in the floating preview highlights the statement that drew it. [Details](https://github.com/SharbelMarshi/obsidian-LuaTikz-plugin/blob/main/docs/features/live-preview.md)
- **PNG export**: the toolbar button is now **Export** with a format menu for SVG or PNG. [Details](https://github.com/SharbelMarshi/obsidian-LuaTikz-plugin/blob/main/docs/features/editor-and-export.md#export)
- **Explained errors**: opaque LaTeX failures such as `Dimension too large` now come with a plain-language explanation of the cause and the fixes that work. [Details](https://github.com/SharbelMarshi/obsidian-LuaTikz-plugin/blob/main/docs/features/errors-and-editing.md)
- **Font settings**: override the main, Hebrew and Arabic fonts. [Details](https://github.com/SharbelMarshi/obsidian-LuaTikz-plugin/blob/main/docs/features/renderers.md#fonts-and-rtl)
- **Custom preamble**: replace the generated LuaLaTeX preamble entirely, with buttons to load the current one or reset. [Details](https://github.com/SharbelMarshi/obsidian-LuaTikz-plugin/blob/main/docs/features/renderers.md#custom-preamble)
- **Hebrew/Arabic load only when used**: and per script, so a Hebrew diagram no longer pulls in the Arabic gloss that minimal TeX installs lack. [Details](https://github.com/SharbelMarshi/obsidian-LuaTikz-plugin/blob/main/docs/features/renderers.md#fonts-and-rtl)

## Samples

Diagrams rendered with LuaTikZ, exported as SVG. Files in [`samples/`](samples/).

### Astronomy

![Astronomy](samples/astronomy1.svg)

### Anatomy

|                                              |                                          |
| -------------------------------------------- | ---------------------------------------- |
| ![Heart anatomy](samples/heartanatomy.svg)   | ![Eye anatomy](samples/eyeanatomy.svg)   |
| ![Neural anatomy](samples/neuralanatomy.svg) | ![Airflow path](samples/airflowpath.svg) |

### Circuits and logic

| | |
|---|---|
| ![Circuit diagram 1](samples/circuit1.svg) | ![Circuit diagram 2](samples/circuit2.svg) |
| ![Circuit diagram 3](samples/circuit3.svg) | ![MOSFET P-channel](samples/mosn-pchannel.svg) |
| ![Logic gates 1](samples/logicgates1.svg) | ![Logic gates 2](samples/logicgates2.svg) |

### Math and decision diagrams

| | |
|---|---|
| ![PDE diagram](samples/PDE.svg) | ![Decision matrix](samples/decisionmatrix.svg) |

### Maps and layouts

| | |
|---|---|
| ![Train routes](samples/trainroutes.svg) | ![Isometric city](samples/isometriccity.svg) |

## License

MIT — see [LICENSE](LICENSE).
