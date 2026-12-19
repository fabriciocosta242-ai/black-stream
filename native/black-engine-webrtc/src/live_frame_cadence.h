#pragma once

#include <algorithm>
#include <cmath>
#include <cstdint>

namespace blackstream {

// Production capture uses source arrivals, not a second independent polling clock.
// Same phase-lock + lead window principle as the validated native benchmark.
// No catch-up burst: advance directly to the next future slot after a late frame.
// A quiet source is refreshed slowly for late joiners/PLI, never reported as new content.
class LiveFrameCadence {
 public:
  explicit LiveFrameCadence(int fps = 60) { Reset(fps); }

  void Reset(int fps) {
    periodMs_ = 1000.0 / std::clamp(fps, 15, 120);
    leadMs_ = std::min(3.5, periodMs_ * 0.42);
    originMs_ = 0;
    lastEmitMs_ = 0;
    nextSlot_ = 0;
    locked_ = false;
  }

  // Only commit a slot once there is a valid image to submit. pendingFresh is
  // true even if the latest source image was received just before its slot.
  bool ShouldEmit(double nowMs, bool pendingFresh, bool refreshRequested) {
    if (!locked_) {
      if (!pendingFresh) return false;
      locked_ = true;
      originMs_ = lastEmitMs_ = nowMs;
      nextSlot_ = 1;
      return true;
    }
    if (!pendingFresh && !refreshRequested && nowMs - lastEmitMs_ < 500.0) {
      return false;
    }
    const double dueMs = originMs_ + static_cast<double>(nextSlot_) * periodMs_;
    if (nowMs + leadMs_ < dueMs) return false;
    // Avoid emitting two frames almost simultaneously when arriving close to
    // consecutive slots after a jitter spike.
    if (nowMs - lastEmitMs_ < periodMs_ * 0.5) return false;
    const auto elapsedSlots = static_cast<std::uint64_t>(
        std::max(0.0, std::floor((nowMs + leadMs_ - originMs_) / periodMs_)));
    nextSlot_ = std::max(nextSlot_ + 1, elapsedSlots + 1);
    lastEmitMs_ = nowMs;
    return true;
  }

 private:
  double periodMs_ = 1000.0 / 60;
  double leadMs_ = 3.5;
  double originMs_ = 0;
  double lastEmitMs_ = 0;
  std::uint64_t nextSlot_ = 0;
  bool locked_ = false;
};

}  // namespace blackstream
