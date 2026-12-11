import { z } from 'zod';

export const uuid = z.uuid();

export const gencod = z.string().regex(/^\d{8,14}$/);

export function gencodVariants(value: string): [string, string] {
  // Un UPC-A peut être lu avec le zéro initial de sa représentation EAN-13.
  if (value.length === 12) return [value, '0' + value];
  if (value.length === 13 && value.startsWith('0')) return [value, value.slice(1)];

  return [value, value];
}

export const code = z.string().regex(/^[\w-]{1,64}$/);

export const username = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9][a-z0-9._-]{2,63}$/);

/**
 * Rôles des comptes du magasin. `admin` est le patron : tous les droits, dont la fiche magasin
 * et les comptes de tous les rôles. Chaque rôle reçoit une liste de permissions.
 */
export const roles = [
  'admin',
  'manager',
  'head_cashier',
  'cashier',
  'department_manager',
  'stock_keeper',
  'front_desk',
  'accountant',
] as const;

export const role = z.enum(roles);

export type Role = z.infer<typeof role>;

export const permissions = [
  'accounts:manage',
  'articles:write',
  'loyalty:create',
  'loyalty:manage',
  'reports:read',
  'sales:read_all',
  'sales:sell',
  'stock:write',
  'store:write',
] as const;

export type Permission = (typeof permissions)[number];

const sellerPermissions = ['sales:sell', 'loyalty:create'] as const satisfies Permission[];

export const rolePermissions: Readonly<Record<Role, readonly Permission[]>> = {
  accountant: ['sales:read_all', 'reports:read'],
  admin: permissions,
  cashier: sellerPermissions,
  department_manager: ['articles:write', 'stock:write'],
  front_desk: ['loyalty:create', 'loyalty:manage', 'sales:read_all'],
  head_cashier: [...sellerPermissions, 'loyalty:manage', 'reports:read', 'sales:read_all'],
  manager: permissions.filter((permission) => permission !== 'store:write'),
  stock_keeper: ['stock:write'],
};

export function can(role: Role, permission: Permission): boolean {
  return rolePermissions[role].includes(permission);
}

/**
 * Rôles qu'un compte peut attribuer, et donc comptes qu'il peut créer, modifier ou supprimer :
 * le patron gère tous les comptes, le gérant ceux des employés, les autres aucun.
 */
export function assignableRoles(role: Role): readonly Role[] {
  if (role === 'admin') return roles;
  if (role === 'manager') return roles.filter((item) => item !== 'admin' && item !== 'manager');
  return [];
}

export const name = z.string().trim().min(1).max(120);

export const cents = z.int().min(0).max(1_000_000_000);

export const documentType = z.enum(['ticket', 'invoice']);
const date = z.iso.datetime();
const email = z.email().max(254);

/**
 * Connexion : tout identifiant ou mot de passe saisi est accepté ici, même vide ou mal formé.
 * Le service users répond alors `401 invalid_credentials`, le même refus qu'un mauvais mot de
 * passe : l'erreur ne dépend pas du format saisi et n'indique pas quels comptes peuvent exister.
 * Seuls un corps illisible, un champ manquant ou une saisie démesurée donnent `400 invalid_input`.
 */
export const login = z.strictObject({
  password: z.string().max(1024),
  username: z.string().trim().toLowerCase().max(256),
});

const password = z.string().min(12).max(128);

export const userInput = z.strictObject({
  password,
  role: role.default('cashier'),
  username,
});

/** Modification d'un compte : seuls les champs fournis changent, au moins un est requis. */
export const userUpdate = z
  .strictObject({
    active: z.boolean().optional(),
    password: password.optional(),
    role: role.optional(),
    username: username.optional(),
  })
  .refine((changes) => Object.keys(changes).length > 0, {
    message: 'Aucune modification fournie.',
  });

export const user = z.object({
  active: z.boolean().optional(),
  builtIn: z.boolean().optional(),
  id: uuid,
  role,
  username,
});

export const session = z.object({ expiresAt: date, token: z.string(), user });

/** Poids maximal d'une ligne vendue au poids, en grammes : la quantité d'une telle ligne. */
export const maxWeighedGrams = 10_000;

export const articleFields = z.strictObject({
  brand: name,
  category: name,
  name,
  /** Vendu au poids : `unitPriceCents` est le prix au kilo, la quantité et le stock en grammes. */
  soldByWeight: z.boolean().optional(),
  unitPriceCents: cents.max(10_000_000),
  vatRateBps: z.int().min(0).max(10_000),
});

export const pricedArticle = articleFields.extend({ gencod });

// Photo de face d'Open Food Facts : seules les images HTTPS de leur serveur sont acceptées.
export const productPhoto = z
  .url({ hostname: /^images\.openfoodfacts\.org$/u, protocol: /^https$/u })
  .max(500);

export const article = pricedArticle.extend({
  imageUrl: productPhoto.nullable().optional(),
  source: z.literal('openfoodfacts').nullable().optional(),
  unitPriceCents: articleFields.shape.unitPriceCents.nullable(),
  vatRateBps: articleFields.shape.vatRateBps.nullable(),
});

export const articleCreate = pricedArticle.extend({
  useOpenFoodFacts: z.literal(true).optional(),
});

/** Fiche telle que l'écran l'a affichée : une modification faite entre-temps est refusée (409). */
export const articleSnapshot = z.strictObject({
  brand: name,
  category: name,
  name,
  soldByWeight: z.boolean(),
  unitPriceCents: articleFields.shape.unitPriceCents.nullable(),
  vatRateBps: articleFields.shape.vatRateBps.nullable(),
});

/**
 * Modification d'une fiche. `expected` reprend la fiche affichée lors de la saisie : si quelqu'un
 * l'a modifiée entre-temps, rien n'est enregistré (409 article_changed). Sans `expected`, la
 * modification s'applique telle quelle (clients qui ne gardent pas la fiche, scripts).
 */
export const articlePatch = articleFields
  .partial()
  .extend({ expected: articleSnapshot.optional() });

export const importArticle = z.strictObject({ gencod });

/**
 * Prix et TVA proposés à l'ajout d'un article scanné : prix médian des relevés Open Prices, TVA
 * déduite des catégories Open Food Facts. `null` quand rien ne permet de les proposer.
 */
export const priceSuggestion = z.object({
  priceSamples: z.int().min(0),
  unitPriceCents: articleFields.shape.unitPriceCents.nullable(),
  vatRateBps: articleFields.shape.vatRateBps.nullable(),
  vatReason: z.string().nullable(),
});

export const articlePreview = z.object({
  article,
  pricing: priceSuggestion,
  quantity: z.string().nullable(),
});

export const foodFacts = z.object({
  details: z.record(z.string(), z.unknown()).nullable(),
  fetchedAt: date.nullable(),
  quantity: z.string().nullable(),
});

export const importedArticle = z.object({
  article,
  onHand: z.int().min(0),
  reference: foodFacts.nullable(),
});
const onHand = z.int().min(0).max(1_000_000_000);

export const stockInput = z.strictObject({ onHand });

export const stockUpdate = stockInput.extend({ expectedOnHand: onHand });

export const stock = stockInput.extend({
  available: z.int().min(0),
  gencod,
  reserved: z.literal(0),
});

export const quantityInput = z.strictObject({ quantity: z.int().min(1).max(10_000) });

export const loyaltyBarcodePrefix = '98';

export const loyaltyBarcodeLength = 20;

export const loyaltyBarcode = z
  .string()
  .regex(
    new RegExp(
      `^${loyaltyBarcodePrefix}[0-9]{${loyaltyBarcodeLength - loyaltyBarcodePrefix.length}}$`,
    ),
  );

const loyaltyEmail = z.string().trim().toLowerCase().pipe(email);
const customerName = z.object({ firstName: name, lastName: name });
const billingAddress = z.string().trim().max(240);

/** Une adresse de facturation vide ou absente laisse la carte sans adresse. */
export const loyaltyInput = z.strictObject({
  ...customerName.shape,
  billingAddress: billingAddress.nullable().optional(),
  email: loyaltyEmail,
});

export const loyaltyCardDocument = customerName.extend({ code: loyaltyBarcode });

export const loyaltyUpdate = loyaltyInput.partial({ firstName: true, lastName: true });

export const loyaltyCard = z.object({
  billingAddress: z.string().nullable(),
  code,
  email,
  firstName: name.nullable(),
  lastName: name.nullable(),
});

export const loyaltyLink = z.strictObject({ code: code.nullable() });

export const deliveryRequest = z
  .strictObject({ recipientEmail: loyaltyEmail.optional() })
  .default({});

export const loyaltyResult = z.object({ code });

export const paymentInput = z.strictObject({
  method: z.enum(['cash', 'card']),
  tenderedCents: cents,
});

/** Référence d'un paiement, attribuée par le service payment et imprimée sur les justificatifs. */
export const paymentReference = z.string().regex(/^PAY-[\dA-F]{12}$/u);

export const payment = paymentInput.extend({
  amountCents: cents,
  changeCents: cents,
  processedAt: date,
  /** Référence du prestataire pour la carte ; les espèces, réglées en caisse, n'en ont pas. */
  reference: paymentReference.nullable(),
});

export const billingDetails = z.strictObject({ address: billingAddress.min(1), name });

export const invoice = billingDetails.extend({
  issuedAt: date,
  number: z.int().positive(),
  saleId: uuid,
});

export const line = pricedArticle.extend({
  netCents: cents,
  quantity: quantityInput.shape.quantity,
  totalCents: cents,
  vatCents: cents,
});

export const totals = z.object({
  currency: z.literal('EUR'),
  itemCount: z.int(),
  netCents: cents,
  totalCents: cents,
  vatBreakdown: z.array(z.object({ amountCents: cents, rateBps: z.int() })),
  vatCents: cents,
});

export const saleSummary = z.object({
  cashierId: uuid,
  createdAt: date,
  id: uuid,
  loyaltyCode: code.nullable(),
  paidAt: date.nullable(),
  payment: payment.nullable(),
  /** Encaissement interrompu (réponse perdue) : la vente est figée jusqu'à sa reprise à l'identique. */
  pendingPayment: paymentInput.nullable(),
  status: z.enum(['open', 'paid']),
  totals,
});

export const sale = saleSummary.extend({
  invoiceIssued: z.boolean().optional(),
  lines: z.array(line),
  loyaltyCustomer: z
    .object({
      billingAddress: z.string().nullable(),
      email,
      firstName: name.nullable(),
      lastName: name.nullable(),
    })
    .nullish(),
});

export const storeLogoMaxBytes = 256 * 1024;

const storeLogo = z
  .base64()
  .min(1)
  .max(4 * Math.ceil(storeLogoMaxBytes / 3));

export const seller = z.object({
  address: z.string(),
  logo: storeLogo.optional(),
  name,
  taxId: z.string(),
});

const storeIdentity = z.strictObject({
  address: z.string().trim().max(320),
  name,
  taxId: z.string().trim().max(80),
});

export const storeProfile = storeIdentity.extend({ logo: storeLogo.nullable() });

export const storeUpdate = storeIdentity.extend({ logo: storeLogo.nullable().optional() });

export const receipt = z.object({ invoice: invoice.nullable(), sale, seller, type: documentType });

/** Ticket ESC/POS demandé au service receipt : une réimpression porte la mention « DUPLICATA ». */
export const escposTicket = z.strictObject({ duplicate: z.boolean(), receipt });

/** Envoi d'un justificatif par mail, demandé par le job runner au service receipt. */
export const receiptEmail = z.strictObject({
  messageId: z.string().regex(/^<[\w.-]+@[\w.-]+>$/u),
  receipt,
  to: email,
});

/** Journée du magasin (AAAA-MM-JJ), dans le fuseau STORE_TIME_ZONE. */
export const businessDate = z.iso.date();

/** Montant cumulé d'une journée : peut dépasser le plafond d'une vente. */
const total = z.int().min(0);

/** Rapport de clôture de caisse d'une journée, calculé par le job runner. */
export const closingReport = z.object({
  businessDate,
  byMethod: z.object({ card: total, cash: total }),
  generatedAt: date,
  itemCount: z.int().min(0),
  netCents: total,
  salesCount: z.int().min(0),
  sentAt: date.nullable(),
  totalCents: total,
  vatBreakdown: z.array(z.object({ amountCents: total, rateBps: z.int() })),
  vatCents: total,
});

/** Demande de (re)calcul d'un rapport par un administrateur. */
export const closingReportRequest = z.strictObject({ businessDate });

export const closingReportQueued = z.object({ businessDate, status: z.literal('queued') });

/** Envoi d'un rapport de clôture par mail, demandé par le job runner au service receipt. */
export const closingReportEmail = z.strictObject({
  messageId: z.string().regex(/^<[\w.-]+@[\w.-]+>$/u),
  report: closingReport,
  storeName: z.string().max(120),
  to: email,
});

/** Rapport de clôture d'une caisse : ventes payées par son caissier pendant la période de la caisse. */
export const registerReport = closingReport.omit({ businessDate: true }).extend({
  cashier: z.string().min(1).max(64),
  closedAt: date,
  id: uuid,
  openedAt: date,
});

/** Clôture enregistrée : le rapport est calculé et envoyé par le job runner. */
export const registerClosed = z.object({
  closedAt: date,
  id: uuid,
  openedAt: date,
  status: z.literal('queued'),
});

/** Envoi du rapport d'une caisse par mail, demandé par le job runner au service receipt. */
export const registerReportEmail = closingReportEmail.extend({ report: registerReport });

export const delivery = z.object({
  attempts: z.int(),
  id: uuid,
  lastError: z.string().nullable(),
  sentAt: date.nullable(),
  status: z.enum(['pending', 'sent', 'failed']),
  workerInstance: z.string().nullable(),
});

/** Imprimante thermique d'un poste de caisse, pilotée par son agent d'impression. */
export const printer = z.object({
  id: uuid,
  lastSeenAt: date.nullable(),
  name: z.string(),
  /** L'agent s'est manifesté dans la dernière minute. */
  online: z.boolean(),
});

/** Imprimantes du magasin, toutes renvoyées d'un coup : il y en a une par poste. */
export const printers = z.array(printer);

export const printerInput = z.strictObject({ name: z.string().trim().min(1).max(60) });

/** Imprimante créée : le jeton du poste n'est renvoyé qu'ici, une seule fois. */
export const printerCreated = z.object({ printer, token: z.string() });

/** Imprimante authentifiée par la passerelle avec le jeton de son poste. */
export const printerIdentity = z.object({ id: uuid, name: z.string() });

export const printerHeader = 'x-checkoff-printer';

/** Préfixe des jetons de poste d'impression, pour les distinguer des sessions à la passerelle. */
export const printerTokenPrefix = 'ckp_';

export const printRequest = z.strictObject({ printerId: uuid });

/** Travail d'impression : `duplicate` est une réimpression, marquée « DUPLICATA ». */
export const printJob = z.object({
  createdAt: date,
  error: z.string().nullable(),
  finishedAt: date.nullable(),
  id: uuid,
  kind: z.enum(['ticket', 'duplicate']),
  printerId: uuid,
  saleId: uuid,
  state: z.enum(['pending', 'sent', 'printed', 'failed']),
});

/** Résultat renvoyé par l'agent après avoir écrit le ticket sur l'imprimante. */
export const printResult = z.strictObject({
  /** Raison d'un échec, lue sur l'imprimante (plus de papier, capot ouvert…). */
  error: z.string().trim().min(1).max(200).optional(),
  state: z.enum(['printed', 'failed']),
});

/**
 * Évènements temps réel du flux `GET /api/events` (Server-Sent Events) : suivi d'un envoi de
 * justificatif, stock d'un article et suivi d'une impression. Ils sont relayés par Redis pub/sub
 * entre les réplicas.
 */
/** Préfixe des jetons d'afficheur client, pour les distinguer des sessions à la passerelle. */
export const displayTokenPrefix = 'ckd_';

/** En-tête posé par la passerelle pour un jeton d'afficheur client, à la place de l'acteur. */
export const displayHeader = 'x-checkoff-display';

/** Afficheur client reconnu par la passerelle : il suit la caisse de ce caissier. */
export const displayIdentity = z.object({ cashierId: uuid, id: uuid });

/** Appairage d'un téléphone : le jeton n'est rendu qu'une fois, dans le QR code. */
export const displayPairing = z.object({ expiresAt: date, id: uuid, token: z.string() });

/**
 * Ce que voit le client sur son téléphone : les articles et le total, rien d'autre (ni carte de
 * fidélité, ni coordonnées, ni référence de paiement).
 */
export const displayView = z.object({
  sale: z
    .object({
      changeCents: cents.nullable(),
      id: uuid,
      itemCount: z.int(),
      lines: z.array(
        z.object({
          gencod,
          name,
          quantity: z.int(),
          soldByWeight: z.boolean(),
          totalCents: cents,
          unitPriceCents: cents,
        }),
      ),
      paidAt: date.nullable(),
      status: z.enum(['open', 'paid']),
      totalCents: cents,
    })
    .nullable(),
  store: z.string(),
});

export const liveEvent = z.discriminatedUnion('type', [
  z.object({ connected: z.boolean(), displayId: uuid, type: z.literal('display') }),
  z.object({ delivery, documentType, saleId: uuid, type: z.literal('delivery') }),
  z.object({ stock, type: z.literal('stock') }),
  z.object({ job: printJob, type: z.literal('print') }),
]);

/**
 * Message publié sur Redis par un service : `cashierId` réserve l'évènement à ce caissier et aux
 * administrateurs ; null le diffuse à tous les utilisateurs connectés.
 */
export const publishedEvent = z.object({ cashierId: uuid.nullable(), event: liveEvent });

/**
 * Lecture de la balance trackpad (outil `tools/trackpad-scale`), relayée par la passerelle sous
 * `/scale/` : poids en grammes, stabilité et présence du doigt sans lequel le trackpad ne mesure rien.
 */
export const scaleReading = z.object({
  grams: z.number().min(0),
  stable: z.boolean(),
  touching: z.boolean(),
});

export const page = <T extends z.ZodType>(item: T) =>
  z.object({ items: z.array(item), nextAfter: z.string().nullable() });

export const queryCursor = <T extends z.ZodType>(cursor: T) =>
  z.object({ after: cursor.optional() });

// Contrats internes : échanges entre l'API (caisse) et ses microservices, jamais exposés au front.

/**
 * En-tête posé par la passerelle après vérification du jeton par le service users : l'acteur
 * (compte et session) encodé en JSON base64url. L'API ne le lit qu'accompagné du secret interne.
 */
export const actorHeader = 'x-checkoff-actor';

/** Utilisateur authentifié et session à laquelle appartient son jeton. */
export const actor = user.extend({ sessionId: uuid });

export const loginRequest = login.extend({ ip: z.string().min(1).max(64) });

export const sessionEnd = z.strictObject({ sessionId: uuid });

export const stockLines = z.strictObject({
  lines: z
    .array(z.strictObject({ gencod, quantity: quantityInput.shape.quantity }))
    .min(1)
    .max(100),
});

/** Contrôle avant paiement : une vente dont la sortie est déjà enregistrée est toujours servie. */
export const stockCheck = stockLines.extend({ saleId: uuid });

/** Paiement par carte soumis au service payment, seul mode qu'il traite. */
export const paymentRequest = z.strictObject({
  amountCents: cents,
  saleId: uuid,
  tenderedCents: cents,
});

export const paymentAttempt = payment.extend({
  accepted: z.boolean(),
  id: uuid,
  method: z.literal('card'),
  reference: paymentReference,
});

export const errorEnvelope = z.object({
  error: z.object({ code: z.string(), message: z.string() }),
});

export type Article = z.infer<typeof article>;

export type ArticleCreate = z.infer<typeof articleCreate>;

export type ArticlePreview = z.infer<typeof articlePreview>;

export type PriceSuggestion = z.infer<typeof priceSuggestion>;

export type Actor = z.infer<typeof actor>;

export type LoyaltyCard = z.infer<typeof loyaltyCard>;

export type LoyaltyUpdate = z.infer<typeof loyaltyUpdate>;

export type LoyaltyCardDocument = z.infer<typeof loyaltyCardDocument>;

export type LoyaltyInput = z.infer<typeof loyaltyInput>;

export type BillingDetails = z.infer<typeof billingDetails>;

export type ClosingReport = z.infer<typeof closingReport>;

export type ClosingReportEmail = z.infer<typeof closingReportEmail>;

export type Delivery = z.infer<typeof delivery>;

export type DocumentType = z.infer<typeof documentType>;

export type DisplayIdentity = z.infer<typeof displayIdentity>;

export type DisplayPairing = z.infer<typeof displayPairing>;

export type DisplayView = z.infer<typeof displayView>;

export type EscposTicket = z.infer<typeof escposTicket>;

export type Invoice = z.infer<typeof invoice>;

export type ImportedArticle = z.infer<typeof importedArticle>;

export type LiveEvent = z.infer<typeof liveEvent>;

export type Printer = z.infer<typeof printer>;

export type PrinterCreated = z.infer<typeof printerCreated>;

export type PrinterIdentity = z.infer<typeof printerIdentity>;

export type PrintJob = z.infer<typeof printJob>;

export type PrintResult = z.infer<typeof printResult>;

export type PaymentInput = z.infer<typeof paymentInput>;

export type PublishedEvent = z.infer<typeof publishedEvent>;

export type PricedArticle = z.infer<typeof pricedArticle>;

export type ArticlePatch = z.infer<typeof articlePatch>;

export type ArticleSnapshot = z.infer<typeof articleSnapshot>;

export type Receipt = z.infer<typeof receipt>;

export type RegisterReport = z.infer<typeof registerReport>;

export type RegisterReportEmail = z.infer<typeof registerReportEmail>;

export type Sale = z.infer<typeof sale>;

export type SaleSummary = z.infer<typeof saleSummary>;

export type ScaleReading = z.infer<typeof scaleReading>;

export type Stock = z.infer<typeof stock>;

export type StoreProfile = z.infer<typeof storeProfile>;

export type StoreUpdate = z.infer<typeof storeUpdate>;

export type User = z.infer<typeof user>;

export type UserInput = z.input<typeof userInput>;

export type UserUpdate = z.infer<typeof userUpdate>;

export function calculate(
  lines: readonly (PricedArticle & { quantity: number })[],
): Pick<Sale, 'lines' | 'totals'> {
  const taxes = new Map<number, number>();
  let totalCents = 0;
  let netCents = 0;
  let itemCount = 0;
  const priced = lines.map((item) => {
    // Au poids, la quantité est en grammes et le prix au kilo : arrondi au centime le plus proche.
    const gross = item.soldByWeight
      ? Math.round((item.quantity * item.unitPriceCents) / 1000)
      : item.quantity * item.unitPriceCents;
    const divisor = 10_000 + item.vatRateBps;
    const net = Math.floor((gross * 10_000 + Math.floor(divisor / 2)) / divisor);
    const vat = gross - net;
    taxes.set(item.vatRateBps, (taxes.get(item.vatRateBps) ?? 0) + vat);
    totalCents += gross;
    netCents += net;
    // Une pesée compte pour un article, quel que soit son poids.
    itemCount += item.soldByWeight ? 1 : item.quantity;
    return { ...item, netCents: net, totalCents: gross, vatCents: vat };
  });
  const vatBreakdown = [...taxes.entries()]
    .sort(([a], [b]) => a - b)
    .map(([rateBps, amountCents]) => ({ amountCents, rateBps }));
  return {
    lines: priced,
    totals: {
      currency: 'EUR',
      itemCount,
      netCents,
      totalCents,
      vatBreakdown,
      vatCents: totalCents - netCents,
    },
  };
}

export class DomainError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}
