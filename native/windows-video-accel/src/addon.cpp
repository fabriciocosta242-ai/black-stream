/**
 * BLACK STREAM Desktop — Native Windows DXGI / D3D11 / Media Foundation Video Probe (N-API)
 *
 * Independent, optional C++17 native module for Windows 10/11 (x64):
 *  - Enumerates ALL real physical GPUs via DXGI 1.1+/1.4 (adapter index, name, PCI vendor/device ID,
 *    adapter LUID, dedicated VRAM MB, live DXGI VRAM usage/budget via IDXGIAdapter3, software filtering).
 *  - Verifies real D3D11 hardware device creation & highest supported feature level PER adapter
 *    (so hybrid Intel iGPU + NVIDIA/AMD dGPU machines report accurate D3D11 capabilities for every GPU).
 *  - Maps physical display outputs & refresh rates to their exact owning DXGI adapter
 *    (enabling honest identification of which GPU is used for capture).
 *  - Queries Windows Media Foundation Hardware MFTs (MFTEnumEx + MFT_ENUM_FLAG_HARDWARE)
 *    for H.264, HEVC (H.265), AV1, and VP9 encoders and decoders, including vendor hints
 *    so BLACK STREAM knows with driver-level certainty which GPUs expose NVIDIA NVENC,
 *    AMD AMF/VCN, or Intel Quick Sync hardware encoders/decoders.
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
#include <cctype>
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

// Official Media Foundation GUID for VP9 video subtype (MFVideoFormat_VP90 / FOURCC 'VP90',
// {30395056-0000-0010-8000-00AA00389B71}) matching mfapi.h across Windows 10/11 SDK versions
// without relying on undeclared MFVideoFormat_VP9 or NTDDI_VERSION header gates.
static const GUID kBlackStreamMFVideoFormatVP90 = {
    0x30395056,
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

std::string ToLowerAscii(std::string value) {
  std::transform(value.begin(), value.end(), value.begin(), [](unsigned char c) {
    return static_cast<char>(std::tolower(c));
  });
  return value;
}

std::string InferMftVendorFromText(const std::string& friendlyName, const std::string& hardwareUrl) {
  const std::string lower = ToLowerAscii(friendlyName + " " + hardwareUrl);
  if (lower.find("nvidia") != std::string::npos ||
      lower.find("nvenc") != std::string::npos ||
      lower.find("ven_10de") != std::string::npos) {
    return "nvidia";
  }
  if (lower.find("amd") != std::string::npos ||
      lower.find("radeon") != std::string::npos ||
      lower.find("amf") != std::string::npos ||
      lower.find("ven_1002") != std::string::npos) {
    return "amd";
  }
  if (lower.find("intel") != std::string::npos ||
      lower.find("quick sync") != std::string::npos ||
      lower.find("quicksync") != std::string::npos ||
      lower.find("qsv") != std::string::npos ||
      lower.find("ven_8086") != std::string::npos) {
    return "intel";
  }
  return "unknown";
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

// MFT_ENUM_ADAPTER_LUID = {1d39518c-e220-4da8-a07f-ba172552d6b1}
static const GUID kBlackStreamMftEnumAdapterLuid = {
    0x1d39518c,
    0xe220,
    0x4da8,
    {0xa0, 0x7f, 0xba, 0x17, 0x25, 0x52, 0xd6, 0xb1},
};

struct MftProbeResult {
  bool available = false;
  uint32_t count = 0;
  std::vector<std::string> names;
  std::vector<std::string> vendors;
  bool luidScoped = false;
};

MftProbeResult CollectMftActivates(IMFActivate** activates, UINT32 count, bool luidScoped) {
  MftProbeResult result;
  result.luidScoped = luidScoped;
  if (!activates || count == 0) {
    if (activates) {
      CoTaskMemFree(activates);
    }
    return result;
  }

  result.available = true;
  result.count = count;

  for (UINT32 i = 0; i < count; ++i) {
    if (!activates[i]) continue;
    std::string friendlyUtf8;
    std::string urlUtf8;

    LPWSTR friendlyName = nullptr;
    UINT32 friendlyLen = 0;
    if (SUCCEEDED(activates[i]->GetAllocatedString(
            MFT_FRIENDLY_NAME_Attribute, &friendlyName, &friendlyLen)) &&
        friendlyName) {
      friendlyUtf8 = WideToUtf8(friendlyName);
      if (!friendlyUtf8.empty()) {
        result.names.push_back(friendlyUtf8);
      }
      CoTaskMemFree(friendlyName);
    }

    LPWSTR hwUrl = nullptr;
    UINT32 hwUrlLen = 0;
    if (SUCCEEDED(activates[i]->GetAllocatedString(
            MFT_ENUM_HARDWARE_URL_Attribute, &hwUrl, &hwUrlLen)) &&
        hwUrl) {
      urlUtf8 = WideToUtf8(hwUrl);
      CoTaskMemFree(hwUrl);
    }

    std::string vendor = InferMftVendorFromText(friendlyUtf8, urlUtf8);
    if (vendor != "unknown" &&
        std::find(result.vendors.begin(), result.vendors.end(), vendor) == result.vendors.end()) {
      result.vendors.push_back(std::move(vendor));
    }

    activates[i]->Release();
  }
  CoTaskMemFree(activates);
  return result;
}

MftProbeResult ProbeHardwareMftsForAdapterLuid(
    const GUID& category,
    const GUID& videoSubtype,
    bool isEncoder,
    const LUID& adapterLuid) {
  MftProbeResult result;
  if (adapterLuid.LowPart == 0 && adapterLuid.HighPart == 0) {
    return result;
  }
  HMODULE mfplat = GetModuleHandleW(L"mfplat.dll");
  if (!mfplat) {
    mfplat = LoadLibraryExW(L"mfplat.dll", nullptr, LOAD_LIBRARY_SEARCH_SYSTEM32);
  }
  if (!mfplat) return result;

  using MftEnum2Fn = HRESULT(STDAPICALLTYPE*)(
      GUID, UINT32, const MFT_REGISTER_TYPE_INFO*, const MFT_REGISTER_TYPE_INFO*,
      IMFAttributes*, IMFActivate***, UINT32*);
  auto pMFTEnum2 = reinterpret_cast<MftEnum2Fn>(GetProcAddress(mfplat, "MFTEnum2"));
  if (!pMFTEnum2) return result;

  ComPtr<IMFAttributes> enumAttrs;
  if (FAILED(MFCreateAttributes(&enumAttrs, 1)) || !enumAttrs) {
    return result;
  }
  const UINT64 luidVal =
      (static_cast<UINT64>(static_cast<uint32_t>(adapterLuid.HighPart)) << 32) |
      static_cast<UINT64>(adapterLuid.LowPart);
  enumAttrs->SetUINT64(kBlackStreamMftEnumAdapterLuid, luidVal);

  MFT_REGISTER_TYPE_INFO mediaType = {};
  mediaType.guidMajorType = MFMediaType_Video;
  mediaType.guidSubtype = videoSubtype;

  IMFActivate** activates = nullptr;
  UINT32 count = 0;
  const UINT32 flags =
      MFT_ENUM_FLAG_HARDWARE | MFT_ENUM_FLAG_ASYNCMFT | MFT_ENUM_FLAG_SYNCMFT | MFT_ENUM_FLAG_SORTANDFILTER;

  HRESULT hr = pMFTEnum2(
      category,
      flags,
      isEncoder ? nullptr : &mediaType,
      isEncoder ? &mediaType : nullptr,
      enumAttrs.Get(),
      &activates,
      &count);
  if (FAILED(hr)) {
    if (activates) CoTaskMemFree(activates);
    return result;
  }
  return CollectMftActivates(activates, count, true);
}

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
  return CollectMftActivates(activates, count, false);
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

  Napi::Array vendors = Napi::Array::New(env, probe.vendors.size());
  for (size_t i = 0; i < probe.vendors.size(); ++i) {
    vendors.Set(static_cast<uint32_t>(i), Napi::String::New(env, probe.vendors[i]));
  }
  obj.Set("vendors", vendors);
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
      const std::string adapterName = WideToUtf8(desc.Description);

      Napi::Object aObj = Napi::Object::New(env);
      aObj.Set("adapterIndex", Napi::Number::New(env, idx));
      aObj.Set("name", Napi::String::New(env, adapterName));
      aObj.Set("vendorId", Napi::Number::New(env, desc.VendorId));
      aObj.Set("deviceId", Napi::Number::New(env, desc.DeviceId));
      aObj.Set("luidHigh", Napi::Number::New(env, static_cast<double>(desc.AdapterLuid.HighPart)));
      aObj.Set("luidLow", Napi::Number::New(env, static_cast<double>(desc.AdapterLuid.LowPart)));
      aObj.Set("dedicatedVideoMemoryMb", Napi::Number::New(env, static_cast<double>(dedicatedMb)));
      aObj.Set("sharedSystemMemoryMb", Napi::Number::New(env, static_cast<double>(sharedMb)));
      aObj.Set("isSoftware", Napi::Boolean::New(env, isSoftware));

      // Query real local VRAM usage & budget via DXGI 1.4 IDXGIAdapter3 when supported
      ComPtr<IDXGIAdapter3> adapter3;
      if (!isSoftware && SUCCEEDED(adapter.As(&adapter3)) && adapter3) {
        DXGI_QUERY_VIDEO_MEMORY_INFO memInfo = {};
        if (SUCCEEDED(adapter3->QueryVideoMemoryInfo(
                0, DXGI_MEMORY_SEGMENT_GROUP_LOCAL, &memInfo))) {
          const uint64_t usageMb =
              static_cast<uint64_t>(memInfo.CurrentUsage) / (1024ULL * 1024ULL);
          const uint64_t budgetMb =
              static_cast<uint64_t>(memInfo.Budget) / (1024ULL * 1024ULL);
          aObj.Set("vramUsageMb", Napi::Number::New(env, static_cast<double>(usageMb)));
          aObj.Set("vramBudgetMb", Napi::Number::New(env, static_cast<double>(budgetMb)));
        }
      }

      // Verify D3D11 hardware device creation for EVERY non-software GPU adapter
      bool adapterD3d11Ready = false;
      std::string adapterFeatureLevel = "unknown";
      if (!isSoftware) {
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
          adapterD3d11Ready = true;
          adapterFeatureLevel = FeatureLevelToString(obtained);
          if (!d3d11Ready) {
            d3d11Ready = true;
            d3d11FeatureLevel = adapterFeatureLevel;
          }
        }
      }
      aObj.Set("d3d11Ready", Napi::Boolean::New(env, adapterD3d11Ready));
      if (adapterD3d11Ready) {
        aObj.Set("d3d11FeatureLevel", Napi::String::New(env, adapterFeatureLevel));
      }

      // Enumerate active physical outputs connected to THIS GPU adapter
      uint32_t attachedDisplayCount = 0;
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

        const bool attached = outDesc.AttachedToDesktop != FALSE;
        if (attached) {
          attachedDisplayCount++;
        }

        Napi::Object dObj = Napi::Object::New(env);
        dObj.Set("deviceName", Napi::String::New(env, WideToUtf8(outDesc.DeviceName)));
        dObj.Set("width", Napi::Number::New(env, width));
        dObj.Set("height", Napi::Number::New(env, height));
        dObj.Set("refreshRateHz", Napi::Number::New(env, refreshRateHz));
        dObj.Set("attachedToDesktop", Napi::Boolean::New(env, attached));
        dObj.Set("adapterIndex", Napi::Number::New(env, idx));
        dObj.Set("adapterName", Napi::String::New(env, adapterName));
        dObj.Set("adapterVendorId", Napi::Number::New(env, desc.VendorId));
        displaysArr.Set(displayOutIdx++, dObj);
      }

      aObj.Set("attachedDisplayCount", Napi::Number::New(env, attachedDisplayCount));
      if (!isSoftware && mfInit.started) {
        Napi::Object perAdapterEnc = Napi::Object::New(env);
        perAdapterEnc.Set(
            "h264",
            MftProbeToJs(
                env,
                ProbeHardwareMftsForAdapterLuid(
                    MFT_CATEGORY_VIDEO_ENCODER, MFVideoFormat_H264, true, desc.AdapterLuid)));
        perAdapterEnc.Set(
            "hevc",
            MftProbeToJs(
                env,
                ProbeHardwareMftsForAdapterLuid(
                    MFT_CATEGORY_VIDEO_ENCODER, MFVideoFormat_HEVC, true, desc.AdapterLuid)));
        perAdapterEnc.Set(
            "av1",
            MftProbeToJs(
                env,
                ProbeHardwareMftsForAdapterLuid(
                    MFT_CATEGORY_VIDEO_ENCODER, kBlackStreamMFVideoFormatAV1, true, desc.AdapterLuid)));
        perAdapterEnc.Set(
            "vp9",
            MftProbeToJs(
                env,
                ProbeHardwareMftsForAdapterLuid(
                    MFT_CATEGORY_VIDEO_ENCODER, kBlackStreamMFVideoFormatVP90, true, desc.AdapterLuid)));
        aObj.Set("luidHardwareEncoders", perAdapterEnc);
      }
      adaptersArr.Set(adapterOutIdx++, aObj);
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
    encodersObj.Set("vp9", MftProbeToJs(env, ProbeHardwareMfts(MFT_CATEGORY_VIDEO_ENCODER, kBlackStreamMFVideoFormatVP90, true)));

    decodersObj.Set("h264", MftProbeToJs(env, ProbeHardwareMfts(MFT_CATEGORY_VIDEO_DECODER, MFVideoFormat_H264, false)));
    decodersObj.Set("hevc", MftProbeToJs(env, ProbeHardwareMfts(MFT_CATEGORY_VIDEO_DECODER, MFVideoFormat_HEVC, false)));
    decodersObj.Set("av1", MftProbeToJs(env, ProbeHardwareMfts(MFT_CATEGORY_VIDEO_DECODER, kBlackStreamMFVideoFormatAV1, false)));
    decodersObj.Set("vp9", MftProbeToJs(env, ProbeHardwareMfts(MFT_CATEGORY_VIDEO_DECODER, kBlackStreamMFVideoFormatVP90, false)));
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
