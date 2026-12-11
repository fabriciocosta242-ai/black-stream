/**
 * BLACK STREAM Desktop — Native Windows DXGI / D3D11 / Media Foundation Video Probe (N-API)
 *
 * Independent, optional C++17 native module for Windows 10/11 (x64):
 *  - Enumerates real physical GPUs via DXGI 1.1+ (adapter name, PCI vendor/device ID,
 *    dedicated VRAM MB, software adapter filtering).
 *  - Verifies real D3D11 hardware device creation & highest supported feature level.
 *  - Queries exact physical display modes & refresh rates via DXGI outputs + EnumDisplaySettingsExW.
 *  - Queries Windows Media Foundation Hardware MFTs (MFTEnumEx + MFT_ENUM_FLAG_HARDWARE)
 *    for H.264, HEVC (H.265), AV1, and VP9 encoders and decoders so BLACK STREAM knows
 *    with driver-level certainty whether AMD AMF/VCN, NVIDIA NVENC, or Intel Quick Sync
 *    hardware acceleration is genuinely active on the host PC.
 *
 * Strictly read-only hardware probing with RAII COM cleanup and full JS fallback when absent.
 */

#include <napi.h>

#include <windows.h>
#include <combaseapi.h>
#include <d3d11.h>
#include <dxgi1_4.h>
#include <mfapi.h>
#include <mferror.h>
#include <mfidl.h>
#include <mftransform.h>
#include <wrl/client.h>

#include <algorithm>
#include <cstdint>
#include <string>
#include <vector>

using Microsoft::WRL::ComPtr;

namespace {

// Official Media Foundation GUID for AV1 video subtype (FOURCC 'AV01') for compatibility
// across Windows 10 19041+ and Windows 11 26100 SDK headers.
static const GUID kBlackStreamMFVideoFormatAV1 = {
    0x31305641,
    0x0000,
    0x0010,
    {0x80, 0x00, 0x00, 0xAA, 0x00, 0x38, 0x9B, 0x71},
};

struct ScopedComInitializer {
  HRESULT hr = E_FAIL;
  bool shouldUninitialize = false;

  ScopedComInitializer() {
    hr = CoInitializeEx(nullptr, COINIT_MULTITHREADED);
    if (SUCCEEDED(hr)) {
      shouldUninitialize = true;
    } else if (hr == RPC_E_CHANGED_MODE) {
      hr = S_OK;
      shouldUninitialize = false;
    }
  }

  ~ScopedComInitializer() {
    if (shouldUninitialize) {
      CoUninitialize();
    }
  }
};

struct ScopedMediaFoundation {
  bool started = false;

  ScopedMediaFoundation() {
    if (SUCCEEDED(MFStartup(MF_VERSION, MFSTARTUP_LITE))) {
      started = true;
    }
  }

  ~ScopedMediaFoundation() {
    if (started) {
      MFShutdown();
    }
  }
};

std::string WideToUtf8(const wchar_t* wide) {
  if (!wide || wide[0] == L'\0') return "";
  int len = WideCharToMultiByte(CP_UTF8, 0, wide, -1, nullptr, 0, nullptr, nullptr);
  if (len <= 1) return "";
  std::string out(static_cast<size_t>(len - 1), '\0');
  WideCharToMultiByte(CP_UTF8, 0, wide, -1, out.data(), len, nullptr, nullptr);
  return out;
}

std::string FeatureLevelToString(D3D_FEATURE_LEVEL level) {
  switch (level) {
    case D3D_FEATURE_LEVEL_12_1:
      return "12.1";
    case D3D_FEATURE_LEVEL_12_0:
      return "12.0";
    case D3D_FEATURE_LEVEL_11_1:
      return "11.1";
    case D3D_FEATURE_LEVEL_11_0:
      return "11.0";
    case D3D_FEATURE_LEVEL_10_1:
      return "10.1";
    case D3D_FEATURE_LEVEL_10_0:
      return "10.0";
    default:
      return "unknown";
  }
}

struct MftProbeResult {
  bool available = false;
  uint32_t count = 0;
  std::vector<std::string> names;
};

MftProbeResult ProbeHardwareMfts(const GUID& category, const GUID& videoSubtype, bool isEncoder) {
  MftProbeResult result;

  MFT_REGISTER_TYPE_INFO mediaType = {};
  mediaType.guidMajorType = MFMediaType_Video;
  mediaType.guidSubtype = videoSubtype;

  IMFActivate** activates = nullptr;
  UINT32 count = 0;
  const UINT32 flags = MFT_ENUM_FLAG_HARDWARE | MFT_ENUM_FLAG_SORTANDFILTER;

  HRESULT hr = MFTEnumEx(
      category,
      flags,
      isEncoder ? nullptr : &mediaType,
      isEncoder ? &mediaType : nullptr,
      &activates,
      &count);

  if (FAILED(hr) || !activates || count == 0) {
    if (activates) {
      CoTaskMemFree(activates);
    }
    return result;
  }

  result.available = true;
  result.count = count;

  for (UINT32 i = 0; i < count; ++i) {
    if (!activates[i]) continue;
    LPWSTR friendlyName = nullptr;
    UINT32 friendlyLen = 0;
    if (SUCCEEDED(activates[i]->GetAllocatedString(
            MFT_FRIENDLY_NAME_Attribute, &friendlyName, &friendlyLen)) &&
        friendlyName) {
      std::string utf8 = WideToUtf8(friendlyName);
      if (!utf8.empty()) {
        result.names.push_back(std::move(utf8));
      }
      CoTaskMemFree(friendlyName);
    }
    activates[i]->Release();
  }
  CoTaskMemFree(activates);
  return result;
}

Napi::Object MftProbeToJs(Napi::Env env, const MftProbeResult& probe) {
  Napi::Object obj = Napi::Object::New(env);
  obj.Set("available", Napi::Boolean::New(env, probe.available));
  obj.Set("count", Napi::Number::New(env, probe.count));
  Napi::Array names = Napi::Array::New(env, probe.names.size());
  for (size_t i = 0; i < probe.names.size(); ++i) {
    names.Set(static_cast<uint32_t>(i), Napi::String::New(env, probe.names[i]));
  }
  obj.Set("names", names);
  return obj;
}

Napi::Value ProbeHardwareVideoCapabilities(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();
  ScopedComInitializer comInit;
  ScopedMediaFoundation mfInit;

  Napi::Object root = Napi::Object::New(env);
  root.Set("supported", Napi::Boolean::New(env, true));
  root.Set("platform", Napi::String::New(env, "win32"));
  root.Set("mediaFoundationReady", Napi::Boolean::New(env, mfInit.started));

  Napi::Array adaptersArr = Napi::Array::New(env);
  Napi::Array displaysArr = Napi::Array::New(env);

  bool dxgiReady = false;
  bool d3d11Ready = false;
  std::string d3d11FeatureLevel = "unknown";

  ComPtr<IDXGIFactory1> factory;
  if (SUCCEEDED(CreateDXGIFactory1(IID_PPV_ARGS(&factory))) && factory) {
    dxgiReady = true;
    uint32_t adapterOutIdx = 0;
    uint32_t displayOutIdx = 0;

    for (UINT idx = 0;; ++idx) {
      ComPtr<IDXGIAdapter1> adapter;
      if (factory->EnumAdapters1(idx, &adapter) == DXGI_ERROR_NOT_FOUND) {
        break;
      }
      if (!adapter) continue;

      DXGI_ADAPTER_DESC1 desc = {};
      if (FAILED(adapter->GetDesc1(&desc))) continue;

      const bool isSoftware = (desc.Flags & DXGI_ADAPTER_FLAG_SOFTWARE) != 0;
      const uint64_t dedicatedMb =
          static_cast<uint64_t>(desc.DedicatedVideoMemory) / (1024ULL * 1024ULL);
      const uint64_t sharedMb =
          static_cast<uint64_t>(desc.SharedSystemMemory) / (1024ULL * 1024ULL);

      Napi::Object aObj = Napi::Object::New(env);
      aObj.Set("name", Napi::String::New(env, WideToUtf8(desc.Description)));
      aObj.Set("vendorId", Napi::Number::New(env, desc.VendorId));
      aObj.Set("deviceId", Napi::Number::New(env, desc.DeviceId));
      aObj.Set("dedicatedVideoMemoryMb", Napi::Number::New(env, static_cast<double>(dedicatedMb)));
      aObj.Set("sharedSystemMemoryMb", Napi::Number::New(env, static_cast<double>(sharedMb)));
      aObj.Set("isSoftware", Napi::Boolean::New(env, isSoftware));

      // Verify D3D11 hardware device creation on first non-software GPU
      if (!isSoftware && !d3d11Ready) {
        const D3D_FEATURE_LEVEL levels[] = {
            D3D_FEATURE_LEVEL_12_1,
            D3D_FEATURE_LEVEL_12_0,
            D3D_FEATURE_LEVEL_11_1,
            D3D_FEATURE_LEVEL_11_0,
        };
        ComPtr<ID3D11Device> device;
        ComPtr<ID3D11DeviceContext> context;
        D3D_FEATURE_LEVEL obtained = D3D_FEATURE_LEVEL_11_0;
        HRESULT d3dHr = D3D11CreateDevice(
            adapter.Get(),
            D3D_DRIVER_TYPE_UNKNOWN,
            nullptr,
            D3D11_CREATE_DEVICE_BGRA_SUPPORT,
            levels,
            static_cast<UINT>(sizeof(levels) / sizeof(levels[0])),
            D3D11_SDK_VERSION,
            &device,
            &obtained,
            &context);
        if (SUCCEEDED(d3dHr) && device) {
          d3d11Ready = true;
          d3d11FeatureLevel = FeatureLevelToString(obtained);
          aObj.Set("d3d11FeatureLevel", Napi::String::New(env, d3d11FeatureLevel));
        }
      }

      adaptersArr.Set(adapterOutIdx++, aObj);

      // Enumerate active physical outputs connected to this GPU
      for (UINT outIdx = 0;; ++outIdx) {
        ComPtr<IDXGIOutput> output;
        if (adapter->EnumOutputs(outIdx, &output) == DXGI_ERROR_NOT_FOUND) {
          break;
        }
        if (!output) continue;

        DXGI_OUTPUT_DESC outDesc = {};
        if (FAILED(output->GetDesc(&outDesc))) continue;

        int width = static_cast<int>(outDesc.DesktopCoordinates.right - outDesc.DesktopCoordinates.left);
        int height = static_cast<int>(outDesc.DesktopCoordinates.bottom - outDesc.DesktopCoordinates.top);
        int refreshRateHz = 60;

        DEVMODEW devMode = {};
        devMode.dmSize = sizeof(DEVMODEW);
        if (EnumDisplaySettingsExW(outDesc.DeviceName, ENUM_CURRENT_SETTINGS, &devMode, 0)) {
          if (devMode.dmPelsWidth > 0 && devMode.dmPelsHeight > 0) {
            width = static_cast<int>(devMode.dmPelsWidth);
            height = static_cast<int>(devMode.dmPelsHeight);
          }
          if (devMode.dmDisplayFrequency >= 24 && devMode.dmDisplayFrequency <= 540) {
            refreshRateHz = static_cast<int>(devMode.dmDisplayFrequency);
          }
        }

        Napi::Object dObj = Napi::Object::New(env);
        dObj.Set("deviceName", Napi::String::New(env, WideToUtf8(outDesc.DeviceName)));
        dObj.Set("width", Napi::Number::New(env, width));
        dObj.Set("height", Napi::Number::New(env, height));
        dObj.Set("refreshRateHz", Napi::Number::New(env, refreshRateHz));
        dObj.Set("attachedToDesktop", Napi::Boolean::New(env, outDesc.AttachedToDesktop != FALSE));
        displaysArr.Set(displayOutIdx++, dObj);
      }
    }
  }

  root.Set("dxgiReady", Napi::Boolean::New(env, dxgiReady));
  root.Set("d3d11Ready", Napi::Boolean::New(env, d3d11Ready));
  root.Set("d3d11FeatureLevel", Napi::String::New(env, d3d11FeatureLevel));
  root.Set("adapters", adaptersArr);
  root.Set("displays", displaysArr);

  Napi::Object encodersObj = Napi::Object::New(env);
  Napi::Object decodersObj = Napi::Object::New(env);

  if (mfInit.started) {
    encodersObj.Set("h264", MftProbeToJs(env, ProbeHardwareMfts(MFT_CATEGORY_VIDEO_ENCODER, MFVideoFormat_H264, true)));
    encodersObj.Set("hevc", MftProbeToJs(env, ProbeHardwareMfts(MFT_CATEGORY_VIDEO_ENCODER, MFVideoFormat_HEVC, true)));
    encodersObj.Set("av1", MftProbeToJs(env, ProbeHardwareMfts(MFT_CATEGORY_VIDEO_ENCODER, kBlackStreamMFVideoFormatAV1, true)));
    encodersObj.Set("vp9", MftProbeToJs(env, ProbeHardwareMfts(MFT_CATEGORY_VIDEO_ENCODER, MFVideoFormat_VP9, true)));

    decodersObj.Set("h264", MftProbeToJs(env, ProbeHardwareMfts(MFT_CATEGORY_VIDEO_DECODER, MFVideoFormat_H264, false)));
    decodersObj.Set("hevc", MftProbeToJs(env, ProbeHardwareMfts(MFT_CATEGORY_VIDEO_DECODER, MFVideoFormat_HEVC, false)));
    decodersObj.Set("av1", MftProbeToJs(env, ProbeHardwareMfts(MFT_CATEGORY_VIDEO_DECODER, kBlackStreamMFVideoFormatAV1, false)));
    decodersObj.Set("vp9", MftProbeToJs(env, ProbeHardwareMfts(MFT_CATEGORY_VIDEO_DECODER, MFVideoFormat_VP9, false)));
  }

  root.Set("hardwareEncoders", encodersObj);
  root.Set("hardwareDecoders", decodersObj);
  return root;
}

Napi::Value GetModuleInfo(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();
  Napi::Object obj = Napi::Object::New(env);
  obj.Set("name", Napi::String::New(env, "blackstream_video_accel"));
  obj.Set("platform", Napi::String::New(env, "win32"));
  Napi::Array apis = Napi::Array::New(env, 3);
  apis.Set(0u, Napi::String::New(env, "DXGI"));
  apis.Set(1u, Napi::String::New(env, "D3D11"));
  apis.Set(2u, Napi::String::New(env, "MediaFoundation"));
  obj.Set("apis", apis);
  return obj;
}

Napi::Object Init(Napi::Env env, Napi::Object exports) {
  exports.Set("probeHardwareVideoCapabilities", Napi::Function::New(env, ProbeHardwareVideoCapabilities));
  exports.Set("getModuleInfo", Napi::Function::New(env, GetModuleInfo));
  return exports;
}

}  // namespace

NODE_API_MODULE(blackstream_video_accel, Init)
