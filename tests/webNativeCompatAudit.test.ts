import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  P2PRoomSession,
  doesRemoteOfferRequirePeerReset,
  ensureStereoOpusInAnswerSdp,
  extractSdpOriginSessionId,
  extractSdpPrimaryFingerprint,
  resolveInitialReceiverPlayoutSeconds,
} from '../src/lib/p2pStreamEngine';
import { normalizeNativeIceCandidateForBrowser } from '../src/lib/nativeEngineWebCompat';
import type { P2PSignalEnvelope, P2PSignalingTransport } from '../src/lib/p2pSignaling';
import type { P2PSignalingBootstrap } from '../src/shared/types';

const SAMPLE_NATIVE_OFFER_1 = [
  'v=0',
  'o=- 100001 1 IN IP4 127.0.0.1',
  's=-',
  't=0 0',
  'a=group:BUNDLE 0 1',
  'm=video 9 UDP/TLS/RTP/SAVPF 96',
  'c=IN IP4 0.0.0.0',
  'a=mid:0',
  'a=sendonly',
  'a=rtcp-mux',
  'a=setup:actpass',
  'a=fingerprint:sha-256 AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99',
  'a=rtpmap:96 H264/90000',
  'a=fmtp:96 profile-level-id=42e01f;packetization-mode=1;level-asymmetry-allowed=1',
  'm=audio 9 UDP/TLS/RTP/SAVPF 111',
  'c=IN IP4 0.0.0.0',
  'a=mid:1',
  'a=sendonly',
  'a=rtcp-mux',
  'a=setup:actpass',
  'a=fingerprint:sha-256 AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99',
  'a=rtpmap:111 opus/48000/2',
  'a=fmtp:111 minptime=10;useinbandfec=1;stereo=1;sprop-stereo=1',
  '',
].join('\r\n');

const SAMPLE_NATIVE_OFFER_2_RECREATED = SAMPLE_NATIVE_OFFER_1
  .replace('o=- 100001 1', 'o=- 200002 1')
  .replaceAll(
    'AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99',
    '11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF:00',
  );

const SAMPLE_NATIVE_OFFER_1_INPLACE_RESTART = SAMPLE_NATIVE_OFFER_1.replace(
  'o=- 100001 1',
  'o=- 100001 2',
);

const SAMPLE_BROWSER_RAW_ANSWER = [
  'v=0',
  'o=- 777888 2 IN IP4 127.0.0.1',
  's=-',
  't=0 0',
  'a=group:BUNDLE 0 1',
  'm=video 9 UDP/TLS/RTP/SAVPF 96',
  'c=IN IP4 0.0.0.0',
  'a=mid:0',
  'a=recvonly',
  'a=rtcp-mux',
  'a=setup:active',
  'a=rtpmap:96 H264/90000',
  'a=fmtp:96 level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f',
  'm=audio 9 UDP/TLS/RTP/SAVPF 111',
  'c=IN IP4 0.0.0.0',
  'a=mid:1',
  'a=recvonly',
  'a=rtcp-mux',
  'a=setup:active',
  'a=rtpmap:111 opus/48000/2',
  'a=fmtp:111 minptime=10;useinbandfec=1',
  '',
].join('\r\n');

function createMockTransport() {
  const sent: P2PSignalEnvelope[] = [];
  const listeners = new Set<(env: P2PSignalEnvelope) => void>();
  const transport: P2PSignalingTransport = {
    provider: 'in-memory',
    async connect() {},
    async send(env) {
      sent.push(env);
    },
    onMessage(cb) {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    async disconnect() {
      listeners.clear();
    },
  };
  return {
    transport,
    sent,
    emit(env: P2PSignalEnvelope) {
      for (const cb of listeners) cb(env);
    },
  };
}

class FakeViewerPeerConnection {
  readonly id: number;
  signalingState: RTCSignalingState = 'stable';
  iceConnectionState: RTCIceConnectionState = 'new';
  connectionState: RTCPeerConnectionState = 'new';
  localDescription: RTCSessionDescription | null = null;
  remoteDescription: RTCSessionDescription | null = null;
  addedCandidates: RTCIceCandidateInit[] = [];
  closed = false;
  rejectTunedLocalSdp = false;
  setLocalCalls: RTCSessionDescriptionInit[] = [];

  onicecandidate: ((ev: { candidate: RTCIceCandidate | null }) => void) | null = null;
  onnegotiationneeded: (() => void) | null = null;
  ontrack: ((ev: RTCTrackEvent) => void) | null = null;
  oniceconnectionstatechange: (() => void) | null = null;
  onconnectionstatechange: (() => void) | null = null;

  constructor(id: number) {
    this.id = id;
  }

  getTransceivers() {
    return [];
  }
  getSenders() {
    return [];
  }
  getReceivers() {
    return [];
  }
  async setRemoteDescription(desc: RTCSessionDescriptionInit) {
    // Enforce JSEP rule: changing o= session-id on an existing PC throws InvalidModificationError
    if (
      this.remoteDescription?.sdp &&
      desc.sdp &&
      doesRemoteOfferRequirePeerReset(this.remoteDescription.sdp, desc.sdp)
    ) {
      throw new Error('InvalidModificationError: SDP origin or DTLS fingerprint changed');
    }
    this.remoteDescription = {
      type: desc.type,
      sdp: desc.sdp || '',
      toJSON: () => desc,
    } as RTCSessionDescription;
    if (desc.type === 'offer') {
      this.signalingState = 'have-remote-offer';
    }
  }
  async createAnswer(): Promise<RTCSessionDescriptionInit> {
    return { type: 'answer', sdp: SAMPLE_BROWSER_RAW_ANSWER };
  }
  async setLocalDescription(desc: RTCSessionDescriptionInit) {
    this.setLocalCalls.push(desc);
    if (
      this.rejectTunedLocalSdp &&
      desc.sdp &&
      desc.sdp !== SAMPLE_BROWSER_RAW_ANSWER
    ) {
      throw new Error('OperationError: simulated strict Safari SDP rejection');
    }
    this.localDescription = {
      type: desc.type || 'answer',
      sdp: desc.sdp || '',
      toJSON: () => desc,
    } as RTCSessionDescription;
    this.signalingState = 'stable';
  }
  async addIceCandidate(cand: RTCIceCandidateInit) {
    this.addedCandidates.push(cand);
  }
  close() {
    this.closed = true;
    this.signalingState = 'closed';
    this.iceConnectionState = 'closed';
    this.connectionState = 'closed';
  }
}

test('SDP origin/fingerprint change detection distinguishes recreated libdatachannel PC from in-place ICE restart', () => {
  assert.equal(extractSdpOriginSessionId(SAMPLE_NATIVE_OFFER_1), '100001');
  assert.equal(extractSdpOriginSessionId(SAMPLE_NATIVE_OFFER_2_RECREATED), '200002');
  assert.ok(extractSdpPrimaryFingerprint(SAMPLE_NATIVE_OFFER_1)?.startsWith('sha-256 aa:bb:'));

  // Recreated PC (forceRestart on libdatachannel) MUST require peer reset
  assert.equal(
    doesRemoteOfferRequirePeerReset(SAMPLE_NATIVE_OFFER_1, SAMPLE_NATIVE_OFFER_2_RECREATED),
    true,
  );
  // In-place ICE restart (same o= session-id & fingerprint, bumped version) MUST stay in-place
  assert.equal(
    doesRemoteOfferRequirePeerReset(SAMPLE_NATIVE_OFFER_1, SAMPLE_NATIVE_OFFER_1_INPLACE_RESTART),
    false,
  );
});

test('Web viewer answer preserves 48 kHz stereo Opus and omits 720p x-google-max-bitrate cap', () => {
  const tuned = ensureStereoOpusInAnswerSdp(SAMPLE_BROWSER_RAW_ANSWER, SAMPLE_NATIVE_OFFER_1);
  assert.match(tuned, /a=fmtp:111 .*stereo=1/);
  assert.match(tuned, /a=fmtp:111 .*sprop-stereo=1/);
  assert.match(tuned, /a=fmtp:111 .*useinbandfec=1/);
  assert.match(tuned, /a=fmtp:111 .*maxplaybackrate=48000/);
  assert.equal(tuned.includes('x-google-max-bitrate'), false);

  // If remote offer is mono (no stereo=1/sprop-stereo=1), leave browser answer untouched
  const monoOffer = SAMPLE_NATIVE_OFFER_1.replace(';stereo=1;sprop-stereo=1', '');
  assert.equal(
    ensureStereoOpusInAnswerSdp(SAMPLE_BROWSER_RAW_ANSWER, monoOffer),
    SAMPLE_BROWSER_RAW_ANSWER,
  );
});

test('ICE candidate normalization preserves consistent sdpMid/sdpMLineIndex for audio & video and drops empty candidates', () => {
  // Video mid '0' with libdatachannel 'a=' prefix
  const vid = normalizeNativeIceCandidateForBrowser({
    candidate: 'a=candidate:1 1 UDP 2130706431 192.168.1.5 50000 typ host',
    sdpMid: '0',
  });
  assert.deepEqual(vid, {
    candidate: 'candidate:1 1 UDP 2130706431 192.168.1.5 50000 typ host',
    sdpMid: '0',
    sdpMLineIndex: 0,
  });

  // Audio mid '1' without sdpMLineIndex MUST map to sdpMLineIndex 1 (never 0!)
  const aud = normalizeNativeIceCandidateForBrowser({
    candidate: 'a=candidate:2 1 UDP 2130706431 192.168.1.5 50002 typ host',
    sdpMid: '1',
  });
  assert.deepEqual(aud, {
    candidate: 'candidate:2 1 UDP 2130706431 192.168.1.5 50002 typ host',
    sdpMid: '1',
    sdpMLineIndex: 1,
  });

  // Non-numeric mid without sdpMLineIndex omits sdpMLineIndex so Safari/Firefox match strictly by sdpMid
  const nonNumeric = normalizeNativeIceCandidateForBrowser({
    candidate: 'candidate:3 1 UDP 2130706431 192.168.1.5 50004 typ host',
    sdpMid: 'audio',
  });
  assert.equal(nonNumeric?.sdpMid, 'audio');
  assert.equal('sdpMLineIndex' in (nonNumeric || {}), false);

  // Empty end-of-candidates string must return null
  assert.equal(normalizeNativeIceCandidateForBrowser({ candidate: '   ', sdpMid: '0' }), null);
});

test('P2PRoomSession Web viewer cleanly handles recreated Desktop 1.0.6 libdatachannel offer, stereo Opus answer, empty ICE skip, and strict-browser fallback', async () => {
  const mockBus = createMockTransport();
  const createdPcs: FakeViewerPeerConnection[] = [];
  let peerLeftCount = 0;

  const bootstrap: P2PSignalingBootstrap = {
    channelId: 'chan-native-106',
    signalingProvider: 'backend-ws',
    peerId: 'viewer-web-1',
    peerRole: 'viewer',
    signalingToken: 'tok-test',
    iceServers: [{ urls: 'stun:stun.l.google.com:19302' }],
    hasTurn: false,
    hasTurnTls443: false,
    turnSource: 'none',
    turnNotice: null,
  };

  const session = new P2PRoomSession({
    roomName: 'room-native-106',
    bootstrap,
    transport: mockBus.transport,
    peerConnectionFactory: () => {
      const pc = new FakeViewerPeerConnection(createdPcs.length + 1);
      createdPcs.push(pc);
      return pc as unknown as RTCPeerConnection;
    },
    callbacks: {
      onRemotePeerLeft: () => {
        peerLeftCount += 1;
      },
    },
  });

  await session.connect();

  // 1. Initial offer from Desktop 1.0.6 libdatachannel (H.264 PT 96 + Opus PT 111 stereo)
  mockBus.emit({
    kind: 'offer',
    roomName: 'room-native-106',
    channelId: 'chan-native-106',
    fromPeerId: 'host-desktop-106',
    fromRole: 'host',
    fromPublishing: true,
    toPeerId: 'viewer-web-1',
    sdp: { type: 'offer', sdp: SAMPLE_NATIVE_OFFER_1 },
    sentAt: Date.now(),
  });
  await new Promise((r) => setTimeout(r, 25));

  assert.equal(createdPcs.length, 1);
  const firstAnswer = mockBus.sent.find((m) => m.kind === 'answer');
  assert.ok(firstAnswer?.sdp?.sdp, 'Viewer must send SDP answer to native host');
  assert.match(firstAnswer!.sdp!.sdp!, /a=fmtp:111 .*stereo=1/);
  assert.equal(
    firstAnswer!.sdp!.sdp!.includes('x-google-max-bitrate'),
    false,
    'recvonly viewer answer must NOT inject default 720p x-google-max-bitrate cap',
  );

  // Verify outbound empty end-of-candidates is NOT forwarded to libdatachannel
  const sentBeforeEmptyIce = mockBus.sent.length;
  createdPcs[0].onicecandidate?.({
    candidate: { candidate: '', sdpMid: '0', sdpMLineIndex: 0 } as RTCIceCandidate,
  });
  assert.equal(mockBus.sent.length, sentBeforeEmptyIce);

  // Simulate ICE connected once, then host recreated PC on forceRestart (new o= + new DTLS fingerprint)
  createdPcs[0].iceConnectionState = 'connected';
  createdPcs[0].connectionState = 'connected';
  createdPcs[0].oniceconnectionstatechange?.();

  mockBus.emit({
    kind: 'offer',
    roomName: 'room-native-106',
    channelId: 'chan-native-106',
    fromPeerId: 'host-desktop-106',
    fromRole: 'host',
    fromPublishing: true,
    toPeerId: 'viewer-web-1',
    sdp: { type: 'offer', sdp: SAMPLE_NATIVE_OFFER_2_RECREATED },
    sentAt: Date.now(),
  });
  await new Promise((r) => setTimeout(r, 25));

  assert.equal(createdPcs.length, 2, 'Viewer must recreate RTCPeerConnection for recreated native host PC');
  assert.equal(createdPcs[0].closed, true, 'Old viewer PC must be cleanly closed');
  assert.equal(peerLeftCount, 0, 'Recreated host offer must NOT emit false onRemotePeerLeft');
  const answers = mockBus.sent.filter((m) => m.kind === 'answer');
  assert.equal(answers.length, 2, 'Viewer must send second SDP answer on fresh PC');

  // 3. Verify strict browser fallback when setLocalDescription rejects tuned SDP
  const prevLen = createdPcs.length;
  // Next offer with third origin -> third PC rejects tuned SDP
  const offer3 = SAMPLE_NATIVE_OFFER_2_RECREATED.replace('o=- 200002 1', 'o=- 300003 1');
  const origFactory = (session as unknown as { pcFactory: (c: RTCConfiguration) => RTCPeerConnection }).pcFactory;
  (session as unknown as { pcFactory: (c: RTCConfiguration) => RTCPeerConnection }).pcFactory = (c) => {
    const pc = origFactory(c) as unknown as FakeViewerPeerConnection;
    pc.rejectTunedLocalSdp = true;
    return pc as unknown as RTCPeerConnection;
  };
  mockBus.emit({
    kind: 'offer',
    roomName: 'room-native-106',
    channelId: 'chan-native-106',
    fromPeerId: 'host-desktop-106',
    fromRole: 'host',
    fromPublishing: true,
    toPeerId: 'viewer-web-1',
    sdp: { type: 'offer', sdp: offer3 },
    sentAt: Date.now(),
  });
  await new Promise((r) => setTimeout(r, 25));

  assert.equal(createdPcs.length, prevLen + 1);
  assert.equal(createdPcs[2].setLocalCalls.length, 2, 'Must retry raw native answer after tuned SDP rejection');
  assert.equal(mockBus.sent.filter((m) => m.kind === 'answer').length, 3);

  await session.disconnect(false);
});

test('Web/Mobile audio & buffer safeguards are wired in StableVideoStage and WatchView', () => {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const stageSrc = fs.readFileSync(path.join(repoRoot, 'src', 'components', 'StableVideoStage.tsx'), 'utf8');
  const watchSrc = fs.readFileSync(path.join(repoRoot, 'src', 'views', 'WatchView.tsx'), 'utf8');

  // iOS Safari safety: <audio> must NOT use display:none (className="hidden")
  assert.equal(stageSrc.includes('<audio ref={audioRef} autoPlay playsInline className="hidden"'), false);
  assert.ok(stageSrc.includes('<audio ref={audioRef} autoPlay playsInline aria-hidden="true" className="sr-only"'));
  assert.ok(stageSrc.includes("underlyingAudio?.addEventListener('unmute', kickAudioPlay)"));

  // WatchView adapts synchronized A/V playout delay for ALL P2P viewers (not gated solely to Desktop Windows)
  assert.ok(watchSrc.includes('if (p2pSessionRef.current) {'));
  assert.ok(watchSrc.includes('preferUltraLowLatency: isDesktopRuntime'));

  // Default Web initial playout target is balanced (45 ms desktop web / 60 ms mobile)
  const initialPlayout = resolveInitialReceiverPlayoutSeconds();
  assert.ok(initialPlayout >= 0.024 && initialPlayout <= 0.06);
});
