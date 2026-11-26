'use strict';

const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');

function openDatabase(dbPath, logger) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true, mode: 0o700 });
  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('synchronous = NORMAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');

  db.exec(`
    CREATE TABLE IF NOT EXISTS account_map (
      iban_fp TEXT PRIMARY KEY,
      account_id TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS statements (
      statement_id TEXT PRIMARY KEY,
      iban_fp TEXT NOT NULL,
      account_id TEXT NOT NULL,
      file_date TEXT,
      period_start TEXT,
      period_end TEXT,
      row_count INTEGER NOT NULL,
      added_count INTEGER NOT NULL DEFAULT 0,
      present_count INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL,
      imported_at TEXT NOT NULL,
      algo_version INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS imported_rows (
      row_fp TEXT PRIMARY KEY,
      imported_id TEXT NOT NULL,
      base_fp TEXT NOT NULL,
      strong_fp TEXT,
      occurrence INTEGER NOT NULL,
      account_id TEXT NOT NULL,
      txn_date TEXT NOT NULL,
      statement_id TEXT NOT NULL,
      imported_at TEXT NOT NULL,
      algo_version INTEGER NOT NULL
    );

    CREATE UNIQUE INDEX IF NOT EXISTS imported_rows_imported_id
      ON imported_rows(imported_id);
    CREATE INDEX IF NOT EXISTS imported_rows_base_fp
      ON imported_rows(base_fp);
    CREATE INDEX IF NOT EXISTS imported_rows_strong_fp
      ON imported_rows(strong_fp);
    CREATE INDEX IF NOT EXISTS imported_rows_account_date
      ON imported_rows(account_id, txn_date);
    CREATE INDEX IF NOT EXISTS statements_iban_fp
      ON statements(iban_fp);
    CREATE INDEX IF NOT EXISTS statements_account
      ON statements(account_id, imported_at);
  `);

  const stmts = {
    getAccountMap: db.prepare('SELECT iban_fp, account_id, created_at FROM account_map WHERE iban_fp = ?'),
    setAccountMap: db.prepare(`
      INSERT INTO account_map (iban_fp, account_id, created_at)
      VALUES (?, ?, ?)
      ON CONFLICT(iban_fp) DO UPDATE SET account_id = excluded.account_id
    `),
    hasImportedId: db.prepare('SELECT 1 FROM imported_rows WHERE imported_id = ? LIMIT 1'),
    hasRow: db.prepare('SELECT 1 FROM imported_rows WHERE row_fp = ? LIMIT 1'),
    hasStrong: db.prepare('SELECT 1 FROM imported_rows WHERE strong_fp = ? LIMIT 1'),
    getStatement: db.prepare('SELECT * FROM statements WHERE statement_id = ?'),
    upsertStatement: db.prepare(`
      INSERT INTO statements (
        statement_id, iban_fp, account_id, file_date, period_start, period_end,
        row_count, added_count, present_count, status, imported_at, algo_version
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(statement_id) DO UPDATE SET
        added_count = excluded.added_count,
        present_count = excluded.present_count,
        status = excluded.status,
        imported_at = excluded.imported_at,
        algo_version = excluded.algo_version
    `),
    insertRow: db.prepare(`
      INSERT OR IGNORE INTO imported_rows (
        row_fp, imported_id, base_fp, strong_fp, occurrence,
        account_id, txn_date, statement_id, imported_at, algo_version
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `),
    history: db.prepare(`
      SELECT statement_id, iban_fp, account_id, file_date, period_start, period_end,
             row_count, added_count, present_count, status, imported_at
      FROM statements
      ORDER BY imported_at DESC
      LIMIT ?
    `),
    countRows: db.prepare('SELECT COUNT(*) AS count FROM imported_rows'),
    countStatements: db.prepare('SELECT COUNT(*) AS count FROM statements'),
  };

  const recordImport = db.transaction((statement, rows) => {
    stmts.upsertStatement.run(
      statement.statementId,
      statement.ibanFp,
      statement.accountId,
      statement.fileDate || null,
      statement.periodStart || null,
      statement.periodEnd || null,
      statement.rowCount,
      statement.addedCount,
      statement.presentCount,
      statement.status,
      statement.importedAt,
      statement.algoVersion,
    );

    for (const row of rows) {
      stmts.insertRow.run(
        row.rowFp,
        row.importedId,
        row.baseFp,
        row.strongFp || null,
        row.occurrence,
        statement.accountId,
        row.date,
        statement.statementId,
        statement.importedAt,
        statement.algoVersion,
      );
    }
  });

  function getAccountMap(ibanFp) {
    return stmts.getAccountMap.get(ibanFp) || null;
  }

  function setAccountMap(ibanFp, accountId) {
    stmts.setAccountMap.run(ibanFp, accountId, new Date().toISOString());
  }

  return {
    raw: db,
    getAccountMap,
    setAccountMap,
    hasImportedId: (importedId) => Boolean(stmts.hasImportedId.get(importedId)),
    hasRow: (rowFp) => Boolean(stmts.hasRow.get(rowFp)),
    hasStrong: (strongFp) => Boolean(stmts.hasStrong.get(strongFp)),
    getStatement: (statementId) => stmts.getStatement.get(statementId) || null,
    recordImport,
    getHistory: (limit = 50) => stmts.history.all(limit),
    stats: () => ({
      statements: stmts.countStatements.get().count,
      rows: stmts.countRows.get().count,
    }),
    checkpoint() {
      try {
        db.pragma('wal_checkpoint(TRUNCATE)');
      } catch (err) {
        logger?.warn?.('SQLite checkpoint failed', err.message);
      }
    },
    close() {
      try {
        db.pragma('wal_checkpoint(TRUNCATE)');
      } catch {
        // ignore
      }
      db.close();
    },
  };
}

module.exports = { openDatabase };
