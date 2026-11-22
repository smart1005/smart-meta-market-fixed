const crypto = require("crypto");
const logger = require("./logger");
const { db, admin } = require("../config/firebase");
const { buildTrialSubscription } = require("./subscription");
const {
  OTP_MINUTES,
  MAX_ATTEMPTS,
  getOtpMode,
  generateCode,
  hashCode,
  codesMatch,
} = require("./otp");

const PENDING_HOURS = 24;
const ts = (date) => admin.firestore.Timestamp.fromDate(date);
const pendingCol = () => db.collection("pendingRegistrations");
const fail = (code) => Object.assign(new Error(code), { code });

const newToken = () => crypto.randomBytes(24).toString("hex");
const hashToken = (token) =>
  crypto.createHash("sha256").update(String(token)).digest("hex");

const findPendingByToken = async (token) => {
  if (!token) return null;
  const snap = await pendingCol()
    .where("tokenHash", "==", hashToken(token))
    .limit(1)
    .get();
  if (snap.empty) return null;
  const doc = snap.docs[0];
  return { id: doc.id, ...doc.data() };
};

const isExpired = (pending) => pending.expiresAt.toMillis() < Date.now();

// A username is free when nobody owns it and no live, unfinished sign-up holds it.
const isUsernameAvailable = async (usernameLower, exceptUid = null) => {
  const lock = await db.collection("usernameLocks").doc(usernameLower).get();
  if (lock.exists) return false;
  const snap = await pendingCol()
    .where("usernameLower", "==", usernameLower)
    .get();
  return !snap.docs.some(
    (d) => d.id !== exceptUid && d.data().expiresAt.toMillis() > Date.now(),
  );
};

// Builds a fresh code. Returns { code, otp } where otp is what we store (hashed).
const buildOtp = (uid) => {
  const code = generateCode();
  const now = Date.now();
  return {
    code,
    otp: {
      hash: hashCode(uid, code),
      expiresAt: ts(new Date(now + OTP_MINUTES * 60000)),
      attempts: 0,
      lastSentAt: ts(new Date(now)),
    },
  };
};

// Checks a typed code. Wrong tries are counted inside a transaction so
// parallel guesses cannot get around the limit.
const checkCode = async (uid, code) =>
  db.runTransaction(async (tx) => {
    const ref = pendingCol().doc(uid);
    const snap = await tx.get(ref);
    if (!snap.exists) return { status: "no_pending" };
    const p = snap.data();
    if (!p.otp) return { status: "no_code" };
    if (p.otp.expiresAt.toMillis() < Date.now()) return { status: "expired" };
    if (p.otp.attempts >= MAX_ATTEMPTS) return { status: "locked" };

    if (!codesMatch(p.otp.hash, hashCode(uid, String(code)))) {
      const attempts = p.otp.attempts + 1;
      tx.update(ref, { otp: { ...p.otp, attempts } });
      return { status: "wrong", attemptsLeft: MAX_ATTEMPTS - attempts };
    }
    tx.update(ref, {
      phoneVerified: true,
      otp: admin.firestore.FieldValue.delete(),
    });
    return { status: "ok" };
  });

const claimLock = async (ref, uid, errorCode, claimed) => {
  try {
    await ref.create({ uid, createdAt: ts(new Date()) });
    claimed.push(ref);
  } catch (e) {
    if (e.code !== 6) throw e;
    const existing = await ref.get(); // a retry by the same person is fine
    if (!existing.exists || existing.data().uid !== uid) throw fail(errorCode);
  }
};

// Turns a verified pending sign-up into a real account. This is the ONLY place
// the phone number and username are claimed, and the only place the users
// document is created.
const finalizeRegistration = async (uid) => {
  const pendingRef = pendingCol().doc(uid);
  const snap = await pendingRef.get();
  if (!snap.exists) throw fail("NO_PENDING");
  const p = snap.data();
  const claimed = [];

  try {
    await claimLock(
      db.collection("phoneRegistrationLocks").doc(p.phoneNormalized),
      uid,
      "PHONE_IN_USE",
      claimed,
    );
    await claimLock(
      db.collection("usernameLocks").doc(p.usernameLower),
      uid,
      "USERNAME_TAKEN",
      claimed,
    );
  } catch (e) {
    await Promise.all(claimed.map((r) => r.delete().catch(() => {})));
    if (e.code === "PHONE_IN_USE" || e.code === "USERNAME_TAKEN") {
      // They lost the race: drop everything from this sign-up.
      await pendingRef.delete().catch(() => {});
      await admin
        .auth()
        .deleteUser(uid)
        .catch(() => {});
    }
    throw e;
  }

  try {
    const trial = buildTrialSubscription();
    const now = ts(new Date());
    await db
      .collection("users")
      .doc(uid)
      .set({
        name: p.name,
        displayName: p.displayName,
        username: p.usernameLower,
        email: p.email,
        phone: p.phone,
        phoneNormalized: p.phoneNormalized,
        phoneVerified: Boolean(p.phoneVerified),
        role: "user",
        ...trial,
        createdAt: now,
      });
    if (p.vendor) {
      await db.collection("vendorProfiles").doc(uid).set({
        businessName: p.vendor.businessName,
        vendorType: p.vendor.vendorType,
        location: p.vendor.location,
        visibleUntil: trial.subscriptionExpiry,
        createdAt: now,
      });
    }
    await pendingRef.delete();
  } catch (writeError) {
    await Promise.all(claimed.map((r) => r.delete().catch(() => {})));
    throw writeError;
  }
};

// Called by login when a verified-email person has no account document yet.
// Returns { respond: false } to carry on logging in, or { respond: true, status, body }.
const resolvePendingAtLogin = async (uid) => {
  const pendingRef = pendingCol().doc(uid);
  const snap = await pendingRef.get();
  if (!snap.exists) return { respond: false };
  const p = snap.data();

  if (isExpired(p)) {
    await pendingRef.delete().catch(() => {});
    await admin
      .auth()
      .deleteUser(uid)
      .catch(() => {});
    return {
      respond: true,
      status: 410,
      body: {
        message: "This sign-up expired. Please register again.",
        registrationExpired: true,
      },
    };
  }

  if (getOtpMode() !== "off" && !p.phoneVerified) {
    const token = newToken(); // we only store a hash, so we hand out a fresh one
    await pendingRef.update({ tokenHash: hashToken(token) });
    return {
      respond: true,
      status: 403,
      body: {
        message:
          "Please enter the code we sent to your WhatsApp to finish creating your account.",
        phoneNotVerified: true,
        registrationToken: token,
      },
    };
  }

  try {
    await finalizeRegistration(uid);
    return { respond: false };
  } catch (e) {
    if (e.code === "PHONE_IN_USE") {
      return {
        respond: true,
        status: 409,
        body: {
          message:
            "This phone number is already registered to another account. Please register again with a different number.",
        },
      };
    }
    if (e.code === "USERNAME_TAKEN") {
      return {
        respond: true,
        status: 409,
        body: {
          message:
            "That username was taken while you were signing up. Please register again with a different username.",
        },
      };
    }
    throw e;
  }
};

// Removes sign-ups that were never finished. Safe to run any time (cron later).
const cleanupExpiredPending = async (limit = 200) => {
  const snap = await pendingCol()
    .where("expiresAt", "<", ts(new Date()))
    .limit(limit)
    .get();
  let removed = 0;
  for (const doc of snap.docs) {
    const uid = doc.id;
    const account = await db.collection("users").doc(uid).get();
    if (!account.exists)
      await admin
        .auth()
        .deleteUser(uid)
        .catch(() => {});
    await doc.ref.delete();
    removed += 1;
  }
  logger.info({ removed }, "Cleaned up expired pending registrations");
  return removed;
};

module.exports = {
  PENDING_HOURS,
  newToken,
  hashToken,
  findPendingByToken,
  isExpired,
  isUsernameAvailable,
  buildOtp,
  checkCode,
  finalizeRegistration,
  resolvePendingAtLogin,
  cleanupExpiredPending,
};
