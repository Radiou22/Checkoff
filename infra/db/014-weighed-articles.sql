-- Articles vendus au poids : le prix est au kilo, la quantité d'une ligne et le stock en grammes.
ALTER TABLE catalog ADD COLUMN sold_by_weight boolean NOT NULL DEFAULT false;
-- La ligne garde le mode de vente de l'article au moment de la vente, comme son prix.
ALTER TABLE sale_lines ADD COLUMN sold_by_weight boolean NOT NULL DEFAULT false;
