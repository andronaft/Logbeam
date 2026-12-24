// End-to-end test: loads the built extension into Chromium, drives the log viewer, the text
// tools and the popup like a user would, checks the results, and saves screenshots to docs/.
// Exits with code 1 if any check fails. Needs a Chromium for Playwright (`npx playwright install chromium`).
import { chromium } from 'playwright';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { tmpdir } from 'node:os';
import path from 'node:path';

const dist = path.resolve('dist');
const sample = readFileSync('docs/sample.log', 'utf8');
const BIG_LINES = 150_000;
const bigLog = Array.from(
  { length: BIG_LINES },
  (_, i) =>
    `2026-09-29 10:${String(Math.floor(i / 6000) % 60).padStart(2, '0')}:00.000 ${i % 97 === 0 ? 'ERROR' : 'INFO'} worker-${i % 8} processed job ${i}`,
).join('\n');

let failures = 0;
function check(name, ok, detail = '') {
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` (${detail})` : ''}`);
  if (!ok) failures++;
}

const redosLog = Array.from({ length: 50 }, () => `${'a'.repeat(34)}b`).join('\n');
const pemLog = [
  '2026-09-29 10:00:00 DEBUG loaded signing key:',
  '-----BEGIN EC PRIVATE KEY-----',
  'MHcCAQEEIFakeKeyBodyLineOneAAAAAAAAAAAAAAAAAAAAAAAA',
  'oAoGCCqGSM49AwEHoUQDQgAEFakeKeyBodyLineTwoBBBBBBBB==',
  '-----END EC PRIVATE KEY-----',
  '2026-09-29 10:00:01 INFO started',
].join('\n');
const prettyLog = [
  '2026-10-04 10:00:00 INFO started',
  '{',
  '  "@timestamp": "2026-10-04T10:00:05.000Z",',
  '  "level": "error",',
  '  "message": "payment failed",',
  '  "order": { "id": 7781, "amount": 12.5 }',
  '}',
  '2026-10-04 10:00:06 INFO next',
].join('\n');
const fieldsLog = [
  '{"time":"2026-10-04T10:00:00Z","level":"info","service":"payments","duration":120,"msg":"charged order 7781"}',
  '{"time":"2026-10-04T10:00:10Z","level":"error","service":"payments","duration":950,"msg":"upstream timeout for order 7781"}',
  '{"time":"2026-10-04T10:05:00Z","level":"error","service":"search","duration":40,"msg":"index missing"}',
  '2026-10-04T10:10:00Z WARN slow request service=payments duration=1.2s userId=42',
  '2026-10-04T10:20:00Z ERROR failed service=payments duration=30ms userId=42',
  '\tat com.example.Pay.charge(Pay.java:42)',
  '2026-10-04T10:30:00Z INFO done service=search duration=5ms',
].join('\n');
const podsLog = [
  '[pod/payments-7d9f8-x2k4p/app] 2026-10-04 10:00:00 INFO started',
  '[pod/payments-7d9f8-q9z1m/app] 2026-10-04 10:00:01 INFO started',
  '[pod/payments-7d9f8-x2k4p/app] 2026-10-04 10:00:02 ERROR connection refused',
  '[pod/payments-7d9f8-q9z1m/app] 2026-10-04 10:00:03 INFO ok',
].join('\n');
const E = '\x1b';
const ansiLog = [
  `${E}[90m2026-10-10 10:00:00${E}[0m ${E}[32mINFO${E}[0m build started`,
  `${E}[90m2026-10-10 10:00:05${E}[0m ${E}[1;31mERROR${E}[0m tests failed`,
  `${E}[2K${E}[1G${E}[33mWARN${E}[0m retrying`,
].join('\n');
// a Jenkins console: no timestamps, so a level must not carry on past a step or a command
const jenkinsLog = [
  'Started by user admin',
  '[Pipeline] sh',
  '+ mvn -B test',
  '[WARNING] Using platform encoding (UTF-8 actually) to copy filtered resources',
  '[INFO] Tests run: 42, Failures: 0',
  '[Pipeline] sh',
  '+ ./deploy.sh staging',
  'java.lang.IllegalStateException: no healthy upstream for payments',
  '\tat com.example.deploy.Rollout.check(Rollout.java:57)',
  '\tat com.example.deploy.Main.main(Main.java:12)',
  'Finished: FAILURE',
].join('\n');
// a GitHub Actions raw log: steps and tools print ##[group] sections, which GitHub folds
const actionsLog = [
  '2026-10-04T10:00:00.1000000Z ##[group]Run actions/checkout@v4',
  '2026-10-04T10:00:00.2000000Z with:',
  '2026-10-04T10:00:00.3000000Z   repository: andronaft/Logbeam',
  '2026-10-04T10:00:00.4000000Z   fetch-depth: 1',
  '2026-10-04T10:00:00.5000000Z ##[endgroup]',
  '2026-10-04T10:00:01.0000000Z Syncing repository: andronaft/Logbeam',
  '2026-10-04T10:00:02.0000000Z ##[group]Run npm ci',
  '2026-10-04T10:00:03.0000000Z added 812 packages in 3s',
  '2026-10-04T10:00:03.1000000Z ##[endgroup]',
  '2026-10-04T10:00:04.0000000Z ##[group]Run npm test',
  '2026-10-04T10:00:05.0000000Z FAIL test/payments.test.ts > refunds partially',
  '2026-10-04T10:00:05.1000000Z ERROR expected 200 but got 500',
  '2026-10-04T10:00:05.2000000Z ##[endgroup]',
  '2026-10-04T10:00:06.0000000Z ##[error]Process completed with exit code 1.',
].join('\n');
// a CI log where Go and pytest tests fail: one list of them in the order they failed
const ciTestsLog = [
  '2026-10-04T10:00:00.1000000Z ##[group]Run go test ./...',
  '2026-10-04T10:00:01.0000000Z === RUN   TestCharge',
  '2026-10-04T10:00:01.1000000Z === RUN   TestCharge/zero',
  '2026-10-04T10:00:01.2000000Z     charge_test.go:31: expected an error for a zero amount, got nil',
  '2026-10-04T10:00:01.3000000Z --- FAIL: TestCharge (0.02s)',
  '2026-10-04T10:00:01.4000000Z     --- FAIL: TestCharge/zero (0.00s)',
  '2026-10-04T10:00:01.5000000Z FAIL\tgithub.com/acme/shop/pay\t0.031s',
  '2026-10-04T10:00:01.6000000Z ##[endgroup]',
  '2026-10-04T10:00:02.0000000Z ##[group]Run pytest',
  '2026-10-04T10:00:03.0000000Z =================================== FAILURES ===================================',
  '2026-10-04T10:00:03.1000000Z _________________________________ test_refund __________________________________',
  '2026-10-04T10:00:03.2000000Z E       AssertionError: assert 0 == 100',
  '2026-10-04T10:00:03.3000000Z tests/test_pay.py:21: AssertionError',
  '2026-10-04T10:00:03.4000000Z =========================== short test summary info ============================',
  '2026-10-04T10:00:03.5000000Z FAILED tests/test_pay.py::test_refund - AssertionError: assert 0 == 100',
  '2026-10-04T10:00:03.6000000Z ========================= 1 failed, 4 passed in 0.42s =========================',
  '2026-10-04T10:00:03.7000000Z ##[endgroup]',
  '2026-10-04T10:00:04.0000000Z ##[error]Process completed with exit code 1.',
].join('\n');
// the same job, with downloads around it and a test that passes when it is tried again
const noisyLog = [
  '2026-10-04T10:00:00.0000000Z ##[group]Run npm ci',
  '2026-10-04T10:00:01.0000000Z npm warn deprecated inflight@1.0.6: This module is not supported',
  '2026-10-04T10:00:02.0000000Z a2abf6c4d29d: Pull complete',
  '2026-10-04T10:00:12.3000000Z added 812 packages in 12s',
  '2026-10-04T10:00:12.4000000Z ##[endgroup]',
  '2026-10-04T10:01:00.0000000Z ============================= test session starts ==============================',
  '2026-10-04T10:01:01.0000000Z tests/test_pay.py::test_refund RERUN [ 50%]',
  '2026-10-04T10:01:02.0000000Z tests/test_pay.py::test_refund PASSED [ 50%]',
  '2026-10-04T10:01:03.0000000Z tests/test_pay.py::test_charge FAILED [100%]',
  '2026-10-04T10:04:12.0000000Z deploying with password=hunter2hunter2',
  '2026-10-04T10:04:13.0000000Z ##[error]Process completed with exit code 1.',
].join('\n');
// a build with compiler errors, a deploy halfway, and secrets where Mask has to reach
const buildLog = [
  '2026-10-04T10:00:00Z INFO build started',
  '2026-10-04T10:00:10Z ERROR cache miss',
  "src/pay.ts(12,5): error TS2304: Cannot find name 'charge'.",
  'src/pay.ts(3,1): error TS2322: password=hunter2hunter2 is not a number',
  'src/a.css:7:2: warning: unused rule',
  '2026-10-04T10:01:00Z INFO deploy 42',
  '2026-10-04T10:01:03Z ERROR login failed password=hunter2hunter2',
  'FAILED tests/test_pay.py::test_login - AssertionError: password=hunter2hunter2',
].join('\n');
// a GitLab job log: "\e[0Ksection_start:<epoch>:<name>\r\e[0K<header>", timed by the markers; the script fails
const gitlabLog = [
  `${E}[0Ksection_start:1700000000:prepare_executor\r${E}[0K${E}[36;1mPreparing the "docker" executor${E}[0;m`,
  'Using Docker executor with image node:20 ...',
  'Pulling docker image node:20 ...',
  `${E}[0Ksection_end:1700000004:prepare_executor\r${E}[0K`,
  `${E}[0Ksection_start:1700000004:step_script\r${E}[0K${E}[36;1mExecuting "step_script" stage of the job script${E}[0;m`,
  '$ npm test',
  'FAIL test/payments.test.ts > refunds partially',
  `${E}[0Ksection_end:1700000196:step_script\r${E}[0K`,
  `${E}[0Ksection_start:1700000196:cleanup_file_variables\r${E}[0K${E}[36;1mCleaning up project directory and file based variables${E}[0;m`,
  `${E}[0Ksection_end:1700000197:cleanup_file_variables\r${E}[0K`,
  `${E}[31;1mERROR: Job failed: exit code 1${E}[0;m`,
].join('\n');
// one request through three pods, next to another request
const traceLog = [
  '[pod/api-6f9c/app] 2026-10-04T10:00:00.120Z INFO GET /orders/7781 traceId=4bf92f3577b34da6a3ce929d0e0e4736 userId=42',
  '[pod/api-6f9c/app] 2026-10-04T10:00:00.300Z INFO GET /orders/1420 traceId=00f067aa0ba902b7c3d2e1f0a9b8c7d6 userId=7',
  '[pod/payments-2kx/app] 2026-10-04T10:00:01.050Z WARN charge slow trace_id=4bf92f3577b34da6a3ce929d0e0e4736 took=900ms',
  '[pod/ledger-9q1/app] 2026-10-04T10:00:02.400Z ERROR write failed for trace 4bf92f3577b34da6a3ce929d0e0e4736',
  '[pod/api-6f9c/app] 2026-10-04T10:00:02.500Z INFO GET /health',
].join('\n');
const plainPages = {
  '/trace.log': traceLog,
  '/actions.log': actionsLog,
  '/ci-tests.log': ciTestsLog,
  '/noisy.log': noisyLog,
  '/build.log': buildLog,
  '/gitlab.log': gitlabLog,
  '/jenkins.log': jenkinsLog,
  '/ansi.log': ansiLog,
  '/redos.log': redosLog,
  '/pem.log': pemLog,
  '/pretty.log': prettyLog,
  '/fields.log': fieldsLog,
  '/pods.log': podsLog,
};
const htmlPages = {
  '/light': '<!doctype html><body style="background:#fff;color:#111"><p>Light page</p></body>',
  '/dark': '<!doctype html><body style="background:#0d1117;color:#e6edf3"><p>Already dark</p></body>',
  '/editors': `<!doctype html><body>
    <div id="ce" contenteditable="true">{"a":1,"b":[1,2]}</div>
    <script>window.pageEscapes = 0; document.addEventListener('keydown', (e) => { if (e.key === 'Escape') window.pageEscapes++; });</script>
  </body>`,
};

// a log that is still being written, for Follow
const growing = ['2026-10-04T10:00:00Z INFO job started', '2026-10-04T10:00:01Z INFO step 1'];
const server = createServer((req, res) => {
  const path = req.url.split('#')[0];
  if (path === '/growing.log') {
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(growing.join('\n') + '\n');
    return;
  }
  if (plainPages[path] !== undefined) {
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end(plainPages[path]);
    return;
  }
  if (htmlPages[path] !== undefined) {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(htmlPages[path]);
    return;
  }
  const url = req.url.split('#')[0];
  if (url === '/csp-big.log') {
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Security-Policy': "worker-src 'none'" });
    res.end(bigLog);
    return;
  }
  if (url === '/app.log' || url === '/big.log') {
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end(url === '/app.log' ? sample : bigLog);
    return;
  }
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(`<!doctype html><title>Editor</title><body style="font:16px system-ui;padding:40px;background:#f6f8fa">
    <h2>Deploy config</h2>
    <textarea id="t" style="width:560px;height:90px;font:14px monospace">{"service":"payments","replicas":3,"env":{"LOG_LEVEL":"info"}}</textarea>
    <p>Token: <code id="jwt">eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJhbm5hIiwicm9sZXMiOlsiUk9MRV9VU0VSIl0sImlhdCI6MTcwMDAwMDAwMCwiZXhwIjoxNzAwMDAzNjAwfQ.c2lnbmF0dXJl</code></p>
    <textarea id="cfg" style="width:560px;height:60px;font:14px monospace">spring.datasource.password=Sup3rS3cretPass
aws.key=AKIAIOSFODNN7EXAMPLE</textarea></body>`);
});
await new Promise((resolve) => server.listen(0, resolve));
const base = `http://localhost:${server.address().port}`;

const context = await chromium.launchPersistentContext(mkdtempSync(path.join(tmpdir(), 'logbeam-')), {
  channel: 'chromium',
  headless: true,
  viewport: { width: 1280, height: 800 },
  // a time zone other than UTC, so "Local time" visibly changes the times
  timezoneId: 'Europe/Kyiv',
  // numbers in the viewer are formatted for the browser's locale; pin it, whatever the machine's is
  locale: 'en-US',
  // the docs screenshots show the dark theme; the light one is checked on its own below
  colorScheme: 'dark',
  args: [`--disable-extensions-except=${dist}`, `--load-extension=${dist}`],
});
const errors = [];
const watch = (page) => page.on('pageerror', (e) => errors.push(e.message));

let [worker] = context.serviceWorkers();
worker ??= await context.waitForEvent('serviceworker');
const extensionId = new URL(worker.url()).host;
check('extension loads', Boolean(extensionId), extensionId);

// ---- log viewer ---------------------------------------------------------------------------
const page = await context.newPage();
watch(page);
await page.goto(`${base}/app.log`);
await page.addScriptTag({ path: path.join(dist, 'logViewer.js') });
await page.waitForSelector('.row');
const status = () => page.locator('.status').textContent();
check('viewer shows every line', (await status()) === '65 / 65 lines', await status());
check('timeline is drawn', (await page.locator('.bucket').count()) === 80);
check('secrets are counted', (await page.locator('.toggle.secrets').textContent()) === '🔑 2');
check('no Tests toggle in a log without tests', await page.locator('.toggle', { hasText: 'Tests ✖' }).isHidden());
check('secret values are highlighted', (await page.locator('.secret').count()) >= 1);
await page.screenshot({ path: 'docs/log-viewer.png' });

await page.locator('.chip.lvl-INFO').click();
await page.locator('.chip.lvl-DEBUG').click();
await page.locator('.toggle', { hasText: 'Collapse' }).click();
check('level filter + collapse', (await status()) === '13 / 65 lines', await status());
await page.screenshot({ path: 'docs/log-viewer-filtered.png' });

await page.locator('.search').fill('Connection|refused');
await page.locator('.toggle', { hasText: '.*' }).click();
await page.waitForTimeout(300);
check('regex search', (await status()) === '2 / 65 lines', await status());
check('matches highlighted', (await page.locator('.match').count()) === 3);

await page.locator('select.context').selectOption('2');
await page.waitForTimeout(300);
check('search with context status still counts matches', (await status()) === '2 / 65 lines', await status());
check('context lines are displayed and dimmed', (await page.locator('.row.context').count()) > 0);
// n / N jump between the matches and skip the context lines around them
await page.locator('.scroller').focus();
const selectedRow = async () => {
  const row = page.locator('.row.selected');
  return { number: await row.locator('.ln').textContent(), context: await row.evaluate((r) => r.classList.contains('context')) };
};
await page.keyboard.press('n');
const firstMatch = await selectedRow();
await page.keyboard.press('n');
const secondMatch = await selectedRow();
await page.keyboard.press('N');
const backMatch = await selectedRow();
check(
  'n / N select search matches, not context lines',
  !firstMatch.context && !secondMatch.context && !backMatch.context && firstMatch.number !== secondMatch.number,
  JSON.stringify([firstMatch, secondMatch, backMatch]),
);
check('N goes back to the previous match', backMatch.number === firstMatch.number, JSON.stringify(backMatch));
await page.keyboard.press('Escape');
await page.locator('select.context').selectOption('0');
await page.waitForTimeout(300);

await page.locator('.search').fill('');
await page.locator('.toggle', { hasText: '.*' }).click();
await page.locator('.chip.lvl-INFO').click();
await page.locator('.chip.lvl-DEBUG').click();
await page.locator('.toggle', { hasText: 'Collapse' }).click();

// a search for a secret stays out of the address (history, copied links)
await page.locator('.search').fill('password=hunter2xyz');
await page.waitForTimeout(300);
check('a secret in the search is not written to the address', !page.url().includes('hunter2'), page.url());
await page.locator('.search').fill('');
await page.waitForTimeout(300);

// no blank page when nothing matches: why, and the way back
await page.locator('.search').fill('zzzz');
await page.waitForTimeout(300);
check('an empty result says why', (await page.locator('.empty-state').textContent()).includes('No lines match “zzzz”'));
await page.locator('.empty-state .toggle', { hasText: 'Clear the search' }).click();
await page.waitForTimeout(300);
check('Clear the search brings the lines back', (await status()) === '65 / 65 lines', await status());
await page.locator('.scroller').focus();

// -word leaves lines out, alongside the text being searched for
await page.locator('.search').fill('Retry');
await page.waitForTimeout(300);
const retries = parseInt(await status(), 10);
await page.locator('.search').fill('Retry -scheduling-1');
await page.waitForTimeout(300);
check(
  '-word leaves lines out of a search',
  parseInt(await status(), 10) === retries - 2 && (await status()).includes('1 word left out'),
  `${retries} → ${await status()}`,
);
await page.locator('.search').fill('');
await page.waitForTimeout(300);
// keys go to the log again, not the search box
await page.locator('.scroller').focus();

// c shows the selected match among all the lines; the chip puts the search back
await page.locator('.search').fill('Retry');
await page.waitForTimeout(300);
await page.locator('.scroller').focus();
await page.keyboard.press('n');
const aroundLine = await page.locator('.row.selected .ln').textContent();
await page.keyboard.press('c');
await page.waitForTimeout(300);
check(
  'c shows the selected line among all the lines',
  (await status()) === '65 / 65 lines' &&
    (await page.locator('.row.selected .ln').textContent()) === aroundLine &&
    (await page.locator('.back-chip').isVisible()),
  `${await status()} · line ${aroundLine}`,
);
await page.locator('.back-chip').click();
await page.waitForTimeout(300);
check(
  'the chip puts the search back',
  (await page.locator('.search').inputValue()) === 'Retry' && (await status()).startsWith('6 /'),
  `${await page.locator('.search').inputValue()} · ${await status()}`,
);
await page.locator('.search').fill('');
await page.waitForTimeout(300);
await page.locator('.scroller').focus();

// t goes to a time
await page.keyboard.press('t');
check('t opens the go-to-time box', await page.locator('.goto').isVisible());
await page.locator('.goto-input').fill('10:00:38.6');
await page.keyboard.press('Enter');
await page.waitForTimeout(200);
check(
  't goes to the first entry at or after the time',
  (await page.locator('.row.selected').textContent()).includes('10:00:38.674') && (await page.locator('.goto').isHidden()),
  await page.locator('.row.selected').textContent(),
);
await page.keyboard.press('Escape');

await page.keyboard.press('e');
check('next error opens the inspector', await page.locator('.inspector').isVisible());
check('inspector shows the error line', (await page.locator('.facts').textContent()).includes('ERROR'));
check('selection is in the address', /#L\d+$/.test(page.url()), page.url());

await page.keyboard.press('s');
check('next secret selects a secret line', (await page.locator('.facts').textContent()).includes('contains a secret'));
await page.locator('.toggle', { hasText: 'Mask' }).click();
const inspected = await page.locator('.full-text').textContent();
check(
  'mask hides the secret value',
  !inspected.includes('Sup3rS3cretPass') && !inspected.includes('IOSFODNN7EXAMPLE'),
  inspected.slice(-70),
);
await page.screenshot({ path: 'docs/secrets.png' });

// JSON record in the inspector
const jsonRow = page.locator('.row', { hasText: 'payment webhook signature mismatch' });
await jsonRow.locator('.txt').click();
check('JSON records show their fields', (await page.locator('.inspector .json').textContent()).includes('"requestId"'));
await page.keyboard.press('Escape');
check('Esc closes the inspector', await page.locator('.inspector').isHidden());

// ---- keyboard shortcuts ( ? ) ---------------------------------------------------------------
await page.keyboard.press('w');
check('w selects the next warning', (await page.locator('.facts').textContent()).includes('WARN'));

// x hides every line like the selected one, X brings them back
const statusBefore = await page.locator('.status').textContent();
await page.keyboard.press('x');
await page.waitForTimeout(100);
check('x hides lines like the selected one', (await page.locator('.status').textContent()).includes('hidden'));
check('a chip shows the hidden kind', await page.locator('.mute-chip').isVisible());
await page.keyboard.press('X');
await page.waitForTimeout(100);
check('X shows them again', (await page.locator('.status').textContent()) === statusBefore);

// the strip next to the scrollbar marks errors and warnings; a click goes there
const minimapBox = await page.locator('.minimap').boundingBox();
check('the minimap is shown next to a long log', minimapBox !== null && minimapBox.width > 0);
if (minimapBox) {
  await page.locator('.scroller').evaluate((scroller) => (scroller.scrollTop = 0));
  await page.mouse.click(minimapBox.x + minimapBox.width / 2, minimapBox.y + minimapBox.height - 2);
  const scrolled = await page.locator('.scroller').evaluate((s) => s.scrollTop + s.clientHeight >= s.scrollHeight - 40);
  check('a click on the minimap scrolls there', scrolled);
}

await page.keyboard.press('?');
check('? lists the keyboard shortcuts', (await page.locator('.help-box').textContent()).includes('Next leaked secret'));
await page.keyboard.press('e');
check('keys still work under the shortcuts list', await page.locator('.inspector').isVisible());
await page.keyboard.press('Escape');
check(
  'Esc closes the shortcuts list first',
  (await page.locator('.help').isHidden()) && (await page.locator('.inspector').isVisible()),
);
await page.keyboard.press('Escape');
await page.locator('.toggle', { hasText: /^\?$/ }).click();
check('the ? button opens the list', await page.locator('.help').isVisible());
await page.screenshot({ path: 'docs/shortcuts.png' });
await page.locator('.help').click({ position: { x: 5, y: 5 } });
check('a click outside closes the list', await page.locator('.help').isHidden());

// ---- move between lines ( j / k / g / G ) ----------------------------------------------------
await page.keyboard.press('j');
const firstLine = await page.locator('.row.selected .ln').textContent();
check('j selects the next line', Boolean(firstLine));
await page.keyboard.press('j');
const secondLine = await page.locator('.row.selected .ln').textContent();
check('j selects the next line again', Number(secondLine) > Number(firstLine));
await page.keyboard.press('k');
check('k selects the previous line', (await page.locator('.row.selected .ln').textContent()) === firstLine);
await page.keyboard.press('G');
const lastLine = await page.locator('.row.selected .ln').textContent();
check('G jumps to the last line', Number(lastLine) > Number(secondLine));
await page.keyboard.press('g');
check('g jumps to the first line', (await page.locator('.row.selected .ln').textContent()) === '1');
await page.keyboard.press('Escape');
check('Esc clears the selection', await page.locator('.inspector').isHidden());

// ---- Jenkins console ----------------------------------------------------------------------
const jenkins = await context.newPage();
watch(jenkins);
await jenkins.goto(`${base}/jenkins.log`);
await jenkins.addScriptTag({ path: path.join(dist, 'logViewer.js') });
await jenkins.waitForSelector('.row');
const levelOf = (n) => jenkins.locator(`.row[data-number="${n}"]`).getAttribute('class');
check(
  'a Jenkins warning stops at the next step',
  (await levelOf(4)).includes('lvl-WARN') && !(await levelOf(6)).includes('lvl-WARN') && !(await levelOf(7)).includes('lvl-WARN'),
  `${await levelOf(4)} | ${await levelOf(6)} | ${await levelOf(7)}`,
);
await jenkins.keyboard.press('e');
check(
  'next error finds a bare Java exception in a Jenkins console',
  (await jenkins.locator('.inspector .full-text').textContent()).startsWith('java.lang.IllegalStateException'),
  await jenkins.locator('.inspector .full-text').textContent(),
);
await jenkins.close();

// ---- GitHub Actions sections ----------------------------------------------------------------
const actions = await context.newPage();
watch(actions);
await actions.goto(`${base}/actions.log`);
await actions.addScriptTag({ path: path.join(dist, 'logViewer.js') });
await actions.waitForSelector('.row');
const actionsStatus = () => actions.locator('.status').textContent();
const toggles = () => actions.locator('.fold-toggle').allTextContents();
check(
  'GitHub Actions sections are folded, except the one with an error',
  (await toggles()).join(' | ') === '▸ 4 lines | ▸ 2 lines | ▾ 3 lines' && (await actionsStatus()).startsWith('8 / 14'),
  `${(await toggles()).join(' | ')} · ${await actionsStatus()}`,
);
// the failing test ("FAIL test/payments.test.ts …") and the ERROR line under it
check('a section shows its errors', (await actions.locator('.group-errors').textContent()) === '✖ 2');
await actions.screenshot({ path: 'docs/sections.png' });
await actions.locator('.row[data-number="1"] .fold-toggle').click();
check(
  'a click opens a section',
  (await actions.locator('.row[data-number="3"]').count()) === 1 && (await actionsStatus()).startsWith('12 / 14'),
  await actionsStatus(),
);
await actions.locator('.toggle', { hasText: 'Sections' }).click();
check('Sections opens them all', (await actionsStatus()).startsWith('14 / 14'), await actionsStatus());
await actions.locator('.toggle', { hasText: 'Sections' }).click();
check('…and closes them all', (await actionsStatus()).startsWith('5 / 14'), await actionsStatus());
await actions.locator('.search').fill('packages');
await actions.waitForTimeout(300);
check('search looks inside closed sections', (await actionsStatus()).startsWith('1 / 14'), await actionsStatus());
await actions.close();

// ---- CI noise, flaky tests, elapsed time, masked Compare -----------------------------------------
const noisy = await context.newPage();
watch(noisy);
await noisy.goto(`${base}/noisy.log`);
await noisy.addScriptTag({ path: path.join(dist, 'logViewer.js') });
await noisy.waitForSelector('.row');
const noisyStatus = () => noisy.locator('.status').textContent();
check('the only step failed, so it starts open', (await noisyStatus()) === '11 / 11 lines', await noisyStatus());
const noiseToggle = noisy.locator('.toggle', { hasText: 'Hide CI noise' });
check('the noise button counts the lines', (await noiseToggle.textContent()) === 'Hide CI noise 2');
await noiseToggle.click();
check(
  'Hide CI noise takes them out and says so',
  (await noisyStatus()) === '9 / 11 lines · 2 lines hidden' && (await noisy.locator('.row[data-number="2"]').count()) === 0,
  await noisyStatus(),
);
check('the address keeps it', noisy.url().endsWith('#noise=0'), noisy.url());
await noiseToggle.click();
check('…and a second click brings them back', (await noisyStatus()) === '11 / 11 lines', await noisyStatus());
const flakyToggle = noisy.locator('.toggle', { hasText: 'Tests ✖' });
check('Tests counts failed and flaky apart', (await flakyToggle.textContent()) === 'Tests ✖ 1 ↻ 1');
await flakyToggle.click();
check(
  'the Tests panel lists the flaky test under the failed one',
  (await noisy.locator('.tests .test-item .sample').allTextContents()).join(' | ') === 'test_charge | test_refund' &&
    (await noisy.locator('.tests .flaky-head').textContent()) === '↻ 1 flaky test: passed on a retry',
  await noisy.locator('.tests').textContent(),
);
const noisyWhy = await noisy.locator('.failure').innerText();
check('a flaky test is not why it failed', noisyWhy.includes('test_charge') && !noisyWhy.includes('test_refund'), noisyWhy);
await noisy.locator('.toggle', { hasText: 'Elapsed' }).click();
check(
  'Elapsed shows the time since the start',
  (await noisy.locator('.row[data-number="4"] .elapsed').textContent()) === '+12.3s' &&
    (await noisy.locator('.row[data-number="10"] .elapsed').textContent()) === '+4:12',
);
const forCompare = () => noisy.evaluate(() => window.__logbeamLog());
check('Compare gets the log as it is', (await forCompare()) === noisyLog);
await noisy.locator('.toggle', { hasText: 'Mask' }).click();
check(
  'Compare gets a masked log with Mask on',
  (await forCompare()) === noisyLog.replace('hunter2hunter2', '********'),
  (await forCompare()).split('\n')[9],
);
await noisy.screenshot({ path: path.join(tmpdir(), 'logbeam-noisy.png') });
await noisy.close();

// ---- problems by file, what changed, count from a line, Mask in every panel ----------------------
const build = await context.newPage();
watch(build);
await build.goto(`${base}/build.log`);
await build.addScriptTag({ path: path.join(dist, 'logViewer.js') });
await build.waitForSelector('.row');
const buildMask = build.locator('.toggle', { hasText: 'Mask' });
if ((await buildMask.getAttribute('aria-pressed')) === 'true') await buildMask.click();
const filesButton = build.locator('.toggle', { hasText: /^Files/ });
check('Files counts the source files', (await filesButton.textContent()) === 'Files 2', await filesButton.textContent());
await filesButton.click();
const problemRows = async () =>
  (await build.locator('.problems .problem-item').allInnerTexts()).map((text) => text.replace(/\s+/g, ' ')).join(' | ');
check(
  'the Files panel lists the problems by file and line',
  (await problemRows()) ===
    "3:1 TS2322: password=hunter2hunter2 is not a number | 12:5 TS2304: Cannot find name 'charge'. | 7:2 unused rule",
  await problemRows(),
);
await build.locator('.problems .problem-item').nth(1).click();
await build.waitForSelector('.row.selected[data-number="3"]');
await build.locator('.row[data-number="6"] .txt').click();
await build.keyboard.press('d');
const changes = await build.locator('.changes').innerText();
check(
  'd says what is new and gone after the line',
  /What changed after 10:01:00 · Line 6/.test(changes) && changes.includes('login failed') && changes.includes('cache miss'),
  changes,
);
await build.keyboard.press('z');
const offsets = async (n) => build.locator(`.row[data-number="${n}"] .elapsed`).textContent();
check('z counts from the line', (await offsets(1)) === '-1:00' && (await offsets(7)) === '+3.0s', await offsets(1));
await build.locator('.toggle', { hasText: /^Tests/ }).click();
await build.locator('.changes .change-item.new', { hasText: 'login failed' }).click();
await build.screenshot({ path: path.join(tmpdir(), 'logbeam-build.png') });
await buildMask.click();
const everything = await build.locator('body').innerText();
check(
  'Mask reaches Files, Tests, What changed and the group chip',
  !everything.includes('hunter2') && (await build.locator('.group-chip').innerText()).includes('****'),
  everything.split('\n').find((text) => text.includes('hunter2')),
);
await buildMask.click();
await build.locator('.zero-chip').click();
check('the chip goes back to the start of the log', (await build.locator('.zero-chip').isHidden()) === true);
await build.close();

// ---- failed tests -----------------------------------------------------------------------------
const ciTests = await context.newPage();
watch(ciTests);
await ciTests.goto(`${base}/ci-tests.log`);
await ciTests.addScriptTag({ path: path.join(dist, 'logViewer.js') });
await ciTests.waitForSelector('.row');
const testsToggle = ciTests.locator('.toggle', { hasText: 'Tests ✖' });
check(
  'the Tests toggle counts the failed tests',
  (await testsToggle.textContent()) === 'Tests ✖ 2',
  await testsToggle.textContent(),
);
await testsToggle.click();
const testItems = ciTests.locator('.tests .test-item');
const testNames = (await testItems.locator('.sample').allTextContents()).join(' | ');
check(
  'the Tests panel lists Go and pytest tests in the order they failed',
  testNames ===
    'first TestCharge/zero — expected an error for a zero amount, got nil | test_refund — AssertionError: assert 0 == 100',
  testNames,
);
check('the first failed test is marked "first"', (await testItems.first().locator('.first-badge').count()) === 1);
check(
  'the Tests panel shows the runners’ totals',
  (await ciTests.locator('.tests .test-totals').textContent()) === '1 of 5 failed',
  await ciTests.locator('.tests .test-totals').textContent(),
);
await testItems.nth(1).click();
await ciTests.waitForSelector('.row.selected');
check(
  'a click on a test selects its failure line',
  (await ciTests.locator('.row.selected').getAttribute('data-number')) === '11' &&
    (await ciTests.locator('.inspector .full-text').textContent()).includes('test_refund'),
  await ciTests.locator('.row.selected').getAttribute('data-number'),
);
// with every section closed, a click opens the one the test failed in
await ciTests.locator('.toggle', { hasText: 'Sections' }).click();
check(
  'Sections closes both sections',
  (await ciTests.locator('.row').count()) < 6,
  String(await ciTests.locator('.row').count()),
);
await testItems.first().click();
await ciTests.waitForSelector('.row.selected[data-number="6"]');
check(
  'a click on a test in a folded section opens it',
  (await ciTests.locator('.row.selected').getAttribute('data-number')) === '6',
  await ciTests.locator('.row.selected').getAttribute('data-number'),
);
const failureText = (await ciTests.locator('.failure').innerText()).replace(/\s+/g, ' ');
check(
  'a failed CI log says why: the step, the exit code and the first test',
  failureText.includes('Why it failed') &&
    failureText.includes('Run go test') &&
    failureText.includes('exit 1') &&
    failureText.includes('TestCharge/zero'),
  failureText,
);
await ciTests.evaluate(() => {
  navigator.clipboard.writeText = async (text) => void (window.__copied = text);
});
await ciTests.locator('.failure-copy').click();
const failureCopy = await ciTests.evaluate(() => window.__copied);
check(
  'Copy for PR is Markdown with the exit code and the first test',
  typeof failureCopy === 'string' &&
    failureCopy.includes('### Why it failed') &&
    failureCopy.includes('**Exit code:** 1') &&
    failureCopy.includes('TestCharge/zero'),
  failureCopy,
);
await ciTests.keyboard.press('f');
await ciTests.waitForSelector('.row.selected[data-number="1"]');
check(
  'f goes to the failed step',
  (await ciTests.locator('.row.selected').getAttribute('data-number')) === '1',
  await ciTests.locator('.row.selected').getAttribute('data-number'),
);
await ciTests.close();
// ---- GitLab sections: steps with durations, the failed one open ---------------------------------
const gitlab = await context.newPage();
watch(gitlab);
await gitlab.goto(`${base}/gitlab.log`);
await gitlab.addScriptTag({ path: path.join(dist, 'logViewer.js') });
await gitlab.waitForSelector('.row');
const gitlabStatus = () => gitlab.locator('.status').textContent();
const gitlabTexts = (selector) => gitlab.locator(selector).allTextContents();
check(
  'GitLab sections are folded, except the failed one',
  (await gitlabTexts('.fold-toggle')).join(' | ') === '▸ 5 lines | ▾ 5 lines | ▸ 3 lines' &&
    (await gitlabStatus()).startsWith('9 / 17'),
  `${(await gitlabTexts('.fold-toggle')).join(' | ')} · ${await gitlabStatus()}`,
);
check(
  'a GitLab section shows its header and how long it took',
  (await gitlabTexts('.group-title')).join(' | ') ===
    'Preparing the "docker" executor | Executing "step_script" stage of the job script | Cleaning up project directory and file based variables' &&
    (await gitlabTexts('.group-duration')).join(' | ') === '· 4s | · 3m 12s | · 1s',
  `${(await gitlabTexts('.group-title')).join(' | ')} · ${(await gitlabTexts('.group-duration')).join(' | ')}`,
);
check(
  'only the failed GitLab section has a ✖',
  (await gitlabTexts('.group-errors')).join(' | ') === '✖ 1' &&
    (await gitlab.locator('.row[data-number="7"] .group-errors').count()) === 1,
  (await gitlabTexts('.group-errors')).join(' | '),
);
await gitlab.locator('.row[data-number="1"] .fold-toggle').click();
check(
  'a click opens a GitLab section',
  (await gitlab.locator('.row[data-number="3"]').count()) === 1 && (await gitlabStatus()).startsWith('14 / 17'),
  await gitlabStatus(),
);
await gitlab.close();

// ---- following one request across pods ------------------------------------------------------
const trace = await context.newPage();
watch(trace);
await trace.goto(`${base}/trace.log`);
await trace.addScriptTag({ path: path.join(dist, 'logViewer.js') });
await trace.waitForSelector('.row');
await trace.locator('.row[data-number="1"] .txt').click();
const idChips = (await trace.locator('.inspector .trace-id').allTextContents()).join(' | ');
check('the inspector offers the IDs of a line', idChips === 'traceId 4bf92f3577b34da6a3ce929d0e0e4736 | userId 42', idChips);
await trace.locator('.inspector .trace-id').first().click();
await trace.waitForTimeout(300);
check(
  'following a trace ID shows its lines in every pod',
  (await trace.locator('.status').textContent()).startsWith('3 /') &&
    (await trace.locator('.toast').textContent()) === '3 entries · 3 pods · over 2.2s',
  `${await trace.locator('.status').textContent()} · ${await trace.locator('.toast').textContent()}`,
);
await trace.screenshot({ path: 'docs/trace.png' });
// the line stays selected, so its IDs are still in the inspector
await trace.locator('.inspector .trace-id', { hasText: 'userId' }).click();
await trace.waitForTimeout(300);
check(
  'a short ID is followed as its field, not inside other numbers',
  (await trace.locator('.search').inputValue()) === 'userId=42' &&
    (await trace.locator('.status').textContent()).startsWith('1 /'),
  `${await trace.locator('.search').inputValue()} · ${await trace.locator('.status').textContent()}`,
);
await trace.close();

// ---- the viewer remembers how it was left -------------------------------------------------------
const prefs = await context.newPage();
watch(prefs);
await prefs.goto(`chrome-extension://${extensionId}/viewer.html`);
// a secret, so the Mask button is there
const twoLines = '2026-10-04 10:00:00 INFO first password=hunter2hunter2\n2026-10-04 10:00:01 ERROR second\n';
await prefs.locator('#file').setInputFiles({ name: 'one.log', mimeType: 'text/plain', buffer: Buffer.from(twoLines) });
await prefs.waitForSelector('.row');
check(
  'the first logs show tips made from the log',
  (await prefs.locator('.hint').isVisible()) && (await prefs.locator('.hint').textContent()).includes('next error'),
);
await prefs.locator('.hint-close').click();
const maskButton = prefs.locator('.toggle', { hasText: 'Mask' });
check('toggles say whether they are on', (await maskButton.getAttribute('aria-pressed')) === 'false');
check(
  'icon buttons have a name for screen readers',
  (await prefs.locator('.toggle', { hasText: /^\.\*$/ }).getAttribute('aria-label')) === 'Regular expression',
);
await maskButton.click();
await prefs.locator('select.context').selectOption('2');
await prefs.waitForTimeout(300);
// open another log in the same viewer
await prefs.evaluate((text) => {
  const transfer = new DataTransfer();
  transfer.items.add(new File([text], 'two.log'));
  document.dispatchEvent(new DragEvent('drop', { dataTransfer: transfer, bubbles: true, cancelable: true }));
}, twoLines);
await prefs.waitForFunction(() => document.title.startsWith('two.log'));
await prefs.waitForSelector('.row');
check('closed tips stay closed', await prefs.locator('.hint').isHidden());
check(
  'Mask and Context are kept for the next log',
  (await prefs.locator('.toggle', { hasText: 'Mask' }).getAttribute('aria-pressed')) === 'true' &&
    (await prefs.locator('select.context').inputValue()) === '2',
);
// back as it was, for the checks below
await prefs.locator('.toggle', { hasText: 'Mask' }).click();
await prefs.locator('select.context').selectOption('0');
await prefs.waitForTimeout(300);
await prefs.close();

// ---- link to a line -----------------------------------------------------------------------
const linked = await context.newPage();
watch(linked);
await linked.goto(`${base}/app.log#L13`);
await linked.addScriptTag({ path: path.join(dist, 'logViewer.js') });
await linked.waitForSelector('.row.selected');
check('#L13 opens on line 13', (await linked.locator('.row.selected .ln').textContent()) === '13');
await linked.close();

// ---- link to a view: the filters are in the address ------------------------------------------
const open = async (url) => {
  const tab = await context.newPage();
  watch(tab);
  await tab.goto(url);
  await tab.addScriptTag({ path: path.join(dist, 'logViewer.js') });
  await tab.waitForSelector('.status');
  await tab.evaluate(() => {
    navigator.clipboard.writeText = async (text) => void (window.__copied = text);
  });
  return tab;
};
const statusOf = (tab) => tab.locator('.status').textContent();
const pressed = (tab, selector) => tab.locator(selector).getAttribute('aria-pressed');

const view = await open(`${base}/fields.log`);
await view.locator('.chip.lvl-INFO').click();
await view.locator('.search').fill('payments');
// the search waits for typing to stop
await view.waitForFunction(() => location.hash.endsWith('q=payments'));
const viewBuckets = view.locator('.bucket');
const fromBox = await viewBuckets.nth(0).boundingBox();
const toBox = await viewBuckets.nth(30).boundingBox();
await view.mouse.move(fromBox.x + 1, fromBox.y + 10);
await view.mouse.down();
await view.mouse.move(toBox.x + 1, toBox.y + 10, { steps: 8 });
await view.mouse.up();
await view.waitForFunction(() => /&to=\d+$/.test(location.hash));
check(
  'levels, search and time range are kept in the address',
  /\/fields\.log#levels=ERROR,WARN&q=payments&from=\d+&to=\d+$/.test(view.url()) && (await statusOf(view)) === '2 / 7 lines',
  `${view.url()} · ${await statusOf(view)}`,
);
await view.locator('.toggle', { hasText: '🔗' }).click();
check('the Link button copies the address', (await view.evaluate(() => window.__copied)) === view.url());

const sameView = await open(view.url());
check(
  'a link with filters opens the same view',
  (await statusOf(sameView)) === '2 / 7 lines' &&
    (await pressed(sameView, '.chip.lvl-INFO')) === 'false' &&
    (await pressed(sameView, '.chip.lvl-ERROR')) === 'true' &&
    (await sameView.locator('.search').inputValue()) === 'payments' &&
    (await sameView.locator('.range').textContent()) === (await view.locator('.range').textContent()),
  `${await statusOf(sameView)} · ${await sameView.locator('.range').textContent()}`,
);
check('…and leaves the address as it was', sameView.url() === view.url(), sameView.url());
await sameView.locator('.range').click();
await sameView.locator('.chip.lvl-INFO').click();
await sameView.locator('.search').fill('');
await sameView.waitForFunction(() => location.hash === '');
check('taking the filters off empties the address', sameView.url() === `${base}/fields.log`, sameView.url());
await sameView.close();
await view.close();

const regexView = await open(`${base}/app.log#L18&q=Connection%7Crefused&re=1`);
await regexView.waitForSelector('.row.selected');
check(
  'a link with a regex search and a line',
  (await statusOf(regexView)) === '2 / 65 lines' &&
    (await pressed(regexView, '.toggle[title="Regular expression"]')) === 'true' &&
    (await regexView.locator('.inspector .facts').textContent()).startsWith('Line 18'),
  `${await statusOf(regexView)} · ${await regexView.locator('.inspector .facts').textContent()}`,
);
await regexView.close();

const podsView = await open(`${base}/pods.log`);
await podsView.locator('.sources .chip').nth(1).click();
check('a hidden pod is kept in the address', /#pods=[^&,]+$/.test(podsView.url()), podsView.url());
const samePods = await open(podsView.url());
check(
  'a link with pods opens the same view',
  (await statusOf(samePods)) === '2 / 4 lines' &&
    (await pressed(samePods, '.sources .chip >> nth=0')) === 'true' &&
    (await pressed(samePods, '.sources .chip >> nth=1')) === 'false',
  await statusOf(samePods),
);
await samePods.close();
await podsView.close();

const anchor = await open(`${base}/app.log#installation`);
check("a page's own #anchor is left alone", anchor.url().endsWith('#installation'), anchor.url());
await anchor.close();

// ---- a range of lines: Shift+click, J / K, #L2-L5 ---------------------------------------------
const lines = await open(`${base}/app.log`);
const selectedLines = async (tab) => (await tab.locator('.row.selected .ln').allTextContents()).join(',');
await lines.locator('.row[data-number="2"] .txt').click();
await lines.locator('.row[data-number="5"] .txt').click({ modifiers: ['Shift'] });
check(
  'Shift+click selects the lines in between',
  (await selectedLines(lines)) === '2,3,4,5' && lines.url().endsWith('/app.log#L2-L5'),
  `${await selectedLines(lines)} · ${lines.url()}`,
);
check(
  'the inspector describes the range',
  (await lines.locator('.inspector .facts').textContent()) === 'Lines 2–5 · 4 lines · over 65ms',
  await lines.locator('.inspector .facts').textContent(),
);
await lines.screenshot({ path: 'docs/range.png' });
await lines.locator('.inspector .copy-lines').click();
const copiedLines = (await lines.evaluate(() => window.__copied)).split('\n');
check(
  'Copy lines copies those lines',
  copiedLines.length === 4 && copiedLines[0].includes('Tomcat initialized') && copiedLines[3].includes('HikariConfig'),
  `${copiedLines.length} lines`,
);
await lines.keyboard.press('K');
check('K takes the last line back', (await selectedLines(lines)) === '2,3,4', await selectedLines(lines));
await lines.keyboard.press('J');
await lines.keyboard.press('J');
check('J adds the next line', (await selectedLines(lines)) === '2,3,4,5,6' && lines.url().endsWith('#L2-L6'), lines.url());
await lines.locator('.row[data-number="4"] .ln').click({ modifiers: ['Shift'] });
check(
  'Shift+click on a line number copies a link to the range',
  (await lines.evaluate(() => window.__copied)) === `${base}/app.log#L2-L4`,
  await lines.evaluate(() => window.__copied),
);
await lines.locator('.chip.lvl-DEBUG').click();
check(
  'a filter inside the range is counted and kept in the link',
  (await lines.locator('.inspector .facts').textContent()).startsWith('Lines 2–4 · 2 of 3 lines shown') &&
    lines.url().endsWith('#L2-L4&levels=ERROR,WARN,INFO'),
  `${await lines.locator('.inspector .facts').textContent()} · ${lines.url()}`,
);
await lines.keyboard.press('y');
check('y copies a link to the view', (await lines.evaluate(() => window.__copied)) === lines.url());
await lines.keyboard.press('Escape');
check(
  'Esc clears the range',
  (await lines.locator('.row.selected').count()) === 0 && lines.url().endsWith('#levels=ERROR,WARN,INFO'),
);
await lines.close();

const rangeLink = await open(`${base}/app.log#L2-L5`);
await rangeLink.waitForSelector('.row.selected');
check('#L2-L5 opens with those lines selected', (await selectedLines(rangeLink)) === '2,3,4,5', await selectedLines(rangeLink));
await rangeLink.close();

const foldedLink = await open(`${base}/actions.log#L3-L4`);
await foldedLink.waitForSelector('.row.selected');
check(
  'a link into a folded section opens that section only',
  (await selectedLines(foldedLink)) === '3,4' && (await statusOf(foldedLink)).startsWith('12 / 14'),
  `${await selectedLines(foldedLink)} · ${await statusOf(foldedLink)}`,
);
await foldedLink.close();

// ---- big log in the Web Worker ----------------------------------------------------------
const big = await context.newPage();
watch(big);
await big.goto(`${base}/big.log`);
const started = Date.now();
await big.addScriptTag({ path: path.join(dist, 'logViewer.js') });
await big.waitForSelector('.row', { timeout: 60_000 });
check(
  `${BIG_LINES.toLocaleString('en')} lines parse`,
  (await big.locator('.status').textContent()) ===
    `${BIG_LINES.toLocaleString('en-US')} / ${BIG_LINES.toLocaleString('en-US')} lines`,
  `${Date.now() - started} ms`,
);
check('big log parsed in a Web Worker', (await big.evaluate(() => document.documentElement.dataset.logbeamParser)) === 'worker');
check('only visible rows are in the DOM', (await big.locator('.row').count()) < 200);
await big.keyboard.press('e');
check('next error works on the big log', (await big.locator('.facts').textContent()).includes('ERROR'));
await big.close();

const strict = await context.newPage();
watch(strict);
await strict.goto(`${base}/csp-big.log`);
// evaluate() instead of addScriptTag(): the latter reports the CSP violation itself, although the viewer catches it
await strict.evaluate(readFileSync(path.join(dist, 'logViewer.js'), 'utf8'));
await strict.waitForSelector('.row', { timeout: 60_000 });
check(
  'CSP without workers falls back to chunked parsing',
  (await strict.evaluate(() => document.documentElement.dataset.logbeamParser)) === 'chunks',
);
check(
  'fallback parses everything',
  (await strict.locator('.status').textContent()) ===
    `${BIG_LINES.toLocaleString('en-US')} / ${BIG_LINES.toLocaleString('en-US')} lines`,
);
await strict.close();

// ---- regex searches can't freeze the tab --------------------------------------------------
const redos = await context.newPage();
watch(redos);
await redos.goto(`${base}/redos.log`);
await redos.addScriptTag({ path: path.join(dist, 'logViewer.js') });
await redos.waitForSelector('.row');
await redos.locator('.toggle', { hasText: '.*' }).click();
await redos.locator('.search').fill('(a+)+$');
await redos.waitForTimeout(400);
check('nested quantifiers are refused at once', (await redos.locator('.status').textContent()).includes('Nested quantifiers'));
await redos.locator('.search').fill('(a|aa)+$');
const slowStarted = Date.now();
await redos.waitForFunction(() => document.querySelector('.status').textContent.includes('took over'), null, {
  timeout: 10_000,
});
check('a catastrophic regex is stopped by the worker timeout', true, `${Date.now() - slowStarted} ms`);
const pingStarted = Date.now();
await redos.evaluate(() => 1 + 1);
check('the tab stays responsive', Date.now() - pingStarted < 500, `${Date.now() - pingStarted} ms`);
await redos.locator('.search').fill('a{3}b');
await redos.waitForTimeout(500);
check('normal regex search still works after a stopped one', (await redos.locator('.status').textContent()) === '50 / 50 lines');
await redos.close();

// ---- private keys are masked as a whole ----------------------------------------------------
const pem = await context.newPage();
watch(pem);
await pem.goto(`${base}/pem.log`);
await pem.addScriptTag({ path: path.join(dist, 'logViewer.js') });
await pem.waitForSelector('.row');
check('the key header and every body line are flagged', (await pem.locator('.row.has-secret').count()) === 3);
await pem.locator('.toggle', { hasText: 'Mask' }).click();
const pemText = await pem.locator('.rows').textContent();
check('Mask hides the whole key body', !pemText.includes('FakeKeyBody'), pemText.slice(0, 120));
await pem.close();

// ---- dark mode leaves already-dark pages alone ----------------------------------------------
const darkCss = readFileSync(path.join(dist, 'dark.css'), 'utf8');
for (const [page, expected] of [
  ['/light', 'on'],
  ['/dark', 'native-dark'],
]) {
  const tab = await context.newPage();
  watch(tab);
  await tab.goto(`${base}${page}`);
  await tab.addStyleTag({ content: darkCss });
  await tab.addScriptTag({ path: path.join(dist, 'darkApi.js') });
  const state = await tab.evaluate(() => window.__logbeamDark.set(true));
  const filtered = await tab.evaluate(() => getComputedStyle(document.documentElement).filter !== 'none');
  check(`dark mode on ${page}: ${expected}`, state === expected && filtered === (expected === 'on'), `${state}`);
  const off = await tab.evaluate(() => window.__logbeamDark.set(false));
  check(
    `dark mode turns off on ${page} without a reload`,
    off === 'off' && (await tab.evaluate(() => getComputedStyle(document.documentElement).filter)) === 'none',
  );
  await tab.close();
}

// ---- panel: editors without a selection, Esc stays in the panel -----------------------------
const editors = await context.newPage();
watch(editors);
await editors.goto(`${base}/editors`);
await editors.addScriptTag({ path: path.join(dist, 'panel.js') });
await editors.locator('#ce').click();
await editors.evaluate(() => {
  const sel = getSelection();
  sel.collapse(document.getElementById('ce').firstChild, 0);
});
await editors.evaluate(() => window.__logbeamPanel.run('json-format'));
await editors.waitForSelector('logbeam-panel .panel');
check(
  'contenteditable without a selection uses all its text',
  (await editors.locator('logbeam-panel pre').textContent()).includes('"b": ['),
);
await editors.keyboard.press('Escape');
check('Esc closes the panel', (await editors.locator('logbeam-panel').count()) === 0);
check("Esc doesn't reach the page", (await editors.evaluate(() => window.pageEscapes)) === 0);
await editors.close();

// ---- text tools ---------------------------------------------------------------------------
const editor = await context.newPage();
watch(editor);
await editor.goto(`${base}/editor`);
await editor.addScriptTag({ path: path.join(dist, 'panel.js') });
await editor.locator('#t').click();
await editor.evaluate(() => window.__logbeamPanel.run('json-format'));
await editor.waitForSelector('logbeam-panel .panel');
await editor.screenshot({ path: 'docs/text-tools.png' });
await editor.locator('logbeam-panel button', { hasText: 'Replace selection' }).click();
check('Replace selection formats JSON in place', (await editor.locator('#t').inputValue()).includes('\n  "replicas": 3'));

await editor.locator('#cfg').click();
await editor.evaluate(() => window.__logbeamPanel.run('mask-secrets'));
await editor.locator('logbeam-panel button', { hasText: 'Replace selection' }).click();
const cfg = await editor.locator('#cfg').inputValue();
check('Mask secrets in a textarea', !cfg.includes('Sup3rS3cretPass') && cfg.includes('AKIA****'), cfg.replace('\n', ' | '));

await editor.evaluate(() => {
  const range = document.createRange();
  range.selectNodeContents(document.getElementById('jwt'));
  getSelection().removeAllRanges();
  getSelection().addRange(range);
  document.activeElement?.blur();
});
await editor.evaluate(() => window.__logbeamPanel.run('jwt-decode'));
check('JWT decoded from a page selection', (await editor.locator('logbeam-panel pre').textContent()).includes('"sub": "anna"'));
await editor.screenshot({ path: 'docs/jwt.png' });

// ---- popup ------------------------------------------------------------------------------
let popup = await context.newPage();
watch(popup);
await popup.setViewportSize({ width: 380, height: 700 });
await popup.goto(`chrome-extension://${extensionId}/popup.html`);
await popup.locator('#input').fill('0 */15 * * * *');
await popup.locator('button', { hasText: 'Explain cron' }).click();
check('popup explains cron', (await popup.locator('#output').textContent()) === 'Every 15 minutes');
await popup.screenshot({ path: 'docs/popup.png', fullPage: true });

// ---- multi-line JSON records ----------------------------------------------------------------
const pretty = await context.newPage();
watch(pretty);
await pretty.goto(`${base}/pretty.log`);
await pretty.addScriptTag({ path: path.join(dist, 'logViewer.js') });
await pretty.waitForSelector('.row');
// the chips count lines, like the lines of a stack trace
check('every line of the record takes its level', (await pretty.locator('.chip.lvl-ERROR .count').textContent()) === '6');
await pretty.locator('.chip.lvl-INFO').click();
check(
  'filtering keeps the whole record',
  (await pretty.locator('.status').textContent()) === '6 / 8 lines',
  await pretty.locator('.status').textContent(),
);
await pretty.locator('.row', { hasText: 'error payment failed' }).locator('.txt').click();
check(
  'the record’s fields are in the inspector',
  (await pretty.locator('.inspector .json').textContent()).includes('"amount": 12.5'),
);
check('Compare is hidden outside the extension', await pretty.locator('.toggle', { hasText: 'Compare' }).isHidden());
await pretty.close();

// ---- field filters, highlights, time range, export, files ------------------------------------
const logs = await context.newPage();
watch(logs);
await logs.goto(`${base}/fields.log`);
await logs.addScriptTag({ path: path.join(dist, 'logViewer.js') });
await logs.waitForSelector('.row');
const logStatus = () => logs.locator('.status').textContent();
await logs.locator('.search').fill('level=error service=payments');
await logs.waitForFunction(() => document.querySelector('.status').textContent.includes('field'));
check(
  'fields filter JSON and key=value lines alike',
  (await logStatus()) === '3 / 7 lines · 2 field conditions',
  await logStatus(),
);
await logs.locator('.search').fill('duration>500');
await logs.waitForFunction(() => document.querySelector('.status').textContent.startsWith('2 /'));
check('numeric comparisons understand units (1.2s > 500)', true, await logStatus());
await logs.locator('.search').fill('');

await logs.locator('.search').fill('7781');
await logs.locator('.search').press('Enter');
await logs.locator('.search').fill('userId=42');
await logs.locator('.search').press('Enter');
check(
  'two highlights in their own colours',
  (await logs.locator('.hl-0').count()) === 2 + 1 && (await logs.locator('.txt .hl-1').count()) === 2,
);
check('highlights are listed as chips', (await logs.locator('.hl-chip').allTextContents()).join(',') === '7781 ×,userId=42 ×');
await logs.screenshot({ path: 'docs/highlights.png' });
await logs.locator('.hl-chip').first().click();
check('a highlight chip removes it', (await logs.locator('.hl-chip').count()) === 1);

const buckets = logs.locator('.bucket');
const firstBox = await buckets.nth(0).boundingBox();
const middleBox = await buckets.nth(30).boundingBox();
await logs.mouse.move(firstBox.x + 1, firstBox.y + 10);
await logs.mouse.down();
await logs.mouse.move(middleBox.x + 1, middleBox.y + 10, { steps: 8 });
await logs.mouse.up();
await logs.waitForSelector('.range:not([hidden])');
check(
  'dragging across the timeline keeps that time range',
  (await logStatus()).startsWith('4 /') && (await logs.locator('.range').textContent()).startsWith('⏱ 10:00:00'),
  `${await logStatus()} ${await logs.locator('.range').textContent()}`,
);
await logs.locator('.range').click();
check('the range chip shows everything again', (await logStatus()).startsWith('7 /'), await logStatus());

const download = logs.waitForEvent('download');
await logs.locator('.chip.lvl-INFO').click();
await logs.locator('.toggle', { hasText: 'Save' }).click();
const saved = await download;
const savedText = readFileSync(await saved.path(), 'utf8');
check(
  'Save downloads the visible lines',
  saved.suggestedFilename() === 'fields.filtered.log' && savedText.trim().split('\n').length === 5,
  `${saved.suggestedFilename()}: ${savedText.trim().split('\n').length} lines`,
);

// drop a gzipped log onto the viewer
const gz = gzipSync('2026-10-04 10:00:00 INFO from a gzip file\n2026-10-04 10:00:01 ERROR it works\n').toString('base64');
await logs.evaluate((data) => {
  const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
  const transfer = new DataTransfer();
  transfer.items.add(new File([bytes], 'app.log.gz'));
  document.dispatchEvent(new DragEvent('drop', { dataTransfer: transfer, bubbles: true, cancelable: true }));
}, gz);
await logs.waitForFunction(() => document.title.startsWith('app.log'));
await logs.waitForSelector('.row');
check(
  'a dropped .gz file is unpacked and opened',
  (await logStatus()) === '2 / 2 lines',
  `${await logs.title()}: ${await logStatus()}`,
);

// drop two logs at once: one log, in order of time, with a chip per file
await logs.evaluate(() => {
  const transfer = new DataTransfer();
  transfer.items.add(new File(['2026-10-04 10:00:00 INFO POST /orders\n2026-10-04 10:00:02 INFO 200 OK\n'], 'api.log'));
  transfer.items.add(
    new File(['2026-10-04 10:00:01 ERROR charge failed\n\tat Payments.charge(Payments.java:42)\n'], 'worker.log'),
  );
  document.dispatchEvent(new DragEvent('drop', { dataTransfer: transfer, bubbles: true, cancelable: true }));
});
await logs.waitForFunction(() => document.title.startsWith('api.log + worker.log'));
await logs.waitForSelector('.row');
const mergedRows = await logs.locator('.row .txt').allTextContents();
check(
  'two dropped files are merged by time',
  mergedRows.length === 4 &&
    mergedRows[1].startsWith('worker.log | 2026-10-04 10:00:01 ERROR') &&
    mergedRows[2].startsWith('worker.log | \tat') &&
    mergedRows[3].startsWith('api.log    | 2026-10-04 10:00:02'),
  mergedRows.join(' / '),
);
check(
  'each merged file gets its own chip',
  (await logs.locator('.chip[class*="src-"]').allTextContents()).join(',') === 'api.log,worker.log',
  (await logs.locator('.chip[class*="src-"]').allTextContents()).join(','),
);
check('merging says what it did', (await logs.locator('.toast').textContent()) === '2 files merged by time');
await logs.close();

// ---- bookmarks, field statistics, error groups, table, time zone -----------------------------
const insights = await context.newPage();
watch(insights);
await insights.goto(`${base}/fields.log`);
await insights.addScriptTag({ path: path.join(dist, 'logViewer.js') });
await insights.waitForSelector('.row');
await insights.evaluate(() => {
  // keep what Report copies (the clipboard isn't readable in a headless test)
  navigator.clipboard.writeText = async (text) => void (window.__copied = text);
});
const insightStatus = () => insights.locator('.status').textContent();

await insights.locator('.row[data-number="2"] .txt').click();
await insights.keyboard.press('m');
// typed key by key: letters like e (next error) and m (bookmark) are text in the note, not shortcuts
await insights.locator('.inspector .note').click();
await insights.keyboard.type('the timeout starts here');
check(
  'typing a note doesn’t trigger shortcuts',
  (await insights.locator('.inspector .note').inputValue()) === 'the timeout starts here' && /#L2$/.test(insights.url()),
  `${await insights.locator('.inspector .note').inputValue()} ${insights.url()}`,
);
await insights.locator('.row[data-number="5"] .txt').click();
await insights.locator('.inspector button', { hasText: 'Bookmark' }).click();
check('bookmarks are counted', (await insights.locator('.bookmarks').textContent()) === '★ 2');
check('bookmarked rows are marked', (await insights.locator('.row.bookmarked').count()) === 2);
await insights.locator('.toggle', { hasText: 'Report' }).click();
const report = await insights.evaluate(() => window.__copied);
check(
  'Report copies the bookmarks with times and notes',
  report.startsWith('### fields') &&
    report.includes('#L2)** · 2026-10-04 10:00:10.000Z — the timeout starts here') &&
    report.includes('#L5)'),
  report.split('\n')[2],
);

await insights.locator('.inspector .field', { hasText: 'service' }).click();
const stats = await insights.locator('.inspector .stat').allTextContents();
check('field statistics list the top values', stats.join(' | ') === 'payments×4 | search×2', stats.join(' | '));
await insights.locator('.inspector .stat').first().click();
check('a value filters by it', (await insights.locator('.search').inputValue()) === 'service=payments');
await insights.locator('.search').fill('');
await insights.keyboard.press('Escape');

// a field of durations: percentiles, and a click shows the slow entries
await insights.locator('.row[data-number="4"] .txt').click();
await insights.locator('.inspector .field', { hasText: 'duration' }).click();
const percentiles = (await insights.locator('.inspector .percentile').allTextContents()).join(' | ');
check(
  'duration fields show min, median, p95, p99 and max',
  percentiles === 'min 5ms | median 40ms | p95 1.2s | p99 1.2s | max 1.2s',
  percentiles,
);
await insights.waitForTimeout(2500); // let the Report toast fade
await insights.screenshot({ path: 'docs/percentiles.png' });
await insights.locator('.inspector .percentile', { hasText: 'median' }).click();
check(
  'a percentile shows the entries at or above it',
  (await insights.locator('.search').inputValue()) === 'duration>=40ms' && (await insightStatus()).startsWith('4 /'),
  `${await insights.locator('.search').inputValue()} ${await insightStatus()}`,
);
await insights.locator('.search').fill('');
await insights.keyboard.press('Escape');

await insights.locator('.toggle', { hasText: 'Groups' }).click();
const groupItems = await insights.locator('.group-item .n').allTextContents();
check('errors are grouped', groupItems.join(',') === '×1,×1,×1', groupItems.join(','));
check('the earliest error is marked "first"', (await insights.locator('.group-item .first-badge').count()) === 1);
await insights.locator('.group-order .toggle', { hasText: 'First seen' }).click();
check('First seen puts it on top', (await insights.locator('.group-item').first().locator('.first-badge').count()) === 1);
await insights.locator('.group-order .toggle', { hasText: 'Most often' }).click();
await insights.locator('.group-item').nth(2).click();
await insights.waitForSelector('.group-chip:not([hidden])');
check('a group shows only its error and stack trace', (await insightStatus()).startsWith('2 /'), await insightStatus());
await insights.locator('.group-chip').click();
await insights.locator('.toggle', { hasText: 'Groups' }).click();

await insights.locator('.toggle', { hasText: 'Table' }).click();
check(
  'the table picks time, level, service and message',
  (await insights.locator('.columns').inputValue()) === 'time, level, service, msg',
);
check('JSON records become table rows', (await insights.locator('.row[data-number="1"] .cell').count()) === 4);
await insights.screenshot({ path: 'docs/table.png' });

const csvDownload = insights.waitForEvent('download');
await insights.locator('.toggle', { hasText: 'Save' }).click();
const savedCsv = await csvDownload;
const csvText = readFileSync(await savedCsv.path(), 'utf8');
check(
  'Save with the table on downloads a .csv with header and shown rows',
  savedCsv.suggestedFilename() === 'fields.filtered.csv' && csvText.startsWith('time,level,service,msg'),
  `${savedCsv.suggestedFilename()}: ${csvText.slice(0, 40)}`,
);

await insights.locator('.toggle', { hasText: 'Table' }).click();

await insights.locator('.toggle', { hasText: 'UTC' }).click();
const firstRow = await insights.locator('.row[data-number="4"] .txt').textContent();
check('Local time shows timestamps in the browser’s zone', firstRow.startsWith('2026-10-04 13:10:00.000+03:00 WARN'), firstRow);
await insights.locator('.toggle', { hasText: 'Local time' }).click();
await insights.close();

// ---- Follow -------------------------------------------------------------------------------
const tail = await context.newPage();
watch(tail);
await tail.goto(`${base}/growing.log`);
await tail.addScriptTag({ path: path.join(dist, 'logViewer.js') });
await tail.waitForSelector('.row');
await tail.locator('.toggle', { hasText: 'Follow' }).click();
growing.push('2026-10-04T10:00:05Z ERROR step 2 failed', '\tat Job.run(Job.java:7)', '2026-10-04T10:00:06Z INFO retrying');
await tail.waitForFunction(() => document.querySelector('.status').textContent.startsWith('5 /'), null, { timeout: 10_000 });
check('Follow adds new lines as they are written', true, await tail.locator('.status').textContent());
check('their levels and stack traces are read', (await tail.locator('.chip.lvl-ERROR .count').textContent()) === '2');
growing.splice(0, growing.length, 'a different log');
await tail.waitForTimeout(3500);
check(
  'Follow stops when the log is replaced',
  !(await tail.locator('.toggle', { hasText: 'Follow' }).getAttribute('class')).includes(' on'),
);
await tail.close();

// ---- pods ---------------------------------------------------------------------------------
const pods = await context.newPage();
watch(pods);
await pods.goto(`${base}/pods.log`);
await pods.addScriptTag({ path: path.join(dist, 'logViewer.js') });
await pods.waitForSelector('.row');
const podChips = await pods.locator('.sources .chip').allTextContents();
check('each pod gets a chip', podChips.join(',') === 'payments-7d9f8-x2k4p/app,payments-7d9f8-q9z1m/app', podChips.join(','));
check('a pod prefix is coloured', (await pods.locator('.txt .src.src-1').count()) === 2);
check('levels are read after the prefix', (await pods.locator('.chip.lvl-ERROR .count').textContent()) === '1');
await pods.locator('.sources .chip').nth(1).click();
check('a pod chip hides its lines', (await pods.locator('.status').textContent()) === '2 / 4 lines');
await pods.screenshot({ path: 'docs/pods.png' });
await pods.close();

// ---- ANSI colour codes --------------------------------------------------------------------
const coloured = await context.newPage();
watch(coloured);
await coloured.goto(`${base}/ansi.log`);
await coloured.addScriptTag({ path: path.join(dist, 'logViewer.js') });
await coloured.waitForSelector('.row');
const colouredText = (await coloured.locator('.txt').allTextContents()).join('\n');
check('colour codes are taken out of the text', !colouredText.includes('\x1b') && !colouredText.includes('[0m'), colouredText);
check(
  'levels are read through colour codes',
  (await coloured.locator('.chip.lvl-ERROR .count').textContent()) === '1' &&
    (await coloured.locator('.chip.lvl-WARN .count').textContent()) === '1',
);
check('the colours are drawn', (await coloured.locator('.txt .ansi-red.ansi-bold').textContent()) === 'ERROR');
await coloured.close();

// ---- settings, pasted text ----------------------------------------------------------------
const options = await context.newPage();
watch(options);
await options.goto(`chrome-extension://${extensionId}/options.html`);
await options.locator('#gap').fill('5');
await options.locator('#add-pattern').click();
await options.locator('.pattern input').nth(0).fill('Acme token');
await options.locator('.pattern input').nth(1).fill('acme_[a-z0-9]{8}');
await options.locator('#test').fill('key acme_12ab34cd used');
check(
  'settings test a custom secret pattern',
  (await options.locator('#test-result').textContent()) === 'key ********  used'.replace('  ', ' '),
);
await options.locator('#add-pattern').click();
await options.locator('.pattern input').nth(3).fill('(a+)+$');
check('a risky pattern is refused', (await options.locator('#problems').textContent()).includes('Nested quantifiers'));
await options.locator('.pattern button').nth(1).click();
await options.locator('.tools label', { hasText: 'Sort lines' }).locator('input').uncheck();
await options.locator('#add-level').click();
await options.locator('.level input').fill('ALERT');
await options.locator('.level select').selectOption('ERROR');
await options.waitForTimeout(600);
const stored = await options.evaluate(() => chrome.storage.sync.get('settings'));
check(
  'settings are saved',
  stored.settings.gapThresholdMs === 5000 &&
    stored.settings.customSecrets.length === 1 &&
    stored.settings.hiddenTools.includes('sort-lines') &&
    stored.settings.customLevels[0]?.word === 'ALERT',
  JSON.stringify(stored.settings),
);
await options.screenshot({ path: 'docs/settings.png', fullPage: true });

// light theme: from the system when "Like the system", and always when chosen
const background = (page) => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
check('dark by default here (the test browser asks for dark)', (await background(options)) === 'rgb(15, 20, 25)');
await options.emulateMedia({ colorScheme: 'light' });
check('light when the system is light', (await background(options)) === 'rgb(255, 255, 255)');
await options.emulateMedia({ colorScheme: 'dark' });
await options.locator('#theme').selectOption('light');
check('light when chosen, even on a dark system', (await background(options)) === 'rgb(255, 255, 255)');
await options.screenshot({ path: 'docs/settings-light.png', fullPage: true });
const lightViewer = await context.newPage();
await lightViewer.goto(`${base}/app.log`);
await lightViewer.addScriptTag({ path: path.join(dist, 'logViewer.js') });
await lightViewer.waitForSelector('.row');
await lightViewer.evaluate(() => (document.documentElement.dataset.theme = 'light'));
check('the log viewer has a light theme', (await background(lightViewer)) === 'rgb(255, 255, 255)');
// the buttons fade to their new colours (a .12s transition): a screenshot at once caught them still dark
await lightViewer.evaluate(() => Promise.all(document.getAnimations().map((animation) => animation.finished)));
await lightViewer.screenshot({ path: 'docs/log-viewer-light.png' });
await lightViewer.close();
await options.locator('#theme').selectOption('auto');
await options.waitForTimeout(600);

// "Open text as log" in the popup: the viewer on the extension's own page
const pastedPage = context.waitForEvent('page');
await popup.bringToFront();
await popup
  .locator('#input')
  .fill(
    `${fieldsLog}\n2026-10-04T10:31:00Z INFO token acme_12ab34cd\n2026-10-04T10:40:00Z INFO later\n2026-10-04T10:45:00Z ALERT disk almost full`,
  );
await popup.locator('#open-pasted').click();
const pasted = await pastedPage;
watch(pasted);
await pasted.waitForSelector('.row');
check(
  'pasted text opens in the viewer',
  (await pasted.locator('.status').textContent()) === '10 / 10 lines',
  await pasted.locator('.status').textContent(),
);
check('the custom secret pattern is used', (await pasted.locator('.toggle.secrets').textContent()) === '🔑 1');
check('the custom level word is used', (await pasted.locator('.chip.lvl-ERROR .count').textContent()) === '5');
check(
  'the pause threshold comes from the settings',
  (await pasted.locator('.toggle', { hasText: 'Pauses' }).getAttribute('title')).includes('5s'),
);
check('no Original page button on the extension page', await pasted.locator('.toggle', { hasText: 'Original page' }).isHidden());
await pasted.locator('.toggle', { hasText: '.*' }).click();
await pasted.locator('.search').fill('timeout|missing');
await pasted.waitForFunction(() => document.querySelector('.status').textContent.startsWith('2 /'));
check('regex search runs in a worker on the extension page too', true, await pasted.locator('.status').textContent());
await pasted.close();
// the popup closes itself after opening the viewer
popup = await context.newPage();
watch(popup);
await popup.goto(`chrome-extension://${extensionId}/popup.html`);

// ---- compare ----------------------------------------------------------------------------
const runLog = (stamp, result) =>
  [
    `${stamp}:01.123Z Checking out 9f8e7d6c5b4a3f2e1d0c`,
    `${stamp}:05.456Z Installing dependencies took 3.2s`,
    `${stamp}:20.000Z Tests: ${result}`,
    `${stamp}:21.000Z Done`,
  ].join('\n');
const passing = runLog('2026-10-03T09:00', '120 passed');
const failing = runLog('2026-10-04T11:30', '119 passed, 1 failed').replace('9f8e7d6c5b4a3f2e1d0c', '0a1b2c3d4e5f60718293');

// what the log viewer's Compare button sends to the background
const send = (text, name) =>
  popup.evaluate(([text, name]) => chrome.runtime.sendMessage({ type: 'logbeam:compare-add', text, name }), [text, name]);
const badge = () => popup.evaluate(() => chrome.action.getBadgeText({}));
check('first log goes to Before', (await send(passing, 'run #41')) === 'left');
check('the icon shows a text is waiting', (await badge()) === '1');
const comparePage = context.waitForEvent('page');
check('second log goes to After', (await send(failing, 'run #42')) === 'right');
const compare = await comparePage;
watch(compare);
await compare.waitForSelector('#summary:not([hidden])');
check('Compare opens with both logs', compare.url().endsWith('/diff.html'), compare.url());
check('the waiting badge is cleared', (await badge()) === '');
const summary = () => compare.locator('#summary').textContent();
check(
  'two logs start with timestamps, IDs and durations ignored',
  (await compare.locator('#ignore-volatile').isChecked()) && (await summary()).includes('+1 −1'),
  await summary(),
);
await compare.locator('#ignore-volatile').uncheck();
await compare.waitForFunction(() => document.querySelector('#summary').textContent.includes('+4 −4'));
check('every line differs before ignoring timestamps', (await summary()).includes('+4 −4'), await summary());
await compare.locator('#ignore-volatile').check();
await compare.waitForFunction(() => document.querySelector('#summary').textContent.includes('+1 −1'));
check('only the test result differs after ignoring timestamps, IDs and durations', true, await summary());
const marked = (await compare.locator('.line.add mark').allTextContents()).join(' | ');
check('only the changed words are marked', marked === '119 | , 1 failed', marked);
check('the log names are shown', (await summary()).includes('run #41 → run #42'));
await compare.setViewportSize({ width: 1280, height: 800 });
await compare.screenshot({ path: 'docs/compare.png' });

await compare.locator('#clear').click();
await compare.locator('#left').fill('{"service":"payments","replicas":3,"env":{"LOG_LEVEL":"info"},"id":12345678901234567890}');
await compare.locator('#right').fill('{"env":{"LOG_LEVEL":"debug"},"id":12345678901234567891,"service":"payments","replicas":3}');
await compare.waitForSelector('#changes:not([hidden]) tr');
const paths = await compare.locator('#changes .path').allTextContents();
check('JSON is compared by key, not by order', paths.join(',') === '$.env.LOG_LEVEL,$.id', paths.join(','));
check(
  'big numbers are compared exactly',
  (await compare.locator('#changes .after').last().textContent()) === '12345678901234567891',
);

// new errors: the last green CI run against the failing one
const ciRun = (day, sha, lines) =>
  [
    `2026-10-${day}T09:00:01.120Z INFO  Checking out ${sha}`,
    `2026-10-${day}T09:00:04.310Z INFO  npm ci: added 812 packages in 3.1s`,
    `2026-10-${day}T09:00:09.002Z WARN  Cache miss for key node-modules-${sha.slice(0, 7)}`,
    `2026-10-${day}T09:00:12.448Z INFO  Starting payments-service on port 8080`,
    ...lines,
    `2026-10-${day}T09:01:40.900Z INFO  Done in 99.8s`,
  ].join('\n');
const green = ciRun('03', '41aa0be9c2', [
  '2026-10-03T09:00:20.100Z ERROR Flaky probe timed out after 3012ms',
  '\tat com.example.health.Probe.check(Probe.java:20)',
  '2026-10-03T09:01:30.500Z INFO  Tests: 120 passed',
]);
const red = ciRun('04', '9f2c71d03e', [
  '2026-10-04T09:00:20.300Z ERROR Connection refused: db:5432 after 3 retries',
  '\tat org.postgresql.Driver.connect(Driver.java:285)',
  '\tat com.example.payments.Db.open(Db.java:41)',
  '2026-10-04T09:00:24.700Z ERROR Connection refused: db:5432 after 3 retries',
  '\tat org.postgresql.Driver.connect(Driver.java:285)',
  '\tat com.example.payments.Db.open(Db.java:41)',
  '2026-10-04T09:01:30.800Z ERROR PaymentsIT.refundsPartially failed: expected 200 but was 500',
  '2026-10-04T09:01:31.000Z INFO  Tests: 119 passed, 1 failed',
]);
await compare.locator('#clear').click();
await compare.locator('#left').fill(green);
await compare.locator('#right').fill(red);
await compare.waitForSelector('#errors:not([hidden]) .error');
check(
  'Compare lists the errors that are new in After',
  (await compare.locator('.errors-head').textContent()) === 'New errors in After: 2 kinds of error' &&
    (await compare.locator('#errors > .error .n').allTextContents()).join(',') === '×2,×1',
  await compare.locator('#errors').textContent(),
);
check(
  'errors that are gone are listed apart',
  (await compare.locator('.gone summary').textContent()) === 'Gone since Before: 1 kind of error',
);
await compare.locator('#errors > .error').first().click();
check(
  'a new error scrolls the diff to it',
  (await compare.locator('.line.flash').getAttribute('data-right')) === '5',
  await compare.locator('.line.flash').getAttribute('data-right'),
);
await compare.locator('#ignore-volatile').check();
await compare.waitForTimeout(400);
await compare.evaluate(() => window.scrollTo(0, 0));
await compare.screenshot({ path: 'docs/compare-errors.png' });

// a tab's own badge, once cleared, falls back to the global one (used while a compare waits)
const fallback = await popup.evaluate(async () => {
  const [tab] = await chrome.tabs.query({});
  await chrome.action.setBadgeText({ text: 'G' });
  await chrome.action.setBadgeText({ tabId: tab.id, text: '!' });
  await chrome.action.setBadgeText({ tabId: tab.id, text: null });
  const text = await chrome.action.getBadgeText({ tabId: tab.id });
  await chrome.action.setBadgeText({ text: '' });
  return text;
});
check('clearing a tab badge shows the global one again', fallback === 'G', fallback);

// ---- Ukrainian --------------------------------------------------------------------------------
const ukContext = await chromium.launchPersistentContext(mkdtempSync(path.join(tmpdir(), 'logbeam-uk-')), {
  channel: 'chromium',
  headless: true,
  args: [`--disable-extensions-except=${dist}`, `--load-extension=${dist}`, '--lang=uk'],
});
let [ukWorker] = ukContext.serviceWorkers();
ukWorker ??= await ukContext.waitForEvent('serviceworker');
const ukPopup = await ukContext.newPage();
await ukPopup.goto(`chrome-extension://${new URL(ukWorker.url()).host}/popup.html`);
await ukPopup.waitForSelector('#transforms button');
// on macOS Chromium takes its language from the system and ignores --lang; CI runs these on Linux
const ukLanguage = await ukPopup.evaluate(() => chrome.i18n.getUILanguage());
if (process.platform === 'darwin' && !ukLanguage.startsWith('uk')) {
  console.log(`- Ukrainian checks skipped: macOS runs Chromium in ${ukLanguage}`);
} else {
  check(
    'the popup speaks Ukrainian',
    (await ukPopup.locator('h2').first().textContent()) === 'Ця сторінка',
    await ukPopup.locator('h2').first().textContent(),
  );
  check('text tools are translated', (await ukPopup.locator('#transforms button').first().textContent()) === 'Маскувати');
  await ukPopup.screenshot({ path: 'docs/popup-uk.png', fullPage: true });
  const ukId = new URL(ukWorker.url()).host;
  const ukOptions = await ukContext.newPage();
  await ukOptions.goto(`chrome-extension://${ukId}/options.html`);
  await ukOptions.waitForSelector('.tools label');
  check(
    'the settings speak Ukrainian',
    (await ukOptions.locator('h2').first().textContent()) === 'Переглядач логів' &&
      (await ukOptions.locator('.tools label').first().textContent()) === 'Сховати секрети (ключі, токени, паролі)',
    await ukOptions.locator('h2').first().textContent(),
  );
  const ukViewer = await ukContext.newPage();
  await ukViewer.goto(`chrome-extension://${ukId}/viewer.html`);
  await ukViewer.locator('#paste').fill(fieldsLog);
  check('the viewer start page speaks Ukrainian', (await ukViewer.locator('#open').textContent()) === 'Відкрити як лог');
  await ukViewer.locator('#open').click();
  await ukViewer.waitForSelector('.row');
  check('the log viewer speaks Ukrainian', (await ukViewer.locator('.status').textContent()) === 'Рядків: 7 / 7');
  await ukViewer.locator('.toggle', { hasText: 'Групи' }).click();
  check('Ukrainian plurals', (await ukViewer.locator('.groups-head > span').first().textContent()) === '3 різні помилки');
}
await ukContext.close();

check('no page errors', errors.length === 0, errors.join('; '));
await context.close();
server.close();

console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
process.exit(failures ? 1 : 0);
