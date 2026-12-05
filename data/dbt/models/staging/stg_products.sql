-- Product catalog per project (spec 003, FR-001), keyed by the public `prd-NNNN` id.
select
  cast(project_id as varchar) as project_id,
  cast(product_id as varchar) as product_id,
  cast(category as varchar) as category,
  cast(price_cents as integer) as price_cents,
  cast(active as boolean) as active
from {{ lever_input('products') }}
