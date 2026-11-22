const express = require("express");
const router = express.Router();
const {
  usernameAvailable,
  emailAvailable,
  phoneAvailable,
} = require("../controllers/registrationController");

// Live "is it taken?" checks for the sign-up form (mounted at /auth/check).
router.get("/username", usernameAvailable);
router.get("/email", emailAvailable);
router.get("/phone", phoneAvailable);

module.exports = router;
