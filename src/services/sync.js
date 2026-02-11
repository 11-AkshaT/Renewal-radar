const { DEFAULT_SYNC_TERMS } = require("../config/constants");
const { getOwnerKeyFromSessionContext } = require("../lib/owner");

function createSyncService({ googleService, parserService, subscriptionStore, sessionStore }) {
  async function syncForContext(ctx, options = {}) {
    if (!ctx?.session?.google?.accessToken) {
      const err = new Error("Connect Gmail first");
      err.httpStatus = 401;
      throw err;
    }

    const ownerKey = getOwnerKeyFromSessionContext(ctx);
    const maxResults = Math.min(Math.max(Number(options.maxResults || 40), 1), 100);
    const daysBack = Math.min(Math.max(Number(options.daysBack || 180), 7), 365);
    const query =
      typeof options.query === "string" && options.query.trim()
        ? options.query.trim()
        : `newer_than:${daysBack}d ${DEFAULT_SYNC_TERMS}`;

    const runType = options.runType || "manual";
    const runId = subscriptionStore.startSyncRun(ownerKey, runType);

    try {
      const accessToken = await googleService.ensureValidAccessToken(ctx.session);
      sessionStore.saveSession(ctx.sid, ctx.session);

      const messageRefs = await googleService.listGmailMessages(accessToken, { maxResults, query });

      const emails = [];
      for (const message of messageRefs) {
        try {
          const rawMessage = await googleService.fetchGmailMessage(accessToken, message.id);
          emails.push(parserService.gmailMessageToEmail(rawMessage));
        } catch (_error) {
          // Skip malformed message payloads.
        }
      }

      const analyzed = emails.map(parserService.analyzeEmail);
      const likelyRenewals = parserService.enrichMissingAmountFromContext(
        analyzed.filter(parserService.isStrongRenewalSignal),
        analyzed,
      );

      const saved = [];
      for (const item of likelyRenewals) {
        if (subscriptionStore.isDuplicate(ownerKey, item)) continue;
        saved.push(subscriptionStore.saveDetection(ownerKey, item));
      }

      ctx.session.lastGmailSyncAt = new Date().toISOString();
      if (runType === "auto") {
        ctx.session.lastAutoSyncAt = ctx.session.lastGmailSyncAt;
      }
      sessionStore.saveSession(ctx.sid, ctx.session);

      const result = {
        ownerKey,
        scanned: emails.length,
        detected: likelyRenewals.length,
        saved: saved.length,
        queryUsed: query,
        summary: subscriptionStore.getSummary(ownerKey, 30),
        sample: likelyRenewals.slice(0, 5),
        lastGmailSyncAt: ctx.session.lastGmailSyncAt,
      };

      subscriptionStore.finishSyncRun(runId, {
        status: "success",
        scanned: result.scanned,
        detected: result.detected,
        saved: result.saved,
      });

      return result;
    } catch (error) {
      subscriptionStore.finishSyncRun(runId, {
        status: "failed",
        scanned: 0,
        detected: 0,
        saved: 0,
        error: error.message || String(error),
      });
      throw error;
    }
  }

  return {
    syncForContext,
  };
}

module.exports = {
  createSyncService,
};
