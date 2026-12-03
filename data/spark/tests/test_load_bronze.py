"""load_bronze: bronze rows match the landing files exactly, each file is loaded once (002/AC-3.1)."""

from __future__ import annotations

import gzip
import hashlib
import json
import uuid
from pathlib import Path

from pyspark.sql import SparkSession

from lever_spark.load_bronze import load_bronze
from lever_spark.stores import LocalStore

ENV_A = "0b6f2c1e-1111-4a4a-8a8a-000000000001"
ENV_B = "0b6f2c1e-2222-4a4a-8a8a-000000000002"
KEY_ID = "0b6f2c1e-3333-4a4a-8a8a-000000000003"


def event_line(env: str, received_at: str, name: str = "purchase") -> str:
    record = {
        "event": {
            "type": "track",
            "eventId": str(uuid.uuid4()),
            "name": name,
            "userId": "user-1",
            "timestamp": received_at,
            "properties": {"total": 10},
            "sdk": {"name": "@lever/sdk", "version": "0.2.0"},
        },
        "receivedAt": received_at,
        "environmentId": env,
        "apiKeyId": KEY_ID,
    }
    return json.dumps(record, separators=(",", ":"))


def write_landing(root: Path, key: str, lines: list[str]) -> str:
    path = root / key
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(gzip.compress("".join(f"{line}\n" for line in lines).encode()))
    return key


def events_key(env: str, day: str) -> str:
    return f"bronze/events_raw/environment_id={env}/received_date={day}/{day.replace('-', '')}T120000000Z-{uuid.uuid4()}.ndjson.gz"


def audit_line(created_at: str) -> str:
    return json.dumps({"id": str(uuid.uuid4()), "action": "flag.updated", "created_at": created_at})


def snapshot(root: Path) -> dict[str, str]:
    return {p.relative_to(root).as_posix(): hashlib.sha256(p.read_bytes()).hexdigest() for p in root.rglob("*") if p.is_file()}


def rows(spark: SparkSession, catalog: str, name: str) -> list[tuple]:
    return sorted(tuple(r) for r in spark.table(f"{catalog}.bronze.{name}").collect())


def test_002_ac_3_1_bronze_rows_match_files_exactly(spark: SparkSession, catalog: str, tmp_path: Path) -> None:
    a = [event_line(ENV_A, "2026-11-27T12:00:00.123Z"), event_line(ENV_A, "2026-11-27T12:00:01Z")]
    b = [event_line(ENV_B, "2026-11-28T00:00:00Z")]
    audit = [audit_line("2026-11-27T10:00:00.000001Z"), audit_line("2026-11-27T10:00:00.000002Z")]
    key_a = write_landing(tmp_path, events_key(ENV_A, "2026-11-27"), a)
    key_b = write_landing(tmp_path, events_key(ENV_B, "2026-11-28"), b)
    key_c = write_landing(tmp_path, "bronze/config_changes_raw/2026-11-27T10:00:00.000002Z_x.ndjson.gz", audit)

    result = load_bronze(spark, catalog, LocalStore(tmp_path))

    assert result == {"events_raw": {key_a: 2, key_b: 1}, "config_changes_raw": {key_c: 2}}
    events = spark.table(f"{catalog}.bronze.events_raw")
    got = sorted((r.raw, r.source_file, r.environment_id, r.api_key_id) for r in events.collect())
    expected = sorted([(l, key_a, ENV_A, KEY_ID) for l in a] + [(l, key_b, ENV_B, KEY_ID) for l in b])
    assert got == expected  # each line kept verbatim, nothing added or lost
    days = {r.d for r in events.selectExpr("CAST(received_at AS DATE) AS d").collect()}
    assert {str(d) for d in days} == {"2026-11-27", "2026-11-28"}
    partitions = {tuple(r.partition) for r in spark.sql(f"SELECT partition FROM {catalog}.bronze.events_raw.partitions").collect()}
    assert len(partitions) == 2  # by environment and day of receipt
    changes = spark.table(f"{catalog}.bronze.config_changes_raw").collect()
    assert sorted(r.raw for r in changes) == sorted(audit)
    assert {r.source_file for r in changes} == {key_c}
    registry = {(r.source_file, r.dataset, r.row_count) for r in spark.table(f"{catalog}.bronze._ingested_files").collect()}
    assert registry == {(key_a, "events_raw", 2), (key_b, "events_raw", 1), (key_c, "config_changes_raw", 2)}


def test_002_ac_3_1_a_file_loaded_twice_adds_no_rows(spark: SparkSession, catalog: str, tmp_path: Path) -> None:
    write_landing(tmp_path, events_key(ENV_A, "2026-11-27"), [event_line(ENV_A, "2026-11-27T12:00:00Z")])
    store = LocalStore(tmp_path)
    load_bronze(spark, catalog, store)
    before = rows(spark, catalog, "events_raw")

    second = load_bronze(spark, catalog, store)

    assert second == {"events_raw": {}, "config_changes_raw": {}}
    assert rows(spark, catalog, "events_raw") == before
    assert spark.table(f"{catalog}.bronze._ingested_files").count() == 1

    # Crash between the data append and the registry append: the file is still not loaded again.
    spark.sql(f"DELETE FROM {catalog}.bronze._ingested_files")
    assert load_bronze(spark, catalog, store)["events_raw"] == {}
    assert rows(spark, catalog, "events_raw") == before


def test_002_ac_3_1_existing_files_and_rows_are_never_modified(spark: SparkSession, catalog: str, tmp_path: Path) -> None:
    first = write_landing(tmp_path, events_key(ENV_A, "2026-11-27"), [event_line(ENV_A, "2026-11-27T12:00:00Z")])
    store = LocalStore(tmp_path)
    load_bronze(spark, catalog, store)
    files_before = snapshot(tmp_path)
    rows_before = rows(spark, catalog, "events_raw")
    snapshots_before = spark.sql(f"SELECT snapshot_id FROM {catalog}.bronze.events_raw.snapshots").count()

    second = write_landing(tmp_path, events_key(ENV_B, "2026-11-28"), [event_line(ENV_B, "2026-11-28T09:00:00Z")])
    load_bronze(spark, catalog, store)

    files_after = snapshot(tmp_path)
    assert {k: v for k, v in files_after.items() if k in files_before} == files_before  # landing files untouched
    assert set(files_after) == set(files_before) | {second}
    after = rows(spark, catalog, "events_raw")
    assert all(r in after for r in rows_before) and len(after) == len(rows_before) + 1
    ops = [r.operation for r in spark.sql(f"SELECT operation FROM {catalog}.bronze.events_raw.snapshots ORDER BY committed_at").collect()]
    assert ops[snapshots_before - 1 :] and set(ops) == {"append"}  # only appends, never overwrite/delete
    assert first in {r.source_file for r in spark.table(f"{catalog}.bronze.events_raw").collect()}
