'use strict';

const { squashText } = require('./util');
const {
  baseFingerprint,
  referenceFingerprint,
  rowFingerprint,
} = require('./keys');

function normalizedExisting(txn, payeesById) {
  const payeeName = txn.imported_payee || payeesById.get(txn.payee) || '';
  return {
    date: txn.date,
    amount: txn.amount,
    payeeNorm: squashText(payeeName),
    memoNorm: squashText(txn.notes || ''),
    importedId: txn.imported_id || null,
  };
}

async function buildAccountContext({ actual, accountId, startDate, endDate, pepper }) {
  const [transactions, payees] = await Promise.all([
    actual.getTransactions(accountId, startDate, endDate),
    actual.getPayees(),
  ]);
  const payeesById = new Map(payees.map((payee) => [payee.id, payee.name]));

  const importedIds = new Set();
  const baseCounts = new Map();

  for (const txn of transactions) {
    const normalized = normalizedExisting(txn, payeesById);
    if (normalized.importedId) importedIds.add(normalized.importedId);

    const baseFp = baseFingerprint(pepper, accountId, normalized);
    baseCounts.set(baseFp, (baseCounts.get(baseFp) || 0) + 1);
  }

  return {
    importedIds,
    baseCounts,
    existingTransactions: transactions.length,
  };
}

function planFileRows({ rows, accountId, pepper, db, context }) {
  const newRows = [];
  let alreadyPresent = 0;

  const referenceRows = [];
  const plainRows = [];

  for (const row of rows) {
    const strongFp = referenceFingerprint(pepper, accountId, row.reference);
    if (strongFp) {
      referenceRows.push({ row, strongFp });
    } else {
      plainRows.push(row);
    }
  }

  // Rows with a bank reference are exact-identified by that reference.
  for (const { row, strongFp } of referenceRows) {
    if (db.hasImportedId(strongFp) || context.importedIds.has(strongFp)) {
      alreadyPresent += 1;
      continue;
    }
    const baseFp = baseFingerprint(pepper, accountId, row);
    const planned = {
      ...row,
      baseFp,
      strongFp,
      rowFp: rowFingerprint(pepper, strongFp, 1),
      importedId: strongFp,
      occurrence: 1,
    };
    newRows.push(planned);
    context.importedIds.add(strongFp);
  }

  // Rows without a reference are matched as a multiset per base fingerprint.
  const groups = new Map();
  for (const row of plainRows) {
    const baseFp = baseFingerprint(pepper, accountId, row);
    if (!groups.has(baseFp)) groups.set(baseFp, []);
    groups.get(baseFp).push(row);
  }

  for (const [baseFp, group] of groups) {
    const knownCount = context.baseCounts.get(baseFp) || 0;
    const fileCount = group.length;
    const alreadyForBase = Math.min(knownCount, fileCount);

    for (let index = 0; index < fileCount; index += 1) {
      const row = group[index];
      if (index < alreadyForBase) {
        alreadyPresent += 1;
        continue;
      }

      const occurrence = knownCount + (index - alreadyForBase) + 1;
      const rowFp = rowFingerprint(pepper, baseFp, occurrence);
      const importedId = rowFp;

      if (db.hasImportedId(importedId) || context.importedIds.has(importedId)) {
        alreadyPresent += 1;
        continue;
      }

      const planned = {
        ...row,
        baseFp,
        strongFp: null,
        rowFp,
        importedId,
        occurrence,
      };
      newRows.push(planned);
      context.importedIds.add(importedId);
    }

    context.baseCounts.set(baseFp, Math.max(knownCount, fileCount));
  }

  // New reference rows become known occurrences for subsequent files.
  for (const row of newRows) {
    if (row.strongFp) {
      context.baseCounts.set(row.baseFp, (context.baseCounts.get(row.baseFp) || 0) + 1);
    }
  }

  return { newRows, alreadyPresent };
}

function transactionPayload(row) {
  return {
    date: row.date,
    amount: row.amount,
    payee_name: row.payee,
    imported_payee: row.payee,
    notes: row.memo || undefined,
    imported_id: row.importedId,
    cleared: row.cleared !== false,
  };
}

function dedupeByImportedId(rows) {
  const seen = new Set();
  const unique = [];
  let duplicates = 0;
  for (const row of rows) {
    if (seen.has(row.importedId)) {
      duplicates += 1;
      continue;
    }
    seen.add(row.importedId);
    unique.push(row);
  }
  return { unique, duplicates };
}

module.exports = {
  buildAccountContext,
  planFileRows,
  transactionPayload,
  dedupeByImportedId,
};
