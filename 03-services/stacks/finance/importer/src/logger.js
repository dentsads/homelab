'use strict';

const LEVELS = { error: 0, warn: 1, info: 2, debug: 3 };

function createLogger(level = 'info') {
  const threshold = LEVELS[level] ?? LEVELS.info;

  function write(levelName, message, meta) {
    if ((LEVELS[levelName] ?? 99) > threshold) return;
    const entry = {
      time: new Date().toISOString(),
      level: levelName,
      message,
      ...(meta && typeof meta === 'object' ? meta : meta ? { detail: meta } : {}),
    };
    const line = JSON.stringify(entry);
    if (levelName === 'error') process.stderr.write(`${line}\n`);
    else process.stdout.write(`${line}\n`);
  }

  return {
    error: (message, meta) => write('error', message, meta),
    warn: (message, meta) => write('warn', message, meta),
    info: (message, meta) => write('info', message, meta),
    debug: (message, meta) => write('debug', message, meta),
  };
}

module.exports = { createLogger };
