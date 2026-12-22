cmake_minimum_required(VERSION 3.20)

# Ensure compatibility with CMake 4.x (e.g., 4.3.1) when configuring legacy submodules (usrsctp, libsrtp)
set(CMAKE_POLICY_VERSION_MINIMUM 3.5 CACHE STRING "Minimum policy version for legacy third-party submodules")

# Enforce CMP0091 BEFORE project() so CMAKE_MSVC_RUNTIME_LIBRARY propagates cleanly
# to libdatachannel, libjuice, libsrtp, usrsctp, opus, and black_engine_webrtc.
if(POLICY CMP0091)
  cmake_policy(SET CMP0091 NEW)
  set(CMAKE_POLICY_DEFAULT_CMP0091 NEW)
endif()

option(BLACK_ENGINE_MSVC_STATIC_RT "Link MSVC static runtime (/MT) for vcpkg x64-windows-static OpenSSL compatibility" OFF)
# MSVC is not yet defined on a fresh configure before project().
# Set the CRT before compiler detection, for all source-built dependencies.
if(BLACK_ENGINE_MSVC_STATIC_RT)
  set(CMAKE_MSVC_RUNTIME_LIBRARY "MultiThreaded$<$<CONFIG:Debug>:Debug>" CACHE STRING "MSVC static CRT (/MT)" FORCE)
else()
  set(CMAKE_MSVC_RUNTIME_LIBRARY "MultiThreaded$<$<CONFIG:Debug>:Debug>DLL" CACHE STRING "MSVC dynamic CRT (/MD)" FORCE)
endif()

project(black_engine_webrtc VERSION 1.0.8 LANGUAGES C CXX)

if(NOT WIN32)
  message(FATAL_ERROR "black_engine_webrtc is a Windows x64 native WebRTC helper process.")
endif()

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

# Force static libraries for zero-DLL deployment alongside black_engine_webrtc.exe
set(BUILD_SHARED_LIBS OFF CACHE BOOL "Link libdatachannel and Opus statically for zero-DLL deployment" FORCE)

# Configurable TLS backend: "openssl" (recommended for Chromium/Edge/Firefox/Safari DTLS) or "mbedtls" (fallback)
set(BLACK_ENGINE_TLS_BACKEND "openssl" CACHE STRING "TLS backend for libdatachannel DTLS/SRTP (openssl or mbedtls)")
set_property(CACHE BLACK_ENGINE_TLS_BACKEND PROPERTY STRINGS "openssl" "mbedtls")
string(TOLOWER "${BLACK_ENGINE_TLS_BACKEND}" BLACK_ENGINE_TLS_BACKEND_LOWER)

set(BLACK_ENGINE_OPENSSL_ROOT "" CACHE PATH "Optional OpenSSL install prefix (e.g. vcpkg x64-windows-static)")
set(BLACK_ENGINE_LIBDATACHANNEL_SOURCE_DIR "" CACHE PATH "Optional pre-fetched libdatachannel source directory")
set(BLACK_ENGINE_MBEDTLS_SOURCE_DIR "" CACHE PATH "Optional pre-fetched MbedTLS source directory")
set(BLACK_ENGINE_MBEDTLS_INSTALL_DIR "${CMAKE_CURRENT_SOURCE_DIR}/third_party/mbedtls-install" CACHE PATH "Precompiled MbedTLS v3.6.2 install prefix")
set(BLACK_ENGINE_OPUS_SOURCE_DIR "" CACHE PATH "Optional pre-fetched libopus v1.5.2 source directory")
set(LIBDATACHANNEL_ROOT "" CACHE PATH "Optional pre-installed libdatachannel prefix")
option(BLACK_ENGINE_ENABLE_OPUS "Compile libopus v1.5.2 for native synchronized WASAPI Opus audio track" ON)

set(USE_GNUTLS OFF CACHE BOOL "Disable GnuTLS" FORCE)
set(USE_NICE OFF CACHE BOOL "Use built-in libjuice ICE stack" FORCE)
set(NO_WEBSOCKET ON CACHE BOOL "Disable unused WebSocket server/client" FORCE)
set(NO_EXAMPLES ON CACHE BOOL "Skip libdatachannel examples" FORCE)
set(NO_TESTS ON CACHE BOOL "Skip libdatachannel unit tests" FORCE)
set(NO_MEDIA OFF CACHE BOOL "Enable RTP/RTCP media packetizers and SRTP" FORCE)
set(ENABLE_MEDIA ON CACHE BOOL "Enable RTP/RTCP media support" FORCE)
set(PREFER_SYSTEM_LIB OFF CACHE BOOL "Use bundled free submodules" FORCE)
set(ENABLE_TESTING OFF CACHE BOOL "Disable MbedTLS tests" FORCE)
set(ENABLE_PROGRAMS OFF CACHE BOOL "Disable MbedTLS CLI programs" FORCE)

include(FetchContent)

set(BLACK_ENGINE_TLS_LIBS "")
set(BLACK_ENGINE_TLS_DEFS "")

if(BLACK_ENGINE_TLS_BACKEND_LOWER STREQUAL "openssl")
  message(STATUS "[black_engine_webrtc] TLS backend selected: OpenSSL (recommended for browser DTLS compatibility)")
  set(USE_MBEDTLS OFF CACHE BOOL "Disable MbedTLS when using OpenSSL" FORCE)
  set(OPENSSL_USE_STATIC_LIBS ON CACHE BOOL "Prefer static OpenSSL libraries" FORCE)
  if(BLACK_ENGINE_MSVC_STATIC_RT)
    set(OPENSSL_MSVC_STATIC_RT ON CACHE BOOL "Match OpenSSL static MSVC runtime (/MT)" FORCE)
  endif()
  if(BLACK_ENGINE_OPENSSL_ROOT AND EXISTS "${BLACK_ENGINE_OPENSSL_ROOT}")
    message(STATUS "[black_engine_webrtc] Using OpenSSL prefix: ${BLACK_ENGINE_OPENSSL_ROOT}")
    set(OPENSSL_ROOT_DIR "${BLACK_ENGINE_OPENSSL_ROOT}" CACHE PATH "OpenSSL root prefix" FORCE)
    list(PREPEND CMAKE_PREFIX_PATH "${BLACK_ENGINE_OPENSSL_ROOT}")
  endif()
  find_package(OpenSSL REQUIRED)
  message(STATUS "[black_engine_webrtc] Found OpenSSL ${OPENSSL_VERSION} (${OPENSSL_LIBRARIES})")
  list(APPEND BLACK_ENGINE_TLS_LIBS OpenSSL::SSL OpenSSL::Crypto crypt32 advapi32)
  list(APPEND BLACK_ENGINE_TLS_DEFS
    BLACK_ENGINE_TLS_OPENSSL=1
    BLACK_ENGINE_TLS_BACKEND_NAME="openssl"
  )
elseif(BLACK_ENGINE_TLS_BACKEND_LOWER STREQUAL "mbedtls")
  message(STATUS "[black_engine_webrtc] TLS backend selected: MbedTLS v3.6.2 (fallback)")
  set(USE_MBEDTLS ON CACHE BOOL "Use MbedTLS for DTLS/SRTP" FORCE)
  list(APPEND BLACK_ENGINE_TLS_DEFS
    BLACK_ENGINE_TLS_MBEDTLS=1
    BLACK_ENGINE_TLS_BACKEND_NAME="mbedtls"
  )
else()
  message(FATAL_ERROR "Unsupported BLACK_ENGINE_TLS_BACKEND='${BLACK_ENGINE_TLS_BACKEND}'. Use 'openssl' or 'mbedtls'.")
endif()

if(LIBDATACHANNEL_ROOT AND EXISTS "${LIBDATACHANNEL_ROOT}/lib/cmake/LibDataChannel")
  list(APPEND CMAKE_PREFIX_PATH "${LIBDATACHANNEL_ROOT}")
  find_package(LibDataChannel REQUIRED)
  set(BLACK_ENGINE_RTC_TARGET LibDataChannel::LibDataChannel)
else()
  if(BLACK_ENGINE_TLS_BACKEND_LOWER STREQUAL "mbedtls")
    # 1. MbedTLS v3.6.2 (Apache-2.0): prefer precompiled static install from third_party/mbedtls-install
    set(MBEDTLS_PREFIX "${BLACK_ENGINE_MBEDTLS_INSTALL_DIR}")
    if(EXISTS "${MBEDTLS_PREFIX}/lib/cmake/MbedTLS/MbedTLSConfig.cmake")
      message(STATUS "[black_engine_webrtc] Using precompiled MbedTLS v3.6.2 install: ${MBEDTLS_PREFIX}")
      list(PREPEND CMAKE_PREFIX_PATH "${MBEDTLS_PREFIX}")

      set(MbedTLS_INCLUDE_DIR "${MBEDTLS_PREFIX}/include" CACHE PATH "MbedTLS include dir" FORCE)
      set(MbedTLS_LIBRARY "${MBEDTLS_PREFIX}/lib/mbedtls.lib" CACHE FILEPATH "MbedTLS library" FORCE)
      set(MbedCrypto_LIBRARY "${MBEDTLS_PREFIX}/lib/mbedcrypto.lib" CACHE FILEPATH "MbedCrypto library" FORCE)
      set(MbedX509_LIBRARY "${MBEDTLS_PREFIX}/lib/mbedx509.lib" CACHE FILEPATH "MbedX509 library" FORCE)

      find_package(MbedTLS CONFIG REQUIRED)
    else()
      if(BLACK_ENGINE_MBEDTLS_SOURCE_DIR AND EXISTS "${BLACK_ENGINE_MBEDTLS_SOURCE_DIR}/CMakeLists.txt")
        message(STATUS "[black_engine_webrtc] Using local MbedTLS v3.6.2 source: ${BLACK_ENGINE_MBEDTLS_SOURCE_DIR}")
        set(FETCHCONTENT_SOURCE_DIR_MBEDTLS "${BLACK_ENGINE_MBEDTLS_SOURCE_DIR}" CACHE PATH "" FORCE)
      endif()
      FetchContent_Declare(
        mbedtls
        GIT_REPOSITORY https://github.com/Mbed-TLS/mbedtls.git
        GIT_TAG v3.6.2
        GIT_SHALLOW TRUE
        GIT_SUBMODULES_RECURSE TRUE
      )
      FetchContent_MakeAvailable(mbedtls)
    endif()
  endif()

  # 2. libdatachannel v0.24.7 (MPL-2.0) + free submodules (libjuice, libsrtp, usrsctp, plog)
  if(BLACK_ENGINE_LIBDATACHANNEL_SOURCE_DIR AND EXISTS "${BLACK_ENGINE_LIBDATACHANNEL_SOURCE_DIR}/CMakeLists.txt")
    message(STATUS "[black_engine_webrtc] Using local libdatachannel source: ${BLACK_ENGINE_LIBDATACHANNEL_SOURCE_DIR}")
    set(FETCHCONTENT_SOURCE_DIR_LIBDATACHANNEL "${BLACK_ENGINE_LIBDATACHANNEL_SOURCE_DIR}" CACHE PATH "" FORCE)
  endif()

  FetchContent_Declare(
    libdatachannel
    GIT_REPOSITORY https://github.com/paullouisageneau/libdatachannel.git
    GIT_TAG v0.24.7
    GIT_SHALLOW TRUE
    GIT_SUBMODULES_RECURSE TRUE
  )
  FetchContent_MakeAvailable(libdatachannel)

  if(TARGET LibDataChannel::LibDataChannelStatic)
    set(BLACK_ENGINE_RTC_TARGET LibDataChannel::LibDataChannelStatic)
  elseif(TARGET datachannel-static)
    set(BLACK_ENGINE_RTC_TARGET datachannel-static)
  elseif(TARGET LibDataChannel::LibDataChannel)
    set(BLACK_ENGINE_RTC_TARGET LibDataChannel::LibDataChannel)
  else()
    set(BLACK_ENGINE_RTC_TARGET datachannel)
  endif()
endif()

# 3. Optional free libopus v1.5.2 (BSD-3-Clause) for native synchronized WASAPI Opus audio track
set(BLACK_ENGINE_OPUS_TARGET "")
set(BLACK_ENGINE_OPUS_INCLUDE_DIR "")
set(BLACK_ENGINE_OPUS_DEFS "")

if(BLACK_ENGINE_ENABLE_OPUS)
  set(OPUS_BUILD_SHARED_LIBRARY OFF CACHE BOOL "Build static libopus" FORCE)
  set(OPUS_BUILD_TESTING OFF CACHE BOOL "Disable libopus tests" FORCE)
  set(OPUS_BUILD_PROGRAMS OFF CACHE BOOL "Disable libopus tools" FORCE)
  set(OPUS_INSTALL_PKG_CONFIG_MODULE OFF CACHE BOOL "Skip pkg-config install" FORCE)
  set(OPUS_INSTALL_CMAKE_CONFIG_MODULE OFF CACHE BOOL "Skip cmake config install" FORCE)
  if(BLACK_ENGINE_MSVC_STATIC_RT)
    set(OPUS_STATIC_RUNTIME ON CACHE BOOL "Match static MSVC runtime for libopus" FORCE)
  else()
    set(OPUS_STATIC_RUNTIME OFF CACHE BOOL "Match dynamic MSVC runtime for libopus" FORCE)
  endif()

  if(BLACK_ENGINE_OPUS_SOURCE_DIR AND EXISTS "${BLACK_ENGINE_OPUS_SOURCE_DIR}/CMakeLists.txt")
    message(STATUS "[black_engine_webrtc] Using local libopus v1.5.2 source: ${BLACK_ENGINE_OPUS_SOURCE_DIR}")
    set(FETCHCONTENT_SOURCE_DIR_OPUS "${BLACK_ENGINE_OPUS_SOURCE_DIR}" CACHE PATH "" FORCE)
  endif()

  FetchContent_Declare(
    opus
    GIT_REPOSITORY https://github.com/xiph/opus.git
    GIT_TAG v1.5.2
    GIT_SHALLOW TRUE
  )
  FetchContent_MakeAvailable(opus)

  if(TARGET Opus::opus)
    set(BLACK_ENGINE_OPUS_TARGET Opus::opus)
  elseif(TARGET opus)
    set(BLACK_ENGINE_OPUS_TARGET opus)
  endif()
  if(DEFINED opus_SOURCE_DIR AND EXISTS "${opus_SOURCE_DIR}/include")
    set(BLACK_ENGINE_OPUS_INCLUDE_DIR "${opus_SOURCE_DIR}/include")
  elseif(BLACK_ENGINE_OPUS_SOURCE_DIR AND EXISTS "${BLACK_ENGINE_OPUS_SOURCE_DIR}/include")
    set(BLACK_ENGINE_OPUS_INCLUDE_DIR "${BLACK_ENGINE_OPUS_SOURCE_DIR}/include")
  endif()

  if(BLACK_ENGINE_OPUS_TARGET)
    message(STATUS "[black_engine_webrtc] Native Opus audio enabled (libopus v1.5.2, target=${BLACK_ENGINE_OPUS_TARGET})")
    list(APPEND BLACK_ENGINE_OPUS_DEFS
      BLACK_ENGINE_HAS_OPUS=1
      BLACK_ENGINE_OPUS_VERSION="1.5.2"
    )
  endif()
endif()

add_executable(black_engine_webrtc
  src/webrtc_helper_main.cpp
)

if(BLACK_ENGINE_OPUS_INCLUDE_DIR)
  target_include_directories(black_engine_webrtc PRIVATE "${BLACK_ENGINE_OPUS_INCLUDE_DIR}")
endif()

target_compile_definitions(black_engine_webrtc PRIVATE
  UNICODE
  _UNICODE
  NOMINMAX
  WIN32_LEAN_AND_MEAN
  BLACK_ENGINE_WEBRTC_VERSION="1.0.8"
  BLACK_ENGINE_LIBDATACHANNEL_VERSION="0.24.7"
  ${BLACK_ENGINE_TLS_DEFS}
  ${BLACK_ENGINE_OPUS_DEFS}
)

if(MSVC)
  # Also enforce the target property after dependency configuration. Imported
  # libraries are not rebuilt; their CRT must match their installation prefix.
  foreach(rt_target black_engine_webrtc datachannel datachannel-static juice juice-static srtp2 usrsctp opus)
    if(TARGET ${rt_target})
      get_target_property(rt_imported ${rt_target} IMPORTED)
      if(NOT rt_imported)
        set_property(TARGET ${rt_target} PROPERTY MSVC_RUNTIME_LIBRARY "${CMAKE_MSVC_RUNTIME_LIBRARY}")
      endif()
    endif()
  endforeach()
  target_compile_options(black_engine_webrtc PRIVATE
    /W3
    /EHsc
    /utf-8
    /O2
    /Zc:__cplusplus
  )
endif()

if(BLACK_ENGINE_TLS_BACKEND_LOWER STREQUAL "mbedtls" AND EXISTS "${BLACK_ENGINE_MBEDTLS_INSTALL_DIR}/lib")
  target_link_directories(black_engine_webrtc PRIVATE
    "${BLACK_ENGINE_MBEDTLS_INSTALL_DIR}/lib"
  )
endif()

target_link_libraries(black_engine_webrtc PRIVATE
  ${BLACK_ENGINE_RTC_TARGET}
  ${BLACK_ENGINE_TLS_LIBS}
  ${BLACK_ENGINE_OPUS_TARGET}
  bcrypt
  d3d11
  dxgi
  dwmapi
  mfplat
  mfuuid
  mf
  ole32
  user32
  runtimeobject
  ws2_32
  winmm
  avrt
  psapi
)

set_target_properties(black_engine_webrtc PROPERTIES
  RUNTIME_OUTPUT_DIRECTORY "${CMAKE_CURRENT_SOURCE_DIR}/bin"
  RUNTIME_OUTPUT_DIRECTORY_RELEASE "${CMAKE_CURRENT_SOURCE_DIR}/bin"
  RUNTIME_OUTPUT_DIRECTORY_RELWITHDEBINFO "${CMAKE_CURRENT_SOURCE_DIR}/bin"
  RUNTIME_OUTPUT_DIRECTORY_DEBUG "${CMAKE_CURRENT_SOURCE_DIR}/bin"
)

add_custom_command(TARGET black_engine_webrtc POST_BUILD
  COMMAND ${CMAKE_COMMAND} -E echo "Built black_engine_webrtc.exe (TLS=${BLACK_ENGINE_TLS_BACKEND_LOWER}, Opus=${BLACK_ENGINE_ENABLE_OPUS}) into ${CMAKE_CURRENT_SOURCE_DIR}/bin"
)
