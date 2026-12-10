-- Rôles du magasin : en plus du patron (admin) et du caissier, gérant, chef de caisse, chef de
-- rayon, gestionnaire des stocks, accueil et comptable. Les comptes existants gardent leur rôle.
ALTER TABLE accounts DROP CONSTRAINT accounts_role_check;
ALTER TABLE accounts ADD CONSTRAINT accounts_role_check CHECK (
  role IN (
    'admin', 'manager', 'head_cashier', 'cashier',
    'department_manager', 'stock_keeper', 'front_desk', 'accountant'
  )
);
