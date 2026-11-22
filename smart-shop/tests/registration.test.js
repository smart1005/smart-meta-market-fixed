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
jest.mock("axios", () => ({ post: jest.fn() }));

const axios = require("axios");
const fake = require("./helpers/fakeFirestore");
const { makeRes, startSignup } = require("./helpers/signup");
const {
  verifyPhone,
  resendPhoneCode,
  usernameAvailable,
  emailAvailable,
  phoneAvailable,
} = require("../controllers/registrationController");
const { login } = require("../controllers/authController");
const {
  cleanupExpiredPending,
  finalizeRegistration,
} = require("../utils/registration");
const { assertOtpConfig } = require("../utils/otp");

let uidCounter;
let lastUid;
let logSpy;

const body = (over = {}) => ({
  email: `user${Math.random().toString(36).slice(2)}@test.com`,
  password: "test1234",
  name: "Ada Obi",
  username: "ada_obi",
  phone: "08055550001",
  ...over,
});

const doLogin = async (email = "x@test.com") => {
  const res = makeRes();
  await login({ body: { email, password: "test1234" } }, res);
  return res;
};
const call = async (handler, req) => {
  const res = makeRes();
  await handler({ body: {}, query: {}, ...req }, res);
  return res;
};
const lastCode = () => {
  const text = logSpy.mock.calls[logSpy.mock.calls.length - 1].join(" ");
  return text.match(/(\d{6})\s*$/m)[1];
};
const emailVerified = (v = true) =>
  fake.authMock.getUser.mockImplementation(async (uid) => ({
    uid,
    emailVerified: v,
  }));

beforeEach(() => {
  uidCounter = 0;
  process.env.OTP_MODE = "off";
  fake.reset({
    users: {},
    vendorProfiles: {},
    pendingRegistrations: {},
    phoneRegistrationLocks: {},
    usernameLocks: {},
    emailRegistrationLocks: {},
    otpThrottle: {},
  });
  fake.authMock.createUser.mockReset();
  fake.authMock.createUser.mockImplementation(async () => ({
    uid: (lastUid = `uid${++uidCounter}`),
  }));
  fake.authMock.deleteUser.mockClear();
  fake.authMock.getUser.mockReset();
  fake.authMock.getUserByEmail.mockReset();
  emailVerified(true);
  axios.post.mockReset();
  axios.post.mockImplementation(async () => ({
    data: { idToken: "tok", localId: lastUid },
  }));
  logSpy = jest.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => logSpy.mockRestore());

describe("sign-up saves nothing permanent until it is verified", () => {
  test("creates only a pending record: no account, no phone lock, no username lock", async () => {
    const res = await startSignup(body());
    expect(res.code).toBe(201);
    expect(res.body).toMatchObject({
      vendorId: "uid1",
      phoneCodeRequired: false,
    });
    expect(res.body.registrationToken).toBeTruthy();
    expect(fake.store.pendingRegistrations.has("uid1")).toBe(true);
    expect(fake.store.users.size).toBe(0);
    expect(fake.store.phoneRegistrationLocks.size).toBe(0);
    expect(fake.store.usernameLocks.size).toBe(0);
    // the raw token is never stored
    expect(
      JSON.stringify([...fake.store.pendingRegistrations.values()]),
    ).not.toContain(res.body.registrationToken);
  });

  test("in off mode, logging in after verifying the email creates the account", async () => {
    await startSignup(
      body({
        businessName: "Ada Shop",
        vendorType: "product",
        state: "Lagos",
        lga: "Ikeja",
      }),
    );
    const res = await doLogin();
    expect(res.code).toBe(200);

    const user = fake.store.users.get("uid1");
    expect(user).toMatchObject({
      role: "user",
      username: "ada_obi",
      phoneNormalized: "2348055550001",
      phoneVerified: false,
      onTrial: true,
    });
    expect(fake.store.vendorProfiles.get("uid1")).toMatchObject({
      vendorType: "product",
      businessName: "Ada Shop",
    });
    expect(fake.store.phoneRegistrationLocks.get("2348055550001").uid).toBe(
      "uid1",
    );
    expect(fake.store.usernameLocks.get("ada_obi").uid).toBe("uid1");
    expect(fake.store.pendingRegistrations.size).toBe(0);
  });

  test("an unverified email never becomes an account", async () => {
    await startSignup(body());
    emailVerified(false);
    const res = await doLogin();
    expect(res.code).toBe(403);
    expect(fake.store.users.size).toBe(0);
    expect(fake.store.phoneRegistrationLocks.size).toBe(0);
  });

  test("an expired sign-up is thrown away at login", async () => {
    await startSignup(body());
    fake.store.pendingRegistrations.get("uid1").expiresAt =
      fake.daysFromNow(-1);
    const res = await doLogin();
    expect(res.code).toBe(410);
    expect(fake.store.users.size).toBe(0);
    expect(fake.authMock.deleteUser).toHaveBeenCalledWith("uid1");
  });

  test("someone typing another person's phone number cannot claim it or lock it", async () => {
    await startSignup(body({ phone: "08099990000", username: "mistaken" })); // never verified
    // the real owner of that number can still register and finalize
    const real = await startSignup(
      body({ phone: "08099990000", username: "realowner" }),
    );
    expect(real.code).toBe(201);
    await finalizeRegistration("uid2");
    expect(fake.store.phoneRegistrationLocks.get("2348099990000").uid).toBe(
      "uid2",
    );
  });

  test("two people racing for one phone: first to finish wins, the loser is cleaned up", async () => {
    await startSignup(body({ phone: "08011112222", username: "first_one" }));
    await startSignup(body({ phone: "08011112222", username: "second_one" }));
    await finalizeRegistration("uid1");
    await expect(finalizeRegistration("uid2")).rejects.toMatchObject({
      code: "PHONE_IN_USE",
    });
    expect(fake.store.pendingRegistrations.has("uid2")).toBe(false);
    expect(fake.authMock.deleteUser).toHaveBeenCalledWith("uid2");
    expect(fake.store.usernameLocks.has("second_one")).toBe(false);
    expect(fake.store.phoneRegistrationLocks.get("2348011112222").uid).toBe(
      "uid1",
    );
  });
});

describe("one account per phone number and per username", () => {
  test("a number that already belongs to an account is refused up front", async () => {
    fake.store.phoneRegistrationLocks.set("2348055550001", { uid: "old" });
    const res = await startSignup(body({ phone: "+234 805 555 0001" }));
    expect(res.code).toBe(409);
    expect(fake.authMock.createUser).not.toHaveBeenCalled();
  });

  test("a malformed phone number is a 400", async () => {
    expect((await startSignup(body({ phone: "12345" }))).code).toBe(400);
  });

  test.each([
    "ab",
    "has space",
    "bad!char",
    ".leading",
    "trailing_",
    "dou__ble",
    "x".repeat(21),
  ])("username %p is rejected", async (username) => {
    expect((await startSignup(body({ username }))).code).toBe(400);
  });

  test("reserved names are refused", async () => {
    expect((await startSignup(body({ username: "Admin" }))).code).toBe(400);
  });

  test("a missing username is refused", async () => {
    expect((await startSignup(body({ username: "" }))).code).toBe(400);
  });

  test("usernames are case-insensitive and stored lowercase", async () => {
    await startSignup(body({ username: "Ada_Obi" }));
    await doLogin();
    expect(fake.store.users.get("uid1").username).toBe("ada_obi");
    const clash = await startSignup(
      body({ username: "ADA_OBI", phone: "08055550009" }),
    );
    expect(clash.code).toBe(409);
  });

  test("a name held by a live unfinished sign-up is also taken, an expired one is not", async () => {
    await startSignup(body({ username: "held_name" }));
    expect(
      (await startSignup(body({ username: "held_name", phone: "08055550002" })))
        .code,
    ).toBe(409);
    fake.store.pendingRegistrations.get("uid1").expiresAt =
      fake.daysFromNow(-1);
    expect(
      (await startSignup(body({ username: "held_name", phone: "08055550003" })))
        .code,
    ).toBe(201);
  });

  test("the availability check says taken / free / invalid", async () => {
    fake.store.usernameLocks.set("taken_one", { uid: "x" });
    const ask = (u) => call(usernameAvailable, { query: { username: u } });
    expect((await ask("taken_one")).body).toMatchObject({
      available: false,
      reason: "taken",
    });
    expect((await ask("Free_One")).body).toEqual({ available: true });
    expect((await ask("a")).body).toMatchObject({
      available: false,
      reason: "invalid",
    });
    expect((await ask("admin")).body).toMatchObject({
      available: false,
      reason: "reserved",
    });
  });
});

describe("the username is the public name (no separate display name)", () => {
  test("displayName is set from the username, and a sent displayName is ignored", async () => {
    await startSignup(
      body({ username: "Ada_Obi", displayName: "Somebody Else" }),
    );
    await doLogin();
    const user = fake.store.users.get("uid1");
    expect(user.username).toBe("ada_obi");
    expect(user.displayName).toBe("ada_obi");
  });
});

describe("live checks for email and phone", () => {
  const askEmail = (email) => call(emailAvailable, { query: { email } });
  const askPhone = (phone) => call(phoneAvailable, { query: { phone } });

  test("email: free, taken by a real account, or just a leftover unfinished login", async () => {
    fake.authMock.getUserByEmail.mockRejectedValueOnce(
      Object.assign(new Error("none"), { code: "auth/user-not-found" }),
    );
    expect((await askEmail("new@test.com")).body).toEqual({ available: true });

    fake.authMock.getUserByEmail.mockResolvedValueOnce({ uid: "real" });
    fake.store.users.set("real", { role: "user" });
    expect((await askEmail("Taken@Test.com")).body).toMatchObject({
      available: false,
      reason: "taken",
    });
    expect(fake.authMock.getUserByEmail).toHaveBeenLastCalledWith(
      "taken@test.com",
    );

    fake.authMock.getUserByEmail.mockResolvedValueOnce({ uid: "leftover" });
    expect((await askEmail("half@test.com")).body).toEqual({ available: true });
  });

  test("email: a badly written address is flagged, and a server error is a 500", async () => {
    expect((await askEmail("not-an-email")).body).toMatchObject({
      available: false,
      reason: "invalid",
    });
    fake.authMock.getUserByEmail.mockRejectedValueOnce(new Error("boom"));
    expect((await askEmail("x@test.com")).code).toBe(500);
  });

  test("phone: any format is understood, taken numbers are flagged", async () => {
    fake.store.phoneRegistrationLocks.set("2348055550001", { uid: "old" });
    for (const v of ["08055550001", "+234 805 555 0001", "8055550001"]) {
      expect((await askPhone(v)).body).toMatchObject({
        available: false,
        reason: "taken",
      });
    }
    expect((await askPhone("08055550002")).body).toEqual({ available: true });
    expect((await askPhone("12345")).body).toMatchObject({
      available: false,
      reason: "invalid",
    });
  });

  test("a number held only by an unfinished sign-up still counts as free", async () => {
    await startSignup(body({ phone: "08077770000", username: "unfinished" }));
    expect((await askPhone("08077770000")).body).toEqual({ available: true });
  });
});

describe("an unfinished sign-up never blocks the real owner of an email", () => {
  test("a leftover login with no account is wiped and the sign-up goes through", async () => {
    fake.authMock.createUser
      .mockRejectedValueOnce(
        Object.assign(new Error("exists"), {
          code: "auth/email-already-exists",
        }),
      )
      .mockImplementation(async () => ({ uid: (lastUid = "uid-new") }));
    fake.authMock.getUserByEmail.mockResolvedValue({ uid: "uid-old" });
    fake.store.pendingRegistrations.set("uid-old", {
      usernameLower: "someone",
      expiresAt: fake.daysFromNow(1),
    });

    const res = await startSignup(body());
    expect(res.code).toBe(201);
    expect(fake.authMock.deleteUser).toHaveBeenCalledWith("uid-old");
    expect(fake.store.pendingRegistrations.has("uid-old")).toBe(false);
    expect(fake.store.pendingRegistrations.has("uid-new")).toBe(true);
  });

  test("a real existing account keeps its email (400)", async () => {
    fake.authMock.createUser.mockRejectedValue(
      Object.assign(new Error("exists"), { code: "auth/email-already-exists" }),
    );
    fake.authMock.getUserByEmail.mockResolvedValue({ uid: "real" });
    fake.store.users.set("real", { role: "user" });
    const res = await startSignup(body());
    expect(res.code).toBe(400);
    expect(res.body.message).toMatch(/already exists/i);
    expect(fake.authMock.deleteUser).not.toHaveBeenCalled();
  });
});

describe("OTP_MODE=dev: the WhatsApp code", () => {
  beforeEach(() => {
    process.env.OTP_MODE = "dev";
  });

  test("a code is created, stored hashed, and printed in the terminal", async () => {
    const res = await startSignup(body());
    expect(res.body.phoneCodeRequired).toBe(true);
    const code = lastCode();
    expect(code).toMatch(/^\d{6}$/);
    const stored = fake.store.pendingRegistrations.get("uid1").otp;
    expect(JSON.stringify(stored)).not.toContain(code);
    const mins = (stored.expiresAt.toMillis() - Date.now()) / 60000;
    expect(mins).toBeGreaterThan(9.9);
    expect(mins).toBeLessThanOrEqual(10);
  });

  test("right code + verified email creates the account straight away", async () => {
    const reg = await startSignup(body());
    const res = await call(verifyPhone, {
      body: { registrationToken: reg.body.registrationToken, code: lastCode() },
    });
    expect(res.code).toBe(201);
    expect(res.body.accountCreated).toBe(true);
    expect(fake.store.users.get("uid1").phoneVerified).toBe(true);
    expect(fake.store.pendingRegistrations.size).toBe(0);
  });

  test("right code but email not verified yet: phone is remembered, account waits", async () => {
    emailVerified(false);
    const reg = await startSignup(body());
    const res = await call(verifyPhone, {
      body: { registrationToken: reg.body.registrationToken, code: lastCode() },
    });
    expect(res.code).toBe(200);
    expect(res.body.accountCreated).toBe(false);
    expect(fake.store.users.size).toBe(0);
    expect(fake.store.pendingRegistrations.get("uid1").phoneVerified).toBe(
      true,
    );

    emailVerified(true);
    expect((await doLogin()).code).toBe(200); // now both are done
    expect(fake.store.users.get("uid1").phoneVerified).toBe(true);
  });

  test("login before the phone code is refused and hands out a fresh token", async () => {
    const reg = await startSignup(body());
    const res = await doLogin();
    expect(res.code).toBe(403);
    expect(res.body.phoneNotVerified).toBe(true);
    expect(fake.store.users.size).toBe(0);

    const code = lastCode();
    const old = await call(verifyPhone, {
      body: { registrationToken: reg.body.registrationToken, code },
    });
    expect(old.code).toBe(404); // the old token no longer works
    const fresh = await call(verifyPhone, {
      body: { registrationToken: res.body.registrationToken, code },
    });
    expect(fresh.code).toBe(201);
  });

  test("wrong code counts down, and the 5th wrong try locks the code", async () => {
    const reg = await startSignup(body());
    const token = reg.body.registrationToken;
    const right = lastCode();
    const wrong = right === "000000" ? "111111" : "000000";
    let res;
    for (let i = 1; i <= 5; i++) {
      res = await call(verifyPhone, {
        body: { registrationToken: token, code: wrong },
      });
      expect(res.code).toBe(400);
      expect(res.body.attemptsLeft).toBe(5 - i);
    }
    res = await call(verifyPhone, {
      body: { registrationToken: token, code: right },
    });
    expect(res.code).toBe(429); // even the right code is refused now
    expect(fake.store.users.size).toBe(0);
  });

  test("an expired code is refused", async () => {
    const reg = await startSignup(body());
    const p = fake.store.pendingRegistrations.get("uid1");
    p.otp.expiresAt = fake.daysFromNow(-1);
    const res = await call(verifyPhone, {
      body: { registrationToken: reg.body.registrationToken, code: lastCode() },
    });
    expect(res.code).toBe(400);
    expect(res.body.message).toMatch(/expired/i);
  });

  test("resend: 60 second wait, then a new code works and the old one does not", async () => {
    const reg = await startSignup(body());
    const token = reg.body.registrationToken;
    const first = lastCode();

    const tooSoon = await call(resendPhoneCode, {
      body: { registrationToken: token },
    });
    expect(tooSoon.code).toBe(429);

    fake.store.pendingRegistrations.get("uid1").otp.lastSentAt =
      fake.daysFromNow(-1);
    const ok = await call(resendPhoneCode, {
      body: { registrationToken: token },
    });
    expect(ok.code).toBe(200);
    const second = lastCode();

    if (second !== first) {
      expect(
        (
          await call(verifyPhone, {
            body: { registrationToken: token, code: first },
          })
        ).code,
      ).toBe(400);
    }
    expect(
      (
        await call(verifyPhone, {
          body: { registrationToken: token, code: second },
        })
      ).code,
    ).toBe(201);
  });

  test("at most 5 codes per hour to one phone number", async () => {
    for (let i = 0; i < 5; i++) {
      const r = await startSignup(body({ username: `user_${i}x` }));
      expect(r.code).toBe(201);
    }
    const sixth = await startSignup(body({ username: "user_6xx" }));
    expect(sixth.code).toBe(429);
  });

  test("a garbage token is a 404", async () => {
    const res = await call(verifyPhone, {
      body: { registrationToken: "nope".repeat(5), code: "123456" },
    });
    expect(res.code).toBe(404);
  });
});

describe("OTP_MODE=live", () => {
  test("when WhatsApp cannot send, the sign-up is rolled back (502)", async () => {
    process.env.OTP_MODE = "live";
    delete process.env.WHATSAPP_PHONE_NUMBER_ID;
    delete process.env.WHATSAPP_ACCESS_TOKEN;
    const res = await startSignup(body());
    expect(res.code).toBe(502);
    expect(fake.store.pendingRegistrations.size).toBe(0);
    expect(fake.authMock.deleteUser).toHaveBeenCalledWith("uid1");
  });

  test("with credentials, it posts the template message to Meta", async () => {
    process.env.OTP_MODE = "live";
    process.env.WHATSAPP_PHONE_NUMBER_ID = "12345";
    process.env.WHATSAPP_ACCESS_TOKEN = "meta-token";
    const res = await startSignup(body());
    expect(res.code).toBe(201);
    const metaCall = axios.post.mock.calls.find(([url]) =>
      url.includes("graph.facebook.com"),
    );
    expect(metaCall[0]).toMatch(/\/12345\/messages$/);
    expect(metaCall[1]).toMatchObject({
      messaging_product: "whatsapp",
      to: "2348055550001",
      type: "template",
    });
    expect(metaCall[2].headers.Authorization).toBe("Bearer meta-token");
    delete process.env.WHATSAPP_PHONE_NUMBER_ID;
    delete process.env.WHATSAPP_ACCESS_TOKEN;
  });
});

describe("OTP safety switch", () => {
  const withEnv = (env, mode, fn) => {
    const old = [process.env.NODE_ENV, process.env.OTP_MODE];
    process.env.NODE_ENV = env;
    process.env.OTP_MODE = mode;
    try {
      return fn();
    } finally {
      process.env.NODE_ENV = old[0];
      process.env.OTP_MODE = old[1];
    }
  };
  test("production refuses to start unless OTP_MODE is live", () => {
    expect(() => withEnv("production", "off", assertOtpConfig)).toThrow();
    expect(() => withEnv("production", "dev", assertOtpConfig)).toThrow();
    expect(() => withEnv("production", "live", assertOtpConfig)).not.toThrow();
    expect(() => withEnv("development", "off", assertOtpConfig)).not.toThrow();
  });
  test("an unknown mode falls back to off", async () => {
    process.env.OTP_MODE = "banana";
    const res = await startSignup(body());
    expect(res.body.phoneCodeRequired).toBe(false);
  });
});

describe("cleanup of unfinished sign-ups", () => {
  test("removes expired ones (and their unused login), keeps live ones", async () => {
    await startSignup(body({ username: "old_one" }));
    await startSignup(body({ username: "new_one", phone: "08055550002" }));
    fake.store.pendingRegistrations.get("uid1").expiresAt =
      fake.daysFromNow(-2);
    const removed = await cleanupExpiredPending();
    expect(removed).toBe(1);
    expect(fake.store.pendingRegistrations.has("uid1")).toBe(false);
    expect(fake.store.pendingRegistrations.has("uid2")).toBe(true);
    expect(fake.authMock.deleteUser).toHaveBeenCalledWith("uid1");
  });
});
