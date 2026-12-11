jest.mock(
  "../config/firebase",
  () => require("./helpers/fakeFirestore").firebaseMock,
);
jest.mock("../utils/logger", () => ({
  error: jest.fn(),
  info: jest.fn(),
  warn: jest.fn(),
}));

const fake = require("./helpers/fakeFirestore");
const { updateMe, changeUsername } = require("../controllers/settingsController");

const makeRes = () => {
  const res = {};
  res.status = jest.fn((c) => ((res.code = c), res));
  res.json = jest.fn((b) => ((res.body = b), res));
  return res;
};
const call = async (handler, req) => {
  const res = makeRes();
  await handler({ body: {}, ...req }, res);
  return res;
};
const me = { id: "u1", role: "user" };

beforeEach(() =>
  fake.reset({
    users: {
      u1: { name: "Ada Obi", role: "user" }, // old account: no username yet
      u2: { name: "Bola", role: "user", username: "bola" },
    },
    usernameLocks: { bola: { uid: "u2" } },
    reviews: {
      r1: { reviewerId: "u1", reviewerName: "Ada Obi", vendorId: "v" },
      r2: { reviewerId: "u2", reviewerName: "bola", vendorId: "v" },
    },
    applications: {
      a1: { applicantId: "u1", applicantDisplayName: "Ada Obi" },
    },
  }),
);

describe("update personal details", () => {
  test("saves a trimmed full name", async () => {
    const res = await call(updateMe, { user: me, body: { name: "  Ada Eze " } });
    expect(res.code).toBe(200);
    expect(fake.store.users.get("u1").name).toBe("Ada Eze");
  });

  test("refuses empty, one-letter or very long names", async () => {
    for (const name of ["", " ", "A", "x".repeat(81), undefined]) {
      const res = await call(updateMe, { user: me, body: { name } });
      expect(res.code).toBe(400);
    }
    expect(fake.store.users.get("u1").name).toBe("Ada Obi");
  });
});

describe("pick or change a username", () => {
  test("an old account picks one freely; it is lowercased, locked, and copied to reviews and applications", async () => {
    const res = await call(changeUsername, {
      user: me,
      body: { username: "Ada.Obi" },
    });
    expect(res.code).toBe(200);
    expect(fake.store.users.get("u1")).toMatchObject({
      username: "ada.obi",
      displayName: "ada.obi",
    });
    expect(fake.store.usernameLocks.get("ada.obi").uid).toBe("u1");
    expect(fake.store.reviews.get("r1").reviewerName).toBe("ada.obi");
    expect(fake.store.reviews.get("r2").reviewerName).toBe("bola"); // someone else's
    expect(fake.store.applications.get("a1").applicantDisplayName).toBe(
      "ada.obi",
    );
  });

  test("a taken username is refused and nothing changes", async () => {
    const res = await call(changeUsername, {
      user: me,
      body: { username: "BOLA" },
    });
    expect(res.code).toBe(409);
    expect(fake.store.users.get("u1").username).toBeUndefined();
  });

  test("invalid and reserved usernames are refused", async () => {
    for (const username of ["ab", "has space", "_bad", "admin", "", undefined]) {
      const res = await call(changeUsername, { user: me, body: { username } });
      expect(res.code).toBe(400);
    }
  });

  test("changing again within 30 days is refused; after 30 days it works and the old name is released", async () => {
    await call(changeUsername, { user: me, body: { username: "first_name" } });
    const early = await call(changeUsername, {
      user: me,
      body: { username: "second_name" },
    });
    expect(early.code).toBe(409);
    expect(early.body).toMatchObject({ code: "USERNAME_COOLDOWN", daysLeft: 30 });

    fake.store.users.get("u1").usernameChangedAt = fake.daysFromNow(-31);
    const ok = await call(changeUsername, {
      user: me,
      body: { username: "second_name" },
    });
    expect(ok.code).toBe(200);
    expect(fake.store.usernameLocks.has("first_name")).toBe(false);
    expect(fake.store.usernameLocks.get("second_name").uid).toBe("u1");

    // the released name is free for someone else
    const other = await call(changeUsername, {
      user: { id: "u2", role: "user" },
      body: { username: "first_name" },
    });
    expect(other.code).toBe(200);
  });

  test("choosing your current username is a 400, not a cooldown trigger", async () => {
    await call(changeUsername, { user: me, body: { username: "mine_now" } });
    const res = await call(changeUsername, {
      user: me,
      body: { username: "MINE_NOW" },
    });
    expect(res.code).toBe(400);
  });
});
