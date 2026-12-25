# Hack-mas Opportunity Scout

A personal agent that lives on a Fly.io Sprite and uses the Sprites GitHub connector — the GitHub credential stays in the Fly gateway and never enters the Sprite.

It checks the owner's most recently updated repositories and scans GitHub for freshly updated hackathon-agent repositories, then presents both in a small web UI and JSON API.

## Run

```sh
node server.js
# http://localhost:8080  (UI)
# http://localhost:8080/api/scout  (JSON)
# http://localhost:8080/health
```

Built during Fly.io Hack-mas 2026 (Dec 26, 2026 – Jan 1, 2027).
