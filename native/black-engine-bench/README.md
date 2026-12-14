# BLACK ENGINE NATIVE — Benchmark & Validador Experimental (Etapa 4 de 7)

Ferramenta CLI isolada em C++17 para validar fisicamente no Windows o pipeline nativo de vídeo (**WGC ágil / DXGI → D3D11 GPU BGRA→NV12 → Media Foundation H.264 HW → Packetização RTP RFC 6184 em loopback UDP**) visando **Full HD (1920×1080) a 60 FPS reais** com mínimo impacto nos jogos.

> **Isolamento:** Não altera o motor Chromium/WebRTC de produção, não injeta DLLs/hooks em jogos e nunca é carregado automaticamente pelo `electron/main.cjs` ou pelo bundle Web.

## Compilação no Windows (PowerShell)
Requer Visual Studio Build Tools (workload C++17 Desktop) + Windows 10/11 SDK (`ws2_32.lib`, `mf.lib`, `d3d11.lib`, `dxgi.lib`, `runtimeobject.lib` já incluídos no Windows SDK — zero dependências externas pagas):
```powershell
npm.cmd run native:bench:build
```

## Principais comandos da Etapa 4 (1080p @ 60 FPS)
```powershell
# Listar GPUs, monitores, encoders e HWNDs exatos das janelas (com o jogo aberto)
node scripts\runNativeBench.mjs --list

# Validar correção definitiva do WGC (callback ágil IAgileObject/FTM corrigindo 0x8000001C) em janela exclusiva
node scripts\runNativeBench.mjs --mode combined --api wgc-window --hwnd 0xSEU_HWND --wgc-mode event --resolution 1080p --fps 60 --bitrate 12 --duration 30 --validate-bitstream

# Comparar com fallback experimental de 2 ms preservado
node scripts\runNativeBench.mjs --mode combined --api wgc-window --hwnd 0xSEU_HWND --wgc-mode poll --resolution 1080p --fps 60 --bitrate 12 --duration 30 --validate-bitstream

# Validar transporte local RFC 6184 H.264 RTP em loopback UDP (90 kHz, STAP-A/FU-A, PLI a cada 5s)
node scripts\runNativeBench.mjs --mode rtp-loopback --api dxgi --resolution 1080p --fps 60 --bitrate 12 --duration 30 --test-pli-sec 5 --validate-bitstream
node scripts\runNativeBench.mjs --mode rtp-loopback --api wgc-window --hwnd 0xSEU_HWND --wgc-mode auto --resolution 1080p --fps 60 --bitrate 12 --duration 30 --test-pli-sec 5 --validate-bitstream

# Preset rápido da Etapa 4 (DXGI RTP + WGC ágil + WGC fallback 2 ms)
node scripts\runNativeBench.mjs --preset stage4 --duration 15
```
