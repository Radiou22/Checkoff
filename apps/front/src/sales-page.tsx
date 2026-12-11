import { useEffect, useRef, useState } from 'react';

import type { DocumentType, SaleSummary } from '@checkoff/contracts';

import type { checkoutApi } from './api.js';
import { ApiError, downloadPdf } from './api.js';
import { displayError, displayPrice } from './components.js';
import { Messages } from './register-panels.js';

type SalesApi = Pick<ReturnType<typeof checkoutApi>, 'pdf' | 'recent'>;

const documentLabels: Record<DocumentType, string> = { invoice: 'Facture', ticket: 'Ticket' };

/**
 * Ventes de toutes les caisses, pour les rôles qui les consultent sans vendre (comptable,
 * accueil) : ticket ou facture en PDF de chaque vente encaissée.
 */
export function SalesPage({
  api,
  onExpired,
}: Readonly<{ api: SalesApi; onExpired: (message?: string) => void }>) {
  const [sales, setSales] = useState<SaleSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [downloading, setDownloading] = useState('');
  const [error, setError] = useState('');
  const locked = useRef(false);

  function fail(error_: unknown): void {
    if (error_ instanceof ApiError && error_.status === 401) onExpired();
    else setError(displayError(error_));
  }

  useEffect(() => {
    let current = true;

    void api
      .recent()
      .then(({ items }) => {
        if (current) setSales(items);
      })
      .catch((error_: unknown) => {
        if (!current) return;
        if (error_ instanceof ApiError && error_.status === 401) onExpired();
        else setError(displayError(error_));
      })
      .finally(() => {
        if (current) setLoading(false);
      });

    return () => {
      current = false;
    };
  }, [api, onExpired]);

  async function download(id: string, type: DocumentType): Promise<void> {
    if (locked.current) return;

    locked.current = true;
    setDownloading(`${type}:${id}`);
    setError('');
    try {
      downloadPdf(await api.pdf(id, type), `${type}-${id}.pdf`);
    } catch (error_) {
      fail(error_);
    } finally {
      locked.current = false;
      setDownloading('');
    }
  }

  return (
    <main className="management">
      <div className="management-heading">
        <h1>Ventes</h1>
      </div>
      <Messages error={error} notice="" />
      <section aria-label="Ventes de toutes les caisses" className="panel management-list">
        {loading && <p role="status">Chargement des ventes…</p>}
        {!loading && !error && sales.length === 0 && <p>Aucune vente enregistrée.</p>}
        {sales.length > 0 && (
          <ul className="sales-list">
            {sales.map((sale) => (
              <li key={sale.id}>
                <span>
                  <strong>{displayPrice(sale.totals.totalCents)}</strong>
                  <small>
                    {new Date(sale.createdAt).toLocaleString('fr-FR')} ·{' '}
                    {sale.status === 'paid' ? 'Encaissée' : 'Ouverte'}
                  </small>
                </span>
                {sale.status === 'paid' && (
                  <span className="actions">
                    {(['ticket', 'invoice'] as const).map((type) => (
                      <button
                        aria-busy={downloading === `${type}:${sale.id}`}
                        disabled={downloading !== ''}
                        key={type}
                        onClick={() => void download(sale.id, type)}
                        type="button"
                      >
                        {documentLabels[type]} PDF
                      </button>
                    ))}
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    </main>
  );
}
