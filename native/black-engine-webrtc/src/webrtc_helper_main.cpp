// BLACK STREAM 1.0.6 — BLACK ENGINE NATIVE (Etapa 5 — Real WebRTC Helper via libdatachannel C++17)
//
// Standalone Windows x64 WebRTC media transport built on libdatachannel v0.24.7 (<rtc/rtc.hpp>)
// + MbedTLS v3.6.2 (DTLS-SRTP) + D3D11 + DXGI / WGC + Media Foundation HW H.264 Async MFT.
//
// Pipeline (100% GPU VRAM capture -> NV12 pool -> decoupled Async MFT -> RFC 6184 H.264 RTP):
//   Synthetic (DEFAULT + UpdateSubresource) | DXGI (early ReleaseFrame) | WGC (real COM ABI)
//     -> D3D11 VideoProcessor (BGRA -> NV12 6-slot tracked pool)
//     -> Decoupled Media Foundation Async HW H.264 MFT worker thread (MMCSS + Win11 EcoQoS opt-out)
//     -> Annex-B SPS/PPS cache + IDR sync
//     -> Per-peer isolated bounded sender queues (no slow viewer blocks healthy viewers)
//     -> libdatachannel C++17 H264RtpPacketizer + RtcpSrReporter + RtcpNackResponder + PliHandler +
//        RtpPacketCounterHandler + DTLS-SRTP (ECDSA) + ICE
//
// Consolidated Etapa 5 Transport Fixes (preserving validated 60 FPS capture/encode pipeline untouched):
//   1. Upgraded to libdatachannel v0.24.7 with upstream MbedTLS 3.6 DTLS fixes (server client-cert
//      request PR #1617, verify callback PR #1648, ReadCallback bytes fix cb92172, timeout PR #1642).
//   2. Native C++17 <rtc/rtc.hpp> API eliminates custom v0.22.6 C-API depacketizer workarounds.
//   3. Receiver uses H264RtpDepacketizer(NalUnit::Separator::LongStartSequence) + RtcpReceivingSession +
//      RtpPacketCounterHandler + track->onFrame() (fixing 0 received frames in self-test-loopback).
//   4. Sender counts framesSent ONLY after verifying RtpPacketCounterHandler emitted real RTP packets.
//   5. Explicit CertificateType::Ecdsa + full untruncated rtc::InitLogger(Debug) + sanitized SDP diag.
//   6. Honest telemetry: audioMode="experimental-video-only", twccSupported=false, gccSupported=false.

#ifndef NOMINMAX
#define NOMINMAX
#endif
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif

#include <winsock2.h>
#include <ws2tcpip.h>
#include <windows.h>
#include <avrt.h>
#include <codecapi.h>
#include <d3d11.h>
#include <d3d11_4.h>
#include <dwmapi.h>
#include <dxgi1_2.h>
#include <dxgi1_6.h>
#include <mfapi.h>
#include <mferror.h>
#include <mfidl.h>
#include <mftransform.h>
#include <objbase.h>
#include <psapi.h>
#include <roapi.h>
#include <strmif.h>
#include <timeapi.h>
#include <winstring.h>
#include <wrl/client.h>
#include <wrl/implements.h>
#include <windows.graphics.capture.h>
#include <windows.graphics.capture.interop.h>
#include <windows.graphics.directx.direct3d11.h>
#include <windows.graphics.directx.direct3d11.interop.h>

#include <rtc/rtc.hpp>
#include "live_frame_cadence.h"

#ifdef BLACK_ENGINE_TLS_OPENSSL
#include <openssl/crypto.h>
#elif defined(BLACK_ENGINE_TLS_MBEDTLS)
#include <mbedtls/version.h>
#endif

#ifdef BLACK_ENGINE_HAS_OPUS
#include <opus.h>
#endif

#include <algorithm>
#include <atomic>
#include <chrono>
#include <cmath>
#include <condition_variable>
#include <cstddef>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <deque>
#include <exception>
#include <functional>
#include <iomanip>
#include <iostream>
#include <map>
#include <memory>
#include <mutex>
#include <sstream>
#include <string>
#include <thread>
#include <variant>
#include <vector>
#include "desktop_media_timing.h"
#include "desktop_ice.h"
#include "desktop_receiver_feedback.h"
#include "desktop_send_spacing.h"

using Microsoft::WRL::ComPtr;

// COM interface for extracting IDXGISurface / ID3D11Texture2D from WinRT IDirect3DSurface
struct __declspec(uuid("A9B3D012-3DF2-4EE3-B8D1-8695F457D3C1"))
    IDirect3DDxgiInterfaceAccessLocal : ::IUnknown {
  virtual HRESULT STDMETHODCALLTYPE GetInterface(REFIID iid, void** p) = 0;
};

namespace {

constexpr const char* kHelperVersion =
#ifdef BLACK_ENGINE_WEBRTC_VERSION
    BLACK_ENGINE_WEBRTC_VERSION;
#else
    "1.0.8";
#endif

constexpr const char* kLibDataChannelVersion =
#ifdef BLACK_ENGINE_LIBDATACHANNEL_VERSION
    BLACK_ENGINE_LIBDATACHANNEL_VERSION;
#else
    "0.24.7";
#endif

constexpr const char* kTlsBackendName =
#ifdef BLACK_ENGINE_TLS_BACKEND_NAME
    BLACK_ENGINE_TLS_BACKEND_NAME;
#elif defined(BLACK_ENGINE_TLS_OPENSSL)
    "openssl";
#else
    "mbedtls";
#endif

constexpr bool kHasOpusAudio =
#ifdef BLACK_ENGINE_HAS_OPUS
    true;
#else
    false;
#endif

constexpr const char* kOpusVersion =
#ifdef BLACK_ENGINE_OPUS_VERSION
    BLACK_ENGINE_OPUS_VERSION;
#else
    "disabled";
#endif

std::string GetTlsLibraryVersion() {
#ifdef BLACK_ENGINE_TLS_OPENSSL
  const char* ver = OpenSSL_version(OPENSSL_VERSION);
  return ver ? std::string(ver) : std::string("OpenSSL (unknown)");
#elif defined(BLACK_ENGINE_TLS_MBEDTLS)
  return std::string(MBEDTLS_VERSION_STRING_FULL);
#else
  return std::string("unknown");
#endif
}

constexpr uint8_t kH264PayloadType = 96;
constexpr uint32_t kRtpClockRate = 90000;
constexpr uint8_t kOpusPayloadType = 111;
constexpr uint32_t kOpusClockRate = 48000;
constexpr int kOpusChannels = 2;
constexpr int kOpusFrameSamples = 960;  // 20 ms at 48 kHz
constexpr size_t kMaxPeerAudioQueueFrames = 6;  // 120 ms bounded audio buffer
constexpr uint16_t kDefaultRtpMtu = 1188;
constexpr unsigned int kNackCachePackets = 512;
constexpr size_t kMaxPeerQueueFrames = 4;
constexpr size_t kMaxPeerQueueBytes = 4 * 1024 * 1024;
constexpr size_t kMaxPendingCandidates = 128;
constexpr uint64_t kPliThrottleMs = 250;

#ifndef CREATE_WAITABLE_TIMER_HIGH_RESOLUTION
#define CREATE_WAITABLE_TIMER_HIGH_RESOLUTION 0x00000002
#endif
#ifndef HELPER_POWER_THROTTLING_CURRENT_VERSION
#define HELPER_POWER_THROTTLING_CURRENT_VERSION 1
#endif
#ifndef HELPER_POWER_THROTTLING_EXECUTION_SPEED
#define HELPER_POWER_THROTTLING_EXECUTION_SPEED 0x1
#endif
#ifndef HELPER_POWER_THROTTLING_IGNORE_TIMER_RESOLUTION
#define HELPER_POWER_THROTTLING_IGNORE_TIMER_RESOLUTION 0x4
#endif

struct HelperProcessPowerThrottlingState {
  ULONG Version;
  ULONG ControlMask;
  ULONG StateMask;
};

// ---------------------------------------------------------------------------
// Monotonic QPC Clock & JSON Helpers
// ---------------------------------------------------------------------------
double NowMs() {
  static LARGE_INTEGER freq = [] {
    LARGE_INTEGER f{};
    QueryPerformanceFrequency(&f);
    return f;
  }();
  LARGE_INTEGER now{};
  QueryPerformanceCounter(&now);
  return (static_cast<double>(now.QuadPart) * 1000.0) / static_cast<double>(freq.QuadPart);
}

uint64_t NowEpochMs() {
  using namespace std::chrono;
  return static_cast<uint64_t>(duration_cast<milliseconds>(system_clock::now().time_since_epoch()).count());
}

std::string FormatHr(HRESULT hr) {
  std::ostringstream os;
  os << "0x" << std::hex << std::uppercase << std::setw(8) << std::setfill('0')
     << static_cast<uint32_t>(hr);
  return os.str();
}

std::string JsonEscape(const std::string& input) {
  std::string out;
  out.reserve(input.size() + 16);
  for (unsigned char c : input) {
    switch (c) {
      case '\\': out += "\\\\"; break;
      case '"': out += "\\\""; break;
      case '\b': out += "\\b"; break;
      case '\f': out += "\\f"; break;
      case '\n': out += "\\n"; break;
      case '\r': out += "\\r"; break;
      case '\t': out += "\\t"; break;
      default:
        if (c < 0x20) {
          char buf[8];
          std::snprintf(buf, sizeof(buf), "\\u%04x", static_cast<unsigned int>(c));
          out += buf;
        } else {
          out.push_back(static_cast<char>(c));
        }
        break;
    }
  }
  return out;
}

std::string RedactIceUrl(const std::string& url) {
  size_t schemePos = url.find(':');
  size_t atPos = url.find('@');
  if (schemePos != std::string::npos && atPos != std::string::npos && atPos > schemePos) {
    return url.substr(0, schemePos + 1) + "[REDACTED]" + url.substr(atPos);
  }
  return url;
}

std::string RedactSensitiveText(const std::string& text) {
  std::string out = text;
  const char* prefixes[] = {"turn:", "turns:"};
  for (const char* prefix : prefixes) {
    size_t pos = 0;
    while ((pos = out.find(prefix, pos)) != std::string::npos) {
      size_t end = out.find_first_of(" \t\r\n\"',;)}", pos);
      if (end == std::string::npos) end = out.size();
      std::string token = out.substr(pos, end - pos);
      std::string redacted = RedactIceUrl(token);
      out.replace(pos, end - pos, redacted);
      pos += redacted.size();
    }
  }
  return out;
}

// Normalize ICE candidate string: strip leading "a=" so Chrome/Edge/Firefox/Safari
// RTCIceCandidate never rejects it, and keep "candidate:..." clean.
std::string NormalizeIceCandidateString(const std::string& raw) {
  std::string s = raw;
  while (!s.empty() && (s.front() == ' ' || s.front() == '\t' || s.front() == '\r' || s.front() == '\n')) {
    s.erase(s.begin());
  }
  while (!s.empty() && (s.back() == ' ' || s.back() == '\t' || s.back() == '\r' || s.back() == '\n')) {
    s.pop_back();
  }
  if (s.rfind("a=", 0) == 0) {
    s.erase(0, 2);
  }
  return s;
}

bool IsMdnsLocalCandidate(const std::string& cand) {
  std::string lower = cand;
  for (char& c : lower) {
    if (c >= 'A' && c <= 'Z') c = static_cast<char>(c - 'A' + 'a');
  }
  return lower.find(".local ") != std::string::npos || lower.find(".local\t") != std::string::npos;
}

std::string RtcLogLevelToString(rtc::LogLevel level) {
  switch (level) {
    case rtc::LogLevel::Fatal: return "fatal";
    case rtc::LogLevel::Error: return "error";
    case rtc::LogLevel::Warning: return "warning";
    case rtc::LogLevel::Info: return "info";
    case rtc::LogLevel::Debug: return "debug";
    case rtc::LogLevel::Verbose: return "verbose";
    default: return "none";
  }
}

std::mutex gStdoutMtx;
void EmitJsonLine(const std::string& jsonLine) {
  std::lock_guard<std::mutex> lock(gStdoutMtx);
  std::cout << jsonLine << "\n";
  std::cout.flush();
}

bool ExtractJsonString(const std::string& json, const std::string& key, std::string& out) {
  const std::string needle = "\"" + key + "\"";
  size_t pos = json.find(needle);
  if (pos == std::string::npos) return false;
  pos = json.find(':', pos + needle.size());
  if (pos == std::string::npos) return false;
  pos++;
  while (pos < json.size() && (json[pos] == ' ' || json[pos] == '\t')) pos++;
  if (pos >= json.size() || json[pos] != '"') return false;
  pos++;
  std::string result;
  while (pos < json.size()) {
    char c = json[pos++];
    if (c == '"') {
      out = std::move(result);
      return true;
    }
    if (c == '\\' && pos < json.size()) {
      char esc = json[pos++];
      switch (esc) {
        case '"': result.push_back('"'); break;
        case '\\': result.push_back('\\'); break;
        case '/': result.push_back('/'); break;
        case 'b': result.push_back('\b'); break;
        case 'f': result.push_back('\f'); break;
        case 'n': result.push_back('\n'); break;
        case 'r': result.push_back('\r'); break;
        case 't': result.push_back('\t'); break;
        case 'u':
          if (pos + 4 <= json.size()) {
            unsigned int code = 0;
            std::sscanf(json.substr(pos, 4).c_str(), "%4x", &code);
            pos += 4;
            if (code < 0x80) result.push_back(static_cast<char>(code));
          }
          break;
        default: result.push_back(esc); break;
      }
    } else {
      result.push_back(c);
    }
  }
  return false;
}

bool ExtractJsonDouble(const std::string& json, const std::string& key, double& out) {
  const std::string needle = "\"" + key + "\"";
  size_t pos = json.find(needle);
  if (pos == std::string::npos) return false;
  pos = json.find(':', pos + needle.size());
  if (pos == std::string::npos) return false;
  pos++;
  while (pos < json.size() && (json[pos] == ' ' || json[pos] == '\t')) pos++;
  if (pos >= json.size()) return false;
  char* endPtr = nullptr;
  double val = std::strtod(json.c_str() + pos, &endPtr);
  if (endPtr == json.c_str() + pos) return false;
  out = val;
  return true;
}

bool ExtractJsonBool(const std::string& json, const std::string& key, bool& out) {
  const std::string needle = "\"" + key + "\"";
  size_t pos = json.find(needle);
  if (pos == std::string::npos) return false;
  pos = json.find(':', pos + needle.size());
  if (pos == std::string::npos) return false;
  pos++;
  while (pos < json.size() && (json[pos] == ' ' || json[pos] == '\t')) pos++;
  if (json.compare(pos, 4, "true") == 0) {
    out = true;
    return true;
  }
  if (json.compare(pos, 5, "false") == 0) {
    out = false;
    return true;
  }
  return false;
}

std::vector<std::string> ExtractJsonStringArray(const std::string& json, const std::string& key) {
  std::vector<std::string> items;
  const std::string needle = "\"" + key + "\"";
  size_t pos = json.find(needle);
  if (pos == std::string::npos) return items;
  pos = json.find('[', pos + needle.size());
  if (pos == std::string::npos) return items;
  pos++;
  while (pos < json.size()) {
    while (pos < json.size() && (json[pos] == ' ' || json[pos] == '\t' || json[pos] == ',')) pos++;
    if (pos >= json.size() || json[pos] == ']') break;
    if (json[pos] != '"') break;
    pos++;
    std::string val;
    while (pos < json.size()) {
      char c = json[pos++];
      if (c == '"') break;
      if (c == '\\' && pos < json.size()) {
        char esc = json[pos++];
        if (esc == 'n') val.push_back('\n');
        else if (esc == 'r') val.push_back('\r');
        else if (esc == 't') val.push_back('\t');
        else val.push_back(esc);
      } else {
        val.push_back(c);
      }
    }
    items.push_back(std::move(val));
  }
  return items;
}

// ---------------------------------------------------------------------------
// Controlled Windows 11 Scheduling RAII (EcoQoS + Timer Resolution + MMCSS)
// Strictly temporary process-scoped RAII — identical to validated bench_main.cpp
// ---------------------------------------------------------------------------
class HighResWaitableTimer {
 public:
  HighResWaitableTimer() {
    timer_ = CreateWaitableTimerExW(
        nullptr, nullptr, CREATE_WAITABLE_TIMER_HIGH_RESOLUTION, TIMER_ALL_ACCESS);
    if (timer_) {
      isHighRes_ = true;
    } else {
      timer_ = CreateWaitableTimerW(nullptr, TRUE, nullptr);
      isHighRes_ = false;
    }
  }
  ~HighResWaitableTimer() {
    if (timer_) {
      CloseHandle(timer_);
      timer_ = nullptr;
    }
  }
  HighResWaitableTimer(const HighResWaitableTimer&) = delete;
  HighResWaitableTimer& operator=(const HighResWaitableTimer&) = delete;

  void WaitMs(double ms) const {
    if (ms <= 0.0) return;
    if (timer_) {
      LARGE_INTEGER due{};
      LONGLONG ticks = static_cast<LONGLONG>(std::llround(ms * 10000.0));
      if (ticks < 1000LL) ticks = 1000LL;
      due.QuadPart = -ticks;
      if (SetWaitableTimer(timer_, &due, 0, nullptr, nullptr, FALSE)) {
        WaitForSingleObject(timer_, INFINITE);
        return;
      }
    }
    Sleep(ms <= 2.5 ? 2 : static_cast<DWORD>(ms));
  }

  void SleepUntilMs(double targetMs) const {
    const double remainMs = targetMs - NowMs();
    if (remainMs <= 0.0) return;
    if (timer_) {
      const double coarse = remainMs - (isHighRes_ ? 0.30 : 1.0);
      if (coarse >= 0.25) {
        WaitMs(coarse);
      }
    } else if (remainMs > 2.0) {
      Sleep(static_cast<DWORD>(remainMs - 1.5));
    }
    const double settleStart = NowMs();
    while (NowMs() < targetMs) {
      if (NowMs() - settleStart > 1.5) break;
      SwitchToThread();
    }
  }

 private:
  HANDLE timer_ = nullptr;
  bool isHighRes_ = false;
};

class ScopedMmcssThread {
 public:
  explicit ScopedMmcssThread(const wchar_t* preferredTask = L"Capture") {
    avrtMod_ = LoadLibraryExW(L"avrt.dll", nullptr, LOAD_LIBRARY_SEARCH_SYSTEM32);
    if (!avrtMod_) return;
    using AvSetCharsFn = HANDLE(WINAPI*)(LPCWSTR, LPDWORD);
    using AvSetPrioFn = BOOL(WINAPI*)(HANDLE, int);
    auto setChars = reinterpret_cast<AvSetCharsFn>(GetProcAddress(avrtMod_, "AvSetMmThreadCharacteristicsW"));
    auto setPrio = reinterpret_cast<AvSetPrioFn>(GetProcAddress(avrtMod_, "AvSetMmThreadPriority"));
    if (!setChars) return;
    DWORD taskIdx = 0;
    mmcssHandle_ = setChars(preferredTask, &taskIdx);
    if (!mmcssHandle_) {
      taskIdx = 0;
      mmcssHandle_ = setChars(L"Pro Audio", &taskIdx);
    }
    if (mmcssHandle_ && setPrio) {
      setPrio(mmcssHandle_, 0);  // AVRT_PRIORITY_NORMAL
    }
  }

  ~ScopedMmcssThread() {
    if (avrtMod_) {
      if (mmcssHandle_) {
        using AvRevertFn = BOOL(WINAPI*)(HANDLE);
        auto revertFn = reinterpret_cast<AvRevertFn>(GetProcAddress(avrtMod_, "AvRevertMmThreadCharacteristics"));
        if (revertFn) revertFn(mmcssHandle_);
        mmcssHandle_ = nullptr;
      }
      FreeLibrary(avrtMod_);
      avrtMod_ = nullptr;
    }
  }

  ScopedMmcssThread(const ScopedMmcssThread&) = delete;
  ScopedMmcssThread& operator=(const ScopedMmcssThread&) = delete;

 private:
  HMODULE avrtMod_ = nullptr;
  HANDLE mmcssHandle_ = nullptr;
};

class ScopedWindowsRealtimeSession {
 public:
  explicit ScopedWindowsRealtimeSession(bool boostProcessPriority = false) {
    prevPriority_ = GetPriorityClass(GetCurrentProcess());
    // Keep NORMAL_PRIORITY_CLASS during live gameplay streaming so games (e.g. Fortnite)
    // are never starved by the capture helper; capture/encode threads already use MMCSS "Capture".
    // Isolated benchmark/self-test sessions may opt into ABOVE_NORMAL_PRIORITY_CLASS.
    if (boostProcessPriority && prevPriority_ != 0 && prevPriority_ != ABOVE_NORMAL_PRIORITY_CLASS &&
        prevPriority_ != HIGH_PRIORITY_CLASS && prevPriority_ != REALTIME_PRIORITY_CLASS) {
      if (SetPriorityClass(GetCurrentProcess(), ABOVE_NORMAL_PRIORITY_CLASS)) {
        priorityBoosted_ = true;
      }
    }

    HMODULE k32 = GetModuleHandleW(L"kernel32.dll");
    if (k32) {
      using SetProcInfoFn = BOOL(WINAPI*)(HANDLE, PROCESS_INFORMATION_CLASS, LPVOID, DWORD);
      setProcInfo_ = reinterpret_cast<SetProcInfoFn>(GetProcAddress(k32, "SetProcessInformation"));
      if (setProcInfo_) {
        HelperProcessPowerThrottlingState pts{};
        pts.Version = HELPER_POWER_THROTTLING_CURRENT_VERSION;
        pts.ControlMask = HELPER_POWER_THROTTLING_EXECUTION_SPEED |
                          HELPER_POWER_THROTTLING_IGNORE_TIMER_RESOLUTION;
        pts.StateMask = 0;
        if (setProcInfo_(GetCurrentProcess(), static_cast<PROCESS_INFORMATION_CLASS>(4), &pts, sizeof(pts))) {
          powerThrottlingChanged_ = true;
        } else {
          pts.ControlMask = HELPER_POWER_THROTTLING_EXECUTION_SPEED;
          pts.StateMask = 0;
          if (setProcInfo_(GetCurrentProcess(), static_cast<PROCESS_INFORMATION_CLASS>(4), &pts, sizeof(pts))) {
            powerThrottlingChanged_ = true;
          }
        }
      }
    }

    if (timeBeginPeriod(1) == TIMERR_NOERROR) {
      timerActive_ = true;
    }
  }

  ~ScopedWindowsRealtimeSession() {
    if (timerActive_) {
      timeEndPeriod(1);
      timerActive_ = false;
    }
    if (powerThrottlingChanged_ && setProcInfo_) {
      HelperProcessPowerThrottlingState resetPts{};
      resetPts.Version = HELPER_POWER_THROTTLING_CURRENT_VERSION;
      resetPts.ControlMask = 0;
      resetPts.StateMask = 0;
      setProcInfo_(GetCurrentProcess(), static_cast<PROCESS_INFORMATION_CLASS>(4), &resetPts, sizeof(resetPts));
      powerThrottlingChanged_ = false;
    }
    if (priorityBoosted_ && prevPriority_ != 0) {
      SetPriorityClass(GetCurrentProcess(), prevPriority_);
      priorityBoosted_ = false;
    }
  }

  ScopedWindowsRealtimeSession(const ScopedWindowsRealtimeSession&) = delete;
  ScopedWindowsRealtimeSession& operator=(const ScopedWindowsRealtimeSession&) = delete;

 private:
  DWORD prevPriority_ = 0;
  bool priorityBoosted_ = false;
  bool timerActive_ = false;
  bool powerThrottlingChanged_ = false;
  using SetProcInfoFn = BOOL(WINAPI*)(HANDLE, PROCESS_INFORMATION_CLASS, LPVOID, DWORD);
  SetProcInfoFn setProcInfo_ = nullptr;
};

// ---------------------------------------------------------------------------
// Annex-B H.264 Parser & Self-Contained Keyframe Builder
// ---------------------------------------------------------------------------
struct ParsedH264AccessUnit {
  bool hasSps = false;
  bool hasPps = false;
  bool hasIdr = false;
  bool hasVcl = false;
  bool corrupt = false;
  size_t naluCount = 0;
  std::vector<uint8_t> spsAnnexB;
  std::vector<uint8_t> ppsAnnexB;
};

ParsedH264AccessUnit ParseH264AnnexB(const uint8_t* data, size_t size) {
  ParsedH264AccessUnit info{};
  if (!data || size < 5) {
    info.corrupt = true;
    return info;
  }

  auto findStartCode = [&](size_t from, size_t& scPos, size_t& scLen) -> bool {
    for (size_t i = from; i + 3 < size; ++i) {
      if (data[i] == 0x00 && data[i + 1] == 0x00) {
        if (data[i + 2] == 0x01) {
          scPos = i;
          scLen = 3;
          return true;
        }
        if (i + 4 < size && data[i + 2] == 0x00 && data[i + 3] == 0x01) {
          scPos = i;
          scLen = 4;
          return true;
        }
      }
    }
    return false;
  };

  size_t pos = 0;
  size_t scPos = 0;
  size_t scLen = 0;
  if (!findStartCode(0, scPos, scLen)) {
    info.corrupt = true;
    return info;
  }

  while (scPos < size) {
    const size_t payloadPos = scPos + scLen;
    size_t nextScPos = size;
    size_t nextScLen = 0;
    if (!findStartCode(payloadPos, nextScPos, nextScLen)) {
      nextScPos = size;
    }
    if (payloadPos >= nextScPos) {
      info.corrupt = true;
      break;
    }
    const uint8_t nalHeader = data[payloadPos];
    if ((nalHeader & 0x80) != 0) {
      info.corrupt = true;
    } else {
      const uint8_t nalType = nalHeader & 0x1F;
      info.naluCount++;
      if (nalType == 7) {
        info.hasSps = true;
        info.spsAnnexB.assign(data + scPos, data + nextScPos);
      } else if (nalType == 8) {
        info.hasPps = true;
        info.ppsAnnexB.assign(data + scPos, data + nextScPos);
      } else if (nalType == 5) {
        info.hasIdr = true;
        info.hasVcl = true;
      } else if (nalType == 1) {
        info.hasVcl = true;
      }
    }
    if (nextScPos >= size) break;
    scPos = nextScPos;
    scLen = nextScLen;
  }

  if (!info.hasVcl && !info.hasSps && !info.hasPps) {
    info.corrupt = true;
  }
  return info;
}

struct EncodedVideoFrame {
  uint64_t seq = 0;
  uint32_t rtpTimestamp90k = 0;
  double captureTimeMs = 0.0;
  double encodeDoneMs = 0.0;
  bool isKeyFrame = false;
  bool hasSps = false;
  bool hasPps = false;
  std::vector<uint8_t> annexB;
};

// ---------------------------------------------------------------------------
// Safe 8-Slot NV12 Tracked Surface Pool (Headroom for 60/90/120 FPS Async MFT)
// ---------------------------------------------------------------------------
struct Nv12SurfacePool {
  static constexpr int kPoolSize = 8;
  static constexpr int kMaxInFlight = 6;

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
  uint64_t backpressureWaits = 0;
  uint64_t trackedReleases = 0;

  bool Init(ID3D11Device* device, ID3D11VideoDevice* videoDevice,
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
        errOut = "Failed to create NV12 surface pool texture (" + FormatHr(hr) + ")";
        return false;
      }
      D3D11_VIDEO_PROCESSOR_OUTPUT_VIEW_DESC ovDesc{};
      ovDesc.ViewDimension = D3D11_VPOV_DIMENSION_TEXTURE2D;
      ovDesc.Texture2D.MipSlice = 0;
      hr = videoDevice->CreateVideoProcessorOutputView(
          slots[i].texture.Get(), vpEnum, &ovDesc, &slots[i].outputView);
      if (FAILED(hr)) {
        errOut = "CreateVideoProcessorOutputView failed (" + FormatHr(hr) + ")";
        return false;
      }
      slots[i].state = SlotState::kFree;
      slots[i].leaseSeq = 0;
    }
    activeLeased = 0;
    return true;
  }

  bool RebindOutputViews(ID3D11VideoDevice* videoDevice,
                         ID3D11VideoProcessorEnumerator* vpEnum,
                         std::string& errOut) {
    // The output resolution and textures do not change with the source window.
    // Never reset leases while the asynchronous MFT still owns these textures.
    ComPtr<ID3D11VideoProcessorOutputView> views[kPoolSize];
    D3D11_VIDEO_PROCESSOR_OUTPUT_VIEW_DESC desc{};
    desc.ViewDimension = D3D11_VPOV_DIMENSION_TEXTURE2D;
    desc.Texture2D.MipSlice = 0;
    for (int i = 0; i < kPoolSize; ++i) {
      const HRESULT hr = videoDevice->CreateVideoProcessorOutputView(
          slots[i].texture.Get(), vpEnum, &desc, &views[i]);
      if (FAILED(hr)) {
        errOut = "RebindVideoProcessorOutputView failed (" + FormatHr(hr) + ")";
        return false;
      }
    }
    // Only the capture thread reads/writes outputView; the MFT reads texture.
    for (int i = 0; i < kPoolSize; ++i) slots[i].outputView = views[i];
    return true;
  }

  int TryAcquireUnlocked(uint64_t seq) {
    if (activeLeased >= kMaxInFlight) return -1;
    for (int i = 0; i < kPoolSize; ++i) {
      if (slots[i].state == SlotState::kFree) {
        slots[i].state = SlotState::kInConvert;
        slots[i].leaseSeq = seq;
        activeLeased++;
        return i;
      }
    }
    return -1;
  }

  int WaitAcquireForConvert(uint64_t seq, int timeoutMs) {
    std::unique_lock<std::mutex> lk(mtx);
    int idx = TryAcquireUnlocked(seq);
    if (idx >= 0) return idx;
    backpressureWaits++;
    if (timeoutMs <= 0) return -1;
    freeCv.wait_for(lk, std::chrono::milliseconds(timeoutMs), [&] {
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
    if (released) freeCv.notify_one();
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
    if (pool_) pool_->ReleaseSlot(slotIndex_, true);
    return S_OK;
  }

 private:
  Nv12SurfacePool* pool_ = nullptr;
  int slotIndex_ = -1;
};

// ---------------------------------------------------------------------------
// Agile COM/WinRT Event Handler for WGC (Validated Windows ABI Overloads)
// ---------------------------------------------------------------------------
struct WgcSharedEventState {
  std::mutex mtx;
  std::condition_variable cv;
  std::atomic<bool> active{true};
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
    if (count == 0) delete this;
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
    if (!st || !st->active.load(std::memory_order_acquire)) return S_OK;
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
// Decoupled Media Foundation Async HW H.264 Pipeline (60 FPS Parity)
// ---------------------------------------------------------------------------
struct MfEventItem {
  MediaEventType type = MEUnknown;
  double arrivalMs = 0.0;
};

struct MfAsyncState {
  std::mutex mtx;
  std::mutex eventGenMtx;
  std::condition_variable cv;
  std::deque<MfEventItem> events;
  bool shutdown = false;
  HRESULT lastError = S_OK;
};

class MfAsyncCallback final : public IMFAsyncCallback {
 public:
  MfAsyncCallback(IMFMediaEventGenerator* gen, std::shared_ptr<MfAsyncState> state)
      : gen_(gen), state_(std::move(state)) {}

  STDMETHODIMP QueryInterface(REFIID riid, void** ppv) override {
    if (!ppv) return E_POINTER;
    if (riid == IID_IUnknown || riid == IID_IMFAsyncCallback) {
      *ppv = static_cast<IMFAsyncCallback*>(this);
      AddRef();
      return S_OK;
    }
    *ppv = nullptr;
    return E_NOINTERFACE;
  }

  STDMETHODIMP_(ULONG) AddRef() override { return static_cast<ULONG>(++refCount_); }
  STDMETHODIMP_(ULONG) Release() override {
    ULONG v = static_cast<ULONG>(--refCount_);
    if (v == 0) delete this;
    return v;
  }

  STDMETHODIMP GetParameters(DWORD* pdwFlags, DWORD* pdwQueue) override {
    if (!pdwFlags || !pdwQueue) return E_POINTER;
    *pdwFlags = 0;
    *pdwQueue = MFASYNC_CALLBACK_QUEUE_MULTITHREADED;
    return S_OK;
  }

  STDMETHODIMP Invoke(IMFAsyncResult* pAsyncResult) override {
    std::lock_guard<std::mutex> genLock(state_->eventGenMtx);
    {
      std::lock_guard<std::mutex> lock(state_->mtx);
      if (state_->shutdown || !gen_) return S_OK;
    }
    ComPtr<IMFMediaEvent> event;
    HRESULT hr = gen_->EndGetEvent(pAsyncResult, &event);
    if (FAILED(hr)) {
      std::lock_guard<std::mutex> lock(state_->mtx);
      state_->lastError = hr;
      state_->cv.notify_all();
      return S_OK;
    }
    MediaEventType met = MEUnknown;
    event->GetType(&met);
    {
      std::lock_guard<std::mutex> lock(state_->mtx);
      if (met == MEError) {
        HRESULT status = E_FAIL;
        event->GetStatus(&status);
        state_->lastError = status;
      }
      state_->events.push_back({met, NowMs()});
      state_->cv.notify_all();
      if (!state_->shutdown && gen_) {
        gen_->BeginGetEvent(this, nullptr);
      }
    }
    return S_OK;
  }

 private:
  std::atomic<long> refCount_{1};
  IMFMediaEventGenerator* gen_ = nullptr;
  std::shared_ptr<MfAsyncState> state_;
};

struct CaptureConfig {
  std::string source = "synthetic";  // synthetic | dxgi | wgc-window
  int monitorIndex = 0;
  std::string windowQuery;
  uint64_t hwndValue = 0;
  int width = 1920;
  int height = 1080;
  int fps = 60;
  double bitrateMbps = 12.0;
  std::string gpuPreference = "auto";  // auto | dedicated | integrated
  bool enableAudio = false;
  int audioBitrateKbps = 128;
  std::string audioPipeToken;
};

struct PendingEncodeJob {
  int slotIdx = -1;
  uint64_t seq = 0;
  uint32_t rtpTimestamp90k = 0;
  LONGLONG pts100ns = 0;
  LONGLONG dur100ns = 0;
  double captureMs = 0.0;
};

struct InFlightMeta {
  uint64_t seq = 0;
  uint32_t rtpTimestamp90k = 0;
  double captureMs = 0.0;
};

class NativeH264EncoderPipeline {
 public:
  using EncodedFrameHandler = std::function<void(const std::shared_ptr<const EncodedVideoFrame>&)>;

  NativeH264EncoderPipeline() = default;
  ~NativeH264EncoderPipeline() { Shutdown(); }

  bool Initialize(const CaptureConfig& cfg, EncodedFrameHandler onEncodedFrame, std::string& errorOut) {
    Shutdown();
    cfg_ = cfg;
    onEncodedFrame_ = std::move(onEncodedFrame);
    if (cfg_.width <= 0) cfg_.width = 1920;
    if (cfg_.height <= 0) cfg_.height = 1080;
    if (cfg_.fps < 15) cfg_.fps = 60;
    if (cfg_.fps > 120) cfg_.fps = 120;
    if (cfg_.bitrateMbps <= 0.5) cfg_.bitrateMbps = 12.0;
    cadence_.Reset(cfg_.fps);
    sourceFramePending_ = false;
    frameSubmittedCount_.store(0);
    freshSubmittedCount_.store(0);
    repeatedSubmittedCount_.store(0);
    wgcFramesCaptured_.store(0);
    dxgiFramesCaptured_.store(0);
    poolBackpressureDrops_.store(0);
    encodedFramesCount_.store(0);
    encodedBytesTotal_.store(0);
    captureTimeSumUs_.store(0);
    captureTimeSamples_.store(0);
    encodeTimeSumUs_.store(0);
    encodeTimeSamples_.store(0);
    encoderInputFailures_.store(0);
    rateControlInit_.clear();
    wgcWindowClosed_.store(false);
    forceKeyFrame_.store(true);
    cachedSps_.clear();
    cachedPps_.clear();

    if (cfg_.source == "wgc-window") {
      HWND target = ResolveTargetWindow();
      if (!target || !IsWindow(target)) {
        errorOut = "wgc_window_not_found: target HWND was not resolved; monitor fallback is intentionally disabled";
        return false;
      }
      if (IsIconic(target)) {
        errorOut = "wgc_window_minimized: target window is minimized; restore it before capturing via WGC";
        return false;
      }
      targetHwnd_ = target;
    }

    HRESULT hr = RoInitialize(RO_INIT_MULTITHREADED);
    if (SUCCEEDED(hr)) {
      roInit_ = true;
    } else if (hr == RPC_E_CHANGED_MODE) {
      hr = CoInitializeEx(nullptr, COINIT_MULTITHREADED);
      if (SUCCEEDED(hr) || hr == S_FALSE) comInit_ = true;
    }

    hr = MFStartup(MF_VERSION);
    if (FAILED(hr)) {
      errorOut = "MFStartup failed (" + FormatHr(hr) + ")";
      return false;
    }
    mfInit_ = true;

    UINT creationFlags = D3D11_CREATE_DEVICE_BGRA_SUPPORT | D3D11_CREATE_DEVICE_VIDEO_SUPPORT;
    D3D_FEATURE_LEVEL levels[] = {D3D_FEATURE_LEVEL_11_1, D3D_FEATURE_LEVEL_11_0};
    D3D_FEATURE_LEVEL outLevel{};

    ComPtr<IDXGIAdapter1> chosenAdapter;
    UINT dxgiMatchedOutputIndex = static_cast<UINT>(std::max(0, cfg_.monitorIndex));
    if (cfg_.source == "dxgi") {
      // For DXGI Desktop Duplication, locate the exact physical GPU adapter owning the
      // requested monitorIndex (critical on hybrid Intel iGPU + NVIDIA/AMD laptops where
      // monitor 0 is wired to the iGPU or dGPU and cross-adapter capture drops to ~30 FPS).
      ComPtr<IDXGIFactory1> factory;
      if (SUCCEEDED(CreateDXGIFactory1(IID_PPV_ARGS(&factory))) && factory) {
        int globalMonitorIdx = 0;
        const int wantedMonitor = std::max(0, cfg_.monitorIndex);
        for (UINT aIdx = 0; !chosenAdapter; ++aIdx) {
          ComPtr<IDXGIAdapter1> cand;
          if (FAILED(factory->EnumAdapters1(aIdx, &cand)) || !cand) break;
          DXGI_ADAPTER_DESC1 ad{};
          if (FAILED(cand->GetDesc1(&ad))) continue;
          if ((ad.Flags & DXGI_ADAPTER_FLAG_SOFTWARE) != 0) continue;
          for (UINT oIdx = 0;; ++oIdx) {
            ComPtr<IDXGIOutput> out;
            if (FAILED(cand->EnumOutputs(oIdx, &out)) || !out) break;
            if (globalMonitorIdx == wantedMonitor) {
              chosenAdapter = cand;
              dxgiMatchedOutputIndex = oIdx;
              break;
            }
            globalMonitorIdx++;
          }
        }
      }
    } else if (cfg_.gpuPreference == "dedicated" || cfg_.gpuPreference == "integrated") {
      ComPtr<IDXGIFactory1> factory;
      if (SUCCEEDED(CreateDXGIFactory1(IID_PPV_ARGS(&factory))) && factory) {
        ComPtr<IDXGIAdapter1> bestAdapter;
        SIZE_T bestVram = (cfg_.gpuPreference == "integrated") ? SIZE_MAX : 0;
        for (UINT idx = 0;; ++idx) {
          ComPtr<IDXGIAdapter1> cand;
          if (FAILED(factory->EnumAdapters1(idx, &cand)) || !cand) break;
          DXGI_ADAPTER_DESC1 ad{};
          if (FAILED(cand->GetDesc1(&ad))) continue;
          if ((ad.Flags & DXGI_ADAPTER_FLAG_SOFTWARE) != 0) continue;
          if (cfg_.gpuPreference == "dedicated") {
            if (!bestAdapter || ad.DedicatedVideoMemory > bestVram) {
              bestVram = ad.DedicatedVideoMemory;
              bestAdapter = cand;
            }
          } else {
            if (!bestAdapter || ad.DedicatedVideoMemory < bestVram) {
              bestVram = ad.DedicatedVideoMemory;
              bestAdapter = cand;
            }
          }
        }
        chosenAdapter = bestAdapter;
      }
    }

    if (chosenAdapter) {
      hr = D3D11CreateDevice(
          chosenAdapter.Get(),
          D3D_DRIVER_TYPE_UNKNOWN,
          nullptr,
          creationFlags,
          levels,
          static_cast<UINT>(std::size(levels)),
          D3D11_SDK_VERSION,
          &device_,
          &outLevel,
          &context_);
    } else {
      hr = E_FAIL;
    }

    if (FAILED(hr)) {
      hr = D3D11CreateDevice(
          nullptr,
          D3D_DRIVER_TYPE_HARDWARE,
          nullptr,
          creationFlags,
          levels,
          static_cast<UINT>(std::size(levels)),
          D3D11_SDK_VERSION,
          &device_,
          &outLevel,
          &context_);
    }
    if (FAILED(hr)) {
      errorOut = "D3D11CreateDevice failed (" + FormatHr(hr) + ")";
      return false;
    }

    ComPtr<ID3D10Multithread> mt;
    if (SUCCEEDED(device_.As(&mt)) && mt) {
      mt->SetMultithreadProtected(TRUE);
    }

    dxgiOutputIndex_ = dxgiMatchedOutputIndex;
    ComPtr<IDXGIDevice> dxgiDev;
    if (SUCCEEDED(device_.As(&dxgiDev))) {
      ComPtr<IDXGIAdapter> adapter;
      if (SUCCEEDED(dxgiDev->GetAdapter(&adapter))) {
        DXGI_ADAPTER_DESC desc{};
        if (SUCCEEDED(adapter->GetDesc(&desc))) {
          char narrow[256] = {};
          WideCharToMultiByte(CP_UTF8, 0, desc.Description, -1, narrow, sizeof(narrow), nullptr, nullptr);
          gpuName_ = narrow;
          adapterVendor_ = InferGpuVendorFromName(gpuName_);
          adapterLuid_ = desc.AdapterLuid;
        }
        if (cfg_.source == "dxgi") {
          ComPtr<IDXGIOutput> output;
          if (FAILED(adapter->EnumOutputs(dxgiOutputIndex_, &output))) {
            errorOut = "DXGI monitor index not found";
            return false;
          }
          ComPtr<IDXGIOutput1> output1;
          if (FAILED(output.As(&output1)) || FAILED(output1->DuplicateOutput(device_.Get(), &dxgiDup_))) {
            errorOut = "DXGI DuplicateOutput failed";
            return false;
          }
          DXGI_OUTDUPL_DESC ddesc{};
          dxgiDup_->GetDesc(&ddesc);
          captureWidth_ = static_cast<int>(ddesc.ModeDesc.Width);
          captureHeight_ = static_cast<int>(ddesc.ModeDesc.Height);
        }
      }
    }

    if (cfg_.source == "wgc-window") {
      if (!InitWgcWindowCapture(errorOut)) {
        Shutdown();
        return false;
      }
    }

    if (captureWidth_ <= 0 || captureHeight_ <= 0) {
      captureWidth_ = cfg_.width;
      captureHeight_ = cfg_.height;
    }

    if (!CreateBgraSourceTexture(captureWidth_, captureHeight_, errorOut)) {
      Shutdown();
      return false;
    }

    if (cfg_.source == "synthetic") {
      syntheticBgraBuffer_.assign(static_cast<size_t>(captureWidth_) * static_cast<size_t>(captureHeight_) * 4u, 0);
    }

    if (!InitVideoProcessor(errorOut)) {
      Shutdown();
      return false;
    }
    if (!InitHardwareH264Encoder(errorOut)) {
      // Hybrid-GPU hardware recovery (e.g. Intel 13th-gen iGPU + NVIDIA RTX 3050 where one GPU's
      // Media Foundation H.264 MFT returns 0x8000FFFF E_UNEXPECTED): for WGC / synthetic capture,
      // try remaining physical hardware DXGI adapters before giving up to software/Chromium fallback.
      bool recoveredOnAltAdapter = false;
      std::string primaryErr = errorOut;
      if (cfg_.source != "dxgi") {
        ComPtr<IDXGIFactory1> altFactory;
        if (SUCCEEDED(CreateDXGIFactory1(IID_PPV_ARGS(&altFactory))) && altFactory) {
          const LUID failedLuid = adapterLuid_;
          for (UINT altIdx = 0; !recoveredOnAltAdapter; ++altIdx) {
            ComPtr<IDXGIAdapter1> altAdapter;
            if (FAILED(altFactory->EnumAdapters1(altIdx, &altAdapter)) || !altAdapter) break;
            if (!altAdapter) continue;
            DXGI_ADAPTER_DESC1 ad{};
            if (FAILED(altAdapter->GetDesc1(&ad))) continue;
            if ((ad.Flags & DXGI_ADAPTER_FLAG_SOFTWARE) != 0) continue;
            if (ad.AdapterLuid.LowPart == failedLuid.LowPart &&
                ad.AdapterLuid.HighPart == failedLuid.HighPart) {
              continue;
            }
            // Teardown partial D3D11/WGC/MFT resources bound to the failed adapter (keep COM/MF alive)
            ShutdownWgcCapture();
            codecApi_.Reset();
            mft_.Reset();
            dxgiManager_.Reset();
            vpInputView_.Reset();
            nv12Pool_.ResetAll();
            vp_.Reset();
            vpEnum_.Reset();
            videoContext_.Reset();
            videoDevice_.Reset();
            bgraTex_.Reset();
            context_.Reset();
            device_.Reset();

            HRESULT altHr = D3D11CreateDevice(
                altAdapter.Get(),
                D3D_DRIVER_TYPE_UNKNOWN,
                nullptr,
                creationFlags,
                levels,
                static_cast<UINT>(std::size(levels)),
                D3D11_SDK_VERSION,
                &device_,
                &outLevel,
                &context_);
            if (FAILED(altHr) || !device_) continue;

            ComPtr<ID3D10Multithread> altMt;
            if (SUCCEEDED(device_.As(&altMt)) && altMt) {
              altMt->SetMultithreadProtected(TRUE);
            }
            char narrowAlt[256] = {};
            WideCharToMultiByte(CP_UTF8, 0, ad.Description, -1, narrowAlt, sizeof(narrowAlt), nullptr, nullptr);
            gpuName_ = narrowAlt;
            adapterVendor_ = InferGpuVendorFromName(gpuName_);
            adapterLuid_ = ad.AdapterLuid;

            std::string altErr;
            if (cfg_.source == "wgc-window" && !InitWgcWindowCapture(altErr)) continue;
            if (!CreateBgraSourceTexture(captureWidth_, captureHeight_, altErr)) continue;
            if (!InitVideoProcessor(altErr)) continue;
            if (InitHardwareH264Encoder(altErr)) {
              recoveredOnAltAdapter = true;
              break;
            }
            primaryErr += " | alt(" + gpuName_ + "): " + altErr;
          }
        }
      }
      if (cfg_.source == "dxgi" && dxgiDup_ && device_ && context_) {
        // Hybrid-GPU DXGI Cross-Adapter Recovery (e.g. monitor wired to Intel iGPU whose MFT fails,
        // while discrete NVIDIA RTX 3050 / AMD RX has a healthy hardware H.264 MFT, or vice versa).
        // Preserve DXGI Desktop Duplication on the output adapter and transfer BGRA via a reusable
        // D3D11_USAGE_STAGING texture onto the alternate GPU adapter for hardware NV12+H.264 encode.
        ComPtr<IDXGIFactory1> altFactory;
        if (SUCCEEDED(CreateDXGIFactory1(IID_PPV_ARGS(&altFactory))) && altFactory) {
          const LUID failedLuid = adapterLuid_;
          ComPtr<ID3D11Device> savedCapDev = device_;
          ComPtr<ID3D11DeviceContext> savedCapCtx = context_;
          const std::string savedCapGpu = gpuName_;

          D3D11_TEXTURE2D_DESC stgDesc{};
          stgDesc.Width = static_cast<UINT>(captureWidth_);
          stgDesc.Height = static_cast<UINT>(captureHeight_);
          stgDesc.MipLevels = 1;
          stgDesc.ArraySize = 1;
          stgDesc.Format = DXGI_FORMAT_B8G8R8A8_UNORM;
          stgDesc.SampleDesc.Count = 1;
          stgDesc.Usage = D3D11_USAGE_STAGING;
          stgDesc.BindFlags = 0;
          stgDesc.CPUAccessFlags = D3D11_CPU_ACCESS_READ;
          ComPtr<ID3D11Texture2D> stagingTex;
          if (SUCCEEDED(savedCapDev->CreateTexture2D(&stgDesc, nullptr, &stagingTex)) && stagingTex) {
            for (UINT altIdx = 0; !recoveredOnAltAdapter; ++altIdx) {
              ComPtr<IDXGIAdapter1> altAdapter;
              if (FAILED(altFactory->EnumAdapters1(altIdx, &altAdapter)) || !altAdapter) break;
              if (!altAdapter) continue;
              DXGI_ADAPTER_DESC1 ad{};
              if (FAILED(altAdapter->GetDesc1(&ad))) continue;
              if ((ad.Flags & DXGI_ADAPTER_FLAG_SOFTWARE) != 0) continue;
              if (ad.AdapterLuid.LowPart == failedLuid.LowPart &&
                  ad.AdapterLuid.HighPart == failedLuid.HighPart) {
                continue;
              }
              codecApi_.Reset();
              mft_.Reset();
              dxgiManager_.Reset();
              vpInputView_.Reset();
              nv12Pool_.ResetAll();
              vp_.Reset();
              vpEnum_.Reset();
              videoContext_.Reset();
              videoDevice_.Reset();
              bgraTex_.Reset();
              context_.Reset();
              device_.Reset();

              HRESULT altHr = D3D11CreateDevice(
                  altAdapter.Get(),
                  D3D_DRIVER_TYPE_UNKNOWN,
                  nullptr,
                  creationFlags,
                  levels,
                  static_cast<UINT>(std::size(levels)),
                  D3D11_SDK_VERSION,
                  &device_,
                  &outLevel,
                  &context_);
              if (FAILED(altHr) || !device_) continue;

              ComPtr<ID3D10Multithread> altMt;
              if (SUCCEEDED(device_.As(&altMt)) && altMt) {
                altMt->SetMultithreadProtected(TRUE);
              }
              char narrowAlt[256] = {};
              WideCharToMultiByte(CP_UTF8, 0, ad.Description, -1, narrowAlt, sizeof(narrowAlt), nullptr, nullptr);
              gpuName_ = std::string(narrowAlt) + " (DXGI via " + savedCapGpu + ")";
              adapterVendor_ = InferGpuVendorFromName(narrowAlt);
              adapterLuid_ = ad.AdapterLuid;

              std::string altErr;
              if (!CreateBgraSourceTexture(captureWidth_, captureHeight_, altErr)) continue;
              if (!InitVideoProcessor(altErr)) continue;
              if (InitHardwareH264Encoder(altErr)) {
                dxgiCaptureDevice_ = savedCapDev;
                dxgiCaptureContext_ = savedCapCtx;
                dxgiStagingTex_ = stagingTex;
                dxgiCrossAdapter_ = true;
                recoveredOnAltAdapter = true;
                break;
              }
              primaryErr += " | dxgi-alt(" + std::string(narrowAlt) + "): " + altErr;
            }
          }
          if (!recoveredOnAltAdapter) {
            device_ = savedCapDev;
            context_ = savedCapCtx;
            gpuName_ = savedCapGpu;
          }
        }
      }
      if (!recoveredOnAltAdapter) {
        errorOut = primaryErr;
        Shutdown();
        return false;
      }
    }

    // Start dedicated decoupled encoder worker thread (for Async MFT 60 FPS parity)
    if (isAsync_) {
      workerStop_.store(false, std::memory_order_release);
      workerThread_ = std::thread([this] { EncoderWorkerLoop(); });
    }

    initialized_ = true;
    return true;
  }

  void RequestKeyFrame() {
    forceKeyFrame_.store(true, std::memory_order_release);
    if (asyncState_) {
      asyncState_->cv.notify_one();
    }
  }

  void UpdateBitrateMbps(double mbps) {
    const double clamped = std::max(1.5, std::min(80.0, mbps));
    pendingBitrateMbps_.store(clamped, std::memory_order_release);
    bitrateUpdatePending_.store(true, std::memory_order_release);
    if (asyncState_) {
      asyncState_->cv.notify_one();
    }
  }

  double CurrentTargetBitrateMbps() const {
    return currentTargetBitrateMbps_.load(std::memory_order_acquire);
  }

  uint64_t BitrateUpdateFailures() const {
    return bitrateUpdateFailures_.load(std::memory_order_acquire);
  }

  // Captures one frame (synthetic / DXGI / real WGC), converts BGRA->NV12 into a free
  // pool slot, and submits asynchronously to EncoderWorkerLoop (or encodes synchronously
  // if driver only supports Sync MFT). Returns true if a frame was submitted.
  bool CaptureAndSubmitFrame(uint64_t seq, double streamStartMs, double& dxgiHoldMsOut) {
    dxgiHoldMsOut = 0.0;
    if (!initialized_) return false;

    const double captureStartMs = NowMs();
    bool fresh = false;
    if (cfg_.source == "synthetic") {
      RenderSyntheticMotionFrame(seq);
      fresh = true;
    } else if (cfg_.source == "dxgi") {
      fresh = CaptureDxgiFrame(dxgiHoldMsOut);
      if (!hasDxgiContent_) {
        sourceFramePending_ = false;
        return false;
      }
    } else if (cfg_.source == "wgc-window") {
      if (wgcState_ && wgcState_->itemClosed.load(std::memory_order_acquire)) {
        wgcWindowClosed_.store(true, std::memory_order_release);
        return false;
      }
      fresh = CaptureWgcWindowFrame();
      if (!hasWgcContent_) return false;
    } else {
      return false;
    }

    const double captureEndMs = NowMs();
    sourceFramePending_ = sourceFramePending_ || fresh;
    if (fresh && captureEndMs >= captureStartMs && (captureEndMs - captureStartMs) < 250.0) {
      captureTimeSumUs_.fetch_add(
          static_cast<uint64_t>((captureEndMs - captureStartMs) * 1000.0),
          std::memory_order_relaxed);
      captureTimeSamples_.fetch_add(1, std::memory_order_relaxed);
    }
    // The real APIs wait for source arrivals. Gate only the NV12/encode stage.
    // Synthetic mode is paced by its own timer, not a capture-arrival clock.
    // BLACK_STREAM_REV04: do not consume a high-FPS cadence slot before
    // conversion/queue admission succeeds. The next real source arrival can
    // retry the slot after transient pool pressure. Never synthesize frames.
    auto proposedCadence = cadence_;
    // Both capture APIs can hit pool pressure even at 60 FPS.
    const bool commitOnQueue = isAsync_ && cfg_.source != "synthetic";
    auto& activeCadence = commitOnQueue ? proposedCadence : cadence_;
    if (cfg_.source != "synthetic" &&
        !activeCadence.ShouldEmit(captureEndMs, sourceFramePending_,
                                 forceKeyFrame_.load(std::memory_order_acquire))) {
      return false;
    }
    const bool submittingFresh = sourceFramePending_;
    const double elapsedMs = std::max(0.0, captureEndMs - streamStartMs);
    const uint32_t rtpTimestamp90k = static_cast<uint32_t>(
        static_cast<uint64_t>(std::llround(elapsedMs * 90.0)));

    const double frameBudgetMs = 1000.0 / static_cast<double>(std::max(15, cfg_.fps));
    const int poolWaitMs = std::max(2, std::min(6, static_cast<int>(frameBudgetMs * 0.42)));
    int slotIdx = nv12Pool_.WaitAcquireForConvert(seq, poolWaitMs);
    if (slotIdx < 0) {
      poolBackpressureDrops_.fetch_add(1, std::memory_order_relaxed);
      return false;
    }

    if (!ConvertBgraToNv12(slotIdx)) {
      nv12Pool_.ReleaseSlot(slotIdx, false);
      return false;
    }

    const LONGLONG dur100ns = 10000000LL / std::max(1, cfg_.fps);
    // PTS and RTP use the same monotonic session clock even when slots are skipped.
    const LONGLONG pts100ns = static_cast<LONGLONG>(std::llround(elapsedMs * 10000.0));

    if (isAsync_) {
      PendingEncodeJob job{};
      job.slotIdx = slotIdx;
      job.seq = seq;
      job.rtpTimestamp90k = rtpTimestamp90k;
      job.pts100ns = pts100ns;
      job.dur100ns = dur100ns;
      job.captureMs = captureEndMs;

      nv12Pool_.MarkInEncoder(slotIdx);
      {
        std::unique_lock<std::mutex> lk(asyncState_->mtx);
        if (workerStop_.load(std::memory_order_acquire)) {
          nv12Pool_.ReleaseSlot(slotIdx, false);
          return false;
        }
        // Latest-frame-wins under transient MFT backpressure: evict the stalest queued frame
        // instead of stalling the capture thread or dropping the freshest frame.
        if (inputQueue_.size() >= kMaxInputQueueDepth) {
          PendingEncodeJob stale = inputQueue_.front();
          inputQueue_.pop_front();
          nv12Pool_.ReleaseSlot(stale.slotIdx, false);
          poolBackpressureDrops_.fetch_add(1, std::memory_order_relaxed);
        }
        inputQueue_.push_back(job);
      }
      if (commitOnQueue) cadence_ = proposedCadence;
      asyncState_->cv.notify_one();
    } else {
      // Synchronous MFT fallback
      SubmitJobOnWorkerThread({slotIdx, seq, rtpTimestamp90k, pts100ns, dur100ns, captureEndMs});
      PullSyncOutput();
    }
    sourceFramePending_ = false;
    frameSubmittedCount_.fetch_add(1, std::memory_order_relaxed);
    if (submittingFresh) {
      freshSubmittedCount_.fetch_add(1, std::memory_order_relaxed);
    } else {
      repeatedSubmittedCount_.fetch_add(1, std::memory_order_relaxed);
    }
    return true;
  }

  std::vector<uint8_t> BuildSelfContainedKeyFrame(const EncodedVideoFrame& frame) {
    std::lock_guard<std::mutex> lk(encoderControlMtx_);
    if (!frame.isKeyFrame) return frame.annexB;
    if (frame.hasSps && frame.hasPps) return frame.annexB;
    if (cachedSps_.empty() || cachedPps_.empty()) return frame.annexB;
    std::vector<uint8_t> combined;
    combined.reserve(cachedSps_.size() + cachedPps_.size() + frame.annexB.size());
    if (!frame.hasSps) combined.insert(combined.end(), cachedSps_.begin(), cachedSps_.end());
    if (!frame.hasPps) combined.insert(combined.end(), cachedPps_.begin(), cachedPps_.end());
    combined.insert(combined.end(), frame.annexB.begin(), frame.annexB.end());
    return combined;
  }

  const std::string& GpuName() const { return gpuName_; }
  const std::string& EncoderName() const { return encoderName_; }
  const std::string& AttemptedEncoders() const { return attemptedEncoders_; }
  const std::string& WgcEventMode() const { return wgcEventMode_; }
  const std::string& RateControlInit() const { return rateControlInit_; }
  uint64_t EncoderInputFailures() const { return encoderInputFailures_.load(std::memory_order_relaxed); }
  uint64_t EncodedFramesCount() const { return encodedFramesCount_.load(std::memory_order_relaxed); }
  uint64_t EncodedBytesTotal() const { return encodedBytesTotal_.load(std::memory_order_relaxed); }
  uint64_t PoolBackpressureDrops() const { return poolBackpressureDrops_.load(std::memory_order_relaxed); }
  uint64_t FramesSubmitted() const { return frameSubmittedCount_.load(std::memory_order_relaxed); }
  uint64_t FreshFramesSubmitted() const { return freshSubmittedCount_.load(std::memory_order_relaxed); }
  uint64_t RepeatedFramesSubmitted() const { return repeatedSubmittedCount_.load(std::memory_order_relaxed); }
  uint64_t WgcFramesCaptured() const { return wgcFramesCaptured_.load(std::memory_order_relaxed); }
  uint64_t DxgiFramesCaptured() const { return dxgiFramesCaptured_.load(std::memory_order_relaxed); }
  bool AdapterEncoderMatched() const { return adapterEncoderMatched_; }
  bool DxgiCrossAdapterActive() const { return dxgiCrossAdapter_; }
  const std::string& AdapterVendor() const { return adapterVendor_; }
  LUID AdapterLuid() const { return adapterLuid_; }
  double AvgCaptureMs() const {
    const uint64_t n = captureTimeSamples_.load(std::memory_order_relaxed);
    if (n == 0) return 0.0;
    return static_cast<double>(captureTimeSumUs_.load(std::memory_order_relaxed)) / (static_cast<double>(n) * 1000.0);
  }
  double AvgEncodeMs() const {
    const uint64_t n = encodeTimeSamples_.load(std::memory_order_relaxed);
    if (n == 0) return 0.0;
    return static_cast<double>(encodeTimeSumUs_.load(std::memory_order_relaxed)) / (static_cast<double>(n) * 1000.0);
  }
  bool IsWgcWindowClosed() const { return wgcWindowClosed_.load(std::memory_order_acquire); }
  int CaptureWidth() const { return captureWidth_; }
  int CaptureHeight() const { return captureHeight_; }
  int TargetWidth() const { return cfg_.width; }
  int TargetHeight() const { return cfg_.height; }
  int TargetFps() const { return cfg_.fps; }
  const std::string& SourceName() const { return cfg_.source; }

  void Shutdown() {
    initialized_ = false;

    if (asyncState_) {
      {
        std::lock_guard<std::mutex> genLock(asyncState_->eventGenMtx);
        std::lock_guard<std::mutex> lock(asyncState_->mtx);
        asyncState_->shutdown = true;
        workerStop_.store(true, std::memory_order_release);
      }
      asyncState_->cv.notify_all();
    } else {
      workerStop_.store(true, std::memory_order_release);
    }

    if (workerThread_.joinable()) {
      workerThread_.join();
    }

    // Teardown WGC capture safely before D3D11 device release
    ShutdownWgcCapture();

    if (mft_) {
      mft_->ProcessMessage(MFT_MESSAGE_COMMAND_FLUSH, 0);
      mft_->ProcessMessage(MFT_MESSAGE_NOTIFY_END_OF_STREAM, 0);
    }
    if (asyncState_) {
      std::lock_guard<std::mutex> genLock(asyncState_->eventGenMtx);
      eventGen_.Reset();
      asyncCallback_.Reset();
    } else {
      eventGen_.Reset();
      asyncCallback_.Reset();
    }
    codecApi_.Reset();
    mft_.Reset();
    dxgiManager_.Reset();
    vpInputView_.Reset();
    nv12Pool_.ResetAll();
    vp_.Reset();
    vpEnum_.Reset();
    videoContext_.Reset();
    videoDevice_.Reset();
    bgraTex_.Reset();
    dxgiDup_.Reset();
    dxgiStagingTex_.Reset();
    dxgiCaptureContext_.Reset();
    dxgiCaptureDevice_.Reset();
    dxgiCrossAdapter_ = false;
    context_.Reset();
    device_.Reset();
    asyncState_.reset();
    syntheticBgraBuffer_.clear();
    inputQueue_.clear();
    inFlightMeta_.clear();
    hasDxgiContent_ = false;
    hasWgcContent_ = false;
    attemptedEncoders_.clear();

    if (mfInit_) {
      MFShutdown();
      mfInit_ = false;
    }
    if (roInit_) {
      RoUninitialize();
      roInit_ = false;
    } else if (comInit_) {
      CoUninitialize();
      comInit_ = false;
    }
  }

 private:
  // Bound pending jobs, independently of the tracked surface pool. A queue of four
  // was observed at 120 FPS with ~30 ms wait in the physical benchmark.
  static constexpr size_t kMaxInputQueueDepth = 2;

  static std::string InferGpuVendorFromName(const std::string& name) {
    const std::string lower = ToLowerAscii(name);
    if (lower.find("nvidia") != std::string::npos || lower.find("nvenc") != std::string::npos ||
        lower.find("geforce") != std::string::npos || lower.find("rtx") != std::string::npos ||
        lower.find("gtx") != std::string::npos) {
      return "nvidia";
    }
    if (lower.find("amd") != std::string::npos || lower.find("radeon") != std::string::npos ||
        lower.find("amf") != std::string::npos) {
      return "amd";
    }
    if (lower.find("intel") != std::string::npos || lower.find("qsv") != std::string::npos ||
        lower.find("quick sync") != std::string::npos || lower.find("arc") != std::string::npos) {
      return "intel";
    }
    return "generic";
  }

  struct WindowSearchCtx {
    std::string needleLower;
    HWND found = nullptr;
  };

  static std::string ToLowerAscii(std::string s) {
    for (char& c : s) {
      if (c >= 'A' && c <= 'Z') c = static_cast<char>(c - 'A' + 'a');
    }
    return s;
  }

  static BOOL CALLBACK EnumWindowsProc(HWND hwnd, LPARAM lParam) {
    auto* ctx = reinterpret_cast<WindowSearchCtx*>(lParam);
    if (!IsWindowVisible(hwnd)) return TRUE;
    wchar_t titleW[512] = {};
    GetWindowTextW(hwnd, titleW, 511);
    char titleUtf8[1024] = {};
    WideCharToMultiByte(CP_UTF8, 0, titleW, -1, titleUtf8, sizeof(titleUtf8), nullptr, nullptr);
    std::string titleLower = ToLowerAscii(titleUtf8);

    std::string procLower;
    DWORD pid = 0;
    GetWindowThreadProcessId(hwnd, &pid);
    if (pid != 0) {
      HANDLE hProc = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid);
      if (hProc) {
        wchar_t pathW[MAX_PATH] = {};
        DWORD sz = MAX_PATH;
        if (QueryFullProcessImageNameW(hProc, 0, pathW, &sz) && sz > 0) {
          char pathUtf8[MAX_PATH * 3] = {};
          WideCharToMultiByte(CP_UTF8, 0, pathW, static_cast<int>(sz), pathUtf8, sizeof(pathUtf8), nullptr, nullptr);
          procLower = ToLowerAscii(pathUtf8);
        }
        CloseHandle(hProc);
      }
    }

    if ((!titleLower.empty() && titleLower.find(ctx->needleLower) != std::string::npos) ||
        (!procLower.empty() && procLower.find(ctx->needleLower) != std::string::npos)) {
      ctx->found = hwnd;
      return FALSE;
    }
    return TRUE;
  }

  HWND ResolveTargetWindow() const {
    if (cfg_.hwndValue != 0) {
      HWND candidate = reinterpret_cast<HWND>(static_cast<uintptr_t>(cfg_.hwndValue));
      if (IsWindow(candidate)) return candidate;
      return nullptr;
    }
    if (!cfg_.windowQuery.empty()) {
      WindowSearchCtx ctx{ToLowerAscii(cfg_.windowQuery), nullptr};
      EnumWindows(&EnumWindowsProc, reinterpret_cast<LPARAM>(&ctx));
      return ctx.found;
    }
    return nullptr;
  }

  bool CreateBgraSourceTexture(int w, int h, std::string& errorOut) {
    bgraTex_.Reset();
    D3D11_TEXTURE2D_DESC bgraDesc{};
    bgraDesc.Width = static_cast<UINT>(w);
    bgraDesc.Height = static_cast<UINT>(h);
    bgraDesc.MipLevels = 1;
    bgraDesc.ArraySize = 1;
    bgraDesc.Format = DXGI_FORMAT_B8G8R8A8_UNORM;
    bgraDesc.SampleDesc.Count = 1;
    // CRITICAL FIX: ALWAYS D3D11_USAGE_DEFAULT + SHADER_RESOURCE|RENDER_TARGET + CPUAccessFlags=0
    // so D3D11 VideoProcessorInputView succeeds on synthetic, DXGI, and WGC alike!
    bgraDesc.Usage = D3D11_USAGE_DEFAULT;
    bgraDesc.BindFlags = D3D11_BIND_SHADER_RESOURCE | D3D11_BIND_RENDER_TARGET;
    bgraDesc.CPUAccessFlags = 0;
    HRESULT hr = device_->CreateTexture2D(&bgraDesc, nullptr, &bgraTex_);
    if (FAILED(hr)) {
      errorOut = "Failed to create BGRA DEFAULT texture (" + FormatHr(hr) + ")";
      return false;
    }
    return true;
  }

  bool InitWgcWindowCapture(std::string& errorOut) {
    namespace WGC = ABI::Windows::Graphics::Capture;
    namespace WDX = ABI::Windows::Graphics::DirectX;
    namespace WDX11 = ABI::Windows::Graphics::DirectX::Direct3D11;

    HSTRING classItem = nullptr;
    WindowsCreateString(RuntimeClass_Windows_Graphics_Capture_GraphicsCaptureItem,
                        static_cast<UINT32>(wcslen(RuntimeClass_Windows_Graphics_Capture_GraphicsCaptureItem)),
                        &classItem);
    ComPtr<IGraphicsCaptureItemInterop> interop;
    HRESULT hr = RoGetActivationFactory(classItem, IID_PPV_ARGS(&interop));
    WindowsDeleteString(classItem);
    if (FAILED(hr) || !interop) {
      errorOut = "IGraphicsCaptureItemInterop unavailable (" + FormatHr(hr) + ")";
      return false;
    }

    // STRICT: CreateForWindow ONLY (zero silent fallback to CreateForMonitor!)
    hr = interop->CreateForWindow(targetHwnd_, IID_PPV_ARGS(&wgcItem_));
    if (FAILED(hr) || !wgcItem_) {
      errorOut = "WGC CreateForWindow failed (" + FormatHr(hr) + ")";
      return false;
    }

    ABI::Windows::Graphics::SizeInt32 itemSize{};
    hr = wgcItem_->get_Size(&itemSize);
    if (FAILED(hr) || itemSize.Width <= 0 || itemSize.Height <= 0) {
      errorOut = "WGC reported invalid window dimensions (" + std::to_string(itemSize.Width) +
                 "x" + std::to_string(itemSize.Height) + ", hr=" + FormatHr(hr) + ")";
      return false;
    }
    wgcPoolSize_ = itemSize;
    captureWidth_ = itemSize.Width;
    captureHeight_ = itemSize.Height;

    ComPtr<IDXGIDevice> dxgiDevice;
    hr = device_.As(&dxgiDevice);
    if (FAILED(hr) || !dxgiDevice) {
      errorOut = "QueryInterface(IDXGIDevice) for WGC failed (" + FormatHr(hr) + ")";
      return false;
    }
    ComPtr<IInspectable> inspectableDev;
    hr = CreateDirect3D11DeviceFromDXGIDevice(dxgiDevice.Get(), &inspectableDev);
    if (FAILED(hr) || !inspectableDev) {
      errorOut = "CreateDirect3D11DeviceFromDXGIDevice failed (" + FormatHr(hr) + ")";
      return false;
    }
    hr = inspectableDev.As(&wgcDevice_);
    if (FAILED(hr) || !wgcDevice_) {
      errorOut = "Failed to obtain WinRT IDirect3DDevice (" + FormatHr(hr) + ")";
      return false;
    }

    HSTRING classPool = nullptr;
    WindowsCreateString(RuntimeClass_Windows_Graphics_Capture_Direct3D11CaptureFramePool,
                        static_cast<UINT32>(wcslen(RuntimeClass_Windows_Graphics_Capture_Direct3D11CaptureFramePool)),
                        &classPool);
    ComPtr<WGC::IDirect3D11CaptureFramePoolStatics2> poolStatics;
    hr = RoGetActivationFactory(classPool, IID_PPV_ARGS(&poolStatics));
    WindowsDeleteString(classPool);
    if (FAILED(hr) || !poolStatics) {
      errorOut = "Direct3D11CaptureFramePoolStatics2::CreateFreeThreaded unavailable (" + FormatHr(hr) + ")";
      return false;
    }

    hr = poolStatics->CreateFreeThreaded(
        wgcDevice_.Get(),
        WDX::DirectXPixelFormat_B8G8R8A8UIntNormalized,
        3,
        wgcPoolSize_,
        &wgcFramePool_);
    if (FAILED(hr) || !wgcFramePool_) {
      errorOut = "WGC CreateFreeThreaded failed (" + FormatHr(hr) + ")";
      return false;
    }

    wgcState_ = std::make_shared<WgcSharedEventState>();

    wgcClosedHandler_.Attach(new AgileWgcEventHandler<WGC::GraphicsCaptureItem*, IInspectable*>(
        wgcState_, [](std::shared_ptr<WgcSharedEventState>& st) -> HRESULT {
          st->itemClosed.store(true, std::memory_order_release);
          st->cv.notify_all();
          return S_OK;
        }));
    if (SUCCEEDED(wgcItem_->add_Closed(wgcClosedHandler_.Get(), &wgcClosedToken_))) {
      wgcClosedRegistered_ = true;
    }

    wgcFrameHandler_.Attach(new AgileWgcEventHandler<WGC::Direct3D11CaptureFramePool*, IInspectable*>(
        wgcState_, [](std::shared_ptr<WgcSharedEventState>& st) -> HRESULT {
          {
            std::lock_guard<std::mutex> lk(st->mtx);
            st->pendingSignals++;
          }
          st->frameArrivedCallbacks.fetch_add(1, std::memory_order_relaxed);
          st->cv.notify_one();
          return S_OK;
        }));
    if (SUCCEEDED(wgcFramePool_->add_FrameArrived(wgcFrameHandler_.Get(), &wgcFrameToken_))) {
      wgcFrameRegistered_ = true;
      wgcEventMode_ = "agile-frame-arrived";
    } else {
      wgcEventMode_ = "polling-fallback-2ms";
    }

    hr = wgcFramePool_->CreateCaptureSession(wgcItem_.Get(), &wgcSession_);
    if (FAILED(hr) || !wgcSession_) {
      errorOut = "WGC CreateCaptureSession failed (" + FormatHr(hr) + ")";
      return false;
    }

    // Ask for enough real arrivals at 60 Hz too. Older Windows keeps its default.
    if (cfg_.fps >= 60) {
      ComPtr<WGC::IGraphicsCaptureSession5> fastSession;
      const HRESULT queryHr = wgcSession_.As(&fastSession);
      wgcEventMode_ += "|REV03-query=" + FormatHr(queryHr);
      if (SUCCEEDED(queryHr) && fastSession) {
        ABI::Windows::Foundation::TimeSpan before{};
        ABI::Windows::Foundation::TimeSpan requested{};
        ABI::Windows::Foundation::TimeSpan after{};
        const HRESULT beforeHr = fastSession->get_MinUpdateInterval(&before);
        // 1 ms is the supported floor; the existing encoder cadence
        // still limits encoded output to the configured target FPS.
        requested.Duration = cfg_.fps == 60 ? 80000 : 10000;
        const HRESULT setHr = fastSession->put_MinUpdateInterval(requested);
        const HRESULT afterHr = fastSession->get_MinUpdateInterval(&after);
        wgcEventMode_ += "|before=" + FormatHr(beforeHr) + ":" +
                         std::to_string(before.Duration) +
                         "|set=" + FormatHr(setHr) +
                         "|after=" + FormatHr(afterHr) + ":" +
                         std::to_string(after.Duration);
      }
    }

    hr = wgcSession_->StartCapture();
    if (FAILED(hr)) {
      errorOut = "WGC StartCapture failed (" + FormatHr(hr) + ")";
      return false;
    }

    return true;
  }

  void ShutdownWgcCapture() {
    if (wgcState_) {
      wgcState_->active.store(false, std::memory_order_release);
      wgcState_->cv.notify_all();
    }
    if (wgcFrameRegistered_ && wgcFramePool_) {
      wgcFramePool_->remove_FrameArrived(wgcFrameToken_);
      wgcFrameRegistered_ = false;
    }
    if (wgcClosedRegistered_ && wgcItem_) {
      wgcItem_->remove_Closed(wgcClosedToken_);
      wgcClosedRegistered_ = false;
    }
    if (wgcSession_) {
      ComPtr<ABI::Windows::Foundation::IClosable> closeSession;
      if (SUCCEEDED(wgcSession_.As(&closeSession))) closeSession->Close();
      wgcSession_.Reset();
    }
    if (wgcFramePool_) {
      ComPtr<ABI::Windows::Foundation::IClosable> closePool;
      if (SUCCEEDED(wgcFramePool_.As(&closePool))) closePool->Close();
      wgcFramePool_.Reset();
    }
    wgcFrameHandler_.Reset();
    wgcClosedHandler_.Reset();
    wgcItem_.Reset();
    wgcDevice_.Reset();
    wgcState_.reset();
  }

  bool CaptureWgcWindowFrame() {
    namespace WGC = ABI::Windows::Graphics::Capture;
    namespace WDX = ABI::Windows::Graphics::DirectX;
    namespace WDX11 = ABI::Windows::Graphics::DirectX::Direct3D11;

    if (!wgcFramePool_ || !wgcState_) {
      std::this_thread::sleep_for(std::chrono::milliseconds(8));
      return false;
    }

    // Consume notifications before checking the pool, preventing stale
    // notifications from making the next wait return immediately.
    {
      std::lock_guard<std::mutex> lk(wgcState_->mtx);
      wgcState_->pendingSignals = 0;
    }

    auto drainLatestWgcFrame = [&]() -> ComPtr<WGC::IDirect3D11CaptureFrame> {
      ComPtr<WGC::IDirect3D11CaptureFrame> newest;
      for (int drain = 0; drain < 4; ++drain) {
        ComPtr<WGC::IDirect3D11CaptureFrame> nextFrame;
        HRESULT hr = wgcFramePool_->TryGetNextFrame(&nextFrame);
        if (FAILED(hr) || !nextFrame) break;
        if (newest) {
          ComPtr<ABI::Windows::Foundation::IClosable> closeOld;
          if (SUCCEEDED(newest.As(&closeOld))) closeOld->Close();
        }
        newest = nextFrame;
      }
      return newest;
    };

    // First drain any already-queued frames (zero-latency latest-frame priority)
    ComPtr<WGC::IDirect3D11CaptureFrame> latestFrame = drainLatestWgcFrame();

    // Wait on actual producer cadence, independently of the selected FPS.
    if (!latestFrame && wgcFrameRegistered_) {
      const int waitMs = 16;
      {
        std::unique_lock<std::mutex> lk(wgcState_->mtx);
        wgcState_->cv.wait_for(lk, std::chrono::milliseconds(waitMs), [&] {
          return wgcState_->pendingSignals > 0 || wgcState_->itemClosed.load(std::memory_order_acquire);
        });
        wgcState_->pendingSignals = 0;
      }
      latestFrame = drainLatestWgcFrame();
    } else if (!latestFrame) {
      // Event registration is optional; poll without spinning on older drivers.
      std::this_thread::sleep_for(std::chrono::milliseconds(2));
      latestFrame = drainLatestWgcFrame();
    }

    if (!latestFrame) {
      return false;
    }

    ABI::Windows::Graphics::SizeInt32 contentSize{};
    latestFrame->get_ContentSize(&contentSize);
    bool resized = (contentSize.Width > 0 && contentSize.Height > 0 &&
                    (contentSize.Width != wgcPoolSize_.Width || contentSize.Height != wgcPoolSize_.Height));

    bool copiedFresh = false;
    ComPtr<WDX11::IDirect3DSurface> surface;
    HRESULT hr = latestFrame->get_Surface(&surface);
    if (SUCCEEDED(hr) && surface) {
      ComPtr<IDirect3DDxgiInterfaceAccessLocal> access;
      hr = surface.As(&access);
      if (SUCCEEDED(hr) && access) {
        ComPtr<ID3D11Texture2D> srcTex;
        hr = access->GetInterface(__uuidof(ID3D11Texture2D), reinterpret_cast<void**>(srcTex.GetAddressOf()));
        if (SUCCEEDED(hr) && srcTex) {
          D3D11_TEXTURE2D_DESC srcDesc{};
          srcTex->GetDesc(&srcDesc);
          if (static_cast<int>(srcDesc.Width) != captureWidth_ ||
              static_cast<int>(srcDesc.Height) != captureHeight_ ||
              !bgraTex_ || !vpInputView_) {
            captureWidth_ = static_cast<int>(srcDesc.Width);
            captureHeight_ = static_cast<int>(srcDesc.Height);
            hasWgcContent_ = false;
            sourceFramePending_ = false;
            std::string resizeErr;
            if (!CreateBgraSourceTexture(captureWidth_, captureHeight_, resizeErr) ||
                !RecreateVideoProcessorForInputSize(resizeErr)) {
              vpInputView_.Reset(); // retry safely on next frame
            }
          }
          if (bgraTex_ && vpInputView_) {
            context_->CopyResource(bgraTex_.Get(), srcTex.Get());
            hasWgcContent_ = true;
            copiedFresh = true;
            wgcFramesCaptured_.fetch_add(1, std::memory_order_relaxed);
          }
        }
      }
    }

    ComPtr<ABI::Windows::Foundation::IClosable> closeLatest;
    if (SUCCEEDED(latestFrame.As(&closeLatest))) closeLatest->Close();

    if (resized) {
      wgcPoolSize_ = contentSize;
      wgcFramePool_->Recreate(
          wgcDevice_.Get(),
          WDX::DirectXPixelFormat_B8G8R8A8UIntNormalized,
          3,
          wgcPoolSize_);
    }

    return copiedFresh;
  }

  bool RecreateVideoProcessorForInputSize(std::string& errorOut) {
    vpInputView_.Reset();
    vp_.Reset();
    vpEnum_.Reset();

    D3D11_VIDEO_PROCESSOR_CONTENT_DESC vpDesc{};
    vpDesc.InputFrameFormat = D3D11_VIDEO_FRAME_FORMAT_PROGRESSIVE;
    vpDesc.InputWidth = static_cast<UINT>(captureWidth_);
    vpDesc.InputHeight = static_cast<UINT>(captureHeight_);
    vpDesc.OutputWidth = static_cast<UINT>(cfg_.width);
    vpDesc.OutputHeight = static_cast<UINT>(cfg_.height);
    vpDesc.Usage = D3D11_VIDEO_USAGE_OPTIMAL_SPEED;

    HRESULT hr = videoDevice_->CreateVideoProcessorEnumerator(&vpDesc, &vpEnum_);
    if (FAILED(hr)) {
      errorOut = "CreateVideoProcessorEnumerator failed (" + FormatHr(hr) + ")";
      return false;
    }
    hr = videoDevice_->CreateVideoProcessor(vpEnum_.Get(), 0, &vp_);
    if (FAILED(hr)) {
      errorOut = "CreateVideoProcessor failed (" + FormatHr(hr) + ")";
      return false;
    }

    D3D11_VIDEO_PROCESSOR_INPUT_VIEW_DESC ivDesc{};
    ivDesc.ViewDimension = D3D11_VPIV_DIMENSION_TEXTURE2D;
    ivDesc.Texture2D.MipSlice = 0;
    hr = videoDevice_->CreateVideoProcessorInputView(bgraTex_.Get(), vpEnum_.Get(), &ivDesc, &vpInputView_);
    if (FAILED(hr)) {
      errorOut = "Failed to create VideoProcessorInputView (" + FormatHr(hr) + ")";
      return false;
    }

    if (initialized_) {
      return nv12Pool_.RebindOutputViews(videoDevice_.Get(), vpEnum_.Get(), errorOut);
    }
    nv12Pool_.ResetAll();
    if (!nv12Pool_.Init(device_.Get(), videoDevice_.Get(), vpEnum_.Get(),
                        static_cast<UINT>(cfg_.width), static_cast<UINT>(cfg_.height), errorOut)) {
      return false;
    }
    return true;
  }

  bool InitVideoProcessor(std::string& errorOut) {
    if (FAILED(device_.As(&videoDevice_)) || FAILED(context_.As(&videoContext_))) {
      errorOut = "ID3D11VideoDevice / ID3D11VideoContext unavailable";
      return false;
    }
    return RecreateVideoProcessorForInputSize(errorOut);
  }

  // H.264 HRD buffer is expressed in BYTES (CodecAPI), unlike mean/max
  // bitrate, which are in bits/sec. This requests one second of buffering.
  static constexpr ULONG H264OneSecondBufferBytes(ULONG targetBps) {
    return targetBps / 8u;
  }

  static HRESULT SetCodecU32(ICodecAPI* api, const GUID& key, ULONG value) {
    VARIANT v{};
    v.vt = VT_UI4;
    v.ulVal = value;
    return api->SetValue(&key, &v);
  }

  static std::string ApplyInitialRateControl(ICodecAPI* api, ULONG targetBps) {
    const ULONG maxBps = static_cast<ULONG>(std::llround(static_cast<double>(targetBps) * 1.15));
    const HRESULT modeHr = SetCodecU32(api, CODECAPI_AVEncCommonRateControlMode,
                                       eAVEncCommonRateControlMode_CBR);
    const HRESULT meanHr = SetCodecU32(api, CODECAPI_AVEncCommonMeanBitRate, targetBps);
    // MaxBitRate may be unsupported/ignored in CBR; it is not a hard limit.
    const HRESULT maxHr = SetCodecU32(api, CODECAPI_AVEncCommonMaxBitRate, maxBps);
    const HRESULT bufferHr = SetCodecU32(api, CODECAPI_AVEncCommonBufferSize,
                                         H264OneSecondBufferBytes(targetBps));
    return "mode=" + FormatHr(modeHr) + "|mean=" + FormatHr(meanHr) +
           "|max=" + FormatHr(maxHr) + "|buffer=" + FormatHr(bufferHr) +
           "|targetBps=" + std::to_string(targetBps) +
           "|bufferBytes=" + std::to_string(H264OneSecondBufferBytes(targetBps));
  }

  static void ApplyRealtimeCodecControls(ICodecAPI* api, int fps) {
    SetCodecU32(api, CODECAPI_AVEncCommonQualityVsSpeed, 33);
    VARIANT v{};
    v.vt = VT_BOOL;
    v.boolVal = VARIANT_TRUE;
    api->SetValue(&CODECAPI_AVLowLatencyMode, &v);
    SetCodecU32(api, CODECAPI_AVEncMPVDefaultBPictureCount, 0);
    SetCodecU32(api, CODECAPI_AVEncMPVGOPSize, static_cast<ULONG>(fps * 2));
  }

  bool InitHardwareH264Encoder(std::string& errorOut) {
    UINT resetToken = 0;
    HRESULT hr = MFCreateDXGIDeviceManager(&resetToken, &dxgiManager_);
    if (FAILED(hr)) {
      errorOut = "MFCreateDXGIDeviceManager failed (" + FormatHr(hr) + ")";
      return false;
    }
    hr = dxgiManager_->ResetDevice(device_.Get(), resetToken);
    if (FAILED(hr)) {
      errorOut = "IMFDXGIDeviceManager::ResetDevice failed (" + FormatHr(hr) + ")";
      return false;
    }

    auto readAttrUtf8 = [](IMFActivate* act, const GUID& key) -> std::string {
      LPWSTR w = nullptr;
      UINT32 l = 0;
      std::string out;
      if (act && SUCCEEDED(act->GetAllocatedString(key, &w, &l)) && w) {
        char narrow[512] = {};
        WideCharToMultiByte(CP_UTF8, 0, w, -1, narrow, sizeof(narrow), nullptr, nullptr);
        out = narrow;
        CoTaskMemFree(w);
      }
      return out;
    };

    auto inferVendorWithUrl = [&](const std::string& friendly, const std::string& hwUrl) -> std::string {
      std::string v = InferGpuVendorFromName(friendly);
      if (v != "generic") return v;
      const std::string low = ToLowerAscii(hwUrl);
      if (low.find("ven_10de") != std::string::npos) return "nvidia";
      if (low.find("ven_1002") != std::string::npos) return "amd";
      if (low.find("ven_8086") != std::string::npos) return "intel";
      return InferGpuVendorFromName(hwUrl);
    };

    struct MftCandidate {
      ComPtr<IMFActivate> activate;
      std::string friendlyName;
      std::string hardwareUrl;
      std::string vendor;
      bool luidMatched = false;
      int priority = 100;
    };

    std::vector<MftCandidate> candidates;
    auto pushCandidates = [&](IMFActivate** list, UINT32 cnt, bool luidMatched) {
      if (!list || cnt == 0) return;
      for (UINT32 i = 0; i < cnt; ++i) {
        if (!list[i]) continue;
        MftCandidate c;
        c.activate.Attach(list[i]);  // takes ownership
        c.friendlyName = readAttrUtf8(c.activate.Get(), MFT_FRIENDLY_NAME_Attribute);
        c.hardwareUrl = readAttrUtf8(c.activate.Get(), MFT_ENUM_HARDWARE_URL_Attribute);
        c.vendor = inferVendorWithUrl(c.friendlyName, c.hardwareUrl);
        c.luidMatched = luidMatched;

        // Deduplicate by friendlyName + hardwareUrl (keep higher-priority LUID match)
        bool dup = false;
        for (auto& existing : candidates) {
          if (existing.friendlyName == c.friendlyName && existing.hardwareUrl == c.hardwareUrl) {
            if (luidMatched) existing.luidMatched = true;
            dup = true;
            break;
          }
        }
        if (!dup) {
          if (luidMatched) {
            c.priority = 0;
          } else if (adapterVendor_ != "generic" && c.vendor == adapterVendor_) {
            c.priority = 10;
          } else if (c.vendor == "nvidia") {
            c.priority = 20;
          } else if (c.vendor == "amd") {
            c.priority = 25;
          } else if (c.vendor == "intel") {
            c.priority = 30;
          } else {
            c.priority = 40;
          }
          candidates.push_back(std::move(c));
        }
      }
      CoTaskMemFree(list);
    };

    MFT_REGISTER_TYPE_INFO outType{MFMediaType_Video, MFVideoFormat_H264};
    const UINT32 hwFlags =
        MFT_ENUM_FLAG_HARDWARE | MFT_ENUM_FLAG_ASYNCMFT | MFT_ENUM_FLAG_SYNCMFT | MFT_ENUM_FLAG_SORTANDFILTER;

    // 1. Prefer MFTEnum2 with MFT_ENUM_ADAPTER_LUID bound to the active D3D11 adapter LUID.
    //    CRITICAL RTX 3050 / HYBRID-GPU FIX: On Intel 13th-gen + NVIDIA RTX 3050 laptops/desktops,
    //    MFTEnumEx returns MFTs across ALL adapters and activating a cross-adapter NVIDIA/Intel MFT
    //    can fail with 0x8000FFFF (E_UNEXPECTED). Filtering by exact LUID first prevents mismatch.
    HMODULE mfplat = GetModuleHandleW(L"mfplat.dll");
    if (!mfplat) mfplat = LoadLibraryExW(L"mfplat.dll", nullptr, LOAD_LIBRARY_SEARCH_SYSTEM32);
    if (mfplat && (adapterLuid_.LowPart != 0 || adapterLuid_.HighPart != 0)) {
      using MftEnum2Fn = HRESULT(STDAPICALLTYPE*)(
          GUID, UINT32, const MFT_REGISTER_TYPE_INFO*, const MFT_REGISTER_TYPE_INFO*,
          IMFAttributes*, IMFActivate***, UINT32*);
      auto pMFTEnum2 = reinterpret_cast<MftEnum2Fn>(GetProcAddress(mfplat, "MFTEnum2"));
      if (pMFTEnum2) {
        // MFT_ENUM_ADAPTER_LUID = {1d39518c-e220-4da8-a07f-ba172552d6b1}
        static const GUID kMftEnumAdapterLuid = {
            0x1d39518c, 0xe220, 0x4da8, {0xa0, 0x7f, 0xba, 0x17, 0x25, 0x52, 0xd6, 0xb1}};
        ComPtr<IMFAttributes> enumAttrs;
        if (SUCCEEDED(MFCreateAttributes(&enumAttrs, 1)) && enumAttrs) {
          UINT64 luidVal = (static_cast<UINT64>(static_cast<uint32_t>(adapterLuid_.HighPart)) << 32) |
                           static_cast<UINT64>(adapterLuid_.LowPart);
          enumAttrs->SetUINT64(kMftEnumAdapterLuid, luidVal);
          IMFActivate** luidActivates = nullptr;
          UINT32 luidCount = 0;
          if (SUCCEEDED(pMFTEnum2(MFT_CATEGORY_VIDEO_ENCODER, hwFlags, nullptr, &outType,
                                  enumAttrs.Get(), &luidActivates, &luidCount))) {
            pushCandidates(luidActivates, luidCount, true);
          }
        }
      }
    }

    // 2. Also enumerate ALL hardware H.264 MFTs via MFTEnumEx so if the primary MFT throws
    //    0x8000FFFF (E_UNEXPECTED), we seamlessly try alternate hardware MFTs (NVENC/AMF/QSV)
    //    instead of immediately aborting to CPU OpenH264.
    {
      IMFActivate** allActivates = nullptr;
      UINT32 allCount = 0;
      hr = MFTEnumEx(
          MFT_CATEGORY_VIDEO_ENCODER,
          MFT_ENUM_FLAG_HARDWARE | MFT_ENUM_FLAG_SORTANDFILTER,
          nullptr,
          &outType,
          &allActivates,
          &allCount);
      if (SUCCEEDED(hr) && allActivates && allCount > 0) {
        pushCandidates(allActivates, allCount, false);
      } else if (allActivates) {
        CoTaskMemFree(allActivates);
      }
    }

    if (candidates.empty()) {
      errorOut = "No hardware H.264 Media Foundation MFT encoder found";
      return false;
    }

    std::stable_sort(candidates.begin(), candidates.end(),
                     [](const MftCandidate& a, const MftCandidate& b) { return a.priority < b.priority; });

    const uint64_t mbWidth = static_cast<uint64_t>((cfg_.width + 15) / 16);
    const uint64_t mbHeight = static_cast<uint64_t>((cfg_.height + 15) / 16);
    const uint64_t mbPerSec = mbWidth * mbHeight * static_cast<uint64_t>(std::max(1, cfg_.fps));
    UINT32 h264Level = eAVEncH264VLevel4_2;
    if (mbPerSec <= 245760ULL) {
      h264Level = eAVEncH264VLevel4;
    } else if (mbPerSec <= 522240ULL) {
      h264Level = eAVEncH264VLevel4_2;
    } else if (mbPerSec <= 589824ULL) {
      h264Level = eAVEncH264VLevel5;
    } else if (mbPerSec <= 983040ULL) {
      h264Level = eAVEncH264VLevel5_1;
    } else {
      h264Level = eAVEncH264VLevel5_2;
    }

    std::string attemptLog;
    auto appendAttempt = [&](const std::string& entry) {
      if (!attemptLog.empty()) attemptLog += "; ";
      attemptLog += entry;
    };

    auto configureCandidateMft = [&](MftCandidate& cand, std::string& failReason) -> bool {
      // Try 2 negotiation passes per candidate:
      // Pass 0: standard low-latency attribute + D3D manager + profile cascade
      // Pass 1: compatibility retry (triggered when NVIDIA/OEM MFT throws 0x8000FFFF E_UNEXPECTED
      //         if MF_LOW_LATENCY is set prior to SetOutputType/SetInputType negotiation)
      for (int pass = 0; pass < 2; ++pass) {
        ComPtr<IMFTransform> candMft;
        HRESULT aHr = cand.activate->ActivateObject(IID_PPV_ARGS(&candMft));
        if (FAILED(aHr) || !candMft) {
          failReason = "ActivateObject(" + FormatHr(aHr) + ")";
          return false;
        }

        bool candAsync = false;
        ComPtr<IMFAttributes> attrs;
        if (SUCCEEDED(candMft->GetAttributes(&attrs)) && attrs) {
          UINT32 asyncFlag = 0;
          if (SUCCEEDED(attrs->GetUINT32(MF_TRANSFORM_ASYNC, &asyncFlag)) && asyncFlag != 0) {
            attrs->SetUINT32(MF_TRANSFORM_ASYNC_UNLOCK, TRUE);
            candAsync = true;
          }
          if (pass == 0) {
            attrs->SetUINT32(MF_LOW_LATENCY, TRUE);
          }
        }

        HRESULT d3dHr = candMft->ProcessMessage(
            MFT_MESSAGE_SET_D3D_MANAGER, reinterpret_cast<ULONG_PTR>(dxgiManager_.Get()));
        if (FAILED(d3dHr) && d3dHr != E_NOTIMPL) {
          cand.activate->ShutdownObject();
          failReason = "SET_D3D_MANAGER(" + FormatHr(d3dHr) + ")";
          if (pass == 0 && d3dHr == E_UNEXPECTED) continue;
          return false;
        }

        // REV04 high-FPS first attempt: let the driver see CBR/HRD before
        // negotiating the media types and opening the hardware session.
        // Compatibility pass below does not make these early requests.
        const bool earlyRateControl = cfg_.fps >= 60 && pass == 0;
        const ULONG requestedBps = static_cast<ULONG>(std::llround(cfg_.bitrateMbps * 1000000.0));
        ComPtr<ICodecAPI> earlyCodec;
        std::string candidateRateControl = "legacy-order";
        if (earlyRateControl) {
          const HRESULT apiHr = candMft.As(&earlyCodec);
          candidateRateControl = "early-api=" + FormatHr(apiHr);
          if (SUCCEEDED(apiHr) && earlyCodec) {
            candidateRateControl += "|" + ApplyInitialRateControl(earlyCodec.Get(), requestedBps);
          }
        }

        // Profile/level negotiation cascade: Main+Level -> Main(auto) -> Baseline(auto) -> driver default
        auto trySetOutputType = [&](int profileMode) -> HRESULT {
          ComPtr<IMFMediaType> outMt;
          MFCreateMediaType(&outMt);
          outMt->SetGUID(MF_MT_MAJOR_TYPE, MFMediaType_Video);
          outMt->SetGUID(MF_MT_SUBTYPE, MFVideoFormat_H264);
          outMt->SetUINT32(MF_MT_AVG_BITRATE, static_cast<UINT32>(cfg_.bitrateMbps * 1000000.0));
          outMt->SetUINT32(MF_MT_INTERLACE_MODE, MFVideoInterlace_Progressive);
          if (profileMode == 0) {
            outMt->SetUINT32(MF_MT_MPEG2_PROFILE, eAVEncH264VProfile_Main);
            outMt->SetUINT32(MF_MT_MPEG2_LEVEL, h264Level);
          } else if (profileMode == 1) {
            outMt->SetUINT32(MF_MT_MPEG2_PROFILE, eAVEncH264VProfile_Main);
          } else if (profileMode == 2) {
            outMt->SetUINT32(MF_MT_MPEG2_PROFILE, eAVEncH264VProfile_Base);
          }
          MFSetAttributeSize(outMt.Get(), MF_MT_FRAME_SIZE, static_cast<UINT32>(cfg_.width), static_cast<UINT32>(cfg_.height));
          MFSetAttributeRatio(outMt.Get(), MF_MT_FRAME_RATE, static_cast<UINT32>(cfg_.fps), 1);
          MFSetAttributeRatio(outMt.Get(), MF_MT_PIXEL_ASPECT_RATIO, 1, 1);
          return candMft->SetOutputType(0, outMt.Get(), 0);
        };

        HRESULT outHr = E_FAIL;
        for (int pMode = 0; pMode < 4; ++pMode) {
          outHr = trySetOutputType(pMode);
          if (SUCCEEDED(outHr)) break;
        }
        if (FAILED(outHr)) {
          cand.activate->ShutdownObject();
          failReason = "SetOutputType(" + FormatHr(outHr) + ")";
          if (pass == 0 && (outHr == E_UNEXPECTED || earlyRateControl)) continue;
          return false;
        }

        ComPtr<IMFMediaType> inMt;
        MFCreateMediaType(&inMt);
        inMt->SetGUID(MF_MT_MAJOR_TYPE, MFMediaType_Video);
        inMt->SetGUID(MF_MT_SUBTYPE, MFVideoFormat_NV12);
        inMt->SetUINT32(MF_MT_INTERLACE_MODE, MFVideoInterlace_Progressive);
        MFSetAttributeSize(inMt.Get(), MF_MT_FRAME_SIZE, static_cast<UINT32>(cfg_.width), static_cast<UINT32>(cfg_.height));
        MFSetAttributeRatio(inMt.Get(), MF_MT_FRAME_RATE, static_cast<UINT32>(cfg_.fps), 1);
        MFSetAttributeRatio(inMt.Get(), MF_MT_PIXEL_ASPECT_RATIO, 1, 1);

        HRESULT inHr = candMft->SetInputType(0, inMt.Get(), 0);
        if (FAILED(inHr)) {
          cand.activate->ShutdownObject();
          failReason = "SetInputType(NV12," + FormatHr(inHr) + ")";
          if (pass == 0 && (inHr == E_UNEXPECTED || earlyRateControl)) continue;
          return false;
        }

        // Drivers may expose more controls only after setting media types.
        // Apply the same target and existing low-latency preset before start.
        if (earlyRateControl) {
          if (!earlyCodec) candMft.As(&earlyCodec);
          if (earlyCodec) {
            candidateRateControl += "|prestream|" + ApplyInitialRateControl(earlyCodec.Get(), requestedBps);
            ApplyRealtimeCodecControls(earlyCodec.Get(), cfg_.fps);
          }
        }

        // Probe BEGIN_STREAMING early so drivers that throw 0x8000FFFF upon hardware session open
        // immediately advance to the next candidate instead of stalling at 0 encoded frames.
        HRESULT beginHr = candMft->ProcessMessage(MFT_MESSAGE_NOTIFY_BEGIN_STREAMING, 0);
        if (FAILED(beginHr) && beginHr != E_NOTIMPL) {
          cand.activate->ShutdownObject();
          failReason = "BEGIN_STREAMING(" + FormatHr(beginHr) + ")";
          if (pass == 0 && (beginHr == E_UNEXPECTED || earlyRateControl)) continue;
          return false;
        }

        // Success: commit this verified hardware MFT
        mft_ = candMft;
        rateControlInit_ = candidateRateControl;
        isAsync_ = candAsync;
        encoderName_ = cand.friendlyName.empty() ? "Hardware H.264 MFT" : cand.friendlyName;
        adapterEncoderMatched_ =
            cand.luidMatched || (adapterVendor_ == "generic") || (cand.vendor == "generic") ||
            (cand.vendor == adapterVendor_);
        return true;
      }
      return false;
    };

    bool activated = false;
    for (auto& cand : candidates) {
      std::string failReason;
      if (configureCandidateMft(cand, failReason)) {
        activated = true;
        appendAttempt((cand.friendlyName.empty() ? "HW-MFT" : cand.friendlyName) + ":OK");
        break;
      }
      appendAttempt((cand.friendlyName.empty() ? "HW-MFT" : cand.friendlyName) + ":" + failReason);
    }

    attemptedEncoders_ = attemptLog;
    if (!activated || !mft_) {
      errorOut = "Failed to activate any hardware H.264 MFT [" + attemptLog + "]";
      return false;
    }

    currentTargetBitrateMbps_.store(cfg_.bitrateMbps, std::memory_order_release);
    bitrateUpdateFailures_.store(0, std::memory_order_release);

    if (SUCCEEDED(mft_.As(&codecApi_)) && codecApi_) {
      const ULONG targetBps = static_cast<ULONG>(std::llround(cfg_.bitrateMbps * 1000000.0));
      // Retain the original post-negotiation control attempt for compatibility.
      // The 30/60 FPS path keeps its order and quality preset; only HRD units
      // and diagnostic reporting change there.
      rateControlInit_ += "|postbegin|" + ApplyInitialRateControl(codecApi_.Get(), targetBps);
      ApplyRealtimeCodecControls(codecApi_.Get(), cfg_.fps);
    } else {
      rateControlInit_ += "|codec-api-unavailable";
    }

    // Report the negotiated media type, not an assumed driver bitrate.
    ComPtr<IMFMediaType> negotiatedOut;
    const HRESULT negotiatedHr = mft_->GetOutputCurrentType(0, &negotiatedOut);
    rateControlInit_ += "|outputType=" + FormatHr(negotiatedHr);
    if (SUCCEEDED(negotiatedHr) && negotiatedOut) {
      UINT32 rateNum = 0, rateDen = 0, avgBps = 0;
      if (SUCCEEDED(MFGetAttributeRatio(negotiatedOut.Get(), MF_MT_FRAME_RATE, &rateNum, &rateDen))) {
        rateControlInit_ += "|mediaFps=" + std::to_string(rateNum) + "/" + std::to_string(rateDen);
      }
      if (SUCCEEDED(negotiatedOut->GetUINT32(MF_MT_AVG_BITRATE, &avgBps))) {
        rateControlInit_ += "|mediaAvgBps=" + std::to_string(avgBps);
      }
    }

    if (isAsync_) {
      hr = mft_.As(&eventGen_);
      if (FAILED(hr) || !eventGen_) {
        errorOut = "Async MFT missing IMFMediaEventGenerator (" + FormatHr(hr) + ")";
        return false;
      }
      asyncState_ = std::make_shared<MfAsyncState>();
      asyncCallback_.Attach(new MfAsyncCallback(eventGen_.Get(), asyncState_));
      hr = eventGen_->BeginGetEvent(asyncCallback_.Get(), nullptr);
      if (FAILED(hr)) {
        errorOut = "Async MFT BeginGetEvent failed (" + FormatHr(hr) + ")";
        return false;
      }
    }

    mft_->ProcessMessage(MFT_MESSAGE_NOTIFY_BEGIN_STREAMING, 0);
    mft_->ProcessMessage(MFT_MESSAGE_NOTIFY_START_OF_STREAM, 0);
    return true;
  }

  // CRITICAL FIX #1: Populate reusable CPU BGRA buffer and upload via UpdateSubresource
  // onto D3D11_USAGE_DEFAULT texture (ZERO Map WRITE_DISCARD!).
  void RenderSyntheticMotionFrame(uint64_t seq) {
    const size_t stride = static_cast<size_t>(captureWidth_) * 4u;
    const size_t needed = stride * static_cast<size_t>(captureHeight_);
    if (syntheticBgraBuffer_.size() != needed) {
      syntheticBgraBuffer_.assign(needed, 0);
    }

    const int barX = static_cast<int>((seq * 18) % static_cast<uint64_t>(std::max(1, captureWidth_)));
    const int barY = static_cast<int>((seq * 10) % static_cast<uint64_t>(std::max(1, captureHeight_)));
    const uint8_t accentR = static_cast<uint8_t>((seq * 5) & 0xFF);
    const uint8_t accentG = static_cast<uint8_t>(128 + ((seq * 3) & 0x7F));
    const uint8_t accentB = static_cast<uint8_t>(220 - ((seq * 2) & 0x7F));

    uint8_t* base = syntheticBgraBuffer_.data();
    for (int y = 0; y < captureHeight_; ++y) {
      uint8_t* row = base + static_cast<size_t>(y) * stride;
      const uint8_t gradY = static_cast<uint8_t>((y * 180) / std::max(1, captureHeight_));
      const bool inHorizBand = (std::abs(y - barY) < 28);
      for (int x = 0; x < captureWidth_; ++x) {
        const bool inVertBar = (std::abs(x - barX) < 60);
        const bool inChecker = (((x >> 5) + (y >> 5) + static_cast<int>(seq >> 2)) & 1) == 0;
        uint8_t b = static_cast<uint8_t>(24 + (gradY >> 1));
        uint8_t g = static_cast<uint8_t>(18 + (inChecker ? 24 : 8));
        uint8_t r = static_cast<uint8_t>(20 + ((x * 96) / std::max(1, captureWidth_)));
        if (inVertBar || inHorizBand) {
          b = accentB;
          g = accentG;
          r = accentR;
        }
        row[x * 4 + 0] = b;
        row[x * 4 + 1] = g;
        row[x * 4 + 2] = r;
        row[x * 4 + 3] = 255;
      }
    }

    context_->UpdateSubresource(bgraTex_.Get(), 0, nullptr, base, static_cast<UINT>(stride), 0);
  }

  bool TryReacquireDxgiDuplication() {
    dxgiDup_.Reset();
    ID3D11Device* capDev = (dxgiCrossAdapter_ && dxgiCaptureDevice_) ? dxgiCaptureDevice_.Get() : device_.Get();
    if (!capDev) return false;
    ComPtr<IDXGIDevice> dxgiDev;
    if (FAILED(capDev->QueryInterface(IID_PPV_ARGS(&dxgiDev))) || !dxgiDev) return false;
    ComPtr<IDXGIAdapter> adapter;
    if (FAILED(dxgiDev->GetAdapter(&adapter)) || !adapter) return false;
    ComPtr<IDXGIOutput> output;
    if (FAILED(adapter->EnumOutputs(dxgiOutputIndex_, &output)) || !output) return false;
    ComPtr<IDXGIOutput1> output1;
    if (FAILED(output.As(&output1)) || !output1) return false;
    HRESULT hr = output1->DuplicateOutput(capDev, &dxgiDup_);
    return SUCCEEDED(hr) && dxgiDup_ != nullptr;
  }

  bool CaptureDxgiFrame(double& dxgiHoldMsOut) {
    if (!dxgiDup_ && !TryReacquireDxgiDuplication()) {
      std::this_thread::sleep_for(std::chrono::milliseconds(16));
      return false;
    }
    DXGI_OUTDUPL_FRAME_INFO frameInfo{};
    ComPtr<IDXGIResource> res;
    // Source-driven wait: do not sample DXGI once per output-frame timer.
    const UINT dxgiWaitMs = 16u;
    HRESULT hr = dxgiDup_->AcquireNextFrame(dxgiWaitMs, &frameInfo, &res);
    if (hr == DXGI_ERROR_WAIT_TIMEOUT) return false;
    if (hr == DXGI_ERROR_ACCESS_LOST) {
      hasDxgiContent_ = false;
      TryReacquireDxgiDuplication();
      std::this_thread::sleep_for(std::chrono::milliseconds(8));
      return false;
    }
    if (FAILED(hr)) {
      std::this_thread::sleep_for(std::chrono::milliseconds(8));
      return false;
    }

    const double acquiredMs = NowMs();
    // Pointer-only updates are not new game frames. Exactly one ReleaseFrame
    // for each successful acquisition, before any NV12 conversion or CPU map.
    const bool hasNewImage = frameInfo.LastPresentTime.QuadPart > 0 ||
                             frameInfo.AccumulatedFrames > 0;
    ComPtr<ID3D11Texture2D> srcTex;
    bool copiedFresh = false;
    const bool hasTexture = hasNewImage && SUCCEEDED(res.As(&srcTex)) && srcTex;
    const bool crossAdapter = dxgiCrossAdapter_ && dxgiCaptureContext_ && dxgiStagingTex_;
    if (hasTexture) {
      D3D11_TEXTURE2D_DESC desc{};
      srcTex->GetDesc(&desc);
      if (static_cast<int>(desc.Width) != captureWidth_ ||
          static_cast<int>(desc.Height) != captureHeight_ || !bgraTex_ || !vpInputView_) {
        srcTex.Reset();
        res.Reset();
        dxgiDup_->ReleaseFrame();
        dxgiHoldMsOut = NowMs() - acquiredMs;
        hasDxgiContent_ = false;
        sourceFramePending_ = false;
        captureWidth_ = static_cast<int>(desc.Width);
        captureHeight_ = static_cast<int>(desc.Height);
        std::string resizeErr;
        if (crossAdapter) {
          D3D11_TEXTURE2D_DESC staging = desc;
          staging.Usage = D3D11_USAGE_STAGING;
          staging.BindFlags = 0;
          staging.CPUAccessFlags = D3D11_CPU_ACCESS_READ;
          staging.MiscFlags = 0;
          ComPtr<ID3D11Texture2D> newStaging;
          if (FAILED(dxgiCaptureDevice_->CreateTexture2D(&staging, nullptr, &newStaging))) {
            vpInputView_.Reset();
            return false;
          }
          dxgiStagingTex_ = newStaging;
        }
        if (!CreateBgraSourceTexture(captureWidth_, captureHeight_, resizeErr) ||
            !RecreateVideoProcessorForInputSize(resizeErr)) {
          vpInputView_.Reset();
        }
        return false;
      }
    }
    if (hasTexture) {
      if (crossAdapter) {
        dxgiCaptureContext_->CopyResource(dxgiStagingTex_.Get(), srcTex.Get());
      } else {
        context_->CopyResource(bgraTex_.Get(), srcTex.Get());
        copiedFresh = true;
      }
    }
    srcTex.Reset();
    res.Reset();
    dxgiDup_->ReleaseFrame();
    dxgiHoldMsOut = NowMs() - acquiredMs;

    if (hasTexture && crossAdapter) {
      D3D11_MAPPED_SUBRESOURCE mapped{};
      if (SUCCEEDED(dxgiCaptureContext_->Map(dxgiStagingTex_.Get(), 0, D3D11_MAP_READ, 0, &mapped))) {
        if (mapped.pData) {
          context_->UpdateSubresource(bgraTex_.Get(), 0, nullptr, mapped.pData, mapped.RowPitch, 0);
          copiedFresh = true;
        }
        dxgiCaptureContext_->Unmap(dxgiStagingTex_.Get(), 0);
      }
    }
    if (copiedFresh) {
      hasDxgiContent_ = true;
      dxgiFramesCaptured_.fetch_add(1, std::memory_order_relaxed);
    }
    return copiedFresh;
  }

  bool ConvertBgraToNv12(int slotIdx) {
    ID3D11VideoProcessorOutputView* outView = nv12Pool_.slots[slotIdx].outputView.Get();
    if (!outView || !vpInputView_) return false;
    D3D11_VIDEO_PROCESSOR_STREAM stream{};
    stream.Enable = TRUE;
    stream.pInputSurface = vpInputView_.Get();
    HRESULT hr = videoContext_->VideoProcessorBlt(vp_.Get(), outView, 0, 1, &stream);
    if (FAILED(hr)) return false;
    // CRITICAL GPU SYNC FIX (matching validated bench_main.cpp):
    // Flush the D3D11 command queue right after VideoProcessorBlt so the GPU begins
    // executing BGRA->NV12 conversion immediately before the Async MFT worker submits
    // the NV12 texture to ProcessInput — eliminating implicit batching stalls (~30-32 FPS cap).
    context_->Flush();
    return true;
  }

  void ApplyPendingCodecControls() {
    if (!codecApi_) return;
    if (bitrateUpdatePending_.exchange(false, std::memory_order_acq_rel)) {
      const double mbps = pendingBitrateMbps_.load(std::memory_order_acquire);
      const ULONG targetBps = static_cast<ULONG>(std::llround(mbps * 1000000.0));
      const ULONG maxBps = static_cast<ULONG>(std::llround(static_cast<double>(targetBps) * 1.15));
      VARIANT v{};
      v.vt = VT_UI4;
      v.ulVal = targetBps;
      const HRESULT hrMean = codecApi_->SetValue(&CODECAPI_AVEncCommonMeanBitRate, &v);
      v.ulVal = maxBps;
      codecApi_->SetValue(&CODECAPI_AVEncCommonMaxBitRate, &v);
      v.ulVal = H264OneSecondBufferBytes(targetBps);
      const HRESULT hrBuffer = codecApi_->SetValue(&CODECAPI_AVEncCommonBufferSize, &v);
      if (SUCCEEDED(hrMean)) {
        currentTargetBitrateMbps_.store(mbps, std::memory_order_release);
      }
      if (FAILED(hrMean) || FAILED(hrBuffer)) {
        bitrateUpdateFailures_.fetch_add(1, std::memory_order_relaxed);
      }
    }
    if (forceKeyFrame_.exchange(false, std::memory_order_acq_rel)) {
      VARIANT v{};
      v.vt = VT_UI4;
      v.ulVal = 1;
      codecApi_->SetValue(&CODECAPI_AVEncVideoForceKeyFrame, &v);
    }
  }

  void SubmitJobOnWorkerThread(const PendingEncodeJob& job) {
    ID3D11Texture2D* nv12Tex = nv12Pool_.slots[job.slotIdx].texture.Get();
    if (!nv12Tex) {
      nv12Pool_.ReleaseSlot(job.slotIdx, false);
      return;
    }

    ApplyPendingCodecControls();

    ComPtr<IMFSample> inSample;
    bool slotTracked = false;
    ComPtr<IMFTrackedSample> tracked;
    HRESULT hr = MFCreateTrackedSample(&tracked);
    if (SUCCEEDED(hr) && tracked) {
      ComPtr<TrackedSurfaceReleaseCallback> relCb =
          Microsoft::WRL::Make<TrackedSurfaceReleaseCallback>(&nv12Pool_, job.slotIdx);
      if (relCb && SUCCEEDED(tracked->SetAllocator(relCb.Get(), nullptr)) &&
          SUCCEEDED(tracked.As(&inSample))) {
        slotTracked = true;
      }
    }
    if (!inSample) {
      hr = MFCreateSample(&inSample);
      if (FAILED(hr) || !inSample) {
        nv12Pool_.ReleaseSlot(job.slotIdx, false);
        return;
      }
    }

    ComPtr<IMFMediaBuffer> buf;
    hr = MFCreateDXGISurfaceBuffer(__uuidof(ID3D11Texture2D), nv12Tex, 0, FALSE, &buf);
    if (SUCCEEDED(hr) && buf) {
      ComPtr<IMF2DBuffer> buf2d;
      if (SUCCEEDED(buf.As(&buf2d)) && buf2d) {
        DWORD len = 0;
        if (SUCCEEDED(buf2d->GetContiguousLength(&len))) {
          buf->SetCurrentLength(len);
        }
      }
      inSample->AddBuffer(buf.Get());
      inSample->SetSampleTime(job.pts100ns);
      inSample->SetSampleDuration(job.dur100ns);

      hr = mft_->ProcessInput(0, inSample.Get(), 0);
      if (SUCCEEDED(hr)) {
        inFlightMeta_.push_back({job.seq, job.rtpTimestamp90k, job.captureMs});
      } else {
        encoderInputFailures_.fetch_add(1, std::memory_order_relaxed);
      }
    }

    if (!slotTracked) {
      nv12Pool_.ReleaseSlot(job.slotIdx, false);
    }
  }

  void PullAndDispatchOutput() {
    MFT_OUTPUT_STREAM_INFO info{};
    mft_->GetOutputStreamInfo(0, &info);

    MFT_OUTPUT_DATA_BUFFER outBuf{};
    outBuf.dwStreamID = 0;
    ComPtr<IMFSample> allocSample;
    const bool mftProvidesSample =
        (info.dwFlags & (MFT_OUTPUT_STREAM_PROVIDES_SAMPLES | MFT_OUTPUT_STREAM_CAN_PROVIDE_SAMPLES)) != 0;
    if (!mftProvidesSample) {
      MFCreateSample(&allocSample);
      ComPtr<IMFMediaBuffer> memBuf;
      MFCreateMemoryBuffer(std::max<DWORD>(info.cbSize, 1024 * 1024), &memBuf);
      allocSample->AddBuffer(memBuf.Get());
      outBuf.pSample = allocSample.Get();
    }

    DWORD status = 0;
    HRESULT hr = mft_->ProcessOutput(0, 1, &outBuf, &status);
    if (outBuf.pEvents) outBuf.pEvents->Release();
    if (FAILED(hr) || !outBuf.pSample) {
      if (mftProvidesSample && outBuf.pSample) outBuf.pSample->Release();
      return;
    }

    ComPtr<IMFSample> sample;
    if (mftProvidesSample) {
      sample.Attach(outBuf.pSample);
    } else {
      sample = allocSample;
    }

    ComPtr<IMFMediaBuffer> outMem;
    hr = sample->ConvertToContiguousBuffer(&outMem);
    if (FAILED(hr) || !outMem) return;

    BYTE* data = nullptr;
    DWORD curLen = 0;
    hr = outMem->Lock(&data, nullptr, &curLen);
    if (FAILED(hr) || !data || curLen == 0) return;

    auto frame = std::make_shared<EncodedVideoFrame>();
    frame->annexB.assign(data, data + curLen);
    outMem->Unlock();

    InFlightMeta meta{};
    if (!inFlightMeta_.empty()) {
      meta = inFlightMeta_.front();
      inFlightMeta_.pop_front();
    }
    frame->seq = meta.seq;
    frame->rtpTimestamp90k = meta.rtpTimestamp90k;
    frame->captureTimeMs = meta.captureMs;
    frame->encodeDoneMs = NowMs();
    if (meta.captureMs > 0.0 && frame->encodeDoneMs >= meta.captureMs) {
      const double encMs = frame->encodeDoneMs - meta.captureMs;
      if (encMs < 500.0) {
        encodeTimeSumUs_.fetch_add(static_cast<uint64_t>(encMs * 1000.0), std::memory_order_relaxed);
        encodeTimeSamples_.fetch_add(1, std::memory_order_relaxed);
      }
    }

    ParsedH264AccessUnit parsed = ParseH264AnnexB(frame->annexB.data(), frame->annexB.size());
    UINT32 cleanPoint = 0;
    sample->GetUINT32(MFSampleExtension_CleanPoint, &cleanPoint);
    frame->isKeyFrame = parsed.hasIdr || cleanPoint != 0;
    frame->hasSps = parsed.hasSps;
    frame->hasPps = parsed.hasPps;

    if (parsed.hasSps || parsed.hasPps) {
      std::lock_guard<std::mutex> lk(encoderControlMtx_);
      if (!parsed.spsAnnexB.empty()) cachedSps_ = parsed.spsAnnexB;
      if (!parsed.ppsAnnexB.empty()) cachedPps_ = parsed.ppsAnnexB;
    }

    encodedFramesCount_.fetch_add(1, std::memory_order_relaxed);
    encodedBytesTotal_.fetch_add(static_cast<uint64_t>(frame->annexB.size()), std::memory_order_relaxed);
    if (onEncodedFrame_) {
      onEncodedFrame_(frame);
    }
  }

  void PullSyncOutput() {
    for (int i = 0; i < 4; ++i) {
      MFT_OUTPUT_STREAM_INFO info{};
      mft_->GetOutputStreamInfo(0, &info);
      MFT_OUTPUT_DATA_BUFFER outBuf{};
      outBuf.dwStreamID = 0;
      ComPtr<IMFSample> allocSample;
      const bool mftProvides =
          (info.dwFlags & (MFT_OUTPUT_STREAM_PROVIDES_SAMPLES | MFT_OUTPUT_STREAM_CAN_PROVIDE_SAMPLES)) != 0;
      if (!mftProvides) {
        MFCreateSample(&allocSample);
        ComPtr<IMFMediaBuffer> memBuf;
        MFCreateMemoryBuffer(std::max<DWORD>(info.cbSize, 1024 * 1024), &memBuf);
        allocSample->AddBuffer(memBuf.Get());
        outBuf.pSample = allocSample.Get();
      }
      DWORD status = 0;
      HRESULT hr = mft_->ProcessOutput(0, 1, &outBuf, &status);
      if (outBuf.pEvents) outBuf.pEvents->Release();
      if (hr == MF_E_TRANSFORM_NEED_MORE_INPUT) {
        if (mftProvides && outBuf.pSample) outBuf.pSample->Release();
        break;
      }
      if (FAILED(hr) || !outBuf.pSample) {
        if (mftProvides && outBuf.pSample) outBuf.pSample->Release();
        break;
      }
      ComPtr<IMFSample> sample;
      if (mftProvides) sample.Attach(outBuf.pSample);
      else sample = allocSample;
      ComPtr<IMFMediaBuffer> outMem;
      if (SUCCEEDED(sample->ConvertToContiguousBuffer(&outMem)) && outMem) {
        BYTE* data = nullptr;
        DWORD curLen = 0;
        if (SUCCEEDED(outMem->Lock(&data, nullptr, &curLen)) && data && curLen > 0) {
          auto frame = std::make_shared<EncodedVideoFrame>();
          frame->annexB.assign(data, data + curLen);
          outMem->Unlock();
          InFlightMeta meta{};
          if (!inFlightMeta_.empty()) {
            meta = inFlightMeta_.front();
            inFlightMeta_.pop_front();
          }
          frame->seq = meta.seq;
          frame->rtpTimestamp90k = meta.rtpTimestamp90k;
          frame->captureTimeMs = meta.captureMs;
          frame->encodeDoneMs = NowMs();
          ParsedH264AccessUnit parsed = ParseH264AnnexB(frame->annexB.data(), frame->annexB.size());
          UINT32 cleanPoint = 0;
          sample->GetUINT32(MFSampleExtension_CleanPoint, &cleanPoint);
          frame->isKeyFrame = parsed.hasIdr || cleanPoint != 0;
          frame->hasSps = parsed.hasSps;
          frame->hasPps = parsed.hasPps;
          if (parsed.hasSps || parsed.hasPps) {
            std::lock_guard<std::mutex> lk(encoderControlMtx_);
            if (!parsed.spsAnnexB.empty()) cachedSps_ = parsed.spsAnnexB;
            if (!parsed.ppsAnnexB.empty()) cachedPps_ = parsed.ppsAnnexB;
          }
          encodedFramesCount_.fetch_add(1, std::memory_order_relaxed);
          encodedBytesTotal_.fetch_add(static_cast<uint64_t>(frame->annexB.size()), std::memory_order_relaxed);
          if (onEncodedFrame_) onEncodedFrame_(frame);
        }
      }
    }
  }

  void EncoderWorkerLoop() {
    HRESULT coHr = CoInitializeEx(nullptr, COINIT_MULTITHREADED);
    bool didCo = SUCCEEDED(coHr);
    ScopedMmcssThread mmcss(L"Capture");

    int pendingNeedInput = 0;

    while (true) {
      std::deque<MfEventItem> localEvents;
      bool stopNow = false;
      {
        std::unique_lock<std::mutex> lk(asyncState_->mtx);
        asyncState_->cv.wait_for(lk, std::chrono::milliseconds(10), [&] {
          return !asyncState_->events.empty() ||
                 (pendingNeedInput > 0 && !inputQueue_.empty()) ||
                 workerStop_.load(std::memory_order_acquire);
        });
        localEvents.swap(asyncState_->events);
        stopNow = workerStop_.load(std::memory_order_acquire);
      }

      // 1. Drain outputs FIRST so D3D11 NV12 surfaces are released promptly
      for (const auto& ev : localEvents) {
        if (ev.type == METransformNeedInput) {
          pendingNeedInput++;
        } else if (ev.type == METransformHaveOutput) {
          PullAndDispatchOutput();
        }
      }

      if (stopNow) break;

      // 2. Feed queued NV12 slots whenever MFT signals NeedInput
      while (pendingNeedInput > 0) {
        PendingEncodeJob job{};
        bool hasJob = false;
        {
          std::lock_guard<std::mutex> lk(asyncState_->mtx);
          const double maxQueueAgeMs = 2.0 * 1000.0 / std::max(15, cfg_.fps);
          while (inputQueue_.size() > 1 &&
                 NowMs() - inputQueue_.front().captureMs > maxQueueAgeMs) {
            nv12Pool_.ReleaseSlot(inputQueue_.front().slotIdx, false);
            inputQueue_.pop_front();
            poolBackpressureDrops_.fetch_add(1, std::memory_order_relaxed);
          }
          if (!inputQueue_.empty()) {
            job = inputQueue_.front();
            inputQueue_.pop_front();
            hasJob = true;
          }
        }
        if (!hasJob) break;
        pendingNeedInput--;
        SubmitJobOnWorkerThread(job);
      }
    }

    // Release any remaining queued slots on teardown
    {
      std::lock_guard<std::mutex> lk(asyncState_->mtx);
      while (!inputQueue_.empty()) {
        auto job = inputQueue_.front();
        inputQueue_.pop_front();
        nv12Pool_.ReleaseSlot(job.slotIdx, false);
      }
    }
    if (didCo) CoUninitialize();
  }

  CaptureConfig cfg_{};
  blackstream::LiveFrameCadence cadence_;
  bool sourceFramePending_ = false;
  std::atomic<uint64_t> frameSubmittedCount_{0};
  std::atomic<uint64_t> freshSubmittedCount_{0};
  std::atomic<uint64_t> repeatedSubmittedCount_{0};
  EncodedFrameHandler onEncodedFrame_;
  bool comInit_ = false;
  bool roInit_ = false;
  bool mfInit_ = false;
  bool initialized_ = false;
  bool isAsync_ = false;
  bool hasDxgiContent_ = false;
  bool hasWgcContent_ = false;
  int captureWidth_ = 1920;
  int captureHeight_ = 1080;
  HWND targetHwnd_ = nullptr;

  ComPtr<ID3D11Device> device_;
  ComPtr<ID3D11DeviceContext> context_;
  ComPtr<ID3D11Device> dxgiCaptureDevice_;
  ComPtr<ID3D11DeviceContext> dxgiCaptureContext_;
  ComPtr<ID3D11Texture2D> dxgiStagingTex_;
  bool dxgiCrossAdapter_ = false;
  ComPtr<IDXGIOutputDuplication> dxgiDup_;
  ComPtr<ID3D11Texture2D> bgraTex_;
  ComPtr<ID3D11VideoDevice> videoDevice_;
  ComPtr<ID3D11VideoContext> videoContext_;
  ComPtr<ID3D11VideoProcessorEnumerator> vpEnum_;
  ComPtr<ID3D11VideoProcessor> vp_;
  ComPtr<ID3D11VideoProcessorInputView> vpInputView_;
  Nv12SurfacePool nv12Pool_;
  std::vector<uint8_t> syntheticBgraBuffer_;

  // Real WGC Window Capture members
  ComPtr<ABI::Windows::Graphics::Capture::IGraphicsCaptureItem> wgcItem_;
  ComPtr<ABI::Windows::Graphics::DirectX::Direct3D11::IDirect3DDevice> wgcDevice_;
  ComPtr<ABI::Windows::Graphics::Capture::IDirect3D11CaptureFramePool> wgcFramePool_;
  ComPtr<ABI::Windows::Graphics::Capture::IGraphicsCaptureSession> wgcSession_;
  ComPtr<ABI::Windows::Foundation::ITypedEventHandler<ABI::Windows::Graphics::Capture::GraphicsCaptureItem*, IInspectable*>> wgcClosedHandler_;
  ComPtr<ABI::Windows::Foundation::ITypedEventHandler<ABI::Windows::Graphics::Capture::Direct3D11CaptureFramePool*, IInspectable*>> wgcFrameHandler_;
  EventRegistrationToken wgcClosedToken_{};
  EventRegistrationToken wgcFrameToken_{};
  bool wgcClosedRegistered_ = false;
  bool wgcFrameRegistered_ = false;
  ABI::Windows::Graphics::SizeInt32 wgcPoolSize_{};
  std::shared_ptr<WgcSharedEventState> wgcState_;
  std::string wgcEventMode_ = "none";
  std::atomic<uint64_t> wgcFramesCaptured_{0};
  std::atomic<bool> wgcWindowClosed_{false};

  // Media Foundation Async MFT members
  ComPtr<IMFDXGIDeviceManager> dxgiManager_;
  ComPtr<IMFTransform> mft_;
  ComPtr<ICodecAPI> codecApi_;
  ComPtr<IMFMediaEventGenerator> eventGen_;
  ComPtr<MfAsyncCallback> asyncCallback_;
  std::shared_ptr<MfAsyncState> asyncState_;
  std::deque<PendingEncodeJob> inputQueue_;
  std::deque<InFlightMeta> inFlightMeta_;
  std::thread workerThread_;
  std::atomic<bool> workerStop_{false};

  std::mutex encoderControlMtx_;
  std::atomic<bool> forceKeyFrame_{true};
  std::atomic<bool> bitrateUpdatePending_{false};
  std::atomic<double> pendingBitrateMbps_{12.0};
  std::atomic<double> currentTargetBitrateMbps_{12.0};
  std::atomic<uint64_t> bitrateUpdateFailures_{0};
  std::atomic<uint64_t> encodedFramesCount_{0};
  std::atomic<uint64_t> encodedBytesTotal_{0};
  std::atomic<uint64_t> poolBackpressureDrops_{0};
  std::atomic<uint64_t> dxgiFramesCaptured_{0};
  std::atomic<uint64_t> captureTimeSumUs_{0};
  std::atomic<uint64_t> captureTimeSamples_{0};
  std::atomic<uint64_t> encodeTimeSumUs_{0};
  std::atomic<uint64_t> encodeTimeSamples_{0};
  std::vector<uint8_t> cachedSps_;
  std::vector<uint8_t> cachedPps_;
  std::string gpuName_ = "Unknown GPU";
  std::string adapterVendor_ = "generic";
  LUID adapterLuid_{0, 0};
  UINT dxgiOutputIndex_ = 0;
  bool adapterEncoderMatched_ = true;
  std::string encoderName_ = "Unknown HW H.264 MFT";
  std::string attemptedEncoders_;
  std::string rateControlInit_;
  std::atomic<uint64_t> encoderInputFailures_{0};
};

// ---------------------------------------------------------------------------
// Native Synchronized Opus Audio Bridge (WASAPI 48 kHz Stereo Float32 -> Opus)
// Receives framed PCM over an authenticated localhost-only TCP socket from
// Electron main process (tapped from protected windowsAudioService.cjs) and
// encodes 20 ms (960-sample) stereo Opus packets aligned to shared wallclock.
// ---------------------------------------------------------------------------
struct EncodedAudioFrame {
  std::vector<uint8_t> opusPayload;
  uint32_t rtpTimestamp48k = 0;
  uint64_t seq = 0;
};

class ScopedWinsock {
 public:
  ScopedWinsock() {
    WSADATA wsa{};
    ok_ = (WSAStartup(MAKEWORD(2, 2), &wsa) == 0);
  }
  ~ScopedWinsock() {
    if (ok_) WSACleanup();
  }
  bool Ok() const { return ok_; }

 private:
  bool ok_ = false;
};

class NativeOpusAudioBridge {
 public:
  using EncodedAudioHandler = std::function<void(const std::shared_ptr<const EncodedAudioFrame>&)>;

  ~NativeOpusAudioBridge() { Stop(); }

  bool Start(const std::string& authToken,
             int bitrateKbps,
             double sessionStartMs,
             EncodedAudioHandler onAudio,
             std::string& errorOut) {
    Stop();
#ifndef BLACK_ENGINE_HAS_OPUS
    (void)authToken;
    (void)bitrateKbps;
    (void)sessionStartMs;
    (void)onAudio;
    errorOut = "libopus not compiled into black_engine_webrtc.exe";
    return false;
#else
    if (!wsa_.Ok()) {
      errorOut = "WSAStartup failed for audio PCM bridge";
      return false;
    }
    int opusErr = OPUS_OK;
    encoder_ = opus_encoder_create(kOpusClockRate, kOpusChannels, OPUS_APPLICATION_AUDIO, &opusErr);
    if (!encoder_ || opusErr != OPUS_OK) {
      errorOut = "opus_encoder_create failed (code=" + std::to_string(opusErr) + ")";
      return false;
    }
    const int bps = std::max(32000, std::min(256000, bitrateKbps * 1000));
    opus_encoder_ctl(encoder_, OPUS_SET_BITRATE(bps));
    opus_encoder_ctl(encoder_, OPUS_SET_INBAND_FEC(1));
    opus_encoder_ctl(encoder_, OPUS_SET_COMPLEXITY(5));
    opus_encoder_ctl(encoder_, OPUS_SET_SIGNAL(OPUS_SIGNAL_MUSIC));

    listenSock_ = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
    if (listenSock_ == INVALID_SOCKET) {
      errorOut = "socket() failed for local audio bridge";
      Stop();
      return false;
    }

    sockaddr_in addr{};
    addr.sin_family = AF_INET;
    addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    addr.sin_port = 0;  // OS ephemeral localhost port
    if (bind(listenSock_, reinterpret_cast<sockaddr*>(&addr), sizeof(addr)) == SOCKET_ERROR) {
      errorOut = "bind(127.0.0.1:0) failed for local audio bridge";
      Stop();
      return false;
    }
    int addrLen = sizeof(addr);
    if (getsockname(listenSock_, reinterpret_cast<sockaddr*>(&addr), &addrLen) == SOCKET_ERROR) {
      errorOut = "getsockname() failed for local audio bridge";
      Stop();
      return false;
    }
    port_ = ntohs(addr.sin_port);

    if (listen(listenSock_, 2) == SOCKET_ERROR) {
      errorOut = "listen() failed for local audio bridge";
      Stop();
      return false;
    }

    authToken_ = authToken;
    sessionStartMs_ = sessionStartMs;
    onAudio_ = std::move(onAudio);
    framesEncoded_.store(0, std::memory_order_release);
    bytesEncoded_.store(0, std::memory_order_release);
    clientConnected_.store(false, std::memory_order_release);
    stop_.store(false, std::memory_order_release);
    worker_ = std::thread([this] { AcceptAndReadLoop(); });
    return true;
#endif
  }

  void Stop() {
    stop_.store(true, std::memory_order_release);
    if (clientSock_ != INVALID_SOCKET) {
      shutdown(clientSock_, SD_BOTH);
      closesocket(clientSock_);
      clientSock_ = INVALID_SOCKET;
    }
    if (listenSock_ != INVALID_SOCKET) {
      closesocket(listenSock_);
      listenSock_ = INVALID_SOCKET;
    }
    if (worker_.joinable()) {
      worker_.join();
    }
#ifdef BLACK_ENGINE_HAS_OPUS
    if (encoder_) {
      opus_encoder_destroy(encoder_);
      encoder_ = nullptr;
    }
#endif
    port_ = 0;
    clientConnected_.store(false, std::memory_order_release);
  }

  uint16_t Port() const { return port_; }
  bool IsClientConnected() const { return clientConnected_.load(std::memory_order_acquire); }
  uint64_t FramesEncoded() const { return framesEncoded_.load(std::memory_order_relaxed); }
  uint64_t BytesEncoded() const { return bytesEncoded_.load(std::memory_order_relaxed); }

 private:
#ifdef BLACK_ENGINE_HAS_OPUS
  static bool RecvExact(SOCKET s, void* dst, size_t len) {
    uint8_t* ptr = static_cast<uint8_t*>(dst);
    size_t got = 0;
    while (got < len) {
      int n = recv(s, reinterpret_cast<char*>(ptr + got), static_cast<int>(len - got), 0);
      if (n <= 0) return false;
      got += static_cast<size_t>(n);
    }
    return true;
  }

  void AcceptAndReadLoop() {
    std::vector<float> accumPcm;
    accumPcm.reserve(kOpusFrameSamples * kOpusChannels * 4);
    std::vector<float> incomingPcm;
    uint8_t opusBuf[4096];
    uint64_t seq = 0;
    uint32_t nextRtpTs = 0;
    bool hasRtpTs = false;

    while (!stop_.load(std::memory_order_acquire)) {
      fd_set rfds;
      FD_ZERO(&rfds);
      FD_SET(listenSock_, &rfds);
      timeval tv{0, 100000};  // 100 ms poll
      int sel = select(0, &rfds, nullptr, nullptr, &tv);
      if (sel <= 0 || stop_.load(std::memory_order_acquire)) continue;

      SOCKET cli = accept(listenSock_, nullptr, nullptr);
      if (cli == INVALID_SOCKET) continue;

      // Authenticate magic ("BSAP") + token length + token bytes
      char magic[4] = {};
      uint32_t tokLen = 0;
      if (!RecvExact(cli, magic, 4) || std::memcmp(magic, "BSAP", 4) != 0 ||
          !RecvExact(cli, &tokLen, 4) || tokLen > 256) {
        closesocket(cli);
        continue;
      }
      std::string gotToken(tokLen, '\0');
      if (tokLen > 0 && !RecvExact(cli, gotToken.data(), tokLen)) {
        closesocket(cli);
        continue;
      }
      if (!authToken_.empty() && gotToken != authToken_) {
        closesocket(cli);
        continue;
      }

      clientSock_ = cli;
      clientConnected_.store(true, std::memory_order_release);
      accumPcm.clear();  // Keep the session RTP timeline across pipe reconnects.

      // Read binary PCM packets: [uint32 sampleRate][uint32 channels][uint32 frameCount][float32 interleaved...]
      while (!stop_.load(std::memory_order_acquire)) {
        uint32_t hdr[3] = {};
        if (!RecvExact(cli, hdr, sizeof(hdr))) break;
        const uint32_t sampleRate = hdr[0];
        const uint32_t channels = hdr[1];
        const uint32_t frameCount = hdr[2];
        if (frameCount == 0 || frameCount > 16384 || channels == 0 || channels > 8 || sampleRate == 0) {
          break;
        }
        const size_t totalFloats = static_cast<size_t>(frameCount) * static_cast<size_t>(channels);
        incomingPcm.resize(totalFloats);
        if (!RecvExact(cli, incomingPcm.data(), totalFloats * sizeof(float))) {
          break;
        }

        // Convert to stereo interleaved 48 kHz (WASAPI mixer already outputs 48 kHz stereo)
        if (channels == 2) {
          accumPcm.insert(accumPcm.end(), incomingPcm.begin(), incomingPcm.end());
        } else if (channels == 1) {
          for (uint32_t i = 0; i < frameCount; ++i) {
            accumPcm.push_back(incomingPcm[i]);
            accumPcm.push_back(incomingPcm[i]);
          }
        } else {
          for (uint32_t i = 0; i < frameCount; ++i) {
            accumPcm.push_back(incomingPcm[i * channels + 0]);
            accumPcm.push_back(incomingPcm[i * channels + 1]);
          }
        }

        const size_t frameFloats = static_cast<size_t>(kOpusFrameSamples) * static_cast<size_t>(kOpusChannels);
        // Bound accumulated PCM to max 60 ms to guarantee low latency
        if (accumPcm.size() > frameFloats * 3) {
          accumPcm.erase(accumPcm.begin(), accumPcm.end() - static_cast<ptrdiff_t>(frameFloats * 2));
          // Preserve the RTP clock when trimming an oversized PCM burst.
        }

        while (accumPcm.size() >= frameFloats && !stop_.load(std::memory_order_acquire)) {
          int encodedLen = opus_encode_float(
              encoder_,
              accumPcm.data(),
              kOpusFrameSamples,
              opusBuf,
              static_cast<opus_int32>(sizeof(opusBuf)));
          accumPcm.erase(accumPcm.begin(), accumPcm.begin() + static_cast<ptrdiff_t>(frameFloats));
          if (encodedLen <= 0) continue;

          const double elapsedMs = std::max(0.0, NowMs() - sessionStartMs_);
          const uint32_t wallRtpTs = static_cast<uint32_t>(std::llround(elapsedMs * 48.0));
          nextRtpTs = blackstream::NextAudioTimestamp(nextRtpTs, wallRtpTs, hasRtpTs);
          hasRtpTs = true;

          auto audioFrame = std::make_shared<EncodedAudioFrame>();
          audioFrame->opusPayload.assign(opusBuf, opusBuf + encodedLen);
          audioFrame->rtpTimestamp48k = nextRtpTs;
          audioFrame->seq = seq++;
          nextRtpTs += static_cast<uint32_t>(kOpusFrameSamples);

          framesEncoded_.fetch_add(1, std::memory_order_relaxed);
          bytesEncoded_.fetch_add(static_cast<uint64_t>(encodedLen), std::memory_order_relaxed);
          if (onAudio_) {
            onAudio_(audioFrame);
          }
        }
      }

      closesocket(cli);
      if (clientSock_ == cli) clientSock_ = INVALID_SOCKET;
      clientConnected_.store(false, std::memory_order_release);
    }
  }

  OpusEncoder* encoder_ = nullptr;
#endif
  ScopedWinsock wsa_;
  SOCKET listenSock_ = INVALID_SOCKET;
  SOCKET clientSock_ = INVALID_SOCKET;
  uint16_t port_ = 0;
  std::string authToken_;
  double sessionStartMs_ = 0.0;
  EncodedAudioHandler onAudio_;
  std::atomic<bool> stop_{true};
  std::atomic<bool> clientConnected_{false};
  std::atomic<uint64_t> framesEncoded_{0};
  std::atomic<uint64_t> bytesEncoded_{0};
  std::thread worker_;
};

// ---------------------------------------------------------------------------
// Real libdatachannel v0.24.7 C++17 Multi-Peer Session Engine
// Full DTLS/MbedTLS/SRTP observability + real RTP packet verification
// ---------------------------------------------------------------------------
std::string StateToString(rtc::PeerConnection::State st) {
  switch (st) {
    case rtc::PeerConnection::State::New: return "new";
    case rtc::PeerConnection::State::Connecting: return "connecting";
    case rtc::PeerConnection::State::Connected: return "connected";
    case rtc::PeerConnection::State::Disconnected: return "disconnected";
    case rtc::PeerConnection::State::Failed: return "failed";
    case rtc::PeerConnection::State::Closed: return "closed";
    default: return "unknown";
  }
}

std::string IceStateToString(rtc::PeerConnection::IceState st) {
  switch (st) {
    case rtc::PeerConnection::IceState::New: return "new";
    case rtc::PeerConnection::IceState::Checking: return "checking";
    case rtc::PeerConnection::IceState::Connected: return "connected";
    case rtc::PeerConnection::IceState::Completed: return "completed";
    case rtc::PeerConnection::IceState::Failed: return "failed";
    case rtc::PeerConnection::IceState::Disconnected: return "disconnected";
    case rtc::PeerConnection::IceState::Closed: return "closed";
    default: return "unknown";
  }
}

std::string GatheringStateToString(rtc::PeerConnection::GatheringState st) {
  switch (st) {
    case rtc::PeerConnection::GatheringState::New: return "new";
    case rtc::PeerConnection::GatheringState::InProgress: return "inprogress";
    case rtc::PeerConnection::GatheringState::Complete: return "complete";
    default: return "unknown";
  }
}

std::string ClassifyIceRoute(const std::string& localCand, const std::string& remoteCand) {
  if (localCand.find("typ relay") != std::string::npos || remoteCand.find("typ relay") != std::string::npos) {
    return "relay-turn";
  }
  if (localCand.find("typ srflx") != std::string::npos || remoteCand.find("typ srflx") != std::string::npos) {
    return "srflx-stun";
  }
  if (localCand.find("typ prflx") != std::string::npos || remoteCand.find("typ prflx") != std::string::npos) {
    return "prflx";
  }
  if (localCand.find("typ host") != std::string::npos && remoteCand.find("typ host") != std::string::npos) {
    return "direct-host";
  }
  return "unknown";
}

// Sanitized SDP summary for auditable DTLS/SRTP/H.264 negotiation diagnostics (excludes ICE passwords)
std::string SummarizeSdpForDiagnostics(const std::string& sdp) {
  std::istringstream iss(sdp);
  std::ostringstream out;
  std::string line;
  bool first = true;
  while (std::getline(iss, line)) {
    if (!line.empty() && line.back() == '\r') line.pop_back();
    const bool keep =
        line.rfind("m=", 0) == 0 ||
        line.rfind("a=setup:", 0) == 0 ||
        line.rfind("a=fingerprint:", 0) == 0 ||
        line.rfind("a=mid:", 0) == 0 ||
        line.rfind("a=sendonly", 0) == 0 ||
        line.rfind("a=recvonly", 0) == 0 ||
        line.rfind("a=sendrecv", 0) == 0 ||
        line.rfind("a=rtpmap:", 0) == 0 ||
        line.rfind("a=fmtp:", 0) == 0 ||
        line.rfind("a=ssrc:", 0) == 0 ||
        line.rfind("a=rtcp-fb:", 0) == 0;
    if (!keep) continue;
    if (!first) out << " | ";
    first = false;
    out << line;
  }
  return RedactSensitiveText(out.str());
}

// Global thread-safe libdatachannel / MbedTLS / DTLS / SRTP diagnostic log collector (NEVER truncates error text)
struct RtcLogRecord {
  uint64_t ts = 0;
  std::string level;
  std::string message;
};

class RtcDiagnosticLogger {
 public:
  static RtcDiagnosticLogger& Instance() {
    static RtcDiagnosticLogger inst;
    return inst;
  }

  void Configure(bool emitJsonEvents, bool verbose) {
    {
      std::lock_guard<std::mutex> lk(mtx_);
      emitJson_ = emitJsonEvents;
      records_.clear();
    }
    const rtc::LogLevel level = verbose ? rtc::LogLevel::Verbose : rtc::LogLevel::Debug;
    rtc::InitLogger(level, [](rtc::LogLevel lvl, std::string msg) {
      RtcDiagnosticLogger::Instance().OnLog(lvl, msg);
    });
  }

  std::vector<RtcLogRecord> Snapshot() {
    std::lock_guard<std::mutex> lk(mtx_);
    return std::vector<RtcLogRecord>(records_.begin(), records_.end());
  }

 private:
  static bool IsTransportRelevantLog(rtc::LogLevel lvl, const std::string& msg) {
    if (lvl <= rtc::LogLevel::Warning) return true;
    std::string lower;
    lower.reserve(msg.size());
    for (unsigned char c : msg) lower.push_back(static_cast<char>(std::tolower(c)));
    static const char* kKeywords[] = {
        "dtls", "mbedtls", "srtp", "tls", "ssl", "cert", "fingerprint",
        "handshake", "verify", "alert", "cipher", "ice", "fail", "error",
        "reject", "timeout", "ssrc", "h264", "depacket", "packetiz", "track",
    };
    for (const char* kw : kKeywords) {
      if (lower.find(kw) != std::string::npos) return true;
    }
    return false;
  }

  void OnLog(rtc::LogLevel lvl, const std::string& rawMsg) {
    if (!IsTransportRelevantLog(lvl, rawMsg)) return;
    const std::string safeMsg = RedactSensitiveText(rawMsg);
    const std::string lvlStr = RtcLogLevelToString(lvl);
    const uint64_t ts = NowEpochMs();
    bool shouldEmit = false;
    {
      std::lock_guard<std::mutex> lk(mtx_);
      records_.push_back({ts, lvlStr, safeMsg});
      while (records_.size() > 250) records_.pop_front();
      shouldEmit = emitJson_;
    }
    if (shouldEmit) {
      std::ostringstream os;
      os << "{\"event\":\"rtc_log\",\"level\":\"" << JsonEscape(lvlStr)
         << "\",\"message\":\"" << JsonEscape(safeMsg)
         << "\",\"ts\":" << ts << "}";
      EmitJsonLine(os.str());
    }
  }

  std::mutex mtx_;
  bool emitJson_ = false;
  std::deque<RtcLogRecord> records_;
};

// Lightweight transport-edge MediaHandler that counts REAL RTP/RTCP packets leaving/entering libdatachannel.
// Placed at the tail of sender and receiver chains (closest to DtlsSrtpTransport) without altering payloads.
class RtpPacketCounterHandler final : public rtc::MediaHandler {
 public:
  std::atomic<uint64_t> rtpPacketsOut{0};
  std::atomic<uint64_t> rtpBytesOut{0};
  std::atomic<uint64_t> rtpPacketsIn{0};
  std::atomic<uint64_t> rtpBytesIn{0};
  std::atomic<uint64_t> rtcpPacketsIn{0};
  uint32_t videoSsrc = 0;
  blackstream::ReceiverFeedback feedback;

  void outgoing(rtc::message_vector& messages, const rtc::message_callback& /*send*/) override {
    for (const auto& msg : messages) {
      if (msg && msg->type == rtc::Message::Binary && !msg->empty()) {
        rtpPacketsOut.fetch_add(1, std::memory_order_relaxed);
        rtpBytesOut.fetch_add(static_cast<uint64_t>(msg->size()), std::memory_order_relaxed);
      }
    }
  }

  void incoming(rtc::message_vector& messages, const rtc::message_callback& /*send*/) override {
    for (const auto& msg : messages) {
      if (!msg || msg->empty()) continue;
      if (msg->type == rtc::Message::Binary) {
        rtpPacketsIn.fetch_add(1, std::memory_order_relaxed);
        rtpBytesIn.fetch_add(static_cast<uint64_t>(msg->size()), std::memory_order_relaxed);
      } else if (msg->type == rtc::Message::Control) {
        rtcpPacketsIn.fetch_add(1, std::memory_order_relaxed);
        if (videoSsrc) feedback.Observe(reinterpret_cast<const uint8_t*>(msg->data()),
                                         msg->size(), videoSsrc, NowMs());
      }
    }
  }
};

struct PendingIceCandidate {
  std::string candidate;
  std::string mid;
};

struct PeerSession : public std::enable_shared_from_this<PeerSession> {
  std::string peerId;
  std::shared_ptr<rtc::PeerConnection> pc;
  std::shared_ptr<rtc::Track> track;
  std::shared_ptr<rtc::RtpPacketizationConfig> rtpConfig;
  std::shared_ptr<RtpPacketCounterHandler> txCounter;
  uint32_t ssrc = 0;

  // Optional synchronized Opus audio track on the SAME PeerConnection & SDP
  std::shared_ptr<rtc::Track> audioTrack;
  std::shared_ptr<rtc::RtpPacketizationConfig> audioRtpConfig;
  std::shared_ptr<RtpPacketCounterHandler> audioTxCounter;
  uint32_t audioSsrc = 0;
  bool audioEnabled = false;

  std::atomic<bool> trackOpen{false};
  std::atomic<bool> audioTrackOpen{false};
  std::atomic<bool> dtlsConnected{false};
  std::atomic<bool> needsIdrSync{true};
  std::atomic<bool> stopWorker{false};
  std::atomic<uint64_t> framesSent{0};
  std::atomic<uint64_t> zeroPacketFrames{0};
  std::atomic<uint64_t> keyFramesSent{0};
  std::atomic<uint64_t> bytesSent{0};
  std::atomic<uint64_t> queueDroppedFrames{0};
  std::atomic<uint64_t> pSliceDroppedAwaitingIdr{0};
  std::atomic<uint64_t> pliCount{0};
  std::atomic<uint64_t> sendErrors{0};
  std::atomic<uint64_t> audioFramesSent{0};
  std::atomic<uint64_t> audioBytesSent{0};
  std::atomic<uint64_t> audioQueueDroppedFrames{0};
  std::atomic<int> pcState{static_cast<int>(rtc::PeerConnection::State::New)};
  std::atomic<int> iceState{static_cast<int>(rtc::PeerConnection::IceState::New)};
  std::atomic<int> gatheringState{static_cast<int>(rtc::PeerConnection::GatheringState::New)};
  std::atomic<uint64_t> lastPliMs{0};

  // Bidirectional signaling & SDP diagnostics
  std::mutex signalingMtx;
  bool remoteDescriptionApplied = false;
  std::deque<PendingIceCandidate> pendingRemoteCandidates;
  std::atomic<uint64_t> localCandidatesEmitted{0};
  std::atomic<uint64_t> remoteCandidatesReceived{0};
  std::atomic<uint64_t> remoteCandidatesQueued{0};
  std::atomic<uint64_t> remoteCandidatesApplied{0};
  std::atomic<uint64_t> remoteCandidatesFailed{0};
  std::atomic<uint64_t> remoteMdnsCandidates{0};
  std::string lastSignalingError;
  std::string localSdpSummary;
  std::string remoteSdpSummary;

  std::mutex queueMtx;
  std::condition_variable queueCv;
  std::deque<std::shared_ptr<const EncodedVideoFrame>> queue;
  size_t queuedBytes = 0;
  std::thread senderThread;

  std::mutex audioQueueMtx;
  std::condition_variable audioQueueCv;
  std::deque<std::shared_ptr<const EncodedAudioFrame>> audioQueue;
  std::thread audioSenderThread;

  std::function<void()> onRequestKeyFrame;
  std::function<std::vector<uint8_t>(const EncodedVideoFrame&)> buildKeyFramePayload;
  std::function<void(const std::string&)> onEmitJson;

  void RecordSignalingError(const std::string& code, const std::string& detail) {
    const std::string safeDetail = RedactSensitiveText(detail);
    {
      std::lock_guard<std::mutex> lk(signalingMtx);
      lastSignalingError = code + ": " + safeDetail;
    }
    if (onEmitJson) {
      std::ostringstream os;
      os << "{\"event\":\"error\",\"peerId\":\"" << JsonEscape(peerId)
         << "\",\"code\":\"" << JsonEscape(code)
         << "\",\"message\":\"" << JsonEscape(safeDetail)
         << "\",\"ts\":" << NowEpochMs() << "}";
      onEmitJson(os.str());
    }
  }

  void RecordSdpDiagnostic(const std::string& direction, const std::string& type, const std::string& sdp) {
    const std::string summary = SummarizeSdpForDiagnostics(sdp);
    {
      std::lock_guard<std::mutex> lk(signalingMtx);
      if (direction == "local") localSdpSummary = summary;
      else remoteSdpSummary = summary;
    }
    if (onEmitJson) {
      std::ostringstream os;
      os << "{\"event\":\"sdp_diag\",\"peerId\":\"" << JsonEscape(peerId)
         << "\",\"direction\":\"" << JsonEscape(direction)
         << "\",\"type\":\"" << JsonEscape(type)
         << "\",\"summary\":\"" << JsonEscape(summary)
         << "\",\"ts\":" << NowEpochMs() << "}";
      onEmitJson(os.str());
    }
  }

  bool ApplyRemoteSdp(const std::string& sdp, const std::string& type) {
    if (!pc) return false;
    RecordSdpDiagnostic("remote", type, sdp);
    std::deque<PendingIceCandidate> toFlush;
    try {
      std::lock_guard<std::mutex> lk(signalingMtx);
      pc->setRemoteDescription(rtc::Description(sdp, type));
      remoteDescriptionApplied = true;
      toFlush.swap(pendingRemoteCandidates);
    } catch (const std::exception& ex) {
      RecordSignalingError("SET_REMOTE_SDP_FAILED", std::string("setRemoteDescription(") + type + ") threw: " + ex.what());
      return false;
    }
    for (const auto& item : toFlush) {
      ApplyOrLogCandidateNow(item.candidate, item.mid);
    }
    return true;
  }

  void AddOrQueueRemoteCandidate(const std::string& rawCand, const std::string& rawMid) {
    if (!pc) return;
    const std::string normCand = NormalizeIceCandidateString(rawCand);
    if (normCand.empty()) return;
    const std::string mid = rawMid.empty() ? "0" : rawMid;

    remoteCandidatesReceived.fetch_add(1, std::memory_order_relaxed);
    if (IsMdnsLocalCandidate(normCand)) {
      remoteMdnsCandidates.fetch_add(1, std::memory_order_relaxed);
      if (onEmitJson) {
        std::ostringstream os;
        os << "{\"event\":\"signaling_diag\",\"peerId\":\"" << JsonEscape(peerId)
           << "\",\"kind\":\"mdns_remote_candidate_detected\",\"message\":\"Browser emitted .local mDNS candidate; relying on helper IPv4 host candidates + prflx/STUN\",\"ts\":"
           << NowEpochMs() << "}";
        onEmitJson(os.str());
      }
    }

    bool applyImmediately = false;
    {
      std::lock_guard<std::mutex> lk(signalingMtx);
      if (remoteDescriptionApplied) {
        applyImmediately = true;
      } else {
        if (pendingRemoteCandidates.size() >= kMaxPendingCandidates) {
          pendingRemoteCandidates.pop_front();
        }
        pendingRemoteCandidates.push_back({normCand, mid});
        remoteCandidatesQueued.fetch_add(1, std::memory_order_relaxed);
      }
    }
    if (applyImmediately) {
      ApplyOrLogCandidateNow(normCand, mid);
    }
  }

  void ApplyOrLogCandidateNow(const std::string& normCand, const std::string& mid) {
    if (!pc) return;
    try {
      pc->addRemoteCandidate(rtc::Candidate(normCand, mid));
      remoteCandidatesApplied.fetch_add(1, std::memory_order_relaxed);
    } catch (const std::exception& ex) {
      remoteCandidatesFailed.fetch_add(1, std::memory_order_relaxed);
      RecordSignalingError("ADD_REMOTE_CANDIDATE_FAILED", std::string("addRemoteCandidate(mid=") + mid + ") threw: " + ex.what());
    }
  }

  void HandlePli() {
    const uint64_t count = pliCount.fetch_add(1, std::memory_order_relaxed) + 1;
    needsIdrSync.store(true, std::memory_order_release);
    const uint64_t now = NowEpochMs();
    const uint64_t prev = lastPliMs.load(std::memory_order_acquire);
    if (now - prev >= kPliThrottleMs) {
      lastPliMs.store(now, std::memory_order_release);
      if (onRequestKeyFrame) onRequestKeyFrame();
    }
    if (onEmitJson) {
      std::ostringstream os;
      os << "{\"event\":\"pli\",\"peerId\":\"" << JsonEscape(peerId)
         << "\",\"pliCount\":" << count
         << ",\"ts\":" << now << "}";
      onEmitJson(os.str());
    }
  }

  static const char* SelectH264ProfileLevelId(int width, int height, int fps) {
    const uint64_t mbPerSec =
        static_cast<uint64_t>((std::max(16, width) + 15) / 16) *
        static_cast<uint64_t>((std::max(16, height) + 15) / 16) *
        static_cast<uint64_t>(std::max(1, fps));
    if (mbPerSec <= 522240ULL) {
      return "42e02a";  // Constrained Baseline Level 4.2 (up to 1080p60)
    }
    if (mbPerSec <= 983040ULL) {
      return "42e033";  // Constrained Baseline Level 5.1 (1080p90/120, 1440p60)
    }
    return "42e034";    // Constrained Baseline Level 5.2 (1440p90/120, 4K60+)
  }

  bool ConfigureSenderTrack(
      bool withAudio,
      std::string& outErr,
      int targetWidth = 1920,
      int targetHeight = 1080,
      int targetFps = 60) {
    if (!pc) {
      outErr = "PeerConnection is null";
      return false;
    }
    try {
      const std::string fmtp =
          std::string("profile-level-id=") +
          SelectH264ProfileLevelId(targetWidth, targetHeight, targetFps) +
          ";packetization-mode=1;level-asymmetry-allowed=1";
      rtc::Description::Video video("0", rtc::Description::Direction::SendOnly);
      video.addH264Codec(kH264PayloadType, fmtp);
      video.addSSRC(ssrc, "blackstream-native", "blackstream-native", "blackstream-video-0");

      track = pc->addTrack(video);
      if (!track) {
        outErr = "pc->addTrack(video) returned null";
        return false;
      }

      rtpConfig = std::make_shared<rtc::RtpPacketizationConfig>(
          ssrc, "blackstream-native", kH264PayloadType, kRtpClockRate);
      auto packetizer = std::make_shared<rtc::H264RtpPacketizer>(
          rtc::NalUnit::Separator::StartSequence, rtpConfig, kDefaultRtpMtu);
      auto srReporter = std::make_shared<rtc::RtcpSrReporter>(rtpConfig);
      auto nackResponder = std::make_shared<rtc::RtcpNackResponder>(kNackCachePackets);
      std::weak_ptr<PeerSession> weakSelf = weak_from_this();
      auto pliHandler = std::make_shared<rtc::PliHandler>([weakSelf]() {
        if (auto self = weakSelf.lock()) {
          self->HandlePli();
        }
      });
      txCounter = std::make_shared<RtpPacketCounterHandler>();
      txCounter->videoSsrc = ssrc;

      // Outgoing order (HEAD -> TAIL -> transport):
      //   H264RtpPacketizer -> RtcpSrReporter -> RtcpNackResponder -> PliHandler -> RtpPacketCounterHandler
      packetizer->addToChain(srReporter);
      packetizer->addToChain(nackResponder);
      packetizer->addToChain(pliHandler);
      packetizer->addToChain(txCounter);
      track->setMediaHandler(packetizer);

      track->onOpen([weakSelf]() {
        if (auto self = weakSelf.lock()) {
          self->needsIdrSync.store(true, std::memory_order_release);
          self->trackOpen.store(true, std::memory_order_release);
          if (self->onRequestKeyFrame) self->onRequestKeyFrame();
        }
      });
      track->onClosed([weakSelf]() {
        if (auto self = weakSelf.lock()) {
          self->trackOpen.store(false, std::memory_order_release);
        }
      });

      audioEnabled = withAudio && kHasOpusAudio;
      if (audioEnabled) {
        if (audioSsrc == 0) audioSsrc = ssrc + 0x100000;
        rtc::Description::Audio audio("1", rtc::Description::Direction::SendOnly);
        audio.addOpusCodec(kOpusPayloadType, "minptime=10;useinbandfec=1;stereo=1;sprop-stereo=1");
        audio.addSSRC(audioSsrc, "blackstream-native", "blackstream-native", "blackstream-audio-0");

        audioTrack = pc->addTrack(audio);
        if (!audioTrack) {
          outErr = "pc->addTrack(audio) returned null";
          return false;
        }
        audioRtpConfig = std::make_shared<rtc::RtpPacketizationConfig>(
            audioSsrc, "blackstream-native", kOpusPayloadType, kOpusClockRate);
        auto opusPacketizer = std::make_shared<rtc::OpusRtpPacketizer>(audioRtpConfig);
        auto audioSr = std::make_shared<rtc::RtcpSrReporter>(audioRtpConfig);
        audioTxCounter = std::make_shared<RtpPacketCounterHandler>();
        opusPacketizer->addToChain(audioSr);
        opusPacketizer->addToChain(audioTxCounter);
        audioTrack->setMediaHandler(opusPacketizer);

        audioTrack->onOpen([weakSelf]() {
          if (auto self = weakSelf.lock()) {
            self->audioTrackOpen.store(true, std::memory_order_release);
          }
        });
        audioTrack->onClosed([weakSelf]() {
          if (auto self = weakSelf.lock()) {
            self->audioTrackOpen.store(false, std::memory_order_release);
          }
        });
      }

      return true;
    } catch (const std::exception& ex) {
      outErr = std::string("ConfigureSenderTrack failed: ") + ex.what();
      return false;
    }
  }

  void EnqueueFrame(const std::shared_ptr<const EncodedVideoFrame>& frame) {
    if (!trackOpen.load(std::memory_order_acquire) || stopWorker.load(std::memory_order_acquire)) {
      return;
    }
    bool dropped = false;
    {
      std::lock_guard<std::mutex> lock(queueMtx);
      while (!queue.empty() &&
             (queue.size() >= kMaxPeerQueueFrames || queuedBytes + frame->annexB.size() > kMaxPeerQueueBytes)) {
        queuedBytes -= queue.front()->annexB.size();
        queue.pop_front();
        queueDroppedFrames.fetch_add(1, std::memory_order_relaxed);
        needsIdrSync.store(true, std::memory_order_release);
        dropped = true;
      }
      queue.push_back(frame);
      queuedBytes += frame->annexB.size();
    }
    queueCv.notify_one();
    if (dropped && onRequestKeyFrame) {
      const uint64_t now = NowEpochMs();
      const uint64_t prev = lastPliMs.load(std::memory_order_acquire);
      if (now - prev >= kPliThrottleMs) {
        lastPliMs.store(now, std::memory_order_release);
        onRequestKeyFrame();
      }
    }
  }

  void EnqueueAudioFrame(const std::shared_ptr<const EncodedAudioFrame>& frame) {
    if (!audioEnabled || !audioTrackOpen.load(std::memory_order_acquire) ||
        stopWorker.load(std::memory_order_acquire)) {
      return;
    }
    std::lock_guard<std::mutex> lock(audioQueueMtx);
    while (audioQueue.size() >= kMaxPeerAudioQueueFrames) {
      audioQueue.pop_front();
      audioQueueDroppedFrames.fetch_add(1, std::memory_order_relaxed);
    }
    audioQueue.push_back(frame);
    audioQueueCv.notify_one();
  }

  void StartSenderThread() {
    senderThread = std::thread([this] {
      HighResWaitableTimer videoTimer;
      double previousSendMs = -1;
      uint32_t previousTimestamp = 0;
      bool backlog = false;
      while (!stopWorker.load(std::memory_order_acquire)) {
        std::shared_ptr<const EncodedVideoFrame> frame;
        {
          std::unique_lock<std::mutex> lock(queueMtx);
          queueCv.wait_for(lock, std::chrono::milliseconds(50), [&] {
            return stopWorker.load(std::memory_order_acquire) || !queue.empty();
          });
          if (stopWorker.load(std::memory_order_acquire)) break;
          if (queue.empty()) continue;
          frame = std::move(queue.front());
          queue.pop_front();
          backlog = queue.size() > 1;
          queuedBytes -= frame->annexB.size();
        }
        auto localTrack = track;
        auto localCfg = rtpConfig;
        auto localCounter = txCounter;
        if (!frame || !trackOpen.load(std::memory_order_acquire) || !localTrack || !localCfg || !localTrack->isOpen()) {
          continue;
        }

        if (needsIdrSync.load(std::memory_order_acquire)) {
          if (!frame->isKeyFrame) {
            pSliceDroppedAwaitingIdr.fetch_add(1, std::memory_order_relaxed);
            continue;
          }
          needsIdrSync.store(false, std::memory_order_release);
        }

        // The shared frame stays alive through send. Only IDRs need a private payload.
        std::vector<uint8_t> keyPayload;
        const bool rebuild = frame->isKeyFrame && buildKeyFramePayload;
        if (rebuild) keyPayload = buildKeyFramePayload(*frame);
        const auto& payload = rebuild ? keyPayload : frame->annexB;
        if (payload.empty()) continue;

        try {
          if (previousSendMs >= 0) {
            const double wait = blackstream::VideoSpacingMs(previousTimestamp, frame->rtpTimestamp90k,
                NowMs() - previousSendMs, frame->isKeyFrame, backlog);
            if (wait > 0) {
              videoTimer.WaitMs(wait);
              if (stopWorker.load(std::memory_order_acquire)) break;
              if (!trackOpen.load() || needsIdrSync.load() || !localTrack->isOpen()) continue;
            }
          }
          previousSendMs = NowMs();
          previousTimestamp = frame->rtpTimestamp90k;
          localCfg->timestamp = frame->rtpTimestamp90k;
          const uint64_t pktsBefore = localCounter ? localCounter->rtpPacketsOut.load(std::memory_order_acquire) : 0;
          const bool sentOk = localTrack->send(
              reinterpret_cast<const std::byte*>(payload.data()),
              payload.size());
          const uint64_t pktsAfter = localCounter ? localCounter->rtpPacketsOut.load(std::memory_order_acquire) : 0;
          const uint64_t emittedPkts = (pktsAfter >= pktsBefore) ? (pktsAfter - pktsBefore) : 0;
          if (sentOk && emittedPkts > 0) {
            framesSent.fetch_add(1, std::memory_order_relaxed);
            if (frame->isKeyFrame) keyFramesSent.fetch_add(1, std::memory_order_relaxed);
            bytesSent.fetch_add(static_cast<uint64_t>(payload.size()), std::memory_order_relaxed);
          } else if (sentOk && emittedPkts == 0) {
            zeroPacketFrames.fetch_add(1, std::memory_order_relaxed);
          } else {
            sendErrors.fetch_add(1, std::memory_order_relaxed);
            needsIdrSync.store(true, std::memory_order_release);
          }
        } catch (const std::exception& ex) {
          sendErrors.fetch_add(1, std::memory_order_relaxed);
          needsIdrSync.store(true, std::memory_order_release);
          RecordSignalingError("TRACK_SEND_FAILED", ex.what());
        }
      }
    });

    if (audioEnabled && audioTrack) {
      audioSenderThread = std::thread([this] {
        while (!stopWorker.load(std::memory_order_acquire)) {
          std::shared_ptr<const EncodedAudioFrame> aframe;
          {
            std::unique_lock<std::mutex> lock(audioQueueMtx);
            audioQueueCv.wait_for(lock, std::chrono::milliseconds(50), [&] {
              return stopWorker.load(std::memory_order_acquire) || !audioQueue.empty();
            });
            if (stopWorker.load(std::memory_order_acquire)) break;
            if (audioQueue.empty()) continue;
            aframe = std::move(audioQueue.front());
            audioQueue.pop_front();
          }
          auto localAudioTrack = audioTrack;
          auto localAudioCfg = audioRtpConfig;
          if (!aframe || aframe->opusPayload.empty() || !audioTrackOpen.load(std::memory_order_acquire) ||
              !localAudioTrack || !localAudioCfg || !localAudioTrack->isOpen()) {
            continue;
          }
          try {
            localAudioCfg->timestamp = aframe->rtpTimestamp48k;
            if (localAudioTrack->send(
                    reinterpret_cast<const std::byte*>(aframe->opusPayload.data()),
                    aframe->opusPayload.size())) {
              audioFramesSent.fetch_add(1, std::memory_order_relaxed);
              audioBytesSent.fetch_add(static_cast<uint64_t>(aframe->opusPayload.size()), std::memory_order_relaxed);
            }
          } catch (...) {
            // Non-fatal audio packet send error
          }
        }
      });
    }
  }

  void Shutdown() {
    stopWorker.store(true, std::memory_order_release);
    trackOpen.store(false, std::memory_order_release);
    audioTrackOpen.store(false, std::memory_order_release);
    queueCv.notify_all();
    audioQueueCv.notify_all();
    if (senderThread.joinable()) senderThread.join();
    if (audioSenderThread.joinable()) audioSenderThread.join();
    if (audioTrack) {
      try {
        audioTrack->close();
      } catch (...) {}
      audioTrack.reset();
    }
    if (track) {
      try {
        track->close();
      } catch (...) {}
      track.reset();
    }
    if (pc) {
      try {
        pc->close();
      } catch (...) {}
      pc.reset();
    }
  }

  ~PeerSession() { Shutdown(); }
};

// ---------------------------------------------------------------------------
// Mode 1: Built-in Real libdatachannel v0.24.7 C++17 Loopback Self-Test
// Real Sender PC <-> Real Receiver PC over real local UDP ICE + DTLS-SRTP + H.264 RTP
// ---------------------------------------------------------------------------
struct LoopbackReceiverState {
  std::shared_ptr<rtc::PeerConnection> pc;
  std::shared_ptr<rtc::Track> track;
  std::shared_ptr<rtc::Track> audioTrack;
  std::shared_ptr<RtpPacketCounterHandler> rxCounter;
  std::shared_ptr<RtpPacketCounterHandler> audioRxCounter;

  std::atomic<bool> dtlsConnected{false};
  std::atomic<bool> iceConnected{false};
  std::atomic<bool> trackOpen{false};
  std::atomic<bool> audioTrackOpen{false};
  std::atomic<uint64_t> framesReceived{0};
  std::atomic<uint64_t> rawMessagesReceived{0};
  std::atomic<uint64_t> bytesReceived{0};
  std::atomic<uint64_t> spsCount{0};
  std::atomic<uint64_t> ppsCount{0};
  std::atomic<uint64_t> idrCount{0};
  std::atomic<uint64_t> vclCount{0};
  std::atomic<uint64_t> corruptCount{0};
  std::atomic<uint64_t> timestampOutOfOrder{0};
  std::atomic<int> pcState{static_cast<int>(rtc::PeerConnection::State::New)};
  std::atomic<int> iceState{static_cast<int>(rtc::PeerConnection::IceState::New)};
  uint32_t lastRtpTs = 0;
  bool hasLastTs = false;
  std::mutex tsMtx;

  std::mutex sigMtx;
  bool receiverRemoteDescSet = false;
  std::deque<PendingIceCandidate> receiverPendingCands;
  std::string lastError;
  std::string receiverAnswerSdpSummary;
};

int RunSelfTestLoopback(const CaptureConfig& cfg, double durationSec, bool verboseRtc) {
  RtcDiagnosticLogger::Instance().Configure(/*emitJsonEvents=*/false, verboseRtc);
  ScopedWindowsRealtimeSession rtSession(/*boostProcessPriority=*/true);
  ScopedMmcssThread mainMmcss(L"Capture");
  HighResWaitableTimer timer;

  auto rxState = std::make_shared<LoopbackReceiverState>();
  auto sender = std::make_shared<PeerSession>();
  sender->peerId = "loopback-receiver";
  sender->ssrc = 0x52425301;

  NativeH264EncoderPipeline pipeline;
  std::string initErr;
  auto onEncoded = [&](const std::shared_ptr<const EncodedVideoFrame>& frame) {
    sender->EnqueueFrame(frame);
  };
  if (!pipeline.Initialize(cfg, onEncoded, initErr)) {
    std::ostringstream os;
    os << "{\"ok\":false,\"mode\":\"self-test-loopback\",\"error\":\"" << JsonEscape(initErr) << "\"}";
    EmitJsonLine(os.str());
    return 1;
  }

  sender->onRequestKeyFrame = [&] { pipeline.RequestKeyFrame(); };
  sender->buildKeyFramePayload = [&](const EncodedVideoFrame& f) { return pipeline.BuildSelfContainedKeyFrame(f); };

  rtc::Configuration pcCfg;
  pcCfg.mtu = kDefaultRtpMtu;
  pcCfg.certificateType = rtc::CertificateType::Ecdsa;
  pcCfg.disableAutoNegotiation = true;

  try {
    sender->pc = std::make_shared<rtc::PeerConnection>(pcCfg);
    rxState->pc = std::make_shared<rtc::PeerConnection>(pcCfg);
  } catch (const std::exception& ex) {
    std::ostringstream os;
    os << "{\"ok\":false,\"mode\":\"self-test-loopback\",\"error\":\"PeerConnection init failed: "
       << JsonEscape(ex.what()) << "\"}";
    EmitJsonLine(os.str());
    pipeline.Shutdown();
    return 1;
  }

  sender->pc->onLocalDescription([sender, rxState](rtc::Description desc) {
    const std::string sdp = std::string(desc);
    const std::string type = desc.typeString();
    sender->RecordSdpDiagnostic("local", type, sdp);
    std::deque<PendingIceCandidate> flushList;
    bool setOk = false;
    {
      std::lock_guard<std::mutex> lk(rxState->sigMtx);
      try {
        rxState->pc->setRemoteDescription(rtc::Description(sdp, type));
        rxState->receiverRemoteDescSet = true;
        flushList.swap(rxState->receiverPendingCands);
        setOk = true;
      } catch (const std::exception& ex) {
        rxState->lastError = std::string("receiver setRemoteDescription failed: ") + ex.what();
      }
    }
    if (setOk) {
      try {
        rxState->pc->setLocalDescription(rtc::Description::Type::Answer);
      } catch (const std::exception& ex) {
        std::lock_guard<std::mutex> lk(rxState->sigMtx);
        rxState->lastError = std::string("receiver setLocalDescription(answer) failed: ") + ex.what();
      }
      for (const auto& c : flushList) {
        try {
          rxState->pc->addRemoteCandidate(rtc::Candidate(c.candidate, c.mid));
        } catch (...) {}
      }
    }
  });

  sender->pc->onLocalCandidate([sender, rxState](rtc::Candidate cand) {
    const std::string norm = NormalizeIceCandidateString(static_cast<std::string>(cand));
    if (norm.empty()) return;
    const std::string m = cand.mid().empty() ? "0" : cand.mid();
    sender->localCandidatesEmitted.fetch_add(1, std::memory_order_relaxed);
    bool ready = false;
    {
      std::lock_guard<std::mutex> lk(rxState->sigMtx);
      if (rxState->receiverRemoteDescSet) {
        ready = true;
      } else {
        rxState->receiverPendingCands.push_back({norm, m});
      }
    }
    if (ready) {
      try {
        rxState->pc->addRemoteCandidate(rtc::Candidate(norm, m));
      } catch (...) {}
    }
  });

  sender->pc->onStateChange([sender](rtc::PeerConnection::State st) {
    sender->pcState.store(static_cast<int>(st), std::memory_order_release);
    if (st == rtc::PeerConnection::State::Connected) {
      sender->dtlsConnected.store(true, std::memory_order_release);
    } else if (st == rtc::PeerConnection::State::Disconnected ||
               st == rtc::PeerConnection::State::Failed ||
               st == rtc::PeerConnection::State::Closed) {
      sender->trackOpen.store(false, std::memory_order_release);
    }
  });

  sender->pc->onIceStateChange([sender](rtc::PeerConnection::IceState st) {
    sender->iceState.store(static_cast<int>(st), std::memory_order_release);
  });

  rxState->pc->onLocalDescription([sender, rxState](rtc::Description desc) {
    const std::string sdp = std::string(desc);
    const std::string type = desc.typeString();
    {
      std::lock_guard<std::mutex> lk(rxState->sigMtx);
      rxState->receiverAnswerSdpSummary = SummarizeSdpForDiagnostics(sdp);
    }
    sender->ApplyRemoteSdp(sdp, type);
  });

  rxState->pc->onLocalCandidate([sender](rtc::Candidate cand) {
    const std::string norm = NormalizeIceCandidateString(static_cast<std::string>(cand));
    if (norm.empty()) return;
    sender->AddOrQueueRemoteCandidate(norm, cand.mid().empty() ? "0" : cand.mid());
  });

  rxState->pc->onStateChange([rxState](rtc::PeerConnection::State st) {
    rxState->pcState.store(static_cast<int>(st), std::memory_order_release);
    if (st == rtc::PeerConnection::State::Connected) {
      rxState->dtlsConnected.store(true, std::memory_order_release);
    }
  });

  rxState->pc->onIceStateChange([rxState](rtc::PeerConnection::IceState st) {
    rxState->iceState.store(static_cast<int>(st), std::memory_order_release);
    if (st == rtc::PeerConnection::IceState::Connected ||
        st == rtc::PeerConnection::IceState::Completed) {
      rxState->iceConnected.store(true, std::memory_order_release);
    }
  });

  auto processReceivedAccessUnit = [](const std::shared_ptr<LoopbackReceiverState>& r,
                                      const uint8_t* dataPtr,
                                      size_t dataSize,
                                      bool hasTimestamp,
                                      uint32_t rtpTs) {
    if (!r || !dataPtr || dataSize == 0) return;
    r->framesReceived.fetch_add(1, std::memory_order_relaxed);
    r->bytesReceived.fetch_add(static_cast<uint64_t>(dataSize), std::memory_order_relaxed);

    if (hasTimestamp) {
      std::lock_guard<std::mutex> lk(r->tsMtx);
      if (r->hasLastTs) {
        int32_t delta = static_cast<int32_t>(rtpTs - r->lastRtpTs);
        if (delta < 0) r->timestampOutOfOrder.fetch_add(1, std::memory_order_relaxed);
      }
      r->lastRtpTs = rtpTs;
      r->hasLastTs = true;
    }

    ParsedH264AccessUnit au = ParseH264AnnexB(dataPtr, dataSize);
    if (au.corrupt) {
      r->corruptCount.fetch_add(1, std::memory_order_relaxed);
    } else {
      if (au.hasSps) r->spsCount.fetch_add(1, std::memory_order_relaxed);
      if (au.hasPps) r->ppsCount.fetch_add(1, std::memory_order_relaxed);
      if (au.hasIdr) r->idrCount.fetch_add(1, std::memory_order_relaxed);
      if (au.hasVcl) r->vclCount.fetch_add(1, std::memory_order_relaxed);
    }
  };

  // Receiver tracks: separate video (H264RtpDepacketizer + Track::onFrame) from optional Opus audio.
  // CRITICAL: Do NOT call tr->onMessage after tr->onFrame (onMessage overwrites onFrame in libdatachannel).
  rxState->pc->onTrack([rxState, processReceivedAccessUnit](std::shared_ptr<rtc::Track> tr) {
    if (!tr) return;
    const std::string mediaType = tr->description().type();
    if (mediaType == "audio") {
      rxState->audioTrack = tr;
      try {
        auto rtcpSession = std::make_shared<rtc::RtcpReceivingSession>();
        auto audioRxCounter = std::make_shared<RtpPacketCounterHandler>();
        rxState->audioRxCounter = audioRxCounter;
        rtcpSession->addToChain(audioRxCounter);
        tr->setMediaHandler(rtcpSession);
      } catch (...) {}
      tr->onOpen([rxState]() {
        rxState->audioTrackOpen.store(true, std::memory_order_release);
      });
      return;
    }

    rxState->track = tr;
    try {
      auto depacketizer = std::make_shared<rtc::H264RtpDepacketizer>(
          rtc::NalUnit::Separator::LongStartSequence);
      auto rtcpSession = std::make_shared<rtc::RtcpReceivingSession>();
      auto rxCounter = std::make_shared<RtpPacketCounterHandler>();
      rxState->rxCounter = rxCounter;

      // Incoming order (transport -> TAIL -> HEAD -> onFrame):
      //   transport -> rxCounter -> rtcpSession -> depacketizer -> Track::onFrame
      depacketizer->addToChain(rtcpSession);
      depacketizer->addToChain(rxCounter);
      tr->setMediaHandler(depacketizer);
    } catch (const std::exception& ex) {
      std::lock_guard<std::mutex> lk(rxState->sigMtx);
      rxState->lastError = std::string("Receiver media handler setup failed: ") + ex.what();
    }

    tr->onOpen([rxState]() {
      rxState->trackOpen.store(true, std::memory_order_release);
    });

    tr->onFrame([rxState, processReceivedAccessUnit](rtc::binary data, rtc::FrameInfo info) {
      processReceivedAccessUnit(
          rxState,
          reinterpret_cast<const uint8_t*>(data.data()),
          data.size(),
          true,
          info.timestamp);
    });
  });

  const bool testAudioActive = cfg.enableAudio && kHasOpusAudio;
  std::string trackErr;
  if (!sender->ConfigureSenderTrack(testAudioActive, trackErr, cfg.width, cfg.height, cfg.fps)) {
    EmitJsonLine("{\"ok\":false,\"mode\":\"self-test-loopback\",\"error\":\"" + JsonEscape(trackErr) + "\"}");
    sender->Shutdown();
    rxState->pc->close();
    pipeline.Shutdown();
    return 1;
  }

  sender->StartSenderThread();
  try {
    sender->pc->setLocalDescription(rtc::Description::Type::Offer);
  } catch (const std::exception& ex) {
    EmitJsonLine("{\"ok\":false,\"mode\":\"self-test-loopback\",\"error\":\"setLocalDescription(offer) failed: " +
                 JsonEscape(ex.what()) + "\"}");
    sender->Shutdown();
    rxState->pc->close();
    pipeline.Shutdown();
    return 1;
  }

  // Wait up to 8s for DTLS + ICE + track open BEFORE starting stream duration
  const double handshakeStart = NowMs();
  while (NowMs() - handshakeStart < 8000.0) {
    if (sender->trackOpen.load(std::memory_order_acquire) &&
        sender->dtlsConnected.load(std::memory_order_acquire) &&
        rxState->dtlsConnected.load(std::memory_order_acquire) &&
        rxState->trackOpen.load(std::memory_order_acquire)) {
      break;
    }
    if (sender->pcState.load(std::memory_order_acquire) == static_cast<int>(rtc::PeerConnection::State::Failed) ||
        rxState->pcState.load(std::memory_order_acquire) == static_cast<int>(rtc::PeerConnection::State::Failed)) {
      break;
    }
    std::this_thread::sleep_for(std::chrono::milliseconds(10));
  }
  const double handshakeMs = NowMs() - handshakeStart;

  // Optional synthetic 440 Hz stereo Opus audio generator when --test-audio is active
  std::atomic<bool> stopTestAudio{false};
  std::thread testAudioThread;
#ifdef BLACK_ENGINE_HAS_OPUS
  if (testAudioActive) {
    testAudioThread = std::thread([&] {
      int err = OPUS_OK;
      OpusEncoder* enc = opus_encoder_create(kOpusClockRate, kOpusChannels, OPUS_APPLICATION_AUDIO, &err);
      if (!enc || err != OPUS_OK) return;
      opus_encoder_ctl(enc, OPUS_SET_BITRATE(128000));
      opus_encoder_ctl(enc, OPUS_SET_INBAND_FEC(1));
      std::vector<float> pcm(static_cast<size_t>(kOpusFrameSamples) * kOpusChannels, 0.0f);
      uint8_t outBuf[1024];
      uint64_t aseq = 0;
      uint32_t ts48k = 0;
      double phase = 0.0;
      const double phaseStep = 2.0 * 3.14159265358979323846 * 440.0 / 48000.0;
      while (!stopTestAudio.load(std::memory_order_acquire)) {
        for (int i = 0; i < kOpusFrameSamples; ++i) {
          float s = static_cast<float>(std::sin(phase) * 0.15);
          phase += phaseStep;
          pcm[i * 2 + 0] = s;
          pcm[i * 2 + 1] = s;
        }
        int len = opus_encode_float(enc, pcm.data(), kOpusFrameSamples, outBuf, sizeof(outBuf));
        if (len > 0) {
          auto af = std::make_shared<EncodedAudioFrame>();
          af->opusPayload.assign(outBuf, outBuf + len);
          af->rtpTimestamp48k = ts48k;
          af->seq = aseq++;
          ts48k += static_cast<uint32_t>(kOpusFrameSamples);
          sender->EnqueueAudioFrame(af);
        }
        std::this_thread::sleep_for(std::chrono::milliseconds(20));
      }
      opus_encoder_destroy(enc);
    });
  }
#endif

  const double frameIntervalMs = 1000.0 / static_cast<double>(std::max(1, cfg.fps));
  const double streamStart = NowMs();
  uint64_t seq = 0;
  double maxDxgiHoldMs = 0.0;

  while (NowMs() - streamStart < durationSec * 1000.0) {
    if (cfg.source == "synthetic") {
      const double targetMs = streamStart + static_cast<double>(seq) * frameIntervalMs;
      timer.SleepUntilMs(targetMs);
    }
    double holdMs = 0.0;
    if (pipeline.CaptureAndSubmitFrame(seq, streamStart, holdMs)) {
      if (holdMs > maxDxgiHoldMs) maxDxgiHoldMs = holdMs;
    }
    seq++;
  }

  stopTestAudio.store(true, std::memory_order_release);
  if (testAudioThread.joinable()) testAudioThread.join();
  std::this_thread::sleep_for(std::chrono::milliseconds(250));

  std::string iceRoute = "unknown";
  rtc::Candidate localCand, remoteCand;
  if (sender->pc && sender->pc->getSelectedCandidatePair(&localCand, &remoteCand)) {
    iceRoute = ClassifyIceRoute(static_cast<std::string>(localCand), static_cast<std::string>(remoteCand));
  }

  const double elapsedSec = std::max(0.001, (NowMs() - streamStart) / 1000.0);
  const uint64_t encodedFrames = pipeline.EncodedFramesCount();
  const uint64_t encodedBytes = pipeline.EncodedBytesTotal();
  const uint64_t sentFrames = sender->framesSent.load();
  const uint64_t sentPayloadBytes = sender->bytesSent.load();
  const uint64_t rxFrames = rxState->framesReceived.load();
  const uint64_t txRtpPackets = sender->txCounter ? sender->txCounter->rtpPacketsOut.load() : 0;
  const uint64_t txRtpBytes = sender->txCounter ? sender->txCounter->rtpBytesOut.load() : 0;
  const uint64_t rxRtpPackets = rxState->rxCounter ? rxState->rxCounter->rtpPacketsIn.load() : 0;
  const uint64_t rxRtpBytes = rxState->rxCounter ? rxState->rxCounter->rtpBytesIn.load() : 0;
  const uint64_t rxRtcpPackets = rxState->rxCounter ? rxState->rxCounter->rtcpPacketsIn.load() : 0;
  const uint64_t audioTxPackets = sender->audioTxCounter ? sender->audioTxCounter->rtpPacketsOut.load() : 0;
  const uint64_t audioRxPackets = rxState->audioRxCounter ? rxState->audioRxCounter->rtpPacketsIn.load() : 0;

  const double encodedFps = static_cast<double>(encodedFrames) / elapsedSec;
  const double sentFps = static_cast<double>(sentFrames) / elapsedSec;
  const double receivedFps = static_cast<double>(rxFrames) / elapsedSec;
  const double encodedBitrateMbps = (static_cast<double>(encodedBytes) * 8.0) / (elapsedSec * 1000000.0);
  const double sentPayloadBitrateMbps = (static_cast<double>(sentPayloadBytes) * 8.0) / (elapsedSec * 1000000.0);
  const double txRtpWireBitrateMbps = (static_cast<double>(txRtpBytes) * 8.0) / (elapsedSec * 1000000.0);
  const double receivedMbps = (static_cast<double>(rxState->bytesReceived.load()) * 8.0) / (elapsedSec * 1000000.0);
  const double rxRtpWireBitrateMbps = (static_cast<double>(rxRtpBytes) * 8.0) / (elapsedSec * 1000000.0);
  const double bitrateDeviationPct =
      cfg.bitrateMbps > 0.0 ? ((encodedBitrateMbps - cfg.bitrateMbps) / cfg.bitrateMbps) * 100.0 : 0.0;

  const bool ok =
      sender->dtlsConnected.load() &&
      rxState->dtlsConnected.load() &&
      rxState->iceConnected.load() &&
      txRtpPackets > 0 &&
      rxRtpPackets > 0 &&
      rxFrames > 0 &&
      rxState->idrCount.load() > 0 &&
      rxState->corruptCount.load() == 0 &&
      rxState->timestampOutOfOrder.load() == 0 &&
      (!testAudioActive || (audioTxPackets > 0 && audioRxPackets > 0));

  const auto rtcLogs = RtcDiagnosticLogger::Instance().Snapshot();

  std::ostringstream os;
  os << std::fixed << std::setprecision(3)
     << "{"
     << "\"ok\":" << (ok ? "true" : "false")
     << ",\"mode\":\"self-test-loopback\""
     << ",\"version\":\"" << kHelperVersion << "\""
     << ",\"backend\":\"libdatachannel-cpp-helper\""
     << ",\"libdatachannelVersion\":\"" << kLibDataChannelVersion << "\""
     << ",\"tlsBackend\":\"" << kTlsBackendName << "\""
     << ",\"tlsLibraryVersion\":\"" << JsonEscape(GetTlsLibraryVersion()) << "\""
     << ",\"opusCompiled\":" << (kHasOpusAudio ? "true" : "false")
     << ",\"opusVersion\":\"" << kOpusVersion << "\""
     << ",\"audioMode\":\"" << (testAudioActive ? "native-opus-wasapi" : "experimental-video-only") << "\""
     << ",\"source\":\"" << JsonEscape(cfg.source) << "\""
     << ",\"gpu\":\"" << JsonEscape(pipeline.GpuName()) << "\""
     << ",\"encoder\":\"" << JsonEscape(pipeline.EncoderName()) << "\""
     << ",\"wgcEventMode\":\"" << JsonEscape(pipeline.WgcEventMode()) << "\""
     << ",\"width\":" << cfg.width
     << ",\"height\":" << cfg.height
     << ",\"targetFps\":" << cfg.fps
     << ",\"targetBitrateMbps\":" << cfg.bitrateMbps
     << ",\"durationSec\":" << elapsedSec
     << ",\"handshakeMs\":" << handshakeMs
     << ",\"dtlsConnected\":" << (sender->dtlsConnected.load() && rxState->dtlsConnected.load() ? "true" : "false")
     << ",\"iceConnected\":" << (rxState->iceConnected.load() ? "true" : "false")
     << ",\"senderState\":\"" << StateToString(static_cast<rtc::PeerConnection::State>(sender->pcState.load())) << "\""
     << ",\"receiverState\":\"" << StateToString(static_cast<rtc::PeerConnection::State>(rxState->pcState.load())) << "\""
     << ",\"iceRouteType\":\"" << iceRoute << "\""
     << ",\"encodedFrames\":" << encodedFrames
     << ",\"sentFrames\":" << sentFrames
     << ",\"zeroPacketFrames\":" << sender->zeroPacketFrames.load()
     << ",\"receivedFrames\":" << rxFrames
     << ",\"rawMessagesReceived\":" << rxState->rawMessagesReceived.load()
     << ",\"rtpPacketsSent\":" << txRtpPackets
     << ",\"rtpBytesSent\":" << txRtpBytes
     << ",\"rtpPacketsReceived\":" << rxRtpPackets
     << ",\"rtpBytesReceived\":" << rxRtpBytes
     << ",\"rtcpPacketsReceived\":" << rxRtcpPackets
     << ",\"audioRtpPacketsSent\":" << audioTxPackets
     << ",\"audioRtpPacketsReceived\":" << audioRxPackets
     << ",\"encodedFps\":" << encodedFps
     << ",\"sentFps\":" << sentFps
     << ",\"receivedFps\":" << receivedFps
     << ",\"encodedBitrateMbps\":" << encodedBitrateMbps
     << ",\"sentPayloadBitrateMbps\":" << sentPayloadBitrateMbps
     << ",\"txRtpWireBitrateMbps\":" << txRtpWireBitrateMbps
     << ",\"receivedBitrateMbps\":" << receivedMbps
     << ",\"rxRtpWireBitrateMbps\":" << rxRtpWireBitrateMbps
     << ",\"bitrateDeviationPct\":" << bitrateDeviationPct
     << ",\"spsCount\":" << rxState->spsCount.load()
     << ",\"ppsCount\":" << rxState->ppsCount.load()
     << ",\"idrCount\":" << rxState->idrCount.load()
     << ",\"vclCount\":" << rxState->vclCount.load()
     << ",\"corruptFrames\":" << rxState->corruptCount.load()
     << ",\"timestampOutOfOrder\":" << rxState->timestampOutOfOrder.load()
     << ",\"queueDroppedFrames\":" << sender->queueDroppedFrames.load()
     << ",\"poolBackpressureDrops\":" << pipeline.PoolBackpressureDrops()
     << ",\"maxDxgiLockHoldMs\":" << maxDxgiHoldMs
     << ",\"localSdpSummary\":\"" << JsonEscape(sender->localSdpSummary) << "\""
     << ",\"remoteSdpSummary\":\"" << JsonEscape(rxState->receiverAnswerSdpSummary) << "\""
     << ",\"lastError\":\"" << JsonEscape(rxState->lastError.empty() ? sender->lastSignalingError : rxState->lastError) << "\""
     << ",\"dtlsLogs\":[";
  for (size_t i = 0; i < rtcLogs.size(); ++i) {
    if (i > 0) os << ",";
    os << "{\"level\":\"" << JsonEscape(rtcLogs[i].level)
       << "\",\"message\":\"" << JsonEscape(rtcLogs[i].message) << "\"}";
  }
  os << "]"
     << ",\"rtcpSrEnabled\":true"
     << ",\"rtcpNackEnabled\":true"
     << ",\"rtcpPliEnabled\":true"
     << ",\"twccSupported\":false"
     << ",\"gccSupported\":false"
     << "}";
  EmitJsonLine(os.str());

  sender->Shutdown();
  if (rxState->audioTrack) {
    try { rxState->audioTrack->close(); } catch (...) {}
    rxState->audioTrack.reset();
  }
  if (rxState->track) {
    try { rxState->track->close(); } catch (...) {}
    rxState->track.reset();
  }
  if (rxState->pc) {
    try { rxState->pc->close(); } catch (...) {}
    rxState->pc.reset();
  }
  pipeline.Shutdown();
  return ok ? 0 : 2;
}

// ---------------------------------------------------------------------------
// Mode 2: JSON-Lines Stdio Server (Process-Isolated Helper for Electron / Browser Harness)
// ---------------------------------------------------------------------------
class NativeWebRtcServer {
 public:
  explicit NativeWebRtcServer(bool verboseRtc = false) : verboseRtc_(verboseRtc) {}

  int Run() {
    RtcDiagnosticLogger::Instance().Configure(/*emitJsonEvents=*/true, verboseRtc_);
    std::ostringstream readyOs;
    readyOs << "{\"event\":\"ready\",\"version\":\"" << kHelperVersion
            << "\",\"nativeRevision\":\"REV08-RC3\",\"backend\":\"libdatachannel-cpp-helper\",\"libdatachannelVersion\":\"" << kLibDataChannelVersion
            << "\",\"tlsBackend\":\"" << kTlsBackendName
            << "\",\"tlsLibraryVersion\":\"" << JsonEscape(GetTlsLibraryVersion())
            << "\",\"opusCompiled\":" << (kHasOpusAudio ? "true" : "false")
            << ",\"opusVersion\":\"" << kOpusVersion
            << "\",\"audioMode\":\"" << (kHasOpusAudio ? "native-opus-wasapi" : "experimental-video-only")
            << "\",\"twccSupported\":false,\"gccSupported\":false,\"rtcpSrEnabled\":true,\"rtcpNackEnabled\":true,\"rtcpPliEnabled\":true}";
    EmitJsonLine(readyOs.str());

    std::string line;
    while (std::getline(std::cin, line)) {
      if (line.empty()) continue;
      std::string cmd;
      if (!ExtractJsonString(line, "cmd", cmd)) continue;

      if (cmd == "start") {
        HandleStart(line);
      } else if (cmd == "add_peer") {
        HandleAddPeer(line);
      } else if (cmd == "remove_peer") {
        HandleRemovePeer(line);
      } else if (cmd == "remote_sdp") {
        HandleRemoteSdp(line);
      } else if (cmd == "remote_candidate") {
        HandleRemoteCandidate(line);
      } else if (cmd == "request_keyframe") {
        pipeline_.RequestKeyFrame();
      } else if (cmd == "set_bitrate") {
        double mbps = 0.0;
        if (ExtractJsonDouble(line, "bitrateMbps", mbps)) {
          pipeline_.UpdateBitrateMbps(mbps);
        }
      } else if (cmd == "get_stats") {
        EmitStats();
      } else if (cmd == "stop") {
        StopSession();
        break;
      }
    }

    StopSession();
    EmitJsonLine("{\"event\":\"stopped\",\"ok\":true}");
    return 0;
  }

 private:
  void DispatchEncodedFrame(const std::shared_ptr<const EncodedVideoFrame>& frame) {
    encodedFrames_.fetch_add(1, std::memory_order_relaxed);
    std::lock_guard<std::mutex> lk(peersMtx_);
    for (auto& kv : peers_) {
      kv.second->EnqueueFrame(frame);
    }
  }

  void DispatchEncodedAudio(const std::shared_ptr<const EncodedAudioFrame>& frame) {
    std::lock_guard<std::mutex> lk(peersMtx_);
    for (auto& kv : peers_) {
      kv.second->EnqueueAudioFrame(frame);
    }
  }

  void HandleStart(const std::string& line) {
    StopSession();
    CaptureConfig cfg{};
    ExtractJsonString(line, "source", cfg.source);
    ExtractJsonString(line, "windowQuery", cfg.windowQuery);
    ExtractJsonString(line, "gpuPreference", cfg.gpuPreference);
    ExtractJsonString(line, "audioPipeToken", cfg.audioPipeToken);
    ExtractJsonBool(line, "enableAudio", cfg.enableAudio);
    double num = 0.0;
    if (ExtractJsonDouble(line, "monitorIndex", num)) cfg.monitorIndex = static_cast<int>(num);
    if (ExtractJsonDouble(line, "hwnd", num)) cfg.hwndValue = static_cast<uint64_t>(num);
    if (ExtractJsonDouble(line, "width", num)) cfg.width = static_cast<int>(num);
    if (ExtractJsonDouble(line, "height", num)) cfg.height = static_cast<int>(num);
    if (ExtractJsonDouble(line, "fps", num)) cfg.fps = static_cast<int>(num);
    if (ExtractJsonDouble(line, "bitrateMbps", num)) {
      cfg.bitrateMbps = std::max(1.5, std::min(80.0, num));
    }
    if (ExtractJsonDouble(line, "audioBitrateKbps", num)) cfg.audioBitrateKbps = static_cast<int>(num);
    iceServers_ = ExtractJsonStringArray(line, "iceServers");
    if (!iceServers_.empty()) {
      rtc::Configuration check;
      for (const auto& url : iceServers_) {
        try { if (blackstream::AddDesktopIce(check.iceServers, url)) break; }
        catch (...) { /* do not log credentials */ }
      }
      if (check.iceServers.empty()) {
        EmitJsonLine(R"({"event":"error","code":"ICE_CONFIG_INVALID","message":"No valid ICE servers"})");
        return;
      }
    }

    std::string err;
    auto onEncoded = [this](const std::shared_ptr<const EncodedVideoFrame>& frame) {
      DispatchEncodedFrame(frame);
    };
    if (!pipeline_.Initialize(cfg, onEncoded, err)) {
      EmitJsonLine("{\"event\":\"error\",\"code\":\"PIPELINE_INIT_FAILED\",\"message\":\"" + JsonEscape(RedactSensitiveText(err)) + "\"}");
      return;
    }

    running_.store(true, std::memory_order_release);
    sessionStartMs_ = NowMs();
    encodedFrames_.store(0, std::memory_order_release);
    maxDxgiHoldMs_.store(0.0, std::memory_order_release);
    sessionAudioActive_ = false;
    uint16_t audioPort = 0;

    if (cfg.enableAudio && kHasOpusAudio) {
      std::string audioErr;
      if (audioBridge_.Start(
              cfg.audioPipeToken,
              cfg.audioBitrateKbps,
              sessionStartMs_,
              [this](const std::shared_ptr<const EncodedAudioFrame>& af) { DispatchEncodedAudio(af); },
              audioErr)) {
        sessionAudioActive_ = true;
        audioPort = audioBridge_.Port();
      } else {
        EmitJsonLine("{\"event\":\"audio_diag\",\"ok\":false,\"message\":\"" + JsonEscape(audioErr) + "\"}");
      }
    }

    captureThread_ = std::thread([this, cfg] {
      const HRESULT roHr = RoInitialize(RO_INIT_MULTITHREADED);
      ScopedWindowsRealtimeSession rt(/*boostProcessPriority=*/false);
      ScopedMmcssThread capMmcss(L"Capture");
      HighResWaitableTimer timer;
      const double frameIntervalMs = 1000.0 / static_cast<double>(std::max(1, cfg.fps));
      const double startMs = sessionStartMs_;
      double pacingBaseMs = startMs;
      uint64_t pacingBaseSeq = 0;
      uint64_t seq = 0;

      while (running_.load(std::memory_order_acquire)) {
        // Only synthetic input needs a producer clock. DXGI/WGC provide
        // their own frame-arrival clock and the pipeline gates output slots.
        if (cfg.source == "synthetic") {
          const double targetMs =
              pacingBaseMs + static_cast<double>(seq - pacingBaseSeq) * frameIntervalMs;
          const double nowBeforeSleep = NowMs();
          if (nowBeforeSleep - targetMs > frameIntervalMs * 1.5) {
            pacingBaseMs = nowBeforeSleep;
            pacingBaseSeq = seq;
          } else {
            timer.SleepUntilMs(targetMs);
          }
        }
        if (!running_.load(std::memory_order_acquire)) break;

        if (cfg.source == "wgc-window" && pipeline_.IsWgcWindowClosed()) {
          EmitJsonLine("{\"event\":\"error\",\"code\":\"WGC_WINDOW_CLOSED\",\"message\":\"Target WGC window closed during capture\"}");
          running_.store(false, std::memory_order_release);
          break;
        }

        double holdMs = 0.0;
        if (pipeline_.CaptureAndSubmitFrame(seq, startMs, holdMs)) {
          double prevMax = maxDxgiHoldMs_.load(std::memory_order_relaxed);
          while (holdMs > prevMax && !maxDxgiHoldMs_.compare_exchange_weak(prevMax, holdMs)) {}
        }
        seq++;
      }
      if (SUCCEEDED(roHr)) RoUninitialize();
    });

    // BEGIN_STREAMING can succeed on a driver that never outputs video.
    // Require real H.264 output before reporting success to the host.
    const double deadline = NowMs() + 2500.0;
    while (running_.load() && encodedFrames_.load() == 0 && NowMs() < deadline)
      std::this_thread::sleep_for(std::chrono::milliseconds(10));
    if (!running_.load() || encodedFrames_.load() == 0) {
      const bool captured = pipeline_.WgcFramesCaptured() || pipeline_.DxgiFramesCaptured();
      // Retry only a different physical device, in a fresh helper process.
      std::string retryGpu;
      if (captured && cfg.source == "wgc-window" && cfg.gpuPreference == "auto") {
        ComPtr<IDXGIFactory1> factory;
        if (SUCCEEDED(CreateDXGIFactory1(IID_PPV_ARGS(&factory))) && factory) {
          const auto current = pipeline_.AdapterLuid();
          SIZE_T low = SIZE_MAX, high = 0, active = 0;
          bool found = false;
          for (UINT index = 0;; ++index) {
            ComPtr<IDXGIAdapter1> adapter;
            if (FAILED(factory->EnumAdapters1(index, &adapter))) break;
            DXGI_ADAPTER_DESC1 desc{};
            if (FAILED(adapter->GetDesc1(&desc)) || (desc.Flags & DXGI_ADAPTER_FLAG_SOFTWARE)) continue;
            low = std::min(low, desc.DedicatedVideoMemory);
            high = std::max(high, desc.DedicatedVideoMemory);
            if (desc.AdapterLuid.HighPart == current.HighPart && desc.AdapterLuid.LowPart == current.LowPart) {
              found = true;
              active = desc.DedicatedVideoMemory;
            }
          }
          if (found && low < high) retryGpu = active < high ? "dedicated" : "integrated";
        }
      }
      StopSession();
      EmitJsonLine(captured
        ? std::string(R"({"event":"error","code":"NO_VIDEO_OUTPUT","message":"No encoded video after capture","retryGpu":")") + retryGpu + R"("})"
        : R"({"event":"error","code":"NO_CAPTURE","message":"No first capture frame"})");
      return;
    }
    std::ostringstream os;
    os << "{\"event\":\"started\",\"ok\":true,\"source\":\"" << JsonEscape(cfg.source)
       << "\",\"tlsBackend\":\"" << kTlsBackendName
       << "\",\"tlsLibraryVersion\":\"" << JsonEscape(GetTlsLibraryVersion())
       << "\",\"opusCompiled\":" << (kHasOpusAudio ? "true" : "false")
       << ",\"gpu\":\"" << JsonEscape(pipeline_.GpuName())
       << "\",\"adapterVendor\":\"" << JsonEscape(pipeline_.AdapterVendor())
       << "\",\"luidHigh\":" << pipeline_.AdapterLuid().HighPart
       << ",\"luidLow\":" << pipeline_.AdapterLuid().LowPart
       << ",\"dxgiCrossAdapter\":" << (pipeline_.DxgiCrossAdapterActive() ? "true" : "false")
       << ",\"encoder\":\"" << JsonEscape(pipeline_.EncoderName())
       << "\",\"adapterEncoderMatched\":" << (pipeline_.AdapterEncoderMatched() ? "true" : "false")
       << ",\"attemptedEncoders\":\"" << JsonEscape(pipeline_.AttemptedEncoders())
       << "\",\"wgcEventMode\":\"" << JsonEscape(pipeline_.WgcEventMode())
       << "\",\"rateControlInit\":\"" << JsonEscape(pipeline_.RateControlInit())
       << "\",\"nativeRevision\":\"REV08-RC3\""
       << ",\"captureWidth\":" << pipeline_.CaptureWidth()
       << ",\"captureHeight\":" << pipeline_.CaptureHeight()
       << ",\"width\":" << cfg.width
       << ",\"height\":" << cfg.height
       << ",\"fps\":" << cfg.fps
       << ",\"bitrateMbps\":" << cfg.bitrateMbps
       << ",\"iceServerCount\":" << iceServers_.size()
       << ",\"audioPipePort\":" << audioPort
       << ",\"audioActive\":" << (sessionAudioActive_ ? "true" : "false")
       << ",\"audioMode\":\"" << (sessionAudioActive_ ? "native-opus-wasapi" : "experimental-video-only")
       << "\"}";
    EmitJsonLine(os.str());
  }

  void HandleAddPeer(const std::string& line) {
    std::string peerId;
    if (!ExtractJsonString(line, "peerId", peerId) || peerId.empty()) return;
    bool createOffer = true;
    ExtractJsonBool(line, "createOffer", createOffer);
    std::vector<std::string> peerIceServers = ExtractJsonStringArray(line, "iceServers");
    if (peerIceServers.empty()) peerIceServers = iceServers_;

    auto peer = std::make_shared<PeerSession>();
    peer->peerId = peerId;
    peer->ssrc = nextSsrc_.fetch_add(1, std::memory_order_relaxed);
    peer->onRequestKeyFrame = [this] { pipeline_.RequestKeyFrame(); };
    peer->buildKeyFramePayload = [this](const EncodedVideoFrame& f) { return pipeline_.BuildSelfContainedKeyFrame(f); };
    peer->onEmitJson = [](const std::string& msg) { EmitJsonLine(msg); };

    const auto phase = [&](const char* kind) {
      EmitJsonLine("{\"event\":\"signaling_diag\",\"peerId\":\"" + JsonEscape(peerId) +
                   "\",\"kind\":\"" + kind + "\"}");
    };
    phase("peer-create-begin");
    bool installed = false;
    try {
    rtc::Configuration cfg;
    for (const auto& s : peerIceServers) {
      if (s.empty()) continue;
      try {
        blackstream::AddDesktopIce(cfg.iceServers, s);
      } catch (...) {
        // Never expose TURN URLs or credentials in diagnostic output.
        peer->RecordSignalingError("ICE_SERVER_INVALID", "Invalid ICE server entry");
      }
    }
    if (!peerIceServers.empty() && cfg.iceServers.empty()) {
      peer->RecordSignalingError("ICE_CONFIG_INVALID", "No valid configured ICE servers");
      return;
    }
    phase("ice-config-ready");
    cfg.mtu = kDefaultRtpMtu;
    cfg.certificateType = rtc::CertificateType::Ecdsa;
    cfg.disableAutoNegotiation = true;

    try {
      peer->pc = std::make_shared<rtc::PeerConnection>(cfg);
    } catch (const std::exception& ex) {
      peer->RecordSignalingError("PC_CREATE_FAILED", std::string("PeerConnection ctor threw: ") + ex.what());
      return;
    }

    phase("peer-created");
    std::weak_ptr<PeerSession> weakPeer = peer;
    peer->pc->onLocalDescription([weakPeer](rtc::Description desc) {
      auto p = weakPeer.lock();
      if (!p || !p->onEmitJson) return;
      const std::string sdp = std::string(desc);
      const std::string type = desc.typeString();
      p->RecordSdpDiagnostic("local", type, sdp);
      std::ostringstream os;
      os << "{\"event\":\"local_sdp\",\"peerId\":\"" << JsonEscape(p->peerId)
         << "\",\"type\":\"" << JsonEscape(type)
         << "\",\"sdp\":\"" << JsonEscape(sdp)
         << "\",\"ts\":" << NowEpochMs() << "}";
      p->onEmitJson(os.str());
    });

    peer->pc->onLocalCandidate([weakPeer](rtc::Candidate cand) {
      auto p = weakPeer.lock();
      if (!p || !p->onEmitJson) return;
      const std::string normalized = NormalizeIceCandidateString(static_cast<std::string>(cand));
      if (normalized.empty()) return;
      const std::string mid = cand.mid().empty() ? "0" : cand.mid();
      p->localCandidatesEmitted.fetch_add(1, std::memory_order_relaxed);
      std::ostringstream os;
      os << "{\"event\":\"local_candidate\",\"peerId\":\"" << JsonEscape(p->peerId)
         << "\",\"candidate\":\"" << JsonEscape(normalized)
         << "\",\"mid\":\"" << JsonEscape(mid)
         << "\",\"ts\":" << NowEpochMs() << "}";
      p->onEmitJson(os.str());
    });

    peer->pc->onStateChange([weakPeer](rtc::PeerConnection::State st) {
      auto p = weakPeer.lock();
      if (!p) return;
      p->pcState.store(static_cast<int>(st), std::memory_order_release);
      if (st == rtc::PeerConnection::State::Connected) {
        p->dtlsConnected.store(true, std::memory_order_release);
      } else if (st == rtc::PeerConnection::State::Disconnected ||
                 st == rtc::PeerConnection::State::Failed ||
                 st == rtc::PeerConnection::State::Closed) {
        p->trackOpen.store(false, std::memory_order_release);
      }
      if (p->onEmitJson) {
        std::ostringstream os;
        os << "{\"event\":\"peer_state\",\"peerId\":\"" << JsonEscape(p->peerId)
           << "\",\"state\":\"" << StateToString(st)
           << "\",\"ts\":" << NowEpochMs() << "}";
        p->onEmitJson(os.str());
      }
    });

    peer->pc->onIceStateChange([weakPeer](rtc::PeerConnection::IceState st) {
      auto p = weakPeer.lock();
      if (!p) return;
      p->iceState.store(static_cast<int>(st), std::memory_order_release);
      if (p->onEmitJson) {
        std::ostringstream os;
        os << "{\"event\":\"ice_state\",\"peerId\":\"" << JsonEscape(p->peerId)
           << "\",\"state\":\"" << IceStateToString(st)
           << "\",\"ts\":" << NowEpochMs() << "}";
        p->onEmitJson(os.str());
      }
    });

    peer->pc->onGatheringStateChange([weakPeer](rtc::PeerConnection::GatheringState st) {
      auto p = weakPeer.lock();
      if (!p) return;
      p->gatheringState.store(static_cast<int>(st), std::memory_order_release);
      if (p->onEmitJson) {
        std::ostringstream os;
        os << "{\"event\":\"gathering_state\",\"peerId\":\"" << JsonEscape(p->peerId)
           << "\",\"state\":\"" << GatheringStateToString(st)
           << "\",\"localCandidatesEmitted\":" << p->localCandidatesEmitted.load(std::memory_order_relaxed)
           << ",\"ts\":" << NowEpochMs() << "}";
        p->onEmitJson(os.str());
      }
    });

    std::string trackErr;
    if (!peer->ConfigureSenderTrack(
            sessionAudioActive_,
            trackErr,
            pipeline_.TargetWidth(),
            pipeline_.TargetHeight(),
            pipeline_.TargetFps())) {
      peer->RecordSignalingError("TRACK_HANDLER_FAILED", trackErr);
      peer->Shutdown();
      return;
    }

    phase("tracks-ready");
    peer->StartSenderThread();

    std::shared_ptr<PeerSession> replaced;
    {
      std::lock_guard<std::mutex> lk(peersMtx_);
      auto it = peers_.find(peerId);
      if (it != peers_.end()) replaced = it->second;
      peers_[peerId] = peer;
      installed = true;
    }
    if (replaced) replaced->Shutdown();

    if (createOffer) {
      phase("offer-requested");
      peer->pc->setLocalDescription(rtc::Description::Type::Offer);
      phase("offer-call-returned");
    }
    } catch (...) {
      peer->RecordSignalingError("PEER_SETUP_FAILED", "Native peer setup failed; see last signaling phase");
      if (installed) {
        std::lock_guard<std::mutex> lk(peersMtx_);
        auto it = peers_.find(peerId);
        if (it != peers_.end() && it->second == peer) peers_.erase(it);
      }
      peer->Shutdown();
    }
  }

  void HandleRemovePeer(const std::string& line) {
    std::string peerId;
    if (!ExtractJsonString(line, "peerId", peerId)) return;
    std::shared_ptr<PeerSession> peer;
    {
      std::lock_guard<std::mutex> lk(peersMtx_);
      auto it = peers_.find(peerId);
      if (it != peers_.end()) {
        peer = it->second;
        peers_.erase(it);
      }
    }
    if (peer) peer->Shutdown();
  }

  void HandleRemoteSdp(const std::string& line) {
    std::string peerId, sdp, type;
    if (!ExtractJsonString(line, "peerId", peerId) ||
        !ExtractJsonString(line, "sdp", sdp) ||
        !ExtractJsonString(line, "type", type)) {
      return;
    }
    std::shared_ptr<PeerSession> peer;
    {
      std::lock_guard<std::mutex> lk(peersMtx_);
      auto it = peers_.find(peerId);
      if (it != peers_.end()) peer = it->second;
    }
    if (peer && peer->pc) {
      if (peer->ApplyRemoteSdp(sdp, type) && type == "offer") {
        try {
          peer->pc->setLocalDescription(rtc::Description::Type::Answer);
        } catch (const std::exception& ex) {
          peer->RecordSignalingError("SET_LOCAL_ANSWER_FAILED", std::string("setLocalDescription(answer) threw: ") + ex.what());
        }
      }
    }
  }

  void HandleRemoteCandidate(const std::string& line) {
    std::string peerId, cand, mid;
    if (!ExtractJsonString(line, "peerId", peerId) ||
        !ExtractJsonString(line, "candidate", cand)) {
      return;
    }
    ExtractJsonString(line, "mid", mid);
    if (mid.empty()) mid = "0";
    std::shared_ptr<PeerSession> peer;
    {
      std::lock_guard<std::mutex> lk(peersMtx_);
      auto it = peers_.find(peerId);
      if (it != peers_.end()) peer = it->second;
    }
    if (peer && peer->pc && !cand.empty()) {
      peer->AddOrQueueRemoteCandidate(cand, mid);
    }
  }

  void EmitStats() {
    const double elapsedSec = std::max(0.001, (NowMs() - sessionStartMs_) / 1000.0);
    const double encodedFps = static_cast<double>(encodedFrames_.load()) / elapsedSec;
    const double encodedBitrateMbps =
        (static_cast<double>(pipeline_.EncodedBytesTotal()) * 8.0) / (elapsedSec * 1000000.0);
    std::ostringstream os;
    os << std::fixed << std::setprecision(3)
       << "{\"event\":\"stats\",\"elapsedSec\":" << elapsedSec
       << ",\"tlsBackend\":\"" << kTlsBackendName << "\""
       << ",\"tlsLibraryVersion\":\"" << JsonEscape(GetTlsLibraryVersion()) << "\""
       << ",\"opusCompiled\":" << (kHasOpusAudio ? "true" : "false")
       << ",\"source\":\"" << JsonEscape(pipeline_.SourceName()) << "\""
       << ",\"gpu\":\"" << JsonEscape(pipeline_.GpuName()) << "\""
       << ",\"encoder\":\"" << JsonEscape(pipeline_.EncoderName()) << "\""
       << ",\"captureWidth\":" << pipeline_.CaptureWidth()
       << ",\"captureHeight\":" << pipeline_.CaptureHeight()
       << ",\"width\":" << pipeline_.TargetWidth()
       << ",\"height\":" << pipeline_.TargetHeight()
       << ",\"targetFps\":" << pipeline_.TargetFps()
       << ",\"targetBitrateMbps\":" << pipeline_.CurrentTargetBitrateMbps()
       << ",\"bitrateUpdateFailures\":" << pipeline_.BitrateUpdateFailures()
       << ",\"nativeRevision\":\"REV08-RC3\""
       << ",\"rateControlInit\":\"" << JsonEscape(pipeline_.RateControlInit()) << "\""
       << ",\"encoderInputFailures\":" << pipeline_.EncoderInputFailures()
       << ",\"encodedBytesTotal\":" << pipeline_.EncodedBytesTotal()
       << ",\"encodedFrames\":" << encodedFrames_.load()
       << ",\"encodedFps\":" << encodedFps
       << ",\"encodedBitrateMbps\":" << encodedBitrateMbps
       << ",\"poolBackpressureDrops\":" << pipeline_.PoolBackpressureDrops()
       << ",\"captureCadence\":\"source-driven-v1\""
       << ",\"framesSubmitted\":" << pipeline_.FramesSubmitted()
       << ",\"freshFramesSubmitted\":" << pipeline_.FreshFramesSubmitted()
       << ",\"repeatedFramesSubmitted\":" << pipeline_.RepeatedFramesSubmitted()
       << ",\"wgcFramesCaptured\":" << pipeline_.WgcFramesCaptured()
       << ",\"dxgiFramesCaptured\":" << pipeline_.DxgiFramesCaptured()
       << ",\"avgCaptureMs\":" << pipeline_.AvgCaptureMs()
       << ",\"avgEncodeMs\":" << pipeline_.AvgEncodeMs()
       << ",\"adapterEncoderMatched\":" << (pipeline_.AdapterEncoderMatched() ? "true" : "false")
       << ",\"dxgiCrossAdapter\":" << (pipeline_.DxgiCrossAdapterActive() ? "true" : "false")
       << ",\"adapterVendor\":\"" << JsonEscape(pipeline_.AdapterVendor()) << "\""
       << ",\"maxDxgiLockHoldMs\":" << maxDxgiHoldMs_.load()
       << ",\"audioActive\":" << (sessionAudioActive_ ? "true" : "false")
       << ",\"audioBridgeConnected\":" << (audioBridge_.IsClientConnected() ? "true" : "false")
       << ",\"audioFramesEncoded\":" << audioBridge_.FramesEncoded()
       << ",\"audioMode\":\"" << (sessionAudioActive_ ? "native-opus-wasapi" : "experimental-video-only") << "\""
       << ",\"twccSupported\":false,\"gccSupported\":false"
       << ",\"rtcpSrEnabled\":true,\"rtcpNackEnabled\":true,\"rtcpPliEnabled\":true"
       << ",\"peers\":[";

    std::lock_guard<std::mutex> lk(peersMtx_);
    bool first = true;
    for (const auto& kv : peers_) {
      const auto& p = kv.second;
      if (!first) os << ",";
      first = false;
      std::string route = "unknown";
      rtc::Candidate lc, rc;
      if (p->pc && p->pc->getSelectedCandidatePair(&lc, &rc)) {
        route = ClassifyIceRoute(static_cast<std::string>(lc), static_cast<std::string>(rc));
      }
      const size_t buffered = p->track ? p->track->bufferedAmount() : 0;
      const auto rr = p->txCounter ? p->txCounter->feedback.Read() : blackstream::ReceiverFeedback::Snapshot{};
      const uint64_t rtpPacketsSent = p->txCounter ? p->txCounter->rtpPacketsOut.load() : 0;
      const uint64_t rtpBytesSent = p->txCounter ? p->txCounter->rtpBytesOut.load() : 0;
      const uint64_t audioRtpPacketsSent = p->audioTxCounter ? p->audioTxCounter->rtpPacketsOut.load() : 0;
      const double sentPayloadBitrateMbps =
          (static_cast<double>(p->bytesSent.load()) * 8.0) / (elapsedSec * 1000000.0);
      const double txRtpWireBitrateMbps =
          (static_cast<double>(rtpBytesSent) * 8.0) / (elapsedSec * 1000000.0);
      std::string lastErr;
      std::string localSdpSum;
      std::string remoteSdpSum;
      bool remoteApplied = false;
      {
        std::lock_guard<std::mutex> slk(p->signalingMtx);
        lastErr = p->lastSignalingError;
        localSdpSum = p->localSdpSummary;
        remoteSdpSum = p->remoteSdpSummary;
        remoteApplied = p->remoteDescriptionApplied;
      }
      os << "{\"peerId\":\"" << JsonEscape(p->peerId)
         << "\",\"state\":\"" << StateToString(static_cast<rtc::PeerConnection::State>(p->pcState.load()))
         << "\",\"iceState\":\"" << IceStateToString(static_cast<rtc::PeerConnection::IceState>(p->iceState.load()))
         << "\",\"gatheringState\":\"" << GatheringStateToString(static_cast<rtc::PeerConnection::GatheringState>(p->gatheringState.load()))
         << "\",\"iceRouteType\":\"" << route
         << "\",\"remoteDescriptionApplied\":" << (remoteApplied ? "true" : "false")
         << ",\"videoReports\":" << rr.reports
         << ",\"videoLossUnits\":" << rr.lossUnits
         << ",\"videoReportAgeMs\":" << (rr.reports ? std::max(0.0, NowMs() - rr.lastMs) : -1.0)
         << ",\"localCandidatesEmitted\":" << p->localCandidatesEmitted.load()
         << ",\"remoteCandidatesReceived\":" << p->remoteCandidatesReceived.load()
         << ",\"remoteCandidatesQueued\":" << p->remoteCandidatesQueued.load()
         << ",\"remoteCandidatesApplied\":" << p->remoteCandidatesApplied.load()
         << ",\"remoteCandidatesFailed\":" << p->remoteCandidatesFailed.load()
         << ",\"remoteMdnsCandidates\":" << p->remoteMdnsCandidates.load()
         << ",\"localSdpSummary\":\"" << JsonEscape(localSdpSum)
         << "\",\"remoteSdpSummary\":\"" << JsonEscape(remoteSdpSum)
         << "\",\"lastSignalingError\":\"" << JsonEscape(lastErr)
         << "\",\"framesSent\":" << p->framesSent.load()
         << ",\"zeroPacketFrames\":" << p->zeroPacketFrames.load()
         << ",\"rtpPacketsSent\":" << rtpPacketsSent
         << ",\"rtpBytesSent\":" << rtpBytesSent
         << ",\"sentPayloadBitrateMbps\":" << sentPayloadBitrateMbps
         << ",\"txRtpWireBitrateMbps\":" << txRtpWireBitrateMbps
         << ",\"audioFramesSent\":" << p->audioFramesSent.load()
         << ",\"audioRtpPacketsSent\":" << audioRtpPacketsSent
         << ",\"audioQueueDroppedFrames\":" << p->audioQueueDroppedFrames.load()
         << ",\"keyFramesSent\":" << p->keyFramesSent.load()
         << ",\"bytesSent\":" << p->bytesSent.load()
         << ",\"queueDroppedFrames\":" << p->queueDroppedFrames.load()
         << ",\"pSliceDroppedAwaitingIdr\":" << p->pSliceDroppedAwaitingIdr.load()
         << ",\"pliCount\":" << p->pliCount.load()
         << ",\"sendErrors\":" << p->sendErrors.load()
         << ",\"bufferedAmountBytes\":" << buffered
         << "}";
    }
    os << "]}";
    EmitJsonLine(os.str());
  }

  void StopSession() {
    running_.store(false, std::memory_order_release);
    if (captureThread_.joinable()) captureThread_.join();
    audioBridge_.Stop();
    sessionAudioActive_ = false;
    std::map<std::string, std::shared_ptr<PeerSession>> toClose;
    {
      std::lock_guard<std::mutex> lk(peersMtx_);
      toClose.swap(peers_);
    }
    for (auto& kv : toClose) {
      kv.second->Shutdown();
    }
    pipeline_.Shutdown();
  }

  bool verboseRtc_ = false;
  NativeH264EncoderPipeline pipeline_;
  NativeOpusAudioBridge audioBridge_;
  bool sessionAudioActive_ = false;
  std::atomic<bool> running_{false};
  std::atomic<uint64_t> encodedFrames_{0};
  std::atomic<double> maxDxgiHoldMs_{0.0};
  std::atomic<uint32_t> nextSsrc_{0x52425310};
  double sessionStartMs_ = 0.0;
  std::vector<std::string> iceServers_;
  std::thread captureThread_;
  std::mutex peersMtx_;
  std::map<std::string, std::shared_ptr<PeerSession>> peers_;
};

}  // namespace

int main(int argc, char** argv) {
  std::string mode = "server";
  CaptureConfig cfg{};
  double durationSec = 10.0;
  bool verboseRtc = false;

  for (int i = 1; i < argc; ++i) {
    std::string arg = argv[i];
    auto nextVal = [&](std::string& dst) {
      if (i + 1 < argc) dst = argv[++i];
    };
    if (arg == "--mode") {
      nextVal(mode);
    } else if (arg == "--source") {
      nextVal(cfg.source);
    } else if (arg == "--monitor") {
      std::string v;
      nextVal(v);
      cfg.monitorIndex = std::atoi(v.c_str());
    } else if (arg == "--window") {
      nextVal(cfg.windowQuery);
    } else if (arg == "--hwnd") {
      std::string v;
      nextVal(v);
      cfg.hwndValue = std::strtoull(v.c_str(), nullptr, 0);
    } else if (arg == "--width") {
      std::string v;
      nextVal(v);
      cfg.width = std::atoi(v.c_str());
    } else if (arg == "--height") {
      std::string v;
      nextVal(v);
      cfg.height = std::atoi(v.c_str());
    } else if (arg == "--fps") {
      std::string v;
      nextVal(v);
      cfg.fps = std::atoi(v.c_str());
    } else if (arg == "--bitrate") {
      std::string v;
      nextVal(v);
      cfg.bitrateMbps = std::atof(v.c_str());
    } else if (arg == "--duration") {
      std::string v;
      nextVal(v);
      durationSec = std::atof(v.c_str());
    } else if (arg == "--verbose-rtc") {
      verboseRtc = true;
    } else if (arg == "--test-audio") {
      cfg.enableAudio = true;
    } else if (arg == "--gpu-preference") {
      nextVal(cfg.gpuPreference);
    } else if (arg == "--version") {
      std::ostringstream os;
      os << "{\"ok\":true,\"version\":\"" << kHelperVersion
         << "\",\"nativeRevision\":\"REV08-RC3\",\"backend\":\"libdatachannel-cpp-helper\",\"libdatachannelVersion\":\"" << kLibDataChannelVersion
         << "\",\"tlsBackend\":\"" << kTlsBackendName
         << "\",\"tlsLibraryVersion\":\"" << JsonEscape(GetTlsLibraryVersion())
         << "\",\"opusCompiled\":" << (kHasOpusAudio ? "true" : "false")
         << ",\"opusVersion\":\"" << kOpusVersion
         << "\",\"audioMode\":\"" << (kHasOpusAudio ? "native-opus-wasapi" : "experimental-video-only")
         << "\",\"twccSupported\":false,\"gccSupported\":false}";
      EmitJsonLine(os.str());
      return 0;
    }
  }

  if (mode == "self-test-loopback") {
    return RunSelfTestLoopback(cfg, std::max(2.0, durationSec), verboseRtc);
  }

  NativeWebRtcServer server(verboseRtc);
  return server.Run();
}
