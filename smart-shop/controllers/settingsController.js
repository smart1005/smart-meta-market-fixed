const { db, admin } = require("../config/firebase");
const logger = require("../utils/logger");
const { checkUsername } = require("../utils/username");

const USERNAME_COOLDOWN_DAYS = 30;
const now = () => admin.firestore.Timestamp.fromDate(new Date());
const toMs = (v) =>
  v?.toDate ? v.toDate().getTime() : v ? new Date(v).getTime() : 0;

// Edit the private full name.
const updateMe = async (req, res) => {
  try {
    const name = String(req.body?.name ?? "").trim();
    if (name.length < 2 || name.length > 80) {
      return res
        .status(400)
        .json({ message: "Full name must be 2 to 80 characters." });
    }
    await db.collection("users").doc(req.user.id).update({
      name,
      updatedAt: now(),
    });
    res.status(200).json({ message: "Your details have been saved.", name });
  } catch (error) {
    logger.error({ err: error }, "Error updating account");
    res.status(500).json({ message: "Unable to save your details right now." });
  }
};

// The username is the public name. Old accounts have none and pick one freely;
// after that it can change once every 30 days. Names the person leaves behind
// are released for others.
const changeUsername = async (req, res) => {
  try {
    const uid = req.user.id;
    const check = checkUsername(req.body?.username);
    if (!check.ok) return res.status(400).json({ message: check.message });
    const username = check.username;

    const userRef = db.collection("users").doc(uid);
    const userSnap = await userRef.get();
    if (!userSnap.exists) {
      return res.status(404).json({ message: "Account not found." });
    }
    const user = userSnap.data();
    const oldUsername = user.username || null;

    if (oldUsername === username) {
      return res
        .status(400)
        .json({ message: "That is already your username." });
    }

    if (oldUsername && user.usernameChangedAt) {
      const next =
        toMs(user.usernameChangedAt) + USERNAME_COOLDOWN_DAYS * 86400000;
      if (next > Date.now()) {
        const daysLeft = Math.ceil((next - Date.now()) / 86400000);
        return res.status(409).json({
          code: "USERNAME_COOLDOWN",
          daysLeft,
          message: `You can change your username once every ${USERNAME_COOLDOWN_DAYS} days. Try again in ${daysLeft} day${daysLeft === 1 ? "" : "s"}.`,
        });
      }
    }

    // create() fails if the name is taken, so two people can never both get it
    const lockRef = db.collection("usernameLocks").doc(username);
    try {
      await lockRef.create({ uid, createdAt: now() });
    } catch (e) {
      if (e.code === 6) {
        return res
          .status(409)
          .json({ message: "That username is already taken." });
      }
      throw e;
    }

    try {
      await userRef.update({
        username,
        displayName: username,
        usernameChangedAt: now(),
        updatedAt: now(),
      });
    } catch (e) {
      await lockRef.delete().catch(() => {});
      throw e;
    }

    if (oldUsername) {
      await db
        .collection("usernameLocks")
        .doc(oldUsername)
        .delete()
        .catch(() => {});
    }

    // Reviews and applications keep a copy of the name; refresh those copies.
    let refreshed = 0;
    for (const [col, field, nameField] of [
      ["reviews", "reviewerId", "reviewerName"],
      ["applications", "applicantId", "applicantDisplayName"],
    ]) {
      const snap = await db.collection(col).where(field, "==", uid).get();
      for (let i = 0; i < snap.docs.length; i += 400) {
        const batch = db.batch();
        snap.docs
          .slice(i, i + 400)
          .forEach((d) => batch.update(d.ref, { [nameField]: username }));
        await batch.commit();
      }
      refreshed += snap.docs.length;
    }

    res.status(200).json({
      message: "Your username has been updated.",
      username,
      copiesUpdated: refreshed,
    });
  } catch (error) {
    logger.error({ err: error }, "Error changing username");
    res
      .status(500)
      .json({ message: "Unable to change your username right now." });
  }
};

module.exports = { updateMe, changeUsername };
