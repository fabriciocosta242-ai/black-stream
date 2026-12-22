#pragma once
#include <cstdint>
#include <cstddef>
#include <mutex>

namespace blackstream {
// RFC 3550 §6.4.1-2: the fraction lost is for one SSRC and one report interval.
// Keep cumulative counters: multiple readers must not consume each other's data.
class ReceiverFeedback {
 public:
  struct Snapshot {
    std::uint64_t reports = 0, lossUnits = 0;
    double lastMs = 0;
  };
  Snapshot Read() const {
    std::lock_guard<std::mutex> lock(mutex_);
    return data_;
  }
  void Observe(const std::uint8_t* p, std::size_t n, std::uint32_t video, double now) {
    if (!p || !video) return;
    while (n >= 4) {
      if ((p[0] >> 6) != 2) return;
      const std::size_t size = (1u + (unsigned(p[2]) << 8) + p[3]) * 4u;
      if (size > n) return;
      std::size_t payload = size;
      if (p[0] & 32) {
        if (size != n || !p[size-1] || p[size-1] > size-4) return;
        payload -= p[size-1];
      }
      if (p[1] == 201 || p[1] == 200) {
        const unsigned count = p[0] & 31;
        const unsigned header = p[1] == 201 ? 8 : 28;
        if (payload < header + count*24) return;
        for (unsigned j=0; j<count; ++j) {
          const auto* b = p + header + j*24;
          if (Word(b) != video) continue;
          const auto highest = Word(b+8);
          std::lock_guard<std::mutex> lock(mutex_);
          // Repeated and reordered reports cannot prove recovery.
          if (data_.reports && (highest == lastSeq_ || highest-lastSeq_ >= 0x80000000u)) continue;
          lastSeq_ = highest;
          ++data_.reports;
          data_.lossUnits += b[4];
          data_.lastMs = now;
        }
      }
      p += size;
      n -= size;
    }
  }
 private:
  static std::uint32_t Word(const std::uint8_t* p) {
    return (std::uint32_t(p[0])<<24) | (std::uint32_t(p[1])<<16) |
           (std::uint32_t(p[2])<<8) | p[3];
  }
  mutable std::mutex mutex_;
  Snapshot data_;
  std::uint32_t lastSeq_ = 0;
};
}
