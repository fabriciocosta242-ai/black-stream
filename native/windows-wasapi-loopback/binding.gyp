{
  "targets": [
    {
      "target_name": "blackstream_wasapi_loopback",
      "cflags!": ["-fno-exceptions"],
      "cflags_cc!": ["-fno-exceptions"],
      "include_dirs": [
        "<!@(node -p \"require('node-addon-api').include\")"
      ],
      "defines": [
        "NAPI_CPP_EXCEPTIONS",
        "UNICODE",
        "_UNICODE",
        "NOMINMAX",
        "WIN32_LEAN_AND_MEAN",
        "_WIN32_WINNT=0x0A00",
        "NTDDI_VERSION=0x0A00000B"
      ],
      "conditions": [
        [
          "OS=='win'",
          {
            "sources": ["src/addon.cpp"],
            "libraries": [
              "-lole32.lib",
              "-lmmdevapi.lib",
              "-lavrt.lib",
              "-luser32.lib",
              "-lpsapi.lib",
              "-lversion.lib",
              "-lshlwapi.lib",
              "-lntdll.lib"
            ],
            "msvs_settings": {
              "VCCLCompilerTool": {
                "ExceptionHandling": 1,
                "AdditionalOptions": ["/std:c++17", "/utf-8", "/EHsc"]
              }
            }
          },
          {
            "sources": ["src/stub_non_windows.cpp"]
          }
        ]
      ]
    }
  ]
}
