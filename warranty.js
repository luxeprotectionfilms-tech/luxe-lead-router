// Offline test for /api/warranty-claim: mocks SMTP. Run: node test/warranty.js
process.env.RATE_LIMIT_OFF = '1';
Object.assign(process.env, { SMTP_HOST: 'smtp.test', SMTP_USER: 'web@luxeprotectionfilms.com', SMTP_PASS: 'x' });
const nodemailer = require('nodemailer');
const sent = [];
nodemailer.createTransport = () => ({ sendMail: async m => { sent.push(m); return { messageId: 'm' + sent.length }; } });
const assert = require('assert');
const app = require('../src/server');
const { flagsFor } = require('../src/warranty');

const day = n => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);
const base = {
  filerType: 'Vehicle Owner', shopName: 'Bay Area PPF', installerName: 'Sam Lee', installerEmail: 'sam@bayppf.test', installerPhone: '510-555-0101',
  installerCity: 'Fremont', installerState: 'CA', workOrder: 'WO-1182', ownerName: 'Jane Doe', ownerEmail: 'jane@owner.test', ownerPhone: '408-555-0199',
  vehicleYear: '2024', vehicleMake: 'Porsche', vehicleModel: '911', vin: 'WP0AA2A92RS123456', installDate: day(400), product: 'Gloss Is Boss',
  noticedDate: day(5), defectType: 'Bubbling', affectedAreas: 'Hood leading edge', description: 'Bubbles forming along the hood edge after a month.',
  installerContacted: 'Yes — installer could not resolve it', removedOrReinstalled: 'no', attest: 'on'
};
const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0]);
function form(fields, photos = 4) {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.append(k, v);
  for (let i = 1; i <= photos; i++) fd.append('photo' + i, new Blob([jpg], { type: 'image/jpeg' }), `p${i}.jpg`);
  return fd;
}

(async () => {
  const srv = app.listen(0); const url = `http://127.0.0.1:${srv.address().port}/api/warranty-claim`;
  const post = fd => fetch(url, { method: 'POST', body: fd }).then(async r => ({ status: r.status, body: await r.json() }));

  // 1. Valid owner claim
  let r = await post(form(base));
  assert.equal(r.status, 200, JSON.stringify(r.body)); assert.match(r.body.id, /^LUXE-WC-\d{6}-[0-9A-F]{4}$/); assert.equal(r.body.flagged, false);
  assert.equal(sent.length, 2);
  assert.deepEqual(sent[0].to, ['Warranty@luxeprotectionfilms.com']); assert.deepEqual(sent[0].bcc, ['info@luxeprotectionfilms.com']);
  assert.equal(sent[0].attachments.length, 4); assert.match(sent[0].attachments[3].filename, /proof-of-install/);
  assert.match(sent[0].html, /LUXE-WARRANTY-JSON:/);
  assert.equal(sent[1].to, 'jane@owner.test'); assert.deepEqual(sent[1].cc, ['sam@bayppf.test']);
  console.log('ok  valid owner claim → desk + 4 attachments + confirmation cc installer');

  // 2. Missing photos + installer fields rejected
  sent.length = 0;
  r = await post(form({ ...base, shopName: '', installerEmail: 'bad' }, 2));
  assert.equal(r.status, 400); for (const f of ['shopName', 'installerEmail', 'photo3', 'photo4']) assert(r.body.fields.includes(f), f);
  assert.equal(sent.length, 0);
  console.log('ok  missing installer info / photos rejected:', r.body.fields.join(','));

  // 3. Bad VIN / future date
  r = await post(form({ ...base, vin: 'ABC123', installDate: day(-3) }));
  assert(r.body.fields.includes('vin') && r.body.fields.includes('installDate'));
  console.log('ok  bad VIN + future install date rejected');

  // 4. Installer filing: owner email optional, flags fire
  sent.length = 0;
  r = await post(form({ ...base, filerType: 'Installer / Dealer', ownerEmail: '', installDate: day(365 * 7), noticedDate: day(45), removedOrReinstalled: 'yes', installerContacted: 'I am the installer' }));
  assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(r.body.flagged, true);
  assert.match(sent[0].subject, /^\[REVIEW\]/); assert.equal(sent[1].to, 'sam@bayppf.test'); assert.deepEqual(sent[1].cc, []);
  console.log('ok  installer filing, flagged claim marked [REVIEW]');
  console.log('    flags:', flagsFor({ ...base, installDate: day(365 * 7), noticedDate: day(45), removedOrReinstalled: 'yes', installerContacted: 'No — not yet' }).join(' | '));

  // 5. Wrong file type ignored → counts as missing
  const fd = form(base, 3); fd.append('photo4', new Blob(['x'], { type: 'text/plain' }), 'x.txt');
  r = await post(fd); assert.equal(r.status, 400); assert(r.body.fields.includes('photo4'));
  console.log('ok  non-image upload refused');

  srv.close(); console.log('\nall warranty tests passed');
})().catch(e => { console.error(e); process.exit(1); });
