# Trailcam network access

## Daily CLI update notice

Interactive terminal startup may issue one unauthenticated `GET https://registry.npmjs.org/trailcam/latest` per 24 hours. It does not follow redirects, sends no local version or account information, and has a 1.5-second timeout. The startup check never installs anything; network and registry errors are silent. If a newer version arrives after startup, the next interactive start can show the notice from disk without another request.

The timestamp and any undelivered version are stored in `~/.trailcam/update-check.json`, shared across profiles. Set `startup.checkUpdate: false` via Settings → Interaction → Startup & Updates or in the user's CLI `config.yml`, or set `TRAILCAM_NO_UPDATE_CHECK=1`. The check is also disabled whenever `CI` is set, and for non-terminal, print, and protocol runs. This setting does not disable other network features, such as model providers or plugin updates.

Trailcam does not use upstream's `update.auto` and `update.channel` settings for app releases.

`trailcam update` is explicit: it runs npm to install `trailcam@latest` from the public npm registry. `trailcam update --check` queries that version without installing.
