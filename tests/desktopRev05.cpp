#include "../native/black-engine-webrtc/src/desktop_media_timing.h"
#include "../native/black-engine-webrtc/src/live_frame_cadence.h"
#include <cassert>
int main() {
  using namespace blackstream;
  assert(NextAudioTimestamp(0, 12345, false) == 12345);
  assert(NextAudioTimestamp(20000, 10000, true) == 20000);
  assert(NextAudioTimestamp(20000, 26000, true) == 26000);
  assert(NextAudioTimestamp(0xfffffff0u, 15, true) == 0xfffffff0u);
  assert(NextAudioTimestamp(0xfffffff0u, 6000, true) == 6000);
  for (int fps : {30,60,90}) {
    LiveFrameCadence cadence(fps);
    assert(cadence.ShouldEmit(0, true, false));
    auto proposal = cadence;
    const double slot = 1000.0 / fps;
    assert(proposal.ShouldEmit(slot, true, false));
    // Failed conversion leaves the original slot available.
    proposal = cadence;
    assert(proposal.ShouldEmit(slot + 1, true, false));
    cadence = proposal;
    assert(!cadence.ShouldEmit(slot + 2, true, false));
  }
}
