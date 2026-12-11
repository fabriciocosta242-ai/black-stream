// BLACK STREAM — Native Windows WASAPI Process Loopback (C++17 / N-API)
// Captures audio exclusively from a specific target Windows PID + compatible child processes
// using ActivateAudioInterfaceAsync(VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK) and
// PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE (Windows 10 2004+ / build 19041+).
// Also enumerates active render audio sessions (IAudioSessionManager2) and resolves HWND -> PID.
//
// Strictly NEVER captures microphone (eCapture) and NEVER falls back to system-wide loopback.

#include <napi.h>

#include <windows.h>
#include <audioclient.h>
#include <audioclientactivationparams.h>
#include <audiopolicy.h>
#include <avrt.h>
#include <endpointvolume.h>
#include <mmdeviceapi.h>
#include <mmreg.h>
#include <psapi.h>
#include <shlwapi.h>
#include <tlhelp32.h>
#include <wrl/client.h>
#include <wrl/implements.h>

#include <algorithm>
#include <atomic>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <map>
#include <memory>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

using Microsoft::WRL::ComPtr;
using Microsoft::WRL::MakeAndInitialize;
using Microsoft::WRL::RuntimeClass;
using Microsoft::WRL::RuntimeClassFlags;
using Microsoft::WRL::ClassicCom;
using Microsoft::WRL::FtmBase;

namespace {

constexpr DWORD MIN_WINDOWS_BUILD_PROCESS_LOOPBACK = 19041; // Windows 10 2004+
constexpr uint32_t TARGET_SAMPLE_RATE = 48000;
constexpr uint16_t TARGET_CHANNELS = 2;

using RtlGetVersionFn = LONG(WINAPI*)(PRTL_OSVERSIONINFOW);

DWORD GetWindowsBuildNumber() {
  HMODULE hNtDll = GetModuleHandleW(L"ntdll.dll");
  if (!hNtDll) return 0;
  auto fn = reinterpret_cast<RtlGetVersionFn>(
      GetProcAddress(hNtDll, "RtlGetVersion"));
  if (!fn) return 0;
  RTL_OSVERSIONINFOW info{};
  info.dwOSVersionInfoSize = sizeof(info);
  if (fn(&info) != 0) return 0;
  return info.dwBuildNumber;
}

std::string WideToUtf8(const std::wstring& wstr) {
  if (wstr.empty()) return {};
  int sizeNeeded = WideCharToMultiByte(
      CP_UTF8, 0, wstr.c_str(), static_cast<int>(wstr.size()), nullptr, 0,
      nullptr, nullptr);
  if (sizeNeeded <= 0) return {};
  std::string out(static_cast<size_t>(sizeNeeded), '\0');
  WideCharToMultiByte(
      CP_UTF8, 0, wstr.c_str(), static_cast<int>(wstr.size()), out.data(),
      sizeNeeded, nullptr, nullptr);
  return out;
}

std::wstring ToLowerWide(std::wstring s) {
  std::transform(s.begin(), s.end(), s.begin(), [](wchar_t c) {
    return static_cast<wchar_t>(towlower(c));
  });
  return s;
}

struct ProcessMetadata {
  DWORD pid = 0;
  std::string processName;
  std::string executablePath;
  std::string displayName;
  bool accessDenied = false;
  bool alive = false;
};

std::string ReadFileDescriptionUtf8(const std::wstring& exePath) {
  if (exePath.empty()) return {};
  DWORD dummy = 0;
  DWORD verSize = GetFileVersionInfoSizeW(exePath.c_str(), &dummy);
  if (verSize == 0) return {};
  std::vector<BYTE> buffer(verSize);
  if (!GetFileVersionInfoW(exePath.c_str(), 0, verSize, buffer.data())) {
    return {};
  }

  struct LangCodePage {
    WORD language;
    WORD codePage;
  };
  LangCodePage* translations = nullptr;
  UINT transLen = 0;
  if (VerQueryValueW(
          buffer.data(), L"\\VarFileInfo\\Translation",
          reinterpret_cast<LPVOID*>(&translations), &transLen) &&
      translations && transLen >= sizeof(LangCodePage)) {
    wchar_t subBlock[128];
    swprintf_s(
        subBlock, L"\\StringFileInfo\\%04x%04x\\FileDescription",
        translations[0].language, translations[0].codePage);
    wchar_t* desc = nullptr;
    UINT descLen = 0;
    if (VerQueryValueW(
            buffer.data(), subBlock, reinterpret_cast<LPVOID*>(&desc),
            &descLen) &&
        desc && descLen > 1) {
      return WideToUtf8(std::wstring(desc));
    }
  }
  return {};
}

ProcessMetadata QueryProcessMetadata(DWORD pid) {
  ProcessMetadata meta;
  meta.pid = pid;
  if (pid == 0) return meta;

  HANDLE hProc = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid);
  if (!hProc) {
    DWORD err = GetLastError();
    meta.accessDenied = (err == ERROR_ACCESS_DENIED);
    // Fallback via Toolhelp32 to at least discover process exe name
    HANDLE snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
    if (snap != INVALID_HANDLE_VALUE) {
      PROCESSENTRY32W entry{};
      entry.dwSize = sizeof(entry);
      if (Process32FirstW(snap, &entry)) {
        do {
          if (entry.th32ProcessID == pid) {
            meta.processName = WideToUtf8(entry.szExeFile);
            meta.displayName = meta.processName;
            meta.alive = true;
            break;
          }
        } while (Process32NextW(snap, &entry));
      }
      CloseHandle(snap);
    }
    return meta;
  }

  DWORD exitCode = 0;
  meta.alive = (GetExitCodeProcess(hProc, &exitCode) && exitCode == STILL_ACTIVE);

  wchar_t pathBuf[MAX_PATH * 4]{};
  DWORD pathLen = static_cast<DWORD>(std::size(pathBuf));
  if (QueryFullProcessImageNameW(hProc, 0, pathBuf, &pathLen) && pathLen > 0) {
    std::wstring fullPath(pathBuf, pathLen);
    meta.executablePath = WideToUtf8(fullPath);
    const wchar_t* fileName = PathFindFileNameW(fullPath.c_str());
    meta.processName = WideToUtf8(fileName ? std::wstring(fileName) : fullPath);
    std::string desc = ReadFileDescriptionUtf8(fullPath);
    meta.displayName = desc.empty() ? meta.processName : desc;
  }

  CloseHandle(hProc);
  return meta;
}

// Resolve real UWP / CoreWindow PID if HWND belongs to ApplicationFrameHost.exe
struct UwpChildSearch {
  DWORD hostPid;
  DWORD foundPid;
};

BOOL CALLBACK EnumUwpChildProc(HWND childHwnd, LPARAM lParam) {
  auto* state = reinterpret_cast<UwpChildSearch*>(lParam);
  DWORD childPid = 0;
  GetWindowThreadProcessId(childHwnd, &childPid);
  if (childPid != 0 && childPid != state->hostPid) {
    state->foundPid = childPid;
    return FALSE;
  }
  return TRUE;
}

class ActivateAudioInterfaceCompletionHandler
    : public RuntimeClass<
          RuntimeClassFlags<ClassicCom>,
          FtmBase,
          IActivateAudioInterfaceCompletionHandler> {
 public:
  ActivateAudioInterfaceCompletionHandler() {
    completedEvent_ = CreateEventW(nullptr, TRUE, FALSE, nullptr);
  }
  ~ActivateAudioInterfaceCompletionHandler() override {
    if (completedEvent_) CloseHandle(completedEvent_);
  }

  STDMETHOD(ActivateCompleted)(
      IActivateAudioInterfaceAsyncOperation* operation) override {
    HRESULT activateHr = E_FAIL;
    ComPtr<IUnknown> activatedInterface;
    HRESULT hr = operation->GetActivateResult(&activateHr, &activatedInterface);
    if (SUCCEEDED(hr) && SUCCEEDED(activateHr) && activatedInterface) {
      hr = activatedInterface.As(&audioClient_);
      activateResult_ = hr;
    } else {
      activateResult_ = FAILED(hr) ? hr : activateHr;
    }
    SetEvent(completedEvent_);
    return S_OK;
  }

  HRESULT WaitAndGetClient(DWORD timeoutMs, ComPtr<IAudioClient>& outClient) {
    DWORD waitRes = WaitForSingleObject(completedEvent_, timeoutMs);
    if (waitRes != WAIT_OBJECT_0) {
      return HRESULT_FROM_WIN32(ERROR_TIMEOUT);
    }
    if (FAILED(activateResult_)) return activateResult_;
    outClient = audioClient_;
    return S_OK;
  }

 private:
  HANDLE completedEvent_ = nullptr;
  HRESULT activateResult_ = E_FAIL;
  ComPtr<IAudioClient> audioClient_;
};

struct PcmPacket {
  uint32_t captureId = 0;
  DWORD pid = 0;
  uint32_t sampleRate = TARGET_SAMPLE_RATE;
  uint16_t channels = TARGET_CHANNELS;
  std::vector<float> samples;
  std::string eventType; // "pcm" | "process-exited" | "device-invalidated" | "error"
  std::string message;
};

class ProcessLoopbackSession {
 public:
  ProcessLoopbackSession(
      uint32_t captureId,
      DWORD pid,
      bool includeTree,
      Napi::ThreadSafeFunction tsfn)
      : captureId_(captureId),
        pid_(pid),
        includeTree_(includeTree),
        tsfn_(std::move(tsfn)) {
    stopEvent_ = CreateEventW(nullptr, TRUE, FALSE, nullptr);
  }

  ~ProcessLoopbackSession() {
    Stop();
    if (stopEvent_) {
      CloseHandle(stopEvent_);
      stopEvent_ = nullptr;
    }
  }

  bool Start(std::string& outError) {
    if (running_.exchange(true)) return true;

    HANDLE readyEvent = CreateEventW(nullptr, TRUE, FALSE, nullptr);
    HRESULT startHr = E_FAIL;
    std::string initError;

    worker_ = std::thread([this, readyEvent, &startHr, &initError]() {
      RunCaptureLoop(readyEvent, startHr, initError);
    });

    WaitForSingleObject(readyEvent, 5000);
    CloseHandle(readyEvent);

    if (FAILED(startHr)) {
      outError = initError.empty() ? "Falha ao iniciar WASAPI Process Loopback." : initError;
      Stop();
      return false;
    }
    return true;
  }

  void Stop() {
    running_.store(false);
    if (stopEvent_) {
      SetEvent(stopEvent_);
    }
    if (worker_.joinable()) {
      worker_.join();
    }
    if (!tsfnReleased_.exchange(true)) {
      tsfn_.Release();
    }
  }

 private:
  void EmitPacket(std::unique_ptr<PcmPacket> pkt) {
    if (tsfnReleased_.load()) return;
    PcmPacket* raw = pkt.release();
    napi_status status = tsfn_.NonBlockingCall(
        raw, [](Napi::Env env, Napi::Function jsCallback, PcmPacket* data) {
          std::unique_ptr<PcmPacket> owned(data);
          Napi::Object obj = Napi::Object::New(env);
          obj.Set("captureId", Napi::Number::New(env, owned->captureId));
          obj.Set("pid", Napi::Number::New(env, static_cast<double>(owned->pid)));
          obj.Set("type", Napi::String::New(env, owned->eventType));
          if (owned->eventType == "pcm") {
            obj.Set("sampleRate", Napi::Number::New(env, owned->sampleRate));
            obj.Set("channels", Napi::Number::New(env, owned->channels));
            const size_t byteLen = owned->samples.size() * sizeof(float);
            auto buf = Napi::Buffer<uint8_t>::Copy(
                env,
                reinterpret_cast<const uint8_t*>(owned->samples.data()),
                byteLen);
            obj.Set("pcm", buf);
          } else if (!owned->message.empty()) {
            obj.Set("message", Napi::String::New(env, owned->message));
          }
          jsCallback.Call({obj});
        });
    if (status != napi_ok) {
      delete raw;
    }
  }

  void RunCaptureLoop(HANDLE readyEvent, HRESULT& startHr, std::string& initError) {
    HRESULT comHr = CoInitializeEx(nullptr, COINIT_MULTITHREADED);
    bool comInitialized = SUCCEEDED(comHr);

    HANDLE processHandle = OpenProcess(SYNCHRONIZE, FALSE, pid_);

    AUDIOCLIENT_ACTIVATION_PARAMS activationParams{};
    activationParams.ActivationType = AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK;
    activationParams.ProcessLoopbackParams.TargetProcessId = pid_;
    activationParams.ProcessLoopbackParams.ProcessLoopbackMode = includeTree_
        ? PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE
        : PROCESS_LOOPBACK_MODE_EXCLUDE_TARGET_PROCESS_TREE;

    PROPVARIANT activateParams{};
    activateParams.vt = VT_BLOB;
    activateParams.blob.cbSize = sizeof(activationParams);
    activateParams.blob.pBlobData = reinterpret_cast<BYTE*>(&activationParams);

    ComPtr<ActivateAudioInterfaceCompletionHandler> handler;
    HRESULT hr = MakeAndInitialize<ActivateAudioInterfaceCompletionHandler>(&handler);
    ComPtr<IActivateAudioInterfaceAsyncOperation> asyncOp;
    ComPtr<IAudioClient> audioClient;

    if (SUCCEEDED(hr)) {
      hr = ActivateAudioInterfaceAsync(
          VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK,
          __uuidof(IAudioClient),
          &activateParams,
          handler.Get(),
          &asyncOp);
    }
    if (SUCCEEDED(hr)) {
      hr = handler->WaitAndGetClient(4000, audioClient);
    }

    WAVEFORMATEXTENSIBLE wfx{};
    wfx.Format.wFormatTag = WAVE_FORMAT_EXTENSIBLE;
    wfx.Format.nChannels = TARGET_CHANNELS;
    wfx.Format.nSamplesPerSec = TARGET_SAMPLE_RATE;
    wfx.Format.wBitsPerSample = 32;
    wfx.Format.nBlockAlign =
        (wfx.Format.nChannels * wfx.Format.wBitsPerSample) / 8;
    wfx.Format.nAvgBytesPerSec =
        wfx.Format.nSamplesPerSec * wfx.Format.nBlockAlign;
    wfx.Format.cbSize = sizeof(WAVEFORMATEXTENSIBLE) - sizeof(WAVEFORMATEX);
    wfx.Samples.wValidBitsPerSample = 32;
    wfx.dwChannelMask = SPEAKER_FRONT_LEFT | SPEAKER_FRONT_RIGHT;
    wfx.SubFormat = KSDATAFORMAT_SUBTYPE_IEEE_FLOAT;

    HANDLE sampleReadyEvent = CreateEventW(nullptr, FALSE, FALSE, nullptr);
    ComPtr<IAudioCaptureClient> captureClient;

    if (SUCCEEDED(hr) && audioClient) {
      constexpr REFERENCE_TIME bufferDuration = 20 * 10000; // 20 ms
      DWORD streamFlags =
          AUDCLNT_STREAMFLAGS_LOOPBACK |
          AUDCLNT_STREAMFLAGS_EVENTCALLBACK |
          AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM |
          AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY;
      hr = audioClient->Initialize(
          AUDCLNT_SHAREMODE_SHARED,
          streamFlags,
          bufferDuration,
          0,
          reinterpret_cast<const WAVEFORMATEX*>(&wfx),
          nullptr);
    }
    if (SUCCEEDED(hr)) {
      hr = audioClient->SetEventHandle(sampleReadyEvent);
    }
    if (SUCCEEDED(hr)) {
      hr = audioClient->GetService(IID_PPV_ARGS(&captureClient));
    }
    if (SUCCEEDED(hr)) {
      hr = audioClient->Start();
    }

    if (FAILED(hr)) {
      startHr = hr;
      if (hr == E_ACCESSDENIED) {
        initError =
            "Acesso negado ao processo selecionado (processo elevado ou protegido por DRM/PPL).";
      } else if (hr == E_INVALIDARG) {
        initError =
            "Processo inválido ou encerrado antes de iniciar a captura WASAPI.";
      } else {
        char hexBuf[64];
        snprintf(hexBuf, sizeof(hexBuf), "Erro WASAPI Process Loopback (0x%08lX).", hr);
        initError = hexBuf;
      }
      SetEvent(readyEvent);
      if (sampleReadyEvent) CloseHandle(sampleReadyEvent);
      if (processHandle) CloseHandle(processHandle);
      if (comInitialized) CoUninitialize();
      return;
    }

    startHr = S_OK;
    SetEvent(readyEvent);

    DWORD taskIndex = 0;
    HANDLE mmcssHandle = AvSetMmThreadCharacteristicsW(L"Pro Audio", &taskIndex);

    HANDLE waitHandles[3] = {stopEvent_, sampleReadyEvent, processHandle};
    DWORD handleCount = processHandle ? 3 : 2;

    while (running_.load()) {
      DWORD waitResult = WaitForMultipleObjects(handleCount, waitHandles, FALSE, 120);
      if (waitResult == WAIT_OBJECT_0) {
        break;
      }
      if (processHandle && waitResult == WAIT_OBJECT_0 + 2) {
        auto pkt = std::make_unique<PcmPacket>();
        pkt->captureId = captureId_;
        pkt->pid = pid_;
        pkt->eventType = "process-exited";
        pkt->message = "O aplicativo selecionado foi encerrado.";
        EmitPacket(std::move(pkt));
        break;
      }

      UINT32 packetFrames = 0;
      HRESULT nextHr = captureClient->GetNextPacketSize(&packetFrames);
      if (nextHr == AUDCLNT_E_DEVICE_INVALIDATED) {
        auto pkt = std::make_unique<PcmPacket>();
        pkt->captureId = captureId_;
        pkt->pid = pid_;
        pkt->eventType = "device-invalidated";
        pkt->message = "Dispositivo de áudio padrão alterado no Windows.";
        EmitPacket(std::move(pkt));
        break;
      }

      while (SUCCEEDED(nextHr) && packetFrames > 0 && running_.load()) {
        BYTE* dataPtr = nullptr;
        UINT32 numFrames = 0;
        DWORD flags = 0;
        HRESULT getHr = captureClient->GetBuffer(
            &dataPtr, &numFrames, &flags, nullptr, nullptr);
        if (FAILED(getHr)) break;

        if (numFrames > 0) {
          auto pkt = std::make_unique<PcmPacket>();
          pkt->captureId = captureId_;
          pkt->pid = pid_;
          pkt->eventType = "pcm";
          pkt->sampleRate = TARGET_SAMPLE_RATE;
          pkt->channels = TARGET_CHANNELS;
          const size_t totalSamples = static_cast<size_t>(numFrames) * TARGET_CHANNELS;
          pkt->samples.resize(totalSamples, 0.0f);
          if ((flags & AUDCLNT_BUFFERFLAGS_SILENT) == 0 && dataPtr != nullptr) {
            std::memcpy(
                pkt->samples.data(),
                dataPtr,
                totalSamples * sizeof(float));
          }
          EmitPacket(std::move(pkt));
        }

        captureClient->ReleaseBuffer(numFrames);
        nextHr = captureClient->GetNextPacketSize(&packetFrames);
      }
    }

    if (audioClient) {
      audioClient->Stop();
    }
    if (mmcssHandle) {
      AvRevertMmThreadCharacteristics(mmcssHandle);
    }
    if (sampleReadyEvent) CloseHandle(sampleReadyEvent);
    if (processHandle) CloseHandle(processHandle);
    if (comInitialized) CoUninitialize();
  }

  uint32_t captureId_;
  DWORD pid_;
  bool includeTree_;
  Napi::ThreadSafeFunction tsfn_;
  std::atomic<bool> running_{false};
  std::atomic<bool> tsfnReleased_{false};
  HANDLE stopEvent_ = nullptr;
  std::thread worker_;
};

std::mutex g_sessionsMutex;
uint32_t g_nextCaptureId = 1;
std::map<uint32_t, std::unique_ptr<ProcessLoopbackSession>> g_activeCaptures;

Napi::Value GetCapabilities(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();
  DWORD build = GetWindowsBuildNumber();
  bool supported = build >= MIN_WINDOWS_BUILD_PROCESS_LOOPBACK;

  Napi::Object result = Napi::Object::New(env);
  result.Set("supported", Napi::Boolean::New(env, supported));
  result.Set("nativeLoaded", Napi::Boolean::New(env, true));
  result.Set("platform", Napi::String::New(env, "win32"));
  result.Set("osBuild", Napi::Number::New(env, static_cast<double>(build)));
  result.Set("minBuildRequired", Napi::Number::New(env, static_cast<double>(MIN_WINDOWS_BUILD_PROCESS_LOOPBACK)));
  result.Set("sampleRate", Napi::Number::New(env, TARGET_SAMPLE_RATE));
  result.Set("channels", Napi::Number::New(env, TARGET_CHANNELS));
  result.Set(
      "reason",
      supported
          ? env.Null()
          : Napi::String::New(
                env,
                "WASAPI Process Loopback requer Windows 10 versão 2004 (build 19041) ou Windows 11."));
  return result;
}

Napi::Value ResolveWindowProcess(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();
  if (info.Length() < 1) {
    Napi::TypeError::New(env, "HWND obrigatório.").ThrowAsJavaScriptException();
    return env.Null();
  }

  uint64_t rawHwnd = 0;
  if (info[0].IsNumber()) {
    rawHwnd = static_cast<uint64_t>(info[0].As<Napi::Number>().Int64Value());
  } else if (info[0].IsString()) {
    try {
      rawHwnd = std::stoull(info[0].As<Napi::String>().Utf8Value());
    } catch (...) {
      return env.Null();
    }
  } else {
    return env.Null();
  }

  HWND hwnd = reinterpret_cast<HWND>(static_cast<uintptr_t>(rawHwnd));
  if (!IsWindow(hwnd)) {
    return env.Null();
  }

  DWORD pid = 0;
  GetWindowThreadProcessId(hwnd, &pid);
  if (pid == 0) {
    return env.Null();
  }

  ProcessMetadata meta = QueryProcessMetadata(pid);
  // If window is hosted by UWP ApplicationFrameHost.exe, resolve real inner CoreWindow PID
  if (_stricmp(meta.processName.c_str(), "ApplicationFrameHost.exe") == 0) {
    UwpChildSearch search{pid, 0};
    EnumChildWindows(hwnd, EnumUwpChildProc, reinterpret_cast<LPARAM>(&search));
    if (search.foundPid != 0) {
      pid = search.foundPid;
      meta = QueryProcessMetadata(pid);
    }
  }

  Napi::Object out = Napi::Object::New(env);
  out.Set("pid", Napi::Number::New(env, static_cast<double>(meta.pid)));
  out.Set("processName", Napi::String::New(env, meta.processName));
  out.Set("displayName", Napi::String::New(env, meta.displayName));
  out.Set("executablePath", Napi::String::New(env, meta.executablePath));
  out.Set("accessDenied", Napi::Boolean::New(env, meta.accessDenied));
  out.Set("alive", Napi::Boolean::New(env, meta.alive));
  return out;
}

Napi::Value ListAudioSessions(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();
  Napi::Array out = Napi::Array::New(env);

  HRESULT comHr = CoInitializeEx(nullptr, COINIT_MULTITHREADED);
  bool comInit = SUCCEEDED(comHr);

  ComPtr<IMMDeviceEnumerator> enumerator;
  ComPtr<IMMDevice> device;
  ComPtr<IAudioSessionManager2> sessionManager;
  ComPtr<IAudioSessionEnumerator> sessionEnum;

  HRESULT hr = CoCreateInstance(
      __uuidof(MMDeviceEnumerator), nullptr, CLSCTX_ALL,
      IID_PPV_ARGS(&enumerator));
  if (SUCCEEDED(hr)) {
    hr = enumerator->GetDefaultAudioEndpoint(eRender, eConsole, &device);
  }
  if (SUCCEEDED(hr)) {
    hr = device->Activate(
        __uuidof(IAudioSessionManager2), CLSCTX_ALL, nullptr,
        reinterpret_cast<void**>(sessionManager.GetAddressOf()));
  }
  if (SUCCEEDED(hr)) {
    hr = sessionManager->GetSessionEnumerator(&sessionEnum);
  }

  if (SUCCEEDED(hr) && sessionEnum) {
    int count = 0;
    sessionEnum->GetCount(&count);
    uint32_t outIndex = 0;
    DWORD selfPid = GetCurrentProcessId();

    for (int i = 0; i < count; ++i) {
      ComPtr<IAudioSessionControl> ctrl;
      if (FAILED(sessionEnum->GetSession(i, &ctrl)) || !ctrl) continue;

      ComPtr<IAudioSessionControl2> ctrl2;
      if (FAILED(ctrl.As(&ctrl2)) || !ctrl2) continue;

      if (ctrl2->IsSystemSoundsSession() == S_OK) continue;

      DWORD pid = 0;
      if (FAILED(ctrl2->GetProcessId(&pid)) || pid == 0 || pid == selfPid) {
        continue;
      }

      AudioSessionState state = AudioSessionStateInactive;
      ctrl->GetState(&state);
      if (state == AudioSessionStateExpired) continue;

      LPWSTR sessionDisplayNameRaw = nullptr;
      std::string sessionDisplayName;
      if (SUCCEEDED(ctrl->GetDisplayName(&sessionDisplayNameRaw)) &&
          sessionDisplayNameRaw) {
        sessionDisplayName = WideToUtf8(sessionDisplayNameRaw);
        CoTaskMemFree(sessionDisplayNameRaw);
      }

      float peak = 0.0f;
      ComPtr<IAudioMeterInformation> meter;
      if (SUCCEEDED(ctrl.As(&meter)) && meter) {
        meter->GetPeakValue(&peak);
      }

      BOOL sessionMuted = FALSE;
      float sessionVolume = 1.0f;
      ComPtr<ISimpleAudioVolume> vol;
      if (SUCCEEDED(ctrl.As(&vol)) && vol) {
        vol->GetMute(&sessionMuted);
        vol->GetMasterVolume(&sessionVolume);
      }

      ProcessMetadata meta = QueryProcessMetadata(pid);
      std::string finalDisplay =
          !meta.displayName.empty()
              ? meta.displayName
              : (!sessionDisplayName.empty() ? sessionDisplayName : meta.processName);

      Napi::Object item = Napi::Object::New(env);
      item.Set("pid", Napi::Number::New(env, static_cast<double>(pid)));
      item.Set("processName", Napi::String::New(env, meta.processName));
      item.Set("displayName", Napi::String::New(env, finalDisplay));
      item.Set("executablePath", Napi::String::New(env, meta.executablePath));
      item.Set(
          "state",
          Napi::String::New(
              env, state == AudioSessionStateActive ? "active" : "inactive"));
      item.Set("peakLevel", Napi::Number::New(env, peak));
      item.Set("sessionMuted", Napi::Boolean::New(env, sessionMuted == TRUE));
      item.Set("sessionVolume", Napi::Number::New(env, sessionVolume));
      item.Set("accessDenied", Napi::Boolean::New(env, meta.accessDenied));
      item.Set("alive", Napi::Boolean::New(env, meta.alive));
      out.Set(outIndex++, item);
    }
  }

  if (comInit) CoUninitialize();
  return out;
}

Napi::Value StartProcessCapture(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();
  if (info.Length() < 2 || !info[0].IsNumber() || !info[1].IsFunction()) {
    Napi::TypeError::New(
        env, "Uso: startProcessCapture(pid: number, onPacket: (pkt) => void)")
        .ThrowAsJavaScriptException();
    return env.Null();
  }

  DWORD pid = static_cast<DWORD>(info[0].As<Napi::Number>().Uint32Value());
  if (pid == 0) {
    Napi::Error::New(env, "PID inválido para captura WASAPI.")
        .ThrowAsJavaScriptException();
    return env.Null();
  }

  bool includeTree = true;
  if (info.Length() >= 3 && info[2].IsObject()) {
    Napi::Object opts = info[2].As<Napi::Object>();
    if (opts.Has("includeProcessTree")) {
      includeTree = opts.Get("includeProcessTree").ToBoolean().Value();
    }
  }

  Napi::Function cb = info[1].As<Napi::Function>();
  uint32_t captureId = 0;
  {
    std::lock_guard<std::mutex> lock(g_sessionsMutex);
    captureId = g_nextCaptureId++;
  }

  auto tsfn = Napi::ThreadSafeFunction::New(
      env,
      cb,
      "BlackStreamWasapiLoopback",
      64, // bounded queue so slow JS never leaks memory
      1);

  auto session = std::make_unique<ProcessLoopbackSession>(
      captureId, pid, includeTree, std::move(tsfn));
  std::string errMsg;
  if (!session->Start(errMsg)) {
    Napi::Error::New(env, errMsg).ThrowAsJavaScriptException();
    return env.Null();
  }

  {
    std::lock_guard<std::mutex> lock(g_sessionsMutex);
    g_activeCaptures[captureId] = std::move(session);
  }
  return Napi::Number::New(env, captureId);
}

Napi::Value StopProcessCapture(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();
  if (info.Length() < 1 || !info[0].IsNumber()) {
    return Napi::Boolean::New(env, false);
  }
  uint32_t captureId = info[0].As<Napi::Number>().Uint32Value();
  std::unique_ptr<ProcessLoopbackSession> target;
  {
    std::lock_guard<std::mutex> lock(g_sessionsMutex);
    auto it = g_activeCaptures.find(captureId);
    if (it != g_activeCaptures.end()) {
      target = std::move(it->second);
      g_activeCaptures.erase(it);
    }
  }
  if (target) {
    target->Stop();
    return Napi::Boolean::New(env, true);
  }
  return Napi::Boolean::New(env, false);
}

Napi::Value StopAllCaptures(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();
  std::vector<std::unique_ptr<ProcessLoopbackSession>> toStop;
  {
    std::lock_guard<std::mutex> lock(g_sessionsMutex);
    for (auto& kv : g_activeCaptures) {
      toStop.push_back(std::move(kv.second));
    }
    g_activeCaptures.clear();
  }
  for (auto& s : toStop) {
    if (s) s->Stop();
  }
  return Napi::Boolean::New(env, true);
}

Napi::Object Init(Napi::Env env, Napi::Object exports) {
  exports.Set("getCapabilities", Napi::Function::New(env, GetCapabilities));
  exports.Set("resolveWindowProcess", Napi::Function::New(env, ResolveWindowProcess));
  exports.Set("listAudioSessions", Napi::Function::New(env, ListAudioSessions));
  exports.Set("startProcessCapture", Napi::Function::New(env, StartProcessCapture));
  exports.Set("stopProcessCapture", Napi::Function::New(env, StopProcessCapture));
  exports.Set("stopAllCaptures", Napi::Function::New(env, StopAllCaptures));
  return exports;
}

} // namespace

NODE_API_MODULE(blackstream_wasapi_loopback, Init)
