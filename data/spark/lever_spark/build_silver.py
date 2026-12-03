"""build_silver: rebuilds the silver tables from the bronze (D6) and merges the clean orders (D4).

Run: docker compose --profile lakehouse run --rm spark lake-submit /opt/lever/spark/lever_spark/build_silver.py

- ``bronze.events_raw`` -> ``silver.events`` (valid, typed, one row per ``event_id``: the earliest
  received copy wins), ``silver.events_quarantine`` (every invalid line, with the reasons) and
  ``silver.exposures`` (the exposure events of ``silver.events``);
- ``silver-landing/orders/**.ndjson.gz`` (clean orders from the ETL) -> ``silver.orders`` with a
  ``MERGE`` by ``order_id`` (the earliest file wins);
- ``bronze.config_changes_raw`` -> ``silver.config_changes`` (typed, one row per audit ``id``).

Every run recomputes the whole silver from its inputs, and every choice between copies is
ordered by stable keys, so running twice, or from scratch, gives the same rows (002/AC-3.5).
The bronze and the landing files are only read (AC-3.1). Columns: ``data/spark/SILVER_SCHEMA.md``.
"""

from __future__ import annotations

import sys
import tempfile
from pathlib import Path

from pyspark.sql import Column, DataFrame, SparkSession, Window
from pyspark.sql import functions as F

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from lever_spark.load_bronze import ensure_tables as ensure_bronze_tables  # noqa: E402
from lever_spark.stores import LandingStore, read_landing_lines, s3_store_from_env  # noqa: E402
from lever_spark.validation import configure, parse_timestamp, with_verdict  # noqa: E402

NAMESPACE = "silver"
ORDERS_PREFIX = "silver-landing/orders/"
ORDER_KEYS = ("orderId", "userId", "placedAt", "items", "totalCents", "state")
ORDER_SCHEMA = (
    "orderId STRING, userId STRING, placedAt STRING, "
    "items ARRAY<STRUCT<productId: STRING, quantity: BIGINT, unitPriceCents: BIGINT>>, "
    "totalCents BIGINT, state STRING"
)
ORDER_COLUMNS = ("order_id", "user_id", "placed_at", "total_cents", "state", "items", "source_file")
ORDERS_DDL = (
    "order_id STRING, user_id STRING, placed_at TIMESTAMP, total_cents BIGINT, state STRING, "
    "items ARRAY<STRUCT<product_id: STRING, quantity: BIGINT, unit_price_cents: BIGINT>>, source_file STRING"
)


def table(catalog: str, name: str) -> str:
    return f"{catalog}.{NAMESPACE}.{name}"


def _first_by(df: DataFrame, key: str, *order: str) -> DataFrame:
    w = Window.partitionBy(key).orderBy(*[F.col(c).asc_nulls_last() for c in order])
    return df.withColumn("_rn", F.row_number().over(w)).where(F.col("_rn") == 1).drop("_rn")


def _replace(spark: SparkSession, df: DataFrame, name: str, partitioning: str) -> None:
    """Writes ``df`` as the whole content of the table (CREATE OR REPLACE, D6)."""
    view = f"_silver_{name.rsplit('.', 1)[-1]}"
    df.createOrReplaceTempView(view)
    spark.sql(f"CREATE OR REPLACE TABLE {name} USING iceberg PARTITIONED BY ({partitioning}) AS SELECT * FROM {view}")
    spark.catalog.dropTempView(view)


def _ev(path: str, kind: str) -> Column:
    # try_variant_get: Catalyst may evaluate the projection on rows the quarantine filter drops,
    # so a type mismatch must give NULL, never fail the whole job (002/AC-3.2).
    return F.expr(f"try_variant_get(v, '$.event.{path}', '{kind}')")


def typed_events(valid: DataFrame) -> DataFrame:
    """Valid landing lines -> typed columns of ``silver.events``."""
    is_track = _ev("type", "string") == "track"
    props = F.expr("try_variant_get(v, '$.event.properties', 'map<string,variant>')")
    numeric = F.map_from_entries(
        F.transform(
            F.filter(
                F.map_entries(props),
                lambda e: F.schema_of_variant(e["value"]).isin("BIGINT", "DOUBLE")
                | F.schema_of_variant(e["value"]).startswith("DECIMAL"),
            ),
            lambda e: F.struct(e["key"].alias("key"), F.try_variant_get(e["value"], "$", "double").alias("value")),
        )
    )
    return valid.select(
        F.lower(_ev("eventId", "string")).alias("event_id"),
        _ev("type", "string").alias("event_type"),
        F.when(is_track, _ev("name", "string")).alias("name"),
        _ev("userId", "string").alias("user_id"),
        parse_timestamp(_ev("timestamp", "string")).alias("event_ts"),
        F.when(is_track, F.coalesce(F.to_json(_ev("properties", "variant")), F.lit("{}"))).alias("properties"),
        F.when(is_track, F.coalesce(numeric, F.create_map().cast("map<string,double>"))).alias("numeric_properties"),
        F.when(~is_track, _ev("experimentKey", "string")).alias("experiment_key"),
        F.when(~is_track, _ev("variantKey", "string")).alias("variant_key"),
        F.when(~is_track, _ev("configVersion", "double").try_cast("bigint")).alias("config_version"),
        _ev("sdk.name", "string").alias("sdk_name"),
        _ev("sdk.version", "string").alias("sdk_version"),
        "received_at",
        "environment_id",
        "api_key_id",
        "source_file",
        "raw",
    )


def build_events(spark: SparkSession, catalog: str) -> dict[str, int]:
    checked = with_verdict(spark.table(f"{catalog}.bronze.events_raw")).cache()
    try:
        typed = typed_events(checked.where(F.size("reasons") == 0))
        # Earliest received copy wins; source file and the line itself break ties (002/AC-3.2, AC-2.5).
        events = _first_by(typed, "event_id", "received_at", "source_file", "raw").drop("raw")
        _replace(spark, events, table(catalog, "events"), "environment_id, days(event_ts)")

        quarantine = checked.where(F.size("reasons") > 0).select(
            F.get_json_object("raw", "$.event.eventId").alias("event_id"),
            F.concat_ws("; ", "reasons").alias("reason"),
            "reasons",
            "raw",
            "received_at",
            "environment_id",
            "api_key_id",
            "source_file",
        )
        _replace(spark, quarantine, table(catalog, "events_quarantine"), "days(received_at)")
    finally:
        checked.unpersist()

    exposures = spark.table(table(catalog, "events")).where(F.col("event_type") == "exposure").select(
        "event_id",
        "environment_id",
        "experiment_key",
        "variant_key",
        "user_id",
        "config_version",
        F.col("event_ts").alias("exposed_at"),
        "received_at",
    )
    _replace(spark, exposures, table(catalog, "exposures"), "environment_id, days(exposed_at)")
    return {name: spark.table(table(catalog, name)).count() for name in ("events", "events_quarantine", "exposures")}


def build_orders(spark: SparkSession, catalog: str, store: LandingStore, workdir: Path) -> int:
    """MERGE of the clean orders into ``silver.orders``; the table ends equal to the landing files."""
    spark.sql(
        f"CREATE TABLE IF NOT EXISTS {table(catalog, 'orders')} ({ORDERS_DDL}) "
        "USING iceberg PARTITIONED BY (days(placed_at))"
    )
    lines = read_landing_lines(spark, store, ORDERS_PREFIX, workdir)
    if lines is None:
        lines = spark.createDataFrame([], "value STRING, source_file STRING")
    parsed = lines.select(
        "value",
        "source_file",
        F.from_json("value", ORDER_SCHEMA).alias("o"),
        F.json_object_keys("value").alias("keys"),
    ).withColumn("placed_at", parse_timestamp(F.col("o.placedAt")))
    # The ETL writes only cleanOrderSchema fields. Anything else (a customer name, an address) or a
    # missing field stops the job: the row is not loaded and nothing of it is logged (002/AC-3.4).
    allowed = F.array(*[F.lit(k) for k in ORDER_KEYS])
    bad = parsed.where(
        F.col("o").isNull()
        | F.col("keys").isNull()
        | (F.size(F.array_except("keys", allowed)) > 0)
        | F.col("o.orderId").isNull()
        | F.col("o.userId").isNull()
        | F.col("o.placedAt").isNull()
        | F.col("o.items").isNull()
        | F.col("o.totalCents").isNull()
        | F.col("o.state").isNull()
        | F.col("placed_at").isNull()
        | (F.size("o.items") < 1)
        | F.exists(
            "o.items",
            lambda i: i.isNull() | i["productId"].isNull() | i["quantity"].isNull() | i["unitPriceCents"].isNull(),
        )
    )
    bad_files = sorted({r.source_file for r in bad.select("source_file").distinct().collect()})
    if bad_files:
        raise ValueError(f"orders landing files with lines outside cleanOrderSchema: {bad_files}")

    orders = parsed.select(
        F.col("o.orderId").alias("order_id"),
        F.col("o.userId").alias("user_id"),
        F.col("placed_at"),
        F.col("o.totalCents").alias("total_cents"),
        F.col("o.state").alias("state"),
        F.transform(
            "o.items",
            lambda i: F.struct(
                i["productId"].alias("product_id"),
                i["quantity"].alias("quantity"),
                i["unitPriceCents"].alias("unit_price_cents"),
            ),
        ).alias("items"),
        "source_file",
        F.col("value").alias("raw"),
    )
    # A batch rewritten after a failed `loaded` mark repeats orders: the earliest file wins (D4).
    source = _first_by(orders, "order_id", "source_file", "raw").drop("raw")
    source.createOrReplaceTempView("_silver_orders_source")
    same = " AND ".join(f"t.{c} <=> s.{c}" for c in ORDER_COLUMNS)
    spark.sql(
        f"""
        MERGE INTO {table(catalog, 'orders')} t
        USING _silver_orders_source s
        ON t.order_id = s.order_id
        WHEN MATCHED AND NOT ({same}) THEN UPDATE SET *
        WHEN NOT MATCHED THEN INSERT *
        WHEN NOT MATCHED BY SOURCE THEN DELETE
        """
    )
    spark.catalog.dropTempView("_silver_orders_source")
    return spark.table(table(catalog, "orders")).count()


def build_config_changes(spark: SparkSession, catalog: str) -> int:
    raw = spark.table(f"{catalog}.bronze.config_changes_raw")

    def field(name: str) -> Column:
        return F.get_json_object("raw", f"$.{name}")

    changes = raw.select(
        field("id").alias("id"),
        field("project_id").alias("project_id"),
        field("actor_id").alias("actor_id"),
        field("action").alias("action"),
        field("resource_type").alias("resource_type"),
        field("resource_id").alias("resource_id"),
        field("before").alias("before_json"),
        field("after").alias("after_json"),
        parse_timestamp(field("created_at")).alias("created_at"),
        parse_timestamp(field("updated_at")).alias("updated_at"),
        "source_file",
        "raw",
    )
    required = ("id", "project_id", "actor_id", "action", "resource_type", "resource_id", "created_at")
    missing = changes.where(" OR ".join(f"{c} IS NULL" for c in required))
    bad_files = sorted({r.source_file for r in missing.select("source_file").distinct().collect()})
    if bad_files:
        raise ValueError(f"config_changes_raw rows without the audit_log columns in: {bad_files}")
    # The extraction never repeats a row, but if it did, one row per audit id is kept.
    unique = _first_by(changes, "id", "source_file", "raw").drop("raw")
    _replace(spark, unique, table(catalog, "config_changes"), "days(created_at)")
    return spark.table(table(catalog, "config_changes")).count()


def build_silver(spark: SparkSession, catalog: str, store: LandingStore) -> dict[str, int]:
    configure(spark)
    ensure_bronze_tables(spark, catalog)
    spark.sql(f"CREATE NAMESPACE IF NOT EXISTS {catalog}.{NAMESPACE}")
    counts = build_events(spark, catalog)
    with tempfile.TemporaryDirectory(prefix="build-silver-") as tmp:
        counts["orders"] = build_orders(spark, catalog, store, Path(tmp))
    counts["config_changes"] = build_config_changes(spark, catalog)
    return counts


def main() -> None:
    spark = SparkSession.builder.appName("build_silver").getOrCreate()
    counts = build_silver(spark, "lake", s3_store_from_env(spark))
    print("BUILD_SILVER " + " ".join(f"{name}={n}" for name, n in counts.items()))
    spark.stop()


if __name__ == "__main__":
    main()
