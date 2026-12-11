// Public jobs board (jobs.html) and a single job with the apply form (job.html).
// Uses BASE_URL, authHeaders, handleResponse, escapeHtml, showToast, getToken, getUser from api.js.
(() => {
  const $ = (id) => document.getElementById(id);
  const esc = escapeHtml;
  const page = document.body.dataset.page;

  const toDate = (v) => {
    if (!v) return null;
    const s = v._seconds ?? v.seconds;
    return new Date(s !== undefined ? s * 1000 : v);
  };
  const ago = (v) => {
    const d = toDate(v);
    if (!d) return "";
    const days = Math.floor((Date.now() - d.getTime()) / 86400000);
    return days <= 0 ? "Posted today" : days === 1 ? "Posted yesterday" : `Posted ${days} days ago`;
  };
  const price = (b) =>
    b && b.amount ? `Price: N${Number(b.amount).toLocaleString("en-NG")}${b.negotiable ? " (negotiable)" : ""}` : "No price set";

  // ── Board ──
  if (page === "board") {
    let cursor = null;
    let all = [];
    const search = $("job-search");

    const draw = () => {
      const words = search.value.toLowerCase().split(/\s+/).filter(Boolean);
      const jobs = words.length
        ? all.filter((j) => {
            const text = `${j.title} ${j.description} ${j.category} ${j.location}`.toLowerCase();
            return words.every((w) => text.includes(w));
          })
        : all;
      $("list").innerHTML = jobs.length
        ? jobs.map((j) => `
          <a class="card job-card" href="job.html?id=${encodeURIComponent(j.id)}">
            <h3>${esc(j.title)}</h3>
            <p>${esc((j.description || "").slice(0, 160))}${(j.description || "").length > 160 ? "..." : ""}</p>
            <div class="meta"><span>${esc(j.category)}</span><span>${esc(price(j.budget))}</span>${j.location ? `<span>${esc(j.location)}</span>` : ""}<span>${esc(ago(j.createdAt))}</span></div>
          </a>`).join("")
        : `<p class="empty">${words.length ? "No job matches your search." : "No jobs here yet."}</p>`;
    };

    const load = async () => {
      const q = new URLSearchParams({ limit: "20" });
      if (cursor) q.set("cursor", cursor);
      const res = await handleResponse(await fetch(`${BASE_URL}/jobs?${q}`));
      if (!res.ok) {
        $("list").innerHTML = `<p class="empty">${esc(res.message || "Unable to load jobs right now.")}</p>`;
        return;
      }
      all = all.concat(res.jobs || []);
      cursor = res.nextCursor || null;
      $("more-btn").hidden = !cursor;
      draw();
    };

    // Searching looks through every job, so fetch the remaining pages first.
    let searchTimer;
    search.addEventListener("input", () => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(async () => {
        let pages = 0;
        while (search.value.trim() && cursor && pages < 10) { await load(); pages += 1; }
        draw();
      }, 300);
    });
    $("more-btn").addEventListener("click", load);
    load();
  }

  // ── One job ──
  if (page === "detail") {
    const id = new URLSearchParams(location.search).get("id");
    const box = $("job");
    if (!id) { box.innerHTML = '<p class="empty">This job link is not valid.</p>'; return; }

    const say = (text, kind = "error") => {
      const el = $("apply-msg");
      if (!el) return;
      el.textContent = text || "";
      el.className = text ? `msg show ${kind}` : "msg";
    };

    const applyBlock = () => {
      const user = getUser();
      if (!getToken() || !user) {
        const next = encodeURIComponent(`job.html?id=${id}`);
        return `<div class="card section"><h3>Interested?</h3><p>Create an account or log in to apply.</p>
          <div class="inline-actions"><a class="btn btn-primary" href="auth.html?mode=register&next=${next}">Create account</a><a class="btn btn-outline" href="auth.html?next=${next}">Log in</a></div></div>`;
      }
      return `<div class="card section"><h3>Apply for this job</h3>
        <div class="field"><label for="note">Add a short note (optional, up to 300 characters)</label><textarea class="input" id="note" maxlength="300" style="min-height:80px"></textarea></div>
        <div id="apply-msg" class="msg"></div>
        <button class="btn btn-primary" id="apply-btn" type="button">Send application</button></div>`;
    };

    const load = async () => {
      const res = await handleResponse(await fetch(`${BASE_URL}/jobs/${encodeURIComponent(id)}`));
      if (!res.ok || !res.job) {
        box.innerHTML = `<p class="empty">${esc(res.message || "This job is no longer available.")}</p><div class="inline-actions" style="justify-content:center"><a class="btn btn-outline" href="jobs.html">Back to jobs</a></div>`;
        return;
      }
      const j = res.job;
      document.title = `${j.title} | Smart MetaMarket`;
      box.innerHTML = `
        <a href="jobs.html">Back to jobs</a>
        <div class="card section" style="margin-top:12px">
          <h1>${esc(j.title)}</h1>
          <div class="meta"><span>${esc(j.category)}</span><span>${esc(price(j.budget))}</span>${j.location ? `<span>${esc(j.location)}</span>` : ""}<span>${esc(ago(j.createdAt))}</span></div>
          <p class="job-desc">${esc(j.description)}</p>
        </div>
        ${applyBlock()}`;
      const btn = $("apply-btn");
      if (btn) btn.addEventListener("click", apply);
    };

    const apply = async () => {
      const btn = $("apply-btn");
      btn.disabled = true;
      say("");
      const r = await handleResponse(await fetch(`${BASE_URL}/jobs/${encodeURIComponent(id)}/apply`, {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({ note: $("note").value.trim() }),
      }));
      btn.disabled = false;
      if (r.ok) {
        say("Application sent. The person who posted the job may contact you on WhatsApp.", "ok");
        btn.hidden = true;
        return;
      }
      if (r.code === "SUBSCRIPTION_REQUIRED" || r.status === 403) {
        $("apply-msg").innerHTML = 'You are not eligible, please subscribe. <a href="settings.html">Go to subscription</a>';
        $("apply-msg").className = "msg show error";
        return;
      }
      say(r.message || "Could not send your application.");
    };

    load();
  }
})();
