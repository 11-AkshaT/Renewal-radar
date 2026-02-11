const express = require("express");

const {
  loadEnvFile,
  getAppConfig,
  getGoogleConfig,
  getReminderConfig,
  getMailerConfig,
} = require("./src/config/env");
const { SESSION_COOKIE_NAME, OAUTH_STATE_TTL_MS } = require("./src/config/constants");
const { dayDiffFromToday } = require("./src/lib/date");
const { createSessionStore } = require("./src/session/store");
const parserService = require("./src/services/parser");
const { createGoogleService } = require("./src/services/google");
const { createSubscriptionStore } = require("./src/services/subscriptions");
const { createSyncService } = require("./src/services/sync");
const { createMailer } = require("./src/services/mailer");
const { createReminderScheduler } = require("./src/services/reminderScheduler");
const { registerRoutes } = require("./src/routes/registerRoutes");

loadEnvFile(__dirname);

const config = getAppConfig(__dirname);
const app = express();

app.use(express.json({ limit: "1mb" }));
app.use(express.static(config.publicDir));

const sessionStore = createSessionStore({
  cookieName: SESSION_COOKIE_NAME,
  oauthStateTtlMs: OAUTH_STATE_TTL_MS,
  dbPath: config.dbPath,
});
sessionStore.initialize();

const googleService = createGoogleService({
  getGoogleConfig: () => getGoogleConfig(config.port),
});

const subscriptionStore = createSubscriptionStore({ dbPath: config.dbPath });
subscriptionStore.initialize();

const syncService = createSyncService({
  googleService,
  parserService,
  subscriptionStore,
  sessionStore,
});

const mailerConfig = getMailerConfig();
const mailer = createMailer(mailerConfig);
const reminderConfig = getReminderConfig();
const reminderScheduler = createReminderScheduler({
  sessionStore,
  syncService,
  subscriptionStore,
  mailer,
  intervalMinutes: reminderConfig.intervalMinutes,
  autoSyncEveryHours: reminderConfig.autoSyncEveryHours,
  autoSyncMaxResults: reminderConfig.autoSyncMaxResults,
  autoSyncDaysBack: reminderConfig.autoSyncDaysBack,
  maxReminderAttempts: reminderConfig.maxReminderAttempts,
});

registerRoutes(app, {
  getGoogleConfig: () => getGoogleConfig(config.port),
  sessionStore,
  googleService,
  parserService,
  subscriptionStore,
  syncService,
});

function startServer(port = config.port) {
  const server = app.listen(port, () => {
    if (reminderConfig.enabled) {
      reminderScheduler.start();
      console.log(
        `Reminder scheduler started (interval=${reminderConfig.intervalMinutes}m, provider=${mailerConfig.provider})`,
      );
    } else {
      console.log("Reminder scheduler disabled via REMINDERS_ENABLED=false");
    }
    console.log(`Renewal Radar running on http://localhost:${port}`);
  });

  server.on("close", () => {
    reminderScheduler.stop();
  });

  return server;
}

if (require.main === module) {
  const server = startServer();
  const shutdown = () => {
    console.log("Shutting down Renewal Radar...");
    reminderScheduler.stop();
    server.close(() => {
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 5_000).unref();
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

module.exports = {
  app,
  startServer,
  reminderScheduler,
  _internal: {
    analyzeEmail: parserService.analyzeEmail,
    parseAmountDetails: parserService.parseAmountDetails,
    parseRawBlocks: parserService.parseRawBlocks,
    dayDiffFromToday,
    parseRenewalDate: parserService.parseRenewalDate,
    gmailMessageToEmail: parserService.gmailMessageToEmail,
    isStrongRenewalSignal: parserService.isStrongRenewalSignal,
    enrichMissingAmountFromContext: parserService.enrichMissingAmountFromContext,
  },
};
