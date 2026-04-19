// ============================================================
//  Claude Usage Tracker — Popup Logic v3
// ============================================================

const $ = (id) => document.getElementById(id);

const $idle = $("state-idle");
const $active = $("state-active");
const $reset = $("state-reset");
const $resetDesc = $("reset-description");
const $countdownTime = $("countdown-time");
const $sessionPct = $("session-pct");
const $sessionFill = $("session-fill");
const $weeklySection = $("weekly-section");
const $weeklyPct = $("weekly-pct");
const $weeklyFill = $("weekly-fill");
const $resetTime = $("reset-time");
const $weeklyResetRow = $("weekly-reset-row");
const $weeklyResetTime = $("weekly-reset-time");
const $lastSynced = $("last-synced");
const $dataSource = $("data-source");
const $btnSync = $("btn-sync");
const $btnReinit = $("btn-reinit");
const $btnReset = $("btn-reset");
const $toggleReinit = $("toggle-reinit");
const $statusDot = $("status-dot");
const $footerText = $("footer-text");

let isSyncing = false;

// ---------- Helpers ----------

function getColorClass(remainMs) {
  const m = Math.floor(remainMs / 60000);
  if (m > 150) return "green";
  if (m > 60) return "amber";
  if (m > 15) return "orange";
  return "red";
}

function formatTime(ms) {
  if (ms <= 0) return "0:00:00";
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 3600)}:${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

function formatTimeOfDay(ts) {
  return new Date(ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function timeAgo(ts) {
  if (!ts) return "never";
  const d = Math.floor((Date.now() - ts) / 1000);
  if (d < 10) return "just now";
  if (d < 60) return `${d}s ago`;
  if (d < 3600) return `${Math.floor(d / 60)}m ago`;
  return `${Math.floor(d / 3600)}h ago`;
}

function sourceLabel(s) {
  if (s === "scraped") return "Settings page";
  if (s === "limit_detected") return "Auto-detected";
  if (s === "manual") return "Manual";
  return "—";
}

function barColor(pct) {
  if (pct > 80) return "red";
  if (pct > 60) return "orange";
  if (pct > 40) return "amber";
  return "blue";
}

// ---------- Render ----------

function render(state) {
  const now = Date.now();

  // Toggle state
  $toggleReinit.checked = !!state.autoReinit;

  // Footer
  chrome.tabs.query({ url: "https://claude.ai/*" }, (tabs) => {
    if (tabs && tabs.length > 0) {
      $statusDot.className = "status-dot watching";
      $footerText.textContent = "Monitoring claude.ai";
    } else {
      $statusDot.className = "status-dot not-watching";
      $footerText.textContent = "Open claude.ai for auto-detection";
    }
    if (state.lastScrapedAt && (now - state.lastScrapedAt) > 15 * 60 * 1000) {
      $statusDot.className = "status-dot stale";
      $footerText.textContent = `Last synced ${timeAgo(state.lastScrapedAt)} — tap Sync`;
    }
  });

  // --- No data ---
  if (!state.resetsAt) {
    $idle.classList.remove("hidden");
    $active.classList.add("hidden");
    $reset.classList.add("hidden");
    $btnReset.classList.add("hidden");
    $btnReinit.classList.add("hidden");
    return;
  }

  const remaining = state.resetsAt - now;

  // --- Expired ---
  if (remaining <= 0) {
    $idle.classList.add("hidden");
    $active.classList.add("hidden");
    $reset.classList.remove("hidden");
    $btnReset.classList.remove("hidden");

    if (state.autoReinit) {
      $resetDesc.textContent = state.reinitPending
        ? "Auto-reinitializing your session..."
        : "Window expired. Auto-reinitialize is on — a new session will start shortly.";
      $btnReinit.classList.add("hidden");
    } else {
      $resetDesc.textContent = "Your usage window has expired. Claude is ready again.";
      $btnReinit.classList.remove("hidden");
    }
    return;
  }

  // --- Active ---
  $idle.classList.add("hidden");
  $active.classList.remove("hidden");
  $reset.classList.add("hidden");
  $btnReset.classList.remove("hidden");
  $btnReinit.classList.add("hidden");

  const cc = getColorClass(remaining);
  $countdownTime.textContent = formatTime(remaining);
  $countdownTime.className = `countdown-time ${cc}`;

  // Session bar
  if (state.percentUsed !== null) {
    $sessionPct.textContent = `${state.percentUsed}% used`;
    $sessionFill.style.width = `${state.percentUsed}%`;
    $sessionFill.className = `progress-bar-fill ${barColor(state.percentUsed)}`;
  } else {
    $sessionPct.textContent = "—";
    $sessionFill.style.width = "0%";
  }

  // Weekly bar
  if (state.weeklyPercentUsed != null) {
    $weeklySection.classList.remove("hidden");
    $weeklyPct.textContent = `${state.weeklyPercentUsed}% used`;
    $weeklyFill.style.width = `${state.weeklyPercentUsed}%`;
    $weeklyFill.className = `progress-bar-fill ${barColor(state.weeklyPercentUsed)}`;
  } else {
    $weeklySection.classList.add("hidden");
  }

  // Info
  $resetTime.textContent = formatTimeOfDay(state.resetsAt);

  if (state.weeklyResetsAt) {
    $weeklyResetRow.classList.remove("hidden");
    $weeklyResetTime.textContent = state.weeklyResetsAt;
  } else {
    $weeklyResetRow.classList.add("hidden");
  }

  $lastSynced.textContent = timeAgo(state.lastScrapedAt);
  $dataSource.innerHTML = `<span class="source-badge">${sourceLabel(state.source)}</span>`;
}

// ---------- Events ----------

$btnSync.addEventListener("click", () => {
  if (isSyncing) return;
  isSyncing = true;
  $btnSync.disabled = true;
  $btnSync.innerHTML = '<span class="spinner"></span> Syncing…';

  chrome.runtime.sendMessage({ type: "SYNC_NOW" }, () => {
    isSyncing = false;
    $btnSync.disabled = false;
    $btnSync.innerHTML = '<span class="btn-icon">↻</span> Sync Now';
    refresh();
  });
});

$btnReinit.addEventListener("click", () => {
  $btnReinit.disabled = true;
  $btnReinit.innerHTML = '<span class="spinner" style="border-color:rgba(74,222,128,0.3);border-top-color:#4ADE80"></span> Starting…';

  chrome.runtime.sendMessage({ type: "REINIT_NOW" }, () => {
    setTimeout(() => {
      $btnReinit.disabled = false;
      $btnReinit.innerHTML = '<span class="btn-icon">⚡</span> Reinit Now';
      refresh();
    }, 5000);
  });
});

$btnReset.addEventListener("click", () => {
  chrome.runtime.sendMessage({ type: "MANUAL_RESET" }, () => refresh());
});

$toggleReinit.addEventListener("change", () => {
  chrome.runtime.sendMessage({
    type: "TOGGLE_AUTO_REINIT",
    enabled: $toggleReinit.checked,
  });
});

// ---------- Refresh ----------

function refresh() {
  chrome.runtime.sendMessage({ type: "GET_STATE" }, (state) => {
    if (state) render(state);
  });
}

refresh();
setInterval(refresh, 1000);
