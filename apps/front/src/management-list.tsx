import { useState } from 'react';

import type { Article } from '@checkoff/contracts';

import { matchingArticles } from './components.js';

export function ManagementList({
  choose,
  disabled,
  items,
  measure,
  measureLabel,
  selected,
}: Readonly<{
  choose: (article: Article) => void;
  disabled: boolean;
  items: Article[];
  measure: (article: Article) => string;
  measureLabel: string;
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
                  className="management-row"
                  disabled={disabled}
                  onClick={() => {
                    choose(article);
                  }}
                  type="button"
                >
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
