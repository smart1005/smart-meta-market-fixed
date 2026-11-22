const axios = require("axios");
const logger = require("../utils/logger");
const { db, admin } = require("../config/firebase");
const { buildLocationData } = require("../utils/LocationLookup");
const { normalizeNgPhone } = require("../utils/phone");
const { checkUsername } = require("../utils/username");
const {
  RESEND_SECONDS,
  getOtpMode,
  consumeSendQuota,
  sendWhatsAppCode,
} = require("../utils/otp");
const {
  PENDING_HOURS,
  newToken,
  hashToken,
  findPendingByToken,
  isExpired,
  isUsernameAvailable,
  buildOtp,
  checkCode,
  finalizeRegistration,
} = require("../utils/registration");
const {
  createUserAtomically,
  mapFirebaseAdminErrorCode,
} = require("./authController");

const ts = (date) => admin.firestore.Timestamp.fromDate(date);

const sendVerificationEmail = async (email, password) => {
  const apiKey = process.env.FIREBASE_API_KEY;
  if (!apiKey) {
    logger.error("Missing FIREBASE_API_KEY for the verification email.");
    return false;
  }
  try {
    const signIn = await axios.post(
      `https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${apiKey}`,
      { email, password, returnSecureToken: true },
    );
    await axios.post(
      `https://identitytoolkit.googleapis.com/v1/accounts:sendOobCode?key=${apiKey}`,
      { requestType: "VERIFY_EMAIL", idToken: signIn.data.idToken },
    );
    return true;
  } catch (err) {
    logger.error(
      { err: err.response?.data || err.message },
      "Verification email failed to send",
    );
    return false;
  }
};

// An Auth user that never became a real account (no users doc) must not block
// the real owner of that email: wipe it and let this sign-up proceed.
const clearUnfinishedSignup = async (email) => {
  let existing;
  try {
    existing = await admin.auth().getUserByEmail(email);
  } catch {
    return false;
  }
  const account = await db.collection("users").doc(existing.uid).get();
  if (account.exists) return false;
  await db
    .collection("pendingRegistrations")
    .doc(existing.uid)
    .delete()
    .catch(() => {});
  await admin
    .auth()
    .deleteUser(existing.uid)
    .catch(() => {});
  return true;
};

const registerVendor = async (req, res) => {
  try {
    const {
      email,
      password,
      name,
      phone,
      businessName,
      vendorType,
      state,
      lga,
    } = req.body;

    if (!email || !password) {
      return res
        .status(400)
        .json({ message: "Email and password are required." });
    }

    const normalizedPhone = normalizeNgPhone(phone);
    if (!normalizedPhone) {
      return res
        .status(400)
        .json({ message: "Enter a valid Nigerian phone number." });
    }

    const uname = checkUsername(req.body.username);
    if (!uname.ok) return res.status(400).json({ message: uname.message });
    // The username IS the public name: no separate display name.
    const displayName = uname.username;

    const wantsVendorProfile = Boolean(vendorType);
    if (wantsVendorProfile && !businessName) {
      return res.status(400).json({ message: "Business name is required." });
    }
    if (wantsVendorProfile && !["product", "service"].includes(vendorType)) {
      return res
        .status(400)
        .json({ message: "vendorType must be 'product' or 'service'." });
    }
    if (wantsVendorProfile && (!state || !lga)) {
      return res.status(400).json({ message: "State and LGA are required." });
    }
    const locationData = wantsVendorProfile
      ? buildLocationData(state, lga)
      : null;
    if (wantsVendorProfile && !locationData) {
      return res.status(400).json({
        message:
          "Invalid state/LGA combination. Please select from the provided list.",
      });
    }

    // Friendly early checks. Nothing is claimed yet: the phone number and the
    // username are only claimed when the account is finalized.
    const phoneLock = await db
      .collection("phoneRegistrationLocks")
      .doc(normalizedPhone)
      .get();
    if (phoneLock.exists) {
      return res
        .status(409)
        .json({
          message:
            "This phone number is already registered to another account.",
        });
    }
    if (!(await isUsernameAvailable(uname.username))) {
      return res
        .status(409)
        .json({ message: "That username is already taken." });
    }

    const mode = getOtpMode();
    if (mode !== "off" && !(await consumeSendQuota(normalizedPhone))) {
      return res
        .status(429)
        .json({
          message:
            "Too many codes requested for this number. Please try again in an hour.",
        });
    }

    const token = newToken();
    let code = null;

    const createPending = (record) => {
      const built = mode === "off" ? null : buildOtp(record.uid);
      code = built ? built.code : null;
      return db
        .collection("pendingRegistrations")
        .doc(record.uid)
        .set({
          tokenHash: hashToken(token),
          name,
          displayName,
          email,
          username: uname.username,
          usernameLower: uname.username,
          phone,
          phoneNormalized: normalizedPhone,
          vendor: wantsVendorProfile
            ? { businessName, vendorType, location: locationData }
            : null,
          phoneVerified: false,
          otp: built ? built.otp : null,
          createdAt: ts(new Date()),
          expiresAt: ts(new Date(Date.now() + PENDING_HOURS * 3600000)),
        });
    };

    const payload = {
      email,
      password,
      displayName: displayName || businessName,
    };
    let userRecord;
    try {
      userRecord = await createUserAtomically(payload, createPending);
    } catch (err) {
      if (
        err.code === "auth/email-already-exists" &&
        (await clearUnfinishedSignup(email))
      ) {
        userRecord = await createUserAtomically(payload, createPending);
      } else {
        throw err;
      }
    }

    if (mode !== "off") {
      try {
        await sendWhatsAppCode(normalizedPhone, code);
      } catch (sendError) {
        logger.error(
          { err: sendError.response?.data || sendError.message },
          "Could not send the WhatsApp code",
        );
        await db
          .collection("pendingRegistrations")
          .doc(userRecord.uid)
          .delete()
          .catch(() => {});
        await admin
          .auth()
          .deleteUser(userRecord.uid)
          .catch(() => {});
        return res
          .status(502)
          .json({
            message: "We couldn't send the WhatsApp code. Please try again.",
          });
      }
    }

    const emailSent = await sendVerificationEmail(email, password);

    return res.status(201).json({
      message: emailSent
        ? mode === "off"
          ? "Almost done. Please check your email to verify your account, then log in."
          : "Almost done. Enter the code we sent to your WhatsApp and verify your email."
        : "We saved your sign-up but couldn't send the verification email. Please contact support.",
      vendorId: userRecord.uid,
      registrationToken: token,
      phoneCodeRequired: mode !== "off",
    });
  } catch (error) {
    logger.error({ err: error }, "Error starting registration");
    const friendly = mapFirebaseAdminErrorCode(error);
    if (error.code === "REGISTRATION_IN_PROGRESS") {
      return res
        .status(409)
        .json({
          message:
            "This email is already being registered. Please wait a moment and try again.",
        });
    }
    return res.status(friendly ? 400 : 500).json({
      message:
        friendly ||
        "Something went wrong creating your account. Please try again.",
    });
  }
};

const finishIfReady = async (uid, res) => {
  const authUser = await admin.auth().getUser(uid);
  if (!authUser.emailVerified) {
    return res.status(200).json({
      accountCreated: false,
      message:
        "Phone verified. Now verify your email (check your inbox), then log in.",
    });
  }
  try {
    await finalizeRegistration(uid);
  } catch (e) {
    if (e.code === "PHONE_IN_USE") {
      return res
        .status(409)
        .json({
          message:
            "This phone number is already registered to another account. Please register again with a different number.",
        });
    }
    if (e.code === "USERNAME_TAKEN") {
      return res
        .status(409)
        .json({
          message:
            "That username was taken while you were signing up. Please register again with a different username.",
        });
    }
    throw e;
  }
  return res
    .status(201)
    .json({
      accountCreated: true,
      message: "Your account is ready. You can log in now.",
    });
};

const verifyPhone = async (req, res) => {
  try {
    if (getOtpMode() === "off") {
      return res
        .status(400)
        .json({ message: "Phone verification is not turned on." });
    }
    const pending = await findPendingByToken(req.body.registrationToken);
    if (!pending) {
      return res
        .status(404)
        .json({
          message: "Sign-up not found or expired. Please register again.",
        });
    }
    if (isExpired(pending)) {
      return res
        .status(410)
        .json({ message: "This sign-up expired. Please register again." });
    }

    const result = await checkCode(pending.id, req.body.code);
    switch (result.status) {
      case "ok":
        return finishIfReady(pending.id, res);
      case "wrong":
        return res
          .status(400)
          .json({ message: "Wrong code.", attemptsLeft: result.attemptsLeft });
      case "locked":
        return res
          .status(429)
          .json({ message: "Too many wrong tries. Request a new code." });
      case "expired":
        return res
          .status(400)
          .json({ message: "That code has expired. Request a new one." });
      default:
        return res
          .status(400)
          .json({ message: "No code is active. Request a new one." });
    }
  } catch (error) {
    logger.error({ err: error }, "Error verifying phone code");
    return res
      .status(500)
      .json({ message: "Something went wrong. Please try again." });
  }
};

const resendPhoneCode = async (req, res) => {
  try {
    if (getOtpMode() === "off") {
      return res
        .status(400)
        .json({ message: "Phone verification is not turned on." });
    }
    const pending = await findPendingByToken(req.body.registrationToken);
    if (!pending || isExpired(pending)) {
      return res
        .status(404)
        .json({
          message: "Sign-up not found or expired. Please register again.",
        });
    }
    if (pending.phoneVerified) {
      return res
        .status(400)
        .json({ message: "Your phone is already verified." });
    }

    const last = pending.otp ? pending.otp.lastSentAt.toMillis() : 0;
    const wait = Math.ceil((last + RESEND_SECONDS * 1000 - Date.now()) / 1000);
    if (wait > 0) {
      return res
        .status(429)
        .json({
          message: `Please wait ${wait} seconds before asking for a new code.`,
          retryAfterSeconds: wait,
        });
    }
    if (!(await consumeSendQuota(pending.phoneNormalized))) {
      return res
        .status(429)
        .json({
          message:
            "Too many codes requested for this number. Please try again in an hour.",
        });
    }

    const { code, otp } = buildOtp(pending.id);
    await db.collection("pendingRegistrations").doc(pending.id).update({ otp });
    try {
      await sendWhatsAppCode(pending.phoneNormalized, code);
    } catch (sendError) {
      logger.error(
        { err: sendError.response?.data || sendError.message },
        "Could not resend the WhatsApp code",
      );
      return res
        .status(502)
        .json({
          message: "We couldn't send the WhatsApp code. Please try again.",
        });
    }
    return res.status(200).json({ message: "A new code has been sent." });
  } catch (error) {
    logger.error({ err: error }, "Error resending phone code");
    return res
      .status(500)
      .json({ message: "Something went wrong. Please try again." });
  }
};

const usernameAvailable = async (req, res) => {
  try {
    const check = checkUsername(req.query.username);
    if (!check.ok) {
      return res
        .status(200)
        .json({
          available: false,
          reason: check.reason,
          message: check.message,
        });
    }
    const free = await isUsernameAvailable(check.username);
    return res
      .status(200)
      .json(
        free
          ? { available: true }
          : {
              available: false,
              reason: "taken",
              message: "That username is already taken.",
            },
      );
  } catch (error) {
    logger.error({ err: error }, "Error checking username");
    return res
      .status(500)
      .json({ message: "Something went wrong. Please try again." });
  }
};

const emailAvailable = async (req, res) => {
  try {
    const email = String(req.query.email || "")
      .trim()
      .toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res
        .status(200)
        .json({
          available: false,
          reason: "invalid",
          message: "Enter a valid email address.",
        });
    }
    let authUser;
    try {
      authUser = await admin.auth().getUserByEmail(email);
    } catch (e) {
      if (e.code === "auth/user-not-found")
        return res.status(200).json({ available: true });
      throw e;
    }
    // A login with no account behind it is an unfinished sign-up: not taken.
    const account = await db.collection("users").doc(authUser.uid).get();
    return res
      .status(200)
      .json(
        account.exists
          ? {
              available: false,
              reason: "taken",
              message: "An account with this email already exists.",
            }
          : { available: true },
      );
  } catch (error) {
    logger.error({ err: error }, "Error checking email");
    return res
      .status(500)
      .json({ message: "Something went wrong. Please try again." });
  }
};

const phoneAvailable = async (req, res) => {
  try {
    const normalized = normalizeNgPhone(req.query.phone);
    if (!normalized) {
      return res
        .status(200)
        .json({
          available: false,
          reason: "invalid",
          message: "Enter a valid Nigerian phone number.",
        });
    }
    const lock = await db
      .collection("phoneRegistrationLocks")
      .doc(normalized)
      .get();
    return res
      .status(200)
      .json(
        lock.exists
          ? {
              available: false,
              reason: "taken",
              message:
                "This phone number is already registered to another account.",
            }
          : { available: true },
      );
  } catch (error) {
    logger.error({ err: error }, "Error checking phone");
    return res
      .status(500)
      .json({ message: "Something went wrong. Please try again." });
  }
};

module.exports = {
  registerVendor,
  verifyPhone,
  resendPhoneCode,
  usernameAvailable,
  emailAvailable,
  phoneAvailable,
};
