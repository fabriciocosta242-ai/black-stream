import { createClient } from 'npm:@supabase/supabase-js@2';

/**
 * BLACK STREAM — Supabase Edge Function: register-exclusive-owner
 *
 * Server-to-server exclusive owner bootstrap procedure.
 *
 * Security guarantees:
 * - Accepts POST requests only; never emits wildcard CORS headers (not a browser endpoint).
 * - Authenticates callers exclusively via `x-bootstrap-secret: <BLACK_STREAM_BOOTSTRAP_SECRET>`
 *   using constant-time comparison (fail-closed), without comparing server-side `sb_secret_*`
 *   keys against the Edge Function runtime's auto-injected `SUPABASE_SERVICE_ROLE_KEY`.
 * - Uses the auto-injected `SUPABASE_SERVICE_ROLE_KEY` strictly internally to create the
 *   admin Supabase client and invoke the existing PostgreSQL RPC
 *   `public.register_exclusive_owner(target_owner_id, target_owner_email)`.
 * - Completely ignores request body and query parameters.
 * - Reads target owner identity strictly from Edge Function secrets:
 *     - BLACK_STREAM_OWNER_USER_ID
 *     - BLACK_STREAM_OWNER_EMAIL
 * - Validates exact UUID + email correspondence in auth.users before invoking the RPC.
 * - Never overwrites or creates a second owner; idempotent for the confirmed exclusive owner.
 */

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MIN_BOOTSTRAP_SECRET_LENGTH = 16;

function jsonResponse(
  status: number,
  payload: Record<string, unknown>,
  extraHeaders?: Record<string, string>,
): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...(extraHeaders ?? {}),
    },
  });
}

async function sha256Bytes(value: string): Promise<Uint8Array> {
  const encoded = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest('SHA-256', encoded);
  return new Uint8Array(digest);
}

async function timingSafeEqualStrings(
  provided: string,
  expected: string,
): Promise<boolean> {
  if (!provided || !expected) {
    return false;
  }
  const [a, b] = await Promise.all([
    sha256Bytes(provided),
    sha256Bytes(expected),
  ]);
  if (a.length !== b.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method !== 'POST') {
    return jsonResponse(
      405,
      { ok: false, error: 'Método não permitido. Utilize POST.' },
      { Allow: 'POST' },
    );
  }

  const supabaseUrl = (Deno.env.get('SUPABASE_URL') ?? '').trim();
  const serviceRoleKey = (Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '').trim();
  const bootstrapSecret = (Deno.env.get('BLACK_STREAM_BOOTSTRAP_SECRET') ?? '').trim();
  const ownerUserId = (Deno.env.get('BLACK_STREAM_OWNER_USER_ID') ?? '').trim();
  const ownerEmail = (Deno.env.get('BLACK_STREAM_OWNER_EMAIL') ?? '')
    .trim()
    .toLowerCase();

  if (
    !supabaseUrl ||
    !serviceRoleKey ||
    !bootstrapSecret ||
    bootstrapSecret.length < MIN_BOOTSTRAP_SECRET_LENGTH
  ) {
    return jsonResponse(500, {
      ok: false,
      error:
        'Configuração de ambiente segura incompleta na Edge Function (verifique SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY e BLACK_STREAM_BOOTSTRAP_SECRET).',
    });
  }

  const providedBootstrapSecret = (
    req.headers.get('x-bootstrap-secret') ?? ''
  ).trim();

  if (!providedBootstrapSecret) {
    return jsonResponse(401, {
      ok: false,
      error: 'Credencial de bootstrap obrigatória ausente.',
    });
  }

  const bootstrapSecretValid = await timingSafeEqualStrings(
    providedBootstrapSecret,
    bootstrapSecret,
  );

  if (!bootstrapSecretValid) {
    return jsonResponse(403, {
      ok: false,
      error: 'Acesso negado: segredo de bootstrap inválido.',
    });
  }

  if (!ownerUserId || !UUID_RE.test(ownerUserId)) {
    return jsonResponse(500, {
      ok: false,
      error: 'BLACK_STREAM_OWNER_USER_ID ausente ou UUID inválido nos secrets da função.',
    });
  }

  if (!ownerEmail || !ownerEmail.includes('@')) {
    return jsonResponse(500, {
      ok: false,
      error: 'BLACK_STREAM_OWNER_EMAIL ausente ou e-mail inválido nos secrets da função.',
    });
  }

  const adminClient = createClient(supabaseUrl, serviceRoleKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });

  // 1. Validate exact UUID + email correspondence in auth.users
  const { data: userData, error: userErr } =
    await adminClient.auth.admin.getUserById(ownerUserId);

  if (userErr || !userData?.user) {
    return jsonResponse(404, {
      ok: false,
      error:
        'Usuário proprietário não encontrado em auth.users para o UUID informado.',
    });
  }

  const actualEmail = String(userData.user.email ?? '')
    .trim()
    .toLowerCase();

  if (!actualEmail || actualEmail !== ownerEmail) {
    return jsonResponse(409, {
      ok: false,
      error:
        'O e-mail configurado em BLACK_STREAM_OWNER_EMAIL não corresponde ao UUID em auth.users.',
    });
  }

  // 2. Check singleton public.app_owner for existing owner / idempotency
  const { data: existingOwner, error: existingOwnerErr } = await adminClient
    .from('app_owner')
    .select('owner_user_id, owner_email')
    .eq('id', true)
    .maybeSingle();

  if (existingOwnerErr) {
    return jsonResponse(500, {
      ok: false,
      error: 'Falha ao consultar o registro atual em public.app_owner.',
    });
  }

  if (existingOwner && existingOwner.owner_user_id) {
    if (existingOwner.owner_user_id !== ownerUserId) {
      return jsonResponse(409, {
        ok: false,
        error:
          'Já existe outro proprietário exclusivo registrado em public.app_owner.',
      });
    }

    const { data: existingProfile } = await adminClient
      .from('profiles')
      .select('role')
      .eq('id', ownerUserId)
      .maybeSingle();

    if (existingProfile?.role === 'admin') {
      return jsonResponse(200, {
        ok: true,
        alreadyRegistered: true,
        ownerUserId,
        ownerEmail,
        message:
          'Proprietário exclusivo já está registrado em public.app_owner e confirmado como admin.',
      });
    }
  }

  // 3. Call the existing PostgreSQL RPC public.register_exclusive_owner (unchanged)
  const { error: rpcErr } = await adminClient.rpc('register_exclusive_owner', {
    target_owner_id: ownerUserId,
    target_owner_email: ownerEmail,
  });

  if (rpcErr) {
    const isConflict = /já existe outro proprietário/i.test(
      rpcErr.message ?? '',
    );
    return jsonResponse(isConflict ? 409 : 500, {
      ok: false,
      error: isConflict
        ? 'Já existe outro proprietário exclusivo registrado em public.app_owner.'
        : `Falha ao executar register_exclusive_owner: ${rpcErr.message}`,
    });
  }

  return jsonResponse(200, {
    ok: true,
    alreadyRegistered: false,
    ownerUserId,
    ownerEmail,
    message:
      'Proprietário exclusivo registrado com segurança no Supabase via Edge Function.',
  });
});
