import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

import {
  DesktopSourceReconciler,
  buildWindowUnavailableGuidance,
  extractProcessHint,
  normalizeWindowTitle,
} from '../src/lib/windowSourceStability';
import {
  clearDiagnosticsEventHistory,
  getBlackStreamDiagnostics,
  recordWindowEnumerationAttempt,
  recordWindowSelectionResolution,
} from '../src/lib/diagnosticsRegistry';

const require = createRequire(import.meta.url);
const windowMatcher = require('../electron/windowMatcher.cjs') as {
  normalizeSourceHandlePrefix: (id: string) => string;
  normalizeWindowTitle: (name: string) => string;
  extractProcessHint: (
    name: string,
    explicitProcessName?: string | null,
  ) => string | null;
  matchDesktopSource: (
    sources: Array<{
      id: string;
      name: string;
      kind?: 'screen' | 'window';
      processHint?: string | null;
    }>,
    target: {
      sourceId?: string;
      sourceName?: string;
      sourceKind?: 'screen' | 'window';
      processHint?: string | null;
    } | null,
  ) => {
    chosen: { id: string; name: string } | null;
    matchedBy:
      | 'exact-id'
      | 'hwnd-prefix'
      | 'title-match'
      | 'process-match'
      | 'fallback-screen'
      | 'unmatched';
    fallbackToScreenOccurred: boolean;
  };
  resolveDesktopSourceWithRetries: (args: {
    fetchSources: (attempt: number) => Promise<
      Array<{
        id: string;
        name: string;
        kind?: 'screen' | 'window';
        processHint?: string | null;
      }>
    >;
    target: {
      sourceId?: string;
      sourceName?: string;
      sourceKind?: 'screen' | 'window';
      processHint?: string | null;
    } | null;
    maxRetries?: number;
    retryDelaysMs?: number[];
  }) => Promise<{
    chosen: { id: string; name: string } | null;
    matchedBy:
      | 'exact-id'
      | 'hwnd-prefix'
      | 'title-match'
      | 'process-match'
      | 'fallback-screen'
      | 'unmatched';
    fallbackToScreenOccurred: boolean;
    attempts: number;
    durationMs: number;
    error: string | null;
  }>;
  withTimeout: <T>(
    promise: Promise<T>,
    timeoutMs: number,
    timeoutMessage?: string,
  ) => Promise<T>;
};

describe('Etapa 4 — Correspondência robusta de janelas e bloqueio de fallback silencioso', () => {
  it('prioriza exact-id -> hwnd-prefix -> title-match -> process-match na ordem correta', () => {
    const sources = [
      { id: 'screen:0:0', name: 'Tela 1', kind: 'screen' as const },
      {
        id: 'window:77123:1',
        name: 'Counter-Strike 2 [180 FPS]',
        kind: 'window' as const,
      },
      {
        id: 'window:88400:0',
        name: 'VALORANT  -  Ascent (Competitive)',
        kind: 'window' as const,
      },
      {
        id: 'window:99111:0',
        name: 'App.tsx - Visual Studio Code',
        kind: 'window' as const,
      },
    ];

    // 1. exact-id
    const exact = windowMatcher.matchDesktopSource(sources, {
      sourceId: 'window:77123:1',
      sourceKind: 'window',
      sourceName: 'Counter-Strike 2',
    });
    assert.equal(exact.matchedBy, 'exact-id');
    assert.equal(exact.chosen?.id, 'window:77123:1');
    assert.equal(exact.fallbackToScreenOccurred, false);

    // 2. hwnd-prefix (Windows HWND sub-index shift :0 -> :1)
    const byHwnd = windowMatcher.matchDesktopSource(sources, {
      sourceId: 'window:77123:0',
      sourceKind: 'window',
      sourceName: 'Counter-Strike 2',
    });
    assert.equal(byHwnd.matchedBy, 'hwnd-prefix');
    assert.equal(byHwnd.chosen?.id, 'window:77123:1');
    assert.equal(byHwnd.fallbackToScreenOccurred, false);

    // 3. title-match (strips FPS suffix and diacritics when HWND recreated)
    const byTitle = windowMatcher.matchDesktopSource(sources, {
      sourceId: 'window:55555:0',
      sourceKind: 'window',
      sourceName: 'Counter-Strike 2 (144 FPS)',
    });
    assert.equal(byTitle.matchedBy, 'title-match');
    assert.equal(byTitle.chosen?.id, 'window:77123:1');
    assert.equal(byTitle.fallbackToScreenOccurred, false);

    // 4. process-match (game/app changed dynamic window title & HWND)
    const byProcess = windowMatcher.matchDesktopSource(sources, {
      sourceId: 'window:11111:0',
      sourceKind: 'window',
      sourceName: 'VALORANT - Lobby',
      processHint: 'valorant',
    });
    assert.equal(byProcess.matchedBy, 'process-match');
    assert.equal(byProcess.chosen?.id, 'window:88400:0');
    assert.equal(byProcess.fallbackToScreenOccurred, false);

    // 5. process-match for IDE when active file changes
    const byIdeProcess = windowMatcher.matchDesktopSource(sources, {
      sourceId: 'window:22222:0',
      sourceKind: 'window',
      sourceName: 'BroadcastView.tsx - Visual Studio Code',
    });
    assert.equal(byIdeProcess.matchedBy, 'process-match');
    assert.equal(byIdeProcess.chosen?.id, 'window:99111:0');
  });

  it('NUNCA substitui silenciosamente uma janela específica pela tela inteira quando a janela está indisponível', async () => {
    const onlyScreensAndOtherApps = [
      { id: 'screen:0:0', name: 'Entire screen', kind: 'screen' as const },
      { id: 'window:4040:0', name: 'Discord', kind: 'window' as const },
    ];

    const direct = windowMatcher.matchDesktopSource(onlyScreensAndOtherApps, {
      sourceId: 'window:90909:0',
      sourceKind: 'window',
      sourceName: 'ELDEN RING™',
      processHint: 'elden ring',
    });
    assert.equal(direct.chosen, null);
    assert.equal(direct.matchedBy, 'unmatched');
    assert.equal(direct.fallbackToScreenOccurred, false);

    let fetchCount = 0;
    const retryRes = await windowMatcher.resolveDesktopSourceWithRetries({
      fetchSources: async () => {
        fetchCount += 1;
        return onlyScreensAndOtherApps;
      },
      target: {
        sourceId: 'window:90909:0',
        sourceKind: 'window',
        sourceName: 'ELDEN RING™',
        processHint: 'elden ring',
      },
      maxRetries: 2,
      retryDelaysMs: [5, 5],
    });

    // 1 initial attempt + 2 fast retries = 3 attempts total
    assert.equal(fetchCount, 3);
    assert.equal(retryRes.attempts, 3);
    assert.equal(retryRes.chosen, null);
    assert.equal(retryRes.matchedBy, 'unmatched');
    assert.equal(retryRes.fallbackToScreenOccurred, false);
    assert.equal(retryRes.error, 'requested-window-unavailable');
  });

  it('recupera janela DirectX/Vulkan em até duas tentativas rápidas após sumiço temporário', async () => {
    const res = await windowMatcher.resolveDesktopSourceWithRetries({
      fetchSources: async (attempt) => {
        if (attempt < 3) {
          return [{ id: 'screen:0:0', name: 'Tela 1', kind: 'screen' }];
        }
        return [
          { id: 'screen:0:0', name: 'Tela 1', kind: 'screen' },
          {
            id: 'window:64200:1',
            name: 'Cyberpunk 2077 (C) 2020 by CD Projekt RED',
            kind: 'window',
          },
        ];
      },
      target: {
        sourceId: 'window:64200:0',
        sourceKind: 'window',
        sourceName: 'Cyberpunk 2077',
      },
      maxRetries: 2,
      retryDelaysMs: [5, 5],
    });

    assert.equal(res.attempts, 3);
    assert.equal(res.matchedBy, 'hwnd-prefix');
    assert.equal(res.chosen?.id, 'window:64200:1');
    assert.equal(res.fallbackToScreenOccurred, false);
    assert.equal(res.error, null);
  });

  it('aborta chamadas travadas do OS com ETIMEDOUT via withTimeout', async () => {
    await assert.rejects(
      () =>
        windowMatcher.withTimeout(
          new Promise((resolve) => setTimeout(resolve, 250)),
          20,
          'thumbnail-enumeration-timeout',
        ),
      (err: Error & { code?: string }) =>
        err.code === 'ETIMEDOUT' &&
        err.message.includes('thumbnail-enumeration-timeout'),
    );
  });
});

describe('Etapa 4 — Enumeração rápida desacoplada, hidratação de miniaturas e auto-refresh sem congelamento', () => {
  it('lista janelas imediatamente sem miniatura, anexa novas janelas durante interação e hidrata miniaturas sem reordenar', () => {
    const reconciler = new DesktopSourceReconciler({
      gracePeriodMs: 4000,
      minMissesToRemove: 3,
    });

    // Fase 1: enumeração rápida somente metadados (thumbnailDataUrl: null)
    const initial = reconciler.reconcile(
      [
        {
          id: 'screen:0:0',
          name: 'Tela 1',
          kind: 'screen',
          thumbnailDataUrl: null,
        },
        {
          id: 'window:100:0',
          name: 'DOOM Eternal - Vulkan',
          kind: 'window',
          thumbnailDataUrl: null,
        },
        {
          id: 'window:200:0',
          name: 'Discord',
          kind: 'window',
          thumbnailDataUrl: null,
        },
      ],
      1000,
    );

    assert.equal(initial.length, 3);
    assert.equal(initial[0].id, 'screen:0:0');
    assert.equal(initial[1].name, 'Discord');
    assert.equal(initial[2].name, 'DOOM Eternal - Vulkan');
    assert.equal(initial[2].processHint, 'doom eternal');
    assert.equal(initial[2].thumbnailDataUrl, null);

    // Usuário passa o mouse sobre a grade (congela exclusões, mas NÃO impede novas janelas)
    reconciler.setInteracting(true);
    const afterFocusRefresh = reconciler.reconcile(
      [
        { id: 'screen:0:0', name: 'Tela 1', kind: 'screen' },
        // DOOM Eternal sumiu por 1 frame durante Alt+Tab
        { id: 'window:200:0', name: 'Discord', kind: 'window' },
        // Novo jogo acabou de abrir
        { id: 'window:300:0', name: 'Apex Legends', kind: 'window' },
      ],
      1800,
    );

    assert.equal(afterFocusRefresh.length, 4);
    // Ordem preservada + nova janela anexada no fim
    assert.deepEqual(
      afterFocusRefresh.map((s) => s.canonicalKey),
      ['screen:0:0', 'window:200', 'window:100', 'window:300'],
    );
    assert.equal(afterFocusRefresh[2].isMissingTemporarily, true);

    // Fase 2: miniaturas chegam em segundo plano apenas para parte das janelas (falha parcial simulada)
    const validThumb = 'data:image/jpeg;base64,AAAAAAAAAAAAAAAAAAAAAAAAAAAA';
    const afterThumbs = reconciler.mergeThumbnails([
      {
        id: 'window:300:0',
        kind: 'window',
        thumbnailDataUrl: validThumb,
      },
      // DOOM Eternal retornou null (falha de miniatura DirectX/Vulkan) -> não deve remover nem alterar ordem
      {
        id: 'window:100:0',
        kind: 'window',
        thumbnailDataUrl: null,
      },
    ]);

    assert.deepEqual(
      afterThumbs.map((s) => s.canonicalKey),
      ['screen:0:0', 'window:200', 'window:100', 'window:300'],
    );
    assert.equal(afterThumbs[3].thumbnailDataUrl, validThumb);
    assert.equal(afterThumbs[2].thumbnailDataUrl, null);
    assert.equal(afterThumbs[2].missedCount, 1);
  });

  it('normaliza títulos, extrai processHint consistente e gera orientação clara ao usuário', () => {
    assert.equal(
      normalizeWindowTitle('Counter-Strike 2 [240 FPS] — Mapa'),
      'counter strike 2 mapa',
    );
    assert.equal(
      extractProcessHint('Counter-Strike 2 - Direct3D 11'),
      'counter strike 2',
    );
    assert.equal(
      extractProcessHint('index.ts - Visual Studio Code'),
      'visual studio code',
    );

    const guidance = buildWindowUnavailableGuidance('VALORANT');
    assert.match(guidance, /VALORANT/);
    assert.match(guidance, /Janela sem bordas/i);
    assert.match(guidance, /Administrador/i);
    assert.match(guidance, /minimizada/i);
    assert.match(guidance, /tela inteira não foi substituída/i);
  });
});

describe('Etapa 4 — Telemetria diagnóstica de enumeração, miniaturas e correspondência', () => {
  beforeEach(() => {
    clearDiagnosticsEventHistory();
  });

  it('registra métricas separadas de metadados, falhas/timeouts de miniaturas e correspondência por processo sem fallback silencioso', () => {
    recordWindowEnumerationAttempt({
      mode: 'electron',
      trigger: 'open',
      phase: 'metadata',
      durationMs: 42,
      totalSources: 6,
      screenCount: 1,
      windowCount: 5,
      timedOut: false,
      error: null,
    });

    recordWindowEnumerationAttempt({
      mode: 'electron',
      trigger: 'focus',
      phase: 'thumbnails',
      durationMs: 3502,
      totalSources: 6,
      screenCount: 1,
      windowCount: 5,
      thumbnailFailedCount: 2,
      timedOut: true,
      error: 'thumbnail-enumeration-timeout',
    });

    recordWindowSelectionResolution({
      mode: 'electron',
      requestedSourceId: 'window:700:0',
      requestedKind: 'window',
      requestedName: 'VALORANT - Lobby',
      processHint: 'valorant',
      matchedSourceId: 'window:701:0',
      matchedKind: 'window',
      matchedBy: 'process-match',
      matchAttempts: 2,
      durationMs: 168,
      fallbackToScreenOccurred: false,
      error: null,
    });

    recordWindowSelectionResolution({
      mode: 'electron',
      requestedSourceId: 'window:800:0',
      requestedKind: 'window',
      requestedName: 'Jogo Exclusivo DX12',
      processHint: 'jogo exclusivo dx12',
      matchedSourceId: null,
      matchedKind: null,
      matchedBy: 'unmatched',
      matchAttempts: 3,
      durationMs: 412,
      fallbackToScreenOccurred: false,
      error: 'requested-window-unavailable',
    });

    const diag = getBlackStreamDiagnostics();
    assert.equal(diag.windowEnumeration.totals.attemptsCount, 2);
    assert.equal(diag.windowEnumeration.totals.timeoutsCount, 1);
    assert.equal(diag.windowEnumeration.totals.thumbnailTimeoutsCount, 1);
    assert.equal(diag.windowEnumeration.totals.thumbnailFailuresCount, 2);
    assert.equal(diag.windowEnumeration.totals.silentScreenFallbackCount, 0);
    assert.equal(diag.windowEnumeration.totals.identificationIssuesCount, 1);
    assert.equal(diag.windowEnumeration.selectionEvents.length, 2);
    assert.equal(
      diag.windowEnumeration.selectionEvents[0]?.matchedBy,
      'process-match',
    );
    assert.equal(
      diag.windowEnumeration.selectionEvents[0]?.matchAttempts,
      2,
    );
    assert.equal(
      diag.windowEnumeration.selectionEvents[1]?.matchedBy,
      'unmatched',
    );
    assert.equal(
      diag.windowEnumeration.selectionEvents[1]?.matchAttempts,
      3,
    );
  });
});
