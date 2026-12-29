# Deploying the browser port

The port is pure static files: point any web server at the `web/` folder. No Node, reverse proxy
or secrets are needed. The in-game **B** bug report runs in the browser and opens a prefilled
GitHub issue.

1. Copy `web/` to the server, e.g. `/var/www/metalgear/web` (or clone the repo and point the docroot at it).
2. Configure the web server. Samples, with optional basic auth: [`apache.conf`](apache.conf),
   [`nginx.conf`](nginx.conf). For Caddy:
   ```caddy
   metalgear.example.com {
       root * /var/www/metalgear/web
       file_server
   }
   ```
3. Load the site, check the version in the page footer, press **B**, then Submit: the clip downloads and a
   GitHub issue page opens.

## Upgrading a server that ran the old `/report` service (before 0.12.0)

```sh
sudo systemctl disable --now metalgear-report
sudo rm /etc/systemd/system/metalgear-report.service && sudo systemctl daemon-reload
sudo rm /etc/metalgear/report.env          # held the GitHub token
```
Then remove the `/report` proxy lines from the web server's configuration, reload it, and delete the token at
<https://github.com/settings/personal-access-tokens>. Keep the `bug-clips` release: older issues link to its clips.
