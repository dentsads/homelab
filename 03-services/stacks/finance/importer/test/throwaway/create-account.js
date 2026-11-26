'use strict';

const actual = require('@actual-app/api');

const syncId = process.env.SYNC_ID;
const accountName = process.env.ACCOUNT_NAME;
const serverURL = process.env.ACTUAL_SERVER_URL || 'http://127.0.0.1:5006';
const password = process.env.ACTUAL_SERVER_PASSWORD;
const e2ePassword = process.env.ACTUAL_E2E_PASSWORD || undefined;

if (!syncId || !accountName || !password) {
  throw new Error('SYNC_ID, ACCOUNT_NAME and ACTUAL_SERVER_PASSWORD are required');
}

async function main() {
  await actual.init({
    dataDir: '/tmp/actual-admin',
    serverURL,
    password,
  });

  await actual.downloadBudget(syncId, e2ePassword ? { password: e2ePassword } : undefined);

  const accounts = await actual.getAccounts();
  const existing = accounts.find((account) => account.name === accountName);
  const id = existing
    ? existing.id
    : await actual.createAccount({ name: accountName, type: 'checking' });

  await actual.sync();
  process.stdout.write(`${id}\n`);
  await actual.shutdown();
}

main().catch((err) => {
  process.stderr.write(`create-account: failed: ${err.stack || err.message}\n`);
  process.exit(1);
});
