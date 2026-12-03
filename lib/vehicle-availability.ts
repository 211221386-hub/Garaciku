export type AvailabilityRange = {
  start_date: string;
  start_time: string;
  end_date: string;
  end_time: string;
};

export type ScheduledVehicleUse = {
  car_id: string;
  status: string;
  start_date: string;
  start_time?: string | null;
  end_date: string | null;
  end_time?: string | null;
};

const WIB_OFFSET_MILLISECONDS = 7 * 60 * 60 * 1000;
const MINUTE_MILLISECONDS = 60 * 1000;

function getWibTimestamp(date: string, time: string): number {
  const dateParts = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  const timeParts = /^(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(time);
  if (!dateParts || !timeParts) return Number.NaN;

  const [, year, month, day] = dateParts;
  const [, hour, minute, second = '0'] = timeParts;
  const timestamp = Date.UTC(Number(year), Number(month) - 1, Number(day), Number(hour), Number(minute), Number(second));
  const normalized = new Date(timestamp);
  if (normalized.getUTCFullYear() !== Number(year)
    || normalized.getUTCMonth() !== Number(month) - 1
    || normalized.getUTCDate() !== Number(day)
    || Number(hour) > 23
    || Number(minute) > 59
    || Number(second) > 59) return Number.NaN;
  return timestamp - WIB_OFFSET_MILLISECONDS;
}

function formatWibDateTime(timestamp: number): { date: string; time: string } {
  const wib = new Date(timestamp + WIB_OFFSET_MILLISECONDS);
  return {
    date: wib.toISOString().slice(0, 10),
    time: `${String(wib.getUTCHours()).padStart(2, '0')}:${String(wib.getUTCMinutes()).padStart(2, '0')}`,
  };
}

export function getDefaultAvailabilityRange(now = Date.now()): AvailabilityRange {
  const start = formatWibDateTime(now);
  const end = formatWibDateTime(now + 60 * 60 * 1000);
  return {
    start_date: start.date,
    start_time: start.time,
    end_date: end.date,
    end_time: end.time,
  };
}

export function getTodayWibDate(now = Date.now()): string {
  return formatWibDateTime(now).date;
}

export function getCurrentAvailabilityRange(now = Date.now()): AvailabilityRange {
  const start = formatWibDateTime(Math.floor(now / MINUTE_MILLISECONDS) * MINUTE_MILLISECONDS);
  const end = formatWibDateTime(Math.floor(now / MINUTE_MILLISECONDS) * MINUTE_MILLISECONDS + MINUTE_MILLISECONDS);
  return {
    start_date: start.date,
    start_time: start.time,
    end_date: end.date,
    end_time: end.time,
  };
}

export function getFullDayAvailabilityRange(date: string): AvailabilityRange {
  return {
    start_date: date,
    start_time: '00:00',
    end_date: addDays(date, 1),
    end_time: '00:00',
  };
}

export function getTimedAvailabilityRange(date: string, startTime: string, endTime: string): AvailabilityRange {
  return {
    start_date: date,
    start_time: startTime,
    end_date: endTime <= startTime ? addDays(date, 1) : date,
    end_time: endTime,
  };
}

export function isValidAvailabilityRange(range: AvailabilityRange): boolean {
  const start = getWibTimestamp(range.start_date, range.start_time);
  const end = getWibTimestamp(range.end_date, range.end_time);
  return Number.isFinite(start) && Number.isFinite(end) && end > start;
}

export function isVehicleUseOverlapping(
  reservation: ScheduledVehicleUse,
  range: AvailabilityRange,
  now = Date.now(),
): boolean {
  if (['inactive', 'under_maintenance'].includes(reservation.status)) return true;

  const requestedStart = getWibTimestamp(range.start_date, range.start_time);
  const requestedEnd = getWibTimestamp(range.end_date, range.end_time);
  const reservedStart = getWibTimestamp(reservation.start_date, reservation.start_time ?? '00:00');
  if (![requestedStart, requestedEnd, reservedStart].every(Number.isFinite)) return true;

  if (reservation.status === 'in_progress') return reservedStart < requestedEnd;

  const allDayService = reservation.status === 'scheduled';
  const reservedEnd = reservation.end_date
    ? getWibTimestamp(
      allDayService ? addDays(reservation.end_date, 1) : reservation.end_date,
      allDayService ? '00:00' : reservation.end_time ?? '23:59',
    )
    : Number.POSITIVE_INFINITY;
  if (Number.isNaN(reservedEnd)) return true;

  const isActiveRental = ['active', 'approved', 'overdue'].includes(reservation.status);
  const overdueWithoutReturn = isActiveRental && reservedEnd <= now;
  const effectiveEnd = overdueWithoutReturn ? Number.POSITIVE_INFINITY : reservedEnd;

  return requestedStart < effectiveEnd && reservedStart < requestedEnd;
}

function addDays(date: string, days: number): string {
  const timestamp = getWibTimestamp(date, '00:00') + days * 24 * 60 * 60 * 1000;
  return formatWibDateTime(timestamp).date;
}
