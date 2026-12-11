// Settings & Subscription page (settings.html).
// Uses BASE_URL, authHeaders, handleResponse, escapeHtml, showToast, getToken,
// initializeSubscription, verifySubscription, getMyVendorProfile, getStates, getLgas from api.js.
(() => {
  const $ = (id) => document.getElementById(id);
  const esc = escapeHtml;
  let account = null;
  let vendor = null;
  let cooldownUntil = null;
  let states = [];
  let lastReference = null;

  const toDate = (v) => {
    if (!v) return null;
    if (v.toDate) return v.toDate();
    const s = v._seconds ?? v.seconds;
    return new Date(s !== undefined ? s * 1000 : v);
  };
  const fmtDate = (d) =>
    d
      ? d.toLocaleDateString("en-NG", {
          day: "numeric",
          month: "long",
          year: "numeric",
        })
      : "—";
  const say = (id, text, kind = "error") => {
    const el = $(id);
    if (!el) return;
    el.textContent = text || "";
    el.className = text ? `msg show ${kind}` : "msg";
  };
  const api = async (method, path, body) => {
    const res = await fetch(`${BASE_URL}${path}`, {
      method,
      headers: authHeaders(),
      body: body ? JSON.stringify(body) : undefined,
    });
    return handleResponse(res);
  };

  // ── Subscription summary ──
  const subInfo = () => {
    const expiry = toDate(account.subscriptionExpiry);
    const daysLeft = expiry ? Math.ceil((expiry - new Date()) / 86400000) : 0;
    const active =
      account.subscriptionStatus === "active" && expiry && expiry > new Date();
    let badge;
    if (account.subscriptionStatus === "suspended")
      badge = '<span class="badge bad">Suspended</span>';
    else if (active && account.onTrial)
      badge = '<span class="badge good">Free trial</span>';
    else if (active) badge = '<span class="badge good">Active</span>';
    else badge = '<span class="badge bad">Inactive</span>';
    return { expiry, daysLeft, active, badge };
  };

  const usernameCooldownDays = () => {
    const changed = toDate(account.usernameChangedAt);
    if (!account.username || !changed) return 0;
    return Math.max(
      0,
      Math.ceil((changed.getTime() + 30 * 86400000 - Date.now()) / 86400000),
    );
  };

  const render = () => {
    const sub = subInfo();
    const wait = usernameCooldownDays();
    const phoneBadge = account.phoneVerified
      ? '<span class="badge good">Verified by WhatsApp</span>'
      : '<span class="badge warn">Not verified</span>';

    $("content").innerHTML = `
      <section class="card section">
        <h3>Personal details</h3>
        <p style="margin-bottom:12px">Your email and phone are never shown to other people.</p>
        <div class="field">
          <label for="f-name">Full name (private)</label>
          <input class="input" id="f-name" maxlength="80" value="${esc(account.name || "")}" />
          <div class="inline-actions"><button class="btn btn-primary btn-sm" id="save-name" type="button">Save name</button></div>
          <div id="name-msg" class="msg"></div>
        </div>
        <div class="field">
          <label for="f-username">Username (your public name)</label>
          <input class="input" id="f-username" maxlength="20" autocomplete="off" value="${esc(account.username || "")}" placeholder="Pick a username" ${wait ? "disabled" : ""} />
          <small class="hint" id="hint-username">${
            account.username
              ? wait
                ? `You can change your username again in ${wait} day${wait === 1 ? "" : "s"}.`
                : "You can change it once every 30 days."
              : "You don't have a username yet. Pick one: it is the name other people see."
          }</small>
          ${wait ? "" : '<div class="inline-actions"><button class="btn btn-primary btn-sm" id="save-username" type="button">Save username</button></div>'}
          <div id="username-msg" class="msg"></div>
        </div>
        <div class="row"><span>Email</span><span>${esc(account.email || "—")}</span></div>
        <div class="row"><span>Phone / WhatsApp</span><span>${esc(account.phone || "—")} ${phoneBadge}</span></div>
      </section>

      <section class="card section">
        <h3>Verification</h3>
        <div class="row"><span>Email</span><span><span class="badge ${getUserEmailVerified() ? "good" : "warn"}">${getUserEmailVerified() ? "Verified" : "Not verified"}</span></span></div>
        <div class="row"><span>Phone (WhatsApp)</span><span>${phoneBadge}</span></div>
      </section>

      <section class="card section">
        <h3>Subscription</h3>
        <div class="row"><span>Status</span><span>${sub.badge}</span></div>
        <div class="row"><span>Expires</span><span>${esc(fmtDate(sub.expiry))}${sub.active ? ` (${sub.daysLeft} day${sub.daysLeft === 1 ? "" : "s"} left)` : ""}</span></div>
        ${sub.active ? "" : '<div class="msg show error">Your account is not active. Everything of yours is hidden from other people, and you cannot post, apply or sell. You can still log in, browse and pay.</div>'}
        <div class="plans">
          <div class="card plan"><span>Monthly</span><strong>₦1,000</strong><p>30 days</p><button class="btn btn-primary btn-sm" data-plan="monthly" type="button">Pay monthly</button></div>
          <div class="card plan"><span>Yearly</span><strong>₦10,000</strong><p>365 days</p><button class="btn btn-primary btn-sm" data-plan="yearly" type="button">Pay yearly</button></div>
        </div>
        <div id="pay-msg" class="msg"></div>
        <div class="inline-actions"><button class="btn btn-outline btn-sm" id="check-pay" type="button" hidden>I have paid: check my payment</button></div>
      </section>

      <section class="card section">
        <h3>Password</h3>
        <p>We will email you a link to set a new password.</p>
        <div class="inline-actions"><button class="btn btn-outline btn-sm" id="reset-pw" type="button">Email me a reset link</button></div>
        <div id="pw-msg" class="msg"></div>
      </section>

      <section class="card section" id="vendor-section">${vendorHtml()}</section>
    `;
    wire();
  };

  const getUserEmailVerified = () => getUser()?.emailVerified !== false;

  const vendorHtml = () => {
    if (vendor) {
      return `
        <h3>Your vendor profile</h3>
        <div class="row"><span>Type</span><span>${esc(vendor.vendorType === "service" ? "Service vendor" : "Product vendor")}</span></div>
        <div class="row"><span>Business name</span><span>${esc(vendor.businessName || "—")}</span></div>
        <div class="inline-actions"><button class="btn btn-danger btn-sm" id="remove-vendor" type="button">Remove vendor profile</button></div>
        <div id="remove-box" hidden style="margin-top:12px">
          <div class="msg show error">This permanently deletes your products, services, collections, reviews and all your pictures. You must then wait 10 days before you can become a vendor again.</div>
          <div class="field"><label for="remove-confirm">Type REMOVE to confirm</label><input class="input" id="remove-confirm" autocomplete="off" /></div>
          <button class="btn btn-danger btn-sm" id="remove-go" type="button">Delete my vendor profile</button>
        </div>
        <div id="vendor-msg" class="msg"></div>`;
    }
    const cool = cooldownUntil && cooldownUntil > new Date();
    return `
      <h3>Become a vendor</h3>
      <p style="margin-bottom:12px">Pick ONE type. You can sell products or offer services.</p>
      ${cool ? `<div class="msg show info">You removed your vendor profile recently. You can become a vendor again on ${esc(fmtDate(cooldownUntil))}.</div>` : ""}
      <div class="field"><label for="v-type">Type</label><select class="input" id="v-type" ${cool ? "disabled" : ""}><option value="product">Products</option><option value="service">Services</option></select></div>
      <div class="field"><label for="v-name">Business name</label><input class="input" id="v-name" maxlength="80" ${cool ? "disabled" : ""} /></div>
      <div class="field"><label for="v-state">State</label><select class="input" id="v-state" ${cool ? "disabled" : ""}><option value="">Select state</option>${states.map((s) => `<option value="${esc(s)}">${esc(s)}</option>`).join("")}</select></div>
      <div class="field"><label for="v-lga">LGA</label><select class="input" id="v-lga" disabled><option value="">Select state first</option></select></div>
      <button class="btn btn-primary btn-sm" id="become-go" type="button" ${cool ? "disabled" : ""}>Become a vendor</button>
      <div id="vendor-msg" class="msg"></div>`;
  };

  // ── Wiring ──
  const wire = () => {
    $("save-name").addEventListener("click", async () => {
      const name = $("f-name").value.trim();
      if (name.length < 2)
        return say("name-msg", "Full name must be at least 2 characters.");
      const res = await api("PATCH", "/users/me", { name });
      if (res.ok) {
        account.name = res.name;
        say("name-msg", "Saved.", "ok");
      } else say("name-msg", res.message || "Could not save.");
    });

    // live username check
    const uInput = $("f-username"),
      uHint = $("hint-username");
    let timer,
      last = account.username || "";
    if (uInput && !uInput.disabled) {
      uInput.addEventListener("input", () => {
        clearTimeout(timer);
        const v = uInput.value.trim();
        if (v.length < 3 || v.toLowerCase() === last) {
          uHint.textContent = "";
          return;
        }
        timer = setTimeout(async () => {
          try {
            const res = await fetch(
              `${BASE_URL}/auth/check/username?username=${encodeURIComponent(v)}`,
            );
            if (!res.ok) return (uHint.textContent = "");
            const d = await res.json();
            uHint.textContent = d.available
              ? "✓ Available"
              : `✗ ${d.message || "Not available"}`;
            uHint.className = "hint " + (d.available ? "ok" : "bad");
          } catch {
            uHint.textContent = "";
          }
        }, 600);
      });
    }
    const saveU = $("save-username");
    if (saveU)
      saveU.addEventListener("click", async () => {
        const username = uInput.value.trim();
        if (!username) return say("username-msg", "Enter a username.");
        if (
          account.username &&
          !confirm(
            "You can only change your username once every 30 days. Continue?",
          )
        )
          return;
        const res = await api("POST", "/users/me/username", { username });
        if (res.ok) {
          account.username = res.username;
          account.usernameChangedAt = new Date().toISOString();
          render();
          say("username-msg", "Username saved.", "ok");
        } else
          say("username-msg", res.message || "Could not save the username.");
      });

    // pay
    document.querySelectorAll("[data-plan]").forEach((b) =>
      b.addEventListener("click", async () => {
        say("pay-msg", "Starting your payment…", "info");
        const res = await initializeSubscription(b.dataset.plan);
        if (res.paymentUrl) {
          lastReference = res.reference;
          window.open(res.paymentUrl, "_blank");
          say(
            "pay-msg",
            "Complete the payment in the new tab, then come back and tap “I have paid”.",
            "info",
          );
          $("check-pay").hidden = false;
        } else say("pay-msg", res.message || "Could not start the payment.");
      }),
    );
    $("check-pay").addEventListener("click", async () => {
      if (!lastReference) return;
      const res = await verifySubscription(lastReference);
      if (res.ok && /activated|extended|success/i.test(res.message || "")) {
        say("pay-msg", res.message, "ok");
        await load();
      } else
        say(
          "pay-msg",
          res.message ||
            "We have not received that payment yet. Try again in a minute.",
          "info",
        );
    });

    $("reset-pw").addEventListener("click", async () => {
      const res = await fetch(`${BASE_URL}/auth/forgot-password`, {
        method: "POST",
        headers: jsonHeaders(),
        body: JSON.stringify({ email: account.email }),
      });
      let d = {};
      try {
        d = await res.json();
      } catch {}
      say("pw-msg", d.message || "Done.", res.ok ? "ok" : "error");
    });

    // vendor
    const rm = $("remove-vendor");
    if (rm) {
      rm.addEventListener("click", () => ($("remove-box").hidden = false));
      $("remove-go").addEventListener("click", async () => {
        if ($("remove-confirm").value.trim() !== "REMOVE")
          return say("vendor-msg", "Type REMOVE to confirm.");
        const res = await api("DELETE", "/vendors/me", { confirm: true });
        if (res.ok) {
          showToast("Vendor profile removed");
          await load();
        } else
          say("vendor-msg", res.message || "Could not remove your profile.");
      });
    }
    const st = $("v-state");
    if (st) {
      st.addEventListener("change", async () => {
        const lga = $("v-lga");
        if (!st.value) {
          lga.innerHTML = '<option value="">Select state first</option>';
          lga.disabled = true;
          return;
        }
        lga.innerHTML = '<option value="">Loading…</option>';
        const res = await getLgas(st.value);
        lga.innerHTML =
          '<option value="">Select LGA</option>' +
          (res.lgas || [])
            .map((l) => `<option value="${esc(l)}">${esc(l)}</option>`)
            .join("");
        lga.disabled = false;
      });
      $("become-go").addEventListener("click", async () => {
        const body = {
          vendorType: $("v-type").value,
          businessName: $("v-name").value.trim(),
          state: st.value,
          lga: $("v-lga").value,
        };
        if (body.businessName.length < 2)
          return say("vendor-msg", "Enter your business name.");
        if (!body.state || !body.lga)
          return say("vendor-msg", "Choose your state and LGA.");
        const res = await api("POST", "/vendors/become", body);
        if (res.ok) {
          showToast(res.message || "You are now a vendor");
          await load();
        } else
          say(
            "vendor-msg",
            res.message || "Could not create your vendor profile.",
          );
      });
    }
  };

  // ── Load ──
  const load = async () => {
    const res = await getMyVendorProfile();
    if (!res.ok || !res.account) {
      if (res.status === 403) {
        location.href = "admin.html";
        return;
      }
      return say("page-msg", res.message || "Unable to load your settings.");
    }
    account = res.account;
    vendor = res.vendor || null;
    cooldownUntil = toDate(res.vendorCooldownUntil);
    render();
    if (location.hash === "#vendor-section")
      $("vendor-section")?.scrollIntoView();
  };

  $("logout-btn").addEventListener("click", () => logout());

  if (!getToken()) {
    location.href = "auth.html?next=settings.html";
    return;
  }
  getStates()
    .then((r) => {
      states = r.states || [];
    })
    .catch(() => {})
    .finally(load);
})();
