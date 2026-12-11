// My Posted Jobs (my-jobs.html): post, edit, close, repost, see applicants, contact.
(() => {
  const $ = (id) => document.getElementById(id);
  const esc = escapeHtml;
  let jobs = [];
  let editingId = null;

  if (!getToken()) { location.replace("auth.html?next=my-jobs.html"); return; }

  const toDate = (v) => {
    if (!v) return null;
    const s = v._seconds ?? v.seconds;
    return new Date(s !== undefined ? s * 1000 : v);
  };
  const fmt = (d) => (d ? d.toLocaleDateString("en-NG", { day: "numeric", month: "short", year: "numeric" }) : "");
  const price = (b) => (b && b.amount ? `N${Number(b.amount).toLocaleString("en-NG")}${b.negotiable ? " (negotiable)" : ""}` : "No price set");
  const say = (id, text, kind = "error") => {
    const el = $(id);
    el.textContent = text || "";
    el.className = text ? `msg show ${kind}` : "msg";
  };
  const call = async (method, path, body) =>
    handleResponse(await fetch(`${BASE_URL}${path}`, { method, headers: authHeaders(), body: body ? JSON.stringify(body) : undefined }));
  const subscribeMsg = (r) =>
    r.code === "SUBSCRIPTION_REQUIRED" ? "You are not eligible, please subscribe. Open Settings to subscribe." : r.message;

  const status = (j) => {
    if (j.moderation === "pending") return ['<span class="badge warn">Waiting for admin approval</span>', "It will appear on the jobs board once it is approved."];
    if (j.moderation === "rejected") return ['<span class="badge bad">Not approved</span>', j.moderationReason ? `Reason: ${j.moderationReason}` : "You can edit it and submit it again."];
    if (j.expired) return ['<span class="badge bad">Expired</span>', "Its days ran out. Repost it to put it back on the board."];
    if (j.visible) return ['<span class="badge good">Live</span>', j.expiresAt ? `Live until ${fmt(toDate(j.expiresAt))}` : ""];
    return ['<span class="badge warn">Approved, waiting for your subscription</span>', "It goes live as soon as your subscription is active."];
  };

  const draw = () => {
    if (!jobs.length) { $("list").innerHTML = '<p class="empty">You have not posted any job yet.</p>'; return; }
    $("list").innerHTML = jobs.map((j) => {
      const [badge, note] = status(j);
      return `
      <div class="card section" data-id="${esc(j.id)}">
        <div class="topbar" style="margin-bottom:6px"><h3>${esc(j.title)}</h3>${badge}</div>
        <div class="meta"><span>${esc(j.category)}</span><span>${esc(price(j.budget))}</span>${j.location ? `<span>${esc(j.location)}</span>` : ""}</div>
        ${note ? `<p style="margin-top:8px">${esc(note)}</p>` : ""}
        <div class="inline-actions">
          <button class="btn btn-outline btn-sm" data-act="applicants" type="button">Applicants (${Number(j.applicantCount) || 0})</button>
          <button class="btn btn-outline btn-sm" data-act="edit" type="button">Edit</button>
          ${j.expired ? '<button class="btn btn-primary btn-sm" data-act="repost" type="button">Repost</button>' : ""}
          <button class="btn btn-danger btn-sm" data-act="delete" type="button">Close and delete</button>
        </div>
        <div class="applicants" hidden></div>
      </div>`;
    }).join("");
  };

  const load = async () => {
    const r = await call("GET", "/jobs/mine");
    if (!r.ok) { say("page-msg", r.message || "Unable to load your jobs."); $("list").innerHTML = ""; return; }
    jobs = r.jobs || [];
    draw();
  };

  // ── Form ──
  const openForm = (job) => {
    editingId = job ? job.id : null;
    $("form-title").textContent = job ? "Edit job" : "Post a job";
    $("edit-warning").hidden = !job;
    $("save-job").textContent = job ? "Save changes" : "Submit job";
    $("j-title").value = job?.title || "";
    $("j-description").value = job?.description || "";
    const sel = $("j-category");
    if (job?.category && ![...sel.options].some((o) => o.value === job.category)) {
      sel.insertAdjacentHTML("beforeend", `<option value="${esc(job.category)}">${esc(job.category)}</option>`);
    }
    sel.value = job?.category || "";
    $("j-amount").value = job?.budget?.amount || "";
    $("j-negotiable").checked = !!job?.budget?.negotiable;
    $("j-location").value = job?.location || "";
    say("form-msg", "");
    $("form-card").hidden = false;
    $("form-card").scrollIntoView({ behavior: "smooth" });
  };
  const closeForm = () => { $("form-card").hidden = true; editingId = null; };

  $("new-job-btn").addEventListener("click", () => openForm(null));
  $("cancel-job").addEventListener("click", closeForm);

  $("save-job").addEventListener("click", async () => {
    const amount = $("j-amount").value.trim();
    const body = {
      title: $("j-title").value.trim(),
      description: $("j-description").value.trim(),
      category: $("j-category").value.trim(),
      budget: amount ? { amount: Number(amount), negotiable: $("j-negotiable").checked } : {},
      location: $("j-location").value.trim(),
    };
    const btn = $("save-job");
    btn.disabled = true;
    const r = editingId ? await call("PATCH", `/jobs/${encodeURIComponent(editingId)}`, body) : await call("POST", "/jobs", body);
    btn.disabled = false;
    if (!r.ok) return say("form-msg", subscribeMsg(r) || "Could not save the job.");
    closeForm();
    showToast(editingId ? "Saved. Your job is waiting for admin approval again." : "Job submitted. It will appear once an admin approves it.");
    load();
  });

  // ── Category suggestions ──
  fetch(`${BASE_URL}/services/job-titles`).then((r) => r.json()).then((d) => {
    const cats = [...new Set((d.jobTitles || []).map((x) => x.category).filter(Boolean))].sort();
    $("j-category").insertAdjacentHTML("beforeend", cats.map((c) => `<option value="${esc(c)}">${esc(c)}</option>`).join(""));
  }).catch(() => {});

  // ── Card actions ──
  const applicantsHtml = (apps) =>
    apps.length
      ? apps.map((a) => `
        <div class="applicant" data-app="${esc(a.id)}">
          <div><strong>${esc(a.name || "Applicant")}</strong>${a.status === "contacted" ? ' <span class="badge good">Contacted</span>' : ""}
            ${a.note ? `<div class="meta">${esc(a.note)}</div>` : ""}</div>
          <button class="btn btn-primary btn-sm" data-act="contact" type="button">Contact on WhatsApp</button>
        </div>`).join("")
      : '<p class="empty" style="padding:10px 0">No applicants yet.</p>';

  $("list").addEventListener("click", async (e) => {
    const btn = e.target.closest("button[data-act]");
    if (!btn) return;
    const card = btn.closest("[data-id]");
    const id = card.dataset.id;
    const job = jobs.find((j) => j.id === id);
    const act = btn.dataset.act;

    if (act === "edit") return openForm(job);

    if (act === "delete") {
      if (!confirm("This closes the job and deletes it, along with all its applications. Continue?")) return;
      const r = await call("DELETE", `/jobs/${encodeURIComponent(id)}`, { confirm: true });
      if (r.ok) { showToast("Job deleted"); load(); } else say("page-msg", r.message || "Could not delete the job.");
      return;
    }

    if (act === "repost") {
      const r = await call("POST", `/jobs/${encodeURIComponent(id)}/repost`);
      if (r.ok) { showToast("Your job is live again"); load(); } else say("page-msg", subscribeMsg(r) || "Could not repost the job.");
      return;
    }

    if (act === "applicants") {
      const box = card.querySelector(".applicants");
      if (!box.hidden) { box.hidden = true; return; }
      box.innerHTML = '<p class="empty" style="padding:10px 0">Loading...</p>';
      box.hidden = false;
      const r = await call("GET", `/jobs/${encodeURIComponent(id)}/applications`);
      box.innerHTML = r.ok ? applicantsHtml(r.applications || []) : `<p class="empty">${esc(r.message || "Unable to load applicants.")}</p>`;
      return;
    }

    if (act === "contact") {
      const appId = btn.closest("[data-app]").dataset.app;
      const win = window.open("", "_blank"); // opened first so the browser does not block it
      const r = await call("POST", `/applications/${encodeURIComponent(appId)}/contact`);
      if (r.ok && r.contactUrl) {
        if (win) win.location.href = BASE_URL + r.contactUrl; else window.location.href = BASE_URL + r.contactUrl;
        btn.textContent = "Contacted";
      } else {
        if (win) win.close();
        say("page-msg", subscribeMsg(r) || "Could not open WhatsApp for this person.");
      }
    }
  });

  load();
})();
