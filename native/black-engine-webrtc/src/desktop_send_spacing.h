#pragma once
#include <cstdint>
namespace blackstream {
// Spread closely spaced video frames, not the packets inside a frame.
// Never wait on a keyframe or a deep queue. RTP ticks wrap modulo 2^32.
inline double VideoSpacingMs(std::uint32_t previous, std::uint32_t current,
                             double elapsedMs, bool key, bool backlog) {
  const std::uint32_t ticks = current - previous;
  if (key || backlog || elapsedMs < 0 || ticks == 0 || ticks > 4500) return 0;
  const double remaining = ticks / 180.0 - elapsedMs;
  return remaining < 0.5 ? 0 : remaining > 3.0 ? 3.0 : remaining;
}
}
