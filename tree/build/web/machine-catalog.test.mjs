import assert from 'node:assert/strict';
import {
    createViceWebAttachmentPlan,
    getViceWebMachineProfile,
    isViceWebMachineSupported,
    listViceWebMachineProfiles,
    normalizeViceWebMachineId,
    validateViceWebMediaForMachine,
    viceWebMachineProfiles
} from './machine-catalog.mjs';

assert.equal(normalizeViceWebMachineId('c64sc'), 'x64sc');
assert.equal(normalizeViceWebMachineId('VIC20'), 'xvic');
assert.equal(isViceWebMachineSupported('x128'), true);
assert.equal(isViceWebMachineSupported('unknown'), false);

const profiles = listViceWebMachineProfiles();
assert.ok(profiles.length >= 10);
assert.equal(profiles.length, viceWebMachineProfiles.length);
assert.equal(getViceWebMachineProfile('c64').id, 'x64');
assert.equal(getViceWebMachineProfile('sid').id, 'vsid');
assert.deepEqual(getViceWebMachineProfile('xpet').peripherals.includes('ieee488'), true);
assert.deepEqual(getViceWebMachineProfile('x64sc').resources, {
    MachineVideoStandard: 'PAL',
    SidEngine: '1',
    SidResidSampling: '0'
});
assert.deepEqual(getViceWebMachineProfile('vsid').resources, {
    SidEngine: '1',
    SidResidSampling: '0'
});

const diskValidation = validateViceWebMediaForMachine('x64sc', { kind: 'disk' });
assert.equal(diskValidation.supported, true);
assert.equal(diskValidation.machine, 'x64sc');

const psidOnPet = validateViceWebMediaForMachine('xpet', { kind: 'psid' });
assert.equal(psidOnPet.supported, false);
assert.match(psidOnPet.reason, /xpet does not support psid/);

const diskPlan = createViceWebAttachmentPlan('x128', { kind: 'disk', unit: 9, name: 'demo.d64', path: '/vice/user/media/demo.d64' });
assert.deepEqual(diskPlan, {
    machine: 'x128',
    family: 'c128',
    executable: 'x128',
    kind: 'disk',
    unit: 9,
    peripheral: 'drive9',
    path: '/vice/user/media/demo.d64',
    name: 'demo.d64'
});

const tapePlan = createViceWebAttachmentPlan('vic20', { kind: 'tape', name: 'loader.tap' });
assert.equal(tapePlan.peripheral, 'datasette');
assert.equal(tapePlan.unit, 1);

const sidPlan = createViceWebAttachmentPlan('vsid', { kind: 'psid', name: 'song.sid' });
assert.equal(sidPlan.peripheral, 'audio');
assert.equal(sidPlan.unit, 0);

assert.throws(() => getViceWebMachineProfile('unknown'), /unsupported VICE web machine/);
assert.throws(() => createViceWebAttachmentPlan('xpet', { kind: 'cartridge' }), /does not support cartridge/);

console.log('machine catalog tests passed');
