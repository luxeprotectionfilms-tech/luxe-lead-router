// Smoke test: node test/smoke.js  (uses the data/installers.json snapshot; no network, no real email)
process.env.WP_STORES_URL = 'http://127.0.0.1:9/offline';   // force snapshot roster
process.env.RATE_LIMIT_OFF = '1';
process.env.SMTP_HOST = 'test'; process.env.SMTP_USER = 'web@luxeprotectionfilms.com'; process.env.SMTP_PASS = 'x';
const nodemailer = require('nodemailer');
const sent = [];
nodemailer.createTransport = () => ({ sendMail: async m => { sent.push(m); return { messageId: 'test-' + sent.length }; } });

const app = require('../src/server');
const srv = app.listen(0, async () => {
  const base = `http://127.0.0.1:${srv.address().port}`;
  const post = (b) => fetch(base + '/api/installer-lead', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://luxeprotectionfilms.com' }, body: JSON.stringify(b) }).then(r => r.json());
  const good = { firstName: 'Test', lastName: 'Lead', email: 'test@example.com', phone: '4085551212', zip: '95126', vehicle: 'Porsche 911', vehicleYear: '2024', product: 'Gloss Is Boss', consent: true, source: 'smoke' };
  const installerMail = () => sent.filter(m => !/Install lead/.test(m.subject) && m.to !== 'test@example.com').pop();
  const cases = [
    ['General form, San Jose → SFS Bay Area', good, r => r.assigned === 'SFS Bay Area'],
    ['General form, Roseville → The Detail Hut', { ...good, zip: '95678' }, r => r.assigned === 'The Detail Hut'],
    ['Picked Try Customs (Austin) → Try Customs, not corporate', { ...good, zip: '78753', installerId: '59', installer: 'Try Customs' }, r => r.assigned === 'Try Customs'],
    ['Picked The Detail Hut Fremont from a Roseville zip → Fremont gets it (customer choice wins)', { ...good, zip: '95678', installerId: '49' }, r => r.assigned === 'The Detail Hut' && /Fremont/.test(installerMail().subject)],
    ['Picked R Wraps (email now approved) → R Wraps only', { ...good, zip: '94545', installerId: '64', consentScope: 'installers' }, r => r.ok && r.assigned === 'R Wraps LLC' && r.sharedWith === 1],
    ['Picked Zuin Wraps (Brazil, no US zip) → Zuin', { ...good, zip: '29106', installerId: '54' }, r => r.assigned === 'Zuin Wraps'],
    ['Picked KayWrapz (email kept from approvals) → KayWrapz', { ...good, zip: '34736', installerId: '48' }, r => r.assigned === 'KayWrapz' && installerMail().to === 'cadence@kaywrapz.com'],
    ['Picked Silicon Valley Autospa (closed) → ignored, nearest open shop', { ...good, zip: '94587', installerId: '29' }, r => r.assigned && r.assigned !== 'Silicon Valley Autospa'],
    ['General form, Sarasota → 941 Wraps', { ...good, zip: '34236' }, r => r.ok && r.covered && r.assigned === '941 Wraps'],
    ['Old consent wording, Fremont 94538 → one shop only', { ...good, zip: '94538' }, r => r.sharedWith === 1 && r.assigned === 'JJ Detailing & PPF'],
    ['Shared, Fremont 94538 → JJ + The Detail Hut', { ...good, zip: '94538', consentScope: 'installers' }, r => r.sharedWith === 2 && r.assigned === 'JJ Detailing & PPF and The Detail Hut'],
    ['Shared, Fremont 94536 → 3 shops max', { ...good, zip: '94536', consentScope: 'installers' }, r => r.sharedWith === 3],
    ['Shared, Austin → one shop in range', { ...good, zip: '78753', consentScope: 'installers' }, r => r.sharedWith === 1 && r.assigned === 'Try Customs'],
    ['Shared but customer picked The Detail Hut → only The Detail Hut', { ...good, zip: '94536', installerId: '49', consentScope: 'installers' }, r => r.sharedWith === 1 && r.assigned === 'The Detail Hut'],
    ['Missing consent → 400', { ...good, consent: false }, r => r.ok === false && r.fields.includes('consent')],
    ['Bad zip → no coverage', { ...good, zip: '00000' }, r => r.ok && !r.covered && r.nearest.length === 0],
  ];
  let fail = 0;
  for (const [name, body, check] of cases) {
    const before = sent.length;
    const r = await post(body); let ok = false;
    try { ok = !!check(r); } catch (e) { ok = false; }
    // Every lead: corporate inbox gets the record; every shop email CCs the corporate inbox.
    const batch = sent.slice(before);
    if (r.ok && body.consent !== false) {
      const corpOk = batch.some(m => /Install lead/.test(m.subject) && [].concat(m.to).includes('sales1@luxeprotectionfilms.com'));
      const shop = batch.filter(m => !/Install lead/.test(m.subject) && m.to !== 'test@example.com');
      const ccOk = shop.every(m => [].concat(m.cc || []).includes('sales1@luxeprotectionfilms.com'));
      if (!corpOk || !ccOk) { ok = false; console.log('   corporate copy:', corpOk, '| CC on shop email:', ccOk); }
    }
    if (!ok) fail++;
    console.log((ok ? 'PASS' : 'FAIL'), name, ok ? '' : JSON.stringify(r));
  }
  const h = await fetch(base + '/api/health').then(r => r.json());
  console.log('health', JSON.stringify(h));
  if (process.env.SHOW_MAIL) { const m = sent.find(x => /Quote request/.test(x.subject)); console.log('\nSAMPLE SHOP EMAIL\nto:', m.to, '| cc:', m.cc, '\nsubject:', m.subject, '\n', m.html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').slice(0, 900)); }
  srv.close(); process.exit(fail ? 1 : 0);
});
