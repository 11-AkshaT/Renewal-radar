const SESSION_COOKIE_NAME = "renewal_radar_sid";
const OAUTH_STATE_TTL_MS = 10 * 60 * 1000;

const GMAIL_SCOPES = [
  "https://www.googleapis.com/auth/gmail.readonly",
  "https://www.googleapis.com/auth/userinfo.email",
];

const DEFAULT_SYNC_TERMS =
  "(renew OR renewal OR billing OR subscription OR trial OR invoice OR receipt OR membership OR autopay OR charged)";

const CURRENCY_SYMBOLS = {
  $: "USD",
  "₹": "INR",
  "€": "EUR",
  "£": "GBP",
  "¥": "JPY",
};

const CURRENCY_CODES = [
  "USD",
  "INR",
  "EUR",
  "GBP",
  "JPY",
  "AUD",
  "CAD",
  "SGD",
  "AED",
  "SAR",
  "CHF",
  "CNY",
  "HKD",
  "NOK",
  "SEK",
  "DKK",
  "NZD",
  "ZAR",
  "BRL",
  "MXN",
  "KRW",
  "RUB",
];

const MONTHLY_WORDS = ["monthly", "per month", "/mo"];
const YEARLY_WORDS = ["yearly", "annually", "annual", "per year", "/yr"];
const QUARTERLY_WORDS = ["quarterly", "every 3 months", "per quarter"];

const GENERIC_DOMAIN_PARTS = new Set([
  "mail",
  "email",
  "info",
  "support",
  "help",
  "notifications",
  "notification",
  "updates",
  "news",
  "noreply",
  "no-reply",
  "mailer",
  "billing",
  "account",
  "accounts",
]);

const AMOUNT_CONTEXT_POSITIVE = [
  "renew",
  "renewal",
  "billing",
  "billed",
  "bill",
  "charged",
  "charge",
  "subscription",
  "membership",
  "plan",
  "trial",
  "total",
  "due",
  "price",
  "amount",
];

const AMOUNT_CONTEXT_NEGATIVE = ["tax", "gst", "vat", "discount", "coupon", "off"];

module.exports = {
  SESSION_COOKIE_NAME,
  OAUTH_STATE_TTL_MS,
  GMAIL_SCOPES,
  DEFAULT_SYNC_TERMS,
  CURRENCY_SYMBOLS,
  CURRENCY_CODES,
  MONTHLY_WORDS,
  YEARLY_WORDS,
  QUARTERLY_WORDS,
  GENERIC_DOMAIN_PARTS,
  AMOUNT_CONTEXT_POSITIVE,
  AMOUNT_CONTEXT_NEGATIVE,
};
