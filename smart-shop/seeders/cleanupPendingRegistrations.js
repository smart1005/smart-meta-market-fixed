require("dotenv").config();
const { cleanupExpiredPending } = require("../utils/registration");

// Deletes sign-ups that were never finished (older than 24 hours) together
// with their unused login. Run by hand now; a scheduled job can call it later.
cleanupExpiredPending()
  .then((n) => {
    console.log(`Removed ${n} expired pending registration(s).`);
    process.exit(0);
  })
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
