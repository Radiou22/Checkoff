import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { App } from './app.js';
import { CustomerDisplay } from './customer-display.js';
import './style.css';

const root = document.querySelector('#root');
if (!root) throw new Error('Élément racine introuvable.');
createRoot(root).render(
  <StrictMode>
    {/* Téléphone d'un client appairé à une caisse : son écran, sans connexion ni navigation. */}
    {globalThis.location.pathname.replace(/\/$/u, '') === '/afficheur' ? (
      <CustomerDisplay />
    ) : (
      <App />
    )}
  </StrictMode>,
);
