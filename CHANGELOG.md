# Changelog

## 0.1.0 - 2026-12-09

- Split the original `group-ferry` FastAPI console, React frontend and Python WeChat runner into a Wensu `workbench` plugin.
- Move assets, images, drafts, target groups, batches, events and harvest data into the host Rust `groupferry` module backed by SQLite.
- Declare `groupferry.read` / `groupferry.write` / `groupferry.runner` capabilities and the matching plugin permissions.
- Keep the draft basket, selected groups and dismissed runs in host-isolated `pane.storage` with `storage:readwrite`; only asset ids and trimmed URLs are stored.
- Serve list images as 480px JPEG thumbnails through `assetsData`; fetch the full image only when previewing.
- Add explicit simulated / live execution modes. Live sending is off by default and requires both the panel switch and the runner's `-Mode live -ConfirmLive`.
- Ship the Python runner under `runner/` with install and start scripts; it talks to the host only over token-protected `127.0.0.1` HTTP.
- Return `disabled` for local WeChat group database sync instead of silently failing.

Verified: `groupferry` Rust tests 7/7, `npm run verify` passes, host build passes, and a real dev WebView2 smoke test completed simulated text and image batches. Real WeChat sending was not exercised.
