"""Silver validation of collector events with native Spark expressions (D5).

The rules mirror ``collectorEventSchema`` in ``@lever/schemas`` (Zod):

- ``type`` is ``"track"`` or ``"exposure"`` (discriminated union);
- common fields: ``eventId`` (UUID, Zod's pattern), ``userId`` (string, 1..256), ``timestamp``
  (ISO datetime with ``Z`` or an offset, seconds required), ``sdk`` (``name == "@lever/sdk"``,
  ``version`` string 1..32);
- track: ``name`` snake_case 1..64; ``properties`` optional, else an object with at most 32 keys
  (1..64 chars each) whose values are strings (max 1024), finite numbers, booleans or lists of at
  most 100 strings of at most 64 chars (003/Q10, ``purchase.productIds``);
- exposure: ``experimentKey`` / ``variantKey`` kebab-case 1..64, ``configVersion`` safe integer >= 1.

Lengths are counted in Unicode code points, as Zod 4 does. Numbers are compared as doubles, as
``JSON.parse`` reads them. Unknown keys are allowed (Zod strips them). Duplicate JSON keys keep the
last value, as ``JSON.parse`` does (``spark.sql.variant.allowDuplicateKeys``).

``data/contracts/event-cases.json`` (generated from the Zod schema) is the shared contract:
``tests/test_validation.py`` requires the same verdict for every case.
"""

from __future__ import annotations

from pyspark.sql import Column, DataFrame, SparkSession
from pyspark.sql import functions as F

# Java regexes; `\z` because Java's `$` also matches before a trailing newline (JS's does not).
UUID_PATTERN = (
    r"^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}"
    r"|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)\z"
)
_DATE = (
    r"(?:(?:\d\d[2468][048]|\d\d[13579][26]|\d\d0[48]|[02468][048]00|[13579][26]00)-02-29"
    r"|\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\d|30)"
    r"|(?:02)-(?:0[1-9]|1\d|2[0-8])))"
)
DATETIME_PATTERN = rf"^{_DATE}T(?:(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|([+-](?:[01]\d|2[0-3]):[0-5]\d)))\z"
EVENT_NAME_PATTERN = r"^[a-z][a-z0-9_]{0,63}\z"
RESOURCE_KEY_PATTERN = r"^[a-z0-9]+(?:-[a-z0-9]+)*\z"

MAX_PROPERTIES = 32
MAX_PROPERTY_STRING = 1024
MAX_PROPERTY_ARRAY = 100
MAX_PROPERTY_ARRAY_ITEM = 64
MAX_SAFE_INTEGER = 9007199254740991
NUMBER_TYPES = ("BIGINT", "DOUBLE")  # plus DECIMAL(p,s)


def configure(spark: SparkSession) -> None:
    """Session settings the rules rely on (UTC timestamps, JSON.parse-like duplicate keys)."""
    spark.conf.set("spark.sql.session.timeZone", "UTC")
    spark.conf.set("spark.sql.variant.allowDuplicateKeys", "true")


def _get(path: str) -> Column:
    return F.expr(f"variant_get(v, '{path}', 'variant')")


def _type(path: str) -> Column:
    """Variant type of a path: NULL when missing, VOID for JSON null, STRING, BIGINT, OBJECT<...>..."""
    return F.expr(f"schema_of_variant(variant_get(v, '{path}', 'variant'))")


def _string(path: str) -> Column:
    return F.when(_type(path) == "STRING", F.expr(f"try_variant_get(v, '{path}', 'string')"))


def _is_number_type(t: Column) -> Column:
    return t.isin(*NUMBER_TYPES) | t.startswith("DECIMAL")


def _string_rule(path: str, field: str, min_len: int, max_len: int) -> list[tuple[Column, str]]:
    s = _string(path)
    return [
        (s.isNull(), f"{field}: must be a string"),
        (s.isNotNull() & ((F.length(s) < min_len) | (F.length(s) > max_len)), f"{field}: length must be {min_len}..{max_len}"),
    ]


def _pattern_rule(path: str, field: str, pattern: str, message: str) -> list[tuple[Column, str]]:
    s = _string(path)
    return [(s.isNull(), f"{field}: must be a string"), (s.isNotNull() & ~s.rlike(pattern), f"{field}: {message}")]


def _common_rules() -> list[tuple[Column, str]]:
    sdk_name = _string("$.event.sdk.name")
    return [
        *_pattern_rule("$.event.eventId", "eventId", UUID_PATTERN, "must be a UUID"),
        *_string_rule("$.event.userId", "userId", 1, 256),
        *_pattern_rule("$.event.timestamp", "timestamp", DATETIME_PATTERN, "must be an ISO datetime with offset"),
        (~F.coalesce(_type("$.event.sdk").startswith("OBJECT"), F.lit(False)), "sdk: must be an object"),
        (_type("$.event.sdk").startswith("OBJECT") & ~F.coalesce(sdk_name == "@lever/sdk", F.lit(False)), "sdk.name: must be @lever/sdk"),
        *[
            (_type("$.event.sdk").startswith("OBJECT") & cond, reason)
            for cond, reason in _string_rule("$.event.sdk.version", "sdk.version", 1, 32)
        ],
    ]


def _track_rules() -> list[tuple[Column, str]]:
    props_type = _type("$.event.properties")
    is_object = F.coalesce(props_type.startswith("OBJECT"), F.lit(False))
    entries = F.expr("map_entries(try_variant_get(v, '$.event.properties', 'map<string,variant>'))")
    return [
        *_pattern_rule("$.event.name", "name", EVENT_NAME_PATTERN, "must be snake_case"),
        (props_type.isNotNull() & ~is_object, "properties: must be an object"),
        (is_object & (F.size(entries) > MAX_PROPERTIES), f"properties: at most {MAX_PROPERTIES} properties"),
        (
            is_object & F.exists(entries, _entry_invalid),
            (
                "properties: keys must be 1..64 chars and values strings (max 1024), finite numbers,"
                " booleans or lists of strings"
            ),
        ),
    ]


def _entry_invalid(e: Column) -> Column:
    t = F.schema_of_variant(e["value"])
    key_len = F.length(e["key"])
    str_len = F.length(F.try_variant_get(e["value"], "$", "string"))
    finite = F.abs(F.try_variant_get(e["value"], "$", "double")) <= F.lit(1.7976931348623157e308)
    items = F.try_variant_get(e["value"], "$", "array<variant>")
    string_list = (
        t.startswith("ARRAY")
        & (F.size(items) <= MAX_PROPERTY_ARRAY)
        & F.forall(
            items,
            lambda i: (F.schema_of_variant(i) == "STRING")
            & (F.length(F.try_variant_get(i, "$", "string")) <= MAX_PROPERTY_ARRAY_ITEM),
        )
    )
    ok_value = (
        ((t == "STRING") & (str_len <= MAX_PROPERTY_STRING))
        | (t == "BOOLEAN")
        | (_is_number_type(t) & F.coalesce(finite, F.lit(False)))
        | string_list
    )
    return (key_len < 1) | (key_len > 64) | ~F.coalesce(ok_value, F.lit(False))


def _exposure_rules() -> list[tuple[Column, str]]:
    version_type = _type("$.event.configVersion")
    version = F.expr("try_variant_get(v, '$.event.configVersion', 'double')")
    is_int = (
        F.coalesce(_is_number_type(version_type), F.lit(False))
        & (version == F.floor(version))
        & (version >= 1)
        & (version <= MAX_SAFE_INTEGER)
    )
    rules: list[tuple[Column, str]] = []
    for path, field in (("$.event.experimentKey", "experimentKey"), ("$.event.variantKey", "variantKey")):
        rules += _pattern_rule(path, field, RESOURCE_KEY_PATTERN, "must be kebab-case")
        s = _string(path)
        rules.append((s.isNotNull() & (F.length(s) > 64), f"{field}: length must be 1..64"))
    rules.append((~F.coalesce(is_int, F.lit(False)), "configVersion: must be an integer >= 1"))
    return rules


def _reasons(rules: list[tuple[Column, str]], applies: Column) -> Column:
    return F.array(*[F.when(applies & F.coalesce(cond, F.lit(False)), F.lit(reason)) for cond, reason in rules])


def with_verdict(lines: DataFrame) -> DataFrame:
    """Adds ``v`` (the parsed landing line) and ``reasons`` (empty array = valid).

    ``lines`` needs ``raw`` (the landing line ``{event, receivedAt, environmentId, apiKeyId}``)
    and the bronze columns ``received_at``, ``environment_id``, ``api_key_id``.
    """
    parsed = lines.withColumn("v", F.expr("try_parse_json(raw)"))
    event_type = _string("$.event.type")
    is_object = F.coalesce(_type("$.event").startswith("OBJECT"), F.lit(False))
    known = is_object & event_type.isin("track", "exposure")
    gate = [
        (F.col("v").isNull(), "raw: invalid JSON"),
        (F.col("v").isNotNull() & ~is_object, "event: must be an object"),
        (is_object & ~F.coalesce(event_type.isin("track", "exposure"), F.lit(False)), "type: must be track or exposure"),
    ]
    record = [
        (F.col("received_at").isNull(), "receivedAt: missing or invalid"),
        (~F.coalesce(F.col("environment_id").rlike(UUID_PATTERN), F.lit(False)), "environmentId: must be a UUID"),
        (~F.coalesce(F.col("api_key_id").rlike(UUID_PATTERN), F.lit(False)), "apiKeyId: must be a UUID"),
    ]
    all_reasons = F.concat(
        _reasons(gate, F.lit(True)),
        _reasons(record, F.col("v").isNotNull()),
        _reasons(_common_rules(), known),
        _reasons(_track_rules(), known & (event_type == "track")),
        _reasons(_exposure_rules(), known & (event_type == "exposure")),
    )
    return parsed.withColumn("reasons", F.filter(all_reasons, lambda r: r.isNotNull()))


def parse_timestamp(col: Column) -> Column:
    """ISO datetime (already validated) -> UTC TIMESTAMP, truncated to microseconds.

    Spark's own cast rejects offsets beyond +-18:00, which the Zod pattern allows, so the offset is
    applied by hand. Never raises: an unparseable value gives NULL.
    """
    pattern = r"^(.*?)(Z|([+-])(\d\d):(\d\d))$"
    local = F.regexp_extract(col, pattern, 1).try_cast("timestamp")
    sign = F.when(F.regexp_extract(col, pattern, 3) == "-", F.lit(-1)).otherwise(F.lit(1))
    minutes = F.regexp_extract(col, pattern, 4).try_cast("int") * 60 + F.regexp_extract(col, pattern, 5).try_cast("int")
    offset = F.when(F.regexp_extract(col, pattern, 2) == "Z", F.lit(0)).otherwise(sign * minutes)
    return F.timestamp_add("MINUTE", -offset, local)
