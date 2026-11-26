'use strict';

const { parse } = require('csv-parse/sync');
const {
  displayText,
  maskIban,
  parseAmount,
  parseDate,
  periodOf,
  squashText,
} = require('./util');

function decodeBuffer(buffer, encoding) {
  const normalized = String(encoding || 'utf8').toLowerCase().replace(/_/g, '-');
  if (normalized === 'latin1' || normalized === 'iso-8859-1' || normalized === 'windows-1252') {
    return buffer.toString('latin1');
  }
  return buffer.toString('utf8');
}

function parseFilenameDate(value, format) {
  if (!value) return null;
  const raw = String(value).trim();
  if (format) {
    const formats = Array.isArray(format) ? format : [format];
    for (const candidate of formats) {
      try {
        return parseDate(raw, candidate);
      } catch {
        // try the next format
      }
    }
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
  if (/^\d{8}$/.test(raw)) return `${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6, 8)}`;
  if (/^\d{2}\.\d{2}\.\d{4}$/.test(raw)) {
    return parseDate(raw, 'DD.MM.YYYY');
  }
  if (/^\d{2}\/\d{2}\/\d{4}$/.test(raw)) {
    return parseDate(raw, 'DD/MM/YYYY');
  }
  return null;
}

function parseFilename(filename, profile) {
  const regexes = profile.filenameRegexes || [profile.filenameRegex];
  let match = null;
  for (const regex of regexes) {
    match = String(filename || '').match(regex);
    if (match) break;
  }
  if (!match) {
    throw new Error('Filename does not match the configured bank statement pattern');
  }

  const groups = match.groups || {};
  const iban = groups.iban || match[1];
  const rawDate = groups.date || match[2] || null;

  if (!iban) throw new Error('Filename does not contain an IBAN');

  return {
    iban: String(iban).replace(/\s+/g, '').toUpperCase(),
    fileDate: parseFilenameDate(rawDate, profile.filenameDateFormat),
  };
}

function fieldValue(record, columns, header, key) {
  const column = columns[key];
  if (column === undefined || column === null) return undefined;

  const candidates = Array.isArray(column) ? column : [column];
  const recordKeys = header ? Object.keys(record) : [];

  for (const candidate of candidates) {
    if (header) {
      if (typeof candidate === 'string') {
        if (Object.prototype.hasOwnProperty.call(record, candidate)) {
          return record[candidate];
        }
        const normalized = candidate.trim().toLowerCase();
        const matchedKey = recordKeys.find(
          (recordKey) => recordKey.trim().toLowerCase() === normalized,
        );
        if (matchedKey) return record[matchedKey];
      } else if (typeof candidate === 'number') {
        return Object.values(record)[candidate];
      }
    } else if (typeof candidate === 'number') {
      return record[candidate];
    }
  }

  return undefined;
}

function parseStatement(buffer, filename, profile) {
  const text = decodeBuffer(buffer, profile.encoding).replace(/^\uFEFF/, '');
  const lines = text.split(/\r\n|\n|\r/);
  let totalLines = lines.length;
  while (totalLines > 0 && !lines[totalLines - 1].trim()) totalLines -= 1;
  const fromLine = profile.preambleLines + 1;
  const toLine = profile.footerLines > 0 ? Math.max(fromLine, totalLines - profile.footerLines) : undefined;

  const parserOptions = {
    delimiter: profile.delimiter,
    from_line: fromLine,
    to_line: toLine,
    columns: profile.header ? true : false,
    bom: true,
    trim: true,
    skip_empty_lines: true,
    relax_column_count: true,
    relax_quotes: true,
  };

  let records;
  try {
    records = parse(text, parserOptions);
  } catch (err) {
    throw new Error(`Could not parse CSV: ${err.message}`);
  }

  if (!records.length) throw new Error('No data rows found after the configured preamble');

  const header = profile.header;
  const rows = [];

  records.forEach((record, index) => {
    const rowNumber = index + 1;
    let date;
    let amount;

    const rawDate = fieldValue(record, profile.columns, header, 'date');
    const dateFormats = Array.isArray(profile.dateFormat) ? profile.dateFormat : [profile.dateFormat];
    let dateError = null;
    for (const format of dateFormats) {
      try {
        date = parseDate(rawDate, format);
        dateError = null;
        break;
      } catch (err) {
        dateError = err;
      }
    }
    if (dateError) throw new Error(`Row ${rowNumber}: ${dateError.message}`);

    try {
      if (profile.amountMode === 'debit_credit') {
        const debit = parseAmount(
          fieldValue(record, profile.columns, header, 'debit'),
          profile.amount,
        );
        const credit = parseAmount(
          fieldValue(record, profile.columns, header, 'credit'),
          profile.amount,
        );
        amount = debit === null && credit === null ? null : (credit || 0) - (debit || 0);
      } else {
        amount = parseAmount(fieldValue(record, profile.columns, header, 'amount'), profile.amount);
      }
    } catch (err) {
      throw new Error(`Row ${rowNumber}: ${err.message}`);
    }

    if (amount === null || amount === undefined) {
      throw new Error(`Row ${rowNumber}: amount is empty`);
    }

    const payee = displayText(fieldValue(record, profile.columns, header, 'payee'));
    const memo = displayText(fieldValue(record, profile.columns, header, 'memo'));
    const reference = displayText(fieldValue(record, profile.columns, header, 'reference'));
    const currency = displayText(fieldValue(record, profile.columns, header, 'currency'));

    if (
      profile.requireCurrencyMatch &&
      profile.currency &&
      currency &&
      currency.toUpperCase() !== profile.currency.toUpperCase()
    ) {
      throw new Error(`Row ${rowNumber}: unexpected currency`);
    }

    const payeeText = payee || memo || '(unknown)';

    rows.push({
      rowNumber,
      date,
      amount,
      currency: currency || profile.currency || null,
      payee: payeeText,
      memo,
      reference,
      payeeNorm: squashText(payeeText),
      memoNorm: squashText(memo),
    });
  });

  const { iban, fileDate } = parseFilename(filename, profile);
  const period = periodOf(rows);

  return {
    fileName: filename,
    iban,
    ibanMasked: maskIban(iban),
    fileDate,
    periodStart: period.start,
    periodEnd: period.end,
    rows,
    rowCount: rows.length,
  };
}

module.exports = { parseStatement, parseFilename, parseFilenameDate };
