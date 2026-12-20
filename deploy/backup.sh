#!/usr/bin/env bash
# Daily encrypted backup of one account's Maestro data (rows + audio), run by maestro-backup.service.
# Only the public age recipient is on the server; the identity that decrypts stays with the owner, off the server.
set -euo pipefail
umask 077

backup_dir=/var/lib/maestro-backups
recipient=${MAESTRO_BACKUP_RECIPIENT:-${CREDENTIALS_DIRECTORY:-/etc/maestro}/backup-recipient}
keep=${MAESTRO_BACKUP_KEEP:-30}
[[ -s $recipient ]] || { echo 'Maestro backup recipient is missing.' >&2; exit 1; }

stamp=$(date -u +%Y%m%dT%H%M%SZ)
work=$(mktemp -d)
encrypted=$(mktemp "$backup_dir/.maestro-$stamp.XXXXXX")
trap 'rm -rf -- "$work" "$encrypted"' EXIT

node /opt/maestro/app/server/backup.js "$work"
tar -C "$work" -cf - . | age --recipients-file "$recipient" --output "$encrypted"
test -s "$encrypted"
ln -- "$encrypted" "$backup_dir/maestro-$stamp.tar.age"
echo "Maestro encrypted backup created: maestro-$stamp.tar.age"

# Keep the newest $keep backups.
ls -1t "$backup_dir"/maestro-*.tar.age | tail -n +"$((keep + 1))" | xargs -r rm -f --
