const { getOwnerEmailFromSession, getOwnerKeyFromSessionContext } = require("../lib/owner");

function createReminderScheduler({
  sessionStore,
  syncService,
  subscriptionStore,
  mailer,
  intervalMinutes = 60,
  autoSyncEveryHours = 24,
  autoSyncMaxResults = 80,
  autoSyncDaysBack = 180,
  maxReminderAttempts = 3,
}) {
  let timer = null;
  let running = false;

  function toDateKey(date) {
    return date.toISOString().slice(0, 10);
  }

  function reminderTypeForDays(daysUntil) {
    return `d${daysUntil}`;
  }

  function shouldAutoSync(session, now) {
    const lastAutoSyncAt = session?.lastAutoSyncAt;
    if (!lastAutoSyncAt) return true;

    const parsed = new Date(lastAutoSyncAt);
    if (Number.isNaN(parsed.getTime())) return true;

    const elapsedMs = now.getTime() - parsed.getTime();
    return elapsedMs >= autoSyncEveryHours * 60 * 60 * 1000;
  }

  function compactDueItem(item) {
    return {
      id: item.id,
      vendor: item.vendor,
      renewalDate: item.renewalDate,
      daysUntil: item.daysUntil,
      amount: item.amount,
      currency: item.currency,
      cancelUrl: item.cancelUrl,
    };
  }

  function renderReminderText({ daysUntil, items }) {
    const lines = [`You have ${items.length} renewal(s) in ${daysUntil} day(s):`, ""];

    for (const item of items) {
      const amount =
        typeof item.amount === "number"
          ? `${item.currency ? `${item.currency} ` : ""}${item.amount.toFixed(2)}`
          : "Amount unknown";
      lines.push(`- ${item.vendor} on ${item.renewalDate} (${amount})`);
      if (item.cancelUrl) {
        lines.push(`  Manage: ${item.cancelUrl}`);
      }
    }

    lines.push("", "- Renewal Radar");
    return lines.join("\n");
  }

  function renderReminderHtml({ daysUntil, items }) {
    const rows = items
      .map((item) => {
        const amount =
          typeof item.amount === "number"
            ? `${item.currency ? `${item.currency} ` : ""}${item.amount.toFixed(2)}`
            : "Amount unknown";
        const manage = item.cancelUrl
          ? `<a href=\"${item.cancelUrl}\" target=\"_blank\" rel=\"noreferrer\">Manage</a>`
          : "-";

        return `<tr>
          <td style=\"padding:8px;border-bottom:1px solid #ddd;\">${item.vendor}</td>
          <td style=\"padding:8px;border-bottom:1px solid #ddd;\">${item.renewalDate}</td>
          <td style=\"padding:8px;border-bottom:1px solid #ddd;\">${amount}</td>
          <td style=\"padding:8px;border-bottom:1px solid #ddd;\">${manage}</td>
        </tr>`;
      })
      .join("\n");

    return `<div style=\"font-family:Arial,sans-serif;max-width:640px\">
      <h2>Renewal reminder</h2>
      <p>You have <strong>${items.length}</strong> renewal(s) in <strong>${daysUntil}</strong> day(s).</p>
      <table style=\"width:100%;border-collapse:collapse\">
        <thead>
          <tr>
            <th style=\"text-align:left;padding:8px;border-bottom:1px solid #ddd\">Vendor</th>
            <th style=\"text-align:left;padding:8px;border-bottom:1px solid #ddd\">Date</th>
            <th style=\"text-align:left;padding:8px;border-bottom:1px solid #ddd\">Amount</th>
            <th style=\"text-align:left;padding:8px;border-bottom:1px solid #ddd\">Action</th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
      <p style=\"margin-top:16px;color:#666\">Sent by Renewal Radar</p>
    </div>`;
  }

  function ensureReminderRow(ownerKey, recipientEmail, daysUntil, scheduledFor) {
    const dueItems = subscriptionStore
      .listDueRenewals(ownerKey, daysUntil)
      .map(compactDueItem);

    if (!dueItems.length) return null;

    return subscriptionStore.upsertReminderDelivery({
      ownerKey,
      recipientEmail,
      reminderType: reminderTypeForDays(daysUntil),
      scheduledFor,
      payload: {
        daysUntil,
        items: dueItems,
      },
    });
  }

  async function dispatchPendingDeliveries(nowDateKey) {
    const deliveries = subscriptionStore.listPendingReminderDeliveries({
      nowIso: nowDateKey,
      maxAttempts: maxReminderAttempts,
      limit: 250,
    });

    for (const delivery of deliveries) {
      const daysUntil = Number(String(delivery.reminderType).replace(/^d/, "")) || 0;
      const items = Array.isArray(delivery.payload?.items) ? delivery.payload.items : [];
      if (!items.length) continue;

      const subject = `Renewal Radar: ${items.length} renewal(s) in ${daysUntil} day(s)`;
      const text = renderReminderText({ daysUntil, items });
      const html = renderReminderHtml({ daysUntil, items });

      try {
        const sent = await mailer.sendMail({
          to: delivery.recipientEmail,
          subject,
          text,
          html,
        });

        subscriptionStore.markReminderAttempt(delivery.id, {
          status: "sent",
          providerMessageId: sent.messageId || null,
          error: null,
        });
      } catch (error) {
        subscriptionStore.markReminderAttempt(delivery.id, {
          status: "failed",
          providerMessageId: null,
          error: error.message || String(error),
        });
      }
    }
  }

  async function runCycle() {
    if (running) return;
    running = true;

    try {
      const now = new Date();
      const dateKey = toDateKey(now);

      const allSessions = sessionStore.listSessions();
      for (const row of allSessions) {
        const session = row.session || {};
        if (!session?.google?.accessToken) continue;

        const ctx = { sid: row.sid, session };
        const recipientEmail = getOwnerEmailFromSession(session);
        if (!recipientEmail) continue;

        if (shouldAutoSync(session, now)) {
          try {
            await syncService.syncForContext(ctx, {
              runType: "auto",
              maxResults: autoSyncMaxResults,
              daysBack: autoSyncDaysBack,
            });
          } catch (error) {
            console.error("[ReminderScheduler] Auto sync failed", row.sid, error.message || error);
          }
        }

        const ownerKey = getOwnerKeyFromSessionContext(ctx);
        ensureReminderRow(ownerKey, recipientEmail, 3, dateKey);
        ensureReminderRow(ownerKey, recipientEmail, 1, dateKey);
      }

      await dispatchPendingDeliveries(dateKey);
    } finally {
      running = false;
    }
  }

  function start() {
    if (timer) return;

    const intervalMs = Math.max(5, Number(intervalMinutes || 60)) * 60 * 1000;
    timer = setInterval(() => {
      runCycle().catch((error) => {
        console.error("[ReminderScheduler] cycle failed", error.message || error);
      });
    }, intervalMs);

    setTimeout(() => {
      runCycle().catch((error) => {
        console.error("[ReminderScheduler] initial cycle failed", error.message || error);
      });
    }, 3000);
  }

  function stop() {
    if (!timer) return;
    clearInterval(timer);
    timer = null;
  }

  return {
    start,
    stop,
    runCycle,
  };
}

module.exports = {
  createReminderScheduler,
};
