'use strict';
// Installer roster + lead routing.
// Source of truth = the WordPress installer locator (Agile Store Locator) at luxeprotectionfilms.com/installer-locator.
// The roster is pulled live from WordPress every 10 minutes. data/installers.json is the fallback snapshot
// (used if WordPress can't be reached) and the place for extra approved lead emails a WP profile doesn't have.
const zipcodes = require('zipcodes');
const snapshot = require('../data/installers.json');

const COVERAGE_MILES = Number(process.env.COVERAGE_MILES || 150);
const NEAREST_COUNT = 3;
// Shared leads (CEO, 18 Dec 2026): when shops overlap, each of them gets the lead and whoever replies first can win it.
// The nearest shop always gets it; others join when they are within SHARE_MILES of the customer, or within
// SHARE_SLACK_MILES of the nearest shop's distance. At most SHARE_MAX shops.
// Applies only when the customer consented to more than one installer (lead.consentScope === 'installers')
// and did not pick a specific shop.
const SHARE_MILES = Number(process.env.SHARE_MILES || 10);
const SHARE_SLACK_MILES = Number(process.env.SHARE_SLACK_MILES || 3);
const SHARE_MAX = Math.max(1, Number(process.env.SHARE_MAX || 3));
const WP_STORES_URL = process.env.WP_STORES_URL ||
  'https://luxeprotectionfilms.com/wp-admin/admin-ajax.php?action=asl_load_stores&load_all=1&layout=1&lang=';
const REFRESH_MS = Number(process.env.WP_REFRESH_MS || 10 * 60 * 1000);
// Stores that stay on the map but never receive leads. 29 = Silicon Valley Autospa (closed).
const EXCLUDE_IDS = new Set((process.env.EXCLUDE_STORE_IDS || '29').split(',').map(s => s.trim()).filter(Boolean));

// Extra lead inboxes by locator store id — the WP profile field only takes one address.
// 65 = Autoland (Honolulu): owner wants both inboxes (30 Nov 2026).
const EXTRA_EMAILS = { 65: ['Phatrods@gmail.com'] };

const norm = s => String(s || '').toLowerCase().replace(/&amp;/g, '&').replace(/[^a-z0-9]+/g, ' ').trim();
const emailOk = e => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(e || '').trim());

// Approved lead emails from the snapshot, for shops whose WP profile has no email (e.g. KayWrapz).
function snapshotEmail(name, city) {
  const n = norm(name), c = norm(city);
  const hit = snapshot.find(i => i.leadEmailApproved && i.leadEmail && norm(i.name) === n && (!c || !i.city || norm(i.city) === c)) ||
              snapshot.find(i => i.leadEmailApproved && i.leadEmail && norm(i.name) === n);
  return hit ? hit.leadEmail : '';
}

function tierFrom(path) {
  const p = String(path || '').toLowerCase();
  if (p.includes('elite')) return 'ELITE Installer';
  if (p.includes('certified')) return 'Certified Installer';
  return 'LUXE Installer';
}

function fromWp(s) {
  const lat = parseFloat(s.lat), lng = parseFloat(s.lng);
  const email = String(s.email || '').trim();
  let leadEmail = emailOk(email) ? email : snapshotEmail(s.title, s.city);
  const extras = (EXTRA_EMAILS[s.id] || []).filter(e => emailOk(e) && norm(e) !== norm(leadEmail));
  if (extras.length) leadEmail = [leadEmail, ...extras].filter(Boolean).join(', ');
  return {
    id: `asl-${s.id}`, storeId: String(s.id),
    name: String(s.title || '').replace(/&amp;/g, '&').trim(),
    tier: tierFrom(s.path),
    address: s.street || '', city: s.city || '', state: s.state || '', zip: s.postal_code || '',
    country: s.country_code || '', phone: s.phone || '', website: s.website || '',
    hours: s.days_str || '',
    leadEmail, leadEmailApproved: !!leadEmail,
    lat: Number.isFinite(lat) && Math.abs(lat) <= 90 ? lat : null,
    lng: Number.isFinite(lng) && Math.abs(lng) <= 180 ? lng : null
  };
}

let roster = snapshot.filter(i => !EXCLUDE_IDS.has(String(i.storeId || '')));
let source = { from: 'snapshot', at: null, error: null };

async function refresh() {
  try {
    const r = await fetch(WP_STORES_URL, { headers: { 'User-Agent': 'luxe-lead-router/1.1', Accept: 'application/json' }, signal: AbortSignal.timeout(10000) });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const rows = await r.json();
    if (!Array.isArray(rows) || rows.length < 5) throw new Error('unexpected payload');
    roster = rows.filter(s => !EXCLUDE_IDS.has(String(s.id))).map(fromWp);
    source = { from: 'wordpress', at: new Date().toISOString(), error: null };
  } catch (e) {
    source = { ...source, error: e.message, failedAt: new Date().toISOString() };
    console.log(JSON.stringify({ event: 'roster_refresh_failed', error: e.message, keeping: source.from }));
  }
  return roster;
}
let timer = null;
function start() { if (timer) return; refresh(); timer = setInterval(refresh, REFRESH_MS); if (timer.unref) timer.unref(); }

function haversineMi(lat1, lng1, lat2, lng2) {
  const R = 3958.8, toRad = d => d * Math.PI / 180;
  const dLat = toRad(lat2 - lat1), dLng = toRad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

// Resolve consumer location. US zip via offline table; anything else unresolved.
function resolveLocation({ zip, country }) {
  const c = (country || 'US').toUpperCase();
  if (c === 'US' || c === 'USA') {
    const r = zipcodes.lookup(String(zip || '').trim().slice(0, 5));
    if (r) return { lat: r.latitude, lng: r.longitude, city: r.city, state: r.state, country: 'US' };
  }
  return null;
}

function publicInstaller(i, distance) {
  return {
    id: i.id, name: i.name, tier: i.tier, address: i.address, city: i.city, state: i.state,
    zip: i.zip, country: i.country, phone: i.phone, website: i.website, hours: i.hours,
    lat: i.lat, lng: i.lng, distanceMi: distance == null ? null : Math.round(distance)
  };
}

function findSelected(lead) {
  const id = String(lead.installerId || '').trim();
  if (id) {
    const hit = roster.find(i => i.storeId === id || i.id === id);
    if (hit) return hit;
  }
  return null;
}

function route(lead) {
  const loc = resolveLocation(lead);
  const ranked = loc ? roster
    .filter(i => i.lat != null && i.lng != null)
    .map(i => ({ i, d: haversineMi(loc.lat, loc.lng, i.lat, i.lng) }))
    .sort((a, b) => a.d - b.d) : [];
  // Nearest list for display — one entry per shop name + city (the map has a duplicate or two).
  const seen = new Set(), uniq = [];
  for (const r of ranked) { const k = norm(r.i.name) + '|' + norm(r.i.city); if (!seen.has(k)) { seen.add(k); uniq.push(r); } }
  const nearest = uniq.slice(0, NEAREST_COUNT);
  const distOf = i => { const r = ranked.find(x => x.i === i); return r ? r.d : null; };

  // 1) Customer clicked "Get a Free Quote" on a specific shop → that shop gets the lead, whatever the distance.
  const selected = findSelected(lead);
  if (selected) {
    const d = distOf(selected);
    const pub = publicInstaller(selected, d);
    return {
      covered: true, location: loc, selected: pub,
      nearest: nearest.length ? nearest.map(r => publicInstaller(r.i, r.d)) : [pub],
      assigned: selected.leadEmailApproved ? { ...pub, leadEmail: selected.leadEmail } : null,
      recipients: selected.leadEmailApproved ? [{ ...pub, leadEmail: selected.leadEmail }] : [],
      reason: selected.leadEmailApproved ? 'selected' : 'selected_no_email'
    };
  }

  // 2) General "Get Matched" form → nearest shop with a lead email inside coverage.
  if (!loc) return { covered: false, location: null, nearest: [], assigned: null, recipients: [], reason: 'location_unresolved' };
  const covered = nearest.length > 0 && nearest[0].d <= COVERAGE_MILES;
  const eligible = ranked.filter(r => r.d <= COVERAGE_MILES && r.i.leadEmailApproved && r.i.leadEmail);
  const assignable = eligible[0];
  const recipients = [];
  if (assignable) {
    const reach = Math.max(SHARE_MILES, assignable.d + SHARE_SLACK_MILES);
    const max = lead.consentScope === 'installers' ? SHARE_MAX : 1;
    const inboxes = new Set();
    for (const r of eligible) {
      if (recipients.length >= max || r.d > reach) break;
      const inbox = String(r.i.leadEmail).toLowerCase();
      if (inboxes.has(inbox)) continue; // one owner, two locations = one email
      inboxes.add(inbox);
      recipients.push({ ...publicInstaller(r.i, r.d), leadEmail: r.i.leadEmail });
    }
  }
  return {
    covered, location: loc,
    nearest: nearest.map(r => publicInstaller(r.i, r.d)),
    assigned: recipients[0] || null,
    recipients,
    reason: covered ? (assignable ? 'assigned' : 'covered_no_approved_email') : 'out_of_coverage'
  };
}

function priorityFor(year) {
  const y = parseInt(year, 10);
  return Number.isFinite(y) && y >= 2020 ? 'High (2020+)' : 'Standard (2019-)';
}

module.exports = {
  route, priorityFor, publicInstaller, COVERAGE_MILES, refresh, start, fromWp,
  getInstallers: () => roster, rosterSource: () => source,
  // back-compat: some callers read .installers
  get installers() { return roster; }
};
