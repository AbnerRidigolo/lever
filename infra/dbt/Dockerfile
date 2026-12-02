# dbt for the gold layer: dbt-core and the Trino adapter, versions pinned in
# data/dbt/requirements.txt. The build context is data/dbt (see infra/docker-compose.yml).
# Used as: docker compose --profile lakehouse run --rm dbt <dbt command>
FROM python:3.13.17-slim-trixie

COPY requirements.txt /tmp/requirements.txt
RUN pip install --no-cache-dir -r /tmp/requirements.txt

# The project is mounted here at run time. Build output and logs stay out of the mount.
WORKDIR /workspace/dbt
ENV DBT_PROFILES_DIR=/workspace/dbt \
  DBT_TARGET_PATH=/tmp/dbt/target \
  DBT_LOG_PATH=/tmp/dbt/logs \
  DBT_SEND_ANONYMOUS_USAGE_STATS=false \
  PYTHONDONTWRITEBYTECODE=1

ENTRYPOINT ["dbt"]
