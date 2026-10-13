# luxe-lead-router

Shared consumer installer-lead handler for LUXE Protection Films. One endpoint serves the WordPress installer locator, the Shopify `/pages/find-an-installer` page, and the ELITE Installer microsites.

## What it does
`POST /api/installer-lead` → validates → resolves zip → nearest 3 installers → assigns the nearest installer inside `COVERAGE_MILES` (150) **that is approved** in `data/installers.json` (`leadEmailApproved: true`) → emails installer + `sales1@` + consumer → creates a Zoho CRM Lead (tags `INSTALL-LEAD`, `IL-HIGH`/`IL-STANDARD`, `IL-COVERED`/`IL-NO-COVERAGE`).

Soft year gate: 2020+ = `High (2020+)`, else `Standard (2019-)`. Nothing is rejected.
No coverage: lead goes to corporate only; consumer still sees nearest 3.
No approved email for the nearest shop: corporate gets it; nearest shop is named in the email so sales can hand it off.

Other routes: `GET /api/health`, `GET /api/installers` (public dataset, no emails — feeds the phase-2 Shopify map), `GET /api/installers/nearest?zip=`.

## Deploy (DigitalOcean App Platform)
Add as a service component (or drop `src/`, `data/`, `package.json` into the existing SFS `/server`). Run command `npm start`, HTTP port 8080, health check `/api/health`. Set env vars from `.env.example` in the DO dashboard — never commit `.env`.

## Approving an installer for direct lead routing
Edit `data/installers.json`: set `leadEmail` to the address the shop owner supplied and `leadEmailApproved: true`. Until then their leads route to corporate.

## Form embed
`public/luxe-installer-form.html` — paste into a WordPress Custom HTML block / Shopify page. Change `data-endpoint` to the deployed host and `data-source` to `wordpress` / `shopify` / `microsite:<slug>`.

## Test
`RATE_LIMIT_OFF=1 npm test`

## LUXE FORMA 7-Day Trial applications
`POST /api/forma-trial` (Shopify page `/pages/luxe-forma-trial`, form source in `public/luxe-forma-trial-page.html`).
Validates → Zoho dedupe (Leads by email → Contacts by email → company-name flag) → create or update Lead with `FT_*` fields, Lead Source `LUXE FORMA`, Lead Status `Trial Requested`, tag `FORMA-TRIAL` (best effort) → emails `sales1@` (subject `NEW LUXE FORMA TRIAL APPLICATION — <Business>`, bcc info@ with `LUXE-FORMA-JSON` block for the hourly sync job) → applicant confirmation. Never provisions software.
Repeat applicants: updated in place, original Lead Source + `FT_Applied_At` preserved, customer statuses (Approved / First Order / Reorder) never downgraded, each application logged as a Note.
Test: `node test/forma.js` (offline, mocks Zoho + SMTP).

## LUXE Limited Warranty claims
`POST /api/warranty-claim` (multipart) — Shopify page `/pages/warranty-claim`, form source `public/luxe-warranty-claim-page.html`.
Required: filer type, installer block (shop, contact, email, phone, city, state), owner name + phone (owner email required when the owner files), year/make/model, 17-char VIN, install date, product, date noticed, defect type, areas, description, installer-contacted, removed/reinstalled, attestation, and **four files**: 3 photos + proof of installation (JPG/PNG/WEBP/HEIC/PDF, 10 MB each; the page resizes photos in-browser first).
Sends: warranty desk (`WARRANTY_EMAIL`, default Warranty@luxeprotectionfilms.com) with the 4 files attached + bcc `LEAD_ARCHIVE_EMAIL` with a `LUXE-WARRANTY-JSON` block; confirmation to the filer, cc the installer. Claim ID format `LUXE-WC-YYMMDD-XXXX`.
Eligibility flags (never reject — subject gets `[REVIEW]`): install >5 or >10 yrs ago, filed >30 days after noticing, film removed/reinstalled, installer not contacted first, owner filing with no work order.
Test: `node test/warranty.js` (offline, mocks SMTP). Needs `npm install` (adds `multer`).
