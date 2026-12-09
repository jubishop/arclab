#!/bin/sh
# Run as root from /opt/arclab. Installs and restarts the web service, which
# runs as an unprivileged user that can write only /var/lib/arclab, and the
# timer for the weekly game data import, which runs as the same user.
set -eu
app=/opt/arclab
state=/var/lib/arclab
database=$state/arclab.db
port=3080
getent passwd arclab >/dev/null ||
    useradd --system --user-group --home-dir /nonexistent --no-create-home \
        --shell /usr/sbin/nologin arclab
# The service starts in $app as arclab, so code that user can't reach would
# fail every start; leave the running service alone instead.
if ! runuser -u arclab -- test -r "$app/app.js"; then
    printf '%s\n' "The arclab user cannot read $app/app.js; the service was not installed or restarted." \
        'Deploy with bin/deploy, which ships directories 0755 and world-readable files.' >&2
    exit 1
fi
# The app never creates its production database, so a missing one is seeded
# from the release's copy of the committed database; nothing backs it up.
if [ ! -f "$database" ]; then
    install -d -m 0700 -o arclab -g arclab "$state"
    install -m 0600 -o arclab -g arclab "$app/db/arclab.db" "$database"
    echo "Seeded $database from $app/db/arclab.db."
fi
install -m 0644 ops/arclab.service ops/arclab-import.service ops/arclab-import.timer /etc/systemd/system/
systemctl daemon-reload
systemctl enable arclab.service
systemctl enable --now arclab-import.timer
systemctl restart arclab.service
attempt=0
until curl -fs -o /dev/null "http://127.0.0.1:$port/"; do
    attempt=$((attempt + 1))
    if [ "$attempt" -ge 30 ]; then
        systemctl status arclab.service --no-pager >&2 || true
        echo "ARC Lab did not answer on 127.0.0.1:$port after restart." >&2
        exit 1
    fi
    sleep 1
done
echo "ARC Lab is serving on 127.0.0.1:$port as $(ps -o user= -p "$(systemctl show -p MainPID --value arclab.service)")."
