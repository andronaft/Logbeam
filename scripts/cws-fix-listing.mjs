// Fixes the Chrome Web Store keyword-stuffing rejection (violation "Yellow Argon") by trimming
// one sentence in the product description: the long list of vendor names in the leaked-secret
// bullet. Reads the live listing, replaces the sentence, PATCHes it back. Nothing else changes.
// Usage: node scripts/cws-fix-listing.mjs
// Env: CWS_EXTENSION_ID, CWS_CLIENT_ID, CWS_CLIENT_SECRET, CWS_REFRESH_TOKEN (see docs/PUBLISHING.md).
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
  if (!response.ok) fail(`${what} failed (HTTP ${response.status}): ${JSON.stringify(body)}`);
  return body;
}

// The sentence as the reviewers quoted it, and the trimmed replacement without the vendor list.
const OLD = 'Flags AWS keys, GitHub / GitLab / Slack / Stripe tokens, Google API keys, JWTs, private keys';
const NEW = 'Flags cloud keys, tokens, JWTs, private keys';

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

// 2. The live listing (the API insists on a projection)
const item = await json(await fetch(`${API}/${id}?projection=DRAFT`, { headers: auth }), 'Getting the item');
console.log(`DEBUG full item: ${JSON.stringify(item).slice(0, 3000)}`);
const listingInfo = item.listingInfo;
// The API spells the locale with a hyphen: "en-US", not "enUS"
if (!listingInfo || !listingInfo['en-US']) fail(`The item has no English listing info. Item keys: ${Object.keys(item).join(', ')}`);
const description = listingInfo['en-US'].description || '';
if (!description.includes(OLD)) {
  fail(`The flagged sentence was not found in the description; nothing to fix. Description starts: ${description.slice(0, 120)}`);
}

// 3. Trim the sentence and PATCH the listing back
listingInfo['en-US'].description = description.replace(OLD, NEW);
const patched = await json(
  await fetch(`${API}/${id}`, {
    method: 'PATCH',
    headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ listingInfo }),
  }),
  'Patching the listing',
);
console.log(`✓ Listing patched. Publish status: ${(patched.publishStatus || []).join(', ') || 'unknown'}`);
if (patched.userReviewMessage) console.log(`  Review message: ${patched.userReviewMessage}`);
if (patched.itemError) console.log(`  Item errors: ${JSON.stringify(patched.itemError)}`);