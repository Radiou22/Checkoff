const timestamp = new Intl.DateTimeFormat('fr-FR', {
  dateStyle: 'short',
  timeStyle: 'short',
  timeZone: process.env.STORE_TIME_ZONE || 'Europe/Paris',
});

export const money = (cents: number) => (cents / 100).toFixed(2).replace('.', ',') + ' EUR';

/** Quantité et prix unitaire d'une ligne : « 2 × 1,20 EUR » ou, au poids, « 0,742 kg × 3,99 EUR/kg ». */
export function lineQuantity(line: {
  quantity: number;
  soldByWeight?: boolean;
  unitPriceCents: number;
}): string {
  if (!line.soldByWeight) return `${line.quantity} × ${money(line.unitPriceCents)}`;
  const kilograms = (line.quantity / 1000).toFixed(3).replace('.', ',');
  return `${kilograms} kg × ${money(line.unitPriceCents)}/kg`;
}

export const percent = (rate: number) => String(rate / 100).replace('.', ',') + ' %';

export function ticketTimestamp(paidAt: string): string {
  return timestamp.format(new Date(paidAt));
}
