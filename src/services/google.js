function createGoogleService({ getGoogleConfig }) {
  async function fetchJSON(url, options = {}, fallbackErrorMessage = "Request failed") {
    const response = await fetch(url, options);
    const rawText = await response.text();

    let payload = null;
    if (rawText) {
      try {
        payload = JSON.parse(rawText);
      } catch (_error) {
        payload = null;
      }
    }

    if (!response.ok) {
      const detail =
        (payload && (payload.error_description || payload.error?.message || payload.error)) ||
        rawText ||
        fallbackErrorMessage;
      const err = new Error(detail);
      err.httpStatus = response.status;
      throw err;
    }

    return payload || {};
  }

  async function exchangeCodeForTokens(code) {
    const cfg = getGoogleConfig();
    const body = new URLSearchParams({
      code,
      client_id: cfg.clientId,
      client_secret: cfg.clientSecret,
      redirect_uri: cfg.redirectUri,
      grant_type: "authorization_code",
    });

    return fetchJSON(
      "https://oauth2.googleapis.com/token",
      {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body,
      },
      "Failed to exchange OAuth code",
    );
  }

  async function refreshAccessToken(refreshToken) {
    const cfg = getGoogleConfig();
    const body = new URLSearchParams({
      refresh_token: refreshToken,
      client_id: cfg.clientId,
      client_secret: cfg.clientSecret,
      grant_type: "refresh_token",
    });

    return fetchJSON(
      "https://oauth2.googleapis.com/token",
      {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body,
      },
      "Failed to refresh Google token",
    );
  }

  async function fetchGoogleUser(accessToken) {
    return fetchJSON(
      "https://www.googleapis.com/oauth2/v2/userinfo",
      {
        method: "GET",
        headers: { Authorization: `Bearer ${accessToken}` },
      },
      "Failed to fetch Google user profile",
    );
  }

  async function ensureValidAccessToken(session) {
    if (!session?.google?.accessToken) {
      throw new Error("Google account is not connected");
    }

    const expiresSoon =
      typeof session.google.expiryDate === "number" && Date.now() > session.google.expiryDate - 60_000;

    if (!expiresSoon) return session.google.accessToken;
    if (!session.google.refreshToken) return session.google.accessToken;

    const refreshed = await refreshAccessToken(session.google.refreshToken);
    session.google.accessToken = refreshed.access_token;
    session.google.tokenType = refreshed.token_type || "Bearer";

    if (typeof refreshed.expires_in === "number") {
      session.google.expiryDate = Date.now() + refreshed.expires_in * 1000;
    }

    if (typeof refreshed.refresh_token === "string") {
      session.google.refreshToken = refreshed.refresh_token;
    }

    return session.google.accessToken;
  }

  async function listGmailMessages(accessToken, { maxResults, query }) {
    const params = new URLSearchParams({
      maxResults: String(maxResults),
      q: query,
    });

    const data = await fetchJSON(
      `https://gmail.googleapis.com/gmail/v1/users/me/messages?${params.toString()}`,
      {
        headers: { Authorization: `Bearer ${accessToken}` },
      },
      "Failed to list Gmail messages",
    );

    return Array.isArray(data.messages) ? data.messages : [];
  }

  async function fetchGmailMessage(accessToken, messageId) {
    return fetchJSON(
      `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(messageId)}?format=full`,
      {
        headers: { Authorization: `Bearer ${accessToken}` },
      },
      "Failed to fetch Gmail message",
    );
  }

  async function revokeToken(token) {
    if (!token) return;

    const body = new URLSearchParams({
      token,
    });

    const response = await fetch("https://oauth2.googleapis.com/revoke", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body,
    });

    // Google returns 200 for success and may return 400 for already-invalid tokens.
    if (!response.ok && response.status !== 400) {
      const text = await response.text().catch(() => "");
      const err = new Error(text || `Failed to revoke token (${response.status})`);
      err.httpStatus = response.status;
      throw err;
    }
  }

  return {
    fetchJSON,
    exchangeCodeForTokens,
    refreshAccessToken,
    fetchGoogleUser,
    ensureValidAccessToken,
    listGmailMessages,
    fetchGmailMessage,
    revokeToken,
  };
}

module.exports = {
  createGoogleService,
};
