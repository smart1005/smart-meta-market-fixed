const express = require("express");
const router = express.Router();
const asyncHandler = require("../middleware/asyncHandler");
const { protect, restrictTo } = require("../middleware/authMiddleware");
const {
  updateMe,
  changeUsername,
} = require("../controllers/settingsController");

router.patch("/me", protect, restrictTo("user"), asyncHandler(updateMe));
router.post(
  "/me/username",
  protect,
  restrictTo("user"),
  asyncHandler(changeUsername),
);

module.exports = router;
