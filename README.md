# Hack-mas Opportunity Scout

A personal agent that lives on a Fly.io Sprite and hunts for opportunities
worth its owner's time: hackathons, bug bounties, agent frameworks, and
web3 events.

**Live:** https://hackmas-agent-calf3.sprites.app

## How it uses Sprites

- **Connectors, auto-discovered.** On every run the agent asks the Sprites
  gateway (`GET http://sprite.internal/v1/gateway/list`) which connectors
  this Sprite may use, then calls GitHub through the gateway — the GitHub
  credential stays in Fly's gateway and never enters the Sprite. Hack-mas
  partner connectors (Box, Pinecone, Deepgram) are detected the same way
  and shown in the UI with their setup links, ready to attach.
- **Automation.** A Sprites automation (`daily-scout`, 07:00 Asia/Jakarta)
  wakes the Sprite daily, rescans, and records the run.
- **Persistent history.** Each scan is appended to `scout-history.json` on
  the Sprite, so the agent can report what is new since the last run.

## What it does

- Scans GitHub across four categories (hackathon, bounty, agents, web3),
  deduplicates, and scores every repo 0–100 from stars, freshness, forks,
  opportunity keywords, prize signals, and fit with the owner's stack
  (JS/TS, Python, Solidity). Repos unseen in the previous run are flagged
  `is_new`.
- Festive Hack-mas web UI (v3): falling snow, twinkling string lights, a
  live countdown to the submission deadline, animated score rings with a
  per-factor breakdown ("Why this score?"), verdict labels from
  "☕ Hot cocoa" to "❄️ Snowed under", top-3 medals, NEW badges, confetti
  on rescan, a scan-history chart, and an optional 🧶 Ugliest Sweater mode.
  Indonesian/English toggle, light/dark theme, category filter,
  minimum-score slider, new-only filter, sorting, and search — all
  preferences persisted, zero external resources, reduced-motion respected.
- JSON API: `/api/scout` (`?fresh=1` bypasses the 10-minute cache),
  `/api/history`, `/api/connectors`, `/health`.

## Run

```sh
node server.js
# http://localhost:8080  (UI)
# http://localhost:8080/api/scout  (JSON)
```

Built during Fly.io Hack-mas 2026 (Dec 26, 2026 – Jan 1, 2027).
