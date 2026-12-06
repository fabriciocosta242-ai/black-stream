export interface SupabaseUrlValidationResult {
  ok: boolean;
  normalizedUrl: string;
  error?: string;
}

const LOCAL_DEV_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

/**
 * Strictly validates that VITE_SUPABASE_URL is the clean root Project URL
 * (e.g. https://<project-ref>.supabase.co) without dashboard paths, API subpaths
 * (/auth/v1, /rest/v1, /storage/v1), query strings, or hash fragments.
 *
 * Prevents the Supabase Auth / Kong error:
 * "Invalid path specified in the request URL" / "Caminho inválido especificado na URL da solicitação".
 */
export function validateSupabaseProjectUrl(
  rawUrl: string | null | undefined,
): SupabaseUrlValidationResult {
  const trimmed = String(rawUrl ?? '').trim();
  if (!trimmed) {
    return {
      ok: false,
      normalizedUrl: '',
      error:
        'VITE_SUPABASE_URL não foi configurada. Informe a Project URL raiz no formato https://<project-ref>.supabase.co.',
    };
  }

  // Detect common copy/paste issues such as surrounding quotes or internal whitespace
  if (/^['"]|['"]$/.test(trimmed) || /\s/.test(trimmed)) {
    return {
      ok: false,
      normalizedUrl: '',
      error:
        'VITE_SUPABASE_URL contém espaços ou aspas inválidas. Informe apenas https://<project-ref>.supabase.co.',
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      ok: false,
      normalizedUrl: '',
      error:
        'VITE_SUPABASE_URL inválida. Use a Project URL raiz no formato https://<project-ref>.supabase.co.',
    };
  }

  const isLocalHost = LOCAL_DEV_HOSTS.has(parsed.hostname.toLowerCase());
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLocalHost)) {
    return {
      ok: false,
      normalizedUrl: '',
      error:
        'VITE_SUPABASE_URL deve usar HTTPS no formato https://<project-ref>.supabase.co.',
    };
  }

  if (parsed.username || parsed.password) {
    return {
      ok: false,
      normalizedUrl: '',
      error:
        'VITE_SUPABASE_URL não pode conter credenciais na URL. Use apenas https://<project-ref>.supabase.co.',
    };
  }

  const hostLower = parsed.hostname.toLowerCase();
  if (
    hostLower === 'supabase.com' ||
    hostLower === 'www.supabase.com' ||
    hostLower === 'app.supabase.com'
  ) {
    return {
      ok: false,
      normalizedUrl: '',
      error:
        'VITE_SUPABASE_URL está apontando para o painel do Supabase (supabase.com/dashboard). Em Project Settings → Data API, copie a Project URL raiz no formato https://<project-ref>.supabase.co.',
    };
  }

  if (parsed.search || parsed.hash) {
    return {
      ok: false,
      normalizedUrl: '',
      error:
        'VITE_SUPABASE_URL não deve conter parâmetros (?...) ou fragmentos (#...). Use apenas a URL raiz https://<project-ref>.supabase.co.',
    };
  }

  // Reject any non-root path such as /auth/v1, /rest/v1, /storage/v1, /v1, /dashboard/...
  const cleanPathname = parsed.pathname.replace(/\/+$/, '');
  if (cleanPathname !== '') {
    return {
      ok: false,
      normalizedUrl: '',
      error: `VITE_SUPABASE_URL contém um caminho extra ("${parsed.pathname}") que causa o erro "Caminho inválido especificado na URL da solicitação". Use somente a Project URL raiz: ${parsed.origin}`,
    };
  }

  return {
    ok: true,
    normalizedUrl: parsed.origin,
  };
}
