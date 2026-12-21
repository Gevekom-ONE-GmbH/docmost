#!/usr/bin/env bash
# Loads secrets from files (Docker Swarm secrets): for every VAR_FILE=/path,
# VAR gets the file's content and VAR_FILE is removed. Then runs the command.
set -euo pipefail

for name in $(compgen -e); do
  [[ "$name" == *_FILE ]] || continue
  base="${name%_FILE}"
  [[ "$base" =~ ^[A-Z][A-Z0-9_]*$ ]] || continue
  file="${!name}"
  if [[ -n "${!base:-}" ]]; then
    echo "env-from-files: both $base and $name are set" >&2
    exit 1
  fi
  if [[ ! -f "$file" || ! -r "$file" ]]; then
    echo "env-from-files: $name points to a missing or unreadable file" >&2
    exit 1
  fi
  value="$(<"$file")"
  if [[ -z "$value" ]]; then
    echo "env-from-files: $name points to an empty file" >&2
    exit 1
  fi
  export "$base=$value"
  unset "$name"
done

exec "$@"
