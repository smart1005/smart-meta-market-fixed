// Register, WhatsApp code, login and forgot-password (auth.html).
// Uses BASE_URL, handleResponse, jsonHeaders and escapeHtml from api.js.
// Names here start with "au" to avoid clashing with api.js globals.
(() => {
  const $ = (id) => document.getElementById(id);
  const VIEWS = ["login", "register", "code", "done", "forgot"];
  let registrationToken = null; // memory only, never stored
  let resendTimer = null;
  let signupEmail = "";

  const params = new URLSearchParams(location.search);
  // only same-site pages are allowed as a return address
  const nextPage = (() => {
    const n = params.get("next") || "";
    return /^[a-zA-Z0-9_\-./?=&%]+$/.test(n) && !n.startsWith("/") && !n.includes("..") && !n.includes("//") ? n : "dashboard.html";
  })();

  const show = (name) => {
    VIEWS.forEach((v) => ($("view-" + v).hidden = v !== name));
    window.scrollTo(0, 0);
  };
  const say = (id, text, kind = "error") => {
    const el = $(id);
    el.textContent = text || "";
    el.className = text ? `msg show ${kind}` : "msg";
  };
  const busy = (btn, on, label) => {
    btn.disabled = on;
    if (label) btn.textContent = on ? "Please wait…" : label;
  };
  const post = async (path, body) => {
    try {
      const res = await fetch(`${BASE_URL}${path}`, { method: "POST", headers: jsonHeaders(), body: JSON.stringify(body) });
      let data = {};
      try { data = await res.json(); } catch { data = { message: "Unexpected server response. Please try again." }; }
      return { status: res.status, ok: res.ok, ...data };
    } catch {
      return { status: 0, ok: false, message: "Cannot reach the server. Check your internet and try again." };
    }
  };

  document.querySelectorAll("[data-go]").forEach((b) => b.addEventListener("click", () => {
    say("login-msg"); say("reg-msg"); say("forgot-msg");
    show(b.dataset.go);
  }));

  // ── Live "taken / available" messages ──
  const liveChecks = [
    { id: "reg-email", path: "email", ready: (v) => /\S+@\S+\.\S+/.test(v) },
    { id: "reg-phone", path: "phone", ready: (v) => v.replace(/\D/g, "").length >= 10 },
    { id: "reg-username", path: "username", ready: (v) => v.length >= 3 },
  ];
  const checkState = {}; // path -> true (ok) / false (taken) / null (unknown)
  liveChecks.forEach(({ id, path, ready }) => {
    const input = $(id), hint = $("hint-" + path);
    let timer, last = "";
    const run = async () => {
      const value = input.value.trim();
      if (!value || value === last || !ready(value)) return;
      last = value;
      try {
        const res = await fetch(`${BASE_URL}/auth/check/${path}?${path}=${encodeURIComponent(value)}`);
        if (!res.ok) { hint.textContent = ""; checkState[path] = null; return; } // a 429 never blocks signing up
        const data = await res.json();
        checkState[path] = !!data.available;
        hint.textContent = data.available ? "✓ Available" : `✗ ${data.message || "Not available"}`;
        hint.className = "hint " + (data.available ? "ok" : "bad");
      } catch { hint.textContent = ""; checkState[path] = null; }
    };
    input.addEventListener("input", () => { clearTimeout(timer); hint.textContent = ""; checkState[path] = null; last = ""; timer = setTimeout(run, 600); });
    input.addEventListener("blur", run);
  });

  // After signing up: clear the form and send the person to the login screen
  // with a clear message (the account becomes usable once the email is verified).
  const goToLoginAfterSignup = (email) => {
    $("register-form").reset();
    Object.keys(checkState).forEach((k) => delete checkState[k]);
    ["username", "email", "phone"].forEach((k) => { $("hint-" + k).textContent = ""; });
    $("login-email").value = email || "";
    $("login-password").value = "";
    say("login-msg", `Registration successful! We sent a verification link to ${email || "your email"}. Open it (check your spam folder too), then log in here.`, "ok");
    show("login");
  };

  // ── Register ──
  $("register-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const name = $("reg-name").value.trim();
    const username = $("reg-username").value.trim();
    const email = $("reg-email").value.trim();
    const phone = $("reg-phone").value.trim();
    const password = $("reg-password").value;
    if (!name || !username || !email || !phone || !password) return say("reg-msg", "Please fill in every field.");
    if (password.length < 6) return say("reg-msg", "Password must be at least 6 characters.");
    if (password !== $("reg-confirm").value) return say("reg-msg", "The two passwords do not match.");
    if (Object.values(checkState).includes(false)) return say("reg-msg", "Please fix the fields marked ✗ first.");
    say("reg-msg");
    const btn = $("reg-btn");
    busy(btn, true, "Create account");
    const res = await post("/auth/register-vendor", { name, username, email, phone, password });
    busy(btn, false, "Create account");
    if (!res.ok) return say("reg-msg", res.message || "Could not create your account.");
    registrationToken = res.registrationToken || null;
    if (res.phoneCodeRequired && registrationToken) {
      signupEmail = email;
      show("code");
      startResendTimer(60);
      $("code-input").focus();
    } else {
      goToLoginAfterSignup(email);
    }
  });

  // ── WhatsApp code ──
  const startResendTimer = (seconds) => {
    clearInterval(resendTimer);
    const btn = $("resend-btn");
    let left = seconds;
    btn.disabled = true;
    const tick = () => {
      if (left <= 0) { clearInterval(resendTimer); btn.disabled = false; btn.textContent = "Send a new code"; return; }
      btn.textContent = `Send a new code (${left}s)`;
      left -= 1;
    };
    tick();
    resendTimer = setInterval(tick, 1000);
  };

  $("code-input").addEventListener("input", (e) => { e.target.value = e.target.value.replace(/\D/g, "").slice(0, 6); });

  $("code-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const code = $("code-input").value.trim();
    if (code.length !== 6) return say("code-msg", "Enter the 6-digit code.");
    say("code-msg");
    const btn = $("code-btn");
    busy(btn, true, "Verify");
    const res = await post("/auth/verify-phone", { registrationToken, code });
    busy(btn, false, "Verify");
    if (res.ok) return goToLoginAfterSignup(signupEmail);
    if (res.status === 404 || res.status === 410) { say("reg-msg", res.message || "This sign-up expired. Please register again."); return show("register"); }
    if (typeof res.attemptsLeft === "number") return say("code-msg", `Wrong code. ${res.attemptsLeft} ${res.attemptsLeft === 1 ? "try" : "tries"} left.`);
    say("code-msg", res.message || "Could not verify the code.");
  });

  $("resend-btn").addEventListener("click", async () => {
    say("code-msg");
    $("resend-btn").disabled = true;
    const res = await post("/auth/resend-phone-code", { registrationToken });
    if (res.ok) { say("code-msg", res.message || "A new code has been sent.", "ok"); return startResendTimer(60); }
    if (res.status === 404) { say("reg-msg", res.message || "Sign-up expired. Please register again."); return show("register"); }
    say("code-msg", res.message || "Could not send a new code.");
    startResendTimer(res.retryAfterSeconds || 60);
  });

  // ── Login ──
  $("login-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const email = $("login-email").value.trim();
    const password = $("login-password").value;
    if (!email || !password) return say("login-msg", "Enter your email and password.");
    say("login-msg");
    const btn = $("login-btn");
    busy(btn, true, "Log in");
    const res = await post("/auth/login", { email, password });
    busy(btn, false, "Log in");

    if (res.ok && res.token) {
      if (res.user?.role !== "user") return say("login-msg", "Admin accounts log in on the admin page.");
      setToken(res.token);
      setUser(res.user);
      location.href = nextPage;
      return;
    }
    if (res.emailNotVerified) return say("login-msg", "Please verify your email first. Open the link we sent you (check spam), then log in again.", "info");
    if (res.phoneNotVerified && res.registrationToken) {
      registrationToken = res.registrationToken; // a fresh token; the old one stopped working
      say("code-msg", "Enter the code we sent to your WhatsApp to finish signing up.", "info");
      show("code");
      startResendTimer(1);
      return;
    }
    if (res.registrationExpired || res.status === 410) { say("reg-msg", "Your sign-up expired. Please register again.", "info"); return show("register"); }
    say("login-msg", res.message || "Login failed.");
  });

  // ── Forgot password ──
  $("forgot-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const email = $("forgot-email").value.trim();
    if (!email) return say("forgot-msg", "Enter your email.");
    const btn = $("forgot-btn");
    busy(btn, true, "Send reset link");
    const res = await post("/auth/forgot-password", { email });
    busy(btn, false, "Send reset link");
    say("forgot-msg", res.message || "Done.", res.ok ? "ok" : "error");
  });

  show(params.get("mode") === "register" ? "register" : "login");
})();
