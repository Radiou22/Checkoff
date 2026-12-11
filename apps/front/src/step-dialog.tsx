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
    container.querySelector<HTMLElement>('.step-dialog-body :is(input, select, textarea)') ??
    container.querySelector<HTMLElement>('.step-dialog-footer .primary') ??
    container;

  target.focus();
}

/**
 * Fenêtre modale découpée en étapes, sur le modèle de l'assistant de configuration de macOS :
 * étapes en haut à gauche, croix de fermeture en haut à droite, actions en bas à droite. Le fond
 * reste transparent mais bloque la page : le focus ne quitte pas la fenêtre tant qu'elle est ouverte.
 */
export function StepDialog({
  busy = false,
  children,
  description,
  label,
  messages,
  onClose,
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
  step: number;
  steps: readonly string[];
  title: string;
}>) {
  const windowRef = useRef<HTMLDivElement>(null);
  const titleId = useId();

  useEffect(() => {
    const opener = document.activeElement;

    return () => {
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
          <ol aria-label="Étapes" className="step-dialog-steps">
            {steps.map((name, index) => (
              <li
                aria-current={index === step ? 'step' : undefined}
                data-state={stepState(index, step)}
                key={name}
              >
                <span aria-hidden="true" className="step-dialog-number">
                  {index + 1}
                </span>
                {name}
              </li>
            ))}
          </ol>
          {onClose && <CloseButton disabled={busy} onClose={close} />}
        </div>
        <div className="step-dialog-body" key={step}>
          <div className="step-dialog-heading">
            <h2 id={titleId}>{title}</h2>
            {description && (
              <p className="muted" id={`${titleId}-description`}>
                {description}
              </p>
            )}
          </div>
          {messages}
          {children}
        </div>
      </div>
    </div>
  );
}

/** Actions d'une étape, alignées en bas à droite ; placées dans le formulaire de l'étape. */
export function StepFooter({ children }: Readonly<{ children: ReactNode }>) {
  return <div className="step-dialog-footer">{children}</div>;
}
