#!/usr/bin/env bash
# Runs the pytest suite of the Spark jobs with a local Iceberg catalog (no S3, no REST catalog).
set -euo pipefail
cd /opt/lever/spark
exec python3 -m pytest -q -p no:cacheprovider tests "$@"
