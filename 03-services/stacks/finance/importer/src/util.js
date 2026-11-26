'use strict';

const crypto = require('node:crypto');

function hmacHex(pepper, value) {
  return crypto.createHmac('sha256', pepper).update(String(value), 'utf8').digest('hex');
}

function safeEqual(a, b) {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  if (left.length !== right.length) return false;
  return crypto.timingSafeEqual(left, right);
}

function randomId(bytes = 24) {
  return crypto.randomBytes(bytes).toString('base64url');
}

function squashText(value) {
  return String(value ?? '')
    .normalize('NFKC')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function displayText(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim();
}

function maskIban(iban) {
  const clean = String(iban || '').replace(/\s+/g, '');
  if (clean.length <= 8) return '****';
  return `${clean.slice(0, 4)} **** **** ${clean.slice(-4)}`;
}

function parseDate(value, format) {
  const raw = String(value ?? '').trim();
  if (!raw) throw new Error('date is empty');

  const tokenRegex = { YYYY: '(\\d{4})', YY: '(\\d{2})', MM: '(\\d{2})', DD: '(\\d{2})' };
  const order = [];
  let pattern = '^';
  for (let i = 0; i < format.length; ) {
    let matched = false;
    for (const token of ['YYYY', 'YY', 'MM', 'DD']) {
      if (format.startsWith(token, i)) {
        pattern += tokenRegex[token];
        order.push(token);
        i += token.length;
        matched = true;
        break;
      }
    }
    if (!matched) {
      pattern += format[i].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      i += 1;
    }
  }
  pattern += '$';

  const match = raw.match(new RegExp(pattern));
  if (!match) throw new Error(`date '${raw}' does not match format ${format}`);

  const values = {};
  order.forEach((token, index) => {
    values[token] = Number(match[index + 1]);
  });

  let year = values.YYYY;
  if (year === undefined && values.YY !== undefined) {
    year = values.YY >= 70 ? 1900 + values.YY : 2000 + values.YY;
  }

  const month = values.MM;
  const day = values.DD;
  if (year === undefined || month === undefined || day === undefined) {
    throw new Error(`date format ${format} is not supported`);
  }

  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    throw new Error(`invalid date '${raw}'`);
  }

  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function shiftDate(isoDate, days) {
  const [year, month, day] = isoDate.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function parseAmount(value, options) {
  if (value === null || value === undefined) return null;
  let raw = String(value).trim();
  if (!raw) return null;

  raw = raw.replace(/\u2212/g, '-');

  let negative = false;
  if (/^\(.*\)$/.test(raw)) {
    negative = true;
    raw = raw.slice(1, -1);
  }
  if (/-\s*$/.test(raw)) {
    negative = true;
    raw = raw.replace(/-\s*$/, '');
  }

  raw = raw.replace(/[^\d.,+\-]/g, '');
  if (!raw) throw new Error(`amount '${value}' is not numeric`);

  if (options.thousandsSeparator) {
    raw = raw.split(options.thousandsSeparator).join('');
  }
  if (options.decimalSeparator && options.decimalSeparator !== '.') {
    raw = raw.replace(options.decimalSeparator, '.');
  } else if (options.decimalSeparator === '.') {
    // Keep the last dot as decimal separator if multiple separators remain.
    const parts = raw.split('.');
    if (parts.length > 2) {
      raw = `${parts.slice(0, -1).join('')}.${parts[parts.length - 1]}`;
    }
  }

  const numeric = Number(raw);
  if (!Number.isFinite(numeric)) throw new Error(`amount '${value}' is not numeric`);

  const sign = negative ? -1 : 1;
  let cents = Math.round(numeric * 10 ** options.decimalPlaces);
  cents *= sign;
  if (options.flip) cents *= -1;
  return cents;
}

function periodOf(rows) {
  if (!rows.length) return { start: null, end: null };
  let start = rows[0].date;
  let end = rows[0].date;
  for (const row of rows) {
    if (row.date < start) start = row.date;
    if (row.date > end) end = row.date;
  }
  return { start, end };
}

module.exports = {
  hmacHex,
  safeEqual,
  randomId,
  squashText,
  displayText,
  maskIban,
  parseDate,
  shiftDate,
  parseAmount,
  periodOf,
};
