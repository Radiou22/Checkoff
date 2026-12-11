import type { MouseEvent, ReactNode, SubmitEvent } from 'react';
import { useState } from 'react';

import type { LoyaltyInput } from '@checkoff/contracts';

import { ContactFields, formText, IdentityFields } from './components.js';
import { StepDialog, StepFooter } from './step-dialog.js';

const steps = ['Identité', 'Coordonnées', 'Carte'] as const;

const emptyDraft: LoyaltyInput = { billingAddress: '', email: '', firstName: '', lastName: '' };

function readContact(form: HTMLFormElement): Pick<LoyaltyInput, 'billingAddress' | 'email'> {
  const data = new FormData(form);

  return {
    billingAddress: formText(data, 'billingAddress').trim(),
    email: formText(data, 'email').trim(),
  };
}

/**
 * Création d'une carte de fidélité en trois étapes : identité, coordonnées, puis la carte créée.
 * La saisie est gardée d'une étape à l'autre ; la carte n'est créée qu'à la fin de la deuxième.
 */
export function CardDialog({
  attaching = false,
  busy,
  code,
  creating,
  downloading,
  messages,
  onAttach,
  onClose,
  onCreate,
  onDownload,
}: Readonly<{
  attaching?: boolean;
  busy: boolean;
  /** Code de la carte une fois créée : la fenêtre passe alors à la dernière étape. */
  code: string;
  creating: boolean;
  downloading: boolean;
  messages?: ReactNode;
  /** Associe la carte créée à la vente en cours, depuis la caisse. */
  onAttach?: () => void;
  onClose: () => void;
  onCreate: (input: LoyaltyInput) => void;
  onDownload: () => void;
}>) {
  const [step, setStep] = useState(0);
  const [draft, setDraft] = useState(emptyDraft);
  const current = code ? 2 : step;

  function saveIdentity(event: SubmitEvent<HTMLFormElement>): void {
    event.preventDefault();
    const data = new FormData(event.currentTarget);

    setDraft({
      ...draft,
      firstName: formText(data, 'firstName').trim(),
      lastName: formText(data, 'lastName').trim(),
    });
    setStep(1);
  }

  function create(event: SubmitEvent<HTMLFormElement>): void {
    event.preventDefault();
    const input = { ...draft, ...readContact(event.currentTarget) };

    setDraft(input);
    onCreate(input);
  }

  function back(event: MouseEvent<HTMLButtonElement>): void {
    const { form } = event.currentTarget;
    if (form) setDraft({ ...draft, ...readContact(form) });

    setStep(0);
  }

  const shared = {
    busy,
    label: 'Nouvelle carte de fidélité',
    messages,
    onClose,
    step: current,
    steps,
  };

  if (current === 0) {
    return (
      <StepDialog {...shared} title="Qui est le client ?">
        <form className="step-dialog-form" onSubmit={saveIdentity}>
          <IdentityFields card={draft} disabled={busy} />
          <StepFooter>
            <button className="primary" disabled={busy}>
              Continuer
            </button>
          </StepFooter>
        </form>
      </StepDialog>
    );
  }

  if (current === 1) {
    return (
      <StepDialog
        {...shared}
        description="Les tickets et factures lui seront envoyés à cette adresse e-mail."
        title="Comment le contacter ?"
      >
        <form className="step-dialog-form" onSubmit={create}>
          <ContactFields card={draft} disabled={busy} />
          <StepFooter>
            <button disabled={busy} onClick={back} type="button">
              Retour
            </button>
            <button aria-busy={creating} className="primary" disabled={busy}>
              Créer la carte
            </button>
          </StepFooter>
        </form>
      </StepDialog>
    );
  }

  return (
    <StepDialog {...shared} description={`Code ${code}`} title="Carte créée">
      <StepFooter>
        <button aria-busy={downloading} disabled={busy} onClick={onDownload} type="button">
          Télécharger la carte
        </button>
        <button
          className={onAttach ? undefined : 'primary'}
          disabled={busy}
          onClick={onClose}
          type="button"
        >
          Terminer
        </button>
        {onAttach && (
          <button
            aria-busy={attaching}
            className="primary"
            disabled={busy}
            onClick={onAttach}
            type="button"
          >
            Associer à la vente
          </button>
        )}
      </StepFooter>
    </StepDialog>
  );
}
