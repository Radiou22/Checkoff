import type { Role } from '@checkoff/contracts';

/** Nom de chaque rôle et ce qu'il permet, tels qu'affichés dans l'onglet Comptes. */
export const roleDetails: Readonly<Record<Role, { label: string; summary: string }>> = {
  accountant: {
    label: 'Comptable',
    summary: 'Consulte les ventes, les tickets, les factures et les rapports de clôture.',
  },
  admin: {
    label: 'Patron',
    summary: 'Tous les droits, dont la fiche magasin et les comptes de tous les rôles.',
  },
  cashier: {
    label: 'Caissier',
    summary: 'Vend, crée les cartes de fidélité, émet les factures et clôture sa caisse.',
  },
  department_manager: {
    label: 'Chef de rayon',
    summary: 'Gère la base articles (prix, TVA, vente au poids, photos) et corrige le stock.',
  },
  front_desk: {
    label: 'Accueil',
    summary: 'Gère les cartes de fidélité et retrouve les tickets et factures des ventes.',
  },
  head_cashier: {
    label: 'Chef de caisse',
    summary:
      'Vend, voit les ventes de toutes les caisses et les rapports de clôture, gère les cartes.',
  },
  manager: {
    label: 'Gérant',
    summary: 'Tous les droits sauf la fiche magasin ; gère les comptes des employés.',
  },
  stock_keeper: {
    label: 'Gestionnaire des stocks',
    summary: 'Corrige le stock des articles.',
  },
};
