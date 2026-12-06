import dotenv from 'dotenv';
import { invokeRegisterExclusiveOwnerEdgeFunction } from '../src/server/supabaseAdmin.ts';

dotenv.config({ path: '.env.local', quiet: true });
dotenv.config({ path: '.env', quiet: true });

/**
 * BLACK STREAM — Operational Server-Only Script: Exclusive Owner Registration
 *
 * Run exclusively in the trusted server environment:
 *   npm run owner:register
 *
 * Required server environment variables:
 *   - VITE_SUPABASE_URL (or SUPABASE_URL)
 *   - SUPABASE_SERVICE_ROLE_KEY
 *   - BLACK_STREAM_OWNER_USER_ID
 *   - BLACK_STREAM_OWNER_EMAIL
 *   - BLACK_STREAM_BOOTSTRAP_SECRET
 *
 * Security notes:
 * - Never exposes or prints SUPABASE_SERVICE_ROLE_KEY or BLACK_STREAM_BOOTSTRAP_SECRET.
 * - Validates owner UUID + email against auth.users before invoking the Supabase Edge Function
 *   `register-exclusive-owner`, which invokes the existing `public.register_exclusive_owner` RPC.
 */

const REQUIRED_PRIVATE_VARS = [
  'SUPABASE_SERVICE_ROLE_KEY',
  'BLACK_STREAM_OWNER_USER_ID',
  'BLACK_STREAM_OWNER_EMAIL',
  'BLACK_STREAM_BOOTSTRAP_SECRET',
] as const;

async function main(): Promise<void> {
  const missingVars: string[] = [];
  if (
    !String(process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL || '').trim()
  ) {
    missingVars.push('VITE_SUPABASE_URL');
  }
  for (const key of REQUIRED_PRIVATE_VARS) {
    if (!String(process.env[key] || '').trim()) {
      missingVars.push(key);
    }
  }

  if (missingVars.length > 0) {
    console.error(
      `[BLACK STREAM] Variáveis ausentes no ambiente do terminal para executar owner:register: ${missingVars.join(', ')}.`,
    );
    process.exitCode = 1;
    return;
  }

  const result = await invokeRegisterExclusiveOwnerEdgeFunction();

  if (!result.ok) {
    console.error(
      `[BLACK STREAM] Falha no registro do proprietário exclusivo (HTTP ${result.status ?? 'N/A'}): ${result.message}`,
    );
    process.exitCode = 1;
    return;
  }

  const modeLabel = result.alreadyRegistered
    ? 'já registrado (idempotente)'
    : 'registrado com sucesso';

  console.log(
    `[BLACK STREAM] Proprietário exclusivo ${modeLabel}: ${result.ownerEmail} (${result.ownerUserId}).`,
  );
}

main().catch((err: unknown) => {
  const message =
    err instanceof Error ? err.message : 'Erro inesperado durante o registro.';
  console.error(
    `[BLACK STREAM] Erro fatal no script operacional de registro: ${message}`,
  );
  process.exitCode = 1;
});
