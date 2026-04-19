// ============================================================
//  Claude Usage Tracker — Content Script v3
//  Scrapes usage data + auto-reinitializes sessions
// ============================================================

(() => {
  const SCRAPE_INTERVAL = 30000;

  // ---------- Settings / Usage Page Scraper ----------

  function isSettingsPage() {
    return window.location.pathname.includes("/settings");
  }

  function isChatPage() {
    return window.location.pathname === "/" || 
           window.location.pathname.startsWith("/new") || 
           window.location.pathname.startsWith("/chat");
  }

  function scrapeUsageData() {
    const bodyText = document.body.innerText || "";
    const result = { currentSession: null, weeklyLimits: null };

    let hours = 0, minutes = 0, foundSession = false;

    const hrMinMatch = bodyText.match(
      /Current session[\s\S]*?Resets in\s+(\d+)\s*hr\s+(\d+)\s*min/i
    );
    if (hrMinMatch) {
      hours = parseInt(hrMinMatch[1], 10);
      minutes = parseInt(hrMinMatch[2], 10);
      foundSession = true;
    }

    if (!foundSession) {
      const hrOnly = bodyText.match(
        /Current session[\s\S]*?Resets in\s+(\d+)\s*hr(?!\s*\d)/i
      );
      if (hrOnly) {
        hours = parseInt(hrOnly[1], 10);
        foundSession = true;
      }
    }

    if (!foundSession) {
      const minOnly = bodyText.match(
        /Current session[\s\S]*?Resets in\s+(\d+)\s*min/i
      );
      if (minOnly) {
        minutes = parseInt(minOnly[1], 10);
        foundSession = true;
      }
    }

    const usedMatch = bodyText.match(
      /Current session[\s\S]*?(\d+)%\s*used/i
    );

    if (foundSession) {
      const remainingMs = (hours * 60 + minutes) * 60 * 1000;
      result.currentSession = {
        remainingMs,
        remainingHours: hours,
        remainingMinutes: minutes,
        percentUsed: usedMatch ? parseInt(usedMatch[1], 10) : null,
        resetsAt: Date.now() + remainingMs,
        scrapedAt: Date.now(),
      };
    }

    const weeklyResetMatch = bodyText.match(
      /All models[\s\S]*?Resets\s+([\w]+\s+[\d:]+\s*(?:AM|PM)?)/i
    );
    const weeklyUsedMatch = bodyText.match(
      /All models[\s\S]*?(\d+)%\s*used/i
    );

    if (weeklyResetMatch || weeklyUsedMatch) {
      result.weeklyLimits = {
        resetsAtText: weeklyResetMatch ? weeklyResetMatch[1].trim() : null,
        percentUsed: weeklyUsedMatch ? parseInt(weeklyUsedMatch[1], 10) : null,
        scrapedAt: Date.now(),
      };
    }

    return result;
  }

  function sendUsageData() {
    if (!isSettingsPage()) return;
    const data = scrapeUsageData();
    if (data.currentSession || data.weeklyLimits) {
      chrome.runtime.sendMessage({ type: "USAGE_DATA_SCRAPED", data });
    }
  }

  // ---------- Auto-Reinitialize: Send message in chat ----------

  async function autoSendMessage(message) {
    console.log("[Claude Tracker] Auto-reinitializing session...");

    // Wait for the chat input to appear
    const input = await waitForElement(
      'div[contenteditable="true"], textarea, [data-placeholder]',
      10000
    );

    if (!input) {
      console.error("[Claude Tracker] Could not find chat input");
      chrome.runtime.sendMessage({ type: "REINIT_FAILED", reason: "input_not_found" });
      return;
    }

    // Focus the input
    input.focus();

    // Type the message using keyboard events + input simulation
    if (input.tagName === "TEXTAREA" || input.tagName === "INPUT") {
      // Standard input
      const nativeSetter = Object.getOwnPropertyDescriptor(
        window.HTMLTextAreaElement.prototype, "value"
      )?.set || Object.getOwnPropertyDescriptor(
        window.HTMLInputElement.prototype, "value"
      )?.set;
      if (nativeSetter) nativeSetter.call(input, message);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    } else {
      // ContentEditable (ProseMirror etc.)
      input.innerHTML = "";
      // Use execCommand for frameworks that listen to it
      document.execCommand("insertText", false, message);

      // If that didn't work, set textContent directly
      if (!input.textContent.trim()) {
        input.textContent = message;
        input.dispatchEvent(new Event("input", { bubbles: true }));
      }
    }

    // Small delay to let the UI update
    await sleep(500);

    // Find and click the send button
    const sendButton = findSendButton();
    if (sendButton) {
      sendButton.click();
      console.log("[Claude Tracker] Message sent! Session re-initialized.");

      // Wait a moment then notify background
      await sleep(3000);
      chrome.runtime.sendMessage({ type: "REINIT_SUCCESS" });
    } else {
      // Try pressing Enter as fallback
      input.dispatchEvent(new KeyboardEvent("keydown", {
        key: "Enter", code: "Enter", bubbles: true,
      }));
      await sleep(3000);
      chrome.runtime.sendMessage({ type: "REINIT_SUCCESS" });
    }
  }

  function findSendButton() {
    // Look for common send button patterns
    const selectors = [
      'button[aria-label*="Send"]',
      'button[aria-label*="send"]',
      'button[data-testid*="send"]',
      'button[type="submit"]',
    ];

    for (const sel of selectors) {
      const btn = document.querySelector(sel);
      if (btn && !btn.disabled) return btn;
    }

    // Fallback: look for buttons with send-like SVG icons (arrow pointing up)
    const buttons = document.querySelectorAll("button");
    for (const btn of buttons) {
      const svg = btn.querySelector("svg");
      if (svg && !btn.disabled) {
        const rect = btn.getBoundingClientRect();
        // Send button is typically small and near the bottom-right
        if (rect.width < 60 && rect.width > 20) {
          // Check if it's near the input area (bottom of page)
          if (rect.top > window.innerHeight * 0.5) {
            return btn;
          }
        }
      }
    }

    return null;
  }

  function waitForElement(selector, timeout = 5000) {
    return new Promise((resolve) => {
      const el = document.querySelector(selector);
      if (el) return resolve(el);

      const observer = new MutationObserver(() => {
        const el = document.querySelector(selector);
        if (el) {
          observer.disconnect();
          resolve(el);
        }
      });

      observer.observe(document.body, { childList: true, subtree: true });

      setTimeout(() => {
        observer.disconnect();
        resolve(null);
      }, timeout);
    });
  }

  function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
  }

  // ---------- Rate Limit Detection ----------

  const LIMIT_PATTERNS = [
    /you(?:'ve|'ve| have) (?:reached|hit|exceeded) (?:your |the )?(?:usage |message )?limit/i,
    /usage limit (?:reached|exceeded|hit)/i,
    /rate limit/i,
    /too many (?:messages|requests)/i,
    /limit (?:will |to )?reset/i,
    /you(?:'re|'re| are) (?:currently )?(?:being )?rate[- ]?limited/i,
  ];

  const TIME_PATTERNS = [
    /reset(?:s)? (?:in |at )?(\d+)\s*(?:hour|hr)/i,
    /reset(?:s)? (?:in |at )?(\d+)\s*(?:minute|min)/i,
    /(?:wait|try again in)\s*(\d+)\s*(?:minute|min)/i,
    /reset(?:s)? (?:at |around )?(\d{1,2}:\d{2}\s*(?:AM|PM|am|pm))/i,
  ];

  let lastDetected = 0;

  function checkForRateLimit(text) {
    const now = Date.now();
    if (now - lastDetected < 30000) return;
    for (const pattern of LIMIT_PATTERNS) {
      if (pattern.test(text)) {
        lastDetected = now;
        let resetMinutes = null, resetTime = null;
        for (const tp of TIME_PATTERNS) {
          const match = text.match(tp);
          if (match) {
            if (/hour|hr/i.test(tp.source)) resetMinutes = parseInt(match[1], 10) * 60;
            else if (/minute|min/i.test(tp.source)) resetMinutes = parseInt(match[1], 10);
            else if (/\d{1,2}:\d{2}/i.test(match[1])) resetTime = match[1];
            break;
          }
        }
        chrome.runtime.sendMessage({ type: "LIMIT_DETECTED", resetMinutes, resetTime });
        return;
      }
    }
  }

  // ---------- DOM Observer ----------

  const observer = new MutationObserver((mutations) => {
    for (const mutation of mutations) {
      for (const node of mutation.addedNodes) {
        if (node.nodeType === Node.ELEMENT_NODE) {
          const text = node.innerText || "";
          if (text.length > 10 && text.length < 2000) checkForRateLimit(text);
        }
      }
    }
    if (isSettingsPage()) sendUsageData();
  });

  observer.observe(document.body, { childList: true, subtree: true, characterData: true });

  // ---------- Message Handlers ----------

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg.type === "REQUEST_SCRAPE") {
      const data = scrapeUsageData();
      sendResponse({ data });
      return true;
    }

    if (msg.type === "AUTO_SEND_MESSAGE") {
      autoSendMessage(msg.message || "Hi! Just reinitializing my session window.")
        .then(() => sendResponse({ ok: true }))
        .catch((err) => sendResponse({ ok: false, error: err.message }));
      return true;
    }
  });

  // ---------- Init ----------

  setTimeout(() => {
    sendUsageData();
    if (!isSettingsPage()) {
      const bodyText = document.body.innerText || "";
      checkForRateLimit(bodyText);
    }
  }, 2000);

  setInterval(() => { if (isSettingsPage()) sendUsageData(); }, SCRAPE_INTERVAL);

  console.log("[Claude Tracker] Content script v3 loaded.", 
    isSettingsPage() ? "(Settings)" : isChatPage() ? "(Chat)" : "(Other)");
})();
