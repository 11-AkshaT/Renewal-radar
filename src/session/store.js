const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { DatabaseSync } = require("node:sqlite");

function createSessionStore({ cookieName, oauthStateTtlMs, dbPath }) {
  const resolvedDbPath = dbPath ? path.resolve(dbPath) : null;
  let db = null;
  let statements = null;

  function initialize() {
    if (!resolvedDbPath) {
      throw new Error("Session store requires dbPath");
    }

    fs.mkdirSync(path.dirname(resolvedDbPath), { recursive: true });
    db = new DatabaseSync(resolvedDbPath);

    db.exec(`
      CREATE TABLE IF NOT EXISTS sessions (
        sid TEXT PRIMARY KEY,
        data TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS oauth_states (
        state TEXT PRIMARY KEY,
        sid TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_oauth_states_created_at ON oauth_states (created_at);
    `);

    statements = {
      upsertSession: db.prepare(`
        INSERT INTO sessions (sid, data, created_at, updated_at)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(sid) DO UPDATE SET
          data = excluded.data,
          updated_at = excluded.updated_at
      `),
      getSession: db.prepare(`SELECT data FROM sessions WHERE sid = ?`),
      listSessions: db.prepare(`SELECT sid, data FROM sessions ORDER BY updated_at DESC`),
      hasSession: db.prepare(`SELECT 1 as ok FROM sessions WHERE sid = ? LIMIT 1`),
      deleteSession: db.prepare(`DELETE FROM sessions WHERE sid = ?`),
      insertOauthState: db.prepare(
        `INSERT OR REPLACE INTO oauth_states (state, sid, created_at) VALUES (?, ?, ?)`,
      ),
      getOauthState: db.prepare(`SELECT sid, created_at FROM oauth_states WHERE state = ?`),
      deleteOauthState: db.prepare(`DELETE FROM oauth_states WHERE state = ?`),
      deleteStaleOauthStates: db.prepare(`DELETE FROM oauth_states WHERE created_at < ?`),
    };
  }

  function ensureInitialized() {
    if (!db || !statements) {
      initialize();
    }
  }

  function parseCookies(req) {
    const header = req.headers.cookie || "";
    const pieces = header.split(";").map((part) => part.trim()).filter(Boolean);
    const cookies = {};

    for (const piece of pieces) {
      const idx = piece.indexOf("=");
      if (idx < 0) continue;

      const key = piece.slice(0, idx).trim();
      const value = piece.slice(idx + 1).trim();
      try {
        cookies[key] = decodeURIComponent(value);
      } catch (_error) {
        cookies[key] = value;
      }
    }

    return cookies;
  }

  function setSessionCookie(res, sid) {
    res.setHeader(
      "Set-Cookie",
      `${cookieName}=${encodeURIComponent(sid)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000`,
    );
  }

  function clearSessionCookie(res) {
    res.setHeader(
      "Set-Cookie",
      `${cookieName}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`,
    );
  }

  function parseSessionJson(raw) {
    if (!raw) return {};
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch (_error) {
      return {};
    }
  }

  function getSessionById(sid) {
    ensureInitialized();
    const row = statements.getSession.get(sid);
    if (!row) return null;
    return parseSessionJson(row.data);
  }

  function saveSession(sid, session) {
    ensureInitialized();
    const now = new Date().toISOString();
    const existing = statements.getSession.get(sid);
    const createdAt = existing ? null : now;
    const data = JSON.stringify(session || {});
    statements.upsertSession.run(sid, data, createdAt || now, now);
  }

  function getSession(req, res, { createIfMissing = true } = {}) {
    ensureInitialized();

    const cookies = parseCookies(req);
    const existingSid = cookies[cookieName];

    if (existingSid) {
      const existing = getSessionById(existingSid);
      if (existing) {
        return { sid: existingSid, session: existing, isNew: false };
      }
    }

    if (!createIfMissing) return null;

    const sid = crypto.randomUUID();
    const session = {};
    saveSession(sid, session);
    setSessionCookie(res, sid);

    return { sid, session, isNew: true };
  }

  function hasSession(sid) {
    ensureInitialized();
    return Boolean(statements.hasSession.get(sid));
  }

  function deleteSession(sid) {
    ensureInitialized();
    statements.deleteSession.run(sid);
  }

  function pruneOauthStates() {
    ensureInitialized();
    const cutoff = Date.now() - oauthStateTtlMs;
    statements.deleteStaleOauthStates.run(cutoff);
  }

  function createOauthState(sid) {
    ensureInitialized();
    const state = crypto.randomUUID();
    statements.insertOauthState.run(state, sid, Date.now());
    return state;
  }

  function consumeOauthState(state) {
    ensureInitialized();
    const key = String(state);
    const row = statements.getOauthState.get(key);
    statements.deleteOauthState.run(key);
    return row || null;
  }

  function listSessions() {
    ensureInitialized();
    const rows = statements.listSessions.all();
    return rows.map((row) => ({
      sid: row.sid,
      session: parseSessionJson(row.data),
    }));
  }

  return {
    initialize,
    getSession,
    setSessionCookie,
    clearSessionCookie,
    saveSession,
    pruneOauthStates,
    createOauthState,
    consumeOauthState,
    listSessions,
    hasSession,
    getSessionById,
    deleteSession,
  };
}

module.exports = {
  createSessionStore,
};
