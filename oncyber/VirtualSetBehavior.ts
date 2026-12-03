import * as OO from "@oo/scripting";
import { ScriptBehavior, $Param as P, World, Components } from "@oo/scripting";

/**
 * ============================================================================
 * VIRTUAL SET — LUXEN & WOX PER ONCYBER STUDIO (@oo/scripting)
 * ============================================================================
 * - Si apre automaticamente a tutto schermo sopra all'ambiente 3D di Oncyber.
 * - Blocca movimento, telecamera, pointer lock e tutte le azioni dei player.
 * - Nasconde gli avatar di tutti i player (locale e remoti), lasciandoli vicini
 *   allo spawn per non interrompere la chat vocale di Oncyber.
 * - Mantiene accessibile esclusivamente la chat vocale nativa di Oncyber.
 * - Rileva automaticamente i presentatori "@andrearotondo" (Wox) e
 *   "Luxen_presentatore" (Luxen): quando parla uno dei due — o entrambi insieme —
 *   parte in tempo reale la relativa animazione sincronizzata a tutti i player.
 * - Mostra il Pannello di Regia SOLO a @andrearotondo e Luxen_presentatore.
 *   Gli altri player vedono solo la scena pulita e possono solo usare la voice chat.
 * ============================================================================
 */

type CharacterKey = "luxen" | "wox";
type CharacterAnimState = "speak" | "stand";
type PresenterRole = "luxen" | "wox" | "spectator";
type ControlMode = "auto" | "manual_speak" | "manual_stand";

interface SceneSettings {
  charHeight: number;
  luxenX: number;
  woxX: number;
  chromaEnabled: boolean;
  chromaColor: string;
  chromaTolerance: number;
  chromaSmoothness: number;
  trimStart: number;
  trimEnd: number;
  showBadges: boolean;
}

interface VirtualSetState {
  luxenMode: ControlMode;
  woxMode: ControlMode;
  luxenVoiceActive: boolean;
  woxVoiceActive: boolean;
  luxenPresent: boolean;
  woxPresent: boolean;
  luxenShuffleSeq: number;
  woxShuffleSeq: number;
  sceneSettings: SceneSettings;
  updatedAt: number;
}

interface AssetMap {
  background: string;
  luxen: { speak: string[]; stand: string[] };
  wox: { speak: string[]; stand: string[] };
}

interface ReverseFrame {
  canvas: HTMLCanvasElement;
  time: number;
}

interface ChromaConfig {
  enabled: boolean;
  r: number;
  g: number;
  b: number;
  tolerance: number;
  smoothness: number;
}

interface TrimConfig {
  start: number;
  end: number;
}

const DEFAULT_ASSETS_RELATIVE = {
  background: "background.jpg",
  luxen: {
    speak: [
      "asset/luxen_speak01.mp4",
      "asset/luxen_speak02.mp4",
      "asset/luxen_speak03.mp4",
    ],
    stand: [
      "asset/luxen01_stand.mp4",
      "asset/luxen02_stand.mp4",
      "asset/luxen03_stand.mp4",
    ],
  },
  wox: {
    speak: [
      "asset/wox01_speak.mp4",
      "asset/wox02_speak.mp4",
      "asset/wox03_speak.mp4",
    ],
    stand: [
      "asset/wox_stand01.mp4",
      "asset/wox_stand02.mp4",
      "asset/wox_stand03.mp4",
    ],
  },
};

const MSG_STATE = "vs:state";
const MSG_VOICE = "vs:voice";
const MSG_REGIA = "vs:regia";
const MSG_SETTINGS = "vs:settings";
const MSG_SHUFFLE = "vs:shuffle";
const MSG_PRESENCE = "vs:presence";
const MSG_SYNC_REQ = "vs:sync_req";

const ROOT_ID = "vs-oncyber-root";
const STYLE_ID = "vs-oncyber-styles";
const REGIA_ID = "vs-regia-root";
const SETTINGS_ID = "vs-settings-panel";
const FLOAT_SHOW_ID = "vs-floating-show-btn";
const VOICE_KEEP_ATTR = "data-vs-voice-keep";
const HUD_HIDE_ATTR = "data-vs-hud-hidden";

function normalizeName(value: unknown): string {
  return typeof value === "string" ? value.trim().replace(/^@+/, "").toLowerCase() : "";
}

function hexToRgb(hex: string): { r: number; g: number; b: number } {
  const clean = hex.startsWith("#") ? hex.slice(1) : hex;
  const n = parseInt(clean, 16);
  if (Number.isNaN(n)) return { r: 0, g: 255, b: 0 };
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}

function joinAssetUrl(baseUrl: string, relativePath: string): string {
  if (/^https?:\/\//i.test(relativePath) || relativePath.startsWith("data:") || relativePath.startsWith("blob:")) {
    return relativePath;
  }
  const cleanBase = (baseUrl || "").trim().replace(/\/+$/, "");
  const cleanRel = relativePath.replace(/^\/+/, "");
  return cleanBase ? `${cleanBase}/${cleanRel}` : cleanRel;
}

function waitForPaintedFrame(video: HTMLVideoElement, callback: () => void): void {
  const anyVideo = video as HTMLVideoElement & {
    requestVideoFrameCallback?: (cb: () => void) => number;
  };
  if (typeof anyVideo.requestVideoFrameCallback === "function") {
    anyVideo.requestVideoFrameCallback(() => callback());
  } else {
    requestAnimationFrame(() => requestAnimationFrame(callback));
  }
}

// ============================================================================
// CONTROLLER PERSONAGGIO (SINGLE-CANVAS PERSISTENTE: ZERO GLITCH + REVERSE)
// ============================================================================
class CharacterPlayer {
  readonly name: string;
  readonly slotEl: HTMLElement;
  readonly videos: [HTMLVideoElement, HTMLVideoElement];
  readonly canvas: HTMLCanvasElement;
  readonly ctx: CanvasRenderingContext2D;
  readonly badgeEl: HTMLElement;
  infoEl: HTMLElement | null;
  readonly clips: { speak: string[]; stand: string[] };
  readonly chromaConfig: ChromaConfig;
  readonly trimConfig: TrimConfig;

  private activeIdx = 0;
  public state: CharacterAnimState | null = null;
  private currentClip: string | null = null;
  private preloadedClip: string | null = null;
  private preloadedState: CharacterAnimState | null = null;
  private isSwitching = false;
  private switchToken = 0;

  private reversingToStand = false;
  private holdCanvasFrame = false;
  private lastReverseTs = 0;
  private lastReverseTime = 0;
  private reverseFrames: ReverseFrame[] = [];
  private lastCaptureTs = 0;
  private hasDrawnFirstFrame = false;

  private crossfadeCanvas: HTMLCanvasElement;
  private crossfadeCtx: CanvasRenderingContext2D;
  private crossfadeStartTs = 0;
  private crossfadeDuration = 140;
  private crossfadeActive = false;

  private endedHandlers: Array<() => void> = [];
  private disposed = false;

  constructor(
    name: string,
    slotEl: HTMLElement,
    videoA: HTMLVideoElement,
    videoB: HTMLVideoElement,
    canvasEl: HTMLCanvasElement,
    badgeEl: HTMLElement,
    infoEl: HTMLElement | null,
    clips: { speak: string[]; stand: string[] },
    chromaConfig: ChromaConfig,
    trimConfig: TrimConfig
  ) {
    this.name = name;
    this.slotEl = slotEl;
    this.videos = [videoA, videoB];
    this.canvas = canvasEl;
    const ctx = canvasEl.getContext("2d", { willReadFrequently: true });
    if (!ctx) throw new Error(`Unable to create 2D canvas context for ${name}`);
    this.ctx = ctx;
    this.badgeEl = badgeEl;
    this.infoEl = infoEl;
    this.clips = clips;
    this.chromaConfig = chromaConfig;
    this.trimConfig = trimConfig;

    this.crossfadeCanvas = document.createElement("canvas");
    const cfCtx = this.crossfadeCanvas.getContext("2d");
    if (!cfCtx) throw new Error(`Unable to create crossfade context for ${name}`);
    this.crossfadeCtx = cfCtx;

    this.videos.forEach((vid, idx) => {
      vid.crossOrigin = "anonymous";
      vid.muted = true;
      vid.playsInline = true;
      vid.preload = "auto";

      const onEnded = () => {
        if (this.disposed) return;
        if (idx === this.activeIdx && !this.isSwitching && !this.reversingToStand && this.state) {
          this.switchToNextClip(this.state);
        }
      };
      this.endedHandlers.push(onEnded);
      vid.addEventListener("ended", onEnded);

      vid.addEventListener("error", () => {
        if (this.disposed) return;
        console.warn(`[VirtualSet] Errore caricamento video (${this.name}): ${vid.src}`);
      });
    });
  }

  get activeVideo(): HTMLVideoElement {
    return this.videos[this.activeIdx];
  }

  get standbyVideo(): HTMLVideoElement {
    return this.videos[1 - this.activeIdx];
  }

  public setInfoElement(el: HTMLElement | null): void {
    this.infoEl = el;
    if (this.infoEl && this.currentClip) {
      const fileName = this.currentClip.split("/").pop() || this.currentClip;
      this.infoEl.textContent = `${this.name}: ${fileName}`;
    }
  }

  public ensurePlaying(): void {
    if (this.disposed || this.reversingToStand) return;
    const vid = this.activeVideo;
    if (vid && vid.src && vid.paused) {
      vid.play().catch(() => {});
    }
  }

  private pickRandom(list: string[], avoidClip: string | null): string | null {
    if (!list || list.length === 0) return null;
    if (list.length === 1) return list[0];
    const candidates = avoidClip ? list.filter((c) => c !== avoidClip) : list;
    const pool = candidates.length > 0 ? candidates : list;
    return pool[Math.floor(Math.random() * pool.length)];
  }

  private snapshotForCrossfade(): void {
    if (!this.hasDrawnFirstFrame || !this.canvas.width || !this.canvas.height) return;
    if (
      this.crossfadeCanvas.width !== this.canvas.width ||
      this.crossfadeCanvas.height !== this.canvas.height
    ) {
      this.crossfadeCanvas.width = this.canvas.width;
      this.crossfadeCanvas.height = this.canvas.height;
    }
    this.crossfadeCtx.clearRect(0, 0, this.crossfadeCanvas.width, this.crossfadeCanvas.height);
    this.crossfadeCtx.drawImage(this.canvas, 0, 0);
    this.crossfadeStartTs = performance.now();
    this.crossfadeActive = true;
  }

  private pushReverseFrame(
    source: HTMLVideoElement | HTMLCanvasElement,
    width: number,
    height: number,
    time: number
  ): void {
    if (!width || !height) return;
    const frameCanvas = document.createElement("canvas");
    frameCanvas.width = width;
    frameCanvas.height = height;
    const fCtx = frameCanvas.getContext("2d");
    if (!fCtx) return;
    fCtx.drawImage(source, 0, 0, width, height);
    this.reverseFrames.push({ canvas: frameCanvas, time });
    if (this.reverseFrames.length > 150) {
      this.reverseFrames.shift();
    }
  }

  private drawToCanvas(
    source: HTMLVideoElement | HTMLCanvasElement,
    width: number,
    height: number,
    now = performance.now()
  ): void {
    if (!width || !height) return;
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
    }

    this.ctx.drawImage(source, 0, 0, width, height);
    this.hasDrawnFirstFrame = true;

    if (this.chromaConfig.enabled) {
      try {
        const frame = this.ctx.getImageData(0, 0, width, height);
        const data = frame.data;
        const { r: kr, g: kg, b: kb, tolerance, smoothness } = this.chromaConfig;
        const tolSq = tolerance * tolerance;
        const softMax = tolerance + smoothness;
        const softMaxSq = softMax * softMax;

        for (let i = 0; i < data.length; i += 4) {
          const dr = data[i] - kr;
          const dg = data[i + 1] - kg;
          const db = data[i + 2] - kb;
          const distSq = dr * dr + dg * dg + db * db;

          if (distSq <= tolSq) {
            data[i + 3] = 0;
          } else if (smoothness > 0 && distSq < softMaxSq) {
            const dist = Math.sqrt(distSq);
            const alpha = (dist - tolerance) / smoothness;
            data[i + 3] = Math.round(data[i + 3] * Math.max(0, Math.min(1, alpha)));
          }
        }
        this.ctx.putImageData(frame, 0, 0);
      } catch (err) {
        // Evita crash se il server degli asset non invia header CORS
        console.warn("[VirtualSet] Chroma Key disattivato (CORS mancante sui video):", err);
        this.chromaConfig.enabled = false;
      }
    }

    if (this.crossfadeActive) {
      const elapsed = now - this.crossfadeStartTs;
      if (elapsed >= this.crossfadeDuration) {
        this.crossfadeActive = false;
      } else {
        const oldAlpha = Math.max(0, 1 - elapsed / this.crossfadeDuration);
        this.ctx.save();
        this.ctx.globalAlpha = oldAlpha;
        this.ctx.drawImage(this.crossfadeCanvas, 0, 0, width, height);
        this.ctx.restore();
      }
    }
  }

  public setState(newState: CharacterAnimState, forceChange = false): void {
    if (this.disposed) return;

    // Se stava tornando indietro in reverse e ricomincia a parlare, riprende fluido in avanti
    if (newState === "speak" && this.reversingToStand) {
      this.reversingToStand = false;
      this.state = "speak";
      this.slotEl.dataset.state = "speak";
      this.badgeEl.textContent = `${this.name.toUpperCase()} · SPEAK`;

      const vid = this.activeVideo;
      const targetTime =
        typeof this.lastReverseTime === "number" ? this.lastReverseTime : this.trimConfig.start;
      this.holdCanvasFrame = true;

      const resumeForward = () => {
        if (this.disposed || this.state !== "speak") return;
        const p = vid.play();
        const unlock = () => {
          waitForPaintedFrame(vid, () => {
            if (!this.disposed && this.state === "speak" && !this.reversingToStand) {
              this.holdCanvasFrame = false;
            }
          });
        };
        if (p && typeof p.then === "function") p.then(unlock).catch(unlock);
        else unlock();
      };

      if (Math.abs(vid.currentTime - targetTime) > 0.03) {
        vid.addEventListener("seeked", resumeForward, { once: true });
        try {
          vid.currentTime = targetTime;
        } catch {
          resumeForward();
        }
      } else {
        resumeForward();
      }
      return;
    }

    if (this.state === newState && !forceChange && !this.reversingToStand) return;

    // Se stava parlando per pochi istanti e torna in stand, riavvolge in reverse fino all'inizio
    if (
      newState === "stand" &&
      this.state === "speak" &&
      !forceChange &&
      !this.isSwitching
    ) {
      const vid = this.activeVideo;
      const startPos = this.trimConfig.start;
      if (
        vid &&
        vid.readyState >= 2 &&
        vid.duration &&
        isFinite(vid.duration) &&
        vid.currentTime > startPos + 0.04 &&
        vid.currentTime < Math.min(4.5, vid.duration * 0.85) &&
        this.reverseFrames.length > 1
      ) {
        if (vid.videoWidth > 0) {
          this.pushReverseFrame(vid, vid.videoWidth, vid.videoHeight, vid.currentTime);
        }
        this.crossfadeActive = false;
        this.reversingToStand = true;
        this.holdCanvasFrame = true;
        this.lastReverseTs = performance.now();
        this.lastReverseTime = vid.currentTime;
        this.state = "stand";
        this.slotEl.dataset.state = "stand";
        this.badgeEl.textContent = `${this.name.toUpperCase()} · REVERSE`;
        vid.pause();
        this.preloadNext("stand");
        return;
      }
    }

    this.reverseFrames = [];
    this.reversingToStand = false;
    this.state = newState;
    this.slotEl.dataset.state = newState;
    this.badgeEl.textContent = `${this.name.toUpperCase()} · ${newState.toUpperCase()}`;
    this.switchToNextClip(newState);
  }

  private captureSpeakFrame(now: number): void {
    if (this.state !== "speak" || this.reversingToStand || this.isSwitching || this.holdCanvasFrame) {
      return;
    }
    if (now - this.lastCaptureTs < 33) return;
    const vid = this.activeVideo;
    if (!vid || vid.paused || vid.readyState < 2 || vid.videoWidth === 0) return;
    if (vid.currentTime > 4.6) return;

    this.lastCaptureTs = now;
    this.pushReverseFrame(vid, vid.videoWidth, vid.videoHeight, vid.currentTime);
  }

  private updateReverse(now: number): void {
    if (!this.reversingToStand) return;
    if (now - this.lastReverseTs < 33) return;
    this.lastReverseTs = now;

    const frame = this.reverseFrames.pop();
    if (!frame) {
      this.reversingToStand = false;
      this.holdCanvasFrame = true;
      this.badgeEl.textContent = `${this.name.toUpperCase()} · STAND`;
      this.switchToNextClip("stand");
      return;
    }

    this.drawToCanvas(frame.canvas, frame.canvas.width, frame.canvas.height);
    this.lastReverseTime = frame.time;
  }

  private preloadNext(state: CharacterAnimState): void {
    if (this.disposed) return;
    const list = this.clips[state];
    const nextClip = this.pickRandom(list, this.currentClip);
    if (!nextClip) return;

    const standby = this.standbyVideo;
    this.preloadedClip = nextClip;
    this.preloadedState = state;

    standby.pause();
    standby.crossOrigin = "anonymous";
    standby.src = nextClip;
    standby.load();

    const onMeta = () => {
      if (this.disposed) return;
      const startPos = Math.min(this.trimConfig.start, Math.max(0, (standby.duration || 1) - 0.1));
      if (startPos > 0) {
        try {
          standby.currentTime = startPos;
        } catch {
          // ignore
        }
      }
    };
    standby.addEventListener("loadedmetadata", onMeta, { once: true });
  }

  public switchToNextClip(state: CharacterAnimState): void {
    if (this.disposed) return;
    const token = ++this.switchToken;
    this.isSwitching = true;

    const list = this.clips[state];
    const canUsePreloaded =
      this.preloadedState === state &&
      this.preloadedClip &&
      this.preloadedClip !== this.currentClip;

    const nextClip = canUsePreloaded
      ? this.preloadedClip
      : this.pickRandom(list, this.currentClip);

    if (!nextClip) {
      this.isSwitching = false;
      this.holdCanvasFrame = false;
      return;
    }

    const nextVid = this.standbyVideo;
    const prevVid = this.activeVideo;

    const startPlaybackAndSwap = () => {
      if (this.disposed || token !== this.switchToken) return;

      const playPromise = nextVid.play();
      const finalizeSwap = () => {
        if (this.disposed || token !== this.switchToken) return;
        waitForPaintedFrame(nextVid, () => {
          if (this.disposed || token !== this.switchToken) return;

          this.snapshotForCrossfade();
          this.drawToCanvas(nextVid, nextVid.videoWidth, nextVid.videoHeight);

          prevVid.pause();
          this.activeIdx = 1 - this.activeIdx;
          this.currentClip = nextClip;
          this.isSwitching = false;
          this.holdCanvasFrame = false;
          this.reverseFrames = [];

          if (this.state === "speak" && nextVid.videoWidth > 0) {
            this.pushReverseFrame(nextVid, nextVid.videoWidth, nextVid.videoHeight, nextVid.currentTime);
            this.lastCaptureTs = performance.now();
          }

          if (this.infoEl) {
            const fileName = nextClip.split("/").pop() || nextClip;
            this.infoEl.textContent = `${this.name}: ${fileName}`;
          }

          if (this.state) {
            this.preloadNext(this.state);
          }
        });
      };

      if (playPromise && typeof playPromise.then === "function") {
        playPromise.then(finalizeSwap).catch(finalizeSwap);
      } else {
        finalizeSwap();
      }
    };

    const seekToStartAndPlay = () => {
      if (this.disposed || token !== this.switchToken) return;
      const targetStart = Math.min(this.trimConfig.start, Math.max(0, (nextVid.duration || 1) - 0.1));
      if (nextVid.seeking || Math.abs(nextVid.currentTime - targetStart) > 0.02) {
        nextVid.addEventListener("seeked", startPlaybackAndSwap, { once: true });
        if (!nextVid.seeking) {
          try {
            nextVid.currentTime = targetStart;
          } catch {
            startPlaybackAndSwap();
          }
        }
      } else {
        startPlaybackAndSwap();
      }
    };

    if (canUsePreloaded && nextVid.readyState >= 2) {
      seekToStartAndPlay();
    } else {
      nextVid.addEventListener("loadeddata", seekToStartAndPlay, { once: true });
      nextVid.crossOrigin = "anonymous";
      nextVid.src = nextClip;
      nextVid.load();
    }
  }

  public checkNearEnd(): void {
    if (this.disposed || this.isSwitching || this.reversingToStand || this.holdCanvasFrame || !this.state) {
      return;
    }
    const vid = this.activeVideo;
    if (!vid || vid.paused || !vid.duration || !isFinite(vid.duration)) return;

    const remaining = vid.duration - vid.currentTime;
    if (remaining <= this.trimConfig.end) {
      this.switchToNextClip(this.state);
    }
  }

  public renderFrame(now: number): void {
    if (this.disposed) return;

    if (this.reversingToStand) {
      this.updateReverse(now);
      return;
    }

    if (this.holdCanvasFrame) {
      return;
    }

    const vid = this.activeVideo;
    if (vid && vid.readyState >= 2 && vid.videoWidth > 0 && this.hasDrawnFirstFrame) {
      this.drawToCanvas(vid, vid.videoWidth, vid.videoHeight, now);
      this.captureSpeakFrame(now);
    }
  }

  public dispose(): void {
    this.disposed = true;
    this.switchToken++;
    this.reverseFrames = [];
    this.videos.forEach((vid, idx) => {
      vid.pause();
      vid.removeEventListener("ended", this.endedHandlers[idx]);
      vid.removeAttribute("src");
      vid.load();
    });
  }
}

// ============================================================================
// ONCYBER SCRIPT BEHAVIOR PRINCIPALE
// ============================================================================
export default class VirtualSetBehavior extends ScriptBehavior {
  // --- Parametri configurabili direttamente nell'Inspector di Oncyber Studio ---
  assetsBaseUrl = P.String("https://TUO-DOMINIO.github.io/virtual_set/");
  backgroundUrl = P.String("");

  woxPresenterName = P.String("@andrearotondo");
  luxenPresenterName = P.String("Luxen_presentatore");

  autoStartMicForPresenters = P.Boolean(true);
  respectOncyberVoiceMute = P.Boolean(true);
  micThreshold = P.Number(12);
  micHoldMs = P.Number(600);

  overlayZIndex = P.Number(9000);
  voiceButtonSelector = P.String("");
  voiceShortcutKey = P.String("v");

  hideAllAvatars = P.Boolean(true);
  lockAllPlayerActions = P.Boolean(true);
  isolateVoiceChatOnly = P.Boolean(true);
  showBadgesByDefault = P.Boolean(false);

  // Solo per testare la regia dentro Oncyber Studio Preview: "" | "wox" | "luxen"
  previewAsRole = P.String("");

  // --- Stato interno ---
  private initialized = false;
  private disposed = false;

  private rootEl: HTMLDivElement | null = null;
  private styleEl: HTMLStyleElement | null = null;
  private stageEl: HTMLElement | null = null;
  private regiaEl: HTMLElement | null = null;
  private settingsEl: HTMLElement | null = null;
  private floatShowBtn: HTMLButtonElement | null = null;

  private luxenPlayer: CharacterPlayer | null = null;
  private woxPlayer: CharacterPlayer | null = null;

  private chromaConfig: ChromaConfig = {
    enabled: false,
    r: 0,
    g: 255,
    b: 0,
    tolerance: 75,
    smoothness: 25,
  };

  private trimConfig: TrimConfig = {
    start: 0.08,
    end: 0.12,
  };

  private state: VirtualSetState = {
    luxenMode: "auto",
    woxMode: "auto",
    luxenVoiceActive: false,
    woxVoiceActive: false,
    luxenPresent: false,
    woxPresent: false,
    luxenShuffleSeq: 0,
    woxShuffleSeq: 0,
    sceneSettings: {
      charHeight: 85,
      luxenX: 0,
      woxX: 0,
      chromaEnabled: false,
      chromaColor: "#00ff00",
      chromaTolerance: 75,
      chromaSmoothness: 25,
      trimStart: 0.08,
      trimEnd: 0.12,
      showBadges: false,
    },
    updatedAt: 0,
  };

  private localRole: PresenterRole = "spectator";
  private isPresenter = false;
  private regiaMounted = false;
  private hudHidden = false;

  // Mic locale per auto-speak dei presentatori
  private mic = {
    active: false,
    starting: false,
    needsGesture: false,
    stream: null as MediaStream | null,
    audioCtx: null as AudioContext | null,
    analyser: null as AnalyserNode | null,
    dataArray: null as Uint8Array<ArrayBuffer> | null,
    threshold: 12,
    holdMs: 600,
    lastVoiceTime: 0,
    isSpeaking: false,
  };

  // Lockdown & Oncyber hooks
  private lockedSpawnPos: { x: number; y: number; z: number } | null = null;
  private savedControlStates = new Map<any, { active?: boolean; enabled?: boolean }>();
  private domObserver: MutationObserver | null = null;
  private cleanupCallbacks: Array<() => void> = [];
  private rafId: number | null = null;

  // Networking
  private boundRoom: any = null;
  private broadcastChannel: BroadcastChannel | null = null;
  private lastMaintenanceTs = 0;
  private lastPresenceHeartbeatTs = 0;
  private lastAppliedLuxenShuffle = 0;
  private lastAppliedWoxShuffle = 0;

  // Riferimenti UI Regia (esistono solo per @andrearotondo / Luxen_presentatore)
  private uiRefs: {
    btnAuto?: HTMLButtonElement;
    btnLuxen?: HTMLButtonElement;
    btnWox?: HTMLButtonElement;
    btnBoth?: HTMLButtonElement;
    btnStand?: HTMLButtonElement;
    btnMic?: HTMLButtonElement;
    micLabel?: HTMLSpanElement;
    micMeterFill?: HTMLSpanElement;
    pillLuxenPresence?: HTMLSpanElement;
    pillWoxPresence?: HTMLSpanElement;
    luxenClipInfo?: HTMLSpanElement;
    woxClipInfo?: HTMLSpanElement;
    inpHeight?: HTMLInputElement;
    valHeight?: HTMLElement;
    inpLuxenX?: HTMLInputElement;
    valLuxenX?: HTMLElement;
    inpWoxX?: HTMLInputElement;
    valWoxX?: HTMLElement;
    chkChroma?: HTMLInputElement;
    inpChromaColor?: HTMLInputElement;
    inpChromaTol?: HTMLInputElement;
    valChromaTol?: HTMLElement;
    inpChromaSmooth?: HTMLInputElement;
    valChromaSmooth?: HTMLElement;
    inpTrimStart?: HTMLInputElement;
    valTrimStart?: HTMLElement;
    inpTrimEnd?: HTMLInputElement;
    valTrimEnd?: HTMLElement;
    inpMicThreshold?: HTMLInputElement;
    valMicThreshold?: HTMLElement;
    inpMicHold?: HTMLInputElement;
    valMicHold?: HTMLElement;
    chkRespectMute?: HTMLInputElement;
    chkBadges?: HTMLInputElement;
  } = {};

  // ==========================================================================
  // LIFECYCLE HOOKS DI ONCYBER STUDIO
  // ==========================================================================
  onPreload(): void {
    if (this.hideAllAvatars) {
      this.hideAllPlayerAvatars();
    }
  }

  onReady(): void {
    this.bootstrap();
  }

  onStart(): void {
    this.bootstrap();
  }

  onUpdate(_dt: number): void {
    if (this.disposed) return;
    if (!this.initialized) {
      this.bootstrap();
      return;
    }

    // Mantiene il player bloccato nella posizione di spawn ogni frame (ma vicino agli altri per voice chat)
    if (this.lockAllPlayerActions) {
      this.enforcePositionLock();
    }

    const now = performance.now();
    if (now - this.lastMaintenanceTs >= 250) {
      this.lastMaintenanceTs = now;

      if (this.hideAllAvatars) {
        this.hideAllPlayerAvatars();
      }
      if (this.lockAllPlayerActions) {
        this.disableOncyberControls();
      }

      this.tryBindMultiplayerRoom();
      this.refreshPresenterIdentityAndPresence();
      this.pollOncyberNativeVoiceSpeaking();
      this.pollPlayerDataFallbackSync();
      this.preserveOncyberVoiceUI();
    }

    if (this.isPresenter && now - this.lastPresenceHeartbeatTs >= 3000) {
      this.lastPresenceHeartbeatTs = now;
      this.sendPresenceHeartbeat();
    }
  }

  onDispose(): void {
    this.disposed = true;

    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }

    this.stopLocalMic();

    if (this.domObserver) {
      this.domObserver.disconnect();
      this.domObserver = null;
    }

    this.cleanupCallbacks.forEach((fn) => {
      try {
        fn();
      } catch {
        // ignore
      }
    });
    this.cleanupCallbacks = [];

    if (this.broadcastChannel) {
      try {
        this.broadcastChannel.close();
      } catch {
        // ignore
      }
      this.broadcastChannel = null;
    }

    this.luxenPlayer?.dispose();
    this.woxPlayer?.dispose();
    this.luxenPlayer = null;
    this.woxPlayer = null;

    if (this.rootEl && this.rootEl.parentNode) {
      this.rootEl.parentNode.removeChild(this.rootEl);
    }
    this.rootEl = null;

    if (this.styleEl && this.styleEl.parentNode) {
      this.styleEl.parentNode.removeChild(this.styleEl);
    }
    this.styleEl = null;

    // Ripristina eventuali attributi applicati all'HUD di Oncyber
    document.querySelectorAll(`[${VOICE_KEEP_ATTR}]`).forEach((el) => {
      el.removeAttribute(VOICE_KEEP_ATTR);
    });
    document.querySelectorAll(`[${HUD_HIDE_ATTR}]`).forEach((el) => {
      el.removeAttribute(HUD_HIDE_ATTR);
    });

    // Ripristina i controlli di Oncyber (utile quando si chiude la Preview in Studio)
    this.savedControlStates.forEach((saved, ctrl) => {
      try {
        if (typeof saved.active === "boolean" && "active" in ctrl) ctrl.active = saved.active;
        if (typeof saved.enabled === "boolean" && "enabled" in ctrl) ctrl.enabled = saved.enabled;
      } catch {
        // ignore
      }
    });
    this.savedControlStates.clear();
  }

  // ==========================================================================
  // BOOTSTRAP
  // ==========================================================================
  private bootstrap(): void {
    if (this.initialized || this.disposed) return;
    this.initialized = true;

    this.mic.threshold = Number(this.micThreshold) || 12;
    this.mic.holdMs = Number(this.micHoldMs) || 600;
    this.state.sceneSettings.showBadges = Boolean(this.showBadgesByDefault);

    // 1. Inietta CSS isolato e monta l'overlay fullscreen sopra l'ambiente 3D
    this.injectStyles();
    this.mountStageDOM();

    // 2. Avvia il lockdown di Oncyber (no movimento, no avatar visibili, no azioni tranne voice chat)
    if (this.hideAllAvatars) {
      this.hideAllPlayerAvatars();
    }
    if (this.lockAllPlayerActions) {
      this.disableOncyberControls();
      this.installInputLockdown();
      this.installPointerLockGuard();
    }

    // 3. Mantieni accessibile la chat vocale di Oncyber sopra l'overlay
    this.preserveOncyberVoiceUI();
    this.installVoiceDomObserver();

    // 4. Connetti sincronizzazione multiplayer (Oncyber Room + fallback BroadcastChannel)
    this.setupBroadcastChannel();
    this.tryBindMultiplayerRoom();

    // 5. Determina ruolo del player locale (@andrearotondo / Luxen_presentatore / spettatore)
    this.refreshPresenterIdentityAndPresence();

    // 6. Applica impostazioni iniziali e avvia i player video in stand
    this.applySceneSettingsToDOM(this.state.sceneSettings);
    this.applyEffectiveAnimationStates();

    // 7. Sblocco autoplay video al primo gesto (sicurezza per browser restrittivi)
    const unlockAutoplay = () => {
      this.luxenPlayer?.ensurePlaying();
      this.woxPlayer?.ensurePlaying();
      if (this.isPresenter && this.mic.needsGesture && this.autoStartMicForPresenters) {
        this.startLocalMic();
      }
    };
    window.addEventListener("pointerdown", unlockAutoplay, { capture: true });
    window.addEventListener("keydown", unlockAutoplay, { capture: true });
    this.cleanupCallbacks.push(() => {
      window.removeEventListener("pointerdown", unlockAutoplay, { capture: true });
      window.removeEventListener("keydown", unlockAutoplay, { capture: true });
    });

    // 8. Loop di rendering 60fps per canvas + microfono
    const tick = (now: number) => {
      if (this.disposed) return;
      this.luxenPlayer?.renderFrame(now);
      this.woxPlayer?.renderFrame(now);
      this.luxenPlayer?.checkNearEnd();
      this.woxPlayer?.checkNearEnd();
      this.updateLocalMic();
      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  // ==========================================================================
  // COSTRUZIONE ASSET URL (CON SUPPORTO CORS)
  // ==========================================================================
  private buildAssets(): AssetMap {
    const base = String(this.assetsBaseUrl || "");
    const bgOverride = String(this.backgroundUrl || "").trim();
    return {
      background: bgOverride || joinAssetUrl(base, DEFAULT_ASSETS_RELATIVE.background),
      luxen: {
        speak: DEFAULT_ASSETS_RELATIVE.luxen.speak.map((p) => joinAssetUrl(base, p)),
        stand: DEFAULT_ASSETS_RELATIVE.luxen.stand.map((p) => joinAssetUrl(base, p)),
      },
      wox: {
        speak: DEFAULT_ASSETS_RELATIVE.wox.speak.map((p) => joinAssetUrl(base, p)),
        stand: DEFAULT_ASSETS_RELATIVE.wox.stand.map((p) => joinAssetUrl(base, p)),
      },
    };
  }

  // ==========================================================================
  // STILI CSS ISOLATI (PREFISSO vs-) + ELEVAZIONE VOICE CHAT ONCYBER
  // ==========================================================================
  private injectStyles(): void {
    const existing = document.getElementById(STYLE_ID);
    if (existing) existing.remove();

    const zOverlay = Math.max(100, Number(this.overlayZIndex) || 9000);
    const zVoice = zOverlay + 500;

    const style = document.createElement("style");
    style.id = STYLE_ID;
    style.textContent = `
      #${ROOT_ID} {
        --vs-bg: #0b0e14;
        --vs-panel: rgba(15, 20, 30, 0.92);
        --vs-border: rgba(255, 255, 255, 0.14);
        --vs-text: #eef2f7;
        --vs-muted: #9aa7b8;
        --vs-luxen: #3b82f6;
        --vs-wox: #f97316;
        --vs-both: #a855f7;
        --vs-stand: #475569;
        --vs-auto: #10b981;
        --vs-char-height: 85%;
        --vs-luxen-left: 0%;
        --vs-wox-right: 0%;

        position: fixed;
        inset: 0;
        width: 100vw;
        height: 100vh;
        z-index: ${zOverlay};
        display: flex;
        flex-direction: column;
        background: var(--vs-bg);
        color: var(--vs-text);
        font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
        overflow: hidden;
        user-select: none;
        pointer-events: auto;
      }

      #${ROOT_ID} * {
        box-sizing: border-box;
      }

      #${ROOT_ID} .vs-stage {
        position: relative;
        flex: 1;
        width: 100%;
        height: 100%;
        overflow: hidden;
        background: #000;
      }

      #${ROOT_ID} .vs-stage-bg {
        position: absolute;
        inset: 0;
        width: 100%;
        height: 100%;
        object-fit: cover;
        z-index: 1;
        pointer-events: none;
      }

      #${ROOT_ID} .vs-character-slot {
        position: absolute;
        bottom: 0;
        height: var(--vs-char-height);
        display: flex;
        align-items: flex-end;
        z-index: 2;
        pointer-events: none;
      }

      #${ROOT_ID} .vs-slot-left {
        right: calc(50% + var(--vs-luxen-left));
        justify-content: flex-end;
      }

      #${ROOT_ID} .vs-slot-right {
        left: calc(50% + var(--vs-wox-right));
        justify-content: flex-start;
      }

      #${ROOT_ID} .vs-char-canvas {
        position: relative;
        height: 100%;
        width: auto;
        max-width: 50vw;
        object-fit: contain;
        display: block;
        z-index: 2;
      }

      #${ROOT_ID} .vs-char-video {
        position: fixed;
        bottom: 0;
        left: 0;
        width: 2px;
        height: 2px;
        opacity: 0.001;
        pointer-events: none;
        z-index: -1;
      }

      #${ROOT_ID} .vs-char-badge {
        position: absolute;
        top: 12px;
        padding: 5px 10px;
        border-radius: 999px;
        font-size: 11px;
        font-weight: 700;
        letter-spacing: 0.08em;
        background: rgba(10, 14, 22, 0.78);
        border: 1px solid var(--vs-border);
        backdrop-filter: blur(6px);
        z-index: 5;
        transition: background 0.2s ease, border-color 0.2s ease;
      }

      #${ROOT_ID} .vs-slot-left .vs-char-badge { left: 12px; }
      #${ROOT_ID} .vs-slot-right .vs-char-badge { right: 12px; }

      #${ROOT_ID} .vs-slot-left[data-state="speak"] .vs-char-badge {
        background: rgba(59, 130, 246, 0.88);
        border-color: #93c5fd;
      }

      #${ROOT_ID} .vs-slot-right[data-state="speak"] .vs-char-badge {
        background: rgba(249, 115, 22, 0.88);
        border-color: #fdba74;
      }

      /* ---------------- REGIA (SOLO PRESENTATORI) ---------------- */
      #${ROOT_ID} .vs-control-bar {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        padding: 10px 14px;
        background: var(--vs-panel);
        border-top: 1px solid var(--vs-border);
        z-index: 20;
        backdrop-filter: blur(10px);
      }

      #${ROOT_ID} .vs-control-group {
        display: flex;
        align-items: center;
        gap: 7px;
        flex-wrap: wrap;
      }

      #${ROOT_ID} .vs-btn {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        padding: 7px 12px;
        border-radius: 8px;
        border: 1px solid var(--vs-border);
        background: rgba(255, 255, 255, 0.07);
        color: var(--vs-text);
        font-size: 12.5px;
        font-weight: 600;
        cursor: pointer;
        transition: transform 0.08s ease, background 0.15s ease, border-color 0.15s ease;
      }

      #${ROOT_ID} .vs-btn:hover { background: rgba(255, 255, 255, 0.14); }
      #${ROOT_ID} .vs-btn:active { transform: scale(0.98); }

      #${ROOT_ID} .vs-btn-auto.active {
        background: var(--vs-auto);
        border-color: #6ee7b7;
        color: #052e16;
        box-shadow: 0 0 14px rgba(16, 185, 129, 0.45);
      }
      #${ROOT_ID} .vs-btn-luxen.active {
        background: var(--vs-luxen);
        border-color: #93c5fd;
        box-shadow: 0 0 14px rgba(59, 130, 246, 0.45);
      }
      #${ROOT_ID} .vs-btn-wox.active {
        background: var(--vs-wox);
        border-color: #fdba74;
        box-shadow: 0 0 14px rgba(249, 115, 22, 0.45);
      }
      #${ROOT_ID} .vs-btn-both.active {
        background: var(--vs-both);
        border-color: #d8b4fe;
        box-shadow: 0 0 14px rgba(168, 85, 247, 0.45);
      }
      #${ROOT_ID} .vs-btn-stand.active {
        background: var(--vs-stand);
        border-color: #94a3b8;
      }
      #${ROOT_ID} .vs-btn-mic.active {
        background: #16a34a;
        border-color: #86efac;
        box-shadow: 0 0 12px rgba(22, 163, 74, 0.45);
      }

      #${ROOT_ID} .vs-kbd {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        min-width: 19px;
        height: 19px;
        padding: 0 5px;
        border-radius: 4px;
        font-size: 11px;
        font-weight: 700;
        background: rgba(0, 0, 0, 0.35);
        border: 1px solid rgba(255, 255, 255, 0.22);
      }

      #${ROOT_ID} .vs-mic-meter {
        display: inline-block;
        width: 34px;
        height: 8px;
        border-radius: 999px;
        background: rgba(0, 0, 0, 0.45);
        border: 1px solid rgba(255, 255, 255, 0.2);
        overflow: hidden;
        vertical-align: middle;
      }

      #${ROOT_ID} .vs-mic-meter-fill {
        display: block;
        height: 100%;
        width: 0%;
        background: #4ade80;
        transition: width 0.05s linear;
      }

      #${ROOT_ID} .vs-status-info {
        display: flex;
        align-items: center;
        gap: 6px;
        flex-wrap: wrap;
        font-size: 11.5px;
        color: var(--vs-muted);
      }

      #${ROOT_ID} .vs-pill {
        padding: 4px 8px;
        border-radius: 6px;
        background: rgba(255, 255, 255, 0.06);
        border: 1px solid var(--vs-border);
        font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
        white-space: nowrap;
      }

      #${ROOT_ID} .vs-pill.online {
        border-color: rgba(74, 222, 128, 0.55);
        color: #bbf7d0;
      }

      #${ROOT_ID} .vs-pill.speaking {
        background: rgba(249, 115, 22, 0.25);
        border-color: #fdba74;
        color: #ffedd5;
      }

      #${ROOT_ID} .vs-floating-show-btn {
        position: absolute;
        top: 14px;
        right: 14px;
        z-index: 30;
        padding: 7px 12px;
        border-radius: 8px;
        border: 1px solid var(--vs-border);
        background: rgba(15, 20, 30, 0.78);
        color: var(--vs-text);
        font-size: 12px;
        cursor: pointer;
        opacity: 0.45;
        transition: opacity 0.2s ease;
      }

      #${ROOT_ID} .vs-floating-show-btn:hover { opacity: 1; }

      #${ROOT_ID} .vs-settings-panel {
        position: fixed;
        top: 16px;
        right: 16px;
        width: 315px;
        max-height: calc(100vh - 96px);
        overflow-y: auto;
        padding: 16px;
        border-radius: 12px;
        background: var(--vs-panel);
        border: 1px solid var(--vs-border);
        backdrop-filter: blur(12px);
        box-shadow: 0 18px 40px rgba(0, 0, 0, 0.55);
        z-index: 40;
      }

      #${ROOT_ID} .vs-settings-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        margin-bottom: 12px;
      }

      #${ROOT_ID} .vs-settings-header h2 {
        margin: 0;
        font-size: 15px;
        font-weight: 700;
      }

      #${ROOT_ID} .vs-btn-close {
        background: transparent;
        border: none;
        color: var(--vs-muted);
        font-size: 22px;
        line-height: 1;
        cursor: pointer;
      }

      #${ROOT_ID} .vs-btn-close:hover { color: var(--vs-text); }

      #${ROOT_ID} .vs-settings-section {
        padding-top: 12px;
        margin-top: 12px;
        border-top: 1px solid var(--vs-border);
      }

      #${ROOT_ID} .vs-settings-section:first-of-type {
        padding-top: 0;
        margin-top: 0;
        border-top: none;
      }

      #${ROOT_ID} .vs-settings-section h3 {
        margin: 0 0 10px 0;
        font-size: 11.5px;
        text-transform: uppercase;
        letter-spacing: 0.06em;
        color: var(--vs-muted);
      }

      #${ROOT_ID} .vs-setting-row {
        display: flex;
        flex-direction: column;
        gap: 5px;
        font-size: 12.5px;
        margin-bottom: 10px;
      }

      #${ROOT_ID} .vs-setting-row input[type="range"] {
        width: 100%;
        accent-color: var(--vs-luxen);
      }

      #${ROOT_ID} .vs-setting-check {
        display: flex;
        align-items: center;
        gap: 8px;
        font-size: 12.5px;
        margin-bottom: 10px;
        cursor: pointer;
      }

      #${ROOT_ID} .vs-hidden {
        display: none !important;
      }

      /* Elevazione esplicita della chat vocale nativa di Oncyber sopra l'overlay fullscreen */
      [${VOICE_KEEP_ATTR}="1"] {
        z-index: ${zVoice} !important;
        pointer-events: auto !important;
        visibility: visible !important;
        opacity: 1 !important;
      }

      [${VOICE_KEEP_ATTR}="ancestor"] {
        z-index: ${zVoice - 10} !important;
        pointer-events: none !important;
      }

      [${HUD_HIDE_ATTR}="1"] {
        visibility: hidden !important;
        pointer-events: none !important;
      }
    `;

    document.head.appendChild(style);
    this.styleEl = style;
  }

  // ==========================================================================
  // MONTAGGIO DOM STAGE FULLSCREEN (VISIBILE A TUTTI I PLAYER)
  // ==========================================================================
  private mountStageDOM(): void {
    const existing = document.getElementById(ROOT_ID);
    if (existing) existing.remove();

    const assets = this.buildAssets();

    const root = document.createElement("div");
    root.id = ROOT_ID;
    root.innerHTML = `
      <main id="vs-stage" class="vs-stage">
        <img id="vs-bg-image" class="vs-stage-bg" crossorigin="anonymous" src="${assets.background}" alt="Virtual Set Background" />

        <div id="vs-slot-luxen" class="vs-character-slot vs-slot-left" data-state="stand">
          <video id="vs-luxen-video-a" class="vs-char-video" crossorigin="anonymous" muted playsinline preload="auto"></video>
          <video id="vs-luxen-video-b" class="vs-char-video" crossorigin="anonymous" muted playsinline preload="auto"></video>
          <canvas id="vs-luxen-canvas" class="vs-char-canvas"></canvas>
          <div class="vs-char-badge ${this.state.sceneSettings.showBadges ? "" : "vs-hidden"}" id="vs-badge-luxen">LUXEN · STAND</div>
        </div>

        <div id="vs-slot-wox" class="vs-character-slot vs-slot-right" data-state="stand">
          <video id="vs-wox-video-a" class="vs-char-video" crossorigin="anonymous" muted playsinline preload="auto"></video>
          <video id="vs-wox-video-b" class="vs-char-video" crossorigin="anonymous" muted playsinline preload="auto"></video>
          <canvas id="vs-wox-canvas" class="vs-char-canvas"></canvas>
          <div class="vs-char-badge ${this.state.sceneSettings.showBadges ? "" : "vs-hidden"}" id="vs-badge-wox">WOX · STAND</div>
        </div>
      </main>
    `;

    document.body.appendChild(root);
    this.rootEl = root;
    this.stageEl = root.querySelector("#vs-stage");

    this.luxenPlayer = new CharacterPlayer(
      "Luxen",
      root.querySelector("#vs-slot-luxen") as HTMLElement,
      root.querySelector("#vs-luxen-video-a") as HTMLVideoElement,
      root.querySelector("#vs-luxen-video-b") as HTMLVideoElement,
      root.querySelector("#vs-luxen-canvas") as HTMLCanvasElement,
      root.querySelector("#vs-badge-luxen") as HTMLElement,
      null,
      assets.luxen,
      this.chromaConfig,
      this.trimConfig
    );

    this.woxPlayer = new CharacterPlayer(
      "Wox",
      root.querySelector("#vs-slot-wox") as HTMLElement,
      root.querySelector("#vs-wox-video-a") as HTMLVideoElement,
      root.querySelector("#vs-wox-video-b") as HTMLVideoElement,
      root.querySelector("#vs-wox-canvas") as HTMLCanvasElement,
      root.querySelector("#vs-badge-wox") as HTMLElement,
      null,
      assets.wox,
      this.chromaConfig,
      this.trimConfig
    );
  }

  // ==========================================================================
  // MONTAGGIO PANNELLO DI REGIA (SOLO PER @andrearotondo E Luxen_presentatore)
  // ==========================================================================
  private mountRegiaDOM(): void {
    if (this.regiaMounted || !this.rootEl || !this.stageEl || !this.isPresenter) return;
    this.regiaMounted = true;

    const roleDisplay =
      this.localRole === "wox"
        ? String(this.woxPresenterName)
        : this.localRole === "luxen"
          ? String(this.luxenPresenterName)
          : "Regia Preview";

    // Pulsante flottante per riaprire i controlli in Clean View
    const floatBtn = document.createElement("button");
    floatBtn.id = FLOAT_SHOW_ID;
    floatBtn.className = "vs-floating-show-btn vs-hidden";
    floatBtn.title = "Mostra Regia (H)";
    floatBtn.textContent = "Mostra Regia (H)";
    this.stageEl.appendChild(floatBtn);
    this.floatShowBtn = floatBtn;

    // Footer barra di regia
    const footer = document.createElement("footer");
    footer.id = REGIA_ID;
    footer.className = "vs-control-bar";
    footer.innerHTML = `
      <div class="vs-control-group">
        <button id="vs-btn-auto" class="vs-btn vs-btn-auto active" title="Modalità automatica da chat vocale (A)">
          <span class="vs-kbd">A</span> Auto-Voice
        </button>
        <button id="vs-btn-luxen" class="vs-btn vs-btn-luxen" title="Forza parla Luxen (1 o L)">
          <span class="vs-kbd">1</span> Parla Luxen
        </button>
        <button id="vs-btn-wox" class="vs-btn vs-btn-wox" title="Forza parla Wox (2 o W)">
          <span class="vs-kbd">2</span> Parla Wox
        </button>
        <button id="vs-btn-both" class="vs-btn vs-btn-both" title="Forza parlano entrambi insieme (3 o B)">
          <span class="vs-kbd">3</span> Entrambi
        </button>
        <button id="vs-btn-stand" class="vs-btn vs-btn-stand" title="Forza silenzio per entrambi (0 o S)">
          <span class="vs-kbd">0</span> Silenzio
        </button>
      </div>

      <div class="vs-control-group">
        <button id="vs-btn-mic" class="vs-btn vs-btn-mic" title="Attiva/disattiva rilevamento microfono locale (M)">
          <span class="vs-kbd">M</span>
          <span id="vs-mic-label">Auto-Mic: OFF</span>
          <span class="vs-mic-meter" aria-hidden="true"><span id="vs-mic-meter-fill" class="vs-mic-meter-fill"></span></span>
        </button>
        <button id="vs-btn-shuffle" class="vs-btn" title="Cambia clip casuale per tutti (R)">
          <span class="vs-kbd">R</span> Cambia Clip
        </button>
        <button id="vs-btn-settings" class="vs-btn" title="Impostazioni scena sincronizzate">
          Impostazioni
        </button>
        <button id="vs-btn-hide-hud" class="vs-btn" title="Nascondi barra di regia (H)">
          <span class="vs-kbd">H</span> Clean View
        </button>
        <button id="vs-btn-fullscreen" class="vs-btn" title="Schermo intero (F)">
          <span class="vs-kbd">F</span> Fullscreen
        </button>
      </div>

      <div class="vs-status-info">
        <span class="vs-pill online" title="Presentatore autenticato">Regia: ${roleDisplay}</span>
        <span id="vs-pill-luxen" class="vs-pill">Luxen: OFFLINE</span>
        <span id="vs-pill-wox" class="vs-pill">Wox: OFFLINE</span>
        <span id="vs-luxen-clip-info" class="vs-pill">Luxen: —</span>
        <span id="vs-wox-clip-info" class="vs-pill">Wox: —</span>
      </div>
    `;
    this.rootEl.appendChild(footer);
    this.regiaEl = footer;

    // Pannello impostazioni
    const aside = document.createElement("aside");
    aside.id = SETTINGS_ID;
    aside.className = "vs-settings-panel vs-hidden";
    aside.innerHTML = `
      <div class="vs-settings-header">
        <h2>Impostazioni Scena (Sync)</h2>
        <button id="vs-btn-settings-close" class="vs-btn-close" aria-label="Chiudi">&times;</button>
      </div>

      <div class="vs-settings-section">
        <h3>Dimensione &amp; Posizione</h3>
        <label class="vs-setting-row">
          <span>Altezza personaggi (<strong id="vs-val-height">${this.state.sceneSettings.charHeight}%</strong>)</span>
          <input id="vs-inp-height" type="range" min="40" max="100" value="${this.state.sceneSettings.charHeight}" />
        </label>
        <label class="vs-setting-row">
          <span>Margine Luxen (sinistra: <strong id="vs-val-luxen-x">${this.state.sceneSettings.luxenX}%</strong>)</span>
          <input id="vs-inp-luxen-x" type="range" min="-10" max="25" value="${this.state.sceneSettings.luxenX}" />
        </label>
        <label class="vs-setting-row">
          <span>Margine Wox (destra: <strong id="vs-val-wox-x">${this.state.sceneSettings.woxX}%</strong>)</span>
          <input id="vs-inp-wox-x" type="range" min="-10" max="25" value="${this.state.sceneSettings.woxX}" />
        </label>
      </div>

      <div class="vs-settings-section">
        <h3>Chroma Key (Green Screen)</h3>
        <label class="vs-setting-check">
          <input id="vs-chk-chroma" type="checkbox" ${this.state.sceneSettings.chromaEnabled ? "checked" : ""} />
          <span>Attiva rimozione sfondo (Chroma Key)</span>
        </label>
        <label class="vs-setting-row">
          <span>Colore chiave</span>
          <input id="vs-inp-chroma-color" type="color" value="${this.state.sceneSettings.chromaColor}" />
        </label>
        <label class="vs-setting-row">
          <span>Tolleranza (<strong id="vs-val-chroma-tol">${this.state.sceneSettings.chromaTolerance}</strong>)</span>
          <input id="vs-inp-chroma-tol" type="range" min="10" max="180" value="${this.state.sceneSettings.chromaTolerance}" />
        </label>
        <label class="vs-setting-row">
          <span>Morbidezza (<strong id="vs-val-chroma-smooth">${this.state.sceneSettings.chromaSmoothness}</strong>)</span>
          <input id="vs-inp-chroma-smooth" type="range" min="0" max="80" value="${this.state.sceneSettings.chromaSmoothness}" />
        </label>
      </div>

      <div class="vs-settings-section">
        <h3>Taglio Fotogrammi Neri (Trim)</h3>
        <label class="vs-setting-row">
          <span>Salta inizio (<strong id="vs-val-trim-start">${this.state.sceneSettings.trimStart.toFixed(2)}s</strong>)</span>
          <input id="vs-inp-trim-start" type="range" min="0" max="0.5" step="0.02" value="${this.state.sceneSettings.trimStart}" />
        </label>
        <label class="vs-setting-row">
          <span>Anticipa fine (<strong id="vs-val-trim-end">${this.state.sceneSettings.trimEnd.toFixed(2)}s</strong>)</span>
          <input id="vs-inp-trim-end" type="range" min="0" max="0.5" step="0.02" value="${this.state.sceneSettings.trimEnd}" />
        </label>
      </div>

      <div class="vs-settings-section">
        <h3>Auto-Voice Microfono</h3>
        <label class="vs-setting-row">
          <span>Soglia attivazione (<strong id="vs-val-mic-threshold">${this.mic.threshold}</strong>)</span>
          <input id="vs-inp-mic-threshold" type="range" min="2" max="60" value="${this.mic.threshold}" />
        </label>
        <label class="vs-setting-row">
          <span>Ritardo silenzio (<strong id="vs-val-mic-hold">${this.mic.holdMs}ms</strong>)</span>
          <input id="vs-inp-mic-hold" type="range" min="150" max="2000" step="50" value="${this.mic.holdMs}" />
        </label>
        <label class="vs-setting-check">
          <input id="vs-chk-respect-mute" type="checkbox" ${this.respectOncyberVoiceMute ? "checked" : ""} />
          <span>Rispetta il tasto Mute della Voice Chat</span>
        </label>
      </div>

      <div class="vs-settings-section">
        <h3>Opzioni</h3>
        <label class="vs-setting-check">
          <input id="vs-chk-badges" type="checkbox" ${this.state.sceneSettings.showBadges ? "checked" : ""} />
          <span>Mostra etichette stato (LUXEN / WOX)</span>
        </label>
      </div>
    `;
    this.rootEl.appendChild(aside);
    this.settingsEl = aside;

    // Salva riferimenti UI
    this.uiRefs = {
      btnAuto: footer.querySelector("#vs-btn-auto") as HTMLButtonElement,
      btnLuxen: footer.querySelector("#vs-btn-luxen") as HTMLButtonElement,
      btnWox: footer.querySelector("#vs-btn-wox") as HTMLButtonElement,
      btnBoth: footer.querySelector("#vs-btn-both") as HTMLButtonElement,
      btnStand: footer.querySelector("#vs-btn-stand") as HTMLButtonElement,
      btnMic: footer.querySelector("#vs-btn-mic") as HTMLButtonElement,
      micLabel: footer.querySelector("#vs-mic-label") as HTMLSpanElement,
      micMeterFill: footer.querySelector("#vs-mic-meter-fill") as HTMLSpanElement,
      pillLuxenPresence: footer.querySelector("#vs-pill-luxen") as HTMLSpanElement,
      pillWoxPresence: footer.querySelector("#vs-pill-wox") as HTMLSpanElement,
      luxenClipInfo: footer.querySelector("#vs-luxen-clip-info") as HTMLSpanElement,
      woxClipInfo: footer.querySelector("#vs-wox-clip-info") as HTMLSpanElement,
      inpHeight: aside.querySelector("#vs-inp-height") as HTMLInputElement,
      valHeight: aside.querySelector("#vs-val-height") as HTMLElement,
      inpLuxenX: aside.querySelector("#vs-inp-luxen-x") as HTMLInputElement,
      valLuxenX: aside.querySelector("#vs-val-luxen-x") as HTMLElement,
      inpWoxX: aside.querySelector("#vs-inp-wox-x") as HTMLInputElement,
      valWoxX: aside.querySelector("#vs-val-wox-x") as HTMLElement,
      chkChroma: aside.querySelector("#vs-chk-chroma") as HTMLInputElement,
      inpChromaColor: aside.querySelector("#vs-inp-chroma-color") as HTMLInputElement,
      inpChromaTol: aside.querySelector("#vs-inp-chroma-tol") as HTMLInputElement,
      valChromaTol: aside.querySelector("#vs-val-chroma-tol") as HTMLElement,
      inpChromaSmooth: aside.querySelector("#vs-inp-chroma-smooth") as HTMLInputElement,
      valChromaSmooth: aside.querySelector("#vs-val-chroma-smooth") as HTMLElement,
      inpTrimStart: aside.querySelector("#vs-inp-trim-start") as HTMLInputElement,
      valTrimStart: aside.querySelector("#vs-val-trim-start") as HTMLElement,
      inpTrimEnd: aside.querySelector("#vs-inp-trim-end") as HTMLInputElement,
      valTrimEnd: aside.querySelector("#vs-val-trim-end") as HTMLElement,
      inpMicThreshold: aside.querySelector("#vs-inp-mic-threshold") as HTMLInputElement,
      valMicThreshold: aside.querySelector("#vs-val-mic-threshold") as HTMLElement,
      inpMicHold: aside.querySelector("#vs-inp-mic-hold") as HTMLInputElement,
      valMicHold: aside.querySelector("#vs-val-mic-hold") as HTMLElement,
      chkRespectMute: aside.querySelector("#vs-chk-respect-mute") as HTMLInputElement,
      chkBadges: aside.querySelector("#vs-chk-badges") as HTMLInputElement,
    };

    this.luxenPlayer?.setInfoElement(this.uiRefs.luxenClipInfo || null);
    this.woxPlayer?.setInfoElement(this.uiRefs.woxClipInfo || null);

    // Eventi regia
    this.uiRefs.btnAuto?.addEventListener("click", () => this.setRegiaModes("auto", "auto"));
    this.uiRefs.btnLuxen?.addEventListener("click", () => this.setRegiaModes("manual_speak", "manual_stand"));
    this.uiRefs.btnWox?.addEventListener("click", () => this.setRegiaModes("manual_stand", "manual_speak"));
    this.uiRefs.btnBoth?.addEventListener("click", () => this.setRegiaModes("manual_speak", "manual_speak"));
    this.uiRefs.btnStand?.addEventListener("click", () => this.setRegiaModes("manual_stand", "manual_stand"));
    this.uiRefs.btnMic?.addEventListener("click", () => this.toggleLocalMic());

    footer.querySelector("#vs-btn-shuffle")?.addEventListener("click", () => this.triggerShuffleClips());
    footer.querySelector("#vs-btn-settings")?.addEventListener("click", () => {
      this.settingsEl?.classList.toggle("vs-hidden");
    });
    aside.querySelector("#vs-btn-settings-close")?.addEventListener("click", () => {
      this.settingsEl?.classList.add("vs-hidden");
    });
    footer.querySelector("#vs-btn-hide-hud")?.addEventListener("click", () => this.toggleRegiaHud(true));
    floatBtn.addEventListener("click", () => this.toggleRegiaHud(false));
    footer.querySelector("#vs-btn-fullscreen")?.addEventListener("click", () => this.toggleFullscreen());

    // Eventi impostazioni scena (sincronizzati a tutti gli spettatori)
    const emitSettings = () => this.broadcastSceneSettings();

    this.uiRefs.inpHeight?.addEventListener("input", () => {
      this.state.sceneSettings.charHeight = Number(this.uiRefs.inpHeight!.value);
      this.applySceneSettingsToDOM(this.state.sceneSettings);
      emitSettings();
    });
    this.uiRefs.inpLuxenX?.addEventListener("input", () => {
      this.state.sceneSettings.luxenX = Number(this.uiRefs.inpLuxenX!.value);
      this.applySceneSettingsToDOM(this.state.sceneSettings);
      emitSettings();
    });
    this.uiRefs.inpWoxX?.addEventListener("input", () => {
      this.state.sceneSettings.woxX = Number(this.uiRefs.inpWoxX!.value);
      this.applySceneSettingsToDOM(this.state.sceneSettings);
      emitSettings();
    });
    this.uiRefs.chkChroma?.addEventListener("change", () => {
      this.state.sceneSettings.chromaEnabled = this.uiRefs.chkChroma!.checked;
      this.applySceneSettingsToDOM(this.state.sceneSettings);
      emitSettings();
    });
    this.uiRefs.inpChromaColor?.addEventListener("input", () => {
      this.state.sceneSettings.chromaColor = this.uiRefs.inpChromaColor!.value;
      this.applySceneSettingsToDOM(this.state.sceneSettings);
      emitSettings();
    });
    this.uiRefs.inpChromaTol?.addEventListener("input", () => {
      this.state.sceneSettings.chromaTolerance = Number(this.uiRefs.inpChromaTol!.value);
      this.applySceneSettingsToDOM(this.state.sceneSettings);
      emitSettings();
    });
    this.uiRefs.inpChromaSmooth?.addEventListener("input", () => {
      this.state.sceneSettings.chromaSmoothness = Number(this.uiRefs.inpChromaSmooth!.value);
      this.applySceneSettingsToDOM(this.state.sceneSettings);
      emitSettings();
    });
    this.uiRefs.inpTrimStart?.addEventListener("input", () => {
      this.state.sceneSettings.trimStart = Number(this.uiRefs.inpTrimStart!.value);
      this.applySceneSettingsToDOM(this.state.sceneSettings);
      emitSettings();
    });
    this.uiRefs.inpTrimEnd?.addEventListener("input", () => {
      this.state.sceneSettings.trimEnd = Number(this.uiRefs.inpTrimEnd!.value);
      this.applySceneSettingsToDOM(this.state.sceneSettings);
      emitSettings();
    });
    this.uiRefs.chkBadges?.addEventListener("change", () => {
      this.state.sceneSettings.showBadges = this.uiRefs.chkBadges!.checked;
      this.applySceneSettingsToDOM(this.state.sceneSettings);
      emitSettings();
    });

    // Impostazioni locali microfono
    this.uiRefs.inpMicThreshold?.addEventListener("input", () => {
      this.mic.threshold = Number(this.uiRefs.inpMicThreshold!.value);
      if (this.uiRefs.valMicThreshold) {
        this.uiRefs.valMicThreshold.textContent = String(this.mic.threshold);
      }
    });
    this.uiRefs.inpMicHold?.addEventListener("input", () => {
      this.mic.holdMs = Number(this.uiRefs.inpMicHold!.value);
      if (this.uiRefs.valMicHold) {
        this.uiRefs.valMicHold.textContent = `${this.mic.holdMs}ms`;
      }
    });
    this.uiRefs.chkRespectMute?.addEventListener("change", () => {
      (this as any).respectOncyberVoiceMute = this.uiRefs.chkRespectMute!.checked;
    });

    this.updateRegiaVisualState();

    // Avvio automatico del rilevamento voce per i presentatori
    if (this.autoStartMicForPresenters && !this.mic.active && !this.mic.starting) {
      this.startLocalMic();
    }
  }

  private toggleRegiaHud(forceHide?: boolean): void {
    if (!this.regiaEl || !this.floatShowBtn) return;
    const willHide = typeof forceHide === "boolean" ? forceHide : !this.hudHidden;
    this.hudHidden = willHide;
    this.regiaEl.classList.toggle("vs-hidden", willHide);
    this.floatShowBtn.classList.toggle("vs-hidden", !willHide);
    if (willHide) {
      this.settingsEl?.classList.add("vs-hidden");
    }
  }

  private toggleFullscreen(): void {
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen?.().catch(() => {});
    } else {
      document.exitFullscreen?.().catch(() => {});
    }
  }

  // ==========================================================================
  // RICONOSCIMENTO PRESENTATORI (@andrearotondo / Luxen_presentatore)
  // ==========================================================================
  private getPlayerIdentifiers(player: any): string[] {
    if (!player || typeof player !== "object") return [];
    const candidates = [
      player.handle,
      player.name,
      player.username,
      player.displayName,
      player.data?.handle,
      player.data?.name,
      player.data?.username,
      player.data?.displayName,
      player.profile?.handle,
      player.profile?.name,
      player.profile?.username,
      player.user?.handle,
      player.user?.name,
      player.user?.username,
      player.userId,
    ];
    return candidates
      .filter((c): c is string => typeof c === "string" && c.trim().length > 0)
      .map((c) => c.trim());
  }

  private getMainPlayer(): any {
    const anyOO = OO as any;
    const anyWorld = World as any;
    const anyWin = window as any;
    return (
      anyOO?.Players?.main ||
      anyOO?.Player ||
      anyWorld?.player ||
      anyWorld?.mainPlayer ||
      anyWin?.oncyber?.player ||
      null
    );
  }

  private getAllPlayers(): any[] {
    const found = new Set<any>();
    const addCandidate = (p: any) => {
      if (!p || typeof p !== "object") return;
      if (
        "avatar" in p ||
        "avatarReady" in p ||
        "sessionId" in p ||
        "userId" in p ||
        "name" in p ||
        "data" in p
      ) {
        found.add(p);
      }
    };

    const main = this.getMainPlayer();
    if (main) addCandidate(main);

    const anyOO = OO as any;
    const anyWorld = World as any;
    const collections = [
      anyOO?.Players?.all,
      anyOO?.Players?.list,
      anyOO?.Players?.others,
      anyOO?.Players?.players,
      anyOO?.Players,
      anyWorld?.players,
      this.boundRoom?.players,
      this.boundRoom?.state?.players,
      anyOO?.GameClient?.players,
    ];

    for (const col of collections) {
      if (!col) continue;
      if (Array.isArray(col)) {
        col.forEach(addCandidate);
      } else if (col instanceof Map) {
        col.forEach(addCandidate);
      } else if (typeof col === "object") {
        Object.values(col).forEach(addCandidate);
      }
    }

    return Array.from(found);
  }

  private matchRoleByName(rawName: string): PresenterRole {
    const norm = normalizeName(rawName);
    if (!norm) return "spectator";
    if (norm === normalizeName(this.woxPresenterName)) return "wox";
    if (norm === normalizeName(this.luxenPresenterName)) return "luxen";
    return "spectator";
  }

  private matchPlayerRole(player: any): PresenterRole {
    const ids = this.getPlayerIdentifiers(player);
    for (const id of ids) {
      const role = this.matchRoleByName(id);
      if (role !== "spectator") return role;
    }
    return "spectator";
  }

  private refreshPresenterIdentityAndPresence(): void {
    // 1. Determina il ruolo del player locale
    const main = this.getMainPlayer();
    let detectedRole = this.matchPlayerRole(main);

    // Supporto opzionale per testare in Oncyber Studio Preview o via query string (?vsRole=...)
    if (detectedRole === "spectator") {
      const preview = normalizeName(this.previewAsRole);
      if (preview === "wox" || preview === "luxen") {
        detectedRole = preview;
      }
    }

    const roleChanged = detectedRole !== this.localRole;
    this.localRole = detectedRole;
    this.isPresenter = detectedRole === "wox" || detectedRole === "luxen";

    if (this.isPresenter && !this.regiaMounted) {
      this.mountRegiaDOM();
    }

    if (roleChanged && this.isPresenter) {
      this.sendPresenceHeartbeat();
    }

    // 2. Verifica quali presentatori sono attualmente connessi nella stanza
    const allPlayers = this.getAllPlayers();
    let woxFound = this.localRole === "wox";
    let luxenFound = this.localRole === "luxen";

    for (const p of allPlayers) {
      const r = this.matchPlayerRole(p);
      if (r === "wox") woxFound = true;
      if (r === "luxen") luxenFound = true;
    }

    const prevWox = this.state.woxPresent;
    const prevLuxen = this.state.luxenPresent;

    // Aggiorna presenza (non sovrascrive a false se abbiamo ricevuto un heartbeat recente)
    if (woxFound) this.state.woxPresent = true;
    if (luxenFound) this.state.luxenPresent = true;

    // Se in room multiplayer un presentatore si è scollegato, azzera la sua voce
    if (allPlayers.length > 0) {
      if (!woxFound && prevWox && this.boundRoom) {
        this.state.woxPresent = false;
        this.state.woxVoiceActive = false;
      }
      if (!luxenFound && prevLuxen && this.boundRoom) {
        this.state.luxenPresent = false;
        this.state.luxenVoiceActive = false;
      }
    }

    if (prevWox !== this.state.woxPresent || prevLuxen !== this.state.luxenPresent) {
      this.applyEffectiveAnimationStates();
      this.updateRegiaVisualState();
    }
  }

  // ==========================================================================
  // RILEVAMENTO VOCE AUTOMATICO (MIC LOCALE + STATO VOCE NATIVO ONCYBER)
  // ==========================================================================
  private isOncyberVoiceMutedInDOM(): boolean {
    if (!this.respectOncyberVoiceMute) return false;
    const voiceEls = document.querySelectorAll(`[${VOICE_KEEP_ATTR}="1"]`);
    for (const el of Array.from(voiceEls)) {
      const text = (
        (el.getAttribute("aria-label") || "") +
        " " +
        (el.getAttribute("title") || "") +
        " " +
        (el.className || "")
      ).toLowerCase();
      const ariaPressed = el.getAttribute("aria-pressed");
      if (
        text.includes("unmute") ||
        text.includes("muted") ||
        text.includes("mic off") ||
        text.includes("disattiv") ||
        ariaPressed === "false"
      ) {
        // Evita falsi positivi se c'è scritto "mute microphone" (che indica microfono attualmente attivo)
        if (!text.includes("mute mic") && !text.includes("mute audio")) {
          return true;
        }
      }
    }
    return false;
  }

  private async startLocalMic(): Promise<void> {
    if (this.disposed || this.mic.active || this.mic.starting || !this.isPresenter) return;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return;

    this.mic.starting = true;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
      if (this.disposed) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }

      const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
      const audioCtx: AudioContext = new AudioCtx();
      if (audioCtx.state === "suspended") {
        await audioCtx.resume().catch(() => {});
      }

      const source = audioCtx.createMediaStreamSource(stream);
      const analyser = audioCtx.createAnalyser();
      analyser.fftSize = 512;
      source.connect(analyser);

      this.mic.stream = stream;
      this.mic.audioCtx = audioCtx;
      this.mic.analyser = analyser;
      this.mic.dataArray = new Uint8Array(new ArrayBuffer(analyser.fftSize));
      this.mic.active = true;
      this.mic.needsGesture = false;
      this.mic.isSpeaking = false;
      this.mic.lastVoiceTime = 0;

      this.updateMicButtonUI();
    } catch {
      this.mic.needsGesture = true;
      this.updateMicButtonUI();
    } finally {
      this.mic.starting = false;
    }
  }

  private stopLocalMic(): void {
    if (this.mic.stream) {
      this.mic.stream.getTracks().forEach((t) => t.stop());
    }
    if (this.mic.audioCtx) {
      this.mic.audioCtx.close().catch(() => {});
    }
    this.mic.active = false;
    this.mic.starting = false;
    this.mic.stream = null;
    this.mic.audioCtx = null;
    this.mic.analyser = null;
    this.mic.dataArray = null;

    if (this.mic.isSpeaking) {
      this.mic.isSpeaking = false;
      this.setOwnVoiceSpeaking(false);
    }

    this.updateMicButtonUI();
    if (this.uiRefs.micMeterFill) {
      this.uiRefs.micMeterFill.style.width = "0%";
    }
  }

  private toggleLocalMic(): void {
    if (this.mic.active) {
      this.stopLocalMic();
    } else {
      this.startLocalMic();
    }
  }

  private updateMicButtonUI(): void {
    if (!this.uiRefs.btnMic || !this.uiRefs.micLabel) return;
    this.uiRefs.btnMic.classList.toggle("active", this.mic.active);
    if (this.mic.active) {
      const who = this.localRole === "luxen" ? "Luxen" : "Wox";
      this.uiRefs.micLabel.textContent = `Auto-Mic ${who}: ON`;
    } else if (this.mic.needsGesture) {
      this.uiRefs.micLabel.textContent = "Clicca per Auto-Mic";
    } else {
      this.uiRefs.micLabel.textContent = "Auto-Mic: OFF";
    }
  }

  private updateLocalMic(): void {
    if (!this.isPresenter || !this.mic.active || !this.mic.analyser || !this.mic.dataArray) return;

    if (this.mic.audioCtx && this.mic.audioCtx.state === "suspended") {
      this.mic.audioCtx.resume().catch(() => {});
    }

    const mutedInOncyber = this.isOncyberVoiceMutedInDOM();
    let level = 0;

    if (!mutedInOncyber) {
      this.mic.analyser.getByteTimeDomainData(this.mic.dataArray);
      let sumSq = 0;
      for (let i = 0; i < this.mic.dataArray.length; i++) {
        const norm = (this.mic.dataArray[i] - 128) / 128;
        sumSq += norm * norm;
      }
      const rms = Math.sqrt(sumSq / this.mic.dataArray.length);
      level = Math.min(100, Math.round(rms * 260));
    }

    if (this.uiRefs.micMeterFill) {
      this.uiRefs.micMeterFill.style.width = `${level}%`;
      this.uiRefs.micMeterFill.style.background =
        level >= this.mic.threshold ? "#f97316" : "#4ade80";
    }

    const now = performance.now();
    if (level >= this.mic.threshold) {
      this.mic.lastVoiceTime = now;
      if (!this.mic.isSpeaking) {
        this.mic.isSpeaking = true;
        this.setOwnVoiceSpeaking(true);
      }
    } else if (this.mic.isSpeaking && now - this.mic.lastVoiceTime > this.mic.holdMs) {
      this.mic.isSpeaking = false;
      this.setOwnVoiceSpeaking(false);
    }
  }

  private pollOncyberNativeVoiceSpeaking(): void {
    // Fallback secondario: se Oncyber espone `isSpeaking` / `audioLevel` sugli oggetti player
    const allPlayers = this.getAllPlayers();
    for (const p of allPlayers) {
      const role = this.matchPlayerRole(p);
      if (role !== "wox" && role !== "luxen") continue;

      const nativeSpeaking =
        p.isSpeaking === true ||
        p.speaking === true ||
        p.voice?.isSpeaking === true ||
        p.audio?.isSpeaking === true ||
        p.data?.isSpeaking === true ||
        (typeof p.audioLevel === "number" && p.audioLevel > 0.08);

      const nativeExplicitFalse =
        p.isSpeaking === false ||
        p.speaking === false ||
        p.voice?.isSpeaking === false;

      // Se è un presentatore remoto e Oncyber espone lo stato vocale nativo, applicalo
      if (role !== this.localRole) {
        if (nativeSpeaking) {
          this.applyVoiceSignal(role, true, false);
        } else if (nativeExplicitFalse && !this.boundRoom) {
          this.applyVoiceSignal(role, false, false);
        }
      } else if (!this.mic.active && nativeSpeaking) {
        // Se il presentatore locale non ha attivato getUserMedia ma Oncyber segnala che sta parlando
        this.setOwnVoiceSpeaking(true);
      } else if (!this.mic.active && nativeExplicitFalse) {
        this.setOwnVoiceSpeaking(false);
      }
    }
  }

  private setOwnVoiceSpeaking(speaking: boolean): void {
    if (this.localRole !== "luxen" && this.localRole !== "wox") return;
    this.applyVoiceSignal(this.localRole, speaking, true);
  }

  private applyVoiceSignal(character: CharacterKey, speaking: boolean, shouldBroadcast: boolean): void {
    const changed =
      character === "luxen"
        ? this.state.luxenVoiceActive !== speaking
        : this.state.woxVoiceActive !== speaking;

    if (!changed) return;

    if (character === "luxen") {
      this.state.luxenVoiceActive = speaking;
      this.state.luxenPresent = true;
    } else {
      this.state.woxVoiceActive = speaking;
      this.state.woxPresent = true;
    }
    this.state.updatedAt = Date.now();

    this.applyEffectiveAnimationStates();
    this.updateRegiaVisualState();

    if (shouldBroadcast) {
      this.broadcastMessage(MSG_VOICE, {
        character,
        speaking,
        senderRole: this.localRole,
        updatedAt: this.state.updatedAt,
      });
      this.writeStateToPlayerDataFallback();
    }
  }

  // ==========================================================================
  // LOGICA REGIA E ANIMAZIONI INDIPENDENTI (SOLO / ENTRAMBI INSIEME / SILENZIO)
  // ==========================================================================
  private computeEffectiveStates(): { luxen: CharacterAnimState; wox: CharacterAnimState } {
    const resolve = (mode: ControlMode, voiceActive: boolean): CharacterAnimState => {
      if (mode === "manual_speak") return "speak";
      if (mode === "manual_stand") return "stand";
      return voiceActive ? "speak" : "stand";
    };

    return {
      luxen: resolve(this.state.luxenMode, this.state.luxenVoiceActive),
      wox: resolve(this.state.woxMode, this.state.woxVoiceActive),
    };
  }

  private applyEffectiveAnimationStates(): void {
    const eff = this.computeEffectiveStates();
    this.luxenPlayer?.setState(eff.luxen);
    this.woxPlayer?.setState(eff.wox);
  }

  private setRegiaModes(luxenMode: ControlMode, woxMode: ControlMode): void {
    if (!this.isPresenter) return;
    this.state.luxenMode = luxenMode;
    this.state.woxMode = woxMode;
    this.state.updatedAt = Date.now();

    this.applyEffectiveAnimationStates();
    this.updateRegiaVisualState();

    this.broadcastMessage(MSG_REGIA, {
      luxenMode,
      woxMode,
      senderRole: this.localRole,
      updatedAt: this.state.updatedAt,
    });
    this.writeStateToPlayerDataFallback();
  }

  private triggerShuffleClips(): void {
    if (!this.isPresenter) return;
    const eff = this.computeEffectiveStates();
    this.state.luxenShuffleSeq += 1;
    this.state.woxShuffleSeq += 1;
    this.lastAppliedLuxenShuffle = this.state.luxenShuffleSeq;
    this.lastAppliedWoxShuffle = this.state.woxShuffleSeq;

    this.luxenPlayer?.switchToNextClip(eff.luxen);
    this.woxPlayer?.switchToNextClip(eff.wox);

    this.broadcastMessage(MSG_SHUFFLE, {
      luxenShuffleSeq: this.state.luxenShuffleSeq,
      woxShuffleSeq: this.state.woxShuffleSeq,
      senderRole: this.localRole,
    });
  }

  private updateRegiaVisualState(): void {
    if (!this.regiaMounted) return;
    const { luxenMode, woxMode, luxenVoiceActive, woxVoiceActive, luxenPresent, woxPresent } =
      this.state;

    const isAuto = luxenMode === "auto" && woxMode === "auto";
    const isLuxenOnly = luxenMode === "manual_speak" && woxMode === "manual_stand";
    const isWoxOnly = luxenMode === "manual_stand" && woxMode === "manual_speak";
    const isBoth = luxenMode === "manual_speak" && woxMode === "manual_speak";
    const isStand = luxenMode === "manual_stand" && woxMode === "manual_stand";

    this.uiRefs.btnAuto?.classList.toggle("active", isAuto);
    this.uiRefs.btnLuxen?.classList.toggle("active", isLuxenOnly);
    this.uiRefs.btnWox?.classList.toggle("active", isWoxOnly);
    this.uiRefs.btnBoth?.classList.toggle("active", isBoth);
    this.uiRefs.btnStand?.classList.toggle("active", isStand);

    if (this.uiRefs.pillLuxenPresence) {
      const status = luxenVoiceActive ? "PARLA" : luxenPresent ? "ONLINE" : "OFFLINE";
      this.uiRefs.pillLuxenPresence.textContent = `Luxen: ${status}`;
      this.uiRefs.pillLuxenPresence.classList.toggle("online", luxenPresent && !luxenVoiceActive);
      this.uiRefs.pillLuxenPresence.classList.toggle("speaking", luxenVoiceActive);
    }

    if (this.uiRefs.pillWoxPresence) {
      const status = woxVoiceActive ? "PARLA" : woxPresent ? "ONLINE" : "OFFLINE";
      this.uiRefs.pillWoxPresence.textContent = `Wox: ${status}`;
      this.uiRefs.pillWoxPresence.classList.toggle("online", woxPresent && !woxVoiceActive);
      this.uiRefs.pillWoxPresence.classList.toggle("speaking", woxVoiceActive);
    }
  }

  private applySceneSettingsToDOM(s: SceneSettings): void {
    if (this.rootEl) {
      this.rootEl.style.setProperty("--vs-char-height", `${s.charHeight}%`);
      this.rootEl.style.setProperty("--vs-luxen-left", `${s.luxenX}%`);
      this.rootEl.style.setProperty("--vs-wox-right", `${s.woxX}%`);
    }

    const rgb = hexToRgb(s.chromaColor);
    this.chromaConfig.enabled = s.chromaEnabled;
    this.chromaConfig.r = rgb.r;
    this.chromaConfig.g = rgb.g;
    this.chromaConfig.b = rgb.b;
    this.chromaConfig.tolerance = s.chromaTolerance;
    this.chromaConfig.smoothness = s.chromaSmoothness;

    this.trimConfig.start = s.trimStart;
    this.trimConfig.end = s.trimEnd;

    this.luxenPlayer?.badgeEl.classList.toggle("vs-hidden", !s.showBadges);
    this.woxPlayer?.badgeEl.classList.toggle("vs-hidden", !s.showBadges);

    // Sincronizza i controlli del pannello impostazioni (se montato)
    if (this.regiaMounted) {
      if (this.uiRefs.inpHeight) this.uiRefs.inpHeight.value = String(s.charHeight);
      if (this.uiRefs.valHeight) this.uiRefs.valHeight.textContent = `${s.charHeight}%`;
      if (this.uiRefs.inpLuxenX) this.uiRefs.inpLuxenX.value = String(s.luxenX);
      if (this.uiRefs.valLuxenX) this.uiRefs.valLuxenX.textContent = `${s.luxenX}%`;
      if (this.uiRefs.inpWoxX) this.uiRefs.inpWoxX.value = String(s.woxX);
      if (this.uiRefs.valWoxX) this.uiRefs.valWoxX.textContent = `${s.woxX}%`;
      if (this.uiRefs.chkChroma) this.uiRefs.chkChroma.checked = s.chromaEnabled;
      if (this.uiRefs.inpChromaColor) this.uiRefs.inpChromaColor.value = s.chromaColor;
      if (this.uiRefs.inpChromaTol) this.uiRefs.inpChromaTol.value = String(s.chromaTolerance);
      if (this.uiRefs.valChromaTol) this.uiRefs.valChromaTol.textContent = String(s.chromaTolerance);
      if (this.uiRefs.inpChromaSmooth) this.uiRefs.inpChromaSmooth.value = String(s.chromaSmoothness);
      if (this.uiRefs.valChromaSmooth) this.uiRefs.valChromaSmooth.textContent = String(s.chromaSmoothness);
      if (this.uiRefs.inpTrimStart) this.uiRefs.inpTrimStart.value = String(s.trimStart);
      if (this.uiRefs.valTrimStart) this.uiRefs.valTrimStart.textContent = `${s.trimStart.toFixed(2)}s`;
      if (this.uiRefs.inpTrimEnd) this.uiRefs.inpTrimEnd.value = String(s.trimEnd);
      if (this.uiRefs.valTrimEnd) this.uiRefs.valTrimEnd.textContent = `${s.trimEnd.toFixed(2)}s`;
      if (this.uiRefs.chkBadges) this.uiRefs.chkBadges.checked = s.showBadges;
    }
  }

  // ==========================================================================
  // SINCRONIZZAZIONE MULTIPLAYER (ONCYBER ROOM + PLAYER DATA + BROADCASTCHANNEL)
  // ==========================================================================
  private findActiveRoom(): any {
    const anyOO = OO as any;
    const anyWorld = World as any;
    const anyWin = window as any;

    const candidates = [
      typeof anyOO?.GameClient?.getInstance === "function" ? anyOO.GameClient.getInstance() : null,
      anyOO?.GameClient,
      anyWorld?.room,
      anyWorld?.gameClient,
      anyWorld?.multiplayer,
      anyWorld?.net,
      anyOO?.Room,
      anyOO?.Multiplayer,
      anyWin?.oncyber?.room,
    ];

    for (const c of candidates) {
      if (c && (typeof c.onMessage === "function" || typeof c.send === "function")) {
        return c;
      }
    }
    return null;
  }

  private tryBindMultiplayerRoom(): void {
    const room = this.findActiveRoom();
    if (!room || room === this.boundRoom) return;
    this.boundRoom = room;

    const bind = (type: string, handler: (data: any) => void) => {
      try {
        if (typeof room.onMessage === "function") {
          room.onMessage(type, handler);
        }
      } catch {
        // ignore
      }
    };

    bind(MSG_STATE, (data) => this.handleIncomingFullState(data));
    bind(MSG_VOICE, (data) => this.handleIncomingVoice(data));
    bind(MSG_REGIA, (data) => this.handleIncomingRegia(data));
    bind(MSG_SETTINGS, (data) => this.handleIncomingSettings(data));
    bind(MSG_SHUFFLE, (data) => this.handleIncomingShuffle(data));
    bind(MSG_PRESENCE, (data) => this.handleIncomingPresence(data));
    bind(MSG_SYNC_REQ, () => {
      if (this.isPresenter) {
        this.broadcastFullState();
      }
    });

    if (typeof room.onPlayerJoined === "function") {
      try {
        room.onPlayerJoined(() => {
          if (this.hideAllAvatars) this.hideAllPlayerAvatars();
          if (this.isPresenter) this.broadcastFullState();
        });
      } catch {
        // ignore
      }
    }

    if (typeof room.onPlayerLeft === "function") {
      try {
        room.onPlayerLeft((player: any) => {
          const r = this.matchPlayerRole(player);
          if (r === "luxen") {
            this.state.luxenPresent = false;
            this.state.luxenVoiceActive = false;
            this.applyEffectiveAnimationStates();
            this.updateRegiaVisualState();
          } else if (r === "wox") {
            this.state.woxPresent = false;
            this.state.woxVoiceActive = false;
            this.applyEffectiveAnimationStates();
            this.updateRegiaVisualState();
          }
        });
      } catch {
        // ignore
      }
    }

    // Richiede subito lo stato corrente agli eventuali presentatori/server già presenti
    this.broadcastMessage(MSG_SYNC_REQ, { from: this.localRole });
    if (this.isPresenter) {
      this.sendPresenceHeartbeat();
    }
  }

  private setupBroadcastChannel(): void {
    if (typeof BroadcastChannel === "undefined") return;
    try {
      const ch = new BroadcastChannel("oncyber-virtual-set-sync");
      ch.onmessage = (ev: MessageEvent) => {
        if (this.disposed || !ev.data || typeof ev.data !== "object") return;
        const { type, payload } = ev.data;
        if (type === MSG_STATE) this.handleIncomingFullState(payload);
        else if (type === MSG_VOICE) this.handleIncomingVoice(payload);
        else if (type === MSG_REGIA) this.handleIncomingRegia(payload);
        else if (type === MSG_SETTINGS) this.handleIncomingSettings(payload);
        else if (type === MSG_SHUFFLE) this.handleIncomingShuffle(payload);
        else if (type === MSG_PRESENCE) this.handleIncomingPresence(payload);
        else if (type === MSG_SYNC_REQ && this.isPresenter) this.broadcastFullState();
      };
      this.broadcastChannel = ch;
      ch.postMessage({ type: MSG_SYNC_REQ, payload: { from: this.localRole } });
    } catch {
      // ignore
    }
  }

  private broadcastMessage(type: string, payload: any): void {
    if (this.boundRoom) {
      try {
        if (typeof this.boundRoom.send === "function") {
          this.boundRoom.send(type, payload);
        }
        if (typeof this.boundRoom.broadcast === "function") {
          this.boundRoom.broadcast(type, payload);
        }
      } catch {
        // ignore
      }
    }

    if (this.broadcastChannel) {
      try {
        this.broadcastChannel.postMessage({ type, payload });
      } catch {
        // ignore
      }
    }
  }

  private broadcastFullState(): void {
    this.broadcastMessage(MSG_STATE, {
      ...this.state,
      sceneSettings: { ...this.state.sceneSettings },
    });
  }

  private broadcastSceneSettings(): void {
    this.state.updatedAt = Date.now();
    this.broadcastMessage(MSG_SETTINGS, {
      sceneSettings: { ...this.state.sceneSettings },
      updatedAt: this.state.updatedAt,
    });
    this.writeStateToPlayerDataFallback();
  }

  private sendPresenceHeartbeat(): void {
    if (this.localRole !== "luxen" && this.localRole !== "wox") return;
    this.broadcastMessage(MSG_PRESENCE, {
      role: this.localRole,
      speaking: this.localRole === "luxen" ? this.state.luxenVoiceActive : this.state.woxVoiceActive,
    });
    this.writeStateToPlayerDataFallback();
  }

  private writeStateToPlayerDataFallback(): void {
    if (!this.isPresenter) return;
    const main = this.getMainPlayer();
    if (!main || typeof main !== "object") return;
    try {
      if (main.data && typeof main.data === "object") {
        main.data._vs = {
          role: this.localRole,
          speaking:
            this.localRole === "luxen"
              ? this.state.luxenVoiceActive
              : this.state.woxVoiceActive,
          luxenMode: this.state.luxenMode,
          woxMode: this.state.woxMode,
          sceneSettings: this.state.sceneSettings,
          updatedAt: this.state.updatedAt,
        };
      }
    } catch {
      // ignore
    }
  }

  private pollPlayerDataFallbackSync(): void {
    const allPlayers = this.getAllPlayers();
    const main = this.getMainPlayer();
    for (const p of allPlayers) {
      if (p === main) continue;
      const vs = p?.data?._vs;
      if (!vs || typeof vs !== "object") continue;

      const role = this.matchPlayerRole(p);
      if (role !== "luxen" && role !== "wox") continue;

      if (typeof vs.speaking === "boolean") {
        this.applyVoiceSignal(role, vs.speaking, false);
      }
      if (typeof vs.updatedAt === "number" && vs.updatedAt > this.state.updatedAt) {
        this.state.updatedAt = vs.updatedAt;
        if (vs.luxenMode) this.state.luxenMode = vs.luxenMode;
        if (vs.woxMode) this.state.woxMode = vs.woxMode;
        if (vs.sceneSettings) {
          this.state.sceneSettings = { ...this.state.sceneSettings, ...vs.sceneSettings };
          this.applySceneSettingsToDOM(this.state.sceneSettings);
        }
        this.applyEffectiveAnimationStates();
        this.updateRegiaVisualState();
      }
    }
  }

  private handleIncomingFullState(data: any): void {
    if (!data || typeof data !== "object") return;
    if (data.luxenMode) this.state.luxenMode = data.luxenMode;
    if (data.woxMode) this.state.woxMode = data.woxMode;
    if (typeof data.luxenVoiceActive === "boolean" && this.localRole !== "luxen") {
      this.state.luxenVoiceActive = data.luxenVoiceActive;
    }
    if (typeof data.woxVoiceActive === "boolean" && this.localRole !== "wox") {
      this.state.woxVoiceActive = data.woxVoiceActive;
    }
    if (typeof data.luxenPresent === "boolean") this.state.luxenPresent = data.luxenPresent;
    if (typeof data.woxPresent === "boolean") this.state.woxPresent = data.woxPresent;
    if (data.sceneSettings && typeof data.sceneSettings === "object") {
      this.state.sceneSettings = { ...this.state.sceneSettings, ...data.sceneSettings };
      this.applySceneSettingsToDOM(this.state.sceneSettings);
    }
    this.applyEffectiveAnimationStates();
    this.updateRegiaVisualState();
  }

  private handleIncomingVoice(data: any): void {
    if (!data || (data.character !== "luxen" && data.character !== "wox")) return;
    this.applyVoiceSignal(data.character, Boolean(data.speaking), false);
  }

  private handleIncomingRegia(data: any): void {
    if (!data || typeof data !== "object") return;
    if (data.luxenMode) this.state.luxenMode = data.luxenMode;
    if (data.woxMode) this.state.woxMode = data.woxMode;
    this.applyEffectiveAnimationStates();
    this.updateRegiaVisualState();
  }

  private handleIncomingSettings(data: any): void {
    if (!data || !data.sceneSettings) return;
    this.state.sceneSettings = { ...this.state.sceneSettings, ...data.sceneSettings };
    this.applySceneSettingsToDOM(this.state.sceneSettings);
  }

  private handleIncomingShuffle(data: any): void {
    if (!data || typeof data !== "object") return;
    const eff = this.computeEffectiveStates();
    if (typeof data.luxenShuffleSeq === "number" && data.luxenShuffleSeq > this.lastAppliedLuxenShuffle) {
      this.lastAppliedLuxenShuffle = data.luxenShuffleSeq;
      this.state.luxenShuffleSeq = data.luxenShuffleSeq;
      this.luxenPlayer?.switchToNextClip(eff.luxen);
    }
    if (typeof data.woxShuffleSeq === "number" && data.woxShuffleSeq > this.lastAppliedWoxShuffle) {
      this.lastAppliedWoxShuffle = data.woxShuffleSeq;
      this.state.woxShuffleSeq = data.woxShuffleSeq;
      this.woxPlayer?.switchToNextClip(eff.wox);
    }
  }

  private handleIncomingPresence(data: any): void {
    if (!data || (data.role !== "luxen" && data.role !== "wox")) return;
    if (data.role === "luxen") {
      this.state.luxenPresent = true;
      if (typeof data.speaking === "boolean" && this.localRole !== "luxen") {
        this.state.luxenVoiceActive = data.speaking;
      }
    } else {
      this.state.woxPresent = true;
      if (typeof data.speaking === "boolean" && this.localRole !== "wox") {
        this.state.woxVoiceActive = data.speaking;
      }
    }
    this.applyEffectiveAnimationStates();
    this.updateRegiaVisualState();
  }

  // ==========================================================================
  // LOCKDOWN ONCYBER: AVATAR INVISIBILI + ZERO MOVIMENTO + ZERO AZIONI
  // ==========================================================================
  private hideAvatarEntity(avatar: any): void {
    if (!avatar || typeof avatar !== "object") return;
    try {
      if ("visible" in avatar) avatar.visible = false;
      if ("Visible" in avatar) avatar.Visible = false;
      if ("opacity" in avatar) avatar.opacity = 0;

      const meshCandidates = [
        avatar,
        avatar.object3D,
        avatar.mesh,
        avatar._mesh,
        avatar.group,
        avatar.root,
        avatar.vrm?.scene,
        avatar.nametag,
        avatar.nameTag,
        avatar.label,
      ];

      for (const obj of meshCandidates) {
        if (!obj || typeof obj !== "object") continue;
        if ("visible" in obj) obj.visible = false;
        if (typeof obj.traverse === "function") {
          obj.traverse((child: any) => {
            if (child && "visible" in child) child.visible = false;
          });
        }
      }
    } catch {
      // ignore
    }
  }

  private hideAllPlayerAvatars(): void {
    // 1. Nasconde tutti gli avatar collegati ai PlayerWrapper (locale + remoti)
    const players = this.getAllPlayers();
    for (const p of players) {
      if (p.avatar) {
        this.hideAvatarEntity(p.avatar);
      }
      if (p.avatarReady && typeof p.avatarReady.then === "function" && !p.__vsAvatarHooked) {
        p.__vsAvatarHooked = true;
        p.avatarReady
          .then((av: any) => {
            if (!this.disposed && this.hideAllAvatars) {
              this.hideAvatarEntity(av);
            }
          })
          .catch(() => {});
      }
      try {
        if ("visible" in p) p.visible = false;
      } catch {
        // ignore
      }
    }

    // 2. Nasconde tutti i componenti di tipo "avatar" nella scena di Oncyber
    try {
      const anyComponents = Components as any;
      if (typeof anyComponents?.byType === "function") {
        const avatars = anyComponents.byType("avatar") || [];
        for (const av of avatars) {
          this.hideAvatarEntity(av);
        }
      }
    } catch {
      // ignore
    }
  }

  private disableSingleControl(ctrl: any): void {
    if (!ctrl || typeof ctrl !== "object") return;
    try {
      if (!this.savedControlStates.has(ctrl)) {
        this.savedControlStates.set(ctrl, {
          active: typeof ctrl.active === "boolean" ? ctrl.active : undefined,
          enabled: typeof ctrl.enabled === "boolean" ? ctrl.enabled : undefined,
        });
      }
      if ("active" in ctrl) ctrl.active = false;
      if ("enabled" in ctrl) ctrl.enabled = false;
      if ("disableMovement" in ctrl) ctrl.disableMovement = true;
      if ("usePointerLock" in ctrl) ctrl.usePointerLock = false;
      if (ctrl.actions && typeof ctrl.actions === "object") {
        for (const k of Object.keys(ctrl.actions)) {
          if (typeof ctrl.actions[k] === "boolean") ctrl.actions[k] = false;
          else if (typeof ctrl.actions[k] === "number") ctrl.actions[k] = 0;
        }
      }
    } catch {
      // ignore
    }
  }

  private disableOncyberControls(): void {
    const anyOO = OO as any;
    const anyWorld = World as any;
    const anyWin = window as any;
    const main = this.getMainPlayer();

    const directControls = [
      anyWorld?.controls,
      anyWorld?.cameraControls,
      anyOO?.Controls,
      anyOO?.DefaultControls,
      main?.controls,
      main?.controller,
      main?.characterController,
      anyWin?.oncyber?.controls,
      anyWin?.oncyber?.player,
    ];

    directControls.forEach((c) => this.disableSingleControl(c));

    try {
      const anyComponents = Components as any;
      if (typeof anyComponents?.filter === "function") {
        const ctrlComponents = anyComponents.filter((comp: any) => {
          const t = String(comp?.type || comp?.constructor?.name || "").toLowerCase();
          return (
            t.includes("control") ||
            t.includes("platformer") ||
            t.includes("camera") ||
            t.includes("character")
          );
        });
        if (Array.isArray(ctrlComponents)) {
          ctrlComponents.forEach((c: any) => this.disableSingleControl(c));
        }
      }
    } catch {
      // ignore
    }
  }

  private enforcePositionLock(): void {
    const main = this.getMainPlayer();
    const target = main?.avatar || main;
    if (!target || typeof target !== "object") return;

    try {
      const pos = target.position;
      if (pos && typeof pos.x === "number" && typeof pos.y === "number" && typeof pos.z === "number") {
        if (!this.lockedSpawnPos) {
          this.lockedSpawnPos = { x: pos.x, y: pos.y, z: pos.z };
        } else {
          const dx = pos.x - this.lockedSpawnPos.x;
          const dy = pos.y - this.lockedSpawnPos.y;
          const dz = pos.z - this.lockedSpawnPos.z;
          if (dx * dx + dy * dy + dz * dz > 0.0004) {
            if (typeof pos.set === "function") {
              pos.set(this.lockedSpawnPos.x, this.lockedSpawnPos.y, this.lockedSpawnPos.z);
            } else {
              pos.x = this.lockedSpawnPos.x;
              pos.y = this.lockedSpawnPos.y;
              pos.z = this.lockedSpawnPos.z;
            }
          }
        }
      }

      // Azzera eventuale velocità residua del controller fisico
      const vel = target.velocity || main?.velocity || main?.controls?.controlVelocity;
      if (vel && typeof vel === "object") {
        if (typeof vel.set === "function") vel.set(0, 0, 0);
        else if ("x" in vel) {
          vel.x = 0;
          vel.y = 0;
          vel.z = 0;
        }
      }
    } catch {
      // ignore
    }
  }

  private installPointerLockGuard(): void {
    const exitIfLocked = () => {
      if (document.pointerLockElement && typeof document.exitPointerLock === "function") {
        try {
          document.exitPointerLock();
        } catch {
          // ignore
        }
      }
    };
    exitIfLocked();
    document.addEventListener("pointerlockchange", exitIfLocked);
    this.cleanupCallbacks.push(() => {
      document.removeEventListener("pointerlockchange", exitIfLocked);
    });
  }

  // ==========================================================================
  // BLOCCO INPUT & AZIONI (CONSENTE SOLO VOICE CHAT + REGIA PER PRESENTATORI)
  // ==========================================================================
  private isInsideRegiaUI(target: EventTarget | null): boolean {
    if (!this.isPresenter || !(target instanceof Element)) return false;
    return Boolean(
      target.closest(`#${REGIA_ID}`) ||
        target.closest(`#${SETTINGS_ID}`) ||
        target.closest(`#${FLOAT_SHOW_ID}`)
    );
  }

  private isInsideVoiceChatUI(target: EventTarget | null): boolean {
    if (!(target instanceof Element)) return false;
    if (target.closest(`[${VOICE_KEEP_ATTR}="1"]`)) return true;
    return this.matchesVoiceHeuristic(target);
  }

  private handlePresenterHotkey(e: KeyboardEvent): boolean {
    if (!this.isPresenter) return false;
    const tag = (e.target as HTMLElement | null)?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;

    const key = e.key.toLowerCase();
    if (key === "a") {
      this.setRegiaModes("auto", "auto");
      return true;
    }
    if (key === "1" || key === "l") {
      this.setRegiaModes("manual_speak", "manual_stand");
      return true;
    }
    if (key === "2" || key === "w") {
      this.setRegiaModes("manual_stand", "manual_speak");
      return true;
    }
    if (key === "3" || key === "b") {
      this.setRegiaModes("manual_speak", "manual_speak");
      return true;
    }
    if (key === "0" || key === "s") {
      this.setRegiaModes("manual_stand", "manual_stand");
      return true;
    }
    if (key === "r") {
      this.triggerShuffleClips();
      return true;
    }
    if (key === "m") {
      this.toggleLocalMic();
      return true;
    }
    if (key === "h") {
      this.toggleRegiaHud();
      return true;
    }
    if (key === "f") {
      this.toggleFullscreen();
      return true;
    }
    return false;
  }

  private installInputLockdown(): void {
    const allowedVoiceKey = normalizeName(this.voiceShortcutKey);

    const onKeyEvent = (e: KeyboardEvent) => {
      if (this.disposed) return;

      // Consenti input nei campi della Regia (solo presentatori)
      if (this.isInsideRegiaUI(e.target)) return;

      // Consenti interazioni dentro la Voice Chat di Oncyber
      if (this.isInsideVoiceChatUI(e.target)) return;

      // Consenti eventuale scorciatoia nativa Voice Chat configurata (es. "v")
      if (allowedVoiceKey && e.key.toLowerCase() === allowedVoiceKey) return;

      // Scorciatoie Regia (solo su keydown e solo per @andrearotondo / Luxen_presentatore)
      if (e.type === "keydown" && this.handlePresenterHotkey(e)) {
        e.preventDefault();
        e.stopImmediatePropagation();
        return;
      }

      // Blocca TUTTI gli altri tasti (WASD, frecce, spazio, jump, emote, chat testuale, azioni)
      e.preventDefault();
      e.stopImmediatePropagation();
    };

    const onPointerEvent = (e: Event) => {
      if (this.disposed) return;

      // Consenti click nella Regia (solo presentatori)
      if (this.isInsideRegiaUI(e.target)) return;

      // Consenti click sulla Voice Chat di Oncyber
      if (this.isInsideVoiceChatUI(e.target)) return;

      // Blocca interazioni con la scena 3D (orbit camera, click-to-move, interazioni oggetti)
      if (e.type === "wheel" || e.type === "contextmenu" || e.type === "touchmove") {
        e.preventDefault();
      }
      e.stopImmediatePropagation();
    };

    const keyEvents: Array<"keydown" | "keyup" | "keypress"> = ["keydown", "keyup", "keypress"];
    const pointerEvents = [
      "mousedown",
      "mouseup",
      "pointerdown",
      "pointerup",
      "click",
      "dblclick",
      "wheel",
      "contextmenu",
      "touchstart",
      "touchmove",
    ];

    keyEvents.forEach((ev) => window.addEventListener(ev, onKeyEvent, { capture: true }));
    pointerEvents.forEach((ev) => window.addEventListener(ev, onPointerEvent, { capture: true }));

    this.cleanupCallbacks.push(() => {
      keyEvents.forEach((ev) => window.removeEventListener(ev, onKeyEvent, { capture: true }));
      pointerEvents.forEach((ev) => window.removeEventListener(ev, onPointerEvent, { capture: true }));
    });
  }

  // ==========================================================================
  // PRESERVAZIONE CHAT VOCALE NATIVA DI ONCYBER SOPRA L'OVERLAY FULLSCREEN
  // ==========================================================================
  private matchesVoiceHeuristic(el: Element): boolean {
    if (el.closest(`#${ROOT_ID}`)) return false;

    const customSelector = String(this.voiceButtonSelector || "").trim();
    if (customSelector) {
      try {
        if (el.matches(customSelector) || el.closest(customSelector)) return true;
      } catch {
        // selettore non valido, ignora
      }
    }

    const attrs = [
      el.getAttribute("aria-label") || "",
      el.getAttribute("title") || "",
      el.getAttribute("data-testid") || "",
      el.getAttribute("id") || "",
      typeof el.className === "string" ? el.className : "",
    ]
      .join(" ")
      .toLowerCase();

    return (
      /\b(voice|mic|microphone|unmute|mute-audio|voice-chat|voicechat|spatial-audio)\b/.test(attrs) ||
      attrs.includes("voice_chat") ||
      attrs.includes("voice-toggle") ||
      attrs.includes("mic-button") ||
      attrs.includes("microphone")
    );
  }

  private preserveOncyberVoiceUI(): void {
    const customSelector = String(this.voiceButtonSelector || "").trim();
    const baseSelectors = [
      'button[aria-label*="voice" i]',
      'button[aria-label*="mic" i]',
      'button[aria-label*="mute" i]',
      'button[title*="voice" i]',
      'button[title*="mic" i]',
      'button[title*="mute" i]',
      '[data-testid*="voice" i]',
      '[data-testid*="mic" i]',
      '[class*="voice-chat" i]',
      '[class*="voiceChat" i]',
      '[class*="micButton" i]',
      '[class*="mic-btn" i]',
      '[id*="voice" i]',
    ];
    if (customSelector) baseSelectors.push(customSelector);

    let candidates: Element[] = [];
    try {
      candidates = Array.from(document.querySelectorAll(baseSelectors.join(",")));
    } catch {
      candidates = [];
    }

    const voiceElements = candidates.filter(
      (el) => !el.closest(`#${ROOT_ID}`) && el.tagName !== "CANVAS"
    );

    const liftedAncestors = new Set<Element>();

    for (const el of voiceElements) {
      el.setAttribute(VOICE_KEEP_ATTR, "1");

      // Eleva gli antenati con stacking context basso affinché il bottone voice resti sopra l'overlay
      let parent = el.parentElement;
      while (parent && parent !== document.body && parent !== document.documentElement) {
        if (parent.id === ROOT_ID) break;
        const style = window.getComputedStyle(parent);
        if (style.position !== "static") {
          parent.setAttribute(VOICE_KEEP_ATTR, "ancestor");
          liftedAncestors.add(parent);
        }
        parent = parent.parentElement;
      }
    }

    // Se richiesto, nasconde i pulsanti fratelli non-voice dentro gli antenati HUD elevati
    if (this.isolateVoiceChatOnly && liftedAncestors.size > 0) {
      liftedAncestors.forEach((anc) => {
        Array.from(anc.children).forEach((child) => {
          if (child.id === ROOT_ID || child.tagName === "CANVAS") return;
          const containsVoice =
            child.getAttribute(VOICE_KEEP_ATTR) === "1" ||
            child.getAttribute(VOICE_KEEP_ATTR) === "ancestor" ||
            Boolean(child.querySelector(`[${VOICE_KEEP_ATTR}="1"]`));
          if (!containsVoice) {
            child.setAttribute(HUD_HIDE_ATTR, "1");
          }
        });
      });
    }
  }

  private installVoiceDomObserver(): void {
    if (typeof MutationObserver === "undefined") return;
    let scheduled = false;
    const observer = new MutationObserver(() => {
      if (scheduled || this.disposed) return;
      scheduled = true;
      requestAnimationFrame(() => {
        scheduled = false;
        if (!this.disposed) {
          this.preserveOncyberVoiceUI();
        }
      });
    });
    observer.observe(document.body, { childList: true, subtree: true });
    this.domObserver = observer;
  }
}
