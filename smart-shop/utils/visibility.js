const { db, admin } = require("../config/firebase");
const { isUserSubscriptionActive } = require("./subscription");

// Everything an owner publishes carries `visibleUntil` (the owner's
// subscription expiry). Add "jobs" and "vendorCollections" here when they
// are built, and the same sync will cover them.
const LISTING_COLLECTIONS = [
  { name: "products", field: "vendorId" },
  { name: "services", field: "vendorId" },
  { name: "jobs", field: "ownerId" },
  { name: "applications", field: "applicantId" },
];
const BATCH_SIZE = 400;

// An approved job stays live this many days (never longer than the owner's subscription).
const jobLifetimeDays = () => {
  const n = Number(process.env.JOB_LIFETIME_DAYS);
  return Number.isFinite(n) && n > 0 ? n : 5;
};
const newJobExpiry = (from = new Date()) =>
  new Date(from.getTime() + jobLifetimeDays() * 24 * 60 * 60 * 1000);
const toDate = (v) => (v?.toDate ? v.toDate() : v ? new Date(v) : null);

// visibleUntil for a job = the earlier of the subscription date and the job's own expiry.
// A null subscription date (unsubscribed) keeps it hidden.
const jobVisibleUntil = (subscriptionVisibleUntil, expiresAt) => {
  const sub = toDate(subscriptionVisibleUntil);
  if (!sub) return null;
  const exp = toDate(expiresAt);
  return exp && exp < sub ? exp : sub;
};

// The value to stamp on listings: expiry date if the account is active,
// otherwise null (null = hidden everywhere).
const visibleUntilFor = (userData) =>
  isUserSubscriptionActive(userData) ? userData.subscriptionExpiry : null;

// Stamps visibleUntil on the owner's vendor profile and all their listings.
const syncOwnerVisibility = async (uid, visibleUntil) => {
  const refs = [];
  const jobPatches = new Map(); // job ref path -> fields for that job only

  const profileRef = db.collection("vendorProfiles").doc(uid);
  const profileSnap = await profileRef.get();
  if (profileSnap.exists) refs.push(profileRef);

  for (const { name, field } of LISTING_COLLECTIONS) {
    const snap = await db.collection(name).where(field, "==", uid).get();
    snap.docs
      // jobs waiting for (or refused by) an admin stay hidden whatever the subscription says
      .filter((d) => !["pending", "rejected"].includes(d.data().moderation))
      .forEach((d) => {
        refs.push(d.ref);
        if (name !== "jobs") return;
        // Approved jobs have a 5-day life. If it was waiting for the owner to
        // subscribe, the clock starts the moment it first goes live.
        let expiresAt = d.data().expiresAt || null;
        if (d.data().moderation === "approved" && visibleUntil && !expiresAt) {
          expiresAt = admin.firestore.Timestamp.fromDate(newJobExpiry());
        }
        jobPatches.set(d.ref, {
          ...(expiresAt && !d.data().expiresAt ? { expiresAt } : {}),
          visibleUntil: jobVisibleUntil(visibleUntil, expiresAt),
        });
      });
  }

  for (let i = 0; i < refs.length; i += BATCH_SIZE) {
    const batch = db.batch();
    refs
      .slice(i, i + BATCH_SIZE)
      .forEach((ref) =>
        batch.update(
          ref,
          jobPatches.get(ref) || { visibleUntil: visibleUntil || null },
        ),
      );
    await batch.commit();
  }

  return refs.length;
};

// Convenience: reads the user's account, then syncs from it.
const syncOwnerVisibilityFromAccount = async (uid) => {
  const userSnap = await db.collection("users").doc(uid).get();
  if (!userSnap.exists) return 0;
  return syncOwnerVisibility(uid, visibleUntilFor(userSnap.data()));
};

module.exports = {
  jobLifetimeDays,
  newJobExpiry,
  jobVisibleUntil,
  visibleUntilFor,
  syncOwnerVisibility,
  syncOwnerVisibilityFromAccount,
};
