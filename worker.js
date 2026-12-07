const TABLES = new Set([
  'users',
  'cars',
  'daily_notes',
  'completeness_items',
  'damages',
  'service_records',
  'rental_records',
  'vehicle_inspections',
  'vehicle_inspection_items',
  'vehicle_inspection_photos',
]);

const CURRENT_AGREEMENT_VERSION = '1.0';

const COLUMNS = {
  users: new Set(['id', 'username', 'full_name', 'email', 'phone', 'role', 'is_active', 'must_reset_password', 'created_at']),
  cars: new Set(['id', 'name', 'brand', 'model', 'year', 'plate_number', 'color', 'photo_url', 'operational_status', 'periodic_service_start_date', 'annual_tax_due_date', 'plate_tax_due_date', 'created_at']),
  daily_notes: new Set(['id', 'car_id', 'created_by', 'created_name', 'section', 'note_date', 'start_date', 'start_time', 'end_date', 'end_time', 'start_km', 'end_km', 'start_fuel', 'end_fuel', 'content', 'detail', 'need_trial_outside', 'rejection_comment', 'status', 'return_confirmed_by', 'return_confirmed_at', 'reviewed_by', 'reviewed_at', 'key_handover_required', 'key_handed_over_by', 'key_handed_over_at', 'cancelled_by', 'cancelled_at', 'cancellation_reason', 'created_at']),
  completeness_items: new Set(['id', 'car_id', 'name', 'is_present', 'reminder_type', 'next_due_date', 'created_at']),
  damages: new Set(['id', 'car_id', 'rental_id', 'daily_note_id', 'is_return_draft', 'description', 'severity', 'status', 'reported_date', 'resolved_date', 'created_at']),
  service_records: new Set(['id', 'car_id', 'service_date', 'service_type', 'description', 'cost', 'mileage', 'workshop', 'status', 'next_service_date', 'next_service_mileage', 'reminder_enabled', 'is_recurring', 'reminder_interval_months', 'reminder_interval_mileage', 'created_name', 'created_at']),
  rental_records: new Set(['id', 'car_id', 'user_id', 'renter_name', 'renter_email', 'renter_phone', 'start_date', 'start_time', 'end_date', 'end_time', 'total_cost', 'purpose', 'rejection_comment', 'status', 'approved_by', 'approved_at', 'return_confirmed_by', 'return_confirmed_at', 'key_handover_required', 'key_handed_over_by', 'key_handed_over_at', 'cancelled_by', 'cancelled_at', 'cancellation_reason', 'notes', 'created_at']),
  vehicle_inspections: new Set(['id', 'car_id', 'inspector_user_id', 'inspector_name', 'inspection_date', 'mileage', 'model_snapshot', 'plate_snapshot', 'status', 'checked_prepared_by', 'checked_prepared_name', 'checked_prepared_at', 'approved_by', 'approved_name', 'approved_at', 'created_at']),
  vehicle_inspection_items: new Set(['id', 'inspection_id', 'category', 'item_name', 'result', 'remark', 'countermeasure', 'sort_order', 'created_at']),
  vehicle_inspection_photos: new Set(['id', 'item_id', 'object_path', 'created_at']),
};

const CORS_METHODS = 'GET, POST, OPTIONS';
const CORS_HEADERS = 'Authorization, Content-Type';

function base64UrlEncode(input) {
  const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : input;
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlDecode(input) {
  const normalized = input.replace(/-/g, '+').replace(/_/g, '/');
  const binary = atob(normalized + '='.repeat((4 - (normalized.length % 4)) % 4));
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

function serviceHeaders(env, extra = {}) {
  if (!env.SUPABASE_SERVICE_ROLE_KEY) throw new Error('SUPABASE_SERVICE_ROLE_KEY is not configured.');
  return {
    apikey: env.SUPABASE_SERVICE_ROLE_KEY,
    Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
    ...extra,
  };
}

async function signingKey(secret, usages) {
  if (!secret || new TextEncoder().encode(secret).length < 32) {
    throw new Error('APP_JWT_SECRET must be configured with at least 32 bytes.');
  }
  return crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, usages);
}

async function signToken(payload, secret) {
  const header = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = base64UrlEncode(JSON.stringify(payload));
  const content = `${header}.${body}`;
  const key = await signingKey(secret, ['sign']);
  const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(content));
  return `${content}.${base64UrlEncode(new Uint8Array(signature))}`;
}

async function verifyToken(token, secret) {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [headerPart, payloadPart, signaturePart] = parts;
  try {
    const header = JSON.parse(new TextDecoder().decode(base64UrlDecode(headerPart)));
    if (header.alg !== 'HS256' || header.typ !== 'JWT') return null;
    const key = await signingKey(secret, ['verify']);
    const valid = await crypto.subtle.verify(
      'HMAC',
      key,
      base64UrlDecode(signaturePart),
      new TextEncoder().encode(`${headerPart}.${payloadPart}`),
    );
    if (!valid) return null;
    const payload = JSON.parse(new TextDecoder().decode(base64UrlDecode(payloadPart)));
    if (typeof payload.sub !== 'string' || !Number.isInteger(payload.exp) || payload.exp <= Math.floor(Date.now() / 1000)) return null;
    return payload;
  } catch {
    return null;
  }
}

async function getUserById(env, userId) {
  const url = new URL(`${env.SUPABASE_URL.replace(/\/$/, '')}/rest/v1/users`);
  url.searchParams.set('id', `eq.${userId}`);
  url.searchParams.set('select', 'id,username,full_name,email,phone,role,is_active,must_reset_password,agreement_version,agreement_accepted_at,created_at');
  url.searchParams.set('limit', '1');
  const response = await fetch(url, { headers: serviceHeaders(env) });
  if (!response.ok) throw new Error('User profile lookup failed.');
  const [user] = await response.json();
  return user ?? null;
}

async function authenticate(request, env) {
  const authorization = request.headers.get('Authorization');
  if (!authorization?.startsWith('Bearer ')) return null;
  const claims = await verifyToken(authorization.slice('Bearer '.length), env.APP_JWT_SECRET);
  if (!claims) return null;
  const user = await getUserById(env, claims.sub);
  if (!user?.is_active || ![1, 2, 3, 4].includes(user.role)) return null;
  return user;
}

function userCanRead(table, role) {
  if (table === 'users' || table === 'service_records') return [1, 2].includes(role);
  if (table.startsWith('vehicle_inspection')) return [1, 2].includes(role);
  return [1, 2, 3, 4].includes(role);
}

function userCanWrite(table, operation, role) {
  if (table === 'cars') return [1, 2].includes(role);
  if (table === 'users') return false;
  if (table === 'daily_notes') {
    if (operation === 'insert') return [1, 2, 3, 4].includes(role);
    if (operation === 'update') return role === 1;
    if (operation === 'delete') return [1, 2].includes(role);
  }
  if (table === 'completeness_items') return [1, 2].includes(role);
  if (table === 'damages') {
    if (operation === 'insert') return [1, 2, 3, 4].includes(role);
    if (operation === 'update') return [1, 2].includes(role);
    if (operation === 'delete') return role === 1;
  }
  if (table === 'service_records') return [1, 2].includes(role);
  if (table === 'rental_records') {
    if (operation === 'insert') return [1, 2, 3, 4].includes(role);
    if (operation === 'update') return role === 1;
    if (operation === 'delete') return [1, 2].includes(role);
  }
  if (table === 'vehicle_inspections' || table === 'vehicle_inspection_items') return operation === 'insert' && [1, 2].includes(role);
  return false;
}

function validateFilters(table, filters, required = false) {
  if (!Array.isArray(filters)) return null;
  if (required && filters.length === 0) return null;
  const columns = COLUMNS[table];
  for (const filter of filters) {
    if (!filter || !columns.has(filter.column) || !['eq', 'in'].includes(filter.operator)) return null;
    if (filter.operator === 'in' && (!Array.isArray(filter.value) || filter.value.length > 100)) return null;
    if (filter.operator === 'eq' && (filter.value === null || ['object', 'function'].includes(typeof filter.value))) return null;
  }
  return filters;
}

function isUnitScheduleConflict(message) {
  return /Siklus peminjaman|Unit sudah terbooking|Investigation.*rentang tanggal|jadwal Service.*rentang tanggal|sedang dalam perawatan|berstatus Inactive|Pajak kendaraan jatuh tempo/i.test(message);
}

function encodeFilter(filter) {
  if (filter.operator === 'eq') return `eq.${String(filter.value)}`;
  const values = filter.value.map((value) => {
    const stringValue = String(value);
    if (/[(),"\\]/.test(stringValue)) throw new Error('Invalid filter value.');
    return typeof value === 'string' ? `"${stringValue}"` : stringValue;
  });
  return `in.(${values.join(',')})`;
}

function safeSelection(table, requested) {
  if (table === 'users') return 'id,username,full_name,email,phone,role,is_active,must_reset_password,created_at';
  if (typeof requested !== 'string') return '*';
  if (requested.replace(/\s/g, '') === '*,cars(name)') {
    return ['rental_records', 'daily_notes', 'service_records', 'completeness_items', 'damages'].includes(table)
      ? '*,cars(name)'
      : '*';
  }
  const columns = requested.split(',').map((column) => column.trim());
  if (columns.length > 0 && columns.every((column) => COLUMNS[table].has(column))) return columns.join(',');
  return '*';
}

function buildPostgrestUrl(env, table, body) {
  if (!TABLES.has(table)) throw new Error('Table is not available through the application API.');
  const url = new URL(`${env.SUPABASE_URL.replace(/\/$/, '')}/rest/v1/${table}`);
  url.searchParams.set('select', safeSelection(table, body.select));
  const filters = validateFilters(table, body.filters ?? []);
  if (!filters) throw new Error('Invalid query filters.');
  for (const filter of filters) url.searchParams.set(filter.column, encodeFilter(filter));

  if (body.order) {
    if (!COLUMNS[table].has(body.order.column) || typeof body.order.ascending !== 'boolean') throw new Error('Invalid order parameter.');
    url.searchParams.set('order', `${body.order.column}.${body.order.ascending ? 'asc' : 'desc'}`);
  }
  return url;
}

async function getCarFuelLevels(request, env) {
  let body;
  try {
    body = await request.json();
  } catch {
    return { status: 400, error: 'Invalid JSON body.' };
  }

  const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  if (!Array.isArray(body?.car_ids) || body.car_ids.length > 100
    || body.car_ids.some((id) => typeof id !== 'string' || !uuidPattern.test(id))) {
    return { status: 400, error: 'Daftar ID mobil tidak valid.' };
  }
  const carIds = [...new Set(body.car_ids)];
  if (!carIds.length) return { status: 200, data: {} };

  const baseUrl = env.SUPABASE_URL.replace(/\/$/, '');
  const fetchRows = async (table, params) => {
    const url = new URL(`${baseUrl}/rest/v1/${table}`);
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
    const response = await fetch(url, { headers: serviceHeaders(env) });
    const rows = await response.json().catch(() => null);
    if (!response.ok || !Array.isArray(rows)) throw new Error(`Fuel history query failed for ${table}.`);
    return rows;
  };
  const carIdFilter = `in.(${carIds.join(',')})`;
  const [rentals, investigations] = await Promise.all([
    fetchRows('rental_records', {
      select: 'id,car_id',
      car_id: carIdFilter,
      status: 'in.(approved,active,overdue,completed,returned)',
    }),
    fetchRows('daily_notes', {
      select: 'id,car_id,status,end_fuel,return_confirmed_at,created_at',
      car_id: carIdFilter,
      status: 'in.(active,completed)',
    }),
  ]);
  const rentalIds = rentals.map((rental) => rental.id);
  const investigationIds = investigations.map((note) => note.id);
  const [rentalItineraries, investigationItineraries] = await Promise.all([
    rentalIds.length
      ? fetchRows('rental_return_itineraries', {
        select: 'rental_id,end_fuel,submitted_at',
        rental_id: `in.(${rentalIds.join(',')})`,
        submitted_at: 'not.is.null',
      })
      : [],
    investigationIds.length
      ? fetchRows('daily_note_return_itineraries', {
        select: 'note_id,end_fuel,submitted_at',
        note_id: `in.(${investigationIds.join(',')})`,
        submitted_at: 'not.is.null',
      })
      : [],
  ]);

  const levels = Object.fromEntries(carIds.map((id) => [id, null]));
  const timestamps = new Map();
  const considerFuel = (carId, fuel, submittedAt) => {
    if (typeof carId !== 'string' || !Object.prototype.hasOwnProperty.call(levels, carId)
      || !Number.isInteger(fuel) || fuel < 0 || fuel > 100) return;
    const timestamp = Date.parse(submittedAt);
    if (!Number.isFinite(timestamp) || timestamp <= (timestamps.get(carId) ?? -Infinity)) return;
    levels[carId] = fuel;
    timestamps.set(carId, timestamp);
  };
  const carByRentalId = new Map(rentals.map((rental) => [rental.id, rental.car_id]));
  const carByInvestigationId = new Map(investigations.map((note) => [note.id, note.car_id]));
  const notesWithItinerary = new Set(investigationItineraries.map((itinerary) => itinerary.note_id));
  for (const itinerary of rentalItineraries) {
    considerFuel(carByRentalId.get(itinerary.rental_id), itinerary.end_fuel, itinerary.submitted_at);
  }
  for (const itinerary of investigationItineraries) {
    considerFuel(carByInvestigationId.get(itinerary.note_id), itinerary.end_fuel, itinerary.submitted_at);
  }
  for (const note of investigations) {
    if (note.status === 'completed' && !notesWithItinerary.has(note.id)) {
      considerFuel(note.car_id, note.end_fuel, note.return_confirmed_at ?? note.created_at);
    }
  }

  return { status: 200, data: levels };
}

async function getDashboard(env, request) {
  const requestUrl = new URL(request.url);
  const startDate = /^\d{4}-\d{2}-\d{2}$/.test(requestUrl.searchParams.get('start') ?? '') ? requestUrl.searchParams.get('start') : null;
  const endDate = /^\d{4}-\d{2}-\d{2}$/.test(requestUrl.searchParams.get('end') ?? '') ? requestUrl.searchParams.get('end') : null;
  const selectedUnit = requestUrl.searchParams.get('unit') || null;
  const baseUrl = env.SUPABASE_URL.replace(/\/$/, '');
  const tables = [
    ['cars', 'id,name,brand,model,year,plate_number,created_at'],
    ['rental_records', 'id,car_id,user_id,renter_name,start_date,end_date,purpose,status,notes,total_cost,created_at'],
    ['service_records', 'id,car_id,service_date,service_type,description,cost,status,created_name,created_at'],
    ['daily_notes', 'id,car_id,note_date,created_name,section,content,detail,status,start_date,end_date,created_at'],
    ['vehicle_inspections', 'id,car_id,inspection_date,status,mileage,inspector_name,created_at'],
    ['damages', 'id,car_id,reported_date,description,severity,status,created_at,is_return_draft'],
    ['completeness_items', 'car_id,is_present'],
    ['users', 'id,full_name'],
  ];
  const responses = await Promise.all(tables.map(async ([table, select]) => {
    const url = new URL(`${baseUrl}/rest/v1/${table}`);
    url.searchParams.set('select', select);
    const response = await fetch(url, { headers: serviceHeaders(env) });
    const rows = await response.json().catch(() => null);
    if (!response.ok || !Array.isArray(rows)) throw new Error(`Dashboard data query failed for ${table}.`);
    return rows;
  }));
  const [cars, rentals, services, notes, inspections, damages, completeness, users] = responses;
  const userNames = new Map(users.map((row) => [row.id, row.full_name]));
  const inRange = (value) => (!startDate || value >= startDate) && (!endDate || value <= endDate);
  const visibleCars = cars.filter((car) => !selectedUnit || car.id === selectedUnit);
  const visibleIds = new Set(visibleCars.map((car) => car.id));
  const filtered = (rows, field) => rows.filter((row) => visibleIds.has(row.car_id) && inRange(row[field]));
  const filteredRentals = filtered(rentals, 'start_date');
  const filteredServices = filtered(services, 'service_date');
  const filteredNotes = filtered(notes, 'start_date');
  const filteredInspections = filtered(inspections, 'inspection_date');
  const filteredDamages = filtered(damages.filter((row) => row.is_return_draft !== true), 'reported_date');
  const activeStatuses = new Set(['active', 'approved', 'overdue']);
  const units = visibleCars.map((car) => {
    const unitServices = filteredServices.filter((row) => row.car_id === car.id);
    const unitRentals = filteredRentals.filter((row) => row.car_id === car.id);
    const unitDamages = filteredDamages.filter((row) => row.car_id === car.id && row.status !== 'fixed');
    const unitCompleteness = completeness.filter((row) => row.car_id === car.id);
    const completenessScore = unitCompleteness.length
      ? Math.round((unitCompleteness.filter((row) => row.is_present).length / unitCompleteness.length) * 100) : 100;
    const inService = unitServices.some((row) => row.status === 'scheduled');
    const isRented = unitRentals.some((row) => activeStatuses.has(row.status));
    const status = unitDamages.some((row) => row.severity === 'high') ? 'attention' : inService ? 'service' : isRented ? 'rented' : 'available';
    return {
      id: car.id, name: car.name, brand: car.brand, model: car.model, year: car.year, plate_number: car.plate_number, status,
      service_count: unitServices.length, open_damages: unitDamages.length, completeness: completenessScore,
      last_service: unitServices.map((row) => row.service_date).filter(Boolean).sort().reverse()[0] ?? null,
    };
  });
  const histories = [
    ...filteredServices.map((row) => ({ id: row.id, type: 'service', date: row.service_date, unit_id: row.car_id, activity: row.service_type || '', detail: row.description || '', user: row.created_name || '', status: row.status || '' })),
    ...filteredRentals.map((row) => ({ id: row.id, type: 'rental', date: row.start_date, unit_id: row.car_id, activity: row.purpose || '', detail: row.notes || '', user: userNames.get(row.user_id) || '', status: row.status || '' })),
    ...filteredInspections.map((row) => ({ id: row.id, type: 'inspection', date: row.inspection_date, unit_id: row.car_id, activity: 'Investigasi / inspeksi unit', detail: '', user: row.inspector_name || '', status: row.status || '' })),
    ...filteredNotes.map((row) => ({ id: row.id, type: 'transport', date: row.start_date, unit_id: row.car_id, activity: row.content || '', detail: row.detail || '', user: row.created_name || '', status: row.status || '' })),
    ...filteredDamages.map((row) => ({ id: row.id, type: 'damage', date: row.reported_date, unit_id: row.car_id, activity: row.description || '', detail: '', user: '', status: row.status || '' })),
  ].sort((a, b) => b.date.localeCompare(a.date));
  const dateKeys = [...new Set(histories.map((item) => item.date.slice(0, 7)))].sort().slice(-6);
  const activity = dateKeys.map((key) => ({
    label: key.slice(5) + '/' + key.slice(2, 4),
    service: histories.filter((item) => item.type === 'service' && item.date.startsWith(key)).length,
    rental: histories.filter((item) => item.type === 'rental' && item.date.startsWith(key)).length,
    inspection: histories.filter((item) => item.type === 'inspection' && item.date.startsWith(key)).length,
    transport: histories.filter((item) => item.type === 'transport' && item.date.startsWith(key)).length,
    damage: histories.filter((item) => item.type === 'damage' && item.date.startsWith(key)).length,
  }));
  return {
    updated_at: new Date().toISOString(),
    units,
    unit_options: cars.map((car) => ({ id: car.id, name: car.name, brand: car.brand, model: car.model, year: car.year, plate_number: car.plate_number })),
    histories,
    activity,
    totals: { service: filteredServices.length, rental: filteredRentals.length, inspection: filteredInspections.length, transport: filteredNotes.length, damage: filteredDamages.length },
  };
}

async function proxyQuery(env, user, body) {
  const { table } = body;
  const requestedSelection = body.select?.replace(/\s/g, '');
  const isServiceAvailabilityQuery = table === 'service_records'
    && [3, 4].includes(user.role)
    && requestedSelection === 'car_id,status,service_date';
  if (!TABLES.has(table) || (!userCanRead(table, user.role) && !isServiceAvailabilityQuery)) {
    return { status: 403, error: 'Role is not allowed to read this table.' };
  }
  let query = body;
  if (table === 'rental_records' && [3, 4].includes(user.role)) {
    const filters = validateFilters(table, body.filters ?? []);
    if (!filters) throw new Error('Invalid query filters.');
    const requestedSelection = body.select?.replace(/\s/g, '');
    const isDateTimeAvailabilityQuery = requestedSelection === 'car_id,status,start_date,start_time,end_date,end_time';
    const isAvailabilityQuery = requestedSelection === 'car_id,status'
      || requestedSelection === 'car_id,status,start_date,end_date'
      || isDateTimeAvailabilityQuery;
    const isCarStatusQuery = requestedSelection === 'car_id,status,renter_name,start_date,start_time,end_date,end_time'
      || requestedSelection === 'car_id,status,renter_name,end_date,end_time';
    const isDateAvailabilityQuery = requestedSelection === 'car_id,status,start_date,end_date';
    query = {
      ...body,
      filters: [
        ...filters.filter((filter) => filter.column !== 'user_id' && (!(isAvailabilityQuery || isCarStatusQuery) || filter.column !== 'status')),
        ...(isAvailabilityQuery || isCarStatusQuery
          ? [{ column: 'status', operator: 'in', value: ['pending', 'active', 'approved', 'overdue'] }]
          : [{ column: 'user_id', operator: 'eq', value: user.id }]),
      ],
      ...(isAvailabilityQuery ? {
        select: isDateTimeAvailabilityQuery
          ? 'car_id,status,start_date,start_time,end_date,end_time'
          : isDateAvailabilityQuery ? 'car_id,status,start_date,end_date' : 'car_id,status',
      } : {}),
      ...(isCarStatusQuery ? {
        select: requestedSelection === 'car_id,status,renter_name,start_date,start_time,end_date,end_time'
          ? 'car_id,status,start_date,start_time,end_date,end_time'
          : 'car_id,status,end_date,end_time',
      } : {}),
    };
  }
  if (table === 'daily_notes' && [3, 4].includes(user.role)) {
    const filters = validateFilters(table, body.filters ?? []);
    if (!filters) return { status: 403, error: 'Investigation history is not available for this account.' };
    const requestedSelection = body.select?.replace(/\s/g, '');
    const isInvestigationStatusQuery = requestedSelection === 'car_id,status,start_date,start_time,end_date,end_time';
    if (isInvestigationStatusQuery) {
      if (filters.some((filter) => !['car_id', 'status'].includes(filter.column))) {
        return { status: 400, error: 'Invalid Investigation status filters.' };
      }
      query = {
        ...body,
        filters: [
          ...filters.filter((filter) => filter.column === 'car_id'),
          { column: 'status', operator: 'in', value: ['pending_approval', 'active'] },
        ],
        select: 'car_id,status,start_date,start_time,end_date,end_time',
      };
    } else {
      query = {
        ...body,
        filters: [
          ...filters.filter((filter) => filter.column !== 'created_by'),
          { column: 'created_by', operator: 'eq', value: user.id },
        ],
      };
    }
  }
  if (isServiceAvailabilityQuery) {
    const filters = validateFilters(table, body.filters ?? []);
    if (!filters || filters.some((filter) => !['car_id', 'status'].includes(filter.column))) {
      return { status: 400, error: 'Invalid Service availability filters.' };
    }
    query = {
      ...body,
      filters: [
        ...filters.filter((filter) => filter.column === 'car_id'),
        { column: 'status', operator: 'in', value: ['scheduled', 'in_progress'] },
      ],
      select: 'car_id,status,service_date',
    };
  }
  if (table === 'cars' && [3, 4].includes(user.role)) {
    const filters = validateFilters(table, body.filters ?? []);
    if (!filters) return { status: 400, error: 'Invalid car filters.' };
    query = {
      ...query,
      filters: [
        ...filters.filter((filter) => filter.column !== 'operational_status'),
        { column: 'operational_status', operator: 'in', value: ['ready', 'under_maintenance'] },
      ],
    };
  }
  const url = buildPostgrestUrl(env, table, query);
  const response = await fetch(url, { headers: serviceHeaders(env) });
  const result = await response.json().catch(() => null);
  if (!response.ok) return { status: response.status, error: result?.message ?? 'Database query failed.' };
  if (body.single) {
    if (!Array.isArray(result) || result.length === 0) return { status: 404, error: 'Record not found.' };
    return { status: 200, data: result[0] };
  }
  return { status: 200, data: result };
}

async function proxyMutation(env, user, body) {
  const { table, operation } = body;
  if (!TABLES.has(table) || !['insert', 'update', 'delete'].includes(operation) || !userCanWrite(table, operation, user.role)) {
    return { status: 403, error: 'Role is not allowed to perform this operation.' };
  }
  if (table === 'rental_records' && operation === 'insert') {
    return { status: 400, error: 'Rental records must be created through the cycle endpoint.' };
  }

  const requiredFilters = operation !== 'insert';
  const filters = validateFilters(table, body.filters ?? [], requiredFilters);
  if (!filters) return { status: 400, error: 'Invalid mutation filters.' };
  if (operation !== 'delete' && (!body.values || typeof body.values !== 'object' || (Array.isArray(body.values) && operation !== 'insert'))) {
    return { status: 400, error: 'Mutation data is invalid.' };
  }

  const values = operation === 'insert'
    ? (Array.isArray(body.values) ? body.values.map((value) => ({ ...value })) : { ...body.values })
    : body.values;
  if (table === 'daily_notes' && operation === 'insert' && [3, 4].includes(user.role)) {
    const rentalUrl = new URL(`${env.SUPABASE_URL.replace(/\/$/, '')}/rest/v1/rental_records`);
    rentalUrl.searchParams.set('select', 'id');
    rentalUrl.searchParams.set('user_id', `eq.${user.id}`);
    rentalUrl.searchParams.set('status', 'in.(pending,approved,active,overdue)');
    rentalUrl.searchParams.set('limit', '1');
    const rentalResponse = await fetch(rentalUrl, { headers: serviceHeaders(env) });
    const openRentals = await rentalResponse.json().catch(() => null);
    if (!rentalResponse.ok || !Array.isArray(openRentals)) {
      return { status: 503, error: 'Tidak dapat memverifikasi siklus Transportation saat ini. Coba lagi.' };
    }
    if (openRentals.length > 0) {
      return { status: 409, error: 'Siklus Transportation masih berjalan. Pengajuan Investigation tersedia setelah semua unit dikonfirmasi diterima.' };
    }
  }
  if (table === 'service_records' && operation !== 'delete') {
    const createdName = typeof user.full_name === 'string' ? user.full_name.trim() : '';
    if (!createdName) return { status: 400, error: 'Nama user belum tersedia pada profil akun.' };
    const records = Array.isArray(values) ? values : [values];
    for (const record of records) {
      if (operation === 'insert' || record.status === 'completed') record.created_name = createdName;
      else delete record.created_name;
    }
  }
  if (table === 'damages' && operation !== 'delete') {
    const records = Array.isArray(values) ? values : [values];
    for (const record of records) {
      delete record.rental_id;
      delete record.daily_note_id;
      delete record.is_return_draft;
    }
  }
  if (table === 'daily_notes' && operation !== 'delete') {
    const records = Array.isArray(values) ? values : [values];
    if (operation === 'insert') {
      const createdName = typeof user.full_name === 'string' ? user.full_name.trim() : '';
      if (!createdName) return { status: 400, error: 'Nama user belum tersedia pada profil akun.' };
      for (const record of records) {
        record.created_by = user.id;
        record.created_name = createdName;
        record.status = [3, 4].includes(user.role) ? 'pending_approval' : 'active';
        record.start_km = null;
        record.start_fuel = null;
        record.end_km = null;
        record.end_fuel = null;
        delete record.return_confirmed_by;
        delete record.return_confirmed_at;
        delete record.reviewed_by;
        delete record.reviewed_at;
        delete record.key_handover_required;
        delete record.key_handed_over_by;
        delete record.key_handed_over_at;
        delete record.cancelled_by;
        delete record.cancelled_at;
        delete record.cancellation_reason;
      }
    } else {
      for (const record of records) {
        delete record.created_name;
        delete record.created_by;
        delete record.start_km;
        delete record.start_fuel;
        delete record.end_km;
        delete record.end_fuel;
        delete record.status;
        delete record.return_confirmed_by;
        delete record.return_confirmed_at;
        delete record.reviewed_by;
        delete record.reviewed_at;
        delete record.key_handover_required;
        delete record.key_handed_over_by;
        delete record.key_handed_over_at;
        delete record.cancelled_by;
        delete record.cancelled_at;
        delete record.cancellation_reason;
      }
    }
  }
  if (table === 'rental_records' && operation === 'update') {
    const records = Array.isArray(values) ? values : [values];
    for (const record of records) {
      delete record.status;
      delete record.key_handover_required;
      delete record.key_handed_over_by;
      delete record.key_handed_over_at;
      delete record.cancelled_by;
      delete record.cancelled_at;
      delete record.cancellation_reason;
      delete record.return_confirmed_by;
      delete record.return_confirmed_at;
    }
  }
  if (table === 'vehicle_inspections' && operation === 'insert') {
    if (![1, 2].includes(user.role) || Array.isArray(values)) return { status: 403, error: 'Hanya Role 1 dan 2 yang dapat membuat pengecekan.' };
    if (typeof user.full_name !== 'string' || !user.full_name.trim()) return { status: 400, error: 'Nama Inspector belum tersedia pada profil akun.' };
    if (typeof values.car_id !== 'string' || !Number.isInteger(values.mileage) || values.mileage < 0 || !/^\d{4}-\d{2}-\d{2}$/.test(values.inspection_date ?? '')) {
      return { status: 400, error: 'Tanggal dan kilometer pengecekan tidak valid.' };
    }
    const carUrl = new URL(`${env.SUPABASE_URL.replace(/\/$/, '')}/rest/v1/cars`);
    carUrl.searchParams.set('id', `eq.${values.car_id}`);
    carUrl.searchParams.set('select', 'id,model,plate_number');
    const carResponse = await fetch(carUrl, { headers: serviceHeaders(env) });
    const [car] = await carResponse.json().catch(() => []);
    if (!car) return { status: 404, error: 'Mobil tidak ditemukan.' };
    values.model_snapshot = car.model ?? '';
    values.plate_snapshot = car.plate_number ?? '';
    values.inspector_user_id = user.id;
    values.inspector_name = user.full_name;
    values.status = user.role === 1 ? 'approved' : 'pending_approval';
    values.checked_prepared_by = user.id;
    values.checked_prepared_name = user.full_name;
    values.checked_prepared_at = new Date().toISOString();
    values.approved_by = user.role === 1 ? user.id : null;
    values.approved_name = user.role === 1 ? user.full_name : null;
    values.approved_at = user.role === 1 ? new Date().toISOString() : null;
  }
  if (table === 'vehicle_inspection_items' && operation === 'insert') {
    if (![1, 2].includes(user.role) || !Array.isArray(values) || values.length < 1 || values.length > 100) {
      return { status: 403, error: 'Hanya Role 1 dan 2 yang dapat mengisi butir pengecekan.' };
    }
    const inspectionIds = [...new Set(values.map((value) => value.inspection_id))];
    if (inspectionIds.length !== 1 || typeof inspectionIds[0] !== 'string') return { status: 400, error: 'Butir harus terkait ke satu pengecekan.' };
    const inspectionUrl = new URL(`${env.SUPABASE_URL.replace(/\/$/, '')}/rest/v1/vehicle_inspections`);
    inspectionUrl.searchParams.set('id', `eq.${inspectionIds[0]}`);
    inspectionUrl.searchParams.set('select', 'id,inspector_user_id,status,created_at');
    const inspectionResponse = await fetch(inspectionUrl, { headers: serviceHeaders(env) });
    const [inspection] = await inspectionResponse.json().catch(() => []);
    const allowedInitialStatus = user.role === 1 ? 'approved' : 'pending_approval';
    if (!inspectionResponse.ok || !inspection || inspection.inspector_user_id !== user.id || inspection.status !== allowedInitialStatus) {
      return { status: 403, error: 'Pengecekan tidak ditemukan atau sudah dikirim untuk approval.' };
    }
    const existingItemsUrl = new URL(`${env.SUPABASE_URL.replace(/\/$/, '')}/rest/v1/vehicle_inspection_items`);
    existingItemsUrl.searchParams.set('inspection_id', `eq.${inspectionIds[0]}`);
    existingItemsUrl.searchParams.set('select', 'id');
    const existingItemsResponse = await fetch(existingItemsUrl, { headers: serviceHeaders(env) });
    const existingItems = await existingItemsResponse.json().catch(() => []);
    if (!existingItemsResponse.ok || existingItems.length > 0) return { status: 409, error: 'Butir pengecekan sudah pernah disimpan.' };
    if (values.some((value) => !value || value.category?.length > 80 || value.item_name?.length > 160 || !Number.isInteger(value.sort_order)
      || !['ok', 'ng'].includes(value.result) || typeof value.remark !== 'string' || (value.result === 'ng' && !value.remark.trim()))) {
      return { status: 400, error: 'Data butir pengecekan tidak valid.' };
    }
  }
  if (table === 'rental_records' && operation === 'insert') {
    delete values.approved_by;
    delete values.approved_at;
    delete values.return_confirmed_by;
    delete values.return_confirmed_at;
    values.start_time ??= '00:00';
    if (user.role === 3 || user.role === 4) {
      values.user_id = user.id;
      values.status = 'pending';
    }
  }

  const url = buildPostgrestUrl(env, table, { select: body.select, filters: filters.map((filter) => ({ ...filter, value: filter.value })) });
  const method = operation === 'insert' ? 'POST' : operation === 'update' ? 'PATCH' : 'DELETE';
  const headers = serviceHeaders(env, { Prefer: 'return=representation' });
  if (operation !== 'delete') headers['Content-Type'] = 'application/json';
  const response = await fetch(url, {
    method,
    headers,
    ...(operation === 'delete' ? {} : { body: JSON.stringify(values) }),
  });
  const result = await response.json().catch(() => null);
  if (!response.ok) {
    const error = result?.message ?? 'Database mutation failed.';
    return { status: isUnitScheduleConflict(error) ? 409 : response.status, error };
  }
  const notificationErrors = table === 'daily_notes' && operation === 'insert' && [3, 4].includes(user.role)
    ? await Promise.all((Array.isArray(result) ? result : [])
      .filter((note) => note.status === 'pending_approval')
      .map((note) => sendInvestigationSubmissionNotification(env, note)))
    : [];
  const notificationError = notificationErrors.find(Boolean);
  if (body.single) {
    if (!Array.isArray(result) || result.length === 0) return { status: 404, error: 'Record not found.' };
    return { status: 200, data: result[0], ...(notificationError ? { notificationError } : {}) };
  }
  return { status: 200, data: result, ...(notificationError ? { notificationError } : {}) };
}

async function login(request, env) {
  const missingBindings = ['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'APP_JWT_SECRET', 'AUTH_IP_LIMITER', 'AUTH_USERNAME_LIMITER']
    .filter((name) => !env[name]);
  if (missingBindings.length > 0) {
    return { status: 503, error: `Authentication service is not configured. Missing: ${missingBindings.join(', ')}.` };
  }
  const ipLimit = await env.AUTH_IP_LIMITER.limit({ key: request.headers.get('CF-Connecting-IP') || 'unknown' });
  if (!ipLimit.success) return { status: 429, error: 'Too many login attempts. Try again shortly.' };

  let body;
  try {
    body = await request.json();
  } catch {
    return { status: 400, error: 'Invalid JSON body.' };
  }
  const username = typeof body?.username === 'string' ? body.username.trim() : '';
  const password = typeof body?.password === 'string' ? body.password : '';
  if (!username || !password) return { status: 400, error: 'Username and password are required.' };
  const usernameLimit = await env.AUTH_USERNAME_LIMITER.limit({ key: username.toLowerCase() });
  if (!usernameLimit.success) return { status: 429, error: 'Too many login attempts. Try again shortly.' };

  const response = await fetch(`${env.SUPABASE_URL.replace(/\/$/, '')}/rest/v1/rpc/auth_login`, {
    method: 'POST',
    headers: serviceHeaders(env, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({ _username: username, _password: password }),
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || !Array.isArray(result) || !result[0]) return { status: 401, error: 'Username or password is invalid.' };
  const user = await getUserById(env, result[0].id);
  if (!user) return { status: 401, error: 'Username or password is invalid.' };
  const expiresAt = Math.floor(Date.now() / 1000) + 8 * 60 * 60;
  const token = await signToken({ sub: user.id, exp: expiresAt }, env.APP_JWT_SECRET);
  return { status: 200, data: { user, token, expiresAt: expiresAt * 1000 } };
}

const PASSWORD_RESET_REQUEST_MESSAGE = 'Jika username terdaftar dan email profil valid, kode reset akan dikirim ke email tersebut. Periksa folder spam; jika belum masuk, tunggu satu menit sebelum mencoba lagi.';

function isValidPasswordResetUsername(username) {
  return typeof username === 'string' && /^[A-Za-z0-9._-]{3,30}$/.test(username.trim());
}

function generatePasswordResetCode() {
  const value = crypto.getRandomValues(new Uint32Array(1))[0] % 1000000;
  return String(value).padStart(6, '0');
}

async function requestPasswordReset(request, env) {
  if (['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'AUTH_IP_LIMITER', 'AUTH_USERNAME_LIMITER', 'PASSWORD_RESET_AUTOMATION_URL'].some((name) => !env[name])) {
    return { status: 503, error: 'Layanan reset password belum dikonfigurasi.' };
  }

  const ipLimit = await env.AUTH_IP_LIMITER.limit({ key: `password-reset:${request.headers.get('CF-Connecting-IP') || 'unknown'}` });
  if (!ipLimit.success) return { status: 429, error: 'Terlalu banyak permintaan. Silakan coba lagi nanti.' };

  let body;
  try {
    body = await request.json();
  } catch {
    return { status: 400, error: 'Invalid JSON body.' };
  }
  const username = typeof body?.username === 'string' ? body.username.trim() : '';
  if (!isValidPasswordResetUsername(username)) return { status: 400, error: 'Username tidak valid.' };

  const usernameLimit = await env.AUTH_USERNAME_LIMITER.limit({ key: `password-reset:${username.toLowerCase()}` });
  if (!usernameLimit.success) return { status: 200, data: { message: PASSWORD_RESET_REQUEST_MESSAGE } };

  const code = generatePasswordResetCode();
  const response = await fetch(`${env.SUPABASE_URL.replace(/\/$/, '')}/rest/v1/rpc/issue_password_reset`, {
    method: 'POST',
    headers: serviceHeaders(env, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({ _username: username, _code: code }),
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || !Array.isArray(result)) throw new Error('Password reset challenge could not be issued.');

  const recipient = result[0];
  if (recipient && typeof recipient.email === 'string') {
    try {
      const emailResponse = await fetch(env.PASSWORD_RESET_AUTOMATION_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: recipient.email,
          recipient_name: typeof recipient.recipient_name === 'string' ? recipient.recipient_name : '',
          code,
          expires_in_minutes: 10,
        }),
      });
      if (!emailResponse.ok) console.error('Password reset email delivery failed with status:', emailResponse.status);
    } catch {
      console.error('Password reset email delivery failed.');
    }
  }

  return { status: 200, data: { message: PASSWORD_RESET_REQUEST_MESSAGE } };
}

async function completePasswordReset(request, env) {
  if (['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'AUTH_IP_LIMITER', 'AUTH_USERNAME_LIMITER'].some((name) => !env[name])) {
    return { status: 503, error: 'Layanan reset password belum dikonfigurasi.' };
  }

  const ipLimit = await env.AUTH_IP_LIMITER.limit({ key: `password-reset:${request.headers.get('CF-Connecting-IP') || 'unknown'}` });
  if (!ipLimit.success) return { status: 429, error: 'Terlalu banyak percobaan. Silakan coba lagi nanti.' };

  let body;
  try {
    body = await request.json();
  } catch {
    return { status: 400, error: 'Invalid JSON body.' };
  }
  const username = typeof body?.username === 'string' ? body.username.trim() : '';
  const code = typeof body?.code === 'string' ? body.code.trim() : '';
  const newPassword = typeof body?.new_password === 'string' ? body.new_password : '';
  if (!isValidPasswordResetUsername(username) || !/^\d{6}$/.test(code)
    || newPassword.length < 8 || newPassword.length > 128) {
    return { status: 400, error: 'Username, kode, atau password baru tidak valid.' };
  }

  const usernameLimit = await env.AUTH_USERNAME_LIMITER.limit({ key: `password-reset:${username.toLowerCase()}` });
  if (!usernameLimit.success) return { status: 429, error: 'Terlalu banyak percobaan. Silakan coba lagi nanti.' };

  const response = await fetch(`${env.SUPABASE_URL.replace(/\/$/, '')}/rest/v1/rpc/complete_password_reset`, {
    method: 'POST',
    headers: serviceHeaders(env, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({ _username: username, _code: code, _new_password: newPassword }),
  });
  const result = await response.json().catch(() => null);
  if (!response.ok) throw new Error('Password reset could not be completed.');
  if (result !== true) return { status: 400, error: 'Kode tidak valid atau sudah kedaluwarsa.' };
  return { status: 200, data: { success: true } };
}

async function register(request, env) {
  const missingBindings = ['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'APP_JWT_SECRET', 'AUTH_IP_LIMITER', 'AUTH_USERNAME_LIMITER']
    .filter((name) => !env[name]);
  if (missingBindings.length > 0) {
    return { status: 503, error: `Authentication service is not configured. Missing: ${missingBindings.join(', ')}.` };
  }
  const ipLimit = await env.AUTH_IP_LIMITER.limit({ key: request.headers.get('CF-Connecting-IP') || 'unknown' });
  if (!ipLimit.success) return { status: 429, error: 'Too many registration attempts. Try again shortly.' };

  let body;
  try {
    body = await request.json();
  } catch {
    return { status: 400, error: 'Invalid JSON body.' };
  }
  const username = typeof body?.username === 'string' ? body.username.trim() : '';
  const fullName = typeof body?.fullName === 'string' ? body.fullName.trim() : '';
  const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
  const phone = typeof body?.phone === 'string' ? body.phone.trim() : '';
  const password = typeof body?.password === 'string' ? body.password : '';
  if (!/^[a-zA-Z0-9._-]{3,30}$/.test(username)) return { status: 400, error: 'Username must be 3-30 characters and use only letters, numbers, dots, underscores, or hyphens.' };
  if (!fullName || fullName.length > 100) return { status: 400, error: 'Full name is required and must be at most 100 characters.' };
  if (email.length > 254 || !/^\S+@\S+\.\S+$/.test(email)) return { status: 400, error: 'A valid email address is required.' };
  if (phone.length > 30 || phone.replace(/\D/g, '').length < 7) return { status: 400, error: 'A valid phone number is required.' };
  if (password.length < 8 || password.length > 128) return { status: 400, error: 'Password must be between 8 and 128 characters.' };

  const usernameLimit = await env.AUTH_USERNAME_LIMITER.limit({ key: `register:${username.toLowerCase()}` });
  if (!usernameLimit.success) return { status: 429, error: 'Too many registration attempts. Try again shortly.' };

  const response = await fetch(`${env.SUPABASE_URL.replace(/\/$/, '')}/rest/v1/rpc/auth_register`, {
    method: 'POST',
    headers: serviceHeaders(env, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({ _username: username, _full_name: fullName, _email: email, _phone: phone, _password: password }),
  });
  const result = await response.json().catch(() => null);
  if (!response.ok) throw new Error('Account registration failed.');
  if (!Array.isArray(result) || !result[0]) return { status: 409, error: 'Username is already taken.' };
  const user = await getUserById(env, result[0].id);
  if (!user) throw new Error('Registered user profile lookup failed.');
  const expiresAt = Math.floor(Date.now() / 1000) + 8 * 60 * 60;
  const token = await signToken({ sub: user.id, exp: expiresAt }, env.APP_JWT_SECRET);
  return { status: 201, data: { user, token, expiresAt: expiresAt * 1000 } };
}

async function updateUserProfile(request, env, user) {
  let body;
  try {
    body = await request.json();
  } catch {
    return { status: 400, error: 'Invalid JSON body.' };
  }

  const fullName = typeof body?.full_name === 'string' ? body.full_name.trim() : '';
  const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
  const phone = typeof body?.phone === 'string' ? body.phone.trim() : '';
  if (!fullName || fullName.length > 100) return { status: 400, error: 'Nama lengkap wajib diisi dan maksimal 100 karakter.' };
  if (email.length > 254 || !/^\S+@\S+\.\S+$/.test(email)) return { status: 400, error: 'Alamat email tidak valid.' };
  if (phone.length > 30 || phone.replace(/\D/g, '').length < 7) return { status: 400, error: 'Nomor telepon tidak valid.' };

  const url = new URL(`${env.SUPABASE_URL.replace(/\/$/, '')}/rest/v1/users`);
  url.searchParams.set('id', `eq.${user.id}`);
  url.searchParams.set('select', 'id,username,full_name,email,phone,role,is_active,must_reset_password,agreement_version,agreement_accepted_at,created_at');
  const response = await fetch(url, {
    method: 'PATCH',
    headers: serviceHeaders(env, { 'Content-Type': 'application/json', Prefer: 'return=representation' }),
    body: JSON.stringify({ full_name: fullName, email, phone }),
  });
  const result = await response.json().catch(() => null);
  if (!response.ok) return { status: 400, error: result?.message ?? 'Profile update failed.' };
  if (!Array.isArray(result) || !result[0]) return { status: 404, error: 'Profil pengguna tidak ditemukan.' };
  return { status: 200, data: result[0] };
}

async function completeFirstLogin(request, env, user) {
  if (!user.must_reset_password) return { status: 409, error: 'Akun ini tidak memerlukan onboarding.' };

  let body;
  try {
    body = await request.json();
  } catch {
    return { status: 400, error: 'Invalid JSON body.' };
  }

  const fullName = typeof body?.full_name === 'string' ? body.full_name.trim() : '';
  const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
  const phone = typeof body?.phone === 'string' ? body.phone.trim() : '';
  const newPassword = typeof body?.new_password === 'string' ? body.new_password : '';
  if (!fullName || fullName.length > 100) return { status: 400, error: 'Nama lengkap wajib diisi dan maksimal 100 karakter.' };
  if (email.length > 254 || !/^\S+@\S+\.\S+$/.test(email)) return { status: 400, error: 'Alamat email tidak valid.' };
  if (phone.length > 30 || phone.replace(/\D/g, '').length < 7) return { status: 400, error: 'Nomor telepon tidak valid.' };
  if (newPassword.length < 8 || newPassword.length > 128) return { status: 400, error: 'Password baru harus 8 sampai 128 karakter.' };

  const response = await fetch(`${env.SUPABASE_URL.replace(/\/$/, '')}/rest/v1/rpc/complete_user_first_login`, {
    method: 'POST',
    headers: serviceHeaders(env, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({
      _user_id: user.id,
      _full_name: fullName,
      _email: email,
      _phone: phone,
      _new_password: newPassword,
    }),
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || !Array.isArray(result) || !result[0]) {
    return { status: 409, error: typeof result?.message === 'string' ? result.message : 'Onboarding akun gagal disimpan.' };
  }
  const updatedUser = await getUserById(env, user.id);
  if (!updatedUser) return { status: 404, error: 'Profil pengguna tidak ditemukan setelah onboarding.' };
  return { status: 200, data: updatedUser };
}

async function acceptAgreement(request, env, user) {
  let body;
  try {
    body = await request.json();
  } catch {
    return { status: 400, error: 'Invalid JSON body.' };
  }
  if (body?.accepted !== true) return { status: 400, error: 'Persetujuan wajib diberikan untuk melanjutkan.' };

  const url = new URL(`${env.SUPABASE_URL.replace(/\/$/, '')}/rest/v1/users`);
  url.searchParams.set('id', `eq.${user.id}`);
  url.searchParams.set('select', 'id,username,full_name,email,phone,role,is_active,must_reset_password,agreement_version,agreement_accepted_at,created_at');
  const response = await fetch(url, {
    method: 'PATCH',
    headers: serviceHeaders(env, { 'Content-Type': 'application/json', Prefer: 'return=representation' }),
    body: JSON.stringify({
      agreement_version: CURRENT_AGREEMENT_VERSION,
      agreement_accepted_at: new Date().toISOString(),
    }),
  });
  const result = await response.json().catch(() => null);
  if (!response.ok) return { status: 400, error: result?.message ?? 'Gagal menyimpan persetujuan.' };
  if (!Array.isArray(result) || !result[0]) return { status: 404, error: 'Profil pengguna tidak ditemukan.' };
  return { status: 200, data: result[0] };
}

async function proxyNotification(request, env, user, path, headers) {
  if (path !== '/api/rental-approved' || ![1, 2].includes(user.role)) {
    return Response.json({ error: 'Only role 1 or 2 can send approval notifications.' }, { status: 403, headers });
  }
  if (!env.RENTAL_AUTOMATION_URL) return Response.json({ error: 'Rental automation is not configured.' }, { status: 503, headers });

  let payload;
  try {
    payload = await request.json();
  } catch {
    return Response.json({ error: 'Invalid JSON body.' }, { status: 400, headers });
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return Response.json({ error: 'Invalid notification payload.' }, { status: 400, headers });

  try {
    const response = await fetch(env.RENTAL_AUTOMATION_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!response.ok) return Response.json({ error: `Webhook returned ${response.status}.` }, { status: 502, headers });
    return Response.json({ ok: true }, { headers });
  } catch {
    return Response.json({ error: 'Webhook request failed.' }, { status: 502, headers });
  }
}

async function createRentalCycle(request, env, user, headers) {
  if (![1, 2, 3, 4].includes(user.role)) return { status: 403, error: 'Role is not allowed to create rental cycles.' };

  let body;
  try {
    body = await request.json();
  } catch {
    return { status: 400, error: 'Invalid JSON body.' };
  }

  const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  const datePattern = /^\d{4}-\d{2}-\d{2}$/;
  const timePattern = /^\d{2}:\d{2}(?::\d{2})?$/;
  const maySetRenterContact = [1, 2].includes(user.role);
  const renterName = maySetRenterContact && typeof body?.renter_name === 'string'
    ? body.renter_name.trim()
    : (typeof user.full_name === 'string' ? user.full_name.trim() : '');
  const renterEmail = maySetRenterContact && typeof body?.renter_email === 'string'
    ? body.renter_email.trim().toLowerCase()
    : (typeof user.email === 'string' ? user.email.trim().toLowerCase() : '');
  const renterPhone = maySetRenterContact && typeof body?.renter_phone === 'string'
    ? body.renter_phone.trim()
    : (typeof user.phone === 'string' ? user.phone.trim() : '');
  if (!body || typeof body !== 'object' || Array.isArray(body)
    || !Array.isArray(body.car_ids) || body.car_ids.length !== 1
    || body.car_ids.some((carId) => typeof carId !== 'string' || !uuidPattern.test(carId))
    || new Set(body.car_ids).size !== body.car_ids.length
    || !renterName
    || !/^\S+@\S+\.\S+$/.test(renterEmail)
    || renterPhone.replace(/\D/g, '').length < 7
    || typeof body.start_date !== 'string' || !datePattern.test(body.start_date)
    || (body.end_date !== null && (typeof body.end_date !== 'string' || !datePattern.test(body.end_date)))
    || typeof body.start_time !== 'string' || !timePattern.test(body.start_time)
    || (body.end_time !== null && (typeof body.end_time !== 'string' || !timePattern.test(body.end_time)))
    || (body.end_date !== null && body.end_date < body.start_date)
    || (body.end_date === body.start_date && body.end_time !== null && body.end_time <= body.start_time)) {
    return { status: 400, error: 'Data siklus peminjaman tidak valid.' };
  }

  const rpcUrl = new URL(`${env.SUPABASE_URL.replace(/\/$/, '')}/rest/v1/rpc/create_rental_cycle`);
  const rpcResponse = await fetch(rpcUrl, {
    method: 'POST',
    headers: serviceHeaders(env, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({
      _user_id: user.id,
      _user_role: user.role,
      _car_ids: body.car_ids,
      _renter_name: renterName,
      _renter_email: renterEmail,
      _renter_phone: renterPhone,
      _start_date: body.start_date,
      _start_time: body.start_time,
      _end_date: body.end_date ?? null,
      _end_time: body.end_time,
      _purpose: typeof body.purpose === 'string' ? body.purpose.trim() : '',
      _notes: typeof body.notes === 'string' ? body.notes.trim() : '',
    }),
  });
  const result = await rpcResponse.json().catch(() => null);
  if (!rpcResponse.ok) {
    const error = typeof result?.message === 'string' ? result.message : 'Rental cycle creation failed.';
    return { status: isUnitScheduleConflict(error) ? 409 : 400, error };
  }
  const notificationError = [3, 4].includes(user.role) && Array.isArray(result) && result.some((rental) => rental.status === 'pending')
    ? await sendTransportationSubmissionNotification(env, result, body, renterName)
    : null;
  return { status: 201, data: result, ...(notificationError ? { notificationError } : {}) };
}

function toWibDateTime(date, time) {
  const datePattern = /^\d{4}-\d{2}-\d{2}$/;
  const timePattern = /^\d{2}:\d{2}(?::\d{2})?$/;
  if (typeof date !== 'string' || !datePattern.test(date)
    || typeof time !== 'string' || !timePattern.test(time)) return null;
  const normalizedTime = time.length === 5 ? `${time}:00` : time;
  const timestamp = Date.parse(`${date}T${normalizedTime}+07:00`);
  return Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : null;
}

async function getVehicleDescription(env, carIds) {
  const uniqueIds = [...new Set(carIds)];
  const url = new URL(`${env.SUPABASE_URL.replace(/\/$/, '')}/rest/v1/cars`);
  url.searchParams.set('id', `in.(${uniqueIds.join(',')})`);
  url.searchParams.set('select', 'id,name,plate_number');
  const response = await fetch(url, { headers: serviceHeaders(env) });
  const cars = await response.json().catch(() => null);
  if (!response.ok || !Array.isArray(cars) || cars.length !== uniqueIds.length) {
    return { error: 'Gagal memuat nama dan plat kendaraan untuk notifikasi admin.' };
  }
  const descriptions = cars.map((car) => [car.name, car.plate_number].filter((value) => typeof value === 'string' && value.trim()).join(' - '));
  if (descriptions.some((description) => !description)) return { error: 'Nama atau plat kendaraan belum tersedia untuk notifikasi admin.' };
  return { value: descriptions.join(', ') };
}

async function sendAdminSubmissionNotification(env, payload) {
  if (!env.ADMIN_APPROVAL_AUTOMATION_URL) return 'Notifikasi approval admin belum dikonfigurasi pada Worker.';
  try {
    const response = await fetch(env.ADMIN_APPROVAL_AUTOMATION_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!response.ok) return `Webhook notifikasi admin mengembalikan status ${response.status}.`;
    return null;
  } catch {
    return 'Notifikasi approval admin gagal dikirim karena webhook tidak dapat dihubungi.';
  }
}

async function sendTransportationSubmissionNotification(env, rentals, body, applicantName) {
  try {
    const start = toWibDateTime(body.start_date, body.start_time);
    const end = toWibDateTime(body.end_date, body.end_time);
    const purpose = typeof body.purpose === 'string' && body.purpose.trim() ? body.purpose.trim() : 'Tidak dicantumkan';
    if (!start || !end || !applicantName || purpose.length > 500) {
      return 'Data Transportation tidak lengkap atau tidak valid untuk notifikasi admin.';
    }
    const vehicleResult = await getVehicleDescription(env, rentals.map((rental) => rental.car_id));
    if (vehicleResult.error) return vehicleResult.error;
    return await sendAdminSubmissionNotification(env, {
      jenis_peminjaman: 'Transportation',
      nama_pemohon: applicantName,
      kendaraan: vehicleResult.value,
      tanggal_pinjam: start,
      estimasi_pengembalian: end,
      tujuan: purpose,
    });
  } catch {
    return 'Notifikasi Transportation gagal dikirim karena data atau layanan notifikasi tidak tersedia.';
  }
}

async function sendInvestigationSubmissionNotification(env, note) {
  try {
    const start = toWibDateTime(note.start_date, note.start_time ?? '00:00');
    const end = toWibDateTime(note.end_date, note.end_time ?? '00:00');
    const purpose = typeof note.content === 'string' ? note.content.trim() : '';
    if (!start || !end || typeof note.created_name !== 'string' || !note.created_name.trim()
      || !purpose || purpose.length > 500) {
      return 'Data Investigation tidak lengkap atau tidak valid untuk notifikasi admin.';
    }
    const vehicleResult = await getVehicleDescription(env, [note.car_id]);
    if (vehicleResult.error) return vehicleResult.error;
    return await sendAdminSubmissionNotification(env, {
      jenis_peminjaman: 'Investigation',
      nama_pemohon: note.created_name.trim(),
      kendaraan: vehicleResult.value,
      tanggal_pinjam: start,
      estimasi_pengembalian: end,
      tujuan: purpose,
    });
  } catch {
    return 'Notifikasi Investigation gagal dikirim karena data atau layanan notifikasi tidak tersedia.';
  }
}

async function confirmRentalReturn(request, env, user) {
  if (![1, 2].includes(user.role)) return { status: 403, error: 'Hanya Role 1 atau 2 yang dapat mengonfirmasi pengembalian.' };

  let body;
  try {
    body = await request.json();
  } catch {
    return { status: 400, error: 'Invalid JSON body.' };
  }

  const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  if (!body || typeof body.rental_id !== 'string' || !uuidPattern.test(body.rental_id)) {
    return { status: 400, error: 'ID rental tidak valid.' };
  }

  const response = await fetch(`${env.SUPABASE_URL.replace(/\/$/, '')}/rest/v1/rpc/confirm_rental_return`, {
    method: 'POST',
    headers: serviceHeaders(env, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({ _rental_id: body.rental_id, _confirmed_by: user.id, _user_role: user.role }),
  });
  const result = await response.json().catch(() => null);
  if (!response.ok) return { status: 409, error: typeof result?.message === 'string' ? result.message : 'Konfirmasi pengembalian gagal.' };
  return { status: 200, data: result };
}

async function getApprovalCounts(env, user) {
  if (![1, 2].includes(user.role)) return { status: 403, error: 'Hanya Role 1 atau 2 yang dapat melihat jumlah approval.' };

  const baseUrl = env.SUPABASE_URL.replace(/\/$/, '');
  const queries = [
    { table: 'rental_records', params: { select: 'id,status,return_confirmed_at', status: 'in.(pending,approved,active,overdue)' } },
    { table: 'rental_return_itineraries', params: { select: 'rental_id,submitted_at', submitted_at: 'not.is.null' } },
    { table: 'daily_notes', params: { select: 'id,status,return_confirmed_at', status: 'in.(pending_approval,active)' } },
    { table: 'daily_note_return_itineraries', params: { select: 'note_id,submitted_at', submitted_at: 'not.is.null' } },
  ];
  const responses = await Promise.all(queries.map(({ table, params }) => {
    const url = new URL(`${baseUrl}/rest/v1/${table}`);
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
    return fetch(url, { headers: serviceHeaders(env) });
  }));
  const rows = await Promise.all(responses.map((response) => response.json().catch(() => null)));
  if (responses.some((response) => !response.ok) || rows.some((result) => !Array.isArray(result))) {
    return { status: 503, error: 'Gagal memuat jumlah approval.' };
  }

  const [rentals, rentalItineraries, notes, noteItineraries] = rows;
  const waitingRentalIds = new Set(
    rentals
      .filter((rental) => ['approved', 'active', 'overdue'].includes(rental.status) && !rental.return_confirmed_at)
      .map((rental) => rental.id),
  );
  const waitingNoteIds = new Set(
    notes
      .filter((note) => note.status === 'active' && !note.return_confirmed_at)
      .map((note) => note.id),
  );
  const submittedRentalReturns = new Set(
    rentalItineraries
      .filter((itinerary) => itinerary.submitted_at && waitingRentalIds.has(itinerary.rental_id))
      .map((itinerary) => itinerary.rental_id),
  );
  const submittedNoteReturns = new Set(
    noteItineraries
      .filter((itinerary) => itinerary.submitted_at && waitingNoteIds.has(itinerary.note_id))
      .map((itinerary) => itinerary.note_id),
  );

  return {
    status: 200,
    data: {
      transportation: rentals.filter((rental) => rental.status === 'pending').length + submittedRentalReturns.size,
      investigation: notes.filter((note) => note.status === 'pending_approval').length + submittedNoteReturns.size,
    },
  };
}

async function getRentalForReturnItinerary(env, rentalId) {
  const rentalUrl = new URL(`${env.SUPABASE_URL.replace(/\/$/, '')}/rest/v1/rental_records`);
  rentalUrl.searchParams.set('id', `eq.${rentalId}`);
  rentalUrl.searchParams.set('select', 'id,user_id,car_id,status,return_confirmed_by,return_confirmed_at');
  const response = await fetch(rentalUrl, { headers: serviceHeaders(env) });
  const rows = await response.json().catch(() => null);
  if (!response.ok || !Array.isArray(rows)) return { error: { status: 503, message: 'Gagal memeriksa Transportation.' } };
  if (!rows[0]) return { error: { status: 404, message: 'Transportation tidak ditemukan.' } };
  return { rental: rows[0] };
}

function isRentalReturnEditable(rental, user) {
  return rental.user_id === user.id
    && ['approved', 'active', 'overdue'].includes(rental.status)
    && !rental.return_confirmed_at;
}

async function signRentalDamagePhoto(env, photo) {
  const baseUrl = env.SUPABASE_URL.replace(/\/$/, '');
  const bucket = 'rental-return-damage-photos';
  const signResponse = await fetch(`${baseUrl}/storage/v1/object/sign/${bucket}/${photo.object_path}`, {
    method: 'POST',
    headers: serviceHeaders(env, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({ expiresIn: 3600 }),
  });
  const signed = await signResponse.json().catch(() => null);
  if (!signResponse.ok || typeof signed?.signedURL !== 'string') return null;
  return {
    id: photo.id,
    damage_id: photo.damage_id,
    url: signed.signedURL.startsWith('http') ? signed.signedURL : `${baseUrl}/storage/v1${signed.signedURL}`,
  };
}

async function uploadReturnDamagePhoto(env, parentId, damageId, photoId, base64) {
  const baseUrl = env.SUPABASE_URL.replace(/\/$/, '');
  const bucket = 'rental-return-damage-photos';
  const expectedPath = `${parentId}/${damageId}/${photoId}.jpg`;
  const existingPhotoUrl = new URL(`${baseUrl}/rest/v1/damage_photos`);
  existingPhotoUrl.searchParams.set('id', `eq.${photoId}`);
  existingPhotoUrl.searchParams.set('select', 'id,damage_id,object_path');
  const existingPhotoResponse = await fetch(existingPhotoUrl, { headers: serviceHeaders(env) });
  const [existingPhoto] = await existingPhotoResponse.json().catch(() => []);
  if (!existingPhotoResponse.ok) return { status: 503, error: 'Gagal memeriksa foto kerusakan.' };
  if (existingPhoto) {
    if (existingPhoto.damage_id !== damageId || existingPhoto.object_path !== expectedPath) {
      return { status: 409, error: 'ID foto sudah digunakan untuk laporan lain.' };
    }
    return { status: 200, data: existingPhoto };
  }

  const photoCountUrl = new URL(`${baseUrl}/rest/v1/damage_photos`);
  photoCountUrl.searchParams.set('damage_id', `eq.${damageId}`);
  photoCountUrl.searchParams.set('select', 'id');
  const photoCountResponse = await fetch(photoCountUrl, { headers: serviceHeaders(env) });
  const photos = await photoCountResponse.json().catch(() => null);
  if (!photoCountResponse.ok || !Array.isArray(photos)) return { status: 503, error: 'Gagal memeriksa jumlah foto kerusakan.' };
  if (photos.length >= 5) return { status: 409, error: 'Maksimal 5 foto untuk setiap laporan kerusakan.' };
  const bytes = Uint8Array.from(atob(base64), (character) => character.charCodeAt(0));
  if (bytes.byteLength > 2 * 1024 * 1024) return { status: 413, error: 'Ukuran foto melebihi batas 2 MB.' };
  const uploadUrl = `${baseUrl}/storage/v1/object/${bucket}/${expectedPath}`;
  const uploadResponse = await fetch(uploadUrl, {
    method: 'POST',
    headers: serviceHeaders(env, { 'Content-Type': 'image/jpeg', 'x-upsert': 'false' }),
    body: bytes,
  });
  if (!uploadResponse.ok) {
    const result = await uploadResponse.json().catch(() => null);
    return { status: uploadResponse.status, error: result?.message ?? 'Gagal mengunggah foto kerusakan.' };
  }
  const photoResponse = await fetch(`${baseUrl}/rest/v1/damage_photos`, {
    method: 'POST',
    headers: serviceHeaders(env, { 'Content-Type': 'application/json', Prefer: 'return=representation' }),
    body: JSON.stringify({ id: photoId, damage_id: damageId, object_path: expectedPath }),
  });
  const [photo] = await photoResponse.json().catch(() => []);
  if (!photoResponse.ok || !photo) {
    await fetch(uploadUrl, { method: 'DELETE', headers: serviceHeaders(env) });
    return { status: 503, error: 'Gagal menyimpan catatan foto kerusakan.' };
  }
  return { status: 201, data: photo };
}

async function deleteReturnDamagePhoto(env, parentId, damageId, photoId) {
  const baseUrl = env.SUPABASE_URL.replace(/\/$/, '');
  const bucket = 'rental-return-damage-photos';
  const photoUrl = new URL(`${baseUrl}/rest/v1/damage_photos`);
  photoUrl.searchParams.set('id', `eq.${photoId}`);
  photoUrl.searchParams.set('damage_id', `eq.${damageId}`);
  photoUrl.searchParams.set('select', 'id,damage_id,object_path');
  const photoResponse = await fetch(photoUrl, { headers: serviceHeaders(env) });
  const [photo] = await photoResponse.json().catch(() => []);
  if (!photoResponse.ok) return { status: 503, error: 'Gagal memeriksa foto kerusakan.' };
  if (!photo || photo.object_path !== `${parentId}/${damageId}/${photoId}.jpg`) {
    return { status: 404, error: 'Foto kerusakan tidak ditemukan.' };
  }
  const storageUrl = `${baseUrl}/storage/v1/object/${bucket}/${photo.object_path}`;
  const storageResponse = await fetch(storageUrl, { method: 'DELETE', headers: serviceHeaders(env) });
  if (!storageResponse.ok) return { status: 503, error: 'Gagal menghapus file foto kerusakan.' };
  const deleteResponse = await fetch(photoUrl, { method: 'DELETE', headers: serviceHeaders(env) });
  if (!deleteResponse.ok) return { status: 503, error: 'File foto terhapus tetapi catatan foto gagal diperbarui.' };
  return { status: 200, data: { id: photo.id } };
}

async function handleRentalReturnItinerary(request, env, user) {
  const baseUrl = env.SUPABASE_URL.replace(/\/$/, '');
  const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  let body;
  try { body = await request.json(); } catch { return { status: 400, error: 'Invalid JSON body.' }; }
  if (!body || typeof body.rental_id !== 'string' || !uuidPattern.test(body.rental_id)
    || !['get', 'save', 'upload-photo', 'delete-photo'].includes(body.action)) {
    return { status: 400, error: 'Data itinerary pengembalian Transportation tidak valid.' };
  }
  if (![1, 2, 3, 4].includes(user.role)) return { status: 403, error: 'Role ini tidak dapat mengakses itinerary Transportation.' };

  const rentalResult = await getRentalForReturnItinerary(env, body.rental_id);
  if (rentalResult.error) return { status: rentalResult.error.status, error: rentalResult.error.message };
  const { rental } = rentalResult;
  const isAdmin = [1, 2].includes(user.role);
  if (body.action === 'get') {
    if (!isAdmin && rental.user_id !== user.id) return { status: 403, error: 'Itinerary ini bukan milik akun Anda.' };
  } else if (!isRentalReturnEditable(rental, user)) {
    return { status: 403, error: 'Hanya peminjam Transportation yang masih aktif dapat mengubah itinerary.' };
  }

  if (body.action === 'get') {
    const itineraryUrl = new URL(`${baseUrl}/rest/v1/rental_return_itineraries`);
    itineraryUrl.searchParams.set('rental_id', `eq.${rental.id}`);
    itineraryUrl.searchParams.set('select', 'rental_id,start_km,start_fuel,end_km,end_fuel,submitted_by,submitted_at,updated_at');
    const damagesUrl = new URL(`${baseUrl}/rest/v1/damages`);
    damagesUrl.searchParams.set('rental_id', `eq.${rental.id}`);
    damagesUrl.searchParams.set('select', 'id,rental_id,is_return_draft,description,severity,status,reported_date');
    const [itineraryResponse, damagesResponse] = await Promise.all([
      fetch(itineraryUrl, { headers: serviceHeaders(env) }),
      fetch(damagesUrl, { headers: serviceHeaders(env) }),
    ]);
    const [itineraries, damages] = await Promise.all([
      itineraryResponse.json().catch(() => null),
      damagesResponse.json().catch(() => null),
    ]);
    if (!itineraryResponse.ok || !damagesResponse.ok || !Array.isArray(itineraries) || !Array.isArray(damages)) {
      return { status: 503, error: 'Gagal memuat itinerary atau laporan kerusakan Transportation.' };
    }

    const damageIds = damages.map((damage) => damage.id);
    let photos = [];
    if (damageIds.length) {
      const photosUrl = new URL(`${baseUrl}/rest/v1/damage_photos`);
      photosUrl.searchParams.set('damage_id', `in.(${damageIds.join(',')})`);
      photosUrl.searchParams.set('select', 'id,damage_id,object_path');
      const photosResponse = await fetch(photosUrl, { headers: serviceHeaders(env) });
      photos = await photosResponse.json().catch(() => null);
      if (!photosResponse.ok || !Array.isArray(photos)) return { status: 503, error: 'Gagal memuat foto kerusakan Transportation.' };
    }
    const signedPhotos = await Promise.all(photos.map(async (photo) => {
      const expectedPath = `${rental.id}/${photo.damage_id}/${photo.id}.jpg`;
      if (photo.object_path !== expectedPath) return null;
      return signRentalDamagePhoto(env, photo);
    }));
    if (signedPhotos.some((photo, index) => photos[index] && !photo)) {
      return { status: 503, error: 'Gagal membuat tautan aman untuk foto kerusakan Transportation.' };
    }
    let returnConfirmedByName = null;
    if (rental.return_confirmed_by) {
      const userUrl = new URL(`${baseUrl}/rest/v1/users`);
      userUrl.searchParams.set('id', `eq.${rental.return_confirmed_by}`);
      userUrl.searchParams.set('select', 'full_name');
      const userResponse = await fetch(userUrl, { headers: serviceHeaders(env) });
      const [confirmedBy] = await userResponse.json().catch(() => []);
      if (!userResponse.ok) return { status: 503, error: 'Gagal memuat nama Admin penerima unit.' };
      returnConfirmedByName = confirmedBy?.full_name ?? null;
    }
    const photosByDamageId = new Map();
    for (const photo of signedPhotos.filter(Boolean)) {
      photosByDamageId.set(photo.damage_id, [...(photosByDamageId.get(photo.damage_id) ?? []), { id: photo.id, url: photo.url }]);
    }
    return {
      status: 200,
      data: {
        itinerary: itineraries[0] ?? null,
        damages: damages.map((damage) => ({ ...damage, photos: photosByDamageId.get(damage.id) ?? [] })),
        return_confirmed_by_name: returnConfirmedByName,
      },
    };
  }

  if (body.action === 'save') {
    const endKm = body.end_km === null ? null : body.end_km;
    const endFuel = body.end_fuel === null ? null : body.end_fuel;
    if (!Number.isInteger(body.start_km) || body.start_km < 0
      || !Number.isInteger(body.start_fuel) || body.start_fuel < 0 || body.start_fuel > 100
      || (endKm !== null && (!Number.isInteger(endKm) || endKm < body.start_km))
      || (endFuel !== null && (!Number.isInteger(endFuel) || endFuel < 0 || endFuel > 100))
      || ((endKm === null) !== (endFuel === null))
      || typeof body.submit !== 'boolean'
      || (body.submit && (endKm === null || endFuel === null))
      || !Array.isArray(body.damages) || body.damages.length > 20
      || body.damages.some((damage) => !damage || typeof damage !== 'object'
        || typeof damage.id !== 'string' || !uuidPattern.test(damage.id)
        || typeof damage.description !== 'string' || !damage.description.trim() || damage.description.trim().length > 500
        || !['low', 'medium', 'high'].includes(damage.severity))
      || new Set(body.damages.map((damage) => damage.id)).size !== body.damages.length) {
      return { status: 400, error: 'KM awal/fuel awal, KM akhir/fuel akhir, atau laporan kerusakan tidak valid.' };
    }

    const response = await fetch(`${baseUrl}/rest/v1/rpc/save_rental_return_itinerary`, {
      method: 'POST',
      headers: serviceHeaders(env, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        _rental_id: rental.id,
        _user_id: user.id,
        _start_km: body.start_km,
        _start_fuel: body.start_fuel,
        _end_km: endKm,
        _end_fuel: endFuel,
        _submit: body.submit,
        _damage_reports: body.damages.map((damage) => ({
          id: damage.id,
          description: damage.description.trim(),
          severity: damage.severity,
        })),
      }),
    });
    const result = await response.json().catch(() => null);
    if (!response.ok) return { status: 409, error: typeof result?.message === 'string' ? result.message : 'Gagal menyimpan itinerary pengembalian.' };
    return { status: 200, data: result };
  }

  if (body.action === 'upload-photo') {
    if (!uuidPattern.test(body.damage_id ?? '') || !uuidPattern.test(body.photo_id ?? '')
      || typeof body.base64 !== 'string' || body.content_type !== 'image/jpeg'
      || body.base64.length > 2800000 || !/^[A-Za-z0-9+/]*={0,2}$/.test(body.base64)) {
      return { status: 400, error: 'Data foto kerusakan tidak valid atau melebihi batas ukuran.' };
    }
    const damageUrl = new URL(`${baseUrl}/rest/v1/damages`);
    damageUrl.searchParams.set('id', `eq.${body.damage_id}`);
    damageUrl.searchParams.set('rental_id', `eq.${rental.id}`);
    damageUrl.searchParams.set('select', 'id,rental_id,is_return_draft');
    const damageResponse = await fetch(damageUrl, { headers: serviceHeaders(env) });
    const [damage] = await damageResponse.json().catch(() => []);
    if (!damageResponse.ok) return { status: 503, error: 'Gagal memeriksa laporan kerusakan.' };
    if (!damage) return { status: 404, error: 'Laporan kerusakan tidak ditemukan.' };
    return uploadReturnDamagePhoto(env, rental.id, damage.id, body.photo_id, body.base64);
  }

  if (!uuidPattern.test(body.damage_id ?? '') || !uuidPattern.test(body.photo_id ?? '')) {
    return { status: 400, error: 'ID laporan atau foto tidak valid.' };
  }
  return deleteReturnDamagePhoto(env, rental.id, body.damage_id, body.photo_id);
}

async function getDamagePhotos(request, env, user) {
  const baseUrl = env.SUPABASE_URL.replace(/\/$/, '');
  const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  let body;
  try { body = await request.json(); } catch { return { status: 400, error: 'Invalid JSON body.' }; }
  if (!body || !Array.isArray(body.damage_ids) || body.damage_ids.length > 100
    || body.damage_ids.some((id) => typeof id !== 'string' || !uuidPattern.test(id))) {
    return { status: 400, error: 'Daftar laporan kerusakan tidak valid.' };
  }
  if (![1, 2, 3, 4].includes(user.role)) return { status: 403, error: 'Role ini tidak dapat mengakses foto kerusakan.' };
  if (!body.damage_ids.length) return { status: 200, data: [] };
  const damageUrl = new URL(`${baseUrl}/rest/v1/damages`);
  damageUrl.searchParams.set('id', `in.(${body.damage_ids.join(',')})`);
  damageUrl.searchParams.set('is_return_draft', 'eq.false');
  damageUrl.searchParams.set('select', 'id,rental_id,daily_note_id');
  const damageResponse = await fetch(damageUrl, { headers: serviceHeaders(env) });
  const damages = await damageResponse.json().catch(() => null);
  if (!damageResponse.ok || !Array.isArray(damages)) return { status: 503, error: 'Gagal memeriksa laporan kerusakan.' };
  const visibleDamageIds = new Set(damages.map((damage) => damage.id));
  const photoUrl = new URL(`${baseUrl}/rest/v1/damage_photos`);
  photoUrl.searchParams.set('damage_id', `in.(${[...visibleDamageIds].join(',')})`);
  photoUrl.searchParams.set('select', 'id,damage_id,object_path');
  if (!visibleDamageIds.size) return { status: 200, data: [] };
  const photoResponse = await fetch(photoUrl, { headers: serviceHeaders(env) });
  const photos = await photoResponse.json().catch(() => null);
  if (!photoResponse.ok || !Array.isArray(photos)) return { status: 503, error: 'Gagal memuat foto kerusakan.' };
  const damageById = new Map(damages.map((damage) => [damage.id, damage]));
  const signedPhotos = await Promise.all(photos.map(async (photo) => {
    const damage = damageById.get(photo.damage_id);
    const validPath = damage?.rental_id
      ? photo.object_path === `${damage.rental_id}/${photo.damage_id}/${photo.id}.jpg`
      : damage?.daily_note_id
        ? photo.object_path === `${damage.daily_note_id}/${photo.damage_id}/${photo.id}.jpg`
        : false;
    if (!validPath) return null;
    return signRentalDamagePhoto(env, photo);
  }));
  if (signedPhotos.some((photo, index) => photos[index] && !photo)) {
    return { status: 503, error: 'Gagal membuat tautan aman untuk foto kerusakan.' };
  }
  return { status: 200, data: signedPhotos.filter(Boolean) };
}

async function confirmDailyNoteReturn(request, env, user) {
  if (![1, 2].includes(user.role)) return { status: 403, error: 'Hanya Role 1 atau 2 yang dapat mengonfirmasi pengembalian unit.' };

  let body;
  try {
    body = await request.json();
  } catch {
    return { status: 400, error: 'Invalid JSON body.' };
  }

  const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  if (!body || typeof body.note_id !== 'string' || !uuidPattern.test(body.note_id)) {
    return { status: 400, error: 'ID catatan tidak valid.' };
  }

  const response = await fetch(`${env.SUPABASE_URL.replace(/\/$/, '')}/rest/v1/rpc/confirm_daily_note_return`, {
    method: 'POST',
    headers: serviceHeaders(env, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({ _note_id: body.note_id, _confirmed_by: user.id, _user_role: user.role }),
  });
  const result = await response.json().catch(() => null);
  if (!response.ok) return { status: 409, error: typeof result?.message === 'string' ? result.message : 'Konfirmasi pengembalian gagal.' };
  return { status: 200, data: result };
}

async function confirmVehicleTax(request, env, user) {
  if (![1, 2].includes(user.role)) return { status: 403, error: 'Hanya Role 1 atau 2 yang dapat mengonfirmasi pajak kendaraan.' };
  let body;
  try { body = await request.json(); } catch { return { status: 400, error: 'Invalid JSON body.' }; }
  const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  const datePattern = /^\d{4}-\d{2}-\d{2}$/;
  const expectedDate = typeof body?.expected_due_date === 'string' && datePattern.test(body.expected_due_date)
    ? new Date(`${body.expected_due_date}T00:00:00Z`)
    : null;
  if (!body || typeof body.car_id !== 'string' || !uuidPattern.test(body.car_id)
    || !['annual', 'plate'].includes(body.tax_type)
    || !expectedDate || Number.isNaN(expectedDate.getTime())
    || expectedDate.toISOString().slice(0, 10) !== body.expected_due_date) {
    return { status: 400, error: 'Data konfirmasi pajak kendaraan tidak valid.' };
  }
  const response = await fetch(`${env.SUPABASE_URL.replace(/\/$/, '')}/rest/v1/rpc/confirm_vehicle_tax`, {
    method: 'POST',
    headers: serviceHeaders(env, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({
      _car_id: body.car_id,
      _tax_type: body.tax_type,
      _expected_due_date: body.expected_due_date,
      _user_role: user.role,
    }),
  });
  const result = await response.json().catch(() => null);
  if (!response.ok) return { status: 409, error: typeof result?.message === 'string' ? result.message : 'Konfirmasi pajak kendaraan gagal.' };
  return { status: 200, data: result };
}

async function handleDailyNoteReturnItinerary(request, env, user) {
  const baseUrl = env.SUPABASE_URL.replace(/\/$/, '');
  const bucket = 'daily-note-return-photos';
  const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  let body;
  try { body = await request.json(); } catch { return { status: 400, error: 'Invalid JSON body.' }; }
  if (!body || typeof body.note_id !== 'string' || !uuidPattern.test(body.note_id)
    || !['get', 'save', 'upload', 'delete-photo', 'upload-damage-photo', 'delete-damage-photo'].includes(body.action)) {
    return { status: 400, error: 'Data itinerary pengembalian tidak valid.' };
  }

  const noteUrl = new URL(`${baseUrl}/rest/v1/daily_notes`);
  noteUrl.searchParams.set('id', `eq.${body.note_id}`);
  noteUrl.searchParams.set('select', 'id,created_by,status');
  const noteResponse = await fetch(noteUrl, { headers: serviceHeaders(env) });
  const [note] = await noteResponse.json().catch(() => []);
  if (!noteResponse.ok) return { status: 503, error: 'Gagal memeriksa Investigation.' };
  if (!note) return { status: 404, error: 'Investigation tidak ditemukan.' };
  const canRead = note.created_by === user.id || [1, 2].includes(user.role);
  if (!canRead) return { status: 403, error: 'Itinerary ini bukan milik akun Anda.' };
  if (body.action !== 'get' && (note.created_by !== user.id || note.status !== 'active')) {
    return { status: 403, error: 'Hanya pembuat Investigation aktif yang dapat mengubah itinerary.' };
  }

  if (body.action === 'save') {
    const endKm = body.end_km === null ? null : body.end_km;
    const endFuel = body.end_fuel === null ? null : body.end_fuel;
    if (!Number.isInteger(body.start_km) || body.start_km < 0
      || !Number.isInteger(body.start_fuel) || body.start_fuel < 0 || body.start_fuel > 100
      || ((endKm === null) !== (endFuel === null))
      || (endKm !== null && (!Number.isInteger(endKm) || endKm < body.start_km))
      || (endFuel !== null && (!Number.isInteger(endFuel) || endFuel < 0 || endFuel > 100))
      || typeof body.submit !== 'boolean'
      || (body.submit && (endKm === null || endFuel === null))
      || !Array.isArray(body.parts) || (body.submit && body.parts.length < 1) || body.parts.length > 50
      || body.parts.some((part) => typeof part !== 'string' || !part.trim() || part.trim().length > 160)
      || !Array.isArray(body.damages) || body.damages.length > 20
      || body.damages.some((damage) => !damage || typeof damage !== 'object'
        || typeof damage.id !== 'string' || !uuidPattern.test(damage.id)
        || typeof damage.description !== 'string' || !damage.description.trim() || damage.description.trim().length > 500
        || !['low', 'medium', 'high'].includes(damage.severity))
      || new Set(body.damages.map((damage) => damage.id)).size !== body.damages.length) {
      return { status: 400, error: 'KM awal/fuel awal, KM akhir/fuel akhir, daftar part, atau laporan kerusakan tidak valid.' };
    }
    const response = await fetch(`${baseUrl}/rest/v1/rpc/save_daily_note_return_itinerary`, {
      method: 'POST',
      headers: serviceHeaders(env, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        _note_id: note.id,
        _user_id: user.id,
        _start_km: body.start_km,
        _start_fuel: body.start_fuel,
        _end_km: endKm,
        _end_fuel: endFuel,
        _submit: body.submit,
        _parts: body.parts.map((part) => part.trim()),
        _damage_reports: body.damages.map((damage) => ({
          id: damage.id,
          description: damage.description.trim(),
          severity: damage.severity,
        })),
      }),
    });
    const result = await response.json().catch(() => null);
    if (!response.ok) return { status: 409, error: typeof result?.message === 'string' ? result.message : 'Gagal menyimpan itinerary pengembalian.' };
    return { status: 200, data: result };
  }

  if (body.action === 'upload-damage-photo') {
    if (!uuidPattern.test(body.damage_id ?? '') || !uuidPattern.test(body.photo_id ?? '')
      || typeof body.base64 !== 'string' || body.content_type !== 'image/jpeg'
      || body.base64.length > 2800000 || !/^[A-Za-z0-9+/]*={0,2}$/.test(body.base64)) {
      return { status: 400, error: 'Data foto kerusakan tidak valid atau melebihi batas ukuran.' };
    }
    const damageUrl = new URL(`${baseUrl}/rest/v1/damages`);
    damageUrl.searchParams.set('id', `eq.${body.damage_id}`);
    damageUrl.searchParams.set('daily_note_id', `eq.${note.id}`);
    damageUrl.searchParams.set('select', 'id,daily_note_id');
    const damageResponse = await fetch(damageUrl, { headers: serviceHeaders(env) });
    const [damage] = await damageResponse.json().catch(() => []);
    if (!damageResponse.ok) return { status: 503, error: 'Gagal memeriksa laporan kerusakan Investigation.' };
    if (!damage) return { status: 404, error: 'Laporan kerusakan Investigation tidak ditemukan.' };
    return uploadReturnDamagePhoto(env, note.id, damage.id, body.photo_id, body.base64);
  }

  if (body.action === 'delete-damage-photo') {
    if (!uuidPattern.test(body.damage_id ?? '') || !uuidPattern.test(body.photo_id ?? '')) {
      return { status: 400, error: 'ID laporan atau foto tidak valid.' };
    }
    const damageUrl = new URL(`${baseUrl}/rest/v1/damages`);
    damageUrl.searchParams.set('id', `eq.${body.damage_id}`);
    damageUrl.searchParams.set('daily_note_id', `eq.${note.id}`);
    damageUrl.searchParams.set('select', 'id');
    const damageResponse = await fetch(damageUrl, { headers: serviceHeaders(env) });
    const [damage] = await damageResponse.json().catch(() => []);
    if (!damageResponse.ok) return { status: 503, error: 'Gagal memeriksa laporan kerusakan Investigation.' };
    if (!damage) return { status: 404, error: 'Laporan kerusakan Investigation tidak ditemukan.' };
    return deleteReturnDamagePhoto(env, note.id, damage.id, body.photo_id);
  }

  if (body.action === 'upload') {
    if (typeof body.base64 !== 'string' || body.content_type !== 'image/jpeg'
      || body.base64.length > 2800000 || !/^[A-Za-z0-9+/]*={0,2}$/.test(body.base64)) {
      return { status: 413, error: 'Foto tidak valid atau melebihi batas ukuran 2 MB.' };
    }
    const photoCountUrl = new URL(`${baseUrl}/rest/v1/daily_note_return_photos`);
    photoCountUrl.searchParams.set('note_id', `eq.${note.id}`);
    photoCountUrl.searchParams.set('select', 'id');
    const photoCountResponse = await fetch(photoCountUrl, { headers: serviceHeaders(env) });
    const photos = await photoCountResponse.json().catch(() => null);
    if (!photoCountResponse.ok || !Array.isArray(photos)) return { status: 503, error: 'Gagal memeriksa jumlah foto itinerary.' };
    if (photos.length >= 5) return { status: 409, error: 'Maksimal 5 foto untuk satu itinerary.' };
    const bytes = Uint8Array.from(atob(body.base64), (character) => character.charCodeAt(0));
    if (bytes.byteLength > 2 * 1024 * 1024) return { status: 413, error: 'Ukuran foto melebihi batas 2 MB.' };
    const objectPath = `${note.id}/${crypto.randomUUID()}.jpg`;
    const uploadUrl = `${baseUrl}/storage/v1/object/${bucket}/${objectPath}`;
    const uploadResponse = await fetch(uploadUrl, {
      method: 'POST',
      headers: serviceHeaders(env, { 'Content-Type': body.content_type, 'x-upsert': 'false' }),
      body: bytes,
    });
    if (!uploadResponse.ok) {
      const result = await uploadResponse.json().catch(() => null);
      return { status: uploadResponse.status, error: result?.message ?? 'Gagal mengunggah foto itinerary.' };
    }
    const recordResponse = await fetch(`${baseUrl}/rest/v1/daily_note_return_photos`, {
      method: 'POST',
      headers: serviceHeaders(env, { 'Content-Type': 'application/json', Prefer: 'return=representation' }),
      body: JSON.stringify({ note_id: note.id, object_path: objectPath }),
    });
    const [photo] = await recordResponse.json().catch(() => []);
    if (!recordResponse.ok || !photo) {
      await fetch(uploadUrl, { method: 'DELETE', headers: serviceHeaders(env) });
      return { status: 503, error: 'Gagal menyimpan catatan foto itinerary.' };
    }
    return { status: 201, data: photo };
  }

  const photoUrl = new URL(`${baseUrl}/rest/v1/daily_note_return_photos`);
  photoUrl.searchParams.set('note_id', `eq.${note.id}`);
  photoUrl.searchParams.set('select', 'id,object_path,created_at');
  const photoResponse = await fetch(photoUrl, { headers: serviceHeaders(env) });
  const photos = await photoResponse.json().catch(() => null);
  if (!photoResponse.ok || !Array.isArray(photos)) return { status: 503, error: 'Gagal memuat foto itinerary.' };

  if (body.action === 'delete-photo') {
    if (typeof body.photo_id !== 'string' || !uuidPattern.test(body.photo_id)) return { status: 400, error: 'ID foto tidak valid.' };
    const photo = photos.find((entry) => entry.id === body.photo_id);
    if (!photo || !photo.object_path.startsWith(`${note.id}/`)) return { status: 404, error: 'Foto itinerary tidak ditemukan.' };
    const storageUrl = `${baseUrl}/storage/v1/object/${bucket}/${photo.object_path}`;
    const storageResponse = await fetch(storageUrl, { method: 'DELETE', headers: serviceHeaders(env) });
    if (!storageResponse.ok) return { status: 503, error: 'Gagal menghapus file foto itinerary.' };
    const deleteUrl = new URL(`${baseUrl}/rest/v1/daily_note_return_photos`);
    deleteUrl.searchParams.set('id', `eq.${photo.id}`);
    const deleteResponse = await fetch(deleteUrl, { method: 'DELETE', headers: serviceHeaders(env) });
    if (!deleteResponse.ok) return { status: 503, error: 'File foto terhapus tetapi catatan foto gagal diperbarui.' };
    return { status: 200, data: { id: photo.id } };
  }

  const itineraryUrl = new URL(`${baseUrl}/rest/v1/daily_note_return_itineraries`);
  itineraryUrl.searchParams.set('note_id', `eq.${note.id}`);
  itineraryUrl.searchParams.set('select', 'note_id,start_km,start_fuel,end_km,end_fuel,submitted_by,submitted_at,updated_at');
  const damagesUrl = new URL(`${baseUrl}/rest/v1/damages`);
  damagesUrl.searchParams.set('daily_note_id', `eq.${note.id}`);
  damagesUrl.searchParams.set('select', 'id,daily_note_id,is_return_draft,description,severity,status,reported_date');
  const [itineraryResponse, partsResponse, damagesResponse] = await Promise.all([
    fetch(itineraryUrl, { headers: serviceHeaders(env) }),
    fetch(`${baseUrl}/rest/v1/daily_note_dismantled_parts?note_id=eq.${note.id}&select=id,part_name,sort_order&order=sort_order.asc`, { headers: serviceHeaders(env) }),
    fetch(damagesUrl, { headers: serviceHeaders(env) }),
  ]);
  const [itineraries, parts, damages] = await Promise.all([
    itineraryResponse.json().catch(() => null),
    partsResponse.json().catch(() => null),
    damagesResponse.json().catch(() => null),
  ]);
  if (!itineraryResponse.ok || !partsResponse.ok || !damagesResponse.ok
    || !Array.isArray(itineraries) || !Array.isArray(parts) || !Array.isArray(damages)) {
    return { status: 503, error: 'Gagal memuat itinerary pengembalian.' };
  }
  let damagePhotos = [];
  if (damages.length) {
    const damageIds = damages.map((damage) => damage.id);
    const damagePhotosUrl = new URL(`${baseUrl}/rest/v1/damage_photos`);
    damagePhotosUrl.searchParams.set('damage_id', `in.(${damageIds.join(',')})`);
    damagePhotosUrl.searchParams.set('select', 'id,damage_id,object_path');
    const damagePhotosResponse = await fetch(damagePhotosUrl, { headers: serviceHeaders(env) });
    damagePhotos = await damagePhotosResponse.json().catch(() => null);
    if (!damagePhotosResponse.ok || !Array.isArray(damagePhotos)) {
      return { status: 503, error: 'Gagal memuat foto laporan kerusakan Investigation.' };
    }
  }
  const signedDamagePhotos = await Promise.all(damagePhotos.map(async (photo) => {
    const expectedPath = `${note.id}/${photo.damage_id}/${photo.id}.jpg`;
    if (photo.object_path !== expectedPath) return null;
    return signRentalDamagePhoto(env, photo);
  }));
  if (signedDamagePhotos.some((photo, index) => damagePhotos[index] && !photo)) {
    return { status: 503, error: 'Gagal membuat tautan aman untuk foto kerusakan Investigation.' };
  }
  const photosByDamageId = new Map();
  for (const photo of signedDamagePhotos.filter(Boolean)) {
    photosByDamageId.set(photo.damage_id, [...(photosByDamageId.get(photo.damage_id) ?? []), { id: photo.id, url: photo.url }]);
  }
  const signedPhotos = await Promise.all(photos.map(async (photo) => {
    if (typeof photo.object_path !== 'string' || !photo.object_path.startsWith(`${note.id}/`)) return null;
    const response = await fetch(`${baseUrl}/storage/v1/object/sign/${bucket}/${photo.object_path}`, {
      method: 'POST',
      headers: serviceHeaders(env, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ expiresIn: 3600 }),
    });
    const signed = await response.json().catch(() => null);
    if (!response.ok || typeof signed?.signedURL !== 'string') return null;
    return {
      id: photo.id,
      url: signed.signedURL.startsWith('http') ? signed.signedURL : `${baseUrl}/storage/v1${signed.signedURL}`,
    };
  }));
  if (signedPhotos.some((photo, index) => photos[index] && !photo)) {
    return { status: 503, error: 'Gagal membuat tautan aman untuk foto itinerary.' };
  }
  return {
    status: 200,
    data: {
      itinerary: itineraries[0] ?? null,
      parts,
      photos: signedPhotos.filter(Boolean),
      damages: damages.map((damage) => ({ ...damage, photos: photosByDamageId.get(damage.id) ?? [] })),
    },
  };
}

async function reviewDailyNote(request, env, user) {
  if (![1, 2].includes(user.role)) return { status: 403, error: 'Hanya Role 1 atau 2 yang dapat mereview Investigation.' };

  let body;
  try {
    body = await request.json();
  } catch {
    return { status: 400, error: 'Invalid JSON body.' };
  }

  const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  if (!body || typeof body.note_id !== 'string' || !uuidPattern.test(body.note_id)
    || !['approved', 'rejected'].includes(body.decision)
    || (body.decision === 'rejected' && (typeof body.rejection_comment !== 'string'
      || !body.rejection_comment.trim() || body.rejection_comment.trim().length > 500))) {
    return { status: 400, error: 'Data review Investigation tidak valid.' };
  }

  const response = await fetch(`${env.SUPABASE_URL.replace(/\/$/, '')}/rest/v1/rpc/review_daily_note`, {
    method: 'POST',
    headers: serviceHeaders(env, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({
      _note_id: body.note_id,
      _reviewed_by: user.id,
      _user_role: user.role,
      _decision: body.decision,
      _rejection_comment: body.decision === 'rejected' ? body.rejection_comment.trim() : null,
    }),
  });
  const result = await response.json().catch(() => null);
  if (!response.ok) return { status: 409, error: typeof result?.message === 'string' ? result.message : 'Review Investigation gagal.' };
  const note = Array.isArray(result) ? result[0] : result;
  if (body.decision !== 'approved') return { status: 200, data: note };

  const notificationError = await sendInvestigationApprovalNotification(env, note);
  return { status: 200, data: note, notificationError };
}

async function sendInvestigationApprovalNotification(env, note) {
  const isOutsideTrial = note?.need_trial_outside === true;
  const webhookUrl = isOutsideTrial ? env.RENTAL_AUTOMATION_URL : env.INVESTIGATION_AUTOMATION_URL;
  const flowName = isOutsideTrial ? 'Transportation' : 'Investigation';
  if (!webhookUrl) return `Notifikasi ${flowName} belum dikonfigurasi pada Worker.`;
  if (!note || typeof note.created_by !== 'string' || typeof note.car_id !== 'string') {
    return `Data pemesan atau unit ${flowName} tidak lengkap.`;
  }

  try {
    const [userResponse, carResponse] = await Promise.all([
      fetch(`${env.SUPABASE_URL.replace(/\/$/, '')}/rest/v1/users?id=eq.${encodeURIComponent(note.created_by)}&select=id,full_name,email,phone&limit=1`, {
        headers: serviceHeaders(env),
      }),
      fetch(`${env.SUPABASE_URL.replace(/\/$/, '')}/rest/v1/cars?id=eq.${encodeURIComponent(note.car_id)}&select=id,name,plate_number&limit=1`, {
        headers: serviceHeaders(env),
      }),
    ]);
    const [users, cars] = await Promise.all([
      userResponse.json().catch(() => null),
      carResponse.json().catch(() => null),
    ]);
    if (!userResponse.ok || !carResponse.ok || !Array.isArray(users) || !users[0] || !Array.isArray(cars) || !cars[0]) {
      return `Gagal memuat data pemesan atau unit untuk notifikasi ${flowName}.`;
    }

    const datePattern = /^\d{4}-\d{2}-\d{2}$/;
    if (!datePattern.test(note.start_date ?? '') || !datePattern.test(note.end_date ?? '')) {
      return `Tanggal ${flowName} tidak valid untuk notifikasi.`;
    }
    const days = Math.max(1, Math.round(
      (Date.parse(`${note.end_date}T00:00:00Z`) - Date.parse(`${note.start_date}T00:00:00Z`)) / 86_400_000,
    ));
    const payload = isOutsideTrial
      ? {
          namaPemesan: users[0].full_name ?? '',
          emailPemesan: users[0].email ?? '',
          nomorTelepon: users[0].phone ?? '',
          jenisKendaraan: cars[0].name ?? '',
          platNomor: cars[0].plate_number ?? '',
          tanggalMulaiSewa: note.start_date,
          tanggalSelesaiSewa: note.end_date,
          jumlahHariSewa: days,
        }
      : {
          namaPemesan: users[0].full_name ?? '',
          emailpemesan: users[0].email ?? '',
          nomorTelepon: users[0].phone ?? '',
          jenisKendaraan: cars[0].name ?? '',
          platNomor: cars[0].plate_number ?? '',
          tanggalMulaiInvestigation: note.start_date,
          tanggalSelesaiInvestigation: note.end_date,
          jumlahHariInestigation: days,
          Aktivitas: note.content ?? '',
        };

    const webhookResponse = await fetch(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!webhookResponse.ok) return `Webhook notifikasi ${flowName} mengembalikan status ${webhookResponse.status}.`;
    return null;
  } catch {
    return `Notifikasi ${flowName} gagal dikirim karena layanan database atau webhook tidak dapat dihubungi.`;
  }
}

async function approveRentalCycleUnit(request, env, user) {
  if (![1, 2].includes(user.role)) return { status: 403, error: 'Hanya Role 1 atau 2 yang dapat menyetujui rental.' };

  let body;
  try {
    body = await request.json();
  } catch {
    return { status: 400, error: 'Invalid JSON body.' };
  }

  const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  if (!body || typeof body.rental_id !== 'string' || !uuidPattern.test(body.rental_id)
    || typeof body.car_id !== 'string' || !uuidPattern.test(body.car_id)) {
    return { status: 400, error: 'ID rental atau unit tidak valid.' };
  }

  const response = await fetch(`${env.SUPABASE_URL.replace(/\/$/, '')}/rest/v1/rpc/approve_rental_cycle_unit`, {
    method: 'POST',
    headers: serviceHeaders(env, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({ _rental_id: body.rental_id, _car_id: body.car_id, _approved_by: user.id, _user_role: user.role }),
  });
  const result = await response.json().catch(() => null);
  if (!response.ok) return { status: 409, error: typeof result?.message === 'string' ? result.message : 'Approval rental gagal.' };
  return { status: 200, data: result };
}

async function rejectRentalCycleUnit(request, env, user) {
  if (![1, 2].includes(user.role)) return { status: 403, error: 'Hanya Role 1 atau 2 yang dapat menolak rental.' };

  let body;
  try {
    body = await request.json();
  } catch {
    return { status: 400, error: 'Invalid JSON body.' };
  }

  const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  if (!body || typeof body.rental_id !== 'string' || !uuidPattern.test(body.rental_id)
    || typeof body.rejection_comment !== 'string' || !body.rejection_comment.trim()
    || body.rejection_comment.trim().length > 500) {
    return { status: 400, error: 'ID rental atau alasan penolakan tidak valid.' };
  }

  const response = await fetch(`${env.SUPABASE_URL.replace(/\/$/, '')}/rest/v1/rpc/reject_rental_cycle_unit`, {
    method: 'POST',
    headers: serviceHeaders(env, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({
      _rental_id: body.rental_id,
      _rejected_by: user.id,
      _user_role: user.role,
      _rejection_comment: body.rejection_comment.trim(),
    }),
  });
  const result = await response.json().catch(() => null);
  if (!response.ok) return { status: 409, error: typeof result?.message === 'string' ? result.message : 'Penolakan rental gagal.' };
  return { status: 200, data: result };
}

async function confirmRequestKeyHandover(request, env, user) {
  if (![1, 2].includes(user.role)) return { status: 403, error: 'Hanya Role 1 atau 2 yang dapat mengonfirmasi serah-terima kunci.' };

  let body;
  try {
    body = await request.json();
  } catch {
    return { status: 400, error: 'Invalid JSON body.' };
  }

  const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  if (!body || !['transportation', 'investigation'].includes(body.request_type)
    || typeof body.request_id !== 'string' || !uuidPattern.test(body.request_id)) {
    return { status: 400, error: 'Jenis atau ID pengajuan tidak valid.' };
  }

  const isRental = body.request_type === 'transportation';
  const rpcName = isRental ? 'confirm_rental_key_handover' : 'confirm_investigation_key_handover';
  const response = await fetch(`${env.SUPABASE_URL.replace(/\/$/, '')}/rest/v1/rpc/${rpcName}`, {
    method: 'POST',
    headers: serviceHeaders(env, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({
      [isRental ? '_rental_id' : '_note_id']: body.request_id,
      _confirmed_by: user.id,
      _user_role: user.role,
    }),
  });
  const result = await response.json().catch(() => null);
  if (!response.ok) return { status: 409, error: typeof result?.message === 'string' ? result.message : 'Konfirmasi serah-terima kunci gagal.' };
  return { status: 200, data: Array.isArray(result) ? result[0] : result };
}

async function sendRequestCancellationNotification(env, user, requestType, request) {
  if (!env.REQUEST_CANCELLATION_AUTOMATION_URL) {
    return 'Pengajuan dibatalkan, tetapi notifikasi Admin belum dikonfigurasi.';
  }

  try {
    const response = await fetch(env.REQUEST_CANCELLATION_AUTOMATION_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        event: 'request_cancelled',
        request_type: requestType,
        request_id: request.id,
        requester_name: user.full_name,
        requester_email: user.email,
        reason: request.cancellation_reason,
        action_url: `${env.APP_ORIGIN.replace(/\/$/, '')}/approval`,
      }),
    });
    if (!response.ok) return `Pengajuan dibatalkan, tetapi Power Automate membalas dengan status ${response.status}.`;
    return null;
  } catch {
    return 'Pengajuan dibatalkan, tetapi notifikasi Admin gagal dikirim.';
  }
}

async function cancelRequest(request, env, user) {
  if (![1, 2, 3, 4].includes(user.role)) return { status: 403, error: 'Role ini tidak dapat membatalkan pengajuan.' };

  let body;
  try {
    body = await request.json();
  } catch {
    return { status: 400, error: 'Invalid JSON body.' };
  }

  const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  if (!body || !['transportation', 'investigation'].includes(body.request_type)
    || typeof body.request_id !== 'string' || !uuidPattern.test(body.request_id)
    || typeof body.reason !== 'string' || !body.reason.trim() || body.reason.trim().length > 500) {
    return { status: 400, error: 'Jenis pengajuan, ID, atau alasan pembatalan tidak valid.' };
  }

  const isRental = body.request_type === 'transportation';
  const requestType = isRental ? 'Transportation' : 'Investigation';
  const rpcName = isRental ? 'cancel_rental_request' : 'cancel_investigation_request';
  const response = await fetch(`${env.SUPABASE_URL.replace(/\/$/, '')}/rest/v1/rpc/${rpcName}`, {
    method: 'POST',
    headers: serviceHeaders(env, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({
      [isRental ? '_rental_id' : '_note_id']: body.request_id,
      _user_id: user.id,
      _user_role: user.role,
      _reason: body.reason.trim(),
    }),
  });
  const result = await response.json().catch(() => null);
  if (!response.ok) return { status: 409, error: typeof result?.message === 'string' ? result.message : 'Pembatalan pengajuan gagal.' };

  const data = Array.isArray(result) ? result[0] : result;
  const notificationError = await sendRequestCancellationNotification(env, user, requestType, data);
  return { status: 200, data, ...(notificationError ? { notificationError } : {}) };
}

async function approveVehicleInspection(request, env, user) {
  if (user.role !== 1) return { status: 403, error: 'Hanya Role 1 yang dapat memberikan Approved.' };
  if (typeof user.full_name !== 'string' || !user.full_name.trim()) return { status: 400, error: 'Nama pemberi Approved belum tersedia pada profil akun.' };
  let body;
  try { body = await request.json(); } catch { return { status: 400, error: 'Invalid JSON body.' }; }
  const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  if (!uuidPattern.test(body?.inspection_id ?? '')) return { status: 400, error: 'ID pengecekan tidak valid.' };
  const response = await fetch(`${env.SUPABASE_URL.replace(/\/$/, '')}/rest/v1/rpc/approve_vehicle_inspection`, {
    method: 'POST',
    headers: serviceHeaders(env, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({
      _inspection_id: body.inspection_id,
      _approved_by: user.id,
      _approved_name: user.full_name,
      _user_role: user.role,
    }),
  });
  const result = await response.json().catch(() => null);
  if (!response.ok) return { status: 409, error: typeof result?.message === 'string' ? result.message : 'Approval pengecekan gagal.' };
  return { status: 200, data: result };
}

async function handleInspectionPhoto(request, env, user) {
  if (![1, 2].includes(user.role)) return { status: 403, error: 'Role tidak dapat mengakses foto pengecekan.' };
  let body;
  try { body = await request.json(); } catch { return { status: 400, error: 'Invalid JSON body.' }; }
  const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  const baseUrl = env.SUPABASE_URL.replace(/\/$/, '');
  const bucket = 'vehicle-inspection-photos';

  if (body?.action === 'upload') {
    if (![1, 2].includes(user.role)) return { status: 403, error: 'Hanya Role 1 dan 2 yang dapat mengunggah foto pengecekan.' };
    if (!uuidPattern.test(body.inspection_id ?? '') || !uuidPattern.test(body.item_id ?? '')
      || typeof body.base64 !== 'string' || body.content_type !== 'image/jpeg') {
      return { status: 400, error: 'Data foto pengecekan tidak valid.' };
    }
    if (body.base64.length > 2800000 || !/^[A-Za-z0-9+/]*={0,2}$/.test(body.base64)) {
      return { status: 413, error: 'Ukuran foto melebihi batas 2 MB atau formatnya tidak valid.' };
    }
    const itemUrl = new URL(`${baseUrl}/rest/v1/vehicle_inspection_items`);
    itemUrl.searchParams.set('id', `eq.${body.item_id}`);
    itemUrl.searchParams.set('inspection_id', `eq.${body.inspection_id}`);
    itemUrl.searchParams.set('select', 'id,inspection_id');
    const itemResponse = await fetch(itemUrl, { headers: serviceHeaders(env) });
    const [item] = await itemResponse.json().catch(() => []);
    if (!item) return { status: 404, error: 'Butir pengecekan tidak ditemukan.' };
    const inspectionUrl = new URL(`${baseUrl}/rest/v1/vehicle_inspections`);
    inspectionUrl.searchParams.set('id', `eq.${body.inspection_id}`);
    inspectionUrl.searchParams.set('select', 'id,inspector_user_id,status,created_at');
    const inspectionResponse = await fetch(inspectionUrl, { headers: serviceHeaders(env) });
    const [inspection] = await inspectionResponse.json().catch(() => []);
    const canUploadAsRole = user.role === 2
      ? inspection?.status === 'pending_approval'
      : inspection?.status === 'approved' && (Date.now() - Date.parse(inspection.created_at ?? '')) < 10 * 60 * 1000;
    if (!inspection || inspection.inspector_user_id !== user.id || !canUploadAsRole) {
      return { status: 403, error: 'Pengecekan ini tidak dapat diubah oleh akun Anda.' };
    }
    const photoCountUrl = new URL(`${baseUrl}/rest/v1/vehicle_inspection_photos`);
    photoCountUrl.searchParams.set('item_id', `eq.${body.item_id}`);
    photoCountUrl.searchParams.set('select', 'id');
    const photoCountResponse = await fetch(photoCountUrl, { headers: serviceHeaders(env, { Prefer: 'count=exact' }) });
    const photoCountRows = await photoCountResponse.json().catch(() => []);
    if (!photoCountResponse.ok) return { status: 503, error: 'Gagal memeriksa jumlah foto.' };
    if (photoCountRows.length >= 5) return { status: 409, error: 'Maksimal 5 foto untuk setiap butir pengecekan.' };
    const bytes = Uint8Array.from(atob(body.base64), (character) => character.charCodeAt(0));
    if (bytes.byteLength > 2 * 1024 * 1024) return { status: 413, error: 'Ukuran foto melebihi batas 2 MB.' };
    const objectPath = `${body.inspection_id}/${body.item_id}/${crypto.randomUUID()}.jpg`;
    const uploadUrl = `${baseUrl}/storage/v1/object/${bucket}/${objectPath}`;
    const uploadResponse = await fetch(uploadUrl, {
      method: 'POST',
      headers: serviceHeaders(env, { 'Content-Type': body.content_type, 'x-upsert': 'false' }),
      body: bytes,
    });
    if (!uploadResponse.ok) {
      const result = await uploadResponse.json().catch(() => null);
      return { status: uploadResponse.status, error: result?.message ?? 'Gagal mengunggah foto ke Supabase Storage.' };
    }
    const photoRecordResponse = await fetch(`${baseUrl}/rest/v1/vehicle_inspection_photos`, {
      method: 'POST',
      headers: serviceHeaders(env, { 'Content-Type': 'application/json', Prefer: 'return=representation' }),
      body: JSON.stringify({ item_id: body.item_id, object_path: objectPath }),
    });
    if (!photoRecordResponse.ok) {
      await fetch(uploadUrl, { method: 'DELETE', headers: serviceHeaders(env) });
      return { status: 503, error: 'Gagal menyimpan catatan foto pengecekan.' };
    }
    return { status: 201, data: { object_path: objectPath } };
  }

  if (body?.action === 'sign') {
    if (!Array.isArray(body.object_paths) || body.object_paths.length > 100) return { status: 400, error: 'Daftar foto tidak valid.' };
    const signedPhotos = await Promise.all(body.object_paths.map(async (objectPath) => {
      if (typeof objectPath !== 'string' || !new RegExp(`^[0-9a-f-]+/[0-9a-f-]+/[0-9a-f-]+\\.jpg$`, 'i').test(objectPath)) return null;
      const photoUrl = new URL(`${baseUrl}/rest/v1/vehicle_inspection_photos`);
      photoUrl.searchParams.set('object_path', `eq.${objectPath}`);
      photoUrl.searchParams.set('select', 'object_path,item_id');
      const photoResponse = await fetch(photoUrl, { headers: serviceHeaders(env) });
      const [photo] = await photoResponse.json().catch(() => []);
      if (!photo) return null;
      const inspectionUrl = new URL(`${baseUrl}/rest/v1/vehicle_inspection_items`);
      inspectionUrl.searchParams.set('id', `eq.${photo.item_id}`);
      inspectionUrl.searchParams.set('select', 'id,inspection_id');
      const inspectionItemResponse = await fetch(inspectionUrl, { headers: serviceHeaders(env) });
      const [item] = await inspectionItemResponse.json().catch(() => []);
      if (!item) return null;
      const signResponse = await fetch(`${baseUrl}/storage/v1/object/sign/${bucket}/${objectPath}`, {
        method: 'POST',
        headers: serviceHeaders(env, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({ expiresIn: 3600 }),
      });
      const signed = await signResponse.json().catch(() => null);
      if (!signResponse.ok || typeof signed?.signedURL !== 'string') return null;
      return { object_path: objectPath, url: signed.signedURL.startsWith('http') ? signed.signedURL : `${baseUrl}/storage/v1${signed.signedURL}` };
    }));
    return { status: 200, data: signedPhotos.filter(Boolean) };
  }
  return { status: 400, error: 'Aksi foto pengecekan tidak valid.' };
}

const JAKARTA_OFFSET_MS = 7 * 60 * 60 * 1000;
const REMINDER_BATCH_SIZE = 100;
const REMINDER_PAGE_SIZE = 500;

function getJakartaClock(timestamp) {
  const date = new Date(timestamp + JAKARTA_OFFSET_MS);
  return {
    date: date.toISOString().slice(0, 10),
    time: `${String(date.getUTCHours()).padStart(2, '0')}:${String(date.getUTCMinutes()).padStart(2, '0')}`,
    day: date.getUTCDay(),
  };
}

function getRentalEndTimestamp(rental) {
  if (typeof rental.end_date !== 'string' || typeof rental.end_time !== 'string') return null;
  const timeParts = /^([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d)(?:\.\d+)?)?$/.exec(rental.end_time);
  if (!timeParts) return null;
  const end = new Date(`${rental.end_date}T${timeParts[1]}:${timeParts[2]}:${timeParts[3] ?? '00'}+07:00`);
  return Number.isNaN(end.getTime()) ? null : end.getTime();
}

async function getWorkerRows(env, table, params) {
  const rows = [];
  for (let offset = 0; ; offset += REMINDER_PAGE_SIZE) {
    const url = new URL(`${env.SUPABASE_URL.replace(/\/$/, '')}/rest/v1/${table}`);
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
    url.searchParams.set('limit', String(REMINDER_PAGE_SIZE));
    url.searchParams.set('offset', String(offset));
    const response = await fetch(url, {
      headers: serviceHeaders(env, { Range: `${offset}-${offset + REMINDER_PAGE_SIZE - 1}` }),
    });
    const result = await response.json().catch(() => null);
    if (!response.ok || !Array.isArray(result)) throw new Error(`Failed to load ${table} for rental reminders.`);
    rows.push(...result);
    if (result.length < REMINDER_PAGE_SIZE) return rows;
  }
}

async function getRowsByIds(env, table, ids, select, idColumn = 'id') {
  const rows = [];
  for (let index = 0; index < ids.length; index += REMINDER_BATCH_SIZE) {
    const batch = ids.slice(index, index + REMINDER_BATCH_SIZE);
    rows.push(...await getWorkerRows(env, table, {
      select,
      [idColumn]: `in.(${batch.join(',')})`,
    }));
  }
  return rows;
}

async function updateDelayReminderLog(env, rentalId, reminderDate, status, errorMessage = null) {
  const response = await fetch(`${env.SUPABASE_URL.replace(/\/$/, '')}/rest/v1/rpc/complete_rental_delay_reminder`, {
    method: 'POST',
    headers: serviceHeaders(env, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({
      _rental_id: rentalId,
      _reminder_date: reminderDate,
      _status: status,
      _error: errorMessage,
    }),
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || result !== true) throw new Error('Failed to update the rental reminder delivery log.');
}

async function claimDelayReminder(env, rentalId, reminderDate) {
  const response = await fetch(`${env.SUPABASE_URL.replace(/\/$/, '')}/rest/v1/rpc/claim_rental_delay_reminder`, {
    method: 'POST',
    headers: serviceHeaders(env, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({ _rental_id: rentalId, _reminder_date: reminderDate }),
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || typeof result !== 'boolean') throw new Error('Failed to claim the rental reminder delivery slot.');
  return result;
}

async function sendDelayReminder(env, rental, user, car, reminderDate) {
  const endTime = rental.end_time.length === 5 ? `${rental.end_time}:00` : rental.end_time;
  const payload = {
    event: 'rental_delay_reminder',
    idempotency_key: `${rental.id}:${reminderDate}`,
    rental_id: rental.id,
    email: user.email.trim(),
    recipient_name: user.full_name?.trim() || rental.renter_name || 'Peminjam',
    car_name: car.name,
    plate_number: typeof car.plate_number === 'string' ? car.plate_number : null,
    end_date: rental.end_date,
    end_time: endTime,
    reminder_date: reminderDate,
    action_url: `${env.APP_ORIGIN.replace(/\/$/, '')}/approval`,
  };
  if (!await claimDelayReminder(env, rental.id, reminderDate)) return false;

  try {
    const response = await fetch(env.RENTAL_DELAY_AUTOMATION_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!response.ok) {
      const errorMessage = `Power Automate webhook returned status ${response.status}.`;
      await updateDelayReminderLog(env, rental.id, reminderDate, 'failed', errorMessage);
      console.error(`Rental delay reminder failed for ${rental.id}: ${errorMessage}`);
      return false;
    }
    await updateDelayReminderLog(env, rental.id, reminderDate, 'sent');
    return true;
  } catch {
    const errorMessage = 'Webhook request failed.';
    await updateDelayReminderLog(env, rental.id, reminderDate, 'failed', errorMessage);
    console.error(`Rental delay reminder failed for ${rental.id}.`);
    return false;
  }
}

async function sendOverdueRentalReminders(controller, env) {
  if (!env.RENTAL_DELAY_AUTOMATION_URL) {
    console.error('RENTAL_DELAY_AUTOMATION_URL is not configured; rental delay reminders are disabled.');
    return;
  }

  const clock = getJakartaClock(controller.scheduledTime ?? Date.now());
  if (clock.day === 0 || clock.day === 6) return;

  const rentals = await getWorkerRows(env, 'rental_records', {
    select: 'id,car_id,user_id,renter_name,end_date,end_time,status,return_confirmed_at',
    status: 'in.(active,approved,overdue)',
    end_date: `lte.${clock.date}`,
    return_confirmed_at: 'is.null',
    order: 'end_date.asc,id.asc',
  });
  const now = controller.scheduledTime ?? Date.now();
  const overdueRentals = rentals.filter((rental) => {
    const endTimestamp = getRentalEndTimestamp(rental);
    return endTimestamp !== null
      && (rental.status === 'overdue' || endTimestamp <= now);
  });
  if (overdueRentals.length === 0) return;

  const rentalIds = overdueRentals.map((rental) => rental.id);
  const submittedItineraries = [];
  for (let index = 0; index < rentalIds.length; index += REMINDER_BATCH_SIZE) {
    const batch = rentalIds.slice(index, index + REMINDER_BATCH_SIZE);
    submittedItineraries.push(...await getWorkerRows(env, 'rental_return_itineraries', {
      select: 'rental_id',
      rental_id: `in.(${batch.join(',')})`,
      submitted_at: 'not.is.null',
    }));
  }
  const submittedRentalIds = new Set(submittedItineraries.map((itinerary) => itinerary.rental_id));
  const pendingRentals = overdueRentals.filter((rental) => !submittedRentalIds.has(rental.id));
  if (pendingRentals.length === 0) return;

  const pendingIds = pendingRentals.map((rental) => rental.id);
  const [users, cars, reminderLogs] = await Promise.all([
    getRowsByIds(env, 'users', [...new Set(pendingRentals.map((rental) => rental.user_id))], 'id,email,full_name,is_active'),
    getRowsByIds(env, 'cars', [...new Set(pendingRentals.map((rental) => rental.car_id))], 'id,name,plate_number'),
    getRowsByIds(env, 'rental_delay_reminders', pendingIds, 'rental_id,last_sent_date,status', 'rental_id'),
  ]);
  const usersById = new Map(users.map((user) => [user.id, user]));
  const carsById = new Map(cars.map((car) => [car.id, car]));
  const reminderByRentalId = new Map(reminderLogs.map((log) => [log.rental_id, log]));

  for (const rental of pendingRentals) {
    const user = usersById.get(rental.user_id);
    const car = carsById.get(rental.car_id);
    if (!user?.is_active || typeof user.email !== 'string' || !/^\S+@\S+\.\S+$/.test(user.email.trim())) {
      console.error(`Rental delay reminder skipped for ${rental.id}: active account email is missing or invalid.`);
      continue;
    }
    if (!car || typeof car.name !== 'string' || !car.name.trim()) {
      console.error(`Rental delay reminder skipped for ${rental.id}: vehicle details are unavailable.`);
      continue;
    }

    const previousReminder = reminderByRentalId.get(rental.id);
    if (previousReminder?.last_sent_date === clock.date) continue;
    if (previousReminder?.last_sent_date && clock.time < '10:00') continue;
    await sendDelayReminder(env, rental, user, car, clock.date);
  }
}

export default {
  async scheduled(controller, env) {
    await sendOverdueRentalReminders(controller, env);
  },
  async fetch(request, env) {
    const url = new URL(request.url);
    const routes = new Set([
      '/api/auth/login',
      '/api/auth/register',
      '/api/auth/password-reset/request',
      '/api/auth/password-reset/complete',
      '/api/auth/accept-agreement',
      '/api/dashboard',
      '/api/auth/complete-profile',
      '/api/profile/update',
      '/api/data/query',
      '/api/data/insert',
      '/api/data/update',
      '/api/data/delete',
      '/api/approvals/counts',
      '/api/cars/fuel-levels',
      '/api/rentals/create-cycle',
      '/api/rentals/confirm-return',
      '/api/requests/key-handover',
      '/api/requests/cancel',
      '/api/rentals/return-itinerary',
      '/api/rentals/reject-unit',
      '/api/damages/photos',
      '/api/cars/confirm-tax',
      '/api/daily-notes/confirm-return',
      '/api/daily-notes/return-itinerary',
      '/api/daily-notes/review',
      '/api/rentals/approve-unit',
      '/api/inspections/approve',
      '/api/inspections/photo',
      '/api/rental-created',
      '/api/rental-approved',
    ]);
    if (!routes.has(url.pathname)) return env.ASSETS.fetch(request);

    const origin = request.headers.get('Origin');
    const headers = {
      'Content-Type': 'application/json',
      'Access-Control-Allow-Methods': CORS_METHODS,
      'Access-Control-Allow-Headers': CORS_HEADERS,
      'Vary': 'Origin',
      ...(env.APP_ORIGIN ? { 'Access-Control-Allow-Origin': env.APP_ORIGIN } : {}),
    };
    if (origin && (!env.APP_ORIGIN || origin !== env.APP_ORIGIN)) return Response.json({ error: 'Origin not allowed.' }, { status: 403, headers });
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
    if (url.pathname === '/api/dashboard' && request.method === 'GET') {
      try {
        const user = await authenticate(request, env);
        if (!user) return Response.json({ error: 'Session is invalid or expired.' }, { status: 401, headers });
        if (user.must_reset_password) {
          return Response.json({ error: 'Selesaikan penggantian password dan profil sebelum menggunakan aplikasi.' }, { status: 403, headers });
        }
        if (user.agreement_version !== CURRENT_AGREEMENT_VERSION || !user.agreement_accepted_at) {
          return Response.json({ error: 'Persetujuan penggunaan aplikasi wajib diberikan sebelum melanjutkan.' }, { status: 403, headers });
        }
        return Response.json(await getDashboard(env, request), { status: 200, headers });
      } catch (error) {
        console.error('Dashboard data query failed:', error);
        return Response.json({ error: 'Dashboard data is temporarily unavailable.' }, { status: 503, headers });
      }
    }
    if (request.method !== 'POST') return Response.json({ error: 'Method not allowed.' }, { status: 405, headers });

    if (url.pathname === '/api/auth/login' || url.pathname === '/api/auth/register') {
      try {
        const result = url.pathname === '/api/auth/login'
          ? await login(request, env)
          : await register(request, env);
        return Response.json(result.data ?? { error: result.error }, { status: result.status, headers });
      } catch (error) {
        console.error('Authentication failed:', error);
        return Response.json({ error: 'Authentication service failed.' }, { status: 503, headers });
      }
    }

    if (url.pathname === '/api/auth/password-reset/request') {
      try {
        const result = await requestPasswordReset(request, env);
        return Response.json(result.status >= 400 ? { error: result.error } : { data: result.data }, { status: result.status, headers });
      } catch {
        console.error('Password reset request failed.');
        return Response.json({ error: 'Permintaan reset password tidak dapat diproses saat ini.' }, { status: 503, headers });
      }
    }

    if (url.pathname === '/api/auth/password-reset/complete') {
      try {
        const result = await completePasswordReset(request, env);
        return Response.json(result.status >= 400 ? { error: result.error } : { data: result.data }, { status: result.status, headers });
      } catch {
        console.error('Password reset completion failed.');
        return Response.json({ error: 'Reset password tidak dapat diproses saat ini.' }, { status: 503, headers });
      }
    }

    let user;
    try {
      user = await authenticate(request, env);
    } catch (error) {
      console.error('Authentication failed:', error);
      return Response.json({ error: 'Authentication service failed.' }, { status: 503, headers });
    }
    if (!user) return Response.json({ error: 'Session is invalid or expired.' }, { status: 401, headers });

    if (url.pathname === '/api/auth/accept-agreement') {
      try {
        const result = await acceptAgreement(request, env, user);
        return Response.json(result.status >= 400 ? { error: result.error } : { data: result.data }, { status: result.status, headers });
      } catch (error) {
        console.error('Agreement acceptance failed:', error);
        return Response.json({ error: 'Gagal menyimpan persetujuan penggunaan aplikasi.' }, { status: 503, headers });
      }
    }

    if (url.pathname === '/api/auth/complete-profile') {
      try {
        const result = await completeFirstLogin(request, env, user);
        return Response.json(result.status >= 400 ? { error: result.error } : { data: result.data }, { status: result.status, headers });
      } catch (error) {
        console.error('First login setup failed:', error);
        return Response.json({ error: 'First login setup failed.' }, { status: 503, headers });
      }
    }

    if (user.must_reset_password) {
      return Response.json({ error: 'Selesaikan penggantian password dan profil sebelum menggunakan aplikasi.' }, { status: 403, headers });
    }
    if (user.agreement_version !== CURRENT_AGREEMENT_VERSION || !user.agreement_accepted_at) {
      return Response.json({ error: 'Persetujuan penggunaan aplikasi wajib diberikan sebelum melanjutkan.' }, { status: 403, headers });
    }

    if (url.pathname === '/api/rental-created') {
      return Response.json({ error: 'Transportation notifications are sent only after approval.' }, { status: 410, headers });
    }

    if (url.pathname === '/api/approvals/counts') {
      try {
        const result = await getApprovalCounts(env, user);
        return Response.json(result.status >= 400 ? { error: result.error } : { data: result.data }, { status: result.status, headers });
      } catch (error) {
        console.error('Approval counts could not be loaded:', error);
        return Response.json({ error: 'Approval counts are temporarily unavailable.' }, { status: 503, headers });
      }
    }

    if (url.pathname === '/api/requests/key-handover') {
      try {
        const result = await confirmRequestKeyHandover(request, env, user);
        return Response.json(result.status >= 400 ? { error: result.error } : { data: result.data }, { status: result.status, headers });
      } catch (error) {
        console.error('Request key handover confirmation failed:', error);
        return Response.json({ error: 'Konfirmasi serah-terima kunci tidak dapat diproses.' }, { status: 503, headers });
      }
    }

    if (url.pathname === '/api/requests/cancel') {
      try {
        const result = await cancelRequest(request, env, user);
        return Response.json(result.status >= 400
          ? { error: result.error }
          : { data: result.data, ...(result.notificationError ? { notificationError: result.notificationError } : {}) },
        { status: result.status, headers });
      } catch (error) {
        console.error('Request cancellation failed:', error);
        return Response.json({ error: 'Pembatalan pengajuan tidak dapat diproses.' }, { status: 503, headers });
      }
    }

    if (url.pathname === '/api/rentals/create-cycle') {
      try {
        const result = await createRentalCycle(request, env, user, headers);
        return Response.json(result.status >= 400
          ? { error: result.error }
          : { data: result.data, ...(result.notificationError ? { notificationError: result.notificationError } : {}) },
        { status: result.status, headers });
      } catch (error) {
        console.error('Rental cycle creation failed:', error);
        return Response.json({ error: 'Rental cycle creation failed.' }, { status: 503, headers });
      }
    }

    if (url.pathname === '/api/profile/update') {
      try {
        const result = await updateUserProfile(request, env, user);
        return Response.json(result.status >= 400 ? { error: result.error } : { data: result.data }, { status: result.status, headers });
      } catch (error) {
        console.error('Profile update failed:', error);
        return Response.json({ error: 'Profile update failed.' }, { status: 503, headers });
      }
    }

    if (url.pathname === '/api/cars/fuel-levels') {
      try {
        const result = await getCarFuelLevels(request, env);
        return Response.json(result.status >= 400 ? { error: result.error } : { data: result.data }, { status: result.status, headers });
      } catch (error) {
        console.error('Car fuel levels could not be loaded:', error);
        return Response.json({ error: 'Fuel kendaraan tidak dapat dimuat saat ini.' }, { status: 503, headers });
      }
    }

    if (url.pathname === '/api/rentals/confirm-return') {
      try {
        const result = await confirmRentalReturn(request, env, user);
        return Response.json(result.status >= 400 ? { error: result.error } : { data: result.data }, { status: result.status, headers });
      } catch (error) {
        console.error('Rental return confirmation failed:', error);
        return Response.json({ error: 'Rental return confirmation failed.' }, { status: 503, headers });
      }
    }

    if (url.pathname === '/api/rentals/return-itinerary') {
      try {
        const result = await handleRentalReturnItinerary(request, env, user);
        return Response.json(result.status >= 400 ? { error: result.error } : { data: result.data }, { status: result.status, headers });
      } catch (error) {
        console.error('Rental return itinerary failed:', error);
        return Response.json({ error: 'Rental return itinerary could not be processed.' }, { status: 503, headers });
      }
    }

    if (url.pathname === '/api/damages/photos') {
      try {
        const result = await getDamagePhotos(request, env, user);
        return Response.json(result.status >= 400 ? { error: result.error } : { data: result.data }, { status: result.status, headers });
      } catch (error) {
        console.error('Damage photos could not be loaded:', error);
        return Response.json({ error: 'Damage photos are temporarily unavailable.' }, { status: 503, headers });
      }
    }

    if (url.pathname === '/api/daily-notes/confirm-return') {
      try {
        const result = await confirmDailyNoteReturn(request, env, user);
        return Response.json(result.status >= 400 ? { error: result.error } : { data: result.data }, { status: result.status, headers });
      } catch (error) {
        console.error('Daily note return confirmation failed:', error);
        return Response.json({ error: 'Daily note return confirmation failed.' }, { status: 503, headers });
      }
    }

    if (url.pathname === '/api/cars/confirm-tax') {
      try {
        const result = await confirmVehicleTax(request, env, user);
        return Response.json(result.status >= 400 ? { error: result.error } : { data: result.data }, { status: result.status, headers });
      } catch (error) {
        console.error('Vehicle tax confirmation failed:', error);
        return Response.json({ error: 'Vehicle tax confirmation failed.' }, { status: 503, headers });
      }
    }

    if (url.pathname === '/api/daily-notes/return-itinerary') {
      try {
        const result = await handleDailyNoteReturnItinerary(request, env, user);
        return Response.json(result.status >= 400 ? { error: result.error } : { data: result.data }, { status: result.status, headers });
      } catch (error) {
        console.error('Daily note return itinerary failed:', error);
        return Response.json({ error: 'Daily note return itinerary failed.' }, { status: 503, headers });
      }
    }

    if (url.pathname === '/api/daily-notes/review') {
      try {
        const result = await reviewDailyNote(request, env, user);
        return Response.json(result.status >= 400
          ? { error: result.error }
          : { data: result.data, ...(result.notificationError ? { notificationError: result.notificationError } : {}) },
        { status: result.status, headers });
      } catch (error) {
        console.error('Investigation review failed:', error);
        return Response.json({ error: 'Investigation review failed.' }, { status: 503, headers });
      }
    }

    if (url.pathname === '/api/rentals/approve-unit') {
      try {
        const result = await approveRentalCycleUnit(request, env, user);
        return Response.json(result.status >= 400 ? { error: result.error } : { data: result.data }, { status: result.status, headers });
      } catch (error) {
        console.error('Rental approval failed:', error);
        return Response.json({ error: 'Rental approval failed.' }, { status: 503, headers });
      }
    }

    if (url.pathname === '/api/rentals/reject-unit') {
      try {
        const result = await rejectRentalCycleUnit(request, env, user);
        return Response.json(result.status >= 400 ? { error: result.error } : { data: result.data }, { status: result.status, headers });
      } catch (error) {
        console.error('Rental rejection failed:', error);
        return Response.json({ error: 'Rental rejection failed.' }, { status: 503, headers });
      }
    }

    if (url.pathname === '/api/inspections/approve') {
      try {
        const result = await approveVehicleInspection(request, env, user);
        return Response.json(result.status >= 400 ? { error: result.error } : { data: result.data }, { status: result.status, headers });
      } catch (error) {
        console.error('Inspection approval failed:', error);
        return Response.json({ error: 'Inspection approval failed.' }, { status: 503, headers });
      }
    }

    if (url.pathname === '/api/inspections/photo') {
      try {
        const result = await handleInspectionPhoto(request, env, user);
        return Response.json(result.status >= 400 ? { error: result.error } : { data: result.data }, { status: result.status, headers });
      } catch (error) {
        console.error('Inspection photo operation failed:', error);
        return Response.json({ error: 'Inspection photo operation failed.' }, { status: 503, headers });
      }
    }

    if (url.pathname === '/api/data/query' || url.pathname === '/api/data/insert' || url.pathname === '/api/data/update' || url.pathname === '/api/data/delete') {
      let body;
      try {
        body = await request.json();
      } catch {
        return Response.json({ error: 'Invalid JSON body.' }, { status: 400, headers });
      }
      if (!body || typeof body !== 'object' || Array.isArray(body)) return Response.json({ error: 'Invalid request.' }, { status: 400, headers });
      try {
        const result = url.pathname.endsWith('/query')
          ? await proxyQuery(env, user, body)
          : await proxyMutation(env, user, { ...body, operation: url.pathname.split('/').at(-1) });
        return Response.json(result.status >= 400
          ? { error: result.error }
          : { data: result.data, ...(result.notificationError ? { notificationError: result.notificationError } : {}) },
        { status: result.status, headers });
      } catch (error) {
        console.error('Data proxy failed:', error);
        return Response.json({ error: error instanceof Error ? error.message : 'Data request failed.' }, { status: 400, headers });
      }
    }

    return proxyNotification(request, env, user, url.pathname, headers);
  },
};
