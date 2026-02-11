const fs = require("fs");
const path = require("path");

function loadEnvFile(baseDir) {
  const envPath = path.join(baseDir, ".env");
  if (!fs.existsSync(envPath)) return;

  const content = fs.readFileSync(envPath, "utf8");
  const lines = content.split(/\r?\n/);

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;

    const idx = trimmed.indexOf("=");
    if (idx <= 0) continue;

    const key = trimmed.slice(0, idx).trim();
    const value = trimmed.slice(idx + 1).trim();

    if (!(key in process.env)) {
      process.env[key] = value;
    }
  }
}

function resolveDbPath(baseDir) {
  if (!process.env.DB_PATH) return path.join(baseDir, "data", "renewal_radar.db");
  if (path.isAbsolute(process.env.DB_PATH)) return process.env.DB_PATH;
  return path.join(baseDir, process.env.DB_PATH);
}

function getAppConfig(baseDir) {
  const port = Number(process.env.PORT || 8000);
  const publicDir = path.join(baseDir, "public");
  const dbPath = resolveDbPath(baseDir);

  return {
    port,
    publicDir,
    dbPath,
    baseDir,
  };
}

function toBool(value, defaultValue = false) {
  if (value === undefined || value === null || value === "") return defaultValue;
  const normalized = String(value).trim().toLowerCase();
  if (["1", "true", "yes", "y", "on"].includes(normalized)) return true;
  if (["0", "false", "no", "n", "off"].includes(normalized)) return false;
  return defaultValue;
}

function toNumberInRange(value, fallback, { min = Number.NEGATIVE_INFINITY, max = Number.POSITIVE_INFINITY } = {}) {
  const num = Number(value);
  if (Number.isNaN(num)) return fallback;
  return Math.min(max, Math.max(min, num));
}

function getReminderConfig() {
  return {
    enabled: toBool(process.env.REMINDERS_ENABLED, true),
    intervalMinutes: toNumberInRange(process.env.REMINDERS_INTERVAL_MINUTES, 60, { min: 5, max: 24 * 60 }),
    autoSyncEveryHours: toNumberInRange(process.env.AUTO_SYNC_EVERY_HOURS, 24, { min: 1, max: 24 * 14 }),
    autoSyncMaxResults: toNumberInRange(process.env.AUTO_SYNC_MAX_RESULTS, 80, { min: 1, max: 100 }),
    autoSyncDaysBack: toNumberInRange(process.env.AUTO_SYNC_DAYS_BACK, 180, { min: 7, max: 365 }),
    maxReminderAttempts: toNumberInRange(process.env.REMINDER_MAX_ATTEMPTS, 3, { min: 1, max: 10 }),
  };
}

function getMailerConfig() {
  return {
    provider: process.env.EMAIL_PROVIDER || "console",
    fromEmail: process.env.EMAIL_FROM || "",
    resendApiKey: process.env.RESEND_API_KEY || "",
  };
}

function getGoogleConfig(port) {
  const clientId = process.env.GOOGLE_CLIENT_ID || "";
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET || "";
  const redirectUri =
    process.env.GOOGLE_REDIRECT_URI || `http://localhost:${port}/auth/google/callback`;

  return {
    clientId,
    clientSecret,
    redirectUri,
    configured: Boolean(clientId && clientSecret && redirectUri),
  };
}

module.exports = {
  loadEnvFile,
  getAppConfig,
  getGoogleConfig,
  getReminderConfig,
  getMailerConfig,
};
