export type ViceWebRuntimeState = 'created' | 'running' | 'paused' | 'destroyed';
export type ViceWebMediaKind = 'disk' | 'tape' | 'cartridge' | 'program' | 'psid' | 'snapshot' | 'screenshot' | string;
export type ViceWebInputType = 'key' | 'joystick' | 'gamepad' | 'pointer' | 'paste' | string;

export interface ViceWebMachineProfile {
    id: string;
    family: string;
    label: string;
    executable: string;
    aliases: readonly string[];
    defaultDriveUnit: number;
    mediaKinds: readonly ViceWebMediaKind[];
    peripherals: readonly string[];
    resources: Readonly<Record<string, unknown>>;
}

export interface ViceWebMediaValidation {
    machine: string;
    kind: ViceWebMediaKind;
    supported: boolean;
    reason: string | null;
}

export interface ViceWebMediaAttachmentPlan {
    machine: string;
    family: string;
    executable: string;
    kind: ViceWebMediaKind;
    unit: number;
    peripheral: string;
    path: string | null;
    name: string | null;
    profile?: 'standard-8k' | 'standard-16k' | 'magic-desk' | 'easyflash';
}

export interface ViceWebFrameStatus {
    width: number;
    height: number;
    frameNumber: number;
    ready: boolean;
    running?: boolean;
    scale?: number | 'fit';
    frameRate?: number;
    droppedFrames?: number;
    lastFrameTime?: number;
    renderer?: string;
    palette?: string;
}

export interface ViceWebAudioStatus {
    sampleRate: number;
    queuedSamples: number;
    underruns: number;
    active: boolean;
    unlocked?: boolean;
    muted?: boolean;
    volume?: number;
    channels?: number;
    nativeQueuedSamples?: number;
    nativeSampleRate?: number;
    nativeChannels?: number;
    nativeOverruns?: number;
    totalSamples?: number;
    droppedSamples?: number;
    bufferLimit?: number;
    targetQueuedSamples?: number;
    targetQueueMs?: number;
    outputMode?: string;
    worklet?: boolean;
    sharedAudioRing?: boolean;
    directWorkerAudio?: boolean;
    diagnostics?: Array<{ channel: string; message: string; severity?: string }>;
}

export interface ViceWebDiagnosticError {
    channel: string;
    message: string;
    stack?: string;
}

export interface ViceWebMediaInput {
    kind?: ViceWebMediaKind;
    unit?: number;
    name?: string;
    bytes?: Uint8Array | ArrayBuffer | ArrayBufferView | string;
}

export interface ViceWebProgramStartOptions {
    startAddress?: number;
    timeoutMs?: number;
    /** Explicit profiling-runtime only. Buffers transfer to the emulator worker. */
    profilerArtifact?: ViceWebProfilerArtifactManifest | string;
}

export interface ViceWebProfilerArtifactManifest {
    descriptor: { version: 1; digest: string; buildDigest: string; targetId: string;
        loadAddress: number; length: number; sourceCount: number; ownedBytes: number };
    bytes: Uint8Array;
    rows: Uint32Array;
    strings: Uint8Array;
}

export interface ViceWebProfilerAnalysisRequest {
    generation: number;
    view?: 'summary' | 'raster' | 'line' | 'hotspots' | 'contexts' | 'functions' | 'identity';
    frame?: number | null;
    line?: number;
    id?: number;
    offset?: number;
    limit?: number;
    sort?: 'cpu' | 'elapsed' | 'stolen' | 'hits' | 'exclusiveCPU' | 'exclusiveStolen' | 'inclusiveCPU' | 'inclusiveStolen' | 'calls';
    start?: number;
    end?: number;
    memoryId?: number | null;
}

export interface ViceWebMediaRecord {
    key: string;
    kind: ViceWebMediaKind;
    unit: number;
    name: string;
    storageName?: string;
    path: string;
    byteLength: number;
    lastModified?: number | null;
    importedAt?: string;
}

export interface ViceWebDriveStatus {
    unit: number;
    led: number;
    led2: number;
    active: boolean;
    attached: boolean;
    track: number | null;
    halfTrack: number | null;
    sector: number | null;
    side: number;
    name?: string | null;
    path?: string | null;
}

export interface ViceWebDebuggerStopToken {
    /** Unique runtime instance identity; prevents replay after replacement. */
    runtimeId: string;
    epoch: number;
    serial: number;
    mapping: number;
    /** Native commit serial. Present only with stoppedMutation capability. */
    mutationGeneration: number | null;
}

export interface ViceWebDebuggerCapabilities {
    version: number;
    sideEffectFreeMemory: boolean;
    cpuMappingIdentity: boolean;
    cartridgeBankIdentity: boolean;
    driveCpuInspection: boolean;
    checkpointOwnership: boolean;
    checkpointHitIdentity: boolean;
    contextAwareCheckpoints: boolean;
    nativeStepPast: boolean;
    nativeInstructionStep: boolean;
    nativeConditionalOwners: boolean;
    stoppedMutation: boolean;
    nativeFrameStep: boolean;
}

export type ViceWebDebuggerEdit =
    | { kind: 'register'; register: 'pc' | 'a' | 'x' | 'y' | 'sp' | 'flags';
        expected: number; value: number; type: { width: 1 | 2; signed: false } }
    | { kind: 'memory'; address: number; expected: Uint8Array; value: Uint8Array;
        type: { width: 1 | 2 | 4; signed: boolean };
        indirection?: { address: number; expected: Uint8Array } };

export interface ViceWebPersistentMediaRecord extends ViceWebMediaRecord {
    bytesBase64: string;
}

export interface ViceWebPersistentState {
    version: number;
    exportedAt: string;
    configuration: Record<string, unknown>;
    media: ViceWebPersistentMediaRecord[];
}

export interface ViceWebInputEvent {
    type?: ViceWebInputType;
    code?: string;
    pressed?: boolean;
    port?: number;
    value?: unknown;
    /** Literal text/paste: preserve backslashes and normalize CRLF/CR to LF. */
    literal?: boolean;
}

export interface ViceWebRecordedInputEvent {
    type: ViceWebInputType;
    code: string | null;
    pressed: boolean;
    port: number | null;
    value: unknown;
    source?: string;
    literal?: boolean;
}

export interface ViceWebKeymapEntry {
    type?: ViceWebInputType;
    code?: string;
    port?: number;
    value?: unknown;
}

export type ViceWebKeymap = Record<string, ViceWebKeymapEntry>;

export interface ViceWebInputStatus {
    machine: string;
    attached: boolean;
    keymapEntries: number;
    events: number;
    gamepads: Array<{ id: string; connected: boolean; buttons: number; axes: number; port?: number; mask?: number }>;
    gamepadEnabled: boolean;
    keyboardJoystickEnabled: boolean;
    gamepadPort: number;
    swapPorts: boolean;
    touchControls: string[];
}

export interface ViceWebSnapshot {
    name: string;
    path: string;
    bytes: Uint8Array;
}

export interface ViceWebMonitorBreakpoint {
    address: number;
    enabled: boolean;
    condition: string | null;
    hitCount: number;
    createdAt: string;
}

export interface ViceWebMemoryInspection {
    address: number;
    length: number;
    bytes: Uint8Array;
}

export type ViceWebMemoryUpdate = ViceWebMemoryInspection;

export interface ViceWebSessionRecord {
    version: number;
    name: string;
    savedAt: string;
    machine: string;
    lifecycle: ViceWebRuntimeState;
    resources: Record<string, unknown>;
    configuration: Record<string, unknown>;
    media: ViceWebMediaRecord[];
    mediaAttachments: ViceWebMediaAttachmentPlan[];
    snapshot: { path: string; bytesBase64: string };
}

export interface ViceWebReproBundle {
    version: number;
    kind: 'vice-web-repro';
    createdAt: string;
    manifest: Record<string, unknown>;
}

export interface ViceWebRuntimeStateSnapshot {
    lifecycle: ViceWebRuntimeState;
    machine: string;
    machineProfile: ViceWebMachineProfile;
    resources: Record<string, unknown>;
    media: ViceWebMediaRecord[];
    mediaAttachments: ViceWebMediaAttachmentPlan[];
    cartridge: ReturnType<ViceEmulatorRuntime['cartridgeCapabilities']>;
    configuration: Record<string, unknown>;
    frame: ViceWebFrameStatus;
    audio: ViceWebAudioStatus;
    drives: ViceWebDriveStatus[];
    input?: ViceWebInputStatus | null;
    monitor?: { breakpoints: ViceWebMonitorBreakpoint[]; logs: unknown[]; telemetry: unknown[] } | null;
    session?: { autosave: unknown; saved: boolean } | null;
    /** Cached only; readProfilerStatus explicitly refreshes the native state. */
    profiler?: ViceWebProfilerStatus | null;
    errors: ViceWebDiagnosticError[];
}

export interface ViceWebProfilerToken { epoch: number; captureId: number; }
export interface ViceWebProfilerLease extends ViceWebProfilerToken { leaseId: number; }
export interface ViceWebProfilerClock { readonly lo: number; readonly hi: number; }
export type ViceWebProfilerStatus = { readonly supported: false; readonly reason: string } | {
    readonly supported: true;
    readonly abi: 1 | 2;
    readonly core: 'x64sc';
    readonly state: 'idle' | 'armed' | 'capturing' | 'complete' | 'incomplete';
    readonly reason: string | null;
    readonly epoch: number;
    readonly captureId: number;
    readonly captureEpoch: number;
    readonly mode: 'aggregate' | 'detail';
    readonly frames: number;
    readonly lines: number;
    readonly cyclesPerLine: number;
    readonly recordCount: number;
    readonly pcCount: number;
    readonly nativeOwnedBytes: number;
    readonly recordCapacity: number;
    readonly started: boolean;
    readonly start: ViceWebProfilerClock;
    readonly limit: ViceWebProfilerClock;
    readonly committedUntil: ViceWebProfilerClock;
    readonly clock: ViceWebProfilerClock;
    /** Capability family, not source attribution. ABI2 per-identity flags still
     * refuse unsupported mappings and unproven write generations. */
    readonly mapping: 'raw-pla-unattributed' | 'observed-space-generation';
    readonly armClock: ViceWebProfilerClock | null;
    readonly currentLines: number;
    readonly currentCyclesPerLine: number;
    readonly colorLatency: number;
};
export interface ViceWebProfilerCaptureOptions {
    epoch: number;
    mode: 'aggregate' | 'detail';
    frames: number;
    recordCapacity?: number;
}
export interface ViceWebProfilerSnapshot {
    readonly format: 'WPR1';
    readonly status: ViceWebProfilerStatus;
    readonly lease: ViceWebProfilerLease;
    readonly records: ArrayBuffer;
    readonly summary: ArrayBuffer;
    readonly layout: Readonly<Record<'pcs' | 'frames' | 'lines', { offset: number; byteLength: number; stride: number }> &
        Partial<Record<'baseline', { offset: number; byteLength: number; stride: number }>>>;
}

export interface ViceWebPlatformBridge {
    writeFile?(path: string, bytes: Uint8Array): string;
    readFile?(path: string): Uint8Array | null;
    emitDiagnostic?(level: string, channel: string, message: string, detail?: unknown): unknown;
}

export interface ViceWebRuntimeOptions {
    machine?: string;
    platform?: ViceWebPlatformBridge;
    resources?: Record<string, unknown>;
    availableMachines?: Iterable<string>;
    moduleOptions?: Record<string, unknown>;
    autoBoot?: boolean;
    boot?: ViceWebBootOptions;
    video?: unknown;
    videoOptions?: Record<string, unknown>;
    audio?: unknown;
    audioOptions?: Record<string, unknown>;
    input?: unknown;
    inputOptions?: Record<string, unknown>;
    persistence?: ViceWebMediaManager;
    persistenceOptions?: Record<string, unknown>;
    storage?: StorageLike;
    persistMedia?: boolean;
}

export interface StorageLike {
    getItem(key: string): string | null;
    setItem(key: string, value: string): unknown;
    removeItem(key: string): unknown;
}

export interface ViceWebBootOptions {
    machine?: string;
    resources?: Record<string, unknown>;
}

export interface ViceWebReuStatus {
    supported: boolean;
    enabled: boolean;
    capacityKiB: number;
}

export interface ViceWebReuImage {
    capacityKiB: number;
    bytes: Uint8Array;
}

export class ViceEmulatorRuntime {
    constructor(module: Record<string, unknown>, options?: ViceWebRuntimeOptions);
    readonly module: Record<string, unknown>;
    readonly platform: ViceWebPlatformBridge | null;
    machine: string;
    state: ViceWebRuntimeState;
    boot(options?: ViceWebBootOptions): Promise<ViceWebRuntimeStateSnapshot>;
    destroy(): Promise<void>;
    startProgram(loadAddress: number, bytes: Uint8Array | ArrayBuffer | ArrayBufferView | number[], options?: ViceWebProgramStartOptions): Promise<{
        loadAddress: number;
        startAddress: number;
        byteLength: number;
        state: ViceWebRuntimeStateSnapshot;
    }>;
    reset(mode?: 'soft' | 'power' | 'hard' | string): Promise<ViceWebRuntimeStateSnapshot>;
    pause(): ViceWebRuntimeStateSnapshot;
    resume(): ViceWebRuntimeStateSnapshot;
    step(cycles?: number): Promise<ViceWebRuntimeStateSnapshot>;
    loadMedia(media: ViceWebMediaInput): Promise<ViceWebMediaRecord>;
    stageDiskSet(diskSet: { id?: string; unit?: number; disks: Array<{ id: string; unit?: number; name?: string; bytes: Uint8Array | ArrayBuffer | ArrayBufferView | number[] }> }): Promise<unknown>;
    mountStagedDisk(diskId: string, unit?: number): ViceWebMediaAttachmentPlan;
    captureDisk(unit?: number, options?: { keepAttached?: boolean; name?: string }): { unit: number; name: string; path: string; bytes: Uint8Array; dirty: boolean; attached: boolean };
    getDiskDirtyState(unit?: number): { unit: number; dirty: boolean; byteLength: number };
    importMediaFiles(files: Iterable<unknown>, options?: Partial<ViceWebMediaInput>): Promise<ViceWebMediaRecord[]>;
    listMachineProfiles(): ViceWebMachineProfile[];
    listAvailableMachineProfiles(): ViceWebMachineProfile[];
    isMachineAvailable(machine: string): boolean;
    getMachineProfile(machine?: string): ViceWebMachineProfile;
    validateMediaAttachment(media: ViceWebMediaInput, machine?: string): ViceWebMediaValidation;
    cartridgeCapabilities(): { supported: boolean; attach: boolean; detach: boolean; status: boolean; reset: boolean; machine: string; profiles: readonly string[]; nativeId: number | null; attached: boolean };
    attachMedia(media: ViceWebMediaRecord): ViceWebMediaAttachmentPlan;
    attachDiskImage(unit: number, path: string, name?: string): ViceWebMediaAttachmentPlan;
    autostartProgram(path: string, options?: { autorun?: boolean; name?: string }): ViceWebMediaAttachmentPlan;
    attachCartridgeImage(path: string, name?: string, bytes?: Uint8Array | null): ViceWebMediaAttachmentPlan;
    detachCartridge(): Promise<ViceWebRuntimeStateSnapshot>;
    detachDisk(unit: number): ViceWebRuntimeStateSnapshot;
    listMedia(kind?: ViceWebMediaKind): ViceWebMediaRecord[];
    readMedia(key: string): Uint8Array | null;
    exportPersistentState(): ViceWebPersistentState;
    importPersistentState(state: ViceWebPersistentState): ViceWebPersistentState;
    saveConfiguration(configuration?: Record<string, unknown>): Record<string, unknown>;
    loadConfiguration(): Record<string, unknown>;
    setResource(name: string, value: unknown): Promise<unknown>;
    getReuStatus(): ViceWebReuStatus;
    attachReuImage(image: { bytes: Uint8Array | ArrayBuffer | ArrayBufferView; capacityKiB: number }): Promise<ViceWebReuStatus>;
    exportReuImage(): Promise<ViceWebReuImage>;
    detachReuImage(options?: { discard?: boolean }): Promise<{ detached: boolean; preserved: ViceWebReuImage | null }>;
    setWarpEnabled(enabled: boolean): Promise<ViceWebFrameStatus>;
    getResource(name: string): unknown;
    readState(): ViceWebRuntimeStateSnapshot;
    readProfilerStatus(): ViceWebProfilerStatus;
    startProfilerCapture(options: ViceWebProfilerCaptureOptions): ViceWebProfilerStatus;
    stopProfilerCapture(token: ViceWebProfilerToken): ViceWebProfilerStatus;
    clearProfilerCapture(token: ViceWebProfilerToken): ViceWebProfilerStatus;
    captureProfilerSnapshot(token: ViceWebProfilerToken): ViceWebProfilerSnapshot;
    releaseProfilerSnapshot(lease: ViceWebProfilerLease): boolean;
    enableProfilerAnalysis(options: { nativeBuild: string }): Promise<{ enabled: true }>;
    registerProfilerRange(options: { manifest: ViceWebProfilerArtifactManifest; physicalStart: number; runStart: number; length: number }): Promise<unknown>;
    registerProfilerBuild(options: { result: object; targetId: string; buildDigest: string; physicalStart?: number; runStart?: number; length?: number; replace?: boolean }): Promise<{ artifact: ViceWebProfilerArtifactManifest['descriptor'] }>;
    analyzeProfilerCapture(token: ViceWebProfilerToken): Promise<unknown>;
    importProfilerCapture(file: Blob): Promise<unknown>;
    queryProfilerAnalysis(options: ViceWebProfilerAnalysisRequest): Promise<unknown>;
    exportProfilerChunk(options: { generation?: number; cancel?: boolean }): Promise<{ done: boolean; bytes?: Uint8Array }>;
    clearProfilerAnalysis(): { cleared: true; storage: unknown };
    writeInput(input: ViceWebInputEvent): ViceWebRecordedInputEvent;
    bindVideoTarget(canvas: unknown, options?: { width?: number; height?: number; scale?: number | 'fit' }): ViceWebFrameStatus;
    submitVideoFrame(frame?: { width?: number; height?: number; scale?: number | 'fit'; pixels?: Uint8Array | Uint8ClampedArray | ArrayBufferView; rgba?: Uint8Array | Uint8ClampedArray | ArrayBufferView }): ViceWebFrameStatus;
    pollVideoFrame(): ViceWebFrameStatus;
    presentStoppedVideoFrame(stopToken: ViceWebDebuggerStopToken):
        { presented: boolean; frameNumber?: number; changed?: boolean; reason?: string };
    pollAudioSamples(): ViceWebAudioStatus;
    resizeVideo(width: number, height: number, scale?: number | 'fit'): ViceWebFrameStatus;
    captureScreenshot(type?: string, quality?: number): string;
    unlockAudio(context?: unknown): Promise<ViceWebAudioStatus>;
    setAudioEnabled(enabled: boolean): ViceWebAudioStatus | Promise<ViceWebAudioStatus>;
    releaseAudio(): Promise<ViceWebAudioStatus>;
    enqueueAudioSamples(samples: Float32Array | ArrayBufferView | ArrayBuffer | number[], options?: { sampleRate?: number; channels?: number }): ViceWebAudioStatus;
    setAudioMuted(muted: boolean): ViceWebAudioStatus;
    setAudioVolume(volume: number): ViceWebAudioStatus;
    configureInputKeymap(entries: ViceWebKeymap, options?: { persist?: boolean }): ViceWebKeymap;
    resetInputKeymap(options?: { persist?: boolean }): ViceWebKeymap;
    configureJoystick(options?: { gamepadPort?: number; port?: number; swapPorts?: boolean; gamepadEnabled?: boolean; enabled?: boolean }): ViceWebInputStatus;
    setGamepadEnabled(enabled: boolean): ViceWebInputStatus;
    swapJoystickPorts(): ViceWebInputStatus;
    attachInputTarget(target: unknown): ViceWebInputStatus;
    /** DOM clipboard is literal. API default retains legacy VICE escape syntax. */
    handlePaste(text: string, options?: { literal?: boolean }): ViceWebRecordedInputEvent;
    handleTouchControl(control: string, pressed?: boolean, port?: number): ViceWebRecordedInputEvent;
    pollGamepads(gamepads?: unknown): ViceWebRecordedInputEvent[];
    captureFrameStatus(): ViceWebFrameStatus;
    captureAudioStatus(): ViceWebAudioStatus;
    saveSnapshot(name?: string): Promise<ViceWebSnapshot>;
    loadSnapshot(snapshot: string | { name?: string; bytes?: Uint8Array | ArrayBuffer | ArrayBufferView | string }): Promise<ViceWebRuntimeStateSnapshot>;
    addMonitorBreakpoint(address: string | number, options?: { enabled?: boolean; condition?: string | null }): ViceWebMonitorBreakpoint;
    removeMonitorBreakpoint(address: string | number): boolean;
    listMonitorBreakpoints(): ViceWebMonitorBreakpoint[];
    readMonitorBreakpointHit(): { pending: boolean; address: number; memspace: number | null; mapping: number | null; kind: number | null; checkpointId: number | null; guardId: number | null; ownerIds: readonly number[] };
    clearMonitorBreakpointHit(): { pending: boolean; address: number; memspace: number | null; mapping: number | null; kind: number | null; checkpointId: number | null; guardId: number | null; ownerIds: readonly number[] };
    readDebuggerCapabilities(): ViceWebDebuggerCapabilities;
    captureDebuggerStop(length?: number): { registers: Record<string, number>; mapping: number; memory: ViceWebMemoryInspection; stopToken: ViceWebDebuggerStopToken; hit: { pending: boolean; address: number; memspace: number | null; mapping: number | null; kind: number | null; checkpointId: number | null; guardId: number | null; ownerIds: readonly number[] }; capabilities: ViceWebDebuggerCapabilities };
    inspectAtStop(stopToken: ViceWebDebuggerStopToken, ranges: Array<{ space?: 'cpu'; address: number; length: number }>): { stopToken: ViceWebDebuggerStopToken; mapping: number; ranges: Array<{ space: 'cpu'; mapping: number; address: number; length: number; bytes: Uint8Array }> };
    canEditDebuggerRam(stopToken: ViceWebDebuggerStopToken, address: number, length?: 1 | 2 | 4): boolean;
    commitDebuggerMutation(stopToken: ViceWebDebuggerStopToken, edit: ViceWebDebuggerEdit):
        { stopped: ReturnType<ViceEmulatorRuntime['captureDebuggerStop']>;
            actual: number | Uint8Array; address: number | null; mutationGeneration: number };
    addMonitorBreakpointGuard(address: number, mapping: number, bytes: Uint8Array | number[], memspace?: number): number;
    removeMonitorBreakpointGuard(guardId: number): boolean;
    addMonitorBreakpointOwner(address: number, mapping: number, bytes: Uint8Array | number[], program: Int32Array | number[], memspace?: number): number;
    removeMonitorBreakpointOwner(ownerId: number): boolean;
    stepPastMonitorBreakpoint(address: number): ViceWebRuntimeStateSnapshot;
    stepMonitorInstruction(): ViceWebRuntimeStateSnapshot;
    stepMonitorFrame(stopToken: ViceWebDebuggerStopToken): ViceWebRuntimeStateSnapshot;
    readMonitorFrameStepStatus(): { state: 'unavailable' | 'idle' | 'armed' | 'vic-event-seen' | 'stopped' | 'cancelled';
        epoch?: number; pc?: number; mapping?: number; rasterLine?: number; rasterCycle?: number; cpuClock?: number };
    executeMonitorCommand(command: string): unknown;
    inspectMemory(address: string | number, length?: number): ViceWebMemoryInspection;
    subscribeMemory?(address: string | number, length: number, listener: (update: ViceWebMemoryUpdate) => void): () => void;
    writeMemory(address: string | number, bytes: Uint8Array | ArrayBuffer | ArrayBufferView | number[], options?: { profilerArtifact?: string }): { address: number; length: number } | Promise<{ address: number; length: number; profilerBinding: unknown }>;
    readRegisters(): Record<string, number>;
    disassemble(address: string | number, count?: number): string[];
    createDiagnosticBundle(): Record<string, unknown>;
    saveSession(name?: string, options?: { persist?: boolean }): Promise<ViceWebSessionRecord>;
    restoreSession(record?: ViceWebSessionRecord): Promise<ViceWebRuntimeStateSnapshot | null>;
    configureAutosave(options?: { enabled?: boolean; intervalMs?: number }): unknown;
    exportReproBundle(options?: { includeSnapshot?: boolean; snapshotName?: string; embedMedia?: boolean }): Promise<ViceWebReproBundle>;
    importReproBundle(bundle: ViceWebReproBundle): Promise<ViceWebRuntimeStateSnapshot>;
    reportError(error: Error | unknown, channel?: string): ViceWebDiagnosticError;
}

export function createViceEmulator(
    moduleOrFactory: Record<string, unknown> | ((options: Record<string, unknown>) => Promise<Record<string, unknown>> | Record<string, unknown>),
    options?: ViceWebRuntimeOptions
): Promise<ViceEmulatorRuntime>;

export const viceWebMachines: Readonly<Record<string, string>>;
export const viceWebMachineProfiles: readonly ViceWebMachineProfile[];
export const viceWebRuntimeStates: readonly ViceWebRuntimeState[];
export function getViceWebMachineProfile(machine?: string): ViceWebMachineProfile;
export function listViceWebMachineProfiles(): ViceWebMachineProfile[];
export function validateViceWebMediaForMachine(machine: string, media: ViceWebMediaInput): ViceWebMediaValidation;
export function createViceWebAttachmentPlan(machine: string, media: ViceWebMediaInput): ViceWebMediaAttachmentPlan;
export function createViceWebVideoRenderer(options?: Record<string, unknown>): unknown;
export function createViceWebAudioPipeline(options?: Record<string, unknown>): unknown;
export function createViceWebInputController(options?: Record<string, unknown>): unknown;
export function createViceWebMediaManager(options?: Record<string, unknown>): ViceWebMediaManager;
export function createViceWebMonitorDebugger(options?: Record<string, unknown>): unknown;
export function createViceWebSessionManager(options?: Record<string, unknown>): unknown;

export class ViceWebMediaManager {
    constructor(options?: Record<string, unknown>);
    importFile(file: unknown, options?: Partial<ViceWebMediaInput>): Promise<ViceWebMediaRecord>;
    importFiles(files: Iterable<unknown>, options?: Partial<ViceWebMediaInput>): Promise<ViceWebMediaRecord[]>;
    importMedia(media?: ViceWebMediaInput): ViceWebMediaRecord;
    listMedia(kind?: ViceWebMediaKind): ViceWebMediaRecord[];
    readMedia(key: string): Uint8Array | null;
    removeMedia(key: string): boolean;
    saveConfiguration(configuration?: Record<string, unknown>): Record<string, unknown>;
    loadConfiguration(): Record<string, unknown>;
    exportPersistentState(): ViceWebPersistentState;
    importPersistentState(state: ViceWebPersistentState): ViceWebPersistentState;
    restorePersistentState(): ViceWebPersistentState | null;
    savePersistentState(): ViceWebPersistentState | null;
    clearPersistentState(): void;
}
