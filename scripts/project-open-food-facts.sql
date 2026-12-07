CREATE TEMP MACRO clean_off(value) AS nullif(
    trim(left(trim(regexp_replace(replace(value, chr(0), ''), '\s+', ' ', 'g')), 120)), ''
);

CREATE TEMP MACRO localized_off(labels) AS coalesce(
    list_transform(list_filter(labels, lambda x : x.lang = 'fr' AND clean_off(x.text) IS NOT NULL), lambda x : clean_off(x.text))[1],
    list_transform(list_filter(labels, lambda x : x.lang = 'main' AND clean_off(x.text) IS NOT NULL), lambda x : clean_off(x.text))[1],
    list_transform(list_filter(labels, lambda x : clean_off(x.text) IS NOT NULL), lambda x : clean_off(x.text))[1]
);

CREATE TEMP VIEW checkoff_off_catalog AS
SELECT
    code AS gencod,
    coalesce(localized_off(product_name), localized_off(generic_name)) AS name,
    clean_off(brands) AS brand,
    coalesce(clean_off(string_split(categories, ',')[-1]), clean_off(categories_tags[-1])) AS category,
    clean_off(quantity) AS quantity
FROM read_parquet(getvariable('source'))
WHERE regexp_full_match(code, '[0-9]{8,14}')
  AND NOT coalesce(obsolete, false)
  AND name IS NOT NULL;
