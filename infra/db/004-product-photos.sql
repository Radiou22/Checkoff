-- Photo de face Open Food Facts de l'article, affichée en caisse et dans la base articles.
-- Seules les images servies par Open Food Facts en HTTPS sont acceptées.
ALTER TABLE catalog ADD COLUMN image_url text
    CHECK (image_url ~ '^https://images\.openfoodfacts\.org/' AND length(image_url) <= 500);

-- Les articles déjà importés récupèrent la photo enregistrée dans le référentiel.
UPDATE catalog c SET image_url = photo.url
FROM (
    SELECT gencod, COALESCE(details->>'image_front_small_url', details->>'image_front_url') AS url
    FROM open_food_facts
) photo
WHERE photo.gencod = c.gencod
  AND c.source = 'openfoodfacts'
  AND photo.url ~ '^https://images\.openfoodfacts\.org/'
  AND length(photo.url) <= 500;

-- Invalide le cache Redis des fiches articles, qui ne contient pas encore la photo.
UPDATE catalog_revision SET revision = revision + 1;
