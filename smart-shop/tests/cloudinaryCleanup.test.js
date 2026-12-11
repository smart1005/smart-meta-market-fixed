jest.mock(
  "../config/firebase",
  () => require("./helpers/fakeFirestore").firebaseMock,
);
jest.mock("../utils/logger", () => ({
  error: jest.fn(),
  info: jest.fn(),
  warn: jest.fn(),
}));
jest.mock("cloudinary", () => ({ v2: { uploader: { destroy: jest.fn() } } }));

const destroy = require("cloudinary").v2.uploader.destroy;
const fake = require("./helpers/fakeFirestore");
const { publicIdFromUrl, deleteImages } = require("../utils/cloudinaryCleanup");
const { removeVendorProfile } = require("../controllers/vendorController");
const { updateService } = require("../controllers/serviceController");

const url = (folder, name, ext = "jpg") =>
  `https://res.cloudinary.com/demo/image/upload/v1700000000/smart-shop/${folder}/${name}.${ext}`;

const makeRes = () => {
  const res = {};
  res.status = jest.fn((c) => ((res.code = c), res));
  res.json = jest.fn((b) => ((res.body = b), res));
  return res;
};
const call = async (handler, req) => {
  const res = makeRes();
  await handler({ body: {}, params: {}, query: {}, ...req }, res);
  return res;
};
const deletedIds = () => destroy.mock.calls.map((c) => c[0]).sort();

beforeEach(() => {
  destroy.mockReset();
  destroy.mockResolvedValue({ result: "ok" });
});

describe("publicIdFromUrl", () => {
  test.each([
    ["products", "smart-shop/products/a1"],
    ["services", "smart-shop/services/a1"],
    ["portfolio", "smart-shop/portfolio/a1"],
    ["profiles", "smart-shop/profiles/a1"],
    ["certifications", "smart-shop/certifications/a1"],
  ])("works for the %s folder", (folder, id) => {
    expect(publicIdFromUrl(url(folder, "a1"))).toBe(id);
  });

  test("ignores query strings and handles pdf and webp", () => {
    expect(
      publicIdFromUrl(url("certifications", "doc", "pdf") + "?x=1#y"),
    ).toBe("smart-shop/certifications/doc");
    expect(publicIdFromUrl(url("products", "p", "webp"))).toBe(
      "smart-shop/products/p",
    );
  });

  test("anything that is not ours gives null", () => {
    expect(
      publicIdFromUrl("https://example.com/other/folder/a.jpg"),
    ).toBeNull();
    expect(
      publicIdFromUrl(
        "https://res.cloudinary.com/x/image/upload/someone-else/a.jpg",
      ),
    ).toBeNull();
    expect(publicIdFromUrl(null)).toBeNull();
    expect(publicIdFromUrl(42)).toBeNull();
    expect(publicIdFromUrl("")).toBeNull();
  });
});

describe("deleteImages", () => {
  test("deletes each of our images once and skips junk", async () => {
    const r = await deleteImages([
      url("products", "a"),
      url("products", "a"),
      null,
      undefined,
      "https://example.com/x.jpg",
      url("services", "b"),
    ]);
    expect(deletedIds()).toEqual([
      "smart-shop/products/a",
      "smart-shop/services/b",
    ]);
    expect(r).toEqual({ attempted: 2, failed: 0 });
  });

  test("a Cloudinary error is counted, never thrown", async () => {
    destroy.mockRejectedValueOnce(new Error("rate limited"));
    const r = await deleteImages([url("products", "a"), url("products", "b")]);
    expect(r).toEqual({ attempted: 2, failed: 1 });
  });

  test("an empty or missing list does nothing", async () => {
    expect(await deleteImages([])).toEqual({ attempted: 0, failed: 0 });
    expect(await deleteImages(undefined)).toEqual({ attempted: 0, failed: 0 });
    expect(destroy).not.toHaveBeenCalled();
  });

  test("handles more than one batch of ten", async () => {
    const urls = Array.from({ length: 25 }, (_, i) =>
      url("products", `img${i}`),
    );
    const r = await deleteImages(urls);
    expect(r.attempted).toBe(25);
    expect(destroy).toHaveBeenCalledTimes(25);
  });
});

describe("removing a vendor profile cleans Cloudinary too", () => {
  const owner = { id: "v1", role: "user", vendorType: "product" };
  beforeEach(() =>
    fake.reset({
      vendorProfiles: {
        v1: {
          businessName: "Ada",
          profileImage: url("profiles", "me"),
          certificationImages: [
            url("certifications", "c1"),
            url("certifications", "c2", "pdf"),
          ],
          portfolioImages: [url("portfolio", "p1")],
        },
      },
      products: {
        pr1: {
          vendorId: "v1",
          imageUrl: url("products", "one"),
          imageUrls: [url("products", "one"), url("products", "two")],
        },
        pr2: { vendorId: "v1", imageUrl: url("products", "legacy") }, // old product with only imageUrl
        other: {
          vendorId: "someone-else",
          imageUrls: [url("products", "theirs")],
        },
      },
      services: { s1: { vendorId: "v1", imageUrls: [url("services", "svc")] } },
      vendorCollections: {},
      reviews: {},
    }),
  );

  test("every picture of that vendor goes, other people's pictures stay", async () => {
    const res = await call(removeVendorProfile, {
      user: owner,
      body: { confirm: true },
    });
    expect(res.code).toBe(200);
    expect(deletedIds()).toEqual([
      "smart-shop/certifications/c1",
      "smart-shop/certifications/c2",
      "smart-shop/portfolio/p1",
      "smart-shop/products/legacy",
      "smart-shop/products/one",
      "smart-shop/products/two",
      "smart-shop/profiles/me",
      "smart-shop/services/svc",
    ]);
    expect(res.body.imagesDeleted).toBe(8);
    expect(fake.store.vendorProfiles.has("v1")).toBe(false);
    expect(fake.store.products.has("other")).toBe(true);
  });

  test("a Cloudinary failure does not stop the removal", async () => {
    destroy.mockRejectedValue(new Error("down"));
    const res = await call(removeVendorProfile, {
      user: owner,
      body: { confirm: true },
    });
    expect(res.code).toBe(200);
    expect(res.body.imagesDeleted).toBe(0);
    expect(fake.store.vendorProfiles.has("v1")).toBe(false);
  });

  test("without confirmation nothing is deleted anywhere", async () => {
    const res = await call(removeVendorProfile, { user: owner, body: {} });
    expect(res.code).toBe(400);
    expect(destroy).not.toHaveBeenCalled();
    expect(fake.store.vendorProfiles.has("v1")).toBe(true);
  });
});

describe("replacing a service's pictures", () => {
  const owner = { id: "v1", role: "user", vendorType: "service" };
  beforeEach(() =>
    fake.reset({
      services: {
        s1: {
          vendorId: "v1",
          title: "Logo design",
          jobTitle: "Logo design",
          imageUrls: [url("services", "old1"), url("services", "old2")],
          imageUrl: url("services", "old1"),
        },
      },
    }),
  );

  test("uploading new pictures deletes the old ones from Cloudinary", async () => {
    const res = await call(updateService, {
      user: owner,
      params: { id: "s1" },
      body: {},
      files: { images: [{ secure_url: url("services", "new1") }] },
    });
    expect(res.code).toBe(200);
    expect(deletedIds()).toEqual([
      "smart-shop/services/old1",
      "smart-shop/services/old2",
    ]);
    expect(fake.store.services.get("s1").imageUrls).toEqual([
      url("services", "new1"),
    ]);
  });

  test("an update without new pictures leaves Cloudinary alone", async () => {
    const res = await call(updateService, {
      user: owner,
      params: { id: "s1" },
      body: {},
    });
    expect(res.code).toBe(200);
    expect(destroy).not.toHaveBeenCalled();
  });
});
