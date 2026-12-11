import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  DEFAULT_BLACK_BOOST_CONFIG,
  DEFAULT_USER_PREFERENCES,
  hexToRgbTuple,
} from '../src/lib/preferences.ts';
import {
  DEFAULT_CHAT_CUSTOMIZATION,
  DEFAULT_PROFILE_CUSTOMIZATION,
  DEFAULT_PROFILE_PRIVACY,
} from '../src/lib/profilePresets.ts';
import { createDefaultShortcutMap } from '../src/lib/shortcuts.ts';
import {
  ensureFreshSupabaseSession,
  isSupabaseKeepSignedIn,
  setSupabaseClientOverride,
} from '../src/lib/supabaseClient.ts';
import {
  subscribeSupabaseAuthEvents,
  supabaseFetchCurrentUser,
  supabaseFetchFriendsSnapshot,
  supabaseFetchUserPublicProfile,
  supabaseLoginAccount,
  supabaseLogoutAccount,
  supabaseRegisterAccount,
  supabaseRequestPasswordReset,
  supabaseSavePlayerSettings,
  supabaseSavePreferences,
  supabaseUpdatePassword,
  supabaseUpdateProfile,
} from '../src/lib/supabaseData.ts';
import {
  assertUserOwnsStoragePath,
  clearSignedUrlCache,
  isSupabaseMediaRef,
  resolveSupabaseMediaUrl,
  uploadMediaVariantsToSupabase,
} from '../src/lib/supabaseStorage.ts';
import {
  DEFAULT_VISUAL_CONTROLS,
  DEFAULT_VISUAL_THEME,
  VISUAL_EFFECT_STYLES,
} from '../src/lib/visualEffects.ts';
import { setSupabaseVerifierOverride } from '../src/server/supabaseVerifier.ts';

class MemoryWebStorage {
  private map = new Map<string, string>();
  get length(): number {
    return this.map.size;
  }
  key(index: number): string | null {
    return Array.from(this.map.keys())[index] ?? null;
  }
  getItem(key: string): string | null {
    return this.map.has(key) ? (this.map.get(key) ?? null) : null;
  }
  setItem(key: string, value: string): void {
    this.map.set(key, String(value));
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
  clear(): void {
    this.map.clear();
  }
  keys(): string[] {
    return Array.from(this.map.keys());
  }
}

interface MockAuthUserRecord {
  id: string;
  email: string;
  password: string;
  user_metadata: Record<string, unknown>;
}

/**
 * Stateful in-memory Supabase harness with strict RLS & Storage folder isolation.
 */
function createStatefulSupabaseHarness() {
  const localStorage = new MemoryWebStorage();
  const sessionStorage = new MemoryWebStorage();
  const authUsers = new Map<string, MockAuthUserRecord>();
  const profiles = new Map<string, Record<string, unknown>>();
  const publicProfiles = new Map<string, Record<string, unknown>>();
  const customizations = new Map<string, Record<string, unknown>>();
  const storageObjects = new Map<
    string,
    { bytes: Uint8Array; contentType: string }
  >();
  const authListeners = new Set<(event: string, session: unknown) => void>();
  const passwordResetEmails: string[] = [];

  let userSeq = 0;
  let tokenSeq = 0;
  let currentSession: {
    access_token: string;
    refresh_token: string;
    expires_at: number;
    user: {
      id: string;
      email: string;
      user_metadata: Record<string, unknown>;
    };
  } | null = null;

  function toPublicProjection(
    prof: Record<string, unknown>,
    cust?: Record<string, unknown>,
  ): Record<string, unknown> {
    return {
      id: prof.id,
      name: prof.name,
      username: prof.username,
      bio: prof.bio,
      avatar_url: prof.avatar_url,
      banner_url: prof.banner_url,
      presence_status: prof.presence_status,
      privacy: structuredClone(prof.privacy),
      profile_customization: structuredClone(cust?.profile_customization ?? {}),
      last_seen_at: prof.last_seen_at,
    };
  }

  function syncPublicProjection(uid: string): void {
    const prof = profiles.get(uid);
    if (!prof) return;
    const cust = customizations.get(uid);
    publicProfiles.set(uid, toPublicProjection(prof, cust));
  }

  function persistSessionToBrowserStorage(
    session: typeof currentSession,
  ): void {
    const key = 'sb-blackstream-test-auth-token';
    const rawFlag = localStorage.getItem('bs_supabase_keep_signed_in');
    const preferLocal = rawFlag !== '0';
    if (!session) {
      localStorage.removeItem(key);
      sessionStorage.removeItem(key);
      return;
    }
    if (preferLocal) {
      localStorage.setItem(key, JSON.stringify(session));
      sessionStorage.removeItem(key);
    } else {
      sessionStorage.setItem(key, JSON.stringify(session));
      localStorage.removeItem(key);
    }
  }

  function emitAuth(event: string): void {
    for (const cb of authListeners) {
      cb(event, currentSession);
    }
  }

  function findAuthByEmail(email: string): MockAuthUserRecord | null {
    const clean = email.trim().toLowerCase();
    for (const rec of authUsers.values()) {
      if (rec.email === clean) return rec;
    }
    return null;
  }

  function requireUid(): string {
    if (!currentSession?.user?.id) {
      throw new Error('RLS violation: unauthenticated request');
    }
    return currentSession.user.id;
  }

  function makeTableQuery(table: string) {
    const filters: Array<{ col: string; val: unknown; op: 'eq' | 'in' }> = [];
    let pendingOp: 'select' | 'update' | 'upsert' = 'select';
    let payload: Record<string, unknown> | null = null;

    const execute = async (expectArray = false): Promise<{
      data: unknown;
      error: { message: string } | null;
    }> => {
      try {
        const uid = requireUid();
        const store =
          table === 'profiles'
            ? profiles
            : table === 'public_profiles'
              ? publicProfiles
              : table === 'user_customizations'
                ? customizations
                : null;
        if (!store) {
          return { data: [], error: null };
        }

        const keyCol = table === 'user_customizations' ? 'user_id' : 'id';
        const targetIdFilter = filters.find((f) => f.col === keyCol && f.op === 'eq');
        const targetInFilter = filters.find((f) => f.col === keyCol && f.op === 'in');
        const targetId =
          typeof targetIdFilter?.val === 'string' ? targetIdFilter.val : null;

        if (pendingOp === 'select') {
          if (table === 'public_profiles') {
            const ids = Array.isArray(targetInFilter?.val)
              ? (targetInFilter.val as string[])
              : targetId
                ? [targetId]
                : Array.from(publicProfiles.keys());
            const visibleRows = ids
              .map((id) => publicProfiles.get(id))
              .filter((row): row is Record<string, unknown> => {
                if (!row) return false;
                if (row.id === uid) return true;
                const vis =
                  (row.privacy as { profileVisibility?: string } | undefined)
                    ?.profileVisibility ?? 'everyone';
                return vis === 'everyone';
              })
              .map((r) => structuredClone(r));
            return {
              data: expectArray ? visibleRows : (visibleRows[0] ?? null),
              error: null,
            };
          }

          // Strict RLS on private profiles & user_customizations: ONLY auth.uid() = id / user_id!
          if (targetId && targetId !== uid) {
            return { data: expectArray ? [] : null, error: null };
          }
          if (Array.isArray(targetInFilter?.val)) {
            const own = (targetInFilter.val as string[]).includes(uid)
              ? store.get(uid) ?? null
              : null;
            return {
              data: expectArray ? (own ? [structuredClone(own)] : []) : (own ? structuredClone(own) : null),
              error: null,
            };
          }
          const row = store.get(uid) ?? null;
          return {
            data: expectArray ? (row ? [structuredClone(row)] : []) : (row ? structuredClone(row) : null),
            error: null,
          };
        }

        if (table === 'public_profiles') {
          return {
            data: null,
            error: { message: 'public_profiles is read-only for clients' },
          };
        }

        if (pendingOp === 'update') {
          const rowOwner = targetId ?? uid;
          if (rowOwner !== uid) {
            return {
              data: null,
              error: { message: 'new row violates row-level security policy' },
            };
          }
          const existing = store.get(rowOwner) ?? { [keyCol]: rowOwner };
          // Simulate prevent_profile_role_escalation trigger
          if (table === 'profiles' && payload?.role && payload.role !== existing.role) {
            return {
              data: null,
              error: { message: 'Role escalation is not permitted' },
            };
          }
          const next = { ...existing, ...structuredClone(payload) };
          store.set(rowOwner, next);
          syncPublicProjection(rowOwner);
          return { data: structuredClone(next), error: null };
        }

        if (pendingOp === 'upsert') {
          const rowOwner =
            typeof payload?.[keyCol] === 'string' ? String(payload[keyCol]) : uid;
          if (rowOwner !== uid) {
            return {
              data: null,
              error: { message: 'new row violates row-level security policy' },
            };
          }
          const existing = store.get(rowOwner);
          if (existing && (payload as { __ignoreDup?: boolean })?.__ignoreDup) {
            return { data: structuredClone(existing), error: null };
          }
          const cleanPayload = { ...structuredClone(payload) };
          delete (cleanPayload as Record<string, unknown>).__ignoreDup;
          const base =
            existing ??
            (table === 'profiles'
              ? {
                  id: uid,
                  name: 'Usuário',
                  username: `user_${uid.slice(0, 6)}`,
                  email: currentSession?.user.email ?? '',
                  bio: '',
                  avatar_url: null,
                  banner_url: 'preset:gamer-red-black',
                  role: 'user',
                  presence_status: 'online',
                  privacy: DEFAULT_PROFILE_PRIVACY,
                  notification_settings: {
                    enableMessages: true,
                    mutedPeerIds: [],
                    muteAllUntil: null,
                  },
                  created_at: new Date().toISOString(),
                  last_seen_at: new Date().toISOString(),
                }
              : {
                  user_id: uid,
                  schema_version: 2,
                  preferences: {},
                  profile_customization: {},
                  chat_customization: {},
                  player_settings: {},
                });
          const next = { ...base, ...cleanPayload };
          store.set(rowOwner, next);
          syncPublicProjection(rowOwner);
          return { data: structuredClone(next), error: null };
        }

        return { data: null, error: null };
      } catch (err) {
        return {
          data: null,
          error: {
            message: err instanceof Error ? err.message : 'Mock query error',
          },
        };
      }
    };

    const builder = {
      select(_cols?: string) {
        return builder;
      },
      eq(col: string, val: unknown) {
        filters.push({ col, val, op: 'eq' });
        return builder;
      },
      in(col: string, val: unknown[]) {
        filters.push({ col, val, op: 'in' });
        return builder;
      },
      or(_expr: string) {
        return builder;
      },
      order(_col: string, _opts?: { ascending?: boolean }) {
        return builder;
      },
      limit(_n: number) {
        return builder;
      },
      update(vals: Record<string, unknown>) {
        pendingOp = 'update';
        payload = vals;
        return builder;
      },
      upsert(
        vals: Record<string, unknown>,
        opts?: { ignoreDuplicates?: boolean },
      ) {
        pendingOp = 'upsert';
        payload = {
          ...vals,
          ...(opts?.ignoreDuplicates ? { __ignoreDup: true } : {}),
        };
        return builder;
      },
      maybeSingle() {
        return execute(false);
      },
      single() {
        return execute(false);
      },
      then(
        onFulfilled?: (val: { data: unknown; error: { message: string } | null }) => unknown,
        onRejected?: (err: unknown) => unknown,
      ) {
        return execute(true).then(onFulfilled, onRejected);
      },
    };
    return builder;
  }

  const client = {
    auth: {
      async signUp({
        email,
        password,
        options,
      }: {
        email: string;
        password: string;
        options?: { data?: Record<string, unknown> };
      }) {
        const cleanEmail = email.trim().toLowerCase();
        if (findAuthByEmail(cleanEmail)) {
          return {
            data: { user: null, session: null },
            error: { message: 'User already registered' },
          };
        }
        if (password.length < 6) {
          return {
            data: { user: null, session: null },
            error: { message: 'Password should be at least 6 characters' },
          };
        }
        userSeq += 1;
        tokenSeq += 1;
        const uid = `11111111-1111-4111-8111-${String(userSeq).padStart(12, '0')}`;
        const meta = options?.data ?? {};
        authUsers.set(uid, {
          id: uid,
          email: cleanEmail,
          password,
          user_metadata: meta,
        });
        // Trigger handle_new_user equivalent
        const username =
          typeof meta.username === 'string' && meta.username
            ? meta.username
            : `user_${userSeq}`;
        profiles.set(uid, {
          id: uid,
          name: typeof meta.name === 'string' ? meta.name : 'Usuário',
          username,
          email: cleanEmail,
          bio: '',
          avatar_url: null,
          banner_url: 'preset:gamer-red-black',
          role: 'user',
          presence_status: 'online',
          privacy: DEFAULT_PROFILE_PRIVACY,
          notification_settings: {
            enableMessages: true,
            mutedPeerIds: [],
            muteAllUntil: null,
          },
          created_at: new Date().toISOString(),
          last_seen_at: new Date().toISOString(),
        });
        customizations.set(uid, {
          user_id: uid,
          schema_version: 2,
          preferences: {},
          profile_customization: {},
          chat_customization: {},
          player_settings: {},
        });
        syncPublicProjection(uid);

        currentSession = {
          access_token: `mock-jwt-${uid}-${tokenSeq}`,
          refresh_token: `mock-refresh-${uid}-${tokenSeq}`,
          expires_at: Math.floor(Date.now() / 1000) + 3600,
          user: { id: uid, email: cleanEmail, user_metadata: meta },
        };
        persistSessionToBrowserStorage(currentSession);
        emitAuth('SIGNED_IN');
        return {
          data: { user: currentSession.user, session: currentSession },
          error: null,
        };
      },

      async signInWithPassword({
        email,
        password,
      }: {
        email: string;
        password: string;
      }) {
        const rec = findAuthByEmail(email);
        if (!rec || rec.password !== password) {
          return {
            data: { user: null, session: null },
            error: { message: 'Invalid login credentials' },
          };
        }
        tokenSeq += 1;
        currentSession = {
          access_token: `mock-jwt-${rec.id}-${tokenSeq}`,
          refresh_token: `mock-refresh-${rec.id}-${tokenSeq}`,
          expires_at: Math.floor(Date.now() / 1000) + 3600,
          user: {
            id: rec.id,
            email: rec.email,
            user_metadata: rec.user_metadata,
          },
        };
        persistSessionToBrowserStorage(currentSession);
        emitAuth('SIGNED_IN');
        return {
          data: { user: currentSession.user, session: currentSession },
          error: null,
        };
      },

      async signOut() {
        currentSession = null;
        persistSessionToBrowserStorage(null);
        emitAuth('SIGNED_OUT');
        return { error: null };
      },

      async getSession() {
        if (!currentSession) {
          const raw =
            localStorage.getItem('sb-blackstream-test-auth-token') ??
            sessionStorage.getItem('sb-blackstream-test-auth-token');
          if (raw) {
            try {
              currentSession = JSON.parse(raw) as typeof currentSession;
            } catch {
              currentSession = null;
            }
          }
        }
        return { data: { session: currentSession }, error: null };
      },

      async refreshSession({ refresh_token }: { refresh_token?: string } = {}) {
        const stored = await client.auth.getSession();
        const active = stored.data.session;
        if (!active || (refresh_token && active.refresh_token !== refresh_token)) {
          return { data: { session: null, user: null }, error: { message: 'Invalid refresh token' } };
        }
        tokenSeq += 1;
        currentSession = {
          ...active,
          access_token: `mock-jwt-${active.user.id}-${tokenSeq}`,
          refresh_token: `mock-refresh-${active.user.id}-${tokenSeq}`,
          expires_at: Math.floor(Date.now() / 1000) + 3600,
        };
        persistSessionToBrowserStorage(currentSession);
        emitAuth('TOKEN_REFRESHED');
        return {
          data: { session: currentSession, user: currentSession.user },
          error: null,
        };
      },

      async getUser() {
        const s = await client.auth.getSession();
        return {
          data: { user: s.data.session?.user ?? null },
          error: null,
        };
      },

      async resetPasswordForEmail(email: string) {
        passwordResetEmails.push(email.trim().toLowerCase());
        return { data: {}, error: null };
      },

      async updateUser({ password }: { password?: string }) {
        const uid = currentSession?.user?.id;
        if (!uid) {
          return { data: { user: null }, error: { message: 'Not authenticated' } };
        }
        const rec = authUsers.get(uid);
        if (rec && typeof password === 'string') {
          rec.password = password;
        }
        return { data: { user: currentSession?.user ?? null }, error: null };
      },

      onAuthStateChange(callback: (event: string, session: unknown) => void) {
        authListeners.add(callback);
        return {
          data: {
            subscription: {
              unsubscribe: () => {
                authListeners.delete(callback);
              },
            },
          },
        };
      },
    },

    from(table: string) {
      return makeTableQuery(table);
    },

    async rpc(fnName: string, args?: Record<string, unknown>) {
      try {
        const uid = requireUid();
        if (fnName === 'get_public_profiles_by_ids') {
          const targetIds = Array.isArray(args?.target_ids)
            ? (args?.target_ids as string[])
            : [];
          const rows = targetIds
            .map((id) => {
              const prof = profiles.get(id);
              if (!prof) return null;
              const vis =
                (prof.privacy as { profileVisibility?: string } | undefined)
                  ?.profileVisibility ?? 'everyone';
              if (id !== uid && vis !== 'everyone') {
                return null;
              }
              return toPublicProjection(prof, customizations.get(id));
            })
            .filter(Boolean);
          return { data: rows, error: null };
        }
        return { data: [], error: null };
      } catch (err) {
        return {
          data: null,
          error: { message: err instanceof Error ? err.message : 'RPC error' },
        };
      }
    },

    storage: {
      from(bucket: string) {
        return {
          async upload(
            objPath: string,
            blob: Blob,
            opts?: { contentType?: string },
          ) {
            if (bucket !== 'blackstream-media') {
              return { data: null, error: { message: 'Invalid bucket' } };
            }
            if (!currentSession?.user?.id) {
              return { data: null, error: { message: 'Unauthorized' } };
            }
            const uid = currentSession.user.id;
            if (!objPath.startsWith(`${uid}/`)) {
              return {
                data: null,
                error: {
                  message: 'new row violates row-level security policy',
                },
              };
            }
            const bytes = new Uint8Array(await blob.arrayBuffer());
            storageObjects.set(objPath, {
              bytes,
              contentType: opts?.contentType || blob.type || 'image/webp',
            });
            return { data: { path: objPath }, error: null };
          },
          async createSignedUrl(objPath: string, expiresIn: number) {
            const uid = currentSession?.user?.id;
            if (!uid || !storageObjects.has(objPath)) {
              return { data: null, error: { message: 'Object not found' } };
            }
            const [ownerUid, folderKind] = objPath.split('/');
            // Strict storage folder isolation: private backgrounds & chatbg ONLY visible to owner
            if (ownerUid !== uid && (folderKind === 'background' || folderKind === 'chatbg')) {
              return {
                data: null,
                error: { message: 'RLS violation: private media folder access denied' },
              };
            }
            return {
              data: {
                signedUrl: `https://mock-supabase.local/storage/v1/object/sign/${bucket}/${objPath}?token=sig_${expiresIn}`,
              },
              error: null,
            };
          },
          async remove(paths: string[]) {
            const uid = currentSession?.user?.id;
            if (!uid) {
              return { data: null, error: { message: 'Unauthorized' } };
            }
            for (const p of paths) {
              if (!p.startsWith(`${uid}/`)) {
                return {
                  data: null,
                  error: { message: 'RLS violation: cannot remove foreign object' },
                };
              }
              storageObjects.delete(p);
            }
            return { data: paths, error: null };
          },
        };
      },
    },

    // Helper methods exposed only to test suite
    _triggerEvent(event: string) {
      if (event === 'TOKEN_REFRESHED' && currentSession) {
        tokenSeq += 1;
        currentSession = {
          ...currentSession,
          access_token: `mock-jwt-${currentSession.user.id}-${tokenSeq}`,
        };
        persistSessionToBrowserStorage(currentSession);
      }
      emitAuth(event);
    },
    _simulateBrowserCloseAndReopen() {
      currentSession = null;
      sessionStorage.clear();
    },
    _expireCurrentAccessTokenLocally() {
      if (!currentSession) return;
      currentSession = {
        ...currentSession,
        expires_at: Math.floor(Date.now() / 1000) - 30,
      };
      persistSessionToBrowserStorage(currentSession);
    },
    _localStorage: localStorage,
    _sessionStorage: sessionStorage,
    _storageObjects: storageObjects,
    _customizations: customizations,
    _profiles: profiles,
    _publicProfiles: publicProfiles,
    _passwordResetEmails: passwordResetEmails,
    _authUsers: authUsers,
  };

  return client;
}

test('Supabase supports 12 distinct user accounts with isolated customizations, 3D/effects, backgrounds, playerSettings, and Storage folders', async () => {
  const harness = createStatefulSupabaseHarness();
  const prevWindow = (globalThis as { window?: unknown }).window;
  (globalThis as { window: unknown }).window = {
    localStorage: harness._localStorage,
    sessionStorage: harness._sessionStorage,
    location: { origin: 'http://localhost:3000' },
  };
  setSupabaseClientOverride(harness as never);
  clearSignedUrlCache();

  try {
    const accountConfigs: Array<{
      email: string;
      password: string;
      uid: string;
      styleId: string;
      depth3d: number;
      glowIntensity: number;
      shadowIntensity: number;
      transparency: number;
      borderThickness: number;
      borderRadius: number;
      animationSpeed: number;
      primaryColor: string;
      bgRef: string;
      boostMode: 'economic' | 'balanced' | 'high' | 'custom';
      hwMode: 'auto' | 'enabled' | 'disabled';
      bio: string;
      chatSentColor: string;
    }> = [];

    const hwModes: Array<'auto' | 'enabled' | 'disabled'> = [
      'auto',
      'enabled',
      'disabled',
    ];
    const boostModes: Array<'economic' | 'balanced' | 'high' | 'custom'> = [
      'economic',
      'balanced',
      'high',
      'custom',
    ];

    // 1. Register and customize 12 distinct accounts (verifying NO artificial 2-account limit)
    for (let idx = 0; idx < 12; idx += 1) {
      const n = idx + 1;
      const email = `creator_${n}@blackstream.test`;
      const password = `BlackStream#${n}99`;
      const style = VISUAL_EFFECT_STYLES[idx % VISUAL_EFFECT_STYLES.length];
      const hwMode = hwModes[idx % hwModes.length];
      const boostMode = boostModes[idx % boostModes.length];
      const primaryColor = `#${((0x112233 + idx * 0x113311) & 0xffffff)
        .toString(16)
        .padStart(6, '0')
        .toUpperCase()}`;

      const user = await supabaseRegisterAccount({
        name: `Streamer ${n}`,
        email,
        password,
        keepSignedIn: idx % 2 === 0,
      });
      assert.ok(user.id.length > 10);

      // Verify keepSignedIn storage isolation (even idx -> localStorage, odd idx -> sessionStorage)
      assert.equal(isSupabaseKeepSignedIn(), idx % 2 === 0);

      // Upload private background asset inside this user's own storage folder
      const bgBlob = new Blob([new Uint8Array([137, 80, 78, 71, n])], {
        type: 'image/png',
      });
      const uploaded = await uploadMediaVariantsToSupabase({
        userId: user.id,
        kind: 'background',
        fullBlob: bgBlob,
      });
      assert.ok(isSupabaseMediaRef(uploaded.ref));
      assert.ok(uploaded.ref.includes(`/${user.id}/background/`));

      const depth3d = 15 + idx * 7;
      const glowIntensity = 20 + idx * 6;
      const shadowIntensity = 25 + idx * 5;
      const transparency = 10 + idx * 5;
      const borderThickness = 1 + (idx % 4);
      const borderRadius = 6 + idx;
      const animationSpeed = 60 + idx * 10;

      const updatedUser = await supabaseSavePreferences({
        ...DEFAULT_USER_PREFERENCES,
        accentPreset: 'custom',
        customAccentHex: primaryColor,
        backgroundPreset: 'image',
        backgroundImageDataUrl: uploaded.ref,
        backgroundOverlayOpacity: 35 + idx * 3,
        uiDensity: idx % 2 === 0 ? 'comfortable' : 'compact',
        visualTheme: {
          ...DEFAULT_VISUAL_THEME,
          mode: 'unified',
          globalStyle: style.id,
          animationsEnabled: idx % 3 !== 0,
          motionLevel: idx % 3 === 0 ? 'off' : 'dynamic',
          controls: {
            ...DEFAULT_VISUAL_CONTROLS,
            primaryColor,
            secondaryColor: style.defaultSecondary,
            glowIntensity,
            shadowIntensity,
            depth3d,
            transparency,
            animationSpeed,
            borderThickness,
            borderRadius,
          },
        },
      });
      assert.equal(updatedUser.preferences.visualTheme.globalStyle, style.id);

      const shortcuts = createDefaultShortcutMap();
      shortcuts.playerMuteToggle = {
        ...shortcuts.playerMuteToggle,
        code: `Key${String.fromCharCode(65 + idx)}`,
        key: String.fromCharCode(97 + idx),
        label: String.fromCharCode(65 + idx),
      };

      await supabaseSavePlayerSettings({
        blackBoostConfig: {
          ...DEFAULT_BLACK_BOOST_CONFIG,
          mode: boostMode,
          customMaxMbps: 20 + n,
        },
        hwMode,
        shortcutMap: shortcuts,
      });

      const chatSentColor = `#${((0x229944 + idx * 0x051122) & 0xffffff)
        .toString(16)
        .padStart(6, '0')
        .toUpperCase()}`;
      const bio = `Canal oficial #${n} - 4K WebRTC`;
      await supabaseUpdateProfile({
        bio,
        profileCustomization: {
          ...DEFAULT_PROFILE_CUSTOMIZATION,
          accentColor: primaryColor,
          lightingIntensity: 40 + idx * 4,
        },
        chatCustomization: {
          ...DEFAULT_CHAT_CUSTOMIZATION,
          sentBubbleColor: chatSentColor,
        },
        privacy: {
          ...DEFAULT_PROFILE_PRIVACY,
          profileVisibility: idx % 2 === 0 ? 'everyone' : 'friends',
        },
      });

      accountConfigs.push({
        email,
        password,
        uid: user.id,
        styleId: style.id,
        depth3d,
        glowIntensity,
        shadowIntensity,
        transparency,
        borderThickness,
        borderRadius,
        animationSpeed,
        primaryColor,
        bgRef: uploaded.ref,
        boostMode,
        hwMode,
        bio,
        chatSentColor,
      });

      await supabaseLogoutAccount();
      assert.equal(await supabaseFetchCurrentUser(), null);
    }

    assert.equal(harness._authUsers.size, 12);
    assert.equal(harness._customizations.size, 12);

    // 2. Log back into all 12 accounts in reverse order and verify EVERY customization restores intact
    for (const cfg of [...accountConfigs].reverse()) {
      const restored = await supabaseLoginAccount({
        email: cfg.email,
        password: cfg.password,
        keepSignedIn: true,
      });

      assert.equal(restored.id, cfg.uid);
      assert.equal(restored.bio, cfg.bio);
      assert.equal(restored.preferences.customAccentHex, cfg.primaryColor);
      assert.equal(restored.preferences.backgroundPreset, 'image');
      assert.equal(restored.preferences.backgroundImageDataUrl, cfg.bgRef);
      assert.equal(restored.preferences.visualTheme.globalStyle, cfg.styleId);
      assert.equal(restored.preferences.visualTheme.controls.depth3d, cfg.depth3d);
      assert.equal(
        restored.preferences.visualTheme.controls.glowIntensity,
        cfg.glowIntensity,
      );
      assert.equal(
        restored.preferences.visualTheme.controls.shadowIntensity,
        cfg.shadowIntensity,
      );
      assert.equal(
        restored.preferences.visualTheme.controls.transparency,
        cfg.transparency,
      );
      assert.equal(
        restored.preferences.visualTheme.controls.borderThickness,
        cfg.borderThickness,
      );
      assert.equal(
        restored.preferences.visualTheme.controls.borderRadius,
        cfg.borderRadius,
      );
      assert.equal(
        restored.preferences.visualTheme.controls.animationSpeed,
        cfg.animationSpeed,
      );
      assert.equal(restored.playerSettings?.hwMode, cfg.hwMode);
      assert.equal(
        restored.playerSettings?.blackBoostConfig?.mode,
        cfg.boostMode,
      );
      assert.equal(
        restored.chatCustomization.sentBubbleColor,
        cfg.chatSentColor,
      );

      // Private storage signed URL resolution succeeds for this owner's image
      const signedBg = await resolveSupabaseMediaUrl(cfg.bgRef, 'full');
      assert.ok(signedBg && signedBg.includes(cfg.uid));

      await supabaseLogoutAccount();
    }

    // 3. Cross-user RLS & storage path isolation verification
    const user1 = await supabaseLoginAccount({
      email: accountConfigs[0].email,
      password: accountConfigs[0].password,
    });
    const user2Id = accountConfigs[1].uid;

    assert.throws(() =>
      assertUserOwnsStoragePath(
        user1.id,
        `${user2Id}/avatar/hijack.png`,
      ),
    );

    // Direct storage upload into user2's folder fails RLS even bypassing helper
    const rlsStorageRes = await (harness as {
      storage: {
        from: (b: string) => {
          upload: (
            p: string,
            blob: Blob,
          ) => Promise<{ error: { message: string } | null }>;
        };
      };
    }).storage
      .from('blackstream-media')
      .upload(`${user2Id}/avatar/hack.png`, new Blob(['x']));
    assert.ok(rlsStorageRes.error);

    // Reading user2's private background media returns RLS denied
    const foreignBgRead = await resolveSupabaseMediaUrl(accountConfigs[1].bgRef, 'full');
    assert.equal(foreignBgRead, null);

    // Cross-user private profile read (to steal email/role/notification_settings) MUST return null under RLS
    const foreignPrivateProfile = await harness
      .from('profiles')
      .select('id, email, role, notification_settings')
      .eq('id', user2Id)
      .maybeSingle();
    assert.equal(foreignPrivateProfile.data, null);

    // Private/friends-only peer profile (user2) is blocked for non-friends
    await assert.rejects(() => supabaseFetchUserPublicProfile(user2Id));

    // Public profile lookup (user3, profileVisibility='everyone') returns ONLY non-sensitive fields and NEVER email/notificationSettings
    const user3Id = accountConfigs[2].uid;
    const publicPeer = await supabaseFetchUserPublicProfile(user3Id);
    assert.equal(publicPeer.id, user3Id);
    assert.equal('email' in (publicPeer as unknown as Record<string, unknown>), false);
    assert.equal('notificationSettings' in (publicPeer as unknown as Record<string, unknown>), false);
    const friendsSnap = await supabaseFetchFriendsSnapshot();
    assert.ok(Array.isArray(friendsSnap.friends));

    // Direct DB read/update on user2's customization row returns null / error under RLS
    const foreignSelect = await harness
      .from('user_customizations')
      .select('*')
      .eq('user_id', user2Id)
      .maybeSingle();
    assert.equal(foreignSelect.data, null);

    const foreignUpdate = await harness
      .from('user_customizations')
      .update({ preferences: { corrupted: true } })
      .eq('user_id', user2Id)
      .single();
    assert.ok(foreignUpdate.error);

    // Role escalation on own profile is blocked by prevent_profile_role_escalation
    const roleEscalation = await harness
      .from('profiles')
      .update({ role: 'admin' })
      .eq('id', user1.id)
      .single();
    assert.ok(roleEscalation.error);

    // Verify browser close & reopen persistence (keepSignedIn=true) + near-expiry token renewal
    const beforeToken = (await harness.auth.getSession()).data.session?.access_token;
    harness._expireCurrentAccessTokenLocally();
    harness._simulateBrowserCloseAndReopen();
    // Even if keepSignedIn flag wasn't set before an app update, localStorage auth token preserves persistence!
    harness._localStorage.removeItem('bs_supabase_keep_signed_in');
    assert.equal(isSupabaseKeepSignedIn(), true);

    const renewedSession = await ensureFreshSupabaseSession(harness as never);
    assert.ok(renewedSession);
    assert.notEqual(renewedSession.access_token, beforeToken);

    const restoredAfterReopen = await supabaseFetchCurrentUser();
    assert.ok(restoredAfterReopen);
    assert.equal(restoredAfterReopen.id, user1.id);
    assert.equal(
      restoredAfterReopen.preferences.customAccentHex,
      accountConfigs[0].primaryColor,
    );
  } finally {
    setSupabaseClientOverride(null);
    (globalThis as { window?: unknown }).window = prevWindow;
  }
});

test('Supabase password recovery, session renewal events, and keepSignedIn storage separation work reliably', async () => {
  const harness = createStatefulSupabaseHarness();
  const prevWindow = (globalThis as { window?: unknown }).window;
  (globalThis as { window: unknown }).window = {
    localStorage: harness._localStorage,
    sessionStorage: harness._sessionStorage,
    location: { origin: 'https://blackstream.example' },
  };
  setSupabaseClientOverride(harness as never);

  try {
    const email = 'recovery_user@blackstream.test';
    await supabaseRegisterAccount({
      name: 'Recovery User',
      email,
      password: 'OldPassword123',
      keepSignedIn: false,
    });

    // Session-only login should persist token in sessionStorage, not localStorage
    assert.ok(
      harness._sessionStorage
        .keys()
        .some((k) => k.endsWith('-auth-token')),
    );
    assert.equal(
      harness._localStorage.keys().some((k) => k.endsWith('-auth-token')),
      false,
    );

    let recoveryEvents = 0;
    let refreshEvents = 0;
    let signOutEvents = 0;
    const unsub = subscribeSupabaseAuthEvents({
      onPasswordRecovery: () => {
        recoveryEvents += 1;
      },
      onTokenRefreshed: () => {
        refreshEvents += 1;
      },
      onSignedOut: () => {
        signOutEvents += 1;
      },
    });

    // Request password reset email
    await supabaseRequestPasswordReset(email);
    assert.deepEqual(harness._passwordResetEmails, [email]);

    // Simulate PASSWORD_RECOVERY and TOKEN_REFRESHED events
    harness._triggerEvent('PASSWORD_RECOVERY');
    harness._triggerEvent('TOKEN_REFRESHED');
    assert.equal(recoveryEvents, 1);
    assert.equal(refreshEvents, 1);

    // Update password cleanly
    await supabaseUpdatePassword('NewStrongPass999');
    await supabaseLogoutAccount();
    assert.equal(signOutEvents, 1);
    unsub();

    // Old password fails, new password succeeds and persists when keepSignedIn=true
    await assert.rejects(() =>
      supabaseLoginAccount({
        email,
        password: 'OldPassword123',
        keepSignedIn: true,
      }),
    );

    const logged = await supabaseLoginAccount({
      email,
      password: 'NewStrongPass999',
      keepSignedIn: true,
    });
    assert.equal(logged.email, email);
    assert.ok(
      harness._localStorage.keys().some((k) => k.endsWith('-auth-token')),
    );
  } finally {
    setSupabaseClientOverride(null);
    (globalThis as { window?: unknown }).window = prevWindow;
  }
});

test('Non-destructive legacy migration exports customizations & binary media with automatic .pre-supabase.bak backup and verifies Supabase JWT on backend', async () => {
  process.env.BLACK_STREAM_SKIP_LISTEN = '1';
  const { createAppServer } = await import('../server.ts');

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-supabase-mig-'));
  const server = await createAppServer({
    port: 0,
    skipVite: true,
    disableReconcileTimer: true,
    dataDir: tempDir,
  });

  const harness = createStatefulSupabaseHarness();
  const prevWindow = (globalThis as { window?: unknown }).window;
  const prevFetch = globalThis.fetch;
  const prevUrl = process.env.VITE_SUPABASE_URL;
  const prevKey = process.env.VITE_SUPABASE_PUBLISHABLE_KEY;

  process.env.VITE_SUPABASE_URL = 'https://mock-project.supabase.co';
  process.env.VITE_SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_mock_key';

  (globalThis as { window: unknown }).window = {
    localStorage: harness._localStorage,
    sessionStorage: harness._sessionStorage,
    location: { origin: 'http://127.0.0.1' },
  };
  setSupabaseClientOverride(harness as never);

  try {
    const addr = server.httpServer.address();
    if (!addr || typeof addr === 'string') {
      throw new Error('Failed to get server address');
    }
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    // 1. Seed a legacy account with custom theme, 3D controls, bio, and uploaded avatar image
    const regRes = await prevFetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'BlackStream',
      },
      body: JSON.stringify({
        name: 'Legacy Veteran',
        email: 'veteran@blackstream.test',
        password: 'LegacyPassword123',
        importPreferences: {
          ...DEFAULT_USER_PREFERENCES,
          accentPreset: 'purple',
          sidebarGlowIntensity: 90,
          visualTheme: {
            ...DEFAULT_VISUAL_THEME,
            mode: 'unified',
            globalStyle: 'cyberpunk',
            controls: {
              ...DEFAULT_VISUAL_CONTROLS,
              depth3d: 88,
              glowIntensity: 92,
              primaryColor: '#06B6D4',
            },
          },
        },
      }),
    });
    assert.equal(regRes.status, 201);
    const cookie = (regRes.headers.get('set-cookie') || '').split(';')[0];

    const pngBytes = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
      'base64',
    );
    const uploadRes = await prevFetch(
      `${baseUrl}/api/media/upload?kind=avatar&role=full`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'image/png',
          'X-Requested-With': 'BlackStream',
          Cookie: cookie,
        },
        body: pngBytes,
      },
    );
    assert.equal(uploadRes.status, 200);

    await prevFetch(`${baseUrl}/api/auth/profile`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'BlackStream',
        Cookie: cookie,
      },
      body: JSON.stringify({
        bio: 'Configuração antiga preservada',
        chatCustomization: {
          ...DEFAULT_CHAT_CUSTOMIZATION,
          sentBubbleColor: '#9333EA',
        },
      }),
    });

    // 2. Wrong password on legacy-migrate is rejected (401)
    const badMig = await prevFetch(`${baseUrl}/api/auth/legacy-migrate`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'BlackStream',
      },
      body: JSON.stringify({
        email: 'veteran@blackstream.test',
        password: 'WrongPassword',
      }),
    });
    assert.equal(badMig.status, 401);

    // 3. Route relative '/api/*' fetch in supabaseData to test server
    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      if (typeof input === 'string' && input.startsWith('/api/')) {
        return prevFetch(`${baseUrl}${input}`, {
          ...init,
          headers: {
            ...(init?.headers as Record<string, string> | undefined),
            'X-Requested-With': 'BlackStream',
          },
        });
      }
      return prevFetch(input, init);
    }) as typeof fetch;

    // 4. First login through Supabase transparently migrates account, preferences & binary avatar without resetting!
    const migrated = await supabaseLoginAccount({
      email: 'veteran@blackstream.test',
      password: 'LegacyPassword123',
      keepSignedIn: true,
    });

    assert.equal(migrated.bio, 'Configuração antiga preservada');
    assert.equal(migrated.preferences.accentPreset, 'purple');
    assert.equal(migrated.preferences.sidebarGlowIntensity, 90);
    assert.equal(migrated.preferences.visualTheme.globalStyle, 'cyberpunk');
    assert.equal(migrated.preferences.visualTheme.controls.depth3d, 88);
    assert.equal(migrated.preferences.visualTheme.controls.glowIntensity, 92);
    assert.equal(migrated.chatCustomization.sentBubbleColor, '#9333EA');
    assert.ok(isSupabaseMediaRef(migrated.avatarUrl));
    assert.ok(migrated.avatarUrl?.includes(`/${migrated.id}/avatar/`));

    // Verify automatic .pre-supabase.bak backup file was created before migration
    const dataFiles = fs.readdirSync(tempDir);
    assert.ok(
      dataFiles.some((f) => f.startsWith('accounts.json.pre-supabase.bak.')),
      `Expected backup file in ${JSON.stringify(dataFiles)}`,
    );

    // 5. Verify Supabase Bearer JWT passes server route authorization cleanly
    setSupabaseVerifierOverride(async (token) => {
      if (token.startsWith(`mock-jwt-${migrated.id}-`)) {
        return {
          id: migrated.id,
          email: migrated.email,
          name: migrated.name,
          username: migrated.username,
          emailConfirmed: true,
        };
      }
      return null;
    });

    const sessionRes = await harness.auth.getSession();
    const jwt = sessionRes.data.session?.access_token ?? '';
    assert.ok(jwt);

    const meRes = await prevFetch(`${baseUrl}/api/auth/me`, {
      headers: { Authorization: `Bearer ${jwt}` },
    });
    assert.equal(meRes.status, 200);
    const meJson = (await meRes.json()) as { user: { id: string; email: string } };
    assert.equal(meJson.user.id, migrated.id);
    assert.equal(meJson.user.email, migrated.email);
  } finally {
    setSupabaseVerifierOverride(null);
    setSupabaseClientOverride(null);
    globalThis.fetch = prevFetch;
    (globalThis as { window?: unknown }).window = prevWindow;
    if (prevUrl === undefined) delete process.env.VITE_SUPABASE_URL;
    else process.env.VITE_SUPABASE_URL = prevUrl;
    if (prevKey === undefined) delete process.env.VITE_SUPABASE_PUBLISHABLE_KEY;
    else process.env.VITE_SUPABASE_PUBLISHABLE_KEY = prevKey;
    await server.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('SQL RLS migrations, registration isolation (zero owner real name), and source code contain zero hardcoded credentials or service role exposure', () => {
  const sql001 = fs.readFileSync(
    path.resolve('supabase/migrations/001_black_stream_schema.sql'),
    'utf8',
  );
  const sql002 = fs.readFileSync(
    path.resolve('supabase/migrations/002_privacy_isolation_hardening.sql'),
    'utf8',
  );

  const requiredTables = [
    'profiles',
    'public_profiles',
    'user_customizations',
    'friend_requests',
    'friendships',
    'direct_messages',
    'user_notifications',
    'official_announcements',
  ];
  for (const tbl of requiredTables) {
    assert.match(
      sql001,
      new RegExp(`alter table public\\.${tbl} enable row level security`, 'i'),
      `Missing RLS enablement for table ${tbl} in 001`,
    );
  }
  // Ensure public.profiles SELECT is locked strictly to owner (auth.uid() = id) in both 001 and 002
  assert.match(sql001, /create policy "profiles_select_own_only"\s+on public\.profiles for select\s+using \(auth\.uid\(\) = id\);/i);
  assert.match(sql002, /create policy "profiles_select_own_only"\s+on public\.profiles for select\s+using \(auth\.uid\(\) = id\);/i);
  assert.match(sql001, /get_public_profiles_by_ids/i);
  assert.match(sql002, /get_public_profiles_by_ids/i);
  assert.match(sql001, /prevent_profile_role_escalation/i);
  assert.match(sql001, /blackstream-media/);
  assert.match(sql001, /,\s*false\s*,\s*23068672/); // Private storage bucket (22 MB)

  const envExample = fs.readFileSync(path.resolve('.env.example'), 'utf8');
  assert.match(envExample, /VITE_SUPABASE_URL=/);
  assert.match(envExample, /VITE_SUPABASE_PUBLISHABLE_KEY=/);

  // Verify registration UI contains zero owner real name ('Fabricio') and enforces clean autofill isolation
  const accountViewContent = fs.readFileSync(
    path.resolve('src/views/AccountView.tsx'),
    'utf8',
  );
  assert.equal(/fabricio/i.test(accountViewContent), false);
  assert.match(accountViewContent, /id="auth-register-name"/);
  assert.match(accountViewContent, /autoComplete=\{authMode === 'register' \? 'off' : 'on'\}/);

  // Recursively scan src/ to ensure zero SERVICE_ROLE_KEY references, no hardcoded supabase.co secrets, and zero owner real name
  const srcFiles: string[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(ts|tsx)$/.test(entry.name)) srcFiles.push(full);
    }
  };
  walk(path.resolve('src'));

  for (const filePath of srcFiles) {
    const content = fs.readFileSync(filePath, 'utf8');
    const rel = path.relative(process.cwd(), filePath).replace(/\\/g, '/');
    assert.equal(
      /VITE_SUPABASE_SERVICE_ROLE_KEY/.test(content),
      false,
      `Forbidden VITE_SUPABASE_SERVICE_ROLE_KEY found in ${rel}`,
    );
    if (rel !== 'src/server/supabaseAdmin.ts') {
      assert.equal(
        /SUPABASE_SERVICE_ROLE_KEY/.test(content),
        false,
        `Forbidden SUPABASE_SERVICE_ROLE_KEY found outside server-only supabaseAdmin.ts in ${rel}`,
      );
    }
    assert.equal(
      /https:\/\/[a-z0-9-]+\.supabase\.co/i.test(content),
      false,
      `Hardcoded supabase.co project URL found in ${rel}`,
    );
    assert.equal(
      /fabricio/i.test(content),
      false,
      `Owner real name leaked in ${rel}`,
    );
    // Prevent unused hexToRgbTuple import dead check
    assert.ok(hexToRgbTuple('#FF0000').length === 3);
  }
});
