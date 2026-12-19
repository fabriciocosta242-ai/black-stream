import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';
import {
  captureExclusiveTabScreen,
  ScreenCaptureError,
} from '../src/lib/streamClient.ts';

interface FakeTrackOptions {
  kind: 'video' | 'audio';
  id: string;
  label?: string;
  displaySurface?: 'browser' | 'window' | 'monitor';
  width?: number;
  height?: number;
  frameRate?: number;
  onApplyConstraints?: () => void;
}

class FakeMediaStreamTrack {
  kind: 'video' | 'audio';
  id: string;
  label: string;
  readyState: 'live' | 'ended' = 'live';
  contentHint = '';
  onended: (() => void) | null = null;
  stopCalls = 0;
  private opts: FakeTrackOptions;

  constructor(opts: FakeTrackOptions) {
    this.opts = opts;
    this.kind = opts.kind;
    this.id = opts.id;
    this.label = opts.label ?? `${opts.kind}-${opts.id}`;
  }

  getSettings() {
    if (this.kind === 'video') {
      return {
        displaySurface: this.opts.displaySurface,
        width: this.opts.width ?? 1920,
        height: this.opts.height ?? 1080,
        frameRate: this.opts.frameRate ?? 60,
      };
    }
    return {
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
    };
  }

  getCapabilities() {
    return this.kind === 'video' ? { frameRate: { min: 1, max: 60 } } : {};
  }

  getConstraints() {
    return this.kind === 'video' ? { frameRate: { ideal: 60 } } : {};
  }

  async applyConstraints() {
    this.opts.onApplyConstraints?.();
  }

  stop() {
    this.stopCalls += 1;
    this.readyState = 'ended';
  }
}

class FakeMediaStream {
  id: string;
  private tracks: FakeMediaStreamTrack[];

  constructor(tracks: FakeMediaStreamTrack[], id = 'stream-1') {
    this.tracks = [...tracks];
    this.id = id;
  }

  getTracks() {
    return [...this.tracks];
  }

  getVideoTracks() {
    return this.tracks.filter((t) => t.kind === 'video');
  }

  getAudioTracks() {
    return this.tracks.filter((t) => t.kind === 'audio');
  }

  removeTrack(track: FakeMediaStreamTrack) {
    this.tracks = this.tracks.filter((t) => t !== track);
  }
}

function installBrowserCaptureEnv(params: {
  getDisplayMedia: (
    constraints: Record<string, unknown>,
  ) => Promise<FakeMediaStream>;
  withCaptureController?: boolean;
}) {
  const originalNavigator = Object.getOwnPropertyDescriptor(
    globalThis,
    'navigator',
  );
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const originalDocument = Object.getOwnPropertyDescriptor(
    globalThis,
    'document',
  );
  const originalCaptureController = Object.getOwnPropertyDescriptor(
    globalThis,
    'CaptureController',
  );

  const eventLog: string[] = [];
  const controllersCreated: Array<{
    behaviors: string[];
  }> = [];
  let windowFocusCalls = 0;

  class MockCaptureController {
    behaviors: string[] = [];
    constructor() {
      controllersCreated.push(this);
      eventLog.push(`controller-created:${controllersCreated.length}`);
    }
    setFocusBehavior(behavior: string) {
      this.behaviors.push(behavior);
      eventLog.push(`setFocusBehavior:${behavior}`);
    }
  }

  if (params.withCaptureController !== false) {
    Object.defineProperty(globalThis, 'CaptureController', {
      configurable: true,
      writable: true,
      value: MockCaptureController,
    });
  } else {
    delete (globalThis as Record<string, unknown>).CaptureController;
  }

  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    writable: true,
    value: {
      mediaDevices: {
        getDisplayMedia: params.getDisplayMedia,
      },
    },
  });

  const mockWindow = {
    self: null as unknown,
    top: null as unknown,
    focus: () => {
      windowFocusCalls += 1;
      eventLog.push('window.focus');
    },
  };
  mockWindow.self = mockWindow;
  mockWindow.top = mockWindow;

  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    writable: true,
    value: mockWindow,
  });

  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    writable: true,
    value: {},
  });

  return {
    eventLog,
    controllersCreated,
    getWindowFocusCalls: () => windowFocusCalls,
    restore: () => {
      if (originalNavigator) {
        Object.defineProperty(globalThis, 'navigator', originalNavigator);
      } else {
        delete (globalThis as Record<string, unknown>).navigator;
      }
      if (originalWindow) {
        Object.defineProperty(globalThis, 'window', originalWindow);
      } else {
        delete (globalThis as Record<string, unknown>).window;
      }
      if (originalDocument) {
        Object.defineProperty(globalThis, 'document', originalDocument);
      } else {
        delete (globalThis as Record<string, unknown>).document;
      }
      if (originalCaptureController) {
        Object.defineProperty(
          globalThis,
          'CaptureController',
          originalCaptureController,
        );
      } else {
        delete (globalThis as Record<string, unknown>).CaptureController;
      }
    },
  };
}

test('Browser tab capture uses standard getDisplayMedia without CaptureController and preserves tab audio', async () => {
  const receivedOptions: Array<Record<string, unknown>> = [];
  let streamCreated: FakeMediaStream | null = null;
  const env = installBrowserCaptureEnv({
    getDisplayMedia: async (options) => {
      receivedOptions.push(options);
      const videoTrack = new FakeMediaStreamTrack({
        kind: 'video',
        id: 'tab-video-1',
        displaySurface: 'browser',
        width: 1920,
        height: 1080,
        frameRate: 60,
        onApplyConstraints: () => env.eventLog.push('video.applyConstraints'),
      });
      const audioTrack = new FakeMediaStreamTrack({
        kind: 'audio',
        id: 'tab-audio-1',
        label: 'Tab Audio',
      });
      streamCreated = new FakeMediaStream([videoTrack, audioTrack], 'tab-stream-1');
      return streamCreated;
    },
  });

  try {
    const result = await captureExclusiveTabScreen('1080p', 60, 'browser');
    assert.equal(receivedOptions.length, 1);
    assert.equal('controller' in receivedOptions[0], false);
    assert.equal(env.controllersCreated.length, 0);
    assert.deepEqual(receivedOptions[0].video, {
      frameRate: { ideal: 60, max: 64 },
      displaySurface: 'browser',
    });
    assert.equal(receivedOptions[0].monitorTypeSurfaces, 'include');
    assert.equal(receivedOptions[0].systemAudio, 'include');
    assert.equal(receivedOptions[0].windowAudio, 'window');
    assert.equal(receivedOptions[0].selfBrowserSurface, 'exclude');
    assert.equal(receivedOptions[0].surfaceSwitching, 'include');

    assert.strictEqual(result.mediaStream as unknown, streamCreated);
    assert.equal(result.displaySurface, 'browser');
    assert.equal(result.hasTabAudio, true);
    assert.ok(result.audioTrack);
    assert.equal(result.audioNotice, null);
  } finally {
    env.restore();
  }
});

test('External game window outside Chrome captures video and isolated game audio without CaptureController', async () => {
  const receivedOptions: Array<Record<string, unknown>> = [];
  const env = installBrowserCaptureEnv({
    getDisplayMedia: async (options) => {
      receivedOptions.push(options);
      const videoTrack = new FakeMediaStreamTrack({
        kind: 'video',
        id: 'game-video-1',
        label: 'Counter-Strike 2',
        displaySurface: 'window',
        width: 1920,
        height: 1080,
        frameRate: 120,
      });
      const gameAudio = new FakeMediaStreamTrack({
        kind: 'audio',
        id: 'game-audio-1',
        label: 'Counter-Strike 2 (Window Audio)',
      });
      return new FakeMediaStream([videoTrack, gameAudio], 'game-stream-1');
    },
  });

  try {
    const result = await captureExclusiveTabScreen('1080p', 120, 'window');
    assert.equal(receivedOptions.length, 1);
    assert.equal('controller' in receivedOptions[0], false);
    assert.equal(env.controllersCreated.length, 0);
    assert.deepEqual(receivedOptions[0].video, {
      frameRate: { ideal: 120, max: 124 },
      displaySurface: 'window',
    });
    assert.equal(receivedOptions[0].windowAudio, 'window');
    assert.equal(result.displaySurface, 'window');
    assert.equal(result.actualFps, 120);
    assert.equal(result.hasTabAudio, true);
    assert.ok(result.audioTrack);
    assert.equal(result.audioNotice, null);
  } finally {
    env.restore();
  }
});

test('Other external desktop application window blocks leaked general system audio while keeping video active', async () => {
  const receivedOptions: Array<Record<string, unknown>> = [];
  const env = installBrowserCaptureEnv({
    getDisplayMedia: async (options) => {
      receivedOptions.push(options);
      const videoTrack = new FakeMediaStreamTrack({
        kind: 'video',
        id: 'app-video-1',
        label: 'Discord / OBS / Editor',
        displaySurface: 'window',
        width: 1600,
        height: 900,
        frameRate: 60,
      });
      const leakedSystemAudio = new FakeMediaStreamTrack({
        kind: 'audio',
        id: 'sys-audio-leak',
        label: 'System Audio',
      });
      return new FakeMediaStream([videoTrack, leakedSystemAudio], 'app-stream-1');
    },
  });

  try {
    const result = await captureExclusiveTabScreen('1080p', 60, 'window');
    assert.equal(receivedOptions.length, 1);
    assert.equal('controller' in receivedOptions[0], false);
    assert.equal(env.controllersCreated.length, 0);
    assert.equal(result.displaySurface, 'window');
    assert.equal(result.videoTrack.readyState, 'live');
    assert.equal(result.hasTabAudio, false);
    assert.equal(result.audioTrack, null);
    assert.ok(
      result.audioNotice && result.audioNotice.includes('áudio geral do sistema'),
      'Expected clear audio notice when system audio is blocked on window share',
    );
  } finally {
    env.restore();
  }
});

test('Entire screen (monitor) capture succeeds cleanly without CaptureController and preserves monitor system audio', async () => {
  const receivedOptions: Array<Record<string, unknown>> = [];
  const env = installBrowserCaptureEnv({
    getDisplayMedia: async (options) => {
      receivedOptions.push(options);
      const videoTrack = new FakeMediaStreamTrack({
        kind: 'video',
        id: 'mon-video-1',
        displaySurface: 'monitor',
        width: 2560,
        height: 1440,
        frameRate: 60,
      });
      const monitorAudio = new FakeMediaStreamTrack({
        kind: 'audio',
        id: 'mon-audio-1',
        label: 'System Audio',
      });
      return new FakeMediaStream([videoTrack, monitorAudio], 'mon-stream-1');
    },
  });

  try {
    const result = await captureExclusiveTabScreen('1440p', 60, 'monitor');
    assert.equal(receivedOptions.length, 1);
    assert.equal('controller' in receivedOptions[0], false);
    assert.equal(env.controllersCreated.length, 0);
    assert.deepEqual(receivedOptions[0].video, {
      frameRate: { ideal: 60, max: 64 },
      displaySurface: 'monitor',
    });
    assert.equal(result.displaySurface, 'monitor');
    assert.equal(result.hasTabAudio, true);
    assert.ok(result.audioTrack);
    assert.equal(result.audioNotice, null);
    assert.ok(result.mediaStream);
  } finally {
    env.restore();
  }
});

test('Fallback retries after TypeError degrade cleanly without injecting CaptureController', async () => {
  let calls = 0;
  const receivedOptions: Array<Record<string, unknown>> = [];
  const env = installBrowserCaptureEnv({
    getDisplayMedia: async (options) => {
      calls += 1;
      receivedOptions.push(options);
      if (calls === 1) {
        throw new TypeError('Unsupported displaySurface hint');
      }
      if (calls === 2) {
        throw new TypeError('Unsupported audio constraints');
      }
      const videoTrack = new FakeMediaStreamTrack({
        kind: 'video',
        id: 'fallback-video-1',
        displaySurface: 'browser',
      });
      return new FakeMediaStream([videoTrack], 'fallback-stream');
    },
  });

  try {
    const result = await captureExclusiveTabScreen('1080p', 60, 'browser');
    assert.equal(calls, 3);
    assert.equal(env.controllersCreated.length, 0);
    for (const opts of receivedOptions) {
      assert.equal('controller' in opts, false);
    }
    assert.deepEqual(receivedOptions[2], { video: true, audio: true });
    assert.equal(result.displaySurface, 'browser');
    assert.ok(result.mediaStream);
  } finally {
    env.restore();
  }
});

test('Cancel in native picker throws ScreenCaptureError(user-cancelled) cleanly without leaving leaked tracks', async () => {
  const env = installBrowserCaptureEnv({
    getDisplayMedia: async () => {
      const err = new Error('Permission denied by user');
      err.name = 'NotAllowedError';
      throw err;
    },
  });

  try {
    await assert.rejects(
      () => captureExclusiveTabScreen('1080p', 60, 'window'),
      (err: unknown) =>
        err instanceof ScreenCaptureError && err.reason === 'user-cancelled',
    );
  } finally {
    env.restore();
  }
});

test('BroadcastView removes Fonte de captura and pre-live preview, renders expanded centered settings panel, and starts directly via getDisplayMedia without CaptureController', () => {
  const broadcastSrc = readFileSync(
    resolve(process.cwd(), 'src/views/BroadcastView.tsx'),
    'utf8',
  );
  const streamClientSrc = readFileSync(
    resolve(process.cwd(), 'src/lib/streamClient.ts'),
    'utf8',
  );

  // No CaptureController or setFocusBehavior in capture pipeline
  assert.equal(streamClientSrc.includes('CaptureController'), false);
  assert.equal(streamClientSrc.includes('setFocusBehavior'), false);
  assert.equal(broadcastSrc.includes('CaptureController'), false);
  assert.equal(broadcastSrc.includes('setFocusBehavior'), false);

  // Intermediate pre-live preview step and redundant Fonte de captura section removed
  assert.equal(broadcastSrc.includes('SELECIONAR TELA PARA PRÉ-VISUALIZAR'), false);
  assert.equal(broadcastSrc.includes('Prévia antes de ir ao vivo'), false);
  assert.equal(broadcastSrc.includes('Fonte de captura'), false);
  assert.equal(broadcastSrc.includes('Fontes de captura'), false);
  assert.equal(broadcastSrc.includes('handleSelectPreviewSource'), false);
  assert.equal(broadcastSrc.includes('previewCaptureRef'), false);

  // Expanded, centered configuration panel with all existing options preserved
  assert.ok(broadcastSrc.includes('max-w-5xl'));
  assert.ok(broadcastSrc.includes('Configurar transmissão'));
  assert.ok(broadcastSrc.includes('Nome da transmissão'));
  assert.ok(broadcastSrc.includes('Qualidade e resolução'));
  assert.ok(broadcastSrc.includes('Bitrate da transmissão'));
  assert.ok(broadcastSrc.includes('Volume do áudio transmitido'));
  assert.ok(broadcastSrc.includes('Teste de captura isolado'));
  assert.ok(broadcastSrc.includes('Aceleração de hardware'));
  assert.ok(broadcastSrc.includes('INICIAR TRANSMISSÃO'));
  assert.ok(broadcastSrc.includes('captureExclusiveTabScreen('));
});

