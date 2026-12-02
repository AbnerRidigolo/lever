"""Where the bronze landing files live: a local folder (tests) or the S3 bucket (Iceberg S3FileIO).

Both stores only list and read. Nothing here writes, moves or deletes a landing file (002/AC-3.1).
"""

from __future__ import annotations

import os
import shutil
import tempfile
from pathlib import Path
from typing import Protocol

from pyspark.sql import DataFrame, SparkSession
from pyspark.sql import functions as F

LANDING_SUFFIX = ".ndjson.gz"


class LandingStore(Protocol):
    def list_keys(self, prefix: str) -> list[str]:
        """Keys (relative to the bucket root) of the landing files under ``prefix``, sorted."""
        ...

    def copy_to(self, key: str, target: Path) -> None:
        """Copies the bytes of ``key`` to the local file ``target``, for Spark to read."""
        ...


class LocalStore:
    """Landing files in a local folder, laid out like the bucket. Used by the tests."""

    def __init__(self, root: Path) -> None:
        self.root = root

    def list_keys(self, prefix: str) -> list[str]:
        base = self.root / prefix
        if not base.exists():
            return []
        return sorted(
            p.relative_to(self.root).as_posix()
            for p in base.rglob(f"*{LANDING_SUFFIX}")
            if p.is_file()
        )

    def copy_to(self, key: str, target: Path) -> None:
        shutil.copyfile(self.root / key, target)


class S3Store:
    """Landing files in the lake bucket, read through Iceberg's S3FileIO (no Hadoop s3a in the image)."""

    def __init__(self, spark: SparkSession, bucket: str, properties: dict[str, str]) -> None:
        jvm = spark.sparkContext._jvm  # type: ignore[attr-defined]
        assert jvm is not None
        self._jvm = jvm
        self._gateway = spark.sparkContext._gateway  # type: ignore[attr-defined]
        self.bucket = bucket
        props = jvm.java.util.HashMap()
        for k, v in properties.items():
            props.put(k, v)
        self._io = jvm.org.apache.iceberg.aws.s3.S3FileIO()
        self._io.initialize(props)

    def _location(self, key: str) -> str:
        return f"s3://{self.bucket}/{key}"

    def list_keys(self, prefix: str) -> list[str]:
        root = f"s3://{self.bucket}/"
        it = self._io.listPrefix(self._location(prefix)).iterator()
        keys: list[str] = []
        while it.hasNext():
            location = str(it.next().location())
            if location.endswith(LANDING_SUFFIX) and location.startswith(root):
                keys.append(location[len(root) :])
        return sorted(keys)

    def copy_to(self, key: str, target: Path) -> None:
        stream = self._io.newInputFile(self._location(key)).newStream()
        try:
            no_options = self._gateway.new_array(self._jvm.java.nio.file.CopyOption, 0)
            self._jvm.java.nio.file.Files.copy(
                stream, self._jvm.java.nio.file.Paths.get(str(target), self._gateway.new_array(self._jvm.java.lang.String, 0)), no_options
            )
        finally:
            stream.close()


def s3_store_from_env(spark: SparkSession) -> S3Store:
    """The bucket store configured from the same LAKE_* variables lake-submit uses."""
    return S3Store(
        spark,
        os.environ["LAKE_BUCKET"],
        {
            "s3.endpoint": os.environ["LAKE_S3_ENDPOINT"],
            "s3.path-style-access": "true",
            "client.region": os.environ["LAKE_S3_REGION"],
        },
    )



def read_landing_lines(
    spark: SparkSession, store: LandingStore, keys: str | list[str], workdir: Path
) -> DataFrame | None:
    """Non-blank lines of the given landing files as (value, source_file); None if there is none.

    ``keys`` is a list of keys, or a prefix whose files are all read.

    Files are copied to ``workdir`` under plain names (keys hold '=' and ':', which Spark paths
    would mangle) and mapped back to their key by file name.
    """
    if isinstance(keys, str):
        keys = store.list_keys(keys)
    if not keys:
        return None
    workdir = Path(tempfile.mkdtemp(prefix="landing-", dir=workdir))  # one folder per call: no name clashes
    local: dict[str, str] = {}
    for i, key in enumerate(keys):
        name = f"landing-{i:08d}{LANDING_SUFFIX}"
        store.copy_to(key, workdir / name)
        local[name] = key
    mapping = spark.createDataFrame(list(local.items()), "local_name STRING, source_file STRING")
    return (
        spark.read.text([str(workdir / name) for name in local])
        .withColumn("local_name", F.regexp_extract(F.input_file_name(), r"([^/]+)$", 1))
        .where(F.length(F.trim("value")) > 0)
        .join(F.broadcast(mapping), "local_name")
        .select("value", "source_file")
    )
