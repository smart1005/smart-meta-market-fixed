// Test helper: runs the new two-step sign-up in OTP_MODE=off and finishes it
// the way a real person would (email verified, then log in), without a phone code.
const fake = require("./fakeFirestore");
const { registerVendor } = require("../../controllers/registrationController");
const { finalizeRegistration } = require("../../utils/registration");

const makeRes = () => {
  const res = {};
  res.status = jest.fn((c) => ((res.code = c), res));
  res.json = jest.fn((b) => ((res.body = b), res));
  return res;
};

const startSignup = async (body) => {
  const res = makeRes();
  await registerVendor({ body }, res);
  return res;
};

const registerAndFinalize = async (body) => {
  const res = await startSignup(body);
  if (res.code === 201) {
    const uid = res.body.vendorId;
    fake.authMock.getUser.mockResolvedValue({ uid, emailVerified: true });
    await finalizeRegistration(uid);
  }
  return res;
};

module.exports = { makeRes, startSignup, registerAndFinalize };
