const express = require("express");
const router = express.Router();
const asyncHandler = require("../middleware/asyncHandler");
const {
  protect,
  restrictTo,
  checkSubscription,
} = require("../middleware/authMiddleware");
const { uploadPortfolio, uploadVendorProfile } = require("../config/cloudinary");
const {
  becomeVendor,
  removeVendorProfile,
  setVendorVerified,
  updateVendorProfile,
  updateVendorLocation,
  getVendorProfile,
  getVendors,
  addPortfolioImages,
  updateVendorStatus,
  removePortfolioImage,
  getAllVendorsForAdmin,
  getMyVendorProfile,
} = require("../controllers/vendorController");

router.get(
  "/me",
  protect,
  restrictTo("user"),
  asyncHandler(getMyVendorProfile),
);

router.post(
  "/become",
  protect,
  restrictTo("user"),
  checkSubscription,
  asyncHandler(becomeVendor),
);

router.delete(
  "/me",
  protect,
  restrictTo("vendor"),
  asyncHandler(removeVendorProfile),
);

router.patch(
  "/:id/verify",
  protect,
  restrictTo("admin", "superAdmin"),
  asyncHandler(setVendorVerified),
);

router.get("/", asyncHandler(getVendors));
router.get("/:id", asyncHandler(getVendorProfile));

router.get(
  "/admin/all",
  protect,
  restrictTo("admin", "superAdmin"),
  asyncHandler(getAllVendorsForAdmin),
);

router.put(
  "/profile",
  protect,
  restrictTo("vendor"),
  uploadVendorProfile.fields([
    { name: "profileImage", maxCount: 1 },
    { name: "certificationImages", maxCount: 5 },
  ]),
  asyncHandler(updateVendorProfile),
);

router.put(
  "/location",
  protect,
  restrictTo("vendor"),
  asyncHandler(updateVendorLocation),
);

router.post(
  "/portfolio",
  protect,
  restrictTo("vendor"),
  uploadPortfolio.array("images", 10),
  asyncHandler(addPortfolioImages),
);

router.delete(
  "/portfolio",
  protect,
  restrictTo("vendor"),
  asyncHandler(removePortfolioImage),
);

router.put(
  "/:id/status",
  protect,
  restrictTo("superAdmin"),
  asyncHandler(updateVendorStatus),
);

module.exports = router;
