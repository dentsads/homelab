'use strict';

const path = require('node:path');
const actualApi = require('@actual-app/api');

const RETRY_MS = 10_000;

class ActualClient {
  constructor(config, logger) {
    this.config = config;
    this.logger = logger;
    this.ready = false;
    this.connecting = null;
    this.retryTimer = null;
    this.lastError = null;
    this.accountsCache = { at: 0, value: null };
    this.payeesCache = { at: 0, value: null };
    this.budgetSyncId = null;
  }

  start() {
    this.connect().catch((err) => {
      this.lastError = err.message;
      this.logger.warn('Actual connection failed', { error: err.message });
      this.scheduleRetry();
    });
  }

  scheduleRetry() {
    if (this.retryTimer) return;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      if (!this.ready) this.start();
    }, RETRY_MS);
    this.retryTimer.unref?.();
  }

  async connect() {
    if (this.ready) return;
    if (this.connecting) return this.connecting;

    this.connecting = (async () => {
      const initOptions = {
        dataDir: this.config.actualCacheDir,
        serverURL: this.config.actual.serverURL,
        verbose: false,
      };
      if (this.config.actual.sessionToken) {
        initOptions.sessionToken = this.config.actual.sessionToken;
      } else {
        initOptions.password = this.config.actual.password;
      }

      try {
        try {
          await actualApi.shutdown();
        } catch {
          // Nothing was initialized yet.
        }
        await actualApi.init(initOptions);
        const syncId = await this.resolveBudgetSyncId();
        const downloadOptions = this.config.actual.e2ePassword
          ? { password: this.config.actual.e2ePassword }
          : undefined;
        await actualApi.downloadBudget(syncId, downloadOptions);
        this.budgetSyncId = syncId;
        this.ready = true;
        this.lastError = null;
        this.accountsCache = { at: 0, value: null };
        this.payeesCache = { at: 0, value: null };
        this.logger.info('Connected to Actual Budget');
      } catch (err) {
        this.ready = false;
        this.lastError = err.message;
        try {
          await actualApi.shutdown();
        } catch {
          // ignore
        }
        throw err;
      } finally {
        this.connecting = null;
      }
    })();

    return this.connecting;
  }

  async resolveBudgetSyncId() {
    const configured = String(this.config.actual.budgetSyncId || '').trim();
    if (configured && configured !== 'auto') return configured;

    const budgets = await actualApi.getBudgets();
    const remote = budgets.filter((budget) => budget.groupId);
    if (remote.length === 1) return remote[0].groupId;
    if (remote.length === 0) {
      throw new Error('No remote budgets found; set ACTUAL_BUDGET_SYNC_ID explicitly');
    }
    throw new Error(
      'Multiple remote budgets found; set ACTUAL_BUDGET_SYNC_ID explicitly',
    );
  }

  async ensureReady() {
    if (this.ready) return;
    await this.connect();
  }

  invalidate() {
    this.ready = false;
    this.scheduleRetry();
  }

  async getAccounts(force = false) {
    await this.ensureReady();
    const now = Date.now();
    if (!force && this.accountsCache.value && now - this.accountsCache.at < 10_000) {
      return this.accountsCache.value;
    }
    try {
      const accounts = await actualApi.getAccounts();
      this.accountsCache = { at: now, value: accounts };
      return accounts;
    } catch (err) {
      this.invalidate();
      throw err;
    }
  }

  async getPayees(force = false) {
    await this.ensureReady();
    const now = Date.now();
    if (!force && this.payeesCache.value && now - this.payeesCache.at < 60_000) {
      return this.payeesCache.value;
    }
    try {
      const payees = await actualApi.getPayees();
      this.payeesCache = { at: now, value: payees };
      return payees;
    } catch (err) {
      this.invalidate();
      throw err;
    }
  }

  async getTransactions(accountId, startDate, endDate) {
    await this.ensureReady();
    try {
      return await actualApi.getTransactions(accountId, startDate, endDate);
    } catch (err) {
      this.invalidate();
      throw err;
    }
  }

  async importTransactions(accountId, transactions, options = {}) {
    await this.ensureReady();
    try {
      return await actualApi.importTransactions(accountId, transactions, {
        defaultCleared: this.config.profile.defaultCleared,
        reimportDeleted: false,
        ...options,
      });
    } catch (err) {
      this.invalidate();
      throw err;
    }
  }

  async sync() {
    await this.ensureReady();
    try {
      await actualApi.sync();
      this.accountsCache = { at: 0, value: null };
      this.payeesCache = { at: 0, value: null };
    } catch (err) {
      this.invalidate();
      throw err;
    }
  }

  async shutdown() {
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    if (this.ready || this.connecting) {
      try {
        await actualApi.shutdown();
      } catch {
        // ignore
      }
    }
    this.ready = false;
  }

  status() {
    return {
      ready: this.ready,
      budgetSyncId: this.budgetSyncId,
      lastError: this.lastError,
      cacheDir: path.basename(this.config.actualCacheDir),
    };
  }
}

module.exports = { ActualClient };
