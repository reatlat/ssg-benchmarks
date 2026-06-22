const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

export function longDate(d: Date): string {
  const date = d instanceof Date ? d : new Date(d);
  const month = MONTHS[date.getUTCMonth()];
  const day = date.getUTCDate();
  const year = date.getUTCFullYear();
  return `${month} ${day}, ${year}`;
}

export function isoDate(d: Date): string {
  const date = d instanceof Date ? d : new Date(d);
  return date.toISOString();
}
