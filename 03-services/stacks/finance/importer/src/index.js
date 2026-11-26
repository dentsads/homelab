'use strict';

const { loadConfig } = require('./config');
const { createLogger } = require('./logger');
const { openDatabase } = require('./db');
const { ActualClient } = require('./actual-client');
const { buildServer } = require('./server');

async function main() {
  let config;
  try {
    config = loadConfig();
  } catch (err) {
    process.stderr.write(`Configuration error: ${err.message}\n`);
    process.exit(1);
  }

  const logger = createLogger(config.logLevel);
  const db = openDatabase(config.dbPath, logger);
  const actual = new ActualClient(config, logger);
  actual.start();

  const app = await buildServer({ config, db, actual, logger });

  await app.listen({ port: config.port, host: config.host });
  logger.info('Bank importer listening', {
    port: config.port,
    host: config.host,
    profile: config.profilePath,
  });

  let shuttingDown = false;

  async function shutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info('Shutting down', { signal });
    const timeout = setTimeout(() => {
      logger.error('Forced shutdown after timeout');
      process.exit(1);
    }, 15_000);
    timeout.unref?.();
    try {
      await app.close();
      await actual.shutdown();
      db.close();
    } catch (err) {
      logger.error('Shutdown failed', { error: err.message });
    }
    clearTimeout(timeout);
    process.exit(0);
  }

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('unhandledRejection', (err) => {
    logger.error('Unhandled rejection', { error: err?.message || String(err) });
  });
}

main().catch((err) => {
  process.stderr.write(`Fatal startup error: ${err.stack || err.message}\n`);
  process.exit(1);
});
