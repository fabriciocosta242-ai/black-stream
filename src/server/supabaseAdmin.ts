import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type {
  OfficialAnnouncement,
  PixChargeStatus,
  PixEnvironment,
  PixProviderId,
} from '../shared/types.ts';
import {
  getServerSupabaseConfig,
  normalizeSupabaseUserPayload,
  setSupabaseSecondaryVerifier,
} from './supabaseVerifier.ts';

/**
 * SERVER-ONLY Supabase Administrative & Persistence Module.
 *
 * SECURITY BOUNDARIES:
 * - Reads SUPABASE_SERVICE_ROLE_KEY strictly from server-side process.env (NEVER VITE_*).
 * - Must NEVER be imported by frontend code.
 * - Never logs, returns, or exposes service role keys or encrypted credential envelopes to clients.
 */

export interface RequestAuthContext {
  userId: string;
  email: string | null;
  source: 'supabase' | 'local';
  supabaseToken?: string;
  emailConfirmed?: boolean;
}

export interface SupabasePixSettingsRow {
  id: boolean;
  owner_user_id: string | null;
  enabled: boolean;
  provider: PixProviderId;
  environment: PixEnvironment;
  project_name: string;
  recipient_label: string;
  min_amount_brl: number;
  max_amount_brl: number;
  sandbox_access_token_enc: unknown | null;
  sandbox_webhook_secret_enc: unknown | null;
  production_access_token_enc: unknown | null;
  production_webhook_secret_enc: unknown | null;
  updated_at: string;
}

export interface SupabasePixDonationRow {
  id: string;
  provider: PixProviderId;
  environment: PixEnvironment;
  provider_charge_id: string;
  donor_user_id: string | null;
  amount_brl: number;
  status: PixChargeStatus;
  project_name: string;
  recipient_label: string;
  qr_code_text: string | null;
  qr_code_base64: string | null;
  created_at: string;
  expires_at: string;
  paid_at: string | null;
  updated_at?: string;
}

export interface SupabasePixWebhookEventRow {
  event_key: string;
  provider: string;
  provider_charge_id: string | null;
  received_at?: string;
}

export interface PixSupabasePersistenceAdapter {
  isEnabled(): boolean;
  loadSettings(): Promise<SupabasePixSettingsRow | null>;
  saveSettings(row: SupabasePixSettingsRow): Promise<void>;
  loadDonations(limit?: number): Promise<SupabasePixDonationRow[]>;
  upsertDonation(
    row: SupabasePixDonationRow,
    options?: { ignoreDuplicates?: boolean },
  ): Promise<void>;
  loadWebhookEventKeys(limit?: number): Promise<string[]>;
  insertWebhookEvent(row: SupabasePixWebhookEventRow): Promise<void>;
}

interface CachedOwnerRecord {
  ownerUserId: string | null;
  ownerEmail: string | null;
  ownerRoleIsAdmin: boolean;
  expiresAt: number;
}

const OWNER_CACHE_TTL_MS = 15_000;
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

let cachedServiceClient: SupabaseClient | null = null;
let cachedServiceSig = '';
let cachedOwnerRecord: CachedOwnerRecord | null = null;

type OwnerVerifierOverride = (
  auth: RequestAuthContext,
) => Promise<boolean>;

let ownerVerifierOverride: OwnerVerifierOverride | null = null;

export function setOwnerVerifierOverride(
  fn: OwnerVerifierOverride | null,
): void {
  ownerVerifierOverride = fn;
  cachedOwnerRecord = null;
}

export function clearSupabaseOwnerCache(): void {
  cachedOwnerRecord = null;
}

export function getServerSupabaseServiceRoleKey(): string {
  return String(process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
}

export function isSupabaseServiceRoleConfigured(): boolean {
  const { url } = getServerSupabaseConfig();
  const serviceKey = getServerSupabaseServiceRoleKey();
  return Boolean(url && serviceKey);
}

export function getSupabaseServiceClient(): SupabaseClient | null {
  const { url } = getServerSupabaseConfig();
  const serviceKey = getServerSupabaseServiceRoleKey();
  if (!url || !serviceKey) {
    return null;
  }
  const sig = `${url}|${serviceKey.slice(0, 12)}|${serviceKey.length}`;
  if (cachedServiceClient && cachedServiceSig === sig) {
    return cachedServiceClient;
  }
  cachedServiceSig = sig;
  cachedServiceClient = createClient(url, serviceKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });
  return cachedServiceClient;
}

setSupabaseSecondaryVerifier(async (token: string) => {
  const client = getSupabaseServiceClient();
  if (!client) return null;
  try {
    const { data, error } = await client.auth.getUser(token);
    if (error || !data?.user) {
      return null;
    }
    return normalizeSupabaseUserPayload(data.user);
  } catch {
    return null;
  }
});

export function getConfiguredEnvOwnerIdentity(): {
  ownerUserId: string | null;
  ownerEmails: Set<string>;
} {
  const rawId = String(process.env.BLACK_STREAM_OWNER_USER_ID || '').trim();
  const ownerUserId = rawId || null;

  const emails = new Set<string>();
  const primaryEmail = String(process.env.BLACK_STREAM_OWNER_EMAIL || '')
    .trim()
    .toLowerCase();
  if (primaryEmail) {
    emails.add(primaryEmail);
  }
  const legacyList = String(process.env.BLACK_STREAM_ADMIN_EMAILS || '').trim();
  if (legacyList) {
    for (const part of legacyList.split(',')) {
      const clean = part.trim().toLowerCase();
      if (clean) emails.add(clean);
    }
  }
  return { ownerUserId, ownerEmails: emails };
}

async function fetchOwnerRecordFromServiceRole(): Promise<CachedOwnerRecord | null> {
  if (cachedOwnerRecord && cachedOwnerRecord.expiresAt > Date.now()) {
    return cachedOwnerRecord;
  }
  const client = getSupabaseServiceClient();
  if (!client) return null;

  try {
    const { data: ownerRow, error: ownerErr } = await client
      .from('app_owner')
      .select('owner_user_id, owner_email')
      .eq('id', true)
      .maybeSingle();

    if (ownerErr) {
      return null;
    }

    const ownerUserId =
      ownerRow && typeof ownerRow.owner_user_id === 'string'
        ? ownerRow.owner_user_id
        : null;
    const ownerEmail =
      ownerRow && typeof ownerRow.owner_email === 'string'
        ? ownerRow.owner_email.trim().toLowerCase()
        : null;

    let ownerRoleIsAdmin = false;
    if (ownerUserId) {
      const { data: profileRow } = await client
        .from('profiles')
        .select('role')
        .eq('id', ownerUserId)
        .maybeSingle();
      ownerRoleIsAdmin = profileRow?.role === 'admin';
    }

    cachedOwnerRecord = {
      ownerUserId,
      ownerEmail,
      ownerRoleIsAdmin,
      expiresAt: Date.now() + OWNER_CACHE_TTL_MS,
    };
    return cachedOwnerRecord;
  } catch {
    return null;
  }
}

/**
 * Verifies owner authorization directly against Postgres RLS RPC `is_black_stream_owner()`
 * using the caller's already-verified Supabase Bearer JWT.
 * This ensures database-level owner enforcement works even before SUPABASE_SERVICE_ROLE_KEY is set.
 */
async function verifyOwnerViaUserJwtRpc(supabaseToken: string): Promise<boolean | null> {
  const { url, publishableKey } = getServerSupabaseConfig();
  if (!url || !publishableKey || !supabaseToken) {
    return null;
  }
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    const res = await fetch(`${url}/rest/v1/rpc/is_black_stream_owner`, {
      method: 'POST',
      headers: {
        apikey: publishableKey,
        Authorization: `Bearer ${supabaseToken}`,
        'Content-Type': 'application/json',
      },
      body: '{}',
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!res.ok) {
      return null;
    }
    const val = (await res.json()) as unknown;
    return val === true;
  } catch {
    return null;
  }
}

/**
 * Authoritative server-side check: verifies whether the authenticated caller
 * is the single registered BLACK STREAM owner.
 *
 * Security guarantees:
 * - Never trusts client-supplied role fields or local self-claims.
 * - When Supabase is configured, requires a verified Supabase user ID matching
 *   `public.app_owner.owner_user_id` AND `public.profiles.role = 'admin'`.
 * - If BLACK_STREAM_OWNER_USER_ID is also set in backend env, enforces exact UUID match.
 * - When Supabase is not configured (e.g. offline/unit tests), only matches explicit
 *   server-side env owner settings (BLACK_STREAM_OWNER_USER_ID / BLACK_STREAM_OWNER_EMAIL / BLACK_STREAM_ADMIN_EMAILS).
 */
export async function verifyOwnerAccess(
  auth: RequestAuthContext | null,
): Promise<boolean> {
  if (!auth || !auth.userId) return false;

  if (ownerVerifierOverride) {
    return ownerVerifierOverride(auth);
  }

  const envOwner = getConfiguredEnvOwnerIdentity();
  const { url, publishableKey } = getServerSupabaseConfig();
  const supabaseActive = Boolean(url && publishableKey);
  const normalizedAuthEmail = (auth.email || '').trim().toLowerCase();

  if (envOwner.ownerUserId && auth.userId !== envOwner.ownerUserId) {
    return false;
  }

  if (
    envOwner.ownerEmails.size > 0 &&
    (!normalizedAuthEmail || !envOwner.ownerEmails.has(normalizedAuthEmail))
  ) {
    return false;
  }

  if (supabaseActive) {
    if (auth.source !== 'supabase' || !UUID_RE.test(auth.userId)) {
      return false;
    }

    // 1. Primary path: server-side service role check against app_owner + profiles.role
    const serviceOwner = await fetchOwnerRecordFromServiceRole();
    if (serviceOwner) {
      if (!serviceOwner.ownerUserId || !serviceOwner.ownerRoleIsAdmin) {
        return false;
      }
      if (auth.userId !== serviceOwner.ownerUserId) {
        return false;
      }
      if (
        serviceOwner.ownerEmail &&
        normalizedAuthEmail &&
        serviceOwner.ownerEmail !== normalizedAuthEmail
      ) {
        return false;
      }
      return true;
    }

    // 2. Fallback path (no service key yet): database RPC check under caller's verified JWT
    if (auth.supabaseToken) {
      const rpcResult = await verifyOwnerViaUserJwtRpc(auth.supabaseToken);
      if (rpcResult !== null) {
        return rpcResult;
      }
    }

    // 3. Explicit env UUID lock (only if explicitly configured by server operator; email already verified above if set)
    if (envOwner.ownerUserId && auth.userId === envOwner.ownerUserId) {
      return true;
    }

    return false;
  }

  // Local non-Supabase fallback (strictly env-configured owner only; never open self-claim)
  if (envOwner.ownerUserId && auth.userId === envOwner.ownerUserId) {
    return true;
  }
  if (normalizedAuthEmail && envOwner.ownerEmails.has(normalizedAuthEmail)) {
    return true;
  }
  return false;
}

export interface SupabaseIntegrationStatusReport {
  urlConfigured: boolean;
  urlValid: boolean;
  urlError: string | null;
  publishableKeyConfigured: boolean;
  serviceRoleConfigured: boolean;
  ownerUserIdConfigured: boolean;
  ownerUserIdValidUuid: boolean;
  ownerEmailConfigured: boolean;
  ownerAuthUserFound: boolean | null;
  ownerUuidMatchesAuthEmail: boolean | null;
  ownerAuthEmailConfirmed: boolean | null;
  ownerProfileIsAdmin: boolean | null;
  ownerRegisteredInAppOwner: boolean | null;
  tablesExist: Record<string, boolean>;
}

/**
 * Read-only backend verification of Supabase integration & owner UUID/e-mail correspondence.
 * Never mutates data, never executes migrations, and never returns secrets.
 */
export async function verifyOwnerSupabaseConsistency(): Promise<SupabaseIntegrationStatusReport> {
  const { url, publishableKey, urlError } = getServerSupabaseConfig();
  const envOwner = getConfiguredEnvOwnerIdentity();
  const ownerId = envOwner.ownerUserId;
  const ownerIdValid = Boolean(ownerId && UUID_RE.test(ownerId));
  const primaryOwnerEmail = String(process.env.BLACK_STREAM_OWNER_EMAIL || '')
    .trim()
    .toLowerCase();

  const report: SupabaseIntegrationStatusReport = {
    urlConfigured: Boolean(String(process.env.VITE_SUPABASE_URL || '').trim()),
    urlValid: Boolean(url),
    urlError,
    publishableKeyConfigured: Boolean(publishableKey),
    serviceRoleConfigured: isSupabaseServiceRoleConfigured(),
    ownerUserIdConfigured: Boolean(ownerId),
    ownerUserIdValidUuid: ownerIdValid,
    ownerEmailConfigured: Boolean(primaryOwnerEmail),
    ownerAuthUserFound: null,
    ownerUuidMatchesAuthEmail: null,
    ownerAuthEmailConfirmed: null,
    ownerProfileIsAdmin: null,
    ownerRegisteredInAppOwner: null,
    tablesExist: {},
  };

  const client = getSupabaseServiceClient();
  if (!client) {
    return report;
  }

  if (ownerId && ownerIdValid) {
    try {
      const { data, error } = await client.auth.admin.getUserById(ownerId);
      if (!error && data?.user) {
        report.ownerAuthUserFound = true;
        const authEmail = (data.user.email || '').trim().toLowerCase();
        report.ownerUuidMatchesAuthEmail = primaryOwnerEmail
          ? authEmail === primaryOwnerEmail
          : null;
        report.ownerAuthEmailConfirmed = Boolean(
          data.user.email_confirmed_at || data.user.confirmed_at,
        );
      } else {
        report.ownerAuthUserFound = false;
        report.ownerUuidMatchesAuthEmail = false;
      }
    } catch {
      report.ownerAuthUserFound = null;
    }
  }

  const tablesToCheck = [
    'profiles',
    'user_customizations',
    'app_owner',
    'pix_settings',
    'pix_donations',
    'official_announcements',
  ];
  for (const tbl of tablesToCheck) {
    try {
      const { error } = await client.from(tbl).select('*').limit(1);
      report.tablesExist[tbl] = !error;
    } catch {
      report.tablesExist[tbl] = false;
    }
  }

  if (report.tablesExist.profiles && ownerId && ownerIdValid) {
    try {
      const { data: prof } = await client
        .from('profiles')
        .select('role')
        .eq('id', ownerId)
        .maybeSingle();
      report.ownerProfileIsAdmin = prof?.role === 'admin';
    } catch {
      report.ownerProfileIsAdmin = null;
    }
  }

  if (report.tablesExist.app_owner && ownerId && ownerIdValid) {
    try {
      const { data: ao } = await client
        .from('app_owner')
        .select('owner_user_id, owner_email')
        .eq('id', true)
        .maybeSingle();
      const rowMatchesId = ao?.owner_user_id === ownerId;
      const rowMatchesEmail =
        !primaryOwnerEmail ||
        (typeof ao?.owner_email === 'string' &&
          ao.owner_email.trim().toLowerCase() === primaryOwnerEmail);
      report.ownerRegisteredInAppOwner = Boolean(rowMatchesId && rowMatchesEmail);
    } catch {
      report.ownerRegisteredInAppOwner = null;
    }
  }

  return report;
}

export async function getRegisteredSupabaseOwnerUserId(): Promise<string | null> {
  const serviceOwner = await fetchOwnerRecordFromServiceRole();
  if (serviceOwner?.ownerUserId) {
    return serviceOwner.ownerUserId;
  }
  const envOwner = getConfiguredEnvOwnerIdentity();
  if (envOwner.ownerUserId && UUID_RE.test(envOwner.ownerUserId)) {
    return envOwner.ownerUserId;
  }
  return null;
}

export interface ExclusiveOwnerRegistrationResult {
  ok: boolean;
  ownerUserId: string | null;
  ownerEmail: string | null;
  message: string;
}

/**
 * Backend-only procedure to register the exclusive BLACK STREAM owner in Supabase
 * using BLACK_STREAM_OWNER_USER_ID + BLACK_STREAM_OWNER_EMAIL via SUPABASE_SERVICE_ROLE_KEY.
 * Verifies exact UUID + email correspondence in auth.users before calling public.register_exclusive_owner.
 */
export async function registerExclusiveOwnerFromEnv(): Promise<ExclusiveOwnerRegistrationResult> {
  const ownerId = String(process.env.BLACK_STREAM_OWNER_USER_ID || '').trim();
  const ownerEmail = String(process.env.BLACK_STREAM_OWNER_EMAIL || '')
    .trim()
    .toLowerCase();

  if (!ownerId || !UUID_RE.test(ownerId)) {
    return {
      ok: false,
      ownerUserId: null,
      ownerEmail: ownerEmail || null,
      message: 'BLACK_STREAM_OWNER_USER_ID não configurado ou UUID inválido.',
    };
  }
  if (!ownerEmail || !ownerEmail.includes('@')) {
    return {
      ok: false,
      ownerUserId: ownerId,
      ownerEmail: null,
      message: 'BLACK_STREAM_OWNER_EMAIL não configurado ou e-mail inválido.',
    };
  }

  const client = getSupabaseServiceClient();
  if (!client) {
    return {
      ok: false,
      ownerUserId: ownerId,
      ownerEmail,
      message: 'SUPABASE_SERVICE_ROLE_KEY ou URL do Supabase ausente no backend.',
    };
  }

  const { data: userData, error: userErr } =
    await client.auth.admin.getUserById(ownerId);
  if (userErr || !userData?.user) {
    return {
      ok: false,
      ownerUserId: ownerId,
      ownerEmail,
      message: 'Usuário proprietário não encontrado em auth.users.',
    };
  }

  const actualEmail = String(userData.user.email || '').trim().toLowerCase();
  if (!actualEmail || actualEmail !== ownerEmail) {
    return {
      ok: false,
      ownerUserId: ownerId,
      ownerEmail,
      message:
        'O e-mail de BLACK_STREAM_OWNER_EMAIL não corresponde ao UUID de BLACK_STREAM_OWNER_USER_ID.',
    };
  }

  const { error: rpcErr } = await client.rpc('register_exclusive_owner', {
    target_owner_id: ownerId,
    target_owner_email: ownerEmail,
  });
  if (rpcErr) {
    return {
      ok: false,
      ownerUserId: ownerId,
      ownerEmail,
      message: `Falha ao registrar proprietário exclusivo: ${rpcErr.message}`,
    };
  }

  cachedOwnerRecord = null;
  return {
    ok: true,
    ownerUserId: ownerId,
    ownerEmail,
    message: 'Proprietário exclusivo registrado com segurança no Supabase.',
  };
}

export interface ExclusiveOwnerEdgeRegistrationResult
  extends ExclusiveOwnerRegistrationResult {
  status: number | null;
  alreadyRegistered: boolean;
}

export interface InvokeExclusiveOwnerEdgeOptions {
  fetchImpl?: typeof fetch;
  verifyAuthIdentity?: (
    ownerId: string,
    ownerEmail: string,
  ) => Promise<{ ok: boolean; message?: string }>;
}

const MIN_BOOTSTRAP_SECRET_LENGTH = 16;

export function getServerBootstrapSecret(): string {
  return String(process.env.BLACK_STREAM_BOOTSTRAP_SECRET || '').trim();
}

/**
 * Server-only helper used by the operational CLI script (`npm run owner:register`).
 * Validates the configured owner identity against `auth.users` using `SUPABASE_SERVICE_ROLE_KEY`
 * locally on the server, then sends a server-to-server POST to the Supabase Edge Function
 * `register-exclusive-owner` authenticated exclusively via `x-bootstrap-secret`
 * (`BLACK_STREAM_BOOTSTRAP_SECRET`).
 */
export async function invokeRegisterExclusiveOwnerEdgeFunction(
  options?: InvokeExclusiveOwnerEdgeOptions,
): Promise<ExclusiveOwnerEdgeRegistrationResult> {
  const { url, urlError } = getServerSupabaseConfig();
  const serviceRoleKey = getServerSupabaseServiceRoleKey();
  const bootstrapSecret = getServerBootstrapSecret();
  const ownerId = String(process.env.BLACK_STREAM_OWNER_USER_ID || '').trim();
  const ownerEmail = String(process.env.BLACK_STREAM_OWNER_EMAIL || '')
    .trim()
    .toLowerCase();

  if (!url) {
    return {
      ok: false,
      status: null,
      alreadyRegistered: false,
      ownerUserId: ownerId || null,
      ownerEmail: ownerEmail || null,
      message:
        urlError ||
        'VITE_SUPABASE_URL não configurada ou inválida no ambiente do servidor.',
    };
  }

  if (!serviceRoleKey) {
    return {
      ok: false,
      status: null,
      alreadyRegistered: false,
      ownerUserId: ownerId || null,
      ownerEmail: ownerEmail || null,
      message: 'SUPABASE_SERVICE_ROLE_KEY não configurada no servidor.',
    };
  }

  if (!bootstrapSecret || bootstrapSecret.length < MIN_BOOTSTRAP_SECRET_LENGTH) {
    return {
      ok: false,
      status: null,
      alreadyRegistered: false,
      ownerUserId: ownerId || null,
      ownerEmail: ownerEmail || null,
      message:
        'BLACK_STREAM_BOOTSTRAP_SECRET não configurado ou curto demais (mínimo de 16 caracteres).',
    };
  }

  if (!ownerId || !UUID_RE.test(ownerId)) {
    return {
      ok: false,
      status: null,
      alreadyRegistered: false,
      ownerUserId: null,
      ownerEmail: ownerEmail || null,
      message: 'BLACK_STREAM_OWNER_USER_ID não configurado ou UUID inválido.',
    };
  }

  if (!ownerEmail || !ownerEmail.includes('@')) {
    return {
      ok: false,
      status: null,
      alreadyRegistered: false,
      ownerUserId: ownerId,
      ownerEmail: null,
      message: 'BLACK_STREAM_OWNER_EMAIL não configurado ou e-mail inválido.',
    };
  }

  // 1. Validate owner UUID + email correspondence in auth.users before calling the Edge Function
  if (options?.verifyAuthIdentity) {
    const check = await options.verifyAuthIdentity(ownerId, ownerEmail);
    if (!check.ok) {
      return {
        ok: false,
        status: null,
        alreadyRegistered: false,
        ownerUserId: ownerId,
        ownerEmail,
        message:
          check.message ||
          'A identidade do proprietário não pôde ser confirmada em auth.users.',
      };
    }
  } else {
    const client = getSupabaseServiceClient();
    if (!client) {
      return {
        ok: false,
        status: null,
        alreadyRegistered: false,
        ownerUserId: ownerId,
        ownerEmail,
        message: 'Cliente administrativo do Supabase indisponível no servidor.',
      };
    }

    const { data: userData, error: userErr } =
      await client.auth.admin.getUserById(ownerId);
    if (userErr || !userData?.user) {
      return {
        ok: false,
        status: null,
        alreadyRegistered: false,
        ownerUserId: ownerId,
        ownerEmail,
        message:
          'Usuário proprietário não encontrado em auth.users para o UUID de BLACK_STREAM_OWNER_USER_ID.',
      };
    }

    const actualEmail = String(userData.user.email || '').trim().toLowerCase();
    if (!actualEmail || actualEmail !== ownerEmail) {
      return {
        ok: false,
        status: null,
        alreadyRegistered: false,
        ownerUserId: ownerId,
        ownerEmail,
        message:
          'O e-mail de BLACK_STREAM_OWNER_EMAIL não corresponde ao UUID de BLACK_STREAM_OWNER_USER_ID em auth.users.',
      };
    }
  }

  // 2. Server-to-server invocation of Supabase Edge Function register-exclusive-owner
  const fetchFn = options?.fetchImpl ?? globalThis.fetch;
  const endpoint = `${url}/functions/v1/register-exclusive-owner`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);

  try {
    const res = await fetchFn(endpoint, {
      method: 'POST',
      headers: {
        'x-bootstrap-secret': bootstrapSecret,
        'Content-Type': 'application/json',
      },
      body: '{}',
      signal: controller.signal,
    });

    let payload: {
      ok?: unknown;
      alreadyRegistered?: unknown;
      message?: unknown;
      error?: unknown;
    } = {};

    try {
      payload = (await res.json()) as typeof payload;
    } catch {
      payload = {};
    }

    if (!res.ok || payload.ok !== true) {
      const safeMessage =
        typeof payload.error === 'string' && payload.error.trim()
          ? payload.error.trim()
          : typeof payload.message === 'string' && payload.message.trim()
            ? payload.message.trim()
            : `A Edge Function register-exclusive-owner retornou HTTP ${res.status}.`;
      return {
        ok: false,
        status: res.status,
        alreadyRegistered: false,
        ownerUserId: ownerId,
        ownerEmail,
        message: safeMessage,
      };
    }

    cachedOwnerRecord = null;
    const alreadyRegistered = payload.alreadyRegistered === true;
    const safeMessage =
      typeof payload.message === 'string' && payload.message.trim()
        ? payload.message.trim()
        : 'Proprietário exclusivo registrado com segurança no Supabase via Edge Function.';

    return {
      ok: true,
      status: res.status,
      alreadyRegistered,
      ownerUserId: ownerId,
      ownerEmail,
      message: safeMessage,
    };
  } catch (err: unknown) {
    const errMsg =
      err instanceof Error && err.name === 'AbortError'
        ? 'Tempo limite excedido ao chamar a Edge Function register-exclusive-owner.'
        : 'Falha de rede ao chamar a Edge Function register-exclusive-owner.';
    return {
      ok: false,
      status: null,
      alreadyRegistered: false,
      ownerUserId: ownerId,
      ownerEmail,
      message: errMsg,
    };
  } finally {
    clearTimeout(timer);
  }
}

export function createSupabasePixPersistenceAdapter(): PixSupabasePersistenceAdapter {
  return {
    isEnabled(): boolean {
      return isSupabaseServiceRoleConfigured();
    },

    async loadSettings(): Promise<SupabasePixSettingsRow | null> {
      const client = getSupabaseServiceClient();
      if (!client) return null;
      const { data, error } = await client
        .from('pix_settings')
        .select('*')
        .eq('id', true)
        .maybeSingle();
      if (error || !data) return null;
      return data as SupabasePixSettingsRow;
    },

    async saveSettings(row: SupabasePixSettingsRow): Promise<void> {
      const client = getSupabaseServiceClient();
      if (!client) return;
      const ownerId =
        row.owner_user_id || (await getRegisteredSupabaseOwnerUserId());
      const { error } = await client.from('pix_settings').upsert(
        {
          ...row,
          id: true,
          owner_user_id: ownerId,
          updated_at: row.updated_at || new Date().toISOString(),
        },
        { onConflict: 'id' },
      );
      if (error) {
        throw new Error(`Supabase pix_settings save failed: ${error.message}`);
      }
    },

    async loadDonations(limit = 1000): Promise<SupabasePixDonationRow[]> {
      const client = getSupabaseServiceClient();
      if (!client) return [];
      const { data, error } = await client
        .from('pix_donations')
        .select('*')
        .order('created_at', { ascending: false })
        .limit(limit);
      if (error || !Array.isArray(data)) return [];
      return data as SupabasePixDonationRow[];
    },

    async upsertDonation(
      row: SupabasePixDonationRow,
      options?: { ignoreDuplicates?: boolean },
    ): Promise<void> {
      const client = getSupabaseServiceClient();
      if (!client) return;
      const safeDonorId =
        row.donor_user_id && UUID_RE.test(row.donor_user_id)
          ? row.donor_user_id
          : null;
      const { error } = await client.from('pix_donations').upsert(
        {
          ...row,
          donor_user_id: safeDonorId,
          updated_at: new Date().toISOString(),
        },
        {
          onConflict: 'id',
          ignoreDuplicates: Boolean(options?.ignoreDuplicates),
        },
      );
      if (error) {
        throw new Error(`Supabase pix_donations upsert failed: ${error.message}`);
      }
    },

    async loadWebhookEventKeys(limit = 2000): Promise<string[]> {
      const client = getSupabaseServiceClient();
      if (!client) return [];
      const { data, error } = await client
        .from('pix_webhook_events')
        .select('event_key')
        .order('received_at', { ascending: false })
        .limit(limit);
      if (error || !Array.isArray(data)) return [];
      return data
        .map((r) => (r as { event_key?: unknown }).event_key)
        .filter((k): k is string => typeof k === 'string' && Boolean(k));
    },

    async insertWebhookEvent(row: SupabasePixWebhookEventRow): Promise<void> {
      const client = getSupabaseServiceClient();
      if (!client) return;
      await client.from('pix_webhook_events').upsert(
        {
          event_key: row.event_key,
          provider: row.provider,
          provider_charge_id: row.provider_charge_id,
          received_at: row.received_at || new Date().toISOString(),
        },
        { onConflict: 'event_key', ignoreDuplicates: true },
      );
    },
  };
}

function mapSupabaseAnnouncementRow(row: {
  id: string;
  version: string;
  title: string;
  summary: string;
  features: unknown;
  improvements: unknown;
  fixes: unknown;
  status: string;
  created_by_user_id: string;
  created_by_name: string;
  created_at: string;
  updated_at: string;
  published_at: string | null;
}): OfficialAnnouncement {
  return {
    id: row.id,
    version: row.version,
    title: row.title,
    summary: row.summary || '',
    features: Array.isArray(row.features) ? row.features.map(String) : [],
    improvements: Array.isArray(row.improvements)
      ? row.improvements.map(String)
      : [],
    fixes: Array.isArray(row.fixes) ? row.fixes.map(String) : [],
    status: row.status === 'published' ? 'published' : 'draft',
    createdByUserId: row.created_by_user_id,
    createdByName: row.created_by_name,
    createdAt: Date.parse(row.created_at) || Date.now(),
    updatedAt: Date.parse(row.updated_at) || Date.now(),
    publishedAt: row.published_at ? Date.parse(row.published_at) : null,
  };
}

export async function fetchAllAnnouncementsFromSupabase(): Promise<
  OfficialAnnouncement[] | null
> {
  const client = getSupabaseServiceClient();
  if (!client) return null;
  try {
    const { data, error } = await client
      .from('official_announcements')
      .select('*')
      .order('updated_at', { ascending: false })
      .limit(100);
    if (error || !Array.isArray(data)) return null;
    return data.map((row) =>
      mapSupabaseAnnouncementRow(row as Parameters<typeof mapSupabaseAnnouncementRow>[0]),
    );
  } catch {
    return null;
  }
}

export async function syncAnnouncementToSupabase(
  announcement: OfficialAnnouncement,
): Promise<boolean> {
  const client = getSupabaseServiceClient();
  if (!client) return false;
  try {
    const { error } = await client.from('official_announcements').upsert(
      {
        id: announcement.id,
        version: announcement.version,
        title: announcement.title,
        summary: announcement.summary,
        features: announcement.features,
        improvements: announcement.improvements,
        fixes: announcement.fixes,
        status: announcement.status,
        created_by_user_id: announcement.createdByUserId,
        created_by_name: announcement.createdByName,
        created_at: new Date(announcement.createdAt).toISOString(),
        updated_at: new Date(announcement.updatedAt).toISOString(),
        published_at: announcement.publishedAt
          ? new Date(announcement.publishedAt).toISOString()
          : null,
      },
      { onConflict: 'id' },
    );
    return !error;
  } catch {
    return false;
  }
}

export async function deleteAnnouncementFromSupabase(
  announcementId: string,
): Promise<boolean> {
  const client = getSupabaseServiceClient();
  if (!client) return false;
  try {
    const { error } = await client
      .from('official_announcements')
      .delete()
      .eq('id', announcementId);
    return !error;
  } catch {
    return false;
  }
}
