#!/bin/sh
# Reads Docker secrets (NAME_FILE) into the environment, then starts the Next.js server.
set -eu
if [ -n "${JWT_ACCESS_SECRET_FILE:-}" ] && [ -z "${JWT_ACCESS_SECRET:-}" ]; then
  JWT_ACCESS_SECRET="$(cat "$JWT_ACCESS_SECRET_FILE")"
  export JWT_ACCESS_SECRET
fi
exec node server.js
