// Fixes the Chrome Web Store keyword-stuffing rejection (violation "Yellow Argon") by replacing
// the listing text with the trimmed one. The source of truth is docs/store-listing.md in this
// repo: the script parses it, PUTs the new listing info, then publishes it for review.
// Usage: node scripts/cws-fix-listing.mjs
// Env: CWS_EXTENSION_ID, CWS_CLIENT_ID, CWS_CLIENT_SECRET, CWS_REFRESH_TOKEN (see docs/PUBLISHING.md).
import { readFileSync } from 'node:fs';

const API = 'https://www.googleapis.com/chromewebstore/v1.1/items';

const { CWS_EXTENSION_ID: id, CWS_CLIENT_ID, CWS_CLIENT_SECRET, CWS_REFRESH_TOKEN } = process.env;
for (const [name, value] of Object.entries({
  CWS_EXTENSION_ID: id,
  CWS_CLIENT_ID,
  CWS_CLIENT_SECRET,
  CWS_REFRESH_TOKEN,
})) {
  if (!value) fail(`Missing ${name}`);
}

function fail(message) {
  console.error(`✗ ${message}`);
  process.exit(1);
}

async function json(response, what) {
  const body = await response.json().catch(() => ({}));
  if (!response.ok && response.status !== 304) fail(`${what} failed (HTTP ${response.status}): ${JSON.stringify(body)}`);
  return body;
}

// 1. A short-lived access token from the long-lived refresh token
const token = await json(
  await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: CWS_CLIENT_ID,
      client_secret: CWS_CLIENT_SECRET,
      refresh_token: CWS_REFRESH_TOKEN,
      grant_type: 'refresh_token',
    }),
  }),
  'Getting an access token',
);
const auth = { Authorization: `Bearer ${token.access_token}`, 'x-goog-api-version': '2' };

// 2. The new listing texts from docs/store-listing.md
const doc = readFileSync(new URL('../docs/store-listing.md', import.meta.url), 'utf8');
function section(name) {
  // Plain-string search: section names contain regex characters like ( )
  const start = doc.indexOf(`## ${name}\n`);
  if (start === -1) fail(`docs/store-listing.md has no "## ${name}" section`);
  const end = doc.indexOf('\n## ', start + 1);
  if (end === -1) fail(`The "## ${name}" section does not end`);
  return doc.slice(start + name.length + 4, end).trim();
}
const title = section('Name');
const summary = section('Summary (max 132 characters)');
const description = section('Description');
if (summary.length > 132) fail(`The summary is ${summary.length} characters; the store takes 132`);
// The sentence CWS flagged must already be gone
if (/GitHub \/ GitLab \/ Slack \/ Stripe/.test(description)) fail('The flagged sentence is still in the description');

// 3. PUT the new listing info, then publish it
const listingInfo = { 'en-US': { title, summary, description } };
const patched = await json(
  await fetch(`${API}/${id}?projection=DRAFT`, {
    method: 'PUT',
    headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ id, listingInfo }),
  }),
  'Updating the listing',
);
console.log(`✓ Listing updated. Status: ${(patched.status ?? patched.publishStatus ?? []).join(', ') || 'unknown'}`);
if (patched.statusDetail?.length) console.log(`  Detail: ${patched.statusDetail.join(' ')}`);
if (patched.itemError?.length) console.log(`  Item errors: ${JSON.stringify(patched.itemError)}`);

const publish = await json(
  await fetch(`${API}/${id}/publish`, { method: 'POST', headers: { ...auth, 'Content-Length': '0' } }),
  'Publishing',
);
const status = publish.status ?? [];
if (!status.every((s) => s === 'OK' || s === 'ITEM_PENDING_REVIEW' || s === 'ITEM_UNDER_REVIEW')) {
  fail(`Publishing returned ${status.join(', ')}: ${(publish.statusDetail ?? []).join(' ')}`);
}
console.log(`✓ Published for review (${status.join(', ')})`);
