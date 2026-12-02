# Spark for the pipeline jobs (bronze load, silver build). Spark 4.0 (Scala 2.13, Java 21,
# Python 3) with the Iceberg 1.10.1 runtime for Spark 4.0 and the AWS bundle (S3FileIO)
# baked in, so a job never downloads jars at run time. Jars come from Maven Central and are
# checked against pinned SHA-256 sums.
# Used as: docker compose --profile lakehouse run --rm spark lake-submit <job.py>
FROM apache/spark:4.0.5-scala2.13-java21-python3-ubuntu

USER root

ADD --chmod=644 \
  --checksum=sha256:2192a0881ed0f5773b5a83a8820d2b0b2069beec203028643a1c338551007f09 \
  https://repo1.maven.org/maven2/org/apache/iceberg/iceberg-spark-runtime-4.0_2.13/1.10.1/iceberg-spark-runtime-4.0_2.13-1.10.1.jar \
  /opt/spark/jars/

ADD --chmod=644 \
  --checksum=sha256:86bf20892ea5b4c17688f19b075399885f6aa5303f6b2dc9f491e76ceef9633b \
  https://repo1.maven.org/maven2/org/apache/iceberg/iceberg-aws-bundle/1.10.1/iceberg-aws-bundle-1.10.1.jar \
  /opt/spark/jars/

COPY --chmod=755 lake-submit.sh /usr/local/bin/lake-submit

# pytest for the job tests (data/spark/tests), run in this image:
# docker compose --profile lakehouse run --rm --no-deps spark run-spark-tests
RUN pip install --no-cache-dir pytest==8.4.2
COPY --chmod=755 run-spark-tests.sh /usr/local/bin/run-spark-tests

ENV PYTHONDONTWRITEBYTECODE=1 \
  PYTHONPATH=/opt/spark/python:/opt/spark/python/lib/py4j-0.10.9.9-src.zip
USER spark
