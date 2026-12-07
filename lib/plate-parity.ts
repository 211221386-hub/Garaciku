export function isPlateAllowedByOddEvenRule(plateNumber: string, startDate: string): boolean {
  const dayMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(startDate);
  const digits = plateNumber.match(/\d/g);
  if (!dayMatch || !digits?.length) return false;

  const [, year, month, day] = dayMatch;
  const date = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
  if (date.getUTCFullYear() !== Number(year)
    || date.getUTCMonth() !== Number(month) - 1
    || date.getUTCDate() !== Number(day)) return false;

  return Number(digits[digits.length - 1]) % 2 === Number(day) % 2;
}
