{
  "targets": [
    {
      "target_name": "blackstream_video_accel",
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
                "LanguageStandard": "stdcpp17",
                "AdditionalOptions!": [
                  "-flto=thin",
                  "-flto",
                  "-fprofile-use",
                  "/std:c++20",
                  "/std:c++latest",
                  "/EHsc"
                ],
                "AdditionalOptions": ["/utf-8"]
              }
            }
          },
          {
            "cflags!": ["-fno-exceptions"],
            "cflags_cc!": ["-fno-exceptions"],
            "cflags_cc": ["-std=c++17"],
            "sources": ["src/stub_non_windows.cpp"]
          }
        ]
      ]
    }
  ]
}
