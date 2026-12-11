const { db, admin } = require("../config/firebase");
const logger = require("../utils/logger");
const { errInfo } = require("../utils/errorInfo");
const cloudinary = require("cloudinary").v2;
const { buildLocationData } = require("../utils/LocationLookup");
const {
  isUserSubscriptionActive,
  toPublicUser,
} = require("../utils/subscription");
const {
  syncOwnerVisibilityFromAccount,
  visibleUntilFor,
} = require("../utils/visibility");
const { clearVendorTypeCache } = require("../middleware/authMiddleware");
const { deleteImages } = require("../utils/cloudinaryCleanup");

// After removing a vendor profile (which deletes its reviews) a person must
// wait before becoming a vendor again, so bad reviews cannot be laundered.
const vendorCooldownDays = () => {
  const n = Number(process.env.VENDOR_COOLDOWN_DAYS);
  return Number.isFinite(n) && n >= 0 ? n : 10;
};
const cooldownEnd = (removedAt) => {
  const t = removedAt?.toDate
    ? removedAt.toDate().getTime()
    : removedAt
      ? new Date(removedAt).getTime()
      : 0;
  return t ? new Date(t + vendorCooldownDays() * 86400000) : null;
};

const MAX_PORTFOLIO_IMAGES = 10;
const MAX_CERTIFICATION_IMAGES = 5;

const extractPublicIdFromUrl = (url) => {
  if (!url || typeof url !== "string") return null;
  const cleanUrl = url.split("?")[0].split("#")[0];
  const match = cleanUrl.match(/\/([^/]+)\.[a-zA-Z0-9]+$/);
  if (match) {
    let folder = "portfolio";
    if (cleanUrl.includes("/profiles/")) folder = "profiles";
    else if (cleanUrl.includes("/certifications/")) folder = "certifications";
    else if (cleanUrl.includes("/portfolio/")) folder = "portfolio";
    return `smart-shop/${folder}/${match[1]}`;
  }
  return null;
};

const deleteCloudinaryImage = async (publicId) => {
  if (!publicId) return;
  try {
    await cloudinary.uploader.destroy(publicId);
  } catch (error) {
    logger.error({ detail: error.message }, "Error deleting image from Cloudinary");
  }
};

const getUploadedUrl = (file) => file?.secure_url || file?.path || null;

const updateVendorProfile = async (req, res) => {
  try {
    const vendorId = req.user.id;
    const vendorDoc = await db.collection("vendorProfiles").doc(vendorId).get();
    const vendorData = vendorDoc.data();

    const { whatsapp, availability, certification, about } = req.body;

    const updates = {};
    if (whatsapp) updates.whatsapp = whatsapp;

    if (availability) {
      let parsedAvailability = availability;
      if (typeof parsedAvailability === "string") {
        try {
          parsedAvailability = JSON.parse(parsedAvailability);
        } catch (err) {
          parsedAvailability = availability;
        }
      }
      if (parsedAvailability && typeof parsedAvailability === "object") {
        updates.availability = parsedAvailability;
      }
    }

    if (certification) updates.certification = certification;
    if (about) {
      if (about.length > 70) {
        return res
          .status(400)
          .json({ message: "About must be 70 characters or fewer" });
      }
      updates.about = about;
    }

    // NOTE: location is intentionally NOT handled here. Vendors must use
    // updateVendorLocation (state + LGA picker) so coordinates/geohash stay
    // consistent with the Nigeria LGA dataset instead of accepting arbitrary
    // free-text city/state values.

    // profile picture — single image, replace old one
    const profileImageFile = req.files?.profileImage?.[0] || req.file;
    if (profileImageFile) {
      const profileImageUrl = getUploadedUrl(profileImageFile);
      if (profileImageUrl) {
        if (vendorData?.profileImage) {
          const oldPublicId = extractPublicIdFromUrl(vendorData.profileImage);
          deleteCloudinaryImage(oldPublicId); // fire-and-forget: don't block the response on Cloudinary cleanup
        }
        updates.profileImage = profileImageUrl;
      }
    }

    // certification images — capped batch replace
    const certificationFiles = req.files?.certificationImages || [];
    if (certificationFiles.length > 0) {
      const newCertUrls = certificationFiles
        .map(getUploadedUrl)
        .filter(Boolean);

      if (newCertUrls.length > MAX_CERTIFICATION_IMAGES) {
        return res.status(400).json({
          message: `Maximum ${MAX_CERTIFICATION_IMAGES} certification images allowed`,
        });
      }

      if (newCertUrls.length > 0) {
        if (vendorData?.certificationImages?.length) {
          for (const oldUrl of vendorData.certificationImages) {
            const oldPublicId = extractPublicIdFromUrl(oldUrl);
            deleteCloudinaryImage(oldPublicId); // fire-and-forget: don't block the response on Cloudinary cleanup
          }
        }
        updates.certificationImages = newCertUrls;
      }
    }

    if (Object.keys(updates).length === 0) {
      return res.status(400).json({ message: "No update fields provided" });
    }

    await db.collection("vendorProfiles").doc(vendorId).update(updates);

    res.status(200).json({
      message: "Profile updated successfully",
    });
  } catch (error) {
    logger.error(errInfo(error), "Error updating vendor profile");
    res.status(500).json({
      message: "Something went wrong updating your profile. Please try again.",
    });
  }
};

// ── Update Vendor Location (state + LGA picker) ──
const updateVendorLocation = async (req, res) => {
  try {
    const { state, lga } = req.body;

    if (!state || !lga) {
      return res.status(400).json({ message: "State and LGA are required." });
    }

    const locationData = buildLocationData(state, lga);
    if (!locationData) {
      return res.status(400).json({
        message:
          "Invalid state/LGA combination. Please select from the provided list.",
      });
    }

    await db.collection("vendorProfiles").doc(req.user.id).update({
      location: locationData,
    });

    res.status(200).json({
      message: "Location updated successfully",
      location: locationData,
    });
  } catch (error) {
    logger.error(errInfo(error), "Error updating vendor location");
    res.status(500).json({
      message: "Something went wrong updating your location. Please try again.",
    });
  }
};

const getVendorProfile = async (req, res) => {
  try {
    const { id } = req.params;
    const [userDoc, vendorProfileDoc] = await Promise.all([
      db.collection("users").doc(id).get(),
      db.collection("vendorProfiles").doc(id).get(),
    ]);

    if (!userDoc.exists || !vendorProfileDoc.exists) {
      return res.status(404).json({ message: "Vendor not found" });
    }

    const user = userDoc.data();
    const vendorProfile = vendorProfileDoc.data();

    if (!isUserSubscriptionActive(user)) {
      return res.status(404).json({ message: "Vendor not found" });
    }

    // don't expose sensitive/internal fields
    const publicUser = toPublicUser(user);
    const { subscriptionExpiry, lastPayment, ...publicVendorProfile } =
      vendorProfile;

    res.status(200).json({
      vendor: { id, ...publicUser, ...publicVendorProfile },
    });
  } catch (error) {
    logger.error(errInfo(error), "Error fetching vendor profile");
    res.status(500).json({
      message:
        "Unable to load this vendor's profile right now. Please try again.",
    });
  }
};

const getVendors = async (req, res) => {
  try {
    const pageSize = Math.min(parseInt(req.query.limit, 10) || 200, 200);
    const { cursor } = req.query;

    let query = db
      .collection("vendorProfiles")
      .where("visibleUntil", ">", new Date())
      .orderBy("visibleUntil", "desc")
      .limit(pageSize + 1);

    if (cursor) {
      const cursorDoc = await db.collection("vendorProfiles").doc(cursor).get();
      if (cursorDoc.exists) query = query.startAfter(cursorDoc);
    }

    const snap = await query.get();
    let docs = snap.docs;
    let nextCursor = null;

    if (docs.length > pageSize) {
      docs = docs.slice(0, pageSize);
      nextCursor = docs[docs.length - 1].id;
    }

    if (docs.length === 0) {
      return res.status(200).json({ vendors: [], nextCursor: null });
    }

    const userDocs = await db.getAll(
      ...docs.map((d) => db.collection("users").doc(d.id)),
    );
    const usersById = new Map(
      userDocs.filter((d) => d.exists).map((d) => [d.id, d.data()]),
    );

    const vendors = docs
      .filter((doc) => usersById.has(doc.id))
      .map((doc) => {
        const { lastPayment, subscriptionExpiry, visibleUntil, ...profile } =
          doc.data();
        return {
          id: doc.id,
          ...toPublicUser(usersById.get(doc.id)),
          ...profile,
        };
      });

    res.status(200).json({ vendors, nextCursor });
  } catch (error) {
    logger.error(errInfo(error), "Error fetching vendors");
    res.status(500).json({
      message: "Unable to load vendors right now. Please try again.",
    });
  }
};

const updateVendorStatus = async (req, res) => {
  try {
    const { id } = req.params;
    const { subscriptionStatus } = req.body;

    if (!["active", "inactive", "suspended"].includes(subscriptionStatus)) {
      return res.status(400).json({ message: "Invalid status" });
    }

    const vendorDoc = await db.collection("users").doc(id).get();
    if (!vendorDoc.exists) {
      return res.status(404).json({ message: "Vendor not found" });
    }

    const statusUpdate = { subscriptionStatus };
    if (subscriptionStatus === "inactive") {
      statusUpdate.inactivatedAt = new Date();
    } else if (subscriptionStatus === "active") {
      statusUpdate.inactivatedAt = admin.firestore.FieldValue.delete();
    }

    await db.collection("users").doc(id).update(statusUpdate);
    await syncOwnerVisibilityFromAccount(id);

    res
      .status(200)
      .json({ message: `Vendor status updated to ${subscriptionStatus}` });
  } catch (error) {
    logger.error(errInfo(error), "Error updating vendor status");
    res.status(500).json({
      message: "Something went wrong updating vendor status. Please try again.",
    });
  }
};

const addPortfolioImages = async (req, res) => {
  try {
    if (!req.files || !Array.isArray(req.files) || req.files.length === 0) {
      return res.status(400).json({ message: "No images uploaded" });
    }

    const validImages = req.files.filter(
      (file) => file?.secure_url || file?.path,
    );
    if (validImages.length === 0) {
      return res.status(400).json({ message: "No valid images to upload" });
    }

    const imageUrls = validImages
      .map((file) => file?.secure_url || file?.path)
      .filter(Boolean);

    const vendorDoc = await db
      .collection("vendorProfiles")
      .doc(req.user.id)
      .get();
    const existingImages = vendorDoc.data().portfolioImages || [];

    if (existingImages.length + imageUrls.length > MAX_PORTFOLIO_IMAGES) {
      return res.status(400).json({
        message: `Portfolio can hold a maximum of ${MAX_PORTFOLIO_IMAGES} images. You currently have ${existingImages.length} — delete some before adding more.`,
      });
    }

    await db
      .collection("vendorProfiles")
      .doc(req.user.id)
      .update({
        portfolioImages: [...existingImages, ...imageUrls],
      });

    res.status(200).json({
      message: "Portfolio images uploaded successfully",
      images: imageUrls,
    });
  } catch (error) {
    logger.error(errInfo(error), "Error uploading portfolio images");
    res.status(500).json({
      message: "Something went wrong uploading your images. Please try again.",
    });
  }
};

const removePortfolioImage = async (req, res) => {
  try {
    const { imageUrl } = req.body;

    if (!imageUrl) {
      return res.status(400).json({ message: "imageUrl is required" });
    }

    const vendorDoc = await db
      .collection("vendorProfiles")
      .doc(req.user.id)
      .get();
    const existingImages = vendorDoc.data().portfolioImages || [];

    if (!existingImages.includes(imageUrl)) {
      return res
        .status(404)
        .json({ message: "Image not found in your portfolio" });
    }

    const updatedImages = existingImages.filter((url) => url !== imageUrl);

    const publicId = extractPublicIdFromUrl(imageUrl);
    deleteCloudinaryImage(publicId); // fire-and-forget: don't block the response on Cloudinary cleanup

    await db
      .collection("vendorProfiles")
      .doc(req.user.id)
      .update({ portfolioImages: updatedImages });

    res.status(200).json({
      message: "Portfolio image removed successfully",
      portfolioImages: updatedImages,
    });
  } catch (error) {
    logger.error(errInfo(error), "Error removing portfolio image");
    res.status(500).json({
      message: "Something went wrong removing that image. Please try again.",
    });
  }
};

const getAllVendorsForAdmin = async (req, res) => {
  try {
    const profileSnapshot = await db.collection("vendorProfiles").get();

    if (profileSnapshot.empty) {
      return res.status(200).json({ vendors: [] });
    }

    const userRefs = profileSnapshot.docs.map((doc) =>
      db.collection("users").doc(doc.id),
    );
    const userDocs = await db.getAll(...userRefs);
    const usersById = new Map(
      userDocs.filter((d) => d.exists).map((d) => [d.id, d.data()]),
    );

    const vendors = profileSnapshot.docs
      .filter((doc) => usersById.has(doc.id))
      .map((doc) => {
        const user = usersById.get(doc.id);
        const status =
          user.subscriptionStatus === "active" &&
          !isUserSubscriptionActive(user)
            ? "inactive"
            : user.subscriptionStatus;
        return {
          id: doc.id,
          ...user,
          ...doc.data(),
          subscriptionStatus: status,
        };
      });

    res.status(200).json({ vendors });
  } catch (error) {
    logger.error({ err: error }, "Error fetching vendors for admin");
    res.status(500).json({
      message: "Unable to load vendors right now. Please try again.",
    });
  }
};

// Authenticated: returns the logged-in vendor's OWN full profile, including
// subscriptionExpiry and lastPayment — fields the public getVendorProfile
// deliberately strips out (customers shouldn't see another vendor's
// billing info), which meant a vendor's own dashboard could never see
// their own expiry date either. This is the vendor-only equivalent.
const getMyVendorProfile = async (req, res) => {
  try {
    const id = req.user.id;
    const [userDoc, vendorProfileDoc] = await Promise.all([
      db.collection("users").doc(id).get(),
      db.collection("vendorProfiles").doc(id).get(),
    ]);

    if (!userDoc.exists) {
      return res.status(404).json({ message: "Account not found" });
    }

    const { password, ...account } = userDoc.data();
    const profile = vendorProfileDoc.exists ? vendorProfileDoc.data() : null;

    res.status(200).json({
      // the person's own account (includes their private subscription info)
      account: { id, ...account },
      // null when they haven't become a vendor yet
      vendor: profile ? { id, ...account, ...profile } : null,
      // null = free to become a vendor; a date = wait until then
      vendorCooldownUntil: (() => {
        const end = cooldownEnd(account.lastVendorRemovedAt);
        return end && end > new Date() ? end : null;
      })(),
    });
  } catch (error) {
    logger.error({ err: error }, "Error fetching own vendor profile");
    res.status(500).json({
      message: "Unable to load your profile right now. Please try again.",
    });
  }
};

// ── Become a vendor (a user picks ONE type: product or service) ──
const becomeVendor = async (req, res) => {
  try {
    const id = req.user.id;
    const { vendorType, state, lga } = req.body;
    const businessName = String(req.body.businessName || "").trim();

    if (!["product", "service"].includes(vendorType)) {
      return res
        .status(400)
        .json({ message: "Choose a vendor type: product or service." });
    }

    if (businessName.length < 2 || businessName.length > 80) {
      return res
        .status(400)
        .json({ message: "Business name must be 2 to 80 characters." });
    }

    if (!state || !lga) {
      return res.status(400).json({ message: "State and LGA are required." });
    }

    const location = buildLocationData(state, lga);
    if (!location) {
      return res.status(400).json({
        message:
          "Invalid state/LGA combination. Please select from the provided list.",
      });
    }

    const userSnap = await db.collection("users").doc(id).get();
    const waitUntil = cooldownEnd(
      userSnap.exists ? userSnap.data().lastVendorRemovedAt : null,
    );
    if (waitUntil && waitUntil > new Date()) {
      const daysLeft = Math.ceil((waitUntil - new Date()) / 86400000);
      return res.status(409).json({
        code: "VENDOR_COOLDOWN",
        daysLeft,
        message: `You removed your vendor profile recently. You can become a vendor again in ${daysLeft} day${daysLeft === 1 ? "" : "s"}.`,
      });
    }

    // create() fails if a profile already exists, so two taps can't make two
    try {
      await db
        .collection("vendorProfiles")
        .doc(id)
        .create({
          businessName,
          vendorType,
          location,
          visibleUntil: visibleUntilFor(req.user),
          createdAt: admin.firestore.Timestamp.fromDate(new Date()),
        });
    } catch (createError) {
      if (createError.code === 6) {
        return res.status(409).json({ message: "You are already a vendor." });
      }
      throw createError;
    }

    clearVendorTypeCache(id);

    res.status(201).json({
      message: `You are now a ${vendorType} vendor.`,
      vendor: { id, businessName, vendorType, location },
    });
  } catch (error) {
    logger.error({ err: error }, "Error creating vendor profile");
    res.status(500).json({
      message:
        "Unable to create your vendor profile right now. Please try again.",
    });
  }
};

// ── Remove vendor profile (deletes their listings too, so they can re-enter) ──
const removeVendorProfile = async (req, res) => {
  try {
    const id = req.user.id;

    if (req.body?.confirm !== true) {
      return res.status(400).json({
        message:
          "Please confirm. Removing your vendor profile also deletes your products, services and collections.",
      });
    }

    const profileRef = db.collection("vendorProfiles").doc(id);
    const profileSnap = await profileRef.get();

    if (!profileSnap.exists) {
      return res.status(404).json({ message: "You are not a vendor." });
    }

    const refs = [];
    // every picture this vendor ever uploaded, so Cloudinary is cleaned too
    const profileData = profileSnap.data();
    const imageUrls = [
      profileData.profileImage,
      ...(profileData.certificationImages || []),
      ...(profileData.portfolioImages || []),
    ];
    for (const name of [
      "products",
      "services",
      "vendorCollections",
      "reviews",
    ]) {
      const snap = await db.collection(name).where("vendorId", "==", id).get();
      snap.docs.forEach((d) => {
        refs.push(d.ref);
        const data = d.data();
        imageUrls.push(data.imageUrl, ...(data.imageUrls || []));
      });
    }
    // profile goes last: if anything fails midway, the user can simply retry
    refs.push(profileRef);

    for (let i = 0; i < refs.length; i += 400) {
      const batch = db.batch();
      refs.slice(i, i + 400).forEach((ref) => batch.delete(ref));
      await batch.commit();
    }

    clearVendorTypeCache(id);

    // start the wait before this person can become a vendor again
    // (the removal already happened, so a failure here is logged, not fatal)
    try {
      await db
        .collection("users")
        .doc(id)
        .update({
          lastVendorRemovedAt: admin.firestore.Timestamp.fromDate(new Date()),
        });
    } catch (e) {
      logger.error({ err: e }, "Could not record vendor removal time");
    }

    // only after the database is clean, so a failure never leaves broken links
    const images = await deleteImages(imageUrls);

    res.status(200).json({
      message: "Your vendor profile has been removed.",
      deleted: refs.length,
      imagesDeleted: images.attempted - images.failed,
    });
  } catch (error) {
    logger.error({ err: error }, "Error removing vendor profile");
    res.status(500).json({
      message:
        "Unable to remove your vendor profile right now. Please try again.",
    });
  }
};

// ── Admin grants or removes the "verified vendor" badge ──
const setVendorVerified = async (req, res) => {
  try {
    const { id } = req.params;
    const { verified } = req.body || {};

    if (typeof verified !== "boolean") {
      return res
        .status(400)
        .json({ message: "verified must be true or false." });
    }

    const ref = db.collection("vendorProfiles").doc(id);
    const snap = await ref.get();
    if (!snap.exists) {
      return res.status(404).json({ message: "Vendor not found." });
    }

    const at = admin.firestore.Timestamp.fromDate(new Date());
    await ref.update(
      verified
        ? { verified: true, verifiedAt: at }
        : { verified: false, verifiedAt: admin.firestore.FieldValue.delete() },
    );

    // who did it stays private (not on the public profile)
    await db.collection("adminActions").add({
      type: "vendor_verify",
      vendorId: id,
      verified,
      adminId: req.user.id,
      at,
    });

    res.status(200).json({
      message: verified ? "Vendor verified." : "Verification removed.",
    });
  } catch (error) {
    logger.error({ err: error }, "Error updating vendor verification");
    res
      .status(500)
      .json({ message: "Unable to update verification right now." });
  }
};

module.exports = {
  becomeVendor,
  removeVendorProfile,
  updateVendorProfile,
  getMyVendorProfile,
  updateVendorLocation,
  setVendorVerified,
  getVendorProfile,
  getVendors,
  updateVendorStatus,
  addPortfolioImages,
  removePortfolioImage,
  getAllVendorsForAdmin,
};
