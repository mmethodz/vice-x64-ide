//#region src/web64-ide/profiler/storage.mjs
var PROFILER_STORAGE_CAPS = Object.freeze({
	nativeDetail: 8 * 1048576,
	nativeSummary: 8 * 1048576,
	transfer: 8 * 1048576,
	analysis: 6 * 1048576,
	staging: 2 * 1048576
});
var ProfilerStorage = class {
	#owners = /* @__PURE__ */ new Map();
	#used = Object.fromEntries(Object.keys(PROFILER_STORAGE_CAPS).map((key) => [key, 0]));
	reserve(owner, bytes) {
		if (!Object.hasOwn(PROFILER_STORAGE_CAPS, owner) || !Number.isSafeInteger(bytes) || bytes < 0 || this.#used[owner] + bytes > PROFILER_STORAGE_CAPS[owner]) throw new RangeError("Profiler storage cap: " + owner);
		const token = Object.freeze({
			owner,
			bytes
		});
		this.#owners.set(token, true);
		this.#used[owner] += bytes;
		return token;
	}
	release(token) {
		if (!this.#owners.delete(token)) throw new Error("Unknown profiler storage reservation");
		this.#used[token.owner] -= token.bytes;
	}
	snapshot() {
		return Object.freeze({
			...this.#used,
			total: Object.values(this.#used).reduce((a, b) => a + b, 0)
		});
	}
};
function profilerUint(value, name, maximum = 4294967295) {
	if (!Number.isInteger(value) || value < 0 || value > maximum) throw new RangeError("Invalid profiler " + name);
	return value;
}
function profilerClock(value) {
	if (typeof value !== "bigint" || value < 0n || value >= 1n << 64n) throw new RangeError("Invalid profiler clock");
	return value;
}
function profilerText(value, name, maximum = 256) {
	if (typeof value !== "string" || !value.length || value.length > maximum) throw new RangeError("Invalid profiler " + name);
	return value;
}
//#endregion
//#region src/web64-ide/debug-state.mjs
function createWeb64IdeDebugState(compileResult = {}, options = {}) {
	const artifactId = String(options.artifactId || compileResult.artifactId || "web64-ide-artifact");
	const symbols = normalizeSymbols(compileResult.symbols || []);
	const lineMap = normalizeLineMap(compileResult.lineMap || [], compileResult.debugMap || {});
	const memoryRanges = normalizeMemoryRanges(compileResult.memoryRanges || []);
	return Object.freeze({
		artifactId,
		symbols,
		lineMap,
		memoryRanges,
		resolveAddress(value) {
			return resolveAddress(value, symbols, lineMap);
		},
		findSourceForPC(pc) {
			return findSourceForPC(pc, lineMap, symbols, memoryRanges);
		},
		findSourceForPause(pc, stopAddress = null) {
			return findSourceForPause(pc, stopAddress, lineMap, symbols, memoryRanges);
		},
		resolveBreakpoint(target) {
			const address = resolveAddress(target, symbols, lineMap);
			return Object.freeze({
				artifactId,
				target,
				address
			});
		},
		findMemoryRange(address) {
			const value = normalizeAddress(address);
			return memoryRanges.find((range) => value >= range.startAddress && value < range.endAddress) || null;
		}
	});
}
function normalizeSymbols(input) {
	const entries = Array.isArray(input) ? input.map((item) => [item.name, item.address]) : Object.entries(input || {});
	return Object.freeze(entries.filter(([name, address]) => name && Number.isFinite(Number(address))).map(([name, address]) => Object.freeze({
		name: String(name),
		address: normalizeAddress(address)
	})).sort((a, b) => a.address - b.address || a.name.localeCompare(b.name)));
}
function normalizeLineMap(input, debugMap = {}) {
	const files = Array.from(debugMap.files || []);
	const origins = Array.from(debugMap.origins || []);
	const originLinks = /* @__PURE__ */ new Map();
	for (const link of debugMap.instructionOrigins || []) {
		const lineMapIndex = Math.trunc(Number(link?.lineMapIndex));
		const originIndex = Math.trunc(Number(link?.originIndex));
		if (!Number.isInteger(lineMapIndex) || !Number.isInteger(originIndex) || !origins[originIndex]) continue;
		originLinks.set(lineMapIndex, Object.freeze({
			origin: origins[originIndex],
			instructionId: link.instructionId || null
		}));
	}
	return Object.freeze(Array.from(input || []).map((entry, lineMapIndex) => ({
		entry,
		lineMapIndex
	})).filter(({ entry }) => Number.isFinite(Number(entry.startAddress ?? entry.address))).map(({ entry, lineMapIndex }) => {
		const originLink = originLinks.get(lineMapIndex) || null;
		const origin = originLink?.origin || {};
		const sourcePath = entry.sourcePath || files[origin.fileIndex] || null;
		const sourceKind = entry.sourceKind || origin.kind || null;
		const sourceLanguage = entry.sourceLanguage || origin.language || (String(sourceKind || "").startsWith("c-") || String(sourcePath || "").toLowerCase().endsWith(".c") ? "c" : null);
		const sourceLine = Number(entry.sourceLine || origin.line || 0);
		const startAddress = normalizeAddress(entry.startAddress ?? entry.address);
		const byteLength = Math.max(0, Number(entry.byteLength ?? (entry.endAddress ?? startAddress) - startAddress));
		return Object.freeze({
			sourceLine,
			sourcePath,
			sourceColumn: Number(entry.sourceColumn || origin.column || 0),
			sourceId: entry.sourceId || origin.id || null,
			sourceKind,
			sourceLanguage,
			sourceFunction: entry.sourceFunction || origin.functionName || null,
			sourceScope: entry.sourceScope || origin.scope || null,
			instructionId: entry.instructionId || originLink?.instructionId || null,
			generatedLine: Number(entry.generatedLine || sourceLine || 0),
			blockId: entry.blockId || null,
			startAddress,
			endAddress: normalizeAddress(entry.endAddress ?? startAddress + byteLength),
			byteLength,
			bytes: Object.freeze(Array.from(entry.bytes || []).map((value) => Number(value) & 255)),
			label: entry.label || null,
			mode: entry.mode || null,
			mnemonic: entry.mnemonic || "",
			operand: entry.operand || "",
			resolvedValue: Number.isFinite(Number(entry.resolvedValue)) ? Number(entry.resolvedValue) : null,
			targetAddress: entry.targetAddress !== null && entry.targetAddress !== void 0 && Number.isFinite(Number(entry.targetAddress)) ? normalizeAddress(entry.targetAddress) : null,
			relativeOffset: Number.isFinite(Number(entry.relativeOffset)) ? Math.trunc(Number(entry.relativeOffset)) : null
		});
	}).sort((a, b) => a.startAddress - b.startAddress || a.sourceLine - b.sourceLine));
}
function normalizeMemoryRanges(input) {
	return Object.freeze(Array.from(input || []).filter((range) => Number.isFinite(Number(range.startAddress ?? range.start))).map((range, index) => {
		const startAddress = normalizeAddress(range.startAddress ?? range.start);
		const byteLength = Math.max(0, Number(range.byteLength ?? (range.endAddress ?? range.end ?? startAddress) - startAddress));
		return Object.freeze({
			id: String(range.id || `range-${index + 1}`),
			kind: String(range.kind || "program"),
			startAddress,
			endAddress: normalizeAddress(range.endAddress ?? range.end ?? startAddress + byteLength),
			byteLength,
			source: range.source || null
		});
	}).sort((a, b) => a.startAddress - b.startAddress));
}
function resolveAddress(target, symbols, lineMap) {
	if (typeof target === "string") {
		const symbol = symbols.find((entry) => entry.name === target);
		if (symbol) return symbol.address;
		const lineMatch = target.match(/^line:(\d+)$/u);
		if (lineMatch) {
			const line = lineMap.find((entry) => entry.sourceLine === Number(lineMatch[1]));
			if (line) return line.startAddress;
		}
	}
	if (target && typeof target === "object") {
		if (target.address !== void 0) return normalizeAddress(target.address);
		if (target.label) return resolveAddress(String(target.label), symbols, lineMap);
		if (target.sourceLine !== void 0) return resolveAddress(`line:${target.sourceLine}`, symbols, lineMap);
	}
	return normalizeAddress(target);
}
function findSourceForPC(pc, lineMap, symbols, memoryRanges) {
	const address = normalizeAddress(pc);
	const line = findLineForAddress(address, lineMap);
	const symbol = [...symbols].reverse().find((entry) => entry.address <= address) || null;
	const range = memoryRanges.find((entry) => address >= entry.startAddress && address < entry.endAddress) || null;
	return Object.freeze({
		address,
		line,
		symbol,
		range
	});
}
function findSourceForPause(pc, stopAddress, lineMap, symbols, memoryRanges) {
	const current = findSourceForPC(pc, lineMap, symbols, memoryRanges);
	if (!(stopAddress !== null && stopAddress !== void 0 && Number.isFinite(Number(stopAddress)))) return Object.freeze({
		...current,
		sourceAddress: current.line ? current.address : null,
		stopAddress: null,
		usedStopProvenance: false
	});
	const stop = findSourceForPC(stopAddress, lineMap, symbols, memoryRanges);
	if (current.line) {
		const mergedLine = mergePauseCFunctionContext(current.line, stop.line);
		return Object.freeze({
			...current,
			line: mergedLine || current.line,
			sourceAddress: mergedLine ? stop.address : current.address,
			stopAddress: mergedLine ? stop.address : null,
			usedStopProvenance: Boolean(mergedLine)
		});
	}
	if (!stop.line) return Object.freeze({
		...current,
		sourceAddress: null,
		stopAddress: stop.address,
		usedStopProvenance: false
	});
	return Object.freeze({
		...current,
		line: stop.line,
		sourceAddress: stop.address,
		stopAddress: stop.address,
		usedStopProvenance: true
	});
}
function mergePauseCFunctionContext(currentLine, stopLine) {
	if (!currentLine || !stopLine || currentLine.sourceFunction || !stopLine.sourceFunction) return null;
	const currentPath = String(currentLine.sourcePath || "").replace(/\\/gu, "/").toLowerCase();
	if (!(currentPath === String(stopLine.sourcePath || "").replace(/\\/gu, "/").toLowerCase() && currentPath.endsWith(".c") && Number(currentLine.sourceLine) === Number(stopLine.sourceLine))) return null;
	return Object.freeze({
		...currentLine,
		sourceLanguage: currentLine.sourceLanguage || stopLine.sourceLanguage || "c",
		sourceFunction: stopLine.sourceFunction,
		sourceScope: currentLine.sourceScope || stopLine.sourceScope || null
	});
}
function findLineForAddress(address, lineMap) {
	let low = 0;
	let high = lineMap.length - 1;
	while (low <= high) {
		const middle = low + high >> 1;
		const entry = lineMap[middle];
		if (address < entry.startAddress) high = middle - 1;
		else if (address >= entry.endAddress && address !== entry.startAddress) low = middle + 1;
		else return entry;
	}
	return null;
}
function normalizeAddress(address) {
	const text = String(address).trim().replace(/^\$/u, "0x");
	const value = Number(text);
	if (!Number.isFinite(value) || value < 0) throw new RangeError("address must be a non-negative number");
	return Math.trunc(value) & 65535;
}
//#endregion
//#region src/web64-ide/assembler/cpu-profiles.mjs
var ASSEMBLY_CPU_PROFILES = Object.freeze({
	WEB64_6502: "web64-6502",
	MOS_6502_ILLEGAL: "mos6502-illegal",
	MOS_6502: "mos6502",
	WDC_65C02: "wdc65c02"
});
ASSEMBLY_CPU_PROFILES.WEB64_6502;
ASSEMBLY_CPU_PROFILES.MOS_6502_ILLEGAL;
var ASSEMBLY_ADDRESSING_MODE_FORCES = Object.freeze({
	ABSOLUTE: "absolute",
	ZERO_PAGE: "zero-page",
	IMMEDIATE: "imm",
	ZERO_PAGE_X: "zpx",
	ZERO_PAGE_Y: "zpy",
	INDEXED_INDIRECT_X: "indx",
	INDIRECT_INDEXED_Y: "indy",
	ABSOLUTE_X: "absx",
	ABSOLUTE_Y: "absy",
	INDIRECT: "ind",
	RELATIVE: "rel"
});
new Set(Object.values(ASSEMBLY_CPU_PROFILES));
new Set(Object.values(ASSEMBLY_ADDRESSING_MODE_FORCES));
//#endregion
//#region src/web64-ide/assembler/emission-ir.mjs
var ASSEMBLY_EMISSION_KINDS = Object.freeze({
	NOOP: "noop",
	LABEL: "label",
	DEFINE_SYMBOL: "define-symbol",
	SET_PROGRAM_COUNTER: "set-program-counter",
	BEGIN_MEMORY_BLOCK: "begin-memory-block",
	ALIGN_PROGRAM_COUNTER: "align-program-counter",
	PUSH_LOGICAL_PROGRAM_COUNTER: "push-logical-program-counter",
	POP_LOGICAL_PROGRAM_COUNTER: "pop-logical-program-counter",
	SET_CPU_PROFILE: "set-cpu-profile",
	BEGIN_ADDRESSING_HINT: "begin-addressing-hint",
	END_ADDRESSING_HINT: "end-addressing-hint",
	INSTRUCTION: "instruction",
	DATA: "data",
	FILL: "fill",
	IMPORT_BYTES: "import-bytes"
});
Object.freeze({
	empty: ASSEMBLY_EMISSION_KINDS.NOOP,
	label: ASSEMBLY_EMISSION_KINDS.LABEL,
	assignment: ASSEMBLY_EMISSION_KINDS.DEFINE_SYMBOL,
	org: ASSEMBLY_EMISSION_KINDS.SET_PROGRAM_COUNTER,
	instruction: ASSEMBLY_EMISSION_KINDS.INSTRUCTION,
	byte: ASSEMBLY_EMISSION_KINDS.DATA,
	text: ASSEMBLY_EMISSION_KINDS.DATA,
	word: ASSEMBLY_EMISSION_KINDS.DATA,
	fill: ASSEMBLY_EMISSION_KINDS.FILL,
	binary: ASSEMBLY_EMISSION_KINDS.IMPORT_BYTES
});
new Set(Object.values(ASSEMBLY_EMISSION_KINDS));
//#endregion
//#region src/web64-ide/assembler-6502.mjs
var MODE_SIZE = Object.freeze({
	imp: 1,
	acc: 1,
	imm: 2,
	zp: 2,
	zpx: 2,
	zpy: 2,
	abs: 3,
	absx: 3,
	absy: 3,
	ind: 3,
	indx: 2,
	indy: 2,
	izp: 2,
	zprel: 3,
	indabsx: 3,
	rel: 2
});
var OFFICIAL_6502_OPCODES = deepFreeze({
	ADC: {
		imm: 105,
		zp: 101,
		zpx: 117,
		abs: 109,
		absx: 125,
		absy: 121,
		indx: 97,
		indy: 113
	},
	AND: {
		imm: 41,
		zp: 37,
		zpx: 53,
		abs: 45,
		absx: 61,
		absy: 57,
		indx: 33,
		indy: 49
	},
	ASL: {
		acc: 10,
		zp: 6,
		zpx: 22,
		abs: 14,
		absx: 30
	},
	BCC: { rel: 144 },
	BCS: { rel: 176 },
	BEQ: { rel: 240 },
	BIT: {
		zp: 36,
		abs: 44
	},
	BMI: { rel: 48 },
	BNE: { rel: 208 },
	BPL: { rel: 16 },
	BRK: { imp: 0 },
	BVC: { rel: 80 },
	BVS: { rel: 112 },
	CLC: { imp: 24 },
	CLD: { imp: 216 },
	CLI: { imp: 88 },
	CLV: { imp: 184 },
	CMP: {
		imm: 201,
		zp: 197,
		zpx: 213,
		abs: 205,
		absx: 221,
		absy: 217,
		indx: 193,
		indy: 209
	},
	CPX: {
		imm: 224,
		zp: 228,
		abs: 236
	},
	CPY: {
		imm: 192,
		zp: 196,
		abs: 204
	},
	DEC: {
		zp: 198,
		zpx: 214,
		abs: 206,
		absx: 222
	},
	DEX: { imp: 202 },
	DEY: { imp: 136 },
	EOR: {
		imm: 73,
		zp: 69,
		zpx: 85,
		abs: 77,
		absx: 93,
		absy: 89,
		indx: 65,
		indy: 81
	},
	INC: {
		zp: 230,
		zpx: 246,
		abs: 238,
		absx: 254
	},
	INX: { imp: 232 },
	INY: { imp: 200 },
	JMP: {
		abs: 76,
		ind: 108
	},
	JSR: { abs: 32 },
	LDA: {
		imm: 169,
		zp: 165,
		zpx: 181,
		abs: 173,
		absx: 189,
		absy: 185,
		indx: 161,
		indy: 177
	},
	LDX: {
		imm: 162,
		zp: 166,
		zpy: 182,
		abs: 174,
		absy: 190
	},
	LDY: {
		imm: 160,
		zp: 164,
		zpx: 180,
		abs: 172,
		absx: 188
	},
	LSR: {
		acc: 74,
		zp: 70,
		zpx: 86,
		abs: 78,
		absx: 94
	},
	NOP: { imp: 234 },
	ORA: {
		imm: 9,
		zp: 5,
		zpx: 21,
		abs: 13,
		absx: 29,
		absy: 25,
		indx: 1,
		indy: 17
	},
	PHA: { imp: 72 },
	PHP: { imp: 8 },
	PLA: { imp: 104 },
	PLP: { imp: 40 },
	ROL: {
		acc: 42,
		zp: 38,
		zpx: 54,
		abs: 46,
		absx: 62
	},
	ROR: {
		acc: 106,
		zp: 102,
		zpx: 118,
		abs: 110,
		absx: 126
	},
	RTI: { imp: 64 },
	RTS: { imp: 96 },
	SBC: {
		imm: 233,
		zp: 229,
		zpx: 245,
		abs: 237,
		absx: 253,
		absy: 249,
		indx: 225,
		indy: 241
	},
	SEC: { imp: 56 },
	SED: { imp: 248 },
	SEI: { imp: 120 },
	STA: {
		zp: 133,
		zpx: 149,
		abs: 141,
		absx: 157,
		absy: 153,
		indx: 129,
		indy: 145
	},
	STX: {
		zp: 134,
		zpy: 150,
		abs: 142
	},
	STY: {
		zp: 132,
		zpx: 148,
		abs: 140
	},
	TAX: { imp: 170 },
	TAY: { imp: 168 },
	TSX: { imp: 186 },
	TXA: { imp: 138 },
	TXS: { imp: 154 },
	TYA: { imp: 152 }
});
var UNDOCUMENTED_6502_OPCODES = deepFreeze({
	AHX: {
		indy: 147,
		absy: 159
	},
	ALR: { imm: 75 },
	ANC: { imm: 11 },
	ARR: { imm: 107 },
	AXS: { imm: 203 },
	DCP: {
		indx: 195,
		zp: 199,
		abs: 207,
		indy: 211,
		zpx: 215,
		absy: 219,
		absx: 223
	},
	ISC: {
		indx: 227,
		zp: 231,
		abs: 239,
		indy: 243,
		zpx: 247,
		absy: 251,
		absx: 255
	},
	ISB: {
		indx: 227,
		zp: 231,
		abs: 239,
		indy: 243,
		zpx: 247,
		absy: 251,
		absx: 255
	},
	JAM: { imp: 2 },
	KIL: { imp: 2 },
	LAS: { absy: 187 },
	LAX: {
		indx: 163,
		zp: 167,
		abs: 175,
		indy: 179,
		zpy: 183,
		absy: 191
	},
	RLA: {
		indx: 35,
		zp: 39,
		abs: 47,
		indy: 51,
		zpx: 55,
		absy: 59,
		absx: 63
	},
	RRA: {
		indx: 99,
		zp: 103,
		abs: 111,
		indy: 115,
		zpx: 119,
		absy: 123,
		absx: 127
	},
	SAX: {
		indx: 131,
		zp: 135,
		abs: 143,
		zpy: 151
	},
	SBX: { imm: 203 },
	SHA: {
		indy: 147,
		absy: 159
	},
	SHX: { absy: 158 },
	SHY: { absx: 156 },
	SLO: {
		indx: 3,
		zp: 7,
		abs: 15,
		indy: 19,
		zpx: 23,
		absy: 27,
		absx: 31
	},
	SRE: {
		indx: 67,
		zp: 71,
		abs: 79,
		indy: 83,
		zpx: 87,
		absy: 91,
		absx: 95
	},
	TAS: { absy: 155 },
	XAA: { imm: 139 }
});
var ALL_6502_OPCODES = deepFreeze(mergeOpcodeTables(OFFICIAL_6502_OPCODES, UNDOCUMENTED_6502_OPCODES, { NOP: {
	imm: 128,
	zp: 4,
	zpx: 20,
	abs: 12,
	absx: 28
} }));
var KICK_6502_ILLEGAL_OPCODES = deepFreeze(mergeOpcodeTables(ALL_6502_OPCODES, {
	ANE: { imm: 139 },
	ANC2: { imm: 43 },
	ASR: { imm: 75 },
	DCM: UNDOCUMENTED_6502_OPCODES.DCP,
	INS: UNDOCUMENTED_6502_OPCODES.ISC,
	LAE: { absy: 187 },
	LAX: { imm: 171 },
	LDS: { absy: 187 },
	LXA: { imm: 171 },
	SBC2: { imm: 235 },
	SHS: { absy: 155 }
}));
var WDC_65C02_OPCODES = deepFreeze(mergeOpcodeTables(OFFICIAL_6502_OPCODES, {
	ADC: { izp: 114 },
	AND: { izp: 50 },
	BBR0: { zprel: 15 },
	BBR1: { zprel: 31 },
	BBR2: { zprel: 47 },
	BBR3: { zprel: 63 },
	BBR4: { zprel: 79 },
	BBR5: { zprel: 95 },
	BBR6: { zprel: 111 },
	BBR7: { zprel: 127 },
	BBS0: { zprel: 143 },
	BBS1: { zprel: 159 },
	BBS2: { zprel: 175 },
	BBS3: { zprel: 191 },
	BBS4: { zprel: 207 },
	BBS5: { zprel: 223 },
	BBS6: { zprel: 239 },
	BBS7: { zprel: 255 },
	BIT: {
		imm: 137,
		zpx: 52,
		absx: 60
	},
	BRA: { rel: 128 },
	CMP: { izp: 210 },
	DEC: { imp: 58 },
	EOR: { izp: 82 },
	INC: { imp: 26 },
	JMP: { indabsx: 124 },
	LDA: { izp: 178 },
	ORA: { izp: 18 },
	PHX: { imp: 218 },
	PHY: { imp: 90 },
	PLX: { imp: 250 },
	PLY: { imp: 122 },
	RMB0: { zp: 7 },
	RMB1: { zp: 23 },
	RMB2: { zp: 39 },
	RMB3: { zp: 55 },
	RMB4: { zp: 71 },
	RMB5: { zp: 87 },
	RMB6: { zp: 103 },
	RMB7: { zp: 119 },
	SBC: { izp: 242 },
	SMB0: { zp: 135 },
	SMB1: { zp: 151 },
	SMB2: { zp: 167 },
	SMB3: { zp: 183 },
	SMB4: { zp: 199 },
	SMB5: { zp: 215 },
	SMB6: { zp: 231 },
	SMB7: { zp: 247 },
	STA: { izp: 146 },
	STP: { imp: 219 },
	STZ: {
		zp: 100,
		zpx: 116,
		abs: 156,
		absx: 158
	},
	TRB: {
		zp: 20,
		abs: 28
	},
	TSB: {
		zp: 4,
		abs: 12
	},
	WAI: { imp: 203 }
}));
Object.freeze({
	[ASSEMBLY_CPU_PROFILES.WEB64_6502]: ALL_6502_OPCODES,
	[ASSEMBLY_CPU_PROFILES.MOS_6502_ILLEGAL]: KICK_6502_ILLEGAL_OPCODES,
	[ASSEMBLY_CPU_PROFILES.MOS_6502]: OFFICIAL_6502_OPCODES,
	[ASSEMBLY_CPU_PROFILES.WDC_65C02]: WDC_65C02_OPCODES
});
createOpcodeInfoIndex(ALL_6502_OPCODES);
function mergeOpcodeTables(...tables) {
	const result = {};
	for (const table of tables) for (const [mnemonic, modes] of Object.entries(table)) result[mnemonic] = {
		...result[mnemonic] || {},
		...modes
	};
	return result;
}
function createOpcodeInfoIndex(table) {
	const index = /* @__PURE__ */ new Map();
	for (const [mnemonic, modes] of Object.entries(table)) for (const [mode, opcode] of Object.entries(modes)) if (!index.has(opcode)) index.set(opcode, Object.freeze({
		mnemonic,
		mode,
		size: MODE_SIZE[mode]
	}));
	return index;
}
function deepFreeze(value) {
	Object.freeze(value);
	for (const child of Object.values(value)) if (child && typeof child === "object" && !Object.isFrozen(child)) deepFreeze(child);
	return value;
}
//#endregion
//#region src/web64-ide/c-compiler/backend-records.mjs
var BRANCH_OPCODES = new Set([
	"bcc",
	"bcs",
	"beq",
	"bmi",
	"bne",
	"bpl",
	"bvc",
	"bvs"
]);
Object.freeze([
	Object.freeze({
		start: 53248,
		end: 54271,
		className: "vic"
	}),
	Object.freeze({
		start: 54272,
		end: 55295,
		className: "sid"
	}),
	Object.freeze({
		start: 55296,
		end: 56319,
		className: "color-ram"
	}),
	Object.freeze({
		start: 56320,
		end: 56831,
		className: "cia"
	}),
	Object.freeze({
		start: 65409,
		end: 65534,
		className: "kernal-rom"
	})
]);
function instructionCost(bytes, best, worst = best, pageCross = false) {
	return Object.freeze({
		bytes,
		best,
		worst,
		pageCross
	});
}
var COSTS = /* @__PURE__ */ new Map();
function defineCosts(opcodes, modes) {
	for (const opcode of opcodes) for (const [mode, value] of Object.entries(modes)) COSTS.set(opcode + ":" + mode, instructionCost(...value));
}
defineCosts([
	"adc",
	"and",
	"cmp",
	"eor",
	"lda",
	"ora",
	"sbc"
], {
	immediate: [2, 2],
	"zero-page": [2, 3],
	"zero-page-x": [2, 4],
	absolute: [3, 4],
	"absolute-x": [
		3,
		4,
		5,
		true
	],
	"absolute-y": [
		3,
		4,
		5,
		true
	],
	"indexed-indirect-x": [2, 6],
	"indirect-indexed-y": [
		2,
		5,
		6,
		true
	]
});
defineCosts([
	"asl",
	"lsr",
	"rol",
	"ror"
], {
	accumulator: [1, 2],
	"zero-page": [2, 5],
	"zero-page-x": [2, 6],
	absolute: [3, 6],
	"absolute-x": [3, 7]
});
defineCosts(["dec", "inc"], {
	"zero-page": [2, 5],
	"zero-page-x": [2, 6],
	absolute: [3, 6],
	"absolute-x": [3, 7]
});
defineCosts(["sta"], {
	"zero-page": [2, 3],
	"zero-page-x": [2, 4],
	absolute: [3, 4],
	"absolute-x": [3, 5],
	"absolute-y": [3, 5],
	"indexed-indirect-x": [2, 6],
	"indirect-indexed-y": [2, 6]
});
defineCosts(["stx"], {
	"zero-page": [2, 3],
	"zero-page-y": [2, 4],
	absolute: [3, 4]
});
defineCosts(["sty"], {
	"zero-page": [2, 3],
	"zero-page-x": [2, 4],
	absolute: [3, 4]
});
defineCosts(["ldx"], {
	immediate: [2, 2],
	"zero-page": [2, 3],
	"zero-page-y": [2, 4],
	absolute: [3, 4],
	"absolute-y": [
		3,
		4,
		5,
		true
	]
});
defineCosts(["ldy"], {
	immediate: [2, 2],
	"zero-page": [2, 3],
	"zero-page-x": [2, 4],
	absolute: [3, 4],
	"absolute-x": [
		3,
		4,
		5,
		true
	]
});
defineCosts(["bit"], {
	"zero-page": [2, 3],
	absolute: [3, 4]
});
defineCosts(["cpx", "cpy"], {
	immediate: [2, 2],
	"zero-page": [2, 3],
	absolute: [3, 4]
});
defineCosts(["jmp"], {
	absolute: [3, 3],
	indirect: [3, 5]
});
defineCosts(["jsr"], { absolute: [3, 6] });
for (const opcode of BRANCH_OPCODES) COSTS.set(opcode + ":relative", instructionCost(2, 2, 4, true));
for (const [opcode, cycles] of Object.entries({
	brk: 7,
	clc: 2,
	cld: 2,
	cli: 2,
	clv: 2,
	dex: 2,
	dey: 2,
	inx: 2,
	iny: 2,
	nop: 2,
	pha: 3,
	php: 3,
	pla: 4,
	plp: 4,
	rti: 6,
	rts: 6,
	sec: 2,
	sed: 2,
	sei: 2,
	tax: 2,
	tay: 2,
	tsx: 2,
	txa: 2,
	txs: 2,
	tya: 2
})) COSTS.set(opcode + ":implied", instructionCost(1, cycles));
var WEB64_C_6502_COST_TABLE = Object.freeze(Object.fromEntries([...COSTS.entries()].sort(([left], [right]) => left.localeCompare(right))));
//#endregion
//#region src/web64-ide/profiler/timing.mjs
var MODES = {
	imp: "implied",
	acc: "accumulator",
	imm: "immediate",
	zp: "zero-page",
	zpx: "zero-page-x",
	zpy: "zero-page-y",
	abs: "absolute",
	absx: "absolute-x",
	absy: "absolute-y",
	ind: "indirect",
	indx: "indexed-indirect-x",
	indy: "indirect-indexed-y",
	rel: "relative"
};
var BRANCH = {
	BPL: [128, false],
	BMI: [128, true],
	BVC: [64, false],
	BVS: [64, true],
	BCC: [1, false],
	BCS: [1, true],
	BNE: [2, false],
	BEQ: [2, true]
};
var OPCODES = new Array(256).fill(null);
for (const [mnemonic, modes] of Object.entries(OFFICIAL_6502_OPCODES)) for (const [mode, opcode] of Object.entries(modes)) {
	const cost = WEB64_C_6502_COST_TABLE[mnemonic.toLowerCase() + ":" + MODES[mode]];
	if (!cost || OPCODES[opcode]) throw new Error("Inconsistent public 6502 timing tables");
	OPCODES[opcode] = Object.freeze({
		opcode,
		mnemonic,
		mode,
		...cost
	});
}
Object.freeze(OPCODES);
function profilerOpcode(opcode) {
	return OPCODES[opcode] ?? null;
}
function describeProfilerInstruction(pc, fetched, kind = "instruction") {
	if (kind !== "instruction") return {
		bytes: [],
		text: "Interrupt entry"
	};
	const op = profilerOpcode(fetched & 255), byte = (n) => "$" + n.toString(16).padStart(2, "0");
	if (!op) return {
		bytes: [fetched & 255],
		text: `${byte(fetched & 255)} (unsupported opcode)`
	};
	const bytes = Array.from({ length: op.bytes }, (_, i) => fetched >>> 8 * i & 255);
	const lo = byte(fetched >>> 8 & 255), word = "$" + (fetched >>> 8 & 65535).toString(16).padStart(4, "0");
	const target = "$" + (pc + 2 + ((fetched >>> 8 & 255) << 24 >> 24) & 65535).toString(16).padStart(4, "0");
	const operand = {
		imp: "",
		acc: "A",
		imm: "#" + lo,
		zp: lo,
		zpx: lo + ",X",
		zpy: lo + ",Y",
		abs: word,
		absx: word + ",X",
		absy: word + ",Y",
		ind: "(" + word + ")",
		indx: "(" + lo + ",X)",
		indy: "(" + lo + "),Y",
		rel: target
	}[op.mode];
	return {
		bytes,
		text: op.mnemonic + (operand ? " " + operand : "")
	};
}
function uint(value, maximum, name) {
	if (!Number.isInteger(value) || value < 0 || value > maximum) throw new RangeError("Invalid observed " + name);
	return value;
}
function observeProfilerTiming({ pc, nextPC, fetched, registers, cpuCycles, kind = 0 }) {
	uint(pc, 65535, "PC");
	uint(nextPC, 65535, "next PC");
	uint(fetched, 4294967295, "fetched bytes");
	uint(registers, 4294967295, "registers");
	uint(cpuCycles, 4294967295, "CPU cycles");
	uint(kind, 4294967295, "kind");
	const type = kind & 255;
	const base = {
		actual: cpuCycles,
		staticKnown: false,
		expected: null,
		matches: null,
		branchTaken: null,
		branchPage: null,
		indexedReadPage: null,
		penaltyEvidence: "unavailable"
	};
	if (type === 1) return {
		...base,
		classification: "interrupt-entry"
	};
	if (type !== 0) return {
		...base,
		classification: "not-instruction"
	};
	const op = profilerOpcode(fetched & 255);
	if (!op) return {
		...base,
		classification: "unsupported-opcode"
	};
	const result = {
		...base,
		classification: "instruction",
		opcode: op.opcode,
		mnemonic: op.mnemonic,
		mode: op.mode,
		length: op.bytes,
		staticKnown: true,
		best: op.best,
		worst: op.worst,
		expected: op.best,
		branchTaken: 0,
		branchPage: 0,
		indexedReadPage: 0,
		penaltyEvidence: "fixed"
	};
	if (op.mode === "rel") {
		const [mask, condition] = BRANCH[op.mnemonic];
		const taken = Boolean(registers >>> 24 & mask) === condition;
		const after = pc + 2 & 65535;
		const target = after + ((fetched >>> 8 & 255) << 24 >> 24) & 65535;
		result.branchTaken = Number(taken);
		result.branchPage = Number(taken && (after & 65280) !== (target & 65280));
		result.expected += result.branchTaken + result.branchPage;
		result.penaltyEvidence = "fetched-operand-and-pre-status";
		if (nextPC !== (taken ? target : after)) return {
			...result,
			matches: false,
			classification: "control-flow-mismatch"
		};
	} else if (op.pageCross && (op.mode === "absx" || op.mode === "absy")) {
		const index = op.mode === "absx" ? registers & 255 : registers >>> 8 & 255;
		result.indexedReadPage = Number((fetched >>> 8 & 255) + index > 255);
		result.expected += result.indexedReadPage;
		result.penaltyEvidence = "fetched-operand-and-pre-index";
	} else if (op.pageCross && op.mode === "indy") {
		if (cpuCycles !== op.best && cpuCycles !== op.worst) return {
			...result,
			expected: null,
			indexedReadPage: null,
			matches: false,
			classification: "timing-mismatch",
			penaltyEvidence: "unavailable"
		};
		result.indexedReadPage = cpuCycles - op.best;
		result.expected = cpuCycles;
		result.penaltyEvidence = "native-progress-cost-only";
	}
	result.matches = result.expected === cpuCycles;
	if (!result.matches) result.classification = "timing-mismatch";
	return result;
}
//#endregion
//#region src/web64-ide/profiler/provenance.mjs
var MAX_LINES = 16384, MAX_STRINGS = 512 * 1024, COLS = 15;
var TEXT_COLUMNS = {
	sourcePath: 3,
	sourceId: 6,
	sourceKind: 7,
	sourceLanguage: 8,
	sourceFunction: 9,
	sourceScope: 10,
	instructionId: 11,
	blockId: 13
};
var encoder$1 = new TextEncoder(), decoder$1 = new TextDecoder("utf-8", { fatal: true });
var digestHex = (buffer) => Array.from(new Uint8Array(buffer), (n) => n.toString(16).padStart(2, "0")).join("");
function packed(bytes, start, length) {
	let word = 0;
	for (let i = 0; i < length; i++) word |= bytes[start + i] << i * 8;
	return word >>> 0;
}
var ProfilerArtifact = class {
	#bytes;
	#rows;
	#strings;
	#budget;
	#reservation;
	constructor(bytes, rows, strings, descriptor, budget, reservation) {
		this.#bytes = bytes;
		this.#rows = rows;
		this.#strings = strings;
		this.#budget = budget;
		this.#reservation = reservation;
		this.descriptor = Object.freeze(descriptor);
		Object.freeze(this);
	}
	#live() {
		if (!this.#reservation) throw new Error("Profiler artifact was disposed");
	}
	transferManifest() {
		this.#live();
		return {
			descriptor: this.descriptor,
			bytes: this.#bytes.slice(),
			rows: this.#rows.slice(),
			strings: this.#strings.slice()
		};
	}
	verifyRange(physicalStart, observed) {
		this.#live();
		profilerUint(physicalStart, "physical start", 65535);
		if (!(observed instanceof Uint8Array) || !observed.length) throw new TypeError("Verified load bytes required");
		const offset = physicalStart - this.descriptor.loadAddress;
		if (offset < 0 || offset > this.#bytes.length - observed.length) return false;
		for (let i = 0; i < observed.length; i++) if (this.#bytes[offset + i] !== observed[i]) return false;
		return true;
	}
	sourceAt(physicalPC, fetched, length) {
		this.#live();
		const rows = this.#rows, count = rows.length / COLS;
		let lo = 0, hi = count;
		while (lo < hi) {
			const mid = lo + hi >>> 1;
			if (rows[mid * COLS] < physicalPC) lo = mid + 1;
			else hi = mid;
		}
		let found = -1;
		for (let i = lo; i < count && rows[i * COLS] === physicalPC; i++) {
			const n = i * COLS;
			if (rows[n + 1] !== length || rows[n + 2] !== fetched) continue;
			if (found >= 0) {
				for (let c = 3; c < COLS; c++) if (rows[n + c] !== rows[found + c]) return {
					source: null,
					reason: "ambiguous-source"
				};
			}
			found = n;
		}
		if (found < 0) return {
			source: null,
			reason: "unmapped-or-modified"
		};
		const strings = new DataView(this.#strings.buffer);
		const read = (index) => {
			if (!index) return null;
			const offset = index - 1, length = strings.getUint32(offset, true);
			return decoder$1.decode(this.#strings.subarray(offset + 4, offset + 4 + length));
		};
		const source = {
			sourceLine: rows[found + 4],
			sourceColumn: rows[found + 5],
			generatedLine: rows[found + 12]
		};
		for (const [key, column] of Object.entries(TEXT_COLUMNS)) source[key] = read(rows[found + column]);
		source.aliases = Object.freeze(JSON.parse(read(rows[found + 14])));
		return {
			source: Object.freeze(source),
			reason: null
		};
	}
	dispose() {
		if (!this.#reservation) return;
		this.#budget.release(this.#reservation);
		this.#reservation = null;
		this.#bytes = this.#rows = this.#strings = null;
	}
};
async function importProfilerArtifact(manifest, { storage }) {
	if (!(storage instanceof ProfilerStorage)) throw new TypeError("Shared profiler storage required");
	const d = manifest?.descriptor;
	profilerText(d?.targetId, "target id");
	if (d.version !== 1 || !/^[a-f0-9]{64}$/u.test(d.digest) || !/^[a-f0-9]{64}$/u.test(d.buildDigest)) throw new Error("Invalid profiler artifact digest");
	profilerUint(d.loadAddress, "load address", 65535);
	profilerUint(d.length, "artifact length", 65536);
	profilerUint(d.sourceCount, "source count", MAX_LINES);
	if (!d.length || d.length + d.loadAddress > 65536 || !(manifest.bytes instanceof Uint8Array) || manifest.bytes.length !== d.length || !(manifest.rows instanceof Uint32Array) || manifest.rows.length !== d.sourceCount * COLS || !(manifest.strings instanceof Uint8Array) || manifest.strings.length > MAX_STRINGS) throw new Error("Invalid profiler manifest bounds");
	const arrays = [
		manifest.bytes,
		manifest.rows,
		manifest.strings
	];
	if (arrays.some((a) => !(a.buffer instanceof ArrayBuffer) || a.byteOffset || a.byteLength !== a.buffer.byteLength) || new Set(arrays.map((a) => a.buffer)).size !== 3) throw new Error("Profiler manifest requires independent owned buffers");
	const header = encoder$1.encode(JSON.stringify({
		version: 1,
		targetId: d.targetId,
		buildDigest: d.buildDigest,
		loadAddress: d.loadAddress,
		length: d.length,
		rows: d.sourceCount
	}));
	const owned = arrays.reduce((sum, a) => sum + a.byteLength, header.length);
	const reservation = storage.reserve("analysis", owned);
	let scratch;
	try {
		scratch = storage.reserve("staging", owned);
		const { bytes, rows, strings } = structuredClone({
			bytes: manifest.bytes,
			rows: manifest.rows,
			strings: manifest.strings
		}, { transfer: arrays.map((a) => a.buffer) });
		const input = new Uint8Array(owned);
		input.set(header);
		input.set(bytes, header.length);
		const v = new DataView(input.buffer);
		for (let i = 0; i < rows.length; i++) v.setUint32(header.length + bytes.length + i * 4, rows[i], true);
		input.set(strings, header.length + bytes.length + rows.byteLength);
		if (digestHex(await crypto.subtle.digest("SHA-256", input)) !== d.digest) throw new Error("Profiler artifact digest mismatch");
		const offsets = new Set([0]), sv = new DataView(strings.buffer);
		for (let offset = 0; offset < strings.length;) {
			if (offset + 4 > strings.length) throw new Error("Truncated profiler source dictionary");
			const length = sv.getUint32(offset, true);
			if (length > 32768 || length > strings.length - offset - 4) throw new Error("Invalid profiler source string");
			decoder$1.decode(strings.subarray(offset + 4, offset + 4 + length));
			offsets.add(offset + 1);
			offset += length + 4;
		}
		for (let n = 0; n < rows.length; n += COLS) {
			const pc = rows[n], length = rows[n + 1], offset = pc - d.loadAddress;
			if (pc > 65535 || n && pc < rows[n - COLS] || length < 1 || length > 3 || offset < 0 || offset > bytes.length - length || rows[n + 2] !== packed(bytes, offset, length)) throw new Error("Invalid physical profiler source range");
			for (const c of [...Object.values(TEXT_COLUMNS), 14]) if (!offsets.has(rows[n + c])) throw new Error("Invalid profiler source reference");
			const a = rows[n + 14] - 1;
			if (a < 0) throw new Error("Missing profiler source aliases");
			const aliases = JSON.parse(decoder$1.decode(strings.subarray(a + 4, a + 4 + sv.getUint32(a, true))));
			if (!Array.isArray(aliases) || aliases.length > 16 || aliases.some((s) => typeof s !== "string" || s.length > 256)) throw new Error("Invalid profiler aliases");
		}
		return new ProfilerArtifact(bytes, rows, strings, {
			version: 1,
			digest: d.digest,
			buildDigest: d.buildDigest,
			targetId: d.targetId,
			loadAddress: d.loadAddress,
			length: d.length,
			sourceCount: d.sourceCount,
			ownedBytes: owned
		}, storage, reservation);
	} catch (error) {
		storage.release(reservation);
		throw error;
	} finally {
		if (scratch) storage.release(scratch);
	}
}
async function createProfilerArtifact(result, { targetId, buildDigest, storage } = {}) {
	if (!(storage instanceof ProfilerStorage)) throw new TypeError("Shared profiler storage is required");
	profilerText(targetId, "target id");
	if (typeof buildDigest !== "string" || !/^[a-f0-9]{64}$/u.test(buildDigest)) throw new TypeError("Exact build-input SHA-256 is required");
	if (result?.ok !== true || !(result.prgBytes instanceof Uint8Array) || result.prgBytes.length < 3 || result.prgBytes.length > 65538 || !Array.isArray(result.lineMap) || result.lineMap.length > MAX_LINES || (result.debugMap?.origins?.length || 0) > MAX_LINES || (result.debugMap?.instructionOrigins?.length || 0) > MAX_LINES) throw new RangeError("Invalid or oversized profiler build artifact");
	const loadAddress = result.prgBytes[0] | result.prgBytes[1] << 8, length = result.prgBytes.length - 2;
	if (loadAddress + length > 65536) throw new RangeError("Profiler artifact wraps memory");
	const scratch = storage.reserve("staging", 2 * 1048576);
	let reservation;
	try {
		const debug = createWeb64IdeDebugState(result);
		if (debug.symbols.length > MAX_LINES) throw new RangeError("Too many profiler symbols");
		const sources = debug.lineMap.filter((row) => row.mnemonic && row.mode && row.byteLength >= 1 && row.byteLength <= 3);
		const instructionAddresses = new Set(sources.map((row) => row.startAddress));
		const symbolRecords = result.symbolRecords || [];
		if (!Array.isArray(symbolRecords) || symbolRecords.length > MAX_LINES) throw new RangeError("Too many profiler symbol records");
		const constants = new Set(symbolRecords.filter((record) => record.kind === "constant").map((record) => record.name));
		const aliases = /* @__PURE__ */ new Map();
		for (const symbol of debug.symbols) {
			if (!instructionAddresses.has(symbol.address) || constants.has(symbol.name)) continue;
			profilerText(symbol.name, "symbol");
			const names = aliases.get(symbol.address) || [];
			if (names.length >= 16) throw new RangeError("Too many aliases at one profiler address");
			names.push(symbol.name);
			aliases.set(symbol.address, names);
		}
		const blobs = [], offsets = /* @__PURE__ */ new Map();
		const columns = new Uint32Array(sources.length * COLS);
		let stringBytes = 0;
		const intern = (value) => {
			if (value === null || value === void 0) return 0;
			if (typeof value !== "string" || value.length > 8192) throw new RangeError("Oversized profiler source reference");
			if (offsets.has(value)) return offsets.get(value);
			const bytes = encoder$1.encode(value);
			if (stringBytes + 4 + bytes.length > MAX_STRINGS) throw new RangeError("Profiler source dictionary full");
			const id = stringBytes + 1;
			offsets.set(value, id);
			blobs.push(bytes);
			stringBytes += 4 + bytes.length;
			return id;
		};
		for (let i = 0; i < sources.length; i++) {
			const row = sources[i], offset = row.startAddress - loadAddress;
			if (offset < 0 || offset > length - row.byteLength || row.bytes.length !== row.byteLength || row.bytes.some((b, j) => b !== result.prgBytes[offset + j + 2])) throw new Error("Profiler physical provenance does not match artifact bytes");
			const n = i * COLS;
			columns.set([
				row.startAddress,
				row.byteLength,
				packed(row.bytes, 0, row.byteLength)
			], n);
			for (const [key, column] of Object.entries(TEXT_COLUMNS)) columns[n + column] = intern(row[key]);
			columns[n + 4] = profilerUint(row.sourceLine, "source line");
			columns[n + 5] = profilerUint(row.sourceColumn, "source column");
			columns[n + 12] = profilerUint(row.generatedLine, "generated line");
			columns[n + 14] = intern(JSON.stringify(aliases.get(row.startAddress) || []));
		}
		const header = encoder$1.encode(JSON.stringify({
			version: 1,
			targetId,
			buildDigest,
			loadAddress,
			length,
			rows: sources.length
		}));
		const owned = length + columns.byteLength + stringBytes + header.length;
		reservation = storage.reserve("analysis", owned);
		const bytes = result.prgBytes.slice(2), strings = new Uint8Array(stringBytes);
		let cursor = 0;
		const stringView = new DataView(strings.buffer);
		for (const blob of blobs) {
			stringView.setUint32(cursor, blob.length, true);
			strings.set(blob, cursor + 4);
			cursor += 4 + blob.length;
		}
		const hashInput = new Uint8Array(header.length + bytes.length + columns.byteLength + strings.length);
		hashInput.set(header);
		hashInput.set(bytes, header.length);
		const view = new DataView(hashInput.buffer);
		for (let i = 0; i < columns.length; i++) view.setUint32(header.length + bytes.length + i * 4, columns[i], true);
		hashInput.set(strings, header.length + bytes.length + columns.byteLength);
		return new ProfilerArtifact(bytes, columns, strings, {
			version: 1,
			digest: digestHex(await crypto.subtle.digest("SHA-256", hashInput)),
			targetId,
			buildDigest,
			loadAddress,
			length,
			sourceCount: sources.length,
			ownedBytes: owned
		}, storage, reservation);
	} catch (error) {
		if (reservation) storage.release(reservation);
		throw error;
	} finally {
		storage.release(scratch);
	}
}
var SPACE = new Set([
	"ram",
	"basic-rom",
	"kernal-rom",
	"character-rom",
	"cartridge-rom",
	"cartridge-ram"
]);
var ID_FIELDS = [
	"space",
	"instance",
	"mapping",
	"bank",
	"window"
];
function memoryIdentity(value) {
	if (!SPACE.has(value?.space)) return null;
	profilerText(value.instance, "memory instance");
	profilerText(value.window, "memory window");
	profilerUint(value.mapping, "mapping");
	if (value.space.startsWith("cartridge-")) profilerUint(value.bank, "cartridge bank");
	else if (value.bank !== null) throw new RangeError("Non-cartridge bank must be null");
	return Object.freeze(Object.fromEntries(ID_FIELDS.map((key) => [key, value[key]])));
}
var ProfilerExecutionBindings = class {
	#bindings = [];
	#session;
	#epoch;
	#captureId;
	constructor({ session, epoch, captureId }) {
		this.#session = profilerText(session, "session");
		this.#epoch = profilerUint(epoch, "epoch");
		this.#captureId = profilerUint(captureId, "capture id");
	}
	register({ artifact, physicalStart, runStart, observedBytes, memory, fromClock, untilClock = null }) {
		if (!(artifact instanceof ProfilerArtifact)) throw new TypeError("Immutable profiler artifact required");
		profilerUint(physicalStart, "physical start", 65535);
		profilerUint(runStart, "run start", 65535);
		profilerClock(fromClock);
		if (untilClock !== null && profilerClock(untilClock) <= fromClock) throw new RangeError("Invalid binding clock range");
		const identity = memoryIdentity(memory);
		if (!identity) throw new Error("Cannot register an unknown memory mapping");
		if (!artifact.verifyRange(physicalStart, observedBytes) || runStart + observedBytes.length > 65536) throw new Error("Execution binding bytes/range do not match artifact");
		if (this.#bindings.length >= 256) throw new RangeError("Profiler binding dictionary full");
		const binding = Object.freeze({
			artifact,
			physicalStart,
			runStart,
			length: observedBytes.length,
			fromClock,
			untilClock,
			memory: identity
		});
		this.#bindings.push(binding);
		return this.#bindings.length - 1;
	}
	resolve(observation) {
		const { session, epoch, captureId, pc, fetched, generation, nativeClock, memory, untilClock = null } = observation;
		profilerUint(pc, "PC", 65535);
		profilerUint(fetched, "fetched bytes");
		profilerClock(nativeClock);
		if (untilClock !== null && profilerClock(untilClock) <= nativeClock) throw new RangeError("Invalid observation clock range");
		const unknown = (reason) => Object.freeze({
			source: null,
			artifact: null,
			identity: null,
			reason
		});
		if (session !== this.#session || epoch !== this.#epoch || captureId !== this.#captureId) return unknown("stale-runtime");
		const mapped = memoryIdentity(memory);
		if (!mapped) return unknown("unknown-mapping");
		if (!Number.isInteger(generation) || generation < 0 || generation > 4294967295) return unknown("generation-unavailable");
		const opcode = profilerOpcode(fetched & 255);
		if (!opcode) return unknown("unsupported-instruction");
		const word = fetched & (opcode.bytes === 3 ? 16777215 : opcode.bytes === 2 ? 65535 : 255);
		const found = this.#bindings.filter((b) => pc >= b.runStart && pc + opcode.bytes <= b.runStart + b.length && (untilClock === null ? nativeClock >= b.fromClock : untilClock > b.fromClock) && (b.untilClock === null || nativeClock < b.untilClock) && ID_FIELDS.every((key) => b.memory[key] === mapped[key]));
		if (found.length !== 1) return unknown(found.length ? "ambiguous-binding" : "unregistered-mapping");
		const binding = found[0], physicalPC = binding.physicalStart + pc - binding.runStart;
		if (untilClock !== null && (binding.fromClock > nativeClock || binding.untilClock !== null && binding.untilClock < untilClock)) return unknown("binding-lifetime-incomplete");
		const resolved = binding.artifact.sourceAt(physicalPC, word, opcode.bytes);
		const artifact = resolved.source ? binding.artifact.descriptor.digest : null;
		const identity = Object.freeze({
			session,
			epoch,
			captureId,
			artifact,
			...mapped,
			pc,
			generation,
			fetched: word
		});
		return Object.freeze({
			...resolved,
			artifact,
			physicalPC,
			identity
		});
	}
	isStale(currentDigest) {
		return this.#bindings.some((b) => b.artifact.descriptor.digest !== currentDigest);
	}
};
//#endregion
//#region src/web64-ide/profiler/contexts.mjs
var PROFILER_CONTEXT_FLAGS = Object.freeze({
	unknown: 1,
	damagedReturn: 2,
	discardedByTXS: 4,
	restoredByStackMatch: 8,
	capacity: 16,
	openAtEnd: 32,
	unknownTarget: 64
});
var C = 8, CALL = 1, IRQ = 2, NMI = 3, BRK = 4;
var FLAGS = PROFILER_CONTEXT_FLAGS;
var ProfilerContexts = class {
	#nodes;
	#costs;
	#stack;
	#sp;
	#returns;
	#slots;
	#budget;
	#reservation;
	#count = 1;
	#depth = 0;
	#frames;
	#capacity;
	#expectedPC = null;
	#serial = 0;
	#totalCPU = 0;
	#totalStolen = 0;
	#finished = false;
	constructor({ storage, frames, capacity = 1024, depth = 64 }) {
		if (!(storage instanceof ProfilerStorage)) throw new TypeError("Shared profiler storage required");
		profilerUint(frames, "context frames", 16);
		profilerUint(capacity, "contexts", 4096);
		profilerUint(depth, "call depth", 64);
		if (!frames || capacity < 2 || !depth) throw new RangeError("Invalid context dimensions");
		const slots = 2 ** Math.ceil(Math.log2(capacity * 2));
		const bytes = capacity * C * 4 + capacity * frames * 4 * 4 + depth * 7 + slots * 4;
		this.#reservation = storage.reserve("analysis", bytes);
		this.#budget = storage;
		try {
			this.#nodes = new Uint32Array(capacity * C);
			this.#costs = new Uint32Array(capacity * frames * 4);
			this.#stack = new Uint32Array(depth);
			this.#sp = new Uint8Array(depth);
			this.#returns = new Uint16Array(depth);
			this.#slots = new Uint32Array(slots);
			this.#frames = frames;
			this.#capacity = capacity;
			this.#nodes[4] = FLAGS.unknown;
		} catch (error) {
			storage.release(this.#reservation);
			this.#reservation = null;
			throw error;
		}
	}
	#live() {
		if (!this.#reservation || this.#finished) throw new Error("Profiler contexts are closed");
	}
	#damage(flag) {
		for (let i = 0; i < this.#depth; i++) this.#nodes[this.#stack[i] * C + 4] |= flag;
		this.#nodes[4] |= flag;
		this.#depth = 0;
	}
	#enter(type, record, returnPC) {
		if (this.#depth === this.#stack.length) {
			this.#damage(FLAGS.capacity);
			return;
		}
		const parent = this.#depth ? this.#stack[this.#depth - 1] : 0;
		const known = Number.isInteger(record.targetIdentity) && record.targetIdentity > 0;
		const target = known ? profilerUint(record.targetIdentity, "target identity") : ++this.#serial;
		let node = 0, slot = 0;
		if (known) {
			const mask = this.#slots.length - 1;
			slot = (Math.imul(parent, 2654435761) ^ Math.imul(type, 2246822519) ^ Math.imul(record.pc, 3266489917) ^ target ^ record.nextPC) & mask;
			let probes = 0;
			for (; probes < 64; probes++, slot = slot + 1 & mask) {
				const i = this.#slots[slot];
				if (!i) break;
				const p = i * C;
				if (this.#nodes[p] === parent && this.#nodes[p + 1] === type && this.#nodes[p + 2] === record.nextPC && this.#nodes[p + 3] === record.pc && this.#nodes[p + 6] === target && !(this.#nodes[p + 4] & FLAGS.unknownTarget)) {
					node = i;
					break;
				}
			}
			if (probes === 64) {
				this.#damage(FLAGS.capacity);
				return;
			}
		}
		if (!node) {
			if (this.#count === this.#capacity) {
				this.#damage(FLAGS.capacity);
				return;
			}
			node = this.#count++;
			this.#nodes.set([
				parent,
				type,
				record.nextPC,
				record.pc,
				known ? 0 : FLAGS.unknownTarget,
				0,
				target,
				0
			], node * C);
			if (known) this.#slots[slot] = node;
		}
		this.#nodes[node * C + 5]++;
		this.#stack[this.#depth] = node;
		this.#sp[this.#depth] = record.sp;
		this.#returns[this.#depth] = returnPC;
		this.#depth++;
	}
	#charge(costs) {
		const current = this.#depth ? this.#stack[this.#depth - 1] : 0;
		for (const { frame, cpu, stolen } of costs) {
			const n = (current * this.#frames + frame) * 4;
			this.#costs[n] += cpu;
			this.#costs[n + 1] += stolen;
			const root = frame * 4;
			this.#costs[root + 2] += cpu;
			this.#costs[root + 3] += stolen;
			for (let i = 0; i < this.#depth; i++) {
				const p = (this.#stack[i] * this.#frames + frame) * 4;
				this.#costs[p + 2] += cpu;
				this.#costs[p + 3] += stolen;
			}
			this.#totalCPU += cpu;
			this.#totalStolen += stolen;
		}
	}
	consume(record, costs) {
		this.#live();
		profilerUint(record?.pc, "PC", 65535);
		profilerUint(record.nextPC, "next PC", 65535);
		profilerUint(record.sp, "stack pointer", 255);
		profilerUint(record.opcode, "opcode", 255);
		profilerUint(record.x, "X", 255);
		profilerUint(record.kind, "record kind", 1);
		if (!Array.isArray(costs) || costs.length > 17) throw new RangeError("Unbounded context costs");
		let add = 0;
		for (const part of costs) {
			profilerUint(part.frame, "frame", this.#frames - 1);
			profilerUint(part.cpu, "CPU cycles");
			profilerUint(part.stolen, "stall cycles");
			add += part.cpu + part.stolen;
		}
		if (add + this.#totalCPU + this.#totalStolen > 16 * 512 * 128) throw new RangeError("Context time exceeds capture bound");
		if (record.targetIdentity !== null && record.targetIdentity !== void 0) profilerUint(record.targetIdentity, "target identity");
		if (this.#expectedPC !== null && record.pc !== this.#expectedPC) this.#damage(FLAGS.damagedReturn);
		this.#expectedPC = record.nextPC;
		if (record.kind === 1 || record.opcode === 0) {
			const type = record.kind === 0 ? BRK : record.vector === 65530 ? NMI : IRQ;
			this.#enter(type, record, record.kind === 0 ? record.pc + 2 & 65535 : record.pc);
		}
		this.#charge(costs);
		if (record.kind === 1 || record.opcode === 0) return;
		if (record.opcode === 32) this.#enter(CALL, record, record.pc + 3 & 65535);
		else if (record.opcode === 96 || record.opcode === 64) {
			const top = this.#depth - 1, node = top >= 0 ? this.#stack[top] : 0;
			const call = node && this.#nodes[node * C + 1] === CALL;
			if (top < 0 || call !== (record.opcode === 96) || record.nextPC !== this.#returns[top] || record.sp !== (this.#sp[top] - (call ? 2 : 3) & 255)) this.#damage(FLAGS.damagedReturn);
			else this.#depth--;
		} else if (record.opcode === 154 && record.x !== record.sp) {
			let match = -1, matches = 0;
			for (let i = 0; i < this.#depth; i++) if (this.#sp[i] === record.x) {
				match = i;
				matches++;
			}
			if (matches !== 1) this.#damage(FLAGS.discardedByTXS);
			else {
				for (let i = match; i < this.#depth; i++) this.#nodes[this.#stack[i] * C + 4] |= FLAGS.discardedByTXS;
				this.#depth = match;
				const current = match ? this.#stack[match - 1] : 0;
				this.#nodes[current * C + 4] |= FLAGS.restoredByStackMatch;
			}
		}
	}
	finish() {
		this.#live();
		for (let i = 0; i < this.#depth; i++) this.#nodes[this.#stack[i] * C + 4] |= FLAGS.openAtEnd;
		this.#finished = true;
		return Object.freeze({
			count: this.#count,
			cpu: this.#totalCPU,
			stolen: this.#totalStolen,
			confidence: "inferred"
		});
	}
	row(index, selectedFrame = null) {
		if (!this.#reservation) throw new Error("Profiler contexts disposed");
		profilerUint(index, "context index", this.#count - 1);
		if (selectedFrame !== null) profilerUint(selectedFrame, "selected frame", this.#frames - 1);
		const n = index * C, totals = [
			0,
			0,
			0,
			0
		];
		let minimum = Infinity, maximum = 0;
		for (let frame = selectedFrame ?? 0; frame < (selectedFrame === null ? this.#frames : selectedFrame + 1); frame++) {
			const p = (index * this.#frames + frame) * 4;
			for (let c = 0; c < 4; c++) totals[c] += this.#costs[p + c];
			const elapsed = this.#costs[p] + this.#costs[p + 1];
			minimum = Math.min(minimum, elapsed);
			maximum = Math.max(maximum, elapsed);
		}
		return Object.freeze({
			index,
			parent: this.#nodes[n],
			kind: [
				"unknown",
				"call",
				"irq",
				"nmi",
				"brk"
			][this.#nodes[n + 1]],
			pc: this.#nodes[n + 2],
			callSite: this.#nodes[n + 3],
			flags: this.#nodes[n + 4],
			calls: this.#nodes[n + 5],
			targetIdentity: this.#nodes[n + 4] & FLAGS.unknownTarget ? null : this.#nodes[n + 6],
			exclusiveCPU: totals[0],
			exclusiveStolen: totals[1],
			inclusiveCPU: totals[2],
			inclusiveStolen: totals[3],
			minimum,
			maximum,
			mean: (totals[0] + totals[1]) / (selectedFrame === null ? this.#frames : 1),
			confidence: "inferred"
		});
	}
	dispose() {
		if (!this.#reservation) return;
		this.#budget.release(this.#reservation);
		this.#reservation = null;
		this.#nodes = this.#costs = this.#stack = this.#sp = this.#returns = this.#slots = null;
	}
};
//#endregion
//#region src/web64-ide/profiler/capture-format.mjs
var MAGIC = 1345599063, META_CAP = 65536, CHUNK = 65536;
var encoder = new TextEncoder(), decoder = new TextDecoder("utf-8", { fatal: true });
var TABLES = Object.freeze({
	records: 48,
	identities: 64,
	frames: 32,
	aggregates: 48
});
var MAX = {
	records: Math.floor(8 * 1048576 / 48),
	identities: 16384,
	frames: 16,
	aggregates: 32768
};
var REASONS = new Set([
	"overflow",
	"clock-discontinuity",
	"accounting",
	"cancelled",
	"allocation",
	"dictionary-full",
	"reset",
	"model-change",
	"cpu-jam"
]);
var KEYS = [
	"version",
	"core",
	"nativeBuild",
	"session",
	"epoch",
	"captureId",
	"mode",
	"frames",
	"lines",
	"cyclesPerLine",
	"model",
	"colorLatency",
	"start",
	"limit",
	"committedUntil",
	"complete",
	"reason",
	"capabilities",
	"tables",
	"artifacts",
	"memories"
];
function fields(object, allowed) {
	if (!object || typeof object !== "object" || Array.isArray(object) || Object.keys(object).some((key) => !allowed.includes(key))) throw new TypeError("Invalid profiler metadata fields");
}
function hash(value) {
	if (typeof value !== "string" || !/^[a-f0-9]{64}$/u.test(value)) throw new TypeError("Invalid profiler digest");
}
function profilerFileClock(pair) {
	if (!Array.isArray(pair) || pair.length !== 2) throw new TypeError("Invalid profiler clock words");
	return BigInt(profilerUint(pair[0], "clock low word")) | BigInt(profilerUint(pair[1], "clock high word")) << 32n;
}
function validateProfilerFileMetadata(meta, payloadLength) {
	fields(meta, KEYS);
	if (meta.version !== 1 || meta.core !== "x64sc" || meta.capabilities !== 1) throw new Error("Unsupported profiler capture schema/capabilities");
	hash(meta.nativeBuild);
	profilerText(meta.session, "session");
	profilerText(meta.model, "model", 64);
	profilerUint(meta.epoch, "epoch");
	profilerUint(meta.captureId, "capture id");
	profilerUint(meta.colorLatency, "color latency", 1);
	profilerUint(meta.frames, "frame count", 16);
	profilerUint(meta.lines, "line count", 512);
	profilerUint(meta.cyclesPerLine, "cycles per line", 128);
	if (!meta.epoch || !meta.captureId || !meta.frames || !meta.lines || !meta.cyclesPerLine || !["aggregate", "detail"].includes(meta.mode) || typeof meta.complete !== "boolean" || (meta.complete ? meta.reason !== null : !REASONS.has(meta.reason))) throw new Error("Invalid profiler capture state");
	const start = profilerFileClock(meta.start), limit = profilerFileClock(meta.limit), committed = profilerFileClock(meta.committedUntil);
	if (limit - start !== BigInt(meta.frames * meta.lines * meta.cyclesPerLine) || committed < start || committed > limit || meta.complete && committed !== limit) throw new RangeError("Invalid profiler clock extent");
	profilerUint(payloadLength, "payload length", 16 * 1048576);
	if (!Array.isArray(meta.tables) || meta.tables.length !== 4) throw new Error("Four profiler tables are required");
	const regions = [], layout = {}, seen = /* @__PURE__ */ new Set();
	let detailBytes = 0, summaryBytes = 0;
	for (const table of meta.tables) {
		fields(table, [
			"name",
			"offset",
			"stride",
			"count"
		]);
		if (!Object.hasOwn(TABLES, table.name) || seen.has(table.name) || table.stride !== TABLES[table.name]) throw new Error("Invalid profiler table");
		seen.add(table.name);
		profilerUint(table.count, "table count", MAX[table.name]);
		profilerUint(table.offset, "table offset");
		const size = BigInt(table.count) * BigInt(table.stride), end = BigInt(table.offset) + size;
		if (table.offset % 8 || end > BigInt(payloadLength)) throw new RangeError("Profiler table outside aligned payload");
		if (size) regions.push([table.offset, Number(end)]);
		if (table.name === "records") detailBytes += Number(size);
		else summaryBytes += Number(size);
		layout[table.name] = Object.freeze({
			...table,
			byteLength: Number(size)
		});
	}
	regions.sort((a, b) => a[0] - b[0]);
	for (let i = 1; i < regions.length; i++) if (regions[i][0] < regions[i - 1][1]) throw new Error("Overlapping profiler tables");
	if (detailBytes > 8 * 1048576 || summaryBytes > 6 * 1048576 || layout.frames.count !== meta.frames || meta.mode === "aggregate" && layout.records.count) throw new RangeError("Profiler table budget/dimensions mismatch");
	if (!Array.isArray(meta.artifacts) || meta.artifacts.length > 32 || !Array.isArray(meta.memories) || meta.memories.length > 256) throw new RangeError("Profiler manifest dictionary full");
	for (const artifact of meta.artifacts) {
		fields(artifact, [
			"digest",
			"buildDigest",
			"targetId"
		]);
		hash(artifact.digest);
		hash(artifact.buildDigest);
		profilerText(artifact.targetId, "target id");
	}
	for (const memory of meta.memories) {
		fields(memory, [
			"space",
			"instance",
			"mapping",
			"bank",
			"window"
		]);
		if (![
			"unknown",
			"ram",
			"basic-rom",
			"kernal-rom",
			"character-rom",
			"cartridge-rom",
			"cartridge-ram"
		].includes(memory.space)) throw new Error("Unsupported profiler memory space");
		profilerText(memory.instance, "memory instance");
		profilerText(memory.window, "memory window");
		profilerUint(memory.mapping, "mapping");
		if (memory.space.startsWith("cartridge-")) profilerUint(memory.bank, "cartridge bank");
		else if (memory.bank !== null) throw new Error("Invalid non-cartridge bank");
	}
	return Object.freeze({
		layout: Object.freeze(layout),
		detailBytes,
		summaryBytes,
		start,
		limit,
		committed
	});
}
async function writeProfilerCaptureEnvelope(meta, tables, { storage, write }) {
	if (!(storage instanceof ProfilerStorage) || typeof write !== "function") throw new TypeError("Profiler storage and streaming sink required");
	const token = storage.reserve("staging", 131088);
	try {
		const canonical = {
			...meta,
			tables: []
		};
		let length = 0;
		for (const [name, stride] of Object.entries(TABLES)) {
			const bytes = tables?.[name];
			if (!(bytes instanceof Uint8Array) || bytes.byteLength % stride) throw new Error("Invalid profiler table bytes");
			canonical.tables.push({
				name,
				stride,
				count: bytes.byteLength / stride,
				offset: length
			});
			length += bytes.byteLength;
		}
		validateProfilerFileMetadata(canonical, length);
		const json = JSON.stringify(canonical);
		if (json.length > META_CAP) throw new RangeError("Profiler metadata is too large");
		const header = encoder.encode(json);
		if (header.byteLength > META_CAP) throw new RangeError("Profiler metadata is too large");
		const preamble = new Uint8Array(16), view = new DataView(preamble.buffer);
		view.setUint32(0, MAGIC, true);
		view.setUint16(4, 1, true);
		view.setUint16(6, 16, true);
		view.setUint32(8, header.length, true);
		view.setUint32(12, length, true);
		await write(preamble);
		await write(header);
		for (const name of Object.keys(TABLES)) {
			const bytes = tables[name];
			for (let offset = 0; offset < bytes.length; offset += CHUNK) await write(bytes.subarray(offset, offset + CHUNK));
		}
		return 16 + header.length + length;
	} finally {
		storage.release(token);
	}
}
async function readProfilerCaptureEnvelope(file, { storage }) {
	if (!(storage instanceof ProfilerStorage) || !file || typeof file.slice !== "function" || !Number.isSafeInteger(file.size) || file.size < 16 || file.size > 16842768) throw new TypeError("Invalid profiler file or storage");
	const staging = storage.reserve("staging", 131088);
	const reservations = [];
	try {
		const preamble = await file.slice(0, 16).arrayBuffer();
		if (preamble.byteLength !== 16) throw new Error("Truncated profiler preamble");
		const view = new DataView(preamble);
		if (view.getUint32(0, true) !== MAGIC || view.getUint16(4, true) !== 1 || view.getUint16(6, true) !== 16) throw new Error("Unsupported profiler capture format");
		const metaLength = view.getUint32(8, true), payloadLength = view.getUint32(12, true), base = 16 + metaLength;
		if (metaLength > META_CAP || base + payloadLength !== file.size) throw new RangeError("Invalid profiler file extent");
		const metaBytes = await file.slice(16, base).arrayBuffer();
		if (metaBytes.byteLength !== metaLength) throw new Error("Truncated profiler metadata");
		const meta = JSON.parse(decoder.decode(metaBytes));
		const checked = validateProfilerFileMetadata(meta, payloadLength);
		reservations.push(storage.reserve("transfer", checked.detailBytes));
		reservations.push(storage.reserve("analysis", checked.summaryBytes));
		const tables = {};
		for (const [name, table] of Object.entries(checked.layout)) {
			const bytes = new Uint8Array(table.byteLength);
			for (let offset = 0; offset < bytes.length; offset += CHUNK) {
				const size = Math.min(CHUNK, bytes.length - offset);
				const part = await file.slice(base + table.offset + offset, base + table.offset + offset + size).arrayBuffer();
				if (part.byteLength !== size) throw new Error("Truncated profiler table");
				bytes.set(new Uint8Array(part), offset);
			}
			tables[name] = bytes;
		}
		return {
			validation: "envelope-only",
			metadata: meta,
			tables,
			dispose() {
				while (reservations.length) storage.release(reservations.pop());
				for (const name of Object.keys(tables)) tables[name] = null;
			}
		};
	} catch (error) {
		while (reservations.length) storage.release(reservations.pop());
		throw error;
	} finally {
		storage.release(staging);
	}
}
Object.freeze({
	memoryUnknown: 1,
	generationUnknown: 2,
	sourceUnbound: 4
});
var LINE = 2147483648, UNKNOWN_PC = 4294967295;
var view = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
var invalid = (message) => {
	throw new Error("Invalid profiler ledger: " + message);
};
var bounded64 = (data, at, maximum) => {
	const value = data.getBigUint64(at, true);
	if (value > BigInt(maximum)) invalid("aggregate cost exceeds capture");
	return Number(value);
};
var yieldTask = () => new Promise((resolve) => setTimeout(resolve, 0));
async function validateProfilerCaptureTables(meta, tables, { storage, yieldControl = yieldTask, signal } = {}) {
	if (!(storage instanceof ProfilerStorage) || typeof yieldControl !== "function") throw new TypeError("Profiler storage/scheduler required");
	const names = [
		"records",
		"identities",
		"frames",
		"aggregates"
	];
	let extent = 0;
	for (const table of meta?.tables || []) extent = Math.max(extent, table.offset + table.count * table.stride);
	const checked = validateProfilerFileMetadata(meta, extent);
	for (const name of names) if (!(tables?.[name] instanceof Uint8Array) || tables[name].byteLength !== checked.layout[name].byteLength || !(tables[name].buffer instanceof ArrayBuffer)) invalid("table bytes/dimensions");
	const count = checked.layout.identities.count, lines = meta.frames * meta.lines;
	if (checked.layout.aggregates.count !== count + lines) invalid("aggregate/line cardinality");
	const span = Number(checked.committed - checked.start), width = meta.lines * meta.cyclesPerLine;
	const ids = view(tables.identities), aggregates = view(tables.aggregates), frames = view(tables.frames), records = view(tables.records);
	const reservation = storage.reserve("staging", count * 8 * 4 + lines * 8 * 4);
	try {
		const costs = new Uint32Array(count * 8), raster = new Uint32Array(lines * 8);
		let cpuTotal = 0, stolenTotal = 0, hitsTotal = 0, parents = 0;
		for (let i = 0; i < count; i++) {
			if (signal?.aborted) throw new Error("Profiler analysis cancelled");
			if (i && i % 1024 === 0) await yieldControl();
			const p = i * 64, get = (column) => ids.getUint32(p + column * 4, true);
			const flags = get(4), memory = meta.memories[get(1) - 1];
			if (get(0) > 65535 || !memory || get(2) > 16777215 || flags > 7 || get(7) > 1) invalid("execution identity");
			if (Boolean(flags & 1) !== (memory.space === "unknown") || flags & 1 && !(flags & 2)) invalid("memory confidence");
			if (Boolean(flags & 3) !== Boolean(get(8))) invalid("unknown observation identity");
			if (flags & 4) {
				if (get(5) || get(6) !== UNKNOWN_PC) invalid("unbound source identity");
			} else if (flags & 3 || get(7) || !get(5) || get(5) > meta.artifacts.length || get(6) > 65535) invalid("source confidence");
			for (let column = 9; column < 16; column++) if (get(column)) invalid("identity reserved fields");
			const a = i * 48, flagsA = aggregates.getUint32(a + 44, true);
			if (aggregates.getUint32(a + 16, true) !== i + 1 || flagsA > 1 || meta.mode === "aggregate" && flagsA !== 1) invalid("PC aggregate identity");
			const cpu = bounded64(aggregates, a, span), stolen = bounded64(aggregates, a + 8, span);
			const hits = aggregates.getUint32(a + 20, true);
			if (!hits || hits > span || cpu + stolen < hits) invalid("PC hit/cost count");
			for (let c = 24; c <= 40; c += 4) {
				const n = aggregates.getUint32(a + c, true);
				if (n > hits || flagsA && n) invalid("timing dimensions");
			}
			if (aggregates.getUint32(a + 28, true) > aggregates.getUint32(a + 24, true)) invalid("branch dimensions");
			cpuTotal += cpu;
			stolenTotal += stolen;
			hitsTotal += hits;
		}
		if (cpuTotal + stolenTotal !== span) invalid("flat CPU/stall conservation");
		const addRange = (from, to, field) => {
			let at = Number(from - checked.start), end = Number(to - checked.start);
			while (at < end) {
				const line = Math.floor(at / meta.cyclesPerLine), next = Math.min(end, (line + 1) * meta.cyclesPerLine);
				raster[line * 8 + field] += next - at;
				at = next;
			}
		};
		if (meta.mode === "detail") {
			let cursor = checked.start, lastYield = 0, expectedPC = null;
			for (let offset = 0; offset < records.byteLength;) {
				if (signal?.aborted) throw new Error("Profiler analysis cancelled");
				const start = records.getBigUint64(offset, true), end = records.getBigUint64(offset + 8, true);
				const pc = records.getUint16(offset + 16, true), nextPC = records.getUint16(offset + 18, true);
				const fetched = records.getUint32(offset + 20, true), registers = records.getUint32(offset + 24, true);
				const identity = records.getUint32(offset + 28, true), kind = records.getUint32(offset + 32, true);
				const stolen = records.getUint32(offset + 40, true), aux = records.getUint32(offset + 44, true), type = kind & 255;
				const from = start < checked.start ? checked.start : start, to = end > checked.limit ? checked.limit : end;
				const full = end - start, expectedKind = type | (start < checked.start ? 256 : 0) | (end > checked.limit ? 512 : 0);
				if (type > 1 || kind !== expectedKind || start >= end || full > 4294967295n || from !== cursor || to <= from || to > checked.committed || stolen > full || !identity || identity > count || records.getUint32(offset + 36, true)) invalid("instruction extent/kind");
				if (expectedPC !== null && pc !== expectedPC) invalid("instruction control-flow continuity");
				expectedPC = nextPC;
				const id = (identity - 1) * 64, c = (identity - 1) * 8;
				if (ids.getUint32(id, true) !== pc || ids.getUint32(id + 8, true) !== fetched || ids.getUint32(id + 28, true) !== type) invalid("record identity mismatch");
				if (type === 1 ? fetched !== 0 || ![65530, 65534].includes(aux) : ![
					0,
					65530,
					65534
				].includes(aux)) invalid("interrupt vector");
				offset += 48;
				parents++;
				addRange(from, to, 0);
				if (type === 1 || (fetched & 255) === 0) addRange(from, to, 6);
				let clippedStolen = 0, previousStall = from;
				while (offset < records.byteLength && records.getUint32(offset + 32, true) === 2) {
					const a = records.getBigUint64(offset, true), b = records.getBigUint64(offset + 8, true);
					const cause = records.getUint32(offset + 44, true);
					if (a < previousStall || a >= b || b > to || !cause || cause > 15 || records.getUint16(offset + 16, true) !== pc || records.getUint16(offset + 18, true) || records.getUint32(offset + 20, true) || records.getUint32(offset + 24, true) || records.getUint32(offset + 28, true) !== identity || records.getUint32(offset + 36, true) || records.getUint32(offset + 40, true)) invalid("subordinate bus interval");
					clippedStolen += Number(b - a);
					previousStall = b;
					addRange(a, b, 1);
					addRange(a, b, cause === 1 ? 2 : cause === 2 ? 3 : cause === 4 ? 4 : 5);
					offset += 48;
				}
				if (clippedStolen > stolen || kind === type && clippedStolen !== stolen) invalid("full/clipped bus accounting");
				costs[c] += Number(to - from) - clippedStolen;
				costs[c + 1] += clippedStolen;
				costs[c + 2]++;
				if (type === 0) {
					const timing = observeProfilerTiming({
						pc,
						nextPC,
						fetched,
						registers,
						cpuCycles: Number(full) - stolen,
						kind: type
					});
					costs[c + 3] += timing.branchTaken || 0;
					costs[c + 4] += timing.branchPage || 0;
					costs[c + 5] += timing.indexedReadPage || 0;
					if (timing.matches === false) costs[c + 6]++;
					if (!timing.staticKnown) costs[c + 7]++;
				}
				cursor = to;
				if (offset - lastYield >= 48 * 1024) {
					lastYield = offset;
					await yieldControl();
				}
			}
			if (cursor !== checked.committed || parents !== hitsTotal) invalid("record extent/hits conservation");
			for (let i = 0; i < count; i++) {
				const a = i * 48, c = i * 8;
				if (costs[c] !== bounded64(aggregates, a, span) || costs[c + 1] !== bounded64(aggregates, a + 8, span) || costs[c + 2] !== aggregates.getUint32(a + 20, true)) invalid("record/PC aggregate conservation");
				if (!aggregates.getUint32(a + 44, true)) {
					for (let n = 3; n < 8; n++) if (costs[c + n] !== aggregates.getUint32(a + 12 + n * 4, true)) invalid("observed timing aggregate");
				}
			}
		}
		let rasterCPU = 0, rasterStolen = 0;
		for (let frame = 0; frame < meta.frames; frame++) {
			const sum = new Uint32Array(7);
			for (let line = frame * meta.lines; line < (frame + 1) * meta.lines; line++) {
				const a = (count + line) * 48, expected = Math.max(0, Math.min(meta.cyclesPerLine, span - line * meta.cyclesPerLine));
				const cpu = bounded64(aggregates, a, expected), stolen = bounded64(aggregates, a + 8, expected);
				const row = [cpu + stolen, stolen];
				for (let k = 20; k <= 36; k += 4) row.push(aggregates.getUint32(a + k, true));
				if (aggregates.getUint32(a + 16, true) !== line || aggregates.getUint32(a + 40, true) || aggregates.getUint32(a + 44, true) !== LINE || row[0] !== expected || row[6] > expected || row[2] + row[3] + row[4] + row[5] !== stolen) invalid("raster line accounting");
				for (let k = 0; k < 7; k++) {
					if (meta.mode === "detail" && row[k] !== raster[line * 8 + k]) invalid("record/raster conservation");
					sum[k] += row[k];
				}
				rasterCPU += cpu;
				rasterStolen += stolen;
			}
			for (let k = 0; k < 7; k++) if (frames.getUint32(frame * 32 + k * 4, true) !== sum[k]) invalid("frame/line conservation");
			if (frames.getUint32(frame * 32 + 28, true) || sum[0] !== Math.max(0, Math.min(width, span - frame * width))) invalid("frame flags/extent");
		}
		if (rasterCPU !== cpuTotal || rasterStolen !== stolenTotal) invalid("PC/raster conservation");
		return Object.freeze({
			validation: "ledger",
			complete: meta.complete,
			reason: meta.reason,
			cpu: cpuTotal,
			stolen: stolenTotal,
			elapsed: span,
			hits: hitsTotal,
			identities: count
		});
	} finally {
		storage.release(reservation);
	}
}
//#endregion
//#region src/web64-ide/profiler/native-converter.mjs
var profilerYield = () => new Promise((resolve) => setTimeout(resolve, 0));
var profilerNativeClock = (p) => BigInt(p.lo) | BigInt(p.hi) << 32n;
var dv$1 = (a) => new DataView(a.buffer, a.byteOffset, a.byteLength);
function profilerLayout(tables) {
	let offset = 0;
	return Object.entries(tables).map(([name, bytes]) => {
		const stride = {
			records: 48,
			identities: 64,
			frames: 32,
			aggregates: 48
		}[name];
		const result = {
			name,
			offset,
			stride,
			count: bytes.length / stride
		};
		offset += bytes.length;
		return result;
	});
}
function profilerMemory(mapping, flags, session, epoch, proven) {
	const space = proven && !(flags & 1) ? {
		1: "ram",
		2: "basic-rom",
		3: "kernal-rom",
		4: "character-rom"
	}[mapping >>> 8] : null;
	return {
		space: space || "unknown",
		instance: session + ":" + epoch,
		mapping,
		bank: null,
		window: space || "unproven"
	};
}
async function convertNativeProfilerSnapshot(snapshot, { storage, nativeBuild, session, bindings = [], yieldControl = profilerYield, signal } = {}) {
	if (!(storage instanceof ProfilerStorage) || snapshot?.format !== "WPR1" || !(snapshot.records instanceof ArrayBuffer) || !(snapshot.summary instanceof ArrayBuffer) || snapshot.records === snapshot.summary || snapshot.records.byteLength > 8 * 1048576 || snapshot.summary.byteLength > 2 * 1048576) throw new TypeError("Bounded native profiler snapshot required");
	const status = structuredClone(snapshot.status), layout = structuredClone(snapshot.layout);
	if (!status.supported || !["complete", "incomplete"].includes(status.state) || status.epoch !== status.captureEpoch || status.pcCount > 16384 || status.frames > 16 || status.lines > 512 || status.frames < 1 || status.lines < 1 || status.recordCount * 48 !== snapshot.records.byteLength) throw new Error("Invalid native profiler dimensions");
	const reservations = [];
	let staging, output;
	try {
		reservations.push(storage.reserve("transfer", snapshot.records.byteLength));
		staging = storage.reserve("staging", snapshot.summary.byteLength);
		const owned = structuredClone({
			records: snapshot.records,
			summary: snapshot.summary
		}, { transfer: [snapshot.records, snapshot.summary] });
		const summary = new Uint8Array(owned.summary);
		const region = (name, size, stride) => {
			const t = layout[name];
			if (!t || t.byteLength !== size || t.stride !== stride || !Number.isInteger(t.offset) || t.offset < 0 || t.offset > summary.length - size) throw new Error("Invalid native table " + name);
			return summary.subarray(t.offset, t.offset + size);
		};
		const pcBytes = region("pcs", status.pcCount * 48, 48), lineBytes = region("lines", status.frames * status.lines * 32, 32);
		const frameBytes = region("frames", status.frames * 32, 32);
		const baseline = status.abi === 2 ? region("baseline", 65536, 1) : null;
		const ranges = Object.values(layout).filter((t) => t.byteLength).sort((a, b) => a.offset - b.offset);
		if (ranges.some((r, i) => i && ranges[i - 1].offset + ranges[i - 1].byteLength > r.offset)) throw new Error("Overlapping native tables");
		const size = status.pcCount * 64 + frameBytes.length + (status.pcCount + status.frames * status.lines) * 48;
		reservations.push(storage.reserve("analysis", size));
		const tables = {
			records: new Uint8Array(owned.records),
			identities: new Uint8Array(status.pcCount * 64),
			frames: frameBytes.slice(),
			aggregates: new Uint8Array((status.pcCount + status.frames * status.lines) * 48)
		};
		const pc = dv$1(pcBytes), lines = dv$1(lineBytes), ids = dv$1(tables.identities), agg = dv$1(tables.aggregates), records = dv$1(tables.records);
		const meta = {
			version: 1,
			core: "x64sc",
			nativeBuild,
			session,
			epoch: status.captureEpoch,
			captureId: status.captureId,
			mode: status.mode,
			frames: status.frames,
			lines: status.lines,
			cyclesPerLine: status.cyclesPerLine,
			model: status.lines === 312 ? "PAL" : status.lines === 263 ? "NTSC" : status.lines === 262 ? "NTSC-old" : "VIC-" + status.lines,
			colorLatency: status.colorLatency,
			start: [status.start.lo, status.start.hi],
			limit: [status.limit.lo, status.limit.hi],
			committedUntil: [status.committedUntil.lo, status.committedUntil.hi],
			complete: status.state === "complete",
			reason: status.reason,
			capabilities: 1,
			tables: profilerLayout(tables),
			artifacts: [],
			memories: []
		};
		const start = profilerNativeClock(status.start), until = profilerNativeClock(status.committedUntil);
		const executions = new ProfilerExecutionBindings({
			session,
			epoch: status.captureEpoch,
			captureId: status.captureId
		});
		const registered = /* @__PURE__ */ new Set(), memoryIds = /* @__PURE__ */ new Map(), artifactIds = /* @__PURE__ */ new Map();
		for (let i = 0; i < status.pcCount; i++) {
			if (signal?.aborted) throw new Error("Profiler analysis cancelled");
			if (i && i % 256 === 0) await yieldControl();
			const n = i * 48, at = i * 64, fetched = pc.getUint32(n + 24, true), kind = pc.getUint32(n + 36, true);
			const flags = status.abi === 2 ? pc.getUint32(n + 44, true) : 3;
			if (flags > 3) throw new Error("Unsupported native memory confidence");
			const memory = profilerMemory(pc.getUint32(n + 20, true), flags, session, status.captureEpoch, status.abi === 2);
			const key = JSON.stringify(memory);
			if (!memoryIds.has(key)) {
				if (meta.memories.length === 256) throw new Error("Profiler memory dictionary full");
				meta.memories.push(memory);
				memoryIds.set(key, meta.memories.length);
			}
			for (let j = 0; memory.space === "ram" && j < bindings.length; j++) {
				const binding = bindings[j], bkey = key + ":" + j;
				if (registered.has(bkey) || binding.epoch !== status.captureEpoch) continue;
				registered.add(bkey);
				const observed = binding.mode === "load" ? binding.loadedBytes : baseline?.subarray(binding.runStart, binding.runStart + binding.length);
				if (!observed || observed.length !== binding.length || !binding.artifact.verifyRange(binding.physicalStart, observed)) continue;
				executions.register({
					artifact: binding.artifact,
					physicalStart: binding.physicalStart,
					runStart: binding.runStart,
					observedBytes: observed,
					memory,
					fromClock: profilerNativeClock(status.armClock || status.start)
				});
			}
			const address = pc.getUint32(n + 16, true), generation = pc.getUint32(n + 28, true);
			const resolved = !flags && !kind && until > start ? executions.resolve({
				session,
				epoch: status.captureEpoch,
				captureId: status.captureId,
				pc: address,
				fetched,
				generation,
				memory,
				nativeClock: start,
				untilClock: until
			}) : null;
			let artifactId = 0;
			if (resolved?.source) {
				if (!artifactIds.has(resolved.artifact)) {
					if (meta.artifacts.length === 32) throw new Error("Profiler artifact dictionary full");
					const artifact = bindings.find((b) => b.artifact.descriptor.digest === resolved.artifact).artifact.descriptor;
					meta.artifacts.push({
						digest: artifact.digest,
						buildDigest: artifact.buildDigest,
						targetId: artifact.targetId
					});
					artifactIds.set(artifact.digest, meta.artifacts.length);
				}
				artifactId = artifactIds.get(resolved.artifact);
			}
			const idFlags = (memory.space === "unknown" ? 3 : flags) | (artifactId ? 0 : 4);
			[
				address,
				memoryIds.get(key),
				fetched,
				generation,
				idFlags,
				artifactId,
				artifactId ? resolved.physicalPC : 4294967295,
				kind,
				idFlags & 3 ? i + 1 : 0
			].forEach((value, col) => ids.setUint32(at + col * 4, value, true));
			agg.setBigUint64(n, pc.getBigUint64(n, true), true);
			agg.setBigUint64(n + 8, pc.getBigUint64(n + 8, true), true);
			agg.setUint32(n + 16, i + 1, true);
			agg.setUint32(n + 20, pc.getUint32(n + 32, true), true);
			agg.setUint32(n + 44, status.mode === "aggregate" ? 1 : 0, true);
		}
		for (let i = 0; i < status.frames * status.lines; i++) {
			const n = i * 32, a = (status.pcCount + i) * 48, elapsed = lines.getUint32(n, true), stolen = lines.getUint32(n + 4, true);
			if (stolen > elapsed) throw new Error("Invalid native raster ledger");
			agg.setBigUint64(a, BigInt(elapsed - stolen), true);
			agg.setBigUint64(a + 8, BigInt(stolen), true);
			agg.setUint32(a + 16, i, true);
			for (let k = 0; k < 5; k++) agg.setUint32(a + 20 + k * 4, lines.getUint32(n + 8 + k * 4, true), true);
			agg.setUint32(a + 44, 2147483648, true);
		}
		for (let offset = 0; offset < records.byteLength; offset += 48) {
			if (signal?.aborted) throw new Error("Profiler analysis cancelled");
			if (offset && offset % (48 * 1024) === 0) await yieldControl();
			const kind = records.getUint32(offset + 32, true);
			if ((kind & 255) !== 0) continue;
			const id = records.getUint32(offset + 28, true);
			if (!id || id > status.pcCount) throw new Error("Invalid native record identity");
			const full = records.getBigUint64(offset + 8, true) - records.getBigUint64(offset, true);
			if (full < 1n || full > 4294967295n) throw new Error("Invalid native instruction clocks");
			const timing = observeProfilerTiming({
				pc: records.getUint16(offset + 16, true),
				nextPC: records.getUint16(offset + 18, true),
				fetched: records.getUint32(offset + 20, true),
				registers: records.getUint32(offset + 24, true),
				cpuCycles: Number(full) - records.getUint32(offset + 40, true),
				kind
			});
			const a = (id - 1) * 48;
			[
				timing.branchTaken || 0,
				timing.branchPage || 0,
				timing.indexedReadPage || 0,
				Number(timing.matches === false),
				Number(!timing.staticKnown)
			].forEach((n, k) => {
				const at = a + 24 + k * 4;
				agg.setUint32(at, agg.getUint32(at, true) + n, true);
			});
		}
		output = {
			metadata: meta,
			tables,
			verification: await validateProfilerCaptureTables(meta, tables, {
				storage,
				yieldControl,
				signal
			}),
			dispose() {
				while (reservations.length) storage.release(reservations.pop());
				for (const name of Object.keys(tables)) tables[name] = null;
			}
		};
		return output;
	} finally {
		if (staging) storage.release(staging);
		if (!output) while (reservations.length) storage.release(reservations.pop());
	}
}
//#endregion
//#region src/web64-ide/profiler/analyzed-capture.mjs
var dv = (a) => new DataView(a.buffer, a.byteOffset, a.byteLength);
var freeze = (o) => {
	for (const v of Object.values(o)) if (v && typeof v === "object") freeze(v);
	return Object.freeze(o);
};
var kinds = ["instruction", "interrupt-entry"];
var AnalyzedProfilerCapture = class AnalyzedProfilerCapture {
	#owner;
	#storage;
	#artifacts;
	#meta;
	#contexts;
	#contextSummary;
	#perFrame;
	#reservation;
	#busy = false;
	#disposed = false;
	#abort = new AbortController();
	constructor(owner, storage, artifacts) {
		this.#owner = owner;
		this.#storage = storage;
		const needed = new Set(owner.metadata.artifacts.map((a) => a.digest));
		this.#artifacts = new Map(artifacts.filter((a) => needed.has(a.descriptor.digest)).map((a) => [a.descriptor.digest, a]));
		this.#meta = freeze(structuredClone(owner.metadata));
	}
	static async fromNative(snapshot, options) {
		const owner = await convertNativeProfilerSnapshot(snapshot, options);
		return this.#finish(owner, options);
	}
	static async fromFile(file, options) {
		const owner = await readProfilerCaptureEnvelope(file, options);
		try {
			owner.verification = await validateProfilerCaptureTables(owner.metadata, owner.tables, options);
		} catch (error) {
			owner.dispose();
			throw error;
		}
		return this.#finish(owner, options);
	}
	static async #finish(owner, options) {
		const capture = new AnalyzedProfilerCapture(owner, options.storage, options.artifacts || []);
		try {
			await capture.#index(options.yieldControl || profilerYield, options.signal);
			return capture;
		} catch (error) {
			capture.dispose();
			throw error;
		}
	}
	#live() {
		if (this.#disposed) throw new Error("Profiler capture disposed");
	}
	async #index(yieldControl, signal) {
		const m = this.#meta, count = this.#owner.verification.identities;
		if (m.mode !== "detail") return;
		this.#reservation = this.#storage.reserve("analysis", count * m.frames * 2 * 4);
		this.#perFrame = new Uint32Array(count * m.frames * 2);
		this.#contexts = new ProfilerContexts({
			storage: this.#storage,
			frames: m.frames
		});
		const r = dv(this.#owner.tables.records), start = profilerFileClock(m.start), committed = profilerFileClock(m.committedUntil);
		const frameSize = m.lines * m.cyclesPerLine;
		let parents = 0;
		for (let offset = 0; offset < r.byteLength;) {
			const at = offset, a = r.getBigUint64(at, true), b = r.getBigUint64(at + 8, true);
			const from = a < start ? start : a, to = b > committed ? committed : b, id = r.getUint32(at + 28, true);
			const costs = [];
			const distribute = (lo, hi, stall) => {
				let cursor = Number(lo - start), end = Number(hi - start);
				while (cursor < end) {
					const frame = Math.floor(cursor / frameSize), next = Math.min(end, (frame + 1) * frameSize), n = next - cursor;
					let part = costs.find((c) => c.frame === frame);
					if (!part) {
						part = {
							frame,
							cpu: 0,
							stolen: 0
						};
						costs.push(part);
					}
					part.cpu += stall ? -n : n;
					part.stolen += stall ? n : 0;
					cursor = next;
				}
			};
			distribute(from, to, false);
			offset += 48;
			while (offset < r.byteLength && r.getUint32(offset + 32, true) === 2) {
				distribute(r.getBigUint64(offset, true), r.getBigUint64(offset + 8, true), true);
				offset += 48;
			}
			for (const c of costs) {
				const p = ((id - 1) * m.frames + c.frame) * 2;
				this.#perFrame[p] += c.cpu;
				this.#perFrame[p + 1] += c.stolen;
			}
			const registers = r.getUint32(at + 24, true);
			this.#contexts.consume({
				pc: r.getUint16(at + 16, true),
				nextPC: r.getUint16(at + 18, true),
				opcode: r.getUint32(at + 20, true) & 255,
				x: registers & 255,
				sp: registers >>> 16 & 255,
				kind: r.getUint32(at + 32, true) & 255,
				vector: r.getUint32(at + 44, true),
				targetIdentity: offset < r.byteLength ? r.getUint32(offset + 28, true) : null
			}, costs);
			if (++parents % 512 === 0) {
				await yieldControl();
				if (signal?.aborted) throw new Error("Profiler analysis cancelled");
			}
		}
		this.#contextSummary = this.#contexts.finish();
		if (this.#contextSummary.cpu !== this.#owner.verification.cpu || this.#contextSummary.stolen !== this.#owner.verification.stolen) throw new Error("Profiler context/exclusive ledger mismatch");
	}
	summary() {
		this.#live();
		return {
			metadata: this.#meta,
			...this.#owner.verification,
			context: this.#contextSummary || null,
			sourceManifests: this.#artifacts.size,
			storage: this.#storage.snapshot()
		};
	}
	#identity(id) {
		profilerUint(id, "identity", this.#owner.verification.identities);
		if (!id) throw new RangeError("Invalid profiler identity");
		const v = dv(this.#owner.tables.identities), n = (id - 1) * 64, get = (c) => v.getUint32(n + c * 4, true);
		const descriptor = this.#meta.artifacts[get(5) - 1], artifact = this.#artifacts.get(descriptor?.digest);
		const op = profilerOpcode(get(2) & 255);
		const resolved = !(get(4) & 4) && artifact && op ? artifact.sourceAt(get(6), get(2) & (op.bytes === 3 ? 16777215 : op.bytes === 2 ? 65535 : 255), op.bytes) : null;
		return {
			id,
			pc: get(0),
			fetched: get(2),
			generation: get(3),
			flags: get(4),
			kind: kinds[get(7)],
			instruction: describeProfilerInstruction(get(0), get(2), kinds[get(7)]),
			memoryId: get(1),
			memory: this.#meta.memories[get(1) - 1],
			artifact: descriptor || null,
			physicalPC: get(6),
			source: resolved?.source || null,
			sourceReason: resolved?.reason || (resolved?.source ? null : get(4) & 1 ? "unknown-mapping" : get(4) & 2 ? "generation-unavailable" : get(4) & 4 ? "unmapped-or-modified" : "source-manifest-unavailable")
		};
	}
	identity(id) {
		this.#live();
		return this.#identity(id);
	}
	raster(frame = 0) {
		this.#live();
		profilerUint(frame, "frame", this.#meta.frames - 1);
		const m = this.#meta, a = dv(this.#owner.tables.aggregates), count = this.#owner.verification.identities, rows = [];
		for (let line = 0; line < m.lines; line++) {
			const at = (count + frame * m.lines + line) * 48;
			rows.push({
				line,
				cpu: Number(a.getBigUint64(at, true)),
				stolen: Number(a.getBigUint64(at + 8, true)),
				badline: a.getUint32(at + 20, true),
				sprite: a.getUint32(at + 24, true),
				reu: a.getUint32(at + 28, true),
				mixed: a.getUint32(at + 32, true),
				irqEntry: a.getUint32(at + 36, true)
			});
		}
		return rows;
	}
	async hotspots({ offset = 0, limit = 64, frame = null, sort = "cpu", start = 0, end = 65536, memoryId = null } = {}) {
		this.#live();
		profilerUint(offset, "row offset", 16384);
		profilerUint(limit, "page size", 128);
		if (frame !== null) profilerUint(frame, "frame", this.#meta.frames - 1);
		if (![
			"cpu",
			"elapsed",
			"stolen",
			"hits"
		].includes(sort)) throw new Error("Invalid profiler sort");
		profilerUint(start, "region start", 65535);
		profilerUint(end, "region end", 65536);
		if (end <= start) throw new Error("Invalid profiler region");
		const count = this.#owner.verification.identities, a = dv(this.#owner.tables.aggregates), ids = dv(this.#owner.tables.identities);
		const reservation = this.#storage.reserve("staging", count * 16);
		try {
			const rows = new Uint32Array(count), values = new Uint32Array(count);
			let length = 0;
			const totals = {
				cpu: 0,
				stolen: 0,
				hits: 0
			};
			const costs = (i) => {
				const at = i * 48, p = (i * this.#meta.frames + frame) * 2;
				return frame !== null && this.#perFrame ? [this.#perFrame[p], this.#perFrame[p + 1]] : [Number(a.getBigUint64(at, true)), Number(a.getBigUint64(at + 8, true))];
			};
			const value = (i) => {
				const [cpu, stolen] = costs(i);
				return sort === "cpu" ? cpu : sort === "stolen" ? stolen : sort === "elapsed" ? cpu + stolen : a.getUint32(i * 48 + 20, true);
			};
			for (let i = 0; i < count; i++) {
				const pc = ids.getUint32(i * 64, true);
				values[i] = value(i);
				if (pc >= start && pc < end && (memoryId === null || memoryId === ids.getUint32(i * 64 + 4, true))) {
					rows[length++] = i;
					const [cpu, stolen] = costs(i);
					totals.cpu += cpu;
					totals.stolen += stolen;
					totals.hits += a.getUint32(i * 48 + 20, true);
				}
				if (i && i % 1024 === 0) await profilerYield();
			}
			const ranked = rows.subarray(0, length);
			ranked.sort((x, y) => values[y] - values[x] || x - y);
			const page = [];
			for (const i of ranked.subarray(offset, Math.min(length, offset + limit))) {
				const [cpu, stolen] = costs(i), at = i * 48;
				let minimum = Infinity, maximum = 0;
				if (this.#perFrame) for (let f = frame ?? 0; f < (frame === null ? this.#meta.frames : frame + 1); f++) {
					const p = (i * this.#meta.frames + f) * 2, elapsed = this.#perFrame[p] + this.#perFrame[p + 1];
					minimum = Math.min(minimum, elapsed);
					maximum = Math.max(maximum, elapsed);
				}
				page.push({
					...this.#identity(i + 1),
					cpu,
					stolen,
					elapsed: cpu + stolen,
					hits: a.getUint32(at + 20, true),
					hitsScope: "capture",
					frameCostsAvailable: frame === null || Boolean(this.#perFrame),
					minimum: minimum === Infinity ? null : minimum,
					maximum: this.#perFrame ? maximum : null,
					mean: this.#perFrame ? (cpu + stolen) / (frame === null ? this.#meta.frames : 1) : null,
					taken: a.getUint32(at + 44, true) ? null : a.getUint32(at + 24, true),
					branchPage: a.getUint32(at + 44, true) ? null : a.getUint32(at + 28, true),
					readPage: a.getUint32(at + 44, true) ? null : a.getUint32(at + 32, true),
					mismatches: a.getUint32(at + 44, true) ? null : a.getUint32(at + 36, true)
				});
			}
			return {
				total: length,
				offset,
				rows: page,
				totals
			};
		} finally {
			this.#storage.release(reservation);
		}
	}
	contexts({ frame = null, offset = 0, limit = 64, sort = "exclusiveCPU" } = {}) {
		this.#live();
		profilerUint(offset, "context offset", 4096);
		profilerUint(limit, "page size", 128);
		if (![
			"exclusiveCPU",
			"exclusiveStolen",
			"inclusiveCPU",
			"inclusiveStolen",
			"calls"
		].includes(sort)) throw new Error("Invalid context sort");
		const count = this.#contextSummary?.count || 0, rows = [], ranked = [];
		for (let i = 0; i < count; i++) ranked.push(this.#contexts.row(i, frame));
		ranked.sort((a, b) => b[sort] - a[sort] || a.index - b.index);
		for (const row of ranked.slice(offset, offset + limit)) rows.push({
			...row,
			target: row.targetIdentity ? this.#identity(row.targetIdentity) : null
		});
		return {
			total: count,
			offset,
			rows
		};
	}
	async functions({ frame = null, offset = 0, limit = 64 } = {}) {
		this.#live();
		profilerUint(offset, "function offset", 256);
		profilerUint(limit, "page size", 128);
		if (frame !== null) profilerUint(frame, "frame", this.#meta.frames - 1);
		const reservation = this.#storage.reserve("staging", 512 * 1024), groups = /* @__PURE__ */ new Map();
		let unboundCPU = 0, unboundStolen = 0, complete = true;
		try {
			const a = dv(this.#owner.tables.aggregates);
			for (let i = 0; i < this.#owner.verification.identities; i++) {
				const id = this.#identity(i + 1), at = i * 48, p = (i * this.#meta.frames + frame) * 2;
				const cpu = frame !== null && this.#perFrame ? this.#perFrame[p] : Number(a.getBigUint64(at, true));
				const stolen = frame !== null && this.#perFrame ? this.#perFrame[p + 1] : Number(a.getBigUint64(at + 8, true));
				const name = id.source?.sourceFunction;
				if (!name) {
					unboundCPU += cpu;
					unboundStolen += stolen;
				} else {
					const key = id.artifact.digest + ":" + id.memoryId + ":" + id.source.sourcePath + ":" + name;
					if (!groups.has(key) && groups.size === 256) {
						complete = false;
						unboundCPU += cpu;
						unboundStolen += stolen;
					} else {
						if (!groups.has(key)) groups.set(key, {
							name: name.slice(0, 256),
							sourcePath: id.source.sourcePath,
							representative: id.id,
							artifact: id.artifact,
							memoryId: id.memoryId,
							cpu: 0,
							stolen: 0,
							hits: 0,
							identities: 0,
							frameElapsed: new Uint32Array(this.#meta.frames),
							confidence: "build-provenance"
						});
						const g = groups.get(key);
						g.cpu += cpu;
						g.stolen += stolen;
						g.hits += a.getUint32(at + 20, true);
						g.identities++;
						if (this.#perFrame) for (let f = 0; f < this.#meta.frames; f++) {
							const n = (i * this.#meta.frames + f) * 2;
							g.frameElapsed[f] += this.#perFrame[n] + this.#perFrame[n + 1];
						}
					}
				}
				if (i && i % 256 === 0) await profilerYield();
			}
			const ranked = [...groups.values()].sort((a, b) => b.cpu - a.cpu);
			const rows = ranked.slice(offset, offset + limit).map(({ frameElapsed, ...g }) => ({
				...g,
				minimum: this.#perFrame ? frame === null ? Math.min(...frameElapsed) : frameElapsed[frame] : null,
				maximum: this.#perFrame ? frame === null ? Math.max(...frameElapsed) : frameElapsed[frame] : null,
				mean: this.#perFrame ? (g.cpu + g.stolen) / (frame === null ? this.#meta.frames : 1) : null,
				hitsScope: "capture",
				frameCostsAvailable: frame === null || Boolean(this.#perFrame)
			}));
			return {
				total: ranked.length,
				offset,
				rows,
				complete,
				unboundCPU,
				unboundStolen
			};
		} finally {
			this.#storage.release(reservation);
		}
	}
	async line(frame, line) {
		this.#live();
		profilerUint(frame, "frame", this.#meta.frames - 1);
		profilerUint(line, "line", this.#meta.lines - 1);
		if (this.#meta.mode !== "detail") return {
			available: false,
			reason: "Detailed capture required for horizontal cycles."
		};
		const r = dv(this.#owner.tables.records), start = profilerFileClock(this.#meta.start) + BigInt((frame * this.#meta.lines + line) * this.#meta.cyclesPerLine);
		const end = start + BigInt(this.#meta.cyclesPerLine), segments = [];
		for (let at = 0; at < r.byteLength; at += 48) {
			if (at && at % (48 * 1024) === 0) await profilerYield();
			const a = r.getBigUint64(at, true), b = r.getBigUint64(at + 8, true);
			if (b <= start || a >= end) continue;
			const kind = r.getUint32(at + 32, true), id = r.getUint32(at + 28, true);
			const item = {
				from: Number((a < start ? start : a) - start),
				to: Number((b > end ? end : b) - start),
				id,
				kind: kind & 255,
				pc: r.getUint16(at + 16, true),
				nextPC: r.getUint16(at + 18, true),
				fetched: r.getUint32(at + 20, true),
				cause: r.getUint32(at + 44, true)
			};
			if ((kind & 255) !== 2) item.timing = observeProfilerTiming({
				...item,
				registers: r.getUint32(at + 24, true),
				cpuCycles: Number(b - a) - r.getUint32(at + 40, true),
				kind
			});
			segments.push(item);
			if (segments.length > 256) throw new Error("Profiler line display capacity exceeded");
		}
		return {
			available: true,
			frame,
			line,
			cyclesPerLine: this.#meta.cyclesPerLine,
			segments
		};
	}
	async export(write) {
		this.#live();
		if (this.#busy) throw new Error("Profiler export already active");
		this.#busy = true;
		try {
			return await writeProfilerCaptureEnvelope(this.#meta, this.#owner.tables, {
				storage: this.#storage,
				write: async (bytes) => {
					if (this.#abort.signal.aborted) throw new Error("Profiler export cancelled");
					await write(bytes.slice());
				}
			});
		} finally {
			this.#busy = false;
			if (this.#disposed) this.#release();
		}
	}
	#release() {
		this.#owner?.dispose();
		this.#owner = null;
		this.#contexts?.dispose();
		this.#contexts = null;
		if (this.#reservation) {
			this.#storage.release(this.#reservation);
			this.#reservation = null;
		}
		this.#perFrame = null;
		this.#artifacts.clear();
	}
	dispose() {
		if (this.#disposed) return;
		this.#disposed = true;
		this.#abort.abort();
		if (!this.#busy) this.#release();
	}
};
//#endregion
//#region src/web64-ide/profiler/worker-engine.mjs
function createProfilerAnalysis(runtime, { nativeBuild }) {
	return new ProfilerAnalysis(runtime, nativeBuild);
}
var ProfilerAnalysis = class {
	#runtime;
	#nativeBuild;
	#storage = new ProfilerStorage();
	#session = crypto.randomUUID();
	#artifacts = /* @__PURE__ */ new Map();
	#bindings = [];
	#capture = null;
	#busy = false;
	#closed = false;
	#abort = null;
	#generation = 0;
	#loadedReservations = [];
	#stream = null;
	#captureArtifacts = /* @__PURE__ */ new Set();
	constructor(runtime, nativeBuild) {
		if (!/^[a-f0-9]{64}$/u.test(nativeBuild)) throw new Error("Verified profiling runtime digest required");
		this.#runtime = runtime;
		this.#nativeBuild = nativeBuild;
	}
	assertCaptureReady() {
		if (this.#closed || this.#busy) throw new Error("Finish profiler analysis/export before starting another capture");
	}
	async #operation(fn) {
		if (this.#closed || this.#busy) throw new Error(this.#closed ? "Profiler analysis closed" : "Profiler analysis is busy");
		this.#busy = true;
		this.#abort = new AbortController();
		try {
			return await fn(this.#abort.signal);
		} finally {
			this.#busy = false;
			this.#abort = null;
			if (this.#closed) this.#release();
		}
	}
	#dropBindings() {
		this.#bindings = [];
		while (this.#loadedReservations.length) this.#storage.release(this.#loadedReservations.pop());
	}
	#collectArtifacts() {
		const active = new Set([...this.#captureArtifacts, ...this.#bindings.map((b) => b.artifact.descriptor.digest)]);
		for (const [digest, artifact] of this.#artifacts) if (!active.has(digest)) {
			artifact.dispose();
			this.#artifacts.delete(digest);
		}
	}
	async programLoaded(address, bytes, manifest) {
		return this.#operation(async () => {
			const retained = typeof manifest === "string" ? this.#artifacts.get(manifest) : null;
			this.#dropBindings();
			if (!manifest) {
				this.#collectArtifacts();
				return { sourceBound: false };
			}
			if (typeof manifest === "string" && !retained) {
				this.#collectArtifacts();
				throw new Error("Unknown prepared profiler artifact");
			}
			const artifact = retained || await importProfilerArtifact(manifest, { storage: this.#storage });
			try {
				if (address !== artifact.descriptor.loadAddress || !artifact.verifyRange(address, bytes)) throw new Error("Loaded PRG differs from profiler artifact");
				const digest = artifact.descriptor.digest;
				if (this.#artifacts.has(digest)) {
					if (!retained) artifact.dispose();
				} else this.#artifacts.set(digest, artifact);
				const stored = this.#artifacts.get(digest), epoch = this.#runtime.readProfilerStatus().epoch;
				const reservation = this.#storage.reserve("analysis", bytes.length);
				this.#loadedReservations.push(reservation);
				this.#bindings.push({
					artifact: stored,
					epoch,
					physicalStart: address,
					runStart: address,
					length: bytes.length,
					mode: "load",
					loadedBytes: bytes.slice()
				});
				this.#collectArtifacts();
				return {
					sourceBound: true,
					artifact: stored.descriptor
				};
			} catch (error) {
				if (!this.#artifacts.has(artifact.descriptor.digest)) artifact.dispose();
				this.#collectArtifacts();
				throw error;
			}
		});
	}
	async registerRange({ manifest, physicalStart, runStart, length }) {
		return this.#operation(async () => {
			profilerUint(physicalStart, "physical start", 65535);
			profilerUint(runStart, "run start", 65535);
			profilerUint(length, "range length", 65536);
			if (!length || physicalStart + length > 65536 || runStart + length > 65536 || this.#bindings.length >= 64) throw new Error("Invalid or excessive profiler execution ranges");
			const artifact = await importProfilerArtifact(manifest, { storage: this.#storage });
			const digest = artifact.descriptor.digest;
			if (this.#artifacts.has(digest)) artifact.dispose();
			else this.#artifacts.set(digest, artifact);
			this.#bindings.push({
				artifact: this.#artifacts.get(digest),
				physicalStart,
				runStart,
				length,
				epoch: this.#runtime.readProfilerStatus().epoch,
				mode: "baseline"
			});
			return {
				registered: true,
				verification: "Arm-time RAM bytes must match; registration alone does not prove execution."
			};
		});
	}
	async registerBuild({ result, targetId, buildDigest, physicalStart, runStart, length, replace = true }) {
		return this.#operation(async () => {
			if (replace) {
				this.#dropBindings();
				this.#collectArtifacts();
			}
			if (this.#bindings.length >= 64) throw new Error("Profiler execution range capacity reached");
			const artifact = await createProfilerArtifact(result, {
				targetId,
				buildDigest,
				storage: this.#storage
			});
			try {
				const physical = physicalStart ?? artifact.descriptor.loadAddress;
				const run = runStart ?? physical, size = length ?? artifact.descriptor.length;
				profilerUint(physical, "physical start", 65535);
				profilerUint(run, "run start", 65535);
				profilerUint(size, "range length", 65536);
				if (!size || physical + size > 65536 || run + size > 65536) throw new Error("Invalid profiler execution range");
				const digest = artifact.descriptor.digest;
				if (this.#artifacts.has(digest)) artifact.dispose();
				else this.#artifacts.set(digest, artifact);
				this.#bindings.push({
					artifact: this.#artifacts.get(digest),
					physicalStart: physical,
					runStart: run,
					length: size,
					epoch: this.#runtime.readProfilerStatus().epoch,
					mode: "baseline"
				});
				return { artifact: this.#artifacts.get(digest).descriptor };
			} catch (error) {
				if (!this.#artifacts.has(artifact.descriptor.digest)) artifact.dispose();
				throw error;
			}
		});
	}
	async analyze(token) {
		return this.#operation(async (signal) => {
			this.#capture?.dispose();
			this.#capture = null;
			this.#captureArtifacts.clear();
			this.#collectArtifacts();
			const snapshot = this.#runtime.captureProfilerSnapshot(token);
			let nativeDetail = this.#storage.reserve("nativeDetail", snapshot.status.recordCapacity * 48);
			let nativeSummary;
			let released = false;
			try {
				nativeSummary = this.#storage.reserve("nativeSummary", snapshot.status.nativeOwnedBytes - nativeDetail.bytes);
				this.#runtime.releaseProfilerSnapshot(snapshot.lease);
				released = true;
				this.#runtime.clearProfilerCapture(token);
				this.#storage.release(nativeSummary);
				nativeSummary = null;
				this.#storage.release(nativeDetail);
				nativeDetail = null;
				this.#capture = await AnalyzedProfilerCapture.fromNative(snapshot, {
					storage: this.#storage,
					nativeBuild: this.#nativeBuild,
					session: this.#session,
					bindings: this.#bindings,
					artifacts: [...this.#artifacts.values()],
					signal
				});
				this.#generation++;
				this.#captureArtifacts = new Set(this.#capture.summary().metadata.artifacts.map((a) => a.digest));
			} finally {
				if (!released) this.#runtime.releaseProfilerSnapshot(snapshot.lease);
				if (nativeSummary) this.#storage.release(nativeSummary);
				if (nativeDetail) this.#storage.release(nativeDetail);
				if (!released) {
					const status = this.#runtime.readProfilerStatus();
					if (status.epoch === token.epoch && status.captureId === token.captureId) this.#runtime.clearProfilerCapture(token);
				}
			}
			return {
				...this.#capture.summary(),
				generation: this.#generation
			};
		});
	}
	async importFile(file) {
		return this.#operation(async (signal) => {
			this.#capture?.dispose();
			this.#capture = null;
			this.#captureArtifacts.clear();
			this.#collectArtifacts();
			this.#capture = await AnalyzedProfilerCapture.fromFile(file, {
				storage: this.#storage,
				artifacts: [...this.#artifacts.values()],
				signal
			});
			this.#generation++;
			this.#captureArtifacts = new Set(this.#capture.summary().metadata.artifacts.map((a) => a.digest));
			return {
				...this.#capture.summary(),
				generation: this.#generation
			};
		});
	}
	async query({ generation, view = "summary", ...options } = {}) {
		return this.#operation(async () => {
			if (!this.#capture || generation !== this.#generation) throw new Error("Stale profiler analysis request");
			if (view === "summary") return this.#capture.summary();
			if (view === "raster") return this.#capture.raster(options.frame);
			if (view === "line") return this.#capture.line(options.frame, options.line);
			if (view === "hotspots") return this.#capture.hotspots(options);
			if (view === "contexts") return this.#capture.contexts(options);
			if (view === "functions") return this.#capture.functions(options);
			if (view === "identity") return this.#capture.identity(options.id);
			throw new Error("Unknown profiler view");
		});
	}
	exportChunk({ generation, cancel = false } = {}) {
		if (cancel) return this.#cancelStream().then(() => ({ done: true }));
		if (!this.#capture || generation !== this.#generation || this.#closed || this.#busy && !this.#stream) return Promise.reject(/* @__PURE__ */ new Error("Stale or busy profiler export"));
		if (!this.#stream) {
			const stream = {
				pending: null,
				delivery: null,
				ack: null,
				done: false,
				error: null
			};
			this.#stream = stream;
			this.#busy = true;
			stream.finished = this.#capture.export((bytes) => new Promise((resolve, reject) => {
				stream.ack = {
					resolve,
					reject
				};
				stream.pending = bytes;
				this.#deliverStream();
			})).then(() => {
				stream.done = true;
				this.#deliverStream();
			}, (error) => {
				stream.error = error;
				this.#deliverStream();
			});
		} else if (this.#stream.delivery) return Promise.reject(/* @__PURE__ */ new Error("Only one profiler export pull may be outstanding"));
		const stream = this.#stream;
		if (stream.ack && !stream.pending) {
			const ack = stream.ack;
			stream.ack = null;
			ack.resolve();
		}
		return new Promise((resolve, reject) => {
			stream.delivery = {
				resolve,
				reject
			};
			this.#deliverStream();
		});
	}
	#deliverStream() {
		const s = this.#stream;
		if (!s?.delivery) return;
		if (s.error || s.done) {
			if (s.error) s.delivery.reject(s.error);
			else s.delivery.resolve({ done: true });
			this.#stream = null;
			this.#busy = false;
			if (this.#closed) this.#release();
		} else if (s.pending) {
			s.delivery.resolve({
				done: false,
				bytes: s.pending
			});
			s.pending = null;
			s.delivery = null;
		}
	}
	async #cancelStream() {
		const s = this.#stream;
		if (!s) return;
		const error = /* @__PURE__ */ new Error("Profiler export cancelled");
		s.delivery?.reject(error);
		s.ack?.reject(error);
		s.delivery = null;
		s.pending = null;
		await s.finished;
		if (this.#stream === s) {
			this.#stream = null;
			this.#busy = false;
		}
		if (this.#closed) this.#release();
	}
	clear() {
		if (this.#busy) throw new Error("Finish or cancel profiler analysis/export before clearing");
		this.#capture?.dispose();
		this.#capture = null;
		this.#captureArtifacts.clear();
		this.#generation++;
		this.#collectArtifacts();
		return {
			cleared: true,
			storage: this.#storage.snapshot()
		};
	}
	#release() {
		this.#capture?.dispose();
		this.#capture = null;
		this.#dropBindings();
		for (const a of this.#artifacts.values()) a.dispose();
		this.#artifacts.clear();
	}
	destroy() {
		this.#closed = true;
		this.#abort?.abort();
		this.#cancelStream();
		if (!this.#busy) this.#release();
	}
};
//#endregion
export { createProfilerAnalysis };
