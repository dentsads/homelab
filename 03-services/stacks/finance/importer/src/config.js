'use strict';

const fs = require('node:fs');
const path = require('node:path');

const APP_ROOT = path.resolve(__dirname, '..');

function readJson(file) {
  const raw = fs.readFileSync(file, 'utf8');
  try {
    return JSON.parse(raw);
  } catch (err) {
    throw new Error(`Invalid JSON in ${file}: ${err.message}`);
  }
}

function requireEnv(name) {
  const value = process.env[name];
  if (!value || !value.trim()) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

function loadProfile(file) {
  const profile = readJson(file);

  const regexSources = profile.filenameRegexes
    || (profile.filenameRegex ? [profile.filenameRegex] : []);
  if (!regexSources.length) {
    throw new Error('Bank profile must define filenameRegex or filenameRegexes');
  }

  let filenameRegexes;
  try {
    filenameRegexes = regexSources.map((source) => new RegExp(source));
  } catch (err) {
    throw new Error(`Invalid filenameRegex in bank profile: ${err.message}`);
  }

  const columns = profile.columns || {};
  if (!columns.date) throw new Error('Bank profile must define columns.date');
  if (!columns.amount && !(columns.debit && columns.credit)) {
    throw new Error('Bank profile must define columns.amount or columns.debit + columns.credit');
  }

  const amount = profile.amount || {};
  const amountMode = columns.debit && columns.credit ? 'debit_credit' : 'single';

  return {
    ...profile,
    amountMode,
    filenameRegex: filenameRegexes[0],
    filenameRegexes,
    preambleLines: Number.isInteger(profile.preambleLines) ? profile.preambleLines : 13,
    footerLines: Number.isInteger(profile.footerLines) ? profile.footerLines : 0,
    delimiter: profile.delimiter || ';',
    encoding: profile.encoding || 'utf8',
    header: profile.header !== false,
    columns,
    dateFormat: profile.dateFormat || 'YYYY-MM-DD',
    amount: {
      decimalSeparator: amount.decimalSeparator || ',',
      thousandsSeparator: amount.thousandsSeparator === undefined ? '.' : amount.thousandsSeparator,
      flip: amount.flip === true,
      decimalPlaces: Number.isInteger(amount.decimalPlaces) ? amount.decimalPlaces : 2,
    },
    defaultCleared: profile.defaultCleared !== false,
    currency: profile.currency || null,
    requireCurrencyMatch: profile.requireCurrencyMatch === true,
  };
}

function loadConfig() {
  const dataDir = process.env.DATA_DIR || '/state';
  const profilePath = path.resolve(
    APP_ROOT,
    process.env.BANK_PROFILE_PATH || 'config/bank-profile.json',
  );

  const config = {
    appRoot: APP_ROOT,
    dataDir,
    dbPath: path.join(dataDir, 'ledger.sqlite'),
    // Keep the downloaded Actual budget out of the backed-up ledger volume.
    actualCacheDir: process.env.ACTUAL_CACHE_DIR || '/tmp/actual-cache',
    port: Number(process.env.PORT || 8088),
    host: process.env.HOST || '0.0.0.0',
    logLevel: process.env.LOG_LEVEL || 'info',
    cookieSecure: process.env.COOKIE_SECURE === 'true',
    maxUploadBytes: Number(process.env.MAX_UPLOAD_BYTES || 15 * 1024 * 1024),
    maxUploadFiles: Number(process.env.MAX_UPLOAD_FILES || 50),
    maxTotalUploadBytes: Number(process.env.MAX_TOTAL_UPLOAD_BYTES || 40 * 1024 * 1024),
    sessionTtlMs: Number(process.env.SESSION_TTL_MS || 12 * 60 * 60 * 1000),
    previewTtlMs: Number(process.env.PREVIEW_TTL_MS || 30 * 60 * 1000),
    actual: {
      serverURL: process.env.ACTUAL_SERVER_URL || 'http://actual_server:5006',
      budgetSyncId: requireEnv('ACTUAL_BUDGET_SYNC_ID'),
      password: process.env.ACTUAL_SERVER_PASSWORD || null,
      sessionToken: process.env.ACTUAL_SESSION_TOKEN || null,
      e2ePassword: process.env.ACTUAL_E2E_PASSWORD || null,
    },
    security: {
      hmacPepper: requireEnv('HMAC_PEPPER'),
      sessionSecret: requireEnv('SESSION_SECRET'),
      appPassword: process.env.APP_PASSWORD || null,
      appPasswordHash: process.env.APP_PASSWORD_HASH || null,
    },
    profile: loadProfile(profilePath),
    profilePath,
  };

  if (!config.actual.password && !config.actual.sessionToken) {
    throw new Error('Set ACTUAL_SERVER_PASSWORD or ACTUAL_SESSION_TOKEN');
  }
  if (!config.security.appPassword && !config.security.appPasswordHash) {
    throw new Error('Set APP_PASSWORD or APP_PASSWORD_HASH');
  }

  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  fs.mkdirSync(config.actualCacheDir, { recursive: true, mode: 0o700 });

  return config;
}

module.exports = { loadConfig, loadProfile, APP_ROOT };
