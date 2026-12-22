(function () {
  "use strict";

  const root = document.getElementById("affiliateAdminRoot");
  const endpoint = "/api/admin-affiliates";
  const tabs = {
    overview: "Overview", partners: "Affiliates", referrals: "Referrals", commissions: "Commissions",
    withdrawals: "Withdrawals", history: "Transactions", analytics: "Analytics", settings: "Settings", audit: "Audit",
  };
  const affiliateStatuses = { all: "All statuses", active: "Active", pending: "Pending", suspended: "Suspended", rejected: "Rejected", flagged: "Flagged" };
  const referralStatuses = { all: "All rewards", credited: "Credited", pending: "Pending", missing: "Failed or missing", disqualified: "Disqualified", cash_program: "Cash program", review: "Flagged for review" };
  const payoutStatuses = { queue: "Awaiting payout", pending: "Pending", approved: "Approved", processing: "Processing", paid: "Paid", rejected: "Rejected", failed: "Failed", all: "All statuses" };
  const historyStatuses = { all: "All transactions", rewards: "Referral credits", cash: "Cash ledger", adjustments: "Manual adjustments" };
  const categories = { self_referral: "Self-referral", duplicate_account: "Duplicate account", suspicious_activity: "Suspicious activity" };
  const state = { tab: "overview", role: "", preset: "30d", analyticsPreset: "30d", from: "", to: "",
    status: "all", search: "", affiliate: "", page: 1, payload: null, controller: null, actionPending: false };
  const esc = (value) => String(value ?? "").replace(/[&<>'"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", "\"": "&quot;" })[c]);
  const number = new Intl.NumberFormat("en-NG");
  const currency = new Intl.NumberFormat("en-NG", { style: "currency", currency: "NGN", minimumFractionDigits: 0, maximumFractionDigits: 2 });
  const fractionalNgn = new Intl.NumberFormat("en-NG", { style: "currency", currency: "NGN", minimumFractionDigits: 2 });
  const compactNgn = new Intl.NumberFormat("en-NG", { style: "currency", currency: "NGN", notation: "compact", maximumFractionDigits: 1 });
  const shortDate = new Intl.DateTimeFormat("en-NG", { month: "short", day: "numeric", timeZone: "UTC" });
  const timestamp = new Intl.DateTimeFormat("en-NG", { dateStyle: "medium", timeStyle: "short", timeZone: "Africa/Lagos" });
  const count = (value) => number.format(Number(value) || 0);
  const money = (value) => {
    const kobo = Number(value) || 0;
    return (kobo % 100 ? fractionalNgn : currency).format(kobo / 100);
  };
  const date = (value) => value && Number.isFinite(Date.parse(value)) ? timestamp.format(new Date(value)) : "—";
  const label = (value) => String(value || "Unknown").replaceAll("_", " ").replaceAll(".", " ");
  const inputs = (form) => Object.fromEntries(new FormData(form));
  const options = (values, selected) => Object.entries(values).map(([value, text]) =>
    `<option value="${esc(value)}"${value === selected ? " selected" : ""}>${esc(text)}</option>`).join("");

  function icon(name, size = 19) {
    const paths = {
      users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M22 21v-2a4 4 0 0 0-3-3.9M16 3.1a4 4 0 0 1 0 7.8"/><circle cx="9" cy="7" r="4"/>',
      addUser: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2m17-13v6m-3-3h6"/><circle cx="9" cy="7" r="4"/>',
      coins: '<ellipse cx="9" cy="6" rx="6" ry="3"/><path d="M3 6v4c0 4 12 4 12 0V6M3 10v4c0 4 12 4 12 0v-4M3 14v4c0 4 12 4 12 0v-4m1-3c3-.3 5-1.3 5-2.5S19 6.2 16 6m5 2.5v8c0 1.2-2 2.2-5 2.5"/>',
      wallet: '<rect x="3" y="6" width="18" height="14" rx="3"/><path d="m4 7 12-4m5 8h-5a2 2 0 0 0 0 4h5m-5-2h.01"/>',
      check: '<circle cx="12" cy="12" r="9"/><path d="m8 12 3 3 5-6"/>',
      clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
      search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 5 5"/>',
      calendar: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M7 3v4m10-4v4M3 10h18"/>',
      flag: '<path d="M4 21V4m0 1c5-5 10 4 16 0v11c-6 4-11-5-16 0"/>',
      next: '<path d="m9 18 6-6-6-6"/>',
      alert: '<path d="M12 8v5m0 4h.01M10 4 2.5 18A2 2 0 0 0 4.2 21h15.6a2 2 0 0 0 1.7-3L14 4a2 2 0 0 0-4 0Z"/>',
    };
    return `<svg aria-hidden="true" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round">${paths[name]}</svg>`;
  }

  async function request(params, { action, body, signal, csv } = {}) {
    let accessToken = window.morphlyAccessToken;
    if (!accessToken && window.morphlySupabase) {
      const session = (await window.morphlySupabase.auth.getSession()).data.session;
      accessToken = session?.access_token;
    }
    if (!accessToken) throw new Error("Your admin session has expired.");
    const base = window.MORPHLY_API_BASE || window.location.origin;
    const response = await fetch(`${base}${endpoint}${params ? `?${new URLSearchParams(params)}` : ""}`, {
      signal,
      method: action ? "POST" : "GET",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${accessToken}` },
      body: action ? JSON.stringify({ action, ...body }) : undefined,
    });
    if (response.ok) return csv ? response.blob() : response.json();
    const data = await response.json().catch(() => ({}));
    throw new Error(data.error || `Request failed (${response.status})`);
  }

  function notice(message, error = false) {
    const node = root.querySelector(error ? "[data-aff-error]" : "[data-aff-notice]");
    node.hidden = !message;
    node.textContent = message;
  }

  function shell() {
    const navigation = state.tab === "profile"
      ? `<nav class="aff-breadcrumb" aria-label="Breadcrumb"><button type="button" class="aff-link" data-tab="partners">Affiliates</button><span aria-hidden="true">/</span><span aria-current="page">Affiliate profile</span></nav>`
      : `<div class="aff-toolbar">
      <nav class="aff-tabs" aria-label="Affiliate management">
        ${Object.entries(tabs).map(([id, text]) => `<button type="button" data-tab="${id}" ${state.tab === id ? 'aria-current="page"' : ""}>${text}</button>`).join("")}
      </nav>
      <div class="aff-toolbar-actions">
        ${["overview", "partners"].includes(state.tab) ? `<label class="aff-date">${icon("calendar", 16)}
          <select id="affPeriod" aria-label="Activity period">${options({ "7d": "Last 7 days", "30d": "Last 30 days", "90d": "Last 90 days" }, state.preset)}</select></label>` : ""}
        ${state.tab === "overview" ? '<button type="button" class="primary-button" data-tab="withdrawals">Review payouts</button>' : ""}
      </div></div>`;
    return `${navigation}
      <p class="aff-feedback" role="status" data-aff-notice hidden></p>
      <p class="aff-feedback aff-error" role="alert" data-aff-error hidden></p>
      <div class="aff-view"></div>
      <dialog class="aff-dialog" aria-labelledby="affDialogTitle"></dialog>`;
  }

  function status(value) {
    const tone = ["credited", "success", "active", "paid", "available", "completed", "recorded", "verified", "qualified"].includes(value) ? "success"
      : ["pending", "processing", "review", "approved", "held"].includes(value) ? "pending"
      : ["suspended", "failed", "rejected", "missing", "disqualified", "reversed"].includes(value) ? "failed" : "neutral";
    return `<span class="status-pill ${tone}">${esc(label(value))}</span>`;
  }

  function person(row, avatar = false) {
    const name = row.name || row.email || row.id || "Unknown user";
    const initials = name.split(/\s+/).slice(0, 2).map((word) => word[0]).join("").slice(0, 2).toUpperCase();
    return `<div class="aff-person">${avatar ? `<span class="aff-avatar" aria-hidden="true">${esc(initials)}</span>` : ""}
      <div><strong>${esc(name)}</strong>${row.email && row.email !== name ? `<small>${esc(row.email)}</small>` : ""}</div></div>`;
  }

  function filters(placeholder, values) {
    return `<form class="aff-filters" data-search>
      <label class="aff-search">${icon("search", 16)}<input type="search" aria-label="${esc(placeholder)}" name="search" placeholder="${esc(placeholder)}" value="${esc(state.search)}"></label>
      <button type="submit" class="secondary-button">Search</button>
      ${values ? `<select id="affStatus" aria-label="Filter results">${options(values, state.status)}</select>` : ""}
    </form>`;
  }

  function pagination(result) {
    if (result.pages < 2) return "";
    return `<div class="aff-pagination"><span>Page ${result.page} of ${result.pages} · ${count(result.total)} records</span>
      <button type="button" class="secondary-button" data-page="${result.page - 1}" ${result.page === 1 ? "disabled" : ""}>Previous</button>
      <button type="button" class="secondary-button" data-page="${result.page + 1}" ${result.page === result.pages ? "disabled" : ""}>Next</button></div>`;
  }

  function table(headers, rows, empty, variant = "") {
    if (!rows.length) return `<p class="empty-cell">${esc(empty)}</p>`;
    return `<div class="table-wrap ${variant}"><table><thead><tr>${headers.map((heading) => `<th scope="col">${esc(heading)}</th>`).join("")}</tr></thead>
      <tbody>${rows.join("")}</tbody></table></div>`;
  }

  function panel(title, content, tools = "") {
    return `<section class="aff-panel"><div class="aff-panel-head"><h2>${title}</h2>${tools}</div>${content}</section>`;
  }

  function activity(result, preview = false) {
    const rows = result.rows.map((row) => `<tr><td>${person(row, true)}</td>
      ${preview ? "" : `<td class="mono">${esc(row.code || "—")}</td>`}
      <td>${count(row.referrals)}</td><td>${count(row.conversions)}</td><td>${money(row.commissionKobo)}</td>
      <td>${status(row.status)} ${row.flagged ? status("review") : ""}</td>
      ${preview ? "" : `<td>${status(row.accountStatus)}</td>`}
      <td><button class="aff-link" type="button" data-details="${esc(row.id)}" aria-label="View ${esc(row.name || row.email || row.id)}">View</button></td></tr>`);
    const headers = ["Affiliate", ...(preview ? [] : ["Referral code"]), "Referrals", "Conversions", "Commission",
      ...(preview ? ["Status"] : ["Affiliate status", "Account status"]), "Action"];
    const footer = preview
      ? `<div class="aff-pagination"><span>${count(result.total)} matching affiliates</span><button type="button" class="aff-link" data-tab="partners" data-keep-filter>View all affiliates ${icon("next", 14)}</button></div>`
      : pagination(result);
    return panel(preview ? "Affiliate activity" : "Manage affiliates",
      table(headers, rows, "No affiliates match these filters.") + footer, filters("Search affiliates", affiliateStatuses));
  }

  function chart(series, valueKey = "count", format = count, description = "Daily referral registrations", dateFormat = shortDate) {
    const width = 640, left = valueKey === "count" ? 47 : 86, right = 603, top = 20, bottom = 163;
    const max = Math.max(1, ...series.map((point) => point[valueKey]));
    const step = Math.max(1, Math.ceil(max / 4));
    const ceiling = step * 4;
    const points = series.map((point, i) => ({
      ...point, x: left + (right - left) * i / Math.max(1, series.length - 1),
      y: bottom - (bottom - top) * point[valueKey] / ceiling,
    }));
    if (!points.length) return '<p class="empty-cell">No activity in this period.</p>';
    const line = points.map((point, i) => {
      if (i === 0) return `M${point.x},${point.y}`;
      const previous = points[i - 1];
      const center = ((point.x + previous.x) / 2).toFixed(1);
      return `C${center},${previous.y} ${center},${point.y} ${point.x},${point.y}`;
    }).join(" ");
    const area = `${line} L${points.at(-1).x},${bottom} L${left},${bottom} Z`;
    const lastTick = Math.min(7, points.length) - 1;
    const ticks = new Map(Array.from({ length: lastTick + 1 }, (_, i) =>
      [Math.round(i * (points.length - 1) / Math.max(1, lastTick)), i % 2 === 0 || i === lastTick]));
    return `<div class="aff-chart"><svg viewBox="0 0 ${width} 196" role="img" aria-label="${esc(description)}">
      <defs><linearGradient id="affChartFill" x2="0" y2="100%"><stop stop-color="#c82436" stop-opacity=".23"/><stop offset="100%" stop-color="#c82436" stop-opacity=".025"/></linearGradient></defs>
      ${[0, 1, 2, 3, 4].map((i) => {
        const y = bottom - (bottom - top) * i / 4;
        const axisLabel = valueKey === "count" ? count(i * step) : compactNgn.format(i * step / 100);
        return `<path class="aff-gridline" d="M${left} ${y}H${right}"/><text x="${left - 7}" y="${y + 3}" text-anchor="end">${esc(axisLabel)}</text>`;
      }).join("")}
      <path fill="url(#affChartFill)" d="${area}"/><path class="aff-chart-line" d="${line}"/>
      ${points.map((point, i) => `${ticks.has(i) ? `<text class="${ticks.get(i) ? "" : "aff-chart-extra-tick"}" x="${point.x}" y="184" text-anchor="middle">${dateFormat.format(new Date(point.day))}</text>` : ""}
        <circle class="aff-chart-point" cx="${point.x}" cy="${point.y}" r="5"><title>${dateFormat.format(new Date(point.day))} · ${esc(format(point[valueKey]))}</title></circle>`).join("")}
    </svg>${points.every((point) => point[valueKey] === 0) ? '<p>No activity in this period.</p>' : ""}</div>`;
  }

  function overview(data) {
    const metrics = [
      ["users", "Total affiliates", count(data.totalAffiliates)],
      ["addUser", "Referred users", count(data.referredUsers)],
      ["coins", "Referral credits", count(data.referralCredits)],
      ["wallet", "Pending payouts", money(data.pendingKobo)],
    ];
    const summary = [
      ["coins", "Earned commissions", data.earnedKobo, ""],
      ["check", "Paid commissions", data.paidKobo, "aff-green"],
      ["clock", "Pending payouts", data.pendingKobo, "aff-amber"],
    ];
    return `<div class="aff-metrics">${metrics.map(([symbol, title, value]) => `<div class="aff-metric">
      <span class="aff-symbol">${icon(symbol, 21)}</span><div><span>${title}</span><strong>${value}</strong></div>
    </div>`).join("")}</div>
      <div class="aff-overview-grid">
        ${panel("Referral performance", chart(data.series || []), '<span class="aff-chart-key">Referrals</span>')}
        ${panel("Commission summary", `<ul class="aff-summary">${summary.map(([symbol, title, value, tone]) => `<li>
          <span class="aff-symbol ${tone}">${icon(symbol, 16)}</span><span>${title}</span><strong>${money(value)}</strong></li>`).join("")}</ul>`)}
      </div>
      ${activity(data.activity, true)}
      <div class="aff-queues">
        <button type="button" class="aff-queue" data-tab="referrals" data-filter="review"><span class="aff-symbol">${icon("flag")}</span>
          <strong>Flagged referrals</strong><span class="aff-queue-count">${count(data.flaggedReferrals)} to review</span>${icon("next", 16)}</button>
        <button type="button" class="aff-queue" data-tab="referrals" data-filter="missing"><span class="aff-symbol">${icon("alert")}</span>
          <strong>Missing bonuses</strong><span class="aff-queue-count">${count(data.missingBonuses)} to investigate</span>${icon("next", 16)}</button>
      </div>`;
  }

  function referrals(data) {
    const rows = data.rows.map((row, index) => `<tr>
      <td>${person(row.referred)}<small>${esc(row.referred.accountStatus)}</small></td>
      <td>${person(row.referrer)}<small>${esc(row.code || "—")}</small></td>
      <td>${date(row.registeredAt)}<small>${row.converted ? "Purchase confirmed" : "Awaiting purchase"}</small></td>
      <td>${status(row.reward.status)} ${row.reward.credits == null ? "" : `<strong>${count(row.reward.credits)} credits</strong>`}
        <small class="aff-wrap">${esc(row.reward.reason || row.reward.transactionId || "")}</small></td>
      <td>${row.needsReview ? status("review") : row.reviewState === "resolved" ? status("resolved") : "—"}
        <small class="aff-wrap">${esc([...row.flags, row.reviewCategory ? categories[row.reviewCategory] : "", row.reviewReason].filter(Boolean).join(" · "))}</small></td>
      <td><button type="button" class="aff-link" data-review="${index}">${row.needsReview || row.cashHold ? "Review" : "Flag"}</button></td>
    </tr>`);
    const scope = state.affiliate ? `<div class="aff-context">Referrals for ${esc(state.affiliateName)}
      <button type="button" class="aff-link" data-clear-affiliate>Clear affiliate filter</button></div>` : "";
    return panel("Track referrals", scope + table(["Referred user", "Referred by", "Registration", "Credit bonus", "Fraud review", "Action"],
      rows, "No referrals match these filters.") + pagination(data), filters("Search users or codes", referralStatuses));
  }

  function history(data) {
    const rows = data.rows.map((row) => `<tr><td>${date(row.at)}</td><td>${person(row.person)}</td>
      <td class="aff-capitalize">${esc(label(row.type))}</td><td>${row.credits == null ? money(row.kobo) : `${count(row.credits)} credits`}</td>
      <td>${status(row.status)}</td><td class="aff-wrap">${esc(row.reason || row.reference || "—")}<small>${esc(row.actor || "")}</small></td></tr>`);
    return panel("Affiliate transaction history", table(["Date", "User", "Activity", "Amount", "Status", "Reference or reason"], rows,
      "No transactions match these filters.") + pagination(data), filters("Search users or references", historyStatuses));
  }

  function actionButton(action, text, id, primary = false) {
    return `<button type="button" class="${primary ? "primary-button" : "secondary-button"}" data-action="${action}" data-id="${esc(id)}">${text}</button>`;
  }

  function payoutActions(row) {
    const payable = ["approved", "processing"].includes(row.status);
    return `<div class="aff-row-actions">
      ${row.status === "pending" ? actionButton("withdrawal-approve", "Approve", row.id, true) : ""}
      ${row.status === "approved" ? actionButton("withdrawal-processing", "Start processing", row.id) : ""}
      ${["pending", "approved"].includes(row.status) ? actionButton("withdrawal-reject", "Reject", row.id) : ""}
      ${payable ? `<label class="sr-only" for="transfer-${esc(row.id)}">Bank transfer reference</label>
        <input id="transfer-${esc(row.id)}" data-reference placeholder="Bank transfer reference" value="${esc(row.transferRef || "")}">
        ${actionButton("withdrawal-transfer", "Save reference", row.id)}
        ${actionButton("withdrawal-paid", "Mark paid", row.id, true)}
        ${actionButton("withdrawal-fail", "Mark failed", row.id)}` : ""}
      </div>`;
  }

  function payouts(data) {
    const rows = data.withdrawals.map((row) => {
      const payable = ["approved", "processing"].includes(row.status);
      return `<tr data-payout-record><td><strong>${esc(row.affiliateName || row.affiliateId)}</strong><small>${date(row.createdAt)}</small></td>
        <td><strong>${money(row.netKobo)}</strong><small>${money(row.amountKobo)} requested · ${money(row.feeKobo)} fee</small></td>
        <td><strong>${esc(row.bank?.bankName || "—")}</strong><small>${esc(row.bank?.accountName || "")}</small>
          ${row.bank?.accountNumber ? `<button type="button" class="aff-link mono" data-copy="${esc(row.bank.accountNumber)}" data-copy-label="Account number" aria-label="Copy account number">${esc(row.bank.accountNumber)}</button>` : ""}
          ${row.bank?.accountName ? `<button type="button" class="aff-link" data-copy="${esc(row.bank.accountName)}" data-copy-label="Account name">Copy name</button>` : ""}</td>
        <td>${status(row.status)}<small class="aff-wrap">${esc(row.failureReason || "")}</small></td>
        <td>${payoutActions(row)}${!payable && row.transferRef ? `<small>Transfer ref ${esc(row.transferRef)}</small>` : ""}</td></tr>`;
    });
    const notice = `<div class="aff-context"><strong>Manual payouts only.</strong> ${data.cashCommissionsEnabled ? "" : "New cash commissions are paused. "}
      Transfer the net amount through your bank, then record the bank reference and mark the withdrawal paid.</div>`;
    const exportButton = '<div class="aff-pagination"><button type="button" class="secondary-button" data-export>Export withdrawals CSV</button></div>';
    return panel("Withdrawal requests", notice + table(["Affiliate", "Net to send", "Bank details", "Status", "Actions"],
      rows, "No withdrawals match these filters.") + exportButton, filters("Search withdrawals", payoutStatuses));
  }

  function commissions(data) {
    const rows = data.commissions.map((row) => `<tr><td>${date(row.createdAt)}</td><td>${esc(row.affiliateId)}</td>
      <td>${esc(row.maskedCustomer)}</td><td>${money(row.purchaseKobo)}</td><td>${money(row.amountKobo)}</td><td>${status(row.status)}
      <small>${row.holdReason ? esc(label(row.holdReason)) : ""}</small></td>
      <td>${row.status !== "reversed" ? actionButton("refund", "Mark refunded", row.paymentTxId) : ""}</td></tr>`);
    return panel("Cash commissions", table(["Date", "Affiliate", "Customer", "Purchase", "Commission", "Status", "Action"], rows,
      "No commissions have been recorded."), '<button type="button" class="secondary-button" data-tab="withdrawals">Review payouts</button>');
  }

  function settings(data) {
    const rules = data.rewardRules;
    const cash = data.settings;
    const toggle = (key, name, enabled) => `<label class="aff-toggle"><input name="${key}" type="checkbox" ${enabled ? "checked" : ""}>${name}</label>`;
    const numeric = (key, name, value, min = 0, step = "1") => `<label>${name}<input name="${key}" type="number" value="${esc(value)}" min="${min}" step="${step}" required></label>`;
    const canSave = state.role === "super_admin";
    const button = (text) => canSave ? `<button type="submit" class="primary-button">${text}</button>` : "<p>Only a super admin can save changes.</p>";
    return `<div class="aff-settings-grid">
      ${panel("Referral credit rewards", `<form class="aff-form" data-settings="reward-rules"><p>Applies when a referred user makes their first verified purchase. The referrer must have an active account and pass fraud checks.</p>
        <fieldset ${canSave ? "" : "disabled"}>
          ${toggle("enabled", "Enable referral credit rewards", rules.enabled)}
          ${numeric("credits", "Credits per qualifying referral", rules.credits, 1)}
          ${numeric("minimumPurchase", "Minimum first purchase (₦)", rules.minimumPurchaseKobo / 100, 0, ".01")}
        </fieldset>${button("Save reward rules")}</form>`)}
      ${panel("Cash commission rules", `<form class="aff-form" data-settings="settings"><p>Applies to future commission earnings. Payouts are processed manually.</p>
        <fieldset ${canSave ? "" : "disabled"}>
          ${toggle("registrationsEnabled", "Open affiliate registration", cash.registrationsEnabled)}
          ${toggle("commissionsEnabled", "Enable cash commissions", cash.commissionsEnabled)}
          ${toggle("manualAffiliateApproval", "Require affiliate approval", cash.manualAffiliateApproval)}
          ${toggle("manualWithdrawalApproval", "Require withdrawal approval", cash.manualWithdrawalApproval)}
          ${numeric("defaultRateBps", "Default rate (basis points)", cash.defaultRateBps)}
          ${numeric("durationDays", "Commission earning window (days)", cash.durationDays, 1)}
          ${numeric("maxDaysBeforeFirstPurchase", "Days allowed before first purchase", cash.maxDaysBeforeFirstPurchase, 1)}
          ${numeric("holdDays", "Holding period (days)", cash.holdDays)}
          ${numeric("minWithdrawalKobo", "Minimum withdrawal (kobo)", cash.minWithdrawalKobo)}
          ${numeric("estimatedTransferFeeKobo", "Estimated bank fee (kobo)", cash.estimatedTransferFeeKobo)}
          <label>Bank fee paid by<select name="transferFeePayer">${options({ affiliate: "Affiliate", platform: "Morphly" }, cash.transferFeePayer)}</select></label>
        </fieldset>${button("Save cash commission rules")}</form>`)}
      </div>`;
  }

  function analytics(data) {
    const summary = [
      ["wallet", "Attributed revenue", money(data.attributedRevenueKobo)], ["coins", "Commission", money(data.commissionKobo)],
      ["addUser", "Paying customers", count(data.payingCustomers)], ["check", "Conversion rate", `${((data.conversionRate || 0) * 100).toFixed(1)}%`],
      ["coins", "Commission share of revenue", `${((data.commissionPercentOfRevenue || 0) * 100).toFixed(1)}%`],
      ["wallet", "Average purchase", money(data.averagePurchaseKobo)],
      ["addUser", "New purchases", count(data.newPurchases)], ["users", "Returning purchases", count(data.returningPurchases)],
    ];
    return `<form class="aff-filters aff-date-controls" data-analytics>
      <select name="preset" aria-label="Analytics period">${options({ today: "Today", "7d": "Last 7 days", "30d": "Last 30 days", custom: "Custom dates" }, state.analyticsPreset)}</select>
      <input name="from" type="date" aria-label="Start date" value="${esc(state.from)}"><input name="to" type="date" aria-label="End date" value="${esc(state.to)}">
      <button type="submit" class="secondary-button">Apply dates</button></form>
      <div class="aff-metrics">${summary.map(([symbol, title, value]) => `<div class="aff-metric"><span class="aff-symbol">${icon(symbol)}</span><div><span>${title}</span><strong>${value}</strong></div></div>`).join("")}</div>
      ${panel("Attributed revenue", chart(data.series || [], "revenueKobo", money, "Daily attributed revenue"))}
      <div class="aff-overview-grid">
        ${panel("Top affiliates by revenue", table(["Affiliate", "Revenue"], (data.topByRevenue || []).map((row) => `<tr><td>${esc(row.name)}</td><td>${money(row.revenueKobo)}</td></tr>`), "No attributed revenue."))}
        ${panel("Top affiliates by customers", table(["Affiliate", "Paying customers"], (data.topByCustomers || []).map((row) => `<tr><td>${esc(row.name)}</td><td>${count(row.payingCustomers)}</td></tr>`), "No paying customers."))}
      </div>`;
  }

  function audit(data) {
    return panel("Affiliate audit log", table(["Date", "Action", "Actor", "Detail"], data.audit.map((row) =>
      `<tr><td>${date(row.at)}</td><td class="aff-capitalize">${esc(label(row.action))}</td><td>${esc(row.actor)}</td>
      <td class="aff-wrap">${esc(JSON.stringify(row.payload))}</td></tr>`), "No affiliate changes have been recorded."));
  }

  function viewFor(data) {
    const render = { overview, partners: (payload) => activity(payload.activity), referrals,
      commissions, withdrawals: payouts, history, analytics, settings, audit, profile };
    return render[state.tab](data);
  }

  async function load({ rebuild = false, message = "" } = {}) {
    state.controller?.abort();
    const controller = new AbortController();
    state.controller = controller;
    if (rebuild || !root.querySelector(".aff-view")) root.innerHTML = shell();
    const view = root.querySelector(".aff-view");
    const preserveProfile = state.tab === "profile" && !rebuild && view.querySelector(".aff-profile");
    notice("");
    notice("", true);
    state.payload = null;
    if (preserveProfile) view.inert = true;
    else view.innerHTML = '<p class="aff-loading" role="status">Loading…</p>';
    view.setAttribute("aria-busy", "true");
    const apiView = { overview: "dashboard", partners: "activity" }[state.tab] || state.tab;
    const query = { view: apiView, q: state.search, status: state.status, page: state.page, preset: state.preset };
    if (state.tab === "profile") Object.assign(query, { affiliate: state.affiliate, section: state.profileSection, interval: state.interval });
    if (state.tab === "referrals" && state.affiliate) query.affiliate = state.affiliate;
    if (state.tab === "analytics") Object.assign(query, { preset: state.analyticsPreset, from: state.from, to: state.to });
    try {
      const data = await request(query, { signal: controller.signal });
      if (controller.signal.aborted) return;
      state.payload = data;
      state.role = data.role;
      view.innerHTML = viewFor(data);
      if (message) notice(message);
    } catch (error) {
      if (controller.signal.aborted) return;
      view.innerHTML = '<button type="button" class="secondary-button" data-retry>Try again</button>';
      notice(error.message || "Unable to load affiliate management.", true);
    } finally {
      if (!controller.signal.aborted) {
        view.removeAttribute("aria-busy");
        view.inert = false;
      }
    }
  }

  function navigate(tab, { filter, keepFilter = false, affiliate = "", affiliateName = "" } = {}) {
    state.tab = tab;
    state.page = 1;
    state.affiliate = affiliate;
    state.affiliateName = affiliateName;
    if (!keepFilter) {
      state.status = filter || (tab === "withdrawals" ? "queue" : "all");
      state.search = "";
    }
    void load({ rebuild: true });
    root.querySelector(tab === "profile" ? ".aff-breadcrumb button" : `.aff-tabs [data-tab="${tab}"]`)?.focus();
  }

  function dialog(title, markup, requestToken = null) {
    state.dialogRequest = requestToken;
    const box = root.querySelector(".aff-dialog");
    box.innerHTML = `<div class="aff-dialog-head"><h2 id="affDialogTitle">${esc(title)}</h2>
      <button type="button" class="secondary-button" data-close-dialog>Close</button></div>
      <p class="aff-feedback aff-error" role="alert" data-dialog-error hidden></p>${markup}`;
    if (!box.open) box.showModal();
  }

  function affiliateDetails(id) {
    state.profileSection = "payouts";
    state.interval = "daily";
    state.profileMetric = "count";
    navigate("profile", { affiliate: id });
  }

  const profileSections = { payouts: "Payout requests", referrals: "Referral history", activity: "Activity log" };
  const profileMetrics = { count: "Qualified referrals", revenueKobo: "Attributed revenue", commissionKobo: "Commission earned" };
  const profileIntervals = { daily: "Daily · last 30 days", weekly: "Weekly · last 12 weeks", monthly: "Monthly · last 12 months" };
  const monthDate = new Intl.DateTimeFormat("en-NG", { month: "short", year: "2-digit", timeZone: "UTC" });

  function fields(entries) {
    return entries.map(([title, value]) => `<div><dt>${title}</dt><dd>${value}</dd></div>`).join("");
  }

  function bankFields(bank, reveal) {
    if (!bank?.bankName) return '<p class="empty-cell">No payout account on file.</p>';
    const number = bank.accountNumber || bank.accountNumberMasked || "—";
    const numberField = `<span class="mono">${esc(number)}</span>${!bank.accountNumber && reveal ? ` <button type="button" class="secondary-button" ${reveal}>Reveal</button>` : ""}`;
    return `<dl class="aff-bank-fields">${fields([
      ["Bank name", esc(bank.bankName)], ["Account holder", esc(bank.accountName || bank.accountNameMasked || "—")],
      ["Account number", numberField], ["Verification", status(bank.verified ? "verified" : "unverified")],
    ])}</dl>`;
  }

  function profileChart(series) {
    const metric = state.profileMetric;
    return chart(series, metric, metric === "count" ? count : money, `${label(state.interval)} ${profileMetrics[metric]}`,
      state.interval === "monthly" ? monthDate : shortDate);
  }

  function profileList(data) {
    const result = data.result;
    if (state.profileSection === "referrals") {
      const body = result.rows.map((row, index) => `<tr><td>${person(row.referred, true)}</td><td>${date(row.registeredAt)}</td>
        <td>${status(row.qualificationStatus)}</td><td>${count(row.purchaseCount)}</td>
        <td>${money(row.commissionKobo)}</td><td>${row.needsReview || row.cashHold ? status("review") : row.reviewState === "resolved" ? status("resolved") : "—"}
        <small class="aff-wrap">${esc(row.reviewReason || row.flags.join(" · "))}</small></td>
        <td><div class="aff-row-actions"><button type="button" class="aff-link" data-purchases="${index}">View purchases</button>
        <button type="button" class="aff-link" data-review="${index}">${row.needsReview || row.cashHold ? "Review" : "Flag"}</button></div></td></tr>`);
      return panel("Referral history", table(["Referred user", "Registration date", "Qualification", "Purchases", "Commission generated", "Fraud review", "Actions"],
        body, "No referrals match these filters.") + pagination(result), filters("Search referrals", { all: "All referrals", review: "Needs review" }));
    }
    if (state.profileSection === "activity") {
      const body = result.rows.map((row) => {
        const detail = Object.entries(row.detail || {}).filter(([, value]) => value != null && value !== "")
          .map(([name, value]) => `<small><strong>${esc(name.replace(/([a-z])([A-Z])/g, "$1 $2"))}</strong> ${esc(typeof value === "object" ? JSON.stringify(value) : value)}</small>`).join("");
        const change = row.kobo == null ? row.credits == null ? "—" : `${count(row.credits)} credits` : money(row.kobo);
        return `<tr><td>${date(row.at)}</td><td class="aff-capitalize"><span>${esc(label(row.action))}</span><small>${row.source === "audit" ? "Audit log" : "Ledger"}</small></td>
          <td>${esc(row.actor || "System")}</td><td>${change}</td><td class="aff-wrap">${detail || "—"}</td></tr>`;
      });
      const filter = `<select class="aff-select" id="affStatus" aria-label="Filter activity">${options({ all: "All activity", audit: "Audit log", ledger: "Ledger" }, state.status)}</select>`;
      return panel("Activity and audit log", table(["Date", "Event", "Actor", "Amount", "Details"], body,
        "No activity matches this filter.") + pagination(result), filter);
    }
    const body = result.rows.map((row) => {
      const action = ["pending", "approved", "processing"].includes(row.status) ? "Review" : row.status === "rejected" ? "View reason" : "View details";
      return `<tr><td class="mono">${esc(row.id)}</td><td>${date(row.at)}</td><td>${money(row.amountKobo)}</td>
        <td>${status(row.status)}</td><td>${esc(row.transferRef || "—")}</td><td><button type="button" class="aff-link" data-payout="${esc(row.id)}">${action}</button></td></tr>`;
    });
    return panel("Payout requests", table(["Request ID", "Date requested", "Amount", "Status", "Payment reference", "Action"], body,
      "This affiliate has no withdrawal requests.", "aff-payout-list") + pagination(result));
  }

  function profile(data) {
    const { affiliate, account, wallet, stats } = data;
    const cards = [
      ["users", "Total referrals", count(stats.totalReferrals)], ["check", "Qualified referrals", count(stats.qualifiedReferrals)],
      ["coins", "Total commission earned", money(stats.commissionKobo)], ["wallet", "Available balance", money(wallet.availableKobo)],
      ["clock", "Pending balance", money(wallet.pendingKobo)], ["wallet", "Attributed revenue", money(stats.revenueKobo)],
    ];
    const manage = [
      ...(affiliate.status === "active" ? [actionButton("suspend", "Suspend affiliate", affiliate.id)] : []),
      ...(affiliate.status === "suspended" ? [actionButton("activate", "Reactivate affiliate", affiliate.id)] : []),
      ...(affiliate.status === "pending" ? [actionButton("approve", "Approve affiliate", affiliate.id), actionButton("reject", "Reject affiliate", affiliate.id)] : []),
    ];
    const period = `<div class="aff-filters">
      <select id="affProfileMetric" aria-label="Performance metric">${options(profileMetrics, state.profileMetric)}</select>
      <select id="affProfileInterval" aria-label="Performance interval">${options(profileIntervals, state.interval)}</select></div>`;
    return `<div class="aff-profile">
      <button type="button" class="aff-link aff-back" data-tab="partners">← Back to affiliates</button>
      <section class="aff-panel aff-profile-identity">
        <div class="aff-profile-person">${person(affiliate, true)}${status(affiliate.status)}${affiliate.flagged ? status("review") : ""}
          <small>Affiliate ID <span class="mono">${esc(affiliate.id)}</span> · Code <span class="mono">${esc(affiliate.code || "—")}</span></small></div>
        <div class="aff-row-actions">${manage.join("")}${account ? '<button type="button" class="primary-button" data-profile-account>View account</button>' : ""}</div>
      </section>
      <div class="aff-metrics aff-profile-metrics">${cards.map(([symbol, title, value]) => `<div class="aff-metric"><span class="aff-symbol">${icon(symbol, 21)}</span><div><span>${title}</span><strong>${value}</strong></div></div>`).join("")}</div>
      <div class="aff-overview-grid aff-profile-panels">
        ${panel("Affiliate performance", `<div data-profile-chart>${profileChart(data.series)}</div>`, period)}
        ${panel("Payout account", `<div data-profile-bank>${bankFields(data.bank, "data-reveal-bank")}</div>`)}
      </div>
      <section class="aff-panel aff-profile-controls">
        <h2>Admin controls</h2><div class="aff-row-actions">
          ${state.role === "super_admin" ? actionButton("adjust", "Adjust commission balance", affiliate.id) + actionButton("rate", "Change future rate", affiliate.id) : ""}
          ${actionButton(affiliate.flagged ? "clear-flag" : "flag", affiliate.flagged ? "Clear affiliate flag" : "Flag affiliate", affiliate.id)}
          <button type="button" class="secondary-button" data-profile-section="referrals" data-profile-filter="review">Investigate referrals (${count(stats.reviewedReferrals)})</button>
          <button type="button" class="secondary-button" data-profile-section="activity" data-profile-filter="audit">View audit log</button>
        </div>${affiliate.flagReason ? `<small>${esc(affiliate.flagReason)}</small>` : ""}
      </section>
      <div class="aff-profile-records">
        <nav class="aff-tabs aff-profile-tabs" aria-label="Affiliate profile records">${Object.entries(profileSections).map(([id, title]) =>
          `<button type="button" data-profile-section="${id}" ${state.profileSection === id ? 'aria-current="page"' : ""}>${title}</button>`).join("")}</nav>
        ${profileList(data)}
      </div></div>`;
  }

  function openProfileSection(section, filter = "all") {
    state.profileSection = section;
    state.status = filter;
    state.page = 1;
    state.search = "";
    void load();
  }

  function accountDialog() {
    const { account, affiliate } = state.payload;
    if (!account) return;
    dialog("Morphly account", `<div class="aff-dialog-body">${person({ ...affiliate, ...account }, true)}
      <dl class="aff-detail">${fields([
        ["User ID", esc(affiliate.id)], ["Account status", status(account.status)],
        ["Registered", date(account.registeredAt)], ["Wallet balance", account.credits == null ? "—" : `${count(account.credits)} credits`],
      ])}</dl></div>`);
  }

  async function profileDialog(title, query, render) {
    const controller = state.controller;
    const token = Symbol();
    dialog(title, '<p class="empty-cell" role="status">Loading…</p>', token);
    try {
      const data = await request({ affiliate: state.affiliate, ...query }, { signal: controller.signal });
      if (state.dialogRequest === token && !controller.signal.aborted && root.querySelector(".aff-dialog").open) dialog(title, render(data), token);
    } catch (error) {
      if (state.dialogRequest === token && !controller.signal.aborted && root.querySelector(".aff-dialog").open) {
        const node = root.querySelector("[data-dialog-error]");
        root.querySelector(".aff-dialog .empty-cell")?.remove();
        node.hidden = false;
        node.textContent = error.message;
      }
    }
  }

  function purchasesDialog(index, page = 1) {
    const row = state.payload?.result.rows[Number(index)];
    if (!row) return;
    const name = row.referred.name || row.referred.email || row.referred.id;
    void profileDialog(`Purchases by ${name}`, { view: "profile-purchases", customer: row.referred.id, page }, (data) => {
      const body = data.rows.map((purchase) => `<tr><td>${date(purchase.at)}</td><td>${esc(purchase.packageName || "Credit purchase")}<small>${esc(purchase.reference || purchase.id)}</small></td>
        <td>${purchase.amountKobo == null ? "—" : money(purchase.amountKobo)}</td><td>${status(purchase.status)}</td>
        <td>${purchase.commissionKobo == null ? "—" : `<strong>${money(purchase.commissionKobo)}</strong><small>${status(purchase.commissionStatus)}</small>`}</td></tr>`);
      const pages = data.pages > 1 ? `<div class="aff-pagination"><span>Page ${data.page} of ${data.pages}</span>
        <button type="button" class="secondary-button" data-purchases="${index}" data-purchase-page="${data.page - 1}" ${data.page === 1 ? "disabled" : ""}>Previous</button>
        <button type="button" class="secondary-button" data-purchases="${index}" data-purchase-page="${data.page + 1}" ${data.page === data.pages ? "disabled" : ""}>Next</button></div>` : "";
      return `<div class="aff-purchase-history"><p class="aff-context">${money(row.commissionKobo)} in recorded commission for this referral.</p>
        ${table(["Purchase date", "Package or reference", "Amount", "Status", "Commission"], body, "No purchases recorded for this referral.")}${pages}</div>`;
    });
  }

  function payoutDialog(id) {
    void profileDialog("Payout request", { view: "profile-payout", withdrawal: id }, ({ payout: row }) => {
      const canReject = ["pending", "approved", "processing"].includes(row.status);
      return `<div class="aff-dialog-body aff-profile-payout" data-payout-record>
        <dl class="aff-detail">${fields([
          ["Request ID", esc(row.id)], ["Status", status(row.status)], ["Date requested", date(row.createdAt)], ["Amount requested", money(row.amountKobo)],
          ["Net transfer", money(row.netKobo)], ["Transfer fee", money(row.feeKobo)], ["Payment reference", esc(row.transferRef || "—")],
          ["Date paid", date(row.paidAt)],
        ])}</dl>
        ${row.failureReason ? `<p class="aff-context">${esc(row.failureReason)}</p>` : ""}
        <div data-profile-bank>${bankFields(row.bank, `data-reveal-payout="${esc(id)}"`)}</div>
        ${canReject ? '<label class="aff-payout-reason">Reason for rejection or failure<textarea rows="2" minlength="3" maxlength="240" data-payout-reason></textarea></label>' : ""}
        ${payoutActions(row)}</div>`;
    });
  }

  async function revealProfileBank(button) {
    const container = button.closest("[data-profile-bank]");
    const id = button.dataset.revealPayout;
    const body = { affiliateId: state.affiliate, ...(id ? { withdrawalId: id } : {}) };
    button.disabled = true;
    try {
      const result = await request(null, { action: id ? "profile-reveal-payout" : "profile-reveal-bank", body });
      if (container.isConnected) container.innerHTML = bankFields(id ? result.payout.bank : result.bank);
    } catch (error) {
      showActionError(button, error.message);
      button.disabled = false;
    }
  }

  function profileAction(action, id, title) {
    dialog(title, `<form class="aff-form" data-profile-action="${action}" data-id="${esc(id)}" ${action === "adjust" ? `data-key="${crypto.randomUUID()}"` : ""}>
      ${action === "adjust" ? '<label>Commission adjustment (₦)<input name="amount" type="number" step=".01" required aria-describedby="affAdjustmentHint"></label><p id="affAdjustmentHint">Use a negative amount to deduct. Deductions above the available balance are recovered from future commission.</p>' : ""}
      <label>Reason<textarea name="reason" rows="3" minlength="3" maxlength="240" required></textarea></label>
      <button type="submit" class="primary-button">${action === "adjust" ? "Apply adjustment" : title}</button></form>`);
  }

  function reviewDialog(index) {
    const row = (state.tab === "profile" ? state.payload?.result.rows : state.payload?.rows)?.[Number(index)];
    if (!row) return;
    dialog(row.needsReview || row.cashHold ? "Review referral" : "Flag referral", `<form class="aff-form" data-review-form data-index="${index}">
      <p>${esc(row.referred.email || row.referred.name || row.referred.id)} was referred by ${esc(row.referrer.email || row.referrer.name || row.referrer.id)}.</p>
      ${row.flags.length ? `<ul>${row.flags.map((reason) => `<li>${esc(reason)}</li>`).join("")}</ul>` : ""}
      <label>Flag category<select name="category">${options(categories, row.reviewCategory || "suspicious_activity")}</select></label>
      <label>Reason<textarea name="reason" required minlength="3" maxlength="240" rows="3"></textarea></label>
      <div class="aff-row-actions"><button type="submit" value="referral-flag" class="primary-button">Save flag</button>
        ${row.needsReview ? '<button type="submit" value="referral-resolve" class="secondary-button">Resolve review</button>' : ""}
        ${row.cashHold ? actionButton("clear-suspicion", "Clear cash commission hold", row.referred.id) : ""}</div>
      </form>`);
  }

  async function mutate(action, body, button) {
    if (state.actionPending) return;
    state.actionPending = true;
    const controller = state.controller;
    const box = root.querySelector(".aff-dialog");
    const view = root.querySelector(".aff-view");
    const dialogError = box.open ? box.querySelector("[data-dialog-error]") : null;
    button.disabled = true;
    (box.open ? box : view).inert = true;
    try {
      await request(null, { action, body });
      if (state.controller !== controller) return;
      if (box.open) box.close();
      await load({ message: action === "referral-resolve" ? "Review resolved." : "Changes saved." });
      if (state.tab === "profile" && box.isConnected && action.startsWith("withdrawal-") && body.withdrawalId) {
        payoutDialog(body.withdrawalId);
      }
    } catch (error) {
      if (state.controller !== controller) return;
      if (dialogError) {
        dialogError.hidden = false;
        dialogError.textContent = error.message;
      } else notice(error.message || "Unable to save changes.", true);
    } finally {
      state.actionPending = false;
      box.inert = false;
      view.inert = false;
      button.disabled = false;
    }
  }

  function showActionError(button, message) {
    const node = button.closest("dialog")?.querySelector("[data-dialog-error]");
    if (!node) { notice(message, true); return; }
    node.hidden = false;
    node.textContent = message;
  }

  function handleAction(button) {
    const { action, id } = button.dataset;
    if (state.tab === "profile" && ["suspend", "activate", "adjust", "reject", "flag"].includes(action)) {
      profileAction(action, id, button.textContent);
      return;
    }
    const withdrawal = action.startsWith("withdrawal-");
    const body = withdrawal ? { withdrawalId: id } : action === "refund" ? { paymentTxId: id }
      : action === "clear-suspicion" ? { referredUserId: id } : { affiliateId: id };
    if (action === "clear-suspicion" && !window.confirm("Release commissions held for suspicious referral activity?")) return;
    if (["reject", "suspend", "activate", "flag", "refund", "adjust", "withdrawal-reject", "withdrawal-fail"].includes(action)) {
      const field = button.closest("[data-payout-record]")?.querySelector("[data-payout-reason]");
      const reason = field ? field.value : window.prompt("Reason for the audit log");
      if (reason == null) return;
      body.reason = reason.trim();
      if (body.reason.length < 3 || body.reason.length > 240) {
        showActionError(button, "Enter a reason between 3 and 240 characters.");
        field?.focus();
        return;
      }
    }
    if (action === "rate" || action === "adjust") {
      const entry = window.prompt(action === "rate"
        ? "Future commission rate in basis points (600 = 6%)"
        : "Cash adjustment in naira. Use a negative amount to deduct.");
      if (entry == null || !entry.trim() || !Number.isFinite(Number(entry))) return;
      if (action === "rate") body.rateBps = Number(entry);
      else body.amountKobo = Math.round(Number(entry) * 100);
    }
    if (action === "withdrawal-transfer" || action === "withdrawal-paid") {
      const input = button.closest("[data-payout-record]").querySelector("[data-reference]");
      body.transferRef = input.value.trim();
      if (!body.transferRef) { input.focus(); showActionError(button, "Enter the bank transfer reference."); return; }
      if (action === "withdrawal-paid" && !window.confirm("Confirm that the bank transfer has been sent and verified against the bank reference.")) return;
    }
    void mutate(action, body, button);
  }

  root.addEventListener("click", async (event) => {
    const button = event.target.closest("button");
    if (!button || button.disabled) return;
    const data = button.dataset;
    if (data.tab) navigate(data.tab, { filter: data.filter, keepFilter: "keepFilter" in data });
    else if ("closeDialog" in data) button.closest("dialog").close();
    else if (data.details) affiliateDetails(data.details);
    else if (data.profileSection) openProfileSection(data.profileSection, data.profileFilter);
    else if ("profileAccount" in data) accountDialog();
    else if ("revealBank" in data || data.revealPayout) void revealProfileBank(button);
    else if (data.payout) payoutDialog(data.payout);
    else if (data.purchases != null) purchasesDialog(data.purchases, Number(data.purchasePage || 1));
    else if (data.review != null) reviewDialog(data.review);
    else if ("clearAffiliate" in data) navigate("referrals");
    else if (data.action) handleAction(button);
    else if (data.page) { state.page = Number(data.page); void load(); }
    else if ("retry" in data) void load();
    else if (data.copy) {
      try { await navigator.clipboard.writeText(data.copy); notice(`${data.copyLabel} copied.`); }
      catch { notice(`Unable to copy the ${data.copyLabel.toLowerCase()}.`, true); }
    } else if ("export" in data) {
      button.disabled = true;
      try {
        const blob = await request({ view: "withdrawals-csv", status: state.status, q: state.search }, { csv: true });
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.download = "morphly-affiliate-withdrawals.csv";
        link.click();
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
        notice("Withdrawal CSV exported.");
      } catch (error) { notice(error.message, true); }
      finally { button.disabled = false; }
    }
  });

  root.addEventListener("change", (event) => {
    if (event.target.id === "affPeriod") { state.preset = event.target.value; state.page = 1; void load(); }
    if (event.target.id === "affProfileInterval") { state.interval = event.target.value; void load(); }
    if (event.target.id === "affProfileMetric" && state.payload) {
      state.profileMetric = event.target.value;
      root.querySelector("[data-profile-chart]").innerHTML = profileChart(state.payload.series);
    }
    if (event.target.id === "affStatus") {
      state.status = event.target.value;
      state.search = event.target.form?.elements.search?.value.trim() || "";
      state.page = 1;
      void load();
    }
  });

  root.addEventListener("submit", (event) => {
    event.preventDefault();
    const form = event.target;
    const values = inputs(form);
    const button = event.submitter || form.querySelector('button[type="submit"]');
    if ("search" in form.dataset) {
      state.search = values.search.trim();
      state.page = 1;
      void load();
    } else if (form.dataset.settings === "reward-rules") {
      const rules = { enabled: Boolean(values.enabled), credits: Number(values.credits),
        minimumPurchaseKobo: Math.round(Number(values.minimumPurchase) * 100) };
      void mutate("reward-rules", { rules }, button);
    } else if (form.dataset.settings === "settings") {
      const settings = { transferFeePayer: values.transferFeePayer };
      for (const field of form.querySelectorAll("input")) {
        settings[field.name] = field.type === "checkbox" ? field.checked : Number(field.value);
      }
      void mutate("settings", { settings }, button);
    } else if (form.dataset.profileAction) {
      const action = form.dataset.profileAction;
      const reason = values.reason.trim();
      if (reason.length < 3) { showActionError(button, "Enter a reason for the audit log."); return; }
      const body = { affiliateId: form.dataset.id, reason };
      if (action === "adjust") {
        body.amountKobo = Math.round(Number(values.amount) * 100);
        body.operationKey = form.dataset.key;
      }
      void mutate(action, body, button);
    } else if ("reviewForm" in form.dataset) {
      const rows = state.tab === "profile" ? state.payload.result.rows : state.payload.rows;
      const row = rows[Number(form.dataset.index)];
      void mutate(button.value, { referralId: row.id, kind: row.kind, category: values.category, reason: values.reason }, button);
    } else if ("analytics" in form.dataset) {
      if (values.preset === "custom" && (!values.from || !values.to || values.from > values.to)) {
        notice("Choose a valid start and end date.", true);
        return;
      }
      state.analyticsPreset = values.preset;
      state.from = values.preset === "custom" ? values.from : "";
      state.to = values.preset === "custom" ? values.to : "";
      void load();
    }
  });

  window.MorphlyAffiliateAdmin = { render: () => load({ rebuild: true }) };
})();
