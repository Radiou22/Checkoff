const timestamp = new Intl.DateTimeFormat('fr-FR', {
  dateStyle: 'short',
  timeStyle: 'short',
  timeZone: process.env.STORE_TIME_ZONE || 'Europe/Paris',
});

export const money = (cents: number) => (cents / 100).toFixed(2).replace('.', ',') + ' EUR';

export const percent = (rate: number) => String(rate / 100).replace('.', ',') + ' %';

export function ticketTimestamp(paidAt: string): string {
  return timestamp.format(new Date(paidAt));
}
