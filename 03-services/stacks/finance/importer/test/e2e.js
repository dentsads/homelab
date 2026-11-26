'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const BASE = process.env.BASE_URL || 'http://127.0.0.1:8088';
const APP_PASSWORD = process.env.APP_PASSWORD;
const ACCOUNT_NAME = process.env.ACCOUNT_NAME || 'Test Bank Import';
const FIXTURE_DIR = process.env.FIXTURE_DIR || path.join(__dirname, 'fixtures');

if (!APP_PASSWORD) {
  throw new Error('APP_PASSWORD is required');
}

async function main() {
  const loginRes = await fetch(`${BASE}/api/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ password: APP_PASSWORD }),
  });
  if (!loginRes.ok) {
    throw new Error(`login failed: ${loginRes.status} ${await loginRes.text()}`);
  }
  const login = await loginRes.json();
  const setCookie = loginRes.headers.getSetCookie();
  assert.ok(setCookie.length > 0, 'login did not set a cookie');
  const cookie = setCookie[0].split(';')[0];
  const csrf = login.csrf;
  assert.ok(csrf, 'login did not return a CSRF token');

  const jsonHeaders = { cookie, 'x-csrf-token': csrf, 'content-type': 'application/json' };

  const accountsRes = await fetch(`${BASE}/api/accounts`, { headers: { cookie } });
  assert.equal(accountsRes.ok, true);
  const accounts = (await accountsRes.json()).accounts;
  const account = accounts.find((item) => item.name === ACCOUNT_NAME);
  assert.ok(account, `test account '${ACCOUNT_NAME}' not found`);

  async function preview(files) {
    const form = new FormData();
    for (const name of files) {
      form.append(
        'files',
        new Blob([fs.readFileSync(path.join(FIXTURE_DIR, name))], { type: 'text/csv' }),
        name,
      );
    }
    const res = await fetch(`${BASE}/api/preview`, {
      method: 'POST',
      headers: { cookie, 'x-csrf-token': csrf },
      body: form,
    });
    const data = await res.json();
    if (!res.ok) throw new Error(`preview failed: ${res.status} ${JSON.stringify(data)}`);
    return data;
  }

  async function remap(previewId, ibanFp) {
    const res = await fetch(`${BASE}/api/preview/remap`, {
      method: 'POST',
      headers: jsonHeaders,
      body: JSON.stringify({ previewId, mappings: { [ibanFp]: account.id } }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(`remap failed: ${res.status} ${JSON.stringify(data)}`);
    return data;
  }

  async function runImport(previewId) {
    const res = await fetch(`${BASE}/api/import`, {
      method: 'POST',
      headers: jsonHeaders,
      body: JSON.stringify({ previewId }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(`import failed: ${res.status} ${JSON.stringify(data)}`);
    return data;
  }

  const jan = 'statement_DE89370400440532013000_2026-01-31.csv';
  const feb = 'statement_DE89370400440532013000_2026-02-28.csv';

  let first = await preview([jan]);
  assert.equal(first.files.length, 1);
  assert.equal(first.files[0].needsAccount, true);
  assert.ok(first.files[0].ibanFp, 'preview must expose the IBAN fingerprint');

  first = await remap(first.previewId, first.files[0].ibanFp);
  assert.equal(first.files[0].accountId, account.id);
  assert.equal(first.files[0].newCount, 5);
  assert.equal(first.files[0].alreadyPresent, 0);

  const firstImport = await runImport(first.previewId);
  assert.equal(firstImport.results[0].status, 'imported');
  assert.equal(firstImport.results[0].added, 5);
  assert.equal(firstImport.results[0].alreadyPresent, 0);

  let second = await preview([feb]);
  assert.equal(second.files[0].newCount, 5);
  assert.equal(second.files[0].alreadyPresent, 3);

  second = await remap(second.previewId, second.files[0].ibanFp);
  assert.equal(second.files[0].newCount, 5);
  assert.equal(second.files[0].alreadyPresent, 3);

  const secondImport = await runImport(second.previewId);
  assert.equal(secondImport.results[0].status, 'imported');
  assert.equal(secondImport.results[0].added, 5);
  assert.equal(secondImport.results[0].alreadyPresent, 3);

  const repeat = await preview([jan]);
  assert.equal(repeat.files[0].newCount, 0);
  assert.equal(repeat.files[0].alreadyPresent, 5);
  assert.equal(repeat.files[0].statementAlreadyImported, true);

  const historyRes = await fetch(`${BASE}/api/history`, { headers: { cookie } });
  assert.equal(historyRes.ok, true);
  const history = (await historyRes.json()).history;
  assert.equal(history.length, 2);
  assert.equal(history.reduce((sum, item) => sum + item.added_count, 0), 10);

  process.stdout.write(
    `e2e: ok (account=${account.name}, imports=${history.length}, added=${history.reduce((sum, item) => sum + item.added_count, 0)})\n`,
  );
}

main().catch((err) => {
  process.stderr.write(`e2e: failed: ${err.stack || err.message}\n`);
  process.exit(1);
});
