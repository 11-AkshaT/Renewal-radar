const fs = require("fs");
const path = require("path");
const { DatabaseSync } = require("node:sqlite");
const { dayDiffFromToday } = require("../lib/date");

function createSubscriptionStore({ dbPath }) {
  const dataDir = path.dirname(dbPath);
  let db = null;
  let dbStatements = null;
  let subscriptions = [];

  function createOpsTables() {
    db.exec(`
      CREATE TABLE IF NOT EXISTS sync_runs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        owner_key TEXT NOT NULL,
        run_type TEXT NOT NULL,
        status TEXT NOT NULL,
        scanned INTEGER NOT NULL DEFAULT 0,
        detected INTEGER NOT NULL DEFAULT 0,
        saved INTEGER NOT NULL DEFAULT 0,
        error TEXT,
        started_at TEXT NOT NULL,
        finished_at TEXT
      );

      CREATE TABLE IF NOT EXISTS reminder_deliveries (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        owner_key TEXT NOT NULL,
        recipient_email TEXT NOT NULL,
        reminder_type TEXT NOT NULL,
        scheduled_for TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        attempt_count INTEGER NOT NULL DEFAULT 0,
        provider_message_id TEXT,
        last_error TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        sent_at TEXT,
        UNIQUE(owner_key, reminder_type, scheduled_for)
      );

      CREATE INDEX IF NOT EXISTS idx_reminder_status_sched
      ON reminder_deliveries(status, scheduled_for);
    `);
  }

  function createSubscriptionsTable() {
    db.exec(`
      CREATE TABLE IF NOT EXISTS subscriptions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        created_at TEXT NOT NULL,
        owner_key TEXT NOT NULL,
        vendor TEXT NOT NULL,
        subject TEXT NOT NULL,
        from_email TEXT NOT NULL,
        source_date TEXT,
        renewal_date TEXT,
        amount REAL,
        currency TEXT,
        frequency TEXT NOT NULL,
        is_trial INTEGER NOT NULL DEFAULT 0,
        cancel_url TEXT,
        is_likely_renewal INTEGER NOT NULL DEFAULT 1,
        confidence INTEGER NOT NULL DEFAULT 0,
        amount_inferred INTEGER NOT NULL DEFAULT 0,
        UNIQUE(owner_key, vendor, subject, renewal_date, amount, currency)
      );
    `);
  }

  function getExistingSubscriptionTableInfo() {
    const tableMeta = db
      .prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='subscriptions'")
      .get();

    if (!tableMeta?.sql) return null;

    const columns = db.prepare("PRAGMA table_info(subscriptions)").all();
    return {
      sql: tableMeta.sql,
      hasOwnerKeyColumn: columns.some((col) => col.name === "owner_key"),
      hasOwnerKeyUniqueConstraint: /UNIQUE\s*\(\s*owner_key\s*,/i.test(tableMeta.sql),
    };
  }

  function migrateSubscriptionsTableIfNeeded() {
    const info = getExistingSubscriptionTableInfo();
    if (!info) {
      createSubscriptionsTable();
      return;
    }

    if (info.hasOwnerKeyColumn && info.hasOwnerKeyUniqueConstraint) {
      return;
    }

    const legacyName = `subscriptions_legacy_${Date.now()}`;
    db.exec(`ALTER TABLE subscriptions RENAME TO "${legacyName}"`);

    createSubscriptionsTable();

    const ownerKeySelect = info.hasOwnerKeyColumn ? "owner_key" : "'__legacy__'";
    db.exec(`
      INSERT INTO subscriptions (
        id, created_at, owner_key, vendor, subject, from_email, source_date, renewal_date,
        amount, currency, frequency, is_trial, cancel_url, is_likely_renewal,
        confidence, amount_inferred
      )
      SELECT
        id, created_at, ${ownerKeySelect}, vendor, subject, from_email, source_date, renewal_date,
        amount, currency, frequency, is_trial, cancel_url, is_likely_renewal,
        confidence, amount_inferred
      FROM "${legacyName}"
    `);

    db.exec(`DROP TABLE "${legacyName}"`);
  }

  function loadInMemoryRecords() {
    const rows = dbStatements.listSubscriptions.all();
    subscriptions = rows.map((row) => ({
      id: row.id,
      createdAt: row.created_at,
      ownerKey: row.owner_key,
      vendor: row.vendor,
      subject: row.subject,
      from: row.from_email,
      sourceDate: row.source_date,
      renewalDate: row.renewal_date,
      daysUntil: dayDiffFromToday(row.renewal_date),
      amount: typeof row.amount === "number" ? Number(row.amount.toFixed(2)) : null,
      currency: row.currency,
      frequency: row.frequency || "unknown",
      isTrial: Boolean(row.is_trial),
      cancelUrl: row.cancel_url,
      isLikelyRenewal: Boolean(row.is_likely_renewal),
      confidence: Number(row.confidence || 0),
      amountInferred: Boolean(row.amount_inferred),
    }));
  }

  function initialize() {
    fs.mkdirSync(dataDir, { recursive: true });
    db = new DatabaseSync(dbPath);

    db.exec(`PRAGMA journal_mode = WAL;`);
    createSubscriptionsTable();
    migrateSubscriptionsTableIfNeeded();
    createOpsTables();

    dbStatements = {
      insertSubscription: db.prepare(`
        INSERT INTO subscriptions (
          created_at, owner_key, vendor, subject, from_email, source_date, renewal_date,
          amount, currency, frequency, is_trial, cancel_url, is_likely_renewal,
          confidence, amount_inferred
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `),
      listSubscriptions: db.prepare(`
        SELECT
          id, created_at, owner_key, vendor, subject, from_email, source_date, renewal_date,
          amount, currency, frequency, is_trial, cancel_url, is_likely_renewal,
          confidence, amount_inferred
        FROM subscriptions
        ORDER BY id ASC
      `),
      startSyncRun: db.prepare(`
        INSERT INTO sync_runs (
          owner_key, run_type, status, started_at
        ) VALUES (?, ?, 'running', ?)
      `),
      finishSyncRun: db.prepare(`
        UPDATE sync_runs
        SET status = ?, scanned = ?, detected = ?, saved = ?, error = ?, finished_at = ?
        WHERE id = ?
      `),
      upsertReminderDelivery: db.prepare(`
        INSERT INTO reminder_deliveries (
          owner_key, recipient_email, reminder_type, scheduled_for, payload_json,
          status, attempt_count, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, 'pending', 0, ?, ?)
        ON CONFLICT(owner_key, reminder_type, scheduled_for) DO UPDATE SET
          recipient_email = excluded.recipient_email,
          payload_json = excluded.payload_json,
          updated_at = excluded.updated_at
        RETURNING
          id, owner_key, recipient_email, reminder_type, scheduled_for, payload_json,
          status, attempt_count, provider_message_id, last_error, created_at, updated_at, sent_at
      `),
      listPendingReminders: db.prepare(`
        SELECT
          id, owner_key, recipient_email, reminder_type, scheduled_for, payload_json,
          status, attempt_count, provider_message_id, last_error, created_at, updated_at, sent_at
        FROM reminder_deliveries
        WHERE scheduled_for <= ? AND status IN ('pending', 'failed') AND attempt_count < ?
        ORDER BY scheduled_for ASC, id ASC
        LIMIT ?
      `),
      markReminderAttempt: db.prepare(`
        UPDATE reminder_deliveries
        SET
          status = ?,
          attempt_count = attempt_count + 1,
          provider_message_id = ?,
          last_error = ?,
          updated_at = ?,
          sent_at = CASE WHEN ? = 'sent' THEN ? ELSE sent_at END
        WHERE id = ?
      `),
      deleteOwnerSubscriptions: db.prepare(`
        DELETE FROM subscriptions
        WHERE owner_key = ?
      `),
      deleteOwnerSyncRuns: db.prepare(`
        DELETE FROM sync_runs
        WHERE owner_key = ?
      `),
      deleteOwnerReminderDeliveries: db.prepare(`
        DELETE FROM reminder_deliveries
        WHERE owner_key = ?
      `),
    };

    loadInMemoryRecords();
  }

  function withFreshDaysUntil(item) {
    return {
      ...item,
      daysUntil: dayDiffFromToday(item.renewalDate),
    };
  }

  function getRecordsForOwner(ownerKey) {
    return subscriptions.filter((item) => item.ownerKey === ownerKey);
  }

  function isDuplicate(ownerKey, candidate) {
    return getRecordsForOwner(ownerKey).some(
      (existing) =>
        existing.vendor === candidate.vendor &&
        existing.renewalDate === candidate.renewalDate &&
        existing.amount === candidate.amount &&
        existing.currency === candidate.currency &&
        existing.subject === candidate.subject,
    );
  }

  function saveDetection(ownerKey, detection) {
    const effectiveOwnerKey = ownerKey || "__legacy__";
    const createdAt = new Date().toISOString();
    const payload = {
      ownerKey: effectiveOwnerKey,
      vendor: detection.vendor,
      subject: detection.subject || "",
      from: detection.from || "",
      sourceDate: detection.sourceDate || null,
      renewalDate: detection.renewalDate || null,
      amount: typeof detection.amount === "number" ? Number(detection.amount.toFixed(2)) : null,
      currency: detection.currency || null,
      frequency: detection.frequency || "unknown",
      isTrial: Boolean(detection.isTrial),
      cancelUrl: detection.cancelUrl || null,
      isLikelyRenewal: Boolean(detection.isLikelyRenewal),
      confidence: Number(detection.confidence || 0),
      amountInferred: Boolean(detection.amountInferred),
    };

    let insertedId = null;
    try {
      const result = dbStatements.insertSubscription.run(
        createdAt,
        payload.ownerKey,
        payload.vendor,
        payload.subject,
        payload.from,
        payload.sourceDate,
        payload.renewalDate,
        payload.amount,
        payload.currency,
        payload.frequency,
        payload.isTrial ? 1 : 0,
        payload.cancelUrl,
        payload.isLikelyRenewal ? 1 : 0,
        payload.confidence,
        payload.amountInferred ? 1 : 0,
      );
      insertedId = Number(result.lastInsertRowid);
    } catch (error) {
      if (!String(error.message || "").includes("UNIQUE")) {
        throw error;
      }

      const existing = getRecordsForOwner(payload.ownerKey).find(
        (item) =>
          item.vendor === payload.vendor &&
          item.renewalDate === payload.renewalDate &&
          item.amount === payload.amount &&
          item.currency === payload.currency &&
          item.subject === payload.subject,
      );
      if (existing) return existing;
      throw error;
    }

    const record = {
      id: insertedId,
      createdAt,
      ...payload,
      daysUntil: dayDiffFromToday(payload.renewalDate),
    };

    subscriptions.push(record);
    return record;
  }

  function addToCurrencyBucket(bucket, currency, amount) {
    if (!currency || typeof amount !== "number") return;
    bucket[currency] = (bucket[currency] || 0) + amount;
  }

  function roundCurrencyBucket(bucket) {
    return Object.fromEntries(
      Object.entries(bucket).map(([currency, amount]) => [currency, Number(amount.toFixed(2))]),
    );
  }

  function getSummary(ownerKey, windowDays = 30) {
    const ownerRecords = getRecordsForOwner(ownerKey).map(withFreshDaysUntil);
    const now = new Date();
    const target = new Date(now);
    target.setDate(now.getDate() + windowDays);

    const monthlyByCurrency = {};
    const yearlyByCurrency = {};

    const upcoming = ownerRecords.filter((item) => {
      if (!item.renewalDate) return false;
      const dt = new Date(item.renewalDate);
      return dt >= now && dt <= target;
    });

    for (const item of ownerRecords) {
      if (item.frequency === "monthly") {
        addToCurrencyBucket(monthlyByCurrency, item.currency, item.amount);
      } else if (item.frequency === "yearly") {
        addToCurrencyBucket(yearlyByCurrency, item.currency, item.amount);
      }
    }

    return {
      totalTracked: ownerRecords.length,
      upcomingInWindow: upcoming.length,
      upcomingIn3Days: upcoming.filter((x) => x.daysUntil !== null && x.daysUntil <= 3).length,
      upcomingIn7Days: upcoming.filter((x) => x.daysUntil !== null && x.daysUntil <= 7).length,
      monthlyByCurrency: roundCurrencyBucket(monthlyByCurrency),
      yearlyByCurrency: roundCurrencyBucket(yearlyByCurrency),
    };
  }

  function buildDigest(ownerKey, days) {
    return getRecordsForOwner(ownerKey)
      .map(withFreshDaysUntil)
      .filter((item) => item.daysUntil !== null && item.daysUntil >= 0 && item.daysUntil <= days)
      .sort((a, b) => a.daysUntil - b.daysUntil)
      .map((item) => {
        let urgency = "low";
        if (item.daysUntil <= 1) urgency = "high";
        else if (item.daysUntil <= 3) urgency = "medium";

        return {
          id: item.id,
          vendor: item.vendor,
          renewalDate: item.renewalDate,
          daysUntil: item.daysUntil,
          amount: item.amount,
          currency: item.currency,
          amountInferred: Boolean(item.amountInferred),
          urgency,
          cancelUrl: item.cancelUrl,
        };
      });
  }

  function listSorted(ownerKey) {
    return getRecordsForOwner(ownerKey)
      .map(withFreshDaysUntil)
      .sort((a, b) => {
        if (!a.renewalDate) return 1;
        if (!b.renewalDate) return -1;
        return a.renewalDate.localeCompare(b.renewalDate);
      });
  }

  function listDueRenewals(ownerKey, daysUntil) {
    return getRecordsForOwner(ownerKey)
      .map(withFreshDaysUntil)
      .filter((item) => item.daysUntil === daysUntil)
      .sort((a, b) => a.renewalDate.localeCompare(b.renewalDate));
  }

  function startSyncRun(ownerKey, runType = "manual") {
    const now = new Date().toISOString();
    const result = dbStatements.startSyncRun.run(ownerKey, runType, now);
    return Number(result.lastInsertRowid);
  }

  function finishSyncRun(runId, result) {
    dbStatements.finishSyncRun.run(
      result.status || "success",
      Number(result.scanned || 0),
      Number(result.detected || 0),
      Number(result.saved || 0),
      result.error || null,
      new Date().toISOString(),
      Number(runId),
    );
  }

  function normalizeReminderRow(row) {
    return {
      id: row.id,
      ownerKey: row.owner_key,
      recipientEmail: row.recipient_email,
      reminderType: row.reminder_type,
      scheduledFor: row.scheduled_for,
      payload: (() => {
        try {
          return JSON.parse(row.payload_json || "{}");
        } catch (_error) {
          return {};
        }
      })(),
      status: row.status,
      attemptCount: row.attempt_count,
      providerMessageId: row.provider_message_id,
      lastError: row.last_error,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      sentAt: row.sent_at,
    };
  }

  function upsertReminderDelivery({ ownerKey, recipientEmail, reminderType, scheduledFor, payload }) {
    const now = new Date().toISOString();
    const row = dbStatements.upsertReminderDelivery.get(
      ownerKey,
      recipientEmail,
      reminderType,
      scheduledFor,
      JSON.stringify(payload || {}),
      now,
      now,
    );
    return normalizeReminderRow(row);
  }

  function listPendingReminderDeliveries({ nowIso, maxAttempts = 3, limit = 100 }) {
    const rows = dbStatements.listPendingReminders.all(nowIso, maxAttempts, limit);
    return rows.map(normalizeReminderRow);
  }

  function markReminderAttempt(deliveryId, { status, providerMessageId, error }) {
    const now = new Date().toISOString();
    dbStatements.markReminderAttempt.run(
      status,
      providerMessageId || null,
      error || null,
      now,
      status,
      now,
      deliveryId,
    );
  }

  function deleteOwnerData(ownerKey) {
    const effectiveOwnerKey = ownerKey || "__legacy__";
    const beforeCount = subscriptions.length;

    dbStatements.deleteOwnerSubscriptions.run(effectiveOwnerKey);
    dbStatements.deleteOwnerSyncRuns.run(effectiveOwnerKey);
    dbStatements.deleteOwnerReminderDeliveries.run(effectiveOwnerKey);

    subscriptions = subscriptions.filter((item) => item.ownerKey !== effectiveOwnerKey);
    return {
      deletedSubscriptions: beforeCount - subscriptions.length,
    };
  }

  return {
    initialize,
    isDuplicate,
    saveDetection,
    getSummary,
    buildDigest,
    listSorted,
    listDueRenewals,
    startSyncRun,
    finishSyncRun,
    upsertReminderDelivery,
    listPendingReminderDeliveries,
    markReminderAttempt,
    deleteOwnerData,
    _internal: {
      withFreshDaysUntil,
      getRecordsForOwner,
      loadInMemoryRecords,
      normalizeReminderRow,
    },
  };
}

module.exports = {
  createSubscriptionStore,
};
