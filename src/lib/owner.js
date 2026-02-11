function getOwnerEmailFromSession(session) {
  const email = session?.google?.email;
  if (typeof email !== "string") return null;
  const normalized = email.trim().toLowerCase();
  return normalized || null;
}

function getOwnerKeyFromSessionContext(ctx) {
  const sid = ctx?.sid || "anonymous";
  const email = getOwnerEmailFromSession(ctx?.session || null);
  if (email) return `google:${email}`;
  return `session:${sid}`;
}

module.exports = {
  getOwnerEmailFromSession,
  getOwnerKeyFromSessionContext,
};
