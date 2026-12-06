#!/bin/sh
# Starts as root only to fix ownership of the data volume, then drops to
# APP_UID:APP_GID (default 33 = www-data). That's the user LANCache writes its
# cache files as, so Condenser can delete a game's files when purging it.
set -e
uid="${APP_UID:-33}"
gid="${APP_GID:-33}"
if [ "$(id -u)" = "0" ]; then
  chown -R "$uid:$gid" /data
  exec setpriv --reuid="$uid" --regid="$gid" --clear-groups -- "$@"
fi
exec "$@"
