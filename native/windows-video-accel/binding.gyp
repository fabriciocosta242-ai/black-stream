{
  "targets": [
    {
      "target_name": "blackstream_video_accel",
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
        "_WIN32_WINNT=0x0A00"
      ],
      "conditions": [
        [
          "OS=='win'",
          {
            "sources": ["src/addon.cpp"],
            "libraries": [
              "-ldxgi.lib",
              "-ld3d11.lib",
              "-lmfplat.lib",
              "-lmfuuid.lib",
              "-lole32.lib",
              "-luser32.lib"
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
