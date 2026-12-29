---
name: deploy-server
description: Production server + hosting layout for deploying the web port to metal-gear.nl
metadata:
  type: project
---

The web port is deployed to **metal-gear.nl** (server IP 178.162.151.30), a **CentOS Stream 8**
box. SSH/sudo account is **metalgear** (root access available). Apache **httpd 2.4.37** already
serves the site from **`/home/metalgear/www/html`** via an existing (panel-managed) vhost;
`proxy_module`, `proxy_http_module`, `ssl_module` are loaded. Node is not needed.

Deploy model chosen: **clone the public repo** (`https://github.com/southernsun/MetalGearJS.git`)
to `/home/metalgear/www/MetalGearJS` and **symlink `…/www/html` → `MetalGearJS/web`** (Option B —
keeps the docroot path literal). Updates = `git pull` (no rsync); aim is a pull-based GitHub Action
later. The site is fully static since v0.12.0: the in-game **B** key opens a prefilled GitHub issue, so
the old `/report` Node service, its Apache proxy rule and `/etc/metalgear/report.env` can be removed from
the server (steps in `web/deploy/DEPLOY.md`).
