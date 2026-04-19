# Claude Usage Tracker

A Chrome extension that tracks your Claude.ai usage window in real-time — showing a live countdown, usage percentages, and optional auto-reinitialization when your session resets.

## Features

- **Live countdown** to your next usage window reset, shown in the popup and toolbar badge
- **Usage bars** for current session and weekly limits, scraped directly from the Claude settings page
- **Color-coded alerts** — green → amber → orange → red as time runs low
- **Desktop notifications** at 30 minutes and 10 minutes remaining, and on reset
- **Rate limit auto-detection** — if Claude shows a limit message in chat, the timer starts automatically
- **Auto-reinitialize** — optionally sends a message in a new chat when your window expires, starting a fresh session without manual intervention
- **Manual sync** — fetch the latest usage data on demand with one click

## How It Works

| Component | Role |
|---|---|
| `content.js` | Scrapes the `/settings/usage` page for session and weekly usage data; detects rate-limit messages in chat; handles the auto-send for session reinit |
| `background.js` | Manages state in `chrome.storage.local`; runs a tick every 15 seconds to update the badge; auto-syncs every 10 minutes; fires desktop notifications |
| `popup.js` | Renders the live countdown, progress bars, and info rows; polls state every second |

Data is sourced in priority order:
1. **Settings page scrape** — most accurate (triggered on sync or auto-sync)
2. **Rate limit detection** — fallback when a limit message appears in chat
3. **Manual reset** — clears all state

## Installation

This extension is not on the Chrome Web Store. Install it as an unpacked extension:

1. Clone or download this repository
2. Open Chrome and go to `chrome://extensions`
3. Enable **Developer mode** (top-right toggle)
4. Click **Load unpacked** and select the repository folder
5. Pin the extension from the toolbar for easy access

## Usage

1. Click the extension icon in your toolbar
2. Hit **Sync Now** to fetch your current usage from Claude's settings page
3. The popup shows your remaining time, session usage %, and weekly usage %
4. The toolbar badge updates every 15 seconds with remaining time (e.g. `4h30`, `45m`)

### Auto-Reinitialize

Enable the **Auto-Reinitialize** toggle in the popup. When your session window expires, the extension will automatically open a new Claude chat and send a short message to start a fresh 5-hour window — no manual action needed.

## Permissions

| Permission | Reason |
|---|---|
| `storage` | Persists usage state across sessions |
| `alarms` | Drives periodic sync and tick updates |
| `notifications` | Shows desktop alerts at usage milestones |
| `tabs` / `activeTab` | Opens the settings page for scraping; opens new chat for auto-reinit |
| `https://claude.ai/*` | Required to read and interact with claude.ai pages |

## License

MIT
