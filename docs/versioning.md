# Versioning

The browser port carries a single, hand-maintained version so a player — and a bug report — can say
exactly which build they were running.

## Where it lives

`web/game.js`, at the top, is the source of truth. The two script tags in `web/index.html` carry the same number (`game.js?v=...`),
and the game asks for all its other files that way, so a browser never mixes two versions (#179):

```js
const APP_VERSION = '0.9.0';
const APP_BUILD = '2026-08-07';
const APP_VERSION_FULL = `v${APP_VERSION} (${APP_BUILD})`;
```

## Where it surfaces

| Surface | How |
| --- | --- |
| The page | `showVersion()` stamps `#version` in `web/index.html`, under the "Source on GitHub" link. Deliberately **not** on the canvas — that is a faithful reproduction of the ROM screen and gets no port-only chrome. |
| Bug reports | `bugIssueUrl()` in `web/game.js` writes `version` / `build` as a **Version** row in the prefilled GitHub issue. Reports filed before 0.9.0 show `unknown (pre-0.9.0 build)`. |
| Console | One banner line on load: `Metal Gear browser port v0.9.0 (2026-08-07)`. |

## Why it is hand-maintained

The site deploys as **static files** — `web/deploy/DEPLOY.md` is "copy the `web/` folder to the
server". There is no build step to inject a git SHA or a timestamp, and nothing on the server is
dynamic. A committed constant is therefore the only thing guaranteed to match what is
actually being served.

## The changelog

[`CHANGELOG.md`](../CHANGELOG.md) is the record of what each version contains, newest first. **Every
change goes in it and bumps the version in the same commit** — `web/hud.headless.mjs` asserts that
the changelog's newest entry matches `APP_VERSION`/`APP_BUILD`, so a half-finished bump fails the
suite.

## Bumping it

Change both constants in the same commit as the work they describe:

- **PATCH** (`0.9.0` → `0.9.1`) — fixes only, no new behaviour.
- **MINOR** (`0.9.0` → `0.10.0`) — new behaviour or systems.
- **MAJOR** — reserved for 1.0, when the playtest backlog is closed.

`APP_BUILD` is the date of the bump. It is what tells you whether the server has the newest copy:
if the footer date is older than your last deploy, the files did not land.

`web/hud.headless.mjs` asserts the shape of both constants, that `showVersion()` stamps the element
(and does not throw when it is absent), and that `CHANGELOG.md`'s newest entry agrees with them.

## Current version

**0.9.0** — the port reproduces the full game (235 rooms, every system), with the
`ready-to-test` playtest backlog still open. 1.0 is for when that list is cleared.
