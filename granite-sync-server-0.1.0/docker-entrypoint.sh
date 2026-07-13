#!/bin/sh
set -eu

data_dir="${GRANITE_DATA_DIR:-/data}"
if [ ! -f "$data_dir/config.json" ]; then
  node /app/server.mjs init --data "$data_dir"
fi

exec node /app/server.mjs serve --data "$data_dir" "$@"

