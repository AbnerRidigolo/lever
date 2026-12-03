"""Smoke job: writes and reads an Iceberg table through the REST catalog (run with lake-submit)."""

from pyspark.sql import SparkSession

spark = SparkSession.builder.appName("pipeline-smoke").getOrCreate()

spark.sql("CREATE NAMESPACE IF NOT EXISTS lake.pipeline_smoke")
spark.sql("DROP TABLE IF EXISTS lake.pipeline_smoke.events")
spark.sql("CREATE TABLE lake.pipeline_smoke.events (id INT, name STRING) USING iceberg")
spark.sql("INSERT INTO lake.pipeline_smoke.events VALUES (1, 'a'), (2, 'b'), (3, 'c')")

count = spark.table("lake.pipeline_smoke.events").count()
print(f"SPARK_ICEBERG_COUNT={count}")

spark.stop()
