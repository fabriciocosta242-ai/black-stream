import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import QRCode from 'qrcode';
import type {
  PixAdminHistoryEntry,
  PixAdminHistoryResponse,
  PixChargePublic,
  PixChargeStatus,
  PixConfigPublic,
  PixConfigUpdateInput,
  PixEnvironment,
  PixProviderId,
} from '../shared/types.ts';
import {
  createSupabasePixPersistenceAdapter,
  type PixSupabasePersistenceAdapter,
  type SupabasePixDonationRow,
  type SupabasePixSettingsRow,
} from './supabaseAdmin.ts';

interface EncryptedEnvelope {
  iv: string;
  tag: string;
  data: string;
}

interface StoredPixConfig {
  enabled: boolean;
  provider: PixProviderId;
  environment: PixEnvironment;
  projectName: string;
  recipientLabel: string;
  minAmountBrl: number;
  maxAmountBrl: number;
  sandboxAccessTokenEnc: EncryptedEnvelope | null;
  sandboxWebhookSecretEnc: EncryptedEnvelope | null;
  productionAccessTokenEnc: EncryptedEnvelope | null;
  productionWebhookSecretEnc: EncryptedEnvelope | null;
  // Backward-compatible mirrors for legacy pix.json readers (never exposed to clients)
  accessTokenEnc?: EncryptedEnvelope | null;
  webhookSecretEnc?: EncryptedEnvelope | null;
  updatedAt: number | null;
}

interface StoredPixCharge extends PixChargePublic {
  environment: PixEnvironment;
  createdByUserId: string | null;
}

interface PixStoreFileShape {
  version: number;
  config: StoredPixConfig;
  charges: StoredPixCharge[];
  processedWebhookKeys: string[];
}

export class PixValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PixValidationError';
  }
}

export class PixConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PixConfigurationError';
  }
}

export class PixWebhookAuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PixWebhookAuthError';
  }
}

const DEFAULT_CONFIG: StoredPixConfig = {
  enabled: true,
  provider: 'mercadopago',
  environment: 'production',
  projectName: 'BLACK STREAM',
  recipientLabel: 'Projeto BLACK STREAM',
  minAmountBrl: 2,
  maxAmountBrl: 1000,
  sandboxAccessTokenEnc: null,
  sandboxWebhookSecretEnc: null,
  productionAccessTokenEnc: null,
  productionWebhookSecretEnc: null,
  updatedAt: null,
};

function isEncryptedEnvelope(val: unknown): val is EncryptedEnvelope {
  if (!val || typeof val !== 'object') return false;
  const obj = val as Record<string, unknown>;
  return (
    typeof obj.iv === 'string' &&
    typeof obj.tag === 'string' &&
    typeof obj.data === 'string' &&
    Boolean(obj.iv && obj.tag && obj.data)
  );
}

function clampAmount(val: unknown, fallback: number): number {
  const num = Number(val);
  if (!Number.isFinite(num) || num <= 0) return fallback;
  return Number(Math.min(100_000, Math.max(1, num)).toFixed(2));
}

function maskSecret(secret: string | null): string | null {
  if (!secret) return null;
  const trimmed = secret.trim();
  if (!trimmed) return null;
  if (trimmed.length <= 6) return '••••••';
  return `${trimmed.slice(0, 4)}••••${trimmed.slice(-4)}`;
}

function timingSafeHexEqual(aHex: string, bHex: string): boolean {
  try {
    const a = Buffer.from(aHex, 'hex');
    const b = Buffer.from(bHex, 'hex');
    if (a.length === 0 || a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

function timingSafeUtf8Equal(aStr: string, bStr: string): boolean {
  const a = Buffer.from(aStr, 'utf8');
  const b = Buffer.from(bStr, 'utf8');
  if (a.length === 0 || a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function verifyMercadoPagoWebhookSignature(params: {
  signatureHeader: string | undefined;
  requestIdHeader: string | undefined;
  dataId: string;
  webhookSecret: string;
}): boolean {
  if (!params.signatureHeader || !params.webhookSecret) return false;
  const parts: Record<string, string> = {};
  for (const segment of params.signatureHeader.split(',')) {
    const eqIdx = segment.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = segment.slice(0, eqIdx).trim();
    const val = segment.slice(eqIdx + 1).trim();
    if (key && val) parts[key] = val;
  }
  const ts = parts.ts;
  const v1 = parts.v1;
  if (!ts || !v1) return false;

  const manifestPieces: string[] = [];
  if (params.dataId) {
    manifestPieces.push(`id:${params.dataId.toLowerCase()};`);
  }
  if (params.requestIdHeader) {
    manifestPieces.push(`request-id:${params.requestIdHeader};`);
  }
  manifestPieces.push(`ts:${ts};`);
  const manifest = manifestPieces.join('');

  const expectedHmac = crypto
    .createHmac('sha256', params.webhookSecret)
    .update(manifest)
    .digest('hex');

  return timingSafeHexEqual(expectedHmac, v1.toLowerCase());
}

export class PixService {
  private readonly baseDir: string;
  private readonly storePath: string;
  private readonly keyPath: string;
  private readonly encryptionKey: Buffer;
  private readonly supabaseAdapter: PixSupabasePersistenceAdapter;
  private config: StoredPixConfig = { ...DEFAULT_CONFIG };
  private charges: StoredPixCharge[] = [];
  private processedWebhookKeys: Set<string> = new Set();
  private hasLocalDiskState = false;
  private supabaseSyncPromise: Promise<void> | null = null;
  private supabaseSynced = false;

  constructor(options?: {
    dataDir?: string;
    encryptionKey?: string;
    supabaseAdapter?: PixSupabasePersistenceAdapter;
  }) {
    const resolvedBase = path.resolve(
      options?.dataDir ||
        process.env.BLACK_STREAM_DATA_DIR ||
        path.join(process.cwd(), '.blackstream-data'),
    );
    this.baseDir = resolvedBase;
    this.storePath = path.resolve(resolvedBase, 'pix.json');
    this.keyPath = path.resolve(resolvedBase, '.pix-master.key');

    if (
      !this.storePath.startsWith(resolvedBase + path.sep) ||
      !this.keyPath.startsWith(resolvedBase + path.sep)
    ) {
      throw new Error('Invalid Pix store path.');
    }

    this.encryptionKey = this.resolveEncryptionKey(options?.encryptionKey);
    this.supabaseAdapter =
      options?.supabaseAdapter ?? createSupabasePixPersistenceAdapter();
    this.loadFromDisk();
  }

  private resolveEncryptionKey(explicitKey?: string): Buffer {
    const rawEnv = (explicitKey || process.env.PIX_ENCRYPTION_KEY || '').trim();
    if (rawEnv) {
      return crypto.createHash('sha256').update(rawEnv).digest();
    }
    try {
      if (fs.existsSync(this.keyPath)) {
        const storedHex = fs.readFileSync(this.keyPath, 'utf8').trim();
        if (/^[0-9a-f]{64}$/i.test(storedHex)) {
          return Buffer.from(storedHex, 'hex');
        }
      }
      fs.mkdirSync(this.baseDir, { recursive: true });
      const generated = crypto.randomBytes(32);
      fs.writeFileSync(this.keyPath, generated.toString('hex'), {
        encoding: 'utf8',
        mode: 0o600,
      });
      return generated;
    } catch {
      return crypto.randomBytes(32);
    }
  }

  private encryptSecret(plaintext: string): EncryptedEnvelope {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', this.encryptionKey, iv);
    const enc = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return {
      iv: iv.toString('base64'),
      tag: tag.toString('base64'),
      data: enc.toString('base64'),
    };
  }

  private decryptSecret(envelope: EncryptedEnvelope | null): string | null {
    if (!envelope) return null;
    try {
      const iv = Buffer.from(envelope.iv, 'base64');
      const tag = Buffer.from(envelope.tag, 'base64');
      const data = Buffer.from(envelope.data, 'base64');
      const decipher = crypto.createDecipheriv(
        'aes-256-gcm',
        this.encryptionKey,
        iv,
      );
      decipher.setAuthTag(tag);
      const dec = Buffer.concat([decipher.update(data), decipher.final()]);
      return dec.toString('utf8');
    } catch {
      return null;
    }
  }

  private getActiveAccessTokenEnvelope(
    env: PixEnvironment = this.config.environment,
  ): EncryptedEnvelope | null {
    return env === 'sandbox'
      ? this.config.sandboxAccessTokenEnc
      : this.config.productionAccessTokenEnc;
  }

  private getActiveWebhookSecretEnvelope(
    env: PixEnvironment = this.config.environment,
  ): EncryptedEnvelope | null {
    return env === 'sandbox'
      ? this.config.sandboxWebhookSecretEnc
      : this.config.productionWebhookSecretEnc;
  }

  private setActiveAccessTokenEnvelope(
    env: PixEnvironment,
    value: EncryptedEnvelope | null,
  ): void {
    if (env === 'sandbox') {
      this.config.sandboxAccessTokenEnc = value;
    } else {
      this.config.productionAccessTokenEnc = value;
    }
  }

  private setActiveWebhookSecretEnvelope(
    env: PixEnvironment,
    value: EncryptedEnvelope | null,
  ): void {
    if (env === 'sandbox') {
      this.config.sandboxWebhookSecretEnc = value;
    } else {
      this.config.productionWebhookSecretEnc = value;
    }
  }

  private loadFromDisk(): void {
    try {
      if (!fs.existsSync(this.storePath)) return;
      const raw = fs.readFileSync(this.storePath, 'utf8');
      if (!raw.trim()) return;
      const parsed = JSON.parse(raw) as Partial<PixStoreFileShape>;
      this.hasLocalDiskState = true;

      if (parsed.config && typeof parsed.config === 'object') {
        const c = parsed.config as Partial<StoredPixConfig>;
        const env: PixEnvironment =
          c.environment === 'sandbox' || c.environment === 'production'
            ? c.environment
            : 'production';

        // Non-destructive migration of legacy single accessTokenEnc / webhookSecretEnc into active environment slot
        const legacyToken = isEncryptedEnvelope(c.accessTokenEnc)
          ? c.accessTokenEnc
          : null;
        const legacyWebhook = isEncryptedEnvelope(c.webhookSecretEnc)
          ? c.webhookSecretEnc
          : null;

        const sandboxToken = isEncryptedEnvelope(c.sandboxAccessTokenEnc)
          ? c.sandboxAccessTokenEnc
          : env === 'sandbox'
            ? legacyToken
            : null;
        const sandboxWebhook = isEncryptedEnvelope(c.sandboxWebhookSecretEnc)
          ? c.sandboxWebhookSecretEnc
          : env === 'sandbox'
            ? legacyWebhook
            : null;
        const productionToken = isEncryptedEnvelope(c.productionAccessTokenEnc)
          ? c.productionAccessTokenEnc
          : env === 'production'
            ? legacyToken
            : null;
        const productionWebhook = isEncryptedEnvelope(c.productionWebhookSecretEnc)
          ? c.productionWebhookSecretEnc
          : env === 'production'
            ? legacyWebhook
            : null;

        this.config = {
          enabled: typeof c.enabled === 'boolean' ? c.enabled : true,
          provider:
            c.provider === 'mercadopago' || c.provider === 'asaas'
              ? c.provider
              : 'mercadopago',
          environment: env,
          projectName:
            typeof c.projectName === 'string' && c.projectName.trim()
              ? c.projectName.trim().slice(0, 60)
              : 'BLACK STREAM',
          recipientLabel:
            typeof c.recipientLabel === 'string' && c.recipientLabel.trim()
              ? c.recipientLabel.trim().slice(0, 80)
              : 'Projeto BLACK STREAM',
          minAmountBrl: clampAmount(c.minAmountBrl, 2),
          maxAmountBrl: clampAmount(c.maxAmountBrl, 1000),
          sandboxAccessTokenEnc: sandboxToken,
          sandboxWebhookSecretEnc: sandboxWebhook,
          productionAccessTokenEnc: productionToken,
          productionWebhookSecretEnc: productionWebhook,
          updatedAt:
            typeof c.updatedAt === 'number' && Number.isFinite(c.updatedAt)
              ? c.updatedAt
              : null,
        };
      }
      if (Array.isArray(parsed.charges)) {
        this.charges = parsed.charges
          .filter(
            (ch): ch is StoredPixCharge =>
              Boolean(
                ch && typeof ch.id === 'string' && typeof ch.amountBrl === 'number',
              ),
          )
          .map((ch) => ({
            ...ch,
            environment:
              ch.environment === 'sandbox' || ch.environment === 'production'
                ? ch.environment
                : this.config.environment,
          }));
      }
      if (Array.isArray(parsed.processedWebhookKeys)) {
        this.processedWebhookKeys = new Set(
          parsed.processedWebhookKeys.filter((k): k is string => typeof k === 'string'),
        );
      }
    } catch {
      // Ignore malformed local store
    }
  }

  /**
   * Creates an automatic timestamped backup of pix.json before importing into Supabase.
   * Never deletes pix.json or previous backups.
   */
  createPreSupabaseBackup(): string | null {
    try {
      if (!fs.existsSync(this.storePath)) return null;
      const entries = fs.readdirSync(this.baseDir);
      const existingBak = entries.find((name) =>
        name.startsWith('pix.json.pre-supabase.bak.'),
      );
      if (existingBak) {
        return path.join(this.baseDir, existingBak);
      }
      const bakPath = `${this.storePath}.pre-supabase.bak.${Date.now()}`;
      fs.copyFileSync(this.storePath, bakPath);
      return bakPath;
    } catch {
      return null;
    }
  }

  private toSupabaseSettingsRow(ownerUserId?: string | null): SupabasePixSettingsRow {
    return {
      id: true,
      owner_user_id: ownerUserId ?? null,
      enabled: this.config.enabled,
      provider: this.config.provider,
      environment: this.config.environment,
      project_name: this.config.projectName,
      recipient_label: this.config.recipientLabel,
      min_amount_brl: this.config.minAmountBrl,
      max_amount_brl: this.config.maxAmountBrl,
      sandbox_access_token_enc: this.config.sandboxAccessTokenEnc,
      sandbox_webhook_secret_enc: this.config.sandboxWebhookSecretEnc,
      production_access_token_enc: this.config.productionAccessTokenEnc,
      production_webhook_secret_enc: this.config.productionWebhookSecretEnc,
      updated_at: new Date(this.config.updatedAt || Date.now()).toISOString(),
    };
  }

  private toSupabaseDonationRow(ch: StoredPixCharge): SupabasePixDonationRow {
    return {
      id: ch.id,
      provider: ch.provider,
      environment: ch.environment || this.config.environment,
      provider_charge_id: ch.providerChargeId,
      donor_user_id: ch.createdByUserId,
      amount_brl: ch.amountBrl,
      status: ch.status,
      project_name: ch.projectName,
      recipient_label: ch.recipientLabel,
      qr_code_text: ch.qrCodeText,
      qr_code_base64: ch.qrCodeBase64,
      created_at: new Date(ch.createdAt).toISOString(),
      expires_at: new Date(ch.expiresAt).toISOString(),
      paid_at: ch.paidAt ? new Date(ch.paidAt).toISOString() : null,
    };
  }

  private fromSupabaseDonationRow(row: SupabasePixDonationRow): StoredPixCharge {
    return {
      id: row.id,
      provider: row.provider === 'asaas' ? 'asaas' : 'mercadopago',
      environment: row.environment === 'sandbox' ? 'sandbox' : 'production',
      providerChargeId: row.provider_charge_id || '',
      amountBrl: Number(row.amount_brl) || 0,
      status:
        row.status === 'paid' ||
        row.status === 'expired' ||
        row.status === 'cancelled'
          ? row.status
          : 'pending',
      projectName: row.project_name || this.config.projectName,
      recipientLabel: row.recipient_label || this.config.recipientLabel,
      qrCodeText: row.qr_code_text || '',
      qrCodeBase64: row.qr_code_base64 ?? null,
      createdAt: Date.parse(row.created_at) || Date.now(),
      expiresAt: Date.parse(row.expires_at) || Date.now(),
      paidAt: row.paid_at ? Date.parse(row.paid_at) : null,
      createdByUserId: row.donor_user_id ?? null,
    };
  }

  /**
   * Synchronizes PixService with Supabase persistence (non-destructive).
   * - Creates automatic pre-supabase backup of local pix.json before importing.
   * - Imports local settings only when Supabase has no pix_settings row yet.
   * - Merges historical local charges & webhook keys with ON CONFLICT DO NOTHING.
   * - Hydrates authoritative state from Supabase so settings survive logout & server restarts.
   */
  async ensureReady(): Promise<void> {
    if (!this.supabaseAdapter.isEnabled()) {
      return;
    }
    if (this.supabaseSynced) {
      return;
    }
    if (!this.supabaseSyncPromise) {
      this.supabaseSyncPromise = this.performSupabaseSync().finally(() => {
        this.supabaseSyncPromise = null;
      });
    }
    await this.supabaseSyncPromise;
  }

  private async performSupabaseSync(): Promise<void> {
    try {
      if (this.hasLocalDiskState) {
        this.createPreSupabaseBackup();
      }

      const [remoteSettings, remoteDonations, remoteWebhookKeys] =
        await Promise.all([
          this.supabaseAdapter.loadSettings(),
          this.supabaseAdapter.loadDonations(1000),
          this.supabaseAdapter.loadWebhookEventKeys(2000),
        ]);

      // 1. Settings sync (non-destructive)
      if (!remoteSettings) {
        if (this.hasLocalDiskState) {
          await this.supabaseAdapter.saveSettings(this.toSupabaseSettingsRow());
        }
      } else {
        const remoteSandboxTok = isEncryptedEnvelope(
          remoteSettings.sandbox_access_token_enc,
        )
          ? remoteSettings.sandbox_access_token_enc
          : null;
        const remoteSandboxWh = isEncryptedEnvelope(
          remoteSettings.sandbox_webhook_secret_enc,
        )
          ? remoteSettings.sandbox_webhook_secret_enc
          : null;
        const remoteProdTok = isEncryptedEnvelope(
          remoteSettings.production_access_token_enc,
        )
          ? remoteSettings.production_access_token_enc
          : null;
        const remoteProdWh = isEncryptedEnvelope(
          remoteSettings.production_webhook_secret_enc,
        )
          ? remoteSettings.production_webhook_secret_enc
          : null;

        this.config = {
          enabled:
            typeof remoteSettings.enabled === 'boolean'
              ? remoteSettings.enabled
              : this.config.enabled,
          provider:
            remoteSettings.provider === 'asaas' ? 'asaas' : 'mercadopago',
          environment:
            remoteSettings.environment === 'sandbox' ? 'sandbox' : 'production',
          projectName:
            typeof remoteSettings.project_name === 'string' &&
            remoteSettings.project_name.trim()
              ? remoteSettings.project_name.trim().slice(0, 60)
              : this.config.projectName,
          recipientLabel:
            typeof remoteSettings.recipient_label === 'string' &&
            remoteSettings.recipient_label.trim()
              ? remoteSettings.recipient_label.trim().slice(0, 80)
              : this.config.recipientLabel,
          minAmountBrl: clampAmount(
            remoteSettings.min_amount_brl,
            this.config.minAmountBrl,
          ),
          maxAmountBrl: clampAmount(
            remoteSettings.max_amount_brl,
            this.config.maxAmountBrl,
          ),
          sandboxAccessTokenEnc:
            remoteSandboxTok ?? this.config.sandboxAccessTokenEnc,
          sandboxWebhookSecretEnc:
            remoteSandboxWh ?? this.config.sandboxWebhookSecretEnc,
          productionAccessTokenEnc:
            remoteProdTok ?? this.config.productionAccessTokenEnc,
          productionWebhookSecretEnc:
            remoteProdWh ?? this.config.productionWebhookSecretEnc,
          updatedAt:
            Date.parse(remoteSettings.updated_at) || this.config.updatedAt,
        };
      }

      // 2. Non-destructive donation history merge (import local charges missing from Supabase)
      const remoteById = new Map<string, StoredPixCharge>();
      for (const row of remoteDonations) {
        remoteById.set(row.id, this.fromSupabaseDonationRow(row));
      }

      for (const localCharge of this.charges) {
        if (!remoteById.has(localCharge.id)) {
          try {
            await this.supabaseAdapter.upsertDonation(
              this.toSupabaseDonationRow(localCharge),
              { ignoreDuplicates: true },
            );
            remoteById.set(localCharge.id, localCharge);
          } catch {
            // Keep local charge in memory if remote insert fails transiently
            remoteById.set(localCharge.id, localCharge);
          }
        }
      }

      this.charges = Array.from(remoteById.values()).sort(
        (a, b) => a.createdAt - b.createdAt,
      );

      // 3. Non-destructive webhook idempotency keys merge
      const remoteKeySet = new Set(remoteWebhookKeys);
      for (const localKey of this.processedWebhookKeys) {
        if (!remoteKeySet.has(localKey)) {
          const providerGuess = localKey.startsWith('asaas')
            ? 'asaas'
            : 'mercadopago';
          await this.supabaseAdapter.insertWebhookEvent({
            event_key: localKey,
            provider: providerGuess,
            provider_charge_id: null,
          });
          remoteKeySet.add(localKey);
        }
      }
      this.processedWebhookKeys = remoteKeySet;
      this.supabaseSynced = true;
    } catch {
      // Preserve local state seamlessly if Supabase is momentarily unreachable
    }
  }

  private persistToDisk(): void {
    try {
      fs.mkdirSync(this.baseDir, { recursive: true });
      const activeToken = this.getActiveAccessTokenEnvelope();
      const activeWebhook = this.getActiveWebhookSecretEnvelope();
      const payload: PixStoreFileShape = {
        version: 2,
        config: {
          ...this.config,
          accessTokenEnc: activeToken,
          webhookSecretEnc: activeWebhook,
        },
        charges: this.charges.slice(-1000),
        processedWebhookKeys: Array.from(this.processedWebhookKeys).slice(-2000),
      };
      const tempPath = `${this.storePath}.${process.pid}.${Date.now()}.tmp`;
      fs.writeFileSync(tempPath, JSON.stringify(payload, null, 2), 'utf8');
      fs.renameSync(tempPath, this.storePath);
    } catch {
      // Ignore disk write failure on read-only containers when Supabase is active
    }
  }

  private async persistSettings(ownerUserId?: string | null): Promise<void> {
    this.persistToDisk();
    if (this.supabaseAdapter.isEnabled()) {
      await this.supabaseAdapter.saveSettings(
        this.toSupabaseSettingsRow(ownerUserId),
      );
    }
  }

  private async persistCharge(charge: StoredPixCharge): Promise<void> {
    this.persistToDisk();
    if (this.supabaseAdapter.isEnabled()) {
      await this.supabaseAdapter.upsertDonation(
        this.toSupabaseDonationRow(charge),
      );
    }
  }

  private async persistWebhookKey(
    eventKey: string,
    provider: PixProviderId,
    providerChargeId: string,
  ): Promise<void> {
    if (this.supabaseAdapter.isEnabled()) {
      await this.supabaseAdapter.insertWebhookEvent({
        event_key: eventKey,
        provider,
        provider_charge_id: providerChargeId || null,
      });
    }
  }

  private expireStaleCharges(): StoredPixCharge[] {
    const now = Date.now();
    const expired: StoredPixCharge[] = [];
    for (const ch of this.charges) {
      if (ch.status === 'pending' && now > ch.expiresAt) {
        ch.status = 'expired';
        expired.push(ch);
      }
    }
    if (expired.length > 0) {
      this.persistToDisk();
      if (this.supabaseAdapter.isEnabled()) {
        for (const ch of expired) {
          void this.supabaseAdapter
            .upsertDonation(this.toSupabaseDonationRow(ch))
            .catch(() => {});
        }
      }
    }
    return expired;
  }

  getPublicConfig(): PixConfigPublic {
    const activeToken = this.decryptSecret(this.getActiveAccessTokenEnvelope());
    const activeWebhook = this.decryptSecret(
      this.getActiveWebhookSecretEnvelope(),
    );
    const hasSandboxToken = Boolean(
      this.decryptSecret(this.config.sandboxAccessTokenEnc),
    );
    const hasProductionToken = Boolean(
      this.decryptSecret(this.config.productionAccessTokenEnc),
    );
    const hasSandboxWebhook = Boolean(
      this.decryptSecret(this.config.sandboxWebhookSecretEnc),
    );
    const hasProductionWebhook = Boolean(
      this.decryptSecret(this.config.productionWebhookSecretEnc),
    );

    return {
      enabled: this.config.enabled,
      provider: this.config.provider,
      environment: this.config.environment,
      projectName: this.config.projectName,
      recipientLabel: this.config.recipientLabel,
      minAmountBrl: this.config.minAmountBrl,
      maxAmountBrl: this.config.maxAmountBrl,
      hasAccessToken: Boolean(activeToken),
      accessTokenMasked: maskSecret(activeToken),
      hasWebhookSecret: Boolean(activeWebhook),
      webhookSecretMasked: maskSecret(activeWebhook),
      hasSandboxAccessToken: hasSandboxToken,
      hasProductionAccessToken: hasProductionToken,
      hasSandboxWebhookSecret: hasSandboxWebhook,
      hasProductionWebhookSecret: hasProductionWebhook,
      persistedInSupabase: this.supabaseAdapter.isEnabled(),
      updatedAt: this.config.updatedAt,
    };
  }

  getPublicSupportStatus(): {
    enabled: boolean;
    configured: boolean;
    projectName: string;
    recipientLabel: string;
    minAmountBrl: number;
    maxAmountBrl: number;
    provider: PixProviderId;
    environment: PixEnvironment;
  } {
    const accessToken = this.decryptSecret(this.getActiveAccessTokenEnvelope());
    return {
      enabled: this.config.enabled,
      configured: Boolean(accessToken),
      projectName: this.config.projectName,
      recipientLabel: this.config.recipientLabel,
      minAmountBrl: this.config.minAmountBrl,
      maxAmountBrl: this.config.maxAmountBrl,
      provider: this.config.provider,
      environment: this.config.environment,
    };
  }

  async updateConfig(
    input: PixConfigUpdateInput,
    ownerUserId?: string | null,
  ): Promise<PixConfigPublic> {
    await this.ensureReady();

    const nextMin =
      input.minAmountBrl !== undefined
        ? clampAmount(input.minAmountBrl, this.config.minAmountBrl)
        : this.config.minAmountBrl;
    const nextMax =
      input.maxAmountBrl !== undefined
        ? clampAmount(input.maxAmountBrl, this.config.maxAmountBrl)
        : this.config.maxAmountBrl;

    if (nextMin > nextMax) {
      throw new PixValidationError(
        'O valor mínimo não pode ser maior que o valor máximo permitido.',
      );
    }

    if (input.enabled !== undefined) {
      this.config.enabled = Boolean(input.enabled);
    }
    if (input.provider === 'mercadopago' || input.provider === 'asaas') {
      this.config.provider = input.provider;
    }
    if (input.environment === 'sandbox' || input.environment === 'production') {
      this.config.environment = input.environment;
    }
    if (typeof input.projectName === 'string' && input.projectName.trim()) {
      this.config.projectName = input.projectName.trim().slice(0, 60);
    }
    if (typeof input.recipientLabel === 'string' && input.recipientLabel.trim()) {
      this.config.recipientLabel = input.recipientLabel.trim().slice(0, 80);
    }

    this.config.minAmountBrl = nextMin;
    this.config.maxAmountBrl = nextMax;

    const targetEnv = this.config.environment;
    if (input.clearCredentials) {
      // Only clears the currently selected environment so the other environment stays preserved
      this.setActiveAccessTokenEnvelope(targetEnv, null);
      this.setActiveWebhookSecretEnvelope(targetEnv, null);
    }
    if (typeof input.accessToken === 'string' && input.accessToken.trim()) {
      this.setActiveAccessTokenEnvelope(
        targetEnv,
        this.encryptSecret(input.accessToken.trim()),
      );
    }
    if (typeof input.webhookSecret === 'string' && input.webhookSecret.trim()) {
      this.setActiveWebhookSecretEnvelope(
        targetEnv,
        this.encryptSecret(input.webhookSecret.trim()),
      );
    }

    this.config.updatedAt = Date.now();
    await this.persistSettings(ownerUserId);
    return this.getPublicConfig();
  }

  getAdminHistory(): PixAdminHistoryResponse {
    this.expireStaleCharges();
    let totalConfirmedBrl = 0;
    let confirmedCount = 0;
    let pendingCount = 0;

    const entries: PixAdminHistoryEntry[] = [...this.charges]
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, 200)
      .map((ch) => {
        if (ch.status === 'paid') {
          totalConfirmedBrl += ch.amountBrl;
          confirmedCount += 1;
        } else if (ch.status === 'pending') {
          pendingCount += 1;
        }
        return {
          id: ch.id,
          provider: ch.provider,
          providerChargeId: ch.providerChargeId,
          amountBrl: ch.amountBrl,
          status: ch.status,
          createdAt: ch.createdAt,
          paidAt: ch.paidAt,
          expiresAt: ch.expiresAt,
        };
      });

    return {
      totalConfirmedBrl: Number(totalConfirmedBrl.toFixed(2)),
      confirmedCount,
      pendingCount,
      charges: entries,
    };
  }

  getCharge(chargeId: string): PixChargePublic | null {
    this.expireStaleCharges();
    const found = this.charges.find((c) => c.id === chargeId);
    if (!found) return null;
    const { createdByUserId: _omit, environment: _env, ...pub } = found;
    return pub;
  }

  getChargeOwnerUserId(chargeId: string): string | null {
    const found = this.charges.find((c) => c.id === chargeId);
    return found?.createdByUserId ?? null;
  }

  async createCharge(params: {
    amountBrl: unknown;
    createdByUserId: string | null;
    payerEmail?: string | null;
  }): Promise<PixChargePublic> {
    await this.ensureReady();

    if (!this.config.enabled) {
      throw new PixConfigurationError(
        'O apoio via Pix está desativado no momento pela administração.',
      );
    }
    const activeEnv = this.config.environment;
    const accessToken = this.decryptSecret(
      this.getActiveAccessTokenEnvelope(activeEnv),
    );
    if (!accessToken) {
      throw new PixConfigurationError(
        `As credenciais da API Pix para o ambiente ${activeEnv === 'production' ? 'Produção' : 'Sandbox'} ainda não foram configuradas pelo proprietário em Configurações → Administração → Doações via Pix.`,
      );
    }

    const parsedAmount = Number(params.amountBrl);
    if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
      throw new PixValidationError('Informe um valor válido em reais.');
    }
    const amountBrl = Number(parsedAmount.toFixed(2));
    if (
      amountBrl < this.config.minAmountBrl ||
      amountBrl > this.config.maxAmountBrl
    ) {
      throw new PixValidationError(
        `O valor da contribuição deve estar entre R$ ${this.config.minAmountBrl.toFixed(2)} e R$ ${this.config.maxAmountBrl.toFixed(2)}.`,
      );
    }

    const chargeId = `pix-${crypto.randomUUID().slice(0, 12)}`;
    const now = Date.now();
    const expiresAt = now + 15 * 60 * 1000;
    const safeEmail =
      params.payerEmail && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(params.payerEmail)
        ? params.payerEmail
        : 'apoiador@blackstream.local';

    let providerChargeId = '';
    let qrCodeText = '';
    let qrCodeBase64: string | null = null;
    let resolvedExpiresAt = expiresAt;

    if (this.config.provider === 'mercadopago') {
      // Strictly Mercado Pago Payments API (/v1/payments)
      const mpRes = await fetch('https://api.mercadopago.com/v1/payments', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
          'X-Idempotency-Key': chargeId,
        },
        body: JSON.stringify({
          transaction_amount: amountBrl,
          description: `Apoio ${this.config.projectName}`,
          payment_method_id: 'pix',
          date_of_expiration: new Date(expiresAt).toISOString(),
          payer: {
            email: safeEmail,
          },
          external_reference: chargeId,
        }),
      });

      const mpData = (await mpRes.json().catch(() => ({}))) as {
        id?: number | string;
        message?: string;
        date_of_expiration?: string;
        point_of_interaction?: {
          transaction_data?: {
            qr_code?: string;
            qr_code_base64?: string;
          };
        };
      };

      if (!mpRes.ok || !mpData?.id) {
        throw new PixConfigurationError(
          mpData?.message ||
            'O provedor Mercado Pago recusou a geração da cobrança Pix. Verifique o Access Token configurado.',
        );
      }

      providerChargeId = String(mpData.id);
      qrCodeText =
        mpData.point_of_interaction?.transaction_data?.qr_code?.trim() || '';
      const rawB64 =
        mpData.point_of_interaction?.transaction_data?.qr_code_base64?.trim() ||
        '';
      qrCodeBase64 = rawB64
        ? rawB64.startsWith('data:image/')
          ? rawB64
          : `data:image/png;base64,${rawB64}`
        : null;

      if (mpData.date_of_expiration) {
        const parsedExp = Date.parse(mpData.date_of_expiration);
        if (Number.isFinite(parsedExp) && parsedExp > now) {
          resolvedExpiresAt = parsedExp;
        }
      }
    } else {
      // Asaas Pix API
      const baseUrl =
        activeEnv === 'sandbox'
          ? 'https://sandbox.asaas.com/api/v3'
          : 'https://api.asaas.com/v3';

      const asaasCreate = await fetch(`${baseUrl}/payments`, {
        method: 'POST',
        headers: {
          access_token: accessToken,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          billingType: 'PIX',
          value: amountBrl,
          dueDate: new Date(expiresAt).toISOString().slice(0, 10),
          description: `Apoio ${this.config.projectName}`,
          externalReference: chargeId,
        }),
      });

      const asaasPayment = (await asaasCreate.json().catch(() => ({}))) as {
        id?: string;
        errors?: Array<{ description?: string }>;
      };

      if (!asaasCreate.ok || !asaasPayment?.id) {
        throw new PixConfigurationError(
          asaasPayment?.errors?.[0]?.description ||
            'O provedor Asaas recusou a geração da cobrança Pix.',
        );
      }

      providerChargeId = String(asaasPayment.id);

      const qrRes = await fetch(
        `${baseUrl}/payments/${encodeURIComponent(providerChargeId)}/pixQrCode`,
        {
          headers: { access_token: accessToken },
        },
      );
      const qrJson = (await qrRes.json().catch(() => ({}))) as {
        payload?: string;
        encodedImage?: string;
      };
      qrCodeText = (qrJson?.payload || '').trim();
      if (qrJson?.encodedImage) {
        qrCodeBase64 = qrJson.encodedImage.startsWith('data:image/')
          ? qrJson.encodedImage
          : `data:image/png;base64,${qrJson.encodedImage}`;
      }
    }

    if (!qrCodeText) {
      throw new PixConfigurationError(
        'O provedor de pagamento não retornou o código Copia e Cola Pix.',
      );
    }

    if (!qrCodeBase64) {
      qrCodeBase64 = await QRCode.toDataURL(qrCodeText, {
        width: 280,
        margin: 2,
        color: {
          dark: '#09090B',
          light: '#FFFFFF',
        },
      });
    }

    const record: StoredPixCharge = {
      id: chargeId,
      provider: this.config.provider,
      environment: activeEnv,
      providerChargeId,
      amountBrl,
      status: 'pending',
      projectName: this.config.projectName,
      recipientLabel: this.config.recipientLabel,
      qrCodeText,
      qrCodeBase64,
      expiresAt: resolvedExpiresAt,
      createdAt: now,
      paidAt: null,
      createdByUserId: params.createdByUserId,
    };

    this.charges.push(record);
    await this.persistCharge(record);
    const { createdByUserId: _omit, environment: _env, ...pub } = record;
    return pub;
  }

  private async fetchProviderPaymentStatus(
    provider: PixProviderId,
    environment: PixEnvironment,
    providerChargeId: string,
    accessToken: string,
  ): Promise<PixChargeStatus | null> {
    if (provider === 'mercadopago') {
      const res = await fetch(
        `https://api.mercadopago.com/v1/payments/${encodeURIComponent(providerChargeId)}`,
        {
          headers: {
            Authorization: `Bearer ${accessToken}`,
          },
        },
      );
      if (!res.ok) return null;
      const data = (await res.json().catch(() => ({}))) as {
        status?: string;
      };
      if (data.status === 'approved') return 'paid';
      if (
        data.status === 'cancelled' ||
        data.status === 'rejected' ||
        data.status === 'charged_back'
      ) {
        return 'cancelled';
      }
      return 'pending';
    }

    const baseUrl =
      environment === 'sandbox'
        ? 'https://sandbox.asaas.com/api/v3'
        : 'https://api.asaas.com/v3';
    const res = await fetch(
      `${baseUrl}/payments/${encodeURIComponent(providerChargeId)}`,
      {
        headers: { access_token: accessToken },
      },
    );
    if (!res.ok) return null;
    const data = (await res.json().catch(() => ({}))) as {
      status?: string;
    };
    if (data.status === 'RECEIVED' || data.status === 'CONFIRMED') return 'paid';
    if (data.status === 'OVERDUE') return 'expired';
    if (data.status === 'DELETED' || data.status === 'REFUNDED') {
      return 'cancelled';
    }
    return 'pending';
  }

  private applyChargeTransition(
    charge: StoredPixCharge,
    nextStatus: PixChargeStatus,
  ): boolean {
    if (charge.status === 'paid' || charge.status === 'cancelled') {
      return false;
    }
    if (charge.status === 'expired' && nextStatus === 'pending') {
      return false;
    }
    if (charge.status === nextStatus) {
      return false;
    }
    charge.status = nextStatus;
    if (nextStatus === 'paid' && !charge.paidAt) {
      charge.paidAt = Date.now();
    }
    return true;
  }

  async refreshChargeStatus(chargeId: string): Promise<PixChargePublic | null> {
    await this.ensureReady();
    this.expireStaleCharges();
    const charge = this.charges.find((c) => c.id === chargeId);
    if (!charge) return null;

    if (charge.status === 'pending') {
      const chargeEnv = charge.environment || this.config.environment;
      const accessToken = this.decryptSecret(
        this.getActiveAccessTokenEnvelope(chargeEnv),
      );
      if (accessToken) {
        try {
          const liveStatus = await this.fetchProviderPaymentStatus(
            charge.provider,
            chargeEnv,
            charge.providerChargeId,
            accessToken,
          );
          if (liveStatus && this.applyChargeTransition(charge, liveStatus)) {
            await this.persistCharge(charge);
          }
        } catch {
          // Keep current local status if upstream is momentarily unreachable
        }
      }
    }

    const { createdByUserId: _omit, environment: _env, ...pub } = charge;
    return pub;
  }

  async handleWebhook(params: {
    provider: PixProviderId;
    headers: Record<string, string | undefined>;
    query: Record<string, string | undefined>;
    body: unknown;
  }): Promise<{
    handled: boolean;
    duplicate: boolean;
    changed: boolean;
    charge: PixChargePublic | null;
    ownerUserId: string | null;
  }> {
    await this.ensureReady();

    const bodyObj =
      params.body && typeof params.body === 'object'
        ? (params.body as Record<string, unknown>)
        : {};

    let providerChargeId = '';
    let explicitEventId = '';
    let actionLabel = '';

    if (params.provider === 'mercadopago') {
      const dataField =
        bodyObj.data && typeof bodyObj.data === 'object'
          ? (bodyObj.data as Record<string, unknown>)
          : {};
      providerChargeId = String(
        params.query['data.id'] ||
          params.query.id ||
          dataField.id ||
          bodyObj.id ||
          '',
      ).trim();

      actionLabel = String(bodyObj.action || bodyObj.type || 'payment');
      explicitEventId = bodyObj.id ? `mp:${String(bodyObj.id)}:${actionLabel}` : '';
    } else {
      const paymentObj =
        bodyObj.payment && typeof bodyObj.payment === 'object'
          ? (bodyObj.payment as Record<string, unknown>)
          : {};
      providerChargeId = String(paymentObj.id || '').trim();
      actionLabel = String(bodyObj.event || 'payment');
      explicitEventId = bodyObj.id ? `asaas:${String(bodyObj.id)}:${actionLabel}` : '';
    }

    const matchingCharge = providerChargeId
      ? this.charges.find(
          (c) =>
            c.provider === params.provider &&
            c.providerChargeId === providerChargeId,
        )
      : undefined;
    const effectiveEnv = matchingCharge?.environment || this.config.environment;
    const accessToken = this.decryptSecret(
      this.getActiveAccessTokenEnvelope(effectiveEnv),
    );
    const webhookSecret = this.decryptSecret(
      this.getActiveWebhookSecretEnvelope(effectiveEnv),
    );

    if (!accessToken) {
      throw new PixConfigurationError('Provedor Pix não configurado.');
    }

    if (params.provider === 'mercadopago') {
      if (webhookSecret) {
        const valid = verifyMercadoPagoWebhookSignature({
          signatureHeader: params.headers['x-signature'],
          requestIdHeader: params.headers['x-request-id'],
          dataId: providerChargeId,
          webhookSecret,
        });
        if (!valid) {
          throw new PixWebhookAuthError(
            'Assinatura x-signature do webhook Mercado Pago inválida.',
          );
        }
      }
    } else if (webhookSecret) {
      const headerToken = params.headers['asaas-access-token'] || '';
      if (!timingSafeUtf8Equal(headerToken, webhookSecret)) {
        throw new PixWebhookAuthError(
          'Token asaas-access-token inválido no webhook.',
        );
      }
    }

    if (!providerChargeId) {
      return {
        handled: false,
        duplicate: false,
        changed: false,
        charge: null,
        ownerUserId: null,
      };
    }

    if (explicitEventId && this.processedWebhookKeys.has(explicitEventId)) {
      if (matchingCharge) {
        const { createdByUserId, environment: _env, ...pub } = matchingCharge;
        return {
          handled: true,
          duplicate: true,
          changed: false,
          charge: pub,
          ownerUserId: createdByUserId,
        };
      }
      return {
        handled: true,
        duplicate: true,
        changed: false,
        charge: null,
        ownerUserId: null,
      };
    }

    if (!matchingCharge) {
      return {
        handled: false,
        duplicate: false,
        changed: false,
        charge: null,
        ownerUserId: null,
      };
    }

    // Always verify authoritative payment status directly against provider Payments API (/v1/payments)
    const verifiedStatus = await this.fetchProviderPaymentStatus(
      params.provider,
      effectiveEnv,
      providerChargeId,
      accessToken,
    );
    if (!verifiedStatus) {
      throw new PixWebhookAuthError(
        'Não foi possível confirmar a cobrança junto à API do provedor Pix.',
      );
    }

    const statusDedupKey = `${params.provider}:${providerChargeId}:${verifiedStatus}`;
    const alreadySameFinalState =
      (matchingCharge.status === 'paid' ||
        matchingCharge.status === 'cancelled') &&
      this.processedWebhookKeys.has(statusDedupKey);

    if (explicitEventId) {
      this.processedWebhookKeys.add(explicitEventId);
      await this.persistWebhookKey(
        explicitEventId,
        params.provider,
        providerChargeId,
      );
    }
    this.processedWebhookKeys.add(statusDedupKey);
    await this.persistWebhookKey(
      statusDedupKey,
      params.provider,
      providerChargeId,
    );

    const changed = this.applyChargeTransition(matchingCharge, verifiedStatus);
    await this.persistCharge(matchingCharge);

    const { createdByUserId, environment: _env, ...pub } = matchingCharge;
    return {
      handled: true,
      duplicate: alreadySameFinalState && !changed,
      changed,
      charge: pub,
      ownerUserId: createdByUserId,
    };
  }
}
