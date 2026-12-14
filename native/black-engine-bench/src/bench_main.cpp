// BLACK STREAM — BLACK ENGINE NATIVE (Etapa 3 de 7)
// Standalone Windows Native Capture, GPU BGRA->NV12 Conversion, Cadence & CBR Control,
// Safe Tracked-Surface NV12 Pool, Bitstream Integrity Validation & MFT Encode Benchmark.
//
// Experimental diagnostic CLI executable (NOT part of production Chromium/WebRTC stream path).
// Uses exclusively official Windows 10/11 SDK APIs (WGC, DXGI Desktop Duplication, D3D11,
// VideoProcessor, Media Foundation D3D11 MFT). Zero DLL injection, zero game hooks, zero paid SDKs.
//
// Preserves all physically validated Windows Etapa 2 local fixes:
//  - `#include <strmif.h>` for ICodecAPI
//  - D3D11_USAGE_DEFAULT VideoProcessor-compatible synthetic textures + error reporting
//  - Non-blocking async MFT loop using MF_EVENT_FLAG_NO_WAIT, preserving METransformNeedInput,
//    bounded wait timeout (default 100 ms, configurable via --encode-timeout-ms)

#define NOMINMAX
#define WIN32_LEAN_AND_MEAN

#include <winsock2.h>
#include <ws2tcpip.h>
#include <windows.h>
#include <d3d11.h>
#include <d3d11_4.h>
#include <dxgi1_6.h>
#include <dwmapi.h>
#include <psapi.h>
#include <mfapi.h>
#include <mfidl.h>
#include <mftransform.h>
#include <mferror.h>
#include <strmif.h>
#include <codecapi.h>
#include <objbase.h>
#include <roapi.h>
#include <winstring.h>
#include <wrl/client.h>
#include <wrl/event.h>
#include <wrl/implements.h>
#include <windows.graphics.capture.h>
#include <windows.graphics.capture.interop.h>
#include <windows.graphics.directx.direct3d11.h>
#include <windows.graphics.directx.direct3d11.interop.h>

#include <algorithm>
#include <atomic>
#include <chrono>
#include <cmath>
#include <condition_variable>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <deque>
#include <fstream>
#include <functional>
#include <iomanip>
#include <iostream>
#include <limits>
#include <map>
#include <memory>
#include <mutex>
#include <numeric>
#include <sstream>
#include <string>
#include <thread>
#include <unordered_map>
#include <vector>

#pragma comment(lib, "d3d11.lib")
#pragma comment(lib, "dxgi.lib")
#pragma comment(lib, "dwmapi.lib")
#pragma comment(lib, "psapi.lib")
#pragma comment(lib, "mfplat.lib")
#pragma comment(lib, "mfuuid.lib")
#pragma comment(lib, "mf.lib")
#pragma comment(lib, "ole32.lib")
#pragma comment(lib, "user32.lib")
#pragma comment(lib, "runtimeobject.lib")
#pragma comment(lib, "ws2_32.lib")

using Microsoft::WRL::Callback;
using Microsoft::WRL::ComPtr;

namespace {

// ---------------------------------------------------------------------------
// High-precision monotonic QPC clock & string/JSON helpers
// ---------------------------------------------------------------------------

double QpcNowMs() {
  static LARGE_INTEGER freq = []() {
    LARGE_INTEGER f{};
    QueryPerformanceFrequency(&f);
    return f;
  }();
  LARGE_INTEGER now{};
  QueryPerformanceCounter(&now);
  return (static_cast<double>(now.QuadPart) * 1000.0) /
         static_cast<double>(freq.QuadPart);
}

// ---------------------------------------------------------------------------
// Controlled Process-Scoped High-Resolution Timers, MMCSS & Windows 11
// Background Timer-Coalescing / EcoQoS Opt-Out (Etapa 5 — Sections 3 & 4)
// Strictly temporary RAII lifetime: zero permanent global Windows changes,
// zero REALTIME_PRIORITY_CLASS abuse, zero permanent busy-wait loops.
// ---------------------------------------------------------------------------

#ifndef CREATE_WAITABLE_TIMER_HIGH_RESOLUTION
#define CREATE_WAITABLE_TIMER_HIGH_RESOLUTION 0x00000002
#endif
#ifndef BENCH_POWER_THROTTLING_CURRENT_VERSION
#define BENCH_POWER_THROTTLING_CURRENT_VERSION 1
#endif
#ifndef BENCH_POWER_THROTTLING_EXECUTION_SPEED
#define BENCH_POWER_THROTTLING_EXECUTION_SPEED 0x1
#endif
#ifndef BENCH_POWER_THROTTLING_IGNORE_TIMER_RESOLUTION
#define BENCH_POWER_THROTTLING_IGNORE_TIMER_RESOLUTION 0x4
#endif

struct BenchProcessPowerThrottlingState {
  ULONG Version;
  ULONG ControlMask;
  ULONG StateMask;
};

double QueryOsTimerResolutionMs() {
  using NtQueryTimerResFn = LONG(NTAPI*)(ULONG*, ULONG*, ULONG*);
  HMODULE ntdll = GetModuleHandleW(L"ntdll.dll");
  if (!ntdll) return -1.0;
  auto fn = reinterpret_cast<NtQueryTimerResFn>(GetProcAddress(ntdll, "NtQueryTimerResolution"));
  if (!fn) return -1.0;
  ULONG minRes = 0, maxRes = 0, curRes = 0;
  if (fn(&minRes, &maxRes, &curRes) == 0 && curRes > 0) {
    return static_cast<double>(curRes) / 10000.0;  // 100ns units -> ms
  }
  return -1.0;
}

class HighResWaitableTimer {
 public:
  HighResWaitableTimer() {
    handle_ = CreateWaitableTimerExW(
        nullptr, nullptr, CREATE_WAITABLE_TIMER_HIGH_RESOLUTION, TIMER_ALL_ACCESS);
    if (handle_) {
      isHighRes_ = true;
    } else {
      handle_ = CreateWaitableTimerW(nullptr, TRUE, nullptr);
      isHighRes_ = false;
    }
  }

  ~HighResWaitableTimer() {
    if (handle_) {
      CloseHandle(handle_);
      handle_ = nullptr;
    }
  }

  HighResWaitableTimer(const HighResWaitableTimer&) = delete;
  HighResWaitableTimer& operator=(const HighResWaitableTimer&) = delete;

  bool IsHighRes() const { return isHighRes_; }
  bool IsValid() const { return handle_ != nullptr; }

  void WaitMs(double ms) const {
    if (ms <= 0.0) return;
    if (handle_) {
      LARGE_INTEGER due{};
      LONGLONG ticks = static_cast<LONGLONG>(std::llround(ms * 10000.0));
      if (ticks < 1000LL) ticks = 1000LL;  // >= 0.1 ms relative due time
      due.QuadPart = -ticks;
      if (SetWaitableTimer(handle_, &due, 0, nullptr, nullptr, FALSE)) {
        WaitForSingleObject(handle_, INFINITE);
        return;
      }
    }
    // Last-resort fallback only if OS waitable timer handle could not be created
    if (ms <= 2.5) {
      Sleep(2);
    } else {
      Sleep(static_cast<DWORD>(ms));
    }
  }

  // Sleeps via kernel high-resolution waitable timer with zero CPU burn;
  // only yields briefly with SwitchToThread() inside the final <=0.4ms tail.
  void WaitUntilQpcMs(double targetQpcMs) const {
    double rem = targetQpcMs - QpcNowMs();
    if (rem <= 0.0) return;
    if (handle_) {
      double coarse = rem - (isHighRes_ ? 0.30 : 1.0);
      if (coarse >= 0.25) {
        WaitMs(coarse);
      }
    } else if (rem > 2.0) {
      Sleep(static_cast<DWORD>(rem - 1.5));
    }
    // Bounded micro-settle <= 0.5 ms without permanent spin-looping
    double settleStart = QpcNowMs();
    while (QpcNowMs() < targetQpcMs) {
      if (QpcNowMs() - settleStart > 0.6) break;
      SwitchToThread();
    }
  }

 private:
  HANDLE handle_ = nullptr;
  bool isHighRes_ = false;
};

class ScopedMmcssThread {
 public:
  explicit ScopedMmcssThread(const wchar_t* preferredTask = L"Capture") {
    avrtMod_ = LoadLibraryExW(L"avrt.dll", nullptr, LOAD_LIBRARY_SEARCH_SYSTEM32);
    if (!avrtMod_) return;
    using AvSetCharsFn = HANDLE(WINAPI*)(LPCWSTR, LPDWORD);
    using AvSetPrioFn = BOOL(WINAPI*)(HANDLE, int);
    auto setChars = reinterpret_cast<AvSetCharsFn>(
        GetProcAddress(avrtMod_, "AvSetMmThreadCharacteristicsW"));
    auto setPrio = reinterpret_cast<AvSetPrioFn>(
        GetProcAddress(avrtMod_, "AvSetMmThreadPriority"));
    if (!setChars) return;
    DWORD taskIdx = 0;
    mmcssHandle_ = setChars(preferredTask, &taskIdx);
    if (mmcssHandle_) {
      taskName_ = (preferredTask && std::wcscmp(preferredTask, L"Pro Audio") == 0)
                      ? "Pro Audio"
                      : "Capture";
    } else {
      taskIdx = 0;
      mmcssHandle_ = setChars(L"Pro Audio", &taskIdx);
      if (mmcssHandle_) taskName_ = "Pro Audio";
    }
    if (mmcssHandle_ && setPrio) {
      // AVRT_PRIORITY_NORMAL (0): multimedia scheduling without starving games or OS
      setPrio(mmcssHandle_, 0);
    }
  }

  ~ScopedMmcssThread() {
    if (avrtMod_) {
      if (mmcssHandle_) {
        using AvRevertFn = BOOL(WINAPI*)(HANDLE);
        auto revertFn = reinterpret_cast<AvRevertFn>(
            GetProcAddress(avrtMod_, "AvRevertMmThreadCharacteristics"));
        if (revertFn) revertFn(mmcssHandle_);
        mmcssHandle_ = nullptr;
      }
      FreeLibrary(avrtMod_);
      avrtMod_ = nullptr;
    }
  }

  ScopedMmcssThread(const ScopedMmcssThread&) = delete;
  ScopedMmcssThread& operator=(const ScopedMmcssThread&) = delete;

  bool IsRegistered() const { return mmcssHandle_ != nullptr; }
  const std::string& TaskName() const { return taskName_; }

 private:
  HMODULE avrtMod_ = nullptr;
  HANDLE mmcssHandle_ = nullptr;
  std::string taskName_ = "none";
};

class ScopedWindowsRealtimeSession {
 public:
  double timerResolutionBeforeMs = -1.0;
  double timerResolutionActiveMs = -1.0;
  bool ecoQosDisabled = false;
  bool ignoreTimerResolutionDisabled = false;
  bool timerPeriod1msActive = false;
  bool highResWaitableTimerAvailable = false;
  bool priorityBoosted = false;
  bool foregroundOcclusionDetected = false;
  bool foregroundFullscreenDetected = false;
  std::string lastForegroundProcessName;
  std::string dominantForegroundProcess;
  std::string dominantForegroundTitle;
  std::map<std::string, uint64_t> foregroundProcessHistogram;
  uint64_t foregroundSamplesTotal = 0;
  uint64_t foregroundSamplesOccluded = 0;
  uint64_t foregroundSamplesFullscreen = 0;

  ScopedWindowsRealtimeSession() {
    timerResolutionBeforeMs = QueryOsTimerResolutionMs();

    // 1. Temporary ABOVE_NORMAL_PRIORITY_CLASS (never REALTIME_PRIORITY_CLASS)
    prevPriorityClass_ = GetPriorityClass(GetCurrentProcess());
    if (prevPriorityClass_ != 0 && prevPriorityClass_ != ABOVE_NORMAL_PRIORITY_CLASS &&
        prevPriorityClass_ != HIGH_PRIORITY_CLASS && prevPriorityClass_ != REALTIME_PRIORITY_CLASS) {
      if (SetPriorityClass(GetCurrentProcess(), ABOVE_NORMAL_PRIORITY_CLASS)) {
        priorityBoosted = true;
      }
    }

    // 2. Opt out of Windows 11 EcoQoS AND Background Timer Resolution Coalescing
    // (critical when Edge/Chrome fullscreen covers the benchmark console window!)
    HMODULE k32 = GetModuleHandleW(L"kernel32.dll");
    if (k32) {
      using SetProcInfoFn = BOOL(WINAPI*)(HANDLE, PROCESS_INFORMATION_CLASS, LPVOID, DWORD);
      setProcInfo_ = reinterpret_cast<SetProcInfoFn>(GetProcAddress(k32, "SetProcessInformation"));
      if (setProcInfo_) {
        BenchProcessPowerThrottlingState pts{};
        pts.Version = BENCH_POWER_THROTTLING_CURRENT_VERSION;
        pts.ControlMask = BENCH_POWER_THROTTLING_EXECUTION_SPEED |
                          BENCH_POWER_THROTTLING_IGNORE_TIMER_RESOLUTION;
        pts.StateMask = 0;  // 0 = disable both throttling mechanisms for this process
        if (setProcInfo_(GetCurrentProcess(), static_cast<PROCESS_INFORMATION_CLASS>(4),
                         &pts, sizeof(pts))) {
          ecoQosDisabled = true;
          ignoreTimerResolutionDisabled = true;
          powerThrottlingChanged_ = true;
        } else {
          // Fallback on Windows 10 where IGNORE_TIMER_RESOLUTION (0x4) is not yet defined
          pts.ControlMask = BENCH_POWER_THROTTLING_EXECUTION_SPEED;
          pts.StateMask = 0;
          if (setProcInfo_(GetCurrentProcess(), static_cast<PROCESS_INFORMATION_CLASS>(4),
                           &pts, sizeof(pts))) {
            ecoQosDisabled = true;
            powerThrottlingChanged_ = true;
          }
        }
      }
    }

    // 3. Paired process-scoped timeBeginPeriod(1) via winmm.dll (always reverted in destructor)
    winmmMod_ = LoadLibraryExW(L"winmm.dll", nullptr, LOAD_LIBRARY_SEARCH_SYSTEM32);
    if (winmmMod_) {
      using TimePeriodFn = UINT(WINAPI*)(UINT);
      auto beginFn = reinterpret_cast<TimePeriodFn>(GetProcAddress(winmmMod_, "timeBeginPeriod"));
      if (beginFn && beginFn(1) == 0) {
        timerPeriod1msActive = true;
      }
    }

    HighResWaitableTimer probeTimer;
    highResWaitableTimerAvailable = probeTimer.IsHighRes();
    timerResolutionActiveMs = QueryOsTimerResolutionMs();
    SampleForegroundState();
  }

  ~ScopedWindowsRealtimeSession() {
    if (winmmMod_) {
      if (timerPeriod1msActive) {
        using TimePeriodFn = UINT(WINAPI*)(UINT);
        auto endFn = reinterpret_cast<TimePeriodFn>(GetProcAddress(winmmMod_, "timeEndPeriod"));
        if (endFn) endFn(1);
        timerPeriod1msActive = false;
      }
      FreeLibrary(winmmMod_);
      winmmMod_ = nullptr;
    }
    if (powerThrottlingChanged_ && setProcInfo_) {
      BenchProcessPowerThrottlingState resetPts{};
      resetPts.Version = BENCH_POWER_THROTTLING_CURRENT_VERSION;
      resetPts.ControlMask = 0;
      resetPts.StateMask = 0;
      setProcInfo_(GetCurrentProcess(), static_cast<PROCESS_INFORMATION_CLASS>(4),
                   &resetPts, sizeof(resetPts));
      powerThrottlingChanged_ = false;
    }
    if (priorityBoosted && prevPriorityClass_ != 0) {
      SetPriorityClass(GetCurrentProcess(), prevPriorityClass_);
      priorityBoosted = false;
    }
  }

  ScopedWindowsRealtimeSession(const ScopedWindowsRealtimeSession&) = delete;
  ScopedWindowsRealtimeSession& operator=(const ScopedWindowsRealtimeSession&) = delete;

  static bool IsTerminalOrSelfHostProcess(const std::string& procLower) {
    return procLower == "windowsterminal.exe" || procLower == "openconsole.exe" ||
           procLower == "conhost.exe" || procLower == "powershell.exe" ||
           procLower == "pwsh.exe" || procLower == "cmd.exe" ||
           procLower == "node.exe" || procLower == "black_engine_bench.exe" ||
           procLower == "code.exe";
  }

  static std::string ToLowerStrLocal(std::string s) {
    for (char& c : s) {
      if (c >= 'A' && c <= 'Z') c = static_cast<char>(c - 'A' + 'a');
    }
    return s;
  }

  void SampleForegroundState() {
    HWND fgRaw = GetForegroundWindow();
    foregroundSamplesTotal++;
    if (!fgRaw) return;
    HWND fg = GetAncestor(fgRaw, GA_ROOTOWNER);
    if (!fg) fg = fgRaw;

    DWORD fgPid = 0;
    GetWindowThreadProcessId(fg, &fgPid);
    HWND consoleHwnd = GetConsoleWindow();
    DWORD consolePid = 0;
    if (consoleHwnd) GetWindowThreadProcessId(consoleHwnd, &consolePid);
    DWORD selfPid = GetCurrentProcessId();

    std::string procName;
    if (fgPid != 0) {
      HANDLE proc = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, fgPid);
      if (proc) {
        wchar_t pathBuf[MAX_PATH] = {};
        DWORD sz = MAX_PATH;
        if (QueryFullProcessImageNameW(proc, 0, pathBuf, &sz) && sz > 0) {
          std::wstring ws(pathBuf, sz);
          size_t slash = ws.find_last_of(L"\\/");
          std::wstring leaf = (slash == std::wstring::npos) ? ws : ws.substr(slash + 1);
          int utf8Len = WideCharToMultiByte(CP_UTF8, 0, leaf.data(), static_cast<int>(leaf.size()),
                                            nullptr, 0, nullptr, nullptr);
          if (utf8Len > 0) {
            procName.assign(static_cast<size_t>(utf8Len), '\0');
            WideCharToMultiByte(CP_UTF8, 0, leaf.data(), static_cast<int>(leaf.size()),
                                procName.data(), utf8Len, nullptr, nullptr);
          }
        }
        CloseHandle(proc);
      }
    }

    std::string titleUtf8;
    wchar_t titleBuf[256] = {};
    int titleChars = GetWindowTextW(fg, titleBuf, 255);
    if (titleChars > 0) {
      int utf8Len = WideCharToMultiByte(CP_UTF8, 0, titleBuf, titleChars, nullptr, 0, nullptr, nullptr);
      if (utf8Len > 0) {
        titleUtf8.assign(static_cast<size_t>(utf8Len), '\0');
        WideCharToMultiByte(CP_UTF8, 0, titleBuf, titleChars, titleUtf8.data(), utf8Len, nullptr, nullptr);
      }
    }

    std::string procKey = procName.empty() ? "unknown" : procName;
    foregroundProcessHistogram[procKey]++;
    uint64_t bestCount = 0;
    for (const auto& kv : foregroundProcessHistogram) {
      if (kv.second > bestCount) {
        bestCount = kv.second;
        dominantForegroundProcess = kv.first;
      }
    }
    if (procKey == dominantForegroundProcess && !titleUtf8.empty()) {
      dominantForegroundTitle = titleUtf8;
    }

    std::string procLower = ToLowerStrLocal(procKey);
    bool isOwnTerminal = (fgPid == selfPid || fgPid == consolePid || IsTerminalOrSelfHostProcess(procLower));

    // Verify if foreground window actually covers >= 85% of its monitor (true fullscreen / maximized)
    bool coversMonitor = false;
    RECT winRect{};
    HMONITOR hMon = MonitorFromWindow(fg, MONITOR_DEFAULTTONEAREST);
    MONITORINFO mi{};
    mi.cbSize = sizeof(mi);
    if (GetWindowRect(fg, &winRect) && hMon && GetMonitorInfoW(hMon, &mi)) {
      long long monW = std::max<long long>(1, mi.rcMonitor.right - mi.rcMonitor.left);
      long long monH = std::max<long long>(1, mi.rcMonitor.bottom - mi.rcMonitor.top);
      long long interL = std::max<long long>(winRect.left, mi.rcMonitor.left);
      long long interT = std::max<long long>(winRect.top, mi.rcMonitor.top);
      long long interR = std::min<long long>(winRect.right, mi.rcMonitor.right);
      long long interB = std::min<long long>(winRect.bottom, mi.rcMonitor.bottom);
      long long interArea = std::max<long long>(0, interR - interL) * std::max<long long>(0, interB - interT);
      double coverage = static_cast<double>(interArea) / static_cast<double>(monW * monH);
      coversMonitor = (coverage >= 0.85);
    }

    if (!isOwnTerminal && fgPid != 0) {
      foregroundOcclusionDetected = true;
      foregroundSamplesOccluded++;
      lastForegroundProcessName = procKey;
      if (coversMonitor) {
        foregroundFullscreenDetected = true;
        foregroundSamplesFullscreen++;
      }
    }
  }

 private:
  using SetProcInfoFn = BOOL(WINAPI*)(HANDLE, PROCESS_INFORMATION_CLASS, LPVOID, DWORD);
  SetProcInfoFn setProcInfo_ = nullptr;
  bool powerThrottlingChanged_ = false;
  HMODULE winmmMod_ = nullptr;
  DWORD prevPriorityClass_ = 0;
};

std::string WideToUtf8(const std::wstring& w) {
  if (w.empty()) return {};
  int len = WideCharToMultiByte(CP_UTF8, 0, w.data(), static_cast<int>(w.size()),
                                nullptr, 0, nullptr, nullptr);
  if (len <= 0) return {};
  std::string out(static_cast<size_t>(len), '\0');
  WideCharToMultiByte(CP_UTF8, 0, w.data(), static_cast<int>(w.size()),
                      out.data(), len, nullptr, nullptr);
  return out;
}

std::string ToLowerAscii(std::string s) {
  std::transform(s.begin(), s.end(), s.begin(), [](unsigned char c) {
    return static_cast<char>(std::tolower(c));
  });
  return s;
}

std::string JsonEscape(const std::string& input) {
  std::ostringstream oss;
  for (unsigned char c : input) {
    switch (c) {
      case '"': oss << "\\\""; break;
      case '\\': oss << "\\\\"; break;
      case '\b': oss << "\\b"; break;
      case '\f': oss << "\\f"; break;
      case '\n': oss << "\\n"; break;
      case '\r': oss << "\\r"; break;
      case '\t': oss << "\\t"; break;
      default:
        if (c < 0x20) {
          oss << "\\u" << std::hex << std::setw(4) << std::setfill('0')
              << static_cast<int>(c) << std::dec;
        } else {
          oss << static_cast<char>(c);
        }
    }
  }
  return oss.str();
}

std::string FormatHr(HRESULT hr) {
  std::ostringstream oss;
  oss << "0x" << std::uppercase << std::hex << std::setw(8) << std::setfill('0')
      << static_cast<uint32_t>(hr);
  return oss.str();
}

std::string FormatLuid(const LUID& luid) {
  std::ostringstream oss;
  oss << std::uppercase << std::hex << std::setw(8) << std::setfill('0')
      << static_cast<uint32_t>(luid.HighPart) << "-"
      << std::setw(8) << std::setfill('0')
      << static_cast<uint32_t>(luid.LowPart);
  return oss.str();
}

std::string FormatHwndHex(HWND hwnd) {
  std::ostringstream oss;
  oss << "0x" << std::uppercase << std::hex << reinterpret_cast<uintptr_t>(hwnd);
  return oss.str();
}

std::string VendorFromId(UINT vendorId) {
  switch (vendorId) {
    case 0x10DE: return "nvidia";
    case 0x1002:
    case 0x1022: return "amd";
    case 0x8086: return "intel";
    case 0x1414: return "microsoft";
    default: return "unknown";
  }
}

// ---------------------------------------------------------------------------
// O(1) Bounded MetricSeries (prevents unbounded vector growth on 30-min runs)
// ---------------------------------------------------------------------------

struct Percentiles {
  uint64_t count = 0;
  double minVal = 0.0;
  double meanVal = 0.0;
  double p50 = 0.0;
  double p95 = 0.0;
  double p99 = 0.0;
  double maxVal = 0.0;
};

struct BoundedMetricSeries {
  static constexpr size_t kReservoirLimit = 16384;
  uint64_t totalCount = 0;
  double minVal = std::numeric_limits<double>::infinity();
  double maxVal = -std::numeric_limits<double>::infinity();
  double sumVal = 0.0;
  std::vector<double> reservoir;
  uint64_t rngState = 0x9E3779B97F4A7C15ULL;

  void Reset() {
    totalCount = 0;
    minVal = std::numeric_limits<double>::infinity();
    maxVal = -std::numeric_limits<double>::infinity();
    sumVal = 0.0;
    reservoir.clear();
  }

  void Push(double v) {
    if (!std::isfinite(v)) return;
    totalCount++;
    if (v < minVal) minVal = v;
    if (v > maxVal) maxVal = v;
    sumVal += v;
    if (reservoir.size() < kReservoirLimit) {
      reservoir.push_back(v);
    } else {
      // Deterministic xorshift64* Algorithm R reservoir sampling -> strict O(1) RAM
      uint64_t x = rngState;
      x ^= x >> 12;
      x ^= x << 25;
      x ^= x >> 27;
      rngState = x;
      uint64_t j = (x * 2685821657736338717ULL) % totalCount;
      if (j < kReservoirLimit) {
        reservoir[static_cast<size_t>(j)] = v;
      }
    }
  }

  Percentiles Compute() const {
    Percentiles p{};
    if (totalCount == 0 || reservoir.empty()) return p;
    std::vector<double> sorted = reservoir;
    std::sort(sorted.begin(), sorted.end());
    p.count = totalCount;
    p.minVal = minVal;
    p.maxVal = maxVal;
    p.meanVal = sumVal / static_cast<double>(totalCount);
    auto pick = [&](double q) -> double {
      if (sorted.size() == 1) return sorted[0];
      double idx = q * static_cast<double>(sorted.size() - 1);
      size_t lo = static_cast<size_t>(std::floor(idx));
      size_t hi = std::min(sorted.size() - 1, lo + 1);
      double frac = idx - static_cast<double>(lo);
      return sorted[lo] * (1.0 - frac) + sorted[hi] * frac;
    };
    p.p50 = pick(0.50);
    p.p95 = pick(0.95);
    p.p99 = pick(0.99);
    return p;
  }
};

std::string PercentilesToJson(const Percentiles& p) {
  std::ostringstream oss;
  oss << std::fixed << std::setprecision(3);
  if (p.count == 0) {
    oss << "{\"count\":0,\"min\":null,\"mean\":null,\"p50\":null,\"p95\":null,\"p99\":null,\"max\":null}";
    return oss.str();
  }
  oss << "{\"count\":" << p.count
      << ",\"min\":" << p.minVal
      << ",\"mean\":" << p.meanVal
      << ",\"p50\":" << p.p50
      << ",\"p95\":" << p.p95
      << ",\"p99\":" << p.p99
      << ",\"max\":" << p.maxVal << "}";
  return oss.str();
}

// ---------------------------------------------------------------------------
// Periodic Process & Adapter Resource Telemetry (initial / mean / max / final)
// ---------------------------------------------------------------------------

struct ScalarStats {
  bool hasValue = false;
  double initial = 0.0;
  double finalVal = 0.0;
  double maxVal = 0.0;
  double sumVal = 0.0;
  uint64_t samples = 0;

  void Record(double v) {
    if (!std::isfinite(v) || v < 0.0) return;
    if (!hasValue) {
      hasValue = true;
      initial = v;
      maxVal = v;
    }
    finalVal = v;
    if (v > maxVal) maxVal = v;
    sumVal += v;
    samples++;
  }

  std::string ToJson() const {
    std::ostringstream oss;
    oss << std::fixed << std::setprecision(2);
    if (!hasValue || samples == 0) {
      oss << "{\"initial\":null,\"mean\":null,\"max\":null,\"final\":null,\"samples\":0}";
      return oss.str();
    }
    oss << "{\"initial\":" << initial
        << ",\"mean\":" << (sumVal / static_cast<double>(samples))
        << ",\"max\":" << maxVal
        << ",\"final\":" << finalVal
        << ",\"samples\":" << samples << "}";
    return oss.str();
  }
};

struct ResourceTimelineSampler {
  uint64_t startKernel = 0;
  uint64_t startUser = 0;
  uint64_t prevKernel = 0;
  uint64_t prevUser = 0;
  double startWallMs = 0.0;
  double prevWallMs = 0.0;
  double lastPeriodicMs = 0.0;
  uint32_t logicalCores = 1;
  uint64_t vramStartBytes = 0;
  double lastVramBudgetMb = -1.0;

  ScalarStats processCpuPct;
  ScalarStats processRamWorkingSetMb;
  ScalarStats processPrivateBytesMb;
  ScalarStats adapterVramCurrentMb;

  static uint64_t FileTimeToU64(const FILETIME& ft) {
    ULARGE_INTEGER u{};
    u.LowPart = ft.dwLowDateTime;
    u.HighPart = ft.dwHighDateTime;
    return u.QuadPart;
  }

  void SampleNow(IDXGIAdapter3* adapter3, bool recordCpuDelta) {
    double nowMs = QpcNowMs();
    FILETIME c{}, e{}, k{}, u{};
    if (GetProcessTimes(GetCurrentProcess(), &c, &e, &k, &u)) {
      uint64_t curK = FileTimeToU64(k);
      uint64_t curU = FileTimeToU64(u);
      if (recordCpuDelta && nowMs > prevWallMs + 10.0) {
        uint64_t delta100ns = (curK - prevKernel) + (curU - prevUser);
        double cpuMs = static_cast<double>(delta100ns) / 10000.0;
        double dtMs = nowMs - prevWallMs;
        double pct = (cpuMs / (dtMs * static_cast<double>(logicalCores))) * 100.0;
        processCpuPct.Record(std::clamp(pct, 0.0, 100.0));
      }
      prevKernel = curK;
      prevUser = curU;
      prevWallMs = nowMs;
    }

    PROCESS_MEMORY_COUNTERS_EX pmc{};
    if (GetProcessMemoryInfo(GetCurrentProcess(),
                             reinterpret_cast<PROCESS_MEMORY_COUNTERS*>(&pmc),
                             sizeof(pmc))) {
      processRamWorkingSetMb.Record(static_cast<double>(pmc.WorkingSetSize) / (1024.0 * 1024.0));
      processPrivateBytesMb.Record(static_cast<double>(pmc.PrivateUsage) / (1024.0 * 1024.0));
    }

    if (adapter3) {
      DXGI_QUERY_VIDEO_MEMORY_INFO info{};
      if (SUCCEEDED(adapter3->QueryVideoMemoryInfo(0, DXGI_MEMORY_SEGMENT_GROUP_LOCAL, &info))) {
        adapterVramCurrentMb.Record(static_cast<double>(info.CurrentUsage) / (1024.0 * 1024.0));
        lastVramBudgetMb = static_cast<double>(info.Budget) / (1024.0 * 1024.0);
      }
    }
    lastPeriodicMs = nowMs;
  }

  void Start(IDXGIAdapter3* adapter3) {
    SYSTEM_INFO si{};
    GetSystemInfo(&si);
    logicalCores = std::max<uint32_t>(1, si.dwNumberOfProcessors);
    FILETIME c{}, e{}, k{}, u{};
    if (GetProcessTimes(GetCurrentProcess(), &c, &e, &k, &u)) {
      startKernel = prevKernel = FileTimeToU64(k);
      startUser = prevUser = FileTimeToU64(u);
    }
    startWallMs = prevWallMs = lastPeriodicMs = QpcNowMs();
    if (adapter3) {
      DXGI_QUERY_VIDEO_MEMORY_INFO info{};
      if (SUCCEEDED(adapter3->QueryVideoMemoryInfo(0, DXGI_MEMORY_SEGMENT_GROUP_LOCAL, &info))) {
        vramStartBytes = info.CurrentUsage;
      }
    }
    SampleNow(adapter3, false);
  }

  void MaybeSamplePeriodic(IDXGIAdapter3* adapter3) {
    if (QpcNowMs() - lastPeriodicMs >= 1000.0) {
      SampleNow(adapter3, true);
    }
  }

  std::string FinalizeJson(IDXGIAdapter3* adapter3) {
    SampleNow(adapter3, true);
    double elapsedMs = std::max(1.0, QpcNowMs() - startWallMs);
    double avgCpuPercent = 0.0;
    FILETIME c{}, e{}, k{}, u{};
    if (GetProcessTimes(GetCurrentProcess(), &c, &e, &k, &u)) {
      uint64_t delta100ns = (FileTimeToU64(k) - startKernel) + (FileTimeToU64(u) - startUser);
      double cpuMs = static_cast<double>(delta100ns) / 10000.0;
      avgCpuPercent = (cpuMs / (elapsedMs * static_cast<double>(logicalCores))) * 100.0;
    }

    double vramDeltaMb = 0.0;
    bool hasVram = adapterVramCurrentMb.hasValue;
    if (adapter3) {
      DXGI_QUERY_VIDEO_MEMORY_INFO info{};
      if (SUCCEEDED(adapter3->QueryVideoMemoryInfo(0, DXGI_MEMORY_SEGMENT_GROUP_LOCAL, &info))) {
        vramDeltaMb = (static_cast<double>(info.CurrentUsage) - static_cast<double>(vramStartBytes)) /
                      (1024.0 * 1024.0);
      }
    }

    std::ostringstream oss;
    oss << std::fixed << std::setprecision(2)
        << "{\"scope\":\"process-only-for-cpu-and-ram-adapter-local-for-vram\""
        << ",\"processCpuPercent\":" << avgCpuPercent
        << ",\"processRamWorkingSetMb\":" << (processRamWorkingSetMb.hasValue ? processRamWorkingSetMb.finalVal : 0.0)
        << ",\"processPrivateBytesMb\":" << (processPrivateBytesMb.hasValue ? processPrivateBytesMb.finalVal : 0.0)
        << ",\"logicalCores\":" << logicalCores
        << ",\"cpuTimeline\":" << processCpuPct.ToJson()
        << ",\"ramWorkingSetTimelineMb\":" << processRamWorkingSetMb.ToJson()
        << ",\"ramPrivateBytesTimelineMb\":" << processPrivateBytesMb.ToJson()
        << ",\"adapterVramTimelineMb\":" << adapterVramCurrentMb.ToJson();
    if (hasVram) {
      oss << ",\"adapterVramCurrentMb\":" << adapterVramCurrentMb.finalVal
          << ",\"adapterVramBudgetMb\":" << lastVramBudgetMb
          << ",\"adapterVramDeltaMb\":" << vramDeltaMb;
    } else {
      oss << ",\"adapterVramCurrentMb\":null,\"adapterVramBudgetMb\":null,\"adapterVramDeltaMb\":null";
    }
    oss << ",\"gpuEngineUtilizationPercent\":null"
        << ",\"gpuEngineUtilizationNote\":\"Contadores PDH de motor GPU nao coletados neste CLI isolado (sem simulacao).\""
        << "}";
    return oss.str();
  }
};

// ---------------------------------------------------------------------------
// High-Precision Monotonic Frame Cadence Controller (Etapa 3 — Section 3)
// ---------------------------------------------------------------------------

struct FrameCadenceController {
  bool paced = true;
  int targetFps = 60;
  double periodMs = 1000.0 / 60.0;
  double leadToleranceMs = 0.5;
  bool phaseLockToFirstFrame = false;
  bool hasLockedOrigin = false;
  double originMs = 0.0;
  uint64_t nextSlotIndex = 0;
  uint64_t emittedFrames = 0;
  uint64_t pacingSkippedFrames = 0;
  uint64_t earlyTightWindowSkips = 0;
  BoundedMetricSeries earlySkipDeltaMs;
  double lastEmittedMs = -1.0;

  void Start(int fps, bool pacedMode, double startWallMs,
             double toleranceMs = 0.5, bool phaseLock = false) {
    paced = pacedMode;
    targetFps = std::clamp(fps, 15, 240);
    periodMs = 1000.0 / static_cast<double>(targetFps);
    leadToleranceMs = std::clamp(toleranceMs, 0.25, 8.0);
    phaseLockToFirstFrame = phaseLock;
    hasLockedOrigin = false;
    originMs = startWallMs;
    nextSlotIndex = 0;
    emittedFrames = 0;
    pacingSkippedFrames = 0;
    earlyTightWindowSkips = 0;
    earlySkipDeltaMs.Reset();
    lastEmittedMs = -1.0;
  }

  // Returns true if the current frame should be converted & encoded now.
  // Never invents duplicate frames when source is slower; never bursts catch-up frames.
  bool ShouldEmitAt(double nowMs) {
    if (!paced) {
      emittedFrames++;
      lastEmittedMs = nowMs;
      return true;
    }
    if (phaseLockToFirstFrame && !hasLockedOrigin) {
      originMs = nowMs;
      hasLockedOrigin = true;
      nextSlotIndex = 1;
      emittedFrames++;
      lastEmittedMs = nowMs;
      return true;
    }
    double dueMs = originMs + static_cast<double>(nextSlotIndex) * periodMs;
    // Default 0.5 ms lead tolerance preserves validated Etapa 4 DXGI 30-min behavior;
    // opt-in diagnostic tolerance allows controlled A/B testing of 59.94/60 Hz sources.
    if (nowMs + leadToleranceMs < dueMs) {
      double missMs = dueMs - nowMs;
      earlySkipDeltaMs.Push(missMs);
      if (missMs <= 4.0) {
        earlyTightWindowSkips++;
      }
      pacingSkippedFrames++;
      return false;
    }
    // Advance slot cleanly past nowMs without drift accumulation or burst catch-up
    double elapsedSlots = std::floor((nowMs + leadToleranceMs - originMs) / periodMs);
    nextSlotIndex = static_cast<uint64_t>(std::max<double>(static_cast<double>(nextSlotIndex + 1), elapsedSlots + 1.0));
    emittedFrames++;
    lastEmittedMs = nowMs;
    return true;
  }

  // Computes a safe, non-busy wait duration (in ms) for capture APIs
  DWORD ComputeAcquireWaitMs(double nowMs, double endMs) const {
    double remEnd = std::max(0.0, endMs - nowMs);
    if (remEnd <= 1.0) return 1;
    if (!paced) {
      return static_cast<DWORD>(std::clamp(remEnd, 1.0, 25.0));
    }
    double dueMs = originMs + static_cast<double>(nextSlotIndex) * periodMs;
    double remSlot = dueMs - nowMs;
    if (remSlot <= 1.0) {
      // Slot is due now: short wait so we pick up the latest frame without spinning
      return static_cast<DWORD>(std::clamp(std::min(remEnd, 8.0), 1.0, 8.0));
    }
    return static_cast<DWORD>(std::clamp(std::min(remEnd, remSlot), 1.0, 20.0));
  }

  // Coherent sample timestamp & duration in 100ns Media Foundation units
  LONGLONG ComputePts100ns(double nowMs) const {
    double relMs = std::max(0.0, nowMs - originMs);
    return static_cast<LONGLONG>(std::llround(relMs * 10000.0));
  }

  LONGLONG ComputeDuration100ns(double prevEmitMs, double nowMs) const {
    const LONGLONG nominal = 10000000LL / std::max(1, targetFps);
    if (paced || prevEmitMs < 0.0) {
      return nominal;
    }
    double dtMs = std::clamp(nowMs - prevEmitMs, 1.0, 250.0);
    return static_cast<LONGLONG>(std::llround(dtMs * 10000.0));
  }
};

// ---------------------------------------------------------------------------
// Hardware / Adapter / Monitor / Window / Modular Encoder Discovery
// ---------------------------------------------------------------------------

struct AdapterInfo {
  int index = 0;
  std::string name;
  std::string vendor;
  UINT vendorId = 0;
  UINT deviceId = 0;
  LUID luid{};
  std::string luidStr;
  std::string driverVersion;
  uint64_t dedicatedVramMb = 0;
  bool isSoftware = false;
  ComPtr<IDXGIAdapter1> adapter;
};

struct MonitorInfo {
  int index = 0;
  int adapterIndex = 0;
  LUID adapterLuid{};
  std::string adapterLuidStr;
  std::string deviceName;
  HMONITOR hMonitor = nullptr;
  RECT rect{};
  int width = 0;
  int height = 0;
  int refreshHz = 60;
  bool isPrimary = false;
  ComPtr<IDXGIOutput> output;
};

struct WindowInfo {
  HWND hwnd = nullptr;
  DWORD pid = 0;
  std::string title;
  std::string processName;
  int width = 0;
  int height = 0;
  int clientWidth = 0;
  int clientHeight = 0;
  bool isMinimized = false;
  HMONITOR hMonitor = nullptr;
};

struct EncoderCapabilityEntry {
  std::string family;
  std::string codec;
  std::string name;
  std::string vendorHint;
  bool hardware = false;
  bool detected = false;
  bool available = false;
  bool initialized = false;
  bool tested = false;
  bool physicallyValidated = false;
  std::string entrypointStatus;
  std::string reason;
};

std::string QueryDriverVersion(IDXGIAdapter1* adapter) {
  LARGE_INTEGER ver{};
  if (SUCCEEDED(adapter->CheckInterfaceSupport(__uuidof(IDXGIDevice), &ver))) {
    uint16_t a = static_cast<uint16_t>((ver.QuadPart >> 48) & 0xFFFF);
    uint16_t b = static_cast<uint16_t>((ver.QuadPart >> 32) & 0xFFFF);
    uint16_t c = static_cast<uint16_t>((ver.QuadPart >> 16) & 0xFFFF);
    uint16_t d = static_cast<uint16_t>(ver.QuadPart & 0xFFFF);
    std::ostringstream oss;
    oss << a << "." << b << "." << c << "." << d;
    return oss.str();
  }
  return "";
}

void EnumerateAdaptersAndMonitors(std::vector<AdapterInfo>& adapters,
                                  std::vector<MonitorInfo>& monitors) {
  ComPtr<IDXGIFactory1> factory;
  if (FAILED(CreateDXGIFactory1(IID_PPV_ARGS(&factory)))) return;

  int monIdx = 0;
  for (UINT i = 0;; ++i) {
    ComPtr<IDXGIAdapter1> ad;
    if (factory->EnumAdapters1(i, &ad) == DXGI_ERROR_NOT_FOUND) break;
    DXGI_ADAPTER_DESC1 desc{};
    if (FAILED(ad->GetDesc1(&desc))) continue;

    AdapterInfo info{};
    info.index = static_cast<int>(adapters.size());
    info.name = WideToUtf8(desc.Description);
    info.vendorId = desc.VendorId;
    info.deviceId = desc.DeviceId;
    info.vendor = VendorFromId(desc.VendorId);
    info.luid = desc.AdapterLuid;
    info.luidStr = FormatLuid(desc.AdapterLuid);
    info.driverVersion = QueryDriverVersion(ad.Get());
    info.dedicatedVramMb = desc.DedicatedVideoMemory / (1024ULL * 1024ULL);
    info.isSoftware = (desc.Flags & DXGI_ADAPTER_FLAG_SOFTWARE) != 0;
    info.adapter = ad;
    int currentAdapterIdx = info.index;
    adapters.push_back(info);

    for (UINT o = 0;; ++o) {
      ComPtr<IDXGIOutput> out;
      if (ad->EnumOutputs(o, &out) == DXGI_ERROR_NOT_FOUND) break;
      DXGI_OUTPUT_DESC odesc{};
      if (FAILED(out->GetDesc(&odesc)) || !odesc.AttachedToDesktop) continue;
      MonitorInfo minfo{};
      minfo.index = monIdx++;
      minfo.adapterIndex = currentAdapterIdx;
      minfo.adapterLuid = desc.AdapterLuid;
      minfo.adapterLuidStr = info.luidStr;
      minfo.deviceName = WideToUtf8(odesc.DeviceName);
      minfo.hMonitor = odesc.Monitor;
      minfo.rect = odesc.DesktopCoordinates;
      minfo.width = odesc.DesktopCoordinates.right - odesc.DesktopCoordinates.left;
      minfo.height = odesc.DesktopCoordinates.bottom - odesc.DesktopCoordinates.top;
      minfo.output = out;

      DEVMODEW dm{};
      dm.dmSize = sizeof(dm);
      if (EnumDisplaySettingsExW(odesc.DeviceName, ENUM_CURRENT_SETTINGS, &dm, 0)) {
        if (dm.dmDisplayFrequency > 0) minfo.refreshHz = static_cast<int>(dm.dmDisplayFrequency);
      }
      MONITORINFO mi{};
      mi.cbSize = sizeof(mi);
      if (GetMonitorInfoW(odesc.Monitor, &mi)) {
        minfo.isPrimary = (mi.dwFlags & MONITORINFOF_PRIMARY) != 0;
      }
      monitors.push_back(minfo);
    }
  }
}

BOOL CALLBACK EnumWindowsProc(HWND hwnd, LPARAM lParam) {
  auto* list = reinterpret_cast<std::vector<WindowInfo>*>(lParam);
  if (!IsWindowVisible(hwnd)) return TRUE;

  DWORD cloaked = 0;
  if (SUCCEEDED(DwmGetWindowAttribute(hwnd, DWMWA_CLOAKED, &cloaked, sizeof(cloaked))) && cloaked != 0) {
    return TRUE;
  }

  int len = GetWindowTextLengthW(hwnd);
  if (len <= 0) return TRUE;
  std::wstring titleW(static_cast<size_t>(len) + 1, L'\0');
  GetWindowTextW(hwnd, titleW.data(), len + 1);
  titleW.resize(static_cast<size_t>(len));

  bool minimized = IsIconic(hwnd) != FALSE;
  RECT extRc{};
  bool hasExt = SUCCEEDED(DwmGetWindowAttribute(hwnd, DWMWA_EXTENDED_FRAME_BOUNDS, &extRc, sizeof(extRc)));
  RECT winRc{};
  if (!hasExt && !GetWindowRect(hwnd, &winRc)) return TRUE;
  RECT useRc = hasExt ? extRc : winRc;
  int w = useRc.right - useRc.left;
  int h = useRc.bottom - useRc.top;

  RECT cliRc{};
  int cw = 0, ch = 0;
  if (GetClientRect(hwnd, &cliRc)) {
    cw = cliRc.right - cliRc.left;
    ch = cliRc.bottom - cliRc.top;
  }
  if (!minimized && (w < 160 || h < 120)) return TRUE;

  DWORD pid = 0;
  GetWindowThreadProcessId(hwnd, &pid);
  std::string procName;
  HANDLE hProc = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid);
  if (hProc) {
    wchar_t pathBuf[MAX_PATH]{};
    DWORD sz = MAX_PATH;
    if (QueryFullProcessImageNameW(hProc, 0, pathBuf, &sz)) {
      std::wstring full(pathBuf, sz);
      size_t slash = full.find_last_of(L"\\/");
      procName = WideToUtf8(slash != std::wstring::npos ? full.substr(slash + 1) : full);
    }
    CloseHandle(hProc);
  }

  WindowInfo wi{};
  wi.hwnd = hwnd;
  wi.pid = pid;
  wi.title = WideToUtf8(titleW);
  wi.processName = procName;
  wi.width = w;
  wi.height = h;
  wi.clientWidth = cw;
  wi.clientHeight = ch;
  wi.isMinimized = minimized;
  wi.hMonitor = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST);
  list->push_back(wi);
  return TRUE;
}

std::vector<WindowInfo> EnumerateVisibleWindows() {
  std::vector<WindowInfo> out;
  EnumWindows(EnumWindowsProc, reinterpret_cast<LPARAM>(&out));
  return out;
}

bool IsDeprioritizedUtilityProcess(const std::string& procLower) {
  static const char* kUtil[] = {
      "powershell.exe", "pwsh.exe", "windowsterminal.exe", "cmd.exe",
      "explorer.exe", "code.exe", "chrome.exe", "msedge.exe", "firefox.exe",
      "notepad.exe", "conhost.exe", "black_engine_bench.exe"};
  for (const char* u : kUtil) {
    if (procLower == u) return true;
  }
  return false;
}

struct WindowMatchResult {
  const WindowInfo* window = nullptr;
  std::string strategy;
  int candidateCount = 0;
  std::string candidatesSummary;
};

WindowMatchResult MatchWindowStrict(const std::vector<WindowInfo>& wins,
                                    const std::string& hwndQuery,
                                    const std::string& windowQuery) {
  WindowMatchResult res{};
  // 1. Explicit --hwnd has absolute priority
  if (!hwndQuery.empty()) {
    std::string hLo = ToLowerAscii(hwndQuery);
    for (const auto& w : wins) {
      if (ToLowerAscii(FormatHwndHex(w.hwnd)) == hLo ||
          std::to_string(reinterpret_cast<uintptr_t>(w.hwnd)) == hwndQuery) {
        res.window = &w;
        res.strategy = "exact-hwnd";
        res.candidateCount = 1;
        return res;
      }
    }
    // Also allow targeting a valid live HWND even if not in filtered visible list
    return res;
  }

  if (windowQuery.empty()) return res;
  std::string qLo = ToLowerAscii(windowQuery);

  // 2. Check if user passed an HWND directly inside --window
  for (const auto& w : wins) {
    if (ToLowerAscii(FormatHwndHex(w.hwnd)) == qLo ||
        std::to_string(reinterpret_cast<uintptr_t>(w.hwnd)) == windowQuery) {
      res.window = &w;
      res.strategy = "exact-hwnd-via-window-arg";
      res.candidateCount = 1;
      return res;
    }
  }

  // 3. Exact full title match (case-insensitive)
  for (const auto& w : wins) {
    if (ToLowerAscii(w.title) == qLo) {
      res.window = &w;
      res.strategy = "exact-title";
      res.candidateCount = 1;
      return res;
    }
  }

  // 4. Exact process executable name match (with or without .exe)
  for (const auto& w : wins) {
    std::string pLo = ToLowerAscii(w.processName);
    std::string pStem = (pLo.size() > 4 && pLo.substr(pLo.size() - 4) == ".exe")
                            ? pLo.substr(0, pLo.size() - 4)
                            : pLo;
    if (!pLo.empty() && (pLo == qLo || pStem == qLo)) {
      res.window = &w;
      res.strategy = "exact-process";
      res.candidateCount = 1;
      return res;
    }
  }

  // 5. Ranked substring match: deprioritize terminals/browsers/editors, prefer non-minimized & largest client area
  struct Candidate {
    const WindowInfo* w;
    int score;
  };
  std::vector<Candidate> cands;
  for (const auto& w : wins) {
    std::string tLo = ToLowerAscii(w.title);
    std::string pLo = ToLowerAscii(w.processName);
    bool titleHit = tLo.find(qLo) != std::string::npos;
    bool procHit = pLo.find(qLo) != std::string::npos;
    if (!titleHit && !procHit) continue;
    int score = 0;
    if (procHit) score += 200;
    if (titleHit) score += 100;
    if (!w.isMinimized) score += 150;
    if (IsDeprioritizedUtilityProcess(pLo)) score -= 400;
    // Favor larger client surfaces (games usually >= 1280x720)
    int area = std::max(w.clientWidth * w.clientHeight, w.width * w.height);
    score += std::min(250, area / 10000);
    cands.push_back({&w, score});
  }

  res.candidateCount = static_cast<int>(cands.size());
  if (!cands.empty()) {
    std::sort(cands.begin(), cands.end(), [](const Candidate& a, const Candidate& b) {
      return a.score > b.score;
    });
    res.window = cands[0].w;
    res.strategy = "substring-ranked";
    std::ostringstream cs;
    size_t lim = std::min<size_t>(5, cands.size());
    for (size_t i = 0; i < lim; ++i) {
      if (i > 0) cs << "; ";
      cs << FormatHwndHex(cands[i].w->hwnd) << " [" << cands[i].w->processName << "] "
         << cands[i].w->title << " (" << cands[i].w->clientWidth << "x" << cands[i].w->clientHeight << ")";
    }
    res.candidatesSummary = cs.str();
  }
  return res;
}

struct DllProbeResult {
  bool dllFound = false;
  bool entrypointFound = false;
};

DllProbeResult ProbeSystemDllAndExport(const wchar_t* dllName, const char* exportName) {
  DllProbeResult r{};
  HMODULE mod = LoadLibraryExW(dllName, nullptr, LOAD_LIBRARY_SEARCH_SYSTEM32);
  if (mod) {
    r.dllFound = true;
    if (exportName && GetProcAddress(mod, exportName) != nullptr) {
      r.entrypointFound = true;
    }
    FreeLibrary(mod);
  }
  return r;
}

std::string InferVendorFromName(const std::string& name) {
  std::string lo = ToLowerAscii(name);
  if (lo.find("amd") != std::string::npos || lo.find("amf") != std::string::npos) return "amd";
  if (lo.find("nvidia") != std::string::npos || lo.find("nvenc") != std::string::npos) return "nvidia";
  if (lo.find("intel") != std::string::npos || lo.find("qsv") != std::string::npos) return "intel";
  return "generic";
}

std::vector<EncoderCapabilityEntry> ProbeEncoders(const std::string& activeEncoderName,
                                                  bool activeEncoderInitialized,
                                                  bool activeEncoderTested) {
  std::vector<EncoderCapabilityEntry> entries;

  auto enumMft = [&](const GUID& subtype, const std::string& codecName, UINT32 flags, bool hw) {
    MFT_REGISTER_TYPE_INFO outType{};
    outType.guidMajorType = MFMediaType_Video;
    outType.guidSubtype = subtype;
    IMFActivate** activates = nullptr;
    UINT32 count = 0;
    HRESULT hr = MFTEnumEx(MFT_CATEGORY_VIDEO_ENCODER, flags, nullptr, &outType, &activates, &count);
    if (SUCCEEDED(hr) && count > 0) {
      for (UINT32 i = 0; i < count; ++i) {
        wchar_t* friendly = nullptr;
        UINT32 len = 0;
        std::string name = hw ? "Media Foundation Hardware MFT" : "Media Foundation Software MFT";
        if (SUCCEEDED(activates[i]->GetAllocatedString(MFT_FRIENDLY_NAME_Attribute, &friendly, &len)) && friendly) {
          name = WideToUtf8(friendly);
          CoTaskMemFree(friendly);
        }
        std::string vendor = InferVendorFromName(name);
        bool isActive = (!activeEncoderName.empty() && name == activeEncoderName);
        bool validatedRef = (hw && codecName == "h264" && vendor == "amd");
        EncoderCapabilityEntry e{};
        e.family = hw ? "mf-hardware" : "mf-software";
        e.codec = codecName;
        e.name = name;
        e.vendorHint = vendor;
        e.hardware = hw;
        e.detected = true;
        e.available = true;
        e.initialized = isActive && activeEncoderInitialized;
        e.tested = isActive && activeEncoderTested;
        e.physicallyValidated = validatedRef;
        e.entrypointStatus = "IMFActivate-MFT";
        e.reason = validatedRef
                       ? "Caminho de referencia AMD validado fisicamente na Etapa 2 (RX 7600)."
                       : (hw ? "MFT hardware registrado; validacao fisica depende de execucao no adaptador alvo."
                             : "Fallback CPU Media Foundation registrado.");
        entries.push_back(e);
        activates[i]->Release();
      }
      CoTaskMemFree(activates);
    } else {
      EncoderCapabilityEntry e{};
      e.family = hw ? "mf-hardware" : "mf-software";
      e.codec = codecName;
      e.name = hw ? "Media Foundation Hardware MFT" : "Media Foundation Software MFT";
      e.vendorHint = "none";
      e.hardware = hw;
      e.detected = false;
      e.available = false;
      e.entrypointStatus = "not-found";
      e.reason = "Nenhum MFT registrado para " + codecName + " (hr=" + FormatHr(hr) + ").";
      entries.push_back(e);
    }
  };

  enumMft(MFVideoFormat_H264, "h264", MFT_ENUM_FLAG_HARDWARE | MFT_ENUM_FLAG_SORTANDFILTER, true);
  enumMft(MFVideoFormat_HEVC, "hevc", MFT_ENUM_FLAG_HARDWARE | MFT_ENUM_FLAG_SORTANDFILTER, true);
  enumMft(MFVideoFormat_H264, "h264", MFT_ENUM_FLAG_SYNCMFT | MFT_ENUM_FLAG_ASYNCMFT | MFT_ENUM_FLAG_SORTANDFILTER, false);

  auto addDirectVendor = [&](const char* family, const char* name, const char* vendor,
                             const wchar_t* dll, const char* exportSym, const wchar_t* altDll, const char* altSym) {
    DllProbeResult pr = ProbeSystemDllAndExport(dll, exportSym);
    if (!pr.dllFound && altDll) {
      pr = ProbeSystemDllAndExport(altDll, altSym);
    }
    EncoderCapabilityEntry e{};
    e.family = family;
    e.codec = "h264/hevc";
    e.name = name;
    e.vendorHint = vendor;
    e.hardware = true;
    e.detected = pr.dllFound;
    e.available = pr.dllFound && pr.entrypointFound;
    e.initialized = false;
    e.tested = false;
    e.physicallyValidated = false;
    e.entrypointStatus = pr.entrypointFound ? "export-found" : (pr.dllFound ? "dll-without-export" : "absent");
    e.reason = pr.entrypointFound
                   ? "Runtime nativo presente com simbolo exportado; integracao SDK direta opcional mantida separada (caminho MF hardware ativo preserva estabilidade sem SDK proprietario)."
                   : "Runtime/DLL do fabricante nao encontrada no sistema.";
    entries.push_back(e);
  };

  addDirectVendor("amd-amf", "AMD AMF Direct Runtime (amfrt64.dll)", "amd",
                  L"amfrt64.dll", "AMFInit", nullptr, nullptr);
  addDirectVendor("nvidia-nvenc", "NVIDIA NVENC Direct Runtime (nvEncodeAPI64.dll)", "nvidia",
                  L"nvEncodeAPI64.dll", "NvEncodeAPICreateInstance", nullptr, nullptr);
  addDirectVendor("intel-qsv", "Intel oneVPL / Quick Sync Runtime", "intel",
                  L"libvpl.dll", "MFXLoad", L"libmfx64-1.dll", "MFXInit");

  return entries;
}

// ---------------------------------------------------------------------------
// H.264 Annex-B Bitstream Parser + Optional Decode Integrity Validator (Section 6)
// ---------------------------------------------------------------------------

struct BitReader {
  const uint8_t* data = nullptr;
  size_t size = 0;
  size_t bitPos = 0;

  uint32_t ReadBits(int n) {
    uint32_t v = 0;
    for (int i = 0; i < n; ++i) {
      if (bitPos >= size * 8) return v;
      size_t byteIdx = bitPos / 8;
      int bitIdx = 7 - static_cast<int>(bitPos % 8);
      v = (v << 1) | ((data[byteIdx] >> bitIdx) & 1U);
      bitPos++;
    }
    return v;
  }

  uint32_t ReadUE() {
    int zeros = 0;
    while (bitPos < size * 8 && ReadBits(1) == 0 && zeros < 31) {
      zeros++;
    }
    if (zeros == 0) return 0;
    uint32_t suffix = ReadBits(zeros);
    return ((1U << zeros) - 1U) + suffix;
  }

  int32_t ReadSE() {
    uint32_t u = ReadUE();
    return (u & 1U) ? static_cast<int32_t>((u + 1U) / 2U)
                    : -static_cast<int32_t>(u / 2U);
  }
};

std::vector<uint8_t> StripEmulationPreventionBytes(const uint8_t* nal, size_t len) {
  std::vector<uint8_t> rbsp;
  rbsp.reserve(len);
  for (size_t i = 0; i < len; ++i) {
    if (i + 2 < len && nal[i] == 0x00 && nal[i + 1] == 0x00 && nal[i + 2] == 0x03) {
      rbsp.push_back(0x00);
      rbsp.push_back(0x00);
      i += 2;
    } else {
      rbsp.push_back(nal[i]);
    }
  }
  return rbsp;
}

bool ParseH264SpsDimensions(const uint8_t* nalData, size_t nalLen, int& outW, int& outH) {
  if (!nalData || nalLen < 4) return false;
  // nalData[0] is NAL header (type 7)
  std::vector<uint8_t> rbsp = StripEmulationPreventionBytes(nalData + 1, nalLen - 1);
  if (rbsp.size() < 3) return false;
  BitReader br{rbsp.data(), rbsp.size(), 0};
  uint32_t profileIdc = br.ReadBits(8);
  br.ReadBits(8);  // constraint flags
  br.ReadBits(8);  // level_idc
  br.ReadUE();     // seq_parameter_set_id

  uint32_t chromaFormatIdc = 1;
  if (profileIdc == 100 || profileIdc == 110 || profileIdc == 122 ||
      profileIdc == 244 || profileIdc == 44 || profileIdc == 83 ||
      profileIdc == 86 || profileIdc == 118 || profileIdc == 128) {
    chromaFormatIdc = br.ReadUE();
    if (chromaFormatIdc == 3) br.ReadBits(1);  // separate_colour_plane_flag
    br.ReadUE();  // bit_depth_luma_minus8
    br.ReadUE();  // bit_depth_chroma_minus8
    br.ReadBits(1);  // qpprime_y_zero_transform_bypass_flag
    if (br.ReadBits(1)) {  // seq_scaling_matrix_present_flag
      int count = (chromaFormatIdc != 3) ? 8 : 12;
      for (int i = 0; i < count; ++i) {
        if (br.ReadBits(1)) {
          int listSize = (i < 6) ? 16 : 64;
          int lastScale = 8, nextScale = 8;
          for (int j = 0; j < listSize; ++j) {
            if (nextScale != 0) {
              int delta = br.ReadSE();
              nextScale = (lastScale + delta + 256) % 256;
            }
            lastScale = (nextScale == 0) ? lastScale : nextScale;
          }
        }
      }
    }
  }
  br.ReadUE();  // log2_max_frame_num_minus4
  uint32_t pocType = br.ReadUE();
  if (pocType == 0) {
    br.ReadUE();
  } else if (pocType == 1) {
    br.ReadBits(1);
    br.ReadSE();
    br.ReadSE();
    uint32_t numRef = br.ReadUE();
    for (uint32_t i = 0; i < numRef && i < 256; ++i) br.ReadSE();
  }
  br.ReadUE();  // max_num_ref_frames
  br.ReadBits(1);  // gaps_in_frame_num_value_allowed_flag
  uint32_t picWidthInMbsMinus1 = br.ReadUE();
  uint32_t picHeightInMapUnitsMinus1 = br.ReadUE();
  uint32_t frameMbsOnlyFlag = br.ReadBits(1);
  if (!frameMbsOnlyFlag) br.ReadBits(1);  // mb_adaptive_frame_field_flag
  br.ReadBits(1);  // direct_8x8_inference_flag

  uint32_t cropLeft = 0, cropRight = 0, cropTop = 0, cropBottom = 0;
  if (br.ReadBits(1)) {  // frame_cropping_flag
    cropLeft = br.ReadUE();
    cropRight = br.ReadUE();
    cropTop = br.ReadUE();
    cropBottom = br.ReadUE();
  }

  uint32_t cropUnitX = (chromaFormatIdc == 0) ? 1 : (chromaFormatIdc == 3 ? 1 : 2);
  uint32_t cropUnitY = (chromaFormatIdc == 0) ? (2 - frameMbsOnlyFlag)
                                              : ((chromaFormatIdc == 1 ? 2 : 1) * (2 - frameMbsOnlyFlag));
  int w = static_cast<int>((picWidthInMbsMinus1 + 1) * 16 - (cropLeft + cropRight) * cropUnitX);
  int h = static_cast<int>((2 - frameMbsOnlyFlag) * (picHeightInMapUnitsMinus1 + 1) * 16 -
                           (cropTop + cropBottom) * cropUnitY);
  if (w >= 64 && h >= 64 && w <= 8192 && h <= 4608) {
    outW = w;
    outH = h;
    return true;
  }
  return false;
}

struct BitstreamIntegrityValidator {
  bool enabled = false;
  bool decodeEnabled = false;
  bool expectSyntheticBarcode = false;
  int expectedWidth = 0;
  int expectedHeight = 0;

  uint64_t inspectedSamples = 0;
  uint64_t validAccessUnits = 0;
  uint64_t spsCount = 0;
  uint64_t ppsCount = 0;
  uint64_t idrCount = 0;
  uint64_t nonIdrSliceCount = 0;
  uint64_t seiCount = 0;
  uint64_t audCount = 0;
  uint64_t corruptSamples = 0;
  uint64_t outOfOrderPtsCount = 0;
  uint64_t duplicatePtsCount = 0;
  uint64_t negativePtsCount = 0;
  bool firstSampleHadSpsPpsIdr = false;
  bool spsResolutionParsed = false;
  int spsWidth = 0;
  int spsHeight = 0;
  LONGLONG lastPts = -1;

  // Optional local H.264 Annex-B file dump (strictly opt-in)
  std::ofstream dumpFile;
  bool dumpingToFile = false;

  // Optional Windows MF H.264 Software Decoder verification
  ComPtr<IMFTransform> decoderMft;
  bool decoderReady = false;
  std::string decoderStatus = "disabled";
  uint64_t decodedFrames = 0;
  uint64_t blankOrFlatFrames = 0;
  uint64_t barcodeMatchedFrames = 0;
  uint64_t barcodeMismatches = 0;
  int lastDecodedBarcode = -1;
  uint64_t maxDecodeFramesToCheck = 120;

  void Init(bool validateBitstream, bool validateDecode, bool syntheticSource,
            int expW, int expH, const std::string& dumpPath) {
    enabled = validateBitstream || validateDecode || !dumpPath.empty();
    decodeEnabled = validateDecode;
    expectSyntheticBarcode = syntheticSource;
    expectedWidth = expW;
    expectedHeight = expH;

    if (!dumpPath.empty()) {
      dumpFile.open(dumpPath, std::ios::binary | std::ios::trunc);
      dumpingToFile = dumpFile.is_open();
    }

    if (decodeEnabled) {
      InitDecoderMft();
    }
  }

  void InitDecoderMft() {
    MFT_REGISTER_TYPE_INFO inInfo{MFMediaType_Video, MFVideoFormat_H264};
    IMFActivate** acts = nullptr;
    UINT32 cnt = 0;
    HRESULT hr = MFTEnumEx(MFT_CATEGORY_VIDEO_DECODER,
                           MFT_ENUM_FLAG_SYNCMFT | MFT_ENUM_FLAG_SORTANDFILTER,
                           &inInfo, nullptr, &acts, &cnt);
    if (FAILED(hr) || cnt == 0) {
      decoderStatus = "decoder-mft-unavailable (" + FormatHr(hr) + ")";
      return;
    }
    hr = acts[0]->ActivateObject(IID_PPV_ARGS(&decoderMft));
    for (UINT32 i = 0; i < cnt; ++i) acts[i]->Release();
    CoTaskMemFree(acts);
    if (FAILED(hr) || !decoderMft) {
      decoderStatus = "decoder-activate-failed (" + FormatHr(hr) + ")";
      return;
    }
    ComPtr<IMFMediaType> inMt;
    MFCreateMediaType(&inMt);
    inMt->SetGUID(MF_MT_MAJOR_TYPE, MFMediaType_Video);
    inMt->SetGUID(MF_MT_SUBTYPE, MFVideoFormat_H264);
    MFSetAttributeSize(inMt.Get(), MF_MT_FRAME_SIZE,
                       static_cast<UINT32>(expectedWidth),
                       static_cast<UINT32>(expectedHeight));
    if (FAILED(decoderMft->SetInputType(0, inMt.Get(), 0))) {
      decoderStatus = "decoder-set-input-failed";
      decoderMft.Reset();
      return;
    }
    for (DWORD idx = 0;; ++idx) {
      ComPtr<IMFMediaType> outMt;
      if (FAILED(decoderMft->GetOutputAvailableType(0, idx, &outMt))) break;
      GUID sub{};
      if (SUCCEEDED(outMt->GetGUID(MF_MT_SUBTYPE, &sub)) && sub == MFVideoFormat_NV12) {
        if (SUCCEEDED(decoderMft->SetOutputType(0, outMt.Get(), 0))) {
          decoderReady = true;
          decoderStatus = "active";
          break;
        }
      }
    }
    if (!decoderReady) {
      decoderStatus = "decoder-nv12-output-not-found";
      decoderMft.Reset();
    } else {
      decoderMft->ProcessMessage(MFT_MESSAGE_NOTIFY_BEGIN_STREAMING, 0);
      decoderMft->ProcessMessage(MFT_MESSAGE_NOTIFY_START_OF_STREAM, 0);
    }
  }

  void FeedAndCheckDecoder(const uint8_t* data, size_t len, LONGLONG pts) {
    if (!decoderReady || !decoderMft || decodedFrames >= maxDecodeFramesToCheck) return;
    ComPtr<IMFSample> inSample;
    ComPtr<IMFMediaBuffer> inBuf;
    if (FAILED(MFCreateSample(&inSample)) || FAILED(MFCreateMemoryBuffer(static_cast<DWORD>(len), &inBuf))) {
      return;
    }
    BYTE* dst = nullptr;
    if (SUCCEEDED(inBuf->Lock(&dst, nullptr, nullptr))) {
      std::memcpy(dst, data, len);
      inBuf->Unlock();
      inBuf->SetCurrentLength(static_cast<DWORD>(len));
    }
    inSample->AddBuffer(inBuf.Get());
    inSample->SetSampleTime(pts);

    HRESULT hr = decoderMft->ProcessInput(0, inSample.Get(), 0);
    if (FAILED(hr) && hr != MF_E_NOTACCEPTING) return;

    for (int iter = 0; iter < 4 && decodedFrames < maxDecodeFramesToCheck; ++iter) {
      MFT_OUTPUT_STREAM_INFO osi{};
      decoderMft->GetOutputStreamInfo(0, &osi);
      MFT_OUTPUT_DATA_BUFFER odb{};
      ComPtr<IMFSample> outSample;
      bool mftProvides = (osi.dwFlags & (MFT_OUTPUT_STREAM_PROVIDES_SAMPLES |
                                         MFT_OUTPUT_STREAM_CAN_PROVIDE_SAMPLES)) != 0;
      if (!mftProvides) {
        MFCreateSample(&outSample);
        ComPtr<IMFMediaBuffer> outBuf;
        DWORD sz = std::max<DWORD>(osi.cbSize, static_cast<DWORD>(expectedWidth * expectedHeight * 3 / 2));
        MFCreateMemoryBuffer(sz, &outBuf);
        outSample->AddBuffer(outBuf.Get());
        odb.pSample = outSample.Get();
      }
      DWORD status = 0;
      HRESULT ohr = decoderMft->ProcessOutput(0, 1, &odb, &status);
      if (ohr == MF_E_TRANSFORM_STREAM_CHANGE) {
        for (DWORD idx = 0;; ++idx) {
          ComPtr<IMFMediaType> mt;
          if (FAILED(decoderMft->GetOutputAvailableType(0, idx, &mt))) break;
          GUID sub{};
          if (SUCCEEDED(mt->GetGUID(MF_MT_SUBTYPE, &sub)) && sub == MFVideoFormat_NV12) {
            decoderMft->SetOutputType(0, mt.Get(), 0);
            break;
          }
        }
        continue;
      }
      if (FAILED(ohr) || !odb.pSample) break;

      ComPtr<IMFMediaBuffer> buf;
      if (SUCCEEDED(odb.pSample->ConvertToContiguousBuffer(&buf)) && buf) {
        BYTE* yData = nullptr;
        DWORD curLen = 0;
        if (SUCCEEDED(buf->Lock(&yData, nullptr, &curLen)) && yData &&
            curLen >= static_cast<DWORD>(expectedWidth * expectedHeight)) {
          decodedFrames++;
          // Check luma variance across frame center to detect blank/corrupt output
          uint8_t minY = 255, maxY = 0;
          int stride = expectedWidth;
          for (int y = 32; y < expectedHeight; y += 16) {
            for (int x = 0; x < expectedWidth; x += 32) {
              uint8_t v = yData[y * stride + x];
              if (v < minY) minY = v;
              if (v > maxY) maxY = v;
            }
          }
          if ((maxY - minY) < 8) {
            blankOrFlatFrames++;
          }
          // Verify synthetic 8-bit frame sequence barcode in top 16 rows
          if (expectSyntheticBarcode && expectedWidth >= 256) {
            int decodedCode = 0;
            int blockW = 32;
            for (int bit = 0; bit < 8; ++bit) {
              int sum = 0, cnt = 0;
              for (int y = 4; y < 12; ++y) {
                for (int x = bit * blockW + 8; x < bit * blockW + 24; ++x) {
                  sum += yData[y * stride + x];
                  cnt++;
                }
              }
              int avg = cnt > 0 ? (sum / cnt) : 0;
              if (avg > 128) decodedCode |= (1 << bit);
            }
            if (lastDecodedBarcode >= 0) {
              int expectedNext = (lastDecodedBarcode + 1) & 0xFF;
              if (decodedCode == expectedNext) {
                barcodeMatchedFrames++;
              } else {
                barcodeMismatches++;
              }
            } else {
              barcodeMatchedFrames++;
            }
            lastDecodedBarcode = decodedCode;
          }
          buf->Unlock();
        }
      }
      if (mftProvides && odb.pSample) odb.pSample->Release();
      if (odb.pEvents) odb.pEvents->Release();
    }
  }

  void InspectSample(IMFSample* sample) {
    if (!enabled || !sample) return;
    inspectedSamples++;

    LONGLONG pts = 0;
    if (SUCCEEDED(sample->GetSampleTime(&pts))) {
      if (pts < 0) negativePtsCount++;
      if (lastPts >= 0) {
        if (pts < lastPts) outOfOrderPtsCount++;
        else if (pts == lastPts) duplicatePtsCount++;
      }
      lastPts = pts;
    }

    ComPtr<IMFMediaBuffer> buf;
    if (FAILED(sample->ConvertToContiguousBuffer(&buf)) || !buf) {
      corruptSamples++;
      return;
    }
    BYTE* ptr = nullptr;
    DWORD len = 0;
    if (FAILED(buf->Lock(&ptr, nullptr, &len)) || !ptr || len < 4) {
      corruptSamples++;
      if (ptr) buf->Unlock();
      return;
    }

    if (dumpingToFile) {
      dumpFile.write(reinterpret_cast<const char*>(ptr), static_cast<std::streamsize>(len));
    }

    // Parse Annex-B NAL units
    bool hasSps = false, hasPps = false, hasIdr = false, hasVcl = false;
    size_t i = 0;
    auto findStartCode = [&](size_t from, size_t& scPos, size_t& scLen) -> bool {
      for (size_t p = from; p + 3 < len; ++p) {
        if (ptr[p] == 0x00 && ptr[p + 1] == 0x00) {
          if (ptr[p + 2] == 0x01) {
            scPos = p;
            scLen = 3;
            return true;
          }
          if (p + 3 < len && ptr[p + 2] == 0x00 && ptr[p + 3] == 0x01) {
            scPos = p;
            scLen = 4;
            return true;
          }
        }
      }
      return false;
    };

    size_t scPos = 0, scLen = 0;
    bool foundAny = findStartCode(0, scPos, scLen);
    if (!foundAny) {
      corruptSamples++;
    } else {
      i = scPos + scLen;
      while (i < len) {
        size_t nextPos = len, nextLen = 0;
        if (!findStartCode(i, nextPos, nextLen)) {
          nextPos = len;
        }
        size_t nalSize = nextPos - i;
        if (nalSize > 0) {
          uint8_t nalType = ptr[i] & 0x1F;
          switch (nalType) {
            case 7:
              spsCount++;
              hasSps = true;
              if (!spsResolutionParsed) {
                if (ParseH264SpsDimensions(ptr + i, nalSize, spsWidth, spsHeight)) {
                  spsResolutionParsed = true;
                }
              }
              break;
            case 8: ppsCount++; hasPps = true; break;
            case 5: idrCount++; hasIdr = true; hasVcl = true; break;
            case 1: nonIdrSliceCount++; hasVcl = true; break;
            case 6: seiCount++; break;
            case 9: audCount++; break;
            default: break;
          }
        }
        if (nextPos >= len) break;
        i = nextPos + nextLen;
      }
    }

    if (hasVcl) validAccessUnits++;
    if (inspectedSamples == 1 && hasSps && hasPps && hasIdr) {
      firstSampleHadSpsPpsIdr = true;
    }
    if (decodeEnabled && foundAny) {
      FeedAndCheckDecoder(ptr, len, pts);
    }

    buf->Unlock();
  }

  void Close() {
    if (dumpingToFile) {
      dumpFile.flush();
      dumpFile.close();
      dumpingToFile = false;
    }
    if (decoderMft) {
      decoderMft->ProcessMessage(MFT_MESSAGE_NOTIFY_END_OF_STREAM, 0);
      decoderMft.Reset();
    }
  }

  std::string ToJson() const {
    if (!enabled) return "null";
    bool resolutionOk = spsResolutionParsed &&
                        (expectedWidth <= 0 || (spsWidth == expectedWidth && spsHeight == expectedHeight));
    bool passed = (inspectedSamples > 0 &&
                   validAccessUnits > 0 &&
                   spsCount > 0 && ppsCount > 0 && idrCount > 0 &&
                   corruptSamples == 0 &&
                   outOfOrderPtsCount == 0 &&
                   negativePtsCount == 0 &&
                   resolutionOk &&
                   (!decodeEnabled || (decodedFrames > 0 && blankOrFlatFrames == 0 && barcodeMismatches == 0)));
    std::ostringstream oss;
    oss << "{\"enabled\":true"
        << ",\"passed\":" << (passed ? "true" : "false")
        << ",\"inspectedSamples\":" << inspectedSamples
        << ",\"validAccessUnits\":" << validAccessUnits
        << ",\"spsCount\":" << spsCount
        << ",\"ppsCount\":" << ppsCount
        << ",\"idrCount\":" << idrCount
        << ",\"nonIdrSliceCount\":" << nonIdrSliceCount
        << ",\"seiCount\":" << seiCount
        << ",\"audCount\":" << audCount
        << ",\"firstSampleHadSpsPpsIdr\":" << (firstSampleHadSpsPpsIdr ? "true" : "false")
        << ",\"spsResolutionParsed\":" << (spsResolutionParsed ? "true" : "false")
        << ",\"spsWidth\":" << spsWidth
        << ",\"spsHeight\":" << spsHeight
        << ",\"resolutionMatchesRequested\":" << (resolutionOk ? "true" : "false")
        << ",\"corruptSamples\":" << corruptSamples
        << ",\"outOfOrderPtsCount\":" << outOfOrderPtsCount
        << ",\"duplicatePtsCount\":" << duplicatePtsCount
        << ",\"negativePtsCount\":" << negativePtsCount
        << ",\"decodeValidation\":{\"enabled\":" << (decodeEnabled ? "true" : "false")
        << ",\"status\":\"" << JsonEscape(decoderStatus) << "\""
        << ",\"decodedFrames\":" << decodedFrames
        << ",\"blankOrFlatFrames\":" << blankOrFlatFrames
        << ",\"syntheticBarcodeChecked\":" << (expectSyntheticBarcode && decodeEnabled ? "true" : "false")
        << ",\"barcodeMatchedFrames\":" << barcodeMatchedFrames
        << ",\"barcodeMismatches\":" << barcodeMismatches << "}"
        << "}";
    return oss.str();
  }
};

// ---------------------------------------------------------------------------
// Safe NV12 Surface Pool with Explicit Ownership & Tracked-Sample Release (Section 5)
// ---------------------------------------------------------------------------

struct Nv12SurfacePool {
  static constexpr int kPoolSize = 6;
  static constexpr int kMaxInFlight = 4;

  enum class SlotState { kFree = 0, kInConvert = 1, kInEncoder = 2 };

  struct Slot {
    ComPtr<ID3D11Texture2D> texture;
    ComPtr<ID3D11VideoProcessorOutputView> outputView;
    SlotState state = SlotState::kFree;
    uint64_t leaseSeq = 0;
  };

  mutable std::mutex mtx;
  std::condition_variable freeCv;
  Slot slots[kPoolSize];
  int activeLeased = 0;
  int peakLeased = 0;
  uint64_t totalAcquires = 0;
  uint64_t trackedReleases = 0;
  uint64_t backpressureWaits = 0;
  uint64_t backpressureExhausted = 0;
  uint64_t textureAllocations = 0;

  HRESULT Init(ID3D11Device* device, ID3D11VideoDevice* videoDevice,
               ID3D11VideoProcessorEnumerator* vpEnum,
               UINT width, UINT height, std::string& errOut) {
    D3D11_TEXTURE2D_DESC nvDesc{};
    nvDesc.Width = width;
    nvDesc.Height = height;
    nvDesc.MipLevels = 1;
    nvDesc.ArraySize = 1;
    nvDesc.Format = DXGI_FORMAT_NV12;
    nvDesc.SampleDesc.Count = 1;
    nvDesc.Usage = D3D11_USAGE_DEFAULT;
    nvDesc.BindFlags = D3D11_BIND_RENDER_TARGET | D3D11_BIND_SHADER_RESOURCE;

    for (int i = 0; i < kPoolSize; ++i) {
      HRESULT hr = device->CreateTexture2D(&nvDesc, nullptr, &slots[i].texture);
      if (FAILED(hr)) {
        errOut = "Falha ao criar pool NV12 seguro em VRAM (" + FormatHr(hr) + ")";
        return hr;
      }
      textureAllocations++;
      D3D11_VIDEO_PROCESSOR_OUTPUT_VIEW_DESC ovDesc{};
      ovDesc.ViewDimension = D3D11_VPOV_DIMENSION_TEXTURE2D;
      ovDesc.Texture2D.MipSlice = 0;
      hr = videoDevice->CreateVideoProcessorOutputView(
          slots[i].texture.Get(), vpEnum, &ovDesc, &slots[i].outputView);
      if (FAILED(hr)) {
        errOut = "CreateVideoProcessorOutputView falhou (" + FormatHr(hr) + ")";
        return hr;
      }
      slots[i].state = SlotState::kFree;
      slots[i].leaseSeq = 0;
    }
    return S_OK;
  }

  int TryAcquireUnlocked(uint64_t seq) {
    if (activeLeased >= kMaxInFlight) return -1;
    for (int i = 0; i < kPoolSize; ++i) {
      if (slots[i].state == SlotState::kFree) {
        slots[i].state = SlotState::kInConvert;
        slots[i].leaseSeq = seq;
        activeLeased++;
        totalAcquires++;
        if (activeLeased > peakLeased) peakLeased = activeLeased;
        return i;
      }
    }
    return -1;
  }

  int TryAcquireForConvert(uint64_t seq) {
    std::lock_guard<std::mutex> lk(mtx);
    int idx = TryAcquireUnlocked(seq);
    if (idx < 0) backpressureWaits++;
    return idx;
  }

  // Event-driven wait for a free NV12 slot (zero Sleep(1) polling!)
  int WaitAcquireForConvert(uint64_t seq, int timeoutMs) {
    std::unique_lock<std::mutex> lk(mtx);
    int idx = TryAcquireUnlocked(seq);
    if (idx >= 0) return idx;
    backpressureWaits++;
    if (timeoutMs <= 0) return -1;
    freeCv.wait_for(lk, std::chrono::milliseconds(timeoutMs), [&]() {
      idx = TryAcquireUnlocked(seq);
      return idx >= 0;
    });
    return idx;
  }

  void MarkInEncoder(int idx) {
    std::lock_guard<std::mutex> lk(mtx);
    if (idx >= 0 && idx < kPoolSize && slots[idx].state == SlotState::kInConvert) {
      slots[idx].state = SlotState::kInEncoder;
    }
  }

  void ReleaseSlot(int idx, bool fromTrackedCallback) {
    bool released = false;
    {
      std::lock_guard<std::mutex> lk(mtx);
      if (idx >= 0 && idx < kPoolSize && slots[idx].state != SlotState::kFree) {
        slots[idx].state = SlotState::kFree;
        slots[idx].leaseSeq = 0;
        if (activeLeased > 0) activeLeased--;
        if (fromTrackedCallback) trackedReleases++;
        released = true;
      }
    }
    if (released) {
      freeCv.notify_one();
    }
  }

  void ResetAll() {
    {
      std::lock_guard<std::mutex> lk(mtx);
      for (int i = 0; i < kPoolSize; ++i) {
        slots[i].outputView.Reset();
        slots[i].texture.Reset();
        slots[i].state = SlotState::kFree;
        slots[i].leaseSeq = 0;
      }
      activeLeased = 0;
    }
    freeCv.notify_all();
  }
};

class TrackedSurfaceReleaseCallback
    : public Microsoft::WRL::RuntimeClass<
          Microsoft::WRL::RuntimeClassFlags<Microsoft::WRL::ClassicCom>,
          IMFAsyncCallback> {
 public:
  TrackedSurfaceReleaseCallback(Nv12SurfacePool* pool, int slotIndex)
      : pool_(pool), slotIndex_(slotIndex) {}

  IFACEMETHODIMP GetParameters(DWORD* pdwFlags, DWORD* pdwQueue) override {
    if (pdwFlags) *pdwFlags = 0;
    if (pdwQueue) *pdwQueue = MFASYNC_CALLBACK_QUEUE_MULTITHREADED;
    return S_OK;
  }

  IFACEMETHODIMP Invoke(IMFAsyncResult*) override {
    if (pool_) {
      pool_->ReleaseSlot(slotIndex_, true);
    }
    return S_OK;
  }

 private:
  Nv12SurfacePool* pool_ = nullptr;
  int slotIndex_ = -1;
};

// ---------------------------------------------------------------------------
// D3D11 GPU VideoProcessor (BGRA -> NV12) with InputView Cache & Safe Pool
// ---------------------------------------------------------------------------

struct GpuVideoConverter {
  ComPtr<ID3D11Device> device;
  ComPtr<ID3D11DeviceContext> context;
  ComPtr<ID3D11VideoDevice> videoDevice;
  ComPtr<ID3D11VideoContext> videoContext;
  ComPtr<ID3D11VideoProcessorEnumerator> vpEnum;
  ComPtr<ID3D11VideoProcessor> vp;

  UINT srcWidth = 0;
  UINT srcHeight = 0;
  UINT dstWidth = 0;
  UINT dstHeight = 0;

  Nv12SurfacePool pool;
  // Cache input views by ID3D11Texture2D* pointer to avoid 34,000+ per-frame COM allocations
  std::unordered_map<ID3D11Texture2D*, ComPtr<ID3D11VideoProcessorInputView>> inputViewCache;

  static constexpr int kQuerySlots = 4;
  ComPtr<ID3D11Query> disjointQueries[kQuerySlots];
  ComPtr<ID3D11Query> startQueries[kQuerySlots];
  ComPtr<ID3D11Query> endQueries[kQuerySlots];
  bool queryInFlight[kQuerySlots] = {};
  int queryCursor = 0;

  BoundedMetricSeries gpuConvertMs;
  BoundedMetricSeries cpuSubmitMs;
  uint64_t convertedFrames = 0;
  uint64_t conversionErrors = 0;
  HRESULT lastConversionHr = S_OK;

  HRESULT Init(ID3D11Device* dev, ID3D11DeviceContext* ctx,
               UINT inW, UINT inH, UINT outW, UINT outH, std::string& errOut) {
    Reset();
    device = dev;
    context = ctx;
    srcWidth = inW;
    srcHeight = inH;
    dstWidth = outW;
    dstHeight = outH;

    HRESULT hr = device.As(&videoDevice);
    if (FAILED(hr)) {
      errOut = "ID3D11VideoDevice indisponivel no adaptador (" + FormatHr(hr) + ")";
      return hr;
    }
    hr = context.As(&videoContext);
    if (FAILED(hr)) {
      errOut = "ID3D11VideoContext indisponivel (" + FormatHr(hr) + ")";
      return hr;
    }

    D3D11_VIDEO_PROCESSOR_CONTENT_DESC contentDesc{};
    contentDesc.InputFrameFormat = D3D11_VIDEO_FRAME_FORMAT_PROGRESSIVE;
    contentDesc.InputWidth = inW;
    contentDesc.InputHeight = inH;
    contentDesc.OutputWidth = outW;
    contentDesc.OutputHeight = outH;
    contentDesc.Usage = D3D11_VIDEO_USAGE_PLAYBACK_NORMAL;

    hr = videoDevice->CreateVideoProcessorEnumerator(&contentDesc, &vpEnum);
    if (FAILED(hr)) {
      errOut = "CreateVideoProcessorEnumerator falhou (" + FormatHr(hr) + ")";
      return hr;
    }
    hr = videoDevice->CreateVideoProcessor(vpEnum.Get(), 0, &vp);
    if (FAILED(hr)) {
      errOut = "CreateVideoProcessor falhou (" + FormatHr(hr) + ")";
      return hr;
    }

    hr = pool.Init(dev, videoDevice.Get(), vpEnum.Get(), outW, outH, errOut);
    if (FAILED(hr)) return hr;

    D3D11_QUERY_DESC qd{};
    for (int i = 0; i < kQuerySlots; ++i) {
      qd.Query = D3D11_QUERY_TIMESTAMP_DISJOINT;
      device->CreateQuery(&qd, &disjointQueries[i]);
      qd.Query = D3D11_QUERY_TIMESTAMP;
      device->CreateQuery(&qd, &startQueries[i]);
      device->CreateQuery(&qd, &endQueries[i]);
      queryInFlight[i] = false;
    }
    return S_OK;
  }

  void ClearInputViewCache() {
    inputViewCache.clear();
  }

  void Reset() {
    inputViewCache.clear();
    pool.ResetAll();
    for (int i = 0; i < kQuerySlots; ++i) {
      disjointQueries[i].Reset();
      startQueries[i].Reset();
      endQueries[i].Reset();
      queryInFlight[i] = false;
    }
    vp.Reset();
    vpEnum.Reset();
    videoContext.Reset();
    videoDevice.Reset();
  }

  void HarvestReadyQueries() {
    if (!context) return;
    for (int i = 0; i < kQuerySlots; ++i) {
      if (!queryInFlight[i]) continue;
      if (!disjointQueries[i] || !startQueries[i] || !endQueries[i]) {
        queryInFlight[i] = false;
        continue;
      }
      D3D11_QUERY_DATA_TIMESTAMP_DISJOINT dj{};
      if (context->GetData(disjointQueries[i].Get(), &dj, sizeof(dj),
                           D3D11_ASYNC_GETDATA_DONOTFLUSH) != S_OK) {
        continue;
      }
      UINT64 t0 = 0, t1 = 0;
      if (context->GetData(startQueries[i].Get(), &t0, sizeof(t0),
                           D3D11_ASYNC_GETDATA_DONOTFLUSH) == S_OK &&
          context->GetData(endQueries[i].Get(), &t1, sizeof(t1),
                           D3D11_ASYNC_GETDATA_DONOTFLUSH) == S_OK) {
        if (!dj.Disjoint && dj.Frequency > 0 && t1 >= t0) {
          double ms = (static_cast<double>(t1 - t0) * 1000.0) /
                      static_cast<double>(dj.Frequency);
          gpuConvertMs.Push(ms);
        }
        queryInFlight[i] = false;
      }
    }
  }

  ID3D11VideoProcessorInputView* GetOrCreateInputView(ID3D11Texture2D* srcBgra, HRESULT& hrOut) {
    auto it = inputViewCache.find(srcBgra);
    if (it != inputViewCache.end()) {
      hrOut = S_OK;
      return it->second.Get();
    }
    if (inputViewCache.size() >= 16) {
      inputViewCache.clear();
    }
    D3D11_VIDEO_PROCESSOR_INPUT_VIEW_DESC ivDesc{};
    ivDesc.FourCC = 0;
    ivDesc.ViewDimension = D3D11_VPIV_DIMENSION_TEXTURE2D;
    ivDesc.Texture2D.MipSlice = 0;
    ivDesc.Texture2D.ArraySlice = 0;
    ComPtr<ID3D11VideoProcessorInputView> view;
    hrOut = videoDevice->CreateVideoProcessorInputView(srcBgra, vpEnum.Get(), &ivDesc, &view);
    if (FAILED(hrOut)) return nullptr;
    auto* raw = view.Get();
    inputViewCache[srcBgra] = view;
    return raw;
  }

  // Converts BGRA into a leased NV12 slot; caller owns slot until ReleaseSlot or handoff to encoder.
  bool ConvertToSlot(ID3D11Texture2D* srcBgra, int slotIdx, HRESULT& hrOut) {
    HarvestReadyQueries();
    double tCpu0 = QpcNowMs();

    ID3D11VideoProcessorInputView* inView = GetOrCreateInputView(srcBgra, hrOut);
    if (!inView || FAILED(hrOut)) {
      conversionErrors++;
      lastConversionHr = hrOut;
      return false;
    }

    D3D11_TEXTURE2D_DESC sd{};
    srcBgra->GetDesc(&sd);
    RECT srcRect{0, 0, static_cast<LONG>(sd.Width), static_cast<LONG>(sd.Height)};
    RECT dstRect{0, 0, static_cast<LONG>(dstWidth), static_cast<LONG>(dstHeight)};
    videoContext->VideoProcessorSetStreamSourceRect(vp.Get(), 0, TRUE, &srcRect);
    videoContext->VideoProcessorSetStreamDestRect(vp.Get(), 0, TRUE, &dstRect);
    videoContext->VideoProcessorSetOutputTargetRect(vp.Get(), TRUE, &dstRect);

    D3D11_VIDEO_PROCESSOR_STREAM stream{};
    stream.Enable = TRUE;
    stream.pInputSurface = inView;

    int qSlot = queryCursor;
    bool useQuery = disjointQueries[qSlot] && startQueries[qSlot] &&
                    endQueries[qSlot] && !queryInFlight[qSlot];
    if (useQuery) {
      context->Begin(disjointQueries[qSlot].Get());
      context->End(startQueries[qSlot].Get());
    }

    hrOut = videoContext->VideoProcessorBlt(
        vp.Get(), pool.slots[slotIdx].outputView.Get(), 0, 1, &stream);

    if (useQuery) {
      context->End(endQueries[qSlot].Get());
      context->End(disjointQueries[qSlot].Get());
      queryInFlight[qSlot] = true;
      queryCursor = (queryCursor + 1) % kQuerySlots;
    }

    // Flush D3D11 command queue so VideoProcessorBlt completes before MFT reads the NV12 surface
    context->Flush();

    double tCpu1 = QpcNowMs();
    if (SUCCEEDED(hrOut)) {
      cpuSubmitMs.Push(tCpu1 - tCpu0);
      convertedFrames++;
      return true;
    }
    conversionErrors++;
    lastConversionHr = hrOut;
    return false;
  }
};

// ---------------------------------------------------------------------------
// Modular Native Video Encoder Interface & Media Foundation H.264 MFT Implementation
// ---------------------------------------------------------------------------

struct INativeVideoEncoder {
  virtual ~INativeVideoEncoder() = default;
  virtual HRESULT Init(ID3D11Device* device, const LUID& adapterLuid, const std::string& adapterVendor,
                       UINT w, UINT h, UINT targetFps, UINT targetBitrateMbps,
                       const std::string& mode, int waitTimeoutMs,
                       BitstreamIntegrityValidator* validator, std::string& errOut) = 0;
  virtual void PumpAsyncEvents() = 0;
  virtual HRESULT EncodeNv12PoolSlot(ID3D11DeviceContext* ctx, Nv12SurfacePool& pool, int slotIdx,
                                     LONGLONG pts100ns, LONGLONG dur100ns) = 0;
  virtual void DrainAndShutdown() = 0;
};

// ---------------------------------------------------------------------------
// Real RFC 6184 H.264 RTP Loopback Transport & Depacketizer (Etapa 4)
// Validates zero-double-encode packetization (Single NAL / STAP-A / FU-A),
// 90 kHz RTP clock, UDP transmission, loss/jitter tracking, and Annex-B
// reconstruction locally on 127.0.0.1 using built-in Windows Winsock2.
// ---------------------------------------------------------------------------

struct Rfc6184RtpLoopbackSession {
  bool active = false;
  bool wsaStarted = false;
  SOCKET sendSock = INVALID_SOCKET;
  SOCKET recvSock = INVALID_SOCKET;
  sockaddr_in recvAddr{};
  uint16_t boundPort = 0;
  uint32_t ssrc = 0x42535434U;  // "BST4"
  uint16_t nextSeq = 1;
  size_t mtuBytes = 1200;

  std::atomic<bool> stopRecv{false};
  std::atomic<bool> drainRequested{false};
  std::thread recvThread;

  // Sender counters
  uint64_t packetsSent = 0;
  uint64_t bytesSent = 0;
  uint64_t sentAccessUnits = 0;
  uint64_t singleNalPackets = 0;
  uint64_t stapAPackets = 0;
  uint64_t fuAPackets = 0;
  uint64_t idrAccessUnitsSent = 0;
  uint64_t spsPpsInjected = 0;
  std::vector<uint8_t> cachedSps;
  std::vector<uint8_t> cachedPps;
  double startWallMs = 0.0;

  // Receiver counters (protected by recvMtx during finalization)
  std::mutex recvMtx;
  uint64_t packetsReceived = 0;
  uint64_t bytesReceived = 0;
  uint64_t packetsLost = 0;
  uint64_t outOfOrderPackets = 0;
  uint64_t receivedAccessUnits = 0;
  uint64_t reconstructedSps = 0;
  uint64_t reconstructedPps = 0;
  uint64_t reconstructedIdr = 0;
  uint64_t reconstructedSlices = 0;
  uint64_t truncatedPackets = 0;
  bool hasFirstSeq = false;
  uint16_t expectedSeq = 0;
  bool hasFirstTs = false;
  uint32_t lastAuTs90k = 0;
  bool monotonicTs90k = true;
  double rfc3550Jitter90k = 0.0;
  double lastTransitMs = 0.0;
  bool hasLastTransit = false;
  double maxRtpJitterMs = 0.0;

  static uint32_t Convert100nsTo90kHz(LONGLONG pts100ns) {
    uint64_t v = pts100ns > 0 ? static_cast<uint64_t>(pts100ns) : 0ULL;
    return static_cast<uint32_t>((v * 9ULL) / 1000ULL);
  }

  static void ExtractAnnexBNalus(const uint8_t* data, size_t len,
                                 std::vector<std::pair<const uint8_t*, size_t>>& nalus) {
    nalus.clear();
    if (!data || len < 4) return;
    size_t i = 0;
    auto findStartCode = [&](size_t pos, size_t& scLen) -> size_t {
      for (size_t p = pos; p + 3 <= len; ++p) {
        if (data[p] == 0 && data[p + 1] == 0) {
          if (data[p + 2] == 1) { scLen = 3; return p; }
          if (p + 3 < len && data[p + 2] == 0 && data[p + 3] == 1) { scLen = 4; return p; }
        }
      }
      scLen = 0;
      return len;
    };
    size_t scLen = 0;
    size_t cur = findStartCode(0, scLen);
    while (cur < len && scLen > 0) {
      size_t naluStart = cur + scLen;
      size_t nextScLen = 0;
      size_t next = findStartCode(naluStart, nextScLen);
      if (next > naluStart) {
        nalus.emplace_back(data + naluStart, next - naluStart);
      }
      cur = next;
      scLen = nextScLen;
      i = cur;
      (void)i;
    }
  }

  bool Start(size_t mtu, std::string& errOut) {
    mtuBytes = std::clamp<size_t>(mtu, 512, 1460);
    WSADATA wsa{};
    if (WSAStartup(MAKEWORD(2, 2), &wsa) != 0) {
      errOut = "WSAStartup falhou para loopback RTP.";
      return false;
    }
    wsaStarted = true;

    recvSock = socket(AF_INET, SOCK_DGRAM, IPPROTO_UDP);
    sendSock = socket(AF_INET, SOCK_DGRAM, IPPROTO_UDP);
    if (recvSock == INVALID_SOCKET || sendSock == INVALID_SOCKET) {
      errOut = "Falha ao criar sockets UDP de loopback RTP.";
      Stop();
      return false;
    }

    int bufSize = 2 * 1024 * 1024;
    setsockopt(recvSock, SOL_SOCKET, SO_RCVBUF, reinterpret_cast<const char*>(&bufSize), sizeof(bufSize));
    setsockopt(sendSock, SOL_SOCKET, SO_SNDBUF, reinterpret_cast<const char*>(&bufSize), sizeof(bufSize));
    DWORD rcvTimeoutMs = 15;
    setsockopt(recvSock, SOL_SOCKET, SO_RCVTIMEO, reinterpret_cast<const char*>(&rcvTimeoutMs), sizeof(rcvTimeoutMs));

    sockaddr_in bindAddr{};
    bindAddr.sin_family = AF_INET;
    bindAddr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    bindAddr.sin_port = 0;  // ephemeral loopback port
    if (bind(recvSock, reinterpret_cast<sockaddr*>(&bindAddr), sizeof(bindAddr)) == SOCKET_ERROR) {
      errOut = "bind() em 127.0.0.1 falhou para loopback RTP.";
      Stop();
      return false;
    }

    int addrLen = sizeof(recvAddr);
    if (getsockname(recvSock, reinterpret_cast<sockaddr*>(&recvAddr), &addrLen) == SOCKET_ERROR) {
      errOut = "getsockname() falhou para loopback RTP.";
      Stop();
      return false;
    }
    boundPort = ntohs(recvAddr.sin_port);
    startWallMs = QpcNowMs();
    stopRecv.store(false);
    drainRequested.store(false);
    active = true;

    recvThread = std::thread([this]() { this->ReceiverLoop(); });
    return true;
  }

  void SendRtpPacket(const uint8_t* payload, size_t payloadLen, uint32_t ts90k, bool marker) {
    if (!active || sendSock == INVALID_SOCKET || payloadLen == 0) return;
    std::vector<uint8_t> pkt(12 + payloadLen);
    pkt[0] = 0x80;  // V=2, P=0, X=0, CC=0
    pkt[1] = static_cast<uint8_t>((marker ? 0x80U : 0x00U) | 96U);  // PT=96 (H.264)
    uint16_t seq = nextSeq++;
    pkt[2] = static_cast<uint8_t>((seq >> 8) & 0xFFU);
    pkt[3] = static_cast<uint8_t>(seq & 0xFFU);
    pkt[4] = static_cast<uint8_t>((ts90k >> 24) & 0xFFU);
    pkt[5] = static_cast<uint8_t>((ts90k >> 16) & 0xFFU);
    pkt[6] = static_cast<uint8_t>((ts90k >> 8) & 0xFFU);
    pkt[7] = static_cast<uint8_t>(ts90k & 0xFFU);
    pkt[8] = static_cast<uint8_t>((ssrc >> 24) & 0xFFU);
    pkt[9] = static_cast<uint8_t>((ssrc >> 16) & 0xFFU);
    pkt[10] = static_cast<uint8_t>((ssrc >> 8) & 0xFFU);
    pkt[11] = static_cast<uint8_t>(ssrc & 0xFFU);
    std::memcpy(pkt.data() + 12, payload, payloadLen);

    int sent = sendto(sendSock, reinterpret_cast<const char*>(pkt.data()),
                      static_cast<int>(pkt.size()), 0,
                      reinterpret_cast<const sockaddr*>(&recvAddr), sizeof(recvAddr));
    if (sent > 0) {
      packetsSent++;
      bytesSent += static_cast<uint64_t>(sent);
    }
  }

  void SendAccessUnit(const uint8_t* annexB, size_t len, LONGLONG pts100ns) {
    if (!active || !annexB || len < 4) return;
    std::vector<std::pair<const uint8_t*, size_t>> rawNalus;
    ExtractAnnexBNalus(annexB, len, rawNalus);
    if (rawNalus.empty()) return;

    bool hasSps = false;
    bool hasPps = false;
    bool hasIdr = false;
    for (const auto& n : rawNalus) {
      uint8_t t = n.first[0] & 0x1FU;
      if (t == 7) { hasSps = true; cachedSps.assign(n.first, n.first + n.second); }
      else if (t == 8) { hasPps = true; cachedPps.assign(n.first, n.first + n.second); }
      else if (t == 5) { hasIdr = true; }
    }

    // Build ordered NALU list, injecting cached inline SPS/PPS before IDR if encoder omitted them
    std::vector<std::pair<const uint8_t*, size_t>> nalus;
    nalus.reserve(rawNalus.size() + 2);
    if (hasIdr && (!hasSps || !hasPps) && !cachedSps.empty() && !cachedPps.empty()) {
      nalus.emplace_back(cachedSps.data(), cachedSps.size());
      nalus.emplace_back(cachedPps.data(), cachedPps.size());
      spsPpsInjected++;
    }
    for (const auto& n : rawNalus) nalus.push_back(n);

    uint32_t ts90k = Convert100nsTo90kHz(pts100ns);
    size_t maxPayload = mtuBytes > 12 ? (mtuBytes - 12) : 1188;

    size_t idx = 0;
    while (idx < nalus.size()) {
      // Aggregate adjacent small SPS+PPS parameter sets into STAP-A (RFC 6184 Section 5.7.1)
      if (idx + 1 < nalus.size()) {
        uint8_t t0 = nalus[idx].first[0] & 0x1FU;
        uint8_t t1 = nalus[idx + 1].first[0] & 0x1FU;
        size_t stapSize = 1 + 2 + nalus[idx].second + 2 + nalus[idx + 1].second;
        if ((t0 == 7 && t1 == 8) && stapSize <= maxPayload) {
          std::vector<uint8_t> stap;
          stap.reserve(stapSize);
          uint8_t nri = std::max<uint8_t>(nalus[idx].first[0] & 0x60U, nalus[idx + 1].first[0] & 0x60U);
          stap.push_back(static_cast<uint8_t>(nri | 24U));  // STAP-A = 24
          auto pushPart = [&](const std::pair<const uint8_t*, size_t>& p) {
            uint16_t sz = static_cast<uint16_t>(p.second);
            stap.push_back(static_cast<uint8_t>((sz >> 8) & 0xFFU));
            stap.push_back(static_cast<uint8_t>(sz & 0xFFU));
            stap.insert(stap.end(), p.first, p.first + p.second);
          };
          pushPart(nalus[idx]);
          pushPart(nalus[idx + 1]);
          bool isLast = (idx + 2 == nalus.size());
          SendRtpPacket(stap.data(), stap.size(), ts90k, isLast);
          stapAPackets++;
          idx += 2;
          continue;
        }
      }

      const uint8_t* nPtr = nalus[idx].first;
      size_t nLen = nalus[idx].second;
      bool isLastNalu = (idx + 1 == nalus.size());

      if (nLen <= maxPayload) {
        SendRtpPacket(nPtr, nLen, ts90k, isLastNalu);
        singleNalPackets++;
      } else {
        // FU-A fragmentation (RFC 6184 Section 5.8)
        uint8_t fNri = nPtr[0] & 0xE0U;
        uint8_t naluType = nPtr[0] & 0x1FU;
        size_t offset = 1;
        size_t maxFrag = maxPayload - 2;
        bool firstFrag = true;
        std::vector<uint8_t> fuBuf(maxPayload);
        while (offset < nLen) {
          size_t chunk = std::min(maxFrag, nLen - offset);
          bool lastFrag = (offset + chunk >= nLen);
          fuBuf[0] = static_cast<uint8_t>(fNri | 28U);  // FU-A = 28
          fuBuf[1] = static_cast<uint8_t>((firstFrag ? 0x80U : 0x00U) |
                                          (lastFrag ? 0x40U : 0x00U) | naluType);
          std::memcpy(fuBuf.data() + 2, nPtr + offset, chunk);
          SendRtpPacket(fuBuf.data(), 2 + chunk, ts90k, isLastNalu && lastFrag);
          fuAPackets++;
          offset += chunk;
          firstFrag = false;
        }
      }
      idx++;
    }

    sentAccessUnits++;
    if (hasIdr) idrAccessUnitsSent++;
  }

  void ReceiverLoop() {
    std::vector<uint8_t> buf(2048);
    std::vector<uint8_t> fuAccum;
    bool inFu = false;
    bool auHasData = false;
    uint32_t currentAuTs = 0;

    auto classifyNaluType = [&](uint8_t nalType) {
      if (nalType == 7) reconstructedSps++;
      else if (nalType == 8) reconstructedPps++;
      else if (nalType == 5) reconstructedIdr++;
      else if (nalType == 1) reconstructedSlices++;
    };

    int emptyDrainTimeouts = 0;
    while (!stopRecv.load(std::memory_order_acquire)) {
      sockaddr_in from{};
      int fromLen = sizeof(from);
      int n = recvfrom(recvSock, reinterpret_cast<char*>(buf.data()),
                       static_cast<int>(buf.size()), 0,
                       reinterpret_cast<sockaddr*>(&from), &fromLen);
      if (n <= 0) {
        if (drainRequested.load(std::memory_order_acquire)) {
          emptyDrainTimeouts++;
          if (emptyDrainTimeouts >= 2) {
            break;
          }
        }
        continue;
      }
      emptyDrainTimeouts = 0;
      if (n < 13) {
        std::lock_guard<std::mutex> lk(recvMtx);
        truncatedPackets++;
        continue;
      }

      double recvMs = QpcNowMs();
      bool marker = (buf[1] & 0x80U) != 0;
      uint16_t seq = static_cast<uint16_t>((buf[2] << 8) | buf[3]);
      uint32_t ts90k = (static_cast<uint32_t>(buf[4]) << 24) |
                       (static_cast<uint32_t>(buf[5]) << 16) |
                       (static_cast<uint32_t>(buf[6]) << 8) |
                       static_cast<uint32_t>(buf[7]);

      std::lock_guard<std::mutex> lk(recvMtx);
      packetsReceived++;
      bytesReceived += static_cast<uint64_t>(n);

      if (!hasFirstSeq) {
        hasFirstSeq = true;
        expectedSeq = static_cast<uint16_t>(seq + 1);
      } else {
        uint16_t delta = static_cast<uint16_t>(seq - expectedSeq);
        if (delta == 0) {
          expectedSeq = static_cast<uint16_t>(seq + 1);
        } else if (delta < 0x8000U) {
          packetsLost += delta;
          expectedSeq = static_cast<uint16_t>(seq + 1);
        } else {
          outOfOrderPackets++;
        }
      }

      // RFC 3550 interarrival jitter estimate (in 90 kHz clock ticks)
      double arrival90k = (recvMs - startWallMs) * 90.0;
      double transit = arrival90k - static_cast<double>(ts90k);
      if (hasLastTransit) {
        double d = std::abs(transit - lastTransitMs);
        rfc3550Jitter90k += (d - rfc3550Jitter90k) / 16.0;
        double jitterMs = rfc3550Jitter90k / 90.0;
        if (jitterMs > maxRtpJitterMs) maxRtpJitterMs = jitterMs;
      }
      lastTransitMs = transit;
      hasLastTransit = true;

      if (auHasData && ts90k != currentAuTs) {
        receivedAccessUnits++;
        auHasData = false;
      }
      currentAuTs = ts90k;

      const uint8_t* payload = buf.data() + 12;
      size_t payloadLen = static_cast<size_t>(n - 12);
      uint8_t nalHeaderType = payload[0] & 0x1FU;
      if (nalHeaderType >= 1 && nalHeaderType <= 23) {
        classifyNaluType(nalHeaderType);
        auHasData = true;
      } else if (nalHeaderType == 24) {
        // STAP-A unpack
        size_t pos = 1;
        while (pos + 2 <= payloadLen) {
          uint16_t sz = static_cast<uint16_t>((payload[pos] << 8) | payload[pos + 1]);
          pos += 2;
          if (sz == 0 || pos + sz > payloadLen) break;
          classifyNaluType(payload[pos] & 0x1FU);
          pos += sz;
          auHasData = true;
        }
      } else if (nalHeaderType == 28 && payloadLen >= 2) {
        // FU-A reassembly
        uint8_t fuHeader = payload[1];
        bool startBit = (fuHeader & 0x80U) != 0;
        bool endBit = (fuHeader & 0x40U) != 0;
        uint8_t origType = fuHeader & 0x1FU;
        if (startBit) {
          fuAccum.clear();
          fuAccum.push_back(static_cast<uint8_t>((payload[0] & 0xE0U) | origType));
          fuAccum.insert(fuAccum.end(), payload + 2, payload + payloadLen);
          inFu = true;
        } else if (inFu) {
          fuAccum.insert(fuAccum.end(), payload + 2, payload + payloadLen);
        }
        if (endBit && inFu) {
          classifyNaluType(origType);
          fuAccum.clear();
          inFu = false;
          auHasData = true;
        }
      }

      if (marker && auHasData) {
        if (hasFirstTs) {
          int32_t tsDiff = static_cast<int32_t>(ts90k - lastAuTs90k);
          if (tsDiff < 0) monotonicTs90k = false;
        }
        hasFirstTs = true;
        lastAuTs90k = ts90k;
        receivedAccessUnits++;
        auHasData = false;
      }
    }
  }

  void Stop() {
    if (active) {
      // Request clean drain of kernel UDP loopback buffer before signaling hard stop
      // so tail packets flushed by Encoder::DrainAndShutdown() are not miscounted as loss.
      drainRequested.store(true, std::memory_order_release);
      double drainDeadline = QpcNowMs() + 250.0;
      while (QpcNowMs() < drainDeadline) {
        uint64_t accounted = 0;
        {
          std::lock_guard<std::mutex> lk(recvMtx);
          accounted = packetsReceived + packetsLost;
        }
        if (accounted >= packetsSent) break;
        Sleep(5);
      }
      stopRecv.store(true, std::memory_order_release);
      if (recvThread.joinable()) recvThread.join();
      active = false;
    }
    if (sendSock != INVALID_SOCKET) { closesocket(sendSock); sendSock = INVALID_SOCKET; }
    if (recvSock != INVALID_SOCKET) { closesocket(recvSock); recvSock = INVALID_SOCKET; }
    if (wsaStarted) { WSACleanup(); wsaStarted = false; }
  }

  std::string ToJson(double elapsedSec, uint64_t forcedKeyFrames) {
    std::lock_guard<std::mutex> lk(recvMtx);
    double safeElapsed = std::max(0.001, elapsedSec);
    double sentFps = static_cast<double>(sentAccessUnits) / safeElapsed;
    double recvFps = static_cast<double>(receivedAccessUnits) / safeElapsed;
    double sentMbps = (static_cast<double>(bytesSent) * 8.0) / (safeElapsed * 1000000.0);
    double recvMbps = (static_cast<double>(bytesReceived) * 8.0) / (safeElapsed * 1000000.0);
    uint64_t expectedTotal = packetsReceived + packetsLost;
    double lossRate = expectedTotal > 0 ? static_cast<double>(packetsLost) / static_cast<double>(expectedTotal) : 0.0;
    uint64_t shutdownTailDelta =
        (packetsSent > expectedTotal) ? (packetsSent - expectedTotal) : 0ULL;
    double totalDeltaRate =
        packetsSent > 0 ? static_cast<double>(packetsLost + shutdownTailDelta) / static_cast<double>(packetsSent) : 0.0;
    bool integrityOk = (sentAccessUnits > 0 && receivedAccessUnits > 0 &&
                        reconstructedSps > 0 && reconstructedPps > 0 &&
                        reconstructedIdr > 0 && monotonicTs90k && truncatedPackets == 0);
    std::ostringstream oss;
    oss << std::fixed << std::setprecision(3);
    oss << "{\"enabled\":true"
        << ",\"protocol\":\"RFC6184-H264-RTP-UDP-Loopback\""
        << ",\"rtpClockRateHz\":90000"
        << ",\"mtuBytes\":" << mtuBytes
        << ",\"loopbackPort\":" << boundPort
        << ",\"packetsSent\":" << packetsSent
        << ",\"packetsReceived\":" << packetsReceived
        << ",\"packetsLost\":" << packetsLost
        << ",\"packetsLostMidStream\":" << packetsLost
        << ",\"shutdownTailDeltaPackets\":" << shutdownTailDelta
        << ",\"outOfOrderPackets\":" << outOfOrderPackets
        << ",\"packetLossRate\":" << lossRate
        << ",\"packetLossRatePrecise\":" << std::setprecision(6) << lossRate
        << ",\"totalPacketDeltaRatePrecise\":" << totalDeltaRate << std::setprecision(3)
        << ",\"bytesSent\":" << bytesSent
        << ",\"bytesReceived\":" << bytesReceived
        << ",\"sentBitrateMbps\":" << sentMbps
        << ",\"receivedBitrateMbps\":" << recvMbps
        << ",\"sentAccessUnits\":" << sentAccessUnits
        << ",\"receivedAccessUnits\":" << receivedAccessUnits
        << ",\"sentFps\":" << sentFps
        << ",\"receivedFps\":" << recvFps
        << ",\"singleNalPackets\":" << singleNalPackets
        << ",\"stapAPackets\":" << stapAPackets
        << ",\"fuAPackets\":" << fuAPackets
        << ",\"idrAccessUnitsSent\":" << idrAccessUnitsSent
        << ",\"reconstructedSps\":" << reconstructedSps
        << ",\"reconstructedPps\":" << reconstructedPps
        << ",\"reconstructedIdr\":" << reconstructedIdr
        << ",\"reconstructedSlices\":" << reconstructedSlices
        << ",\"spsPpsInjected\":" << spsPpsInjected
        << ",\"forcedKeyFramesRequested\":" << forcedKeyFrames
        << ",\"monotonicTimestamps90k\":" << (monotonicTs90k ? "true" : "false")
        << ",\"rtpJitterMs\":" << (rfc3550Jitter90k / 90.0)
        << ",\"rtpJitterMaxMs\":" << maxRtpJitterMs
        << ",\"reconstructedIntegrityPassed\":" << (integrityOk ? "true" : "false")
        << "}";
    return oss.str();
  }
};

// ---------------------------------------------------------------------------
// Event-Driven Asynchronous Media Foundation Callback State (Etapa 5 Fix)
// Eliminates Sleep(1) polling loops and decouples capture/convert from encode!
// ---------------------------------------------------------------------------

struct MfEventItem {
  MediaEventType type = MEUnknown;
  double arrivalWallMs = 0.0;
};

struct MfAsyncEventState {
  std::mutex mtx;
  std::mutex eventGenMtx;
  std::condition_variable cv;
  std::atomic<bool> active{true};
  ComPtr<IMFMediaEventGenerator> eventGen;
  std::deque<MfEventItem> events;
  size_t peakEventQueueDepth = 0;
  uint64_t callbackInvocations = 0;
};

class MfAsyncEventCallback
    : public Microsoft::WRL::RuntimeClass<
          Microsoft::WRL::RuntimeClassFlags<Microsoft::WRL::ClassicCom>,
          IMFAsyncCallback> {
 public:
  explicit MfAsyncEventCallback(std::shared_ptr<MfAsyncEventState> state)
      : state_(std::move(state)) {}

  IFACEMETHODIMP GetParameters(DWORD* pdwFlags, DWORD* pdwQueue) override {
    if (pdwFlags) *pdwFlags = 0;
    if (pdwQueue) *pdwQueue = MFASYNC_CALLBACK_QUEUE_MULTITHREADED;
    return S_OK;
  }

  IFACEMETHODIMP Invoke(IMFAsyncResult* pAsyncResult) override {
    auto st = state_;
    if (!st) return S_OK;

    // Acquire a local reference under eventGenMtx so DrainAndShutdown() can NEVER race with Invoke()
    ComPtr<IMFMediaEventGenerator> localGen;
    {
      std::lock_guard<std::mutex> glk(st->eventGenMtx);
      localGen = st->eventGen;
    }
    if (!localGen) return S_OK;

    ComPtr<IMFMediaEvent> evt;
    HRESULT hr = localGen->EndGetEvent(pAsyncResult, &evt);
    double nowMs = QpcNowMs();
    if (FAILED(hr) || !evt) {
      return S_OK;
    }
    MediaEventType met = MEUnknown;
    evt->GetType(&met);
    {
      std::lock_guard<std::mutex> lk(st->mtx);
      st->events.push_back({met, nowMs});
      if (st->events.size() > st->peakEventQueueDepth) {
        st->peakEventQueueDepth = st->events.size();
      }
      st->callbackInvocations++;
    }
    st->cv.notify_one();

    if (st->active.load(std::memory_order_acquire) &&
        met != METransformDrainComplete &&
        met != MEError) {
      std::lock_guard<std::mutex> glk(st->eventGenMtx);
      if (st->active.load(std::memory_order_acquire) && st->eventGen) {
        st->eventGen->BeginGetEvent(this, nullptr);
      }
    }
    return S_OK;
  }

 private:
  std::shared_ptr<MfAsyncEventState> state_;
};

struct NativeMfEncoder : public INativeVideoEncoder {
  static constexpr size_t kMaxInputQueueDepth = 4;

  struct PendingEncodeJob {
    Nv12SurfacePool* pool = nullptr;
    int slotIdx = -1;
    ComPtr<IMFSample> prebuiltSample;  // populated on caller thread only for SW staging fallback
    LONGLONG pts100ns = 0;
    LONGLONG dur100ns = 0;
    double enqueuedWallMs = 0.0;
  };

  struct SubmitTiming {
    double submitStartMs = 0.0;
    double submitEndMs = 0.0;
  };

  ComPtr<IMFTransform> mft;
  ComPtr<IMFMediaEventGenerator> eventGen;
  ComPtr<IMFDXGIDeviceManager> dxgiManager;
  UINT resetToken = 0;
  bool isAsync = false;
  bool isHardware = false;
  bool usesD3d11Surface = false;
  bool initialized = false;
  std::string encoderName;
  std::string encoderVendor;
  std::string boundAdapterLuidStr;
  bool adapterVendorMatch = false;
  UINT width = 0;
  UINT height = 0;
  UINT fps = 60;
  UINT bitrateBps = 12000000;
  int encodeTimeoutMs = 100;

  // Event-driven Async MFT architecture (BeginGetEvent + dedicated worker thread)
  std::string eventDrivenMode = "sync-mft";
  bool useBeginGetEvent = false;
  std::shared_ptr<MfAsyncEventState> eventState;
  ComPtr<MfAsyncEventCallback> eventCallback;
  std::thread workerThread;
  bool workerRunning = false;
  bool drainRequested = false;
  bool stopWorker = false;
  std::condition_variable inputSpaceCv;
  std::deque<PendingEncodeJob> inputQueue;
  size_t inputQueueDepthPeak = 0;
  BoundedMetricSeries inputQueueDepthStats;

  // Preserves Etapa 2/3 Windows async NeedInput accounting (never discards METransformNeedInput)
  int pendingNeedInputCount = 0;
  uint64_t asyncErrors = 0;
  uint64_t asyncTimeouts = 0;
  uint64_t backpressureDrops = 0;
  uint64_t submitErrors = 0;
  uint64_t mfAsyncCallbacksReceived = 0;
  size_t pendingEventsPeak = 0;
  bool workerMmcssRegistered = false;
  std::string workerMmcssTask = "none";

  // Software MFT fallback staging surface (only allocated when SW encoder is active)
  ComPtr<ID3D11Texture2D> swStagingNv12;

  BitstreamIntegrityValidator* validator = nullptr;
  Rfc6184RtpLoopbackSession* rtpLoopback = nullptr;
  std::atomic<bool> pendingKeyFrameFlag{false};
  std::atomic<UINT> pendingBitrateUpdateMbps{0};
  uint64_t forcedKeyFrameRequests = 0;
  double lastKeyFrameRequestMs = -1000.0;
  uint64_t bitrateUpdatesApplied = 0;

  // Separate per-stage latency telemetry (Section 4)
  std::map<LONGLONG, SubmitTiming> submitTimingByPts;
  BoundedMetricSeries frameLatencyMs;           // submitStart -> outputReadEnd
  BoundedMetricSeries queueWaitMs;              // enqueue -> ProcessInput start
  BoundedMetricSeries submitDurationMs;         // ProcessInput duration
  BoundedMetricSeries encodeProcessingMs;       // ProcessInput end -> METransformHaveOutput arrival
  BoundedMetricSeries outputAvailabilityLagMs;  // METransformHaveOutput arrival -> ProcessOutput start
  BoundedMetricSeries outputReadMs;             // ProcessOutput + inspect + RTP send
  BoundedMetricSeries pumpGapMs;                // interval between event handling cycles
  double lastPumpWallMs = -1.0;

  uint64_t inputFrames = 0;
  uint64_t outputFrames = 0;
  uint64_t droppedFrames = 0;
  uint64_t totalEncodedBytes = 0;

  // Track 1-second buckets for peak 1s and 5-second rolling bitrate windows (bytes + frames)
  double encodeStartWallMs = 0.0;
  std::map<int, uint64_t> bytesPerSecondBucket;
  std::map<int, uint64_t> framesPerSecondBucket;

  HRESULT Init(ID3D11Device* device, const LUID& adapterLuid, const std::string& adapterVendor,
               UINT w, UINT h, UINT targetFps, UINT targetBitrateMbps,
               const std::string& mode, int waitTimeoutMs,
               BitstreamIntegrityValidator* val, std::string& errOut) override {
    width = w;
    height = h;
    fps = std::max<UINT>(15, targetFps);
    bitrateBps = std::max<UINT>(500000U, targetBitrateMbps * 1000000U);
    encodeTimeoutMs = std::clamp(waitTimeoutMs, 20, 1000);
    validator = val;
    boundAdapterLuidStr = FormatLuid(adapterLuid);
    pendingNeedInputCount = 0;
    drainRequested = false;
    stopWorker = false;
    workerRunning = false;
    useBeginGetEvent = false;
    eventDrivenMode = "sync-mft";

    MFT_REGISTER_TYPE_INFO outType{};
    outType.guidMajorType = MFMediaType_Video;
    outType.guidSubtype = MFVideoFormat_H264;

    bool wantHw = (mode != "sw");
    UINT32 flags = wantHw
        ? (MFT_ENUM_FLAG_HARDWARE | MFT_ENUM_FLAG_SORTANDFILTER)
        : (MFT_ENUM_FLAG_SYNCMFT | MFT_ENUM_FLAG_ASYNCMFT | MFT_ENUM_FLAG_SORTANDFILTER);

    IMFActivate** activates = nullptr;
    UINT32 count = 0;
    HRESULT hr = MFTEnumEx(MFT_CATEGORY_VIDEO_ENCODER, flags, nullptr, &outType, &activates, &count);
    if ((FAILED(hr) || count == 0) && mode == "auto") {
      wantHw = false;
      flags = MFT_ENUM_FLAG_SYNCMFT | MFT_ENUM_FLAG_ASYNCMFT | MFT_ENUM_FLAG_SORTANDFILTER;
      hr = MFTEnumEx(MFT_CATEGORY_VIDEO_ENCODER, flags, nullptr, &outType, &activates, &count);
    }
    if (FAILED(hr) || count == 0) {
      errOut = "Nenhum encoder H.264 Media Foundation disponivel (mode=" + mode + ", hr=" + FormatHr(hr) + ")";
      return FAILED(hr) ? hr : E_FAIL;
    }

    // Prefer hardware MFT matching selected adapter vendor/LUID when multiple GPUs exist
    UINT32 chosenIdx = 0;
    if (wantHw && count > 1) {
      for (UINT32 i = 0; i < count; ++i) {
        wchar_t* fn = nullptr;
        UINT32 fl = 0;
        if (SUCCEEDED(activates[i]->GetAllocatedString(MFT_FRIENDLY_NAME_Attribute, &fn, &fl)) && fn) {
          std::string candidateName = WideToUtf8(fn);
          CoTaskMemFree(fn);
          if (InferVendorFromName(candidateName) == adapterVendor) {
            chosenIdx = i;
            break;
          }
        }
      }
    }

    isHardware = wantHw;
    wchar_t* friendly = nullptr;
    UINT32 flen = 0;
    if (SUCCEEDED(activates[chosenIdx]->GetAllocatedString(MFT_FRIENDLY_NAME_Attribute, &friendly, &flen)) && friendly) {
      encoderName = WideToUtf8(friendly);
      CoTaskMemFree(friendly);
    } else {
      encoderName = isHardware ? "MF Hardware H.264 MFT" : "MF Software H.264 MFT";
    }
    encoderVendor = InferVendorFromName(encoderName);
    adapterVendorMatch = (!isHardware) || (encoderVendor == adapterVendor) || (encoderVendor == "generic");

    hr = activates[chosenIdx]->ActivateObject(IID_PPV_ARGS(&mft));
    for (UINT32 i = 0; i < count; ++i) activates[i]->Release();
    CoTaskMemFree(activates);
    if (FAILED(hr)) {
      errOut = "ActivateObject falhou para " + encoderName + " (" + FormatHr(hr) + ")";
      return hr;
    }

    ComPtr<IMFAttributes> attrs;
    if (SUCCEEDED(mft->GetAttributes(&attrs))) {
      UINT32 asyncFlag = 0;
      if (SUCCEEDED(attrs->GetUINT32(MF_TRANSFORM_ASYNC, &asyncFlag)) && asyncFlag != 0) {
        isAsync = true;
        attrs->SetUINT32(MF_TRANSFORM_ASYNC_UNLOCK, TRUE);
        mft.As(&eventGen);
      }
      UINT32 d3dAware = 0;
      if (isHardware && SUCCEEDED(attrs->GetUINT32(MF_SA_D3D11_AWARE, &d3dAware)) && d3dAware != 0) {
        if (SUCCEEDED(MFCreateDXGIDeviceManager(&resetToken, &dxgiManager))) {
          if (SUCCEEDED(dxgiManager->ResetDevice(device, resetToken))) {
            if (SUCCEEDED(mft->ProcessMessage(MFT_MESSAGE_SET_D3D_MANAGER,
                                              reinterpret_cast<ULONG_PTR>(dxgiManager.Get())))) {
              usesD3d11Surface = true;
            }
          }
        }
      }
    }

    // Configure strict low-latency CBR & GOP via ICodecAPI before type negotiation
    ConfigureCodecApi();

    // Output Media Type: H.264 fixed resolution (NO automatic downscale)
    ComPtr<IMFMediaType> outMt;
    MFCreateMediaType(&outMt);
    outMt->SetGUID(MF_MT_MAJOR_TYPE, MFMediaType_Video);
    outMt->SetGUID(MF_MT_SUBTYPE, MFVideoFormat_H264);
    outMt->SetUINT32(MF_MT_AVG_BITRATE, bitrateBps);
    outMt->SetUINT32(MF_MT_INTERLACE_MODE, MFVideoInterlace_Progressive);
    MFSetAttributeSize(outMt.Get(), MF_MT_FRAME_SIZE, width, height);
    MFSetAttributeRatio(outMt.Get(), MF_MT_FRAME_RATE, fps, 1);
    MFSetAttributeRatio(outMt.Get(), MF_MT_PIXEL_ASPECT_RATIO, 1, 1);
    outMt->SetUINT32(MF_MT_MPEG2_PROFILE, eAVEncH264VProfile_Main);

    hr = mft->SetOutputType(0, outMt.Get(), 0);
    if (FAILED(hr)) {
      errOut = "SetOutputType H.264 falhou (" + FormatHr(hr) + ") para " +
               std::to_string(width) + "x" + std::to_string(height) + "@" + std::to_string(fps);
      return hr;
    }

    // Input Media Type: NV12 matching exact cadence FPS
    ComPtr<IMFMediaType> inMt;
    MFCreateMediaType(&inMt);
    inMt->SetGUID(MF_MT_MAJOR_TYPE, MFMediaType_Video);
    inMt->SetGUID(MF_MT_SUBTYPE, MFVideoFormat_NV12);
    inMt->SetUINT32(MF_MT_INTERLACE_MODE, MFVideoInterlace_Progressive);
    MFSetAttributeSize(inMt.Get(), MF_MT_FRAME_SIZE, width, height);
    MFSetAttributeRatio(inMt.Get(), MF_MT_FRAME_RATE, fps, 1);
    MFSetAttributeRatio(inMt.Get(), MF_MT_PIXEL_ASPECT_RATIO, 1, 1);

    hr = mft->SetInputType(0, inMt.Get(), 0);
    if (FAILED(hr)) {
      errOut = "SetInputType NV12 falhou (" + FormatHr(hr) + ")";
      return hr;
    }

    // Re-apply ICodecAPI CBR settings after media types (some MFTs reset RC on SetOutputType)
    ConfigureCodecApi();

    if (!usesD3d11Surface) {
      D3D11_TEXTURE2D_DESC sd{};
      sd.Width = width;
      sd.Height = height;
      sd.MipLevels = 1;
      sd.ArraySize = 1;
      sd.Format = DXGI_FORMAT_NV12;
      sd.SampleDesc.Count = 1;
      sd.Usage = D3D11_USAGE_STAGING;
      sd.CPUAccessFlags = D3D11_CPU_ACCESS_READ;
      device->CreateTexture2D(&sd, nullptr, &swStagingNv12);
    }

    mft->ProcessMessage(MFT_MESSAGE_NOTIFY_BEGIN_STREAMING, 0);
    mft->ProcessMessage(MFT_MESSAGE_NOTIFY_START_OF_STREAM, 0);
    encodeStartWallMs = QpcNowMs();

    // Start decoupled event-driven encoder worker for Async MFTs
    if (isAsync && eventGen) {
      eventState = std::make_shared<MfAsyncEventState>();
      eventState->eventGen = eventGen;
      eventCallback = Microsoft::WRL::Make<MfAsyncEventCallback>(eventState);
      HRESULT bgeHr = eventCallback ? eventGen->BeginGetEvent(eventCallback.Get(), nullptr) : E_OUTOFMEMORY;
      if (SUCCEEDED(bgeHr)) {
        useBeginGetEvent = true;
        eventDrivenMode = "begin-get-event-worker";
      } else {
        useBeginGetEvent = false;
        eventDrivenMode = "highres-poll-worker";
      }
      workerRunning = true;
      workerThread = std::thread([this]() { this->EncoderWorkerLoop(); });
    }

    initialized = true;
    return S_OK;
  }

  void ConfigureCodecApi() {
    ComPtr<ICodecAPI> codecApi;
    if (FAILED(mft.As(&codecApi))) return;

    VARIANT vLowLat{};
    vLowLat.vt = VT_BOOL;
    vLowLat.boolVal = VARIANT_TRUE;
    codecApi->SetValue(&CODECAPI_AVLowLatencyMode, &vLowLat);

    VARIANT vRc{};
    vRc.vt = VT_UI4;
    vRc.ulVal = eAVEncCommonRateControlMode_CBR;
    codecApi->SetValue(&CODECAPI_AVEncCommonRateControlMode, &vRc);

    VARIANT vMean{};
    vMean.vt = VT_UI4;
    vMean.ulVal = bitrateBps;
    codecApi->SetValue(&CODECAPI_AVEncCommonMeanBitRate, &vMean);

    // Preserve exact validated 30-minute Etapa 3 CBR MaxBitRate (= bitrateBps) in encode/combined;
    // in WebRTC rtp-loopback allow modest +15% natural motion headroom (e.g., 12 -> ~13.8 Mbps)
    // without generating artificial padding or silently dropping 1080p resolution.
    VARIANT vMax{};
    vMax.vt = VT_UI4;
    vMax.ulVal = rtpLoopback
                     ? static_cast<UINT>(static_cast<double>(bitrateBps) * 1.15)
                     : bitrateBps;
    codecApi->SetValue(&CODECAPI_AVEncCommonMaxBitRate, &vMax);

    // 1.0s VBV buffer in bits (smooths transient bursts without causing CBR collapse)
    VARIANT vBuf{};
    vBuf.vt = VT_UI4;
    vBuf.ulVal = bitrateBps;
    codecApi->SetValue(&CODECAPI_AVEncCommonBufferSize, &vBuf);

    VARIANT vB{};
    vB.vt = VT_UI4;
    vB.ulVal = 0;
    codecApi->SetValue(&CODECAPI_AVEncMPVDefaultBPictureCount, &vB);

    // 2-second keyframe interval (consistent CBR + WebRTC IDR recovery)
    VARIANT vGop{};
    vGop.vt = VT_UI4;
    vGop.ulVal = std::max<UINT>(15, fps * 2);
    codecApi->SetValue(&CODECAPI_AVEncMPVGOPSize, &vGop);

    VARIANT vSpeed{};
    vSpeed.vt = VT_UI4;
    vSpeed.ulVal = 33;
    codecApi->SetValue(&CODECAPI_AVEncCommonQualityVsSpeed, &vSpeed);
  }

  bool ApplyKeyFrameOnEncoderThread() {
    if (!mft) return false;
    double nowMs = QpcNowMs();
    if (nowMs - lastKeyFrameRequestMs < 250.0) return false;
    ComPtr<ICodecAPI> codecApi;
    if (FAILED(mft.As(&codecApi))) return false;
    VARIANT vForce{};
    vForce.vt = VT_UI4;
    vForce.ulVal = 1;
    HRESULT hr = codecApi->SetValue(&CODECAPI_AVEncVideoForceKeyFrame, &vForce);
    if (SUCCEEDED(hr)) {
      lastKeyFrameRequestMs = nowMs;
      forcedKeyFrameRequests++;
      return true;
    }
    return false;
  }

  bool ApplyBitrateUpdateOnEncoderThread(UINT newMbps) {
    if (!mft || newMbps == 0) return false;
    UINT clampedBps = std::clamp<UINT>(newMbps, 1U, 50U) * 1000000U;
    ComPtr<ICodecAPI> codecApi;
    if (FAILED(mft.As(&codecApi))) return false;
    VARIANT vMean{};
    vMean.vt = VT_UI4;
    vMean.ulVal = clampedBps;
    VARIANT vMax{};
    vMax.vt = VT_UI4;
    vMax.ulVal = static_cast<UINT>(static_cast<double>(clampedBps) * 1.15);
    HRESULT hr1 = codecApi->SetValue(&CODECAPI_AVEncCommonMeanBitRate, &vMean);
    codecApi->SetValue(&CODECAPI_AVEncCommonMaxBitRate, &vMax);
    if (SUCCEEDED(hr1)) {
      bitrateBps = clampedBps;
      bitrateUpdatesApplied++;
      return true;
    }
    return false;
  }

  // Thread-safe runtime PLI/FIR keyframe trigger (rate-limited >= 250ms)
  bool RequestKeyFrame() {
    if (!mft) return false;
    if (workerRunning && eventState) {
      pendingKeyFrameFlag.store(true, std::memory_order_release);
      eventState->cv.notify_one();
      return true;
    }
    return ApplyKeyFrameOnEncoderThread();
  }

  // Thread-safe runtime congestion-control bitrate update without dropping resolution
  bool UpdateTargetBitrateMbps(UINT newMbps) {
    if (!mft) return false;
    if (workerRunning && eventState) {
      pendingBitrateUpdateMbps.store(std::clamp<UINT>(newMbps, 1U, 50U), std::memory_order_release);
      eventState->cv.notify_one();
      return true;
    }
    return ApplyBitrateUpdateOnEncoderThread(newMbps);
  }

  void RecordOutputSample(IMFSample* sample, double outputEventArrivalMs) {
    if (!sample) return;
    double nowMs = QpcNowMs();
    LONGLONG pts = 0;
    if (SUCCEEDED(sample->GetSampleTime(&pts))) {
      auto it = submitTimingByPts.find(pts);
      if (it != submitTimingByPts.end()) {
        frameLatencyMs.Push(std::max(0.0, nowMs - it->second.submitStartMs));
        if (outputEventArrivalMs > 0.0) {
          encodeProcessingMs.Push(std::max(0.0, outputEventArrivalMs - it->second.submitEndMs));
        } else {
          encodeProcessingMs.Push(std::max(0.0, nowMs - it->second.submitEndMs));
        }
        submitTimingByPts.erase(it);
      }
      if (submitTimingByPts.size() > 32) {
        for (auto sit = submitTimingByPts.begin(); sit != submitTimingByPts.end();) {
          if (nowMs - sit->second.submitStartMs > 5000.0) sit = submitTimingByPts.erase(sit);
          else ++sit;
        }
      }
    }
    DWORD totalLen = 0;
    if (SUCCEEDED(sample->GetTotalLength(&totalLen))) {
      totalEncodedBytes += totalLen;
      int secBucket = static_cast<int>(std::max(0.0, (nowMs - encodeStartWallMs) / 1000.0));
      bytesPerSecondBucket[secBucket] += totalLen;
      framesPerSecondBucket[secBucket] += 1;
    }
    if (validator) {
      validator->InspectSample(sample);
    }
    if (rtpLoopback && rtpLoopback->active) {
      ComPtr<IMFMediaBuffer> contig;
      if (SUCCEEDED(sample->ConvertToContiguousBuffer(&contig)) && contig) {
        BYTE* ptr = nullptr;
        DWORD curLen = 0;
        if (SUCCEEDED(contig->Lock(&ptr, nullptr, &curLen)) && ptr && curLen > 0) {
          rtpLoopback->SendAccessUnit(ptr, curLen, pts);
          contig->Unlock();
        }
      }
    }
    outputFrames++;
  }

  HRESULT PullOutput(bool provideBuffer, double outputEventArrivalMs = -1.0) {
    double readStartMs = QpcNowMs();
    if (outputEventArrivalMs > 0.0) {
      outputAvailabilityLagMs.Push(std::max(0.0, readStartMs - outputEventArrivalMs));
    }

    MFT_OUTPUT_STREAM_INFO osi{};
    mft->GetOutputStreamInfo(0, &osi);
    bool mftProvides = (osi.dwFlags & (MFT_OUTPUT_STREAM_PROVIDES_SAMPLES |
                                       MFT_OUTPUT_STREAM_CAN_PROVIDE_SAMPLES)) != 0;

    MFT_OUTPUT_DATA_BUFFER odb{};
    odb.dwStreamID = 0;
    ComPtr<IMFSample> localSample;
    if (!mftProvides || provideBuffer) {
      MFCreateSample(&localSample);
      ComPtr<IMFMediaBuffer> buf;
      MFCreateMemoryBuffer(std::max<DWORD>(osi.cbSize, width * height), &buf);
      localSample->AddBuffer(buf.Get());
      odb.pSample = localSample.Get();
    }

    DWORD status = 0;
    HRESULT hr = mft->ProcessOutput(0, 1, &odb, &status);
    if (SUCCEEDED(hr) && odb.pSample) {
      RecordOutputSample(odb.pSample, outputEventArrivalMs);
      outputReadMs.Push(std::max(0.0, QpcNowMs() - readStartMs));
      if (mftProvides && !provideBuffer) {
        odb.pSample->Release();
      }
    }
    if (odb.pEvents) odb.pEvents->Release();
    return hr;
  }

  void SubmitJobOnWorkerThread(PendingEncodeJob& job) {
    if (pendingKeyFrameFlag.exchange(false, std::memory_order_acq_rel)) {
      ApplyKeyFrameOnEncoderThread();
    }
    UINT newMbps = pendingBitrateUpdateMbps.exchange(0, std::memory_order_acq_rel);
    if (newMbps > 0) {
      ApplyBitrateUpdateOnEncoderThread(newMbps);
    }

    ComPtr<IMFSample> sample;
    bool slotTrackedByMf = false;

    if (usesD3d11Surface && job.pool && job.slotIdx >= 0) {
      ID3D11Texture2D* nv12Tex = job.pool->slots[job.slotIdx].texture.Get();
      if (!nv12Tex) {
        job.pool->ReleaseSlot(job.slotIdx, false);
        submitErrors++;
        droppedFrames++;
        return;
      }
      ComPtr<IMFTrackedSample> tracked;
      HRESULT hr = MFCreateTrackedSample(&tracked);
      if (SUCCEEDED(hr) && tracked) {
        ComPtr<TrackedSurfaceReleaseCallback> cb =
            Microsoft::WRL::Make<TrackedSurfaceReleaseCallback>(job.pool, job.slotIdx);
        if (cb && SUCCEEDED(tracked->SetAllocator(cb.Get(), nullptr)) &&
            SUCCEEDED(tracked.As(&sample))) {
          slotTrackedByMf = true;
        }
      }
      if (!sample) {
        hr = MFCreateSample(&sample);
        if (FAILED(hr)) {
          job.pool->ReleaseSlot(job.slotIdx, false);
          submitErrors++;
          droppedFrames++;
          return;
        }
      }
      ComPtr<IMFMediaBuffer> dxgiBuf;
      hr = MFCreateDXGISurfaceBuffer(__uuidof(ID3D11Texture2D), nv12Tex, 0, FALSE, &dxgiBuf);
      if (FAILED(hr)) {
        if (!slotTrackedByMf) job.pool->ReleaseSlot(job.slotIdx, false);
        submitErrors++;
        droppedFrames++;
        return;
      }
      ComPtr<IMF2DBuffer> buf2d;
      if (SUCCEEDED(dxgiBuf.As(&buf2d))) {
        DWORD len2d = 0;
        if (SUCCEEDED(buf2d->GetContiguousLength(&len2d))) {
          dxgiBuf->SetCurrentLength(len2d);
        }
      }
      sample->AddBuffer(dxgiBuf.Get());
    } else {
      sample = job.prebuiltSample;
      if (!sample) {
        submitErrors++;
        droppedFrames++;
        return;
      }
    }

    sample->SetSampleTime(job.pts100ns);
    sample->SetSampleDuration(job.dur100ns);

    double submitStartMs = QpcNowMs();
    queueWaitMs.Push(std::max(0.0, submitStartMs - job.enqueuedWallMs));

    HRESULT hr = mft->ProcessInput(0, sample.Get(), 0);
    double submitEndMs = QpcNowMs();
    submitDurationMs.Push(std::max(0.0, submitEndMs - submitStartMs));

    if (FAILED(hr)) {
      submitErrors++;
      droppedFrames++;
      if (usesD3d11Surface && job.pool && job.slotIdx >= 0 && !slotTrackedByMf) {
        job.pool->ReleaseSlot(job.slotIdx, false);
      }
      return;
    }

    submitTimingByPts[job.pts100ns] = SubmitTiming{submitStartMs, submitEndMs};
    inputFrames++;
    if (usesD3d11Surface && job.pool && job.slotIdx >= 0 && !slotTrackedByMf) {
      job.pool->ReleaseSlot(job.slotIdx, false);
    }
  }

  // Dedicated event-driven encoder thread: immediately handles METransformHaveOutput and
  // METransformNeedInput without Sleep(1) polling and without blocking the capture thread.
  void EncoderWorkerLoop() {
    HRESULT coHr = CoInitializeEx(nullptr, COINIT_MULTITHREADED);
    bool didCo = SUCCEEDED(coHr);
    ScopedMmcssThread mmcss(L"Capture");
    workerMmcssRegistered = mmcss.IsRegistered();
    workerMmcssTask = mmcss.TaskName();
    HighResWaitableTimer pollTimer;

    bool drainCommandSent = false;
    bool drainComplete = false;
    double drainDeadlineMs = 0.0;

    while (true) {
      std::deque<MfEventItem> localEvents;
      bool shouldStop = false;
      bool isDraining = false;

      {
        std::unique_lock<std::mutex> lk(eventState->mtx);
        if (useBeginGetEvent) {
          eventState->cv.wait_for(lk, std::chrono::milliseconds(10), [&]() {
            return !eventState->events.empty() ||
                   (pendingNeedInputCount > 0 && !inputQueue.empty()) ||
                   pendingKeyFrameFlag.load(std::memory_order_acquire) ||
                   pendingBitrateUpdateMbps.load(std::memory_order_acquire) ||
                   drainRequested || stopWorker;
          });
        }
        localEvents.swap(eventState->events);
        shouldStop = stopWorker;
        isDraining = drainRequested;
      }

      double loopNowMs = QpcNowMs();
      if (lastPumpWallMs >= 0.0) {
        pumpGapMs.Push(std::max(0.0, loopNowMs - lastPumpWallMs));
      }
      lastPumpWallMs = loopNowMs;

      // Fallback non-blocking poll only if BeginGetEvent was unavailable on this driver
      if (!useBeginGetEvent && eventGen) {
        for (int i = 0; i < 16; ++i) {
          ComPtr<IMFMediaEvent> evt;
          HRESULT hr = eventGen->GetEvent(MF_EVENT_FLAG_NO_WAIT, &evt);
          if (FAILED(hr) || !evt) break;
          MediaEventType met = MEUnknown;
          evt->GetType(&met);
          localEvents.push_back({met, QpcNowMs()});
        }
      }

      // 1. Prioritize output extraction & event accounting FIRST so surfaces free immediately
      for (const auto& ev : localEvents) {
        if (ev.type == METransformNeedInput) {
          pendingNeedInputCount++;
        } else if (ev.type == METransformHaveOutput) {
          PullOutput(false, ev.arrivalWallMs);
        } else if (ev.type == METransformDrainComplete) {
          drainComplete = true;
        } else if (ev.type == MEError) {
          asyncErrors++;
        }
      }

      // 2. Feed ready input jobs immediately whenever NeedInput > 0
      while (pendingNeedInputCount > 0) {
        PendingEncodeJob job{};
        bool hasJob = false;
        {
          std::lock_guard<std::mutex> lk(eventState->mtx);
          if (!inputQueue.empty()) {
            job = std::move(inputQueue.front());
            inputQueue.pop_front();
            hasJob = true;
          }
        }
        if (!hasJob) break;
        inputSpaceCv.notify_one();
        pendingNeedInputCount--;
        SubmitJobOnWorkerThread(job);
      }

      // 3. Evict any stale head frame exceeding encodeTimeoutMs (prevents deadlock if NeedInput stalls)
      {
        double nowCheck = QpcNowMs();
        std::vector<PendingEncodeJob> timedOutJobs;
        {
          std::lock_guard<std::mutex> lk(eventState->mtx);
          while (!inputQueue.empty() &&
                 (nowCheck - inputQueue.front().enqueuedWallMs) > static_cast<double>(encodeTimeoutMs)) {
            timedOutJobs.push_back(std::move(inputQueue.front()));
            inputQueue.pop_front();
          }
        }
        if (!timedOutJobs.empty()) {
          inputSpaceCv.notify_all();
          for (auto& stale : timedOutJobs) {
            asyncTimeouts++;
            droppedFrames++;
            if (usesD3d11Surface && stale.pool && stale.slotIdx >= 0) {
              stale.pool->ReleaseSlot(stale.slotIdx, false);
            }
          }
        }
      }

      // 4. Clean drain once capture finishes and inputQueue is empty
      if (isDraining) {
        bool queueEmpty = false;
        {
          std::lock_guard<std::mutex> lk(eventState->mtx);
          queueEmpty = inputQueue.empty();
        }
        if (queueEmpty && !drainCommandSent) {
          mft->ProcessMessage(MFT_MESSAGE_COMMAND_DRAIN, 0);
          drainCommandSent = true;
          drainDeadlineMs = QpcNowMs() + 500.0;
        }
        if (drainCommandSent && (drainComplete || QpcNowMs() >= drainDeadlineMs)) {
          break;
        }
      }

      if (shouldStop && !isDraining) {
        break;
      }

      if (!useBeginGetEvent && localEvents.empty()) {
        pollTimer.WaitMs(1.0);
      }
    }

    // Release any unconsumed jobs safely on exit
    {
      std::lock_guard<std::mutex> lk(eventState->mtx);
      while (!inputQueue.empty()) {
        auto job = std::move(inputQueue.front());
        inputQueue.pop_front();
        if (usesD3d11Surface && job.pool && job.slotIdx >= 0) {
          job.pool->ReleaseSlot(job.slotIdx, false);
        }
      }
      mfAsyncCallbacksReceived = eventState->callbackInvocations;
      pendingEventsPeak = eventState->peakEventQueueDepth;
    }

    if (didCo) CoUninitialize();
  }

  // Non-blocking event pump: no-op when dedicated BeginGetEvent worker thread is active;
  // preserves MF_EVENT_FLAG_NO_WAIT handling for non-worker fallback paths.
  void PumpAsyncEvents() override {
    if (!isAsync || !eventGen || workerRunning) return;
    double nowMs = QpcNowMs();
    if (lastPumpWallMs >= 0.0) {
      pumpGapMs.Push(std::max(0.0, nowMs - lastPumpWallMs));
    }
    lastPumpWallMs = nowMs;
    for (int i = 0; i < 16; ++i) {
      ComPtr<IMFMediaEvent> evt;
      HRESULT hr = eventGen->GetEvent(MF_EVENT_FLAG_NO_WAIT, &evt);
      if (FAILED(hr) || !evt) break;
      MediaEventType met = MEUnknown;
      evt->GetType(&met);
      if (met == METransformNeedInput) {
        pendingNeedInputCount++;
      } else if (met == METransformHaveOutput) {
        PullOutput(false, nowMs);
      } else if (met == MEError) {
        asyncErrors++;
      }
    }
  }

  HRESULT BuildSwSampleFromNv12(ID3D11DeviceContext* ctx, ID3D11Texture2D* nv12Tex, ComPtr<IMFSample>& sampleOut) {
    HRESULT hr = MFCreateSample(&sampleOut);
    if (FAILED(hr)) return hr;
    if (swStagingNv12) {
      ctx->CopyResource(swStagingNv12.Get(), nv12Tex);
      D3D11_MAPPED_SUBRESOURCE mapped{};
      hr = ctx->Map(swStagingNv12.Get(), 0, D3D11_MAP_READ, 0, &mapped);
      if (FAILED(hr)) return hr;
      DWORD nv12Bytes = width * height * 3 / 2;
      ComPtr<IMFMediaBuffer> memBuf;
      MFCreateMemoryBuffer(nv12Bytes, &memBuf);
      BYTE* dst = nullptr;
      memBuf->Lock(&dst, nullptr, nullptr);
      const BYTE* src = static_cast<const BYTE*>(mapped.pData);
      for (UINT row = 0; row < height; ++row) {
        std::memcpy(dst + row * width, src + row * mapped.RowPitch, width);
      }
      BYTE* dstUv = dst + width * height;
      const BYTE* srcUv = src + mapped.RowPitch * height;
      for (UINT row = 0; row < height / 2; ++row) {
        std::memcpy(dstUv + row * width, srcUv + row * mapped.RowPitch, width);
      }
      memBuf->Unlock();
      memBuf->SetCurrentLength(nv12Bytes);
      ctx->Unmap(swStagingNv12.Get(), 0);
      sampleOut->AddBuffer(memBuf.Get());
    }
    return S_OK;
  }

  HRESULT EncodeNv12PoolSlot(ID3D11DeviceContext* ctx, Nv12SurfacePool& pool, int slotIdx,
                             LONGLONG pts100ns, LONGLONG dur100ns) override {
    ID3D11Texture2D* nv12Tex = pool.slots[slotIdx].texture.Get();
    if (!nv12Tex) {
      pool.ReleaseSlot(slotIdx, false);
      return E_INVALIDARG;
    }

    // Async decoupled path: hand off to dedicated EncoderWorkerLoop via bounded queue
    if (isAsync && workerRunning && eventState) {
      PendingEncodeJob job{};
      job.pts100ns = pts100ns;
      job.dur100ns = dur100ns;
      job.enqueuedWallMs = QpcNowMs();

      if (usesD3d11Surface) {
        job.pool = &pool;
        job.slotIdx = slotIdx;
        pool.MarkInEncoder(slotIdx);
      } else {
        HRESULT swHr = BuildSwSampleFromNv12(ctx, nv12Tex, job.prebuiltSample);
        pool.ReleaseSlot(slotIdx, false);
        if (FAILED(swHr)) {
          submitErrors++;
          droppedFrames++;
          return swHr;
        }
      }

      {
        std::unique_lock<std::mutex> lk(eventState->mtx);
        if (inputQueue.size() >= kMaxInputQueueDepth) {
          inputSpaceCv.wait_for(lk, std::chrono::milliseconds(std::min(encodeTimeoutMs, 25)), [&]() {
            return inputQueue.size() < kMaxInputQueueDepth || drainRequested || stopWorker;
          });
        }
        if (inputQueue.size() >= kMaxInputQueueDepth || drainRequested || stopWorker) {
          backpressureDrops++;
          droppedFrames++;
          if (usesD3d11Surface && job.pool && job.slotIdx >= 0) {
            job.pool->ReleaseSlot(job.slotIdx, false);
          }
          return E_PENDING;
        }
        inputQueue.push_back(std::move(job));
        size_t qDepth = inputQueue.size();
        if (qDepth > inputQueueDepthPeak) inputQueueDepthPeak = qDepth;
        inputQueueDepthStats.Push(static_cast<double>(qDepth));
      }
      eventState->cv.notify_one();
      return S_OK;
    }

    // Synchronous MFT path
    ComPtr<IMFSample> sample;
    if (usesD3d11Surface) {
      HRESULT hr = MFCreateSample(&sample);
      if (FAILED(hr)) {
        pool.ReleaseSlot(slotIdx, false);
        return hr;
      }
      ComPtr<IMFMediaBuffer> dxgiBuf;
      hr = MFCreateDXGISurfaceBuffer(__uuidof(ID3D11Texture2D), nv12Tex, 0, FALSE, &dxgiBuf);
      if (FAILED(hr)) {
        pool.ReleaseSlot(slotIdx, false);
        return hr;
      }
      sample->AddBuffer(dxgiBuf.Get());
      pool.MarkInEncoder(slotIdx);
    } else {
      HRESULT swHr = BuildSwSampleFromNv12(ctx, nv12Tex, sample);
      pool.ReleaseSlot(slotIdx, false);
      if (FAILED(swHr)) {
        submitErrors++;
        droppedFrames++;
        return swHr;
      }
    }

    sample->SetSampleTime(pts100ns);
    sample->SetSampleDuration(dur100ns);

    double t0 = QpcNowMs();
    HRESULT hr = mft->ProcessInput(0, sample.Get(), 0);
    if (hr == MF_E_NOTACCEPTING) {
      PullOutput(false, QpcNowMs());
      hr = mft->ProcessInput(0, sample.Get(), 0);
    }
    double t1 = QpcNowMs();
    submitDurationMs.Push(std::max(0.0, t1 - t0));
    if (FAILED(hr)) {
      submitErrors++;
      droppedFrames++;
      if (usesD3d11Surface) pool.ReleaseSlot(slotIdx, false);
      return hr;
    }
    submitTimingByPts[pts100ns] = SubmitTiming{t0, t1};
    inputFrames++;
    queueWaitMs.Push(0.0);
    while (SUCCEEDED(PullOutput(false, QpcNowMs()))) {}
    if (usesD3d11Surface) {
      pool.ReleaseSlot(slotIdx, false);
    }
    return S_OK;
  }

  void DrainAndShutdown() override {
    if (!mft) return;
    if (workerRunning && eventState) {
      {
        std::lock_guard<std::mutex> lk(eventState->mtx);
        drainRequested = true;
      }
      eventState->cv.notify_all();
      inputSpaceCv.notify_all();
      if (workerThread.joinable()) {
        workerThread.join();
      }
      workerRunning = false;
      eventState->active.store(false, std::memory_order_release);
    } else if (isAsync && eventGen) {
      mft->ProcessMessage(MFT_MESSAGE_COMMAND_DRAIN, 0);
      HighResWaitableTimer drainTimer;
      double deadline = QpcNowMs() + 500.0;
      while (QpcNowMs() < deadline) {
        ComPtr<IMFMediaEvent> evt;
        if (FAILED(eventGen->GetEvent(MF_EVENT_FLAG_NO_WAIT, &evt))) {
          drainTimer.WaitMs(2.0);
          continue;
        }
        MediaEventType met = MEUnknown;
        evt->GetType(&met);
        if (met == METransformHaveOutput) {
          PullOutput(false, QpcNowMs());
        } else if (met == METransformDrainComplete) {
          break;
        } else if (met == MEError) {
          asyncErrors++;
          break;
        }
      }
    } else {
      mft->ProcessMessage(MFT_MESSAGE_COMMAND_DRAIN, 0);
      while (SUCCEEDED(PullOutput(false, QpcNowMs()))) {}
    }
    mft->ProcessMessage(MFT_MESSAGE_COMMAND_FLUSH, 0);
    mft->ProcessMessage(MFT_MESSAGE_NOTIFY_END_OF_STREAM, 0);
    if (eventState) {
      eventState->active.store(false, std::memory_order_release);
      {
        std::lock_guard<std::mutex> glk(eventState->eventGenMtx);
        eventState->eventGen.Reset();
      }
    }
    eventCallback.Reset();
    eventGen.Reset();
    mft.Reset();
    dxgiManager.Reset();
    swStagingNv12.Reset();
  }

  double ComputePeak1sMbps() const {
    uint64_t peakBytes = 0;
    for (const auto& kv : bytesPerSecondBucket) {
      peakBytes = std::max(peakBytes, kv.second);
    }
    return (static_cast<double>(peakBytes) * 8.0) / 1000000.0;
  }

  struct RollingWindowStats {
    bool valid = false;
    double minMbps = 0.0;
    double meanMbps = 0.0;
    double maxMbps = 0.0;
    int windowCount = 0;
    int minWindowStartSec = -1;
    uint64_t minWindowFrames = 0;
    std::string minWindowClassification = "normal-cbr";
    bool excludedTrailingPartialSecond = false;
  };

  RollingWindowStats ComputeRolling5sMbps() const {
    RollingWindowStats st{};
    if (bytesPerSecondBucket.empty()) return st;
    int rawMaxSec = bytesPerSecondBucket.rbegin()->first;
    // Exclude trailing partial second when enough full seconds exist so tail rounding
    // does not falsely skew the minimum 5-second window.
    int maxSec = rawMaxSec;
    if (rawMaxSec >= 5) {
      maxSec = rawMaxSec - 1;
      st.excludedTrailingPartialSecond = true;
    }
    if (maxSec < 4) return st;
    double sumW = 0.0;
    st.minMbps = std::numeric_limits<double>::infinity();
    st.maxMbps = 0.0;
    for (int s = 0; s + 4 <= maxSec; ++s) {
      uint64_t bytes5s = 0;
      uint64_t frames5s = 0;
      for (int k = 0; k < 5; ++k) {
        auto it = bytesPerSecondBucket.find(s + k);
        if (it != bytesPerSecondBucket.end()) bytes5s += it->second;
        auto fit = framesPerSecondBucket.find(s + k);
        if (fit != framesPerSecondBucket.end()) frames5s += fit->second;
      }
      double mbps = (static_cast<double>(bytes5s) * 8.0) / (5.0 * 1000000.0);
      if (mbps < st.minMbps) {
        st.minMbps = mbps;
        st.minWindowStartSec = s;
        st.minWindowFrames = frames5s;
      }
      if (mbps > st.maxMbps) st.maxMbps = mbps;
      sumW += mbps;
      st.windowCount++;
    }
    if (st.windowCount > 0) {
      st.valid = true;
      st.meanMbps = sumW / static_cast<double>(st.windowCount);
      double targetMbps = static_cast<double>(bitrateBps) / 1000000.0;
      uint64_t expected5sFrames = static_cast<uint64_t>(std::max<UINT>(1, fps)) * 5ULL;
      if (st.minWindowFrames == 0) {
        st.minWindowClassification = "zero-frame-static-or-stall";
      } else if (st.minWindowFrames * 10 < expected5sFrames * 4) {
        st.minWindowClassification = "static-scene-low-activity";
      } else if (st.minMbps < targetMbps * 0.35) {
        st.minWindowClassification = "low-motion-scene";
      } else {
        st.minWindowClassification = "normal-cbr";
      }
    }
    return st;
  }
};

// ---------------------------------------------------------------------------
// Low-RAM VideoProcessor-Compatible Synthetic BGRA Source (Section 1, 6, 9)
// ---------------------------------------------------------------------------

struct SyntheticBgraSource {
  UINT width = 0;
  UINT height = 0;
  // USAGE_DEFAULT texture is 100% compatible with ID3D11VideoProcessor on AMD/NVIDIA/Intel
  // and avoids the 490MB-1.4GB RAM spike caused by D3D11_USAGE_DYNAMIC renaming!
  ComPtr<ID3D11Texture2D> gpuTex;
  ComPtr<ID3D11Query> frameFence;
  std::vector<uint32_t> rowPattern;
  std::vector<uint32_t> frameBuffer;  // Single reusable ~8.3 MB buffer at 1080p

  HRESULT Init(ID3D11Device* dev, UINT w, UINT h) {
    width = w;
    height = h;
    D3D11_TEXTURE2D_DESC td{};
    td.Width = w;
    td.Height = h;
    td.MipLevels = 1;
    td.ArraySize = 1;
    td.Format = DXGI_FORMAT_B8G8R8A8_UNORM;
    td.SampleDesc.Count = 1;
    td.Usage = D3D11_USAGE_DEFAULT;
    td.BindFlags = D3D11_BIND_SHADER_RESOURCE | D3D11_BIND_RENDER_TARGET;
    td.CPUAccessFlags = 0;

    HRESULT hr = dev->CreateTexture2D(&td, nullptr, &gpuTex);
    if (FAILED(hr)) return hr;

    D3D11_QUERY_DESC qd{};
    qd.Query = D3D11_QUERY_EVENT;
    dev->CreateQuery(&qd, &frameFence);

    rowPattern.resize(static_cast<size_t>(w) * 2);
    for (UINT x = 0; x < w * 2; ++x) {
      uint8_t r = static_cast<uint8_t>((x * 7) & 0xFF);
      uint8_t g = static_cast<uint8_t>(((x * 13) ^ 0x5A) & 0xFF);
      uint8_t b = static_cast<uint8_t>((x * 3 + 40) & 0xFF);
      rowPattern[x] = (0xFFU << 24) | (static_cast<uint32_t>(r) << 16) |
                      (static_cast<uint32_t>(g) << 8) | b;
    }
    frameBuffer.resize(static_cast<size_t>(w) * static_cast<size_t>(h));
    return S_OK;
  }

  void RenderMovingFrame(ID3D11DeviceContext* ctx, uint64_t frameIndex) {
    UINT shiftX = static_cast<UINT>((frameIndex * 19) % width);
    for (UINT y = 0; y < height; ++y) {
      uint32_t* dst = &frameBuffer[static_cast<size_t>(y) * width];
      UINT offset = (shiftX + ((y + static_cast<UINT>(frameIndex * 5)) & 0xFF)) % width;
      std::memcpy(dst, &rowPattern[offset], width * sizeof(uint32_t));
    }
    // Top 16 rows: identifiable 8-bit frame sequence barcode for decode integrity & overwrite check
    if (width >= 256 && height >= 16) {
      uint8_t seqByte = static_cast<uint8_t>(frameIndex & 0xFFU);
      for (UINT y = 0; y < 16; ++y) {
        uint32_t* dst = &frameBuffer[static_cast<size_t>(y) * width];
        for (UINT bit = 0; bit < 8; ++bit) {
          uint32_t color = ((seqByte >> bit) & 1U) ? 0xFFF0F0F0U : 0xFF101010U;
          for (UINT x = bit * 32; x < (bit + 1) * 32; ++x) {
            dst[x] = color;
          }
        }
      }
    }

    ctx->UpdateSubresource(gpuTex.Get(), 0, nullptr, frameBuffer.data(),
                           width * static_cast<UINT>(sizeof(uint32_t)), 0);
    // Keep GPU upload queue bounded so system RAM never balloons in synthetic loops
    if (frameFence && (frameIndex % 2 == 1)) {
      ctx->End(frameFence.Get());
      ctx->Flush();
      BOOL done = FALSE;
      double waitStart = QpcNowMs();
      while (ctx->GetData(frameFence.Get(), &done, sizeof(done), 0) == S_FALSE) {
        if (QpcNowMs() - waitStart > 20.0) break;
        Sleep(0);
      }
    }
  }
};

// ---------------------------------------------------------------------------
// CLI Arguments
// ---------------------------------------------------------------------------

struct BenchArgs {
  std::string mode = "capture";         // list | capture | convert | encode | combined | rtp-loopback
  std::string api = "wgc-monitor";      // wgc-monitor | wgc-window | dxgi
  std::string adapter = "auto";         // auto | <index> | <luid> | amd | nvidia | intel
  int monitorIndex = 0;
  std::string windowQuery;              // title/process query
  std::string hwndQuery;                // explicit HWND hex/dec
  int width = 1920;
  int height = 1080;
  int fps = 60;
  int bitrateMbps = 12;
  int durationSec = 15;
  std::string encoderMode = "auto";     // auto | hw | sw
  std::string pacingMode = "paced";     // paced | uncapped
  std::string wgcMode = "auto";         // auto | event | poll
  double cadenceToleranceMs = 0.5;      // default 0.5ms preserves validated Etapa 4 DXGI 30-min path
  bool cadencePhaseLock = false;        // opt-in diagnostic A/B flag for 59.94/60 Hz sources
  int encodeTimeoutMs = 100;
  int testPliSec = 0;                   // optional periodic PLI ForceKeyFrame test interval (0 = off)
  int rtpMtu = 1200;                    // RFC 6184 MTU in bytes
  bool validateBitstream = false;
  bool validateDecode = false;
  std::string dumpH264Path;
};

bool ParseResolution(const std::string& val, int& w, int& h) {
  std::string lo = ToLowerAscii(val);
  if (lo == "720p") { w = 1280; h = 720; return true; }
  if (lo == "1080p") { w = 1920; h = 1080; return true; }
  if (lo == "1440p" || lo == "2k") { w = 2560; h = 1440; return true; }
  if (lo == "2160p" || lo == "4k") { w = 3840; h = 2160; return true; }
  size_t xPos = lo.find('x');
  if (xPos != std::string::npos) {
    try {
      w = std::stoi(lo.substr(0, xPos));
      h = std::stoi(lo.substr(xPos + 1));
      return w >= 320 && h >= 240 && w <= 7680 && h <= 4320;
    } catch (...) {
      return false;
    }
  }
  return false;
}

BenchArgs ParseArgs(int argc, char** argv) {
  BenchArgs a{};
  for (int i = 1; i < argc; ++i) {
    std::string k = argv[i];
    auto nextVal = [&]() -> std::string {
      return (i + 1 < argc) ? std::string(argv[++i]) : std::string();
    };
    if (k == "--list") a.mode = "list";
    else if (k == "--mode") a.mode = ToLowerAscii(nextVal());
    else if (k == "--api") a.api = ToLowerAscii(nextVal());
    else if (k == "--adapter") a.adapter = nextVal();
    else if (k == "--monitor") a.monitorIndex = std::max(0, std::atoi(nextVal().c_str()));
    else if (k == "--window") a.windowQuery = nextVal();
    else if (k == "--hwnd") a.hwndQuery = nextVal();
    else if (k == "--resolution") ParseResolution(nextVal(), a.width, a.height);
    else if (k == "--fps") a.fps = std::clamp(std::atoi(nextVal().c_str()), 15, 240);
    else if (k == "--bitrate") a.bitrateMbps = std::clamp(std::atoi(nextVal().c_str()), 1, 100);
    else if (k == "--duration") a.durationSec = std::clamp(std::atoi(nextVal().c_str()), 2, 3600);
    else if (k == "--encoder") a.encoderMode = ToLowerAscii(nextVal());
    else if (k == "--pacing") a.pacingMode = ToLowerAscii(nextVal());
    else if (k == "--wgc-mode") a.wgcMode = ToLowerAscii(nextVal());
    else if (k == "--cadence-tolerance-ms") a.cadenceToleranceMs = std::clamp(std::atof(nextVal().c_str()), 0.25, 8.0);
    else if (k == "--cadence-phase-lock") a.cadencePhaseLock = true;
    else if (k == "--encode-timeout-ms") a.encodeTimeoutMs = std::clamp(std::atoi(nextVal().c_str()), 20, 1000);
    else if (k == "--test-pli-sec") a.testPliSec = std::clamp(std::atoi(nextVal().c_str()), 0, 300);
    else if (k == "--rtp-mtu") a.rtpMtu = std::clamp(std::atoi(nextVal().c_str()), 512, 1460);
    else if (k == "--validate-bitstream") a.validateBitstream = true;
    else if (k == "--validate-decode") { a.validateBitstream = true; a.validateDecode = true; }
    else if (k == "--dump-h264") { a.validateBitstream = true; a.dumpH264Path = nextVal(); }
  }
  if (a.pacingMode != "uncapped") a.pacingMode = "paced";
  if (a.wgcMode != "event" && a.wgcMode != "poll") a.wgcMode = "auto";
  return a;
}

int SelectAdapterIndex(const std::vector<AdapterInfo>& adapters,
                       const std::string& requested,
                       const LUID* preferredLuid) {
  if (adapters.empty()) return -1;
  std::string lo = ToLowerAscii(requested);
  if (lo != "auto" && !lo.empty()) {
    for (const auto& ad : adapters) {
      if (ToLowerAscii(ad.luidStr) == lo || std::to_string(ad.index) == lo ||
          ToLowerAscii(ad.vendor) == lo) {
        return ad.index;
      }
    }
  }
  if (preferredLuid) {
    for (const auto& ad : adapters) {
      if (ad.luid.HighPart == preferredLuid->HighPart &&
          ad.luid.LowPart == preferredLuid->LowPart) {
        return ad.index;
      }
    }
  }
  for (const auto& ad : adapters) {
    if (!ad.isSoftware) return ad.index;
  }
  return 0;
}

// ---------------------------------------------------------------------------
// Capture Metrics & Helper: Safe Acquire -> Convert -> Encode with Backpressure
// ---------------------------------------------------------------------------

struct CaptureMetrics {
  bool ok = false;
  std::string error;
  std::string apiUsed;
  std::string targetDescription;
  std::string targetMatchStrategy;
  std::string targetHwndHex;
  std::string targetProcessName;
  int targetClientWidth = 0;
  int targetClientHeight = 0;
  bool targetMinimized = false;
  int wgcResizeEvents = 0;
  bool wgcItemClosed = false;
  std::string wgcEventMode;
  HRESULT wgcFrameArrivedRegisterHr = S_OK;
  HRESULT wgcClosedRegisterHr = S_OK;
  uint64_t wgcFrameArrivedCallbacks = 0;
  uint64_t wgcPollingFallbackIterations = 0;
  std::string memoryPath;
  bool crossAdapterDetected = false;
  UINT capturedWidth = 0;
  UINT capturedHeight = 0;
  double elapsedSec = 0.0;

  uint64_t apiDeliveredFrames = 0;
  uint64_t newContentFrames = 0;
  uint64_t repeatedFrames = 0;
  uint64_t staticWaitTimeouts = 0;
  uint64_t droppedFrames = 0;
  uint64_t accumulatedFrameDrops = 0;
  uint64_t pacingSkippedFrames = 0;
  uint64_t cadenceEarlyTightWindowSkips = 0;
  double cadenceToleranceMs = 0.5;
  bool cadencePhaseLock = false;

  BoundedMetricSeries interFrameMs;
  BoundedMetricSeries apiWaitMs;
  BoundedMetricSeries processingMs;
  BoundedMetricSeries cadenceEarlySkipDeltaMs;
  BoundedMetricSeries nv12PoolWaitMs;
  BoundedMetricSeries dxgiLockHoldMs;
};

void SubmitFrameToConvertAndEncode(ID3D11DeviceContext* context,
                                   ID3D11Texture2D* bgraTex,
                                   GpuVideoConverter* converter,
                                   NativeMfEncoder* encoder,
                                   uint64_t frameSeq,
                                   LONGLONG pts100ns,
                                   LONGLONG dur100ns,
                                   BoundedMetricSeries* poolWaitSeries = nullptr) {
  if (!converter) return;
  if (encoder) encoder->PumpAsyncEvents();

  double waitStart = QpcNowMs();
  int waitBudgetMs = encoder ? std::min(encoder->encodeTimeoutMs, 50) : 0;
  int slot = converter->pool.WaitAcquireForConvert(frameSeq, waitBudgetMs);
  if (poolWaitSeries) {
    poolWaitSeries->Push(std::max(0.0, QpcNowMs() - waitStart));
  }
  if (slot < 0) {
    converter->pool.backpressureExhausted++;
    if (encoder) {
      encoder->backpressureDrops++;
      encoder->droppedFrames++;
    }
    return;
  }

  HRESULT chr = S_OK;
  if (!converter->ConvertToSlot(bgraTex, slot, chr)) {
    converter->pool.ReleaseSlot(slot, false);
    if (encoder) encoder->droppedFrames++;
    return;
  }

  if (encoder) {
    encoder->EncodeNv12PoolSlot(context, converter->pool, slot, pts100ns, dur100ns);
  } else {
    converter->pool.ReleaseSlot(slot, false);
  }
}

int RunListMode(const std::vector<AdapterInfo>& adapters,
                const std::vector<MonitorInfo>& monitors,
                const std::vector<WindowInfo>& windows,
                const std::vector<EncoderCapabilityEntry>& encoders) {
  std::ostringstream oss;
  oss << "{\"ok\":true,\"mode\":\"list\",\"adapters\":[";
  for (size_t i = 0; i < adapters.size(); ++i) {
    const auto& a = adapters[i];
    if (i > 0) oss << ",";
    oss << "{\"index\":" << a.index
        << ",\"name\":\"" << JsonEscape(a.name) << "\""
        << ",\"vendor\":\"" << JsonEscape(a.vendor) << "\""
        << ",\"vendorId\":" << a.vendorId
        << ",\"deviceId\":" << a.deviceId
        << ",\"luid\":\"" << a.luidStr << "\""
        << ",\"driverVersion\":\"" << JsonEscape(a.driverVersion) << "\""
        << ",\"dedicatedVramMb\":" << a.dedicatedVramMb
        << ",\"isSoftware\":" << (a.isSoftware ? "true" : "false") << "}";
  }
  oss << "],\"monitors\":[";
  for (size_t i = 0; i < monitors.size(); ++i) {
    const auto& m = monitors[i];
    if (i > 0) oss << ",";
    oss << "{\"index\":" << m.index
        << ",\"deviceName\":\"" << JsonEscape(m.deviceName) << "\""
        << ",\"width\":" << m.width
        << ",\"height\":" << m.height
        << ",\"refreshHz\":" << m.refreshHz
        << ",\"isPrimary\":" << (m.isPrimary ? "true" : "false")
        << ",\"adapterIndex\":" << m.adapterIndex
        << ",\"adapterLuid\":\"" << m.adapterLuidStr << "\"}";
  }
  oss << "],\"windows\":[";
  for (size_t i = 0; i < windows.size(); ++i) {
    const auto& w = windows[i];
    if (i > 0) oss << ",";
    oss << "{\"hwnd\":\"" << FormatHwndHex(w.hwnd) << "\""
        << ",\"pid\":" << w.pid
        << ",\"processName\":\"" << JsonEscape(w.processName) << "\""
        << ",\"title\":\"" << JsonEscape(w.title) << "\""
        << ",\"width\":" << w.width
        << ",\"height\":" << w.height
        << ",\"clientWidth\":" << w.clientWidth
        << ",\"clientHeight\":" << w.clientHeight
        << ",\"isMinimized\":" << (w.isMinimized ? "true" : "false") << "}";
  }
  oss << "],\"encoders\":[";
  for (size_t i = 0; i < encoders.size(); ++i) {
    const auto& e = encoders[i];
    if (i > 0) oss << ",";
    oss << "{\"family\":\"" << JsonEscape(e.family) << "\""
        << ",\"codec\":\"" << JsonEscape(e.codec) << "\""
        << ",\"name\":\"" << JsonEscape(e.name) << "\""
        << ",\"vendorHint\":\"" << JsonEscape(e.vendorHint) << "\""
        << ",\"hardware\":" << (e.hardware ? "true" : "false")
        << ",\"detected\":" << (e.detected ? "true" : "false")
        << ",\"available\":" << (e.available ? "true" : "false")
        << ",\"initialized\":" << (e.initialized ? "true" : "false")
        << ",\"tested\":" << (e.tested ? "true" : "false")
        << ",\"physicallyValidated\":" << (e.physicallyValidated ? "true" : "false")
        << ",\"entrypointStatus\":\"" << JsonEscape(e.entrypointStatus) << "\""
        << ",\"reason\":\"" << JsonEscape(e.reason) << "\"}";
  }
  oss << "]}";
  std::cout << oss.str() << "\n";
  return 0;
}

HRESULT CreateD3d11ForAdapter(IDXGIAdapter1* adapter,
                              ComPtr<ID3D11Device>& dev,
                              ComPtr<ID3D11DeviceContext>& ctx) {
  UINT flags = D3D11_CREATE_DEVICE_BGRA_SUPPORT | D3D11_CREATE_DEVICE_VIDEO_SUPPORT;
  D3D_FEATURE_LEVEL levels[] = {D3D_FEATURE_LEVEL_11_1, D3D_FEATURE_LEVEL_11_0};
  D3D_FEATURE_LEVEL chosen{};
  HRESULT hr = D3D11CreateDevice(adapter, D3D_DRIVER_TYPE_UNKNOWN, nullptr, flags,
                                 levels, ARRAYSIZE(levels), D3D11_SDK_VERSION,
                                 &dev, &chosen, &ctx);
  if (FAILED(hr)) {
    flags = D3D11_CREATE_DEVICE_BGRA_SUPPORT;
    hr = D3D11CreateDevice(adapter, D3D_DRIVER_TYPE_UNKNOWN, nullptr, flags,
                           levels, ARRAYSIZE(levels), D3D11_SDK_VERSION,
                           &dev, &chosen, &ctx);
  }
  if (SUCCEEDED(hr)) {
    ComPtr<ID3D11Multithread> mt;
    if (SUCCEEDED(dev.As(&mt))) {
      mt->SetMultithreadProtected(TRUE);
    }
  }
  return hr;
}

// ---------------------------------------------------------------------------
// Agile COM/WinRT Event Handler for CreateFreeThreaded WGC (Fixes 0x8000001C)
// Implements ITypedEventHandler + IAgileObject + IMarshal (Free-Threaded Marshaler)
// with shared_ptr state lifetime so callbacks can NEVER dangle on teardown.
// ---------------------------------------------------------------------------

struct WgcSharedEventState {
  std::mutex mtx;
  std::condition_variable cv;
  std::atomic<bool> active{true};
  std::atomic<bool> stopFlag{false};
  std::atomic<bool> itemClosed{false};
  std::atomic<uint64_t> frameArrivedCallbacks{0};
  int pendingSignals = 0;
};

template <typename TSender, typename TArgs>
class AgileWgcEventHandler final
    : public ABI::Windows::Foundation::ITypedEventHandler<TSender, TArgs>,
      public IAgileObject {
 public:
  using Fn = std::function<HRESULT(std::shared_ptr<WgcSharedEventState>&)>;

  AgileWgcEventHandler(std::shared_ptr<WgcSharedEventState> state, Fn fn)
      : state_(std::move(state)), fn_(std::move(fn)) {}

  ~AgileWgcEventHandler() = default;

  HRESULT STDMETHODCALLTYPE QueryInterface(REFIID riid, void** ppv) override {
    if (!ppv) return E_POINTER;
    *ppv = nullptr;
    if (riid == __uuidof(IUnknown) ||
        riid == __uuidof(ABI::Windows::Foundation::ITypedEventHandler<TSender, TArgs>)) {
      *ppv = static_cast<ABI::Windows::Foundation::ITypedEventHandler<TSender, TArgs>*>(this);
      AddRef();
      return S_OK;
    }
    if (riid == __uuidof(IAgileObject)) {
      *ppv = static_cast<IAgileObject*>(this);
      AddRef();
      return S_OK;
    }
    if (riid == __uuidof(IMarshal)) {
      std::lock_guard<std::mutex> lk(ftmMtx_);
      if (!ftm_) {
        HRESULT hr = CoCreateFreeThreadedMarshaler(
            static_cast<ABI::Windows::Foundation::ITypedEventHandler<TSender, TArgs>*>(this),
            &ftm_);
        if (FAILED(hr)) return hr;
      }
      return ftm_->QueryInterface(riid, ppv);
    }
    return E_NOINTERFACE;
  }

  ULONG STDMETHODCALLTYPE AddRef() override {
    return static_cast<ULONG>(InterlockedIncrement(&refCount_));
  }

  ULONG STDMETHODCALLTYPE Release() override {
    ULONG count = static_cast<ULONG>(InterlockedDecrement(&refCount_));
    if (count == 0) {
      delete this;
    }
    return count;
  }

  HRESULT STDMETHODCALLTYPE Invoke(
      ABI::Windows::Graphics::Capture::IGraphicsCaptureItem*, TArgs) {
    return InvokeCore();
  }

  HRESULT STDMETHODCALLTYPE Invoke(
      ABI::Windows::Graphics::Capture::IDirect3D11CaptureFramePool*, TArgs) {
    return InvokeCore();
  }

  HRESULT InvokeCore() {
    auto st = state_;
    if (!st || !st->active.load(std::memory_order_acquire)) {
      return S_OK;
    }
    return fn_(st);
  }

 private:
  volatile LONG refCount_ = 1;
  std::shared_ptr<WgcSharedEventState> state_;
  Fn fn_;
  std::mutex ftmMtx_;
  ComPtr<IUnknown> ftm_;
};

// ---------------------------------------------------------------------------
// WGC Capture Loop (Agile FrameArrived fixing 0x8000001C + 2ms polling fallback)
// ---------------------------------------------------------------------------

void RunWgcLoop(const BenchArgs& args,
                const AdapterInfo& adapterInfo,
                IDXGIAdapter3* adapter3,
                ID3D11Device* device,
                ID3D11DeviceContext* context,
                HMONITOR targetMonitor,
                HWND targetWindow,
                GpuVideoConverter* converter,
                NativeMfEncoder* encoder,
                BitstreamIntegrityValidator* validator,
                ResourceTimelineSampler& resSampler,
                ScopedWindowsRealtimeSession* rtSession,
                CaptureMetrics& out) {
  namespace WGC = ABI::Windows::Graphics::Capture;
  namespace WDX = ABI::Windows::Graphics::DirectX;
  namespace WDX11 = ABI::Windows::Graphics::DirectX::Direct3D11;

  out.apiUsed = targetWindow ? "wgc-window" : "wgc-monitor";
  out.memoryPath = converter ? "vram-d3d11-copy-to-nv12" : "vram-d3d11-copy";

  if (targetWindow && !IsWindow(targetWindow)) {
    out.error = "HWND alvo nao existe mais antes de iniciar captura WGC.";
    out.ok = false;
    return;
  }
  if (targetWindow && IsIconic(targetWindow)) {
    out.targetMinimized = true;
    out.error = "Janela alvo esta minimizada (IsIconic=true). Restaure a janela do jogo antes de capturar via WGC.";
    out.ok = false;
    return;
  }

  HSTRING classItem = nullptr;
  WindowsCreateString(RuntimeClass_Windows_Graphics_Capture_GraphicsCaptureItem,
                      static_cast<UINT32>(wcslen(RuntimeClass_Windows_Graphics_Capture_GraphicsCaptureItem)),
                      &classItem);
  ComPtr<IGraphicsCaptureItemInterop> interop;
  HRESULT hr = RoGetActivationFactory(classItem, IID_PPV_ARGS(&interop));
  WindowsDeleteString(classItem);
  if (FAILED(hr)) {
    out.error = "IGraphicsCaptureItemInterop indisponivel (" + FormatHr(hr) + ")";
    return;
  }

  ComPtr<WGC::IGraphicsCaptureItem> item;
  if (targetWindow) {
    // STRICT: never silently fall back to monitor capture when wgc-window was requested!
    hr = interop->CreateForWindow(targetWindow, IID_PPV_ARGS(&item));
  } else {
    hr = interop->CreateForMonitor(targetMonitor, IID_PPV_ARGS(&item));
  }
  if (FAILED(hr) || !item) {
    out.error = "Falha ao criar GraphicsCaptureItem WGC (" + FormatHr(hr) + ")";
    return;
  }

  ABI::Windows::Graphics::SizeInt32 itemSize{};
  hr = item->get_Size(&itemSize);
  if (FAILED(hr) || itemSize.Width <= 0 || itemSize.Height <= 0) {
    out.error = "Tamanho invalido reportado pelo WGC (" + std::to_string(itemSize.Width) +
                "x" + std::to_string(itemSize.Height) + ", hr=" + FormatHr(hr) +
                "). Verifique se a janela esta minimizada ou oculta.";
    return;
  }
  out.capturedWidth = static_cast<UINT>(itemSize.Width);
  out.capturedHeight = static_cast<UINT>(itemSize.Height);

  ComPtr<IDXGIDevice> dxgiDevice;
  hr = device->QueryInterface(IID_PPV_ARGS(&dxgiDevice));
  if (FAILED(hr) || !dxgiDevice) {
    out.error = "QueryInterface(IDXGIDevice) falhou (" + FormatHr(hr) + ")";
    return;
  }
  ComPtr<IInspectable> inspectableDev;
  hr = CreateDirect3D11DeviceFromDXGIDevice(dxgiDevice.Get(), &inspectableDev);
  if (FAILED(hr)) {
    out.error = "CreateDirect3D11DeviceFromDXGIDevice falhou (" + FormatHr(hr) + ")";
    return;
  }
  ComPtr<WDX11::IDirect3DDevice> winrtDevice;
  hr = inspectableDev.As(&winrtDevice);
  if (FAILED(hr) || !winrtDevice) {
    out.error = "Conversao para IDirect3DDevice WinRT falhou (" + FormatHr(hr) + ")";
    return;
  }

  HSTRING classPool = nullptr;
  WindowsCreateString(RuntimeClass_Windows_Graphics_Capture_Direct3D11CaptureFramePool,
                      static_cast<UINT32>(wcslen(RuntimeClass_Windows_Graphics_Capture_Direct3D11CaptureFramePool)),
                      &classPool);
  ComPtr<WGC::IDirect3D11CaptureFramePoolStatics2> poolStatics;
  hr = RoGetActivationFactory(classPool, IID_PPV_ARGS(&poolStatics));
  WindowsDeleteString(classPool);
  if (FAILED(hr)) {
    out.error = "Direct3D11CaptureFramePoolStatics2::CreateFreeThreaded indisponivel (" + FormatHr(hr) + ")";
    return;
  }

  ComPtr<WGC::IDirect3D11CaptureFramePool> framePool;
  hr = poolStatics->CreateFreeThreaded(
      winrtDevice.Get(),
      WDX::DirectXPixelFormat_B8G8R8A8UIntNormalized,
      2,  // bounded 2-frame pool prioritizes freshness and prevents queue accumulation
      itemSize,
      &framePool);
  if (FAILED(hr)) {
    out.error = "CreateFreeThreaded falhou (" + FormatHr(hr) + ")";
    return;
  }

  static constexpr int kVramRing = 3;
  ComPtr<ID3D11Texture2D> vramRing[kVramRing];
  auto allocVramRing = [&](UINT w, UINT h) {
    D3D11_TEXTURE2D_DESC rDesc{};
    rDesc.Width = w;
    rDesc.Height = h;
    rDesc.MipLevels = 1;
    rDesc.ArraySize = 1;
    rDesc.Format = DXGI_FORMAT_B8G8R8A8_UNORM;
    rDesc.SampleDesc.Count = 1;
    rDesc.Usage = D3D11_USAGE_DEFAULT;
    rDesc.BindFlags = D3D11_BIND_SHADER_RESOURCE | D3D11_BIND_RENDER_TARGET;
    for (int i = 0; i < kVramRing; ++i) {
      vramRing[i].Reset();
      device->CreateTexture2D(&rDesc, nullptr, &vramRing[i]);
    }
    if (converter) converter->ClearInputViewCache();
  };
  allocVramRing(out.capturedWidth, out.capturedHeight);

  if (converter) {
    std::string convErr;
    UINT dstW = args.width > 0 ? static_cast<UINT>(args.width) : out.capturedWidth;
    UINT dstH = args.height > 0 ? static_cast<UINT>(args.height) : out.capturedHeight;
    if (FAILED(converter->Init(device, context, out.capturedWidth, out.capturedHeight, dstW, dstH, convErr))) {
      out.error = convErr;
      return;
    }
  }
  if (encoder) {
    std::string encErr;
    UINT dstW = args.width > 0 ? static_cast<UINT>(args.width) : out.capturedWidth;
    UINT dstH = args.height > 0 ? static_cast<UINT>(args.height) : out.capturedHeight;
    if (FAILED(encoder->Init(device, adapterInfo.luid, adapterInfo.vendor,
                             dstW, dstH, static_cast<UINT>(args.fps),
                             static_cast<UINT>(args.bitrateMbps), args.encoderMode,
                             args.encodeTimeoutMs, validator, encErr))) {
      out.error = encErr;
      return;
    }
  }

  auto sharedState = std::make_shared<WgcSharedEventState>();

  EventRegistrationToken closedToken{};
  bool closedRegistered = false;
  ComPtr<ABI::Windows::Foundation::ITypedEventHandler<WGC::GraphicsCaptureItem*, IInspectable*>> closedHandler;
  closedHandler.Attach(new AgileWgcEventHandler<WGC::GraphicsCaptureItem*, IInspectable*>(
      sharedState, [](std::shared_ptr<WgcSharedEventState>& st) -> HRESULT {
        st->itemClosed.store(true, std::memory_order_release);
        st->stopFlag.store(true, std::memory_order_release);
        st->cv.notify_all();
        return S_OK;
      }));
  out.wgcClosedRegisterHr = item->add_Closed(closedHandler.Get(), &closedToken);
  if (SUCCEEDED(out.wgcClosedRegisterHr)) {
    closedRegistered = true;
  }

  EventRegistrationToken frameToken{};
  bool frameArrivedRegistered = false;
  bool usePollingFallback = (args.wgcMode == "poll");
  ComPtr<ABI::Windows::Foundation::ITypedEventHandler<WGC::Direct3D11CaptureFramePool*, IInspectable*>> frameHandler;

  if (!usePollingFallback) {
    frameHandler.Attach(new AgileWgcEventHandler<WGC::Direct3D11CaptureFramePool*, IInspectable*>(
        sharedState, [](std::shared_ptr<WgcSharedEventState>& st) -> HRESULT {
          {
            std::lock_guard<std::mutex> lk(st->mtx);
            st->pendingSignals++;
          }
          st->frameArrivedCallbacks.fetch_add(1, std::memory_order_relaxed);
          st->cv.notify_one();
          return S_OK;
        }));
    out.wgcFrameArrivedRegisterHr = framePool->add_FrameArrived(frameHandler.Get(), &frameToken);
    if (SUCCEEDED(out.wgcFrameArrivedRegisterHr)) {
      frameArrivedRegistered = true;
      out.wgcEventMode = "agile-frame-arrived";
    } else if (args.wgcMode == "event") {
      sharedState->active.store(false, std::memory_order_release);
      if (closedRegistered) item->remove_Closed(closedToken);
      ComPtr<ABI::Windows::Foundation::IClosable> closePool;
      if (SUCCEEDED(framePool.As(&closePool))) closePool->Close();
      out.error = "WGC add_FrameArrived falhou em modo estrito --wgc-mode event (" +
                  FormatHr(out.wgcFrameArrivedRegisterHr) + ").";
      out.ok = false;
      return;
    } else {
      // Preserve proven Etapa 3 2ms frame-pool polling fallback if agile registration ever fails
      usePollingFallback = true;
      out.wgcEventMode = "polling-fallback-2ms";
    }
  } else {
    out.wgcEventMode = "polling-fallback-2ms";
  }

  ComPtr<WGC::IGraphicsCaptureSession> session;
  hr = framePool->CreateCaptureSession(item.Get(), &session);
  if (FAILED(hr)) {
    sharedState->active.store(false, std::memory_order_release);
    if (frameArrivedRegistered) framePool->remove_FrameArrived(frameToken);
    if (closedRegistered) item->remove_Closed(closedToken);
    ComPtr<ABI::Windows::Foundation::IClosable> closePool;
    if (SUCCEEDED(framePool.As(&closePool))) closePool->Close();
    out.error = "CreateCaptureSession falhou (" + FormatHr(hr) + ")";
    return;
  }

  hr = session->StartCapture();
  if (FAILED(hr)) {
    sharedState->active.store(false, std::memory_order_release);
    if (frameArrivedRegistered) framePool->remove_FrameArrived(frameToken);
    if (closedRegistered) item->remove_Closed(closedToken);
    ComPtr<ABI::Windows::Foundation::IClosable> closeSession;
    if (SUCCEEDED(session.As(&closeSession))) closeSession->Close();
    ComPtr<ABI::Windows::Foundation::IClosable> closePool;
    if (SUCCEEDED(framePool.As(&closePool))) closePool->Close();
    out.error = "StartCapture falhou (" + FormatHr(hr) + ")";
    return;
  }

  double startMs = QpcNowMs();
  double endMs = startMs + static_cast<double>(args.durationSec) * 1000.0;
  double lastFrameMs = -1.0;
  double lastEmitMs = -1.0;
  double nextPliTestMs = (args.testPliSec > 0) ? (startMs + static_cast<double>(args.testPliSec) * 1000.0) : -1.0;
  int64_t lastSysTime = -1;
  int ringCursor = 0;
  uint64_t emitSeq = 0;
  ABI::Windows::Graphics::SizeInt32 poolSize = itemSize;

  FrameCadenceController cadence{};
  cadence.Start(args.fps, args.pacingMode == "paced", startMs,
                args.cadenceToleranceMs, args.cadencePhaseLock);
  out.cadenceToleranceMs = cadence.leadToleranceMs;
  out.cadencePhaseLock = cadence.phaseLockToFirstFrame;

  HighResWaitableTimer pollTimer;
  double lastFgSampleMs = startMs;

  while (!sharedState->stopFlag.load(std::memory_order_acquire) && QpcNowMs() < endMs) {
    resSampler.MaybeSamplePeriodic(adapter3);
    if (rtSession) {
      double fgNow = QpcNowMs();
      if (fgNow - lastFgSampleMs >= 1000.0) {
        rtSession->SampleForegroundState();
        lastFgSampleMs = fgNow;
      }
    }
    if (encoder) {
      encoder->PumpAsyncEvents();
      if (nextPliTestMs > 0.0 && QpcNowMs() >= nextPliTestMs) {
        encoder->RequestKeyFrame();
        nextPliTestMs += static_cast<double>(args.testPliSec) * 1000.0;
      }
    }

    if (targetWindow) {
      if (!IsWindow(targetWindow)) {
        out.wgcItemClosed = true;
        break;
      }
      if (IsIconic(targetWindow)) {
        out.targetMinimized = true;
        out.staticWaitTimeouts++;
        pollTimer.WaitMs(20.0);
        continue;
      }
    }

    double wait0 = QpcNowMs();
    if (!usePollingFallback) {
      DWORD waitMs = static_cast<DWORD>(std::min<double>(16.0, std::max<double>(1.0, endMs - wait0)));
      bool gotSignal = false;
      {
        std::unique_lock<std::mutex> lk(sharedState->mtx);
        gotSignal = sharedState->cv.wait_for(lk, std::chrono::milliseconds(waitMs), [&]() {
          return sharedState->pendingSignals > 0 || sharedState->stopFlag.load(std::memory_order_acquire);
        });
        if (sharedState->pendingSignals > 0) sharedState->pendingSignals = 0;
      }
      if (sharedState->itemClosed.load(std::memory_order_acquire)) {
        out.wgcItemClosed = true;
        break;
      }
      if (!gotSignal) {
        // Still drain TryGetNextFrame once on timeout in case a frame arrived before wait_for
        ComPtr<WGC::IDirect3D11CaptureFrame> probeFrame;
        if (FAILED(framePool->TryGetNextFrame(&probeFrame)) || !probeFrame) {
          out.staticWaitTimeouts++;
          continue;
        }
        // Re-enter processing using probeFrame
        double wait1 = QpcNowMs();
        out.apiWaitMs.Push(wait1 - wait0);
        out.apiDeliveredFrames++;
        ComPtr<WGC::IDirect3D11CaptureFrame> newestFrame = probeFrame;
        ComPtr<WGC::IDirect3D11CaptureFrame> nextFrame;
        while (SUCCEEDED(framePool->TryGetNextFrame(&nextFrame)) && nextFrame) {
          out.apiDeliveredFrames++;
          // Stale frame accumulated in WGC pool (NOT cadence pacing skip!)
          out.accumulatedFrameDrops++;
          newestFrame = nextFrame;
          nextFrame.Reset();
        }
        double proc0 = QpcNowMs();
        ABI::Windows::Graphics::SizeInt32 contentSize{};
        if (SUCCEEDED(newestFrame->get_ContentSize(&contentSize)) &&
            contentSize.Width > 0 && contentSize.Height > 0 &&
            (contentSize.Width != poolSize.Width || contentSize.Height != poolSize.Height)) {
          poolSize = contentSize;
          out.capturedWidth = static_cast<UINT>(contentSize.Width);
          out.capturedHeight = static_cast<UINT>(contentSize.Height);
          out.wgcResizeEvents++;
          if (SUCCEEDED(framePool->Recreate(winrtDevice.Get(), WDX::DirectXPixelFormat_B8G8R8A8UIntNormalized, 2, poolSize))) {
            allocVramRing(out.capturedWidth, out.capturedHeight);
          }
        }
        ABI::Windows::Foundation::TimeSpan sysTs{};
        newestFrame->get_SystemRelativeTime(&sysTs);
        if (lastSysTime >= 0 && sysTs.Duration == lastSysTime) {
          out.repeatedFrames++;
        } else {
          out.newContentFrames++;
          lastSysTime = sysTs.Duration;
          if (lastFrameMs >= 0.0) out.interFrameMs.Push(proc0 - lastFrameMs);
          lastFrameMs = proc0;
        }
        if (cadence.ShouldEmitAt(proc0)) {
          ComPtr<WDX11::IDirect3DSurface> surface;
          if (SUCCEEDED(newestFrame->get_Surface(&surface)) && surface) {
            ComPtr<Windows::Graphics::DirectX::Direct3D11::IDirect3DDxgiInterfaceAccess> access;
            if (SUCCEEDED(surface.As(&access))) {
              ComPtr<ID3D11Texture2D> srcTex;
              if (SUCCEEDED(access->GetInterface(IID_PPV_ARGS(&srcTex))) && srcTex) {
                D3D11_TEXTURE2D_DESC sd{};
                srcTex->GetDesc(&sd);
                ID3D11Texture2D* targetTex = vramRing[ringCursor].Get();
                ringCursor = (ringCursor + 1) % kVramRing;
                if (targetTex) {
                  if (sd.Width == out.capturedWidth && sd.Height == out.capturedHeight) {
                    context->CopyResource(targetTex, srcTex.Get());
                  } else {
                    D3D11_BOX box{0, 0, 0, std::min(sd.Width, out.capturedWidth),
                                  std::min(sd.Height, out.capturedHeight), 1};
                    context->CopySubresourceRegion(targetTex, 0, 0, 0, 0, srcTex.Get(), 0, &box);
                  }
                  if (converter) {
                    LONGLONG pts = cadence.ComputePts100ns(proc0);
                    LONGLONG dur = cadence.ComputeDuration100ns(lastEmitMs, proc0);
                    SubmitFrameToConvertAndEncode(context, targetTex, converter, encoder, ++emitSeq, pts, dur,
                                                  &out.nv12PoolWaitMs);
                  }
                }
              }
            }
          }
          lastEmitMs = proc0;
        }
        out.processingMs.Push(QpcNowMs() - proc0);
        newestFrame.Reset();
        continue;
      }
    }

    // Drain WGC pool keeping ONLY the freshest frame to prevent latency queue buildup
    ComPtr<WGC::IDirect3D11CaptureFrame> newestFrame;
    ComPtr<WGC::IDirect3D11CaptureFrame> nextFrame;
    while (SUCCEEDED(framePool->TryGetNextFrame(&nextFrame)) && nextFrame) {
      out.apiDeliveredFrames++;
      if (newestFrame) {
        // Stale frame accumulated in WGC pool (NEVER miscounted as pacingSkippedFrames!)
        out.accumulatedFrameDrops++;
      }
      newestFrame = nextFrame;
      nextFrame.Reset();
    }
    if (!newestFrame) {
      if (usePollingFallback) {
        out.wgcPollingFallbackIterations++;
        pollTimer.WaitMs(2.0);
      }
      continue;
    }

    double wait1 = QpcNowMs();
    out.apiWaitMs.Push(wait1 - wait0);

    double proc0 = QpcNowMs();
    ABI::Windows::Graphics::SizeInt32 contentSize{};
    if (SUCCEEDED(newestFrame->get_ContentSize(&contentSize)) &&
        contentSize.Width > 0 && contentSize.Height > 0 &&
        (contentSize.Width != poolSize.Width || contentSize.Height != poolSize.Height)) {
      poolSize = contentSize;
      out.capturedWidth = static_cast<UINT>(contentSize.Width);
      out.capturedHeight = static_cast<UINT>(contentSize.Height);
      out.wgcResizeEvents++;
      if (SUCCEEDED(framePool->Recreate(winrtDevice.Get(), WDX::DirectXPixelFormat_B8G8R8A8UIntNormalized, 2, poolSize))) {
        allocVramRing(out.capturedWidth, out.capturedHeight);
      }
    }

    ABI::Windows::Foundation::TimeSpan sysTs{};
    newestFrame->get_SystemRelativeTime(&sysTs);
    if (lastSysTime >= 0 && sysTs.Duration == lastSysTime) {
      out.repeatedFrames++;
    } else {
      out.newContentFrames++;
      lastSysTime = sysTs.Duration;
      if (lastFrameMs >= 0.0) {
        out.interFrameMs.Push(proc0 - lastFrameMs);
      }
      lastFrameMs = proc0;
    }

    if (cadence.ShouldEmitAt(proc0)) {
      ComPtr<WDX11::IDirect3DSurface> surface;
      if (SUCCEEDED(newestFrame->get_Surface(&surface)) && surface) {
        ComPtr<Windows::Graphics::DirectX::Direct3D11::IDirect3DDxgiInterfaceAccess> access;
        if (SUCCEEDED(surface.As(&access))) {
          ComPtr<ID3D11Texture2D> srcTex;
          if (SUCCEEDED(access->GetInterface(IID_PPV_ARGS(&srcTex))) && srcTex) {
            D3D11_TEXTURE2D_DESC sd{};
            srcTex->GetDesc(&sd);
            ID3D11Texture2D* targetTex = vramRing[ringCursor].Get();
            ringCursor = (ringCursor + 1) % kVramRing;
            if (targetTex) {
              if (sd.Width == out.capturedWidth && sd.Height == out.capturedHeight) {
                context->CopyResource(targetTex, srcTex.Get());
              } else {
                D3D11_BOX box{0, 0, 0, std::min(sd.Width, out.capturedWidth),
                              std::min(sd.Height, out.capturedHeight), 1};
                context->CopySubresourceRegion(targetTex, 0, 0, 0, 0, srcTex.Get(), 0, &box);
              }
              if (converter) {
                LONGLONG pts = cadence.ComputePts100ns(proc0);
                LONGLONG dur = cadence.ComputeDuration100ns(lastEmitMs, proc0);
                SubmitFrameToConvertAndEncode(context, targetTex, converter, encoder, ++emitSeq, pts, dur,
                                              &out.nv12PoolWaitMs);
              }
            }
          }
        }
      }
      lastEmitMs = proc0;
    }

    double proc1 = QpcNowMs();
    out.processingMs.Push(proc1 - proc0);
    newestFrame.Reset();
  }

  // Deterministic teardown: disarm shared state BEFORE removing tokens & closing WinRT objects
  sharedState->active.store(false, std::memory_order_release);
  sharedState->stopFlag.store(true, std::memory_order_release);
  out.wgcFrameArrivedCallbacks = sharedState->frameArrivedCallbacks.load(std::memory_order_relaxed);
  out.pacingSkippedFrames = cadence.pacingSkippedFrames;
  out.cadenceEarlyTightWindowSkips = cadence.earlyTightWindowSkips;
  out.cadenceEarlySkipDeltaMs = cadence.earlySkipDeltaMs;
  if (frameArrivedRegistered) framePool->remove_FrameArrived(frameToken);
  if (closedRegistered) item->remove_Closed(closedToken);
  ComPtr<ABI::Windows::Foundation::IClosable> closeSession;
  if (SUCCEEDED(session.As(&closeSession))) closeSession->Close();
  ComPtr<ABI::Windows::Foundation::IClosable> closePool;
  if (SUCCEEDED(framePool.As(&closePool))) closePool->Close();

  if (converter) converter->HarvestReadyQueries();
  if (encoder) encoder->DrainAndShutdown();

  out.elapsedSec = std::max(0.001, (QpcNowMs() - startMs) / 1000.0);
  // HARD RULE: NEVER mark a capture with 0 frames as success!
  if (out.apiDeliveredFrames == 0) {
    out.ok = false;
    out.error = "WGC entregou 0 quadros durante " + std::to_string(args.durationSec) +
                "s para alvo '" + out.targetDescription + "' (" + out.targetHwndHex +
                ", estrategia=" + out.targetMatchStrategy + ", modoWgc=" + out.wgcEventMode +
                ", addFrameArrivedHr=" + FormatHr(out.wgcFrameArrivedRegisterHr) +
                "). Verifique se a janela correta do jogo esta selecionada (use --hwnd de --list), nao minimizada e renderizando ativamente.";
  } else {
    out.ok = out.error.empty();
  }
}

// ---------------------------------------------------------------------------
// DXGI Desktop Duplication Loop (Monitor-only, Drift-Free Cadence & Freshness)
// ---------------------------------------------------------------------------

void RunDxgiDuplicationLoop(const BenchArgs& args,
                            const AdapterInfo& adapterInfo,
                            IDXGIAdapter3* adapter3,
                            ID3D11Device* device,
                            ID3D11DeviceContext* context,
                            IDXGIOutput* output,
                            GpuVideoConverter* converter,
                            NativeMfEncoder* encoder,
                            BitstreamIntegrityValidator* validator,
                            ResourceTimelineSampler& resSampler,
                            ScopedWindowsRealtimeSession* rtSession,
                            CaptureMetrics& out) {
  out.apiUsed = "dxgi";
  out.memoryPath = converter ? "vram-d3d11-copy-to-nv12" : "vram-d3d11-copy";

  ComPtr<IDXGIOutput1> output1;
  HRESULT hr = output->QueryInterface(IID_PPV_ARGS(&output1));
  if (FAILED(hr)) {
    out.error = "IDXGIOutput1 indisponivel (" + FormatHr(hr) + ")";
    return;
  }

  ComPtr<IDXGIOutputDuplication> dup;
  hr = output1->DuplicateOutput(device, &dup);
  if (FAILED(hr)) {
    out.error = "DuplicateOutput falhou (" + FormatHr(hr) +
                ") — verifique se o adaptador D3D11 corresponde ao monitor (cross-adapter) ou se outro processo bloqueou a duplicacao.";
    return;
  }

  DXGI_OUTDUPL_DESC ddesc{};
  dup->GetDesc(&ddesc);
  out.capturedWidth = ddesc.ModeDesc.Width;
  out.capturedHeight = ddesc.ModeDesc.Height;

  static constexpr int kVramRing = 3;
  ComPtr<ID3D11Texture2D> vramRing[kVramRing];
  D3D11_TEXTURE2D_DESC rDesc{};
  rDesc.Width = out.capturedWidth;
  rDesc.Height = out.capturedHeight;
  rDesc.MipLevels = 1;
  rDesc.ArraySize = 1;
  rDesc.Format = DXGI_FORMAT_B8G8R8A8_UNORM;
  rDesc.SampleDesc.Count = 1;
  rDesc.Usage = D3D11_USAGE_DEFAULT;
  rDesc.BindFlags = D3D11_BIND_SHADER_RESOURCE | D3D11_BIND_RENDER_TARGET;
  for (int i = 0; i < kVramRing; ++i) {
    device->CreateTexture2D(&rDesc, nullptr, &vramRing[i]);
  }

  if (converter) {
    std::string convErr;
    UINT dstW = args.width > 0 ? static_cast<UINT>(args.width) : out.capturedWidth;
    UINT dstH = args.height > 0 ? static_cast<UINT>(args.height) : out.capturedHeight;
    if (FAILED(converter->Init(device, context, out.capturedWidth, out.capturedHeight, dstW, dstH, convErr))) {
      out.error = convErr;
      return;
    }
  }
  if (encoder) {
    std::string encErr;
    UINT dstW = args.width > 0 ? static_cast<UINT>(args.width) : out.capturedWidth;
    UINT dstH = args.height > 0 ? static_cast<UINT>(args.height) : out.capturedHeight;
    if (FAILED(encoder->Init(device, adapterInfo.luid, adapterInfo.vendor,
                             dstW, dstH, static_cast<UINT>(args.fps),
                             static_cast<UINT>(args.bitrateMbps), args.encoderMode,
                             args.encodeTimeoutMs, validator, encErr))) {
      out.error = encErr;
      return;
    }
  }

  double startMs = QpcNowMs();
  double endMs = startMs + static_cast<double>(args.durationSec) * 1000.0;
  double lastNewMs = -1.0;
  double lastEmitMs = -1.0;
  double nextPliTestMs = (args.testPliSec > 0) ? (startMs + static_cast<double>(args.testPliSec) * 1000.0) : -1.0;
  int ringCursor = 0;
  uint64_t emitSeq = 0;

  FrameCadenceController cadence{};
  cadence.Start(args.fps, args.pacingMode == "paced", startMs,
                args.cadenceToleranceMs, args.cadencePhaseLock);
  out.cadenceToleranceMs = cadence.leadToleranceMs;
  out.cadencePhaseLock = cadence.phaseLockToFirstFrame;

  double lastFgSampleMs = startMs;
  while (QpcNowMs() < endMs) {
    resSampler.MaybeSamplePeriodic(adapter3);
    if (rtSession) {
      double fgNow = QpcNowMs();
      if (fgNow - lastFgSampleMs >= 1000.0) {
        rtSession->SampleForegroundState();
        lastFgSampleMs = fgNow;
      }
    }
    if (encoder) {
      encoder->PumpAsyncEvents();
      if (nextPliTestMs > 0.0 && QpcNowMs() >= nextPliTestMs) {
        encoder->RequestKeyFrame();
        nextPliTestMs += static_cast<double>(args.testPliSec) * 1000.0;
      }
    }

    DXGI_OUTDUPL_FRAME_INFO fi{};
    ComPtr<IDXGIResource> res;
    double w0 = QpcNowMs();
    // Preserves exact validated 30-minute Etapa 3 Windows DXGI fix (independent of output cadence)
    DWORD waitMs = static_cast<DWORD>(std::clamp(endMs - w0, 1.0, 25.0));
    hr = dup->AcquireNextFrame(waitMs, &fi, &res);
    double w1 = QpcNowMs();

    if (hr == DXGI_ERROR_WAIT_TIMEOUT) {
      out.staticWaitTimeouts++;
      continue;
    }
    if (hr == DXGI_ERROR_ACCESS_LOST) {
      out.error = "DXGI_ERROR_ACCESS_LOST durante captura (possivel troca de modo Fullscreen exclusivo / UAC).";
      break;
    }
    if (FAILED(hr)) {
      out.error = "AcquireNextFrame falhou (" + FormatHr(hr) + ")";
      break;
    }

    out.apiWaitMs.Push(w1 - w0);
    double p0 = QpcNowMs();
    out.apiDeliveredFrames++;

    bool hasNewImage = (fi.LastPresentTime.QuadPart > 0 || fi.AccumulatedFrames > 0);
    if (!hasNewImage) {
      out.repeatedFrames++;
    } else {
      out.newContentFrames++;
      if (fi.AccumulatedFrames > 1) {
        out.droppedFrames += (fi.AccumulatedFrames - 1);
        out.accumulatedFrameDrops += (fi.AccumulatedFrames - 1);
      }
      if (lastNewMs >= 0.0) {
        out.interFrameMs.Push(p0 - lastNewMs);
      }
      lastNewMs = p0;

      // Apply cadence control ONLY before GPU conversion & encoding (never limits game/DXGI freshness)
      ID3D11Texture2D* copiedTargetTex = nullptr;
      LONGLONG emitPts = 0;
      LONGLONG emitDur = 0;
      if (cadence.ShouldEmitAt(p0)) {
        ComPtr<ID3D11Texture2D> srcTex;
        if (SUCCEEDED(res.As(&srcTex)) && srcTex) {
          ID3D11Texture2D* targetTex = vramRing[ringCursor].Get();
          ringCursor = (ringCursor + 1) % kVramRing;
          context->CopyResource(targetTex, srcTex.Get());
          copiedTargetTex = targetTex;
          emitPts = cadence.ComputePts100ns(p0);
          emitDur = cadence.ComputeDuration100ns(lastEmitMs, p0);
        }
        lastEmitMs = p0;
      }

      // Release DXGI Desktop Duplication lock IMMEDIATELY after CopyResource, BEFORE
      // VideoProcessorBlt / context->Flush() / encoder submission, eliminating D3D11/DWM contention!
      res.Reset();
      dup->ReleaseFrame();
      out.dxgiLockHoldMs.Push(std::max(0.0, QpcNowMs() - p0));

      if (copiedTargetTex && converter) {
        SubmitFrameToConvertAndEncode(context, copiedTargetTex, converter, encoder, ++emitSeq, emitPts, emitDur,
                                      &out.nv12PoolWaitMs);
      }
      double p1 = QpcNowMs();
      out.processingMs.Push(p1 - p0);
      continue;
    }

    res.Reset();
    dup->ReleaseFrame();
    out.dxgiLockHoldMs.Push(std::max(0.0, QpcNowMs() - p0));
    double p1 = QpcNowMs();
    out.processingMs.Push(p1 - p0);
  }

  out.pacingSkippedFrames = cadence.pacingSkippedFrames;
  out.cadenceEarlyTightWindowSkips = cadence.earlyTightWindowSkips;
  out.cadenceEarlySkipDeltaMs = cadence.earlySkipDeltaMs;
  if (converter) converter->HarvestReadyQueries();
  if (encoder) encoder->DrainAndShutdown();
  out.elapsedSec = std::max(0.001, (QpcNowMs() - startMs) / 1000.0);

  if (out.error.empty() && out.apiDeliveredFrames == 0) {
    out.error = "DXGI Desktop Duplication entregou 0 quadros durante " + std::to_string(args.durationSec) + "s.";
  }
  out.ok = out.error.empty();
}

}  // namespace

int main(int argc, char** argv) {
  BenchArgs args = ParseArgs(argc, argv);

  HRESULT roHr = RoInitialize(RO_INIT_MULTITHREADED);
  bool didRoInit = SUCCEEDED(roHr);
  HRESULT mfHr = MFStartup(MF_VERSION, MFSTARTUP_NOSOCKET);
  bool didMfInit = SUCCEEDED(mfHr);

  std::vector<AdapterInfo> adapters;
  std::vector<MonitorInfo> monitors;
  EnumerateAdaptersAndMonitors(adapters, monitors);
  std::vector<WindowInfo> windows = EnumerateVisibleWindows();

  int exitCode = 0;
  if (args.mode == "list") {
    std::vector<EncoderCapabilityEntry> encoders = ProbeEncoders("", false, false);
    exitCode = RunListMode(adapters, monitors, windows, encoders);
  } else {
    const MonitorInfo* chosenMon = nullptr;
    const WindowInfo* chosenWin = nullptr;
    WindowMatchResult winMatch{};
    LUID targetLuid{};
    bool hasTargetLuid = false;
    std::string targetDesc;

    if (args.mode == "capture" || args.mode == "combined" || args.mode == "rtp-loopback") {
      if (args.api == "dxgi" && (!args.windowQuery.empty() || !args.hwndQuery.empty())) {
        std::cout << "{\"ok\":false,\"error\":\"DXGI Desktop Duplication captura apenas monitores inteiros; utilize --api wgc-window com --window ou --hwnd para captura isolada de janela.\"}\n";
        if (didMfInit) MFShutdown();
        if (didRoInit) RoUninitialize();
        return 2;
      }
      if (args.api == "wgc-window") {
        winMatch = MatchWindowStrict(windows, args.hwndQuery, args.windowQuery);
        chosenWin = winMatch.window;
        if (!chosenWin) {
          std::cout << "{\"ok\":false,\"error\":\"Janela nao encontrada para --window '"
                    << JsonEscape(args.windowQuery) << "' / --hwnd '" << JsonEscape(args.hwndQuery)
                    << "'. Execute --list para ver os HWNDs exatos das janelas disponiveis.\"}\n";
          if (didMfInit) MFShutdown();
          if (didRoInit) RoUninitialize();
          return 2;
        }
        targetDesc = chosenWin->processName + " | " + chosenWin->title;
        for (const auto& m : monitors) {
          if (m.hMonitor == chosenWin->hMonitor) {
            targetLuid = m.adapterLuid;
            hasTargetLuid = true;
            break;
          }
        }
      } else {
        if (monitors.empty()) {
          std::cout << "{\"ok\":false,\"error\":\"Nenhum monitor DXGI ativo detectado.\"}\n";
          if (didMfInit) MFShutdown();
          if (didRoInit) RoUninitialize();
          return 2;
        }
        int idx = std::clamp(args.monitorIndex, 0, static_cast<int>(monitors.size() - 1));
        chosenMon = &monitors[static_cast<size_t>(idx)];
        targetLuid = chosenMon->adapterLuid;
        hasTargetLuid = true;
        targetDesc = chosenMon->deviceName + " (" + std::to_string(chosenMon->width) + "x" +
                     std::to_string(chosenMon->height) + "@" + std::to_string(chosenMon->refreshHz) + "Hz)";
      }
    }

    int adapterIdx = SelectAdapterIndex(adapters, args.adapter, hasTargetLuid ? &targetLuid : nullptr);
    if (adapterIdx < 0) {
      std::cout << "{\"ok\":false,\"error\":\"Nenhum adaptador DXGI encontrado.\"}\n";
      if (didMfInit) MFShutdown();
      if (didRoInit) RoUninitialize();
      return 2;
    }

    const AdapterInfo& selectedAdapter = adapters[static_cast<size_t>(adapterIdx)];
    bool crossAdapter = hasTargetLuid &&
                        (selectedAdapter.luid.HighPart != targetLuid.HighPart ||
                         selectedAdapter.luid.LowPart != targetLuid.LowPart);

    ComPtr<ID3D11Device> d3dDevice;
    ComPtr<ID3D11DeviceContext> d3dContext;
    HRESULT devHr = CreateD3d11ForAdapter(selectedAdapter.adapter.Get(), d3dDevice, d3dContext);
    if (FAILED(devHr)) {
      std::cout << "{\"ok\":false,\"error\":\"D3D11CreateDevice falhou (" << FormatHr(devHr) << ")\"}\n";
      if (didMfInit) MFShutdown();
      if (didRoInit) RoUninitialize();
      return 3;
    }

    // RAII session: disables Windows 11 EcoQoS & background timer resolution coalescing,
    // elevates process temporarily to ABOVE_NORMAL, pairs timeBeginPeriod(1), and registers MMCSS.
    // All changes are strictly process-scoped and automatically reverted on scope exit.
    ScopedWindowsRealtimeSession rtSession;
    ScopedMmcssThread mainMmcss(L"Capture");

    ComPtr<IDXGIAdapter3> adapter3;
    selectedAdapter.adapter.As(&adapter3);
    ResourceTimelineSampler resSampler{};
    resSampler.Start(adapter3.Get());

    CaptureMetrics capMetrics{};
    capMetrics.crossAdapterDetected = crossAdapter;
    capMetrics.targetDescription = targetDesc;
    if (chosenWin) {
      capMetrics.targetMatchStrategy = winMatch.strategy;
      capMetrics.targetHwndHex = FormatHwndHex(chosenWin->hwnd);
      capMetrics.targetProcessName = chosenWin->processName;
      capMetrics.targetClientWidth = chosenWin->clientWidth;
      capMetrics.targetClientHeight = chosenWin->clientHeight;
      capMetrics.targetMinimized = chosenWin->isMinimized;
    }

    GpuVideoConverter converter{};
    NativeMfEncoder encoder{};
    BitstreamIntegrityValidator validator{};
    Rfc6184RtpLoopbackSession rtpLoopback{};
    bool ranConverter = false;
    bool ranEncoder = false;
    bool ranRtpLoopback = false;
    double syntheticElapsedSec = 0.0;
    uint64_t syntheticFrames = 0;
    BoundedMetricSeries syntheticWaitMs;
    BoundedMetricSeries syntheticPoolWaitMs;
    std::string topError;

    bool isSyntheticMode = (args.mode == "convert" || args.mode == "encode");
    if (args.mode == "encode" || args.mode == "combined" || args.mode == "rtp-loopback") {
      validator.Init(args.validateBitstream || args.mode == "rtp-loopback", args.validateDecode,
                     isSyntheticMode, args.width, args.height, args.dumpH264Path);
    }

    if (args.mode == "capture") {
      if (args.api == "dxgi") {
        RunDxgiDuplicationLoop(args, selectedAdapter, adapter3.Get(),
                               d3dDevice.Get(), d3dContext.Get(),
                               chosenMon->output.Get(), nullptr, nullptr, nullptr,
                               resSampler, &rtSession, capMetrics);
      } else {
        RunWgcLoop(args, selectedAdapter, adapter3.Get(),
                   d3dDevice.Get(), d3dContext.Get(),
                   chosenMon ? chosenMon->hMonitor : nullptr,
                   chosenWin ? chosenWin->hwnd : nullptr,
                   nullptr, nullptr, nullptr, resSampler, &rtSession, capMetrics);
      }
      topError = capMetrics.error;
    } else if (args.mode == "combined" || args.mode == "rtp-loopback") {
      ranConverter = true;
      ranEncoder = true;
      if (args.mode == "rtp-loopback") {
        std::string rtpErr;
        if (!rtpLoopback.Start(static_cast<size_t>(args.rtpMtu), rtpErr)) {
          topError = rtpErr;
        } else {
          ranRtpLoopback = true;
          encoder.rtpLoopback = &rtpLoopback;
        }
      }
      if (topError.empty()) {
        if (args.api == "dxgi") {
          RunDxgiDuplicationLoop(args, selectedAdapter, adapter3.Get(),
                                 d3dDevice.Get(), d3dContext.Get(),
                                 chosenMon->output.Get(), &converter, &encoder,
                                 validator.enabled ? &validator : nullptr,
                                 resSampler, &rtSession, capMetrics);
        } else {
          RunWgcLoop(args, selectedAdapter, adapter3.Get(),
                     d3dDevice.Get(), d3dContext.Get(),
                     chosenMon ? chosenMon->hMonitor : nullptr,
                     chosenWin ? chosenWin->hwnd : nullptr,
                     &converter, &encoder,
                     validator.enabled ? &validator : nullptr,
                     resSampler, &rtSession, capMetrics);
        }
        topError = capMetrics.error;
      }
      if (ranRtpLoopback) {
        rtpLoopback.Stop();
      }
    } else if (isSyntheticMode) {
      SyntheticBgraSource synth{};
      HRESULT shr = synth.Init(d3dDevice.Get(), static_cast<UINT>(args.width),
                               static_cast<UINT>(args.height));
      if (FAILED(shr)) {
        topError = "Falha ao inicializar fonte sintetica BGRA DEFAULT (" + FormatHr(shr) + ")";
      } else {
        ranConverter = true;
        std::string convErr;
        if (FAILED(converter.Init(d3dDevice.Get(), d3dContext.Get(),
                                  static_cast<UINT>(args.width), static_cast<UINT>(args.height),
                                  static_cast<UINT>(args.width), static_cast<UINT>(args.height),
                                  convErr))) {
          topError = convErr;
        }
        if (topError.empty() && args.mode == "encode") {
          ranEncoder = true;
          std::string encErr;
          if (FAILED(encoder.Init(d3dDevice.Get(), selectedAdapter.luid, selectedAdapter.vendor,
                                  static_cast<UINT>(args.width), static_cast<UINT>(args.height),
                                  static_cast<UINT>(args.fps), static_cast<UINT>(args.bitrateMbps),
                                  args.encoderMode, args.encodeTimeoutMs,
                                  validator.enabled ? &validator : nullptr, encErr))) {
            topError = encErr;
          }
        }
        if (topError.empty()) {
          HighResWaitableTimer synthTimer;
          double tStart = QpcNowMs();
          double tEnd = tStart + static_cast<double>(args.durationSec) * 1000.0;
          double periodMs = 1000.0 / static_cast<double>(args.fps);
          LONGLONG dur100ns = 10000000LL / std::max(1, args.fps);
          bool pacedSynth = (args.pacingMode == "paced");
          double lastFgSampleMs = tStart;

          while (QpcNowMs() < tEnd) {
            resSampler.MaybeSamplePeriodic(adapter3.Get());
            double loopNow = QpcNowMs();
            if (loopNow - lastFgSampleMs >= 1000.0) {
              rtSession.SampleForegroundState();
              lastFgSampleMs = loopNow;
            }
            if (ranEncoder) encoder.PumpAsyncEvents();

            if (pacedSynth) {
              double nextDeadline = tStart + static_cast<double>(syntheticFrames) * periodMs;
              double waitStart = QpcNowMs();
              if (waitStart < nextDeadline) {
                double cappedTarget = std::min(nextDeadline, tEnd);
                synthTimer.WaitUntilQpcMs(cappedTarget);
                syntheticWaitMs.Push(std::max(0.0, QpcNowMs() - waitStart));
                if (QpcNowMs() >= tEnd) break;
              } else {
                syntheticWaitMs.Push(0.0);
              }
            }
            synth.RenderMovingFrame(d3dContext.Get(), syntheticFrames);
            LONGLONG pts = pacedSynth
                               ? static_cast<LONGLONG>(syntheticFrames) * dur100ns
                               : static_cast<LONGLONG>(std::llround((QpcNowMs() - tStart) * 10000.0));
            SubmitFrameToConvertAndEncode(d3dContext.Get(), synth.gpuTex.Get(),
                                          &converter, ranEncoder ? &encoder : nullptr,
                                          syntheticFrames + 1, pts, dur100ns,
                                          &syntheticPoolWaitMs);
            syntheticFrames++;
          }
          converter.HarvestReadyQueries();
          if (ranEncoder) encoder.DrainAndShutdown();
          syntheticElapsedSec = std::max(0.001, (QpcNowMs() - tStart) / 1000.0);
        }
      }
    } else {
      topError = "Modo desconhecido: " + args.mode;
    }

    validator.Close();
    converter.Reset();

    std::vector<EncoderCapabilityEntry> encoders = ProbeEncoders(
        encoder.encoderName, encoder.initialized, encoder.outputFrames > 0);

    double elapsedSec = (args.mode == "capture" || args.mode == "combined" || args.mode == "rtp-loopback")
                            ? capMetrics.elapsedSec
                            : syntheticElapsedSec;

    double fgOccludedPct = rtSession.foregroundSamplesTotal > 0
                               ? (static_cast<double>(rtSession.foregroundSamplesOccluded) * 100.0) /
                                     static_cast<double>(rtSession.foregroundSamplesTotal)
                               : 0.0;
    double fgFullscreenPct = rtSession.foregroundSamplesTotal > 0
                                 ? (static_cast<double>(rtSession.foregroundSamplesFullscreen) * 100.0) /
                                       static_cast<double>(rtSession.foregroundSamplesTotal)
                                 : 0.0;

    std::ostringstream oss;
    oss << std::fixed << std::setprecision(3);
    oss << "{\"ok\":" << (topError.empty() ? "true" : "false")
        << ",\"error\":" << (topError.empty() ? "null" : ("\"" + JsonEscape(topError) + "\""))
        << ",\"mode\":\"" << JsonEscape(args.mode) << "\""
        << ",\"api\":\"" << JsonEscape(args.api) << "\""
        << ",\"pacingMode\":\"" << JsonEscape(args.pacingMode) << "\""
        << ",\"wgcModeRequested\":\"" << JsonEscape(args.wgcMode) << "\""
        << ",\"requestedWidth\":" << args.width
        << ",\"requestedHeight\":" << args.height
        << ",\"requestedFps\":" << args.fps
        << ",\"requestedBitrateMbps\":" << args.bitrateMbps
        << ",\"durationSec\":" << args.durationSec
        << ",\"elapsedSec\":" << elapsedSec
        << ",\"schedulingDiagnostics\":{"
        << "\"ecoQosDisabled\":" << (rtSession.ecoQosDisabled ? "true" : "false")
        << ",\"ignoreTimerResolutionDisabled\":" << (rtSession.ignoreTimerResolutionDisabled ? "true" : "false")
        << ",\"timerPeriod1msActive\":" << (rtSession.timerPeriod1msActive ? "true" : "false")
        << ",\"highResWaitableTimerAvailable\":" << (rtSession.highResWaitableTimerAvailable ? "true" : "false")
        << ",\"timerResolutionBeforeMs\":" << rtSession.timerResolutionBeforeMs
        << ",\"timerResolutionActiveMs\":" << rtSession.timerResolutionActiveMs
        << ",\"priorityBoosted\":" << (rtSession.priorityBoosted ? "true" : "false")
        << ",\"mainThreadMmcssRegistered\":" << (mainMmcss.IsRegistered() ? "true" : "false")
        << ",\"mainThreadMmcssTask\":\"" << JsonEscape(mainMmcss.TaskName()) << "\""
        << ",\"workerThreadMmcssRegistered\":" << (encoder.workerMmcssRegistered ? "true" : "false")
        << ",\"workerThreadMmcssTask\":\"" << JsonEscape(encoder.workerMmcssTask) << "\""
        << ",\"foregroundOcclusionDetected\":" << (rtSession.foregroundOcclusionDetected ? "true" : "false")
        << ",\"foregroundFullscreenDetected\":" << (rtSession.foregroundFullscreenDetected ? "true" : "false")
        << ",\"foregroundOcclusionPercent\":" << fgOccludedPct
        << ",\"foregroundFullscreenPercent\":" << fgFullscreenPct
        << ",\"lastForegroundProcessName\":\"" << JsonEscape(rtSession.lastForegroundProcessName) << "\""
        << ",\"dominantForegroundProcess\":\"" << JsonEscape(rtSession.dominantForegroundProcess) << "\""
        << ",\"dominantForegroundTitle\":\"" << JsonEscape(rtSession.dominantForegroundTitle) << "\""
        << ",\"syntheticWaitMs\":" << PercentilesToJson(syntheticWaitMs.Compute())
        << "}"
        << ",\"adapter\":{"
        << "\"index\":" << selectedAdapter.index
        << ",\"name\":\"" << JsonEscape(selectedAdapter.name) << "\""
        << ",\"vendor\":\"" << JsonEscape(selectedAdapter.vendor) << "\""
        << ",\"luid\":\"" << selectedAdapter.luidStr << "\""
        << ",\"driverVersion\":\"" << JsonEscape(selectedAdapter.driverVersion) << "\""
        << ",\"dedicatedVramMb\":" << selectedAdapter.dedicatedVramMb
        << ",\"isSoftware\":" << (selectedAdapter.isSoftware ? "true" : "false")
        << ",\"crossAdapterDetected\":" << (crossAdapter ? "true" : "false")
        << "}";

    if (args.mode == "capture" || args.mode == "combined" || args.mode == "rtp-loopback") {
      double deliveredFps = elapsedSec > 0 ? static_cast<double>(capMetrics.apiDeliveredFrames) / elapsedSec : 0.0;
      double newFps = elapsedSec > 0 ? static_cast<double>(capMetrics.newContentFrames) / elapsedSec : 0.0;
      std::string contentActivity =
          (newFps >= static_cast<double>(args.fps) * 0.85)
              ? "dynamic-scene-active"
              : ((capMetrics.staticWaitTimeouts > 20 || newFps < 15.0)
                     ? "static-or-paused-content"
                     : "intermittent-desktop-activity");
      oss << ",\"capture\":{"
          << "\"api\":\"" << JsonEscape(capMetrics.apiUsed) << "\""
          << ",\"target\":\"" << JsonEscape(capMetrics.targetDescription) << "\""
          << ",\"targetMatchStrategy\":\"" << JsonEscape(capMetrics.targetMatchStrategy) << "\""
          << ",\"targetHwnd\":\"" << JsonEscape(capMetrics.targetHwndHex) << "\""
          << ",\"targetProcessName\":\"" << JsonEscape(capMetrics.targetProcessName) << "\""
          << ",\"targetClientWidth\":" << capMetrics.targetClientWidth
          << ",\"targetClientHeight\":" << capMetrics.targetClientHeight
          << ",\"wgcEventMode\":\"" << JsonEscape(capMetrics.wgcEventMode) << "\""
          << ",\"wgcFrameArrivedRegisterHr\":\"" << FormatHr(capMetrics.wgcFrameArrivedRegisterHr) << "\""
          << ",\"wgcClosedRegisterHr\":\"" << FormatHr(capMetrics.wgcClosedRegisterHr) << "\""
          << ",\"wgcFrameArrivedCallbacks\":" << capMetrics.wgcFrameArrivedCallbacks
          << ",\"wgcPollingFallbackIterations\":" << capMetrics.wgcPollingFallbackIterations
          << ",\"wgcResizeEvents\":" << capMetrics.wgcResizeEvents
          << ",\"wgcItemClosed\":" << (capMetrics.wgcItemClosed ? "true" : "false")
          << ",\"memoryPath\":\"" << JsonEscape(capMetrics.memoryPath) << "\""
          << ",\"contentActivityClassification\":\"" << contentActivity << "\""
          << ",\"width\":" << capMetrics.capturedWidth
          << ",\"height\":" << capMetrics.capturedHeight
          << ",\"apiDeliveredFrames\":" << capMetrics.apiDeliveredFrames
          << ",\"apiDeliveredFps\":" << deliveredFps
          << ",\"newContentFrames\":" << capMetrics.newContentFrames
          << ",\"newContentFps\":" << newFps
          << ",\"repeatedFrames\":" << capMetrics.repeatedFrames
          << ",\"staticWaitTimeouts\":" << capMetrics.staticWaitTimeouts
          << ",\"droppedFrames\":" << capMetrics.droppedFrames
          << ",\"accumulatedFrameDrops\":" << capMetrics.accumulatedFrameDrops
          << ",\"pacingSkippedFrames\":" << capMetrics.pacingSkippedFrames
          << ",\"cadenceToleranceMs\":" << capMetrics.cadenceToleranceMs
          << ",\"cadencePhaseLock\":" << (capMetrics.cadencePhaseLock ? "true" : "false")
          << ",\"cadenceEarlyTightWindowSkips\":" << capMetrics.cadenceEarlyTightWindowSkips
          << ",\"cadenceEarlySkipDeltaMs\":" << PercentilesToJson(capMetrics.cadenceEarlySkipDeltaMs.Compute())
          << ",\"nv12PoolWaitMs\":" << PercentilesToJson(capMetrics.nv12PoolWaitMs.Compute())
          << ",\"dxgiLockHoldMs\":" << PercentilesToJson(capMetrics.dxgiLockHoldMs.Compute())
          << ",\"interFrameMs\":" << PercentilesToJson(capMetrics.interFrameMs.Compute())
          << ",\"apiWaitMs\":" << PercentilesToJson(capMetrics.apiWaitMs.Compute())
          << ",\"processingMs\":" << PercentilesToJson(capMetrics.processingMs.Compute())
          << ",\"skippedFramesByReason\":{"
          << "\"cadencePacingSkips\":" << capMetrics.pacingSkippedFrames
          << ",\"accumulatedPoolDrops\":" << capMetrics.accumulatedFrameDrops
          << ",\"backpressureDrops\":" << converter.pool.backpressureExhausted
          << ",\"encoderInputTimeouts\":" << encoder.asyncTimeouts
          << ",\"encoderSubmitErrors\":" << encoder.submitErrors
          << ",\"conversionErrors\":" << converter.conversionErrors
          << "}"
          << "}";
    } else {
      oss << ",\"capture\":null";
    }

    if (ranConverter) {
      double convFps = elapsedSec > 0 ? static_cast<double>(converter.convertedFrames) / elapsedSec : 0.0;
      const auto& poolWaitRef = isSyntheticMode ? syntheticPoolWaitMs : capMetrics.nv12PoolWaitMs;
      oss << ",\"conversion\":{"
          << "\"mechanism\":\"d3d11-video-processor\""
          << ",\"formatIn\":\"BGRA8\""
          << ",\"formatOut\":\"NV12\""
          << ",\"srcWidth\":" << converter.srcWidth
          << ",\"srcHeight\":" << converter.srcHeight
          << ",\"dstWidth\":" << converter.dstWidth
          << ",\"dstHeight\":" << converter.dstHeight
          << ",\"convertedFrames\":" << converter.convertedFrames
          << ",\"convertedFps\":" << convFps
          << ",\"conversionErrors\":" << converter.conversionErrors
          << ",\"lastConversionHr\":\"" << FormatHr(converter.lastConversionHr) << "\""
          << ",\"vramPoolTextures\":" << converter.pool.textureAllocations
          << ",\"vramPoolMaxInFlight\":" << Nv12SurfacePool::kMaxInFlight
          << ",\"vramPoolPeakLeased\":" << converter.pool.peakLeased
          << ",\"vramPoolTrackedReleases\":" << converter.pool.trackedReleases
          << ",\"vramPoolBackpressureWaits\":" << converter.pool.backpressureWaits
          << ",\"vramPoolBackpressureDrops\":" << converter.pool.backpressureExhausted
          << ",\"vramPoolWaitMs\":" << PercentilesToJson(poolWaitRef.Compute())
          << ",\"cpuReadback\":false"
          << ",\"gpuTimeMs\":" << PercentilesToJson(converter.gpuConvertMs.Compute())
          << ",\"cpuSubmitMs\":" << PercentilesToJson(converter.cpuSubmitMs.Compute())
          << "}";
    } else {
      oss << ",\"conversion\":null";
    }

    if (ranEncoder) {
      double inFps = elapsedSec > 0 ? static_cast<double>(encoder.inputFrames) / elapsedSec : 0.0;
      double outFps = elapsedSec > 0 ? static_cast<double>(encoder.outputFrames) / elapsedSec : 0.0;
      double avgMbps = elapsedSec > 0
                           ? (static_cast<double>(encoder.totalEncodedBytes) * 8.0) / (elapsedSec * 1000000.0)
                           : 0.0;
      double targetMbps = static_cast<double>(args.bitrateMbps);
      double deviationPct = targetMbps > 0.0 ? ((avgMbps - targetMbps) / targetMbps) * 100.0 : 0.0;
      auto roll5 = encoder.ComputeRolling5sMbps();
      auto inputDepthSummary = encoder.inputQueueDepthStats.Compute();

      oss << ",\"encode\":{"
          << "\"encoderName\":\"" << JsonEscape(encoder.encoderName) << "\""
          << ",\"encoderVendor\":\"" << JsonEscape(encoder.encoderVendor) << "\""
          << ",\"boundAdapterLuid\":\"" << JsonEscape(encoder.boundAdapterLuidStr) << "\""
          << ",\"adapterVendorMatch\":" << (encoder.adapterVendorMatch ? "true" : "false")
          << ",\"hardware\":" << (encoder.isHardware ? "true" : "false")
          << ",\"asyncMft\":" << (encoder.isAsync ? "true" : "false")
          << ",\"eventDrivenMode\":\"" << JsonEscape(encoder.eventDrivenMode) << "\""
          << ",\"mfAsyncCallbacksReceived\":" << encoder.mfAsyncCallbacksReceived
          << ",\"d3d11SurfaceInput\":" << (encoder.usesD3d11Surface ? "true" : "false")
          << ",\"memoryPath\":\"" << (encoder.usesD3d11Surface ? "vram-d3d11-mf-tracked-surface" : "vram-to-cpu-staging-nv12") << "\""
          << ",\"rateControlMode\":\"CBR\""
          << ",\"encodeTimeoutMs\":" << encoder.encodeTimeoutMs
          << ",\"encodedWidth\":" << encoder.width
          << ",\"encodedHeight\":" << encoder.height
          << ",\"autoResolutionDownscale\":false"
          << ",\"inputFrames\":" << encoder.inputFrames
          << ",\"outputFrames\":" << encoder.outputFrames
          << ",\"droppedFrames\":" << encoder.droppedFrames
          << ",\"backpressureDrops\":" << encoder.backpressureDrops
          << ",\"submitErrors\":" << encoder.submitErrors
          << ",\"asyncTimeouts\":" << encoder.asyncTimeouts
          << ",\"asyncErrors\":" << encoder.asyncErrors
          << ",\"forcedKeyFrameRequests\":" << encoder.forcedKeyFrameRequests
          << ",\"bitrateUpdatesApplied\":" << encoder.bitrateUpdatesApplied
          << ",\"inputFps\":" << inFps
          << ",\"sustainedThroughputFps\":" << outFps
          << ",\"frameLatencyMs\":" << PercentilesToJson(encoder.frameLatencyMs.Compute())
          << ",\"queueWaitMs\":" << PercentilesToJson(encoder.queueWaitMs.Compute())
          << ",\"submitDurationMs\":" << PercentilesToJson(encoder.submitDurationMs.Compute())
          << ",\"encodeProcessingMs\":" << PercentilesToJson(encoder.encodeProcessingMs.Compute())
          << ",\"outputAvailabilityLagMs\":" << PercentilesToJson(encoder.outputAvailabilityLagMs.Compute())
          << ",\"outputReadMs\":" << PercentilesToJson(encoder.outputReadMs.Compute())
          << ",\"pumpGapMs\":" << PercentilesToJson(encoder.pumpGapMs.Compute())
          << ",\"queueDepth\":{"
          << "\"inputQueueMax\":" << encoder.inputQueueDepthPeak
          << ",\"inputQueueMean\":" << (inputDepthSummary.count > 0 ? inputDepthSummary.meanVal : 0.0)
          << ",\"pendingEventsPeak\":" << encoder.pendingEventsPeak
          << ",\"nv12PoolPeakLeased\":" << converter.pool.peakLeased
          << ",\"nv12PoolMaxInFlight\":" << Nv12SurfacePool::kMaxInFlight
          << "}"
          << ",\"skippedFramesByReason\":{"
          << "\"cadencePacingSkips\":" << capMetrics.pacingSkippedFrames
          << ",\"accumulatedPoolDrops\":" << capMetrics.accumulatedFrameDrops
          << ",\"backpressureDrops\":" << encoder.backpressureDrops
          << ",\"encoderInputTimeouts\":" << encoder.asyncTimeouts
          << ",\"encoderSubmitErrors\":" << encoder.submitErrors
          << ",\"conversionErrors\":" << converter.conversionErrors
          << "}"
          << ",\"actualBitrateMbpsAvg\":" << avgMbps
          << ",\"actualBitrateMbpsPeak1s\":" << encoder.ComputePeak1sMbps()
          << ",\"bitrateTargetDeviationPercent\":" << deviationPct;
      if (roll5.valid) {
        oss << ",\"rolling5sBitrateMbps\":{\"min\":" << roll5.minMbps
            << ",\"mean\":" << roll5.meanMbps
            << ",\"max\":" << roll5.maxMbps
            << ",\"windows\":" << roll5.windowCount
            << ",\"minWindowStartSec\":" << roll5.minWindowStartSec
            << ",\"minWindowFrames\":" << roll5.minWindowFrames
            << ",\"minWindowClassification\":\"" << JsonEscape(roll5.minWindowClassification) << "\""
            << ",\"excludedTrailingPartialSecond\":" << (roll5.excludedTrailingPartialSecond ? "true" : "false") << "}";
      } else {
        oss << ",\"rolling5sBitrateMbps\":null";
      }
      oss << ",\"totalEncodedBytes\":" << encoder.totalEncodedBytes
          << ",\"integrity\":" << validator.ToJson()
          << "}";
    } else {
      oss << ",\"encode\":null";
    }

    if (ranRtpLoopback) {
      oss << ",\"rtpLoopback\":" << rtpLoopback.ToJson(elapsedSec, encoder.forcedKeyFrameRequests);
    } else {
      oss << ",\"rtpLoopback\":null";
    }

    oss << ",\"syntheticInputFrames\":" << syntheticFrames
        << ",\"resourceUsage\":" << resSampler.FinalizeJson(adapter3.Get())
        << ",\"availableEncoders\":[";
    for (size_t i = 0; i < encoders.size(); ++i) {
      const auto& e = encoders[i];
      if (i > 0) oss << ",";
      oss << "{\"family\":\"" << JsonEscape(e.family) << "\""
          << ",\"codec\":\"" << JsonEscape(e.codec) << "\""
          << ",\"name\":\"" << JsonEscape(e.name) << "\""
          << ",\"vendorHint\":\"" << JsonEscape(e.vendorHint) << "\""
          << ",\"hardware\":" << (e.hardware ? "true" : "false")
          << ",\"detected\":" << (e.detected ? "true" : "false")
          << ",\"available\":" << (e.available ? "true" : "false")
          << ",\"initialized\":" << (e.initialized ? "true" : "false")
          << ",\"tested\":" << (e.tested ? "true" : "false")
          << ",\"physicallyValidated\":" << (e.physicallyValidated ? "true" : "false")
          << ",\"entrypointStatus\":\"" << JsonEscape(e.entrypointStatus) << "\""
          << ",\"reason\":\"" << JsonEscape(e.reason) << "\"}";
    }
    oss << "]}";
    std::cout << oss.str() << "\n";
    exitCode = topError.empty() ? 0 : 1;
  }

  if (didMfInit) MFShutdown();
  if (didRoInit) RoUninitialize();
  return exitCode;
}
