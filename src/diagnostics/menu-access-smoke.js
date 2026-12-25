import assert from 'node:assert/strict';
import { createCommandRegistry } from '../commands/registry.js';

const registry = await createCommandRegistry();
const memberCommands = registry.availableForChat('group', 'user');
const adminCommands = registry.availableForChat('group', 'admin');
const ownerCommands = registry.availableForChat('group', 'owner');

for (const command of registry.all()) {
  if (command.access === 'owner') {
    assert.equal(command.permission, 'owner', command.name + ' must not expose owner access with a weaker permission.');
  }
  if (command.access === 'admin') {
    assert.equal(command.permission, 'admin', command.name + ' must not expose admin access with a weaker permission.');
  }
}

assert(memberCommands.every((command) => command.permission === 'user'));
assert(adminCommands.every((command) => command.permission !== 'owner'));
assert(ownerCommands.some((command) => command.category === 'owner'));
assert(ownerCommands.some((command) => command.category === 'admin'));
assert(!memberCommands.some((command) => ['owner', 'admin'].includes(command.category)));
assert(!adminCommands.some((command) => command.category === 'owner'));

for (const name of ['addcoin', 'addlimit', 'createcode', 'reseteco', 'takecoin', 'takelimit']) {
  const command = registry.resolve(name);
  assert.equal(command?.permission, 'owner', name + ' must be owner-only');
  assert.equal(command?.category, 'owner', name + ' must be in Owner menu');
}
for (const name of ['absen', 'kick', 'antilink', 'antispam', 'tagall']) {
  const command = registry.resolve(name);
  assert.equal(command?.permission, 'admin', name + ' must remain admin-only');
  assert.equal(command?.category, 'admin', name + ' must be in Admin menu');
}
console.log('Menu access smoke tests passed.');
