'use strict';
const nodemailer = require('nodemailer');

function enabled() { return !!(process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS); }

function transport() {
  return nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: Number(process.env.SMTP_PORT || 587),
    secure: String(process.env.SMTP_SECURE || 'false') === 'true',
    auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS }
  });
}

const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function leadTable(lead, routing, priority) {
  const rows = [
    ['Name', `${lead.firstName} ${lead.lastName}`], ['Phone', lead.phone], ['Email', lead.email],
    ['Zip / State', `${lead.zip} ${lead.state || ''}`], ['Vehicle', `${lead.vehicleYear} ${lead.vehicle}`],
    ['Film interest', lead.product], ['Priority', priority],
    ['Customer selected', routing.selected ? `${routing.selected.name} — ${[routing.selected.city, routing.selected.state].filter(Boolean).join(', ')}` : '— (general match form)'],
    ['Routed to', routing.assigned ? `${routing.assigned.name}${routing.assigned.city ? ' — ' + routing.assigned.city : ''}${routing.assigned.distanceMi != null ? ` (${routing.assigned.distanceMi} mi)` : ''}` : `Corporate — ${routing.reason === 'selected_no_email' ? 'selected shop has no lead email on its locator profile' : routing.reason}`],
    ['Nearest shops', routing.nearest.map(n => `${n.name} — ${n.city}, ${n.state} (${n.distanceMi} mi)`).join('<br>') || '—'],
    ['Notes', lead.message || '—'], ['Consent', lead.consent ? 'Yes' : 'No'], ['Source', lead.source]
  ];
  return `<table cellpadding="6" style="border-collapse:collapse;font:14px/1.4 Arial,sans-serif">${rows.map(([k, v]) =>
    `<tr><td style="border:1px solid #ddd;background:#f5f5f5;font-weight:bold">${esc(k)}</td><td style="border:1px solid #ddd">${k === 'Nearest shops' ? v : esc(v)}</td></tr>`).join('')}</table>`;
}

async function sendAll(lead, routing, priority) {
  if (!enabled()) return { skipped: true };
  const t = transport();
  const from = process.env.MAIL_FROM || process.env.SMTP_USER;
  // LUXE's dedicated lead inbox. It is on EVERY lead: it receives the corporate record and is CC'd on every email sent to a shop.
  const corp = (process.env.CORPORATE_LEAD_EMAIL || 'sales1@luxeprotectionfilms.com').split(',').map(s => s.trim()).filter(Boolean);
  const brand = 'LUXE Protection Films';
  const results = {};

  // 1. Corporate always gets the full record (+ archive mailbox that the Zoho sync job reads).
  const archive = (process.env.LEAD_ARCHIVE_EMAIL || 'info@luxeprotectionfilms.com').split(',').map(s => s.trim()).filter(Boolean);
  const machine = { v: 1, lead: { ...lead }, routing: { covered: routing.covered, reason: routing.reason, assigned: routing.assigned ? routing.assigned.name : null, distanceMi: routing.nearest[0] ? routing.nearest[0].distanceMi : null, nearest: routing.nearest.map(n => n.name), state: routing.location ? routing.location.state : lead.state }, priority, ts: new Date().toISOString() };
  results.corporate = await t.sendMail({
    from: `"${brand} Installer Locator" <${from}>`, to: corp, bcc: archive.filter(a => !corp.includes(a)), replyTo: lead.email,
    subject: `[${priority.startsWith('High') ? 'HIGH' : 'STD'}] Install lead — ${lead.vehicleYear} ${lead.vehicle} — ${lead.zip} → ${routing.assigned ? routing.assigned.name + (routing.assigned.city ? ' (' + routing.assigned.city + ')' : '') : 'CORPORATE'}${routing.selected ? ' · customer picked shop' : ''}`,
    html: `<p><b>New consumer installation lead.</b></p>${leadTable(lead, routing, priority)}<p style="color:#999;font-size:11px;margin-top:18px">Record for CRM sync (do not edit):</p><pre style="font-size:10px;color:#999;white-space:pre-wrap">LUXE-LEAD-JSON:${esc(JSON.stringify(machine))}:END-LUXE-LEAD-JSON</pre>`
  });

  // 2. Assigned installer gets the lead (only if approved in installers.json).
  if (routing.assigned) {
    results.installer = await t.sendMail({
      from: `"${brand}" <${from}>`, to: routing.assigned.leadEmail, cc: corp, replyTo: lead.email,
      subject: routing.selected
        ? `Quote request for ${routing.assigned.name}${routing.assigned.city ? ' (' + routing.assigned.city + ')' : ''} — ${lead.vehicleYear} ${lead.vehicle} (${lead.zip})`
        : `New LUXE PPF lead near you — ${lead.vehicleYear} ${lead.vehicle} (${lead.zip})`,
      html: `<p>Hi ${esc(routing.assigned.name)} team,</p><p>${routing.selected
        ? `A customer picked <b>your shop${routing.assigned.city ? ' in ' + esc(routing.assigned.city) : ''}</b> on the LUXE Installer Locator and requested a quote.`
        : 'A customer near you requested a LUXE PPF quote through the LUXE Installer Locator.'} Please reach out within 24 hours.</p>${leadTable(lead, routing, priority)}<p style="margin-top:14px">Need LUXE film for this job? Order on the dealer portal at <a href="https://www.luxeppfilms.com">luxeppfilms.com</a> or reply to this email and our team will get you set up.</p><p style="color:#666;font-size:12px">Sent by ${brand}. Reply goes to the customer; ${corp[0]} is copied so LUXE can make sure every customer is looked after.</p>`
    });
  }

  // 3. Consumer confirmation with nearest shops.
  const shops = routing.nearest.map(n =>
    `<li><b>${esc(n.name)}</b> — ${esc([n.address, n.city, n.state].filter(Boolean).join(', '))}${n.phone ? ` · ${esc(n.phone)}` : ''}${n.distanceMi != null ? ` · ${n.distanceMi} mi` : ''}</li>`).join('');
  results.consumer = await t.sendMail({
    from: `"${brand}" <${from}>`, to: lead.email, replyTo: corp[0],
    subject: `Your LUXE installer match — ${lead.vehicleYear} ${lead.vehicle}`,
    html: `<p>Hi ${esc(lead.firstName)},</p><p>Thanks for choosing LUXE Protection Films. ${routing.assigned
      ? `We've sent your request to <b>${esc(routing.assigned.name)}</b>${routing.assigned.city ? ' in ' + esc(routing.assigned.city) : ''}, ${routing.selected ? 'the LUXE installer you chose' : 'your nearest LUXE installer'} — they'll be in touch shortly.`
      : `Our team is reviewing your request and will connect you with the best LUXE installer for your area.`}</p>${shops ? `<p>Nearest LUXE installers:</p><ul>${shops}</ul>` : ''}<p>Browse all installers: <a href="https://luxeprotectionfilms.com/installer-locator/">luxeprotectionfilms.com/installer-locator</a></p><p>— ${brand}</p>`
  });
  return Object.fromEntries(Object.entries(results).map(([k, v]) => [k, v.messageId]));
}

module.exports = { enabled, sendAll };
