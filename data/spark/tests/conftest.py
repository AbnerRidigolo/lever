"""Spark session with a local Iceberg catalog (`test`, Hadoop type) in a temporary folder."""

from __future__ import annotations

import sys
from pathlib import Path

import pytest
from pyspark.sql import SparkSession

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))


@pytest.fixture(scope="session")
def spark(tmp_path_factory: pytest.TempPathFactory) -> SparkSession:
    warehouse = tmp_path_factory.mktemp("warehouse")
    session = (
        SparkSession.builder.master("local[2]")
        .appName("lever-spark-tests")
        .config("spark.sql.extensions", "org.apache.iceberg.spark.extensions.IcebergSparkSessionExtensions")
        .config("spark.sql.catalog.test", "org.apache.iceberg.spark.SparkCatalog")
        .config("spark.sql.catalog.test.type", "hadoop")
        .config("spark.sql.catalog.test.warehouse", str(warehouse))
        .config("spark.sql.shuffle.partitions", "2")
        .config("spark.ui.enabled", "false")
        .getOrCreate()
    )
    yield session
    session.stop()


@pytest.fixture()
def catalog(spark: SparkSession) -> str:
    """Clean `bronze` and `silver` namespaces for each test."""
    for ns in ("bronze", "silver"):
        if _has_ns(spark, ns):
            for (name,) in [(r.tableName,) for r in spark.sql(f"SHOW TABLES IN test.{ns}").collect()]:
                spark.sql(f"DROP TABLE test.{ns}.{name} PURGE")
    return "test"


def _has_ns(spark: SparkSession, ns: str) -> bool:
    return any(r[0] == ns for r in spark.sql("SHOW NAMESPACES IN test").collect())
