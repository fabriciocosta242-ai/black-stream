import { memo, useState } from 'react';

export const OFFICIAL_MASCOT_SRC = '/assets/black-stream-mascot.png';
export const OFFICIAL_MASCOT_SEATED_SRC = '/assets/black-stream-mascot-seated.png';
export const OFFICIAL_MASCOT_TRANSITION_SRC = '/assets/black-stream-mascot-transition.png';
export const OFFICIAL_MASCOT_ALERT_SRC = '/assets/black-stream-mascot-alert.png';

export type MascotState = 'resting' | 'alert';
export type MascotTransitionKind = 'none' | 'rising' | 'sitting';
export type MascotTransitionCycle = 'a' | 'b';

export interface MascotReactiveState {
  mascotState: MascotState;
  transitionKind: MascotTransitionKind;
  transitionSeq: number;
  transitionCycle: MascotTransitionCycle;
}

export function createInitialMascotState(unreadNotificationsCount: number): MascotReactiveState {
  const hasUnread = unreadNotificationsCount > 0;
  return {
    mascotState: hasUnread ? 'alert' : 'resting',
    transitionKind: 'none',
    transitionSeq: 0,
    transitionCycle: 'a',
  };
}

export function nextMascotReactiveState(
  prev: MascotReactiveState,
  unreadNotificationsCount: number,
): MascotReactiveState {
  const nextState: MascotState = unreadNotificationsCount > 0 ? 'alert' : 'resting';
  if (nextState === prev.mascotState) {
    return prev;
  }
  const nextSeq = prev.transitionSeq + 1;
  return {
    mascotState: nextState,
    transitionKind: nextState === 'alert' ? 'rising' : 'sitting',
    transitionSeq: nextSeq,
    transitionCycle: nextSeq % 2 === 1 ? 'a' : 'b',
  };
}

interface BrandMascotProps {
  /** Real unread notifications count from the BLACK STREAM notifications system */
  unreadNotificationsCount: number;
}

/**
 * Official permanent BLACK STREAM brand mascot — reactive to real notifications.
 *
 * Flicker-free architecture:
 * - Renders ONLY 3 permanently mounted 256x256 RGBA pose <img> nodes (never unmounted/remounted).
 * - Uses A/B CSS animation cycle switching (data-mascot-cycle="a"|"b") to replay full-body
 *   rising/sitting transitions cleanly without React key remounts or image re-decoding.
 * - Isolated stacking context (contain: layout style; isolation: isolate) prevents GPU
 *   compositor overlap re-promotions over animated themes/backdrops.
 * - Pure white luminous eyes: soft white glow in seated resting pose, heightened white glow
 *   while standing and pointing at the notifications bell.
 * - Zero artificial notification timers. Strictly pointer-events-none in a z-20 layer.
 */
export const BrandMascot = memo(function BrandMascot({
  unreadNotificationsCount,
}: BrandMascotProps) {
  const [reactiveState, setReactiveState] = useState<MascotReactiveState>(() =>
    createInitialMascotState(unreadNotificationsCount),
  );

  const nextDerived = nextMascotReactiveState(reactiveState, unreadNotificationsCount);
  if (nextDerived !== reactiveState) {
    setReactiveState(nextDerived);
  }

  const { mascotState, transitionKind, transitionCycle } = reactiveState;

  return (
    <div
      data-testid="official-brand-mascot"
      data-mascot-position="right-of-notifications"
      data-mascot-state={mascotState}
      data-mascot-transition={transitionKind}
      data-mascot-cycle={transitionCycle}
      data-mascot-eye-glow={mascotState === 'alert' ? 'bright-white' : 'soft-white'}
      data-unread-count={unreadNotificationsCount}
      aria-hidden="true"
      className="bs-brand-mascot pointer-events-none select-none relative z-20 shrink-0 w-[48px] h-[48px] sm:w-[58px] sm:h-[58px] -ml-2 sm:-ml-3 -my-2 sm:-my-3 overflow-visible"
    >
      {/* Subtle grounded contact shadow */}
      <span
        className="bs-mascot-shadow pointer-events-none absolute bottom-[1px] left-[30%] w-[54%] h-[5px] rounded-full"
        style={{
          background:
            'radial-gradient(ellipse at center, rgba(0, 0, 0, 0.72) 0%, rgba(0, 0, 0, 0) 74%)',
        }}
      />

      {/* Permanent non-remounting stage: 3 pre-decoded 256x256 transparent pose images */}
      <div className="bs-mascot-stage relative w-full h-full overflow-visible pointer-events-none">
        {/* POSE 1: SEATED RESTING (0 unread — legs bent forward, boots visible, soft pure-white eyes) */}
        <div className="bs-mascot-layer-seated absolute inset-0 z-10 pointer-events-none">
          <div className="bs-mascot-seated-idle relative w-full h-full pointer-events-none">
            <img
              src={OFFICIAL_MASCOT_SEATED_SRC}
              alt=""
              width={58}
              height={58}
              loading="eager"
              decoding="sync"
              draggable={false}
              referrerPolicy="no-referrer"
              className="block w-full h-full object-contain select-none pointer-events-none"
            />
          </div>
        </div>

        {/* POSE 2: MID-TRANSITION (rising from seated OR bending down to sit) */}
        <div className="bs-mascot-layer-transition absolute inset-0 z-20 pointer-events-none">
          <img
            src={OFFICIAL_MASCOT_TRANSITION_SRC}
            alt=""
            width={58}
            height={58}
            loading="eager"
            decoding="sync"
            draggable={false}
            referrerPolicy="no-referrer"
            className="block w-full h-full object-contain select-none pointer-events-none"
          />
        </div>

        {/* POSE 3: STANDING ALERT POINTING (>0 unread — looking & pointing left at bell, bright pure-white eyes) */}
        <div className="bs-mascot-layer-alert absolute inset-0 z-30 pointer-events-none">
          <div className="bs-mascot-alert-idle relative w-full h-full pointer-events-none">
            <img
              src={OFFICIAL_MASCOT_ALERT_SRC}
              alt=""
              width={58}
              height={58}
              loading="eager"
              decoding="sync"
              draggable={false}
              referrerPolicy="no-referrer"
              className="block w-full h-full object-contain select-none pointer-events-none"
            />
            {/* Soft pure-white luminous aura over the alert eyes (no CSS filter, pure GPU opacity) */}
            <span
              className="bs-mascot-alert-eye-glow pointer-events-none absolute left-[36%] top-[28%] w-[32%] h-[18%] rounded-full"
              style={{
                background:
                  'radial-gradient(ellipse at center, rgba(255, 255, 255, 0.34) 0%, rgba(255, 255, 255, 0.12) 45%, rgba(255, 255, 255, 0) 76%)',
              }}
            />
          </div>
        </div>
      </div>
    </div>
  );
});
