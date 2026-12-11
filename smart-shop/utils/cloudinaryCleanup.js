const cloudinary = require("cloudinary").v2;
const logger = require("./logger");

// Only ever delete images that live in OUR folders, never anything else.
const FOLDERS = [
  "products",
  "services",
  "portfolio",
  "profiles",
  "certifications",
];
const PATTERN = new RegExp(
  `/(smart-shop/(?:${FOLDERS.join("|")})/[^/.]+)\\.[a-zA-Z0-9]+$`,
);

// "https://res.cloudinary.com/x/image/upload/v1/smart-shop/products/abc.jpg"
//   -> "smart-shop/products/abc"   (null for anything that is not ours)
const publicIdFromUrl = (url) => {
  if (!url || typeof url !== "string") return null;
  const match = url.split("?")[0].split("#")[0].match(PATTERN);
  return match ? match[1] : null;
};

// Deletes the images behind a list of URLs. Never throws: a Cloudinary hiccup
// must not break the request that triggered the cleanup.
const deleteImages = async (urls) => {
  const ids = [...new Set((urls || []).map(publicIdFromUrl).filter(Boolean))];
  let failed = 0;
  for (let i = 0; i < ids.length; i += 10) {
    const results = await Promise.allSettled(
      ids.slice(i, i + 10).map((id) => cloudinary.uploader.destroy(id)),
    );
    results.forEach((r) => {
      if (r.status === "rejected") {
        failed += 1;
        logger.error({ err: r.reason?.message }, "Cloudinary delete failed");
      }
    });
  }
  return { attempted: ids.length, failed };
};

module.exports = { publicIdFromUrl, deleteImages };
