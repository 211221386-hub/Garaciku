const assert = require('node:assert/strict');
const { before, test } = require('node:test');

let worker;
before(async () => {
  worker = (await import('../worker.js')).default;
});

const origin = 'https://garaciku.example.test';
const profile = {
  id: 'profile-123',
  username: 'EMP001',
  full_name: 'Test User',
  email: 'test@example.com',
  phone: '08123456789',
  role: 1,
  is_active: true,
  must_reset_password: false,
  agreement_version: '1.0',
  agreement_accepted_at: '2026-11-30T00:00:00.000Z',
  created_at: '2026-01-01T00:00:00Z',
};

function envFor(role = profile.role) {
  return {
    APP_ORIGIN: origin,
    APP_JWT_SECRET: 'a-long-test-secret-for-worker-hmac-signing',
    SUPABASE_URL: 'https://supabase.example.test',
    SUPABASE_ANON_KEY: 'test-anon-key',
    SUPABASE_SERVICE_ROLE_KEY: 'test-service-role-key',
    AUTH_IP_LIMITER: { limit: async () => ({ success: true }) },
    AUTH_USERNAME_LIMITER: { limit: async () => ({ success: true }) },
    RENTAL_AUTOMATION_URL: 'https://automation.example.test/hook',
    INVESTIGATION_AUTOMATION_URL: 'https://investigation.example.test/hook',
    ADMIN_APPROVAL_AUTOMATION_URL: 'https://admin-approval.example.test/hook',
    PASSWORD_RESET_AUTOMATION_URL: 'https://password-reset.example.test/hook',
    ASSETS: { fetch: async () => new Response('asset') },
    testRole: role,
  };
}

function makeRequest(path, body, token) {
  return new Request(`https://garaciku.example.test${path}`, {
    method: 'POST',
    headers: {
      Origin: origin,
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });
}

function mockFetch(role, databaseRows = [], userOverrides = {}, responseOverrides = {}) {
  const originalFetch = globalThis.fetch;
  const calls = [];
  const currentUser = { ...profile, ...userOverrides, role };
  globalThis.fetch = async (input, options = {}) => {
    const url = new URL(input);
    calls.push({ url, options });
    const responseOverride = responseOverrides[url.pathname];
    if (responseOverride) return Response.json(responseOverride.body, { status: responseOverride.status });
    if (url.pathname === '/rest/v1/rpc/auth_login') {
      return Response.json([currentUser]);
    }
    if (url.pathname === '/rest/v1/rpc/auth_register') {
      const values = JSON.parse(options.body);
      const registeredUser = { ...profile, username: values._username, full_name: values._full_name, email: values._email, phone: values._phone, role: 4, must_reset_password: false, agreement_version: null, agreement_accepted_at: null };
      Object.assign(currentUser, registeredUser);
      return Response.json([registeredUser]);
    }
    if (url.pathname === '/rest/v1/rpc/issue_password_reset') {
      return Response.json([{ email: currentUser.email, recipient_name: currentUser.full_name }]);
    }
    if (url.pathname === '/rest/v1/rpc/complete_password_reset') return Response.json(true);
    if (url.pathname === '/rest/v1/rpc/review_daily_note') {
      return Response.json({ id: 'note-1', status: 'active' });
    }
    if (url.pathname === '/rest/v1/rpc/complete_user_first_login') {
      if (Array.isArray(databaseRows) && databaseRows[0]) Object.assign(currentUser, databaseRows[0]);
      return Response.json(databaseRows);
    }
    if ([
      '/rest/v1/rpc/create_rental_cycle',
      '/rest/v1/rpc/confirm_rental_return',
      '/rest/v1/rpc/save_rental_return_itinerary',
      '/rest/v1/rpc/approve_rental_cycle_unit',
      '/rest/v1/rpc/reject_rental_cycle_unit',
    ].includes(url.pathname)) {
      return Response.json(databaseRows);
    }
    if (url.pathname === '/rest/v1/users') {
      if (options.method === 'PATCH') {
        Object.assign(currentUser, JSON.parse(options.body));
        return Response.json([currentUser]);
      }
      if (url.searchParams.get('select')?.includes('username')) return Response.json([currentUser]);
      return Response.json(Array.isArray(databaseRows) ? [currentUser] : databaseRows.users ?? [currentUser]);
    }
    if (url.pathname.startsWith('/rest/v1/')) {
      if (options.method === 'PATCH' && role === 3) return Response.json({ message: 'must not reach this route' }, { status: 403 });
      const rows = Array.isArray(databaseRows) ? databaseRows : databaseRows[url.pathname.split('/').at(-1)] ?? [];
      return Response.json(rows, { status: 200 });
    }
    if (url.href.startsWith('https://automation.example.test/') || url.href.startsWith('https://investigation.example.test/')) return new Response(null, { status: 202 });
    if (url.href.startsWith('https://admin-approval.example.test/')) return new Response(null, { status: 202 });
    if (url.href.startsWith('https://password-reset.example.test/')) return new Response(null, { status: 202 });
    if (url.href.startsWith('https://cancellation.example.test/')) return new Response(null, { status: 202 });
    throw new Error(`Unexpected fetch ${url.href}`);
  };
  return { calls, restore: () => { globalThis.fetch = originalFetch; } };
}

async function login(env, calls) {
  const response = await worker.fetch(makeRequest('/api/auth/login', { username: 'EMP001', password: 'valid-password' }), env);
  const result = await response.json();
  assert.equal(response.status, 200);
  assert.ok(result.token);
  assert.equal(result.user.username, 'EMP001');
  return result.token;
}

test('table-user login verifies through the private RPC and returns a signed session', async () => {
  const mock = mockFetch(1);
  try {
    const token = await login(envFor(1), mock.calls);
    const rpcCall = mock.calls.find((call) => call.url.pathname === '/rest/v1/rpc/auth_login');
    assert.equal(rpcCall.options.headers.apikey, 'test-service-role-key');
    assert.match(token, /^[^.]+\.[^.]+\.[^.]+$/);
  } finally {
    mock.restore();
  }
});

test('login identifies missing runtime binding names without exposing values', async () => {
  const mock = mockFetch(1);
  try {
    const env = envFor(1);
    delete env.SUPABASE_SERVICE_ROLE_KEY;
    const response = await worker.fetch(makeRequest('/api/auth/login', {
      username: 'EMP001',
      password: 'valid-password',
    }), env);
    const result = await response.json();
    assert.equal(response.status, 503);
    assert.equal(result.error, 'Authentication service is not configured. Missing: SUPABASE_SERVICE_ROLE_KEY.');
    assert.equal(mock.calls.length, 0);
  } finally {
    mock.restore();
  }
});

test('login rate limit rejects requests before calling the password RPC', async () => {
  const mock = mockFetch(1);
  try {
    const env = envFor(1);
    env.AUTH_IP_LIMITER = { limit: async () => ({ success: false }) };
    const response = await worker.fetch(makeRequest('/api/auth/login', {
      username: 'EMP001',
      password: 'valid-password',
    }), env);
    const result = await response.json();
    assert.equal(response.status, 429);
    assert.match(result.error, /Too many login attempts/);
    assert.equal(mock.calls.some((call) => call.url.pathname === '/rest/v1/rpc/auth_login'), false);
  } finally {
    mock.restore();
  }
});

test('registration creates a Viewer account and returns a signed session', async () => {
  const mock = mockFetch(1);
  try {
    const response = await worker.fetch(makeRequest('/api/auth/register', {
      username: ' new.user ',
      fullName: ' New User ',
      email: ' NEW@EXAMPLE.COM ',
      phone: ' 08123456789 ',
      password: 'valid-password',
    }), envFor(1));
    const result = await response.json();
    const rpcCall = mock.calls.find((call) => call.url.pathname === '/rest/v1/rpc/auth_register');
    assert.equal(response.status, 201);
    assert.equal(result.user.role, 4);
    assert.ok(result.token);
    assert.equal(JSON.parse(rpcCall.options.body)._username, 'new.user');
    assert.equal(JSON.parse(rpcCall.options.body)._full_name, 'New User');
    assert.equal(JSON.parse(rpcCall.options.body)._email, 'new@example.com');
    assert.equal(JSON.parse(rpcCall.options.body)._phone, '08123456789');
    assert.equal(JSON.parse(rpcCall.options.body)._password, 'valid-password');
    assert.equal(rpcCall.options.headers.apikey, 'test-service-role-key');
  } finally {
    mock.restore();
  }
});

test('new accounts cannot access application data before accepting the agreement', async () => {
  const mock = mockFetch(4, [], { agreement_version: null, agreement_accepted_at: null });
  try {
    const token = await login(envFor(4), mock.calls);
    const before = mock.calls.length;
    const response = await worker.fetch(makeRequest('/api/data/query', {
      table: 'cars',
      select: '*',
      filters: [],
      single: false,
    }, token), envFor(4));
    const result = await response.json();
    assert.equal(response.status, 403);
    assert.match(result.error, /Persetujuan penggunaan aplikasi wajib/);
    assert.equal(mock.calls.slice(before).some((call) => call.url.pathname === '/rest/v1/cars'), false);
    const dashboardResponse = await worker.fetch(new Request('https://garaciku.example.test/api/dashboard', {
      headers: { Authorization: `Bearer ${token}` },
    }), envFor(4));
    assert.equal(dashboardResponse.status, 403);
  } finally {
    mock.restore();
  }
});

test('agreement acceptance stores the server-controlled version and timestamp', async () => {
  const mock = mockFetch(3, [], { agreement_version: null, agreement_accepted_at: null });
  try {
    const token = await login(envFor(3), mock.calls);
    const response = await worker.fetch(makeRequest('/api/auth/accept-agreement', {
      accepted: true,
      agreement_version: 'spoofed-version',
    }, token), envFor(3));
    const result = await response.json();
    const update = mock.calls.find((call) => call.url.pathname === '/rest/v1/users' && call.options.method === 'PATCH');
    const values = JSON.parse(update.options.body);
    assert.equal(response.status, 200);
    assert.equal(values.agreement_version, '1.0');
    assert.ok(Number.isFinite(Date.parse(values.agreement_accepted_at)));
    assert.equal(result.data.agreement_version, '1.0');
    assert.equal(result.data.agreement_accepted_at, values.agreement_accepted_at);
    const dataResponse = await worker.fetch(makeRequest('/api/data/query', {
      table: 'cars',
      select: '*',
      filters: [],
      single: false,
    }, token), envFor(3));
    assert.equal(dataResponse.status, 200);
  } finally {
    mock.restore();
  }
});

test('agreement acceptance rejects an unchecked request', async () => {
  const mock = mockFetch(3, [], { agreement_version: null, agreement_accepted_at: null });
  try {
    const token = await login(envFor(3), mock.calls);
    const response = await worker.fetch(makeRequest('/api/auth/accept-agreement', { accepted: false }, token), envFor(3));
    assert.equal(response.status, 400);
    assert.match((await response.json()).error, /Persetujuan wajib/);
    assert.equal(mock.calls.some((call) => call.url.pathname === '/rest/v1/users' && call.options.method === 'PATCH'), false);
  } finally {
    mock.restore();
  }
});

test('profile update only patches contact fields for the authenticated user', async () => {
  const mock = mockFetch(3);
  try {
    const token = await login(envFor(3), mock.calls);
    const response = await worker.fetch(makeRequest('/api/profile/update', {
      full_name: ' Updated User ',
      email: ' UPDATED@EXAMPLE.COM ',
      phone: ' 08111111111 ',
      id: 'another-user',
      role: 1,
      is_active: false,
    }, token), envFor(3));
    const result = await response.json();
    const update = mock.calls.find((call) => call.url.pathname === '/rest/v1/users' && call.options.method === 'PATCH');
    const values = JSON.parse(update.options.body);
    assert.equal(response.status, 200);
    assert.equal(update.url.searchParams.get('id'), `eq.${profile.id}`);
    assert.deepEqual(values, { full_name: 'Updated User', email: 'updated@example.com', phone: '08111111111' });
    assert.equal(result.data.role, 3);
  } finally {
    mock.restore();
  }
});

test('first-login accounts are blocked from app APIs until setup is complete', async () => {
  const mock = mockFetch(3, [], { must_reset_password: true });
  try {
    const token = await login(envFor(3), mock.calls);
    const before = mock.calls.length;
    const response = await worker.fetch(makeRequest('/api/data/query', {
      table: 'cars',
      select: '*',
      filters: [],
      single: false,
    }, token), envFor(3));
    assert.equal(response.status, 403);
    assert.match((await response.json()).error, /Selesaikan penggantian password/);
    assert.equal(mock.calls.slice(before).some((call) => call.url.pathname === '/rest/v1/cars'), false);
  } finally {
    mock.restore();
  }
});

test('approval counts include pending requests and submitted returns awaiting confirmation', async () => {
  const mock = mockFetch(1, {
    rental_records: [
      { id: 'rental-pending', status: 'pending', return_confirmed_at: null },
      { id: 'rental-submitted', status: 'active', return_confirmed_at: null },
      { id: 'rental-draft', status: 'active', return_confirmed_at: null },
      { id: 'rental-completed', status: 'completed', return_confirmed_at: '2026-11-29T08:00:00Z' },
    ],
    rental_return_itineraries: [
      { rental_id: 'rental-submitted', submitted_at: '2026-11-29T07:00:00Z' },
      { rental_id: 'rental-draft', submitted_at: null },
      { rental_id: 'rental-completed', submitted_at: '2026-11-28T07:00:00Z' },
    ],
    daily_notes: [
      { id: 'note-pending', status: 'pending_approval', return_confirmed_at: null },
      { id: 'note-submitted', status: 'active', return_confirmed_at: null },
      { id: 'note-draft', status: 'active', return_confirmed_at: null },
    ],
    daily_note_return_itineraries: [
      { note_id: 'note-submitted', submitted_at: '2026-11-29T07:00:00Z' },
      { note_id: 'note-draft', submitted_at: null },
    ],
  });
  try {
    const token = await login(envFor(1), mock.calls);
    const response = await worker.fetch(makeRequest('/api/approvals/counts', {}, token), envFor(1));
    const result = await response.json();
    assert.equal(response.status, 200);
    assert.deepEqual(result.data, { transportation: 2, investigation: 2 });
  } finally {
    mock.restore();
  }
});

test('non-admin users cannot access approval counts', async () => {
  const mock = mockFetch(3);
  try {
    const token = await login(envFor(3), mock.calls);
    const before = mock.calls.length;
    const response = await worker.fetch(makeRequest('/api/approvals/counts', {}, token), envFor(3));
    assert.equal(response.status, 403);
    assert.equal(mock.calls.slice(before).some((call) => call.url.pathname !== '/rest/v1/users'), false);
  } finally {
    mock.restore();
  }
});

test('first-login completion uses the authenticated user and updates password profile through RPC', async () => {
  const updatedUser = { ...profile, full_name: 'Updated Name', email: 'updated@example.com', phone: '08111111111', must_reset_password: false };
  const mock = mockFetch(3, [updatedUser], { must_reset_password: true });
  try {
    const token = await login(envFor(3), mock.calls);
    const response = await worker.fetch(makeRequest('/api/auth/complete-profile', {
      user_id: 'another-user',
      role: 1,
      full_name: ' Updated Name ',
      email: ' UPDATED@EXAMPLE.COM ',
      phone: ' 08111111111 ',
      new_password: 'new-secure-password',
    }, token), envFor(3));
    const result = await response.json();
    const rpc = mock.calls.find((call) => call.url.pathname === '/rest/v1/rpc/complete_user_first_login');
    const parameters = JSON.parse(rpc.options.body);
    assert.equal(response.status, 200);
    assert.deepEqual(result.data, updatedUser);
    assert.equal(parameters._user_id, profile.id);
    assert.equal(parameters._full_name, 'Updated Name');
    assert.equal(parameters._email, 'updated@example.com');
    assert.equal(parameters._new_password, 'new-secure-password');
    assert.equal('_user_role' in parameters, false);
  } finally {
    mock.restore();
  }
});

test('registration rejects invalid input before calling the database', async () => {
  const mock = mockFetch(1);
  try {
    const response = await worker.fetch(makeRequest('/api/auth/register', {
      username: 'ab',
      fullName: 'New User',
      password: 'valid-password',
    }), envFor(1));
    const result = await response.json();
    assert.equal(response.status, 400);
    assert.match(result.error, /Username must be/);
    assert.equal(mock.calls.some((call) => call.url.pathname === '/rest/v1/rpc/auth_register'), false);
  } finally {
    mock.restore();
  }
});

test('login rate limit also applies per normalized username', async () => {
  const mock = mockFetch(1);
  try {
    const env = envFor(1);
    const keys = [];
    env.AUTH_USERNAME_LIMITER = { limit: async ({ key }) => { keys.push(key); return { success: false }; } };
    const response = await worker.fetch(makeRequest('/api/auth/login', {
      username: ' EMP001 ',
      password: 'valid-password',
    }), env);
    assert.equal(response.status, 429);
    assert.deepEqual(keys, ['emp001']);
    assert.equal(mock.calls.some((call) => call.url.pathname === '/rest/v1/rpc/auth_login'), false);
  } finally {
    mock.restore();
  }
});

test('password reset requests return the same response for unknown users and email codes only for matching accounts', async () => {
  const responses = [];
  for (const knownUser of [true, false]) {
    const mock = mockFetch(1, [], {}, {
      '/rest/v1/rpc/issue_password_reset': {
        status: 200,
        body: knownUser ? [{ email: 'test@example.com', recipient_name: 'Test User' }] : [],
      },
    });
    try {
      const response = await worker.fetch(makeRequest('/api/auth/password-reset/request', {
        username: 'EMP001',
      }), envFor(1));
      const result = await response.json();
      assert.equal(response.status, 200);
      responses.push(result.data.message);

      const emailCall = mock.calls.find((call) => call.url.href === 'https://password-reset.example.test/hook');
      if (knownUser) {
        const rpc = mock.calls.find((call) => call.url.pathname === '/rest/v1/rpc/issue_password_reset');
        const rpcBody = JSON.parse(rpc.options.body);
        assert.match(rpcBody._code, /^\d{6}$/);
        assert.ok(emailCall);
        assert.deepEqual(JSON.parse(emailCall.options.body), {
          email: 'test@example.com',
          recipient_name: 'Test User',
          code: rpcBody._code,
          expires_in_minutes: 10,
        });
        assert.equal(JSON.stringify(result).includes(rpcBody._code), false);
      } else {
        assert.equal(emailCall, undefined);
      }
    } finally {
      mock.restore();
    }
  }
  assert.equal(responses[0], responses[1]);
});

test('password reset request rate limits before accessing account data', async () => {
  const mock = mockFetch(1);
  try {
    const env = envFor(1);
    env.AUTH_IP_LIMITER = { limit: async () => ({ success: false }) };
    const response = await worker.fetch(makeRequest('/api/auth/password-reset/request', {
      username: 'EMP001',
    }), env);
    assert.equal(response.status, 429);
    assert.equal(mock.calls.some((call) => call.url.pathname === '/rest/v1/rpc/issue_password_reset'), false);
  } finally {
    mock.restore();
  }
});

test('password reset completion accepts a valid code and rejects expired or invalid codes generically', async () => {
  for (const accepted of [true, false]) {
    const mock = mockFetch(1, [], {}, {
      '/rest/v1/rpc/complete_password_reset': { status: 200, body: accepted },
    });
    try {
      const response = await worker.fetch(makeRequest('/api/auth/password-reset/complete', {
        username: 'EMP001',
        code: '012345',
        new_password: 'a-new-valid-password',
      }), envFor(1));
      const result = await response.json();
      const rpc = mock.calls.find((call) => call.url.pathname === '/rest/v1/rpc/complete_password_reset');
      assert.equal(JSON.parse(rpc.options.body)._username, 'EMP001');
      assert.equal(JSON.parse(rpc.options.body)._code, '012345');
      assert.equal(JSON.parse(rpc.options.body)._new_password, 'a-new-valid-password');
      if (accepted) {
        assert.equal(response.status, 200);
        assert.deepEqual(result.data, { success: true });
      } else {
        assert.equal(response.status, 400);
        assert.equal(result.error, 'Kode tidak valid atau sudah kedaluwarsa.');
      }
    } finally {
      mock.restore();
    }
  }
});

test('authenticated data query is proxied and returned in the expected envelope', async () => {
  const mock = mockFetch(1, [{ id: 'car-1', name: 'Zenix' }]);
  try {
    const token = await login(envFor(1), mock.calls);
    const response = await worker.fetch(makeRequest('/api/data/query', { table: 'cars', select: '*', filters: [], single: false }, token), envFor(1));
    const result = await response.json();
    assert.equal(response.status, 200);
    assert.deepEqual(result.data, [{ id: 'car-1', name: 'Zenix' }]);
    assert.equal(mock.calls.some((call) => call.url.pathname === '/rest/v1/cars'), true);
  } finally {
    mock.restore();
  }
});

test('roles 3 and 4 cannot query Inactive cars', async () => {
  for (const role of [3, 4]) {
    const mock = mockFetch(role);
    try {
      const token = await login(envFor(role), mock.calls);
      const response = await worker.fetch(makeRequest('/api/data/query', {
        table: 'cars',
        select: '*',
        filters: [{ column: 'operational_status', operator: 'eq', value: 'inactive' }],
        single: false,
      }, token), envFor(role));
      const query = mock.calls.find((call) => call.url.pathname === '/rest/v1/cars');
      assert.equal(response.status, 200);
      assert.equal(query.url.searchParams.get('operational_status'), 'in.("ready","under_maintenance")');
    } finally {
      mock.restore();
    }
  }
});

test('query projection forwards only the requested rental columns', async () => {
  const mock = mockFetch(3, [{ car_id: 'car-1', status: 'active' }]);
  try {
    const token = await login(envFor(3), mock.calls);
    const response = await worker.fetch(makeRequest('/api/data/query', {
      table: 'rental_records',
      select: 'car_id, status',
      filters: [{ column: 'status', operator: 'in', value: ['active', 'approved', 'overdue'] }],
      single: false,
    }, token), envFor(3));
    const result = await response.json();
    const query = mock.calls.find((call) => call.url.pathname === '/rest/v1/rental_records');
    assert.equal(response.status, 200);
    assert.equal(query.url.searchParams.get('select'), 'car_id,status');
    assert.deepEqual(result.data, [{ car_id: 'car-1', status: 'active' }]);
  } finally {
    mock.restore();
  }
});

test('rental queries for roles 3 and 4 are always scoped to the authenticated user', async () => {
  for (const role of [3, 4]) {
    const mock = mockFetch(role);
    try {
      const token = await login(envFor(role), mock.calls);
      const response = await worker.fetch(makeRequest('/api/data/query', {
        table: 'rental_records',
        filters: [{ column: 'user_id', operator: 'eq', value: 'another-user' }],
        single: false,
      }, token), envFor(role));
      const query = mock.calls.find((call) => call.url.pathname === '/rest/v1/rental_records');
      assert.equal(response.status, 200);
      assert.equal(query.url.searchParams.get('user_id'), `eq.${profile.id}`);
    } finally {
      mock.restore();
    }
  }
});

test('rental availability queries expose only blocking car IDs and statuses', async () => {
  const mock = mockFetch(3);
  try {
    const token = await login(envFor(3), mock.calls);
    const response = await worker.fetch(makeRequest('/api/data/query', {
      table: 'rental_records',
      select: 'car_id, status',
      filters: [{ column: 'status', operator: 'in', value: ['pending'] }],
      single: false,
    }, token), envFor(3));
    const query = mock.calls.find((call) => call.url.pathname === '/rest/v1/rental_records');
    assert.equal(response.status, 200);
    assert.equal(query.url.searchParams.get('select'), 'car_id,status');
    assert.equal(query.url.searchParams.get('status'), 'in.("pending","active","approved","overdue")');
    assert.equal(query.url.searchParams.has('user_id'), false);
  } finally {
    mock.restore();
  }
});

test('rental availability queries expose dates without other users rental details', async () => {
  const rows = [{ car_id: 'car-1', status: 'approved', start_date: '2026-10-20', end_date: '2026-10-22' }];
  const mock = mockFetch(3, rows);
  try {
    const token = await login(envFor(3), mock.calls);
    const response = await worker.fetch(makeRequest('/api/data/query', {
      table: 'rental_records',
      select: 'car_id,status,start_date,end_date',
      filters: [{ column: 'status', operator: 'in', value: ['pending'] }],
      single: false,
    }, token), envFor(3));
    const result = await response.json();
    const query = mock.calls.find((call) => call.url.pathname === '/rest/v1/rental_records');
    assert.equal(response.status, 200);
    assert.equal(query.url.searchParams.get('select'), 'car_id,status,start_date,end_date');
    assert.equal(query.url.searchParams.get('status'), 'in.("pending","active","approved","overdue")');
    assert.equal(query.url.searchParams.has('user_id'), false);
    assert.deepEqual(result.data, rows);
  } finally {
    mock.restore();
  }
});

test('time-aware status queries expose booking times without renter details', async () => {
  const mock = mockFetch(3);
  try {
    const token = await login(envFor(3), mock.calls);
    const rentalResponse = await worker.fetch(makeRequest('/api/data/query', {
      table: 'rental_records',
      select: 'car_id,status,renter_name,start_date,start_time,end_date,end_time',
      filters: [{ column: 'status', operator: 'in', value: ['active'] }],
      single: false,
    }, token), envFor(3));
    const rentalQuery = mock.calls.find((call) => call.url.pathname === '/rest/v1/rental_records');
    assert.equal(rentalResponse.status, 200);
    assert.equal(rentalQuery.url.searchParams.get('select'), 'car_id,status,start_date,start_time,end_date,end_time');
    assert.equal(rentalQuery.url.searchParams.get('status'), 'in.("pending","active","approved","overdue")');

    const investigationResponse = await worker.fetch(makeRequest('/api/data/query', {
      table: 'daily_notes',
      select: 'car_id,status,start_date,start_time,end_date,end_time',
      filters: [{ column: 'status', operator: 'in', value: ['active'] }],
      single: false,
    }, token), envFor(3));
    const investigationQuery = mock.calls.find((call) => call.url.pathname === '/rest/v1/daily_notes');
    assert.equal(investigationResponse.status, 200);
    assert.equal(investigationQuery.url.searchParams.get('select'), 'car_id,status,start_date,start_time,end_date,end_time');
    assert.equal(investigationQuery.url.searchParams.get('status'), 'in.("pending_approval","active")');
  } finally {
    mock.restore();
  }
});

test('car status queries include rentals from other users for roles 3 and 4', async () => {
  for (const role of [3, 4]) {
    const mock = mockFetch(role, [{ car_id: 'zenix-id', status: 'approved', end_date: '2026-11-28', end_time: '17:00' }]);
    try {
      const token = await login(envFor(role), mock.calls);
      const response = await worker.fetch(makeRequest('/api/data/query', {
        table: 'rental_records',
        select: 'car_id,status,renter_name,end_date,end_time',
        filters: [{ column: 'status', operator: 'in', value: ['active', 'approved', 'overdue'] }],
        single: false,
      }, token), envFor(role));
      const query = mock.calls.find((call) => call.url.pathname === '/rest/v1/rental_records');
      assert.equal(response.status, 200);
      assert.equal(query.url.searchParams.get('select'), 'car_id,status,end_date,end_time');
      assert.equal(query.url.searchParams.get('status'), 'in.("pending","active","approved","overdue")');
      assert.equal(query.url.searchParams.has('user_id'), false);
    } finally {
      mock.restore();
    }
  }
});

test('car fuel levels use the latest submitted Transportation or Investigation return itinerary', async () => {
  const carId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const unusedCarId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const rentalId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  const noteId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
  const mock = mockFetch(3, [], {}, {
    '/rest/v1/rental_records': {
      status: 200,
      body: [{ id: rentalId, car_id: carId }],
    },
    '/rest/v1/daily_notes': {
      status: 200,
      body: [{ id: noteId, car_id: carId, status: 'completed', end_fuel: 10, return_confirmed_at: '2026-10-01T00:00:00Z' }],
    },
    '/rest/v1/rental_return_itineraries': {
      status: 200,
      body: [{ rental_id: rentalId, end_fuel: 80, submitted_at: '2026-11-20T00:00:00Z' }],
    },
    '/rest/v1/daily_note_return_itineraries': {
      status: 200,
      body: [{ note_id: noteId, end_fuel: 60, submitted_at: '2026-11-21T00:00:00Z' }],
    },
  });
  try {
    const token = await login(envFor(3), mock.calls);
    const response = await worker.fetch(makeRequest('/api/cars/fuel-levels', {
      car_ids: [carId, unusedCarId],
    }, token), envFor(3));
    const result = await response.json();
    assert.equal(response.status, 200);
    assert.deepEqual(result.data, { [carId]: 60, [unusedCarId]: null });

    const invalidResponse = await worker.fetch(makeRequest('/api/cars/fuel-levels', {
      car_ids: ['not-a-uuid'],
    }, token), envFor(3));
    assert.equal(invalidResponse.status, 400);
    assert.equal(mock.calls.filter((call) => call.url.pathname === '/rest/v1/rental_records').length, 1);
  } finally {
    mock.restore();
  }
});

test('Investigation status queries expose pending and active schedule data to roles 3 and 4', async () => {
  for (const role of [3, 4]) {
    const mock = mockFetch(role, [{
      car_id: 'car-1',
      status: 'active',
      start_date: '2026-11-23',
      start_time: '10:21:00',
      end_date: '2026-11-23',
      end_time: '10:30:00',
    }]);
    try {
      const token = await login(envFor(role), mock.calls);
      const response = await worker.fetch(makeRequest('/api/data/query', {
        table: 'daily_notes',
        select: 'car_id,status,start_date,start_time,end_date,end_time',
        filters: [
          { column: 'car_id', operator: 'in', value: ['car-1'] },
          { column: 'status', operator: 'eq', value: 'completed' },
        ],
        single: false,
      }, token), envFor(role));
      const query = mock.calls.find((call) => call.url.pathname === '/rest/v1/daily_notes');
      assert.equal(response.status, 200);
      assert.equal(query.url.searchParams.get('select'), 'car_id,status,start_date,start_time,end_date,end_time');
      assert.equal(query.url.searchParams.get('status'), 'in.("pending_approval","active")');
      assert.equal(query.url.searchParams.has('created_by'), false);
      assert.equal(query.url.searchParams.has('created_name'), false);
    } finally {
      mock.restore();
    }
  }
});

test('service availability for roles 3 and 4 exposes scheduled and in-progress service dates', async () => {
  for (const role of [3, 4]) {
    const mock = mockFetch(role);
    try {
      const token = await login(envFor(role), mock.calls);
      const response = await worker.fetch(makeRequest('/api/data/query', {
        table: 'service_records',
        select: 'car_id,status,service_date',
        filters: [{ column: 'status', operator: 'in', value: ['completed'] }],
        single: false,
      }, token), envFor(role));
      const query = mock.calls.find((call) => call.url.pathname === '/rest/v1/service_records');
      assert.equal(response.status, 200);
      assert.equal(query.url.searchParams.get('select'), 'car_id,status,service_date');
      assert.equal(query.url.searchParams.get('status'), 'in.("scheduled","in_progress")');
    } finally {
      mock.restore();
    }
  }
});

test('roles 3 and 4 cannot use the service availability projection to read service details', async () => {
  const mock = mockFetch(3);
  try {
    const token = await login(envFor(3), mock.calls);
    const before = mock.calls.length;
    const response = await worker.fetch(makeRequest('/api/data/query', {
      table: 'service_records',
      select: '*',
      filters: [],
      single: false,
    }, token), envFor(3));
    assert.equal(response.status, 403);
    assert.equal(mock.calls.slice(before).some((call) => call.url.pathname === '/rest/v1/service_records'), false);
  } finally {
    mock.restore();
  }
});

test('Investigation history for roles 3 and 4 is scoped to the authenticated creator', async () => {
  const mock = mockFetch(3, [{ id: 'note-1' }]);
  try {
    const token = await login(envFor(3), mock.calls);
    const response = await worker.fetch(makeRequest('/api/data/query', {
      table: 'daily_notes',
      select: '*,cars(name)',
      filters: [{ column: 'created_by', operator: 'eq', value: 'someone-else' }],
      single: false,
    }, token), envFor(3));
    assert.equal(response.status, 200);
    const query = mock.calls.find((call) => call.url.pathname === '/rest/v1/daily_notes');
    assert.equal(query.url.searchParams.get('created_by'), `eq.${profile.id}`);
    assert.equal(query.url.searchParams.get('select'), '*,cars(name)');
  } finally {
    mock.restore();
  }
});

test('rental records cannot be inserted through the generic data endpoint', async () => {
  const mock = mockFetch(3, [{ id: 'rental-1' }]);
  try {
    const token = await login(envFor(3), mock.calls);
    const before = mock.calls.length;
    const response = await worker.fetch(makeRequest('/api/data/insert', {
      table: 'rental_records',
      values: { car_id: 'car-1' },
    }, token), envFor(3));
    assert.equal(response.status, 400);
    assert.match((await response.json()).error, /cycle endpoint/);
    assert.equal(mock.calls.slice(before).some((call) => call.options.method === 'POST' && call.url.pathname === '/rest/v1/rental_records'), false);
  } finally {
    mock.restore();
  }
});

test('rental submission notification endpoint is disabled', async () => {
  const mock = mockFetch(1);
  try {
    const token = await login(envFor(1), mock.calls);
    const response = await worker.fetch(makeRequest('/api/rental-created', {
      namaPemesan: 'Test User',
    }, token), envFor(1));
    assert.equal(response.status, 410);
    assert.match((await response.json()).error, /only after approval/);
    assert.equal(mock.calls.some((call) => call.url.href.startsWith('https://automation.example.test/')), false);
  } finally {
    mock.restore();
  }
});

test('role 2 can send the approval notification and roles 3 and 4 cannot', async () => {
  const roleTwoMock = mockFetch(2);
  try {
    const token = await login(envFor(2), roleTwoMock.calls);
    const response = await worker.fetch(makeRequest('/api/rental-approved', { namaPemesan: 'Test User' }, token), envFor(2));
    assert.equal(response.status, 200);
    assert.equal(roleTwoMock.calls.some((call) => call.url.href === 'https://automation.example.test/hook'), true);
  } finally {
    roleTwoMock.restore();
  }

  for (const role of [3, 4]) {
    const mock = mockFetch(role);
    try {
      const token = await login(envFor(role), mock.calls);
      const before = mock.calls.length;
      const response = await worker.fetch(makeRequest('/api/rental-approved', { namaPemesan: 'Test User' }, token), envFor(role));
      assert.equal(response.status, 403);
      assert.equal(mock.calls.slice(before).some((call) => call.url.href === 'https://automation.example.test/hook'), false);
    } finally {
      mock.restore();
    }
  }
});

test('roles 1 and 2 can create a car without a periodic service date and set it later', async () => {
  const mock = mockFetch(2, [{ id: 'car-1' }]);
  try {
    const token = await login(envFor(2), mock.calls);
    const createResponse = await worker.fetch(makeRequest('/api/data/insert', {
      table: 'cars',
      values: { name: 'Mobil Baru', periodic_service_start_date: null },
      single: true,
    }, token), envFor(2));
    assert.equal(createResponse.status, 200);

    const updateResponse = await worker.fetch(makeRequest('/api/data/update', {
      table: 'cars',
      filters: [{ column: 'id', operator: 'eq', value: 'car-1' }],
      values: { periodic_service_start_date: '2027-01-15' },
      single: true,
    }, token), envFor(2));
    assert.equal(updateResponse.status, 200);

    const mutations = mock.calls.filter((call) => call.url.pathname === '/rest/v1/cars');
    assert.deepEqual(JSON.parse(mutations[0].options.body), {
      name: 'Mobil Baru',
      periodic_service_start_date: null,
    });
    assert.deepEqual(JSON.parse(mutations[1].options.body), {
      periodic_service_start_date: '2027-01-15',
    });
  } finally {
    mock.restore();
  }
});

test('role 2 can confirm vehicle tax with an expected due date', async () => {
  const updatedCar = {
    id: '11111111-1111-4111-8111-111111111111',
    annual_tax_due_date: '2027-11-23',
    annual_tax_confirmed_at: '2026-11-23T00:00:00Z',
  };
  const mock = mockFetch(2, [], {}, {
    '/rest/v1/rpc/confirm_vehicle_tax': { status: 200, body: updatedCar },
  });
  try {
    const token = await login(envFor(2), mock.calls);
    const response = await worker.fetch(makeRequest('/api/cars/confirm-tax', {
      car_id: updatedCar.id,
      tax_type: 'annual',
      expected_due_date: '2026-11-23',
    }, token), envFor(2));
    const result = await response.json();
    const rpc = mock.calls.find((call) => call.url.pathname === '/rest/v1/rpc/confirm_vehicle_tax');
    assert.equal(response.status, 200);
    assert.deepEqual(result.data, updatedCar);
    assert.deepEqual(JSON.parse(rpc.options.body), {
      _car_id: updatedCar.id,
      _tax_type: 'annual',
      _expected_due_date: '2026-11-23',
      _user_role: 2,
    });
  } finally {
    mock.restore();
  }
});

test('roles 3 and 4 cannot confirm vehicle tax', async () => {
  for (const role of [3, 4]) {
    const mock = mockFetch(role);
    try {
      const token = await login(envFor(role), mock.calls);
      const before = mock.calls.length;
      const response = await worker.fetch(makeRequest('/api/cars/confirm-tax', {
        car_id: '11111111-1111-4111-8111-111111111111',
        tax_type: 'plate',
        expected_due_date: '2026-11-23',
      }, token), envFor(role));
      assert.equal(response.status, 403);
      assert.equal(mock.calls.slice(before).some((call) => call.url.pathname === '/rest/v1/rpc/confirm_vehicle_tax'), false);
    } finally {
      mock.restore();
    }
  }
});

test('service record names come from the authenticated creator or confirmer', async () => {
  const mock = mockFetch(2, [{ id: 'service-1', created_name: 'Test User' }]);
  try {
    const token = await login(envFor(2), mock.calls);
    const createResponse = await worker.fetch(makeRequest('/api/data/insert', {
      table: 'service_records',
      values: { car_id: 'car-1', status: 'completed', created_name: 'Spoofed Name' },
      single: true,
    }, token), envFor(2));
    assert.equal(createResponse.status, 200);

    const confirmResponse = await worker.fetch(makeRequest('/api/data/update', {
      table: 'service_records',
      filters: [{ column: 'id', operator: 'eq', value: 'service-1' }],
      values: { status: 'completed', created_name: 'Spoofed Name' },
      single: true,
    }, token), envFor(2));
    assert.equal(confirmResponse.status, 200);

    const mutations = mock.calls.filter((call) => call.url.pathname === '/rest/v1/service_records');
    assert.deepEqual(JSON.parse(mutations[0].options.body), {
      car_id: 'car-1',
      status: 'completed',
      created_name: 'Test User',
    });
    assert.deepEqual(JSON.parse(mutations[1].options.body), {
      status: 'completed',
      created_name: 'Test User',
    });
  } finally {
    mock.restore();
  }
});

test('daily note creator and return status are controlled by the Worker', async () => {
  const mock = mockFetch(1, [{ id: 'note-1' }]);
  try {
    const token = await login(envFor(1), mock.calls);
    const createResponse = await worker.fetch(makeRequest('/api/data/insert', {
      table: 'daily_notes',
      values: {
        car_id: 'car-1',
        start_km: 500,
        start_fuel: 90,
        end_km: 600,
        end_fuel: 80,
        created_name: 'Spoofed Name',
        status: 'completed',
        return_confirmed_by: 'spoofed-user',
        return_confirmed_at: '2026-01-01T00:00:00Z',
      },
      single: true,
    }, token), envFor(1));
    assert.equal(createResponse.status, 200);

    const updateResponse = await worker.fetch(makeRequest('/api/data/update', {
      table: 'daily_notes',
      filters: [{ column: 'id', operator: 'eq', value: 'note-1' }],
      values: {
        content: 'Updated activity',
        start_km: 500,
        start_fuel: 90,
        end_km: 600,
        end_fuel: 80,
        created_name: 'Spoofed Name',
        status: 'completed',
        return_confirmed_by: 'spoofed-user',
        return_confirmed_at: '2026-01-01T00:00:00Z',
      },
      single: true,
    }, token), envFor(1));
    assert.equal(updateResponse.status, 200);

    const insertCall = mock.calls.find((call) => call.url.pathname === '/rest/v1/daily_notes' && call.options.method === 'POST');
    const updateCall = mock.calls.find((call) => call.url.pathname === '/rest/v1/daily_notes' && call.options.method === 'PATCH');
    assert.deepEqual(JSON.parse(insertCall.options.body), {
      created_by: profile.id,
      car_id: 'car-1',
      created_name: 'Test User',
      status: 'active',
      start_km: null,
      start_fuel: null,
      end_km: null,
      end_fuel: null,
    });
    assert.deepEqual(JSON.parse(updateCall.options.body), { content: 'Updated activity' });
  } finally {
    mock.restore();
  }
});

test('roles 3 and 4 Investigation submissions wait for approval and cannot spoof review fields', async () => {
  for (const role of [3, 4]) {
    const mock = mockFetch(role, [{ id: 'note-1' }], {}, {
      '/rest/v1/rental_records': { status: 200, body: [] },
    });
    try {
      const token = await login(envFor(role), mock.calls);
      const response = await worker.fetch(makeRequest('/api/data/insert', {
        table: 'daily_notes',
        values: {
          car_id: 'car-1',
          created_name: 'Spoofed Name',
          status: 'active',
          reviewed_by: 'spoofed-user',
          reviewed_at: '2026-01-01T00:00:00Z',
        },
        single: true,
      }, token), envFor(role));
      assert.equal(response.status, 200);
      const insert = mock.calls.find((call) => call.url.pathname === '/rest/v1/daily_notes' && call.options.method === 'POST');
      assert.deepEqual(JSON.parse(insert.options.body), {
        created_by: profile.id,
        car_id: 'car-1',
        created_name: 'Test User',
        status: 'pending_approval',
        start_km: null,
        start_fuel: null,
        end_km: null,
        end_fuel: null,
      });
    } finally {
      mock.restore();
    }
  }
});

test('Investigation return itinerary saves initial readings as draft and validates final readings and parts', async () => {
  const rows = {
    daily_notes: [{ id: '11111111-1111-4111-8111-111111111111', created_by: profile.id, status: 'active' }],
  };
  const mock = mockFetch(4, rows);
  try {
    const token = await login(envFor(4), mock.calls);
    const draftResponse = await worker.fetch(makeRequest('/api/daily-notes/return-itinerary', {
      action: 'save',
      note_id: rows.daily_notes[0].id,
      start_km: 12000,
      start_fuel: 80,
      end_km: null,
      end_fuel: null,
      submit: false,
      parts: [],
      damages: [],
    }, token), envFor(4));
    assert.equal(draftResponse.status, 200);
    const draftRpc = mock.calls.find((call) => call.url.pathname === '/rest/v1/rpc/save_daily_note_return_itinerary');
    assert.deepEqual(JSON.parse(draftRpc.options.body), {
      _note_id: rows.daily_notes[0].id,
      _user_id: profile.id,
      _start_km: 12000,
      _start_fuel: 80,
      _end_km: null,
      _end_fuel: null,
      _submit: false,
      _parts: [],
      _damage_reports: [],
    });

    const invalidResponse = await worker.fetch(makeRequest('/api/daily-notes/return-itinerary', {
      action: 'save',
      note_id: rows.daily_notes[0].id,
      start_km: 12000,
      start_fuel: 80,
      end_km: 11999,
      end_fuel: 40,
      submit: true,
      parts: [],
      damages: [],
    }, token), envFor(4));
    assert.equal(invalidResponse.status, 400);

    const invalidDamageResponse = await worker.fetch(makeRequest('/api/daily-notes/return-itinerary', {
      action: 'save',
      note_id: rows.daily_notes[0].id,
      start_km: 12000,
      start_fuel: 80,
      end_km: 12100,
      end_fuel: 40,
      submit: true,
      parts: ['Bumper depan'],
      damages: [{ id: '22222222-2222-4222-8222-222222222222', description: ' ', severity: 'low' }],
    }, token), envFor(4));
    assert.equal(invalidDamageResponse.status, 400);

    const response = await worker.fetch(makeRequest('/api/daily-notes/return-itinerary', {
      action: 'save',
      note_id: rows.daily_notes[0].id,
      start_km: 12000,
      start_fuel: 80,
      end_km: 12100,
      end_fuel: 40,
      submit: true,
      parts: ['Bumper depan'],
      damages: [{
        id: '22222222-2222-4222-8222-222222222222',
        description: 'Baret bumper',
        severity: 'medium',
      }],
    }, token), envFor(4));
    const rpc = mock.calls.filter((call) => call.url.pathname === '/rest/v1/rpc/save_daily_note_return_itinerary').at(-1);
    assert.equal(response.status, 200);
    assert.deepEqual(JSON.parse(rpc.options.body), {
      _note_id: rows.daily_notes[0].id,
      _user_id: profile.id,
      _start_km: 12000,
      _start_fuel: 80,
      _end_km: 12100,
      _end_fuel: 40,
      _submit: true,
      _parts: ['Bumper depan'],
      _damage_reports: [{
        id: '22222222-2222-4222-8222-222222222222',
        description: 'Baret bumper',
        severity: 'medium',
      }],
    });
  } finally {
    mock.restore();
  }
});

test('Investigation return itinerary cannot be edited by another user', async () => {
  const rows = {
    daily_notes: [{ id: '11111111-1111-4111-8111-111111111111', created_by: 'another-user', status: 'active' }],
  };
  const mock = mockFetch(3, rows);
  try {
    const token = await login(envFor(3), mock.calls);
    const response = await worker.fetch(makeRequest('/api/daily-notes/return-itinerary', {
      action: 'save',
      note_id: rows.daily_notes[0].id,
      start_km: 12000,
      start_fuel: 80,
      end_km: 12100,
      end_fuel: 40,
      submit: true,
      parts: ['Bumper depan'],
      damages: [],
    }, token), envFor(3));
    assert.equal(response.status, 403);
    assert.equal(mock.calls.some((call) => call.url.pathname === '/rest/v1/rpc/save_daily_note_return_itinerary'), false);
  } finally {
    mock.restore();
  }
});

test('Transportation owners can save a draft with initial readings without submitting a return', async () => {
  const rentalId = '11111111-1111-4111-8111-111111111111';
  const mock = mockFetch(4, {
    rental_records: [{ id: rentalId, user_id: profile.id, car_id: 'car-1', status: 'active' }],
  });
  try {
    const token = await login(envFor(4), mock.calls);
    const response = await worker.fetch(makeRequest('/api/rentals/return-itinerary', {
      action: 'save',
      rental_id: rentalId,
      start_km: 12000,
      start_fuel: 80,
      end_km: null,
      end_fuel: null,
      submit: false,
      damages: [
        { id: '22222222-2222-4222-8222-222222222222', description: 'Baret pintu kiri', severity: 'low' },
        { id: '33333333-3333-4333-8333-333333333333', description: 'Lampu belakang retak', severity: 'medium' },
      ],
    }, token), envFor(4));
    const rpc = mock.calls.find((call) => call.url.pathname === '/rest/v1/rpc/save_rental_return_itinerary');
    assert.equal(response.status, 200);
    assert.deepEqual(JSON.parse(rpc.options.body), {
      _rental_id: rentalId,
      _user_id: profile.id,
      _start_km: 12000,
      _start_fuel: 80,
      _end_km: null,
      _end_fuel: null,
      _submit: false,
      _damage_reports: [
        { id: '22222222-2222-4222-8222-222222222222', description: 'Baret pintu kiri', severity: 'low' },
        { id: '33333333-3333-4333-8333-333333333333', description: 'Lampu belakang retak', severity: 'medium' },
      ],
    });
  } finally {
    mock.restore();
  }
});

test('completed Transportation itinerary includes readings and the authenticated receiver name', async () => {
  const rentalId = '11111111-1111-4111-8111-111111111111';
  const mock = mockFetch(4, {
    rental_records: [{ id: rentalId, user_id: profile.id, car_id: 'car-1', status: 'completed', return_confirmed_by: profile.id }],
    rental_return_itineraries: [{
      rental_id: rentalId,
      start_km: 12000,
      start_fuel: 80,
      end_km: 12100,
      end_fuel: 60,
      submitted_by: profile.id,
      submitted_at: '2026-11-26T08:00:00Z',
      updated_at: '2026-11-26T08:00:00Z',
    }],
    damages: [],
  });
  try {
    const token = await login(envFor(4), mock.calls);
    const response = await worker.fetch(makeRequest('/api/rentals/return-itinerary', {
      action: 'get',
      rental_id: rentalId,
    }, token), envFor(4));
    const result = await response.json();
    assert.equal(response.status, 200);
    assert.equal(result.data.itinerary.start_km, 12000);
    assert.equal(result.data.itinerary.end_fuel, 60);
    assert.equal(result.data.return_confirmed_by_name, profile.full_name);
  } finally {
    mock.restore();
  }
});

test('Transportation return submission requires complete valid end readings', async () => {
  const rentalId = '11111111-1111-4111-8111-111111111111';
  const mock = mockFetch(3, {
    rental_records: [{ id: rentalId, user_id: profile.id, car_id: 'car-1', status: 'active' }],
  });
  try {
    const token = await login(envFor(3), mock.calls);
    const response = await worker.fetch(makeRequest('/api/rentals/return-itinerary', {
      action: 'save',
      rental_id: rentalId,
      start_km: 12000,
      start_fuel: 80,
      end_km: null,
      end_fuel: null,
      submit: true,
      damages: [],
    }, token), envFor(3));
    assert.equal(response.status, 400);
    assert.equal(mock.calls.some((call) => call.url.pathname === '/rest/v1/rpc/save_rental_return_itinerary'), false);
  } finally {
    mock.restore();
  }
});

test('Transportation return itinerary cannot be edited by a different user', async () => {
  const rentalId = '11111111-1111-4111-8111-111111111111';
  const mock = mockFetch(3, {
    rental_records: [{ id: rentalId, user_id: 'another-user', car_id: 'car-1', status: 'active' }],
  });
  try {
    const token = await login(envFor(3), mock.calls);
    const response = await worker.fetch(makeRequest('/api/rentals/return-itinerary', {
      action: 'save',
      rental_id: rentalId,
      start_km: 12000,
      start_fuel: 80,
      end_km: null,
      end_fuel: null,
      submit: false,
      damages: [],
    }, token), envFor(3));
    assert.equal(response.status, 403);
    assert.equal(mock.calls.some((call) => call.url.pathname === '/rest/v1/rpc/save_rental_return_itinerary'), false);
  } finally {
    mock.restore();
  }
});

test('roles 3 and 4 cannot submit Investigation while a Transportation cycle is open', async () => {
  const mock = mockFetch(3, [], {}, {
    '/rest/v1/rental_records': { status: 200, body: [{ id: 'open-rental' }] },
  });
  try {
    const token = await login(envFor(3), mock.calls);
    const response = await worker.fetch(makeRequest('/api/data/insert', {
      table: 'daily_notes',
      values: { car_id: 'car-1', section: 'Ops' },
      single: true,
    }, token), envFor(3));
    assert.equal(response.status, 409);
    assert.match((await response.json()).error, /Siklus Transportation masih berjalan/);
    assert.equal(mock.calls.some((call) => call.url.pathname === '/rest/v1/daily_notes' && call.options.method === 'POST'), false);
    const rentalCheck = mock.calls.find((call) => call.url.pathname === '/rest/v1/rental_records');
    assert.equal(rentalCheck.url.searchParams.get('user_id'), `eq.${profile.id}`);
    assert.equal(rentalCheck.url.searchParams.get('status'), 'in.(pending,approved,active,overdue)');
  } finally {
    mock.restore();
  }
});

test('roles 1 and 2 can approve or reject Investigation submissions', async () => {
  const noteId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  for (const role of [1, 2]) {
    const mock = mockFetch(role, [], {}, {
      '/rest/v1/rpc/review_daily_note': {
        status: 200,
        body: {
          id: 'note-1',
          car_id: 'car-1',
          created_by: profile.id,
          start_date: '2026-11-20',
          end_date: '2026-11-22',
          content: 'Trial',
          status: 'active',
        },
      },
      '/rest/v1/cars': {
        status: 200,
        body: [{ id: 'car-1', name: 'Avanza', plate_number: 'B 1234 ABC' }],
      },
    });
    try {
      const token = await login(envFor(role), mock.calls);
      const response = await worker.fetch(makeRequest('/api/daily-notes/review', {
        note_id: noteId,
        decision: 'approved',
      }, token), envFor(role));
      assert.equal(response.status, 200);
      const call = mock.calls.find((item) => item.url.pathname === '/rest/v1/rpc/review_daily_note');
      assert.deepEqual(JSON.parse(call.options.body), {
        _note_id: noteId,
        _reviewed_by: profile.id,
        _user_role: role,
        _decision: 'approved',
        _rejection_comment: null,
      });
      const webhook = mock.calls.find((item) => item.url.href === 'https://investigation.example.test/hook');
      assert.ok(webhook);
      assert.equal(webhook.options.method, 'POST');
      assert.deepEqual(JSON.parse(webhook.options.body), {
        namaPemesan: profile.full_name,
        emailpemesan: profile.email,
        nomorTelepon: profile.phone,
        jenisKendaraan: 'Avanza',
        platNomor: 'B 1234 ABC',
        tanggalMulaiInvestigation: '2026-11-20',
        tanggalSelesaiInvestigation: '2026-11-22',
        jumlahHariInestigation: 2,
        Aktivitas: 'Trial',
      });
    } finally {
      mock.restore();
    }
  }
});

test('Investigation rejection enforces and persists a trimmed comment of up to 500 characters', async () => {
  const noteId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const mock = mockFetch(2, [], {}, {
    '/rest/v1/rpc/review_daily_note': {
      status: 200,
      body: { id: noteId, status: 'rejected', rejection_comment: 'Tidak ada jadwal unit.' },
    },
  });
  try {
    const token = await login(envFor(2), mock.calls);
    const response = await worker.fetch(makeRequest('/api/daily-notes/review', {
      note_id: noteId,
      decision: 'rejected',
      rejection_comment: '  Tidak ada jadwal unit.  ',
    }, token), envFor(2));
    const result = await response.json();
    const rpc = mock.calls.find((call) => call.url.pathname === '/rest/v1/rpc/review_daily_note');
    assert.equal(response.status, 200);
    assert.equal(result.data.rejection_comment, 'Tidak ada jadwal unit.');
    assert.equal(JSON.parse(rpc.options.body)._rejection_comment, 'Tidak ada jadwal unit.');

    const maxLengthResponse = await worker.fetch(makeRequest('/api/daily-notes/review', {
      note_id: noteId,
      decision: 'rejected',
      rejection_comment: 'x'.repeat(500),
    }, token), envFor(2));
    assert.equal(maxLengthResponse.status, 200);
    const maxLengthRpc = mock.calls.filter((call) => call.url.pathname === '/rest/v1/rpc/review_daily_note')[1];
    assert.equal(JSON.parse(maxLengthRpc.options.body)._rejection_comment.length, 500);

    const missingCommentResponse = await worker.fetch(makeRequest('/api/daily-notes/review', {
      note_id: noteId,
      decision: 'rejected',
      rejection_comment: '   ',
    }, token), envFor(2));
    assert.equal(missingCommentResponse.status, 400);
    const tooLongResponse = await worker.fetch(makeRequest('/api/daily-notes/review', {
      note_id: noteId,
      decision: 'rejected',
      rejection_comment: 'x'.repeat(501),
    }, token), envFor(2));
    assert.equal(tooLongResponse.status, 400);
    assert.equal(mock.calls.filter((call) => call.url.pathname === '/rest/v1/rpc/review_daily_note').length, 2);
  } finally {
    mock.restore();
  }
});

test('approved Investigation with an outside trial uses only the Transportation webhook payload', async () => {
  const mock = mockFetch(2, [], {}, {
    '/rest/v1/rpc/review_daily_note': {
      status: 200,
      body: {
        id: 'note-1',
        car_id: 'car-1',
        created_by: profile.id,
        start_date: '2026-11-20',
        end_date: '2026-11-22',
        content: 'Trial',
        need_trial_outside: true,
        status: 'active',
      },
    },
    '/rest/v1/cars': {
      status: 200,
      body: [{ id: 'car-1', name: 'Avanza', plate_number: 'B 1234 ABC' }],
    },
  });
  try {
    const token = await login(envFor(2), mock.calls);
    const response = await worker.fetch(makeRequest('/api/daily-notes/review', {
      note_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      decision: 'approved',
    }, token), envFor(2));
    assert.equal(response.status, 200);
    const rentalWebhook = mock.calls.find((call) => call.url.href === 'https://automation.example.test/hook');
    assert.ok(rentalWebhook);
    assert.deepEqual(JSON.parse(rentalWebhook.options.body), {
      namaPemesan: profile.full_name,
      emailPemesan: profile.email,
      nomorTelepon: profile.phone,
      jenisKendaraan: 'Avanza',
      platNomor: 'B 1234 ABC',
      tanggalMulaiSewa: '2026-11-20',
      tanggalSelesaiSewa: '2026-11-22',
      jumlahHariSewa: 2,
    });
    assert.equal(mock.calls.some((call) => call.url.href === 'https://investigation.example.test/hook'), false);
  } finally {
    mock.restore();
  }
});

test('daily note return confirmation uses the authenticated admin identity', async () => {
  const mock = mockFetch(2, [{ id: 'note-1', status: 'completed' }]);
  try {
    const token = await login(envFor(2), mock.calls);
    const response = await worker.fetch(makeRequest('/api/daily-notes/confirm-return', {
      note_id: '11111111-1111-4111-8111-111111111111',
      user_role: 1,
      confirmed_by: 'spoofed-user',
    }, token), envFor(2));
    const rpc = mock.calls.find((call) => call.url.pathname === '/rest/v1/rpc/confirm_daily_note_return');
    assert.equal(response.status, 200);
    assert.deepEqual(JSON.parse(rpc.options.body), {
      _note_id: '11111111-1111-4111-8111-111111111111',
      _confirmed_by: profile.id,
      _user_role: 2,
    });
  } finally {
    mock.restore();
  }
});

test('daily note return confirmation returns the database itinerary requirement', async () => {
  const mock = mockFetch(1, [], {}, {
    '/rest/v1/rpc/confirm_daily_note_return': {
      status: 409,
      body: { message: 'Itinerary pengembalian Investigation belum dikirim.' },
    },
  });
  try {
    const token = await login(envFor(1), mock.calls);
    const response = await worker.fetch(makeRequest('/api/daily-notes/confirm-return', {
      note_id: '11111111-1111-4111-8111-111111111111',
    }, token), envFor(1));
    const result = await response.json();
    assert.equal(response.status, 409);
    assert.equal(result.error, 'Itinerary pengembalian Investigation belum dikirim.');
  } finally {
    mock.restore();
  }
});

test('dashboard history maps service, rental, and daily note fields into table rows', async () => {
  const rows = {
    cars: [{ id: 'car-1', name: 'Unit A', brand: 'Brand', model: 'Model', year: 2022, plate_number: 'B 1234' }],
    rental_records: [{ id: 'rental-1', car_id: 'car-1', user_id: profile.id, start_date: '2026-10-22', end_date: '2026-10-23', purpose: 'Business trip', status: 'completed', notes: 'Returned safely', total_cost: 100 }],
    service_records: [{ id: 'service-1', car_id: 'car-1', service_date: '2026-10-21', service_type: 'Oil change', description: 'Completed at shop', status: 'completed', created_name: 'Service User', cost: 50 }],
    daily_notes: [{ id: 'note-1', car_id: 'car-1', note_date: '2026-10-20', start_date: '2026-10-20', end_date: '2026-10-20', content: 'Fuel inspection', detail: 'Fuel gauge check', status: 'completed', created_name: 'Investigation User' }],
    vehicle_inspections: [],
    damages: [],
    completeness_items: [],
    users: [{ id: profile.id, full_name: 'Rental User' }],
  };
  const mock = mockFetch(1, rows);
  try {
    const token = await login(envFor(1), mock.calls);
    const response = await worker.fetch(new Request('https://garaciku.example.test/api/dashboard', {
      headers: { Authorization: `Bearer ${token}` },
    }), envFor(1));
    const result = await response.json();
    assert.equal(response.status, 200);
    assert.deepEqual(result.histories.filter((history) => ['service-1', 'rental-1', 'note-1'].includes(history.id)), [
      { id: 'rental-1', type: 'rental', date: '2026-10-22', unit_id: 'car-1', activity: 'Business trip', detail: 'Returned safely', user: 'Rental User', status: 'completed' },
      { id: 'service-1', type: 'service', date: '2026-10-21', unit_id: 'car-1', activity: 'Oil change', detail: 'Completed at shop', user: 'Service User', status: 'completed' },
      { id: 'note-1', type: 'transport', date: '2026-10-20', unit_id: 'car-1', activity: 'Fuel inspection', detail: 'Fuel gauge check', user: 'Investigation User', status: 'completed' },
    ]);
    assert.equal(mock.calls.find((call) => call.url.pathname === '/rest/v1/rental_records').url.searchParams.get('select'), 'id,car_id,user_id,renter_name,start_date,end_date,purpose,status,notes,total_cost,created_at');
  } finally {
    mock.restore();
  }
});

test('rental cycle creation uses the authenticated role and user for the selected car', async () => {
  const rentalRows = [{ id: 'rental-1', cycle_id: 'cycle-1' }];
  const mock = mockFetch(3, rentalRows);
  try {
    const token = await login(envFor(3), mock.calls);
    const response = await worker.fetch(makeRequest('/api/rentals/create-cycle', {
      car_ids: ['11111111-1111-4111-8111-111111111111'],
      user_id: 'another-user',
      user_role: 1,
      renter_name: 'Spoofed Name',
      renter_email: 'spoofed@example.com',
      renter_phone: '08999999999',
      start_date: '2026-10-22',
      start_time: '09:00',
      end_date: '2026-10-24',
      end_time: '17:00',
      purpose: ' Dinas ',
      notes: ' Catatan ',
    }, token), envFor(3));
    const result = await response.json();
    const rpc = mock.calls.find((call) => call.url.pathname === '/rest/v1/rpc/create_rental_cycle');
    const parameters = JSON.parse(rpc.options.body);
    assert.equal(response.status, 201);
    assert.deepEqual(result.data, rentalRows);
    assert.equal(rpc.options.headers.apikey, 'test-service-role-key');
    assert.equal(parameters._user_id, profile.id);
    assert.equal(parameters._user_role, 3);
    assert.deepEqual(parameters._car_ids, ['11111111-1111-4111-8111-111111111111']);
    assert.equal(parameters._renter_name, profile.full_name);
    assert.equal(parameters._renter_email, 'test@example.com');
    assert.equal(parameters._renter_phone, '08123456789');
    assert.equal(parameters._start_date, '2026-10-22');
    assert.equal(parameters._start_time, '09:00');
    assert.equal(parameters._end_date, '2026-10-24');
    assert.equal(parameters._end_time, '17:00');
  } finally {
    mock.restore();
  }
});

test('rental cycle creation rejects requests with multiple cars before database access', async () => {
  const mock = mockFetch(3);
  try {
    const token = await login(envFor(3), mock.calls);
    const callsBeforeCreate = mock.calls.length;
    const response = await worker.fetch(makeRequest('/api/rentals/create-cycle', {
      car_ids: ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222'],
      start_date: '2026-10-22',
      start_time: '09:00',
      end_date: '2026-10-24',
      end_time: '17:00',
      purpose: 'Business trip',
      notes: '',
    }, token), envFor(3));
    const result = await response.json();
    assert.equal(response.status, 400);
    assert.equal(result.error, 'Data siklus peminjaman tidak valid.');
    assert.equal(mock.calls.slice(callsBeforeCreate).some((call) => call.url.pathname === '/rest/v1/rpc/create_rental_cycle'), false);
  } finally {
    mock.restore();
  }
});

test('rental cycle creation allows role 2 to create an independent cycle', async () => {
  const mock = mockFetch(2, [{ id: 'rental-1', cycle_id: 'cycle-2' }]);
  try {
    const token = await login(envFor(2), mock.calls);
    const response = await worker.fetch(makeRequest('/api/rentals/create-cycle', {
      car_ids: ['11111111-1111-4111-8111-111111111111'],
      renter_name: 'Admin',
      renter_email: 'admin@example.com',
      renter_phone: '08001234567',
      start_date: '2026-10-22',
      start_time: '00:00',
      end_date: null,
      end_time: null,
      purpose: '',
      notes: '',
    }, token), envFor(2));
    const rpc = mock.calls.find((call) => call.url.pathname === '/rest/v1/rpc/create_rental_cycle');
    assert.equal(response.status, 201);
    assert.equal(JSON.parse(rpc.options.body)._user_role, 2);
    assert.equal(JSON.parse(rpc.options.body)._end_date, null);
  } finally {
    mock.restore();
  }
});

test('Transportation submission sends the admin Power Automate payload after creation', async () => {
  const rentalRows = [{
    id: 'rental-1',
    car_id: '11111111-1111-4111-8111-111111111111',
    status: 'pending',
  }];
  const mock = mockFetch(3, rentalRows, {}, {
    '/rest/v1/cars': {
      status: 200,
      body: [{ id: rentalRows[0].car_id, name: 'Toyota Avanza', plate_number: 'B 1234 ABC' }],
    },
  });
  try {
    const token = await login(envFor(3), mock.calls);
    const response = await worker.fetch(makeRequest('/api/rentals/create-cycle', {
      car_ids: [rentalRows[0].car_id],
      start_date: '2026-11-30',
      start_time: '09:00',
      end_date: '2026-11-30',
      end_time: '17:00',
      purpose: 'Dinas operasional',
      notes: '',
    }, token), envFor(3));
    const result = await response.json();
    const webhook = mock.calls.find((call) => call.url.href === 'https://admin-approval.example.test/hook');
    assert.equal(response.status, 201);
    assert.equal(result.notificationError, undefined);
    assert.ok(webhook);
    assert.deepEqual(JSON.parse(webhook.options.body), {
      jenis_peminjaman: 'Transportation',
      nama_pemohon: profile.full_name,
      kendaraan: 'Toyota Avanza - B 1234 ABC',
      tanggal_pinjam: '2026-11-30T02:00:00.000Z',
      estimasi_pengembalian: '2026-11-30T10:00:00.000Z',
      tujuan: 'Dinas operasional',
    });
  } finally {
    mock.restore();
  }
});

test('Investigation submission reports webhook failure without failing the saved request', async () => {
  const note = {
    id: 'note-1',
    car_id: '11111111-1111-4111-8111-111111111111',
    created_name: profile.full_name,
    status: 'pending_approval',
    start_date: '2026-11-30',
    start_time: '10:00',
    end_date: '2026-11-30',
    end_time: '12:00',
    content: 'Pengecekan unit',
  };
  const mock = mockFetch(3, {
    rental_records: [],
  }, {}, {
    '/rest/v1/daily_notes': { status: 201, body: [note] },
    '/rest/v1/cars': {
      status: 200,
      body: [{ id: note.car_id, name: 'Toyota Avanza', plate_number: 'B 1234 ABC' }],
    },
    '/hook': { status: 500, body: { message: 'Flow unavailable' } },
  });
  try {
    const token = await login(envFor(3), mock.calls);
    const response = await worker.fetch(makeRequest('/api/data/insert', {
      table: 'daily_notes',
      single: true,
      values: {
        car_id: note.car_id,
        section: 'Operasional',
        start_date: note.start_date,
        start_time: note.start_time,
        end_date: note.end_date,
        end_time: note.end_time,
        content: note.content,
      },
    }, token), envFor(3));
    const result = await response.json();
    const webhook = mock.calls.find((call) => call.url.href === 'https://admin-approval.example.test/hook');
    assert.equal(response.status, 200);
    assert.equal(result.data.id, note.id);
    assert.match(result.notificationError, /status 500/);
    assert.ok(webhook);
    assert.deepEqual(JSON.parse(webhook.options.body), {
      jenis_peminjaman: 'Investigation',
      nama_pemohon: profile.full_name,
      kendaraan: 'Toyota Avanza - B 1234 ABC',
      tanggal_pinjam: '2026-11-30T03:00:00.000Z',
      estimasi_pengembalian: '2026-11-30T05:00:00.000Z',
      tujuan: 'Pengecekan unit',
    });
  } finally {
    mock.restore();
  }
});

test('rental cycle cross-table conflicts return conflict status', async () => {
  const mock = mockFetch(2, [], {}, {
    '/rest/v1/rpc/create_rental_cycle': {
      status: 400,
      body: { message: 'Unit memiliki jadwal Service pada rentang tanggal tersebut.' },
    },
  });
  try {
    const token = await login(envFor(2), mock.calls);
    const response = await worker.fetch(makeRequest('/api/rentals/create-cycle', {
      car_ids: ['11111111-1111-4111-8111-111111111111'],
      start_date: '2026-10-22',
      start_time: '09:00',
      end_date: '2026-10-23',
      end_time: '17:00',
      purpose: 'Business trip',
      notes: '',
    }, token), envFor(2));
    const result = await response.json();
    assert.equal(response.status, 409);
    assert.match(result.error, /jadwal Service/);
  } finally {
    mock.restore();
  }
});

test('Inactive unit conflicts return conflict status for rental cycles', async () => {
  const mock = mockFetch(2, [], {}, {
    '/rest/v1/rpc/create_rental_cycle': {
      status: 400,
      body: { message: 'Unit berstatus Inactive dan tidak dapat digunakan.' },
    },
  });
  try {
    const token = await login(envFor(2), mock.calls);
    const response = await worker.fetch(makeRequest('/api/rentals/create-cycle', {
      car_ids: ['11111111-1111-4111-8111-111111111111'],
      start_date: '2026-10-22',
      start_time: '09:00',
      end_date: '2026-10-23',
      end_time: '17:00',
      purpose: 'Business trip',
      notes: '',
    }, token), envFor(2));
    const result = await response.json();
    assert.equal(response.status, 409);
    assert.match(result.error, /Inactive/);
  } finally {
    mock.restore();
  }
});

test('Investigation schedule conflicts return conflict status', async () => {
  const mock = mockFetch(1, [], {}, {
    '/rest/v1/daily_notes': {
      status: 400,
      body: { message: 'Unit sedang digunakan untuk Investigation pada rentang tanggal tersebut.' },
    },
  });
  try {
    const token = await login(envFor(1), mock.calls);
    const response = await worker.fetch(makeRequest('/api/data/insert', {
      table: 'daily_notes',
      values: {
        car_id: '11111111-1111-4111-8111-111111111111',
        start_date: '2026-10-22',
        end_date: '2026-10-23',
        content: 'Investigation',
      },
      single: true,
    }, token), envFor(1));
    const result = await response.json();
    assert.equal(response.status, 409);
    assert.match(result.error, /Investigation/);
  } finally {
    mock.restore();
  }
});

test('role 2 can confirm a returned unit through the dedicated endpoint', async () => {
  const rental = { id: 'rental-1', status: 'completed', return_confirmed_by: profile.id };
  const mock = mockFetch(2, rental);
  try {
    const token = await login(envFor(2), mock.calls);
    const response = await worker.fetch(makeRequest('/api/rentals/confirm-return', {
      rental_id: '11111111-1111-4111-8111-111111111111',
    }, token), envFor(2));
    const result = await response.json();
    const rpc = mock.calls.find((call) => call.url.pathname === '/rest/v1/rpc/confirm_rental_return');
    const parameters = JSON.parse(rpc.options.body);
    assert.equal(response.status, 200);
    assert.deepEqual(result.data, rental);
    assert.equal(parameters._confirmed_by, profile.id);
    assert.equal(parameters._user_role, 2);
  } finally {
    mock.restore();
  }
});

test('roles 3 and 4 cannot confirm returned units', async () => {
  for (const role of [3, 4]) {
    const mock = mockFetch(role);
    try {
      const token = await login(envFor(role), mock.calls);
      const before = mock.calls.length;
      const response = await worker.fetch(makeRequest('/api/rentals/confirm-return', {
        rental_id: '11111111-1111-4111-8111-111111111111',
      }, token), envFor(role));
      assert.equal(response.status, 403);
      assert.equal(mock.calls.slice(before).some((call) => call.url.pathname === '/rest/v1/rpc/confirm_rental_return'), false);
    } finally {
      mock.restore();
    }
  }
});

test('roles 1 and 2 can approve a rental cycle unit through the dedicated endpoint', async () => {
  for (const role of [1, 2]) {
    const mock = mockFetch(role, { id: 'rental-1', status: 'approved', car_id: '11111111-1111-4111-8111-111111111111' });
    try {
      const token = await login(envFor(role), mock.calls);
      const response = await worker.fetch(makeRequest('/api/rentals/approve-unit', {
        rental_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        car_id: '11111111-1111-4111-8111-111111111111',
        approved_by: 'another-user',
      }, token), envFor(role));
      const result = await response.json();
      const rpc = mock.calls.find((call) => call.url.pathname === '/rest/v1/rpc/approve_rental_cycle_unit');
      const parameters = JSON.parse(rpc.options.body);
      assert.equal(response.status, 200);
      assert.equal(result.data.status, 'approved');
      assert.equal(parameters._approved_by, profile.id);
      assert.equal(parameters._user_role, role);
    } finally {
      mock.restore();
    }
  }
});

test('roles 1 and 2 can reject a rental cycle unit through the dedicated endpoint', async () => {
  for (const role of [1, 2]) {
    const mock = mockFetch(role, { id: 'rental-1', status: 'rejected', rejection_comment: 'Jadwal tidak tersedia.' });
    try {
      const token = await login(envFor(role), mock.calls);
      const response = await worker.fetch(makeRequest('/api/rentals/reject-unit', {
        rental_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        rejection_comment: ' Jadwal tidak tersedia. ',
      }, token), envFor(role));
      const result = await response.json();
      const rpc = mock.calls.find((call) => call.url.pathname === '/rest/v1/rpc/reject_rental_cycle_unit');
      const parameters = JSON.parse(rpc.options.body);
      assert.equal(response.status, 200);
      assert.equal(result.data.status, 'rejected');
      assert.equal(parameters._rejected_by, profile.id);
      assert.equal(parameters._user_role, role);
      assert.equal(parameters._rejection_comment, 'Jadwal tidak tersedia.');
    } finally {
      mock.restore();
    }
  }
});

test('Transportation rejection enforces the 500-character comment limit before calling the database', async () => {
  const mock = mockFetch(1);
  try {
    const token = await login(envFor(1), mock.calls);
    const maxLengthResponse = await worker.fetch(makeRequest('/api/rentals/reject-unit', {
      rental_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      rejection_comment: 'x'.repeat(500),
    }, token), envFor(1));
    assert.equal(maxLengthResponse.status, 200);
    const rpcCalls = mock.calls.filter((call) => call.url.pathname === '/rest/v1/rpc/reject_rental_cycle_unit');
    assert.equal(JSON.parse(rpcCalls[0].options.body)._rejection_comment.length, 500);

    const response = await worker.fetch(makeRequest('/api/rentals/reject-unit', {
      rental_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      rejection_comment: '   ',
    }, token), envFor(1));
    assert.equal(response.status, 400);
    assert.match((await response.json()).error, /alasan penolakan/i);
    const tooLongResponse = await worker.fetch(makeRequest('/api/rentals/reject-unit', {
      rental_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      rejection_comment: 'x'.repeat(501),
    }, token), envFor(1));
    assert.equal(tooLongResponse.status, 400);
    assert.equal(mock.calls.filter((call) => call.url.pathname === '/rest/v1/rpc/reject_rental_cycle_unit').length, 1);
  } finally {
    mock.restore();
  }
});

test('roles 3 and 4 cannot approve, reject, or review requests', async () => {
  for (const role of [3, 4]) {
    const mock = mockFetch(role);
    try {
      const token = await login(envFor(role), mock.calls);
      const before = mock.calls.length;
      const approveResponse = await worker.fetch(makeRequest('/api/rentals/approve-unit', {
        rental_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        car_id: '11111111-1111-4111-8111-111111111111',
      }, token), envFor(role));
      const rejectResponse = await worker.fetch(makeRequest('/api/rentals/reject-unit', {
        rental_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      }, token), envFor(role));
      const reviewResponse = await worker.fetch(makeRequest('/api/daily-notes/review', {
        note_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        decision: 'approved',
      }, token), envFor(role));
      assert.equal(approveResponse.status, 403);
      assert.equal(rejectResponse.status, 403);
      assert.equal(reviewResponse.status, 403);
      assert.equal(mock.calls.slice(before).some((call) => call.url.pathname.includes('/rpc/approve_rental_cycle_unit')), false);
      assert.equal(mock.calls.slice(before).some((call) => call.url.pathname.includes('/rpc/reject_rental_cycle_unit')), false);
      assert.equal(mock.calls.slice(before).some((call) => call.url.pathname.includes('/rpc/review_daily_note')), false);
    } finally {
      mock.restore();
    }
  }
});

test('role 3 cannot update daily notes through the Worker', async () => {
  const mock = mockFetch(3);
  try {
    const token = await login(envFor(3), mock.calls);
    const before = mock.calls.length;
    const response = await worker.fetch(makeRequest('/api/data/update', {
      table: 'daily_notes',
      filters: [{ column: 'id', operator: 'eq', value: 'note-1' }],
      values: { content: 'tampered' },
      single: true,
    }, token), envFor(3));
    assert.equal(response.status, 403);
    assert.equal(mock.calls.slice(before).some((call) => call.options.method === 'PATCH'), false);
  } finally {
    mock.restore();
  }
});

test('role 2 can create and delete completeness items', async () => {
  const mock = mockFetch(2, [{ id: 'item-1' }]);
  try {
    const token = await login(envFor(2), mock.calls);
    const createResponse = await worker.fetch(makeRequest('/api/data/insert', {
      table: 'completeness_items',
      values: { car_id: 'car-1', name: 'Spare tire' },
      single: true,
    }, token), envFor(2));
    assert.equal(createResponse.status, 200);

    const deleteResponse = await worker.fetch(makeRequest('/api/data/delete', {
      table: 'completeness_items',
      filters: [{ column: 'id', operator: 'eq', value: 'item-1' }],
    }, token), envFor(2));
    assert.equal(deleteResponse.status, 200);
    assert.equal(mock.calls.some((call) => call.options.method === 'POST' && call.url.pathname === '/rest/v1/completeness_items'), true);
    assert.equal(mock.calls.some((call) => call.options.method === 'DELETE' && call.url.pathname === '/rest/v1/completeness_items'), true);
  } finally {
    mock.restore();
  }
});

test('role 1 can update damage status', async () => {
  const mock = mockFetch(1, [{ id: 'damage-1', status: 'fixed' }]);
  try {
    const token = await login(envFor(1), mock.calls);
    const response = await worker.fetch(makeRequest('/api/data/update', {
      table: 'damages',
      filters: [{ column: 'id', operator: 'eq', value: 'damage-1' }],
      values: { status: 'fixed' },
      single: true,
    }, token), envFor(1));
    assert.equal(response.status, 200);
    assert.equal(mock.calls.some((call) => call.options.method === 'PATCH' && call.url.pathname === '/rest/v1/damages'), true);
  } finally {
    mock.restore();
  }
});

test('role 2 cannot delete damages through the Worker', async () => {
  const mock = mockFetch(2);
  try {
    const token = await login(envFor(2), mock.calls);
    const before = mock.calls.length;
    const response = await worker.fetch(makeRequest('/api/data/delete', {
      table: 'damages',
      filters: [{ column: 'id', operator: 'eq', value: 'damage-1' }],
    }, token), envFor(2));
    assert.equal(response.status, 403);
    assert.equal(mock.calls.slice(before).some((call) => call.options.method === 'DELETE'), false);
  } finally {
    mock.restore();
  }
});

function mockScheduledReminderFetch({ rentalRows, itineraryRows = [], reminderRows = [], claimResult = true }) {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (input, options = {}) => {
    const url = new URL(input);
    calls.push({ url, options });
    if (url.pathname === '/rest/v1/rental_records') return Response.json(rentalRows);
    if (url.pathname === '/rest/v1/rental_return_itineraries') return Response.json(itineraryRows);
    if (url.pathname === '/rest/v1/users') {
      return Response.json([{ id: 'user-1', email: 'account@example.com', full_name: 'Rental User', is_active: true }]);
    }
    if (url.pathname === '/rest/v1/cars') {
      return Response.json([{ id: 'car-1', name: 'Toyota Veloz', plate_number: 'B 2107 URL' }]);
    }
    if (url.pathname === '/rest/v1/rental_delay_reminders') return Response.json(reminderRows);
    if (url.pathname === '/rest/v1/rpc/claim_rental_delay_reminder') return Response.json(claimResult);
    if (url.pathname === '/rest/v1/rpc/complete_rental_delay_reminder') return Response.json(true);
    if (url.href === 'https://delay-reminder.example.test/hook') return new Response(null, { status: 202 });
    throw new Error(`Unexpected scheduled reminder fetch ${url.href}`);
  };
  return { calls, restore: () => { globalThis.fetch = originalFetch; } };
}

function reminderRental(overrides = {}) {
  return {
    id: 'rental-1',
    car_id: 'car-1',
    user_id: 'user-1',
    renter_name: 'Rental User',
    end_date: '2026-12-03',
    end_time: '07:00:00',
    status: 'approved',
    return_confirmed_at: null,
    ...overrides,
  };
}

function scheduledReminderEnv() {
  return { ...envFor(), RENTAL_DELAY_AUTOMATION_URL: 'https://delay-reminder.example.test/hook' };
}

test('rental delay reminder sends immediately once the rental end time passes', async () => {
  const mock = mockScheduledReminderFetch({ rentalRows: [reminderRental()] });
  try {
    await worker.scheduled({ scheduledTime: Date.UTC(2026, 11, 3, 0, 1) }, scheduledReminderEnv());
    const webhook = mock.calls.find((call) => call.url.href === 'https://delay-reminder.example.test/hook');
    assert.ok(webhook);
    const payload = JSON.parse(webhook.options.body);
    assert.equal(payload.email, 'account@example.com');
    assert.equal(payload.recipient_name, 'Rental User');
    assert.equal(payload.rental_id, 'rental-1');
    assert.equal(payload.action_url, `${origin}/approval`);
    assert.equal(payload.reminder_date, '2026-12-03');
    assert.equal(mock.calls.some((call) => call.url.pathname === '/rest/v1/rpc/claim_rental_delay_reminder'), true);
    assert.equal(mock.calls.some((call) => call.url.pathname === '/rest/v1/rpc/complete_rental_delay_reminder'), true);
  } finally {
    mock.restore();
  }
});

test('rental delay reminders stop once a final itinerary has been submitted', async () => {
  const mock = mockScheduledReminderFetch({
    rentalRows: [reminderRental()],
    itineraryRows: [{ rental_id: 'rental-1' }],
  });
  try {
    await worker.scheduled({ scheduledTime: Date.UTC(2026, 11, 3, 3) }, scheduledReminderEnv());
    assert.equal(mock.calls.some((call) => call.url.href === 'https://delay-reminder.example.test/hook'), false);
    assert.equal(mock.calls.some((call) => call.url.pathname === '/rest/v1/users'), false);
  } finally {
    mock.restore();
  }
});

test('rental delay reminder is sent at most once per rental per Jakarta date', async () => {
  const mock = mockScheduledReminderFetch({
    rentalRows: [reminderRental()],
    reminderRows: [{ rental_id: 'rental-1', last_sent_date: '2026-12-03', status: 'sent' }],
  });
  try {
    await worker.scheduled({ scheduledTime: Date.UTC(2026, 11, 3, 10) }, scheduledReminderEnv());
    assert.equal(mock.calls.some((call) => call.url.href === 'https://delay-reminder.example.test/hook'), false);
  } finally {
    mock.restore();
  }
});

test('rental delay follow-up waits until 10am WIB on a weekday', async () => {
  const reminderRows = [{ rental_id: 'rental-1', last_sent_date: '2026-12-02', status: 'sent' }];
  const beforeTen = mockScheduledReminderFetch({ rentalRows: [reminderRental()], reminderRows });
  try {
    await worker.scheduled({ scheduledTime: Date.UTC(2026, 11, 3, 2, 59) }, scheduledReminderEnv());
    assert.equal(beforeTen.calls.some((call) => call.url.href === 'https://delay-reminder.example.test/hook'), false);
  } finally {
    beforeTen.restore();
  }

  const atTen = mockScheduledReminderFetch({ rentalRows: [reminderRental()], reminderRows });
  try {
    await worker.scheduled({ scheduledTime: Date.UTC(2026, 11, 3, 3) }, scheduledReminderEnv());
    assert.equal(atTen.calls.some((call) => call.url.href === 'https://delay-reminder.example.test/hook'), true);
  } finally {
    atTen.restore();
  }
});

test('rental delay reminders do not run on weekends in Jakarta time', async () => {
  const mock = mockScheduledReminderFetch({ rentalRows: [reminderRental()] });
  try {
    await worker.scheduled({ scheduledTime: Date.UTC(2026, 11, 5, 4) }, scheduledReminderEnv());
    assert.equal(mock.calls.length, 0);
  } finally {
    mock.restore();
  }
});

test('role 2 can confirm key handover using the authenticated admin identity', async () => {
  const rental = { id: 'rental-1', status: 'active', key_handed_over_by: profile.id };
  const mock = mockFetch(2, rental, {}, {
    '/rest/v1/rpc/confirm_rental_key_handover': { status: 200, body: rental },
  });
  try {
    const token = await login(envFor(2), mock.calls);
    const response = await worker.fetch(makeRequest('/api/requests/key-handover', {
      request_type: 'transportation',
      request_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    }, token), envFor(2));
    const result = await response.json();
    const rpc = mock.calls.find((call) => call.url.pathname === '/rest/v1/rpc/confirm_rental_key_handover');
    assert.equal(response.status, 200);
    assert.deepEqual(result.data, rental);
    assert.deepEqual(JSON.parse(rpc.options.body), {
      _rental_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      _confirmed_by: profile.id,
      _user_role: 2,
    });
  } finally {
    mock.restore();
  }
});

test('roles 3 and 4 cannot confirm a key handover', async () => {
  for (const role of [3, 4]) {
    const mock = mockFetch(role);
    try {
      const token = await login(envFor(role), mock.calls);
      const before = mock.calls.length;
      const response = await worker.fetch(makeRequest('/api/requests/key-handover', {
        request_type: 'investigation',
        request_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      }, token), envFor(role));
      assert.equal(response.status, 403);
      assert.equal(mock.calls.slice(before).some((call) => call.url.pathname.includes('/rpc/confirm_investigation_key_handover')), false);
    } finally {
      mock.restore();
    }
  }
});

test('request cancellation uses authenticated user and notifies Admin after success', async () => {
  const canceledRequest = {
    id: 'rental-1',
    status: 'cancelled',
    cancellation_reason: 'Jadwal berubah.',
  };
  const mock = mockFetch(3, [], {}, {
    '/rest/v1/rpc/cancel_rental_request': { status: 200, body: canceledRequest },
  });
  try {
    const token = await login(envFor(3), mock.calls);
    const env = { ...envFor(3), REQUEST_CANCELLATION_AUTOMATION_URL: 'https://cancellation.example.test/hook' };
    const response = await worker.fetch(makeRequest('/api/requests/cancel', {
      request_type: 'transportation',
      request_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      user_id: 'spoofed-user-id',
      reason: ' Jadwal berubah. ',
    }, token), env);
    const result = await response.json();
    const rpc = mock.calls.find((call) => call.url.pathname === '/rest/v1/rpc/cancel_rental_request');
    const webhook = mock.calls.find((call) => call.url.href === 'https://cancellation.example.test/hook');
    assert.equal(response.status, 200);
    assert.deepEqual(result.data, canceledRequest);
    assert.deepEqual(JSON.parse(rpc.options.body), {
      _rental_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      _user_id: profile.id,
      _user_role: 3,
      _reason: 'Jadwal berubah.',
    });
    assert.deepEqual(JSON.parse(webhook.options.body), {
      event: 'request_cancelled',
      request_type: 'Transportation',
      request_id: 'rental-1',
      requester_name: profile.full_name,
      requester_email: profile.email,
      reason: 'Jadwal berubah.',
      action_url: `${origin}/approval`,
    });
  } finally {
    mock.restore();
  }
});

test('request cancellation rejects a missing or oversized reason before database access', async () => {
  const mock = mockFetch(3);
  try {
    const token = await login(envFor(3), mock.calls);
    const before = mock.calls.length;
    for (const reason of ['', 'x'.repeat(501)]) {
      const response = await worker.fetch(makeRequest('/api/requests/cancel', {
        request_type: 'investigation',
        request_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        reason,
      }, token), envFor(3));
      assert.equal(response.status, 400);
    }
    assert.equal(mock.calls.slice(before).some((call) => call.url.pathname.includes('/rpc/cancel_')), false);
  } finally {
    mock.restore();
  }
});
