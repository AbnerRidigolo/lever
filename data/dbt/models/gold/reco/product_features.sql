{{ config(properties={'partitioning': "ARRAY['day(data_through)']"}) }}
{#
  Product features per data_through (spec 003, 7.2 and 8.2): one row per product of the
  catalog of the environment's project, with the same contract as user_features
  (plan-features D2). The feature definitions are reserved for the author (section 8.1); until
  the var `features_author_ready` is true, every product gets an empty map and version 'unset' (D3).
#}
with inputs as (
  select * from {{ ref('reco_feature_inputs') }}
),

catalog as (
  select
    c.environment_id,
    p.product_id,
    p.category,
    p.price_cents,
    p.active,
    c.data_through
  from {{ ref('reco_data_through') }} as c
  join {{ ref('stg_environments') }} as e on e.environment_id = c.environment_id
  join {{ ref('stg_products') }} as p on p.project_id = e.project_id
),

-- AUTHOR: feature definitions (spec 003, section 8.1)
-- One row per (environment_id, product_id) of `catalog`, with `features MAP(VARCHAR, DOUBLE)`
-- and `feature_schema_version VARCHAR`, computed only from `inputs` and `catalog`.
author_features as (
{%- if var('features_author_ready', false) %}
  {{ exceptions.raise_compiler_error('not implemented: reserved for author (product_features)') }}
{%- else %}
  select
    environment_id,
    product_id,
    cast(map() as map(varchar, double)) as features,
    'unset' as feature_schema_version
  from catalog
{%- endif %}
)
-- END AUTHOR

select
  c.environment_id,
  c.product_id,
  c.data_through,
  cast(a.feature_schema_version as varchar) as feature_schema_version,
  cast(a.features as map(varchar, double)) as features
from catalog as c
join author_features as a
  on a.environment_id = c.environment_id and a.product_id = c.product_id
