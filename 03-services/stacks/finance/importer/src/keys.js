'use strict';

const { hmacHex } = require('./util');

const ALGO_VERSION = 1;

function normalizeIban(iban) {
  return String(iban || '').replace(/\s+/g, '').toUpperCase();
}

function ibanFingerprint(pepper, iban) {
  return hmacHex(pepper, `iban:${normalizeIban(iban)}`);
}

function normalizedRow(row) {
  return {
    date: row.date,
    amount: row.amount,
    payee: row.payeeNorm || '',
    memo: row.memoNorm || '',
  };
}

function baseFingerprint(pepper, accountId, row) {
  const n = normalizedRow(row);
  return hmacHex(
    pepper,
    ['base', accountId, n.date, n.amount, n.payee, n.memo].join('\u0001'),
  );
}

function referenceFingerprint(pepper, accountId, reference) {
  const ref = String(reference || '').trim().toUpperCase().replace(/\s+/g, '');
  if (!ref) return null;
  return hmacHex(pepper, ['ref', accountId, ref].join('\u0001'));
}

function rowFingerprint(pepper, baseFp, occurrence) {
  return hmacHex(pepper, ['row', baseFp, occurrence].join('\u0001'));
}

function statementFingerprint(pepper, accountId, ibanFp, rows) {
  const canonical = rows
    .map((row) => {
      const n = normalizedRow(row);
      return [n.date, n.amount, n.payee, n.memo].join('\u001f');
    })
    .join('\u001e');
  return hmacHex(pepper, ['statement', accountId, ibanFp, canonical].join('\u0001'));
}

function buildRowKeys(pepper, accountId, row, occurrence) {
  const baseFp = baseFingerprint(pepper, accountId, row);
  const strongFp = referenceFingerprint(pepper, accountId, row.reference);
  const rowFp = rowFingerprint(pepper, baseFp, occurrence);
  const importedId = strongFp || rowFp;
  return { baseFp, strongFp, rowFp, importedId };
}

module.exports = {
  ALGO_VERSION,
  normalizeIban,
  ibanFingerprint,
  baseFingerprint,
  referenceFingerprint,
  rowFingerprint,
  statementFingerprint,
  buildRowKeys,
};
