// Usernames are unique, case-insensitive handles. We store them lowercase.
const RESERVED = new Set([
  "admin",
  "administrator",
  "support",
  "help",
  "smart",
  "smartmeta",
  "smartmetamarket",
  "official",
  "moderator",
  "mod",
  "staff",
  "system",
  "root",
  "null",
  "undefined",
  "api",
  "vendor",
  "vendors",
  "job",
  "jobs",
  "browse",
  "dashboard",
  "login",
  "register",
  "signup",
  "www",
  "security",
  "service",
  "services",
  "product",
  "products",
  "review",
  "reviews",
  "report",
]);

// 3-20 chars: letters, digits, "." and "_" inside; must start and end with a
// letter or digit; no two specials in a row.
const PATTERN = /^[a-z0-9](?:[a-z0-9]|[._](?=[a-z0-9])){1,18}[a-z0-9]$/;

const normalizeUsername = (raw) =>
  String(raw || "")
    .trim()
    .toLowerCase();

// Returns { ok: true, username } or { ok: false, reason, message }.
const checkUsername = (raw) => {
  const username = normalizeUsername(raw);
  if (!PATTERN.test(username)) {
    return {
      ok: false,
      reason: "invalid",
      message:
        "Username must be 3-20 characters: letters, numbers, dot or underscore, starting and ending with a letter or number.",
    };
  }
  if (RESERVED.has(username)) {
    return {
      ok: false,
      reason: "reserved",
      message: "That username is not available.",
    };
  }
  return { ok: true, username };
};

module.exports = { normalizeUsername, checkUsername, RESERVED };
