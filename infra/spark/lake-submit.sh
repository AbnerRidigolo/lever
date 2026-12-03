#!/usr/bin/env bash
# spark-submit with the `lake` Iceberg catalog (REST catalog, files in S3) configured from
# the LAKE_* environment variables, so jobs only call spark.sql("... lake.<schema>.<table>").
set -euo pipefail

: "${LAKE_BUCKET:?}" "${LAKE_S3_ENDPOINT:?}" "${LAKE_S3_REGION:?}" "${ICEBERG_REST_URI:?}"
: "${LAKE_S3_ACCESS_KEY:?}" "${LAKE_S3_SECRET_KEY:?}"

# The AWS SDK inside S3FileIO reads its credentials and region from these variables.
export AWS_ACCESS_KEY_ID="${LAKE_S3_ACCESS_KEY}"
export AWS_SECRET_ACCESS_KEY="${LAKE_S3_SECRET_KEY}"
export AWS_REGION="${LAKE_S3_REGION}"

exec /opt/spark/bin/spark-submit \
  --conf spark.jars.ivy=/tmp/.ivy \
  --conf spark.sql.extensions=org.apache.iceberg.spark.extensions.IcebergSparkSessionExtensions \
  --conf spark.sql.catalog.lake=org.apache.iceberg.spark.SparkCatalog \
  --conf spark.sql.catalog.lake.type=rest \
  --conf "spark.sql.catalog.lake.uri=${ICEBERG_REST_URI}" \
  --conf "spark.sql.catalog.lake.warehouse=s3://${LAKE_BUCKET}/warehouse" \
  --conf spark.sql.catalog.lake.io-impl=org.apache.iceberg.aws.s3.S3FileIO \
  --conf "spark.sql.catalog.lake.s3.endpoint=${LAKE_S3_ENDPOINT}" \
  --conf spark.sql.catalog.lake.s3.path-style-access=true \
  --conf spark.sql.defaultCatalog=lake \
  "$@"
