// Safe, readable error details for logs. Never logs request headers/config
// (an axios error carries the Authorization header with the secret key).
const errInfo = (e) => ({
  message: e?.message,
  status: e?.response?.status,
  response: e?.response?.data,
  // axios stacks add nothing useful; keep stacks for everything else
  stack: e?.isAxiosError ? undefined : e?.stack,
});

module.exports = { errInfo };
