// Dashboard page served at /admin. Plain DOM with textContent only, so log
// values never render as HTML; the admin key lives in memory for the tab only.

export const ADMIN_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>otpkit requests</title>
<link rel="stylesheet" href="/admin/app.css">
</head>
<body>
<header><h1>otpkit requests</h1><button id="logout" hidden>Sign out</button></header>
<main>
  <form id="login">
    <label for="key">Admin key</label>
    <input id="key" type="password" autocomplete="off" required>
    <button type="submit">Open</button>
    <p class="hint">The key stays in this tab's memory and is sent only to this server.</p>
  </form>
  <section id="app" hidden>
    <form id="filters">
      <input name="tenantId" placeholder="Tenant">
      <input name="purpose" placeholder="Purpose">
      <select name="status"><option value="">Any status</option></select>
      <label>From <input name="from" type="datetime-local"></label>
      <label>To <input name="to" type="datetime-local"></label>
      <input name="recipient" placeholder="Phone or email">
      <input name="reference" placeholder="Reference">
      <button type="submit">Search</button>
      <button type="button" id="refresh">Refresh</button>
    </form>
    <div id="summary"></div>
    <p id="error" class="error" hidden></p>
    <table>
      <thead><tr><th>Created</th><th>Tenant</th><th>Purpose</th><th>Recipient</th><th>Status</th><th>Sends</th><th>Wrong</th></tr></thead>
      <tbody id="rows"></tbody>
    </table>
    <nav id="pager"><button id="prev">Previous</button><span id="pageInfo"></span><button id="next">Next</button></nav>
  </section>
</main>
<dialog id="reveal">
  <form method="dialog" id="revealForm">
    <h2>Reveal recipient</h2>
    <p id="revealTarget"></p>
    <p class="hint">The reveal is recorded with your admin key and reason. The value hides again after 60 seconds.</p>
    <textarea id="reason" rows="3" minlength="10" maxlength="500" placeholder="Reason (10 to 500 characters)" required></textarea>
    <p id="revealError" class="error" hidden></p>
    <menu><button value="cancel" formnovalidate>Cancel</button><button id="revealConfirm" value="ok">Reveal</button></menu>
  </form>
</dialog>
<script src="/admin/app.js"></script>
</body>
</html>
`;

export const ADMIN_CSS = `
* { box-sizing: border-box; }
body { margin: 0; font: 14px/1.4 system-ui, sans-serif; color: #1f2328; background: #f6f8fa; }
header { display: flex; justify-content: space-between; align-items: center; padding: 12px 20px; background: #fff; border-bottom: 1px solid #d0d7de; }
h1 { font-size: 18px; margin: 0; }
main { padding: 16px 20px; }
form#login { max-width: 360px; display: grid; gap: 8px; }
form#login[hidden] { display: none; }
#filters { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin-bottom: 12px; }
input, select, textarea, button { font: inherit; padding: 4px 8px; border: 1px solid #d0d7de; border-radius: 6px; background: #fff; }
button { cursor: pointer; }
button:disabled { cursor: default; opacity: .5; }
#summary { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 12px; }
.chip { border-radius: 12px; padding: 2px 10px; }
.chip.active { outline: 2px solid #0969da; }
table { width: 100%; border-collapse: collapse; background: #fff; }
th, td { text-align: left; padding: 6px 8px; border-bottom: 1px solid #eaeef2; }
tr.entry { cursor: pointer; }
tr.details td { background: #f6f8fa; font-size: 13px; }
.status { border-radius: 10px; padding: 1px 8px; font-size: 12px; background: #eaeef2; }
.status.verified { background: #dafbe1; } .status.sent { background: #ddf4ff; }
.status.failed { background: #fff8c5; } .status.locked, .status.send_failed, .status.blocked { background: #ffebe9; }
.link { border: 0; background: none; color: #0969da; padding: 0 4px; }
.error { color: #cf222e; }
.hint { color: #57606a; font-size: 12px; }
#pager { display: flex; gap: 12px; align-items: center; margin-top: 12px; }
dialog { border: 1px solid #d0d7de; border-radius: 8px; width: min(440px, 90vw); }
dialog textarea { width: 100%; }
menu { display: flex; justify-content: flex-end; gap: 8px; padding: 0; }
`;

export const ADMIN_JS = `"use strict";
(function () {
  var STATUSES = ["sent", "verified", "failed", "locked", "expired", "send_failed", "blocked"];
  var REVEAL_VISIBLE_MS = 60000;
  var adminKey = null;
  var page = 1;
  var pageSize = 30;
  var status = "";
  var revealing = null;
  var revealed = {};
  var $ = function (id) { return document.getElementById(id); };

  function el(tag, text, cls) {
    var node = document.createElement(tag);
    if (text !== undefined && text !== null) node.textContent = String(text);
    if (cls) node.className = cls;
    return node;
  }
  function time(ms) { return ms ? new Date(ms).toLocaleString() : "-"; }
  function showError(message) { $("error").textContent = message || ""; $("error").hidden = !message; }

  function signOut() {
    adminKey = null; revealed = {};
    $("app").hidden = true; $("logout").hidden = true; $("login").hidden = false; $("key").value = "";
  }

  function api(method, path, body) {
    var init = { method: method, headers: { authorization: "Bearer " + adminKey }, cache: "no-store" };
    if (body) { init.headers["content-type"] = "application/json"; init.body = JSON.stringify(body); }
    return fetch(path, init).then(function (res) {
      if (res.status === 401) { signOut(); throw new Error("Admin key rejected"); }
      return res.json().then(function (data) {
        if (!res.ok) throw new Error(data.message || "Request failed");
        return data;
      });
    });
  }

  function query() {
    var form = $("filters");
    var params = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
    ["tenantId", "purpose", "recipient", "reference"].forEach(function (name) {
      var value = form.elements[name].value.trim();
      if (value) params.set(name, value);
    });
    ["from", "to"].forEach(function (name) {
      var value = form.elements[name].value;
      if (value) params.set(name, String(new Date(value).getTime()));
    });
    if (status) params.set("status", status);
    return params.toString();
  }

  function renderSummary(summary) {
    var box = $("summary");
    box.replaceChildren();
    STATUSES.forEach(function (s) {
      var chip = el("button", s + ": " + (summary[s] || 0), "chip status " + s + (status === s ? " active" : ""));
      chip.type = "button";
      chip.addEventListener("click", function () { status = status === s ? "" : s; $("filters").elements.status.value = status; page = 1; load(); });
      box.appendChild(chip);
    });
  }

  function recipientCell(entry) {
    var td = el("td");
    if (revealed[entry.id]) { td.appendChild(el("strong", revealed[entry.id])); return td; }
    td.appendChild(el("span", entry.recipientMasked));
    if (entry.canReveal) {
      var btn = el("button", "Reveal", "link");
      btn.type = "button";
      btn.addEventListener("click", function (event) { event.stopPropagation(); openReveal(entry); });
      td.appendChild(btn);
    }
    return td;
  }

  function detailsRow(entry) {
    var tr = el("tr", null, "details");
    var td = el("td");
    td.colSpan = 7;
    [["Request ID", entry.requestId || "-"], ["Reference", entry.reference || "-"], ["Channel", entry.channel],
     ["Last sent", time(entry.lastSentAt)], ["Expires", time(entry.expiresAt)], ["Verified", time(entry.verifiedAt)],
     ["Last reason", entry.lastReason || "-"]].forEach(function (pair) {
      var item = el("div");
      item.appendChild(el("strong", pair[0] + ": "));
      item.appendChild(el("span", pair[1]));
      td.appendChild(item);
    });
    tr.appendChild(td);
    tr.hidden = true;
    return tr;
  }

  function renderRows(entries) {
    var body = $("rows");
    body.replaceChildren();
    if (!entries.length) { var empty = el("tr"); var td = el("td", "No requests for these filters"); td.colSpan = 7; empty.appendChild(td); body.appendChild(empty); return; }
    entries.forEach(function (entry) {
      var tr = el("tr", null, "entry");
      tr.appendChild(el("td", time(entry.createdAt)));
      tr.appendChild(el("td", entry.tenantId));
      tr.appendChild(el("td", entry.purpose));
      tr.appendChild(recipientCell(entry));
      var st = el("td"); st.appendChild(el("span", entry.status, "status " + entry.status)); tr.appendChild(st);
      tr.appendChild(el("td", entry.sendCount));
      tr.appendChild(el("td", entry.wrongAttempts));
      var details = detailsRow(entry);
      tr.addEventListener("click", function () { details.hidden = !details.hidden; });
      body.appendChild(tr);
      body.appendChild(details);
    });
  }

  function load() {
    showError("");
    return api("GET", "/admin/api/requests?" + query()).then(function (data) {
      $("filters").elements.tenantId.hidden = !!data.tenantLocked;
      renderSummary(data.summary);
      renderRows(data.entries);
      var pages = Math.max(1, Math.ceil(data.total / data.pageSize));
      $("pageInfo").textContent = "Page " + data.page + " of " + pages + " (" + data.total + " requests)";
      $("prev").disabled = data.page <= 1;
      $("next").disabled = data.page >= pages;
    }).catch(function (err) { showError(err.message); });
  }

  function openReveal(entry) {
    revealing = entry;
    $("revealTarget").textContent = entry.recipientMasked + " (" + entry.purpose + ", " + time(entry.createdAt) + ")";
    $("reason").value = "";
    $("revealError").hidden = true;
    $("reveal").showModal();
  }

  $("revealForm").addEventListener("submit", function (event) {
    if (event.submitter && event.submitter.value === "cancel") return;
    event.preventDefault();
    var entry = revealing;
    var reason = $("reason").value.trim();
    if (reason.length < 10) { $("revealError").textContent = "Reason must be 10 to 500 characters"; $("revealError").hidden = false; return; }
    $("revealConfirm").disabled = true;
    api("POST", "/admin/api/requests/" + encodeURIComponent(entry.id) + "/reveal", { reason: reason }).then(function (data) {
      revealed[entry.id] = data.recipient;
      setTimeout(function () { delete revealed[entry.id]; load(); }, REVEAL_VISIBLE_MS);
      $("reveal").close();
      load();
    }).catch(function (err) {
      $("revealError").textContent = err.message; $("revealError").hidden = false;
    }).finally(function () { $("revealConfirm").disabled = false; });
  });

  STATUSES.forEach(function (s) { var option = el("option", s); option.value = s; $("filters").elements.status.appendChild(option); });
  $("filters").elements.status.addEventListener("change", function (event) { status = event.target.value; });
  $("login").addEventListener("submit", function (event) {
    event.preventDefault();
    adminKey = $("key").value.trim();
    $("login").hidden = true; $("app").hidden = false; $("logout").hidden = false;
    page = 1; load();
  });
  $("filters").addEventListener("submit", function (event) { event.preventDefault(); page = 1; load(); });
  $("refresh").addEventListener("click", load);
  $("prev").addEventListener("click", function () { page -= 1; load(); });
  $("next").addEventListener("click", function () { page += 1; load(); });
  $("logout").addEventListener("click", signOut);
})();
`;
