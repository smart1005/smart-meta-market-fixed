// My Job Applications (my-applications.html).
(() => {
  const $ = (id) => document.getElementById(id);
  const esc = escapeHtml;

  if (!getToken()) { location.replace("auth.html?next=my-applications.html"); return; }

  const toDate = (v) => {
    if (!v) return null;
    const s = v._seconds ?? v.seconds;
    return new Date(s !== undefined ? s * 1000 : v);
  };
  const say = (text, kind = "error") => {
    const el = $("page-msg");
    el.textContent = text || "";
    el.className = text ? `msg show ${kind}` : "msg";
  };
  const call = async (method, path) =>
    handleResponse(await fetch(`${BASE_URL}${path}`, { method, headers: authHeaders() }));

  const load = async () => {
    const r = await call("GET", "/applications/mine");
    if (!r.ok) { say(r.message || "Unable to load your applications."); $("list").innerHTML = ""; return; }
    const apps = r.applications || [];
    if (!apps.length) { $("list").innerHTML = '<p class="empty">You have not applied to any job yet.</p>'; return; }
    $("list").innerHTML = apps.map((a) => {
      const d = toDate(a.createdAt);
      return `
      <div class="card section" data-id="${esc(a.id)}">
        <div class="topbar" style="margin-bottom:6px">
          <h3>${esc(a.jobTitle || "Job")}</h3>
          ${a.status === "contacted" ? '<span class="badge good">Contacted</span>' : '<span class="badge warn">Applied</span>'}
        </div>
        <div class="meta"><span>${d ? "Applied on " + esc(d.toLocaleDateString("en-NG", { day: "numeric", month: "short", year: "numeric" })) : ""}</span>${a.jobAvailable ? "" : "<span>This job is no longer on the board</span>"}</div>
        <div class="inline-actions">
          ${a.jobAvailable ? `<a class="btn btn-outline btn-sm" href="job.html?id=${encodeURIComponent(a.jobId)}">View job</a>` : ""}
          <button class="btn btn-danger btn-sm" data-act="withdraw" type="button">Withdraw</button>
        </div>
      </div>`;
    }).join("");
  };

  $("list").addEventListener("click", async (e) => {
    const btn = e.target.closest('button[data-act="withdraw"]');
    if (!btn) return;
    if (!confirm("Withdraw this application?")) return;
    const r = await call("DELETE", `/applications/${encodeURIComponent(btn.closest("[data-id]").dataset.id)}`);
    if (r.ok) { showToast("Application withdrawn"); load(); } else say(r.message || "Could not withdraw.");
  });

  load();
})();
