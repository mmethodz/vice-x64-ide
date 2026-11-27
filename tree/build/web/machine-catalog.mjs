const WEB_C64_PAL_RESOURCES = Object.freeze({
    MachineVideoStandard: 'PAL',
    SidEngine: '1',
    SidResidSampling: '0'
});

const WEB_C64_SID_RESOURCES = Object.freeze({
    SidEngine: '1',
    SidResidSampling: '0'
});

const MACHINE_PROFILES = Object.freeze([
    {
        id: 'x64sc',
        family: 'c64',
        label: 'C64 (accurate)',
        executable: 'x64sc',
        aliases: ['c64sc', 'c64-accurate'],
        defaultDriveUnit: 8,
        mediaKinds: ['disk', 'tape', 'cartridge', 'program', 'psid', 'snapshot'],
        peripherals: ['drive8', 'drive9', 'datasette', 'cartridge', 'joystick', 'printer'],
        resources: WEB_C64_PAL_RESOURCES
    },
    {
        id: 'x64',
        family: 'c64',
        label: 'C64 (fast)',
        executable: 'x64',
        aliases: ['c64'],
        defaultDriveUnit: 8,
        mediaKinds: ['disk', 'tape', 'cartridge', 'program', 'psid', 'snapshot'],
        peripherals: ['drive8', 'drive9', 'datasette', 'cartridge', 'joystick', 'printer'],
        resources: WEB_C64_PAL_RESOURCES
    },
    {
        id: 'x128',
        family: 'c128',
        label: 'C128',
        executable: 'x128',
        aliases: ['c128'],
        defaultDriveUnit: 8,
        mediaKinds: ['disk', 'tape', 'cartridge', 'program', 'snapshot'],
        peripherals: ['drive8', 'drive9', 'datasette', 'cartridge', 'joystick', 'printer'],
        resources: WEB_C64_PAL_RESOURCES
    },
    {
        id: 'xvic',
        family: 'vic20',
        label: 'VIC-20',
        executable: 'xvic',
        aliases: ['vic20'],
        defaultDriveUnit: 8,
        mediaKinds: ['disk', 'tape', 'cartridge', 'program', 'snapshot'],
        peripherals: ['drive8', 'datasette', 'cartridge', 'joystick'],
        resources: { MachineVideoStandard: 'PAL' }
    },
    {
        id: 'xplus4',
        family: 'plus4',
        label: 'Plus/4',
        executable: 'xplus4',
        aliases: ['plus4', 'c16'],
        defaultDriveUnit: 8,
        mediaKinds: ['disk', 'tape', 'program', 'snapshot'],
        peripherals: ['drive8', 'datasette', 'joystick'],
        resources: { MachineVideoStandard: 'PAL' }
    },
    {
        id: 'xpet',
        family: 'pet',
        label: 'PET',
        executable: 'xpet',
        aliases: ['pet'],
        defaultDriveUnit: 8,
        mediaKinds: ['disk', 'tape', 'program', 'snapshot'],
        peripherals: ['drive8', 'datasette', 'ieee488', 'printer'],
        resources: {}
    },
    {
        id: 'xcbm5x0',
        family: 'cbm2',
        label: 'CBM-II 5x0',
        executable: 'xcbm5x0',
        aliases: ['cbm5x0'],
        defaultDriveUnit: 8,
        mediaKinds: ['disk', 'program', 'snapshot'],
        peripherals: ['drive8', 'joystick'],
        resources: {}
    },
    {
        id: 'xcbm6x0',
        family: 'cbm2',
        label: 'CBM-II 6x0/7x0',
        executable: 'xcbm6x0',
        aliases: ['cbm6x0', 'cbm7x0'],
        defaultDriveUnit: 8,
        mediaKinds: ['disk', 'program', 'snapshot'],
        peripherals: ['drive8', 'ieee488'],
        resources: {}
    },
    {
        id: 'x64dtv',
        family: 'c64dtv',
        label: 'C64DTV',
        executable: 'x64dtv',
        aliases: ['c64dtv'],
        defaultDriveUnit: 8,
        mediaKinds: ['disk', 'program', 'snapshot'],
        peripherals: ['drive8', 'joystick'],
        resources: WEB_C64_PAL_RESOURCES
    },
    {
        id: 'xscpu64',
        family: 'scpu64',
        label: 'SCPU64',
        executable: 'xscpu64',
        aliases: ['scpu64'],
        defaultDriveUnit: 8,
        mediaKinds: ['disk', 'tape', 'cartridge', 'program', 'snapshot'],
        peripherals: ['drive8', 'drive9', 'datasette', 'cartridge', 'joystick'],
        resources: WEB_C64_PAL_RESOURCES
    },
    {
        id: 'vsid',
        family: 'sid',
        label: 'VSID',
        executable: 'vsid',
        aliases: ['sid'],
        defaultDriveUnit: 0,
        mediaKinds: ['psid', 'snapshot'],
        peripherals: ['audio'],
        resources: WEB_C64_SID_RESOURCES
    }
]);

const PROFILE_BY_ID = new Map();
const ALIAS_TO_ID = new Map();

for (const profile of MACHINE_PROFILES) {
    PROFILE_BY_ID.set(profile.id, profile);
    ALIAS_TO_ID.set(profile.id, profile.id);
    ALIAS_TO_ID.set(profile.executable, profile.id);
    ALIAS_TO_ID.set(profile.family, profile.id);
    for (const alias of profile.aliases || []) {
        ALIAS_TO_ID.set(alias, profile.id);
    }
}

function cloneProfile(profile) {
    return Object.freeze({
        ...profile,
        aliases: Object.freeze([...(profile.aliases || [])]),
        mediaKinds: Object.freeze([...(profile.mediaKinds || [])]),
        peripherals: Object.freeze([...(profile.peripherals || [])]),
        resources: Object.freeze({ ...(profile.resources || {}) })
    });
}

export function normalizeViceWebMachineId(machine = 'x64sc') {
    const key = String(machine || 'x64sc').trim().toLowerCase();
    return ALIAS_TO_ID.get(key) || key || 'x64sc';
}

export function listViceWebMachineProfiles() {
    return MACHINE_PROFILES.map(cloneProfile);
}

export function getViceWebMachineProfile(machine = 'x64sc') {
    const id = normalizeViceWebMachineId(machine);
    const profile = PROFILE_BY_ID.get(id);
    if (!profile) {
        throw new RangeError(`unsupported VICE web machine: ${machine}`);
    }
    return cloneProfile(profile);
}

export function isViceWebMachineSupported(machine) {
    return PROFILE_BY_ID.has(normalizeViceWebMachineId(machine));
}

export function validateViceWebMediaForMachine(machine, media = {}) {
    const profile = getViceWebMachineProfile(machine);
    const kind = String(media.kind || 'file');
    const supported = profile.mediaKinds.includes(kind);
    return Object.freeze({
        machine: profile.id,
        kind,
        supported,
        reason: supported ? null : `${profile.id} does not support ${kind} media in the browser catalog`
    });
}

export function createViceWebAttachmentPlan(machine, media = {}) {
    const profile = getViceWebMachineProfile(machine);
    const validation = validateViceWebMediaForMachine(profile.id, media);
    if (!validation.supported) {
        throw new RangeError(validation.reason);
    }
    const kind = String(media.kind || 'file');
    const defaultUnit = kind === 'disk' ? profile.defaultDriveUnit : kind === 'tape' ? 1 : kind === 'psid' ? 0 : 0;
    const unit = Number.isFinite(media.unit) ? Math.trunc(media.unit) : defaultUnit;
    const peripheral = kind === 'disk'
        ? `drive${unit || profile.defaultDriveUnit}`
        : kind === 'tape'
            ? 'datasette'
            : kind === 'cartridge'
                ? 'cartridge'
                : kind === 'psid'
                    ? 'audio'
                    : 'runtime';
    return Object.freeze({
        machine: profile.id,
        family: profile.family,
        executable: profile.executable,
        kind,
        unit,
        peripheral,
        path: media.path || null,
        name: media.name || null
    });
}

export const viceWebMachineProfiles = Object.freeze(MACHINE_PROFILES.map(cloneProfile));
