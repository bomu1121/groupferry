# Changelog

## Unreleased

- Stop cutting a group scan at two pages / 24 groups. The runner now pages until two consecutive pages add nothing, up to 120 groups, 14 pages or a 150-second budget, whichever comes first. The budget sits under the host's 3-minute sync timeout so a long list still reports what it found instead of failing with nothing. Rows that share an identical preview are logged as `groups.duplicate_preview` instead of being silently collapsed, and the panel fetches avatars in batches of 40 so a 120-group library does not turn into one large response.

Verified: runner unittest 31/31 (7 new scan-budget cases); plugin `npm run verify` passes (typecheck, 6 sync-routing + 7 avatar-batching cases, SDK check, build); host `cargo check --lib --no-default-features` passes. The new paging was not exercised against a real WeChat list with more than a handful of groups.

- Capture group avatars during a live group scan: the runner crops the opened chat header, the host resolves the group name to its id and stores a 96×96 JPEG under `avatars/`, and the panel hydrates them in one batch with a version cache so the send and group lists show real avatars. Blank or tiny crops are skipped without failing the group sync.

Verified: runner unittest 24/24 (6 new avatar cases); host `cargo check --lib --no-default-features` and `group_avatar_is_stored_and_served_by_id` pass; plugin `npm run verify` passes. Cropping was validated with synthetic images only; a real WeChat header still needs a desktop check.

- Fix the 从微信同步 availability check: a live runner on the same machine now enables the button without a relay, and a remote relay agent running in simulated mode no longer enables it. The disabled hint now names the actual reason (start a live runner locally or configure a relay).
- Add `npm run test:unit` for the sync-routing helper; `npm run verify` now runs it before the SDK and build gates.

- Clear WeChat's blocking notices before scanning, sending or probing login. A disk-space notice is acknowledged through 知道了/确定/好的/关闭; a forced re-login notice clicks 进入微信 so the existing QR login flow can take over. Labels such as 退出登录 are never clicked, and a notice without a reachable button is closed with Escape only when it sits in the central band.
- Treat a visible main window that says 为了你的账号安全，请重新登录 as a login state, not as logged in: the probe now handles the notice and retries instead of returning `logged_in`.

Verified: runner unittest 18/18 (7 new popup cases plus a login-probe retry case); plugin `npm run verify` passes. Real WeChat was not clicked in this round; live popup dismissal still needs a desktop check with the real dialogs.

## 0.3.0 - 2026-12-09

- Add host-owned WeChat login sessions: the panel can request a QR, display it, and watch `waiting_agent → qr_ready → scanned → logged_in` without storing the image in SQLite, assets or logs.
- Teach the Windows runner to find the WeChat login window, capture the full login card at native size, OCR the login prompts, auto-launch `Weixin.exe` when needed, and resume claiming jobs after login. It now sets per-monitor DPI awareness, restores hidden/minimized login cards, uses OpenCV QR detection as an OCR-independent fallback, ignores floating chat windows, treats a landscape window as a logged-in main window, reports black/white captures as locked-desktop failures, and clicks the login card's refresh once when the QR expires.
- Add `/api/runner/login` and `/api/runner/login/update` to the loopback host API; QR payloads are accepted only from a token-authenticated runner.
- Add a request mailbox to the existing sync server (`/v1/groupferry/rooms/*`) so a remote runner can reach the host through the existing WireGuard/HTTPS connection. The relay only forwards `/api/runner/*`, keeps bodies in memory and expires rooms after 12 hours.
- Add relay configuration and pairing to the 群 page: save a relay URL, generate a 6-digit pairing code, copy the remote startup command, and see relay connection errors, pairing expiry, relay reachability and remote-agent online state.
- Only allow QR login when the remote heartbeat reports `mode=live` and `capabilities.login=true`; simulated or older runners return an explicit failure instead of leaving the panel waiting.
- Route remote image downloads through the relay as well, so a runner on another computer can fetch assets instead of accidentally calling its own `127.0.0.1:8788`.
- The panel never opens a network connection itself; all relay calls stay behind `groupferry.runner` in the host.

Verified: plugin `npm run verify`; host `cargo check` and 10/10 `groupferry` unit tests; sync-server `cargo test` 6/6; runner `unittest` 6/6 covering QR-without-OCR, no-QR rejection, blank capture, read-only logged-in detection, expiry refresh and scanned state; the logged-in WeChat smoke test only records `login.logged_in` and does not click. Real phone scanning and live WeChat login require an interactive desktop and were not performed without the user's consent.

## 0.2.0 - 2026-12-09

- Rework the panel as a host-native workbench: remove the duplicated in-iframe titlebar and icon rail, and replace them with one compact page tab bar.
- Change the workspace from rail + sidebar + content to contextual sidebar + content, so the host rail is the only global navigation.
- Compress page headers, empty states, cards and list rows to the density used by GitPane / WeekPane; use the host font and structural color tokens instead of the landing-page serif system.
- Rebuild the main pages as real work surfaces: send has a three-column composer / target rail / send inspector, harvest has a watched-group rail plus a collection guide, records has a run list plus an "after send" guide, and groups has a real table plus a right-side add / preflight panel.
- Collapse the contextual sidebar automatically below 820px and add a dismissible scrim, so a narrow pane opens on the work surface instead of underneath the sidebar.
- Keep simulated / live sending switches, target-group validation and runner status visible; no safety path was removed.
- Drop the unused bundled serif fonts, cutting the release payload substantially.

Verified: `npm run verify` passes (JS 325.96kB / gzip 98.29kB, CSS 187.24kB / gzip 29.41kB); real dev WebView2 screenshots cover 转发 / 拾图 / 记录 / 群 in light and dark themes at 1591px; standalone viewport checks cover 900px, 850px and 700px, including the send inspector hiding below 1080px, groups collapsing to one column below 900px, and the sidebar becoming a scrim-backed overlay below 820px. Temporary test groups and watch groups were removed after the list check. The installed static site was rechecked in the host after removing `devPaneUrl`. `npm run package` produced 5 files / 133,692 bytes (130.6KiB) with SHA256 `b9817843792f7b9ef26e223cccf16ec5b7cb99c0e2cea79375f277fcb8fc99e5`.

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
