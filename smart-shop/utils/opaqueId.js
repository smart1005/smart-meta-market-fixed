const crypto = require("crypto");

// A stable id that cannot be reversed into the user id without the server
// secret. Same inputs -> same id, so "one application per person per job"
// still works with .create().
const opaqueId = (...parts) => {
  const secret = process.env.OPAQUE_ID_SECRET;
  if (!secret || secret.length < 16) {
    throw new Error(
      "OPAQUE_ID_SECRET is missing or shorter than 16 characters.",
    );
  }
  return crypto
    .createHmac("sha256", secret)
    .update(parts.join(":"))
    .digest("hex")
    .slice(0, 32);
};

module.exports = { opaqueId };
