'use strict';
// LUXE Limited Warranty claims — POST /api/warranty-claim (multipart: fields + photo1..photo4).
// Emails the warranty desk with the four files attached, and a confirmation to the filer.
const crypto = require('crypto');
const multer = require('multer');
const nodemailer = require('nodemailer');

const MAX_FILE = 10 * 1024 * 1024;   // per file (matches the page)
const MAX_TOTAL = 20 * 1024 * 1024;  // all four together — Gmail rejects messages over 25 MB
const SLOTS = ['photo1', 'photo2', 'photo3', 'photo4'];
const SLOT_LABEL = { photo1: 'full-vehicle', photo2: 'defect-closeup-1', photo3: 'defect-closeup-2', photo4: 'proof-of-install' };
const OK_TYPES = /^(image\/(jpeg|png|webp|heic|heif)|application\/pdf)$/;
const EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/heic': 'heic', 'image/heif': 'heif', 'application/pdf': 'pdf' };

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_FILE, files: 4, fields: 60, fieldSize: 8 * 1024 },
  // Anything that is not a photo or PDF is dropped, so the slot simply counts as missing.
  fileFilter: (req, file, cb) => cb(null, SLOTS.includes(file.fieldname) && OK_TYPES.test(file.mimetype))
}).fields(SLOTS.map(name => ({ name, maxCount: 1 })));

const s = (v, max = 200) => String(v ?? '').trim().slice(0, max);
const esc = v => String(v ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const isEmail = v => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v);
const isDate = v => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v));
const list = (v, d) => (v || d).split(',').map(x => x.trim()).filter(Boolean);

function parse(b) {
  return {
    filerType: s(b.filerType, 40),
    shopName: s(b.shopName, 120), installerName: s(b.installerName, 80), installerEmail: s(b.installerEmail, 120).toLowerCase(),
    installerPhone: s(b.installerPhone, 30), installerCity: s(b.installerCity, 80), installerState: s(b.installerState, 40),
    workOrder: s(b.workOrder, 60), dealerAccount: s(b.dealerAccount, 120),
    ownerName: s(b.ownerName, 120), ownerEmail: s(b.ownerEmail, 120).toLowerCase(), ownerPhone: s(b.ownerPhone, 30), ownerZip: s(b.ownerZip, 12),
    vehicleYear: s(b.vehicleYear, 4), vehicleMake: s(b.vehicleMake, 60), vehicleModel: s(b.vehicleModel, 60),
    vin: s(b.vin, 17).toUpperCase(), vehicleColor: s(b.vehicleColor, 40), mileage: s(b.mileage, 12),
    installDate: s(b.installDate, 10), product: s(b.product, 60), filmShade: s(b.filmShade, 60), rollLot: s(b.rollLot, 60), coverage: s(b.coverage, 160),
    noticedDate: s(b.noticedDate, 10), defectType: s(b.defectType, 60), affectedAreas: s(b.affectedAreas, 200), description: s(b.description, 3000),
    installerContacted: s(b.installerContacted, 60), removedOrReinstalled: s(b.removedOrReinstalled, 5).toLowerCase(), careProducts: s(b.careProducts, 200),
    attest: ['on', 'true', '1', 'yes'].includes(String(b.attest ?? '').toLowerCase()),
    source: s(b.source || 'unknown', 40)
  };
}

function validate(c, files) {
  const bad = [];
  const today = new Date().toISOString().slice(0, 10);
  const ownerFiles = c.filerType === 'Vehicle Owner';
  if (!['Installer / Dealer', 'Vehicle Owner'].includes(c.filerType)) bad.push('filerType');
  for (const f of ['shopName', 'installerName', 'installerCity', 'installerState', 'ownerName', 'vehicleMake', 'vehicleModel', 'product', 'defectType', 'affectedAreas', 'installerContacted']) if (!c[f]) bad.push(f);
  if (!isEmail(c.installerEmail)) bad.push('installerEmail');
  if ((ownerFiles || c.ownerEmail) && !isEmail(c.ownerEmail)) bad.push('ownerEmail');
  for (const f of ['installerPhone', 'ownerPhone']) if (c[f].replace(/\D/g, '').length < 7) bad.push(f);
  if (!/^(19|20)\d{2}$/.test(c.vehicleYear)) bad.push('vehicleYear');
  if (!/^[A-HJ-NPR-Z0-9]{17}$/.test(c.vin)) bad.push('vin');
  if (!isDate(c.installDate) || c.installDate > today) bad.push('installDate');
  if (!isDate(c.noticedDate) || c.noticedDate > today || (isDate(c.installDate) && c.noticedDate < c.installDate)) bad.push('noticedDate');
  if (c.description.length < 20) bad.push('description');
  if (!['yes', 'no'].includes(c.removedOrReinstalled)) bad.push('removedOrReinstalled');
  if (!c.attest) bad.push('attest');
  for (const slot of SLOTS) if (!files[slot]) bad.push(slot);
  return bad;
}

// Eligibility flags. A flagged claim is never rejected — the desk email subject gets [REVIEW].
function flagsFor(c) {
  const flags = [];
  const days = (a, b) => Math.floor((Date.parse(b) - Date.parse(a)) / 86400000);
  const today = new Date().toISOString().slice(0, 10);
  if (isDate(c.installDate)) {
    const yrs = days(c.installDate, today) / 365.25;
    const fiveYear = /aeriven|window/i.test(String(c.product)); // Aeriven window film: 5 years. Paint protection film: 10 years.
    if (yrs > 10) flags.push('Installed more than 10 years ago — outside the longest warranty term');
    else if (yrs > 5) flags.push(fiveYear ? 'Installed more than 5 years ago — outside the 5-year window film term' : 'Installed more than 5 years ago — confirm the product carries the 10-year term');
  }
  if (isDate(c.noticedDate) && days(c.noticedDate, today) > 30) flags.push('Filed more than 30 days after the defect was noticed');
  if (String(c.removedOrReinstalled).toLowerCase() === 'yes') flags.push('Film was removed or reinstalled after the original installation');
  if (/^no\b/i.test(String(c.installerContacted))) flags.push('Installer has not been contacted first');
  if (c.filerType === 'Vehicle Owner' && !c.workOrder) flags.push('Owner filing with no work order or invoice number');
  return flags;
}

function claimId() {
  const d = new Date().toISOString().slice(2, 10).replace(/-/g, '');
  return `LUXE-WC-${d}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
}

function table(rows) {
  return `<table cellpadding="6" style="border-collapse:collapse;font:14px/1.4 Arial,sans-serif">${rows.filter(r => r[1]).map(([k, v]) =>
    `<tr><td style="border:1px solid #ddd;background:#f5f5f5;font-weight:bold;white-space:nowrap">${esc(k)}</td><td style="border:1px solid #ddd">${esc(v)}</td></tr>`).join('')}</table>`;
}

function claimTable(c, id) {
  return table([
    ['Claim ID', id], ['Filed by', c.filerType],
    ['Installer', `${c.shopName} — ${c.installerName}`], ['Installer contact', `${c.installerEmail} · ${c.installerPhone}`],
    ['Installer location', `${c.installerCity}, ${c.installerState}`], ['Work order / invoice', c.workOrder], ['Dealer account', c.dealerAccount],
    ['Owner', c.ownerName], ['Owner contact', [c.ownerEmail, c.ownerPhone, c.ownerZip].filter(Boolean).join(' · ')],
    ['Vehicle', `${c.vehicleYear} ${c.vehicleMake} ${c.vehicleModel}`], ['VIN', c.vin], ['Paint colour', c.vehicleColor], ['Mileage', c.mileage],
    ['Installed', c.installDate], ['Film', [c.product, c.filmShade].filter(Boolean).join(' — ')], ['Roll / lot', c.rollLot], ['Coverage', c.coverage],
    ['Defect noticed', c.noticedDate], ['Defect type', c.defectType], ['Affected areas', c.affectedAreas], ['Description', c.description],
    ['Installer contacted', c.installerContacted], ['Removed / reinstalled', c.removedOrReinstalled], ['Care products', c.careProducts], ['Source', c.source]
  ]);
}

async function send(c, files, id, flags) {
  const t = nodemailer.createTransport({
    host: process.env.SMTP_HOST, port: Number(process.env.SMTP_PORT || 587),
    secure: String(process.env.SMTP_SECURE || 'false') === 'true',
    auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS }
  });
  const from = process.env.MAIL_FROM || process.env.SMTP_USER;
  const desk = list(process.env.WARRANTY_EMAIL, 'Warranty@luxeprotectionfilms.com');
  const deskLc = desk.map(a => a.toLowerCase());
  const archive = list(process.env.LEAD_ARCHIVE_EMAIL, 'info@luxeprotectionfilms.com').filter(a => !deskLc.includes(a.toLowerCase()));
  const ownerFiles = c.filerType === 'Vehicle Owner';
  const filerEmail = ownerFiles ? c.ownerEmail : c.installerEmail;
  const filerName = (ownerFiles ? c.ownerName : c.installerName).split(' ')[0];
  const vehicle = `${c.vehicleYear} ${c.vehicleMake} ${c.vehicleModel}`;
  const attachments = SLOTS.map(slot => {
    const f = files[slot];
    return { filename: `${id}-${SLOT_LABEL[slot]}.${EXT[f.mimetype] || 'bin'}`, content: f.buffer, contentType: f.mimetype };
  });
  const machine = { v: 1, id, claim: c, flags, ts: new Date().toISOString() };
  const flagHtml = flags.length ? `<p style="background:#fff3cd;border:1px solid #f0dc8a;padding:10px 12px"><b>Review before approving:</b><br>${flags.map(esc).join('<br>')}</p>` : '';

  const out = {};
  out.desk = await t.sendMail({
    from: `"LUXE Warranty Claims" <${from}>`, to: desk, bcc: archive, replyTo: filerEmail,
    subject: `${flags.length ? '[REVIEW] ' : ''}Warranty claim ${id} — ${vehicle} — ${c.defectType} — ${c.shopName}`,
    html: `<p><b>New LUXE warranty claim.</b> Four files attached: full vehicle, two close-ups, proof of installation.</p>${flagHtml}${claimTable(c, id)}<p style="color:#999;font-size:11px;margin-top:18px">Record for claim tracking (do not edit):</p><pre style="font-size:10px;color:#999;white-space:pre-wrap">LUXE-WARRANTY-JSON:${esc(JSON.stringify(machine))}:END-LUXE-WARRANTY-JSON</pre>`,
    attachments
  });
  out.confirmation = await t.sendMail({
    from: `"LUXE Protection Films" <${from}>`, to: filerEmail,
    cc: ownerFiles && c.installerEmail !== filerEmail ? [c.installerEmail] : [], replyTo: desk[0],
    subject: `We received your LUXE warranty claim ${id}`,
    html: `<p>Hi ${esc(filerName)},</p><p>We received your warranty claim for the <b>${esc(vehicle)}</b> (VIN ${esc(c.vin)}). Your claim ID is <b>${esc(id)}</b> — keep it for any follow-up.</p><p>The LUXE warranty desk reviews every claim against the <a href="https://www.luxeppfilms.com/pages/warranty">LUXE Limited Warranty</a> and may ask for more photos or an inspection. Approved claims receive replacement film for the defective portion at no cost.</p>${claimTable(c, id)}<p>Questions? Reply to this email or call (510) 366-7351.</p><p>— LUXE Protection Films</p>`
  });
  return { desk: out.desk.messageId, confirmation: out.confirmation.messageId };
}

function handle(req, res, rateLimited) {
  upload(req, res, async err => {
    if (err) {
      const msg = err.code === 'LIMIT_FILE_SIZE' ? 'One of the files is over 10 MB. Please choose a smaller one.' : 'Could not read the upload. Please try again.';
      return res.status(400).json({ ok: false, error: msg, fields: err.field ? [err.field] : [] });
    }
    const body = req.body || {};
    if (body.website2) return res.json({ ok: true, id: claimId(), flagged: false }); // honeypot
    if (rateLimited && rateLimited(req.ip)) return res.status(429).json({ ok: false, error: 'Too many requests. Please try again in a few minutes.' });

    const files = {};
    for (const slot of SLOTS) if (req.files && req.files[slot] && req.files[slot][0]) files[slot] = req.files[slot][0];
    const claim = parse(body);
    const bad = validate(claim, files);
    if (bad.length) return res.status(400).json({ ok: false, error: 'Please complete the highlighted fields.', fields: bad });
    if (Object.values(files).reduce((n, f) => n + f.size, 0) > MAX_TOTAL) return res.status(400).json({ ok: false, error: 'The four files are over 20 MB together. Please use smaller photos.', fields: SLOTS });
    if (!(process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS)) return res.status(503).json({ ok: false, error: 'The claim service is not available right now.' });

    const id = claimId(), flags = flagsFor(claim);
    try {
      const mail = await send(claim, files, id, flags);
      console.log(JSON.stringify({ event: 'warranty_claim', id, flags, filer: claim.filerType, shop: claim.shopName, vin: claim.vin, product: claim.product, mail }));
      res.json({ ok: true, id, flagged: flags.length > 0 });
    } catch (e) {
      console.log(JSON.stringify({ event: 'warranty_claim_error', id, error: e.message }));
      res.status(502).json({ ok: false, error: 'We could not send your claim.' });
    }
  });
}

module.exports = { handle, flagsFor };
