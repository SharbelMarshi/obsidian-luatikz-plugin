/**
 * The circuit component catalogue: one row per component the editor offers.
 *
 * This is the single source of truth. Four places used to spell a component
 * out separately — the atlas generator's bipole table, its icon table,
 * BIPOLE_GLYPHS in sceneGeometry.ts and the editor's own menu — which was
 * tolerable at 19 components and guaranteed drift at 150.
 *
 * Every `bipole` and `nodeShape` here is a real circuitikz name, checked
 * against the key namespace that `npm run atlas` dumps out of LuaTeX itself
 * (see scripts/generate-circuit-symbol-atlas.mjs). A typo is a build failure,
 * not a diagram that draws on the canvas and then refuses to compile.
 *
 * `id` doubles as the atlas glyph id, so adding a component is one row here
 * plus a regenerate.
 */

export type CircuitCategory =
	| 'passive'
	| 'source'
	| 'diode'
	| 'transistor'
	| 'switch'
	| 'meter'
	| 'terminal'
	| 'logic'
	| 'amplifier'
	| 'rf'
	| 'transducer'
	| 'block';

/**
 * Which terminals a node shape has, and what circuitikz calls them.
 *
 * The names matter because they are written into the user's source: a wire
 * dropped on an NMOS gate becomes `(Q1.gate)`. circuitikz defines `base`,
 * `collector` and `emitter` on an `nmos` too, at the very same points as
 * `gate`, `drain` and `source` — so the right name cannot be found by
 * deduplicating positions, only by knowing which family the shape is in.
 *
 * `none` is a single-terminal shape: a ground, a supply rail, a junction dot.
 * Its one terminal is the node's own origin, referenced as plain `(Q1)`.
 */
export type PinFamily = 'mos' | 'bjt' | 'valve' | 'logic' | 'amp' | 'rf' | 'throw' | 'none';

/** The circuitikz anchor names of each family, in the order pins are listed. */
export const PIN_FAMILY_ANCHORS: Record<PinFamily, readonly string[]> = {
	mos: ['gate', 'drain', 'source', 'bulk'],
	bjt: ['base', 'collector', 'emitter'],
	valve: ['grid', 'anode', 'cathode', 'suppressor', 'filament 1', 'filament 2'],
	logic: ['in 1', 'in 2', 'in 3', 'in 4', 'out'],
	amp: ['in up', 'in down', 'out', 'up', 'down'],
	rf: ['in', 'out', 'A1', 'A2', 'B1', 'B2', 'port1', 'port2', 'port3', 'port4'],
	throw: ['in', 'out 1', 'out 2'],
	none: [],
};

/**
 * The family a component's category implies, where it does not say. A category
 * with no entry is single-terminal: its one connection is the node's origin.
 */
export const CATEGORY_PIN_FAMILY: Partial<Record<CircuitCategory, PinFamily>> = {
	transistor: 'mos',
	logic: 'logic',
	amplifier: 'amp',
	rf: 'rf',
	switch: 'throw',
};

/**
 * Reference-designator prefix used when the editor names a placed component.
 *
 * Schematic convention where there is one (Q for transistors, D for diodes, V
 * for sources), so the generated source reads like a circuit rather than like
 * machine output. The number is allocated per fence, not per category.
 */
export const CATEGORY_NODE_PREFIX: Record<CircuitCategory, string> = {
	passive: 'N',
	source: 'V',
	diode: 'D',
	transistor: 'Q',
	switch: 'S',
	meter: 'M',
	terminal: 'T',
	logic: 'U',
	amplifier: 'U',
	rf: 'RF',
	transducer: 'X',
	block: 'B',
};

export interface CircuitComponent {
	/** Stable id, and the atlas glyph id. */
	readonly id: string;
	readonly label: string;
	readonly category: CircuitCategory;
	/**
	 * circuitikz key for `to[...]`: the component sits on a wire between two
	 * draggable endpoints. Exactly one of this and `nodeShape` is set.
	 */
	readonly bipole?: string;
	/**
	 * pgf node shape: the component is placed at a point. Multi-terminal
	 * shapes (transistors, op amps, gates) land as a node and are wired by
	 * hand — the editor does not yet snap wires to their anchors.
	 */
	readonly nodeShape?: string;
	/**
	 * A bipole with no body: `short` is a plain wire, `open` a gap in one. It
	 * gets no compiled geometry — there is nothing to compile — and the canvas
	 * draws it as a bare segment.
	 */
	readonly plain?: true;
	/**
	 * The characters the symbol carries, left to right. A letter inside a
	 * compiled symbol arrives as a font glyph reference: the atlas records
	 * where it sits, but a glyph reference does not say which character it is
	 * — the component does. Left unset where the character is one the editor
	 * cannot draw as strokes at wireframe weights (an ohm sign, a chip's
	 * name), and the mark is then simply not drawn.
	 */
	readonly letters?: readonly string[];
	/**
	 * Which terminals this node shape has. Defaults from the category (see
	 * CATEGORY_PIN_FAMILY); set it where the category's guess is wrong — a
	 * bipolar transistor is not a MOSFET, and a valve is neither.
	 */
	readonly pins?: PinFamily;
	/** Extra words the component search should match. */
	readonly keywords?: readonly string[];
}

export const CIRCUIT_CATEGORY_LABELS: Record<CircuitCategory, string> = {
	passive: 'Passive',
	source: 'Sources',
	diode: 'Diodes',
	transistor: 'Transistors',
	switch: 'Switches',
	meter: 'Meters',
	terminal: 'Grounds & terminals',
	logic: 'Logic',
	amplifier: 'Amplifiers',
	rf: 'RF & lines',
	transducer: 'Transducers',
	block: 'Blocks',
};

/** Menu order. */
export const CIRCUIT_CATEGORY_ORDER: readonly CircuitCategory[] = [
	'passive', 'source', 'diode', 'transistor', 'switch',
	'meter', 'terminal', 'amplifier', 'logic', 'rf', 'transducer', 'block',
];

export const CIRCUIT_CATALOG: readonly CircuitComponent[] = [
	/* ---------------------------------------------------------- passive */
	{ id: 'resistor', label: 'Resistor', category: 'passive', bipole: 'R' },
	// `generic` is the version-safe name of the rectangular (european) body.
	{ id: 'resistor-box', label: 'Resistor (box)', category: 'passive', bipole: 'generic', keywords: ['european', 'rectangle'] },
	{ id: 'resistor-var', label: 'Variable resistor', category: 'passive', bipole: 'vR', keywords: ['rheostat'] },
	{ id: 'potentiometer', label: 'Potentiometer', category: 'passive', bipole: 'pR', keywords: ['pot', 'trimmer'] },
	{ id: 'photoresistor', label: 'Photoresistor', category: 'passive', bipole: 'phR', keywords: ['ldr', 'light'] },
	{ id: 'thermistor', label: 'Thermistor', category: 'passive', bipole: 'thR', keywords: ['temperature'] },
	{ id: 'thermistor-ntc', label: 'Thermistor NTC', category: 'passive', bipole: 'thRn' },
	{ id: 'thermistor-ptc', label: 'Thermistor PTC', category: 'passive', bipole: 'thRp' },
	{ id: 'memristor', label: 'Memristor', category: 'passive', bipole: 'Mr' },
	{ id: 'varistor', label: 'Varistor', category: 'passive', bipole: 'varistor', keywords: ['vdr'] },
	{ id: 'capacitor', label: 'Capacitor', category: 'passive', bipole: 'C' },
	{ id: 'capacitor-polar', label: 'Capacitor (polarised)', category: 'passive', bipole: 'pC', keywords: ['polar'] },
	{ id: 'capacitor-elec', label: 'Capacitor (electrolytic)', category: 'passive', bipole: 'eC', keywords: ['elko'] },
	{ id: 'capacitor-curved', label: 'Capacitor (curved)', category: 'passive', bipole: 'cC' },
	{ id: 'capacitor-var', label: 'Variable capacitor', category: 'passive', bipole: 'vC', keywords: ['trimmer'] },
	{ id: 'capacitor-ferro', label: 'Ferroelectric capacitor', category: 'passive', bipole: 'feC' },
	{ id: 'cpe', label: 'Constant phase element', category: 'passive', bipole: 'cpe' },
	{ id: 'inductor', label: 'Inductor', category: 'passive', bipole: 'L', keywords: ['coil', 'choke'] },
	{ id: 'inductor-cute', label: 'Inductor (cute)', category: 'passive', bipole: 'cute inductor' },
	{ id: 'inductor-euro', label: 'Inductor (box)', category: 'passive', bipole: 'european inductor' },
	{ id: 'inductor-var', label: 'Variable inductor', category: 'passive', bipole: 'vL' },
	{ id: 'choke', label: 'Choke', category: 'passive', bipole: 'cute choke', keywords: ['ferrite'] },
	{ id: 'fuse', label: 'Fuse', category: 'passive', bipole: 'fuse' },
	{ id: 'fuse-asym', label: 'Fuse (asymmetric)', category: 'passive', bipole: 'afuse' },
	{ id: 'fuse-wiggly', label: 'Fuse (wiggly)', category: 'passive', bipole: 'wfuse' },
	{ id: 'short', label: 'Short (plain wire)', category: 'passive', bipole: 'short', plain: true, keywords: ['wire', 'link'] },
	{ id: 'open', label: 'Open circuit', category: 'passive', bipole: 'open', plain: true, keywords: ['break', 'gap'] },

	/* ----------------------------------------------------------- source */
	{ id: 'voltage-source', label: 'Voltage source', category: 'source', bipole: 'american voltage source', keywords: ['vsource', 'emf'], letters: ['+', '\u2212'] },
	// No `letters` on the european bodies: they draw a line through the circle
	// rather than a pair of signs, so naming signs would place them on nothing.
	{ id: 'voltage-source-eu', label: 'Voltage source (european)', category: 'source', bipole: 'european voltage source' },
	{ id: 'current-source', label: 'Current source', category: 'source', bipole: 'american current source', keywords: ['isource'] },
	{ id: 'current-source-eu', label: 'Current source (european)', category: 'source', bipole: 'european current source' },
	{ id: 'voltage-sine', label: 'Sinusoidal voltage source', category: 'source', bipole: 'sinusoidal voltage source', keywords: ['ac', 'sine'] },
	{ id: 'current-sine', label: 'Sinusoidal current source', category: 'source', bipole: 'sinusoidal current source', keywords: ['ac'] },
	{ id: 'voltage-square', label: 'Square voltage source', category: 'source', bipole: 'square voltage source', keywords: ['pulse'] },
	{ id: 'voltage-tri', label: 'Triangle voltage source', category: 'source', bipole: 'triangle voltage source', keywords: ['ramp'] },
	{ id: 'voltage-dc', label: 'DC voltage source', category: 'source', bipole: 'dcvsource' },
	{ id: 'current-dc', label: 'DC current source', category: 'source', bipole: 'dcisource' },
	{ id: 'voltage-noise', label: 'Noise voltage source', category: 'source', bipole: 'noise voltage source' },
	{ id: 'current-noise', label: 'Noise current source', category: 'source', bipole: 'noise current source' },
	{ id: 'voltage-cell', label: 'Cell', category: 'source', bipole: 'battery1', keywords: ['battery'] },
	{ id: 'voltage-cell2', label: 'Cell (thick plate)', category: 'source', bipole: 'battery2' },
	{ id: 'battery', label: 'Battery', category: 'source', bipole: 'battery', keywords: ['cells', 'stack'] },
	{ id: 'dep-voltage-source', label: 'Dependent voltage source', category: 'source', bipole: 'american controlled voltage source', keywords: ['controlled'], letters: ['+', '\u2212'] },
	{ id: 'dep-current-source', label: 'Dependent current source', category: 'source', bipole: 'american controlled current source', keywords: ['controlled'] },
	{ id: 'dep-voltage-eu', label: 'Dependent voltage (european)', category: 'source', bipole: 'european controlled voltage source' },
	{ id: 'dep-current-eu', label: 'Dependent current (european)', category: 'source', bipole: 'european controlled current source' },
	{ id: 'dep-empty-source', label: 'Dependent source (blank)', category: 'source', bipole: 'empty controlled source' },
	{ id: 'dep-voltage-sine', label: 'Controlled sinusoidal voltage', category: 'source', bipole: 'controlled sinusoidal voltage source' },
	{ id: 'dep-current-sine', label: 'Controlled sinusoidal current', category: 'source', bipole: 'controlled sinusoidal current source' },
	{ id: 'solar', label: 'Solar cell', category: 'source', bipole: 'solar', keywords: ['photovoltaic', 'pv'] },
	{ id: 'pv-module', label: 'PV module', category: 'source', bipole: 'pvmodule', keywords: ['solar', 'panel'] },
	{ id: 'pv-source', label: 'PV source', category: 'source', bipole: 'pvsource', keywords: ['solar'] },
	{ id: 'vcc', label: 'Supply rail (VCC)', category: 'terminal', nodeShape: 'vcc', keywords: ['vdd', 'positive', 'rail'] },
	{ id: 'vee', label: 'Supply rail (VEE)', category: 'terminal', nodeShape: 'vee', keywords: ['vss', 'negative', 'rail'] },

	/* ------------------------------------------------------------ diode */
	{ id: 'diode', label: 'Diode', category: 'diode', bipole: 'D*' },
	{ id: 'diode-empty', label: 'Diode (empty)', category: 'diode', bipole: 'Do' },
	{ id: 'diode-stroke', label: 'Diode (stroke)', category: 'diode', bipole: 'D-' },
	{ id: 'zener', label: 'Zener diode', category: 'diode', bipole: 'zD*', keywords: ['reference'] },
	{ id: 'zzener', label: 'Double Zener diode', category: 'diode', bipole: 'zzD*' },
	{ id: 'schottky', label: 'Schottky diode', category: 'diode', bipole: 'sD*' },
	{ id: 'tunnel-diode', label: 'Tunnel diode', category: 'diode', bipole: 'tD*', keywords: ['esaki'] },
	{ id: 'varicap', label: 'Varicap', category: 'diode', bipole: 'VC*', keywords: ['varactor', 'tuning'] },
	{ id: 'led', label: 'LED', category: 'diode', bipole: 'empty led', keywords: ['light emitting'] },
	{ id: 'led-full', label: 'LED (filled)', category: 'diode', bipole: 'leD*' },
	{ id: 'photodiode', label: 'Photodiode', category: 'diode', bipole: 'pD*', keywords: ['light sensor'] },
	{ id: 'laser-diode', label: 'Laser diode', category: 'diode', bipole: 'lasD*' },
	{ id: 'tvs-diode', label: 'TVS diode', category: 'diode', bipole: 'tvsD*', keywords: ['transient', 'suppressor'] },
	{ id: 'shockley', label: 'Shockley diode', category: 'diode', bipole: 'shD*' },
	{ id: 'bidirectional-diode', label: 'Bidirectional diode', category: 'diode', bipole: 'biD*', keywords: ['diac'] },
	{ id: 'thyristor', label: 'Thyristor', category: 'diode', bipole: 'Ty*', keywords: ['scr'] },
	{ id: 'triac', label: 'Triac', category: 'diode', bipole: 'Tr*' },
	{ id: 'gto', label: 'GTO', category: 'diode', bipole: 'GTO*', keywords: ['gate turn off'] },
	{ id: 'put', label: 'Programmable UJT', category: 'diode', bipole: 'PUT*' },
	{ id: 'surge-arrester', label: 'Surge arrester', category: 'diode', bipole: 'gas filled surge arrester', keywords: ['gas', 'protection'] },
	{ id: 'mov', label: 'MOV', category: 'diode', bipole: 'mov', keywords: ['metal oxide varistor'] },
	{ id: 'spark-gap', label: 'Spark gap', category: 'diode', bipole: 'sparkgap' },

	/* ------------------------------------------------------- transistor */
	{ id: 'nmos', label: 'NMOS', category: 'transistor', nodeShape: 'nmos', keywords: ['mosfet', 'n channel'] },
	{ id: 'pmos', label: 'PMOS', category: 'transistor', nodeShape: 'pmos', keywords: ['mosfet', 'p channel'] },
	{ id: 'nmosd', label: 'NMOS (depletion)', category: 'transistor', nodeShape: 'nmosd' },
	{ id: 'pmosd', label: 'PMOS (depletion)', category: 'transistor', nodeShape: 'pmosd' },
	{ id: 'npn', label: 'NPN', category: 'transistor', nodeShape: 'npn', keywords: ['bjt', 'bipolar'], pins: 'bjt' },
	{ id: 'pnp', label: 'PNP', category: 'transistor', nodeShape: 'pnp', keywords: ['bjt', 'bipolar'], pins: 'bjt' },
	{ id: 'njfet', label: 'N-JFET', category: 'transistor', nodeShape: 'njfet' },
	{ id: 'pjfet', label: 'P-JFET', category: 'transistor', nodeShape: 'pjfet' },
	{ id: 'nfet', label: 'N-FET', category: 'transistor', nodeShape: 'nfet' },
	{ id: 'pfet', label: 'P-FET', category: 'transistor', nodeShape: 'pfet' },
	{ id: 'nigfete', label: 'N-IGFET (enhancement)', category: 'transistor', nodeShape: 'nigfete' },
	{ id: 'pigfete', label: 'P-IGFET (enhancement)', category: 'transistor', nodeShape: 'pigfete' },
	{ id: 'nigfetd', label: 'N-IGFET (depletion)', category: 'transistor', nodeShape: 'nigfetd' },
	{ id: 'pigfetd', label: 'P-IGFET (depletion)', category: 'transistor', nodeShape: 'pigfetd' },
	{ id: 'nigbt', label: 'N-IGBT', category: 'transistor', nodeShape: 'nigbt' },
	{ id: 'pigbt', label: 'P-IGBT', category: 'transistor', nodeShape: 'pigbt' },
	{ id: 'hemt', label: 'HEMT', category: 'transistor', nodeShape: 'hemt', keywords: ['gan'] },
	{ id: 'isfet', label: 'ISFET', category: 'transistor', nodeShape: 'isfet', keywords: ['sensor'] },
	{ id: 'nujt', label: 'N-UJT', category: 'transistor', nodeShape: 'nujt', keywords: ['unijunction'], pins: 'bjt' },
	{ id: 'pujt', label: 'P-UJT', category: 'transistor', nodeShape: 'pujt', keywords: ['unijunction'], pins: 'bjt' },
	{ id: 'triode', label: 'Triode', category: 'transistor', nodeShape: 'triode', keywords: ['tube', 'valve'], pins: 'valve' },
	{ id: 'tetrode', label: 'Tetrode', category: 'transistor', nodeShape: 'tetrode', keywords: ['tube', 'valve'], pins: 'valve' },
	{ id: 'pentode', label: 'Pentode', category: 'transistor', nodeShape: 'pentode', keywords: ['tube', 'valve'], pins: 'valve' },
	{ id: 'diodetube', label: 'Diode tube', category: 'transistor', nodeShape: 'diodetube', keywords: ['valve'], pins: 'valve' },

	/* ----------------------------------------------------------- switch */
	{ id: 'switch', label: 'Switch', category: 'switch', bipole: 'switch', keywords: ['spst'] },
	{ id: 'switch-open', label: 'Switch (open)', category: 'switch', bipole: 'opening switch' },
	{ id: 'switch-cute-open', label: 'Switch (cute, open)', category: 'switch', bipole: 'cute open switch' },
	{ id: 'switch-cute-closed', label: 'Switch (cute, closed)', category: 'switch', bipole: 'cute closed switch' },
	{ id: 'switch-no', label: 'Normally open contact', category: 'switch', bipole: 'normal open switch', keywords: ['no', 'contact'] },
	{ id: 'switch-nc', label: 'Normally closed contact', category: 'switch', bipole: 'normal closed switch', keywords: ['nc', 'contact'] },
	{ id: 'push-no', label: 'Push button (NO)', category: 'switch', bipole: 'normally open push button', keywords: ['momentary'] },
	{ id: 'push-nc', label: 'Push button (NC)', category: 'switch', bipole: 'normally closed push button', keywords: ['momentary'] },
	{ id: 'toggle-switch', label: 'Toggle switch', category: 'switch', bipole: 'toggle switch' },
	{ id: 'reed', label: 'Reed switch', category: 'switch', bipole: 'reed', keywords: ['magnetic'] },
	{ id: 'relay', label: 'Relay', category: 'switch', bipole: 'relais', keywords: ['relais', 'coil'] },
	{ id: 'spdt', label: 'SPDT switch', category: 'switch', nodeShape: 'spdt', keywords: ['changeover', 'throw'] },
	{ id: 'rotary-switch', label: 'Rotary switch', category: 'switch', nodeShape: 'rotaryswitch', keywords: ['selector'], pins: 'none' },
	{ id: 'jumper', label: 'Jumper (open)', category: 'switch', bipole: 'open jumper', keywords: ['solder', 'link'] },
	{ id: 'jumper-closed', label: 'Jumper (closed)', category: 'switch', bipole: 'closed jumper' },

	/* ------------------------------------------------------------ meter */
	{ id: 'ammeter', label: 'Ammeter', category: 'meter', bipole: 'ammeter', keywords: ['current', 'amps'], letters: ['A'] },
	{ id: 'voltmeter', label: 'Voltmeter', category: 'meter', bipole: 'voltmeter', keywords: ['volts'], letters: ['V'] },
	{ id: 'ohmmeter', label: 'Ohmmeter', category: 'meter', bipole: 'ohmmeter', keywords: ['resistance'] },
	{ id: 'smeter', label: 'S-meter', category: 'meter', bipole: 'smeter', keywords: ['signal'] },
	{ id: 'qmeter', label: 'Generic meter', category: 'meter', bipole: 'rmeter', keywords: ['rmeter'] },
	{ id: 'oscope', label: 'Oscilloscope', category: 'meter', bipole: 'oscope', keywords: ['scope', 'cro'] },
	{ id: 'iloop', label: 'Current loop', category: 'meter', bipole: 'iloop', keywords: ['probe', 'arrow'] },
	{ id: 'qvprobe', label: 'Voltage probe', category: 'meter', bipole: 'qvprobe' },
	{ id: 'qiprobe', label: 'Current probe', category: 'meter', bipole: 'qiprobe' },
	{ id: 'qpprobe', label: 'Power probe', category: 'meter', bipole: 'qpprobe' },

	/* --------------------------------------------------------- terminal */
	{ id: 'dot', label: 'Dot (junction)', category: 'terminal', nodeShape: 'circ', keywords: ['node', 'junction'] },
	{ id: 'dot-open', label: 'Dot (open)', category: 'terminal', nodeShape: 'ocirc', keywords: ['terminal', 'pin'] },
	{ id: 'ground', label: 'Ground', category: 'terminal', nodeShape: 'ground', keywords: ['earth', 'gnd'] },
	{ id: 'ground-tail', label: 'Ground (tailless)', category: 'terminal', nodeShape: 'tlground' },
	{ id: 'ground-signal', label: 'Signal ground', category: 'terminal', nodeShape: 'sground' },
	{ id: 'ground-reference', label: 'Reference ground', category: 'terminal', nodeShape: 'rground' },
	{ id: 'ground-chassis', label: 'Chassis ground', category: 'terminal', nodeShape: 'cground', keywords: ['frame'] },
	{ id: 'ground-earth', label: 'Earth ground', category: 'terminal', nodeShape: 'eground' },
	{ id: 'ground-noiseless', label: 'Noiseless ground', category: 'terminal', nodeShape: 'nground' },
	{ id: 'ground-protective', label: 'Protective ground', category: 'terminal', nodeShape: 'pground' },
	{ id: 'bnc', label: 'BNC connector', category: 'terminal', nodeShape: 'bnc', keywords: ['coax', 'socket'] },
	{ id: 'iec-plug', label: 'IEC plug', category: 'terminal', nodeShape: 'iecplugR', keywords: ['mains', 'connector'] },
	{ id: 'iec-socket', label: 'IEC socket', category: 'terminal', nodeShape: 'iecsocketR', keywords: ['mains', 'connector'] },

	/* -------------------------------------------------------- amplifier */
	{ id: 'op-amp', label: 'Op amp', category: 'amplifier', nodeShape: 'op amp', keywords: ['operational', 'opamp'] },
	{ id: 'fd-op-amp', label: 'Fully differential op amp', category: 'amplifier', nodeShape: 'fd op amp' },
	{ id: 'inst-amp', label: 'Instrumentation amp', category: 'amplifier', nodeShape: 'inst amp' },
	{ id: 'gm-amp', label: 'Transconductance amp', category: 'amplifier', nodeShape: 'gm amp', keywords: ['ota'] },
	{ id: 'plain-amp', label: 'Amplifier (plain)', category: 'amplifier', nodeShape: 'plain amp', keywords: ['triangle', 'buffer'] },
	{ id: 'en-amp', label: 'Amplifier (european)', category: 'amplifier', nodeShape: 'en amp' },
	{ id: 'vamp', label: 'Amplifier (inline)', category: 'amplifier', bipole: 'vamp', keywords: ['gain'] },
	{ id: 'iamp', label: 'Current amplifier (inline)', category: 'amplifier', bipole: 'iamp' },

	/* ------------------------------------------------------------ logic */
	{ id: 'and-port', label: 'AND gate', category: 'logic', nodeShape: 'american and port', keywords: ['gate'] },
	{ id: 'or-port', label: 'OR gate', category: 'logic', nodeShape: 'american or port', keywords: ['gate'] },
	{ id: 'not-port', label: 'NOT gate', category: 'logic', nodeShape: 'american not port', keywords: ['inverter', 'gate'] },
	{ id: 'nand-port', label: 'NAND gate', category: 'logic', nodeShape: 'american nand port', keywords: ['gate'] },
	{ id: 'nor-port', label: 'NOR gate', category: 'logic', nodeShape: 'american nor port', keywords: ['gate'] },
	{ id: 'xor-port', label: 'XOR gate', category: 'logic', nodeShape: 'american xor port', keywords: ['gate'] },
	{ id: 'xnor-port', label: 'XNOR gate', category: 'logic', nodeShape: 'american xnor port', keywords: ['gate'] },
	{ id: 'buffer-port', label: 'Buffer', category: 'logic', nodeShape: 'american buffer port', keywords: ['gate'] },
	{ id: 'and-port-eu', label: 'AND gate (european)', category: 'logic', nodeShape: 'european and port' },
	{ id: 'or-port-eu', label: 'OR gate (european)', category: 'logic', nodeShape: 'european or port' },
	{ id: 'not-port-eu', label: 'NOT gate (european)', category: 'logic', nodeShape: 'european not port' },
	{ id: 'schmitt', label: 'Schmitt trigger', category: 'logic', nodeShape: 'schmitt' },
	{ id: 'invschmitt', label: 'Inverting Schmitt trigger', category: 'logic', nodeShape: 'invschmitt' },
	{ id: 'flipflop', label: 'Flip-flop', category: 'logic', nodeShape: 'flipflop', keywords: ['latch', 'register'] },
	{ id: 'muxdemux', label: 'Mux / demux', category: 'logic', nodeShape: 'muxdemux', keywords: ['multiplexer', 'selector'] },
	{ id: 'dipchip', label: 'DIP chip', category: 'logic', nodeShape: 'dipchip', keywords: ['ic', 'package'] },
	{ id: 'qfpchip', label: 'QFP chip', category: 'logic', nodeShape: 'qfpchip', keywords: ['ic', 'package'] },
	{ id: 'adder', label: 'Adder', category: 'logic', nodeShape: 'adder', keywords: ['sum'] },

	/* --------------------------------------------------------------- rf */
	{ id: 'tline', label: 'Transmission line', category: 'rf', bipole: 'TL', keywords: ['tline', 'coax'] },
	{ id: 'mstline', label: 'Microstrip line', category: 'rf', bipole: 'mstline', keywords: ['microstrip'] },
	{ id: 'phase-shifter', label: 'Phase shifter', category: 'rf', bipole: 'phaseshifter' },
	{ id: 'attenuator-pi', label: 'Pi attenuator', category: 'rf', bipole: 'piattenuator' },
	{ id: 'attenuator-t', label: 'T attenuator', category: 'rf', bipole: 'tattenuator' },
	{ id: 'antenna', label: 'Antenna', category: 'rf', nodeShape: 'antenna', keywords: ['aerial'], pins: 'none' },
	{ id: 'rx-antenna', label: 'Receiving antenna', category: 'rf', nodeShape: 'rxantenna', pins: 'none' },
	{ id: 'tx-antenna', label: 'Transmitting antenna', category: 'rf', nodeShape: 'txantenna', pins: 'none' },
	{ id: 'din-antenna', label: 'Antenna (DIN)', category: 'rf', nodeShape: 'dinantenna', pins: 'none' },
	{ id: 'mixer', label: 'Mixer', category: 'rf', nodeShape: 'mixer' },
	{ id: 'circulator', label: 'Circulator', category: 'rf', nodeShape: 'circulator' },
	{ id: 'gyrator', label: 'Gyrator', category: 'rf', nodeShape: 'gyrator' },
	{ id: 'wilkinson', label: 'Wilkinson divider', category: 'rf', nodeShape: 'wilkinson', keywords: ['splitter'] },
	{ id: 'coupler', label: 'Directional coupler', category: 'rf', nodeShape: 'coupler' },
	{ id: 'splitter', label: 'Splitter', category: 'rf', nodeShape: 'splitter' },
	{ id: 'match', label: 'Matched load', category: 'rf', nodeShape: 'match', keywords: ['termination'] },
	{ id: 'oscillator', label: 'Oscillator', category: 'rf', nodeShape: 'oscillator', keywords: ['crystal', 'clock'] },
	{ id: 'transformer', label: 'Transformer', category: 'rf', nodeShape: 'transformer', keywords: ['coupled', 'coils'] },
	{ id: 'transformer-core', label: 'Transformer (cored)', category: 'rf', nodeShape: 'transformer core' },

	/* ------------------------------------------------------- transducer */
	{ id: 'lamp', label: 'Lamp', category: 'transducer', bipole: 'lamp', keywords: ['bulb', 'light'] },
	{ id: 'bulb', label: 'Bulb', category: 'transducer', bipole: 'bulb' },
	{ id: 'neon-lamp', label: 'Neon lamp', category: 'transducer', bipole: 'neonlampac' },
	{ id: 'buzzer', label: 'Buzzer', category: 'transducer', bipole: 'buzzer', keywords: ['sounder'] },
	{ id: 'loudspeaker', label: 'Loudspeaker', category: 'transducer', bipole: 'loudspeaker', keywords: ['speaker', 'audio'] },
	{ id: 'mic', label: 'Microphone', category: 'transducer', bipole: 'mic', keywords: ['audio'] },
	{ id: 'piezo', label: 'Piezoelectric element', category: 'transducer', bipole: 'PZ', keywords: ['crystal', 'xtal'] },
	{ id: 'thermocouple', label: 'Thermocouple', category: 'transducer', bipole: 'thermocouple', keywords: ['temperature'] },
	{ id: 'squid', label: 'SQUID', category: 'transducer', bipole: 'squid' },
	{ id: 'sensor-r', label: 'Resistive sensor', category: 'transducer', bipole: 'sR' },
	{ id: 'sensor-c', label: 'Capacitive sensor', category: 'transducer', bipole: 'sC' },
	{ id: 'sensor-l', label: 'Inductive sensor', category: 'transducer', bipole: 'sL' },
	{ id: 'spring', label: 'Spring', category: 'transducer', bipole: 'spring', keywords: ['mechanical'] },
	{ id: 'damper', label: 'Damper', category: 'transducer', bipole: 'damper', keywords: ['mechanical', 'dashpot'] },
	{ id: 'mass', label: 'Mass', category: 'transducer', bipole: 'mass', keywords: ['mechanical'] },
	{ id: 'inerter', label: 'Inerter', category: 'transducer', bipole: 'inerter', keywords: ['mechanical'] },

	/* ------------------------------------------------------------ block */
	{ id: 'twoport', label: 'Two-port', category: 'block', bipole: 'twoport', keywords: ['black box'] },
	{ id: 'lowpass', label: 'Low-pass', category: 'block', bipole: 'lowpass', keywords: ['filter'] },
	{ id: 'highpass', label: 'High-pass', category: 'block', bipole: 'highpass', keywords: ['filter'] },
	{ id: 'bandpass', label: 'Band-pass', category: 'block', bipole: 'bandpass', keywords: ['filter'] },
	{ id: 'bandstop', label: 'Band-stop', category: 'block', bipole: 'bandstop', keywords: ['filter', 'notch'] },
	{ id: 'allpass', label: 'All-pass', category: 'block', bipole: 'allpass', keywords: ['filter'] },
	{ id: 'adc', label: 'ADC', category: 'block', bipole: 'adc', keywords: ['converter'] },
	{ id: 'dac', label: 'DAC', category: 'block', bipole: 'dac', keywords: ['converter'] },
	{ id: 'dsp', label: 'DSP', category: 'block', bipole: 'dsp', keywords: ['processor'] },
	{ id: 'fft', label: 'FFT', category: 'block', bipole: 'fft', keywords: ['transform'] },
	{ id: 'amp-block', label: 'Amplifier block', category: 'block', bipole: 'amp' },
	{ id: 'vco', label: 'VCO', category: 'block', bipole: 'vco', keywords: ['oscillator'] },
	{ id: 'sdcdc', label: 'DC-DC converter', category: 'block', bipole: 'sdcdc', keywords: ['smps'] },
	{ id: 'sdcac', label: 'DC-AC inverter', category: 'block', bipole: 'sdcac' },
	{ id: 'sacdc', label: 'AC-DC rectifier', category: 'block', bipole: 'sacdc' },
	{ id: 'sacac', label: 'AC-AC converter', category: 'block', bipole: 'sacac' },
	{ id: 'sigmoid', label: 'Sigmoid', category: 'block', bipole: 'sigmoid', keywords: ['nonlinear'] },
	{ id: 'saturation', label: 'Saturation', category: 'block', bipole: 'saturation', keywords: ['nonlinear', 'limiter'] },
	{ id: 'generic-box', label: 'Generic box', category: 'block', bipole: 'tgeneric', keywords: ['black box', 'blank'] },
];

/** Catalogue row by id. */
export const CIRCUIT_COMPONENTS_BY_ID: Record<string, CircuitComponent> =
	Object.fromEntries(CIRCUIT_CATALOG.map(component => [component.id, component]));
