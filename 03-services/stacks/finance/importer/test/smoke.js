'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { loadProfile } = require('../src/config');
const { parseStatement } = require('../src/csv');
const { statementFingerprint } = require('../src/keys');
const { planFileRows } = require('../src/dedupe');
const { parseAmount, parseDate } = require('../src/util');
const {
  hashPassword,
  verifyPassword,
  createSession,
  verifySession,
} = require('../src/auth');

const PEPPER = 'smoke-test-pepper';
const ACCOUNT_ID = 'test-account-id';
const FIXTURE_DIR = path.join(__dirname, 'fixtures');

function createFakeDb() {
  const imported = new Map();
  const statements = new Map();
  return {
    imported,
    statements,
    hasImportedId(id) {
      return imported.has(id);
    },
    getStatement(id) {
      return statements.get(id) || null;
    },
    recordImport(statement, rows) {
      statements.set(statement.statementId, statement);
      for (const row of rows) imported.set(row.importedId, row);
    },
  };
}

function parseFixture(profile, filename) {
  const buffer = fs.readFileSync(path.join(FIXTURE_DIR, filename));
  return parseStatement(buffer, filename, profile);
}

function main() {
  const profile = loadProfile(path.join(__dirname, 'bank-profile.test.json'));
  assert.equal(profile.preambleLines, 13);
  assert.equal(profile.delimiter, ';');

  const january = parseFixture(profile, 'statement_DE89370400440532013000_2026-01-31.csv');
  const february = parseFixture(profile, 'statement_DE89370400440532013000_2026-02-28.csv');

  assert.equal(january.iban, 'DE89370400440532013000');
  assert.equal(january.fileDate, '2026-01-31');
  assert.equal(january.rowCount, 5);
  assert.equal(february.rowCount, 8);
  assert.deepEqual(
    january.rows.map((row) => row.amount),
    [-4250, 250000, 380, 380, -8910],
  );
  assert.equal(january.rows[0].payee, 'ACME GmbH');
  assert.equal(january.rows[0].reference, 'REF-1001');
  assert.equal(january.rows[2].reference, '');

  assert.equal(parseAmount('1.234,56', profile.amount), 123456);
  assert.equal(parseAmount('-42,50', profile.amount), -4250);
  assert.equal(parseAmount('1.234,56-', profile.amount), -123456);
  assert.equal(parseAmount('\u221242,50', profile.amount), -4250);
  assert.equal(parseDate('05.01.2026', 'DD.MM.YYYY'), '2026-01-05');
  assert.throws(() => parseDate('31.02.2026', 'DD.MM.YYYY'));

  const db = createFakeDb();
  const context = { importedIds: new Set(), baseCounts: new Map() };

  const firstPlan = planFileRows({
    rows: january.rows,
    accountId: ACCOUNT_ID,
    pepper: PEPPER,
    db,
    context,
  });
  assert.equal(firstPlan.newRows.length, 5);
  assert.equal(firstPlan.alreadyPresent, 0);
  assert.equal(new Set(firstPlan.newRows.map((row) => row.importedId)).size, 5);

  db.recordImport(
    {
      statementId: statementFingerprint(PEPPER, ACCOUNT_ID, 'iban-fp', january.rows),
      status: 'imported',
    },
    firstPlan.newRows,
  );

  const secondPlan = planFileRows({
    rows: february.rows,
    accountId: ACCOUNT_ID,
    pepper: PEPPER,
    db,
    context,
  });
  assert.equal(secondPlan.newRows.length, 5);
  assert.equal(secondPlan.alreadyPresent, 3);

  db.recordImport(
    {
      statementId: statementFingerprint(PEPPER, ACCOUNT_ID, 'iban-fp', february.rows),
      status: 'imported',
    },
    secondPlan.newRows,
  );

  const repeatPlan = planFileRows({
    rows: january.rows,
    accountId: ACCOUNT_ID,
    pepper: PEPPER,
    db,
    context,
  });
  assert.equal(repeatPlan.newRows.length, 0);
  assert.equal(repeatPlan.alreadyPresent, 5);

  assert.equal(
    statementFingerprint(PEPPER, ACCOUNT_ID, 'iban-fp', january.rows),
    statementFingerprint(PEPPER, ACCOUNT_ID, 'iban-fp', january.rows),
  );
  assert.notEqual(
    statementFingerprint(PEPPER, ACCOUNT_ID, 'iban-fp', january.rows),
    statementFingerprint(PEPPER, ACCOUNT_ID, 'iban-fp', february.rows),
  );

  const stored = hashPassword('correct horse battery staple');
  assert.equal(verifyPassword('correct horse battery staple', stored), true);
  assert.equal(verifyPassword('wrong password', stored), false);

  const config = { security: { sessionSecret: 'smoke-session-secret' }, sessionTtlMs: 60_000 };
  const session = createSession(config);
  const verified = verifySession(config, session.token);
  assert.equal(verified.csrf, session.csrf);
  assert.equal(verifySession(config, `${session.token.slice(0, -1)}x`), null);

  process.stdout.write('smoke: ok\n');
}

main();
