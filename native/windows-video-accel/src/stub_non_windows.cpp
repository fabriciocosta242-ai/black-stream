#include <napi.h>

namespace {

Napi::Value ProbeHardwareVideoCapabilities(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();
  Napi::Object root = Napi::Object::New(env);
  root.Set("supported", Napi::Boolean::New(env, false));
  root.Set("platform", Napi::String::New(env, "non-windows"));
  root.Set("reason", Napi::String::New(env, "DXGI/D3D11/MediaFoundation probe is Windows-only."));
  return root;
}

Napi::Value GetModuleInfo(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();
  Napi::Object obj = Napi::Object::New(env);
  obj.Set("name", Napi::String::New(env, "blackstream_video_accel"));
  obj.Set("platform", Napi::String::New(env, "non-windows"));
  return obj;
}

Napi::Object Init(Napi::Env env, Napi::Object exports) {
  exports.Set("probeHardwareVideoCapabilities", Napi::Function::New(env, ProbeHardwareVideoCapabilities));
  exports.Set("getModuleInfo", Napi::Function::New(env, GetModuleInfo));
  return exports;
}

}  // namespace

NODE_API_MODULE(blackstream_video_accel, Init)
