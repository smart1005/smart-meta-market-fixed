jest.mock(
  "../config/firebase",
  () => require("./helpers/fakeFirestore").firebaseMock,
);
jest.mock("../utils/logger", () => ({
  error: jest.fn(),
  info: jest.fn(),
  warn: jest.fn(),
}));
jest.mock("cloudinary", () => ({
  v2: { uploader: { destroy: jest.fn().mockResolvedValue({}) } },
}));
jest.mock("../config/cloudinary", () => {
  const pass = (_req, _res, next) => next();
  const upload = { single: () => pass, array: () => pass, fields: () => pass };
  return {
    uploadPortfolio: upload,
    uploadVendorProfile: upload,
    uploadProduct: upload,
    uploadService: upload,
  };
});

const fake = require("./helpers/fakeFirestore");
const {
  setVendorVerified,
  getVendors,
  getVendorProfile,
  becomeVendor,
  removeVendorProfile,
} = require("../controllers/vendorController");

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

const admin = { id: "admin1", role: "admin" };

beforeEach(() =>
  fake.reset({
    users: {
      v1: {
        name: "Ada Obi",
        displayName: "Ada Store",
        role: "user",
        phone: "08012345678",
        subscriptionStatus: "active",
        subscriptionExpiry: fake.daysFromNow(40),
      },
    },
    vendorProfiles: {
      v1: {
        businessName: "Ada Store",
        vendorType: "product",
        visibleUntil: fake.daysFromNow(40),
      },
    },
    adminActions: {},
    products: {},
    services: {},
    vendorCollections: {},
    reviews: {},
  }),
);

describe("setVendorVerified", () => {
  test("admin verifies a vendor: profile gets verified + verifiedAt, no admin id on it", async () => {
    const res = await call(setVendorVerified, {
      user: admin,
      params: { id: "v1" },
      body: { verified: true },
    });
    expect(res.code).toBe(200);
    const profile = fake.store.vendorProfiles.get("v1");
    expect(profile.verified).toBe(true);
    expect(profile.verifiedAt).toBeTruthy();
    expect(profile).not.toHaveProperty("verifiedBy");
    expect(profile).not.toHaveProperty("adminId");
  });

  test("the admin who did it is logged privately in adminActions", async () => {
    await call(setVendorVerified, {
      user: admin,
      params: { id: "v1" },
      body: { verified: true },
    });
    const logs = [...fake.store.adminActions.values()];
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({
      type: "vendor_verify",
      vendorId: "v1",
      verified: true,
      adminId: "admin1",
    });
  });

  test("unverify sets verified false and removes verifiedAt", async () => {
    await call(setVendorVerified, {
      user: admin,
      params: { id: "v1" },
      body: { verified: true },
    });
    const res = await call(setVendorVerified, {
      user: admin,
      params: { id: "v1" },
      body: { verified: false },
    });
    expect(res.code).toBe(200);
    const profile = fake.store.vendorProfiles.get("v1");
    expect(profile.verified).toBe(false);
    expect(profile).not.toHaveProperty("verifiedAt");
    expect(fake.store.adminActions.size).toBe(2);
  });

  test("only real booleans are accepted", async () => {
    for (const bad of ["true", 1, null, undefined]) {
      const res = await call(setVendorVerified, {
        user: admin,
        params: { id: "v1" },
        body: { verified: bad },
      });
      expect(res.code).toBe(400);
    }
    expect(fake.store.vendorProfiles.get("v1")).not.toHaveProperty("verified");
    expect(fake.store.adminActions.size).toBe(0);
  });

  test("missing body is a 400, not a crash", async () => {
    const res = await call(setVendorVerified, {
      user: admin,
      params: { id: "v1" },
      body: undefined,
    });
    expect(res.code).toBe(400);
  });

  test("unknown vendor is a 404 and nothing is logged", async () => {
    const res = await call(setVendorVerified, {
      user: admin,
      params: { id: "ghost" },
      body: { verified: true },
    });
    expect(res.code).toBe(404);
    expect(fake.store.adminActions.size).toBe(0);
  });
});

describe("public vendor responses", () => {
  beforeEach(async () => {
    await call(setVendorVerified, {
      user: admin,
      params: { id: "v1" },
      body: { verified: true },
    });
  });

  test("the vendor list shows verified and never who verified", async () => {
    const res = await call(getVendors, {});
    expect(res.code).toBe(200);
    const v = res.body.vendors.find((x) => x.id === "v1");
    expect(v.verified).toBe(true);
    expect(JSON.stringify(res.body)).not.toMatch(/verifiedBy|adminId|admin1/);
  });

  test("the vendor page shows verified and never who verified", async () => {
    const res = await call(getVendorProfile, { params: { id: "v1" } });
    expect(res.code).toBe(200);
    expect(res.body.vendor.verified).toBe(true);
    expect(JSON.stringify(res.body)).not.toMatch(/verifiedBy|adminId|admin1/);
  });
});

describe("badge resets when the vendor profile is removed", () => {
  test("remove profile, become a vendor again => starts unverified", async () => {
    await call(setVendorVerified, {
      user: admin,
      params: { id: "v1" },
      body: { verified: true },
    });

    const owner = {
      id: "v1",
      role: "user",
      vendorType: "product",
      subscriptionStatus: "active",
      subscriptionExpiry: fake.daysFromNow(40),
    };
    const removed = await call(removeVendorProfile, {
      user: owner,
      body: { confirm: true },
    });
    expect(removed.code).toBe(200);
    expect(fake.store.vendorProfiles.has("v1")).toBe(false);
    // skip the 10-day wait before becoming a vendor again
    fake.store.users.get("v1").lastVendorRemovedAt = fake.daysFromNow(-11);

    const again = await call(becomeVendor, {
      user: owner,
      body: {
        vendorType: "service",
        businessName: "Ada Services",
        state: "Lagos",
        lga: "Ikeja",
      },
    });
    expect(again.code).toBe(201);
    const profile = fake.store.vendorProfiles.get("v1");
    expect(profile.verified).toBeUndefined();
    expect(profile.verifiedAt).toBeUndefined();
  });
});

describe("who can reach PATCH /vendors/:id/verify", () => {
  const router = require("../routes/vendorRoutes");

  test("only admin and superAdmin pass the guard (not a user, not even a vendor)", () => {
    const layer = router.stack.find(
      (l) => l.route && l.route.path === "/:id/verify" && l.route.methods.patch,
    );
    expect(layer).toBeTruthy();
    const guard = layer.route.stack.map((s) => s.handle)[1];
    const passes = (user) => {
      let ok = false;
      guard(
        { user },
        { status: () => ({ json: () => {} }) },
        () => (ok = true),
      );
      return ok;
    };
    expect(passes({ role: "user", vendorType: null })).toBe(false);
    expect(passes({ role: "user", vendorType: "product" })).toBe(false);
    expect(passes({ role: "user", vendorType: "service" })).toBe(false);
    expect(passes({ role: "admin", vendorType: null })).toBe(true);
    expect(passes({ role: "superAdmin", vendorType: null })).toBe(true);
  });
});
