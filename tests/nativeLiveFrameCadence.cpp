#include "../native/black-engine-webrtc/src/live_frame_cadence.h"
#include <cassert>
#include <cmath>
#include <iostream>

using blackstream::LiveFrameCadence;

// Feed monotonically advancing actual source arrivals. Each emitted frame must
// correspond to a real input, not an arbitrary correction to the FPS counter.
static int simulate(int target, int source, double seconds, bool jitter) {
  LiveFrameCadence cadence(target);
  int emitted = 0;
  double last = -10000;
  for (int i = 0; i < static_cast<int>(source * seconds); ++i) {
    double t = 1000.0 * i / source;
    if (jitter && i > 0) t += std::sin(i * 0.73) * 0.9;
    if (cadence.ShouldEmit(t, true, false)) {
      assert(t - last >= 500.0 / target - 1e-8);
      last = t;
      ++emitted;
    }
  }
  return emitted;
}

int main() {
  for (int fps : {60, 90, 120}) {
    const int matches = simulate(fps, fps, 30, true);
    assert(matches >= fps * 30 - 2);
    const int fast = simulate(fps, 180, 30, true);
    assert(fast >= fps * 30 - 2 && fast <= fps * 30 + 1);
    std::cout << fps << " target: " << matches / 30.0
              << " FPS on matching source; " << fast / 30.0 << " FPS on faster source\n";
  }
  // Selecting a higher rate cannot create new source images.
  assert(simulate(120, 60, 30, false) == 1800);
  LiveFrameCadence c(120);
  assert(!c.ShouldEmit(0, false, false));
  assert(c.ShouldEmit(5, true, false));
  assert(!c.ShouldEmit(6, true, false)); // no immediate burst
  assert(!c.ShouldEmit(200, false, false)); // quiet source
  assert(c.ShouldEmit(505, false, false)); // limited refresh
  assert(!c.ShouldEmit(506, false, true)); // keyframe respects cadence
  assert(c.ShouldEmit(550, false, true));
  assert(c.ShouldEmit(3000, true, false)); // recover after scheduling stall
  assert(!c.ShouldEmit(3000.1, true, false)); // no catch-up burst
  // Pending newest scene can be emitted after a frame arrived before its slot.
  LiveFrameCadence slow(60);
  assert(slow.ShouldEmit(0, true, false));
  assert(!slow.ShouldEmit(3, true, false));
  assert(slow.ShouldEmit(15, true, false));
  std::cout << "Static content, late join/PLI, and stall recovery passed\n";
}
