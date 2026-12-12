import assert from 'node:assert/strict';
import { createGroupModerationService } from '../services/group-moderation.js';

const store = new Map();
const repositories = {
  settings: {
    get(scope, scopeId, key, fallback = null) {
      return store.get([scope, scopeId, key].join(':')) ?? fallback;
    },
    set(scope, scopeId, key, value) {
      store.set([scope, scopeId, key].join(':'), String(value));
    },
  },
};
let clock = 10_000;
const service = createGroupModerationService(repositories, { now: () => clock });
const group = 'security-smoke@g.us';
const sender = 'user-smoke@s.whatsapp.net';

assert.equal(service.get(group).antilink, false);
service.setFeature(group, 'antilink', true);
assert.equal(service.checkMessage(group, sender, 'cek https://example.com').reason, 'link');
service.setFeature(group, 'antilink', false);
assert.equal(service.checkMessage(group, sender, 'cek https://example.com'), null);

service.addBadword(group, 'kata terlarang');
service.setFeature(group, 'antibadword', true);
assert.equal(service.checkMessage(group, sender, 'ini KATA TERLARANG ya').reason, 'badword');
assert.equal(service.removeBadword(group, 'kata terlarang').removed, true);
assert.equal(service.checkMessage(group, sender, 'ini kata terlarang'), null);

service.setFeature(group, 'antispam', true);
for (let index = 0; index < 4; index += 1) {
  assert.equal(service.checkMessage(group, sender, 'pesan ' + index), null);
}
assert.equal(service.checkMessage(group, sender, 'pesan kelima').reason, 'spam');
assert.equal(service.checkMessage(group, sender, 'pesan baru'), null);
clock += 9_000;
for (let index = 0; index < 4; index += 1) service.checkMessage(group, sender, 'pesan ' + index);
clock += 9_000;
assert.equal(service.checkMessage(group, sender, 'pesan setelah window'), null);

assert.throws(() => service.setFeature(group, 'unknown', true), /tidak dikenal/);
assert.throws(() => service.addBadword(group, 'x'), /2–80/);
console.log('Group security smoke tests passed: persistent settings, link detection, badword filter, spam window and input validation.');
