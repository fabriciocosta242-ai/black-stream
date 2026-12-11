# BLACK STREAM — Módulo Nativo WASAPI Process Loopback (Windows)

Módulo C++17 (N-API) responsável pela captura de áudio exclusiva por processo no **Desktop Windows** utilizando:

- `ActivateAudioInterfaceAsync(VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK)`
- `PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE`
- `IAudioSessionManager2` / `IAudioSessionEnumerator` / `IAudioMeterInformation`
- `GetWindowThreadProcessId` (com resolução de `CoreWindow` para aplicativos UWP hospedados em `ApplicationFrameHost.exe`)

## Requisitos no Windows

1. **Windows 10 versão 2004 (build 19041) ou superior**, ou **Windows 11**.
2. **Visual Studio Build Tools 2022** com o workload **Desenvolvimento para desktop com C++** e **Windows 10/11 SDK (>= 10.0.19041.0)**.
3. **Node.js 20+** e **Python 3** (utilizado pelo `node-gyp`).

## Como compilar no Windows

Na raiz do projeto BLACK STREAM:

```powershell
npm install
npm run desktop:build-audio-native
```

O script gera o binário nativo em:

```text
native/windows-wasapi-loopback/build/Release/blackstream_wasapi_loopback.node
```

## Limitações conhecidas do Windows

- **Janelas que compartilham o mesmo processo** (ex.: múltiplas janelas do Chrome, Edge, Firefox ou apps Electron): a API `VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK` opera por **PID / árvore de processos**, portanto o áudio de todas as guias/janelas pertencentes ao mesmo processo é incluído em conjunto.
- **Processos elevados (Administrador) ou protegidos (DRM/PPL):** o Windows pode retornar `E_ACCESSDENIED`; o BLACK STREAM exibe aviso explícito e **nunca** substitui silenciosamente por captura geral do sistema.
- **Microfone:** este módulo acessa exclusivamente `eRender` / `VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK` e nunca abre dispositivos `eCapture`.
