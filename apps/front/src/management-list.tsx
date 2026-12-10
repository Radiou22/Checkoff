import { useState } from 'react';

import type { Article } from '@checkoff/contracts';

import { matchingArticles, ProductPhoto } from './components.js';

export function ManagementList({
  choose,
  disabled,
  items,
  measure,
  measureLabel,
  photos = false,
  selected,
}: Readonly<{
  choose: (article: Article) => void;
  disabled: boolean;
  items: Article[];
  measure: (article: Article) => string;
  measureLabel: string;
  /** Affiche la photo de chaque article en tête de ligne, pour le reconnaître d'un coup d'œil. */
  photos?: boolean;
  selected?: string;
}>) {
  const [search, setSearch] = useState('');
  const visible = matchingArticles(items, search);

  return (
    <section aria-label="Liste des articles" className="panel management-list">
      <label className="field">
        Rechercher un article
        <input
          onChange={(event) => {
            setSearch(event.target.value);
          }}
          placeholder="Nom, marque ou GENCOD"
          type="search"
          value={search}
        />
      </label>
      {visible.length > 0 ? (
        <>
          <div aria-hidden="true" className="management-columns">
            <span>Article</span>
            <span>{measureLabel}</span>
          </div>
          <ul>
            {visible.map((article) => (
              <li key={article.gencod}>
                <button
                  aria-pressed={selected === article.gencod}
                  className={photos ? 'management-row with-photo' : 'management-row'}
                  disabled={disabled}
                  onClick={() => {
                    choose(article);
                  }}
                  type="button"
                >
                  {photos && <ProductPhoto article={article} className="row-photo" />}
                  <span>
                    <strong>{article.name}</strong>
                    <small>{[article.gencod, article.brand].join(' · ')}</small>
                  </span>
                  <span className="management-measure">{measure(article)}</span>
                </button>
              </li>
            ))}
          </ul>
        </>
      ) : (
        <p className="muted">Aucun article trouvé.</p>
      )}
    </section>
  );
}
