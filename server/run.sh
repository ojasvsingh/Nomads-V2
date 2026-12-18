#!/bin/sh
# Starts the API. Used as the handler on AWS Lambda (with the Lambda Web
# Adapter layer, which sets PORT and forwards requests to it); also works
# locally. `exec` replaces the shell, so the adapter's signals reach node.
cd "$(dirname "$0")" || exit 1
exec node src/index.js
