#include <napi.h>

namespace {

Napi::Value GetCapabilities(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();
  Napi::Object result = Napi::Object::New(env);
  result.Set("supported", Napi::Boolean::New(env, false));
  result.Set("nativeLoaded", Napi::Boolean::New(env, false));
  result.Set("platform", Napi::String::New(env, "non-win32"));
  result.Set("osBuild", Napi::Number::New(env, 0));
  result.Set("minBuildRequired", Napi::Number::New(env, 19041));
  result.Set("sampleRate", Napi::Number::New(env, 48000));
  result.Set("channels", Napi::Number::New(env, 2));
  result.Set(
      "reason",
      Napi::String::New(
          env,
          "WASAPI Process Loopback é suportado exclusivamente no Windows 10 (2004+) e Windows 11."));
  return result;
}

Napi::Value ReturnNull(const Napi::CallbackInfo& info) {
  return info.Env().Null();
}

Napi::Value ReturnEmptyArray(const Napi::CallbackInfo& info) {
  return Napi::Array::New(info.Env());
}

Napi::Value ThrowUnsupported(const Napi::CallbackInfo& info) {
  Napi::Error::New(
      info.Env(),
      "WASAPI Process Loopback só pode ser executado no Windows.")
      .ThrowAsJavaScriptException();
  return info.Env().Null();
}

Napi::Value ReturnFalse(const Napi::CallbackInfo& info) {
  return Napi::Boolean::New(info.Env(), false);
}

Napi::Object Init(Napi::Env env, Napi::Object exports) {
  exports.Set("getCapabilities", Napi::Function::New(env, GetCapabilities));
  exports.Set("resolveWindowProcess", Napi::Function::New(env, ReturnNull));
  exports.Set("listAudioSessions", Napi::Function::New(env, ReturnEmptyArray));
  exports.Set("startProcessCapture", Napi::Function::New(env, ThrowUnsupported));
  exports.Set("stopProcessCapture", Napi::Function::New(env, ReturnFalse));
  exports.Set("stopAllCaptures", Napi::Function::New(env, ReturnFalse));
  return exports;
}

} // namespace

NODE_API_MODULE(blackstream_wasapi_loopback, Init)
