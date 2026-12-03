"""Spark silver validation gives the same verdict as Zod on every contract case (D5)."""

from __future__ import annotations

import json
from pathlib import Path

from pyspark.sql import SparkSession

from lever_spark.validation import configure, with_verdict

CASES = Path(__file__).resolve().parents[2] / "contracts" / "event-cases.json"
ENV = "0b6f2c1e-1111-4a4a-8a8a-000000000001"
KEY_ID = "0b6f2c1e-3333-4a4a-8a8a-000000000003"


def record(event_json: str) -> str:
    """Landing line as the collector writes it; the event text is kept as is."""
    return f'{{"event":{event_json},"receivedAt":"2026-11-27T12:00:01Z","environmentId":"{ENV}","apiKeyId":"{KEY_ID}"}}'


def test_spark_and_zod_agree_on_every_contract_case(spark: SparkSession) -> None:
    cases = json.loads(CASES.read_text())
    assert len(cases) > 50 and any(c["valid"] for c in cases) and any(not c["valid"] for c in cases)
    configure(spark)
    lines = spark.createDataFrame(
        [(i, record(c["eventJson"])) for i, c in enumerate(cases)], "i INT, raw STRING"
    ).selectExpr("i", "raw", "TIMESTAMP '2026-11-27 12:00:01' AS received_at", f"'{ENV}' AS environment_id", f"'{KEY_ID}' AS api_key_id")

    verdicts = {r.i: list(r.reasons) for r in with_verdict(lines).select("i", "reasons").collect()}

    disagreements = [
        (c["name"], c["valid"], verdicts[i]) for i, c in enumerate(cases) if (not verdicts[i]) != c["valid"]
    ]
    assert disagreements == []


def test_002_ac_3_2_record_context_is_checked_too(spark: SparkSession) -> None:
    configure(spark)
    event = json.loads(CASES.read_text())[0]["eventJson"]
    lines = spark.createDataFrame([(record(event),)], "raw STRING").selectExpr(
        "raw", "CAST(NULL AS TIMESTAMP) AS received_at", "'not-a-uuid' AS environment_id", f"'{KEY_ID}' AS api_key_id"
    )
    (reasons,) = [list(r.reasons) for r in with_verdict(lines).collect()]
    assert reasons == ["receivedAt: missing or invalid", "environmentId: must be a UUID"]
