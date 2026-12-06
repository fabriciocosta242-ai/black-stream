import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  FeedbackCategory,
  FeedbackListResponse,
  FeedbackReportPublic,
  FeedbackStatus,
} from '../shared/types.ts';

interface StoredFeedbackReport {
  id: string;
  authorUserId: string;
  authorName: string;
  authorUsername: string;
  authorAvatarUrl: string | null;
  category: FeedbackCategory;
  title: string;
  description: string;
  status: FeedbackStatus;
  /** Voter keys (e.g., `u:<userId>` or `v:<visitorId>`) that liked this report */
  likedByKeys: string[];
  /** Anti-abuse IP+UA hashes for unauthenticated visitor likes to prevent cookie-clearing inflation */
  likedByVisitorHashes: string[];
  createdAt: number;
  updatedAt: number;
  resolvedAt: number | null;
  resolvedByName: string | null;
}

interface PersistedFeedbackState {
  version: 1;
  reports: StoredFeedbackReport[];
}

export class FeedbackStoreError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const MAX_REPORTS = 500;
const MIN_TITLE_LEN = 3;
const MAX_TITLE_LEN = 120;
const MIN_DESC_LEN = 6;
const MAX_DESC_LEN = 1200;
const CREATE_WINDOW_MS = 60_000;
const MAX_CREATES_PER_WINDOW = 5;

function sanitizeCategory(value: unknown): FeedbackCategory {
  if (value === 'bug' || value === 'complaint' || value === 'suggestion') {
    return value;
  }
  return 'complaint';
}

function sanitizeStatus(value: unknown): FeedbackStatus | null {
  if (value === 'pending' || value === 'resolved') {
    return value;
  }
  return null;
}

function sanitizeText(value: unknown, maxLen: number): string {
  if (typeof value !== 'string') return '';
  return value.replace(/\r\n/g, '\n').trim().slice(0, maxLen);
}

export class FeedbackStore {
  private readonly filePath: string;
  private reports: StoredFeedbackReport[] = [];
  private readonly createTimestampsByUser = new Map<string, number[]>();

  constructor(dataDir: string) {
    fs.mkdirSync(dataDir, { recursive: true });
    this.filePath = path.join(dataDir, 'feedback.json');
    this.loadFromDisk();
  }

  private loadFromDisk(): void {
    try {
      if (!fs.existsSync(this.filePath)) {
        this.reports = [];
        return;
      }
      const raw = fs.readFileSync(this.filePath, 'utf8');
      if (!raw.trim()) {
        this.reports = [];
        return;
      }
      const parsed = JSON.parse(raw) as Partial<PersistedFeedbackState>;
      const list = Array.isArray(parsed.reports) ? parsed.reports : [];
      this.reports = list
        .filter((item): item is StoredFeedbackReport => Boolean(item && typeof item.id === 'string'))
        .map((item) => ({
          id: String(item.id),
          authorUserId: String(item.authorUserId || ''),
          authorName: sanitizeText(item.authorName, 64) || 'Usuário',
          authorUsername: sanitizeText(item.authorUsername, 32) || 'usuario',
          authorAvatarUrl: typeof item.authorAvatarUrl === 'string' ? item.authorAvatarUrl : null,
          category: sanitizeCategory(item.category),
          title: sanitizeText(item.title, MAX_TITLE_LEN) || 'Relato',
          description: sanitizeText(item.description, MAX_DESC_LEN),
          status: (item.status === 'resolved' ? 'resolved' : 'pending') as FeedbackStatus,
          likedByKeys: Array.isArray(item.likedByKeys)
            ? Array.from(new Set(item.likedByKeys.filter((k): k is string => typeof k === 'string' && k.length > 0)))
            : [],
          likedByVisitorHashes: Array.isArray(item.likedByVisitorHashes)
            ? Array.from(new Set(item.likedByVisitorHashes.filter((h): h is string => typeof h === 'string' && h.length > 0)))
            : [],
          createdAt: typeof item.createdAt === 'number' && Number.isFinite(item.createdAt) ? item.createdAt : Date.now(),
          updatedAt: typeof item.updatedAt === 'number' && Number.isFinite(item.updatedAt) ? item.updatedAt : Date.now(),
          resolvedAt: typeof item.resolvedAt === 'number' && Number.isFinite(item.resolvedAt) ? item.resolvedAt : null,
          resolvedByName: typeof item.resolvedByName === 'string' ? item.resolvedByName : null,
        }))
        .slice(0, MAX_REPORTS);
    } catch {
      this.reports = [];
    }
  }

  private persist(): void {
    const payload: PersistedFeedbackState = {
      version: 1,
      reports: this.reports,
    };
    const tmpPath = `${this.filePath}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmpPath, this.filePath);
  }

  private toPublic(
    report: StoredFeedbackReport,
    viewerKey: string | null,
    visitorHash: string | null,
    isAuthenticated: boolean,
  ): FeedbackReportPublic {
    const likedByKey = Boolean(viewerKey && report.likedByKeys.includes(viewerKey));
    const likedByVisitorHash = Boolean(
      !isAuthenticated && visitorHash && report.likedByVisitorHashes.includes(visitorHash),
    );
    return {
      id: report.id,
      authorUserId: report.authorUserId,
      authorName: report.authorName,
      authorUsername: report.authorUsername,
      authorAvatarUrl: report.authorAvatarUrl,
      category: report.category,
      title: report.title,
      description: report.description,
      status: report.status,
      likesCount: report.likedByKeys.length,
      viewerHasLiked: likedByKey || likedByVisitorHash,
      createdAt: report.createdAt,
      updatedAt: report.updatedAt,
      resolvedAt: report.resolvedAt,
      resolvedByName: report.resolvedByName,
    };
  }

  listReports(options: {
    viewerKey: string | null;
    visitorHash: string | null;
    isAuthenticated: boolean;
    statusFilter?: FeedbackStatus | 'all';
  }): FeedbackListResponse {
    const pendingCount = this.reports.filter((r) => r.status === 'pending').length;
    const resolvedCount = this.reports.length - pendingCount;
    const filter = options.statusFilter === 'pending' || options.statusFilter === 'resolved'
      ? options.statusFilter
      : 'all';

    const filtered = filter === 'all'
      ? this.reports
      : this.reports.filter((r) => r.status === filter);

    const sorted = [...filtered].sort((a, b) => {
      if (a.status !== b.status) {
        return a.status === 'pending' ? -1 : 1;
      }
      if (b.likedByKeys.length !== a.likedByKeys.length) {
        return b.likedByKeys.length - a.likedByKeys.length;
      }
      return b.createdAt - a.createdAt;
    });

    return {
      reports: sorted.map((r) =>
        this.toPublic(r, options.viewerKey, options.visitorHash, options.isAuthenticated),
      ),
      counts: {
        total: this.reports.length,
        pending: pendingCount,
        resolved: resolvedCount,
      },
    };
  }

  createReport(
    author: {
      id: string;
      name: string;
      username: string;
      avatarUrl: string | null;
    },
    input: {
      category?: unknown;
      title?: unknown;
      description?: unknown;
    },
  ): FeedbackReportPublic {
    const now = Date.now();
    const recent = (this.createTimestampsByUser.get(author.id) ?? []).filter(
      (ts) => now - ts < CREATE_WINDOW_MS,
    );
    if (recent.length >= MAX_CREATES_PER_WINDOW) {
      throw new FeedbackStoreError(
        429,
        'Você enviou muitos relatos seguidos. Aguarde um instante antes de publicar outro.',
      );
    }

    const title = sanitizeText(input.title, MAX_TITLE_LEN);
    const description = sanitizeText(input.description, MAX_DESC_LEN);
    const category = sanitizeCategory(input.category);

    if (title.length < MIN_TITLE_LEN) {
      throw new FeedbackStoreError(
        400,
        `Informe um título com pelo menos ${MIN_TITLE_LEN} caracteres.`,
      );
    }
    if (description.length < MIN_DESC_LEN) {
      throw new FeedbackStoreError(
        400,
        `Descreva o relato com pelo menos ${MIN_DESC_LEN} caracteres.`,
      );
    }

    const report: StoredFeedbackReport = {
      id: `fb-${crypto.randomBytes(6).toString('hex')}`,
      authorUserId: author.id,
      authorName: sanitizeText(author.name, 64) || 'Usuário',
      authorUsername: sanitizeText(author.username, 32) || 'usuario',
      authorAvatarUrl: author.avatarUrl ?? null,
      category,
      title,
      description,
      status: 'pending',
      likedByKeys: [],
      likedByVisitorHashes: [],
      createdAt: now,
      updatedAt: now,
      resolvedAt: null,
      resolvedByName: null,
    };

    recent.push(now);
    this.createTimestampsByUser.set(author.id, recent);

    this.reports.unshift(report);
    if (this.reports.length > MAX_REPORTS) {
      this.reports = this.reports.slice(0, MAX_REPORTS);
    }
    this.persist();

    return this.toPublic(report, `u:${author.id}`, null, true);
  }

  toggleLike(
    reportId: string,
    voter: {
      viewerKey: string;
      visitorHash: string | null;
      isAuthenticated: boolean;
    },
  ): FeedbackReportPublic {
    const report = this.reports.find((r) => r.id === reportId);
    if (!report) {
      throw new FeedbackStoreError(404, 'Relato não encontrado.');
    }

    const keyIndex = report.likedByKeys.indexOf(voter.viewerKey);
    const hashKey = voter.visitorHash ? `vh:${voter.visitorHash}` : null;
    const hashKeyIndex = hashKey ? report.likedByKeys.indexOf(hashKey) : -1;
    const hasHashRecord = Boolean(
      voter.visitorHash && report.likedByVisitorHashes.includes(voter.visitorHash),
    );

    if (voter.isAuthenticated) {
      if (keyIndex >= 0) {
        report.likedByKeys.splice(keyIndex, 1);
      } else {
        report.likedByKeys.push(voter.viewerKey);
      }
    } else {
      // Unauthenticated visitor: use both cookie-backed voterKey and IP+UA hash so clearing cookies cannot inflate likes.
      const effectiveKey = hashKey ?? voter.viewerKey;
      const existingIdx = report.likedByKeys.indexOf(effectiveKey);
      if (existingIdx >= 0 || keyIndex >= 0 || hashKeyIndex >= 0 || hasHashRecord) {
        if (existingIdx >= 0) report.likedByKeys.splice(existingIdx, 1);
        if (keyIndex >= 0 && report.likedByKeys[keyIndex] === voter.viewerKey) {
          report.likedByKeys.splice(keyIndex, 1);
        }
        if (voter.visitorHash) {
          report.likedByVisitorHashes = report.likedByVisitorHashes.filter(
            (h) => h !== voter.visitorHash,
          );
        }
      } else {
        report.likedByKeys.push(effectiveKey);
        if (voter.visitorHash && !report.likedByVisitorHashes.includes(voter.visitorHash)) {
          report.likedByVisitorHashes.push(voter.visitorHash);
        }
      }
    }

    this.persist();
    return this.toPublic(
      report,
      voter.isAuthenticated ? voter.viewerKey : (hashKey ?? voter.viewerKey),
      voter.visitorHash,
      voter.isAuthenticated,
    );
  }

  updateStatus(
    reportId: string,
    nextStatusRaw: unknown,
    adminName: string,
  ): FeedbackReportPublic {
    const nextStatus = sanitizeStatus(nextStatusRaw);
    if (!nextStatus) {
      throw new FeedbackStoreError(400, 'Status inválido. Use "pending" ou "resolved".');
    }
    const report = this.reports.find((r) => r.id === reportId);
    if (!report) {
      throw new FeedbackStoreError(404, 'Relato não encontrado.');
    }

    const now = Date.now();
    report.status = nextStatus;
    report.updatedAt = now;
    if (nextStatus === 'resolved') {
      report.resolvedAt = now;
      report.resolvedByName = sanitizeText(adminName, 64) || 'Administrador';
    } else {
      report.resolvedAt = null;
      report.resolvedByName = null;
    }

    this.persist();
    return this.toPublic(report, null, null, true);
  }

  deleteReport(reportId: string): { deletedId: string } {
    const idx = this.reports.findIndex((r) => r.id === reportId);
    if (idx === -1) {
      throw new FeedbackStoreError(404, 'Relato não encontrado.');
    }
    this.reports.splice(idx, 1);
    this.persist();
    return { deletedId: reportId };
  }
}
