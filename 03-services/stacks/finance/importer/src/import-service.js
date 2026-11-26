'use strict';

const { parseStatement } = require('./csv');
const { ibanFingerprint, statementFingerprint, ALGO_VERSION } = require('./keys');
const { shiftDate } = require('./util');
const { buildAccountContext, planFileRows, transactionPayload, dedupeByImportedId } = require('./dedupe');

function chunk(array, size) {
  const chunks = [];
  for (let i = 0; i < array.length; i += size) chunks.push(array.slice(i, i + size));
  return chunks;
}

function resolveFileAccount(file, db) {
  const mapping = db.getAccountMap(file.ibanFp);
  return mapping ? mapping.account_id : null;
}

function groupByAccount(files) {
  const groups = new Map();
  for (const file of files) {
    if (!file.accountId) continue;
    if (!groups.has(file.accountId)) groups.set(file.accountId, []);
    groups.get(file.accountId).push(file);
  }
  return groups;
}

async function buildPreview({ files, db, actual, pepper, profile }) {
  await actual.sync();
  const accounts = await actual.getAccounts(true);
  const accountById = new Map(accounts.map((account) => [account.id, account]));
  const groups = groupByAccount(files);
  const resultByFile = new Map();

  for (const [accountId, accountFiles] of groups) {
    if (!accountById.has(accountId)) {
      for (const file of accountFiles) {
        resultByFile.set(file.fileId, {
          fileId: file.fileId,
          fileName: file.fileName,
          ibanFp: file.ibanFp,
          ibanMasked: file.ibanMasked,
          fileDate: file.fileDate,
          periodStart: file.periodStart,
          periodEnd: file.periodEnd,
          rowCount: file.rowCount,
          newCount: 0,
          alreadyPresent: 0,
          statementAlreadyImported: false,
          error: `Mapped Actual account no longer exists`,
          newRows: [],
        });
      }
      continue;
    }

    const starts = accountFiles.map((file) => file.periodStart).filter(Boolean).sort();
    const ends = accountFiles.map((file) => file.periodEnd).filter(Boolean).sort();
    const windowStart = shiftDate(starts[0], -14);
    const windowEnd = shiftDate(ends[ends.length - 1], 14);

    const context = await buildAccountContext({
      actual,
      accountId,
      startDate: windowStart,
      endDate: windowEnd,
      pepper,
    });

    const ordered = [...accountFiles].sort((a, b) => {
      const left = a.fileDate || a.periodStart || '';
      const right = b.fileDate || b.periodStart || '';
      if (left !== right) return left.localeCompare(right);
      return a.fileName.localeCompare(b.fileName);
    });

    for (const file of ordered) {
      const { newRows, alreadyPresent } = planFileRows({
        rows: file.rows,
        accountId,
        pepper,
        db,
        context,
      });

      const statementId = statementFingerprint(pepper, accountId, file.ibanFp, file.rows);
      const existingStatement = db.getStatement(statementId);

      resultByFile.set(file.fileId, {
        fileId: file.fileId,
        fileName: file.fileName,
        ibanFp: file.ibanFp,
        ibanMasked: file.ibanMasked,
        accountId,
        accountName: accountById.get(accountId)?.name || null,
        fileDate: file.fileDate,
        periodStart: file.periodStart,
        periodEnd: file.periodEnd,
        rowCount: file.rowCount,
        newCount: newRows.length,
        alreadyPresent,
        statementAlreadyImported: Boolean(existingStatement && existingStatement.status === 'imported'),
        error: null,
        newRows,
        statementId,
      });
    }
  }

  for (const file of files) {
    if (file.accountId) continue;
    if (file.error) {
      resultByFile.set(file.fileId, {
        fileId: file.fileId,
        fileName: file.fileName,
        ibanFp: file.ibanFp,
        ibanMasked: file.ibanMasked,
        accountId: null,
        accountName: null,
        fileDate: file.fileDate,
        periodStart: file.periodStart,
        periodEnd: file.periodEnd,
        rowCount: file.rowCount,
        newCount: 0,
        alreadyPresent: 0,
        statementAlreadyImported: false,
        needsAccount: false,
        error: file.error,
        newRows: [],
      });
      continue;
    }
    resultByFile.set(file.fileId, {
      fileId: file.fileId,
      fileName: file.fileName,
      ibanFp: file.ibanFp,
      ibanMasked: file.ibanMasked,
      accountId: null,
      accountName: null,
      fileDate: file.fileDate,
      periodStart: file.periodStart,
      periodEnd: file.periodEnd,
      rowCount: file.rowCount,
      newCount: null,
      alreadyPresent: null,
      statementAlreadyImported: false,
      needsAccount: true,
      error: null,
      newRows: [],
    });
  }

  return {
    accounts: accounts
      .filter((account) => !account.closed)
      .map((account) => ({ id: account.id, name: account.name })),
    files: files.map((file) => resultByFile.get(file.fileId)).filter(Boolean),
  };
}

async function importFiles({ files, db, actual, pepper, profile, mappings }) {
  if (mappings) {
    for (const [ibanFp, accountId] of Object.entries(mappings)) {
      if (ibanFp && accountId) db.setAccountMap(ibanFp, accountId);
    }
  }
  for (const file of files) {
    if (file.error) continue;
    const mapped = mappings && file.ibanFp ? mappings[file.ibanFp] : null;
    file.accountId = mapped || file.accountId || resolveFileAccount(file, db);
  }

  const preview = await buildPreview({ files, db, actual, pepper, profile });
  const results = [];

  for (const item of preview.files) {
    if (item.error) {
      results.push({ ...item, status: 'error' });
      continue;
    }
    if (!item.accountId) {
      results.push({ ...item, status: 'needs_account' });
      continue;
    }

    const { unique, duplicates } = dedupeByImportedId(item.newRows);
    if (duplicates > 0) {
      // This should be extremely rare; batch duplicates are also rejected by Actual.
      item.alreadyPresent += duplicates;
    }

    let added = [];
    let updated = [];

    try {
      if (unique.length > 0) {
        for (const part of chunk(unique, 500)) {
          const response = await actual.importTransactions(
            item.accountId,
            part.map((row) => transactionPayload({ ...row, cleared: profile.defaultCleared })),
            { dryRun: false, reimportDeleted: false },
          );
          if (response.errors && response.errors.length > 0) {
            throw new Error(response.errors.map((error) => error.message).join('; '));
          }
          added = added.concat(response.added || []);
          updated = updated.concat(response.updated || []);
        }
        await actual.sync();
      }

      db.recordImport(
        {
          statementId: item.statementId,
          ibanFp: files.find((file) => file.fileId === item.fileId).ibanFp,
          accountId: item.accountId,
          fileDate: item.fileDate || null,
          periodStart: item.periodStart,
          periodEnd: item.periodEnd,
          rowCount: item.rowCount,
          addedCount: added.length,
          presentCount: item.alreadyPresent,
          status: unique.length > 0 ? 'imported' : 'already_present',
          importedAt: new Date().toISOString(),
          algoVersion: ALGO_VERSION,
        },
        unique,
      );
      db.checkpoint?.();

      results.push({
        fileId: item.fileId,
        fileName: item.fileName,
        ibanMasked: item.ibanMasked,
        accountId: item.accountId,
        accountName: item.accountName,
        rowCount: item.rowCount,
        added: added.length,
        updated: updated.length,
        alreadyPresent: item.alreadyPresent,
        status: unique.length > 0 ? 'imported' : 'already_present',
        error: null,
      });
    } catch (err) {
      results.push({
        fileId: item.fileId,
        fileName: item.fileName,
        ibanMasked: item.ibanMasked,
        accountId: item.accountId,
        accountName: item.accountName,
        rowCount: item.rowCount,
        added: 0,
        updated: 0,
        alreadyPresent: item.alreadyPresent,
        status: 'error',
        error: err.message,
      });
    }
  }

  return { results, accounts: preview.accounts };
}

function parseUploadedFiles(uploaded, profile, pepper) {
  return uploaded.map(({ fileName, buffer }) => {
    const fileId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    try {
      const parsed = parseStatement(buffer, fileName, profile);
      return {
        fileId,
        fileName: parsed.fileName,
        ibanFp: ibanFingerprint(pepper, parsed.iban),
        ibanMasked: parsed.ibanMasked,
        fileDate: parsed.fileDate,
        periodStart: parsed.periodStart,
        periodEnd: parsed.periodEnd,
        rowCount: parsed.rowCount,
        rows: parsed.rows,
        accountId: null,
        error: null,
      };
    } catch (err) {
      return {
        fileId,
        fileName,
        ibanMasked: null,
        fileDate: null,
        periodStart: null,
        periodEnd: null,
        rowCount: 0,
        rows: [],
        accountId: null,
        error: err.message,
      };
    }
  });
}

module.exports = {
  buildPreview,
  importFiles,
  parseUploadedFiles,
  resolveFileAccount,
};
