import { ArrayBufferTarget, Muxer } from 'webm-muxer';
import { drawFrame } from './animator';
import { encodeAudioToMuxer, renderBeatTrack, SAMPLE_RATE } from './audio';
import { Beat, FRAME_MS, FPS, planBeats, Timeline } from './timeline';

export interface SegmentRow {
  index: number;
  wallStartMs: number;
  wallEndMs: number;
  recStartMs: number;
  recEndMs: number;
  durMs: number;
}

export interface PauseRow {
  wallStartMs: number;
  wallEndMs: number;
  durMs: number;
}

export interface RecResult {
  blob: Blob;
  mime: string;
  ext: string;
  videoCodec: string;
  segments: SegmentRow[];
  pauses: PauseRow[];
  beats: Beat[];
  /** 每声保留报拍第一次出现在画面上的成片时刻(ms) */
  videoBeatRecMs: Map<number, number>;
  frames: number;
  lastFrameRecMs: number;
  videoDurationMs: number;
  audioDurationMs: number;
  expectedDurationMs: number;
  wallDurationMs: number;
}

type State = 'idle' | 'recording' | 'paused' | 'stopped';

const WIDTH = 1280;
const HEIGHT = 720;

async function pickVideoCodec(): Promise<{ muxerCodec: 'V_VP9' | 'V_VP8'; encoderCodec: string }> {
  for (const c of [
    { muxerCodec: 'V_VP9' as const, encoderCodec: 'vp09.00.10.08' },
    { muxerCodec: 'V_VP8' as const, encoderCodec: 'vp8' },
  ]) {
    const support = await VideoEncoder.isConfigSupported({
      codec: c.encoderCodec,
      width: WIDTH,
      height: HEIGHT,
      bitrate: 6_000_000,
      framerate: FPS,
    });
    if (support.supported) return c;
  }
  throw new Error('本机不支持 VP9/VP8 编码');
}

export class Recorder {
  readonly timeline = new Timeline();
  state: State = 'idle';

  private origin = 0;
  private timer: ReturnType<typeof setInterval> | null = null;
  private encoder: VideoEncoder | null = null;
  private muxer: Muxer<ArrayBufferTarget> | null = null;
  private muxerCodec: 'V_VP9' | 'V_VP8' = 'V_VP9';
  private nextFrameRecMs = 0;
  private frames = 0;
  private lastFrameRecMs = 0;
  private videoBeatRecMs = new Map<number, number>();
  private pausedAtMs: number | null = null;

  constructor(
    private canvas: HTMLCanvasElement,
    private ctx: CanvasRenderingContext2D,
  ) {}

  wallNow(): number {
    return performance.now() - this.origin;
  }

  async start(): Promise<void> {
    if (this.state !== 'idle') throw new Error(`cannot start from ${this.state}`);
    const picked = await pickVideoCodec();
    this.muxerCodec = picked.muxerCodec;
    this.muxer = new Muxer({
      target: new ArrayBufferTarget(),
      video: { codec: picked.muxerCodec, width: WIDTH, height: HEIGHT, frameRate: FPS },
      audio: { codec: 'A_OPUS', sampleRate: SAMPLE_RATE, numberOfChannels: 2 },
    });
    this.encoder = new VideoEncoder({
      output: (chunk, meta) => this.muxer!.addVideoChunk(chunk, meta),
      error: (e) => console.error('VideoEncoder error', e),
    });
    this.encoder.configure({
      codec: picked.encoderCodec,
      width: WIDTH,
      height: HEIGHT,
      bitrate: 6_000_000,
      framerate: FPS,
    });

    this.timeline.begin();
    this.origin = performance.now();
    this.nextFrameRecMs = 0;
    this.frames = 0;
    this.lastFrameRecMs = 0;
    this.videoBeatRecMs.clear();
    this.pausedAtMs = null;
    this.state = 'recording';
    this.captureFrame(); // 第 0 帧,成片时刻 0
    this.timer = setInterval(() => this.tick(), FRAME_MS / 2);
  }

  pause(): void {
    if (this.state !== 'recording') throw new Error(`cannot pause from ${this.state}`);
    this.pausedAtMs = this.wallNow();
    this.timeline.pause(this.pausedAtMs);
    this.state = 'paused';
  }

  resume(): void {
    if (this.state !== 'paused') throw new Error(`cannot resume from ${this.state}`);
    this.timeline.resume(this.wallNow());
    this.pausedAtMs = null;
    this.state = 'recording';
  }

  /** 暂停中也可以结束:结束点即暂停边界,不补黑帧、不重播音频 */
  async stop(): Promise<RecResult> {
    if (this.state !== 'recording' && this.state !== 'paused') {
      throw new Error(`cannot stop from ${this.state}`);
    }
    if (this.state === 'recording') this.tick(); // 收尾前把该采的帧采齐
    const wallEnd = this.wallNow();
    this.timeline.stop(wallEnd);
    this.state = 'stopped';
    if (this.timer) clearInterval(this.timer);

    await this.encoder!.flush();
    this.encoder!.close();

    const expectedDurationMs = this.timeline.recordedTotal();
    const wallDurationMs = this.timeline.segments[this.timeline.segments.length - 1].wallEnd ?? wallEnd;
    const beats = planBeats(this.timeline, wallDurationMs);

    // 音频按同一段"记录时间"离线合成,再编码进同一个容器
    const audioBuf = await renderBeatTrack(beats, expectedDurationMs);
    await encodeAudioToMuxer(audioBuf, (chunk, meta) => this.muxer!.addAudioChunk(chunk, meta));

    this.muxer!.finalize();
    const blob = new Blob([this.muxer!.target.buffer], { type: 'video/webm' });

    const segments: SegmentRow[] = [];
    const pauses: PauseRow[] = [];
    this.timeline.segments.forEach((s, i) => {
      const wallEndMs = s.wallEnd ?? wallEnd;
      segments.push({
        index: i,
        wallStartMs: s.wallStart,
        wallEndMs,
        recStartMs: s.recStart,
        recEndMs: s.recStart + (wallEndMs - s.wallStart),
        durMs: wallEndMs - s.wallStart,
      });
      const next = this.timeline.segments[i + 1];
      if (next) {
        pauses.push({ wallStartMs: wallEndMs, wallEndMs: next.wallStart, durMs: next.wallStart - wallEndMs });
      }
    });
    // 暂停中结束:尾部这段暂停也记入区间表(成片止于它的起点)
    if (this.pausedAtMs !== null) {
      pauses.push({ wallStartMs: this.pausedAtMs, wallEndMs: wallEnd, durMs: wallEnd - this.pausedAtMs });
    }

    return {
      blob,
      mime: 'video/webm',
      ext: 'webm',
      videoCodec: this.muxerCodec,
      segments,
      pauses,
      beats,
      videoBeatRecMs: new Map(this.videoBeatRecMs),
      frames: this.frames,
      lastFrameRecMs: this.lastFrameRecMs,
      videoDurationMs: this.lastFrameRecMs + FRAME_MS,
      audioDurationMs: (audioBuf.length / SAMPLE_RATE) * 1000,
      expectedDurationMs,
      wallDurationMs,
    };
  }

  private tick(): void {
    if (this.state !== 'recording') return;
    const rec = this.timeline.wallToRec(this.wallNow());
    if (rec === null) return;
    while (this.nextFrameRecMs <= rec) this.captureFrame();
  }

  /** 采一帧:画面内容取该帧成片时刻对应的墙上时刻,时间戳与内容严格一致 */
  private captureFrame(): void {
    const recMs = this.frames * FRAME_MS; // 乘法而非累加,避免浮点漂移
    const wallMs = this.timeline.recToWall(recMs) ?? this.wallNow();
    const flashingBeat = drawFrame(this.ctx, {
      wallMs,
      recMs,
      paused: false,
      recording: true,
      segments: this.timeline.segments,
    });
    if (flashingBeat > 0 && !this.videoBeatRecMs.has(flashingBeat)) {
      this.videoBeatRecMs.set(flashingBeat, recMs);
    }
    const frame = new VideoFrame(this.canvas, {
      timestamp: Math.round(recMs * 1000),
      duration: Math.round(FRAME_MS * 1000),
    });
    this.encoder!.encode(frame, { keyFrame: this.frames % 150 === 0 });
    frame.close();
    this.lastFrameRecMs = recMs;
    this.frames++;
    this.nextFrameRecMs = this.frames * FRAME_MS;
  }
}
