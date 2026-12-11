/**
 * Step 8: one story that walks the whole backend with the fake Firestore:
 * register -> post job -> apply -> contact -> expiry hides -> payment restores
 * -> become vendor -> review -> report -> admin acts. Plus /vendors/me and the
 * admin status switch, which had no tests before.
 */
process.env.FIREBASE_API_KEY = "test-api-key";
process.env.OPAQUE_ID_SECRET = "test-secret-0123456789";

jest.mock(
  "../config/firebase",
  () => require("./helpers/fakeFirestore").firebaseMock,
);
jest.mock("../utils/logger", () => ({
  error: jest.fn(),
  info: jest.fn(),
  warn: jest.fn(),
}));
jest.mock("axios", () => ({
  post: jest.fn().mockResolvedValue({ data: { idToken: "tok" } }),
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
const { registerAndFinalize } = require("./helpers/signup");
const jobs = require("../controllers/jobController");
const reviews = require("../controllers/reviewController");
const reports = require("../controllers/reportController");
const vendors = require("../controllers/vendorController");
const {
  applySubscriptionPayment,
} = require("../controllers/paymentController");
const { syncOwnerVisibilityFromAccount } = require("../utils/visibility");
const { opaqueId } = require("../utils/opaqueId");
const { checkSubscription } = require("../middleware/authMiddleware");

const makeRes = () => {
  const res = { headers: {} };
  res.status = jest.fn((c) => ((res.code = c), res));
  res.json = jest.fn((b) => ((res.body = b), res));
  res.set = jest.fn((k, v) => ((res.headers[k] = v), res));
  res.type = jest.fn(() => res);
  res.send = jest.fn((b) => ((res.body = b), res));
  res.redirect = jest.fn(
    (c, url) => ((res.code = c), (res.location = url), res),
  );
  return res;
};
const call = async (handler, req) => {
  const res = makeRes();
  await handler({ body: {}, params: {}, query: {}, ...req }, res);
  return res;
};

// what `protect` would put on req.user, read from the stored account
const asUser = (uid) => {
  const u = fake.store.users.get(uid);
  const vp = fake.store.vendorProfiles.get(uid);
  return { id: uid, ...u, vendorType: vp ? vp.vendorType : null };
};
const admin = { id: "admin1", role: "admin" };
const superAdmin = { id: "super1", role: "superAdmin" };

let uidCounter;
let nameCounter = 0;
const register = (over) =>
  registerAndFinalize({
    email: `u${Math.random().toString(36).slice(2)}@test.com`,
    password: "test1234",
    name: "Full Name",
    username: `user_${++nameCounter}x`,
    phone: "08055550001",
    ...over,
  });

beforeEach(() => {
  uidCounter = 0;
  fake.reset({
    users: { admin1: { role: "admin" }, super1: { role: "superAdmin" } },
    pendingRegistrations: {},
    usernameLocks: {},
    otpThrottle: {},
    vendorProfiles: {},
    products: {},
    services: {},
    jobs: {},
    applications: {},
    contactTokens: {},
    reviews: {},
    reports: {},
    vendorCollections: {},
    processedPayments: {},
    phoneRegistrationLocks: {},
    emailRegistrationLocks: {},
  });
  fake.authMock.createUser.mockReset();
  fake.authMock.createUser.mockImplementation(async () => ({
    uid: `uid${++uidCounter}`,
  }));
});

describe("GET /vendors/me", () => {
  test("a plain user gets their account and vendor: null, never the password", async () => {
    await register({
      name: "Olu Owner",
      username: "olu_owner",
      phone: "08011111111",
    });
    fake.store.users.get("uid1").password = "hashed-secret";
    const res = await call(vendors.getMyVendorProfile, {
      user: asUser("uid1"),
    });
    expect(res.code).toBe(200);
    expect(res.body.vendor).toBeNull();
    expect(res.body.account).toMatchObject({
      id: "uid1",
      name: "Olu Owner",
      role: "user",
    });
    expect(JSON.stringify(res.body)).not.toMatch(/hashed-secret/);
  });

  test("a vendor gets both account and vendor", async () => {
    await register({
      phone: "08022222222",
      businessName: "Ada Store",
      vendorType: "product",
      state: "Lagos",
      lga: "Ikeja",
    });
    const res = await call(vendors.getMyVendorProfile, {
      user: asUser("uid1"),
    });
    expect(res.body.vendor).toMatchObject({
      id: "uid1",
      businessName: "Ada Store",
      vendorType: "product",
    });
    expect(res.body.account.id).toBe("uid1");
  });

  test("a missing account is a 404", async () => {
    expect(
      (await call(vendors.getMyVendorProfile, { user: { id: "ghost" } })).code,
    ).toBe(404);
  });
});

describe("PUT /vendors/:id/status (admin switch)", () => {
  beforeEach(async () => {
    await register({
      phone: "08033333333",
      businessName: "Bola Shop",
      vendorType: "product",
      state: "Lagos",
      lga: "Ikeja",
    });
  });

  test("rejects a bad status and an unknown account", async () => {
    expect(
      (
        await call(vendors.updateVendorStatus, {
          user: superAdmin,
          params: { id: "uid1" },
          body: { subscriptionStatus: "banned" },
        })
      ).code,
    ).toBe(400);
    expect(
      (
        await call(vendors.updateVendorStatus, {
          user: superAdmin,
          params: { id: "ghost" },
          body: { subscriptionStatus: "active" },
        })
      ).code,
    ).toBe(404);
  });

  test("suspend hides the vendor and restore brings them back", async () => {
    expect(
      (await call(vendors.getVendors, {})).body.vendors.map((v) => v.id),
    ).toEqual(["uid1"]);

    await call(vendors.updateVendorStatus, {
      user: superAdmin,
      params: { id: "uid1" },
      body: { subscriptionStatus: "suspended" },
    });
    expect(fake.store.users.get("uid1").subscriptionStatus).toBe("suspended");
    expect(fake.store.vendorProfiles.get("uid1").visibleUntil).toBeNull();
    expect((await call(vendors.getVendors, {})).body.vendors).toEqual([]);
    expect(
      (await call(vendors.getVendorProfile, { params: { id: "uid1" } })).code,
    ).toBe(404);

    await call(vendors.updateVendorStatus, {
      user: superAdmin,
      params: { id: "uid1" },
      body: { subscriptionStatus: "active" },
    });
    expect(fake.store.vendorProfiles.get("uid1").visibleUntil).toBeTruthy();
    expect(
      (await call(vendors.getVendors, {})).body.vendors.map((v) => v.id),
    ).toEqual(["uid1"]);
  });
});

describe("the whole story: registration to job to contact to expiry to payment", () => {
  let poster, worker;
  beforeEach(async () => {
    expect(
      (
        await register({
          name: "Olu Owner",
          username: "olu_owner",
          phone: "08011111111",
        })
      ).code,
    ).toBe(201);
    expect(
      (
        await register({
          name: "Wale Worker",
          username: "wale_worker",
          phone: "08022222222",
        })
      ).code,
    ).toBe(201);
    poster = "uid1";
    worker = "uid2";
  });

  const submitJob = () =>
    call(jobs.createJob, {
      user: asUser(poster),
      body: {
        title: "Proofread my 60 page PDF",
        description:
          "Need someone to proofread a 60 page PDF report carefully.",
        category: "Proofreading",
        budget: { amount: 15000, negotiable: true },
      },
    });
  // posts a job and has an admin approve it, like the real flow
  const postJob = async () => {
    const res = await submitJob();
    if (res.code === 201) {
      await call(jobs.reviewJob, {
        user: admin,
        params: { id: res.body.job.id },
        body: { decision: "approve" },
      });
    }
    return res;
  };

  test("a new job stays hidden and cannot be applied to until the admin approves it", async () => {
    const posted = await submitJob();
    const jobId = posted.body.job.id;
    expect(posted.body.job.moderation).toBe("pending");
    expect((await call(jobs.getJobs, {})).body.jobs).toEqual([]);
    expect(
      (
        await call(jobs.applyToJob, {
          user: asUser(worker),
          params: { id: jobId },
          body: {},
        })
      ).code,
    ).not.toBe(201);

    expect(
      (await call(jobs.getPendingJobs, { user: admin })).body.jobs.map(
        (j) => j.id,
      ),
    ).toEqual([jobId]);
    await call(jobs.reviewJob, {
      user: admin,
      params: { id: jobId },
      body: { decision: "approve" },
    });
    expect((await call(jobs.getJobs, {})).body.jobs.map((j) => j.id)).toEqual([
      jobId,
    ]);
    expect(
      (
        await call(jobs.applyToJob, {
          user: asUser(worker),
          params: { id: jobId },
          body: {},
        })
      ).code,
    ).toBe(201);
  });

  test("new accounts start on a 90 day trial, with one account per phone number", async () => {
    const u = fake.store.users.get(poster);
    expect(u.role).toBe("user");
    expect(u.subscriptionStatus).toBe("active");
    expect(u.onTrial).toBe(true);
    const dupe = await register({ phone: "0801 111 1111" });
    expect(dupe.code).toBe(409);
  });

  test("post, browse, apply, see applicants, contact: no number leaks until the redirect", async () => {
    const posted = await postJob();
    expect(posted.code).toBe(201);
    const jobId = posted.body.job.id;

    // public board shows it, with no poster identity
    const board = await call(jobs.getJobs, {});
    expect(board.body.jobs.map((j) => j.id)).toEqual([jobId]);
    expect(JSON.stringify(board.body)).not.toMatch(
      /uid1|olu_owner|Olu Owner|2348/,
    );

    // worker applies, poster cannot apply to their own job
    expect(
      (
        await call(jobs.applyToJob, {
          user: asUser(worker),
          params: { id: jobId },
          body: { note: "I do this daily." },
        })
      ).code,
    ).toBe(201);
    expect(
      (
        await call(jobs.applyToJob, {
          user: asUser(poster),
          params: { id: jobId },
          body: {},
        })
      ).code,
    ).toBe(403);

    // poster sees the applicant, but no phone and no ids
    const apps = await call(jobs.getJobApplications, {
      user: asUser(poster),
      params: { id: jobId },
    });
    expect(apps.body.applications).toHaveLength(1);
    expect(JSON.stringify(apps.body)).not.toMatch(
      /2348022222222|08022222222|uid2/,
    );

    // contact: link has no number, redirect has it, once only
    const mint = await call(jobs.contactApplicant, {
      user: asUser(poster),
      params: { id: opaqueId("application", jobId, worker) },
    });
    expect(mint.code).toBe(200);
    expect(JSON.stringify(mint.body)).not.toMatch(/2348|wa\.me/);
    const token = mint.body.contactUrl.split("/c/")[1];
    const open = await call(jobs.openContact, { params: { token } });
    expect(open.code).toBe(302);
    expect(open.location).toMatch(/^https:\/\/wa\.me\/2348022222222\?text=/);
    expect((await call(jobs.openContact, { params: { token } })).code).toBe(
      410,
    );

    // the applicant sees only status
    const mine = await call(jobs.getMyApplications, { user: asUser(worker) });
    expect(JSON.stringify(mine.body)).not.toMatch(/2348011111111|08011111111/);
  });

  test("an expired poster's job disappears, and a payment brings it back", async () => {
    const jobId = (await postJob()).body.job.id;
    expect((await call(jobs.getJobs, {})).body.jobs).toHaveLength(1);

    // trial runs out, then the hourly/self-heal sync runs
    fake.store.users.get(poster).subscriptionExpiry = fake.daysFromNow(-1);
    await syncOwnerVisibilityFromAccount(poster);
    expect((await call(jobs.getJobs, {})).body.jobs).toEqual([]);
    expect((await call(jobs.getJobById, { params: { id: jobId } })).code).toBe(
      404,
    );

    // the route guard turns an expired account away from posting/applying
    const res = makeRes();
    const next = jest.fn();
    await checkSubscription({ user: asUser(poster) }, res, next);
    expect(next).not.toHaveBeenCalled();
    expect(res.code).toBe(403);
    expect(JSON.stringify(res.body)).toMatch(/SUBSCRIPTION_REQUIRED/);

    // pay: account credited, job visible again; replaying the same payment changes nothing
    const paid = await applySubscriptionPayment({
      vendorId: poster,
      plan: "monthly",
      days: 30,
      amount: 1000,
      txRef: "tx-1",
    });
    expect(paid.alreadyProcessed).toBe(false);
    expect(fake.store.users.get(poster).subscriptionStatus).toBe("active");
    expect((await call(jobs.getJobs, {})).body.jobs.map((j) => j.id)).toEqual([
      jobId,
    ]);
    const replay = await applySubscriptionPayment({
      vendorId: poster,
      plan: "monthly",
      days: 30,
      amount: 1000,
      txRef: "tx-1",
    });
    expect(replay.alreadyProcessed).toBe(true);
  });

  test("an expired applicant vanishes from the poster's applicant list", async () => {
    const jobId = (await postJob()).body.job.id;
    await call(jobs.applyToJob, {
      user: asUser(worker),
      params: { id: jobId },
      body: {},
    });
    expect(
      (
        await call(jobs.getJobApplications, {
          user: asUser(poster),
          params: { id: jobId },
        })
      ).body.applications,
    ).toHaveLength(1);

    await call(vendors.updateVendorStatus, {
      user: superAdmin,
      params: { id: worker },
      body: { subscriptionStatus: "suspended" },
    });
    expect(
      (
        await call(jobs.getJobApplications, {
          user: asUser(poster),
          params: { id: jobId },
        })
      ).body.applications,
    ).toEqual([]);

    await call(vendors.updateVendorStatus, {
      user: superAdmin,
      params: { id: worker },
      body: { subscriptionStatus: "active" },
    });
    expect(
      (
        await call(jobs.getJobApplications, {
          user: asUser(poster),
          params: { id: jobId },
        })
      ).body.applications,
    ).toHaveLength(1);
  });

  test("a user becomes a vendor, gets reviewed, is reported, and admin acts", async () => {
    // worker becomes a service vendor
    const become = await call(vendors.becomeVendor, {
      user: asUser(worker),
      body: {
        vendorType: "service",
        businessName: "Wale Services",
        state: "Lagos",
        lga: "Ikeja",
      },
    });
    expect(become.code).toBe(201);
    expect(
      (await call(vendors.getVendors, {})).body.vendors.map((v) => v.id),
    ).toEqual([worker]);

    // poster reviews them; a second review from the same person is refused
    const rev = await call(reviews.createReview, {
      user: asUser(poster),
      params: { id: worker },
      body: { rating: 5, comment: "Great work" },
    });
    expect(rev.code).toBe(201);
    expect(
      (
        await call(reviews.createReview, {
          user: asUser(poster),
          params: { id: worker },
          body: { rating: 1, comment: "again" },
        })
      ).code,
    ).toBe(409);
    const profile = fake.store.vendorProfiles.get(worker);
    expect(profile.ratingCount).toBe(1);
    expect(profile.ratingSum).toBe(5);

    // poster reports the storefront; the report alone hides nothing
    const rep = await call(reports.createReport, {
      user: asUser(poster),
      body: {
        targetType: "vendor",
        targetId: worker,
        reason: "scam",
        details: "test",
      },
    });
    expect(rep.code).toBe(201);
    expect((await call(vendors.getVendors, {})).body.vendors).toHaveLength(1);

    // admin works the queue, then suspends separately
    const queue = await call(reports.getReports, { user: admin });
    expect(queue.body.reports).toHaveLength(1);
    const reportId = `vendor_${worker}_${poster}`;
    expect(
      (
        await call(reports.updateReport, {
          user: admin,
          params: { id: reportId },
          body: { status: "actioned", note: "suspended" },
        })
      ).code,
    ).toBe(200);
    await call(vendors.updateVendorStatus, {
      user: superAdmin,
      params: { id: worker },
      body: { subscriptionStatus: "suspended" },
    });
    expect((await call(vendors.getVendors, {})).body.vendors).toEqual([]);

    // admin deletes the review: totals go back to zero
    await call(vendors.updateVendorStatus, {
      user: superAdmin,
      params: { id: worker },
      body: { subscriptionStatus: "active" },
    });
    const reviewId = `${worker}_${poster}`;
    expect(
      (
        await call(reviews.deleteReview, {
          user: admin,
          params: { id: reviewId },
        })
      ).code,
    ).toBe(200);
    expect(fake.store.vendorProfiles.get(worker).ratingCount).toBe(0);
  });

  test("removing the vendor profile lets the person pick the other type", async () => {
    await call(vendors.becomeVendor, {
      user: asUser(worker),
      body: {
        vendorType: "service",
        businessName: "Wale Services",
        state: "Lagos",
        lga: "Ikeja",
      },
    });
    expect(
      (
        await call(vendors.becomeVendor, {
          user: asUser(worker),
          body: {
            vendorType: "product",
            businessName: "Wale Goods",
            state: "Lagos",
            lga: "Ikeja",
          },
        })
      ).code,
    ).toBe(409);
    expect(
      (
        await call(vendors.removeVendorProfile, {
          user: asUser(worker),
          body: { confirm: true },
        })
      ).code,
    ).toBe(200);
    // skip the 10-day wait before becoming a vendor again
    fake.store.users.get(worker).lastVendorRemovedAt = fake.daysFromNow(-11);
    const again = await call(vendors.becomeVendor, {
      user: asUser(worker),
      body: {
        vendorType: "product",
        businessName: "Wale Goods",
        state: "Lagos",
        lga: "Ikeja",
      },
    });
    expect(again.code).toBe(201);
    expect(fake.store.vendorProfiles.get(worker).vendorType).toBe("product");
  });
});
