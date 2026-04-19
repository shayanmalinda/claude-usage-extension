// ============================================================
//  Claude Usage Tracker — Background Service Worker v3
//  Real usage data + auto-reinitialize sessions
// ============================================================

const WINDOW_MS = 5 * 60 * 60 * 1000;
const WARN_30_MIN = 30 * 60 * 1000;
const WARN_10_MIN = 10 * 60 * 1000;
const SETTINGS_URL = "https://claude.ai/settings/usage";
const NEW_CHAT_URL = "https://claude.ai/new";

// ---------- State ----------

async function getState() {
  const result = await chrome.storage.local.get("claude_state");
  return result.claude_state || {
    resetsAt: null,
    percentUsed: null,
    lastScrapedAt: null,
    weeklyResetsAt: null,
    weeklyPercentUsed: null,
    notified30: false,
    notified10: false,
    notifiedReset: false,
    autoReinit: false,
    reinitPending: false,
    source: null,
  };
}

async function setState(state) {
  await chrome.storage.local.set({ claude_state: state });
}

// ---------- Badge ----------

function setBadge(text, color) {
  chrome.action.setBadgeText({ text });
  chrome.action.setBadgeBackgroundColor({ color });
  chrome.action.setBadgeTextColor({ color: "#FFFFFF" });
}

function clearBadge() {
  chrome.action.setBadgeText({ text: "" });
}

function formatBadge(ms) {
  if (ms <= 0) return { text: "0m", color: "#DC2626" };
  const totalMin = Math.floor(ms / 60000);
  const hours = Math.floor(totalMin / 60);
  const mins = totalMin % 60;
  let text = hours > 0 ? `${hours}h${mins > 0 ? mins : ""}` : `${mins}m`;
  let color;
  if (totalMin > 150) color = "#16A34A";
  else if (totalMin > 60) color = "#D97706";
  else if (totalMin > 15) color = "#EA580C";
  else color = "#DC2626";
  return { text, color };
}

function setIcon(variant) {
  const path = {};
  [16, 48, 128].forEach(s => { path[s] = `icons/icon-${variant}-${s}.png`; });
  chrome.action.setIcon({ path });
}

// ---------- Tick ----------

async function tick() {
  const state = await getState();

  if (!state.resetsAt) {
    if (state.percentUsed !== null && state.percentUsed > 0) {
      setBadge(`${state.percentUsed}%`, "#6B665F");
    } else {
      clearBadge();
    }
    setIcon("idle");
    return;
  }

  const now = Date.now();
  const remaining = state.resetsAt - now;

  if (remaining <= 0) {
    setBadge("✓", "#16A34A");
    setIcon("reset");

    if (!state.notifiedReset) {
      chrome.notifications.create("claude-reset", {
        type: "basic",
        iconUrl: "icons/icon-reset-128.png",
        title: "Claude — Window Reset! 🎉",
        message: state.autoReinit
          ? "Auto-reinitializing your session..."
          : "Your usage window has reset. Claude is ready!",
        priority: 2,
      });
      state.notifiedReset = true;

      // Trigger auto-reinitialize if enabled
      if (state.autoReinit && !state.reinitPending) {
        state.reinitPending = true;
        await setState(state);
        triggerAutoReinit();
        return;
      }

      await setState(state);
    }
    return;
  }

  // Active countdown
  const { text, color } = formatBadge(remaining);
  setBadge(text, color);
  const totalMin = Math.floor(remaining / 60000);
  setIcon(totalMin > 60 ? "active" : "warn");

  // Notifications
  if (remaining <= WARN_30_MIN && !state.notified30) {
    chrome.notifications.create("claude-warn30", {
      type: "basic",
      iconUrl: "icons/icon-warn-128.png",
      title: "Claude — 30 Minutes Left ⚠️",
      message: "Your Claude usage window resets in 30 minutes.",
      priority: 1,
    });
    state.notified30 = true;
    await setState(state);
  }

  if (remaining <= WARN_10_MIN && !state.notified10) {
    chrome.notifications.create("claude-warn10", {
      type: "basic",
      iconUrl: "icons/icon-warn-128.png",
      title: "Claude — 10 Minutes Left 🔴",
      message: state.autoReinit
        ? "10 minutes left — session will auto-reinitialize when done."
        : "Almost there! Window resets in 10 minutes.",
      priority: 2,
    });
    state.notified10 = true;
    await setState(state);
  }
}

// ---------- Auto-Reinitialize ----------

async function triggerAutoReinit() {
  console.log("[Claude Tracker] Triggering auto-reinitialize...");

  try {
    // Find an existing claude.ai tab, or open a new one
    const tabs = await chrome.tabs.query({ url: "https://claude.ai/*" });
    let tab;

    if (tabs.length > 0) {
      // Navigate an existing tab to /new
      tab = tabs[0];
      await chrome.tabs.update(tab.id, { url: NEW_CHAT_URL, active: false });
    } else {
      // Open a new background tab
      tab = await chrome.tabs.create({ url: NEW_CHAT_URL, active: false });
    }

    // Wait for tab to load, then send the message
    const listener = (tabId, changeInfo) => {
      if (tabId === tab.id && changeInfo.status === "complete") {
        chrome.tabs.onUpdated.removeListener(listener);

        // Give the SPA time to fully render
        setTimeout(() => {
          chrome.tabs.sendMessage(tab.id, {
            type: "AUTO_SEND_MESSAGE",
            message: "Hi! Reinitializing my session window.",
          }, (resp) => {
            console.log("[Claude Tracker] Reinit response:", resp);
          });
        }, 4000);
      }
    };
    chrome.tabs.onUpdated.addListener(listener);

    // After reinit, sync usage data after a delay
    setTimeout(async () => {
      const state = await getState();
      state.reinitPending = false;
      await setState(state);
      // Auto-sync to pick up the new window
      setTimeout(() => syncFromSettings(), 5000);
    }, 15000);

  } catch (err) {
    console.error("[Claude Tracker] Auto-reinit error:", err);
    const state = await getState();
    state.reinitPending = false;
    await setState(state);
  }
}

// ---------- Sync from Settings ----------

async function syncFromSettings() {
  try {
    const existingTabs = await chrome.tabs.query({ url: "https://claude.ai/settings*" });

    if (existingTabs.length > 0) {
      return new Promise((resolve) => {
        chrome.tabs.sendMessage(existingTabs[0].id, { type: "REQUEST_SCRAPE" }, (resp) => {
          if (resp && resp.data) handleScrapedData(resp.data);
          resolve({ method: "existing_tab" });
        });
      });
    }

    const tab = await chrome.tabs.create({ url: SETTINGS_URL, active: false });

    return new Promise((resolve) => {
      const listener = (tabId, changeInfo) => {
        if (tabId === tab.id && changeInfo.status === "complete") {
          chrome.tabs.onUpdated.removeListener(listener);
          setTimeout(() => {
            chrome.tabs.sendMessage(tab.id, { type: "REQUEST_SCRAPE" }, (resp) => {
              chrome.tabs.remove(tab.id);
              if (resp && resp.data) handleScrapedData(resp.data);
              resolve({ method: "background_tab", data: resp?.data });
            });
          }, 3000);
        }
      };
      chrome.tabs.onUpdated.addListener(listener);

      setTimeout(() => {
        chrome.tabs.onUpdated.removeListener(listener);
        try { chrome.tabs.remove(tab.id); } catch {}
        resolve({ error: "Timeout" });
      }, 15000);
    });
  } catch (err) {
    return { error: err.message };
  }
}

async function handleScrapedData(data) {
  const state = await getState();

  if (data.currentSession) {
    state.resetsAt = data.currentSession.resetsAt;
    state.percentUsed = data.currentSession.percentUsed;
    state.lastScrapedAt = data.currentSession.scrapedAt;
    state.source = "scraped";
    state.notified30 = false;
    state.notified10 = false;
    state.notifiedReset = false;

    const remaining = state.resetsAt - Date.now();
    if (remaining <= WARN_30_MIN) state.notified30 = true;
    if (remaining <= WARN_10_MIN) state.notified10 = true;
  }

  if (data.weeklyLimits) {
    state.weeklyResetsAt = data.weeklyLimits.resetsAtText;
    state.weeklyPercentUsed = data.weeklyLimits.percentUsed;
  }

  await setState(state);
  tick();
}

// ---------- Alarms ----------

chrome.alarms.create("claude-tick", { periodInMinutes: 0.25 });
chrome.alarms.create("claude-auto-sync", { periodInMinutes: 10 });

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === "claude-tick") tick();
  if (alarm.name === "claude-auto-sync") syncFromSettings();
});

// ---------- Message Handlers ----------

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.type === "USAGE_DATA_SCRAPED") {
    handleScrapedData(msg.data).then(() => sendResponse({ ok: true }));
    return true;
  }

  if (msg.type === "LIMIT_DETECTED") {
    handleLimitDetected(msg).then(() => sendResponse({ ok: true }));
    return true;
  }

  if (msg.type === "SYNC_NOW") {
    syncFromSettings().then((r) => sendResponse(r));
    return true;
  }

  if (msg.type === "MANUAL_RESET") {
    handleManualReset().then(() => sendResponse({ ok: true }));
    return true;
  }

  if (msg.type === "GET_STATE") {
    getState().then((s) => sendResponse(s));
    return true;
  }

  if (msg.type === "TOGGLE_AUTO_REINIT") {
    toggleAutoReinit(msg.enabled).then(() => sendResponse({ ok: true }));
    return true;
  }

  if (msg.type === "REINIT_NOW") {
    triggerAutoReinit().then(() => sendResponse({ ok: true }));
    return true;
  }

  if (msg.type === "REINIT_SUCCESS") {
    handleReinitSuccess().then(() => sendResponse({ ok: true }));
    return true;
  }

  if (msg.type === "REINIT_FAILED") {
    handleReinitFailed(msg.reason).then(() => sendResponse({ ok: true }));
    return true;
  }
});

async function handleLimitDetected(msg) {
  const state = await getState();
  const now = Date.now();
  if (state.resetsAt && state.resetsAt > now) return;

  if (msg.resetMinutes) state.resetsAt = now + msg.resetMinutes * 60 * 1000;
  else if (msg.resetTime) state.resetsAt = parseResetTime(msg.resetTime, now);
  else state.resetsAt = now + WINDOW_MS;

  state.percentUsed = 100;
  state.source = "limit_detected";
  state.notified30 = false;
  state.notified10 = false;
  state.notifiedReset = false;
  await setState(state);

  chrome.notifications.create("claude-limit", {
    type: "basic",
    iconUrl: "icons/icon-warn-128.png",
    title: "Claude — Rate Limit Hit",
    message: `Resets at ${new Date(state.resetsAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}.`,
    priority: 2,
  });
  tick();
}

async function handleManualReset() {
  await setState({
    resetsAt: null, percentUsed: null, lastScrapedAt: null,
    weeklyResetsAt: null, weeklyPercentUsed: null,
    notified30: false, notified10: false, notifiedReset: false,
    autoReinit: (await getState()).autoReinit, // preserve toggle
    reinitPending: false, source: null,
  });
  clearBadge();
  setIcon("idle");
}

async function toggleAutoReinit(enabled) {
  const state = await getState();
  state.autoReinit = enabled;
  await setState(state);
}

async function handleReinitSuccess() {
  const state = await getState();
  state.reinitPending = false;
  await setState(state);

  chrome.notifications.create("claude-reinit-ok", {
    type: "basic",
    iconUrl: "icons/icon-active-128.png",
    title: "Claude — Session Restarted ✅",
    message: "New 5-hour window started automatically!",
    priority: 1,
  });
}

async function handleReinitFailed(reason) {
  const state = await getState();
  state.reinitPending = false;
  await setState(state);

  chrome.notifications.create("claude-reinit-fail", {
    type: "basic",
    iconUrl: "icons/icon-warn-128.png",
    title: "Claude — Auto-Reinit Failed",
    message: "Could not auto-start a new session. Please open Claude manually.",
    priority: 2,
  });
}

function parseResetTime(timeStr, now) {
  try {
    const today = new Date(now);
    const [time, period] = timeStr.trim().split(/\s+/);
    let [h, m] = time.split(":").map(Number);
    if (period && period.toLowerCase() === "pm" && h !== 12) h += 12;
    if (period && period.toLowerCase() === "am" && h === 12) h = 0;
    today.setHours(h, m, 0, 0);
    if (today.getTime() <= now) today.setDate(today.getDate() + 1);
    return today.getTime();
  } catch {
    return now + WINDOW_MS;
  }
}

tick();
