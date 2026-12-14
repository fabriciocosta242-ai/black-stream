#!/usr/bin/env node
/**
 * BLACK STREAM 1.0.6 — Real Browser WebRTC Loopback & LAN Validation Harness (Etapa 5)
 *
 * Connects the standalone Windows x64 `black_engine_webrtc.exe` (libdatachannel C++)
 * directly to a REAL standard browser WebRTC viewer (Edge / Chrome / Mobile Web)
 * with ZERO custom browser plugins.
 *
 * Hardened Etapa 5 Fixes:
 *  - Bidirectional ICE candidate queueing: queues helper candidates until setRemoteDescription(offer) succeeds.
 *  - Strips leading "a=" prefix on ICE candidates so Chrome/Edge/Safari never reject them.
 *  - NEVER swallows addIceCandidate / setRemoteDescription errors silently; reports full sanitized diagnostics.
 *  - Confirms connectionState === 'connected' (DTLS + ICE) BEFORE starting the measurement duration countdown.
 *  - Supports synthetic, dxgi, and real wgc-window (--window / --hwnd) sources + 30/60/90/120 FPS modes.
 *  - Reports all 5 pipeline FPS stages: encodedFps, sentFps, receivedFps, decodedFps, presentedFps (rVFC).
 *
 * Security defaults:
 *  - Binds strictly to 127.0.0.1 unless `--lan` is explicitly provided.
 *  - Protects all signaling/report endpoints with an ephemeral per-run random token.
 *  - Uses safe textContent DOM rendering (zero innerHTML with untrusted data).
 *  - Never uses shell: true when launching processes (zero DEP0190).
 *
 * Usage:
 *   node scripts/runNativeWebRtcBrowserLoopback.mjs --duration 20 --source synthetic --launch-browser
 *   node scripts/runNativeWebRtcBrowserLoopback.mjs --duration 20 --source dxgi --launch-browser
 *   node scripts/runNativeWebRtcBrowserLoopback.mjs --duration 20 --source wgc-window --window msedge --launch-browser
 *   node scripts/runNativeWebRtcBrowserLoopback.mjs --duration 30 --source dxgi --lan
 */

import http from 'node:http';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const { LibDataChannelHelperBackend } = require('../electron/libdatachannelBackend.cjs');

export function buildBrowserLoopbackUrl({ host, port, token, durationSec }) {
  const safeHost = host === '0.0.0.0' ? '127.0.0.1' : host;
  const params = new URLSearchParams({
    token: String(token || ''),
    duration: String(Math.max(5, Math.trunc(Number(durationSec) || 20))),
  });
  return `http://${safeHost}:${port}/?${params.toString()}`;
}

export function getLanIpv4Addresses() {
  const ifaces = os.networkInterfaces();
  const ips = [];
  for (const entries of Object.values(ifaces)) {
    if (!Array.isArray(entries)) continue;
    for (const info of entries) {
      if (info && info.family === 'IPv4' && !info.internal) {
        ips.push(info.address);
      }
    }
  }
  return ips;
}

export function evaluateBrowserLoopbackMetrics(metrics, targetFps = 60, helperStats = null) {
  if (!metrics || typeof metrics !== 'object') {
    return {
      ok: false,
      verdict: 'FAILED',
      reasons: ['Métricas do navegador não foram recebidas (timeout ou aba fechada antes da conexão).'],
    };
  }
  const reasons = [];
  const dtlsOk = metrics.connectionState === 'connected';
  const iceOk = metrics.iceConnectionState === 'connected' || metrics.iceConnectionState === 'completed';
  const width = Number(metrics.receivedWidth || 0);
  const height = Number(metrics.receivedHeight || 0);
  const receivedFps = Number(metrics.receivedFps || 0);
  const decodedFps = Number(metrics.decodedFps || 0);
  const presentedFps = Number(metrics.presentedFps || 0);
  const freezeCount = Number(metrics.freezeCount || 0);

  if (metrics.connectTimedOut) {
    reasons.push(`Timeout aguardando DTLS/ICE conectar (connectionState=${metrics.connectionState}, ice=${metrics.iceConnectionState})`);
  }
  if (!dtlsOk) reasons.push(`connectionState=${metrics.connectionState || 'unknown'} (esperado connected)`);
  if (!iceOk) reasons.push(`iceConnectionState=${metrics.iceConnectionState || 'unknown'}`);
  if (width < 1280 || height < 720) reasons.push(`Resolução recebida inesperada (${width}x${height})`);
  if (decodedFps < targetFps * 0.8) reasons.push(`decodedFps=${decodedFps.toFixed(2)} abaixo do alvo (${targetFps})`);
  if (presentedFps < targetFps * 0.75) reasons.push(`presentedFps=${presentedFps.toFixed(2)} abaixo do alvo (${targetFps})`);
  if (freezeCount > 3) reasons.push(`freezeCount=${freezeCount} elevado`);

  const helperPeer = Array.isArray(helperStats?.peers) && helperStats.peers.length > 0
    ? helperStats.peers[0]
    : null;
  const elapsedSec = Math.max(0.001, Number(helperStats?.elapsedSec || 0));
  const encodedFps = Number(helperStats?.encodedFps || 0);
  const sentFps = helperPeer && elapsedSec > 0 ? Number(helperPeer.framesSent || 0) / elapsedSec : 0;
  const requestedBitrateMbps = Number(helperStats?.requestedBitrateMbps || 0);
  const encodedBitrateMbps = Number(helperStats?.encodedBitrateMbps || 0);
  const browserBitrateMbps = Number(metrics.bitrateMbps || 0);
  const bitrateDeviationPct =
    requestedBitrateMbps > 0 && encodedBitrateMbps > 0
      ? ((encodedBitrateMbps - requestedBitrateMbps) / requestedBitrateMbps) * 100
      : 0;

  return {
    ok: reasons.length === 0,
    verdict: reasons.length === 0 ? 'PASSED' : 'FAILED',
    reasons,
    summary: {
      connectionState: metrics.connectionState || 'unknown',
      iceConnectionState: metrics.iceConnectionState || 'unknown',
      iceRouteType: metrics.iceRouteType || 'unknown',
      tlsBackend: helperStats?.tlsBackend || 'unknown',
      tlsLibraryVersion: helperStats?.tlsLibraryVersion || 'unknown',
      handshakeMs: Number(metrics.handshakeMs || 0),
      resolution: `${width}x${height}`,
      encodedFps,
      sentFps,
      receivedFps,
      decodedFps,
      presentedFps,
      rtpPacketsSent: helperPeer ? Number(helperPeer.rtpPacketsSent || 0) : 0,
      rtpBytesSent: helperPeer ? Number(helperPeer.rtpBytesSent || 0) : 0,
      zeroPacketFrames: helperPeer ? Number(helperPeer.zeroPacketFrames || 0) : 0,
      requestedBitrateMbps,
      encodedBitrateMbps,
      bitrateMbps: browserBitrateMbps,
      bitrateDeviationPct,
      jitterMs: Number(metrics.jitterMs || 0),
      rttMs: Number(metrics.rttMs || 0),
      packetLossPercent: Number(metrics.packetLossPercent || 0),
      freezeCount,
      decoderImplementation: metrics.decoderImplementation || 'unknown',
      audioActive: Boolean(helperStats?.audioActive || Number(metrics.audioPacketsReceived || 0) > 0),
      audioPacketsReceived: Number(metrics.audioPacketsReceived || 0),
      audioBitrateKbps: Number(metrics.audioBitrateKbps || 0),
      audioJitterMs: Number(metrics.audioJitterMs || 0),
      remoteCandidatesReceived: Number(metrics.remoteCandidatesReceived || 0),
      remoteCandidatesAdded: Number(metrics.remoteCandidatesAdded || 0),
      remoteCandidatesFailed: Number(metrics.remoteCandidatesFailed || 0),
      localMdnsCandidates: Number(metrics.localMdnsCandidates || 0),
      signalingErrorCount: Array.isArray(metrics.signalingErrors) ? metrics.signalingErrors.length : 0,
    },
  };
}

export function buildBrowserViewerHtml({ token, durationSec, connectTimeoutSec = 15 }) {
  const safeToken = JSON.stringify(String(token || ''));
  const safeDuration = Math.max(5, Math.trunc(Number(durationSec) || 20));
  const safeConnectTimeoutSec = Math.max(5, Math.trunc(Number(connectTimeoutSec) || 15));
  return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>BLACK STREAM 1.0.6 — Validador WebRTC Nativo (libdatachannel)</title>
  <style>
    body { margin: 0; font-family: system-ui, -apple-system, sans-serif; background: #0a0b0f; color: #f1f5f9; }
    .wrap { max-width: 1120px; margin: 0 auto; padding: 16px; }
    header { display: flex; justify-content: space-between; align-items: center; margin-bottom: 12px; gap: 12px; }
    h1 { font-size: 18px; margin: 0; letter-spacing: 0.04em; }
    #status { font-size: 13px; color: #94a3b8; }
    video { width: 100%; max-height: 58vh; background: #000; border: 1px solid #1e293b; border-radius: 10px; }
    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(175px, 1fr)); gap: 10px; margin-top: 12px; }
    .card { background: #11141c; border: 1px solid #1f2937; border-radius: 8px; padding: 10px; }
    .label { font-size: 11px; color: #94a3b8; text-transform: uppercase; }
    .val { font-size: 18px; font-weight: 600; margin-top: 4px; color: #e2e8f0; }
    .note { margin-top: 10px; font-size: 12px; color: #f59e0b; }
    #diagBox { margin-top: 10px; padding: 10px; background: #0f172a; border: 1px solid #1e293b; border-radius: 8px; font-family: ui-monospace, monospace; font-size: 11px; color: #cbd5e1; white-space: pre-wrap; max-height: 120px; overflow-y: auto; }
  </style>
</head>
<body>
  <div class="wrap">
    <header>
      <h1>BLACK STREAM 1.0.6 — Receptor WebRTC Padrão (Etapa 5)</h1>
      <div id="status">Iniciando conexão WebRTC real (aguardando DTLS + ICE)...</div>
    </header>
    <video id="remoteVideo" autoplay muted playsinline></video>
    <div class="grid" id="metricsGrid"></div>
    <div class="note">BLACK ENGINE NATIVE (libdatachannel H.264 + Opus). Áudio ativado quando fornecido pela sessão Desktop/WASAPI.</div>
    <div id="diagBox">Aguardando eventos de sinalização...</div>
  </div>
  <script>
    (function () {
      const TOKEN = ${safeToken};
      const DURATION_SEC = ${safeDuration};
      const CONNECT_TIMEOUT_MS = ${safeConnectTimeoutSec * 1000};
      const PEER_ID = 'browser-' + Math.random().toString(36).slice(2, 10);
      const statusEl = document.getElementById('status');
      const videoEl = document.getElementById('remoteVideo');
      const gridEl = document.getElementById('metricsGrid');
      const diagBoxEl = document.getElementById('diagBox');

      const cardMap = new Map();
      const fields = [
        ['connectionState', 'DTLS/PC'],
        ['iceConnectionState', 'ICE'],
        ['iceRouteType', 'Rota ICE'],
        ['resolution', 'Resolução'],
        ['receivedFps', 'FPS Recebido'],
        ['decodedFps', 'FPS Decodificado'],
        ['presentedFps', 'FPS Apresentado (rVFC)'],
        ['bitrateMbps', 'Bitrate (Mbps)'],
        ['jitterMs', 'Jitter (ms)'],
        ['rttMs', 'RTT (ms)'],
        ['packetLossPercent', 'Perda (%)'],
        ['freezeCount', 'Freezes'],
        ['decoderImplementation', 'Decodificador'],
      ];
      for (const [key, label] of fields) {
        const card = document.createElement('div');
        card.className = 'card';
        const l = document.createElement('div');
        l.className = 'label';
        l.textContent = label;
        const v = document.createElement('div');
        v.className = 'val';
        v.textContent = '—';
        card.appendChild(l);
        card.appendChild(v);
        gridEl.appendChild(card);
        cardMap.set(key, v);
      }

      const stateTimeline = [];
      const signalingErrors = [];
      const pendingRemoteCandidates = [];
      let remoteDescriptionSet = false;
      let remoteCandidatesReceived = 0;
      let remoteCandidatesQueued = 0;
      let remoteCandidatesAdded = 0;
      let remoteCandidatesFailed = 0;
      let localCandidatesSent = 0;
      let localMdnsCandidates = 0;

      function normalizeCandidateString(raw) {
        if (typeof raw !== 'string') return '';
        let s = raw.trim();
        if (s.startsWith('a=')) s = s.slice(2).trim();
        return s;
      }

      function appendDiag(msg) {
        const line = '[' + new Date().toISOString().slice(11, 23) + '] ' + msg;
        stateTimeline.push(line);
        if (stateTimeline.length > 40) stateTimeline.shift();
        diagBoxEl.textContent = stateTimeline.join('\\n');
      }

      function recordSignalingError(stage, err) {
        const text = stage + ': ' + (err && err.message ? err.message : String(err));
        signalingErrors.push(text);
        if (signalingErrors.length > 30) signalingErrors.shift();
        appendDiag('ERROR ' + text);
      }

      function setStatus(text) { statusEl.textContent = text; }
      function renderMetrics(m) {
        const display = {
          ...m,
          resolution: (m.receivedWidth || 0) + 'x' + (m.receivedHeight || 0),
          receivedFps: Number(m.receivedFps || 0).toFixed(2),
          decodedFps: Number(m.decodedFps || 0).toFixed(2),
          presentedFps: Number(m.presentedFps || 0).toFixed(2),
          bitrateMbps: Number(m.bitrateMbps || 0).toFixed(2),
          jitterMs: Number(m.jitterMs || 0).toFixed(2),
          rttMs: Number(m.rttMs || 0).toFixed(2),
          packetLossPercent: Number(m.packetLossPercent || 0).toFixed(3),
        };
        for (const [k, el] of cardMap.entries()) {
          el.textContent = display[k] !== undefined && display[k] !== null ? String(display[k]) : '—';
        }
      }

      const pc = new RTCPeerConnection({ iceServers: [] });
      let rvfcFirstTs = null;
      let rvfcLastTs = null;
      let rvfcCount = 0;

      function onVideoFrame(now) {
        if (rvfcFirstTs === null) rvfcFirstTs = now;
        rvfcLastTs = now;
        rvfcCount++;
        if (typeof videoEl.requestVideoFrameCallback === 'function') {
          videoEl.requestVideoFrameCallback(onVideoFrame);
        }
      }

      pc.onconnectionstatechange = () => {
        appendDiag('connectionState -> ' + pc.connectionState);
      };
      pc.oniceconnectionstatechange = () => {
        appendDiag('iceConnectionState -> ' + pc.iceConnectionState);
      };
      pc.onicegatheringstatechange = () => {
        appendDiag('iceGatheringState -> ' + pc.iceGatheringState);
      };

      pc.ontrack = (ev) => {
        appendDiag('ontrack: kind=' + (ev.track ? ev.track.kind : 'unknown'));
        const stream = (ev.streams && ev.streams[0]) ? ev.streams[0] : new MediaStream([ev.track]);
        videoEl.srcObject = stream;
        videoEl.play().catch((err) => recordSignalingError('video.play', err));
        if (typeof videoEl.requestVideoFrameCallback === 'function') {
          videoEl.requestVideoFrameCallback(onVideoFrame);
        }
      };

      async function postJson(url, body) {
        const res = await fetch(url + '?token=' + encodeURIComponent(TOKEN), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        });
        if (!res.ok) {
          throw new Error('HTTP ' + res.status + ' on ' + url);
        }
      }

      pc.onicecandidate = (ev) => {
        if (ev.candidate && ev.candidate.candidate) {
          const jsonCand = ev.candidate.toJSON();
          jsonCand.candidate = normalizeCandidateString(jsonCand.candidate);
          if (!jsonCand.candidate) return;
          localCandidatesSent++;
          if (/\\.local(?:\\s|$)/i.test(jsonCand.candidate)) {
            localMdnsCandidates++;
            appendDiag('local candidate is mDNS (.local); helper IPv4 host + prflx will be used');
          }
          postJson('/api/signal', {
            kind: 'ice-candidate',
            fromPeerId: PEER_ID,
            fromRole: 'viewer',
            candidate: jsonCand,
          }).catch((err) => recordSignalingError('post local_candidate', err));
        }
      };

      async function applyRemoteCandidateNow(rawCand) {
        const norm = normalizeCandidateString(rawCand && rawCand.candidate ? rawCand.candidate : '');
        if (!norm) return;
        const init = {
          candidate: norm,
          sdpMid: (rawCand && rawCand.sdpMid) ? String(rawCand.sdpMid) : '0',
          sdpMLineIndex: (rawCand && typeof rawCand.sdpMLineIndex === 'number') ? rawCand.sdpMLineIndex : 0,
        };
        try {
          await pc.addIceCandidate(new RTCIceCandidate(init));
          remoteCandidatesAdded++;
        } catch (err) {
          remoteCandidatesFailed++;
          recordSignalingError('addIceCandidate', err);
        }
      }

      async function flushPendingRemoteCandidates() {
        while (pendingRemoteCandidates.length > 0) {
          const nextCand = pendingRemoteCandidates.shift();
          await applyRemoteCandidateNow(nextCand);
        }
      }

      let signalCursor = 0;
      let stopped = false;

      async function pollSignals() {
        while (!stopped) {
          try {
            const res = await fetch('/api/poll?token=' + encodeURIComponent(TOKEN) + '&peerId=' + encodeURIComponent(PEER_ID) + '&since=' + signalCursor);
            if (res.ok) {
              const data = await res.json();
              const events = Array.isArray(data.events) ? data.events : [];
              for (const env of events) {
                signalCursor = Math.max(signalCursor, Number(env._seq || 0) + 1);
                if (env.kind === 'offer' && env.sdp) {
                  try {
                    appendDiag('received SDP offer (' + String(env.sdp.sdp || '').length + ' bytes)');
                    await pc.setRemoteDescription(new RTCSessionDescription(env.sdp));
                    remoteDescriptionSet = true;
                    appendDiag('setRemoteDescription(offer) OK; flushing ' + pendingRemoteCandidates.length + ' queued ICE candidates');
                    await flushPendingRemoteCandidates();
                    const answer = await pc.createAnswer();
                    await pc.setLocalDescription(answer);
                    appendDiag('setLocalDescription(answer) OK');
                    await postJson('/api/signal', {
                      kind: 'answer',
                      fromPeerId: PEER_ID,
                      fromRole: 'viewer',
                      sdp: { type: answer.type, sdp: answer.sdp },
                    });
                  } catch (err) {
                    recordSignalingError('offer/answer handshake', err);
                  }
                } else if (env.kind === 'ice-candidate' && env.candidate) {
                  remoteCandidatesReceived++;
                  if (!remoteDescriptionSet) {
                    pendingRemoteCandidates.push(env.candidate);
                    remoteCandidatesQueued++;
                  } else {
                    await applyRemoteCandidateNow(env.candidate);
                  }
                }
              }
            }
          } catch (err) {
            recordSignalingError('pollSignals', err);
          }
          await new Promise((r) => setTimeout(r, 80));
        }
      }

      let prevBytes = 0;
      let prevFramesReceived = 0;
      let prevFramesDecoded = 0;
      let prevSampleTs = performance.now();
      let firstSampleTs = null;
      let totalFramesReceivedStart = null;
      let totalFramesDecodedStart = null;
      let totalBytesStart = null;
      let handshakeMs = 0;
      let connectTimedOut = false;

      async function collectStats(isFinal) {
        const report = await pc.getStats();
        let inbound = null;
        let inboundAudio = null;
        let activePair = null;
        const candidates = new Map();
        report.forEach((stat) => {
          if (stat.type === 'inbound-rtp' && stat.kind === 'video') inbound = stat;
          if (stat.type === 'inbound-rtp' && stat.kind === 'audio') inboundAudio = stat;
          if (stat.type === 'candidate-pair' && (stat.selected || stat.state === 'succeeded')) activePair = stat;
          if (stat.type === 'local-candidate' || stat.type === 'remote-candidate') candidates.set(stat.id, stat);
        });

        const now = performance.now();
        const dtSec = Math.max(0.001, (now - prevSampleTs) / 1000);
        const bytes = inbound ? Number(inbound.bytesReceived || 0) : 0;
        const fRecv = inbound ? Number(inbound.framesReceived || 0) : 0;
        const fDec = inbound ? Number(inbound.framesDecoded || 0) : 0;

        if (inbound && firstSampleTs === null && fDec > 0) {
          firstSampleTs = now;
          totalFramesReceivedStart = fRecv;
          totalFramesDecodedStart = fDec;
          totalBytesStart = bytes;
        }

        const useTotal = isFinal && firstSampleTs !== null && (now - firstSampleTs) > 1500;
        const spanSec = useTotal ? (now - firstSampleTs) / 1000 : dtSec;
        const deltaBytes = useTotal ? (bytes - totalBytesStart) : (bytes - prevBytes);
        const deltaRecv = useTotal ? (fRecv - totalFramesReceivedStart) : (fRecv - prevFramesReceived);
        const deltaDec = useTotal ? (fDec - totalFramesDecodedStart) : (fDec - prevFramesDecoded);

        prevBytes = bytes;
        prevFramesReceived = fRecv;
        prevFramesDecoded = fDec;
        prevSampleTs = now;

        const rvfcSpanSec = (rvfcFirstTs !== null && rvfcLastTs !== null && rvfcLastTs > rvfcFirstTs)
          ? (rvfcLastTs - rvfcFirstTs) / 1000
          : 0;
        const presentedFps = rvfcSpanSec > 0.5 ? (rvfcCount / rvfcSpanSec) : 0;

        const packetsRecv = inbound ? Number(inbound.packetsReceived || 0) : 0;
        const packetsLost = inbound ? Number(inbound.packetsLost || 0) : 0;
        const packetLossPercent = (packetsRecv + packetsLost) > 0 ? (packetsLost * 100) / (packetsRecv + packetsLost) : 0;

        let iceRouteType = 'unknown';
        if (activePair) {
          const lc = candidates.get(activePair.localCandidateId);
          const rc = candidates.get(activePair.remoteCandidateId);
          const types = [lc && lc.candidateType, rc && rc.candidateType];
          if (types.includes('relay')) iceRouteType = 'relay-turn';
          else if (types.includes('srflx')) iceRouteType = 'srflx-stun';
          else if (types.includes('prflx')) iceRouteType = 'prflx';
          else if (types.includes('host')) iceRouteType = 'direct-host';
        }

        const snapshot = {
          peerId: PEER_ID,
          userAgent: navigator.userAgent,
          connectionState: pc.connectionState,
          iceConnectionState: pc.iceConnectionState,
          iceRouteType,
          handshakeMs,
          connectTimedOut,
          receivedWidth: inbound ? Number(inbound.frameWidth || videoEl.videoWidth || 0) : (videoEl.videoWidth || 0),
          receivedHeight: inbound ? Number(inbound.frameHeight || videoEl.videoHeight || 0) : (videoEl.videoHeight || 0),
          receivedFps: deltaRecv / spanSec,
          decodedFps: deltaDec / spanSec,
          presentedFps,
          bitrateMbps: (deltaBytes * 8) / (spanSec * 1000000),
          jitterMs: inbound ? Number(inbound.jitter || 0) * 1000 : 0,
          rttMs: activePair && activePair.currentRoundTripTime ? Number(activePair.currentRoundTripTime) * 1000 : 0,
          packetsLost,
          packetLossPercent,
          freezeCount: inbound ? Number(inbound.freezeCount || 0) : 0,
          totalFreezesDurationSec: inbound ? Number(inbound.totalFreezesDuration || 0) : 0,
          decoderImplementation: inbound ? String(inbound.decoderImplementation || 'unknown') : 'unknown',
          audioPacketsReceived: inboundAudio ? Number(inboundAudio.packetsReceived || 0) : 0,
          audioBytesReceived: inboundAudio ? Number(inboundAudio.bytesReceived || 0) : 0,
          audioPacketsLost: inboundAudio ? Number(inboundAudio.packetsLost || 0) : 0,
          audioJitterMs: inboundAudio ? Number(inboundAudio.jitter || 0) * 1000 : 0,
          audioBitrateKbps:
            inboundAudio && firstSampleTs !== null && (now - firstSampleTs) > 500
              ? (Number(inboundAudio.bytesReceived || 0) * 8) / ((now - firstSampleTs))
              : 0,
          rvfcSamples: rvfcCount,
          localCandidatesSent,
          localMdnsCandidates,
          remoteCandidatesReceived,
          remoteCandidatesQueued,
          remoteCandidatesAdded,
          remoteCandidatesFailed,
          signalingErrors: signalingErrors.slice(-15),
          stateTimeline: stateTimeline.slice(-20),
        };
        renderMetrics(snapshot);
        return snapshot;
      }

      async function waitForConnected() {
        const waitStart = performance.now();
        while (!stopped) {
          if (pc.connectionState === 'connected') {
            handshakeMs = Math.round(performance.now() - waitStart);
            return true;
          }
          if (pc.connectionState === 'failed' || pc.iceConnectionState === 'failed') {
            handshakeMs = Math.round(performance.now() - waitStart);
            return false;
          }
          if (performance.now() - waitStart >= CONNECT_TIMEOUT_MS) {
            connectTimedOut = true;
            handshakeMs = Math.round(performance.now() - waitStart);
            return false;
          }
          setStatus('Aguardando DTLS/ICE conectar... (' + pc.connectionState + ' / ' + pc.iceConnectionState + ')');
          await collectStats(false);
          await new Promise((r) => setTimeout(r, 250));
        }
        return false;
      }

      async function boot() {
        appendDiag('sending peer-hello (peerId=' + PEER_ID + ')');
        await postJson('/api/signal', { kind: 'peer-hello', fromPeerId: PEER_ID, fromRole: 'viewer' });
        pollSignals();

        // CRITICAL FIX: Confirm DTLS + ICE connected BEFORE starting duration measurement!
        const connected = await waitForConnected();
        if (!connected) {
          stopped = true;
          const failMetrics = await collectStats(true);
          setStatus('Falha ao conectar WebRTC (' + pc.connectionState + '/' + pc.iceConnectionState + '). Enviando diagnóstico...');
          await postJson('/api/report', failMetrics);
          return;
        }

        appendDiag('DTLS + ICE connected in ' + handshakeMs + 'ms; starting ' + DURATION_SEC + 's measurement window');
        rvfcFirstTs = null;
        rvfcLastTs = null;
        rvfcCount = 0;
        firstSampleTs = null;
        const measureStartedAt = Date.now();

        const interval = setInterval(async () => {
          const elapsed = Math.floor((Date.now() - measureStartedAt) / 1000);
          setStatus('Conectado (' + pc.connectionState + ') — coletando ' + elapsed + 's / ' + DURATION_SEC + 's');
          await collectStats(false);
          if (elapsed >= DURATION_SEC || pc.connectionState === 'failed') {
            clearInterval(interval);
            stopped = true;
            const finalMetrics = await collectStats(true);
            setStatus('Validação concluída! Enviando relatório...');
            await postJson('/api/report', finalMetrics);
            setStatus('Relatório enviado ao terminal. Pode fechar esta aba.');
          }
        }, 1000);
      }

      boot().catch((err) => {
        recordSignalingError('boot', err);
        setStatus('Erro: ' + (err && err.message ? err.message : String(err)));
      });
    })();
  </script>
</body>
</html>`;
}

function findWindowsBrowserBinary() {
  if (process.platform !== 'win32') return null;
  const candidates = [
    path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Google', 'Chrome', 'Application', 'chrome.exe'),
    path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Google', 'Chrome', 'Application', 'chrome.exe'),
  ];
  return candidates.find((p) => fs.existsSync(p)) || null;
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk.toString('utf8');
      if (raw.length > 512 * 1024) {
        reject(new Error('Payload too large'));
      }
    });
    req.on('end', () => {
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

export async function runBrowserLoopbackHarness(options = {}) {
  const durationSec = Math.max(5, Math.trunc(Number(options.durationSec) || 20));
  const connectTimeoutSec = Math.max(8, Math.trunc(Number(options.connectTimeoutSec) || 15));
  const waitTimeoutSec = Math.max(durationSec + connectTimeoutSec + 25, Number(options.waitTimeoutSec) || durationSec + connectTimeoutSec + 35);
  const lan = Boolean(options.lan);
  const host = lan ? '0.0.0.0' : '127.0.0.1';
  const source = options.source || 'synthetic';
  const fps = Math.max(15, Math.min(120, Math.trunc(Number(options.fps) || 60)));
  const bitrateMbps = Number(options.bitrateMbps) || 12;
  const token = crypto.randomBytes(16).toString('hex');

  const peerQueues = new Map();
  let seqCounter = 0;

  const backend = new LibDataChannelHelperBackend({
    rootDir: ROOT_DIR,
    onOutboundSignal: (envelope) => {
      const target = envelope.toPeerId;
      if (!target) return;
      if (!peerQueues.has(target)) peerQueues.set(target, []);
      peerQueues.get(target).push({ ...envelope, _seq: seqCounter++ });
    },
  });

  const probe = backend.getProbe();
  if (!probe.available) {
    return {
      ok: false,
      skipped: true,
      reason: probe.reason,
      message: 'black_engine_webrtc.exe não está disponível neste ambiente.',
    };
  }

  const resolvedMonitorIndex = Number.isFinite(options.monitorIndex)
    ? options.monitorIndex
    : (Number.isFinite(options.monitor) ? options.monitor : 0);
  const resolvedWindowQuery = String(options.windowQuery || options.window || '').trim();

  await backend.start({
    captureApi: source,
    monitorIndex: resolvedMonitorIndex,
    windowQuery: resolvedWindowQuery,
    hwnd: Number.isFinite(options.hwnd) ? options.hwnd : 0,
    width: Number(options.width || 1920),
    height: Number(options.height || 1080),
    fps,
    requestedBitrateMbps: bitrateMbps,
    verboseRtc: Boolean(options.verboseRtc),
  });

  let reportResolve = null;
  const reportPromise = new Promise((resolve) => {
    reportResolve = resolve;
  });

  const server = http.createServer(async (req, res) => {
    try {
      const parsed = new URL(req.url || '/', 'http://127.0.0.1');
      if (parsed.searchParams.get('token') !== token) {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'invalid_token' }));
        return;
      }

      if (req.method === 'GET' && parsed.pathname === '/') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(buildBrowserViewerHtml({ token, durationSec, connectTimeoutSec }));
        return;
      }

      if (req.method === 'GET' && parsed.pathname === '/api/poll') {
        const peerId = parsed.searchParams.get('peerId') || '';
        const since = Number(parsed.searchParams.get('since') || 0);
        const list = peerQueues.get(peerId) || [];
        const events = list.filter((e) => e._seq >= since);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, events }));
        return;
      }

      if (req.method === 'POST' && parsed.pathname === '/api/signal') {
        const body = await readJsonBody(req);
        await backend.handleSignal(body);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
        return;
      }

      if (req.method === 'POST' && parsed.pathname === '/api/report') {
        const metrics = await readJsonBody(req);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
        if (reportResolve) reportResolve(metrics);
        return;
      }

      res.writeHead(404);
      res.end('Not Found');
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }));
    }
  });

  await new Promise((resolve) => server.listen(0, host, resolve));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  const localUrl = buildBrowserLoopbackUrl({ host: '127.0.0.1', port, token, durationSec });
  const lanUrls = lan
    ? getLanIpv4Addresses().map((ip) => buildBrowserLoopbackUrl({ host: ip, port, token, durationSec }))
    : [];

  console.log(`[browser-loopback] URL local: ${localUrl}`);
  if (lanUrls.length > 0) {
    for (const u of lanUrls) {
      console.log(`[browser-loopback] URL LAN (outro PC / celular): ${u}`);
    }
  }

  let browserProc = null;
  if (options.launchBrowser && !lan) {
    const browserBin = findWindowsBrowserBinary();
    if (browserBin) {
      browserProc = spawn(browserBin, ['--new-window', '--autoplay-policy=no-user-gesture-required', localUrl], {
        detached: false,
        stdio: 'ignore',
        shell: false,
      });
    } else {
      console.log('[browser-loopback] Edge/Chrome não detectado automaticamente; abra a URL acima manualmente.');
    }
  }

  const timeoutHandle = setTimeout(() => {
    if (reportResolve) reportResolve(null);
  }, waitTimeoutSec * 1000);

  const rawMetrics = await reportPromise;
  clearTimeout(timeoutHandle);

  const helperStats = await backend.requestStats(1500);
  const helperDiagnostics = backend.getDiagnostics();
  await backend.stop();
  await new Promise((resolve) => server.close(resolve));
  if (browserProc && !browserProc.killed) {
    try {
      browserProc.kill();
    } catch {
      // ignore
    }
  }

  const evaluation = evaluateBrowserLoopbackMetrics(rawMetrics, fps, helperStats);
  return {
    ok: evaluation.ok,
    mode: lan ? 'lan-browser-webrtc' : 'local-browser-webrtc',
    source,
    durationSec,
    localUrlRedacted: `http://127.0.0.1:${port}/?token=[REDACTED]&duration=${durationSec}`,
    lanMode: lan,
    evaluation,
    browserMetrics: rawMetrics,
    helperStats,
    helperDiagnostics,
  };
}

function parseCliArgs(argv) {
  const opts = {
    durationSec: 20,
    source: 'synthetic',
    windowQuery: '',
    hwnd: 0,
    monitorIndex: 0,
    fps: 60,
    bitrateMbps: 12,
    lan: false,
    launchBrowser: false,
    verboseRtc: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--duration' && argv[i + 1]) opts.durationSec = Number(argv[++i]);
    else if (a === '--source' && argv[i + 1]) opts.source = argv[++i];
    else if (a === '--window' && argv[i + 1]) opts.windowQuery = argv[++i];
    else if (a === '--hwnd' && argv[i + 1]) opts.hwnd = Number(argv[++i]);
    else if (a === '--monitor' && argv[i + 1]) opts.monitorIndex = Number(argv[++i]);
    else if (a === '--fps' && argv[i + 1]) opts.fps = Number(argv[++i]);
    else if (a === '--bitrate' && argv[i + 1]) opts.bitrateMbps = Number(argv[++i]);
    else if (a === '--lan') opts.lan = true;
    else if (a === '--launch-browser') opts.launchBrowser = true;
    else if (a === '--verbose-rtc') opts.verboseRtc = true;
  }
  return opts;
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const opts = parseCliArgs(process.argv.slice(2));
  runBrowserLoopbackHarness(opts)
    .then((result) => {
      console.log(JSON.stringify(result, null, 2));
      if (!result.ok && !result.skipped) process.exit(1);
    })
    .catch((err) => {
      console.error(JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }, null, 2));
      process.exit(1);
    });
}
