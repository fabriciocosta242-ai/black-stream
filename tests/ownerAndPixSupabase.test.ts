import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { validateSupabaseProjectUrl } from '../src/shared/supabaseUrl.ts';
import { setSupabaseVerifierOverride } from '../src/server/supabaseVerifier.ts';
import { setSupabaseClientOverride } from '../src/lib/supabaseClient.ts';
import {
  completeOAuthCallbackFromUrl,
  loginAccount,
  loginWithGoogle,
  registerAccount,
} from '../src/lib/authClient.ts';
import { DEFAULT_USER_PREFERENCES } from '../src/lib/preferences.ts';
import {
  subscribeSupabaseAuthEvents,
  supabaseFetchCurrentUser,
} from '../src/lib/supabaseData.ts';
import {
  invokeRegisterExclusiveOwnerEdgeFunction,
  setOwnerVerifierOverride,
  verifyOwnerAccess,
  type PixSupabasePersistenceAdapter,
  type SupabasePixDonationRow,
  type SupabasePixSettingsRow,
  type SupabasePixWebhookEventRow,
} from '../src/server/supabaseAdmin.ts';
import type {
  OfficialAnnouncement,
  PixAdminHistoryResponse,
  PixChargePublic,
  PixConfigPublic,
} from '../src/shared/types.ts';

process.env.BLACK_STREAM_SKIP_LISTEN = '1';
const { createAppServer } = await import('../server.ts');

function createInMemoryPixSupabaseAdapter() {
  let settingsRow: SupabasePixSettingsRow | null = null;
  const donations = new Map<string, SupabasePixDonationRow>();
  const webhookEvents = new Map<string, SupabasePixWebhookEventRow>();

  const adapter: PixSupabasePersistenceAdapter = {
    isEnabled() {
      return true;
    },
    async loadSettings() {
      return settingsRow ? structuredClone(settingsRow) : null;
    },
    async saveSettings(row) {
      settingsRow = structuredClone(row);
    },
    async loadDonations(limit = 1000) {
      return Array.from(donations.values())
        .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))
        .slice(0, limit)
        .map((r) => structuredClone(r));
    },
    async upsertDonation(row, options) {
      if (options?.ignoreDuplicates && donations.has(row.id)) {
        return;
      }
      donations.set(row.id, structuredClone(row));
    },
    async loadWebhookEventKeys(limit = 2000) {
      return Array.from(webhookEvents.keys()).slice(0, limit);
    },
    async insertWebhookEvent(row) {
      if (!webhookEvents.has(row.event_key)) {
        webhookEvents.set(row.event_key, structuredClone(row));
      }
    },
  };

  return {
    adapter,
    getSettings: () => settingsRow,
    getDonations: () => Array.from(donations.values()),
    getWebhookEvents: () => Array.from(webhookEvents.values()),
  };
}

test('validateSupabaseProjectUrl accepts only clean root Project URLs and rejects invalid paths', () => {
  const valid1 = validateSupabaseProjectUrl('https://abcdefgh1234.supabase.co');
  assert.equal(valid1.ok, true);
  assert.equal(valid1.normalizedUrl, 'https://abcdefgh1234.supabase.co');

  const valid2 = validateSupabaseProjectUrl('https://abcdefgh1234.supabase.co/');
  assert.equal(valid2.ok, true);
  assert.equal(valid2.normalizedUrl, 'https://abcdefgh1234.supabase.co');

  const invalidCases = [
    '',
    '   ',
    'https://abcdefgh1234.supabase.co/auth/v1',
    'https://abcdefgh1234.supabase.co/rest/v1',
    'https://abcdefgh1234.supabase.co/storage/v1/object',
    'https://supabase.com/dashboard/project/abcdefgh1234',
    'https://abcdefgh1234.supabase.co?apikey=123',
    'https://abcdefgh1234.supabase.co#fragment',
    'http://abcdefgh1234.supabase.co',
    '"https://abcdefgh1234.supabase.co"',
    'https://user:pass@abcdefgh1234.supabase.co',
    'not-a-url',
  ];

  for (const raw of invalidCases) {
    const res = validateSupabaseProjectUrl(raw);
    assert.equal(res.ok, false, `Expected invalid URL to be rejected: ${raw}`);
    assert.equal(res.normalizedUrl, '');
    assert.ok(res.error && res.error.length > 0);
  }
});

test('Exclusive owner enforcement across PIX & Announcements, permanent /api/admin/claim block, and Supabase PIX migration + dual-env persistence', async () => {
  const prevPixEncKey = process.env.PIX_ENCRYPTION_KEY;
  process.env.PIX_ENCRYPTION_KEY = 'test-black-stream-pix-master-key-2026';
  const tempDir1 = fs.mkdtempSync(path.join(os.tmpdir(), 'blackstream-owner-pix-1-'));
  const tempDir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'blackstream-owner-pix-2-'));
  const ownerUuid = crypto.randomUUID();
  const regularUuid = crypto.randomUUID();

  // Seed a legacy pix.json before starting server1 to test backup + non-destructive import
  const legacyChargeId = 'pix_legacy_imported_001';
  fs.writeFileSync(
    path.join(tempDir1, 'pix.json'),
    JSON.stringify(
      {
        version: 1,
        config: {
          enabled: true,
          provider: 'mercadopago',
          environment: 'sandbox',
          projectName: 'BLACK STREAM Legacy',
          recipientLabel: 'Apoio BLACK STREAM',
          minAmountBrl: 5,
          maxAmountBrl: 300,
          updatedAt: Date.now() - 60_000,
        },
        charges: [
          {
            id: legacyChargeId,
            provider: 'mercadopago',
            environment: 'sandbox',
            providerChargeId: 'mp_legacy_999',
            donorUserId: regularUuid,
            amountBrl: 25,
            status: 'paid',
            projectName: 'BLACK STREAM Legacy',
            recipientLabel: 'Apoio BLACK STREAM',
            qrCodeText: '000201LEGACY',
            qrCodeBase64: 'data:image/png;base64,AA==',
            createdAt: Date.now() - 120_000,
            expiresAt: Date.now() - 60_000,
            paidAt: Date.now() - 90_000,
          },
        ],
        processedWebhookKeys: ['mp:legacy:001'],
      },
      null,
      2,
    ),
    'utf8',
  );

  const supabasePixStore = createInMemoryPixSupabaseAdapter();
  const capturedMpRequests: Array<{ url: string; authHeader: string }> = [];
  const originalFetch = globalThis.fetch;

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const urlStr = typeof input === 'string' ? input : input.toString();
    if (urlStr.startsWith('https://api.mercadopago.com/')) {
      const headers = new Headers(init?.headers);
      capturedMpRequests.push({
        url: urlStr,
        authHeader: headers.get('Authorization') || '',
      });

      if (urlStr === 'https://api.mercadopago.com/v1/payments' && init?.method === 'POST') {
        const body = JSON.parse(String(init?.body || '{}')) as { transaction_amount?: number };
        return new Response(
          JSON.stringify({
            id: 55119900,
            status: 'pending',
            point_of_interaction: {
              transaction_data: {
                qr_code: `000201PIX${Number(body.transaction_amount || 10).toFixed(2)}`,
                qr_code_base64: Buffer.from('pix-qr-png').toString('base64'),
              },
            },
          }),
          { status: 201, headers: { 'Content-Type': 'application/json' } },
        );
      }

      return new Response(
        JSON.stringify({ results: [] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    return originalFetch(input, init);
  }) as typeof fetch;

  const OWNER_JWT = 'mock-supabase-owner-jwt-00000001';
  const REGULAR_JWT = 'mock-supabase-regular-jwt-00000002';

  setSupabaseVerifierOverride(async (token) => {
    if (token === OWNER_JWT) {
      return {
        id: ownerUuid,
        email: 'owner@blackstream.test',
        name: 'Proprietario BS',
        username: 'ownerbs',
        emailConfirmed: true,
      };
    }
    if (token === REGULAR_JWT) {
      return {
        id: regularUuid,
        email: 'member@blackstream.test',
        name: 'Usuario Comum',
        username: 'memberbs',
        emailConfirmed: true,
      };
    }
    return null;
  });

  setOwnerVerifierOverride(async (auth) => auth.userId === ownerUuid);

  const server1 = await createAppServer({
    port: 0,
    skipVite: true,
    disableReconcileTimer: true,
    dataDir: tempDir1,
    pixSupabaseAdapter: supabasePixStore.adapter,
  });

  let server2: Awaited<ReturnType<typeof createAppServer>> | null = null;

  try {
    const addr1 = server1.httpServer.address();
    assert.ok(addr1 && typeof addr1 !== 'string');
    const base1 = `http://127.0.0.1:${addr1.port}`;

    // 1. POST /api/admin/claim is permanently blocked (403) for BOTH owner and regular users
    for (const token of [OWNER_JWT, REGULAR_JWT]) {
      const claimRes = await originalFetch(`${base1}/api/admin/claim`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ passcode: 'any-passcode' }),
      });
      assert.equal(claimRes.status, 403);
    }

    // 2. Regular user is blocked (403) on EVERY administrative route (both PIX and Announcements)
    const adminRequests: Array<{ method: string; path: string; body?: unknown }> = [
      { method: 'GET', path: '/api/admin/pix/config' },
      { method: 'PUT', path: '/api/admin/pix/config', body: { enabled: true } },
      { method: 'GET', path: '/api/admin/pix/history' },
      { method: 'GET', path: '/api/admin/announcements' },
      {
        method: 'POST',
        path: '/api/admin/announcements',
        body: { version: '9.9', title: 'Hack', summary: 'Blocked' },
      },
      {
        method: 'PUT',
        path: '/api/admin/announcements/fake-id',
        body: { title: 'Blocked' },
      },
      { method: 'POST', path: '/api/admin/announcements/fake-id/publish', body: {} },
      { method: 'DELETE', path: '/api/admin/announcements/fake-id' },
    ];

    for (const reqSpec of adminRequests) {
      const res = await originalFetch(`${base1}${reqSpec.path}`, {
        method: reqSpec.method,
        headers: {
          Authorization: `Bearer ${REGULAR_JWT}`,
          ...(reqSpec.body ? { 'Content-Type': 'application/json' } : {}),
        },
        body: reqSpec.body ? JSON.stringify(reqSpec.body) : undefined,
      });
      assert.equal(
        res.status,
        403,
        `Regular user must receive 403 on ${reqSpec.method} ${reqSpec.path}, got ${res.status}`,
      );
    }

    // 3. Owner accesses PIX config — triggers automatic backup + non-destructive import from legacy pix.json
    const ownerPixGet = await originalFetch(`${base1}/api/admin/pix/config`, {
      headers: { Authorization: `Bearer ${OWNER_JWT}` },
    });
    assert.equal(ownerPixGet.status, 200);
    const initialPixBody = (await ownerPixGet.json()) as { config: PixConfigPublic };
    assert.equal(initialPixBody.config.projectName, 'BLACK STREAM Legacy');
    assert.equal(initialPixBody.config.persistedInSupabase, true);

    // Confirm legacy pix.json was preserved AND pre-supabase backup was created
    const files1 = fs.readdirSync(tempDir1);
    assert.ok(files1.includes('pix.json'), 'Original pix.json must be preserved');
    assert.ok(
      files1.some((f) => f.startsWith('pix.json.pre-supabase.bak.')),
      `Expected pix.json.pre-supabase.bak.* in ${JSON.stringify(files1)}`,
    );

    // Confirm legacy donation was imported into Supabase adapter
    assert.ok(
      supabasePixStore.getDonations().some((d) => d.id === legacyChargeId && d.amount_brl === 25),
      'Legacy donation must be imported non-destructively into Supabase',
    );

    // 4. Owner saves Sandbox credentials, then switches to Production and saves Production credentials
    const sandboxToken = 'TEST-SANDBOX-TOKEN-1111111111';
    const sandboxSecret = 'whsec_sandbox_secret_111';
    const prodToken = 'APP_USR-PROD-TOKEN-2222222222';
    const prodSecret = 'whsec_prod_secret_222';

    const saveSandboxRes = await originalFetch(`${base1}/api/admin/pix/config`, {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${OWNER_JWT}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        enabled: true,
        provider: 'mercadopago',
        environment: 'sandbox',
        projectName: 'BLACK STREAM',
        recipientLabel: 'Projeto BLACK STREAM',
        minAmountBrl: 2,
        maxAmountBrl: 500,
        accessToken: sandboxToken,
        webhookSecret: sandboxSecret,
      }),
    });
    assert.equal(saveSandboxRes.status, 200);
    const saveSandboxText = await saveSandboxRes.text();
    assert.ok(!saveSandboxText.includes(sandboxToken));
    assert.ok(!saveSandboxText.includes(sandboxSecret));
    assert.ok(!saveSandboxText.includes('ciphertext'));

    const saveProdRes = await originalFetch(`${base1}/api/admin/pix/config`, {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${OWNER_JWT}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        enabled: true,
        provider: 'mercadopago',
        environment: 'production',
        projectName: 'BLACK STREAM',
        recipientLabel: 'Projeto BLACK STREAM',
        minAmountBrl: 2,
        maxAmountBrl: 500,
        accessToken: prodToken,
        webhookSecret: prodSecret,
      }),
    });
    assert.equal(saveProdRes.status, 200);
    const saveProdJson = (await saveProdRes.json()) as { config: PixConfigPublic };
    assert.equal(saveProdJson.config.environment, 'production');
    assert.equal(saveProdJson.config.hasAccessToken, true);
    assert.equal(saveProdJson.config.hasSandboxAccessToken, true);
    assert.equal(saveProdJson.config.hasProductionAccessToken, true);
    assert.equal(saveProdJson.config.hasSandboxWebhookSecret, true);
    assert.equal(saveProdJson.config.hasProductionWebhookSecret, true);

    // Ensure both encrypted envelopes exist independently in Supabase pix_settings
    const persistedSettings = supabasePixStore.getSettings();
    assert.ok(persistedSettings?.sandbox_access_token_enc);
    assert.ok(persistedSettings?.production_access_token_enc);
    assert.ok(persistedSettings?.sandbox_webhook_secret_enc);
    assert.ok(persistedSettings?.production_webhook_secret_enc);
    assert.ok(!JSON.stringify(persistedSettings).includes(sandboxToken));
    assert.ok(!JSON.stringify(persistedSettings).includes(prodToken));

    // Switch back to sandbox WITHOUT resending tokens — both environments stay configured!
    const switchBackRes = await originalFetch(`${base1}/api/admin/pix/config`, {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${OWNER_JWT}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        environment: 'sandbox',
      }),
    });
    assert.equal(switchBackRes.status, 200);
    const switchBackJson = (await switchBackRes.json()) as { config: PixConfigPublic };
    assert.equal(switchBackJson.config.environment, 'sandbox');
    assert.equal(switchBackJson.config.hasSandboxAccessToken, true);
    assert.equal(switchBackJson.config.hasProductionAccessToken, true);

    // Create a PIX charge in sandbox mode -> must hit Mercado Pago Payments API (/v1/payments) with sandboxToken
    const chargeRes = await originalFetch(`${base1}/api/pix/charges`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${REGULAR_JWT}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ amountBrl: 15 }),
    });
    assert.equal(chargeRes.status, 201);
    const chargeJson = (await chargeRes.json()) as { charge: PixChargePublic };
    assert.equal(chargeJson.charge.amountBrl, 15);
    assert.ok(
      capturedMpRequests.some(
        (r) =>
          r.url === 'https://api.mercadopago.com/v1/payments' &&
          r.authHeader === `Bearer ${sandboxToken}`,
      ),
      'PIX charge must use Mercado Pago /v1/payments with active environment token',
    );

    // 5. Owner creates and publishes an Official Announcement
    const createAnnRes = await originalFetch(`${base1}/api/admin/announcements`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${OWNER_JWT}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        version: '3.0',
        title: 'BLACK STREAM 3.0 — Supabase Oficial',
        summary: 'Banco persistente e segurança de proprietário.',
        features: ['Supabase integrado'],
        improvements: ['Credenciais PIX separadas'],
        fixes: ['Proteção exclusiva do proprietário'],
        publishNow: true,
      }),
    });
    assert.equal(createAnnRes.status, 201);
    const createdAnn = (await createAnnRes.json()) as { announcement: OfficialAnnouncement };
    assert.equal(createdAnn.announcement.status, 'published');

    // 6. Simulate server restart on a FRESH empty temp directory backed by the same Supabase adapter
    server2 = await createAppServer({
      port: 0,
      skipVite: true,
      disableReconcileTimer: true,
      dataDir: tempDir2,
      pixSupabaseAdapter: supabasePixStore.adapter,
    });
    const addr2 = server2.httpServer.address();
    assert.ok(addr2 && typeof addr2 !== 'string');
    const base2 = `http://127.0.0.1:${addr2.port}`;

    const restartedCfgRes = await originalFetch(`${base2}/api/admin/pix/config`, {
      headers: { Authorization: `Bearer ${OWNER_JWT}` },
    });
    assert.equal(restartedCfgRes.status, 200);
    const restartedCfg = (await restartedCfgRes.json()) as { config: PixConfigPublic };
    assert.equal(restartedCfg.config.enabled, true);
    assert.equal(restartedCfg.config.environment, 'sandbox');
    assert.equal(restartedCfg.config.hasSandboxAccessToken, true);
    assert.equal(restartedCfg.config.hasProductionAccessToken, true);
    assert.equal(restartedCfg.config.hasSandboxWebhookSecret, true);
    assert.equal(restartedCfg.config.hasProductionWebhookSecret, true);

    const restartedHistoryRes = await originalFetch(`${base2}/api/admin/pix/history`, {
      headers: { Authorization: `Bearer ${OWNER_JWT}` },
    });
    assert.equal(restartedHistoryRes.status, 200);
    const restartedHistory = (await restartedHistoryRes.json()) as PixAdminHistoryResponse;
    assert.equal(restartedHistory.confirmedCount, 1);
    assert.equal(restartedHistory.totalConfirmedBrl, 25);
    assert.ok(restartedHistory.charges.some((c) => c.id === legacyChargeId));
    assert.ok(restartedHistory.charges.some((c) => c.id === chargeJson.charge.id));
  } finally {
    globalThis.fetch = originalFetch;
    if (prevPixEncKey === undefined) delete process.env.PIX_ENCRYPTION_KEY;
    else process.env.PIX_ENCRYPTION_KEY = prevPixEncKey;
    setSupabaseVerifierOverride(null);
    setOwnerVerifierOverride(null);
    await server1.close().catch(() => undefined);
    if (server2) {
      await server2.close().catch(() => undefined);
    }
    fs.rmSync(tempDir1, { recursive: true, force: true });
    fs.rmSync(tempDir2, { recursive: true, force: true });
  }
});

test('POST /api/auth/legacy-migrate-verified links verified Supabase JWT (future Google OAuth) to legacy account without duplication', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'blackstream-oauth-link-'));
  const server = await createAppServer({
    port: 0,
    skipVite: true,
    disableReconcileTimer: true,
    dataDir: tempDir,
  });

  try {
    const addr = server.httpServer.address();
    assert.ok(addr && typeof addr !== 'string');
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    // Create a legacy account with custom preferences
    const regRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'BlackStream',
      },
      body: JSON.stringify({
        name: 'Veterano OAuth',
        email: 'oauth.veteran@blackstream.test',
        password: 'LegacyPassword123',
      }),
    });
    assert.equal(regRes.status, 201);
    const setCookie = regRes.headers.get('set-cookie') || '';
    const cookie = setCookie.split(';')[0];

    // Attempt to elevate role via PUT /api/auth/profile — must be ignored
    const profileRes = await fetch(`${baseUrl}/api/auth/profile`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookie,
        'X-Requested-With': 'BlackStream',
      },
      body: JSON.stringify({
        bio: 'Perfil preservado para Google OAuth',
        role: 'admin',
      }),
    });
    assert.equal(profileRes.status, 200);
    const profileJson = (await profileRes.json()) as {
      user: { role: string; bio: string };
    };
    assert.equal(profileJson.user.role, 'user');
    assert.equal(profileJson.user.bio, 'Perfil preservado para Google OAuth');

    const prefsRes = await fetch(`${baseUrl}/api/preferences`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookie,
        'X-Requested-With': 'BlackStream',
      },
      body: JSON.stringify({
        preferences: {
          accentPreset: 'purple',
          sidebarGlowIntensity: 84,
        },
      }),
    });
    assert.equal(prefsRes.status, 200);

    const UNCONFIRMED_JWT = 'mock-unconfirmed-oauth-jwt-00001';
    const CONFIRMED_JWT = 'mock-confirmed-oauth-jwt-00002';

    setSupabaseVerifierOverride(async (token) => {
      if (token === UNCONFIRMED_JWT) {
        return {
          id: crypto.randomUUID(),
          email: 'oauth.veteran@blackstream.test',
          name: 'Veterano OAuth',
          username: 'veteranooauth',
          emailConfirmed: false,
        };
      }
      if (token === CONFIRMED_JWT) {
        return {
          id: crypto.randomUUID(),
          email: 'oauth.veteran@blackstream.test',
          name: 'Veterano OAuth',
          username: 'veteranooauth',
          emailConfirmed: true,
        };
      }
      return null;
    });

    // Unconfirmed email MUST be rejected (403)
    const unconfirmedRes = await fetch(`${baseUrl}/api/auth/legacy-migrate-verified`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${UNCONFIRMED_JWT}` },
    });
    assert.equal(unconfirmedRes.status, 403);

    // Confirmed email receives the preserved legacy profile & preferences
    const confirmedRes = await fetch(`${baseUrl}/api/auth/legacy-migrate-verified`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${CONFIRMED_JWT}` },
    });
    assert.equal(confirmedRes.status, 200);
    const confirmedBody = (await confirmedRes.json()) as {
      user: {
        legacyUserId: string;
        bio: string;
        preferences: { accentPreset: string; sidebarGlowIntensity: number };
      };
    };
    assert.ok(confirmedBody.user.legacyUserId);
    assert.equal(confirmedBody.user.bio, 'Perfil preservado para Google OAuth');
    assert.equal(confirmedBody.user.preferences.accentPreset, 'purple');
    assert.equal(confirmedBody.user.preferences.sidebarGlowIntensity, 84);
  } finally {
    setSupabaseVerifierOverride(null);
    await server.close().catch(() => undefined);
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('Migrations 001 & 003 enforce owner RLS, backend-only PIX secrets, and zero frontend service-role leaks', () => {
  const sql001 = fs.readFileSync(
    path.resolve('supabase/migrations/001_black_stream_schema.sql'),
    'utf8',
  );
  const sql003 = fs.readFileSync(
    path.resolve('supabase/migrations/003_owner_and_pix_schema.sql'),
    'utf8',
  );

  // Role escalation guard lives exclusively in 001 (003 must NOT redefine or weaken it)
  assert.match(sql001, /before insert or update on public\.profiles/i);
  assert.doesNotMatch(sql003, /create or replace function public\.prevent_profile_role_escalation/i);
  assert.doesNotMatch(sql003, /create trigger trg_profiles_prevent_role_escalation/i);

  // Migration 003 defines app_owner, is_black_stream_owner, service_role-only register_exclusive_owner,
  // pix_settings, pix_donations, pix_webhook_events
  assert.match(sql003, /create table if not exists public\.app_owner/i);
  assert.match(sql003, /create or replace function public\.is_black_stream_owner\(\)/i);
  assert.match(sql003, /revoke all on function public\.is_black_stream_owner\(\) from public, anon;/i);
  assert.match(sql003, /create or replace function public\.register_exclusive_owner\(/i);
  const registerOwnerFnMatch = sql003.match(
    /create or replace function public\.register_exclusive_owner[\s\S]*?\$\$;/i,
  );
  assert.ok(registerOwnerFnMatch, 'Expected register_exclusive_owner in 003');
  assert.doesNotMatch(registerOwnerFnMatch[0], /on conflict\s*\(id\)\s*do update/i);
  assert.match(
    registerOwnerFnMatch[0],
    /insert into public\.app_owner[\s\S]*?on conflict \(id\) do nothing;[\s\S]*?select ao\.owner_user_id[\s\S]*?if not found or existing_owner_id <> target_owner_id then[\s\S]*?update public\.profiles/i,
  );
  assert.match(
    sql003,
    /revoke all on function public\.register_exclusive_owner\(uuid, text\) from public, anon, authenticated;/i,
  );
  assert.match(
    sql003,
    /grant execute on function public\.register_exclusive_owner\(uuid, text\) to service_role;/i,
  );
  assert.match(sql003, /create table if not exists public\.pix_settings/i);
  assert.match(sql003, /sandbox_access_token_enc/i);
  assert.match(sql003, /production_access_token_enc/i);
  assert.match(sql003, /create or replace function public\.get_public_pix_config\(\)/i);
  assert.match(sql003, /create table if not exists public\.pix_donations/i);
  assert.match(sql003, /create table if not exists public\.pix_webhook_events/i);
  assert.match(sql003, /alter table public\.app_owner enable row level security/i);
  assert.match(sql003, /alter table public\.pix_settings enable row level security/i);
  assert.match(sql003, /alter table public\.pix_donations enable row level security/i);
  assert.match(sql003, /alter table public\.pix_webhook_events enable row level security/i);

  // Zero destructive table drops or truncates in either migration
  assert.doesNotMatch(sql001, /\bdrop\s+table\b/i);
  assert.doesNotMatch(sql001, /\btruncate\b/i);
  assert.doesNotMatch(sql003, /\bdrop\s+table\b/i);
  assert.doesNotMatch(sql003, /\btruncate\b/i);

  // Verify prevent_profile_role_escalation uses reliable default-deny JWT role verification
  const roleGuardMatch = sql001.match(
    /create or replace function public\.prevent_profile_role_escalation[\s\S]*?\$\$;/i,
  );
  assert.ok(roleGuardMatch, 'Expected prevent_profile_role_escalation in 001');
  assert.match(roleGuardMatch[0], /auth\.jwt\(\)->>'role'/i);
  assert.match(roleGuardMatch[0], /auth\.role\(\)/i);
  assert.match(roleGuardMatch[0], /jwt_role\s*=\s*'service_role'/i);
  assert.match(roleGuardMatch[0], /session_user\s+in\s*\('postgres',\s*'supabase_admin'\)/i);
  assert.match(roleGuardMatch[0], /if\s+not\s+is_privileged_admin\s+then/i);

  // Verify profiles.privacy CHECK constraint validates all 5 keys and JSON types without discarding unknown keys,
  // and that recovery repairs invalid values fail-closed ('nobody' / false)
  assert.match(sql001, /add constraint profiles_privacy_valid_check check/i);
  assert.doesNotMatch(sql001, /privacy\s*-\s*array\[/i);
  assert.match(sql001, /then jsonb_build_object\('profileVisibility',\s*'nobody'\)/i);
  assert.match(sql001, /then jsonb_build_object\('friendsListVisibility',\s*'nobody'\)/i);
  assert.match(sql001, /then jsonb_build_object\('allowFriendRequests',\s*'nobody'\)/i);
  assert.match(sql001, /then jsonb_build_object\('allowDirectMessages',\s*'nobody'\)/i);
  assert.match(sql001, /then jsonb_build_object\('showActivityStatus',\s*false\)/i);
  assert.match(sql001, /jsonb_typeof\(privacy->'showActivityStatus'\)\s*=\s*'boolean'/i);
  assert.match(sql001, /private\.safe_show_activity_status/i);
  assert.match(sql001, /private\.public_privacy_projection/i);

  // Verify 001 search_public_profiles filters by profileVisibility (everyone / friends+are_friends; never private)
  // and returns minimal privacy projection
  const searchFnMatch = sql001.match(
    /create or replace function public\.search_public_profiles[\s\S]*?\$\$;/i,
  );
  assert.ok(searchFnMatch, 'Expected search_public_profiles in 001');
  assert.match(
    searchFnMatch[0],
    /where auth\.uid\(\) is not null[\s\S]*?private\.safe_profile_visibility\(p\.privacy\)\s*=\s*'everyone'[\s\S]*?private\.safe_profile_visibility\(p\.privacy\)\s*=\s*'friends'[\s\S]*?private\.are_friends\(auth\.uid\(\),\s*p\.id\)/i,
  );
  assert.match(searchFnMatch[0], /private\.public_privacy_projection\(p\.privacy\)\s+as\s+privacy/i);

  // Verify get_public_profiles_by_ids and public_profiles RLS never expose private profiles via friend_requests
  // and return minimal privacy projection for peers
  const getByIdsMatch = sql001.match(
    /create or replace function public\.get_public_profiles_by_ids[\s\S]*?\$\$;/i,
  );
  assert.ok(getByIdsMatch, 'Expected get_public_profiles_by_ids in 001');
  assert.doesNotMatch(getByIdsMatch[0], /from public\.friend_requests/i);
  assert.match(getByIdsMatch[0], /private\.public_privacy_projection\(p\.privacy\)/i);

  const publicProfilesPolicyMatch = sql001.match(
    /create policy "public_profiles_select_authenticated"[\s\S]*?;/i,
  );
  assert.ok(publicProfilesPolicyMatch, 'Expected public_profiles_select_authenticated in 001');
  assert.doesNotMatch(publicProfilesPolicyMatch[0], /from public\.friend_requests/i);

  // Verify internal RLS/Storage helpers live in non-exposed private schema and NOT created in public schema
  assert.match(sql001, /create schema if not exists private;/i);
  assert.doesNotMatch(sql001, /create or replace function public\.can_receive_friend_request/i);
  assert.doesNotMatch(sql001, /create or replace function public\.can_receive_direct_message/i);
  assert.doesNotMatch(sql001, /create or replace function public\.can_view_user_banner/i);
  assert.doesNotMatch(sql001, /create or replace function public\.are_friends/i);
  assert.match(sql001, /drop function if exists public\.can_receive_friend_request\(uuid\);/i);
  assert.match(sql001, /drop function if exists public\.can_receive_direct_message\(uuid, uuid\);/i);
  assert.match(sql001, /drop function if exists public\.can_view_user_banner\(text\);/i);
  assert.match(sql001, /drop function if exists public\.are_friends\(uuid, uuid\);/i);

  // Verify ALL trigger functions revoke EXECUTE from public, anon, authenticated
  const triggerFns = [
    'public\\.prevent_profile_role_escalation\\(\\)',
    'public\\.touch_customizations_updated_at\\(\\)',
    'public\\.handle_new_user\\(\\)',
    'public\\.sync_public_profile_from_profile\\(\\)',
    'public\\.sync_public_profile_from_customization\\(\\)',
    'public\\.notify_on_friend_request\\(\\)',
    'public\\.notify_on_direct_message\\(\\)',
  ];
  for (const fnSig of triggerFns) {
    assert.match(
      sql001,
      new RegExp(`revoke all on function ${fnSig} from public, anon, authenticated;`, 'i'),
      `Missing trigger revoke for ${fnSig}`,
    );
  }

  // Verify ALL private-schema RLS helpers & public client RPCs revoke from public, anon and grant ONLY to authenticated
  const authOnlyFns = [
    'private\\.safe_profile_visibility\\(jsonb\\)',
    'private\\.safe_allow_friend_requests\\(jsonb\\)',
    'private\\.safe_allow_direct_messages\\(jsonb\\)',
    'private\\.safe_show_activity_status\\(jsonb\\)',
    'private\\.public_privacy_projection\\(jsonb\\)',
    'private\\.are_friends\\(uuid, uuid\\)',
    'private\\.can_receive_friend_request\\(uuid\\)',
    'private\\.can_receive_direct_message\\(uuid, uuid\\)',
    'private\\.can_view_user_banner\\(text\\)',
    'public\\.accept_friend_request\\(uuid\\)',
    'public\\.get_public_profiles_by_ids\\(uuid\\[\\]\\)',
    'public\\.search_public_profiles\\(text\\)',
  ];
  for (const fnSig of authOnlyFns) {
    assert.match(
      sql001,
      new RegExp(`revoke all on function ${fnSig} from public, anon;`, 'i'),
      `Missing public/anon revoke for ${fnSig}`,
    );
    assert.match(
      sql001,
      new RegExp(`grant execute on function ${fnSig} to authenticated;`, 'i'),
      `Missing authenticated grant for ${fnSig}`,
    );
  }

  // Verify frontend directories NEVER reference SUPABASE_SERVICE_ROLE_KEY, supabaseAdmin, or /api/admin/claim
  const frontendDirs = ['src/lib', 'src/components', 'src/views'];
  for (const dir of frontendDirs) {
    const absDir = path.resolve(dir);
    if (!fs.existsSync(absDir)) continue;
    for (const file of fs.readdirSync(absDir)) {
      if (!file.endsWith('.ts') && !file.endsWith('.tsx')) continue;
      const content = fs.readFileSync(path.join(absDir, file), 'utf8');
      assert.doesNotMatch(
        content,
        /SUPABASE_SERVICE_ROLE_KEY/,
        `Frontend file ${dir}/${file} must never reference SUPABASE_SERVICE_ROLE_KEY`,
      );
      assert.doesNotMatch(
        content,
        /supabaseAdmin/,
        `Frontend file ${dir}/${file} must never import supabaseAdmin`,
      );
      assert.doesNotMatch(
        content,
        /\/api\/admin\/claim/,
        `Frontend file ${dir}/${file} must not call disabled /api/admin/claim`,
      );
    }
  }
});

test('authClient blocks silent local fallback on invalid VITE_SUPABASE_URL and verifyOwnerAccess requires UUID + email correspondence', async () => {
  const prevUrl = process.env.VITE_SUPABASE_URL;
  const prevPub = process.env.VITE_SUPABASE_PUBLISHABLE_KEY;
  const prevOwnerId = process.env.BLACK_STREAM_OWNER_USER_ID;
  const prevOwnerEmail = process.env.BLACK_STREAM_OWNER_EMAIL;

  try {
    // 1. Misconfigured URL with /rest/v1/ must throw clear error instead of falling back to local accounts.json
    process.env.VITE_SUPABASE_URL = 'https://abcdefgh1234.supabase.co/rest/v1/';
    process.env.VITE_SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_test_key_123456';

    await assert.rejects(
      () =>
        loginAccount({
          email: 'user@example.com',
          password: 'Password123',
        }),
      /Project URL raiz|caminho extra/i,
    );

    await assert.rejects(
      () =>
        registerAccount({
          name: 'Novo Usuario',
          email: 'novo@example.com',
          password: 'Password123',
        }),
      /Project URL raiz|caminho extra/i,
    );

    // 2. verifyOwnerAccess enforces BOTH UUID and e-mail correspondence when both env vars are set
    delete process.env.VITE_SUPABASE_URL;
    delete process.env.VITE_SUPABASE_PUBLISHABLE_KEY;
    const ownerUuid = crypto.randomUUID();
    process.env.BLACK_STREAM_OWNER_USER_ID = ownerUuid;
    process.env.BLACK_STREAM_OWNER_EMAIL = 'owner@blackstream.test';

    assert.equal(
      await verifyOwnerAccess({
        userId: ownerUuid,
        email: 'wrong@blackstream.test',
        source: 'local',
      }),
      false,
    );
    assert.equal(
      await verifyOwnerAccess({
        userId: crypto.randomUUID(),
        email: 'owner@blackstream.test',
        source: 'local',
      }),
      false,
    );
    assert.equal(
      await verifyOwnerAccess({
        userId: ownerUuid,
        email: 'OWNER@blackstream.test',
        source: 'local',
      }),
      true,
    );
  } finally {
    if (prevUrl === undefined) delete process.env.VITE_SUPABASE_URL;
    else process.env.VITE_SUPABASE_URL = prevUrl;
    if (prevPub === undefined) delete process.env.VITE_SUPABASE_PUBLISHABLE_KEY;
    else process.env.VITE_SUPABASE_PUBLISHABLE_KEY = prevPub;
    if (prevOwnerId === undefined) delete process.env.BLACK_STREAM_OWNER_USER_ID;
    else process.env.BLACK_STREAM_OWNER_USER_ID = prevOwnerId;
    if (prevOwnerEmail === undefined) delete process.env.BLACK_STREAM_OWNER_EMAIL;
    else process.env.BLACK_STREAM_OWNER_EMAIL = prevOwnerEmail;
  }
});

test('Edge Function register-exclusive-owner, config.toml, and server-only operational script enforce sb_secret_* compatibility and zero public bootstrap routes', async () => {
  const configToml = fs.readFileSync(path.resolve('supabase/config.toml'), 'utf8');
  const edgeFnSrc = fs.readFileSync(
    path.resolve('supabase/functions/register-exclusive-owner/index.ts'),
    'utf8',
  );
  const scriptSrc = fs.readFileSync(
    path.resolve('scripts/registerExclusiveOwner.ts'),
    'utf8',
  );
  const serverSrc = fs.readFileSync(path.resolve('server.ts'), 'utf8');
  const pkgJson = JSON.parse(
    fs.readFileSync(path.resolve('package.json'), 'utf8'),
  ) as { scripts?: Record<string, string> };

  // 1. Edge Function config explicitly disables gateway verify_jwt so sb_secret_* + explicit code auth work
  assert.match(configToml, /\[functions\.register-exclusive-owner\]/);
  assert.match(configToml, /verify_jwt\s*=\s*false/);

  // 2. Edge Function uses exact required env var names, constant-time validation of
  //    BLACK_STREAM_BOOTSTRAP_SECRET ONLY (never comparing Authorization/sb_secret_*),
  //    uses SUPABASE_SERVICE_ROLE_KEY strictly internally for createClient/RPC,
  //    zero wildcard CORS, ignores request body, checks auth.users + app_owner, and calls register_exclusive_owner RPC
  assert.match(edgeFnSrc, /Deno\.env\.get\('SUPABASE_SERVICE_ROLE_KEY'\)/);
  assert.match(edgeFnSrc, /Deno\.env\.get\('BLACK_STREAM_OWNER_USER_ID'\)/);
  assert.match(edgeFnSrc, /Deno\.env\.get\('BLACK_STREAM_OWNER_EMAIL'\)/);
  assert.match(edgeFnSrc, /Deno\.env\.get\('BLACK_STREAM_BOOTSTRAP_SECRET'\)/);
  assert.match(edgeFnSrc, /req\.method\s*!==\s*'POST'/);
  assert.match(edgeFnSrc, /timingSafeEqualStrings\(\s*providedBootstrapSecret,\s*bootstrapSecret,?\s*\)/);
  assert.match(edgeFnSrc, /req\.headers\.get\('x-bootstrap-secret'\)/);
  assert.doesNotMatch(edgeFnSrc, /req\.headers\.get\('authorization'\)/i);
  assert.doesNotMatch(edgeFnSrc, /timingSafeEqualStrings\([^)]*serviceRoleKey/i);
  assert.match(edgeFnSrc, /createClient\(supabaseUrl,\s*serviceRoleKey/);
  assert.match(edgeFnSrc, /auth\.admin\.getUserById/);
  assert.match(edgeFnSrc, /\.from\('app_owner'\)/);
  assert.match(edgeFnSrc, /\.rpc\('register_exclusive_owner'/);
  assert.doesNotMatch(edgeFnSrc, /Access-Control-Allow-Origin/i);
  assert.doesNotMatch(edgeFnSrc, /req\.json\s*\(/);

  // 3. Server-only operational script exists and Express exposes NO permanent HTTP bootstrap route
  assert.match(scriptSrc, /invokeRegisterExclusiveOwnerEdgeFunction/);
  assert.equal(
    pkgJson.scripts?.['owner:register'],
    'tsx scripts/registerExclusiveOwner.ts',
  );
  assert.doesNotMatch(serverSrc, /\/api\/admin\/supabase\/register-owner/i);
  assert.doesNotMatch(serverSrc, /invokeRegisterExclusiveOwnerEdgeFunction/);
  assert.doesNotMatch(serverSrc, /registerExclusiveOwnerFromEnv/);

  // 4. Frontend never references BLACK_STREAM_BOOTSTRAP_SECRET or SUPABASE_SERVICE_ROLE_KEY
  const frontendPaths = ['src/App.tsx', 'src/lib', 'src/components', 'src/views'];
  for (const entry of frontendPaths) {
    const abs = path.resolve(entry);
    if (!fs.existsSync(abs)) continue;
    const files = fs.statSync(abs).isDirectory()
      ? fs
          .readdirSync(abs)
          .filter((f) => f.endsWith('.ts') || f.endsWith('.tsx'))
          .map((f) => path.join(abs, f))
      : [abs];
    for (const filePath of files) {
      const content = fs.readFileSync(filePath, 'utf8');
      assert.doesNotMatch(content, /SUPABASE_SERVICE_ROLE_KEY/);
      assert.doesNotMatch(content, /BLACK_STREAM_BOOTSTRAP_SECRET/);
    }
  }

  // 5. Behavioral verification of invokeRegisterExclusiveOwnerEdgeFunction with sb_secret_* key on server
  const prevEnv = {
    url: process.env.VITE_SUPABASE_URL,
    pub: process.env.VITE_SUPABASE_PUBLISHABLE_KEY,
    service: process.env.SUPABASE_SERVICE_ROLE_KEY,
    ownerId: process.env.BLACK_STREAM_OWNER_USER_ID,
    ownerEmail: process.env.BLACK_STREAM_OWNER_EMAIL,
    bootstrap: process.env.BLACK_STREAM_BOOTSTRAP_SECRET,
  };

  try {
    const ownerUuid = crypto.randomUUID();
    const sbSecretKey = 'sb_secret_test_only_0123456789abcdef';
    const bootstrapSecret = 'bs_bootstrap_secret_min_16_chars_ok';

    process.env.VITE_SUPABASE_URL = 'https://abcdefgh1234.supabase.co';
    process.env.VITE_SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_test_key_123456';
    process.env.SUPABASE_SERVICE_ROLE_KEY = sbSecretKey;
    process.env.BLACK_STREAM_OWNER_USER_ID = ownerUuid;
    process.env.BLACK_STREAM_OWNER_EMAIL = 'Owner@BlackStream.Test';
    process.env.BLACK_STREAM_BOOTSTRAP_SECRET = '';

    // 5a. Missing BLACK_STREAM_BOOTSTRAP_SECRET fails closed without calling fetch
    let fetchCalled = false;
    const missingSecretRes = await invokeRegisterExclusiveOwnerEdgeFunction({
      verifyAuthIdentity: async () => ({ ok: true }),
      fetchImpl: (async () => {
        fetchCalled = true;
        return new Response('{}', { status: 200 });
      }) as typeof fetch,
    });
    assert.equal(missingSecretRes.ok, false);
    assert.equal(fetchCalled, false);

    // 5b. Mismatched identity in auth.users fails closed before calling Edge Function
    process.env.BLACK_STREAM_BOOTSTRAP_SECRET = bootstrapSecret;
    const mismatchRes = await invokeRegisterExclusiveOwnerEdgeFunction({
      verifyAuthIdentity: async () => ({
        ok: false,
        message: 'E-mail não corresponde ao UUID em auth.users.',
      }),
      fetchImpl: (async () => {
        fetchCalled = true;
        return new Response('{}', { status: 200 });
      }) as typeof fetch,
    });
    assert.equal(mismatchRes.ok, false);
    assert.equal(fetchCalled, false);

    // 5c. Valid server sb_secret_* + bootstrap secret invokes Edge Function using ONLY x-bootstrap-secret
    const capturedCalls: Array<{
      url: string;
      method: string;
      auth: string | null;
      bootstrap: string;
      body: string;
    }> = [];

    const okRes = await invokeRegisterExclusiveOwnerEdgeFunction({
      verifyAuthIdentity: async (id, email) => {
        assert.equal(id, ownerUuid);
        assert.equal(email, 'owner@blackstream.test');
        return { ok: true };
      },
      fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
        const headers = new Headers(init?.headers);
        capturedCalls.push({
          url: String(input),
          method: String(init?.method || ''),
          auth: headers.get('Authorization'),
          bootstrap: headers.get('x-bootstrap-secret') || '',
          body: String(init?.body || ''),
        });
        return new Response(
          JSON.stringify({
            ok: true,
            alreadyRegistered: false,
            ownerUserId: ownerUuid,
            ownerEmail: 'owner@blackstream.test',
            message: 'Proprietário exclusivo registrado com segurança no Supabase.',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }) as typeof fetch,
    });

    assert.equal(okRes.ok, true);
    assert.equal(okRes.status, 200);
    assert.equal(okRes.alreadyRegistered, false);
    assert.equal(capturedCalls.length, 1);
    assert.equal(
      capturedCalls[0].url,
      'https://abcdefgh1234.supabase.co/functions/v1/register-exclusive-owner',
    );
    assert.equal(capturedCalls[0].method, 'POST');
    assert.equal(capturedCalls[0].auth, null);
    assert.equal(capturedCalls[0].bootstrap, bootstrapSecret);
    assert.equal(capturedCalls[0].body, '{}');

    // 5d. Idempotent response when the same owner is already registered
    const idempotentRes = await invokeRegisterExclusiveOwnerEdgeFunction({
      verifyAuthIdentity: async () => ({ ok: true }),
      fetchImpl: (async () =>
        new Response(
          JSON.stringify({
            ok: true,
            alreadyRegistered: true,
            ownerUserId: ownerUuid,
            ownerEmail: 'owner@blackstream.test',
            message:
              'Proprietário exclusivo já está registrado em public.app_owner e confirmado como admin.',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )) as typeof fetch,
    });
    assert.equal(idempotentRes.ok, true);
    assert.equal(idempotentRes.status, 200);
    assert.equal(idempotentRes.alreadyRegistered, true);

    // 5e. Conflict (409) when a different owner already exists is preserved cleanly
    const conflictRes = await invokeRegisterExclusiveOwnerEdgeFunction({
      verifyAuthIdentity: async () => ({ ok: true }),
      fetchImpl: (async () =>
        new Response(
          JSON.stringify({
            ok: false,
            error:
              'Já existe outro proprietário exclusivo registrado em public.app_owner.',
          }),
          { status: 409, headers: { 'Content-Type': 'application/json' } },
        )) as typeof fetch,
    });
    assert.equal(conflictRes.ok, false);
    assert.equal(conflictRes.status, 409);
    assert.ok(!conflictRes.message.includes(sbSecretKey));
    assert.ok(!conflictRes.message.includes(bootstrapSecret));
  } finally {
    if (prevEnv.url === undefined) delete process.env.VITE_SUPABASE_URL;
    else process.env.VITE_SUPABASE_URL = prevEnv.url;
    if (prevEnv.pub === undefined) delete process.env.VITE_SUPABASE_PUBLISHABLE_KEY;
    else process.env.VITE_SUPABASE_PUBLISHABLE_KEY = prevEnv.pub;
    if (prevEnv.service === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    else process.env.SUPABASE_SERVICE_ROLE_KEY = prevEnv.service;
    if (prevEnv.ownerId === undefined) delete process.env.BLACK_STREAM_OWNER_USER_ID;
    else process.env.BLACK_STREAM_OWNER_USER_ID = prevEnv.ownerId;
    if (prevEnv.ownerEmail === undefined) delete process.env.BLACK_STREAM_OWNER_EMAIL;
    else process.env.BLACK_STREAM_OWNER_EMAIL = prevEnv.ownerEmail;
    if (prevEnv.bootstrap === undefined) delete process.env.BLACK_STREAM_BOOTSTRAP_SECRET;
    else process.env.BLACK_STREAM_BOOTSTRAP_SECRET = prevEnv.bootstrap;
  }
});

test('GET /auth/callback returns safe PKCE bridge without reflecting query params or using wildcard postMessage', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'blackstream-oauth-cb-'));
  const server = await createAppServer({
    port: 0,
    skipVite: true,
    disableReconcileTimer: true,
    dataDir: tempDir,
  });

  try {
    const addr = server.httpServer.address();
    assert.ok(addr && typeof addr !== 'string');
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    for (const cbPath of ['/auth/callback', '/auth/callback/']) {
      const xssProbe = '<script>alert(1)</script>';
      const res = await fetch(
        `${baseUrl}${cbPath}?code=pkce_code_123&error=${encodeURIComponent(xssProbe)}`,
      );
      assert.equal(res.status, 200);
      assert.match(res.headers.get('content-type') || '', /text\/html/i);
      assert.match(res.headers.get('cache-control') || '', /no-store/i);
      assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(res.headers.get('referrer-policy'), 'no-referrer');

      const html = await res.text();
      assert.ok(
        !html.includes(xssProbe) && !html.includes('pkce_code_123'),
        'Callback HTML must never interpolate query params into response body',
      );
      assert.match(html, /BLACK_STREAM_OAUTH_CALLBACK/);
      assert.match(html, /window\.opener\.postMessage\([\s\S]*?window\.location\.origin\s*\)/);
      assert.doesNotMatch(html, /postMessage\([\s\S]*?['"]\*['"]/);
      assert.match(html, /hasStorageCodeVerifier/);
      assert.match(html, /sb-\.\*-code-verifier/);
      assert.match(html, /if \(code && \(isNamedPopup \|\| !hasLocalVerifier\)\)/);
    }
  } finally {
    await server.close().catch(() => undefined);
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('Google OAuth via Supabase Auth supports redirect + iframe popup PKCE, strict origin check, first-login profile creation without admin escalation, and preserves existing profiles', async () => {
  const prevWindow = (globalThis as { window?: unknown }).window;
  const prevUrl = process.env.VITE_SUPABASE_URL;
  const prevPub = process.env.VITE_SUPABASE_PUBLISHABLE_KEY;

  type ProfileRecord = Record<string, unknown>;
  type CustomRecord = Record<string, unknown>;

  const profiles = new Map<string, ProfileRecord>();
  const customizations = new Map<string, CustomRecord>();
  const oauthCalls: Array<{ provider: string; options?: Record<string, unknown> }> = [];
  const exchangedCodes: string[] = [];
  const callTimeline: string[] = [];
  const authListeners = new Set<(event: string, session: unknown) => void>();

  let activeSession: {
    access_token: string;
    user: { id: string; email: string; user_metadata: Record<string, unknown> };
  } | null = null;
  let pendingCodeUser: {
    id: string;
    email: string;
    user_metadata: Record<string, unknown>;
  } | null = null;

  function createTableQuery(table: string) {
    const store = table === 'profiles' ? profiles : customizations;
    const idKey = table === 'profiles' ? 'id' : 'user_id';
    let filterId: string | null = null;
    let upsertRow: Record<string, unknown> | null = null;
    let ignoreDuplicates = false;

    const executeSingle = (requireRow: boolean) => {
      if (upsertRow) {
        const key = String(upsertRow[idKey] || '');
        const existing = store.get(key);
        if (existing && ignoreDuplicates) {
          return { data: null, error: null };
        }
        const saved =
          table === 'profiles'
            ? {
                role: 'user',
                bio: '',
                avatar_url: null,
                banner_url: 'preset:gamer-red-black',
                presence_status: 'online',
                privacy: {},
                notification_settings: {},
                created_at: new Date().toISOString(),
                last_seen_at: new Date().toISOString(),
                ...(existing ?? {}),
                ...upsertRow,
              }
            : {
                schema_version: 2,
                preferences: {},
                profile_customization: {},
                chat_customization: {},
                player_settings: {},
                updated_at: new Date().toISOString(),
                ...(existing ?? {}),
                ...upsertRow,
              };
        store.set(key, saved);
        return { data: structuredClone(saved), error: null };
      }
      const row = filterId ? store.get(filterId) ?? null : null;
      if (!row && requireRow) {
        return { data: null, error: { message: 'Not found' } };
      }
      return { data: row ? structuredClone(row) : null, error: null };
    };

    const builder = {
      select() {
        return builder;
      },
      eq(_col: string, val: string) {
        filterId = val;
        return builder;
      },
      upsert(row: Record<string, unknown>, opts?: { ignoreDuplicates?: boolean }) {
        upsertRow = { ...row };
        ignoreDuplicates = Boolean(opts?.ignoreDuplicates);
        return builder;
      },
      update(patch: Record<string, unknown>) {
        return {
          eq(_col: string, val: string) {
            const existing = store.get(val);
            if (existing) {
              store.set(val, { ...existing, ...patch });
            }
            return Promise.resolve({ data: null, error: null });
          },
        };
      },
      async maybeSingle() {
        return executeSingle(false);
      },
      async single() {
        return executeSingle(true);
      },
    };
    return builder;
  }

  const fakeSupabase = {
    auth: {
      onAuthStateChange(cb: (event: string, session: unknown) => void) {
        authListeners.add(cb);
        return {
          data: {
            subscription: {
              unsubscribe: () => authListeners.delete(cb),
            },
          },
        };
      },
      async signInWithOAuth(params: { provider: string; options?: Record<string, unknown> }) {
        callTimeline.push('signInWithOAuth');
        oauthCalls.push(params);
        return {
          data: {
            provider: params.provider,
            url: 'https://tfwrxnewhxlrkmdbgcwq.supabase.co/auth/v1/authorize?provider=google',
          },
          error: null,
        };
      },
      async exchangeCodeForSession(code: string) {
        exchangedCodes.push(code);
        if (code !== 'valid_pkce_code_001' && code !== 'valid_pkce_redirect_002') {
          return { data: { session: null }, error: { message: 'invalid flow state' } };
        }
        assert.ok(pendingCodeUser, 'Expected pendingCodeUser');
        activeSession = {
          access_token: 'mock_oauth_access_token',
          user: pendingCodeUser,
        };
        // Simulate Supabase firing SIGNED_IN synchronously during exchangeCodeForSession
        for (const cb of authListeners) {
          cb('SIGNED_IN', activeSession);
        }
        return { data: { session: activeSession }, error: null };
      },
      async getSession() {
        return { data: { session: activeSession }, error: null };
      },
      async getUser() {
        return { data: { user: activeSession?.user ?? null }, error: null };
      },
      async refreshSession() {
        return { data: { session: activeSession }, error: null };
      },
    },
    from(table: string) {
      return createTableQuery(table);
    },
  };

  // Minimal fake browser window supporting top-level & iframe popup tests
  const createFakeWindow = (opts: {
    href: string;
    inIframe: boolean;
    blockPopup?: boolean;
  }) => {
    const storageMap = new Map<string, string>();
    const listeners = new Map<string, Set<(ev: unknown) => void>>();
    const replacedUrls: string[] = [];
    const openedPopups: Array<{
      initialUrl: string;
      navigatedUrl: string | null;
      closed: boolean;
      location: { href: string; replace: (next: string) => void };
      close: () => void;
    }> = [];

    const win: Record<string, unknown> = {
      location: {
        href: opts.href,
        origin: new URL(opts.href).origin,
        pathname: new URL(opts.href).pathname,
        search: new URL(opts.href).search,
        hash: new URL(opts.href).hash,
      },
      localStorage: {
        getItem: (k: string) => storageMap.get(`local:${k}`) ?? null,
        setItem: (k: string, v: string) => storageMap.set(`local:${k}`, String(v)),
        removeItem: (k: string) => storageMap.delete(`local:${k}`),
      },
      sessionStorage: {
        getItem: (k: string) => storageMap.get(`session:${k}`) ?? null,
        setItem: (k: string, v: string) => storageMap.set(`session:${k}`, String(v)),
        removeItem: (k: string) => storageMap.delete(`session:${k}`),
      },
      history: {
        replaceState: (_state: unknown, _title: string, nextUrl: string) => {
          replacedUrls.push(nextUrl);
          const parsed = new URL(nextUrl);
          (win.location as Record<string, string>).href = parsed.toString();
          (win.location as Record<string, string>).pathname = parsed.pathname;
          (win.location as Record<string, string>).search = parsed.search;
          (win.location as Record<string, string>).hash = parsed.hash;
        },
      },
      addEventListener: (type: string, cb: (ev: unknown) => void) => {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type)!.add(cb);
      },
      removeEventListener: (type: string, cb: (ev: unknown) => void) => {
        listeners.get(type)?.delete(cb);
      },
      dispatchMessage: (event: { origin: string; data: unknown }) => {
        for (const cb of Array.from(listeners.get('message') ?? [])) {
          cb(event);
        }
      },
      setInterval: globalThis.setInterval.bind(globalThis),
      clearInterval: globalThis.clearInterval.bind(globalThis),
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
      open: (url: string) => {
        callTimeline.push(`window.open:${url}`);
        if (opts.blockPopup) return null;
        const popup = {
          initialUrl: url,
          navigatedUrl: null as string | null,
          closed: false,
          location: {
            href: url,
            replace(next: string) {
              callTimeline.push(`popup.location.replace:${next}`);
              popup.navigatedUrl = next;
              popup.location.href = next;
            },
          },
          close() {
            popup.closed = true;
          },
        };
        openedPopups.push(popup);
        return popup;
      },
      replacedUrls,
      openedPopups,
    };

    win.self = win;
    win.top = opts.inIframe ? { differentTopWindow: true } : win;
    return win;
  };

  try {
    process.env.VITE_SUPABASE_URL = 'https://tfwrxnewhxlrkmdbgcwq.supabase.co';
    process.env.VITE_SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_test_key_123456';
    setSupabaseClientOverride(fakeSupabase as never);

    let concurrentSignedInEvents = 0;
    const unsubscribeEvents = subscribeSupabaseAuthEvents({
      onSignedIn: () => {
        concurrentSignedInEvents += 1;
      },
    });

    // 1. Top-level window (outside iframe) uses redirect mode with /auth/callback
    const topWin = createFakeWindow({
      href: 'https://app.blackstream.test/account',
      inIframe: false,
    });
    (globalThis as { window?: unknown }).window = topWin;

    const redirectRes = await loginWithGoogle({ keepSignedIn: true });
    assert.equal(redirectRes.mode, 'redirect');
    assert.equal(oauthCalls.length, 1);
    assert.equal(oauthCalls[0].provider, 'google');
    assert.equal(
      oauthCalls[0].options?.redirectTo,
      'https://app.blackstream.test/auth/callback',
    );
    assert.equal(oauthCalls[0].options?.skipBrowserRedirect, false);

    // 2a. Blocked popup inside iframe fails immediately BEFORE calling signInWithOAuth
    const blockedWin = createFakeWindow({
      href: 'https://ais-dev-example.us-west2.run.app/',
      inIframe: true,
      blockPopup: true,
    });
    (globalThis as { window?: unknown }).window = blockedWin;
    await assert.rejects(
      () => loginWithGoogle({ keepSignedIn: true }),
      /bloqueou a janela de login do Google/i,
    );
    assert.equal(oauthCalls.length, 1, 'signInWithOAuth must not run when popup is blocked');

    // 2b. Iframe preview mode opens popup synchronously BEFORE await signInWithOAuth,
    //     redirects popup to Google auth URL, enforces strict postMessage origin, suppresses
    //     concurrent onSignedIn during OAuth finalization, imports guest preferences on first login,
    //     and assigns role='user' (never admin)
    callTimeline.length = 0;
    const newGoogleUserId = crypto.randomUUID();
    pendingCodeUser = {
      id: newGoogleUserId,
      email: 'new.google@blackstream.test',
      user_metadata: {
        full_name: 'Novo Google User',
        picture: 'https://lh3.googleusercontent.com/a/avatar-test',
        role: 'admin', // Malicious metadata must NEVER elevate role
      },
    };
    const iframeWin = createFakeWindow({
      href: 'https://ais-dev-example.us-west2.run.app/',
      inIframe: true,
    });
    (globalThis as { window?: unknown }).window = iframeWin;

    const guestPrefsToImport = {
      ...DEFAULT_USER_PREFERENCES,
      accentPreset: 'blue' as const,
      sidebarGlowIntensity: 77,
    };

    const popupPromise = loginWithGoogle({
      keepSignedIn: true,
      importPreferences: guestPrefsToImport,
    });
    // Popup MUST already be opened synchronously before any microtask/await completes
    assert.equal(
      callTimeline[0],
      'window.open:about:blank',
      'Popup must open synchronously before awaiting signInWithOAuth',
    );
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(callTimeline[1], 'signInWithOAuth');
    assert.match(
      callTimeline[2] || '',
      /^popup\.location\.replace:https:\/\/tfwrxnewhxlrkmdbgcwq\.supabase\.co\/auth\/v1\/authorize/,
    );
    assert.equal((iframeWin.openedPopups as unknown[]).length, 1);

    // Foreign origin message MUST be ignored
    (iframeWin.dispatchMessage as (ev: { origin: string; data: unknown }) => void)({
      origin: 'https://evil.attacker.test',
      data: { type: 'BLACK_STREAM_OAUTH_CALLBACK', code: 'attacker_code' },
    });
    assert.equal(exchangedCodes.length, 0);

    // Same-origin callback message is accepted and exchanged via PKCE
    (iframeWin.dispatchMessage as (ev: { origin: string; data: unknown }) => void)({
      origin: 'https://ais-dev-example.us-west2.run.app',
      data: { type: 'BLACK_STREAM_OAUTH_CALLBACK', code: 'valid_pkce_code_001' },
    });

    const popupRes = await popupPromise;
    assert.equal(popupRes.mode, 'popup');
    assert.equal(exchangedCodes[0], 'valid_pkce_code_001');
    assert.equal(
      concurrentSignedInEvents,
      0,
      'onSignedIn must be suppressed during active OAuth finalization to prevent state race',
    );
    assert.equal(popupRes.user.id, newGoogleUserId);
    assert.equal(popupRes.user.name, 'Novo Google User');
    assert.equal(popupRes.user.role, 'user');
    assert.equal(
      popupRes.user.avatarUrl,
      'https://lh3.googleusercontent.com/a/avatar-test',
    );
    assert.equal(popupRes.user.preferences.accentPreset, 'blue');
    assert.equal(popupRes.user.preferences.sidebarGlowIntensity, 77);
    assert.equal(profiles.size, 1);
    assert.equal(customizations.size, 1);

    // 3. Existing user signing in via Google MUST preserve existing profile, avatar, banner, customizations, and role
    const existingId = crypto.randomUUID();
    profiles.set(existingId, {
      id: existingId,
      name: 'Nome Personalizado Existente',
      username: 'veterano_custom',
      email: 'veterano@blackstream.test',
      bio: 'Minha bio original',
      avatar_url: `sb://blackstream-media/${existingId}/avatar/avatar.webp`,
      banner_url: `sb://blackstream-media/${existingId}/banner/banner.webp`,
      role: 'admin',
      presence_status: 'dnd',
      privacy: {},
      notification_settings: {},
      created_at: new Date().toISOString(),
      last_seen_at: new Date().toISOString(),
    });
    customizations.set(existingId, {
      user_id: existingId,
      schema_version: 2,
      preferences: { accentPreset: 'purple', sidebarGlowIntensity: 92 },
      profile_customization: {},
      chat_customization: {},
      player_settings: {},
      updated_at: new Date().toISOString(),
    });

    activeSession = null;
    pendingCodeUser = {
      id: existingId,
      email: 'veterano@blackstream.test',
      user_metadata: {
        full_name: 'Nome Diferente do Google',
        picture: 'https://lh3.googleusercontent.com/a/other-photo',
      },
    };

    const callbackWin = createFakeWindow({
      href: 'https://app.blackstream.test/?code=valid_pkce_redirect_002&state=xyz',
      inIframe: false,
    });
    (globalThis as { window?: unknown }).window = callbackWin;

    const cbResult = await completeOAuthCallbackFromUrl();
    assert.equal(cbResult.handled, true);
    assert.equal(cbResult.error, null);
    assert.ok(cbResult.user);
    assert.equal(cbResult.user.name, 'Nome Personalizado Existente');
    assert.equal(cbResult.user.username, 'veterano_custom');
    assert.equal(cbResult.user.bio, 'Minha bio original');
    assert.equal(
      cbResult.user.avatarUrl,
      `sb://blackstream-media/${existingId}/avatar/avatar.webp`,
    );
    assert.equal(
      cbResult.user.bannerUrl,
      `sb://blackstream-media/${existingId}/banner/banner.webp`,
    );
    assert.equal(cbResult.user.role, 'admin');
    assert.equal(cbResult.user.preferences.accentPreset, 'purple');
    assert.equal(cbResult.user.preferences.sidebarGlowIntensity, 92);
    assert.equal(profiles.size, 2); // No duplicated account
    assert.equal(concurrentSignedInEvents, 0);
    assert.ok(
      (callbackWin.replacedUrls as string[]).some(
        (u) => !u.includes('code=') && !u.includes('state='),
      ),
      'OAuth query parameters must be stripped from URL after completion',
    );

    unsubscribeEvents();

    // Calling supabaseFetchCurrentUser again still preserves everything identically
    const fetchedAgain = await supabaseFetchCurrentUser();
    assert.equal(fetchedAgain?.name, 'Nome Personalizado Existente');
    assert.equal(fetchedAgain?.role, 'admin');

    // 4. Static checks: AccountView exposes black/white/gray-border Google button with official SVG colors
    //    on login & register, clears externalAuthError across mode switches, keeps email/password intact,
    //    and frontend contains ZERO OAuth client secrets
    const accountViewSrc = fs.readFileSync(
      path.resolve('src/views/AccountView.tsx'),
      'utf8',
    );
    assert.match(accountViewSrc, /Continuar com Google/);
    assert.match(accountViewSrc, /bg-black hover:bg-zinc-900/);
    assert.match(accountViewSrc, /border-zinc-700\/90/);
    assert.match(accountViewSrc, /text-white/);
    assert.match(accountViewSrc, /#4285F4/);
    assert.match(accountViewSrc, /#34A853/);
    assert.match(accountViewSrc, /#FBBC05/);
    assert.match(accountViewSrc, /#EA4335/);
    assert.match(accountViewSrc, /onClearExternalAuthError\?\.\(\)/);
    assert.match(accountViewSrc, /authMode !== 'reset'/);
    assert.match(accountViewSrc, /authMode === 'register'/);
    assert.match(accountViewSrc, /authMode === 'login'/);
    assert.match(accountViewSrc, /onLogin\(/);
    assert.match(accountViewSrc, /onRegister\(/);

    const supabaseDataSrc = fs.readFileSync(
      path.resolve('src/lib/supabaseData.ts'),
      'utf8',
    );
    assert.match(supabaseDataSrc, /event\.origin !== window\.location\.origin/);
    assert.match(supabaseDataSrc, /provider:\s*'google'/);

    const frontendPaths = ['src/App.tsx', 'src/lib', 'src/components', 'src/views'];
    for (const entry of frontendPaths) {
      const abs = path.resolve(entry);
      if (!fs.existsSync(abs)) continue;
      const files = fs.statSync(abs).isDirectory()
        ? fs
            .readdirSync(abs)
            .filter((f) => f.endsWith('.ts') || f.endsWith('.tsx'))
            .map((f) => path.join(abs, f))
        : [abs];
      for (const filePath of files) {
        const content = fs.readFileSync(filePath, 'utf8');
        assert.doesNotMatch(
          content,
          /GOOGLE_CLIENT_SECRET|OAUTH_CLIENT_SECRET|GOCSPX-/,
          `Frontend file ${filePath} must never contain Google OAuth secrets`,
        );
      }
    }
  } finally {
    setSupabaseClientOverride(null);
    if (prevWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = prevWindow;
    }
    if (prevUrl === undefined) delete process.env.VITE_SUPABASE_URL;
    else process.env.VITE_SUPABASE_URL = prevUrl;
    if (prevPub === undefined) delete process.env.VITE_SUPABASE_PUBLISHABLE_KEY;
    else process.env.VITE_SUPABASE_PUBLISHABLE_KEY = prevPub;
  }
});



