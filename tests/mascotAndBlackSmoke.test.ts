import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  createInitialMascotState,
  nextMascotReactiveState,
} from '../src/components/BrandMascot';
import { VISUAL_EFFECT_STYLES } from '../src/lib/visualEffects';

const ROOT = process.cwd();

function readWorkspaceFile(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

function assertValidRgbaPng(relPath: string) {
  const assetPath = path.join(ROOT, relPath);
  assert.ok(fs.existsSync(assetPath), `${relPath} must exist`);
  const buf = fs.readFileSync(assetPath);
  assert.ok(buf.length > 10_000, `${relPath} should be a crisp high-resolution asset`);
  assert.deepEqual(
    Array.from(buf.subarray(0, 8)),
    [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
    `${relPath} must have valid PNG magic bytes`,
  );
  // IHDR color type byte at offset 25 must be 6 (RGBA truecolor with alpha transparency)
  assert.equal(buf[25], 6, `${relPath} must be RGBA with true alpha transparency`);
}

test('Official transparent mascot pose assets (base, seated, transition, alert) all exist as lightweight valid RGBA PNGs', () => {
  assertValidRgbaPng('public/assets/black-stream-mascot.png');
  assertValidRgbaPng('public/assets/black-stream-mascot-seated.png');
  assertValidRgbaPng('public/assets/black-stream-mascot-transition.png');
  assertValidRgbaPng('public/assets/black-stream-mascot-alert.png');

  // Optimized 256x256 retina assets keep VRAM and decode latency minimal (< 65 KB each)
  for (const relPath of [
    'public/assets/black-stream-mascot-seated.png',
    'public/assets/black-stream-mascot-transition.png',
    'public/assets/black-stream-mascot-alert.png',
  ]) {
    const size = fs.statSync(path.join(ROOT, relPath)).size;
    assert.ok(
      size < 65_000,
      `${relPath} should be optimized for fast GPU decode (<65KB), got ${size} bytes`,
    );
  }
});

test('BrandMascot reactive state machine accurately handles all 6 real notification scenarios with A/B non-remounting transition cycles', () => {
  // 1. App starts with 0 notifications -> seated resting pose, no transition animation on initial mount
  const s0 = createInitialMascotState(0);
  assert.deepEqual(s0, {
    mascotState: 'resting',
    transitionKind: 'none',
    transitionSeq: 0,
    transitionCycle: 'a',
  });

  // Staying at 0 returns identical state reference (zero unnecessary re-renders)
  assert.strictEqual(nextMascotReactiveState(s0, 0), s0);

  // 2. New unread notification arrives (0 -> 1) -> rising full-body transition into alert pointing pose (cycle 'a')
  const s1 = nextMascotReactiveState(s0, 1);
  assert.deepEqual(s1, {
    mascotState: 'alert',
    transitionKind: 'rising',
    transitionSeq: 1,
    transitionCycle: 'a',
  });

  // 3. Multiple notifications arrive (1 -> 3) -> stays in alert without restarting animation
  const s2 = nextMascotReactiveState(s1, 3);
  assert.strictEqual(s2, s1);
  assert.equal(s2.mascotState, 'alert');

  // 4. Partial view/read (3 -> 1, still unread remaining) -> stays in alert pointing
  const s3 = nextMascotReactiveState(s2, 1);
  assert.strictEqual(s3, s1);
  assert.equal(s3.mascotState, 'alert');

  // 5. All notifications viewed/read/cleared (1 -> 0) -> sitting transition back to seated pose (cycle 'b')
  const s4 = nextMascotReactiveState(s3, 0);
  assert.deepEqual(s4, {
    mascotState: 'resting',
    transitionKind: 'sitting',
    transitionSeq: 2,
    transitionCycle: 'b',
  });

  // 6. Another new notification arrives later (0 -> 2) -> replays rising transition cleanly via cycle 'a' without DOM remount
  const s5 = nextMascotReactiveState(s4, 2);
  assert.deepEqual(s5, {
    mascotState: 'alert',
    transitionKind: 'rising',
    transitionSeq: 3,
    transitionCycle: 'a',
  });

  // Initial mount when notifications are already unread starts immediately in alert without fake rise
  const sInitAlert = createInitialMascotState(4);
  assert.deepEqual(sInitAlert, {
    mascotState: 'alert',
    transitionKind: 'none',
    transitionSeq: 0,
    transitionCycle: 'a',
  });
});

test('BrandMascot uses flicker-free permanent 3-image stage (no key remount, no clip-path clones, pure white eyes, zero fake timers, zero gold)', () => {
  const mascotTsx = readWorkspaceFile('src/components/BrandMascot.tsx');
  assert.ok(
    mascotTsx.includes("export const OFFICIAL_MASCOT_SEATED_SRC = '/assets/black-stream-mascot-seated.png'") &&
      mascotTsx.includes("export const OFFICIAL_MASCOT_TRANSITION_SRC = '/assets/black-stream-mascot-transition.png'") &&
      mascotTsx.includes("export const OFFICIAL_MASCOT_ALERT_SRC = '/assets/black-stream-mascot-alert.png'"),
    'BrandMascot must load all three dedicated transparent pose PNGs',
  );
  assert.ok(
    mascotTsx.includes('export const BrandMascot = memo('),
    'BrandMascot must be memoized to prevent unnecessary re-renders',
  );
  assert.ok(
    mascotTsx.includes('pointer-events-none'),
    'BrandMascot must use pointer-events-none so it never blocks clicks',
  );
  assert.ok(
    mascotTsx.includes('data-mascot-state={mascotState}') &&
      mascotTsx.includes('data-mascot-transition={transitionKind}') &&
      mascotTsx.includes('data-mascot-cycle={transitionCycle}') &&
      mascotTsx.includes("data-mascot-eye-glow={mascotState === 'alert' ? 'bright-white' : 'soft-white'}") &&
      mascotTsx.includes('data-mascot-position="right-of-notifications"') &&
      mascotTsx.includes('bs-mascot-layer-seated') &&
      mascotTsx.includes('bs-mascot-layer-transition') &&
      mascotTsx.includes('bs-mascot-layer-alert') &&
      mascotTsx.includes('decoding="sync"'),
    'BrandMascot must expose reactive state, A/B cycle, white eye glow state, and sync decoding on permanent layers',
  );

  // Flicker-regression guards: NEVER remount images via key={transitionSeq}, NEVER use clip-path image clones
  assert.ok(
    !mascotTsx.includes('key={transitionSeq}') &&
      !mascotTsx.includes('clipPath') &&
      !mascotTsx.includes('setInterval') &&
      !mascotTsx.includes('setTimeout') &&
      !mascotTsx.includes('mascot-smoke-emitter') &&
      !mascotTsx.includes('-left-['),
    'BrandMascot must NOT remount DOM via key, clone images with clipPath, or use fake timers/smoke emitters',
  );

  // Verify exactly 3 JSX <img> elements total (one per pose)
  const imgCount = (mascotTsx.match(/<img\s+src=/g) ?? []).length;
  assert.equal(imgCount, 3, `BrandMascot must mount exactly 3 pose <img> elements (got ${imgCount})`);

  // Ensure ZERO gold/amber/yellow or red/blue eye tints appear anywhere in BrandMascot
  const forbiddenColorPatterns = [
    /#d4af37/i,
    /#c6a775/i,
    /#ead7b7/i,
    /#f5ebd8/i,
    /#eab308/i,
    /#f59e0b/i,
    /#fbbf24/i,
    /text-amber|bg-amber|text-yellow|bg-yellow|border-amber|border-yellow/i,
  ];
  for (const pattern of forbiddenColorPatterns) {
    assert.ok(
      !pattern.test(mascotTsx),
      `BrandMascot must not contain gold styling (${pattern})`,
    );
  }
});

test('TopActionBar permanently places BrandMascot immediately to the RIGHT of the notifications bell inside an isolated anchor and wires real unreadNotificationsCount', () => {
  const topBarTsx = readWorkspaceFile('src/components/TopActionBar.tsx');
  assert.ok(
    topBarTsx.includes('relative z-20 overflow-visible'),
    'TopActionBar must sit in a dedicated z-20 overflow-visible layer above z-0 custom backgrounds',
  );
  assert.ok(
    topBarTsx.includes('relative isolate inline-flex'),
    'notifications-mascot-anchor must isolate its stacking context to avoid compositor overlap flicker',
  );
  assert.ok(
    topBarTsx.includes('<BrandMascot unreadNotificationsCount={unreadNotificationsCount} />'),
    'TopActionBar must wire real unreadNotificationsCount directly into BrandMascot',
  );
  const bellIdx = topBarTsx.indexOf('onClick={onOpenNotifications}');
  const mascotIdx = topBarTsx.indexOf('<BrandMascot unreadNotificationsCount={unreadNotificationsCount} />');
  assert.ok(
    bellIdx > -1 && mascotIdx > bellIdx,
    'BrandMascot must appear AFTER (to the right of) the notifications button in the top-right flex anchor, never to its left',
  );
  assert.ok(
    topBarTsx.includes('z-30 min-w-[20px]'),
    'Notifications button unread badge must remain accessible and unobstructed at z-30',
  );
});

test('App keeps mascot isolated from backdrop logic and avoids impure nested setState inside setNotifications updaters', () => {
  const appTsx = readWorkspaceFile('src/App.tsx');
  assert.ok(
    appTsx.includes('const blackSmokeBackdropActive = !customBgActive && isBlackSmokeActive;'),
    'Main panel PS3 wave must disable when customBgActive is true while isBlackSmokeActive remains independent',
  );
  assert.ok(
    appTsx.includes('const notificationsRef = useRef<UserNotification[]>(notifications);'),
    'App must track notificationsRef to avoid nested setUnreadNotificationsCount inside setNotifications updaters',
  );
  assert.ok(
    appTsx.includes('className="fixed inset-0 pointer-events-none z-0 overflow-hidden bg-[#060608]"'),
    'Custom BackgroundBackdrop must stay at z-0 behind the z-10/z-20 mascot layer',
  );
});

test('BLACK SMOKE main panel uses a single centered PS3 XMB-inspired translucent wave and sidebar uses organized smoke while preserving sidebar 3D squares', () => {
  const indexCss = readWorkspaceFile('src/index.css');
  const sidebarTsx = readWorkspaceFile('src/components/Sidebar.tsx');

  for (const token of [
    '--bs-ps3-wave-halo:',
    '--bs-ps3-wave-core:',
    'background-image: var(--bs-ps3-wave-halo);',
    'background-image: var(--bs-ps3-wave-core);',
    'background-position: 0 50%;',
    '@keyframes bs-ps3-wave-glide',
    '@keyframes bs-ps3-wave-glide-alt',
    '--bs-sidebar-smoke-far:',
    '--bs-sidebar-smoke-near:',
    '--bs-breeze-item:',
    'html[data-bs-fx-sidebar="black-smoke"] .bs-sidebar-item',
    '.bs-smoke-item-stage',
    '.bs-smoke-item-wave',
  ]) {
    assert.ok(indexCss.includes(token), `Missing BLACK SMOKE token in src/index.css: ${token}`);
  }
  assert.ok(
    sidebarTsx.includes('bs-smoke-sidebar-stage') &&
      sidebarTsx.includes('bs-smoke-item-stage') &&
      sidebarTsx.includes('bs-smoke-item-wave'),
    'Sidebar component must preserve both sidebar background smoke stage and 3D item smoke stages',
  );
});

test('Mascot flicker-free isolated CSS uses A/B rise/sit choreography, pure white eye pulse, and pauses on page-hidden, video-active, and reduced-motion', () => {
  const indexCss = readWorkspaceFile('src/index.css');
  for (const token of [
    '.bs-brand-mascot {',
    'contain: layout style;',
    '.bs-brand-mascot[data-mascot-state="resting"] .bs-mascot-layer-seated',
    '.bs-brand-mascot[data-mascot-state="alert"] .bs-mascot-layer-alert',
    '@keyframes bs-mascot-rest-idle',
    '@keyframes bs-mascot-rise-from-seat-a',
    '@keyframes bs-mascot-rise-from-seat-b',
    '@keyframes bs-mascot-rise-mid-a',
    '@keyframes bs-mascot-rise-to-alert-a',
    '@keyframes bs-mascot-sit-from-alert-a',
    '@keyframes bs-mascot-sit-from-alert-b',
    '@keyframes bs-mascot-sit-mid-a',
    '@keyframes bs-mascot-sit-to-seat-a',
    '@keyframes bs-mascot-alert-idle',
    '@keyframes bs-mascot-alert-eye-pulse',
    'html[data-bs-video-active="true"] .bs-mascot-seated-idle',
    'html[data-bs-video-active="true"] .bs-mascot-alert-idle',
    'html[data-bs-animations="off"] .bs-mascot-layer-transition',
    'html[data-bs-motion="off"] .bs-mascot-layer-transition',
  ]) {
    assert.ok(indexCss.includes(token), `Missing mascot flicker-free choreography/pause token in src/index.css: ${token}`);
  }

  for (const removedToken of [
    '@keyframes bs-mascot-body-cycle',
    '@keyframes bs-mascot-wave',
    '@keyframes bs-mascot-puff-a',
    '.bs-mascot-wisp',
    '.bs-mascot-device',
    '.bs-mascot-seated-body-motion',
    '.bs-mascot-alert-arm-motion',
  ]) {
    assert.ok(!indexCss.includes(removedToken), `Removed legacy/multi-layer mascot CSS token must not remain in src/index.css: ${removedToken}`);
  }

  assert.equal(VISUAL_EFFECT_STYLES.length, 11);
  assert.ok(VISUAL_EFFECT_STYLES.some((s) => s.id === 'black-smoke'));
});
