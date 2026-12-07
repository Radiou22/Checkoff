#!/usr/bin/env bash
set -euo pipefail

if [[ $# -ne 1 || ! -s "$1" ]]; then
  printf '%s\n' 'Usage : bash scripts/load-open-food-facts.sh catalogue.csv' >&2
  exit 1
fi

{
  cat <<'SQL'
BEGIN;
CREATE TEMP TABLE off_stage (gencod text, name text, brand text, category text, quantity text) ON COMMIT DROP;
COPY off_stage FROM STDIN WITH (FORMAT csv, HEADER MATCH);
SQL
  cat -- "$1"
  printf '%s\n' '\.'
  cat <<'SQL'
INSERT INTO open_food_facts (gencod, name, brand, category, quantity)
SELECT gencod, name, nullif(brand, 'null'), nullif(category, 'null'), nullif(quantity, 'null')
FROM off_stage
WHERE lower(name) <> 'null'
ON CONFLICT (gencod) DO NOTHING;
COMMIT;
ANALYZE open_food_facts;
SELECT count(*) AS products_in_reference FROM open_food_facts;
SQL
} | docker compose exec -T postgres psql -X --set=ON_ERROR_STOP=1 -U checkoff -d checkoff
