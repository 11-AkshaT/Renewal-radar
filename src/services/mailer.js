function createMailer({ provider = "console", fromEmail = "", resendApiKey = "" }) {
  async function sendMail({ to, subject, html, text }) {
    if (provider === "resend") {
      if (!resendApiKey || !fromEmail) {
        throw new Error("Resend mailer requires RESEND_API_KEY and EMAIL_FROM");
      }

      const response = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${resendApiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          from: fromEmail,
          to: [to],
          subject,
          html,
          text,
        }),
      });

      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        const detail = payload?.message || payload?.error || `Resend request failed (${response.status})`;
        throw new Error(detail);
      }

      return {
        provider: "resend",
        messageId: payload?.id || null,
      };
    }

    console.log("[ReminderEmail:console]", {
      to,
      from: fromEmail || "noreply@renewalradar.local",
      subject,
      text,
    });

    return {
      provider: "console",
      messageId: `console-${Date.now()}`,
    };
  }

  return {
    sendMail,
  };
}

module.exports = {
  createMailer,
};
