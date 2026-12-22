#pragma once
#include <cstdint>

namespace blackstream {
// Opus runs on a 48 kHz sample clock. A burst can put that clock ahead
// of the wall clock. Rewinding it would repeat timestamps at the receiver.
inline std::uint32_t NextAudioTimestamp(std::uint32_t next, std::uint32_t wall,
                                        bool started) {
  const std::uint32_t delta = wall - next;
  return !started || (delta > 4800u && delta < 0x80000000u) ? wall : next;
}
}
