import circleX from '@iconify-icons/lucide/circle-x';
import { Icon } from '@iconify/react';
import type { KeyboardEvent, ReactNode, RefObject } from 'react';
import { useEffect, useId, useRef } from 'react';
import { createPortal } from 'react-dom';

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

/** Fenêtres ouvertes, une alerte pouvant s'empiler sur une fenêtre à étapes. */
let openWindows = 0;

/** Bloque le défilement de la page jusqu'à la fermeture de la dernière fenêtre. */
function lockPage(): () => void {
  const root = document.documentElement;

  if (openWindows === 0) {
    root.classList.add('dialog-open');
    root.classList.toggle('dialog-scrollbar', root.scrollHeight > root.clientHeight);
  }

  openWindows += 1;

  return () => {
    openWindows -= 1;
    if (openWindows === 0) root.classList.remove('dialog-open', 'dialog-scrollbar');
  };
}

/**
 * Fond assombri et cadre commun aux fenêtres : croix en haut à droite, page bloquée, focus gardé dans
 * la fenêtre puis rendu à l'élément qui l'a ouverte. Les touches gérées ici ne remontent pas à une
 * fenêtre placée en dessous.
 */
function ModalWindow({
  busy,
  children,
  className,
  describedBy,
  label,
  labelledBy,
  onClose,
  role,
  windowRef,
}: Readonly<{
  busy: boolean;
  children: ReactNode;
  className: string;
  describedBy?: string;
  label?: string;
  labelledBy?: string;
  onClose?: () => void;
  role: 'alertdialog' | 'dialog';
  windowRef: RefObject<HTMLDivElement | null>;
}>) {
  useEffect(() => {
    const opener = document.activeElement;
    const unlock = lockPage();

    return () => {
      unlock();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, []);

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

    event.stopPropagation();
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
        aria-describedby={describedBy}
        aria-label={label}
        aria-labelledby={labelledBy}
        aria-modal="true"
        className={className}
        ref={windowRef}
        role={role}
        tabIndex={-1}
      >
        <div className="step-dialog-header">
          {onClose && <CloseButton disabled={busy} onClose={close} />}
        </div>
        {children}
      </div>
    </div>
  );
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
    if (windowRef.current) focusStep(windowRef.current);
  }, [step]);

  return (
    <ModalWindow
      busy={busy}
      className="step-dialog"
      describedBy={description ? `${titleId}-description` : undefined}
      label={label}
      onClose={onClose}
      role="dialog"
      windowRef={windowRef}
    >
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
            <p className="muted" id={`${titleId}-description`} key={`description:${String(step)}`}>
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
    </ModalWindow>
  );
}

/** Actions d'une étape, alignées en bas à droite ; placées dans le formulaire de l'étape. */
export function StepFooter({ children }: Readonly<{ children: ReactNode }>) {
  return <div className="step-dialog-footer">{children}</div>;
}

/**
 * Alerte bloquante, affichée au-dessus de tout le reste (fenêtre à étapes comprise) : icône
 * d'erreur, titre et message centrés, action unique en bas à droite.
 */
export function AlertDialog({
  action,
  message,
  onClose,
  title,
}: Readonly<{ action: string; message: string; onClose: () => void; title: string }>) {
  const windowRef = useRef<HTMLDivElement>(null);
  const id = useId();

  useEffect(() => {
    windowRef.current?.querySelector<HTMLElement>('.step-dialog-footer .primary')?.focus();
  }, []);

  return createPortal(
    <ModalWindow
      busy={false}
      className="step-dialog alert-dialog"
      describedBy={`${id}-message`}
      labelledBy={`${id}-title`}
      onClose={onClose}
      role="alertdialog"
      windowRef={windowRef}
    >
      <div className="step-dialog-body">
        <div className="step-dialog-heading">
          <Icon aria-hidden="true" className="alert-dialog-icon" icon={circleX} />
          <h2 id={`${id}-title`}>{title}</h2>
          <p id={`${id}-message`}>{message}</p>
        </div>
        <StepFooter>
          <button className="primary" onClick={onClose} type="button">
            {action}
          </button>
        </StepFooter>
      </div>
    </ModalWindow>,
    document.body,
  );
}
