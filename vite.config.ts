import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import {defineConfig, loadEnv, type Plugin} from 'vite';
import {
  isDeprecatedPublicApiUrl,
  OFFICIAL_PRODUCTION_API_URL,
  resolvePublicBuildEnv,
} from './scripts/publicBuildEnv';

function desktopRuntimeEnvPlugin(): Plugin {
  let resolvedApiBaseUrl: string | null = null;
  let resolvedUpdateFeedUrl: string | null = null;
  let hadDeprecatedRenderApiUrl = false;
  let isSilent = false;
  let isBuild = false;

  return {
    name: 'black-stream-desktop-runtime-env',
    config(userConfig, env) {
      const envDir = userConfig.envDir
        ? path.resolve(userConfig.root || __dirname, userConfig.envDir)
        : __dirname;
      const viteLoaded = loadEnv(env.mode, envDir, 'VITE_');
      const rawApiCandidate =
        process.env.VITE_BLACK_STREAM_API_URL || viteLoaded.VITE_BLACK_STREAM_API_URL;
      hadDeprecatedRenderApiUrl = isDeprecatedPublicApiUrl(rawApiCandidate);
      const publicEnv = resolvePublicBuildEnv(env.mode, envDir, process.env);
      resolvedApiBaseUrl = publicEnv.apiBaseUrl;
      resolvedUpdateFeedUrl = publicEnv.updateFeedUrl;

      const define: Record<string, string> = {
        __BLACK_STREAM_BUILD_API_URL__: JSON.stringify(publicEnv.apiBaseUrl ?? ''),
      };

      if (publicEnv.apiBaseUrl) {
        define['import.meta.env.VITE_BLACK_STREAM_API_URL'] = JSON.stringify(
          publicEnv.apiBaseUrl,
        );
      } else if (hadDeprecatedRenderApiUrl) {
        // Explicitly clear any stale Render env var so Vite never inlines it into JS bundles
        define['import.meta.env.VITE_BLACK_STREAM_API_URL'] = JSON.stringify('');
      }
      // Recover public Supabase vars if Windows BOM/UTF-16 prevented Vite loadEnv from reading them
      if (publicEnv.supabaseUrl && !viteLoaded.VITE_SUPABASE_URL) {
        define['import.meta.env.VITE_SUPABASE_URL'] = JSON.stringify(
          publicEnv.supabaseUrl,
        );
      }
      if (
        publicEnv.supabasePublishableKey &&
        !viteLoaded.VITE_SUPABASE_PUBLISHABLE_KEY
      ) {
        define['import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY'] = JSON.stringify(
          publicEnv.supabasePublishableKey,
        );
      }
      if (publicEnv.supabaseAnonKey && !viteLoaded.VITE_SUPABASE_ANON_KEY) {
        define['import.meta.env.VITE_SUPABASE_ANON_KEY'] = JSON.stringify(
          publicEnv.supabaseAnonKey,
        );
      }

      return {define};
    },
    configResolved(config) {
      isSilent = config.logLevel === 'silent';
      isBuild = config.command === 'build';
    },
    generateBundle() {
      if (!isBuild) return;
      const manifestPayload: Record<string, string | null> = {
        apiBaseUrl: resolvedApiBaseUrl ?? null,
      };
      if (resolvedUpdateFeedUrl) {
        manifestPayload.updateFeedUrl = resolvedUpdateFeedUrl;
      }
      this.emitFile({
        type: 'asset',
        fileName: 'desktop-runtime.json',
        source: `${JSON.stringify(manifestPayload, null, 2)}\n`,
      });
    },
    closeBundle() {
      if (isBuild && !isSilent) {
        if (hadDeprecatedRenderApiUrl && !resolvedApiBaseUrl) {
          console.warn(
            `[BLACK STREAM] AVISO: VITE_BLACK_STREAM_API_URL apontava para o Render legado e foi ignorada. Configure ${OFFICIAL_PRODUCTION_API_URL}.`,
          );
        }
        console.log(
          `[BLACK STREAM] Build API URL: ${resolvedApiBaseUrl ?? '(same-origin / não configurada)'}`,
        );
        if (resolvedUpdateFeedUrl) {
          console.log(`[BLACK STREAM] Update Feed URL: ${resolvedUpdateFeedUrl}`);
        }
      }
    },
  };
}

export default defineConfig(() => {
  return {
    plugins: [react(), tailwindcss(), desktopRuntimeEnvPlugin()],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    build: {
      sourcemap: false,
      emptyOutDir: true,
      rollupOptions: {
        output: {
          manualChunks(id) {
            if (!id.includes('node_modules')) return undefined;
            if (id.includes('/livekit-client/')) return 'livekit-vendor';
            if (id.includes('/@supabase/')) return 'supabase-vendor';
            if (id.includes('/lucide-react/')) return 'lucide-vendor';
            if (
              id.includes('/react/') ||
              id.includes('/react-dom/') ||
              id.includes('/scheduler/')
            ) {
              return 'react-vendor';
            }
            return undefined;
          },
        },
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
