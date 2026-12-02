"""load_bronze: registers the landing files of the bronze in Iceberg, each file exactly once.

Run: docker compose --profile lakehouse run --rm spark lake-submit /opt/lever/spark/lever_spark/load_bronze.py

- ``bronze/events_raw/**.ndjson.gz`` (collector) -> ``<catalog>.bronze.events_raw``
- ``bronze/config_changes_raw/**.ndjson.gz`` (audit_log extraction) -> ``<catalog>.bronze.config_changes_raw``
- every loaded file -> ``<catalog>.bronze._ingested_files``

Each line is kept verbatim in ``raw``; the other columns are read from it so the tables can be
partitioned and filtered. The job only appends: it never rewrites or deletes a row or a landing
file (002/AC-3.1). A file is new when it is neither in ``_ingested_files`` nor already a
``source_file`` of its target table, so a crash between the data append and the registry append
does not load the file twice on the next run.
"""

from __future__ import annotations

import sys
import tempfile
from dataclasses import dataclass
from pathlib import Path

from pyspark.sql import DataFrame, SparkSession
from pyspark.sql import functions as F

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from lever_spark.stores import LANDING_SUFFIX, LandingStore, s3_store_from_env  # noqa: E402

NAMESPACE = "bronze"
REGISTRY = "_ingested_files"


@dataclass(frozen=True)
class Dataset:
    name: str
    prefix: str
    ddl_columns: str
    partitioning: str

    def columns(self, line: DataFrame) -> DataFrame:
        raise NotImplementedError


class EventsRaw(Dataset):
    def columns(self, line: DataFrame) -> DataFrame:
        return line.select(
            F.col("value").alias("raw"),
            F.expr("try_cast(get_json_object(value, '$.receivedAt') AS TIMESTAMP)").alias("received_at"),
            F.get_json_object("value", "$.environmentId").alias("environment_id"),
            F.get_json_object("value", "$.apiKeyId").alias("api_key_id"),
            F.col("source_file"),
        )


class ConfigChangesRaw(Dataset):
    def columns(self, line: DataFrame) -> DataFrame:
        return line.select(
            F.col("value").alias("raw"),
            F.expr("try_cast(get_json_object(value, '$.created_at') AS TIMESTAMP)").alias("created_at"),
            F.col("source_file"),
        )


EVENTS_RAW = EventsRaw(
    name="events_raw",
    prefix="bronze/events_raw/",
    ddl_columns="raw STRING, received_at TIMESTAMP, environment_id STRING, api_key_id STRING, source_file STRING",
    partitioning="environment_id, days(received_at)",
)
CONFIG_CHANGES_RAW = ConfigChangesRaw(
    name="config_changes_raw",
    prefix="bronze/config_changes_raw/",
    ddl_columns="raw STRING, created_at TIMESTAMP, source_file STRING",
    partitioning="days(created_at)",
)
DATASETS = (EVENTS_RAW, CONFIG_CHANGES_RAW)


def table(catalog: str, name: str) -> str:
    return f"{catalog}.{NAMESPACE}.{name}"


def ensure_tables(spark: SparkSession, catalog: str) -> None:
    spark.sql(f"CREATE NAMESPACE IF NOT EXISTS {catalog}.{NAMESPACE}")
    for ds in DATASETS:
        spark.sql(
            f"CREATE TABLE IF NOT EXISTS {table(catalog, ds.name)} ({ds.ddl_columns}) "
            f"USING iceberg PARTITIONED BY ({ds.partitioning})"
        )
    spark.sql(
        f"CREATE TABLE IF NOT EXISTS {table(catalog, REGISTRY)} "
        "(source_file STRING, dataset STRING, row_count BIGINT, ingested_at TIMESTAMP) USING iceberg"
    )


def already_loaded(spark: SparkSession, catalog: str, ds: Dataset) -> set[str]:
    registered = spark.table(table(catalog, REGISTRY)).where(F.col("dataset") == ds.name).select("source_file")
    in_table = spark.table(table(catalog, ds.name)).select("source_file")
    return {r.source_file for r in registered.union(in_table).distinct().collect()}


def load_dataset(
    spark: SparkSession, catalog: str, store: LandingStore, ds: Dataset, workdir: Path
) -> dict[str, int]:
    """Appends the rows of the new files of one dataset. Returns {source_file: row_count}."""
    done = already_loaded(spark, catalog, ds)
    new_keys = [k for k in store.list_keys(ds.prefix) if k not in done]
    if not new_keys:
        return {}

    # Local copies get plain names (keys hold '=' and ':', which Spark paths would mangle) and
    # are mapped back to their key by file name.
    local: dict[str, str] = {}
    for i, key in enumerate(new_keys):
        name = f"{ds.name}-{i:08d}{LANDING_SUFFIX}"
        store.copy_to(key, workdir / name)
        local[name] = key
    mapping = spark.createDataFrame(list(local.items()), "local_name STRING, source_file STRING")
    # Spark decompresses .gz by extension; one row per line, blank lines dropped.
    lines = (
        spark.read.text([str(workdir / name) for name in local])
        .withColumn("local_name", F.regexp_extract(F.input_file_name(), r"([^/]+)$", 1))
        .where(F.length(F.trim("value")) > 0)
        .join(F.broadcast(mapping), "local_name")
    )
    rows = ds.columns(lines).cache()
    counts = {r.source_file: r["count"] for r in rows.groupBy("source_file").count().collect()}
    rows.writeTo(table(catalog, ds.name)).append()
    rows.unpersist()

    per_file = {k: counts.get(k, 0) for k in new_keys}
    registry = spark.createDataFrame(
        [(k, ds.name, n) for k, n in per_file.items()], "source_file STRING, dataset STRING, row_count BIGINT"
    ).withColumn("ingested_at", F.current_timestamp())
    registry.writeTo(table(catalog, REGISTRY)).append()
    return per_file


def load_bronze(spark: SparkSession, catalog: str, store: LandingStore) -> dict[str, dict[str, int]]:
    spark.conf.set("spark.sql.session.timeZone", "UTC")
    ensure_tables(spark, catalog)
    with tempfile.TemporaryDirectory(prefix="load-bronze-") as tmp:
        return {ds.name: load_dataset(spark, catalog, store, ds, Path(tmp)) for ds in DATASETS}


def main() -> None:
    spark = SparkSession.builder.appName("load_bronze").getOrCreate()
    result = load_bronze(spark, "lake", s3_store_from_env(spark))
    for name, files in result.items():
        print(f"LOAD_BRONZE dataset={name} files={len(files)} rows={sum(files.values())}")
    spark.stop()


if __name__ == "__main__":
    main()
