{{ config(properties={'partitioning': "ARRAY['day(data_through)']"}) }}
{#
  User features per data_through (spec 003, 7.2 and 8.2). Fixed contract, read by `ml` and by
  the online load (plan-features D2): environment_id, user_id, data_through,
  feature_schema_version and `features MAP(VARCHAR, DOUBLE)`.
  The feature definitions are reserved for the author (section 8.1): until the var
  `features_author_ready` is true, every user gets an empty map and version 'unset', which the
  online load does not publish (D3).
#}
with inputs as (
  select * from {{ ref('reco_feature_inputs') }}
),

users as (
  select distinct environment_id, user_id, data_through
  from inputs
),

-- AUTHOR: feature definitions (spec 003, section 8.1)
-- One row per (environment_id, user_id) of `users`, with `features MAP(VARCHAR, DOUBLE)` and
-- `feature_schema_version VARCHAR`, computed only from `inputs` (events before data_through).
author_features as (
{%- if var('features_author_ready', false) %}
  {{ exceptions.raise_compiler_error('not implemented: reserved for author (user_features)') }}
{%- else %}
  select
    environment_id,
    user_id,
    cast(map() as map(varchar, double)) as features,
    'unset' as feature_schema_version
  from users
{%- endif %}
)
-- END AUTHOR

select
  u.environment_id,
  u.user_id,
  u.data_through,
  cast(a.feature_schema_version as varchar) as feature_schema_version,
  cast(a.features as map(varchar, double)) as features
from users as u
join author_features as a
  on a.environment_id = u.environment_id and a.user_id = u.user_id
