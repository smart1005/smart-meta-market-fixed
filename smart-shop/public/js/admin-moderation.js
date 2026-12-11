// Admin: jobs waiting for approval, reports queue, vendor verify badge.
// Loaded after admin.js (uses BASE_URL, authHeaders, handleResponse, escapeHtml, showToast, loadAllData).
const adminCall = async (method, path, body) =>
  handleResponse(
    await fetch(`${BASE_URL}${path}`, {
      method,
      headers: authHeaders(),
      body: body ? JSON.stringify(body) : undefined,
    }),
  );

const adminSay = (id, text, kind = "error") => {
  const el = document.getElementById(id);
  if (!el) return;
  el.textContent = text || "";
  el.className = text ? `msg show ${kind}` : "msg";
};

const adminDate = (v) => {
  const s = v?._seconds ?? v?.seconds;
  const d = s !== undefined ? new Date(s * 1000) : v ? new Date(v) : null;
  return d ? d.toLocaleString("en-NG", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "";
};

// ── Vendor verified badge ──
const handleVerify = async (id, verified) => {
  const res = await adminCall("PATCH", `/vendors/${encodeURIComponent(id)}/verify`, { verified });
  if (res.ok) {
    showToast(verified ? "Vendor verified" : "Badge removed");
    loadAllData();
  } else showToast(res.message || "Could not update the badge", "error");
};

// ── Jobs waiting for approval ──
let pendingCursor = null;

const loadPendingJobs = async (more = false) => {
  const box = document.getElementById("pending-jobs");
  if (!more) { pendingCursor = null; box.innerHTML = '<p class="empty">Loading...</p>'; }
  adminSay("jobs-msg", "");
  const q = new URLSearchParams({ limit: "20" });
  if (more && pendingCursor) q.set("cursor", pendingCursor);
  const res = await adminCall("GET", `/jobs/pending?${q}`);
  if (!res.ok) { box.innerHTML = ""; return adminSay("jobs-msg", res.message || "Unable to load jobs."); }

  const html = (res.jobs || []).map((j) => `
    <div class="card" style="margin-bottom:12px" data-job="${escapeHtml(j.id)}">
      <h3 style="margin-bottom:4px">${escapeHtml(j.title)}</h3>
      <div class="meta">
        <span>Category: ${escapeHtml(j.category || "")}</span>
        <span>${j.budget && j.budget.amount ? "Price: N" + Number(j.budget.amount).toLocaleString("en-NG") + (j.budget.negotiable ? " (negotiable)" : "") : "No price set"}</span>
        ${j.location ? `<span>${escapeHtml(j.location)}</span>` : ""}
        <span>${escapeHtml(adminDate(j.createdAt))}</span>
      </div>
      <p class="job-desc">${escapeHtml(j.description || "")}</p>
      <div class="meta"><span>Posted by ${escapeHtml(j.ownerUsername || "unknown")}${j.ownerName ? " (" + escapeHtml(j.ownerName) + ")" : ""}</span></div>
      <div class="inline-actions">
        <button class="btn btn-primary btn-sm" type="button" onclick="reviewJob('${escapeHtml(j.id)}','approve')">Approve</button>
        <button class="btn btn-danger btn-sm" type="button" onclick="reviewJob('${escapeHtml(j.id)}','reject')">Reject</button>
      </div>
    </div>`).join("");

  box.innerHTML = more ? box.innerHTML + html : html || '<p class="empty">No jobs are waiting for approval.</p>';
  pendingCursor = res.nextCursor || null;
  document.getElementById("jobs-more").style.display = pendingCursor ? "inline-block" : "none";
};

const reviewJob = async (id, decision) => {
  let reason = "";
  if (decision === "reject") {
    const input = prompt("Reason for rejecting (optional, the poster will see it):", "");
    if (input === null) return;
    reason = input.trim();
  }
  const res = await adminCall("PATCH", `/jobs/${encodeURIComponent(id)}/review`, { decision, reason: reason || undefined });
  if (res.ok) {
    showToast(decision === "approve" ? "Job approved" : "Job rejected");
    const card = document.querySelector(`[data-job="${id}"]`);
    if (card) card.remove();
    if (!document.querySelector("[data-job]") && !pendingCursor) {
      document.getElementById("pending-jobs").innerHTML = '<p class="empty">No jobs are waiting for approval.</p>';
    }
  } else adminSay("jobs-msg", res.message || "Could not save your decision.");
};

// ── Reports ──
let reportsCursor = null;
const reportReasons = { scam: "Scam", fake_listing: "Fake listing", abusive: "Abusive", inappropriate: "Inappropriate", spam: "Spam", other: "Other" };

const loadReports = async (more = false) => {
  const box = document.getElementById("reports-list");
  if (!more) { reportsCursor = null; box.innerHTML = '<p class="empty">Loading...</p>'; }
  adminSay("reports-msg", "");
  const q = new URLSearchParams({ limit: "20" });
  const status = document.getElementById("report-status").value;
  const type = document.getElementById("report-type").value;
  if (status) q.set("status", status);
  if (type) q.set("targetType", type);
  if (more && reportsCursor) q.set("cursor", reportsCursor);
  const res = await adminCall("GET", `/reports?${q}`);
  if (!res.ok) { box.innerHTML = ""; return adminSay("reports-msg", res.message || "Unable to load reports."); }

  const html = (res.reports || []).map((r) => `
    <div class="card" style="margin-bottom:12px" data-report="${escapeHtml(r.id)}" data-type="${escapeHtml(r.targetType)}" data-target="${escapeHtml(r.targetId)}">
      <div class="topbar" style="margin-bottom:6px">
        <h3>${escapeHtml(r.targetType)}: ${escapeHtml(reportReasons[r.reason] || r.reason)}</h3>
        <span class="badge ${r.status === "open" ? "warn" : "good"}">${escapeHtml(r.status)}</span>
      </div>
      <div class="meta"><span>${escapeHtml(adminDate(r.createdAt))}</span>${r.targetReportCount > 1 ? `<span>${Number(r.targetReportCount)} reports against this item</span>` : ""}</div>
      ${r.details ? `<p style="margin-top:8px">${escapeHtml(r.details)}</p>` : ""}
      ${r.adminNote ? `<p class="meta">Note: ${escapeHtml(r.adminNote)}</p>` : ""}
      <div class="item-box" style="margin-top:8px"></div>
      <div class="inline-actions">
        <button class="btn btn-outline btn-sm" type="button" onclick="showReportItem('${escapeHtml(r.id)}')">Show the item</button>
        <input class="input" placeholder="Note (optional)" maxlength="500" style="max-width:220px" />
        <select class="input" style="max-width:150px">
          <option value="reviewed">Reviewed</option>
          <option value="actioned">Actioned</option>
          <option value="dismissed">Dismissed</option>
          <option value="open">Reopen</option>
        </select>
        <button class="btn btn-primary btn-sm" type="button" onclick="saveReport('${escapeHtml(r.id)}')">Save</button>
        ${["job", "review", "product", "service"].includes(r.targetType) ? `<button class="btn btn-danger btn-sm" type="button" onclick="deleteReported('${escapeHtml(r.id)}')">Delete the item</button>` : ""}
      </div>
    </div>`).join("");

  box.innerHTML = more ? box.innerHTML + html : html || '<p class="empty">No reports here.</p>';
  reportsCursor = res.nextCursor || null;
  document.getElementById("reports-more").style.display = reportsCursor ? "inline-block" : "none";
};

const reportCard = (id) => document.querySelector(`[data-report="${id}"]`);

const showReportItem = async (id) => {
  const card = reportCard(id);
  const box = card.querySelector(".item-box");
  const res = await adminCall("GET", `/reports/${encodeURIComponent(id)}`);
  if (!res.ok) { box.textContent = res.message || "Unable to load."; return; }
  if (!res.target) { box.innerHTML = '<div class="msg show info">This item has already been deleted.</div>'; return; }
  const t = res.target;
  const lines = Object.entries(t).filter(([, v]) => v !== undefined && v !== null && v !== "")
    .map(([k, v]) => `<div><strong>${escapeHtml(k)}:</strong> ${escapeHtml(typeof v === "object" ? JSON.stringify(v) : String(v))}</div>`).join("");
  const link = card.dataset.type === "vendor" ? `<div><a href="vendor.html?id=${encodeURIComponent(card.dataset.target)}" target="_blank">Open the vendor page</a> (suspend from the Vendors tab)</div>` : "";
  box.innerHTML = `<div class="card" style="background:var(--bg)">${lines}${link}</div>`;
};

const saveReport = async (id) => {
  const card = reportCard(id);
  const note = card.querySelector("input").value.trim();
  const status = card.querySelector("select").value;
  const res = await adminCall("PATCH", `/reports/${encodeURIComponent(id)}`, { status, note });
  if (res.ok) { showToast(res.message || "Saved"); loadReports(); } else adminSay("reports-msg", res.message || "Could not save.");
};

const deleteReported = async (id) => {
  const card = reportCard(id);
  const { type, target } = card.dataset;
  if (!confirm(`Delete this ${type} permanently?`)) return;
  const paths = { job: `/jobs/${encodeURIComponent(target)}`, review: `/reviews/${encodeURIComponent(target)}`, product: `/products/${encodeURIComponent(target)}`, service: `/services/${encodeURIComponent(target)}` };
  const res = await adminCall("DELETE", paths[type], type === "job" ? { confirm: true } : undefined);
  if (res.ok) {
    showToast("Deleted");
    await adminCall("PATCH", `/reports/${encodeURIComponent(id)}`, { status: "actioned", note: "Item deleted by admin" });
    loadReports();
  } else adminSay("reports-msg", res.message || "Could not delete the item.");
};
