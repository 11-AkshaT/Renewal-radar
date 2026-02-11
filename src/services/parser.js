const {
  CURRENCY_SYMBOLS,
  CURRENCY_CODES,
  MONTHLY_WORDS,
  YEARLY_WORDS,
  QUARTERLY_WORDS,
  GENERIC_DOMAIN_PARTS,
  AMOUNT_CONTEXT_POSITIVE,
  AMOUNT_CONTEXT_NEGATIVE,
} = require("../config/constants");
const { dayDiffFromToday, toISODateLocal, parseMessageDate } = require("../lib/date");

function normalizeText(value) {
  return (value || "").toLowerCase().trim();
}

function getHeaderValue(headers, targetName) {
  if (!Array.isArray(headers)) return "";
  const found = headers.find((header) => normalizeText(header.name) === normalizeText(targetName));
  return found?.value || "";
}

function decodeBase64Url(data) {
  if (!data) return "";
  const normalized = data.replace(/-/g, "+").replace(/_/g, "/");
  return Buffer.from(normalized, "base64").toString("utf8");
}

function stripHtml(html) {
  return (html || "")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function extractBodyFromPayload(payload) {
  if (!payload) return "";

  const textPlainParts = [];
  const textHtmlParts = [];
  const fallbackParts = [];

  function walk(part) {
    if (!part) return;

    const mimeType = normalizeText(part.mimeType);
    const bodyData = part.body?.data;

    if (bodyData) {
      const decoded = decodeBase64Url(bodyData);
      if (mimeType.includes("text/plain")) {
        textPlainParts.push(decoded);
      } else if (mimeType.includes("text/html")) {
        textHtmlParts.push(decoded);
      } else {
        fallbackParts.push(decoded);
      }
    }

    if (Array.isArray(part.parts)) {
      for (const nested of part.parts) {
        walk(nested);
      }
    }
  }

  walk(payload);

  if (textPlainParts.length) return textPlainParts.join("\n").trim();
  if (textHtmlParts.length) return stripHtml(textHtmlParts.join("\n"));
  if (fallbackParts.length) return fallbackParts.join("\n").trim();
  return "";
}

function gmailMessageToEmail(msg) {
  const headers = msg?.payload?.headers || [];
  return {
    subject: getHeaderValue(headers, "Subject"),
    from: getHeaderValue(headers, "From"),
    date: getHeaderValue(headers, "Date"),
    snippet: msg?.snippet || "",
    body: extractBodyFromPayload(msg?.payload),
  };
}

function normalizeAmountValue(raw) {
  if (!raw) return null;
  const numeric = Number(String(raw).replace(/,/g, ""));
  if (Number.isNaN(numeric)) return null;
  return Number(numeric.toFixed(2));
}

function scoreAmountContext(text, index) {
  const start = Math.max(0, index - 80);
  const end = Math.min(text.length, index + 80);
  const window = normalizeText(text.slice(start, end));

  let score = 0;
  for (const keyword of AMOUNT_CONTEXT_POSITIVE) {
    if (window.includes(keyword)) score += 2;
  }
  for (const keyword of AMOUNT_CONTEXT_NEGATIVE) {
    if (window.includes(keyword)) score -= 2;
  }

  return score;
}

function collectAmountCandidates(text) {
  if (!text) return [];

  const candidates = [];
  const patterns = [
    {
      regex: new RegExp(
        `\\b(${CURRENCY_CODES.join("|")})\\b\\s*([0-9][0-9,]*(?:\\.[0-9]{1,2})?)`,
        "gi",
      ),
      pick: (match) => ({ currency: match[1].toUpperCase(), rawAmount: match[2] }),
    },
    {
      regex: new RegExp(
        `([0-9][0-9,]*(?:\\.[0-9]{1,2})?)\\s*\\b(${CURRENCY_CODES.join("|")})\\b`,
        "gi",
      ),
      pick: (match) => ({ currency: match[2].toUpperCase(), rawAmount: match[1] }),
    },
    {
      regex: /([$₹€£¥])\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/g,
      pick: (match) => ({ currency: CURRENCY_SYMBOLS[match[1]] || null, rawAmount: match[2] }),
    },
    {
      regex: /(?:rs\.?|rupees?)\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/gi,
      pick: (match) => ({ currency: "INR", rawAmount: match[1] }),
    },
  ];

  for (const pattern of patterns) {
    let match = pattern.regex.exec(text);
    while (match) {
      const picked = pattern.pick(match);
      const amount = normalizeAmountValue(picked.rawAmount);
      if (amount !== null) {
        candidates.push({
          amount,
          currency: picked.currency,
          index: match.index,
          score: scoreAmountContext(text, match.index),
        });
      }
      match = pattern.regex.exec(text);
    }
  }

  return candidates;
}

function parseAmountDetails(text) {
  const candidates = collectAmountCandidates(text);
  if (!candidates.length) return { amount: null, currency: null };

  candidates.sort((a, b) => b.score - a.score || a.index - b.index);
  const best = candidates[0];

  return { amount: best.amount, currency: best.currency };
}

function parseCancelUrl(text) {
  if (!text) return null;

  const urls = text.match(/https?:\/\/[^\s)>"']+/gi);
  if (!urls) return null;

  const preferred = urls.find((url) =>
    /cancel|manage|subscription|billing|account|settings|plan|membership|invoice/i.test(url),
  );

  return preferred || urls[0];
}

function parseFrequency(text) {
  const normalized = normalizeText(text);

  if (MONTHLY_WORDS.some((word) => normalized.includes(word))) return "monthly";
  if (YEARLY_WORDS.some((word) => normalized.includes(word))) return "yearly";
  if (QUARTERLY_WORDS.some((word) => normalized.includes(word))) return "quarterly";
  if (/\bmonth\b/.test(normalized)) return "monthly";
  if (/\byear\b/.test(normalized)) return "yearly";

  return "unknown";
}

function parseDateCandidates(text) {
  if (!text) return [];

  const normalized = normalizeText(text);
  const hasRenewalContext = /renew|billing|subscription|trial|autopay|charge|membership|invoice|receipt/.test(
    normalized,
  );

  const patterns = [
    /(?:renews?|renewal date|next billing date|trial ends?|charg(?:e|ed|es)?\s+on|billing on)\s*(?:is|:|on)?\s*([A-Za-z]{3,9}\s+\d{1,2}(?:st|nd|rd|th)?\,?\s+\d{4})/gi,
    /(?:renews?|renewal date|next billing date|trial ends?|charg(?:e|ed|es)?\s+on|billing on)\s*(?:is|:|on)?\s*([A-Za-z]{3,9}\s+\d{1,2}(?:st|nd|rd|th)?\,?)/gi,
    /(?:renews?|renewal date|next billing date|trial ends?|charg(?:e|ed|es)?\s+on|billing on)\s*(?:is|:|on)?\s*([A-Za-z]{3,9}\s+\d{1,2},?\s+\d{4})/gi,
    /(?:renews?|renewal date|next billing date|trial ends?|charg(?:e|ed|es)?\s+on|billing on)\s*(?:is|:|on)?\s*(\d{1,2}[/-]\d{1,2}[/-]\d{2,4})/gi,
    /(?:renews?|renewal date|next billing date|trial ends?|charg(?:e|ed|es)?\s+on|billing on)\s*(?:is|:|on)?\s*(\d{4}-\d{2}-\d{2})/gi,
    /(?:renews?|renewal date|next billing date|trial ends?|charg(?:e|ed|es)?\s+on|billing on)\s*(?:is|:|on)?\s*(\d{1,2}\s+[A-Za-z]{3,9}\s+\d{4})/gi,
    /(?:on|by)\s+([A-Za-z]{3,9}\s+\d{1,2},?\s+\d{4})/gi,
  ];

  const candidates = [];

  for (const regex of patterns) {
    let match = regex.exec(text);
    while (match) {
      candidates.push(match[1]);
      match = regex.exec(text);
    }
  }

  if (!candidates.length && hasRenewalContext) {
    const genericPatterns = [
      /\b(20\d{2}-\d{2}-\d{2})\b/g,
      /\b(\d{1,2}[/-]\d{1,2}[/-]\d{2,4})\b/g,
    ];

    for (const regex of genericPatterns) {
      let match = regex.exec(text);
      while (match) {
        candidates.push(match[1]);
        match = regex.exec(text);
      }
    }
  }

  return candidates;
}

function normalizeDateText(raw) {
  return raw
    .replace(/\b(\d{1,2})(st|nd|rd|th)\b/gi, "$1")
    .replace(/\s+/g, " ")
    .replace(/\s+,/g, ",")
    .trim();
}

function parseDateCandidate(raw) {
  const cleaned = normalizeDateText(raw);
  const hasFourDigitYear = /\b\d{4}\b/.test(cleaned);

  if (hasFourDigitYear) {
    const parsed = new Date(cleaned);
    if (!Number.isNaN(parsed.getTime())) return parsed;
  }

  const withCurrentYear = new Date(`${cleaned}, ${new Date().getFullYear()}`);
  if (!Number.isNaN(withCurrentYear.getTime())) {
    const now = new Date();
    if (withCurrentYear < now) {
      withCurrentYear.setFullYear(withCurrentYear.getFullYear() + 1);
    }
    return withCurrentYear;
  }

  return null;
}

function parseRenewalDate(text, fallbackDate) {
  const candidates = parseDateCandidates(text);
  for (const raw of candidates) {
    const parsed = parseDateCandidate(raw);
    if (parsed) return toISODateLocal(parsed);
  }

  if (fallbackDate) {
    const parsedFallback = new Date(fallbackDate);
    if (!Number.isNaN(parsedFallback.getTime())) {
      return toISODateLocal(parsedFallback);
    }
  }

  return null;
}

function parseVendor(from, subject) {
  const fromValue = String(from || "").trim();

  const displayNameMatch = fromValue.match(/^"?([^"<@]+?)"?\s*<[^>]+>$/);
  if (displayNameMatch) {
    const displayName = displayNameMatch[1].trim().replace(/\s+/g, " ");
    if (displayName && displayName.length > 1) return displayName;
  }

  if (from) {
    const emailMatch = from.match(/[A-Z0-9._%+-]+@([A-Z0-9.-]+\.[A-Z]{2,})/i);
    if (emailMatch) {
      const parts = emailMatch[1]
        .toLowerCase()
        .split(".")
        .map((part) => part.trim())
        .filter(Boolean);

      if (parts.length) {
        const candidate = parts.find((part) => !GENERIC_DOMAIN_PARTS.has(part)) || parts[0];
        if (candidate) {
          return candidate.charAt(0).toUpperCase() + candidate.slice(1);
        }
      }
    }
  }

  if (subject) {
    const subjectMatch = subject.match(/^([A-Za-z0-9&\s-]{2,40})/);
    if (subjectMatch) return subjectMatch[1].trim();
  }

  return "Unknown";
}

function computeConfidence({ renewalDate, amount, cancelUrl, isTrial, frequency, currency }) {
  let score = 35;
  if (renewalDate) score += 30;
  if (amount !== null) score += 15;
  if (currency) score += 5;
  if (cancelUrl) score += 10;
  if (isTrial) score += 5;
  if (frequency !== "unknown") score += 5;
  return Math.min(score, 100);
}

function analyzeEmail(email) {
  const subject = email.subject || "";
  const from = email.from || "";
  const body = email.body || email.snippet || "";
  const combined = `${subject}\n${body}`;
  const normalized = normalizeText(combined);

  const renewalDate = parseRenewalDate(combined, null);
  const money = parseAmountDetails(combined);
  const cancelUrl = parseCancelUrl(combined);
  const frequency = parseFrequency(combined);
  const isTrial = /free trial|trial ending|trial ends|trial expires/i.test(normalized);
  const isLikelyRenewal = /renew|billing|subscription|trial|autopay|charge|membership|invoice|receipt/i.test(
    normalized,
  );
  const vendor = parseVendor(from, subject);
  const daysUntil = dayDiffFromToday(renewalDate);
  const confidence = computeConfidence({
    renewalDate,
    amount: money.amount,
    cancelUrl,
    isTrial,
    frequency,
    currency: money.currency,
  });

  return {
    vendor,
    subject,
    from,
    sourceDate: email.date || null,
    renewalDate,
    daysUntil,
    amount: money.amount,
    currency: money.currency,
    frequency,
    isTrial,
    cancelUrl,
    isLikelyRenewal,
    confidence,
  };
}

function isStrongRenewalSignal(item) {
  if (!item.renewalDate || !item.isLikelyRenewal) return false;
  if (typeof item.daysUntil === "number" && (item.daysUntil < -30 || item.daysUntil > 500)) {
    return false;
  }
  if (item.confidence >= 60) return true;
  if (item.amount !== null) return true;
  if (item.cancelUrl) return true;
  if (item.frequency !== "unknown") return true;
  if (item.isTrial) return true;
  return false;
}

function enrichMissingAmountFromContext(renewals, allAnalyzed) {
  const candidatesByVendor = new Map();

  for (const item of allAnalyzed) {
    if (!item.vendor || item.amount === null) continue;
    if (!candidatesByVendor.has(item.vendor)) candidatesByVendor.set(item.vendor, []);
    candidatesByVendor.get(item.vendor).push({
      amount: item.amount,
      currency: item.currency,
      ts: parseMessageDate(item.sourceDate),
      frequency: item.frequency,
    });
  }

  for (const renewal of renewals) {
    if (renewal.amount !== null) continue;
    const vendorCandidates = candidatesByVendor.get(renewal.vendor) || [];
    if (!vendorCandidates.length) continue;

    vendorCandidates.sort((a, b) => b.ts - a.ts);
    const best = vendorCandidates[0];

    renewal.amount = best.amount;
    renewal.currency = renewal.currency || best.currency || null;
    if (renewal.frequency === "unknown" && best.frequency !== "unknown") {
      renewal.frequency = best.frequency;
    }
    renewal.amountInferred = true;
    renewal.confidence = Math.min(100, renewal.confidence + 8);
  }

  return renewals;
}

function parseRawBlocks(rawText) {
  const blocks = (rawText || "")
    .split(/\n\s*={3,}\s*\n/g)
    .map((chunk) => chunk.trim())
    .filter(Boolean);

  return blocks.map((block) => {
    const lines = block.split("\n");
    const bodyLines = [];
    const email = { subject: "", from: "", date: "", body: "" };

    for (const line of lines) {
      if (/^subject:/i.test(line)) {
        email.subject = line.replace(/^subject:/i, "").trim();
      } else if (/^from:/i.test(line)) {
        email.from = line.replace(/^from:/i, "").trim();
      } else if (/^date:/i.test(line)) {
        email.date = line.replace(/^date:/i, "").trim();
      } else {
        bodyLines.push(line);
      }
    }

    email.body = bodyLines.join("\n").trim();
    return email;
  });
}

module.exports = {
  analyzeEmail,
  parseAmountDetails,
  parseRawBlocks,
  parseRenewalDate,
  gmailMessageToEmail,
  isStrongRenewalSignal,
  enrichMissingAmountFromContext,
  _internal: {
    normalizeText,
  },
};
