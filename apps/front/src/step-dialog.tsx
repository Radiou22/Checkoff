import type { KeyboardEvent, ReactNode } from 'react';
import { useEffect, useId, useRef } from 'react';

import { CloseButton } from './components.js';

const focusable = 'button, input, select, textarea, a[href], [tabindex]:not([tabindex="-1"])';

function stepState(index: number, step: number): 'current' | 'done' | 'next' {
  if (index < step) return 'done';
  return index === step ? 'current' : 'next';
}

function focusTargets(container: HTMLElement): HTMLElement[] {
  return [...container.querySelectorAll<HTMLElement>(focusable)].filter(
    (element) => !element.matches(':disabled'),
  );
}

/** Premier champ de l'étape, sinon son action principale. */
function focusStep(container: HTMLElement): void {
  const target =
    container.querySelector<HTMLElement>('.step-dialog-content :is(input, select, textarea)') ??
    container.querySelector<HTMLElement>('.step-dialog-footer .primary') ??
    container;

  target.focus();
}

/**
 * Fenêtre modale découpée en étapes, sur le modèle de l'assistant de configuration de macOS : croix
 * de fermeture en haut à droite, titre centré suivi d'un petit rond par étape (l'étape en cours
 * allongée), actions en bas à droite. Le fond assombri bloque la page : le focus ne quitte pas la
 * fenêtre tant qu'elle est ouverte.
 */
export function StepDialog({
  busy = false,
  children,
  description,
  label,
  messages,
  onClose,
  persistent,
  step,
  steps,
  title,
}: Readonly<{
  busy?: boolean;
  children: ReactNode;
  description?: ReactNode;
  label: string;
  messages?: ReactNode;
  onClose?: () => void;
  /** Contenu gardé monté d'une étape à l'autre (une caméra allumée, par exemple). */
  persistent?: ReactNode;
  step: number;
  steps: readonly string[];
  title: string;
}>) {
  const windowRef = useRef<HTMLDivElement>(null);
  const titleId = useId();

  useEffect(() => {
    const opener = document.activeElement;
    const root = document.documentElement;
    const scrollable = root.scrollHeight > root.clientHeight;

    root.classList.add('dialog-open');
    root.classList.toggle('dialog-scrollbar', scrollable);

    return () => {
      root.classList.remove('dialog-open', 'dialog-scrollbar');
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, []);

  useEffect(() => {
    if (windowRef.current) focusStep(windowRef.current);
  }, [step]);

  function close(): void {
    if (!busy) onClose?.();
  }

  function trapKeys(event: KeyboardEvent<HTMLDivElement>): void {
    if (event.key === 'Escape') {
      event.stopPropagation();
      close();
      return;
    }

    if (event.key !== 'Tab' || !windowRef.current) return;

    const targets = focusTargets(windowRef.current);
    const first = targets.at(0);
    const last = targets.at(-1);
    if (!first || !last) return;

    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }

  return (
    <div className="step-dialog-overlay" onKeyDown={trapKeys}>
      <div
        aria-describedby={description ? `${titleId}-description` : undefined}
        aria-label={label}
        aria-modal="true"
        className="step-dialog"
        ref={windowRef}
        role="dialog"
        tabIndex={-1}
      >
        <div className="step-dialog-header">
          {onClose && <CloseButton disabled={busy} onClose={close} />}
        </div>
        <div className="step-dialog-body">
          <div className="step-dialog-heading">
            <h2 id={titleId} key={`title:${String(step)}`}>
              {title}
            </h2>
            <ol
              aria-label={`Étape ${String(step + 1)} sur ${String(steps.length)}`}
              className="step-dialog-steps"
            >
              {steps.map((name, index) => (
                <li
                  aria-current={index === step ? 'step' : undefined}
                  data-state={stepState(index, step)}
                  key={name}
                  title={name}
                >
                  <span className="visually-hidden">{name}</span>
                </li>
              ))}
            </ol>
            {description && (
              <p
                className="muted"
                id={`${titleId}-description`}
                key={`description:${String(step)}`}
              >
                {description}
              </p>
            )}
          </div>
          {messages}
          {persistent}
          {/* Clé par étape : les champs d'une étape ne reprennent pas les valeurs de la précédente. */}
          <div className="step-dialog-content" key={`content:${String(step)}`}>
            {children}
          </div>
        </div>
      </div>
    </div>
  );
}

/** Actions d'une étape, alignées en bas à droite ; placées dans le formulaire de l'étape. */
export function StepFooter({ children }: Readonly<{ children: ReactNode }>) {
  return <div className="step-dialog-footer">{children}</div>;
}
