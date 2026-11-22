const crypto = require("crypto");
const axios = require("axios");
const logger = require("./logger");
const { db, admin } = require("../config/firebase");
const { opaqueId } = require("./opaqueId");

const OTP_MINUTES = 10;
const MAX_ATTEMPTS = 5;
const RESEND_SECONDS = 60;
const MAX_CODES_PER_HOUR = 5;

// off  = no phone code at all (test mode, signup works as before)
// dev  = code is printed in the server terminal, nothing is sent
// live = code is sent through the WhatsApp Cloud API
const getOtpMode = () => {
  const mode = (process.env.OTP_MODE || "off").trim().toLowerCase();
  return ["off", "dev", "live"].includes(mode) ? mode : "off";
};

// Call once at startup: production must never run without real verification.
const assertOtpConfig = () => {
  if (process.env.NODE_ENV === "production" && getOtpMode() !== "live") {
    throw new Error("OTP_MODE must be 'live' when NODE_ENV is 'production'.");
  }
};

const generateCode = () =>
  String(crypto.randomInt(0, 1000000)).padStart(6, "0");

const hashCode = (uid, code) => opaqueId("otp", uid, code);

const codesMatch = (a, b) => {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

// Counts codes sent to one phone number per hour (stops someone using us to
// spam a number). Returns false when the hourly limit is reached.
const consumeSendQuota = async (phoneNormalized) => {
  const ref = db.collection("otpThrottle").doc(phoneNormalized);
  const now = Date.now();
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const data = snap.exists ? snap.data() : null;
    const start = data ? data.windowStart.toMillis() : 0;
    if (!data || now - start > 3600000) {
      tx.set(ref, {
        windowStart: admin.firestore.Timestamp.fromDate(new Date(now)),
        count: 1,
      });
      return true;
    }
    if (data.count >= MAX_CODES_PER_HOUR) return false;
    tx.update(ref, { count: data.count + 1 });
    return true;
  });
};

// NOTE: the "live" branch follows Meta's documented Cloud API shape for an
// approved AUTHENTICATION template, but it has NOT been run against Meta yet.
const sendWhatsAppCode = async (phoneNormalized, code) => {
  const mode = getOtpMode();
  if (mode === "off") return;

  if (mode === "dev") {
    logger.info(`[OTP dev] code for ${phoneNormalized}: ${code}`);
    // eslint-disable-next-line no-console
    console.log(`\n[OTP dev] WhatsApp code for ${phoneNormalized}: ${code}\n`);
    return;
  }

  const phoneId = process.env.WHATSAPP_PHONE_NUMBER_ID;
  const token = process.env.WHATSAPP_ACCESS_TOKEN;
  if (!phoneId || !token) {
    throw new Error(
      "WHATSAPP_PHONE_NUMBER_ID and WHATSAPP_ACCESS_TOKEN are required when OTP_MODE=live.",
    );
  }
  const version = process.env.WHATSAPP_API_VERSION || "v21.0";
  await axios.post(
    `https://graph.facebook.com/${version}/${phoneId}/messages`,
    {
      messaging_product: "whatsapp",
      to: phoneNormalized,
      type: "template",
      template: {
        name: process.env.WHATSAPP_OTP_TEMPLATE || "smart_otp",
        language: { code: "en" },
        components: [
          { type: "body", parameters: [{ type: "text", text: code }] },
          {
            type: "button",
            sub_type: "url",
            index: "0",
            parameters: [{ type: "text", text: code }],
          },
        ],
      },
    },
    { headers: { Authorization: `Bearer ${token}` }, timeout: 10000 },
  );
};

module.exports = {
  OTP_MINUTES,
  MAX_ATTEMPTS,
  RESEND_SECONDS,
  MAX_CODES_PER_HOUR,
  getOtpMode,
  assertOtpConfig,
  generateCode,
  hashCode,
  codesMatch,
  consumeSendQuota,
  sendWhatsAppCode,
};
