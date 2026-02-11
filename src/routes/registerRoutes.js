const { GMAIL_SCOPES } = require("../config/constants");
const { getOwnerKeyFromSessionContext } = require("../lib/owner");

function registerRoutes(app, deps) {
  const {
    getGoogleConfig,
    sessionStore,
    googleService,
    parserService,
    subscriptionStore,
    syncService,
  } = deps;

  app.get("/health", (_req, res) => {
    res.json({ ok: true, service: "renewal-radar", now: new Date().toISOString() });
  });

  app.get("/api/auth/status", (req, res) => {
    const cfg = getGoogleConfig();
    const ctx = sessionStore.getSession(req, res, { createIfMissing: true });

    res.json({
      oauthConfigured: cfg.configured,
      connected: Boolean(ctx.session.google?.accessToken),
      email: ctx.session.google?.email || null,
      lastGmailSyncAt: ctx.session.lastGmailSyncAt || null,
    });
  });

  app.get("/auth/google/start", (req, res) => {
    const cfg = getGoogleConfig();
    if (!cfg.configured) {
      return res
        .status(500)
        .send("Google OAuth is not configured. Add GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET.");
    }

    const ctx = sessionStore.getSession(req, res, { createIfMissing: true });
    sessionStore.pruneOauthStates();

    const state = sessionStore.createOauthState(ctx.sid);
    const params = new URLSearchParams({
      client_id: cfg.clientId,
      redirect_uri: cfg.redirectUri,
      response_type: "code",
      scope: GMAIL_SCOPES.join(" "),
      access_type: "offline",
      prompt: "consent",
      state,
    });

    return res.redirect(`https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`);
  });

  app.get("/auth/google/callback", async (req, res) => {
    try {
      const { code, state, error } = req.query;

      if (error) {
        return res.status(400).send(`Google authorization failed: ${error}`);
      }

      if (!code || !state) {
        return res.status(400).send("Missing code/state from Google callback");
      }

      const stateMeta = sessionStore.consumeOauthState(state);
      if (!stateMeta || !sessionStore.hasSession(stateMeta.sid)) {
        return res.status(400).send("OAuth state expired. Please retry.");
      }

      const session = sessionStore.getSessionById(stateMeta.sid);
      sessionStore.setSessionCookie(res, stateMeta.sid);

      const tokens = await googleService.exchangeCodeForTokens(String(code));
      session.google = {
        accessToken: tokens.access_token,
        refreshToken: tokens.refresh_token || session.google?.refreshToken || null,
        tokenType: tokens.token_type || "Bearer",
        expiryDate:
          typeof tokens.expires_in === "number" ? Date.now() + tokens.expires_in * 1000 : null,
      };

      try {
        const user = await googleService.fetchGoogleUser(session.google.accessToken);
        session.google.email = user.email || null;
      } catch (_error) {
        session.google.email = null;
      }

      sessionStore.saveSession(stateMeta.sid, session);
      return res.redirect("/?gmail=connected");
    } catch (error) {
      return res.status(error.httpStatus || 500).send(`Google callback failed: ${error.message}`);
    }
  });

  app.post("/api/auth/disconnect", (req, res) => {
    const ctx = sessionStore.getSession(req, res, { createIfMissing: false });
    if (ctx?.session) {
      delete ctx.session.google;
      delete ctx.session.lastGmailSyncAt;
      delete ctx.session.lastAutoSyncAt;
      sessionStore.saveSession(ctx.sid, ctx.session);
    }

    res.json({ ok: true });
  });

  app.post("/api/account/delete", async (req, res) => {
    const ctx = sessionStore.getSession(req, res, { createIfMissing: false });
    if (!ctx?.session) {
      return res.status(401).json({ error: "No active session" });
    }

    const ownerKey = getOwnerKeyFromSessionContext(ctx);
    const accessToken = ctx.session.google?.accessToken || null;
    const refreshToken = ctx.session.google?.refreshToken || null;

    // Best-effort OAuth token cleanup. Account deletion proceeds even if revoke fails.
    try {
      await googleService.revokeToken(accessToken);
    } catch (_error) {}

    try {
      await googleService.revokeToken(refreshToken);
    } catch (_error) {}

    const deleted = subscriptionStore.deleteOwnerData(ownerKey);
    sessionStore.deleteSession(ctx.sid);
    sessionStore.clearSessionCookie(res);

    return res.json({
      ok: true,
      ownerKey,
      ...deleted,
    });
  });

  app.get("/api/subscriptions", (req, res) => {
    const ctx = sessionStore.getSession(req, res, { createIfMissing: true });
    const ownerKey = getOwnerKeyFromSessionContext(ctx);
    const windowDays = Number(req.query.windowDays || 30);
    const safeWindowDays = Number.isNaN(windowDays) ? 30 : Math.max(1, windowDays);

    res.json({
      summary: subscriptionStore.getSummary(ownerKey, safeWindowDays),
      items: subscriptionStore.listSorted(ownerKey),
    });
  });

  app.post("/api/subscriptions", (req, res) => {
    const ctx = sessionStore.getSession(req, res, { createIfMissing: true });
    const ownerKey = getOwnerKeyFromSessionContext(ctx);
    const { vendor, renewalDate, amount, currency, frequency, isTrial, cancelUrl, subject } = req.body || {};

    if (!vendor || !renewalDate) {
      return res.status(400).json({ error: "vendor and renewalDate are required" });
    }

    const safeAmount = typeof amount === "number" ? Number(amount.toFixed(2)) : null;
    const safeCurrency = typeof currency === "string" && currency.trim() ? currency.toUpperCase() : null;

    const record = subscriptionStore.saveDetection(ownerKey, {
      vendor,
      subject: subject || "",
      from: "",
      sourceDate: null,
      renewalDate,
      amount: safeAmount,
      currency: safeCurrency,
      frequency: frequency || "unknown",
      isTrial: Boolean(isTrial),
      cancelUrl: cancelUrl || null,
      isLikelyRenewal: true,
      confidence: 95,
    });

    return res.status(201).json({ item: record });
  });

  app.post("/api/scan", (req, res) => {
    const ctx = sessionStore.getSession(req, res, { createIfMissing: true });
    const ownerKey = getOwnerKeyFromSessionContext(ctx);
    const { emails, rawText } = req.body || {};
    let sourceEmails = [];

    if (Array.isArray(emails)) {
      sourceEmails = emails;
    } else if (typeof rawText === "string" && rawText.trim()) {
      sourceEmails = parserService.parseRawBlocks(rawText);
    } else {
      return res.status(400).json({ error: "Provide emails[] or rawText" });
    }

    const analyzed = sourceEmails.map(parserService.analyzeEmail);
    const likelyRenewals = parserService.enrichMissingAmountFromContext(
      analyzed.filter(parserService.isStrongRenewalSignal),
      analyzed,
    );

    const saved = [];
    for (const item of likelyRenewals) {
      if (subscriptionStore.isDuplicate(ownerKey, item)) continue;
      saved.push(subscriptionStore.saveDetection(ownerKey, item));
    }

    return res.json({
      scanned: sourceEmails.length,
      detected: likelyRenewals.length,
      saved: saved.length,
      items: likelyRenewals,
      summary: subscriptionStore.getSummary(ownerKey, 30),
    });
  });

  app.post("/api/gmail/sync", async (req, res) => {
    try {
      const ctx = sessionStore.getSession(req, res, { createIfMissing: false });
      if (!ctx?.session?.google?.accessToken) {
        return res.status(401).json({ error: "Connect Gmail first" });
      }

      const result = await syncService.syncForContext(ctx, {
        maxResults: req.body?.maxResults,
        daysBack: req.body?.daysBack,
        query: req.body?.query,
        runType: "manual",
      });

      return res.json(result);
    } catch (error) {
      return res.status(error.httpStatus || 500).json({ error: error.message || "Gmail sync failed" });
    }
  });

  app.get("/api/digest", (req, res) => {
    const ctx = sessionStore.getSession(req, res, { createIfMissing: true });
    const ownerKey = getOwnerKeyFromSessionContext(ctx);
    const days = Number(req.query.days || 7);
    const safeDays = Number.isNaN(days) ? 7 : Math.max(1, days);

    res.json({
      windowDays: safeDays,
      generatedAt: new Date().toISOString(),
      alerts: subscriptionStore.buildDigest(ownerKey, safeDays),
    });
  });
}

module.exports = {
  registerRoutes,
};
