"use strict";
    /*
     * ZoAssist admin console runtime.
     * Served as an external script so the page works under a CSP with `script-src 'self'` and
     * `script-src-attr 'none'`. No inline event handlers: every control declares `data-action`
     * (click), `data-input-action` (input) or `data-change-action` (change) and is dispatched
     * through the explicit ACTIONS allowlist below. Nothing is evaluated from strings.
     */

    // ── Admin credential bootstrap ───────────────────────────────────────────
    // Order: ?key= (moved to sessionStorage and stripped from the URL) → sessionStorage →
    // dev-only /admin/config.js. There is deliberately no hard-coded fallback key.
    const KEY_STORAGE = "zoassist_admin_key";
    function readAdminKey() {
      const params = new URLSearchParams(window.location.search);
      const urlKey = params.get("key");
      if (urlKey) {
        try { sessionStorage.setItem(KEY_STORAGE, urlKey); } catch {}
        params.delete("key");
        const qs = params.toString();
        history.replaceState(null, "", window.location.pathname + (qs ? "?" + qs : "") + window.location.hash);
        return urlKey;
      }
      try {
        const stored = sessionStorage.getItem(KEY_STORAGE);
        if (stored) return stored;
      } catch {}
      // Remove any key persisted by older builds in localStorage.
      try { localStorage.removeItem(KEY_STORAGE); } catch {}
      return (typeof window.__ADMIN_KEY__ === "string" && window.__ADMIN_KEY__) ? window.__ADMIN_KEY__ : null;
    }
    const API_KEY = readAdminKey();

    function escapeHtml(str) {
      if (str === null || str === undefined) return '';
      return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
    }

    function safeUrl(url) {
      if (!url) return '#';
      const trimmed = String(url).trim();
      if (/^(https?:|\/)/i.test(trimmed)) {
        return escapeHtml(trimmed);
      }
      return '#';
    }
    const HEADERS = API_KEY
      ? { "Content-Type": "application/json", "x-admin-key": API_KEY }
      : { "Content-Type": "application/json" };

    /** Attribute string binding a control to an allowlisted action with JSON-encoded, HTML-escaped args. */
    function act(name, ...args) {
      return `data-action="${escapeHtml(name)}" data-args="${escapeHtml(JSON.stringify(args))}"`;
    }

    // ── API client ───────────────────────────────────────────────────────────
    const REQUEST_TIMEOUT_MS = 15000;
    /**
     * fetch() wrapper: adds admin headers, enforces a timeout, and throws a readable Error on any
     * non-2xx response so no caller can report success for a failed mutation.
     */
    async function apiFetch(url, opts = {}) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
      let res;
      try {
        res = await fetch(url, { ...opts, headers: { ...HEADERS, ...(opts.headers || {}) }, signal: controller.signal });
      } catch (err) {
        setConnectionState("offline", "Backend unreachable");
        throw new Error(err && err.name === "AbortError" ? "Request timed out. Check the backend and retry." : "Network error: the backend is unreachable.");
      } finally {
        clearTimeout(timer);
      }
      if (!res.ok) {
        let message = "";
        try { message = (await res.clone().json()).error || ""; } catch {}
        if (res.status === 401) message = "Not signed in or admin key rejected (401). Reload with a valid admin key.";
        else if (res.status === 403) message = message || "Permission denied for this admin role (403).";
        else if (res.status === 429) message = "Rate limited (429). Wait a moment and retry.";
        else if (res.status >= 500) message = message || `Server error (${res.status}). Retry shortly.`;
        throw new Error(message || `Request failed (${res.status}).`);
      }
      return res;
    }

    // ── Verified connection indicator ────────────────────────────────────────
    // Reflects real /v1/ready results (API reachable + database ping), never page load.
    function setConnectionState(state, text) {
      const el = document.getElementById("conn-status");
      const label = document.getElementById("conn-text");
      if (!el || !label) return;
      el.dataset.state = state;
      label.textContent = text;
    }

    let healthInFlight = false;
    async function checkBackendHealth() {
      if (healthInFlight) return;
      healthInFlight = true;
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 8000);
        const res = await fetch("/v1/ready", { signal: controller.signal, cache: "no-store" });
        clearTimeout(timer);
        const body = await res.json().catch(() => ({}));
        const db = body && body.checks && body.checks.database;
        const at = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
        if (res.ok && db && db.connected && typeof db.pingMs === "number") {
          setConnectionState("ok", `API connected · Database ping ${db.pingMs} ms · checked ${at}`);
        } else {
          setConnectionState("degraded", `API reachable · Database unavailable · checked ${at}`);
        }
      } catch {
        setConnectionState("offline", "Backend unreachable");
      } finally {
        healthInFlight = false;
      }
    }
    let healthTimer = null;
    function startHealthMonitor() {
      checkBackendHealth();
      clearInterval(healthTimer);
      healthTimer = setInterval(() => { if (!document.hidden) checkBackendHealth(); }, 30000);
      document.addEventListener("visibilitychange", () => { if (!document.hidden) checkBackendHealth(); });
    }

    let servicesCache = [];
    let partnersCache = [];
    let bookingsCache = [];

    function showToast(msg) {
      const t = document.getElementById("toast");
      t.textContent = msg;
      t.style.display = "block";
      clearTimeout(showToast._timer);
      showToast._timer = setTimeout(() => { t.style.display = "none"; }, 3500);
    }

    function closeModal(id) {
      const el = document.getElementById(id);
      if (el) el.classList.remove("open");
    }

    function switchTab(tabId, btn) {
      const section = document.getElementById("tab-" + tabId);
      if (!section) return;
      document.querySelectorAll(".tab-section").forEach(s => s.style.display = "none");
      document.querySelectorAll(".tab-btn").forEach(b => { b.classList.remove("active"); b.removeAttribute("aria-current"); });
      section.style.display = "block";
      const activeBtn = btn || document.querySelector(`.tab-btn[data-arg="${tabId}"]`);
      if (activeBtn) { activeBtn.classList.add("active"); activeBtn.setAttribute("aria-current", "page"); }

      if (tabId === "catalogue") loadCatalogue();
      if (tabId === "bookings") { loadBookings(); loadDispatchOverview(); }
      if (tabId === "partners") loadPartners();
      if (tabId === "promotions") { loadCoupons(); loadBanners(); }
      if (tabId === "sessions") loadDeviceSessions();
      if (tabId === "plans") { loadPlans(); loadSubscriptions(); }
      if (tabId === "areas") loadStatesAndAreas();
      if (tabId === "bundles") loadBundles();
      if (tabId === "finance") { loadFinanceSummary(); loadPayments(); loadPayouts(); }
      if (tabId === "audit") loadAuditLogs();
      if (tabId === "support") { loadSupportTickets(); loadCustomerReviews(); }
    }

    async function loadOverview() {
      try {
        const res = await apiFetch("/v1/admin/overview", { headers: HEADERS });
        const json = await res.json();
        if (json.data) {
          const d = json.data;
          document.getElementById("stat-total-services").innerText = d.servicesCount;
          document.getElementById("stat-live-services").innerText = d.activeServicesCount + " bookable";
          document.getElementById("stat-bookings-count").innerText = d.bookingsCount ?? 0;
          document.getElementById("stat-revenue-inr").innerText = "₹" + Math.round((d.totalRevenuePaise ?? 0) / 100).toLocaleString('en-IN');
          document.getElementById("stat-partners-count").innerText = d.partnersCount ?? 0;
          document.getElementById("stat-audit-count").innerText = d.logsCount;
          if (document.getElementById("stat-areas-count")) {
            document.getElementById("stat-areas-count").innerText = d.areasCount ?? 0;
          }
        }
      } catch (err) {
        console.error(err);
      }
    }

    /* ── Bookings & Dispatch ── */
    let currentBookingStatusFilter = 'ALL';
    let bookingSearchQuery = '';
    let bookingSearchTimeout = null;
    let activeDossierBookingId = null;

    function debounceBookingSearch(val) {
      clearTimeout(bookingSearchTimeout);
      bookingSearchQuery = (val || '').trim();
      bookingSearchTimeout = setTimeout(() => {
        loadBookings();
      }, 300);
    }

    function filterBookings(status, btn) {
      document.querySelectorAll("#tab-bookings .filter-pill").forEach(p => p.classList.remove("active"));
      if (btn) btn.classList.add("active");
      currentBookingStatusFilter = status;
      loadBookings();
    }

    async function loadDispatchOverview() {
      try {
        const res = await apiFetch("/v1/admin/dispatch/overview", { headers: HEADERS });
        const json = await res.json();
        if (json.data) {
          const d = json.data;
          const uEl = document.getElementById("dispatch-unassigned-count");
          const pEl = document.getElementById("dispatch-pending-offers-count");
          const aEl = document.getElementById("dispatch-active-jobs-count");
          if (uEl) uEl.innerText = d.unassignedCount ?? 0;
          if (pEl) pEl.innerText = d.pendingOffersCount ?? 0;
          if (aEl) aEl.innerText = d.activeJobsCount ?? 0;
        }
      } catch (err) {
        console.error("Failed to load dispatch telemetry:", err);
      }
    }

    async function loadBookings(statusFilter) {
      if (statusFilter !== undefined && statusFilter !== null) currentBookingStatusFilter = statusFilter;
      const paymentFilter = document.getElementById("booking-payment-filter")?.value || 'ALL';
      const tbody = document.getElementById("bookings-tbody");
      tbody.innerHTML = '<tr><td colspan="9" style="text-align:center; padding: 20px;">Fetching bookings...</td></tr>';
      try {
        let url = `/v1/admin/bookings?limit=50`;
        if (currentBookingStatusFilter && currentBookingStatusFilter !== 'ALL') {
          url += `&status=${encodeURIComponent(currentBookingStatusFilter)}`;
        }
        if (paymentFilter && paymentFilter !== 'ALL') {
          url += `&paymentStatus=${encodeURIComponent(paymentFilter)}`;
        }
        if (bookingSearchQuery) {
          url += `&search=${encodeURIComponent(bookingSearchQuery)}`;
        }
        const res = await apiFetch(url, { headers: HEADERS });
        const json = await res.json();
        tbody.innerHTML = "";
        bookingsCache = json.data || [];

        if (bookingsCache.length === 0) {
          tbody.innerHTML = '<tr><td colspan="9" style="text-align:center; padding: 24px; color: var(--muted);">No bookings found for this filter.</td></tr>';
          return;
        }

        bookingsCache.forEach(b => {
          const tr = document.createElement("tr");
          const totalInr = Math.round((b.totalPaise || 0) / 100);
          const tasksText = (b.items || []).map(i => `${escapeHtml(i.serviceName)} (${escapeHtml(i.taskOptionName || '')} x${i.qty})`).join(", ");
          
          let statusBadgeClass = "badge-draft";
          if (b.status === "CONFIRMED") statusBadgeClass = "badge-live";
          if (b.status === "PARTNER_ASSIGNED") statusBadgeClass = "badge-blue";
          if (b.status === "PARTNER_EN_ROUTE") statusBadgeClass = "badge-purple";
          if (b.status === "IN_PROGRESS") statusBadgeClass = "badge-blue";
          if (b.status === "COMPLETED") statusBadgeClass = "badge-model";
          if (b.status === "CANCELLED") statusBadgeClass = "badge-rose";

          const isUnassigned = !b.assignedPartner || !b.assignedPartner.partnerUid;

          tr.innerHTML = `
            <td>
              <div style="font-weight: 700; font-family: monospace;">#${escapeHtml(b.bookingId)}</div>
              <div style="font-size: 11px; color: var(--muted);">${new Date(b.createdAt).toLocaleTimeString([], {hour:'2-digit', minute:'2-digit'})}</div>
            </td>
            <td>
              <div style="font-weight: 600;">${escapeHtml(b.contactName || b.customerUid || 'Customer')}</div>
              <div style="font-size: 11px; color: var(--muted);">${escapeHtml(b.contactPhone || '')}</div>
            </td>
            <td>
              <div style="font-weight: 600;">${escapeHtml(b.scheduledDate || '-')}</div>
              <div style="font-size: 11px; color: var(--muted);">${escapeHtml(b.scheduledWindowStart || '')} - ${escapeHtml(b.scheduledWindowEnd || '')}</div>
            </td>
            <td>
              <div>${escapeHtml(b.address?.locality || 'Greater Noida')}</div>
              <div style="font-size: 11px; color: var(--muted);">${escapeHtml(b.address?.societyOrBuilding || b.address?.city || 'Greater Noida')}</div>
            </td>
            <td style="max-width: 200px; font-size: 12px;">${tasksText}</td>
            <td><strong>₹${totalInr}</strong></td>
            <td><span class="badge ${statusBadgeClass}">${escapeHtml(b.status)}</span></td>
            <td>
              ${!isUnassigned 
                ? `<div><strong>${escapeHtml(b.assignedPartner.name)}</strong></div><div style="font-size: 11px; color: var(--emerald);">★ ${typeof b.assignedPartner.rating === 'number' ? b.assignedPartner.rating.toFixed(1) : 'N/A'} • Verified</div>` 
                : `<span style="color: var(--amber); font-weight: 600; font-size: 12px;">Unassigned</span>`}
            </td>
            <td>
              <div style="display: flex; gap: 4px; flex-wrap: wrap;">
                <button class="btn btn-outline btn-sm" ${act('openBookingDossier', b.bookingId)}>Dossier</button>
                ${isUnassigned ? `<button class="btn btn-primary btn-sm" ${act('executeAutoDispatch', b.bookingId)}>⚡ Auto</button>` : ''}
                <button class="btn btn-outline btn-sm" ${act('openStatusModal', b.bookingId, b.status)}>Status</button>
              </div>
            </td>
          `;
          tbody.appendChild(tr);
        });
      } catch (err) {
        tbody.innerHTML = `<tr><td colspan="9" style="color: var(--rose);">Error: ${escapeHtml(err.message)}</td></tr>`;
      }
    }

    async function openBookingDossier(bookingId) {
      activeDossierBookingId = bookingId;
      const modal = document.getElementById("booking-dossier-modal");
      if (!modal) return;
      modal.classList.add("open");

      document.getElementById("dossier-booking-title").innerText = `Booking Dossier #${bookingId}`;
      document.getElementById("dossier-created-time").innerText = "Loading dossier details...";
      document.getElementById("dossier-items-list").innerHTML = "Loading...";
      document.getElementById("dossier-specialist-box").innerHTML = "Loading...";

      try {
        const res = await apiFetch(`/v1/admin/bookings/${bookingId}`, { headers: HEADERS });
        const json = await res.json();
        if (!res.ok || !json.data) throw new Error(json.error || "Failed to load booking dossier.");

        const { booking, assignment, payment, supportTickets } = json.data;
        const b = booking || {};

        document.getElementById("dossier-booking-title").innerText = `Booking Dossier #${b.bookingId}`;
        document.getElementById("dossier-created-time").innerText = `Created: ${new Date(b.createdAt).toLocaleString()}`;

        let statusBadgeClass = "badge-draft";
        if (b.status === "CONFIRMED") statusBadgeClass = "badge-live";
        if (b.status === "PARTNER_ASSIGNED") statusBadgeClass = "badge-blue";
        if (b.status === "PARTNER_EN_ROUTE") statusBadgeClass = "badge-purple";
        if (b.status === "IN_PROGRESS") statusBadgeClass = "badge-blue";
        if (b.status === "COMPLETED") statusBadgeClass = "badge-model";
        if (b.status === "CANCELLED") statusBadgeClass = "badge-rose";

        document.getElementById("dossier-status-pill").innerHTML = `<span class="badge ${statusBadgeClass}">${escapeHtml(b.status)}</span>`;

        let payBadgeClass = "badge-draft";
        if (b.paymentStatus === "PAID" || b.paymentStatus === "CAPTURED") payBadgeClass = "badge-live";
        if (b.paymentStatus === "REFUNDED") payBadgeClass = "badge-rose";
        document.getElementById("dossier-payment-pill").innerHTML = `<span class="badge ${payBadgeClass}">${escapeHtml(b.paymentStatus || 'PENDING')}</span>`;

        document.getElementById("dossier-total-amount").innerText = `₹${Math.round((b.totalPaise || 0) / 100)}`;
        document.getElementById("dossier-customer-name").innerText = b.contactName || b.customerUid || 'Customer';
        document.getElementById("dossier-customer-phone").innerText = b.contactPhone || '-';

        const addr = b.address || {};
        document.getElementById("dossier-full-address").innerText = `${addr.flatOrHouse || ''} ${addr.societyOrBuilding || ''}, ${addr.locality || ''}, ${addr.city || 'Greater Noida'}`;
        document.getElementById("dossier-instructions").innerText = `Instructions: ${addr.instructions || 'None provided'}`;

        const itemsHtml = (b.items || []).map(i => `
          <div style="display: flex; justify-content: space-between; padding: 4px 0; border-bottom: 1px dashed var(--line);">
            <span><strong>${escapeHtml(i.serviceName)}</strong> (${escapeHtml(i.taskOptionName || '')}) x${i.qty}</span>
            <span>₹${Math.round((i.totalPricePaise || 0) / 100)}</span>
          </div>
        `).join("");
        document.getElementById("dossier-items-list").innerHTML = itemsHtml || "<div>No items specified</div>";

        const specBox = document.getElementById("dossier-specialist-box");
        const btnAuto = document.getElementById("dossier-btn-auto-assign");
        const btnUnassign = document.getElementById("dossier-btn-unassign");
        const btnRefund = document.getElementById("dossier-btn-refund");

        if (b.assignedPartner && b.assignedPartner.partnerUid) {
          specBox.innerHTML = `
            <div style="display: flex; justify-content: space-between; align-items: center;">
              <div>
                <div style="font-weight: 700; font-size: 14px;">${escapeHtml(b.assignedPartner.name || 'Assigned Specialist')}</div>
                <div style="font-size: 12px; color: var(--muted); font-family: monospace;">UID: ${escapeHtml(b.assignedPartner.partnerUid)} • Phone: ${escapeHtml(b.assignedPartner.phone || '-')}</div>
                <div style="font-size: 11px; color: var(--emerald); margin-top: 2px;">★ ${typeof b.assignedPartner.rating === 'number' ? b.assignedPartner.rating.toFixed(1) : 'N/A'} Rating • Verified Background Checked</div>
              </div>
              <span class="badge badge-live">Active Assignment</span>
            </div>
          `;
          if (btnAuto) btnAuto.style.display = "none";
          if (btnUnassign) btnUnassign.style.display = "inline-block";
        } else {
          specBox.innerHTML = `
            <div style="display: flex; justify-content: space-between; align-items: center;">
              <div style="color: var(--amber); font-weight: 600;">No specialist currently assigned. Waiting in dispatch queue.</div>
              <span class="badge badge-draft">Unassigned</span>
            </div>
          `;
          if (btnAuto) btnAuto.style.display = "inline-block";
          if (btnUnassign) btnUnassign.style.display = "none";
        }

        const tSection = document.getElementById("dossier-tickets-section");
        const tBox = document.getElementById("dossier-tickets-box");
        if (supportTickets && supportTickets.length > 0) {
          tSection.style.display = "block";
          tBox.innerHTML = supportTickets.map(t => `
            <div style="padding: 4px 0; border-bottom: 1px dashed #FCD34D;">
              <strong>#${escapeHtml(t.ticketId)}</strong>: ${escapeHtml(t.subject)} 
              <span class="badge badge-amber" style="font-size: 10px;">${escapeHtml(t.status)}</span>
            </div>
          `).join("");
        } else {
          tSection.style.display = "none";
        }

        if (btnRefund) {
          const hasCaptured = payment && (payment.status === "CAPTURED" || b.paymentStatus === "PAID" || b.paymentStatus === "CAPTURED");
          btnRefund.style.display = hasCaptured ? "inline-block" : "none";
        }
      } catch (err) {
        alert("Failed to load booking dossier: " + err.message);
      }
    }

    async function executeAutoDispatch(bookingId) {
      if (!confirm(`Trigger auto-dispatch concentric expansion (<3km, 3-7km, 7-15km) for booking #${bookingId}?`)) return;
      try {
        const res = await apiFetch(`/v1/admin/bookings/${bookingId}/auto-assign`, {
          method: "POST",
          headers: HEADERS,
        });
        const json = await res.json();
        if (!res.ok) throw new Error(json.error || "Auto-dispatch failed");
        showToast(`Assigned booking #${bookingId} to ${json.data.assignedPartnerName}!`);
        loadBookings();
        loadDispatchOverview();
        loadOverview();
        if (activeDossierBookingId === bookingId) {
          openBookingDossier(bookingId);
        }
      } catch (err) {
        alert("Auto-dispatch error: " + err.message);
      }
    }

    async function executeUnassign(bookingId) {
      if (!confirm(`Release specialist from booking #${bookingId}? This resets booking to CONFIRMED for redispatch.`)) return;
      try {
        const res = await apiFetch(`/v1/admin/bookings/${bookingId}/unassign`, {
          method: "POST",
          headers: HEADERS,
        });
        const json = await res.json();
        if (!res.ok) throw new Error(json.error || "Unassign failed");
        showToast(`Specialist released from #${bookingId}. Ready for redispatch.`);
        loadBookings();
        loadDispatchOverview();
        loadOverview();
        if (activeDossierBookingId === bookingId) {
          openBookingDossier(bookingId);
        }
      } catch (err) {
        alert("Unassign error: " + err.message);
      }
    }

    function executeAutoDispatchFromDossier() {
      if (activeDossierBookingId) executeAutoDispatch(activeDossierBookingId);
    }

    function openDispatchModalFromDossier() {
      if (activeDossierBookingId) openDispatchModal(activeDossierBookingId);
    }

    function executeUnassignFromDossier() {
      if (activeDossierBookingId) executeUnassign(activeDossierBookingId);
    }

    function executeRefundFromDossier() {
      if (activeDossierBookingId) {
        executeAdminRefund(activeDossierBookingId).then(success => {
          if (success) openBookingDossier(activeDossierBookingId);
        });
      }
    }

    async function openDispatchModal(bookingId) {
      document.getElementById("dispatch-booking-id").value = bookingId;
      const select = document.getElementById("dispatch-partner-select");
      select.innerHTML = "<option>Loading partners...</option>";
      document.getElementById("dispatch-modal").classList.add("open");

      try {
        const res = await apiFetch("/v1/admin/partners", { headers: HEADERS });
        const json = await res.json();
        partnersCache = json.data || [];
        select.innerHTML = "";

        partnersCache.filter(p => p.verificationStatus === "APPROVED").forEach(p => {
          const opt = document.createElement("option");
          opt.value = p.uid;
          opt.innerText = `${p.fullName} (${p.primaryService}) • ${p.phone}`;
          select.appendChild(opt);
        });
      } catch (err) {
        select.innerHTML = `<option>Error loading partners</option>`;
      }
    }

    async function executeDispatch() {
      const bookingId = document.getElementById("dispatch-booking-id").value;
      const partnerUid = document.getElementById("dispatch-partner-select").value;
      if (!partnerUid) return alert("Please select a partner.");

      const partner = partnersCache.find(p => p.uid === partnerUid);

      try {
        const res = await apiFetch(`/v1/admin/bookings/${bookingId}/assign`, {
          method: "POST",
          headers: HEADERS,
          // Only the partner identity is sent; the server derives name/phone/rating from the partner record.
          body: JSON.stringify({ partnerUid }),
        });
        const json = await res.json();
        if (json.error) throw new Error(json.error);

        closeModal("dispatch-modal");
        showToast(`Dispatched booking #${bookingId} to ${partner?.fullName}!`);
        await loadBookings();
        await loadDispatchOverview();
        await loadOverview();
        if (activeDossierBookingId === bookingId) {
          openBookingDossier(bookingId);
        }
      } catch (err) {
        alert("Failed to dispatch: " + err.message);
      }
    }

    function openStatusModal(bookingId, currentStatus) {
      document.getElementById("status-booking-id").value = bookingId;
      document.getElementById("status-new-select").value = currentStatus;
      document.getElementById("status-note").value = "";
      document.getElementById("status-modal").classList.add("open");
    }

    async function executeStatusChange() {
      const bookingId = document.getElementById("status-booking-id").value;
      const status = document.getElementById("status-new-select").value;
      const note = document.getElementById("status-note").value;

      try {
        const res = await apiFetch(`/v1/admin/bookings/${bookingId}/status`, {
          method: "POST",
          headers: HEADERS,
          body: JSON.stringify({ status, note }),
        });
        const json = await res.json();
        if (json.error) throw new Error(json.error);

        closeModal("status-modal");
        showToast(`Updated booking #${bookingId} status to ${status}!`);
        await loadBookings();
        await loadDispatchOverview();
        await loadOverview();
        if (activeDossierBookingId === bookingId) {
          openBookingDossier(bookingId);
        }
      } catch (err) {
        alert("Failed to update status: " + err.message);
      }
    }

    /* ── Partners Roster ── */
    let currentPartnerDutyFilter = 'ALL';
    let currentPartnerStatusFilter = 'ALL';
    let partnerSearchQuery = '';
    let partnerSearchTimeout = null;

    function debouncePartnerSearch(val) {
      clearTimeout(partnerSearchTimeout);
      partnerSearchQuery = (val || '').trim();
      partnerSearchTimeout = setTimeout(() => {
        loadPartners();
      }, 300);
    }

    function filterPartners(dutyState, btn) {
      document.querySelectorAll("#tab-partners .filter-pill").forEach(p => p.classList.remove("active"));
      if (btn) btn.classList.add("active");
      currentPartnerDutyFilter = dutyState;
      currentPartnerStatusFilter = 'ALL';
      loadPartners();
    }

    function filterPartnersStatus(status, btn) {
      document.querySelectorAll("#tab-partners .filter-pill").forEach(p => p.classList.remove("active"));
      if (btn) btn.classList.add("active");
      currentPartnerStatusFilter = status;
      currentPartnerDutyFilter = 'ALL';
      loadPartners();
    }

    async function loadPartners() {
      const tbody = document.getElementById("partners-tbody");
      tbody.innerHTML = '<tr><td colspan="7" style="text-align:center; padding: 20px;">Fetching partners...</td></tr>';
      try {
        const res = await apiFetch("/v1/admin/partners", { headers: HEADERS });
        const json = await res.json();
        tbody.innerHTML = "";
        partnersCache = json.data || [];

        let filtered = partnersCache;
        if (currentPartnerDutyFilter && currentPartnerDutyFilter !== 'ALL') {
          filtered = filtered.filter(p => p.dutyState === currentPartnerDutyFilter);
        }
        if (currentPartnerStatusFilter && currentPartnerStatusFilter !== 'ALL') {
          filtered = filtered.filter(p => p.verificationStatus === currentPartnerStatusFilter);
        }
        if (partnerSearchQuery) {
          const q = partnerSearchQuery.toLowerCase();
          filtered = filtered.filter(p => 
            (p.fullName && p.fullName.toLowerCase().includes(q)) ||
            (p.phone && p.phone.includes(q)) ||
            (p.primaryService && p.primaryService.toLowerCase().includes(q)) ||
            (p.uid && p.uid.toLowerCase().includes(q))
          );
        }

        if (filtered.length === 0) {
          tbody.innerHTML = '<tr><td colspan="7" style="text-align:center; padding: 24px; color: var(--muted);">No specialists match this filter.</td></tr>';
          return;
        }

        filtered.forEach(p => {
          const tr = document.createElement("tr");
          const isApproved = p.verificationStatus === "APPROVED";
          let dutyBadge = "badge-draft";
          let dutyLabel = "⚪ Offline";
          if (p.dutyState === "AVAILABLE") {
            dutyBadge = "badge-live";
            dutyLabel = "🟢 Available";
          } else if (p.dutyState === "BUSY") {
            dutyBadge = "badge-blue";
            dutyLabel = "🔵 Busy (" + (p.activeAssignment?.bookingId ? '#' + escapeHtml(p.activeAssignment.bookingId) : 'Active Job') + ")";
          }

          const pendingPayoutInr = Math.round((p.pendingPayoutPaise || 0) / 100);

          tr.innerHTML = `
            <td>
              <div style="font-weight: 700;">${escapeHtml(p.fullName)}</div>
              <div style="font-size: 11px; color: var(--muted); font-family: monospace;">UID: ${escapeHtml(p.uid)}</div>
            </td>
            <td>${escapeHtml(p.phone)}</td>
            <td><span class="badge badge-model">${escapeHtml(p.primaryService)}</span></td>
            <td><span class="badge ${dutyBadge}">${dutyLabel}</span></td>
            <td><span class="badge ${isApproved ? 'badge-live' : (p.verificationStatus === 'SUSPENDED' ? 'badge-rose' : 'badge-draft')}">${escapeHtml(p.verificationStatus)}</span></td>
            <td><strong>₹${pendingPayoutInr}</strong></td>
            <td>
              <div style="display: flex; gap: 4px;">
                <button class="btn btn-outline btn-sm" ${act('openPartnerKycModal', p.uid)}>KYC Dossier</button>
                <button class="btn btn-outline btn-sm" ${act('togglePartnerVerify', p.uid, isApproved ? 'SUSPENDED' : 'APPROVED')}>
                  ${isApproved ? 'Suspend' : 'Approve'}
                </button>
              </div>
            </td>
          `;
          tbody.appendChild(tr);
        });
      } catch (err) {
        tbody.innerHTML = `<tr><td colspan="7" style="color: var(--rose);">Error: ${escapeHtml(err.message)}</td></tr>`;
      }
    }

    async function togglePartnerVerify(uid, newStatus) {
      try {
        await apiFetch(`/v1/admin/partners/${encodeURIComponent(uid)}/verify`, {
          method: "PUT",
          headers: HEADERS,
          body: JSON.stringify({ verificationStatus: newStatus }),
        });
        showToast(`Partner ${uid} status changed to ${newStatus}.`);
      } catch (err) {
        alert("Failed to change partner status: " + err.message);
      }
      loadPartners();
      loadOverview();
    }

    function openAddPartnerModal() {
      document.getElementById("add-partner-modal").classList.add("open");
    }

    async function saveNewPartner() {
      const fullName = document.getElementById("partner-name").value.trim();
      const phone = document.getElementById("partner-phone").value.trim();
      const primaryService = document.getElementById("partner-skill").value;
      const zones = document.getElementById("partner-zones").value.split(",").map(z => z.trim()).filter(Boolean);

      if (!fullName || !phone) return alert("Please fill name and phone.");

      try {
        await apiFetch("/v1/admin/partners", {
          method: "POST",
          headers: HEADERS,
          body: JSON.stringify({ fullName, phone, primaryService, zones, verificationStatus: "APPROVED" }),
        });
        closeModal("add-partner-modal");
        showToast(`Onboarded ${fullName} successfully!`);
        loadPartners();
        loadOverview();
      } catch (err) {
        alert("Failed to onboard partner: " + err.message);
      }
    }

    /* ── Coupons & Merchandising ── */
    async function loadCoupons() {
      const tbody = document.getElementById("coupons-tbody");
      tbody.innerHTML = '<tr><td colspan="10" style="text-align:center; padding: 20px;">Fetching coupons...</td></tr>';
      try {
        const res = await apiFetch("/v1/admin/coupons", { headers: HEADERS });
        const json = await res.json();
        tbody.innerHTML = "";

        if (!json.data || json.data.length === 0) {
          tbody.innerHTML = '<tr><td colspan="10" style="text-align:center; padding: 24px; color: var(--muted);">No promo codes created yet. Click "+ Create Promo Code" above.</td></tr>';
          return;
        }

        json.data.forEach(c => {
          const tr = document.createElement("tr");
          const discountDesc = c.discountType === "PERCENTAGE"
            ? `${c.discountValue}% OFF${c.maxDiscountPaise ? ` (cap ₹${Math.round(c.maxDiscountPaise / 100)})` : ''}`
            : `₹${Math.round(c.discountValue / 100)} FLAT`;
          const minOrderDesc = c.minOrderPaise ? `₹${Math.round(c.minOrderPaise / 100)}` : "None";
          const firstTimeBadge = c.firstTimeUserOnly
            ? '<span class="badge badge-purple">1st Order Only</span>'
            : '<span class="badge badge-off">All Orders</span>';
          const totalLimitDesc = c.totalMaxRedemptions ? `${c.currentRedemptionCount || 0} / ${c.totalMaxRedemptions}` : `${c.currentRedemptionCount || 0} / ∞`;
          const limitsDesc = `User: ${c.perUserLimit || 1} • Dev: ${c.perDeviceLimit || 1}`;
          const expiryDesc = c.expiresAt ? new Date(c.expiresAt).toLocaleDateString() : "No Expiry";

          tr.innerHTML = `
            <td><strong style="color: var(--brand); font-family: monospace; font-size: 13px;">${escapeHtml(c.code)}</strong></td>
            <td style="font-size: 12px; max-width: 180px;">${escapeHtml(c.description)}</td>
            <td><span class="badge badge-model">${discountDesc}</span></td>
            <td style="font-size: 12px;">${escapeHtml(minOrderDesc)}</td>
            <td>${firstTimeBadge}</td>
            <td><strong style="font-size: 12px;">${escapeHtml(totalLimitDesc)}</strong></td>
            <td style="font-size: 11px; color: var(--muted);">${escapeHtml(limitsDesc)}</td>
            <td style="font-size: 11px; color: var(--muted);">${escapeHtml(expiryDesc)}</td>
            <td>
              <button class="btn btn-sm ${c.isActive ? 'btn-outline' : 'btn-danger'}" ${act('toggleCouponActive', c._id)}>
                ${c.isActive ? '<span style="color:var(--emerald);">● Active</span>' : '● Disabled'}
              </button>
            </td>
            <td>
              <button class="btn btn-primary btn-sm" ${act('openCouponRedemptionsModal', c._id, c.code)}>
                Audit (${c.currentRedemptionCount || 0})
              </button>
            </td>
          `;
          tbody.appendChild(tr);
        });
      } catch (err) {
        tbody.innerHTML = `<tr><td colspan="10" style="color: var(--rose);">Error: ${escapeHtml(err.message)}</td></tr>`;
      }
      loadPromotionalEligibility();
    }

    async function toggleCouponActive(couponId) {
      try {
        const res = await apiFetch(`/v1/admin/coupons/${couponId}/toggle-active`, {
          method: "PUT",
          headers: HEADERS,
        });
        const json = await res.json();
        if (json.error) throw new Error(json.error);
        showToast("Coupon status updated!");
        loadCoupons();
      } catch (err) {
        alert("Failed to toggle coupon: " + err.message);
      }
    }

    async function openCouponRedemptionsModal(couponId, code) {
      document.getElementById("redemptions-modal-title").innerText = `Coupon Redemption Audit — ${code}`;
      const tbody = document.getElementById("redemptions-tbody");
      tbody.innerHTML = '<tr><td colspan="8" style="text-align:center; padding: 20px;">Fetching redemptions...</td></tr>';
      document.getElementById("coupon-redemptions-modal").classList.add("open");

      try {
        const res = await apiFetch(`/v1/admin/coupons/${couponId}/redemptions`, { headers: HEADERS });
        const json = await res.json();
        tbody.innerHTML = "";

        if (!json.data || !json.data.redemptions || json.data.redemptions.length === 0) {
          tbody.innerHTML = '<tr><td colspan="8" style="text-align:center; padding: 24px; color: var(--muted);">No redemptions recorded for this coupon yet.</td></tr>';
          return;
        }

        json.data.redemptions.forEach(r => {
          const tr = document.createElement("tr");
          const date = new Date(r.redeemedAt).toLocaleDateString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
          tr.innerHTML = `
            <td><strong style="font-family: monospace;">#${escapeHtml(r.bookingId)}</strong></td>
            <td style="font-size: 11px; font-family: monospace;">${escapeHtml(r.userId)}</td>
            <td style="font-size: 12px;">${escapeHtml(r.phone)}</td>
            <td style="font-size: 11px; font-family: monospace; color: var(--muted);">${escapeHtml(r.deviceId || 'N/A')}</td>
            <td style="font-size: 11px; color: var(--muted);">${escapeHtml(r.ipAddress || 'N/A')}</td>
            <td><strong style="color: var(--emerald);">₹${Math.round(r.discountPaise / 100)}</strong></td>
            <td><span class="badge ${r.status === 'CONFIRMED' ? 'badge-live' : 'badge-draft'}">${escapeHtml(r.status)}</span></td>
            <td style="font-size: 11px; color: var(--muted);">${escapeHtml(date)}</td>
          `;
          tbody.appendChild(tr);
        });
      } catch (err) {
        tbody.innerHTML = `<tr><td colspan="8" style="color: var(--rose);">Error loading redemptions: ${escapeHtml(err.message)}</td></tr>`;
      }
    }

    function openCreateCouponModal() {
      const d = new Date();
      d.setDate(d.getDate() + 30);
      document.getElementById("coupon-expiry").value = d.toISOString().slice(0, 10);
      document.getElementById("add-coupon-modal").classList.add("open");
    }

    async function saveNewCoupon() {
      const code = document.getElementById("coupon-code").value.trim().toUpperCase();
      const description = document.getElementById("coupon-desc").value.trim();
      const discountType = document.getElementById("coupon-type").value;
      const valNum = Number(document.getElementById("coupon-val").value);
      const minNum = Number(document.getElementById("coupon-min").value || 0);
      const capNum = document.getElementById("coupon-cap").value ? Number(document.getElementById("coupon-cap").value) : null;
      const firstTimeUserOnly = document.getElementById("coupon-first-time").checked;
      const totalMaxRedemptions = document.getElementById("coupon-total-limit").value ? Number(document.getElementById("coupon-total-limit").value) : null;
      const perUserLimit = Number(document.getElementById("coupon-user-limit").value || 1);
      const perDeviceLimit = Number(document.getElementById("coupon-device-limit").value || 1);
      const requiresDesignatedDevice = document.getElementById("coupon-req-device").checked;
      const eligibilityScope = document.getElementById("coupon-eligibility-scope").value;
      const deviceSelectionPolicy = document.getElementById("coupon-device-policy").value;
      const allowDeviceReassignment = document.getElementById("coupon-allow-reassign").checked;
      const reassignmentCooldownDays = Number(document.getElementById("coupon-reassign-cooldown").value || 30);
      const maxDeviceReassignments = Number(document.getElementById("coupon-max-reassign").value || 2);
      const expiryStr = document.getElementById("coupon-expiry").value;

      if (!code || !valNum) return alert("Code and discount value are required.");

      const discountValue = discountType === "FIXED_AMOUNT" ? Math.round(valNum * 100) : valNum;
      const minOrderPaise = Math.round(minNum * 100);
      const maxDiscountPaise = capNum ? Math.round(capNum * 100) : null;

      try {
        const res = await apiFetch("/v1/admin/coupons", {
          method: "POST",
          headers: HEADERS,
          body: JSON.stringify({
            code,
            description: description || `${code} discount offer`,
            discountType,
            discountValue,
            minOrderPaise,
            maxDiscountPaise,
            firstTimeUserOnly,
            totalMaxRedemptions,
            perUserLimit,
            perDeviceLimit,
            requiresDesignatedDevice,
            eligibilityScope,
            deviceSelectionPolicy,
            allowDeviceReassignment,
            reassignmentCooldownDays,
            maxDeviceReassignments,
            expiresAt: expiryStr ? new Date(expiryStr).toISOString() : new Date(Date.now() + 30 * 86400000).toISOString(),
            isActive: true,
          }),
        });
        const json = await res.json();
        if (json.error) throw new Error(json.error);

        closeModal("add-coupon-modal");
        showToast(`Created coupon ${code} successfully!`);
        loadCoupons();
      } catch (err) {
        alert("Failed to create coupon: " + err.message);
      }
    }

    async function loadPromotionalEligibility() {
      const tbody = document.getElementById("promo-eligibility-tbody");
      if (!tbody) return;
      tbody.innerHTML = '<tr><td colspan="8" style="text-align:center; padding: 20px;">Fetching promotional device records...</td></tr>';
      try {
        const res = await apiFetch("/v1/admin/promotional-eligibility", { headers: HEADERS });
        const json = await res.json();
        tbody.innerHTML = "";

        if (!json.data || json.data.length === 0) {
          tbody.innerHTML = '<tr><td colspan="8" style="text-align:center; padding: 24px; color: var(--muted);">No promotional device eligibility records recorded yet.</td></tr>';
          return;
        }

        json.data.forEach(r => {
          const tr = document.createElement("tr");
          const date = new Date(r.assignedAt).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' });
          const statusBadge = r.status === 'ACTIVE' ? 'badge-live' : r.status === 'PENDING_APPROVAL' ? 'badge-draft' : 'badge-rose';

          tr.innerHTML = `
            <td><span class="badge badge-model">${escapeHtml(r.scope)}</span><br><span style="font-size: 11px; font-family: monospace;">${escapeHtml(r.scopeId)}</span></td>
            <td><strong>${escapeHtml(r.campaignId || 'All Campaigns')}</strong></td>
            <td><span style="font-family: monospace; font-size: 11px;">${escapeHtml(r.designatedDeviceId)}</span></td>
            <td><span style="font-size: 11px;">${escapeHtml(r.policy)}</span></td>
            <td style="font-size: 11px; color: var(--muted);">${escapeHtml(date)}</td>
            <td><strong>${r.reassignmentCount}</strong> time${r.reassignmentCount === 1 ? '' : 's'}</td>
            <td><span class="badge ${statusBadge}">${escapeHtml(r.status)}</span></td>
            <td>
              <button class="btn btn-outline btn-sm" ${act('adminReassignPromoDevice', r.scope, r.scopeId, r.campaignId || '')}>
                Reassign
              </button>
            </td>
          `;
          tbody.appendChild(tr);
        });
      } catch (err) {
        tbody.innerHTML = `<tr><td colspan="8" style="color: var(--rose);">Error: ${escapeHtml(err.message)}</td></tr>`;
      }
    }

    async function adminReassignPromoDevice(scope, scopeId, campaignId) {
      const targetDeviceId = prompt("Enter new target Hardware Device ID (e.g. DEV-xxxxxxxx):");
      if (!targetDeviceId || !targetDeviceId.trim()) return;
      const reason = prompt("Enter audit reason for reassignment (e.g. Authorized customer device migration):") || "Admin manual reassignment";

      try {
        const res = await apiFetch("/v1/admin/promotional-eligibility/reassign", {
          method: "POST",
          headers: HEADERS,
          body: JSON.stringify({
            scope,
            scopeId,
            campaignId: campaignId || undefined,
            targetDeviceId: targetDeviceId.trim(),
            reason,
          }),
        });
        const json = await res.json();
        if (json.error) throw new Error(json.error);

        showToast("Promotional device reassigned successfully!");
        loadPromotionalEligibility();
      } catch (err) {
        alert("Failed to reassign device: " + err.message);
      }
    }

    /* ── Device Sessions & Anti-Abuse ── */
    let currentSessionFilter = 'ALL';

    function filterDeviceSessions(status, btn) {
      currentSessionFilter = status;
      btn.parentElement.querySelectorAll('.filter-pill').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      loadDeviceSessions(status);
    }

    async function loadDeviceSessions(statusFilter = currentSessionFilter) {
      const tbody = document.getElementById("sessions-tbody");
      tbody.innerHTML = '<tr><td colspan="7" style="text-align:center; padding: 20px;">Fetching device sessions...</td></tr>';
      try {
        const query = statusFilter && statusFilter !== 'ALL' ? `?status=${statusFilter}` : '';
        const res = await apiFetch(`/v1/admin/sessions${query}`, { headers: HEADERS });
        const json = await res.json();
        tbody.innerHTML = "";

        if (!json.data || !json.data.sessions || json.data.sessions.length === 0) {
          tbody.innerHTML = '<tr><td colspan="7" style="text-align:center; padding: 24px; color: var(--muted);">No device sessions matching filter.</td></tr>';
          return;
        }

        json.data.sessions.forEach(s => {
          const tr = document.createElement("tr");
          const lastActive = new Date(s.lastActiveAt).toLocaleDateString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
          const platformBadge = s.platform === 'android' ? 'badge-live' : s.platform === 'ios' ? 'badge-blue' : 'badge-purple';
          const statusBadge = s.isActive ? 'badge-live' : 'badge-draft';
          const reasonText = s.revocationReason ? `<br><span style="font-size:10px; color:var(--muted);">${escapeHtml(s.revocationReason)}</span>` : '';

          tr.innerHTML = `
            <td>
              <strong>${escapeHtml(s.phone || 'Phone N/A')}</strong>
              <div style="font-size:11px; font-family:monospace; color:var(--muted);">${escapeHtml(s.userId)}</div>
            </td>
            <td>
              <strong>${escapeHtml(s.deviceModel || 'Unknown Device')}</strong>
              <div><span class="badge ${platformBadge}" style="text-transform:uppercase; font-size:10px;">${escapeHtml(s.platform)}</span> <span style="font-size:11px; color:var(--muted);">v${escapeHtml(s.appVersion)}</span></div>
            </td>
            <td><span style="font-family:monospace; font-size:11px; color:var(--ink);">${escapeHtml(s.deviceId)}</span></td>
            <td>
              <span style="font-size:12px; font-family:monospace;">${escapeHtml(s.ipAddress)}</span>
              <div style="font-size:10px; color:var(--muted); max-width:140px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${escapeHtml(s.userAgent)}</div>
            </td>
            <td style="font-size:11px; color:var(--muted);">${escapeHtml(lastActive)}</td>
            <td>
              <span class="badge ${statusBadge}">${s.isActive ? 'Active' : 'Revoked'}</span>
              ${reasonText}
            </td>
            <td>
              ${s.isActive ? `
                <button class="btn btn-danger btn-sm" ${act('forceRevokeSession', s.sessionId)}>
                  Force Revoke
                </button>
              ` : '<span style="color:var(--muted); font-size:11px;">Terminated</span>'}
            </td>
          `;
          tbody.appendChild(tr);
        });
      } catch (err) {
        tbody.innerHTML = `<tr><td colspan="7" style="color: var(--rose);">Error loading sessions: ${escapeHtml(err.message)}</td></tr>`;
      }
    }

    async function forceRevokeSession(sessionId) {
      if (!confirm("Are you sure you want to forcefully terminate this device session? The user will be immediately logged out on that device.")) {
        return;
      }

      try {
        const res = await apiFetch(`/v1/admin/sessions/${sessionId}/revoke`, {
          method: "POST",
          headers: HEADERS,
        });
        const json = await res.json();
        if (json.error) throw new Error(json.error);
        showToast("Session forcefully revoked!");
        loadDeviceSessions();
      } catch (err) {
        alert("Failed to revoke session: " + err.message);
      }
    }

    /* ── Plans & Subscriptions ── */
    async function loadPlans() {
      const tbody = document.getElementById("plans-tbody");
      tbody.innerHTML = '<tr><td colspan="8" style="text-align:center; padding: 20px;">Fetching service plans...</td></tr>';
      try {
        const res = await apiFetch("/v1/admin/plans", { headers: HEADERS });
        const json = await res.json();
        tbody.innerHTML = "";

        (json.data || []).forEach(p => {
          const tr = document.createElement("tr");
          tr.innerHTML = `
            <td><strong>${escapeHtml(p.name)}</strong><div style="font-size:11px;color:var(--muted);">${escapeHtml(p.description)}</div></td>
            <td><span class="badge badge-model">${escapeHtml(p.serviceId)}</span></td>
            <td><strong>${escapeHtml(p.billingFrequency)}</strong></td>
            <td>${p.totalVisits} visits</td>
            <td>${p.visitDurationMinutes} mins/visit</td>
            <td><strong>₹${Math.round(p.pricePaise / 100)}</strong></td>
            <td><span class="badge badge-live">Save ${p.savingsPercent || 15}%</span></td>
            <td><span class="badge ${p.isActive ? 'badge-live' : 'badge-draft'}">${p.isActive ? 'Active' : 'Disabled'}</span></td>
          `;
          tbody.appendChild(tr);
        });
      } catch (err) {
        tbody.innerHTML = `<tr><td colspan="8" style="color: var(--rose);">Error: ${escapeHtml(err.message)}</td></tr>`;
      }
    }

    async function loadSubscriptions() {
      const tbody = document.getElementById("subscriptions-tbody");
      tbody.innerHTML = '<tr><td colspan="6" style="text-align:center; padding: 20px;">Fetching subscriptions...</td></tr>';
      try {
        const res = await apiFetch("/v1/admin/subscriptions", { headers: HEADERS });
        const json = await res.json();
        tbody.innerHTML = "";

        if (!json.data || json.data.length === 0) {
          tbody.innerHTML = '<tr><td colspan="6" style="text-align:center; padding: 20px; color: var(--muted);">No active subscriptions yet.</td></tr>';
          return;
        }

        json.data.forEach(s => {
          const tr = document.createElement("tr");
          tr.innerHTML = `
            <td><span style="font-family:monospace; font-weight:700;">#${escapeHtml(s.subscriptionId || s._id)}</span></td>
            <td>${escapeHtml(s.userId)}</td>
            <td><strong>${escapeHtml(s.planName)}</strong></td>
            <td>${escapeHtml(s.startDate)} to ${escapeHtml(s.endDate)}</td>
            <td>${escapeHtml(s.preferredSlot)}</td>
            <td><span class="badge badge-live">${escapeHtml(s.status)}</span></td>
          `;
          tbody.appendChild(tr);
        });
      } catch (err) {
        tbody.innerHTML = `<tr><td colspan="6" style="color: var(--rose);">Error: ${escapeHtml(err.message)}</td></tr>`;
      }
    }

    async function loadBanners() {
      const tbody = document.getElementById("banners-tbody");
      tbody.innerHTML = '<tr><td colspan="6" style="text-align:center; padding: 20px;">Fetching banners...</td></tr>';
      try {
        const res = await apiFetch("/v1/admin/banners", { headers: HEADERS });
        const json = await res.json();
        tbody.innerHTML = "";

        (json.data || []).forEach(b => {
          const tr = document.createElement("tr");
          tr.innerHTML = `
            <td>
              <div style="font-weight: 700;">${escapeHtml(b.title)}</div>
              <div style="font-size: 11px; color: var(--muted);">${escapeHtml(b.subtitle || '')}</div>
            </td>
            <td><span class="badge badge-model">${escapeHtml(b.tagText || 'OFFER')}</span></td>
            <td>${escapeHtml(b.actionType)}</td>
            <td>${escapeHtml(b.targetId || 'Home')}</td>
            <td>${b.sortOrder ?? 0}</td>
            <td><span class="badge ${b.isActive ? 'badge-live' : 'badge-draft'}">${b.isActive ? 'Active' : 'Draft'}</span></td>
          `;
          tbody.appendChild(tr);
        });
      } catch (err) {
        tbody.innerHTML = `<tr><td colspan="6" style="color: var(--rose);">Error: ${escapeHtml(err.message)}</td></tr>`;
      }
    }

    /* ── Existing Catalogue & Areas ── */
    async function loadCatalogue() {
      const tbody = document.getElementById("services-tbody");
      tbody.innerHTML = '<tr><td colspan="7" style="text-align:center; padding: 20px;">Fetching catalogue...</td></tr>';
      try {
        const res = await apiFetch("/v1/admin/services", { headers: HEADERS });
        const json = await res.json();
        tbody.innerHTML = "";
        servicesCache = json.data || [];

        servicesCache.forEach(s => {
          const tr = document.createElement("tr");
          const defaultOpt = (s.taskOptions && s.taskOptions[0]) || {};
          const rateInr = Math.round((defaultOpt.unitPaise || s.baseFeePaise || 14900) / 100);
          const isLive = s.isActive && !s.isDraftOnly;

          tr.innerHTML = `
            <td>
              <div style="font-weight: 700; display: flex; align-items: center; gap: 6px;">
                <span>${escapeHtml(s.badgeEmoji || "🧹")}</span>
                <span>${escapeHtml(s.name)}</span>
              </div>
              <div style="font-size: 11px; color: var(--muted); font-family: monospace;">slug: ${escapeHtml(s.slug)}</div>
            </td>
            <td><span class="badge badge-model">${escapeHtml(s.categoryId)}</span></td>
            <td><span class="badge badge-draft">${escapeHtml(s.pricingModel)}</span></td>
            <td><strong>₹${rateInr}</strong> <span style="font-size: 11px; color: var(--muted);">/ ${escapeHtml(s.unitLabel || "task")}</span></td>
            <td style="max-width: 240px; font-size: 12px; color: var(--muted);">${escapeHtml(s.scope || s.description)}</td>
            <td><span class="badge ${isLive ? 'badge-live' : 'badge-draft'}">${isLive ? '● Live' : '○ Draft'}</span></td>
            <td><button class="btn btn-outline" ${act('openEditModal', s.slug)}>Configure</button></td>
          `;
          tbody.appendChild(tr);
        });
      } catch (err) {
        tbody.innerHTML = `<tr><td colspan="7" style="color: var(--rose);">Error: ${escapeHtml(err.message)}</td></tr>`;
      }
    }

    function openEditModal(slug) {
      const s = servicesCache.find(x => x.slug === slug);
      if (!s) return;
      const opt = (s.taskOptions && s.taskOptions[0]) || {};
      const rateInr = Math.round((opt.unitPaise || s.baseFeePaise || 14900) / 100);

      document.getElementById("edit-service-slug").value = s.slug;
      document.getElementById("edit-option-id").value = opt._id || "";
      document.getElementById("modal-service-name").innerText = `Configure: ${s.name}`;
      document.getElementById("edit-name").value = s.name;
      document.getElementById("edit-pricing-model").value = s.pricingModel;
      document.getElementById("edit-rate").value = rateInr;
      document.getElementById("edit-unit-label").value = s.unitLabel || "task";
      document.getElementById("edit-scope").value = s.scope || "";
      document.getElementById("edit-is-live").checked = s.isActive && !s.isDraftOnly;

      document.getElementById("edit-modal").classList.add("open");
    }

    async function saveServiceChanges() {
      const slug = document.getElementById("edit-service-slug").value;
      const optionId = document.getElementById("edit-option-id").value;
      const name = document.getElementById("edit-name").value;
      const pricingModel = document.getElementById("edit-pricing-model").value;
      const rateInr = Number(document.getElementById("edit-rate").value);
      const unitLabel = document.getElementById("edit-unit-label").value;
      const scope = document.getElementById("edit-scope").value;
      const isLive = document.getElementById("edit-is-live").checked;

      try {
        await apiFetch(`/v1/admin/services/${slug}`, {
          method: "PUT",
          headers: HEADERS,
          body: JSON.stringify({
            name,
            pricingModel,
            unitLabel,
            scope,
            isActive: isLive,
            isDraftOnly: !isLive,
            baseFeePaise: Math.round(rateInr * 100),
          }),
        });

        if (optionId) {
          await apiFetch(`/v1/admin/services/${slug}/options/${optionId}`, {
            method: "PUT",
            headers: HEADERS,
            body: JSON.stringify({ unitPaise: Math.round(rateInr * 100) }),
          });
        }

        closeModal("edit-modal");
        showToast(`Updated ${name} price to ₹${rateInr} (${pricingModel})!`);
        await loadCatalogue();
        await loadOverview();
      } catch (err) {
        alert("Failed to save: " + err.message);
      }
    }

    async function loadStatesAndAreas() {
      await Promise.all([loadStates(), loadAreas()]);
    }

    async function loadStates() {
      const container = document.getElementById("states-regions-container");
      try {
        const res = await apiFetch("/v1/admin/service-areas/states", { headers: HEADERS });
        const json = await res.json();
        const states = json.data || [];
        if (states.length === 0) {
          container.innerHTML = '<div style="color: var(--muted); font-size: 13px;">No states configured yet. Add a service area below.</div>';
          return;
        }

        container.innerHTML = "";
        states.forEach(s => {
          const card = document.createElement("div");
          card.style.cssText = "background: var(--bg); border: 1px solid var(--border); border-radius: 8px; padding: 14px;";
          
          let regionsHtml = "";
          (s.regions || []).forEach(r => {
            regionsHtml += `
              <div style="display: flex; justify-content: space-between; align-items: center; padding: 6px 0; border-top: 1px solid var(--border);">
                <div>
                  <span style="font-size: 13px; font-weight: 600;">${escapeHtml(r.region)}</span>
                  <span style="font-size: 11px; color: var(--muted); margin-left: 6px;">(${r.areaCount} areas)</span>
                </div>
                <button class="btn btn-sm ${r.regionActive ? 'btn-primary' : 'btn-outline'}" ${act('toggleRegionActive', encodeURIComponent(r.region), !r.regionActive)}>
                  ${r.regionActive ? 'Active' : 'Disabled'}
                </button>
              </div>
            `;
          });

          card.innerHTML = `
            <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 10px;">
              <div>
                <strong style="font-size: 15px;">${escapeHtml(s.state)}</strong>
                <div style="font-size: 11px; color: var(--muted);">State-wide Switch</div>
              </div>
              <button class="btn btn-sm ${s.stateActive ? 'btn-primary' : 'btn-outline'}" ${act('toggleStateActive', encodeURIComponent(s.state), !s.stateActive)}>
                ${s.stateActive ? 'State Live' : 'State Disabled'}
              </button>
            </div>
            <div style="font-size: 11px; font-weight: 700; color: var(--muted); text-transform: uppercase; margin-bottom: 4px;">Regions in this State</div>
            ${regionsHtml}
          `;
          container.appendChild(card);
        });
      } catch (err) {
        container.innerHTML = `<div style="color: var(--rose);">Error loading states: ${escapeHtml(err.message)}</div>`;
      }
    }

    async function toggleStateActive(encodedState, active) {
      try {
        const res = await apiFetch(`/v1/admin/service-areas/state/${encodedState}`, {
          method: "PATCH",
          headers: HEADERS,
          body: JSON.stringify({ active }),
        });
        const json = await res.json();
        if (json.error) throw new Error(json.error);
        showToast(`State ${decodeURIComponent(encodedState)} set to ${active ? 'Live' : 'Coming Soon'}!`);
        await loadStatesAndAreas();
      } catch (err) {
        alert("Failed to toggle state: " + err.message);
      }
    }

    async function toggleRegionActive(encodedRegion, active) {
      try {
        const res = await apiFetch(`/v1/admin/service-areas/region/${encodedRegion}`, {
          method: "PATCH",
          headers: HEADERS,
          body: JSON.stringify({ active }),
        });
        const json = await res.json();
        if (json.error) throw new Error(json.error);
        showToast(`Region ${decodeURIComponent(encodedRegion)} set to ${active ? 'Live' : 'Coming Soon'}!`);
        await loadStatesAndAreas();
      } catch (err) {
        alert("Failed to toggle region: " + err.message);
      }
    }

    async function loadAreas() {
      const tbody = document.getElementById("areas-tbody");
      tbody.innerHTML = '<tr><td colspan="8" style="text-align:center; padding: 20px;">Fetching areas...</td></tr>';
      try {
        const res = await apiFetch("/v1/admin/service-areas", { headers: HEADERS });
        const json = await res.json();
        tbody.innerHTML = "";

        (json.data || []).forEach(a => {
          const tr = document.createElement("tr");
          const localitiesCount = (a.localities && a.localities.length) || 0;

          const stateActive = a.stateActive !== false;
          const regionActive = a.regionActive !== false;

          tr.innerHTML = `
            <td>
              <div style="font-weight: 700;">${escapeHtml(a.state || 'Default State')}</div>
              <div style="font-size: 12px; color: var(--muted);">${escapeHtml(a.region || 'Default Region')}</div>
            </td>
            <td>
              <div style="font-weight: 700;">${escapeHtml(a.displayName)}</div>
              <div style="font-size: 11px; color: var(--muted); font-family: monospace;">${escapeHtml(a.cityId)}</div>
            </td>
            <td><span class="badge ${stateActive ? 'badge-live' : 'badge-draft'}">${stateActive ? 'Active' : 'Disabled'}</span></td>
            <td><span class="badge ${regionActive ? 'badge-live' : 'badge-draft'}">${regionActive ? 'Active' : 'Disabled'}</span></td>
            <td><span class="badge ${a.isActive ? 'badge-live' : 'badge-draft'}">${a.isActive ? 'Active' : 'Coming Soon'}</span></td>
            <td><span class="badge ${a.isPaused ? 'badge-draft' : 'badge-live'}">${a.isPaused ? 'Paused' : 'Open'}</span></td>
            <td>${localitiesCount > 0 ? localitiesCount + ' configured' : 'Bounding Box'}</td>
            <td>
              <div style="display: flex; gap: 6px;">
                <button class="btn btn-sm ${a.isActive ? 'btn-outline' : 'btn-primary'}" ${act('toggleAreaActive', a.cityId, !a.isActive)}>
                  ${a.isActive ? 'Disable' : 'Enable'}
                </button>
                <button class="btn btn-outline btn-sm" ${act('toggleAreaPause', a.cityId, !a.isPaused)}>
                  ${a.isPaused ? 'Resume' : 'Pause'}
                </button>
                <button class="btn btn-outline btn-sm" style="color: var(--rose);" ${act('deleteArea', a.cityId)}>
                  ✕
                </button>
              </div>
            </td>
          `;
          tbody.appendChild(tr);
        });
      } catch (err) {
        tbody.innerHTML = `<tr><td colspan="8" style="color: var(--rose);">Error: ${escapeHtml(err.message)}</td></tr>`;
      }
    }

    async function toggleAreaActive(cityId, isActive) {
      try {
        await apiFetch(`/v1/admin/service-areas/${cityId}`, {
          method: "PUT",
          headers: HEADERS,
          body: JSON.stringify({ isActive }),
        });
        showToast(`Area ${cityId} market status updated to ${isActive ? 'Active' : 'Coming Soon'}!`);
        await loadStatesAndAreas();
      } catch (err) {
        alert("Failed to toggle area active: " + err.message);
      }
    }

    async function toggleAreaPause(cityId, isPaused) {
      try {
        await apiFetch(`/v1/admin/service-areas/${cityId}`, {
          method: "PUT",
          headers: HEADERS,
          body: JSON.stringify({ isPaused }),
        });
        showToast(`Area ${cityId} bookings ${isPaused ? 'paused' : 'resumed'}!`);
        await loadStatesAndAreas();
      } catch (err) {
        alert("Failed to pause area: " + err.message);
      }
    }

    async function deleteArea(cityId) {
      if (!confirm(`Are you sure you want to delete service area ${cityId}?`)) return;
      try {
        await apiFetch(`/v1/admin/service-areas/${cityId}`, {
          method: "DELETE",
          headers: HEADERS,
        });
        showToast(`Deleted area ${cityId}!`);
        await loadStatesAndAreas();
        await loadOverview();
      } catch (err) {
        alert("Failed to delete area: " + err.message);
      }
    }

    function openAddAreaModal() {
      document.getElementById("add-area-modal").classList.add("open");
    }

    async function saveNewArea() {
      const state = document.getElementById("new-area-state").value.trim();
      const region = document.getElementById("new-area-region").value.trim();
      const displayName = document.getElementById("new-area-name").value.trim();
      const cityId = document.getElementById("new-area-cityid").value.trim().toLowerCase().replace(/[^a-z0-9-]/g, '-');
      const swLat = parseFloat(document.getElementById("new-area-swlat").value);
      const swLng = parseFloat(document.getElementById("new-area-swlng").value);
      const neLat = parseFloat(document.getElementById("new-area-nelat").value);
      const neLng = parseFloat(document.getElementById("new-area-nelng").value);
      const isActive = document.getElementById("new-area-active").checked;

      if (!state || !region || !displayName || !cityId || isNaN(swLat) || isNaN(swLng) || isNaN(neLat) || isNaN(neLng)) {
        return alert("Please fill in State, Region, City Name, City ID, and all 4 GPS bounding box coordinates.");
      }

      try {
        const res = await apiFetch("/v1/admin/service-areas", {
          method: "POST",
          headers: HEADERS,
          body: JSON.stringify({
            state,
            region,
            displayName,
            cityId,
            isActive,
            isPaused: false,
            boundingBox: { swLat, swLng, neLat, neLng },
          }),
        });
        const json = await res.json();
        if (json.error) throw new Error(json.error);

        closeModal("add-area-modal");
        showToast(`Created service area ${displayName} successfully!`);
        await loadStatesAndAreas();
        await loadOverview();
      } catch (err) {
        alert("Failed to create service area: " + err.message);
      }
    }

    async function loadBundles() {
      const tbody = document.getElementById("bundles-tbody");
      tbody.innerHTML = '<tr><td colspan="6" style="text-align:center; padding: 20px;">Fetching bundles...</td></tr>';
      try {
        const res = await apiFetch("/v1/admin/bundles", { headers: HEADERS });
        const json = await res.json();
        tbody.innerHTML = "";

        (json.data || []).forEach(b => {
          const tr = document.createElement("tr");
          const serviceNames = (b.serviceIds || []).map(s => escapeHtml(s)).join(", ");
          tr.innerHTML = `
            <td><strong>${escapeHtml(b.name)}</strong><div style="font-size: 12px; color: var(--muted);">${escapeHtml(b.description)}</div></td>
            <td><span style="font-size: 12px;">${serviceNames}</span></td>
            <td><strong>₹${Math.round((b.pricePaise || 24900) / 100)}</strong></td>
            <td><span class="badge badge-model">${escapeHtml(b.badgeText || 'Save Offer')}</span></td>
            <td><span class="badge ${b.isActive ? 'badge-live' : 'badge-draft'}">${b.isActive ? '● Live' : '○ Inactive'}</span></td>
            <td>
              <button class="btn btn-outline btn-sm" ${act('toggleBundleActive', b._id, !b.isActive)}>
                ${b.isActive ? 'Deactivate' : 'Activate'}
              </button>
            </td>
          `;
          tbody.appendChild(tr);
        });
      } catch (err) {
        tbody.innerHTML = `<tr><td colspan="6" style="color: var(--rose);">Error: ${escapeHtml(err.message)}</td></tr>`;
      }
    }

    async function toggleBundleActive(bundleId, isActive) {
      try {
        await apiFetch(`/v1/admin/bundles/${encodeURIComponent(bundleId)}`, {
          method: "PUT",
          headers: HEADERS,
          body: JSON.stringify({ isActive }),
        });
        showToast(`Bundle ${isActive ? "activated" : "deactivated"}.`);
      } catch (err) {
        alert("Failed to update bundle: " + err.message);
      }
      loadBundles();
    }

    async function loadAuditLogs() {
      const tbody = document.getElementById("audit-tbody");
      tbody.innerHTML = '<tr><td colspan="5" style="text-align:center; padding: 20px;">Fetching logs...</td></tr>';
      try {
        const res = await apiFetch("/v1/admin/audit-logs", { headers: HEADERS });
        const json = await res.json();
        tbody.innerHTML = "";

        (json.data || []).forEach(l => {
          const tr = document.createElement("tr");
          const date = new Date(l.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
          tr.innerHTML = `
            <td style="font-size: 11px; color: var(--muted);">${escapeHtml(date)}</td>
            <td><span class="badge badge-model">${escapeHtml(l.action)}</span></td>
            <td><strong>${escapeHtml(l.entityType)}</strong>: ${escapeHtml(l.entityId)}</td>
            <td style="font-size: 11px; font-family: monospace;">${escapeHtml(l.adminEmail || l.adminUid)}</td>
            <td style="font-size: 11px; color: var(--muted);">${escapeHtml(JSON.stringify(l.after || l.details || {}))}</td>
          `;
          tbody.appendChild(tr);
        });
      } catch (err) {
        tbody.innerHTML = `<tr><td colspan="5" style="color: var(--rose);">Error: ${escapeHtml(err.message)}</td></tr>`;
      }
    }

    /* ── Support & Reviews ── */
    let currentTicketFilter = "ALL";

    function filterTickets(status, el) {
      currentTicketFilter = status;
      document.querySelectorAll("#tab-support .filter-pill").forEach(p => p.classList.remove("active"));
      el.classList.add("active");
      loadSupportTickets(status);
    }

    async function loadSupportTickets(statusFilter) {
      const tbody = document.getElementById("tickets-tbody");
      tbody.innerHTML = '<tr><td colspan="8" style="text-align:center; padding: 24px; color: var(--muted);">Loading tickets...</td></tr>';
      const status = statusFilter ?? currentTicketFilter;
      const url = status && status !== "ALL" ? `/v1/admin/support/tickets?status=${status}` : "/v1/admin/support/tickets";

      try {
        const res = await apiFetch(url, { headers: HEADERS });
        const json = await res.json();
        tbody.innerHTML = "";

        if (!json.data || json.data.length === 0) {
          tbody.innerHTML = '<tr><td colspan="8" style="text-align:center; padding: 24px; color: var(--muted);">No support tickets found for this filter.</td></tr>';
          return;
        }

        json.data.forEach(t => {
          const tr = document.createElement("tr");
          let priorityBadge = "badge-gray";
          if (t.priority === "URGENT") priorityBadge = "badge-rose";
          else if (t.priority === "HIGH") priorityBadge = "badge-amber";
          else if (t.priority === "MEDIUM") priorityBadge = "badge-blue";

          let statusBadge = "badge-amber";
          if (t.status === "RESOLVED") statusBadge = "badge-green";
          else if (t.status === "IN_PROGRESS") statusBadge = "badge-blue";
          else if (t.status === "CLOSED") statusBadge = "badge-gray";

          const date = new Date(t.createdAt).toLocaleDateString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

          const linkedBookingHtml = t.linkedBooking
            ? `<br><span style="font-size: 11px; color: var(--brand); font-weight: 600;">Booking #${escapeHtml(t.linkedBooking.bookingId)} (${escapeHtml(t.linkedBooking.status)} • ₹${Math.round((t.linkedBooking.totalPaise || 0) / 100)})</span>`
            : (t.bookingId ? `<br><span style="font-size: 11px; color: var(--muted);">Ref: #${escapeHtml(t.bookingId)}</span>` : "");

          tr.innerHTML = `
            <td><strong>#${escapeHtml(t.ticketId)}</strong>${linkedBookingHtml}</td>
            <td><strong>${escapeHtml(t.customerName || "Customer")}</strong><br><span style="font-size: 11px; color: var(--muted);">${escapeHtml(t.customerPhone || t.customerUid)}</span></td>
            <td><span class="badge badge-model">${escapeHtml(t.category)}</span></td>
            <td><strong>${escapeHtml(t.subject)}</strong><br><span style="font-size: 12px; color: var(--muted);">${escapeHtml(t.description)}</span>${t.resolutionNote ? `<br><span style="font-size: 11px; color: var(--teal); font-weight: 600;">Note: ${escapeHtml(t.resolutionNote)}</span>` : ""}</td>
            <td><span class="badge ${priorityBadge}">${escapeHtml(t.priority)}</span></td>
            <td><span class="badge ${statusBadge}">${escapeHtml(t.status)}</span></td>
            <td style="font-size: 11px; color: var(--muted);">${date}</td>
            <td>
              <button class="btn btn-outline" style="padding: 4px 8px; font-size: 11px;" ${act('openResolveTicketModal', t.ticketId, t.status, t.resolutionNote || '', t.bookingId || '')}>Triage</button>
            </td>
          `;
          tbody.appendChild(tr);
        });
      } catch (err) {
        tbody.innerHTML = `<tr><td colspan="8" style="color: var(--rose);">Error loading tickets: ${escapeHtml(err.message)}</td></tr>`;
      }
    }

    function openResolveTicketModal(ticketId, status, note, bookingId) {
      document.getElementById("resolve-ticket-id").value = ticketId;
      document.getElementById("resolve-ticket-status").value = status || "IN_PROGRESS";
      document.getElementById("resolve-ticket-note").value = note || "";
      document.getElementById("resolve-ticket-booking-id").value = bookingId || "";

      const bookingBox = document.getElementById("resolve-ticket-booking-box");
      const bookingLabel = document.getElementById("resolve-ticket-booking-label");
      if (bookingId) {
        bookingBox.style.display = "block";
        bookingLabel.innerText = "#" + bookingId;
      } else {
        bookingBox.style.display = "none";
      }

      document.getElementById("resolve-ticket-modal").classList.add("open");
    }

    async function issueRefundForLinkedTicketBooking() {
      const bookingId = document.getElementById("resolve-ticket-booking-id").value;
      if (!bookingId) return;
      const success = await executeAdminRefund(bookingId);
      if (success) {
        const noteEl = document.getElementById("resolve-ticket-note");
        noteEl.value = (noteEl.value ? noteEl.value + " | " : "") + `Full refund processed for linked booking #${bookingId}`;
        document.getElementById("resolve-ticket-status").value = "RESOLVED";
      }
    }

    async function executeResolveTicket() {
      const ticketId = document.getElementById("resolve-ticket-id").value;
      const status = document.getElementById("resolve-ticket-status").value;
      const resolutionNote = document.getElementById("resolve-ticket-note").value;

      try {
        const res = await apiFetch(`/v1/admin/support/tickets/${ticketId}/status`, {
          method: "POST",
          headers: HEADERS,
          body: JSON.stringify({ status, resolutionNote })
        });
        const json = await res.json();
        if (json.error) throw new Error(json.error);
        showToast(`Ticket #${ticketId} status updated to ${status}`);
        closeModal("resolve-ticket-modal");
        loadSupportTickets();
      } catch (err) {
        alert("Failed to update ticket: " + err.message);
      }
    }

    async function loadCustomerReviews() {
      const tbody = document.getElementById("reviews-tbody");
      tbody.innerHTML = '<tr><td colspan="6" style="text-align:center; padding: 24px; color: var(--muted);">Loading reviews...</td></tr>';

      try {
        const res = await apiFetch("/v1/admin/reviews", { headers: HEADERS });
        const json = await res.json();
        tbody.innerHTML = "";

        if (!json.data || json.data.length === 0) {
          tbody.innerHTML = '<tr><td colspan="6" style="text-align:center; padding: 24px; color: var(--muted);">No customer reviews submitted yet.</td></tr>';
          return;
        }

        json.data.forEach(r => {
          const tr = document.createElement("tr");
          const safeRating = Math.max(0, Math.min(5, Math.round(r.rating || 0)));
          const stars = "★".repeat(safeRating) + "☆".repeat(5 - safeRating);
          const date = new Date(r.createdAt).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' });
          const issueTags = (r.issueCategories && r.issueCategories.length > 0)
            ? r.issueCategories.map(c => `<span class="badge badge-amber" style="margin-right: 4px;">${escapeHtml(c)}</span>`).join("")
            : '<span style="color: var(--muted); font-size: 11px;">None</span>';

          tr.innerHTML = `
            <td><strong>#${escapeHtml(r.bookingId)}</strong></td>
            <td style="font-size: 11px; font-family: monospace;">${escapeHtml(r.customerUid)}</td>
            <td><strong style="color: #F59E0B; font-size: 14px;">${stars}</strong> <span style="font-size: 12px; font-weight: 600;">(${safeRating}/5)</span></td>
            <td>${r.text ? `"${escapeHtml(r.text)}"` : '<span style="color: var(--muted); font-style: italic;">No written text</span>'}</td>
            <td>${issueTags}</td>
            <td style="font-size: 11px; color: var(--muted);">${escapeHtml(date)}</td>
          `;
          tbody.appendChild(tr);
        });
      } catch (err) {
        tbody.innerHTML = `<tr><td colspan="6" style="color: var(--rose);">Error loading reviews: ${escapeHtml(err.message)}</td></tr>`;
      }
    }

    /* ── Finance & Payments Operations (TSK-064) ── */
    let currentPaymentFilter = "ALL";
    function filterPayments(status, btn) {
      document.querySelectorAll("#tab-finance .filter-pill").forEach(p => p.classList.remove("active"));
      btn.classList.add("active");
      currentPaymentFilter = status;
      loadPayments(status);
    }

    async function loadFinanceSummary() {
      try {
        const res = await apiFetch("/v1/admin/finance/summary", { headers: HEADERS });
        const json = await res.json();
        if (json.data) {
          const { grossCapturedPaise, capturedCount, refundedPaise, refundedCount, netRevenuePaise } = json.data;
          document.getElementById("finance-gross-volume").innerText = "₹" + ((grossCapturedPaise || 0) / 100).toLocaleString('en-IN', { minimumFractionDigits: 2 });
          document.getElementById("finance-captured-count").innerText = (capturedCount || 0) + " payments";
          document.getElementById("finance-total-refunds").innerText = "₹" + ((refundedPaise || 0) / 100).toLocaleString('en-IN', { minimumFractionDigits: 2 });
          document.getElementById("finance-refunded-count").innerText = (refundedCount || 0) + " refunds";
          document.getElementById("finance-net-revenue").innerText = "₹" + ((netRevenuePaise || 0) / 100).toLocaleString('en-IN', { minimumFractionDigits: 2 });
        }
      } catch (err) {
        console.error("Failed to load finance summary:", err);
      }
    }

    async function loadPayments(statusFilter) {
      const tbody = document.getElementById("payments-tbody");
      tbody.innerHTML = '<tr><td colspan="9" style="text-align:center; padding: 24px; color: var(--muted);">Loading payment transactions...</td></tr>';
      const status = statusFilter ?? currentPaymentFilter;
      const url = status && status !== "ALL" ? `/v1/admin/payments?status=${status}&limit=50` : "/v1/admin/payments?limit=50";

      try {
        const res = await apiFetch(url, { headers: HEADERS });
        const json = await res.json();
        tbody.innerHTML = "";

        if (!json.data || json.data.length === 0) {
          tbody.innerHTML = '<tr><td colspan="9" style="text-align:center; padding: 24px; color: var(--muted);">No payment records found for this filter.</td></tr>';
          return;
        }

        json.data.forEach(p => {
          const tr = document.createElement("tr");
          let statusBadge = "badge-amber";
          if (p.status === "CAPTURED") statusBadge = "badge-live";
          else if (p.status === "REFUNDED") statusBadge = "badge-rose";
          else if (p.status === "FAILED") statusBadge = "badge-off";

          const amountFormatted = "₹" + ((p.amountPaise || 0) / 100).toLocaleString('en-IN', { minimumFractionDigits: 2 });
          const dateFormatted = new Date(p.createdAt).toLocaleDateString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

          const refundBtn = p.status === "CAPTURED"
            ? `<button class="btn btn-danger btn-sm" ${act('executeAdminRefund', p.bookingId)}>Refund</button>`
            : `<span style="color: var(--muted); font-size: 11px;">${p.status === "REFUNDED" ? "Refunded" : "-"}</span>`;

          tr.innerHTML = `
            <td><strong>#${escapeHtml(p.bookingId)}</strong></td>
            <td><span style="font-size: 11px; font-family: monospace;">${escapeHtml(p.customerUid)}</span></td>
            <td style="font-size: 11px; font-family: monospace;">${escapeHtml(p.providerPaymentId || p._id || "-")}</td>
            <td style="font-size: 11px; font-family: monospace;">${escapeHtml(p.gatewayPaymentId || p.providerOrderId || "-")}</td>
            <td><strong>${amountFormatted}</strong></td>
            <td><span class="badge badge-model">${escapeHtml(p.method || "card/upi")}</span></td>
            <td><span class="badge ${statusBadge}">${escapeHtml(p.status)}</span></td>
            <td style="font-size: 11px; color: var(--muted);">${dateFormatted}</td>
            <td>${refundBtn}</td>
          `;
          tbody.appendChild(tr);
        });
      } catch (err) {
        tbody.innerHTML = `<tr><td colspan="9" style="color: var(--rose);">Error loading payments: ${escapeHtml(err.message)}</td></tr>`;
      }
    }

    async function executeAdminRefund(bookingId) {
      if (!bookingId) return false;
      if (!confirm(`Are you sure you want to issue a full refund for booking #${bookingId}? This will trigger an automatic refund on Razorpay and mark the booking/payment as REFUNDED.`)) {
        return false;
      }
      const reason = prompt("Enter refund reason:", "Customer Support resolution") || "Customer Support resolution";

      try {
        const res = await apiFetch(`/v1/admin/payments/${bookingId}/refund`, {
          method: "POST",
          headers: HEADERS,
          body: JSON.stringify({ reason }),
        });
        const json = await res.json();
        if (res.status === 409) {
          alert("Cannot refund: " + (json.error || "No captured payment found to refund."));
          return false;
        }
        if (!res.ok) {
          throw new Error(json.error || "Refund request failed.");
        }
        showToast(`Refund processed successfully for booking #${bookingId}! (Refund ID: ${json.data.refundId})`);
        loadFinanceSummary();
        loadPayments();
        return true;
      } catch (err) {
        alert("Refund failed: " + err.message);
        return false;
      }
    }

    /* ── Specialist Payouts Ledger & Settlement (TSK-065) ── */
    let currentPayoutStatusFilter = 'ALL';

    function filterPayouts(status, btn) {
      document.querySelectorAll("#tab-finance .filter-bar button").forEach(p => p.classList.remove("active"));
      if (btn) btn.classList.add("active");
      currentPayoutStatusFilter = status;
      loadPayouts(status);
    }

    async function loadPayouts(statusFilter) {
      const tbody = document.getElementById("payouts-tbody");
      if (!tbody) return;
      tbody.innerHTML = '<tr><td colspan="10" style="text-align:center; padding: 24px; color: var(--muted);">Loading specialist payouts...</td></tr>';
      const status = statusFilter ?? currentPayoutStatusFilter;
      let url = `/v1/admin/payouts?limit=50`;
      if (status && status !== 'ALL') {
        url += `&status=${encodeURIComponent(status)}`;
      }
      try {
        const res = await apiFetch(url, { headers: HEADERS });
        const json = await res.json();
        tbody.innerHTML = "";
        const payouts = json.data || [];

        if (payouts.length === 0) {
          tbody.innerHTML = '<tr><td colspan="10" style="text-align:center; padding: 24px; color: var(--muted);">No payout records found for this filter.</td></tr>';
          return;
        }

        payouts.forEach(po => {
          const tr = document.createElement("tr");
          const grossInr = ((po.grossAmountPaise || 0) / 100).toFixed(2);
          const tdsInr = ((po.tdsPaise || 0) / 100).toFixed(2);
          const netInr = ((po.netAmountPaise || 0) / 100).toFixed(2);
          const isPaid = po.status === "PAID";
          const statusBadge = isPaid ? "badge-live" : "badge-amber";

          const bankInfo = po.bankDetails 
            ? `${escapeHtml(po.bankDetails.bankName || 'Bank')} (A/C: ...${escapeHtml(po.bankDetails.accountNumberMasked || po.bankDetails.maskedAccountNumber || 'XXXX')})<br><span style="font-size:11px;color:var(--muted);font-family:monospace;">IFSC: ${escapeHtml(po.bankDetails.ifsc || '-')}</span>`
            : `<span style="color:var(--muted);">No bank KYC</span>`;

          const settleAction = isPaid
            ? `<span style="color: var(--emerald); font-size: 12px; font-weight: 600;">✓ Settled</span>`
            : `<button class="btn btn-primary btn-sm" ${act('openSettlePayoutModal', po.payoutId, po.partnerName || po.partnerUid || '', po.bankDetails?.bankName || 'Bank', po.bankDetails?.ifsc || '-', netInr)}>Settle Bank UTR</button>`;

          tr.innerHTML = `
            <td><strong style="font-family: monospace;">#${escapeHtml(po.payoutId)}</strong></td>
            <td>
              <div><strong>${escapeHtml(po.partnerName || po.partnerUid)}</strong></div>
              <div style="font-size: 11px; color: var(--muted); font-family: monospace;">${escapeHtml(po.partnerUid)}</div>
            </td>
            <td style="text-align: center;"><strong>${(po.bookingIds || []).length}</strong></td>
            <td>₹${grossInr}</td>
            <td style="color: var(--rose);">₹${tdsInr}</td>
            <td><strong style="color: var(--emerald);">₹${netInr}</strong></td>
            <td style="font-size: 12px;">${bankInfo}</td>
            <td><span class="badge ${statusBadge}">${escapeHtml(po.status)}</span></td>
            <td style="font-family: monospace; font-size: 11px;">${escapeHtml(po.settlementRef || '-')}</td>
            <td>${settleAction}</td>
          `;
          tbody.appendChild(tr);
        });
      } catch (err) {
        tbody.innerHTML = `<tr><td colspan="10" style="color: var(--rose);">Error loading payouts: ${escapeHtml(err.message)}</td></tr>`;
      }
    }

    async function generatePayoutsBatch() {
      if (!confirm("Generate payouts for all eligible completed bookings without prior payouts? This calculates 80% specialist earnings with 1% TDS.")) return;
      try {
        const res = await apiFetch("/v1/admin/payouts/generate", {
          method: "POST",
          headers: HEADERS,
        });
        const json = await res.json();
        if (!res.ok) throw new Error(json.error || "Batch generation failed");
        showToast(`Generated ${json.count || 0} specialist payouts (Total: ₹${Math.round((json.totalNetPaise || 0) / 100)})`);
        loadPayouts();
        loadOverview();
      } catch (err) {
        alert("Failed to generate payouts: " + err.message);
      }
    }

    function openSettlePayoutModal(payoutId, partnerName, bank, ifsc, netAmount) {
      document.getElementById("settle-payout-id").value = payoutId;
      document.getElementById("settle-payout-partner-label").innerText = partnerName;
      document.getElementById("settle-payout-bank-label").innerText = `Bank: ${bank} • IFSC: ${ifsc}`;
      document.getElementById("settle-payout-amount-label").innerText = `₹${netAmount}`;
      document.getElementById("settle-payout-utr-input").value = "";
      document.getElementById("settle-payout-modal").classList.add("open");
    }

    async function confirmSettlePayout() {
      const payoutId = document.getElementById("settle-payout-id").value;
      const utr = document.getElementById("settle-payout-utr-input").value.trim();
      if (!utr) return alert("Please enter the bank UTR reference number.");

      try {
        const res = await apiFetch(`/v1/admin/payouts/${payoutId}/settle`, {
          method: "POST",
          headers: HEADERS,
          body: JSON.stringify({ settlementRef: utr }),
        });
        const json = await res.json();
        if (!res.ok) throw new Error(json.error || "Failed to settle payout");
        closeModal("settle-payout-modal");
        showToast(`Payout #${payoutId} settled with UTR: ${utr}!`);
        loadPayouts();
        loadOverview();
      } catch (err) {
        alert("Settlement error: " + err.message);
      }
    }

    /* ── Partner KYC Console (TSK-064) ── */
    async function openPartnerKycModal(uid) {
      const modal = document.getElementById("partner-kyc-modal");
      const modalBody = document.getElementById("kyc-modal-body");
      const modalTitle = document.getElementById("kyc-modal-partner-name");
      const modalSub = document.getElementById("kyc-modal-partner-sub");

      modalTitle.innerText = "Partner KYC Dossier";
      modalSub.innerText = "UID: " + uid;
      modalBody.innerHTML = '<div style="text-align: center; padding: 24px; color: var(--muted);">Loading KYC record...</div>';
      modal.classList.add("open");

      try {
        const res = await apiFetch(`/v1/admin/partners/${uid}/kyc`, { headers: HEADERS });
        const json = await res.json();
        if (!res.ok || !json.data) {
          throw new Error(json.error || "Failed to load partner KYC dossier.");
        }

        const { partner, kyc } = json.data;
        const p = partner || {};
        const k = kyc || {};
        const bank = k.bankAccount || {};
        const docs = k.documents || [];
        const bg = k.backgroundCheck || {};

        modalTitle.innerText = `${p.fullName || 'Partner'} — KYC Dossier`;
        modalSub.innerText = `UID: ${p.uid} | Phone: ${p.phone || '-'} | Service: ${p.primaryService || '-'}`;

        const isApproved = p.verificationStatus === "APPROVED";
        const statusBadgeClass = isApproved ? 'badge-live' : (p.verificationStatus === 'SUSPENDED' ? 'badge-rose' : 'badge-draft');

        const allowedTransitionsMap = {
          DRAFT: ["UNDER_REVIEW", "SUBMITTED"],
          SUBMITTED: ["UNDER_REVIEW", "APPROVED", "REJECTED", "ADDITIONAL_INFO_REQUIRED"],
          UNDER_REVIEW: ["APPROVED", "REJECTED", "ADDITIONAL_INFO_REQUIRED"],
          ADDITIONAL_INFO_REQUIRED: ["SUBMITTED", "UNDER_REVIEW"],
          APPROVED: ["SUSPENDED"],
          SUSPENDED: ["APPROVED"],
          REJECTED: [],
        };
        const validNextStates = allowedTransitionsMap[p.verificationStatus] || [];
        let transitionOptions = validNextStates.map(s => `<option value="${escapeHtml(s)}">${escapeHtml(s)}</option>`).join("");
        if (!transitionOptions) {
          transitionOptions = `<option value="">No transitions allowed (${escapeHtml(p.verificationStatus)})</option>`;
        }

        let docsHtml = "";
        if (docs.length === 0) {
          docsHtml = '<div style="color: var(--muted); font-size: 12px; font-style: italic;">No identity documents submitted yet.</div>';
        } else {
          docsHtml = `
            <table style="width: 100%; margin-top: 8px;">
              <thead>
                <tr>
                  <th style="padding: 6px 10px;">Type</th>
                  <th style="padding: 6px 10px;">Number</th>
                  <th style="padding: 6px 10px;">Link</th>
                  <th style="padding: 6px 10px;">Status</th>
                  <th style="padding: 6px 10px;">Actions</th>
                </tr>
              </thead>
              <tbody>
                ${docs.map(d => `
                  <tr>
                    <td style="padding: 8px 10px;"><span class="badge badge-model">${escapeHtml(d.documentType)}</span></td>
                    <td style="padding: 8px 10px; font-family: monospace;">${escapeHtml(d.documentNumber)}</td>
                    <td style="padding: 8px 10px;"><a href="${safeUrl(d.documentUrl)}" target="_blank" rel="noopener noreferrer" style="color: var(--brand); font-weight: 600;">View ↗</a></td>
                    <td style="padding: 8px 10px;"><span class="badge ${d.verificationStatus === 'VERIFIED' ? 'badge-live' : (d.verificationStatus === 'REJECTED' ? 'badge-rose' : 'badge-draft')}">${escapeHtml(d.verificationStatus)}</span></td>
                    <td style="padding: 8px 10px;">
                      <button class="btn btn-sm btn-primary" ${act('verifyPartnerDoc', p.uid, d.documentType, 'VERIFIED')} style="padding: 2px 6px; font-size: 10px;">Verify</button>
                      <button class="btn btn-sm btn-danger" ${act('verifyPartnerDoc', p.uid, d.documentType, 'REJECTED')} style="padding: 2px 6px; font-size: 10px;">Reject</button>
                    </td>
                  </tr>
                `).join("")}
              </tbody>
            </table>
          `;
        }

        modalBody.innerHTML = `
          <!-- Lifecycle Status Card -->
          <div style="background: #F8FAFC; border: 1px solid var(--line); border-radius: 10px; padding: 14px; margin-bottom: 16px;">
            <div style="display: flex; justify-content: space-between; align-items: center;">
              <div>
                <div style="font-size: 11px; text-transform: uppercase; color: var(--muted); font-weight: 700;">Account Lifecycle Status</div>
                <div style="font-size: 16px; font-weight: 800; margin-top: 2px;">
                  <span class="badge ${statusBadgeClass}" style="font-size: 13px; padding: 4px 10px;">${escapeHtml(p.verificationStatus || 'DRAFT')}</span>
                </div>
              </div>
              <div>
                <div style="font-size: 11px; color: var(--muted);">Onboarding Step</div>
                <div style="font-size: 12px; font-weight: 600;">${escapeHtml(k.onboardingStep || 'PROFILE_DETAILS')}</div>
              </div>
            </div>
          </div>

          <!-- Bank Details Box -->
          <div style="border: 1px solid var(--line); border-radius: 10px; padding: 14px; margin-bottom: 16px;">
            <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 10px;">
              <div style="font-weight: 700;">Bank Account Details (Payouts)</div>
              <span class="badge ${bank.verificationStatus === 'VERIFIED' ? 'badge-live' : (bank.verificationStatus === 'REJECTED' ? 'badge-rose' : 'badge-draft')}">${escapeHtml(bank.verificationStatus || 'NOT_SUBMITTED')}</span>
            </div>
            <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 8px; font-size: 13px;">
              <div><span style="color: var(--muted);">Account:</span> <strong>${escapeHtml(bank.maskedAccountNumber || 'Not provided')}</strong></div>
              <div><span style="color: var(--muted);">IFSC:</span> <strong style="font-family: monospace;">${escapeHtml(bank.ifscCode || '-')}</strong></div>
              <div><span style="color: var(--muted);">Holder:</span> ${escapeHtml(bank.accountHolderName || '-')}</div>
              <div><span style="color: var(--muted);">Bank:</span> ${escapeHtml(bank.bankName || '-')} ${bank.branchName ? `(${escapeHtml(bank.branchName)})` : ''}</div>
            </div>
            <div style="margin-top: 12px; display: flex; gap: 8px;">
              <button class="btn btn-sm btn-primary" ${act('verifyPartnerBank', p.uid, 'VERIFIED')}>Verify Bank Account</button>
              <button class="btn btn-sm btn-danger" ${act('verifyPartnerBank', p.uid, 'REJECTED')}>Reject Bank Account</button>
            </div>
          </div>

          <!-- Identity Documents Box -->
          <div style="border: 1px solid var(--line); border-radius: 10px; padding: 14px; margin-bottom: 16px;">
            <div style="font-weight: 700; margin-bottom: 6px;">Submitted Identity Documents</div>
            ${docsHtml}
          </div>

          <!-- Background Verification Box -->
          <div style="border: 1px solid var(--line); border-radius: 10px; padding: 14px; margin-bottom: 16px;">
            <div style="font-weight: 700; margin-bottom: 8px;">Police & Background Verification</div>
            <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 8px; font-size: 13px;">
              <div><span style="color: var(--muted);">BG Status:</span> <span class="badge ${bg.status === 'CLEARED' ? 'badge-live' : 'badge-draft'}">${escapeHtml(bg.status || 'NOT_SUBMITTED')}</span></div>
              <div><span style="color: var(--muted);">Police Check:</span> <span class="badge ${bg.policeVerificationStatus === 'CLEARED' ? 'badge-live' : 'badge-draft'}">${escapeHtml(bg.policeVerificationStatus || 'NOT_SUBMITTED')}</span></div>
              <div><span style="color: var(--muted);">Agency:</span> ${escapeHtml(bg.agencyName || 'In-House Verifier')}</div>
              <div><span style="color: var(--muted);">Report:</span> ${bg.reportUrl ? `<a href="${safeUrl(bg.reportUrl)}" target="_blank" rel="noopener noreferrer" style="color: var(--brand); font-weight: 600;">View Report ↗</a>` : 'None'}</div>
            </div>
          </div>

          <!-- Lifecycle Transition Console -->
          <div style="background: #F8FAFC; border: 1px solid var(--line); border-radius: 10px; padding: 14px;">
            <div style="font-weight: 700; margin-bottom: 8px;">Execute Lifecycle State Machine Transition</div>
            <div style="display: flex; gap: 8px; align-items: center; margin-bottom: 8px;">
              <select id="kyc-transition-select" class="form-select" style="flex: 1;">
                ${transitionOptions}
              </select>
              <button class="btn btn-primary" ${act('updatePartnerLifecycleStatus', p.uid)} ${validNextStates.length === 0 ? 'disabled' : ''}>
                Update Status
              </button>
            </div>
            <input type="text" id="kyc-transition-note" class="form-input" placeholder="Optional audit remark (e.g. KYC approved after document check)">
          </div>
        `;
      } catch (err) {
        modalBody.innerHTML = `<div style="color: var(--rose); padding: 16px;">Error loading dossier: ${escapeHtml(err.message)}</div>`;
      }
    }

    async function verifyPartnerDoc(uid, docType, status) {
      try {
        const res = await apiFetch(`/v1/admin/partners/${uid}/kyc/verify-document`, {
          method: "POST",
          headers: HEADERS,
          body: JSON.stringify({ documentType: docType, status, notes: `Admin marked ${docType} as ${status}` }),
        });
        const json = await res.json();
        if (!res.ok) throw new Error(json.error || "Failed to update document.");
        showToast(`Document ${docType} marked as ${status}`);
        openPartnerKycModal(uid);
      } catch (err) {
        alert("Document verification failed: " + err.message);
      }
    }

    async function verifyPartnerBank(uid, status) {
      try {
        const res = await apiFetch(`/v1/admin/partners/${uid}/kyc/verify-bank`, {
          method: "POST",
          headers: HEADERS,
          body: JSON.stringify({ status, notes: `Admin marked bank account as ${status}` }),
        });
        const json = await res.json();
        if (!res.ok) throw new Error(json.error || "Failed to update bank account.");
        showToast(`Bank account marked as ${status}`);
        openPartnerKycModal(uid);
      } catch (err) {
        alert("Bank verification failed: " + err.message);
      }
    }

    async function updatePartnerLifecycleStatus(uid) {
      const select = document.getElementById("kyc-transition-select");
      const noteInput = document.getElementById("kyc-transition-note");
      const targetStatus = select ? select.value : "";
      const notes = noteInput ? noteInput.value.trim() : "";

      if (!targetStatus) {
        return alert("Please select a target verification status.");
      }

      try {
        const res = await apiFetch(`/v1/admin/partners/${uid}/verification-status`, {
          method: "POST",
          headers: HEADERS,
          body: JSON.stringify({ status: targetStatus, notes }),
        });
        const json = await res.json();
        if (!res.ok) {
          throw new Error(json.error || "Failed to update status.");
        }
        showToast(`Partner status transitioned to ${targetStatus}!`);
        loadPartners();
        loadOverview();
        openPartnerKycModal(uid);
      } catch (err) {
        alert("Status transition failed: " + err.message);
      }
    }


    // ── Event delegation & action allowlist ──────────────────────────────────
    // Each entry receives (element, ...args). Args come from data-arg (single string) or
    // data-args (JSON array produced by act()). Unknown actions are refused and logged.
    const ACTIONS = Object.freeze({
      switchTab: (el, tab) => switchTab(tab, el),
      closeModal: (_el, id) => closeModal(id),
      // Refresh controls
      loadCatalogue: () => loadCatalogue(),
      refreshBookings: () => { loadBookings(); loadDispatchOverview(); },
      loadPartners: () => loadPartners(),
      loadCoupons: () => loadCoupons(),
      loadBanners: () => loadBanners(),
      loadPromotionalEligibility: () => loadPromotionalEligibility(),
      loadDeviceSessions: () => loadDeviceSessions(),
      loadPlans: () => loadPlans(),
      loadSubscriptions: () => loadSubscriptions(),
      loadStatesAndAreas: () => loadStatesAndAreas(),
      loadAreas: () => loadAreas(),
      loadBundles: () => loadBundles(),
      loadAuditLogs: () => loadAuditLogs(),
      loadSupportTickets: () => loadSupportTickets(),
      loadCustomerReviews: () => loadCustomerReviews(),
      refreshFinance: () => { loadFinanceSummary(); loadPayments(); },
      loadPayouts: () => loadPayouts(),
      // Filters
      filterBookings: (el, status) => filterBookings(status, el),
      filterPartners: (el, duty) => filterPartners(duty, el),
      filterPartnersStatus: (el, status) => filterPartnersStatus(status, el),
      filterDeviceSessions: (el, status) => filterDeviceSessions(status, el),
      filterTickets: (el, status) => filterTickets(status, el),
      filterPayments: (el, status) => filterPayments(status, el),
      filterPayouts: (el, status) => filterPayouts(status, el),
      // Modals & mutations
      openEditModal: (_el, slug) => openEditModal(slug),
      saveServiceChanges: () => saveServiceChanges(),
      openBookingDossier: (_el, id) => openBookingDossier(id),
      executeAutoDispatch: (_el, id) => executeAutoDispatch(id),
      openStatusModal: (_el, id, status) => openStatusModal(id, status),
      executeStatusChange: () => executeStatusChange(),
      executeDispatch: () => executeDispatch(),
      executeAutoDispatchFromDossier: () => executeAutoDispatchFromDossier(),
      openDispatchModalFromDossier: () => openDispatchModalFromDossier(),
      executeUnassignFromDossier: () => executeUnassignFromDossier(),
      executeRefundFromDossier: () => executeRefundFromDossier(),
      openAddPartnerModal: () => openAddPartnerModal(),
      saveNewPartner: () => saveNewPartner(),
      openPartnerKycModal: (_el, uid) => openPartnerKycModal(uid),
      togglePartnerVerify: (_el, uid, status) => togglePartnerVerify(uid, status),
      verifyPartnerDoc: (_el, uid, type, status) => verifyPartnerDoc(uid, type, status),
      verifyPartnerBank: (_el, uid, status) => verifyPartnerBank(uid, status),
      updatePartnerLifecycleStatus: (_el, uid) => updatePartnerLifecycleStatus(uid),
      openCreateCouponModal: () => openCreateCouponModal(),
      saveNewCoupon: () => saveNewCoupon(),
      toggleCouponActive: (_el, id) => toggleCouponActive(id),
      openCouponRedemptionsModal: (_el, id, code) => openCouponRedemptionsModal(id, code),
      adminReassignPromoDevice: (_el, scope, scopeId, campaignId) => adminReassignPromoDevice(scope, scopeId, campaignId),
      forceRevokeSession: (_el, id) => forceRevokeSession(id),
      openCreatePlanModal: () => showToast("Plan creation is not available in this build yet. Plans are read-only here."),
      openAddAreaModal: () => openAddAreaModal(),
      saveNewArea: () => saveNewArea(),
      toggleStateActive: (_el, state, active) => toggleStateActive(state, active),
      toggleRegionActive: (_el, region, active) => toggleRegionActive(region, active),
      toggleAreaActive: (_el, cityId, active) => toggleAreaActive(cityId, active),
      toggleAreaPause: (_el, cityId, paused) => toggleAreaPause(cityId, paused),
      deleteArea: (_el, cityId) => deleteArea(cityId),
      toggleBundleActive: (_el, id, active) => toggleBundleActive(id, active),
      openResolveTicketModal: (_el, id, status, note, bookingId) => openResolveTicketModal(id, status, note, bookingId),
      executeResolveTicket: () => executeResolveTicket(),
      issueRefundForLinkedTicketBooking: () => issueRefundForLinkedTicketBooking(),
      executeAdminRefund: (_el, bookingId) => executeAdminRefund(bookingId),
      generatePayoutsBatch: () => generatePayoutsBatch(),
      openSettlePayoutModal: (_el, ...a) => openSettlePayoutModal(...a),
      confirmSettlePayout: () => confirmSettlePayout(),
    });

    const INPUT_ACTIONS = Object.freeze({
      debounceBookingSearch: (el) => debounceBookingSearch(el.value),
      debouncePartnerSearch: (el) => debouncePartnerSearch(el.value),
    });

    const CHANGE_ACTIONS = Object.freeze({
      loadBookings: () => loadBookings(),
      toggleDesignatedDeviceSettings: (el) => {
        const box = document.getElementById("designated-device-settings");
        if (box) box.hidden = !el.checked;
      },
    });

    function readActionArgs(el) {
      if (el.dataset.args !== undefined) {
        try {
          const parsed = JSON.parse(el.dataset.args);
          return Array.isArray(parsed) ? parsed : [];
        } catch {
          return [];
        }
      }
      return el.dataset.arg !== undefined ? [el.dataset.arg] : [];
    }

    function runAction(registry, name, el, args) {
      const fn = Object.prototype.hasOwnProperty.call(registry, name) ? registry[name] : null;
      if (typeof fn !== "function") {
        console.error(`[admin] Refusing unknown action "${name}".`);
        return;
      }
      try {
        const out = fn(el, ...args);
        if (out && typeof out.catch === "function") out.catch((err) => console.error(`[admin] ${name} failed:`, err));
      } catch (err) {
        console.error(`[admin] ${name} failed:`, err);
      }
    }

    document.addEventListener("click", (event) => {
      const el = event.target.closest("[data-action]");
      if (!el || el.disabled || el.getAttribute("aria-disabled") === "true") return;
      event.preventDefault();
      runAction(ACTIONS, el.dataset.action, el, readActionArgs(el));
    });
    document.addEventListener("input", (event) => {
      const el = event.target.closest("[data-input-action]");
      if (el) runAction(INPUT_ACTIONS, el.dataset.inputAction, el, []);
    });
    document.addEventListener("change", (event) => {
      const el = event.target.closest("[data-change-action]");
      if (el) runAction(CHANGE_ACTIONS, el.dataset.changeAction, el, []);
    });
    // Escape closes the top-most open modal; clicking the dimmed backdrop closes it too.
    document.addEventListener("keydown", (event) => {
      if (event.key !== "Escape") return;
      const open = [...document.querySelectorAll(".modal-overlay.open")].pop();
      if (open) open.classList.remove("open");
    });
    document.addEventListener("click", (event) => {
      if (event.target.classList && event.target.classList.contains("modal-overlay")) {
        event.target.classList.remove("open");
      }
    });

    // ── Bootstrap ────────────────────────────────────────────────────────────
    startHealthMonitor();
    loadOverview();
    loadCatalogue();
