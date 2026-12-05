{{ config(enabled=var('features_author_ready', false)) }}
-- 003/AC-1.2 (plan-features D3): once the author marks the features ready, no row may keep an
-- empty map or the 'unset' version.
select 'user' as model, environment_id, user_id as key
from {{ ref('user_features') }}
where cardinality(features) = 0 or feature_schema_version = 'unset'
union all
select 'product', environment_id, product_id
from {{ ref('product_features') }}
where cardinality(features) = 0 or feature_schema_version = 'unset'
