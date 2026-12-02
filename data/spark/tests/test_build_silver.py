"""build_silver: deduplication, quarantine, orders merge and idempotent rebuilds (002/AC-3.2, AC-2.5, AC-3.4, AC-3.5)."""

from __future__ import annotations

import gzip
import json
import uuid
from datetime import datetime
from pathlib import Path

import pytest
from pyspark.sql import SparkSession

from lever_spark.build_silver import build_silver, typed_events
from lever_spark.load_bronze import load_bronze
from lever_spark.stores import LocalStore
from lever_spark.validation import with_verdict

ENV = "0b6f2c1e-1111-4a4a-8a8a-000000000001"
KEY_ID = "0b6f2c1e-3333-4a4a-8a8a-000000000003"
SDK = {"name": "@lever/sdk", "version": "0.2.0"}


def track(event_id: str, ts: str = "2026-11-27T11:59:00Z", **patch: object) -> dict[str, object]:
    return {
        "type": "track",
        "eventId": event_id,
        "name": "purchase",
        "userId": "user-1",
        "timestamp": ts,
        "properties": {"total": 129.9, "currency": "BRL"},
        "sdk": SDK,
        **patch,
    }


def exposure(event_id: str) -> dict[str, object]:
    return {
        "type": "exposure",
        "eventId": event_id,
        "experimentKey": "checkout-button",
        "variantKey": "treatment",
        "userId": "user-1",
        "configVersion": 3,
        "timestamp": "2026-11-27T11:58:00-03:00",
        "sdk": SDK,
    }


def line(event: object, received_at: str) -> str:
    return json.dumps({"event": event, "receivedAt": received_at, "environmentId": ENV, "apiKeyId": KEY_ID})


def write(root: Path, key: str, lines: list[str]) -> str:
    path = root / key
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(gzip.compress("".join(f"{x}\n" for x in lines).encode()))
    return key


def events_file(root: Path, lines: list[str], day: str = "2026-11-27") -> str:
    key = f"bronze/events_raw/environment_id={ENV}/received_date={day}/{day.replace('-', '')}T120000000Z-{uuid.uuid4()}.ndjson.gz"
    return write(root, key, lines)


def order(order_id: str, total: int = 1000) -> str:
    return json.dumps(
        {
            "orderId": order_id,
            "userId": "user-1",
            "placedAt": "2026-11-27T12:00:00.000Z",
            "items": [{"productId": "p-1", "quantity": 2, "unitPriceCents": total // 2}],
            "totalCents": total,
            "state": "SP",
        }
    )


def build(spark: SparkSession, catalog: str, root: Path) -> dict[str, int]:
    store = LocalStore(root)
    load_bronze(spark, catalog, store)
    return build_silver(spark, catalog, store)


def rows(spark: SparkSession, catalog: str, name: str) -> list[tuple]:
    return sorted((tuple(r) for r in spark.table(f"{catalog}.silver.{name}").collect()), key=repr)


def test_002_ac_3_2_duplicate_event_ids_keep_the_earliest_received(spark: SparkSession, catalog: str, tmp_path: Path) -> None:
    eid = str(uuid.uuid4())
    other = str(uuid.uuid4())
    events_file(
        tmp_path,
        [
            line(track(eid, userId="late-copy"), "2026-11-27T12:00:05Z"),
            line(track(eid, userId="first-copy"), "2026-11-27T12:00:01Z"),
            line(track(other, ts="2026-11-25T08:00:00Z"), "2026-11-27T12:00:02Z"),  # arrived out of order
        ],
    )

    counts = build(spark, catalog, tmp_path)

    events = {r.event_id: r for r in spark.table(f"{catalog}.silver.events").collect()}
    assert counts["events"] == 2 and set(events) == {eid, other}
    assert events[eid].user_id == "first-copy"
    assert events[eid].received_at == datetime(2026, 11, 27, 12, 0, 1)
    assert events[other].event_ts == datetime(2026, 11, 25, 8, 0)
    assert events[eid].name == "purchase" and events[eid].numeric_properties == {"total": 129.9}
    assert json.loads(events[eid].properties) == {"total": 129.9, "currency": "BRL"}


def test_002_ac_3_2_invalid_events_go_to_quarantine_with_a_reason(spark: SparkSession, catalog: str, tmp_path: Path) -> None:
    good = str(uuid.uuid4())
    bad_name = str(uuid.uuid4())
    key = events_file(
        tmp_path,
        [
            line(track(good), "2026-11-27T12:00:00Z"),
            line(track(bad_name, name="Add To Cart"), "2026-11-27T12:00:01Z"),
            line(track("not-a-uuid", properties={"cart": {"items": 2}}), "2026-11-27T12:00:02Z"),
            "{this is not json",
        ],
    )

    counts = build(spark, catalog, tmp_path)  # the job does not fail

    assert counts["events"] == 1 and counts["events_quarantine"] == 3
    quarantine = {r.raw: r for r in spark.table(f"{catalog}.silver.events_quarantine").collect()}
    by_id = {r.event_id: r for r in quarantine.values()}
    assert by_id[bad_name].reason == "name: must be snake_case"
    assert "eventId: must be a UUID" in by_id["not-a-uuid"].reasons
    assert any(r.startswith("properties:") for r in by_id["not-a-uuid"].reasons)
    assert quarantine["{this is not json"].reason.startswith("raw: invalid JSON")
    assert {r.source_file for r in quarantine.values()} == {key}  # nothing vanishes: each bad line is kept as is


def test_002_ac_2_5_the_same_event_id_from_two_files_appears_once(spark: SparkSession, catalog: str, tmp_path: Path) -> None:
    eid = str(uuid.uuid4())
    xid = str(uuid.uuid4())
    events_file(tmp_path, [line(track(eid), "2026-11-27T12:00:00Z"), line(exposure(xid), "2026-11-27T12:00:00Z")])
    events_file(tmp_path, [line(track(eid), "2026-11-28T00:00:01Z"), line(exposure(xid), "2026-11-28T00:00:01Z")], day="2026-11-28")

    build(spark, catalog, tmp_path)

    assert spark.table(f"{catalog}.bronze.events_raw").count() == 4
    ids = [r.event_id for r in spark.table(f"{catalog}.silver.events").collect()]
    assert sorted(ids) == sorted([eid, xid])
    (exp,) = spark.table(f"{catalog}.silver.exposures").collect()
    assert (exp.event_id, exp.experiment_key, exp.variant_key, exp.config_version) == (xid, "checkout-button", "treatment", 3)
    assert exp.exposed_at == datetime(2026, 11, 27, 14, 58)  # -03:00 converted to UTC


def test_orders_are_deduplicated_by_order_id(spark: SparkSession, catalog: str, tmp_path: Path) -> None:
    write(tmp_path, "silver-landing/orders/2026-11-27T12:00:00.000Z-a.ndjson.gz", [order("o-1", 1000), order("o-2")])
    # The ETL wrote o-1 again after a failed `loaded` mark (D4).
    write(tmp_path, "silver-landing/orders/2026-11-27T12:05:00.000Z-b.ndjson.gz", [order("o-1", 1000), order("o-3")])

    counts = build(spark, catalog, tmp_path)

    got = {r.order_id: r for r in spark.table(f"{catalog}.silver.orders").collect()}
    assert counts["orders"] == 3 and set(got) == {"o-1", "o-2", "o-3"}
    assert got["o-1"].source_file.endswith("-a.ndjson.gz")
    assert got["o-1"].total_cents == 1000 and got["o-1"].state == "SP"
    assert [tuple(i) for i in got["o-1"].items] == [("p-1", 2, 500)]
    assert set(spark.table(f"{catalog}.silver.orders").columns) == {
        "order_id", "user_id", "placed_at", "total_cents", "state", "items", "source_file"
    }


def test_002_ac_3_4_an_order_with_personal_data_stops_the_job(spark: SparkSession, catalog: str, tmp_path: Path) -> None:
    raw = json.loads(order("o-9"))
    raw["customer"] = {"name": "Maria Teste", "address": {"street": "Rua Ficticia 1", "city": "X", "state": "SP"}}
    write(tmp_path, "silver-landing/orders/2026-11-27T12:00:00.000Z-pii.ndjson.gz", [json.dumps(raw)])

    with pytest.raises(ValueError, match="outside cleanOrderSchema") as err:
        build(spark, catalog, tmp_path)

    assert "Maria" not in str(err.value) and "Rua" not in str(err.value)
    assert spark.table(f"{catalog}.silver.orders").count() == 0


def test_config_changes_are_typed(spark: SparkSession, catalog: str, tmp_path: Path) -> None:
    change = {
        "id": str(uuid.uuid4()),
        "project_id": str(uuid.uuid4()),
        "actor_id": str(uuid.uuid4()),
        "action": "update",
        "resource_type": "flag",
        "resource_id": str(uuid.uuid4()),
        "before": {"enabled": False},
        "after": {"enabled": True},
        "created_at": "2026-11-27T10:00:00.000001Z",
        "updated_at": "2026-11-27T10:00:00.000001Z",
    }
    write(tmp_path, "bronze/config_changes_raw/2026-11-27T10:00:00.000001Z_x.ndjson.gz", [json.dumps(change)])

    build(spark, catalog, tmp_path)

    (row,) = spark.table(f"{catalog}.silver.config_changes").collect()
    assert (row.id, row.action, row.resource_type) == (change["id"], "update", "flag")
    assert json.loads(row.before_json) == {"enabled": False} and json.loads(row.after_json) == {"enabled": True}
    assert row.created_at == datetime(2026, 11, 27, 10, 0, 0, 1)


SILVER_TABLES = ("events", "events_quarantine", "exposures", "orders", "config_changes")


def test_002_ac_3_5_building_twice_gives_identical_tables(spark: SparkSession, catalog: str, tmp_path: Path) -> None:
    eid = str(uuid.uuid4())
    events_file(tmp_path, [line(track(eid), "2026-11-27T12:00:01Z"), line(track(eid), "2026-11-27T12:00:01Z"), "{bad"])
    events_file(tmp_path, [line(track(eid), "2026-11-27T12:00:01Z"), line(exposure(str(uuid.uuid4())), "2026-11-27T12:00:03Z")])
    write(tmp_path, "silver-landing/orders/2026-11-27T12:00:00.000Z-a.ndjson.gz", [order("o-1"), order("o-1", 2000)])
    write(tmp_path, "bronze/config_changes_raw/2026-11-27T10:00:00.000001Z_x.ndjson.gz", [json.dumps({
        "id": "c-1", "project_id": "p", "actor_id": "a", "action": "create", "resource_type": "flag",
        "resource_id": "r", "before": None, "after": {"k": 1}, "created_at": "2026-11-27T10:00:00.000001Z",
        "updated_at": "2026-11-27T10:00:00.000001Z",
    })])

    build(spark, catalog, tmp_path)
    first = {name: rows(spark, catalog, name) for name in SILVER_TABLES}
    build(spark, catalog, tmp_path)
    second = {name: rows(spark, catalog, name) for name in SILVER_TABLES}
    assert second == first

    # From scratch: drop the silver and rebuild from the same bronze.
    for name in SILVER_TABLES:
        spark.sql(f"DROP TABLE {catalog}.silver.{name} PURGE")
    build_silver(spark, catalog, LocalStore(tmp_path))
    assert {name: rows(spark, catalog, name) for name in SILVER_TABLES} == first
    assert all(first[name] for name in SILVER_TABLES)


@pytest.mark.parametrize(
    "patch",
    [
        {"placedAt": "not-a-date"},
        {"items": [{"productId": "p-1", "quantity": 1}]},
        {"items": [{"productId": None, "quantity": 1, "unitPriceCents": 10}]},
        {"items": [None]},
        {"items": []},
    ],
)
def test_002_ac_3_4_orders_with_missing_fields_stop_the_job(
    spark: SparkSession, catalog: str, tmp_path: Path, patch: dict[str, object]
) -> None:
    raw = {**json.loads(order("o-7")), **patch, "userId": "Maria Teste"}
    write(tmp_path, "silver-landing/orders/2026-11-27T12:00:00.000Z-bad.ndjson.gz", [json.dumps(raw)])

    with pytest.raises(ValueError, match="outside cleanOrderSchema") as err:
        build(spark, catalog, tmp_path)

    assert "Maria" not in str(err.value) and "o-7" not in str(err.value)
    assert spark.table(f"{catalog}.silver.orders").count() == 0


def test_002_ac_3_2_malformed_typed_fields_are_quarantined_and_never_raise(
    spark: SparkSession, catalog: str, tmp_path: Path
) -> None:
    good = str(uuid.uuid4())
    text_version = str(uuid.uuid4())
    huge_version = str(uuid.uuid4())
    events_file(
        tmp_path,
        [
            line(track(good), "2026-11-27T12:00:00Z"),
            line({**exposure(text_version), "configVersion": "three"}, "2026-11-27T12:00:01Z"),
            line({**exposure(huge_version), "configVersion": 1e30}, "2026-11-27T12:00:02Z"),
            line(track(str(uuid.uuid4()), eventId={"id": 1}, properties=[1, 2]), "2026-11-27T12:00:03Z"),
        ],
    )

    counts = build(spark, catalog, tmp_path)  # the job does not fail

    assert counts["events"] == 1 and counts["events_quarantine"] == 3
    quarantined = {r.event_id for r in spark.table(f"{catalog}.silver.events_quarantine").collect()}
    assert {text_version, huge_version} <= quarantined

    # The typed projection itself must not raise on the invalid rows, whatever order Catalyst
    # evaluates the filter and the projection in: run it on every bronze line, unfiltered.
    checked = with_verdict(spark.table(f"{catalog}.bronze.events_raw"))
    typed = {r.event_id: r for r in typed_events(checked).collect()}
    assert typed[text_version].config_version is None
    assert typed[huge_version].config_version is None
    assert typed[good].event_type == "track"
