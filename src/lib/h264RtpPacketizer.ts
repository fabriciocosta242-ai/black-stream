/**
 * BLACK STREAM — BLACK ENGINE NATIVE (Etapa 4 de 7)
 * RFC 6184 H.264 RTP Packetizer, Depacketizer, NACK Ring Buffer, SDP Negotiator,
 * PLI/FIR Keyframe Gate, and Congestion Control Policy.
 *
 * Scope: COMPARTILHADO (Desktop + Web / Mobile Web).
 * Strict isolation: ZERO Windows native imports, ZERO Node fs/child_process imports.
 * Security: Requires standard WebRTC DTLS-SRTP transport (never improvised crypto).
 */

export const H264_RTP_CLOCK_RATE_HZ = 90000;
export const DEFAULT_H264_RTP_PAYLOAD_TYPE = 96;
export const DEFAULT_H264_RTP_MTU_BYTES = 1200; // Safe for IPv4/IPv6 + UDP + DTLS/SRTP + TURN overhead

export type H264NalUnitType =
  | 'non-idr-slice'
  | 'idr-slice'
  | 'sei'
  | 'sps'
  | 'pps'
  | 'aud'
  | 'other';

export interface ParsedH264Nalu {
  readonly nalUnitTypeCode: number;
  readonly kind: H264NalUnitType;
  readonly nri: number;
  readonly data: Uint8Array;
}

export interface RtpPacket {
  readonly version: 2;
  readonly marker: boolean;
  readonly payloadType: number;
  readonly sequenceNumber: number;
  readonly timestamp90k: number;
  readonly ssrc: number;
  readonly payload: Uint8Array;
  readonly raw: Uint8Array;
  readonly packetizationKind: 'single-nal' | 'stap-a' | 'fu-a';
}

export interface ReconstructedAccessUnit {
  readonly timestamp90k: number;
  readonly nalus: ParsedH264Nalu[];
  readonly annexB: Uint8Array;
  readonly containsIdr: boolean;
  readonly containsSps: boolean;
  readonly containsPps: boolean;
  readonly incomplete: boolean;
}

export function classifyH264NalType(nalHeaderByte: number): H264NalUnitType {
  const code = nalHeaderByte & 0x1f;
  if (code === 1) return 'non-idr-slice';
  if (code === 5) return 'idr-slice';
  if (code === 6) return 'sei';
  if (code === 7) return 'sps';
  if (code === 8) return 'pps';
  if (code === 9) return 'aud';
  return 'other';
}

/**
 * Converts Media Foundation / QPC 100-nanosecond monotonic PTS to unsigned 32-bit
 * 90 kHz RTP clock ticks with exact wraparound semantics.
 */
export function convert100nsPtsToRtp90k(pts100ns: number): number {
  if (!Number.isFinite(pts100ns) || pts100ns <= 0) return 0;
  return Math.floor((pts100ns * 9) / 1000) >>> 0;
}

/**
 * Extracts raw H.264 NAL units from an Annex-B byte stream (3-byte 00 00 01 or 4-byte 00 00 00 01 start codes).
 */
export function extractAnnexBNalus(annexB: Uint8Array): ParsedH264Nalu[] {
  const nalus: ParsedH264Nalu[] = [];
  const len = annexB.length;
  if (len < 4) return nalus;

  const findStartCode = (from: number): { index: number; scLen: number } => {
    for (let i = from; i + 3 <= len; i += 1) {
      if (annexB[i] === 0 && annexB[i + 1] === 0) {
        if (annexB[i + 2] === 1) return { index: i, scLen: 3 };
        if (i + 3 < len && annexB[i + 2] === 0 && annexB[i + 3] === 1) {
          return { index: i, scLen: 4 };
        }
      }
    }
    return { index: len, scLen: 0 };
  };

  let cur = findStartCode(0);
  while (cur.index < len && cur.scLen > 0) {
    const start = cur.index + cur.scLen;
    const next = findStartCode(start);
    if (next.index > start) {
      const slice = annexB.subarray(start, next.index);
      const header = slice[0];
      nalus.push({
        nalUnitTypeCode: header & 0x1f,
        kind: classifyH264NalType(header),
        nri: (header >> 5) & 0x03,
        data: new Uint8Array(slice),
      });
    }
    cur = next;
  }

  return nalus;
}

export function serializeRtpPacket(params: {
  payload: Uint8Array;
  payloadType: number;
  sequenceNumber: number;
  timestamp90k: number;
  ssrc: number;
  marker: boolean;
  packetizationKind: 'single-nal' | 'stap-a' | 'fu-a';
}): RtpPacket {
  const seq = params.sequenceNumber & 0xffff;
  const ts = params.timestamp90k >>> 0;
  const ssrc = params.ssrc >>> 0;
  const pt = params.payloadType & 0x7f;

  const raw = new Uint8Array(12 + params.payload.length);
  raw[0] = 0x80; // V=2, P=0, X=0, CC=0
  raw[1] = (params.marker ? 0x80 : 0x00) | pt;
  raw[2] = (seq >>> 8) & 0xff;
  raw[3] = seq & 0xff;
  raw[4] = (ts >>> 24) & 0xff;
  raw[5] = (ts >>> 16) & 0xff;
  raw[6] = (ts >>> 8) & 0xff;
  raw[7] = ts & 0xff;
  raw[8] = (ssrc >>> 24) & 0xff;
  raw[9] = (ssrc >>> 16) & 0xff;
  raw[10] = (ssrc >>> 8) & 0xff;
  raw[11] = ssrc & 0xff;
  raw.set(params.payload, 12);

  return {
    version: 2,
    marker: params.marker,
    payloadType: pt,
    sequenceNumber: seq,
    timestamp90k: ts,
    ssrc,
    payload: raw.subarray(12),
    raw,
    packetizationKind: params.packetizationKind,
  };
}

export function parseRtpPacket(raw: Uint8Array): RtpPacket | null {
  if (raw.length < 13) return null;
  const version = (raw[0] >>> 6) & 0x03;
  if (version !== 2) return null;
  const csrcCount = raw[0] & 0x0f;
  const hasExtension = (raw[0] & 0x10) !== 0;
  let offset = 12 + csrcCount * 4;
  if (hasExtension) {
    if (offset + 4 > raw.length) return null;
    const extWords = (raw[offset + 2] << 8) | raw[offset + 3];
    offset += 4 + extWords * 4;
  }
  if (offset >= raw.length) return null;

  const marker = (raw[1] & 0x80) !== 0;
  const payloadType = raw[1] & 0x7f;
  const sequenceNumber = (raw[2] << 8) | raw[3];
  const timestamp90k =
    ((raw[4] << 24) | (raw[5] << 16) | (raw[6] << 8) | raw[7]) >>> 0;
  const ssrc =
    ((raw[8] << 24) | (raw[9] << 16) | (raw[10] << 8) | raw[11]) >>> 0;
  const payload = raw.subarray(offset);
  const nalType = payload[0] & 0x1f;
  const packetizationKind: RtpPacket['packetizationKind'] =
    nalType === 24 ? 'stap-a' : nalType === 28 ? 'fu-a' : 'single-nal';

  return {
    version: 2,
    marker,
    payloadType,
    sequenceNumber,
    timestamp90k,
    ssrc,
    payload,
    raw,
    packetizationKind,
  };
}

/**
 * RFC 6184 H.264 RTP Packetizer with bounded NACK retransmission cache,
 * inline SPS/PPS injection before IDR, STAP-A aggregation, and FU-A fragmentation.
 */
export class H264RtpPacketizer {
  private readonly payloadType: number;
  private readonly ssrc: number;
  private readonly maxPayloadBytes: number;
  private readonly nackHistoryLimit: number;
  private nextSeq: number;
  private cachedSps: Uint8Array | null = null;
  private cachedPps: Uint8Array | null = null;
  private readonly nackCache = new Map<number, RtpPacket>();
  private readonly nackOrder: number[] = [];

  public packetsSent = 0;
  public bytesSent = 0;
  public singleNalCount = 0;
  public stapACount = 0;
  public fuACount = 0;
  public spsPpsInjectedCount = 0;

  constructor(options?: {
    payloadType?: number;
    ssrc?: number;
    mtuBytes?: number;
    initialSeq?: number;
    nackHistoryLimit?: number;
  }) {
    this.payloadType = options?.payloadType ?? DEFAULT_H264_RTP_PAYLOAD_TYPE;
    this.ssrc = (options?.ssrc ?? 0x42535434) >>> 0;
    const mtu = Math.max(512, Math.min(1460, options?.mtuBytes ?? DEFAULT_H264_RTP_MTU_BYTES));
    this.maxPayloadBytes = mtu - 12;
    this.nextSeq = (options?.initialSeq ?? 1) & 0xffff;
    this.nackHistoryLimit = Math.max(32, Math.min(2048, options?.nackHistoryLimit ?? 512));
  }

  private emitPacket(
    payload: Uint8Array,
    timestamp90k: number,
    marker: boolean,
    packetizationKind: RtpPacket['packetizationKind'],
  ): RtpPacket {
    const seq = this.nextSeq;
    this.nextSeq = (this.nextSeq + 1) & 0xffff;
    const pkt = serializeRtpPacket({
      payload,
      payloadType: this.payloadType,
      sequenceNumber: seq,
      timestamp90k,
      ssrc: this.ssrc,
      marker,
      packetizationKind,
    });
    this.packetsSent += 1;
    this.bytesSent += pkt.raw.length;
    if (packetizationKind === 'single-nal') this.singleNalCount += 1;
    else if (packetizationKind === 'stap-a') this.stapACount += 1;
    else this.fuACount += 1;

    this.nackCache.set(seq, pkt);
    this.nackOrder.push(seq);
    if (this.nackOrder.length > this.nackHistoryLimit) {
      const oldest = this.nackOrder.shift();
      if (oldest !== undefined) this.nackCache.delete(oldest);
    }
    return pkt;
  }

  packetizeAnnexBAccessUnit(annexB: Uint8Array, pts100ns: number): RtpPacket[] {
    const rawNalus = extractAnnexBNalus(annexB);
    if (rawNalus.length === 0) return [];

    let hasSps = false;
    let hasPps = false;
    let hasIdr = false;
    for (const n of rawNalus) {
      if (n.nalUnitTypeCode === 7) {
        hasSps = true;
        this.cachedSps = new Uint8Array(n.data);
      } else if (n.nalUnitTypeCode === 8) {
        hasPps = true;
        this.cachedPps = new Uint8Array(n.data);
      } else if (n.nalUnitTypeCode === 5) {
        hasIdr = true;
      }
    }

    const ordered: Uint8Array[] = [];
    if (hasIdr && (!hasSps || !hasPps) && this.cachedSps && this.cachedPps) {
      ordered.push(this.cachedSps, this.cachedPps);
      this.spsPpsInjectedCount += 1;
    }
    for (const n of rawNalus) ordered.push(n.data);

    const ts90k = convert100nsPtsToRtp90k(pts100ns);
    const out: RtpPacket[] = [];

    let idx = 0;
    while (idx < ordered.length) {
      // Aggregate SPS + PPS into STAP-A when combined fits MTU
      if (idx + 1 < ordered.length) {
        const a = ordered[idx];
        const b = ordered[idx + 1];
        const stapLen = 1 + 2 + a.length + 2 + b.length;
        if ((a[0] & 0x1f) === 7 && (b[0] & 0x1f) === 8 && stapLen <= this.maxPayloadBytes) {
          const stap = new Uint8Array(stapLen);
          const nri = Math.max(a[0] & 0x60, b[0] & 0x60);
          stap[0] = nri | 24; // STAP-A
          stap[1] = (a.length >>> 8) & 0xff;
          stap[2] = a.length & 0xff;
          stap.set(a, 3);
          const bOff = 3 + a.length;
          stap[bOff] = (b.length >>> 8) & 0xff;
          stap[bOff + 1] = b.length & 0xff;
          stap.set(b, bOff + 2);
          out.push(this.emitPacket(stap, ts90k, idx + 2 === ordered.length, 'stap-a'));
          idx += 2;
          continue;
        }
      }

      const nalu = ordered[idx];
      const isLastNalu = idx + 1 === ordered.length;
      if (nalu.length <= this.maxPayloadBytes) {
        out.push(this.emitPacket(nalu, ts90k, isLastNalu, 'single-nal'));
      } else {
        // FU-A fragmentation (RFC 6184 Section 5.8)
        const fNri = nalu[0] & 0xe0;
        const nalType = nalu[0] & 0x1f;
        const maxFrag = this.maxPayloadBytes - 2;
        let offset = 1;
        let first = true;
        while (offset < nalu.length) {
          const chunkLen = Math.min(maxFrag, nalu.length - offset);
          const last = offset + chunkLen >= nalu.length;
          const payload = new Uint8Array(2 + chunkLen);
          payload[0] = fNri | 28; // FU-A
          payload[1] = (first ? 0x80 : 0x00) | (last ? 0x40 : 0x00) | nalType;
          payload.set(nalu.subarray(offset, offset + chunkLen), 2);
          out.push(this.emitPacket(payload, ts90k, isLastNalu && last, 'fu-a'));
          offset += chunkLen;
          first = false;
        }
      }
      idx += 1;
    }

    return out;
  }

  /**
   * Returns cached RTP packets requested by a receiver RTCP NACK for fast loss recovery.
   */
  getRetransmissionPackets(requestedSeqNumbers: readonly number[]): RtpPacket[] {
    const found: RtpPacket[] = [];
    for (const seq of requestedSeqNumbers) {
      const pkt = this.nackCache.get(seq & 0xffff);
      if (pkt) found.push(pkt);
    }
    return found;
  }

  clearNackCache(): void {
    this.nackCache.clear();
    this.nackOrder.length = 0;
  }
}

/**
 * RFC 6184 H.264 RTP Depacketizer reconstructing Annex-B Access Units,
 * tracking sequence gaps for NACK requests, and flagging PLI/FIR recovery needs.
 */
export class H264RtpDepacketizer {
  private currentTs: number | null = null;
  private currentNalus: ParsedH264Nalu[] = [];
  private currentIncomplete = false;
  private fuBuffer: number[] | null = null;
  private hasFirstSeq = false;
  private expectedSeq = 0;
  public missingSeqNumbers: number[] = [];
  public packetsReceived = 0;
  public packetsLost = 0;

  pushPacket(rawOrParsed: Uint8Array | RtpPacket): {
    completedAccessUnit: ReconstructedAccessUnit | null;
    newlyMissingSeqs: number[];
    shouldRequestPli: boolean;
  } {
    const pkt = rawOrParsed instanceof Uint8Array ? parseRtpPacket(rawOrParsed) : rawOrParsed;
    if (!pkt) {
      return { completedAccessUnit: null, newlyMissingSeqs: [], shouldRequestPli: false };
    }

    this.packetsReceived += 1;
    const newlyMissingSeqs: number[] = [];
    let shouldRequestPli = false;

    if (!this.hasFirstSeq) {
      this.hasFirstSeq = true;
      this.expectedSeq = (pkt.sequenceNumber + 1) & 0xffff;
    } else {
      const delta = (pkt.sequenceNumber - this.expectedSeq) & 0xffff;
      if (delta === 0) {
        this.expectedSeq = (pkt.sequenceNumber + 1) & 0xffff;
      } else if (delta < 0x8000) {
        const cap = Math.min(delta, 64);
        for (let i = 0; i < cap; i += 1) {
          const miss = (this.expectedSeq + i) & 0xffff;
          newlyMissingSeqs.push(miss);
          this.missingSeqNumbers.push(miss);
        }
        this.packetsLost += delta;
        this.currentIncomplete = true;
        this.fuBuffer = null;
        if (delta >= 4) shouldRequestPli = true;
        this.expectedSeq = (pkt.sequenceNumber + 1) & 0xffff;
      }
    }

    let completedAccessUnit: ReconstructedAccessUnit | null = null;
    if (this.currentTs !== null && pkt.timestamp90k !== this.currentTs && this.currentNalus.length > 0) {
      completedAccessUnit = this.flushCurrentAccessUnit();
    }
    this.currentTs = pkt.timestamp90k;

    const payload = pkt.payload;
    const nalType = payload[0] & 0x1f;
    if (nalType >= 1 && nalType <= 23) {
      this.pushNalu(new Uint8Array(payload));
    } else if (nalType === 24) {
      // STAP-A
      let pos = 1;
      while (pos + 2 <= payload.length) {
        const size = (payload[pos] << 8) | payload[pos + 1];
        pos += 2;
        if (size <= 0 || pos + size > payload.length) {
          this.currentIncomplete = true;
          break;
        }
        this.pushNalu(new Uint8Array(payload.subarray(pos, pos + size)));
        pos += size;
      }
    } else if (nalType === 28 && payload.length >= 2) {
      // FU-A
      const fuHeader = payload[1];
      const start = (fuHeader & 0x80) !== 0;
      const end = (fuHeader & 0x40) !== 0;
      const origType = fuHeader & 0x1f;
      if (start) {
        this.fuBuffer = [(payload[0] & 0xe0) | origType];
        for (let i = 2; i < payload.length; i += 1) this.fuBuffer.push(payload[i]);
      } else if (this.fuBuffer) {
        for (let i = 2; i < payload.length; i += 1) this.fuBuffer.push(payload[i]);
      } else {
        this.currentIncomplete = true;
      }
      if (end && this.fuBuffer) {
        this.pushNalu(Uint8Array.from(this.fuBuffer));
        this.fuBuffer = null;
      }
    }

    if (pkt.marker && this.currentNalus.length > 0) {
      completedAccessUnit = this.flushCurrentAccessUnit();
    }

    if (completedAccessUnit?.incomplete) {
      shouldRequestPli = true;
    }

    return { completedAccessUnit, newlyMissingSeqs, shouldRequestPli };
  }

  private pushNalu(data: Uint8Array): void {
    if (data.length === 0) return;
    const header = data[0];
    this.currentNalus.push({
      nalUnitTypeCode: header & 0x1f,
      kind: classifyH264NalType(header),
      nri: (header >> 5) & 0x03,
      data,
    });
  }

  private flushCurrentAccessUnit(): ReconstructedAccessUnit {
    const nalus = this.currentNalus;
    const ts = this.currentTs ?? 0;
    const incomplete = this.currentIncomplete;
    this.currentNalus = [];
    this.currentIncomplete = false;
    this.fuBuffer = null;

    let totalBytes = 0;
    let containsIdr = false;
    let containsSps = false;
    let containsPps = false;
    for (const n of nalus) {
      totalBytes += 4 + n.data.length;
      if (n.nalUnitTypeCode === 5) containsIdr = true;
      else if (n.nalUnitTypeCode === 7) containsSps = true;
      else if (n.nalUnitTypeCode === 8) containsPps = true;
    }
    const annexB = new Uint8Array(totalBytes);
    let offset = 0;
    for (const n of nalus) {
      annexB[offset] = 0;
      annexB[offset + 1] = 0;
      annexB[offset + 2] = 0;
      annexB[offset + 3] = 1;
      annexB.set(n.data, offset + 4);
      offset += 4 + n.data.length;
    }

    return {
      timestamp90k: ts,
      nalus,
      annexB,
      containsIdr,
      containsSps,
      containsPps,
      incomplete,
    };
  }
}

export interface H264SdpValidationResult {
  compatible: boolean;
  selectedPayloadType: number | null;
  profileLevelId: string | null;
  packetizationMode: number | null;
  supportsNack: boolean;
  supportsPli: boolean;
  supportsFir: boolean;
  supportsTransportCc: boolean;
  hasDtlsFingerprint: boolean;
  reasons: string[];
}

/**
 * Inspects an SDP Offer/Answer to verify standard WebRTC H.264 interoperability,
 * DTLS-SRTP security fingerprint presence, packetization-mode=1, and RTCP feedback (NACK/PLI/FIR/TWCC).
 */
export function validateH264WebRtcSdp(sdp: string): H264SdpValidationResult {
  const lines = sdp.split(/\r?\n/);
  const reasons: string[] = [];
  let inVideo = false;
  let hasDtlsFingerprint = false;
  const h264Pts: number[] = [];
  const fmtpByPt = new Map<number, string>();
  const rtcpFbByPt = new Map<number, Set<string>>();

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (line.startsWith('a=fingerprint:')) {
      hasDtlsFingerprint = true;
    }
    if (line.startsWith('m=')) {
      inVideo = line.startsWith('m=video ');
      continue;
    }
    if (!inVideo) continue;

    const rtpmap = /^a=rtpmap:(\d+)\s+H264\/90000/i.exec(line);
    if (rtpmap) {
      h264Pts.push(Number.parseInt(rtpmap[1], 10));
      continue;
    }
    const fmtp = /^a=fmtp:(\d+)\s+(.+)$/i.exec(line);
    if (fmtp) {
      fmtpByPt.set(Number.parseInt(fmtp[1], 10), fmtp[2]);
      continue;
    }
    const fb = /^a=rtcp-fb:(\d+)\s+(.+)$/i.exec(line);
    if (fb) {
      const pt = Number.parseInt(fb[1], 10);
      if (!rtcpFbByPt.has(pt)) rtcpFbByPt.set(pt, new Set());
      rtcpFbByPt.get(pt)!.add(fb[2].toLowerCase().trim());
    }
  }

  if (!hasDtlsFingerprint) {
    reasons.push('SDP ausente de fingerprint DTLS-SRTP obrigatório.');
  }
  if (h264Pts.length === 0) {
    reasons.push('Nenhum payload H264/90000 negociado na seção m=video.');
    return {
      compatible: false,
      selectedPayloadType: null,
      profileLevelId: null,
      packetizationMode: null,
      supportsNack: false,
      supportsPli: false,
      supportsFir: false,
      supportsTransportCc: false,
      hasDtlsFingerprint,
      reasons,
    };
  }

  // Prefer packetization-mode=1 + Constrained Baseline (42e0) or Main (4d40)
  let selectedPt = h264Pts[0];
  let bestScore = -1;
  let chosenProfile: string | null = null;
  let chosenMode: number | null = null;

  for (const pt of h264Pts) {
    const fmtp = (fmtpByPt.get(pt) ?? '').toLowerCase();
    const modeMatch = /packetization-mode=(\d)/.exec(fmtp);
    const profMatch = /profile-level-id=([0-9a-f]{6})/i.exec(fmtp);
    const mode = modeMatch ? Number.parseInt(modeMatch[1], 10) : 0;
    const prof = profMatch ? profMatch[1].toLowerCase() : null;
    let score = 0;
    if (mode === 1) score += 10;
    if (prof?.startsWith('42e0')) score += 6;
    else if (prof?.startsWith('4d40')) score += 4;
    else if (prof?.startsWith('6400')) score += 2;
    if (score > bestScore) {
      bestScore = score;
      selectedPt = pt;
      chosenProfile = prof;
      chosenMode = mode;
    }
  }

  const fbSet = rtcpFbByPt.get(selectedPt) ?? new Set<string>();
  const supportsNack = fbSet.has('nack');
  const supportsPli = fbSet.has('nack pli');
  const supportsFir = fbSet.has('ccm fir');
  const supportsTransportCc = fbSet.has('transport-cc');

  if (chosenMode !== 1) {
    reasons.push('H.264 SDP sem packetization-mode=1 (necessário para FU-A e STAP-A).');
  }

  return {
    compatible: hasDtlsFingerprint && chosenMode === 1,
    selectedPayloadType: selectedPt,
    profileLevelId: chosenProfile,
    packetizationMode: chosenMode,
    supportsNack,
    supportsPli,
    supportsFir,
    supportsTransportCc,
    hasDtlsFingerprint,
    reasons,
  };
}

/**
 * Rate-limits PLI/FIR keyframe requests to avoid encoder keyframe storms while
 * ensuring fast packet-loss recovery.
 */
export class KeyframeRequestThrottle {
  private readonly minIntervalMs: number;
  private lastAcceptedMs = -Infinity;
  public acceptedCount = 0;
  public suppressedCount = 0;

  constructor(minIntervalMs = 250) {
    this.minIntervalMs = Math.max(100, minIntervalMs);
  }

  shouldTrigger(nowMs: number): boolean {
    if (nowMs - this.lastAcceptedMs >= this.minIntervalMs) {
      this.lastAcceptedMs = nowMs;
      this.acceptedCount += 1;
      return true;
    }
    this.suppressedCount += 1;
    return false;
  }
}

export interface CongestionFeedbackSample {
  requestedBitrateMbps: number;
  currentTargetBitrateMbps: number;
  packetLossRate: number; // 0..1
  rttMs: number;
  availableBandwidthMbps?: number | null;
  nackDelta?: number;
  isStaticScene?: boolean;
}

export interface CongestionAdaptationDecision {
  nextTargetBitrateMbps: number;
  maxAllowedBurstMbps: number;
  preserveResolution: true; // NEVER silently downscale 1080p -> 720p!
  preserveTargetFps: true;
  congested: boolean;
  adaptationNotice: string | null;
}

/**
 * Etapa 4 Section 9 bitrate & congestion policy:
 *  - Prioritizes user-selected resolution (1080p) and 60 FPS (never silent 720p drop).
 *  - Permits modest natural headroom above requested bitrate (+15%, e.g., 12 -> ~13.8 Mbps)
 *    when the link is healthy.
 *  - Permits natural bitrate drop in static scenes without generating artificial padding traffic.
 *  - Smoothly reduces bitrate on genuine packet loss/RTT congestion and communicates clearly.
 */
export function evaluateNativeBitrateAdaptation(
  sample: CongestionFeedbackSample,
): CongestionAdaptationDecision {
  const requested = Math.max(2, Math.min(25, sample.requestedBitrateMbps));
  const current = Math.max(1.5, Math.min(25, sample.currentTargetBitrateMbps));
  const minFloor = Math.max(2.0, Number((requested * 0.45).toFixed(2)));

  const severeLoss = sample.packetLossRate >= 0.04;
  const moderateLoss = sample.packetLossRate >= 0.015;
  const highRtt = sample.rttMs >= 180;
  const bweTight =
    typeof sample.availableBandwidthMbps === 'number' &&
    Number.isFinite(sample.availableBandwidthMbps) &&
    sample.availableBandwidthMbps > 0 &&
    sample.availableBandwidthMbps < current * 0.92;

  if (severeLoss || bweTight) {
    const bweTarget = bweTight
      ? sample.availableBandwidthMbps! * 0.88
      : current * 0.8;
    const next = Number(Math.max(minFloor, Math.min(current * 0.85, bweTarget)).toFixed(2));
    return {
      nextTargetBitrateMbps: next,
      maxAllowedBurstMbps: Number((next * 1.1).toFixed(2)),
      preserveResolution: true,
      preserveTargetFps: true,
      congested: true,
      adaptationNotice: `Congestionamento detectado (perda ${(sample.packetLossRate * 100).toFixed(1)}%, RTT ${Math.round(sample.rttMs)} ms): bitrate ajustado para ${next} Mbps preservando resolução Full HD.`,
    };
  }

  if (moderateLoss || highRtt) {
    const next = Number(Math.max(minFloor, current * 0.92).toFixed(2));
    return {
      nextTargetBitrateMbps: next,
      maxAllowedBurstMbps: Number((next * 1.12).toFixed(2)),
      preserveResolution: true,
      preserveTargetFps: true,
      congested: true,
      adaptationNotice: `Instabilidade moderada de rede: bitrate ajustado suavemente para ${next} Mbps sem reduzir resolução.`,
    };
  }

  // Healthy link: gently recover toward requested bitrate and allow +15% natural motion burst
  const recovered =
    current < requested
      ? Number(Math.min(requested, current * 1.08 + 0.25).toFixed(2))
      : requested;

  return {
    nextTargetBitrateMbps: recovered,
    maxAllowedBurstMbps: Number((recovered * 1.15).toFixed(2)),
    preserveResolution: true,
    preserveTargetFps: true,
    congested: false,
    adaptationNotice:
      recovered < requested
        ? `Recuperando bitrate gradualmente (${recovered} / ${requested} Mbps).`
        : null,
  };
}
