'use strict';

const { hashPassword } = require('./auth');

const password = process.argv[2];
if (!password) {
  process.stderr.write('Usage: npm run hash-password -- "your-password"\n');
  process.exit(1);
}

process.stdout.write(`${hashPassword(password)}\n`);
