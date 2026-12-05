import * as AWE from "@awe/scripting";
import { ScriptComponent, World, Components } from "@awe/scripting";

type CharKey = "luxen" | "wox";
type AnimState = "speak" | "stand" | "wait";
type FullscreenKind = "attendono" | "zoom" | "campomedio" | "intro";
type Role = "luxen" | "wox" | "spectator";
type Mode = "auto" | "manual_speak" | "manual_stand";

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
  showParticipants: boolean;
  autoZoom: boolean;
  fpsReduceEnabled: boolean;
  fpsReduceTarget: number;
}

const BASE_URL = "https://raw.githubusercontent.com/wox76/virtual_set/main/";
const WOX_USER = "@andrearotondo";
const LUXEN_USERS = ["@LuxenLab", "Luxen_presentatore"];

const ASSETS = {
  background: `${BASE_URL}background.jpg`,
  intro: [`${BASE_URL}asset/puntigeek_intro.mp4`],
  attendono: [
    `${BASE_URL}asset/luxen_wox_attendono02.mp4`,
    `${BASE_URL}asset/luxen_wox_attendono03.mp4`,
    `${BASE_URL}asset/luxen_wox_attendono04.mp4`,
  ],
  luxen: {
    speak: [
      `${BASE_URL}asset/luxen_speak01.mp4`,
      `${BASE_URL}asset/luxen_speak02.mp4`,
      `${BASE_URL}asset/luxen_speak03.mp4`,
    ],
    stand: [
      `${BASE_URL}asset/luxen01_stand.mp4`,
      `${BASE_URL}asset/luxen02_stand.mp4`,
      `${BASE_URL}asset/luxen03_stand.mp4`,
    ],
    wait: [
      `${BASE_URL}asset/luxen_wait01.mp4`,
      `${BASE_URL}asset/luxen_wait02.mp4`,
    ],
    zoom: [
      `${BASE_URL}asset/luxen_zoom01.mp4`,
      `${BASE_URL}asset/luxen_zoom02.mp4`,
      `${BASE_URL}asset/luxen_zoom03.mp4`,
    ],
    campomedio: [
      `${BASE_URL}asset/luxen_campomedio01.mp4`,
      `${BASE_URL}asset/luxen_campomedio02.mp4`,
      `${BASE_URL}asset/luxen_campomedio03.mp4`,
    ],
  },
  wox: {
    speak: [
      `${BASE_URL}asset/wox01_speak.mp4`,
      `${BASE_URL}asset/wox02_speak.mp4`,
      `${BASE_URL}asset/wox03_speak.mp4`,
    ],
    stand: [
      `${BASE_URL}asset/wox_stand01.mp4`,
      `${BASE_URL}asset/wox_stand02.mp4`,
      `${BASE_URL}asset/wox_stand03.mp4`,
    ],
    wait: [
      `${BASE_URL}asset/wox_wait01.mp4`,
      `${BASE_URL}asset/wox_wait02.mp4`,
    ],
    zoom: [
      `${BASE_URL}asset/wox_zoom01.mp4`,
      `${BASE_URL}asset/wox_zoom02.mp4`,
      `${BASE_URL}asset/wox_zoom03.mp4`,
    ],
    campomedio: [
      `${BASE_URL}asset/wox_campomedio01.mp4`,
      `${BASE_URL}asset/wox_campomedio02.mp4`,
      `${BASE_URL}asset/wox_campomedio03.mp4`,
    ],
  },
};

const ROOT_ID = "vs-oncyber-root";
const STYLE_ID = "vs-oncyber-styles";
const SPLASH_ID = "vs-splash-cover";
const SPLASH_STYLE_ID = "vs-splash-style";
const REGIA_ID = "vs-regia-root";
const SETTINGS_ID = "vs-settings-panel";
const FLOAT_ID = "vs-floating-show-btn";
const STAGE_PART_ID = "vs-stage-part";
const CLOSED_GATE_ID = "vs-closed-gate";
const VOICE_ATTR = "data-vs-voice-keep";
const HIDE_ATTR = "data-vs-hud-hidden";
const LIFT_ATTR = "data-vs-hud-lift";

const norm = (v: unknown) =>
  typeof v === "string" ? v.trim().replace(/^@+/, "").toLowerCase() : "";

function hexToRgb(hex: string) {
  const n = parseInt(hex.replace("#", ""), 16);
  return Number.isNaN(n)
    ? { r: 0, g: 255, b: 0 }
    : { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}

function waitFrame(v: HTMLVideoElement, cb: () => void) {
  const av = v as any;
  if (typeof av.requestVideoFrameCallback === "function") {
    av.requestVideoFrameCallback(() => cb());
  } else {
    requestAnimationFrame(() => requestAnimationFrame(cb));
  }
}

class CharacterPlayer {
  private activeIdx = 0;
  public state: AnimState | null = null;
  private currentClip: string | null = null;
  private preloadedClip: string | null = null;
  private preloadedState: AnimState | null = null;
  private isSwitching = false;
  private token = 0;
  private reversing = false;
  private holdFrame = false;
  private lastRevTs = 0;
  private lastRevTime = 0;
  private revFrames: Array<{ canvas: HTMLCanvasElement; time: number }> = [];
  private lastCapTs = 0;
  private lastDrawTs = 0;
  private hasFirst = false;
  private cfCanvas = document.createElement("canvas");
  private cfCtx = this.cfCanvas.getContext("2d")!;
  private cfStart = 0;
  private cfActive = false;
  private disposed = false;

  constructor(
    public readonly name: string,
    public readonly slotEl: HTMLElement,
    private readonly videos: [HTMLVideoElement, HTMLVideoElement],
    public readonly canvas: HTMLCanvasElement,
    public readonly badgeEl: HTMLElement,
    private readonly clips: { speak: string[]; stand: string[]; wait: string[] },
    private readonly chroma: { enabled: boolean; r: number; g: number; b: number; tolerance: number; smoothness: number },
    private readonly trim: { start: number; end: number },
    private readonly fpsReduce: { enabled: boolean; fps: number },
    private readonly onClipEnded?: (st: AnimState) => void
  ) {
    this.videos.forEach((v, idx) => {
      v.crossOrigin = "anonymous";
      v.muted = true;
      v.playsInline = true;
      v.preload = "auto";
      v.addEventListener("ended", () => {
        if (!this.disposed && idx === this.activeIdx && !this.isSwitching && !this.reversing && this.state) {
          this.onClipEnded?.(this.state);
          this.switchToNextClip(this.state);
        }
      });
    });
  }

  private get ctx() {
    return this.canvas.getContext("2d", { willReadFrequently: true })!;
  }
  private get activeVideo() {
    return this.videos[this.activeIdx];
  }
  private get standbyVideo() {
    return this.videos[1 - this.activeIdx];
  }

  ensurePlaying() {
    if (!this.disposed && !this.reversing && this.activeVideo.src && this.activeVideo.paused) {
      this.activeVideo.play().catch(() => {});
    }
  }

  private pick(list: string[], avoid: string | null) {
    if (!list.length) return null;
    if (list.length === 1) return list[0];
    const pool = avoid ? list.filter((c) => c !== avoid) : list;
    const arr = pool.length ? pool : list;
    return arr[Math.floor(Math.random() * arr.length)];
  }

  private snapCF() {
    if (!this.hasFirst || !this.canvas.width || !this.canvas.height) return;
    this.cfCanvas.width = this.canvas.width;
    this.cfCanvas.height = this.canvas.height;
    this.cfCtx.clearRect(0, 0, this.cfCanvas.width, this.cfCanvas.height);
    this.cfCtx.drawImage(this.canvas, 0, 0);
    this.cfStart = performance.now();
    this.cfActive = true;
  }

  private pushRev(src: HTMLVideoElement | HTMLCanvasElement, w: number, h: number, time: number) {
    if (!w || !h) return;
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    c.getContext("2d")?.drawImage(src, 0, 0, w, h);
    this.revFrames.push({ canvas: c, time });
    if (this.revFrames.length > 45) this.revFrames.shift();
  }

  private draw(src: HTMLVideoElement | HTMLCanvasElement, w: number, h: number, now = performance.now()) {
    if (!w || !h) return;
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    const ctx = this.ctx;
    ctx.drawImage(src, 0, 0, w, h);
    this.hasFirst = true;

    if (this.chroma.enabled) {
      try {
        const frame = ctx.getImageData(0, 0, w, h);
        const d = frame.data;
        const { r: kr, g: kg, b: kb, tolerance, smoothness } = this.chroma;
        const tolSq = tolerance * tolerance;
        const softSq = (tolerance + smoothness) * (tolerance + smoothness);
        for (let i = 0; i < d.length; i += 4) {
          const distSq = (d[i] - kr) ** 2 + (d[i + 1] - kg) ** 2 + (d[i + 2] - kb) ** 2;
          if (distSq <= tolSq) d[i + 3] = 0;
          else if (smoothness > 0 && distSq < softSq) {
            const a = (Math.sqrt(distSq) - tolerance) / smoothness;
            d[i + 3] = Math.round(d[i + 3] * Math.max(0, Math.min(1, a)));
          }
        }
        ctx.putImageData(frame, 0, 0);
      } catch {
        this.chroma.enabled = false;
      }
    }

    if (this.cfActive) {
      const elapsed = now - this.cfStart;
      if (elapsed >= 180) this.cfActive = false;
      else {
        ctx.save();
        ctx.globalAlpha = Math.max(0, 1 - elapsed / 180);
        ctx.drawImage(this.cfCanvas, 0, 0, w, h);
        ctx.restore();
      }
    }
  }

  setState(next: AnimState) {
    if (this.disposed) return;
    if (next === "speak" && this.reversing) {
      this.reversing = false;
      this.state = "speak";
      this.slotEl.dataset.state = "speak";
      this.badgeEl.textContent = `${this.name.toUpperCase()} · SPEAK`;
      const v = this.activeVideo;
      this.holdFrame = true;
      const resume = () => {
        if (this.disposed || this.state !== "speak") return;
        const unlock = () => waitFrame(v, () => { if (this.state === "speak" && !this.reversing) this.holdFrame = false; });
        const p = v.play();
        if (p?.then) p.then(unlock).catch(unlock);
        else unlock();
      };
      if (Math.abs(v.currentTime - this.lastRevTime) > 0.03) {
        v.addEventListener("seeked", resume, { once: true });
        try { v.currentTime = this.lastRevTime; } catch { resume(); }
      } else resume();
      return;
    }
    if (this.reversing && (next === "stand" || next === "wait")) {
      this.state = next;
      this.slotEl.dataset.state = next;
      if (this.preloadedState !== next) this.preload(next);
      return;
    }
    if (this.state === next && !this.reversing) return;

    if ((next === "stand" || next === "wait") && this.state === "speak" && !this.isSwitching) {
      const v = this.activeVideo;
      // Reverse rapido solo per interventi brevi (< 1.2s); per frasi lunghe passa subito in crossfade morbido
      if (v && v.readyState >= 2 && isFinite(v.duration) && v.currentTime > this.trim.start + 0.04 && v.currentTime < Math.min(1.2, v.duration * 0.45) && this.revFrames.length > 1) {
        if (v.videoWidth > 0) this.pushRev(v, v.videoWidth, v.videoHeight, v.currentTime);
        this.cfActive = false;
        this.reversing = true;
        this.holdFrame = true;
        this.lastRevTs = performance.now();
        this.lastRevTime = v.currentTime;
        this.state = next;
        this.slotEl.dataset.state = next;
        this.badgeEl.textContent = `${this.name.toUpperCase()} · REVERSE`;
        v.pause();
        this.preload(next);
        return;
      }
    }

    this.revFrames = [];
    this.reversing = false;
    this.state = next;
    this.slotEl.dataset.state = next;
    this.badgeEl.textContent = `${this.name.toUpperCase()} · ${next.toUpperCase()}`;
    this.switchToNextClip(next);
  }

  private preload(st: AnimState) {
    const next = this.pick(this.clips[st], this.currentClip);
    if (!next) return;
    const tk = this.token;
    const sb = this.standbyVideo;
    this.preloadedClip = next;
    this.preloadedState = st;
    sb.pause();
    sb.crossOrigin = "anonymous";
    sb.src = next;
    sb.load();
    sb.addEventListener("loadedmetadata", () => {
      if (this.disposed || tk !== this.token || sb !== this.standbyVideo) return;
      const s = Math.min(this.trim.start, Math.max(0, (sb.duration || 1) - 0.1));
      if (s > 0) try { sb.currentTime = s; } catch {}
    }, { once: true });
  }

  switchToNextClip(st: AnimState) {
    if (this.disposed) return;
    const tk = ++this.token;
    this.isSwitching = true;
    const canPre = this.preloadedState === st && this.preloadedClip && this.preloadedClip !== this.currentClip;
    const clip = canPre ? this.preloadedClip : this.pick(this.clips[st], this.currentClip);
    if (!clip) { this.isSwitching = false; this.holdFrame = false; return; }

    const shortName = clip.split("/").pop() || clip;
    console.log(`[VirtualSet] ${this.name} -> ${st} (${shortName})`);

    const nv = this.standbyVideo;
    const pv = this.activeVideo;

    const startPlay = () => {
      if (this.disposed || tk !== this.token) return;
      const fin = () => {
        if (this.disposed || tk !== this.token) return;
        waitFrame(nv, () => {
          if (this.disposed || tk !== this.token) return;
          this.snapCF();
          this.lastDrawTs = performance.now();
          this.draw(nv, nv.videoWidth, nv.videoHeight, this.lastDrawTs);
          pv.pause();
          this.activeIdx = 1 - this.activeIdx;
          this.currentClip = clip;
          this.isSwitching = false;
          this.holdFrame = false;
          this.revFrames = [];
          this.badgeEl.textContent = `${this.name.toUpperCase()} · ${st.toUpperCase()} (${shortName})`;
          if (this.state === "speak" && nv.videoWidth > 0) {
            this.pushRev(nv, nv.videoWidth, nv.videoHeight, nv.currentTime);
            this.lastCapTs = performance.now();
          }
          if (this.state) this.preload(this.state);
        });
      };
      const p = nv.play();
      if (p?.then) p.then(fin).catch(fin);
      else fin();
    };

    const seekAndPlay = () => {
      if (this.disposed || tk !== this.token) return;
      const s = Math.min(this.trim.start, Math.max(0, (nv.duration || 1) - 0.1));
      if (nv.seeking || Math.abs(nv.currentTime - s) > 0.02) {
        nv.addEventListener("seeked", startPlay, { once: true });
        if (!nv.seeking) try { nv.currentTime = s; } catch { startPlay(); }
      } else startPlay();
    };

    const onError = () => {
      if (this.disposed || tk !== this.token) return;
      console.warn(`[VirtualSet] Errore caricamento clip ${this.name} (${shortName}):`, nv.error);
      this.isSwitching = false;
      this.holdFrame = false;
      this.preloadedClip = null;
      this.preloadedState = null;
    };

    if (canPre && nv.readyState >= 2) seekAndPlay();
    else {
      nv.addEventListener("loadeddata", seekAndPlay, { once: true });
      nv.addEventListener("error", onError, { once: true });
      nv.crossOrigin = "anonymous";
      nv.src = clip;
      nv.load();
    }
  }

  tick(now: number) {
    if (this.disposed) return;
    if (this.reversing) {
      const stepInterval = this.fpsReduce.enabled
        ? Math.max(33, 1000 / Math.max(1, this.fpsReduce.fps))
        : 33;
      const elapsed = now - this.lastRevTs;
      if (elapsed < stepInterval) return;
      this.lastRevTs = now;
      // Reverse a velocità 2x per rientrare rapidamente in stand/wait appena finisce l'audio
      const popCount = Math.max(1, Math.round((elapsed / 33) * 2));
      let f: { canvas: HTMLCanvasElement; time: number } | undefined;
      for (let i = 0; i < popCount; i++) {
        const nextF = this.revFrames.pop();
        if (!nextF) {
          if (i === 0) f = undefined;
          break;
        }
        f = nextF;
      }
      if (!f) {
        this.reversing = false;
        this.holdFrame = true;
        const target: AnimState = this.state || "wait";
        this.badgeEl.textContent = `${this.name.toUpperCase()} · ${target.toUpperCase()}`;
        this.switchToNextClip(target);
        return;
      }
      this.lastDrawTs = now;
      this.draw(f.canvas, f.canvas.width, f.canvas.height, now);
      this.lastRevTime = f.time;
      return;
    }
    if (this.holdFrame) return;
    const v = this.activeVideo;
    if (v && v.readyState >= 2 && v.videoWidth > 0 && this.hasFirst) {
      const interval = this.fpsReduce.enabled ? 1000 / Math.max(1, this.fpsReduce.fps) : 0;
      const elapsed = now - this.lastDrawTs;
      if (!interval || elapsed >= interval) {
        this.lastDrawTs = interval && elapsed < interval * 2 ? now - (elapsed % interval) : now;
        this.draw(v, v.videoWidth, v.videoHeight, now);
      }
      if (this.state === "speak" && !this.isSwitching && !v.paused && v.currentTime <= 1.35 && now - this.lastCapTs >= 33) {
        this.lastCapTs = now;
        this.pushRev(v, v.videoWidth, v.videoHeight, v.currentTime);
      }
    }
    if (!this.isSwitching && this.state && v && !v.paused && isFinite(v.duration) && v.duration - v.currentTime <= this.trim.end) {
      this.onClipEnded?.(this.state);
      this.switchToNextClip(this.state);
    }
  }

  dispose() {
    this.disposed = true;
    this.token++;
    this.videos.forEach((v) => { v.pause(); v.removeAttribute("src"); v.load(); });
  }
}

export default class MyGame extends ScriptComponent {
  static config = { title: "VirtualSet" };

  private initialized = false;
  private disposed = false;
  private rootEl: HTMLDivElement | null = null;
  private styleEl: HTMLStyleElement | null = null;
  private regiaEl: HTMLElement | null = null;
  private settingsEl: HTMLElement | null = null;
  private floatBtn: HTMLButtonElement | null = null;
  private stagePartEl: HTMLElement | null = null;
  private closedGateEl: HTMLElement | null = null;
  private roomOpen = false;
  private muteAll = false;
  private receivedRoomOpenState = false;
  private lastParticipantCount = -1;
  private luxen: CharacterPlayer | null = null;
  private wox: CharacterPlayer | null = null;

  private chroma = { enabled: false, r: 0, g: 255, b: 0, tolerance: 75, smoothness: 25 };
  private trim = { start: 0.08, end: 0.12 };
  private fpsReduce = { enabled: false, fps: 10 };
  private settings: SceneSettings = {
    charHeight: 100, luxenX: 0, woxX: 0,
    chromaEnabled: false, chromaColor: "#00ff00", chromaTolerance: 75, chromaSmoothness: 25,
    trimStart: 0.08, trimEnd: 0.12, showBadges: false, showParticipants: true, autoZoom: true,
    fpsReduceEnabled: false, fpsReduceTarget: 10,
  };

  private luxenMode: Mode = "auto";
  private woxMode: Mode = "auto";
  private luxenVoice = false;
  private woxVoice = false;
  private localRole: Role = "spectator";
  private isPresenter = false;
  private roleResolved = false;
  private started = false;
  private regiaMounted = false;
  private hudHidden = false;
  private popoutWin: Window | null = null;
  private popoutClosing = false;
  private popoutKeyHandler: ((e: KeyboardEvent) => void) | null = null;
  private lastAppliedUiKey = "";
  private loggedOouiDiag = false;
  private loggedAgoraDiag = false;
  private lastCheckTs = 0;

  private mic = {
    active: false, starting: false, needsGesture: false,
    stream: null as MediaStream | null, ctx: null as AudioContext | null,
    analyser: null as AnalyserNode | null, data: null as any,
    threshold: 12, holdMs: 650, lastTs: 0, speaking: false,
  };

  // Screen share nativo di Oncyber (Agora)
  private boundAgora: any = null;
  private autoVoiceTriggered = false;
  private agoraScreenVideos = new Map<string, HTMLVideoElement>();
  private screenCanvas: HTMLCanvasElement | null = null;
  private screenLayer: HTMLElement | null = null;

  // Zoom fullscreen dinamico (16:9 sincronizzato in multiplayer)
  private zoomLayer: HTMLElement | null = null;
  private zoomVideo: HTMLVideoElement | null = null;
  private zoomCanvas: HTMLCanvasElement | null = null;
  private zoomBadge: HTMLElement | null = null;
  private zoom = {
    active: false,
    visible: false,
    kind: "attendono" as FullscreenKind,
    ch: "luxen" as CharKey,
    clipIdx: 0,
    startOffset: 0,
    seq: 0,
    token: 0,
    manual: false,
    lastAttendonoIdx: -1,
    lastIdx: { luxen: -1, wox: -1 } as Record<CharKey, number>,
    lastCampoIdx: { luxen: -1, wox: -1 } as Record<CharKey, number>,
    lastShotKind: { luxen: "campomedio", wox: "campomedio" } as Record<CharKey, "zoom" | "campomedio">,
    nextAutoTs: 0,
    speakViewUntilTs: 0,
    silentSinceTs: 0,
    lastDrawTs: 0,
  };

  // Room Colyseus nativa di Oncyber (GameClient.room)
  private boundRoom: any = null;
  private readonly peerId =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `vs_${Math.random().toString(36).slice(2)}_${Date.now().toString(36)}`;
  private presencePeers = new Map<string, { ts: number; sid?: string }>();
  private presenceTimer: number | null = null;
  private lockedPos: { x: number; y: number; z: number } | null = null;
  private cleanups: Array<() => void> = [];
  private rafId: number | null = null;

  onReady = () => {
    // Copre solo visivamente la scena 3D con lo sfondo dello studio lasciando passare tutti i click (pointer-events:none)
    this.mountSplash();
  };
  onStart = () => {
    this.started = true;
    this.removeSplash();
    document.body.classList.remove("vs-menu");
    this.boot();
    this.refreshRole();
    this.syncStreamComponent();
    this.applyOncyberUI(true);
    this.bindAgora();
    this.bindRoom();
    this.preserveVoiceUI();
    this.unlockMediaOnEnter();
    this.autoEnableNativeVoiceMic();
    try {
      if (!document.fullscreenElement) {
        const el = document.documentElement as any;
        (el.requestFullscreen?.() || el.webkitRequestFullscreen?.())?.catch?.(() => {});
      }
    } catch {}
    try { (screen as any)?.orientation?.lock?.("landscape")?.catch?.(() => {}); } catch {}
  };

  private unlockMediaOnEnter() {
    // Sblocca subito audio/video del browser al click su "Clicca per entrare" (sia spettatori che presentatori)
    try {
      this.luxen?.ensurePlaying();
      this.wox?.ensurePlaying();
      if (this.zoom.active && this.zoomVideo?.src && this.zoomVideo.paused) {
        this.zoomVideo.play().catch(() => {});
      }
      if (this.mic.ctx && this.mic.ctx.state === "suspended") {
        this.mic.ctx.resume().catch(() => {});
      }
      document.querySelectorAll("audio").forEach((a) => {
        try {
          if (a.paused && (a.srcObject || a.src)) a.play().catch(() => {});
        } catch {}
      });
      this.ensureAgoraRemoteAudioPlaying();
    } catch {}
  }

  private ensureAgoraRemoteAudioPlaying() {
    try {
      const client = this.boundAgora?.client;
      const remoteUsers = client?.remoteUsers;
      if (Array.isArray(remoteUsers)) {
        for (const u of remoteUsers) {
          try {
            if (u?.hasAudio && u?.audioTrack && typeof u.audioTrack.play === "function") {
              if (!u.audioTrack.isPlaying) u.audioTrack.play();
            }
          } catch {}
        }
      }
      // Assicura che eventuali <audio> creati da Agora non siano mutati o in pausa
      document.querySelectorAll("audio").forEach((a) => {
        try {
          if (a.muted) a.muted = false;
          if (a.volume < 1) a.volume = 1;
          if (a.paused && (a.srcObject || a.src)) a.play().catch(() => {});
        } catch {}
      });
    } catch {}
  }

  private autoEnableNativeVoiceMic() {
    if (!this.started || !this.isPresenter || this.autoVoiceTriggered || this.disposed) return;
    this.autoVoiceTriggered = true;

    // 1. Avvia Auto-Mic per le animazioni se non già attivo
    if (!this.mic.active && !this.mic.starting) {
      this.startMic();
    }

    // 2. Prova ad attivare il microfono nativo Voice Chat di Oncyber (Agora / Stream)
    const tryEnable = () => {
      if (this.disposed || !this.isPresenter) return;
      try {
        const agora = this.boundAgora;
        if (agora) {
          if (typeof agora.unmuteAudio === "function") { agora.unmuteAudio(); return; }
          if (typeof agora.enableAudio === "function") { agora.enableAudio(); return; }
          if (typeof agora.setAudioMuted === "function") { agora.setAudioMuted(false); return; }
          if (typeof agora.setMuted === "function") { agora.setMuted(false); return; }
        }
        // Fallback: cerca il pulsante microfono nativo nella barra di Oncyber se è attualmente mutato/spento
        const btns = Array.from(document.querySelectorAll('button, [role="button"]')) as HTMLElement[];
        for (const btn of btns) {
          if (btn.closest(`#${ROOT_ID},#${REGIA_ID},#${SETTINGS_ID},#${FLOAT_ID}`)) continue;
          const label = `${btn.getAttribute("aria-label") || ""} ${btn.getAttribute("title") || ""} ${btn.textContent || ""}`.toLowerCase();
          if (!/(mic|microfon|voice|audio|mute|unmute)/.test(label)) continue;
          if (/screen|share|condividi/.test(label)) continue;
          const isMuted =
            btn.getAttribute("aria-pressed") === "false" ||
            /unmute|attiva|muted|off|disattiv/.test(label);
          if (isMuted) {
            btn.click();
            return;
          }
        }
      } catch {}
    };

    tryEnable();
    setTimeout(tryEnable, 900);
  }

  private mountSplash() {
    if (this.initialized || this.disposed) return;
    this.removeSplash();

    const st = document.createElement("style");
    st.id = SPLASH_STYLE_ID;
    st.textContent = `
      @keyframes vs-pulse{0%,100%{transform:scale(1);opacity:.96}50%{transform:scale(1.04);opacity:1}}
      #${SPLASH_ID}{position:fixed;inset:0;width:100vw;height:100vh;z-index:2147483647;pointer-events:none;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:18px;padding:24px;background:#0b0e14 url("${ASSETS.background}") center/cover no-repeat}
      #${SPLASH_ID} .vs-enter-cta{padding:22px 48px;border-radius:999px;background:rgba(10,14,22,.78);border:2px solid rgba(255,255,255,.38);backdrop-filter:blur(10px);box-shadow:0 16px 48px rgba(0,0,0,.65);color:#fff;font-family:system-ui,-apple-system,sans-serif;font-size:clamp(30px,5vw,60px);font-weight:800;letter-spacing:.02em;text-align:center;text-shadow:0 4px 20px rgba(0,0,0,.7);animation:vs-pulse 2s ease-in-out infinite;pointer-events:none;user-select:none}
      #${SPLASH_ID} .vs-enter-hint{padding:12px 24px;border-radius:14px;background:rgba(10,14,22,.82);border:1px solid rgba(255,255,255,.28);backdrop-filter:blur(8px);box-shadow:0 8px 28px rgba(0,0,0,.55);color:#f1f5f9;font-family:system-ui,-apple-system,sans-serif;font-size:clamp(14px,2.2vw,20px);font-weight:700;text-align:center;max-width:640px;line-height:1.4;pointer-events:none;user-select:none}
    `;
    document.head.appendChild(st);

    const el = document.createElement("div");
    el.id = SPLASH_ID;
    el.innerHTML = `<div class="vs-enter-cta">Clicca per entrare</div><div class="vs-enter-hint">🎙️ Una volta dentro, premi il bottone MICROFONO in basso a sinistra per sentire l'audio e parlare</div>`;
    document.body.appendChild(el);
  }

  private removeSplash() {
    document.body.classList.remove("vs-splash");
    document.getElementById(SPLASH_ID)?.remove();
    document.getElementById(SPLASH_STYLE_ID)?.remove();
  }

  onUpdate = (_dt: number) => {
    if (this.disposed || !this.initialized) return;
    this.lockPosition();
    const now = performance.now();
    if (now - this.lastCheckTs >= 1000) {
      this.lastCheckTs = now;
      if (this.stagePartEl && !document.body.contains(this.stagePartEl)) {
        document.body.appendChild(this.stagePartEl);
      }
      this.hideAvatars();
      this.disableControls();
      if (!this.boundRoom) this.bindRoom();
      if (!this.boundAgora) this.bindAgora();
      this.syncAgoraStreamsFromScene();
      this.ensureAgoraRemoteAudioPlaying();
      if (this.muteAll && !this.isPresenter) this.applyMuteAll();
      this.refreshRole();
      this.updateParticipantCount();
      this.positionStagePart();
      this.applyOncyberUI();
    }
  };

  onDispose = () => {
    this.disposed = true;
    if (this.rafId !== null) cancelAnimationFrame(this.rafId);
    if (this.presenceTimer !== null) {
      clearInterval(this.presenceTimer);
      this.presenceTimer = null;
    }
    this.sendRoom({ type: "vs_bye", pid: this.peerId });
    this.presencePeers.clear();
    this.stopMic();
    this.closePopout(false);
    this.cleanups.forEach((f) => { try { f(); } catch {} });
    this.luxen?.dispose();
    this.wox?.dispose();
    if (this.zoomVideo) { this.zoomVideo.pause(); this.zoomVideo.removeAttribute("src"); this.zoomVideo.load(); }
    this.removeSplash();
    this.rootEl?.remove();
    this.stagePartEl?.remove();
    this.closedGateEl?.remove();
    this.regiaEl?.remove();
    this.settingsEl?.remove();
    this.floatBtn?.remove();
    this.styleEl?.remove();
    document.body.classList.remove("vs-active");
    document.body.classList.remove("vs-presenter");
    document.body.classList.remove("vs-pending");
    document.body.classList.remove("vs-menu");
    document.querySelectorAll(`[${VOICE_ATTR}]`).forEach((e) => e.removeAttribute(VOICE_ATTR));
    document.querySelectorAll(`[${HIDE_ATTR}]`).forEach((e) => e.removeAttribute(HIDE_ATTR));
    document.querySelectorAll(`[${LIFT_ATTR}]`).forEach((e) => e.removeAttribute(LIFT_ATTR));
  };

  private boot() {
    if (this.initialized || this.disposed) return;
    this.initialized = true;
    this.removeSplash();
    console.log("[VirtualSet] avviato (native Oncyber Room + Agora Stream)");

    this.injectCSS();
    this.mountStage();
    document.body.classList.add("vs-active", "vs-pending");
    this.hideAvatars();
    this.disableControls();
    this.installLockdown();
    this.bindRoom();
    this.bindAgora();
    this.refreshRole();
    this.applyOncyberUI();
    this.preserveVoiceUI();
    this.applySettings();
    this.applyAnims();

    const unlock = () => {
      this.luxen?.ensurePlaying();
      this.wox?.ensurePlaying();
      if (this.zoom.active && this.zoomVideo?.src && this.zoomVideo.paused) {
        this.zoomVideo.play().catch(() => {});
      }
      if (this.isPresenter && this.mic.needsGesture) this.startMic();
      this.ensureAgoraRemoteAudioPlaying();
    };
    window.addEventListener("pointerdown", unlock, { capture: true });
    window.addEventListener("keydown", unlock, { capture: true });
    this.cleanups.push(() => {
      window.removeEventListener("pointerdown", unlock, { capture: true });
      window.removeEventListener("keydown", unlock, { capture: true });
    });

    const loop = (now: number) => {
      if (this.disposed) return;
      this.luxen?.tick(now);
      this.wox?.tick(now);
      this.tickZoom(now);
      this.updateMic();
      this.renderAgoraScreenShare();
      this.rafId = requestAnimationFrame(loop);
    };
    this.rafId = requestAnimationFrame(loop);
  }

  // ==========================================================================
  // CONTROLLO UI NATIVA ONCYBER (OOUI): VOICE A TUTTI, SCREEN SHARE SOLO PRESENTATORI
  // ==========================================================================
  private getStreamComponents(): any[] {
    try {
      return (Components as any)?.filter?.(
        (c: any) => c && (c.name === "Stream" || "enableScreenshare" in c || "enableVoice" in c || c.agora || c.streams)
      ) || [];
    } catch {
      return [];
    }
  }

  private syncStreamComponent() {
    for (const c of this.getStreamComponents()) {
      try {
        // Mantieni sempre attivi voce e ricezione stream sul componente @oncyber/Stream per tutti;
        // il pulsante di condivisione schermo lato spettatori viene nascosto solo via OOUI.showScreenShare = false.
        if ("enableVoice" in c && c.enableVoice !== true) c.enableVoice = true;
      } catch {}
    }
  }

  private applyOncyberUI(force = false) {
    const ooui = (AWE as any)?.OOUI;
    if (!ooui) return;
    const key = `${this.started}:${this.roleResolved}:${this.isPresenter}:${Boolean(this.boundRoom)}:${Boolean(this.boundAgora)}`;
    if (!force && key === this.lastAppliedUiKey) return;
    this.lastAppliedUiKey = key;
    if (!this.loggedOouiDiag) {
      this.loggedOouiDiag = true;
      try {
        const keys = [...Object.keys(ooui), ...Object.keys(Object.getPrototypeOf(ooui) || {})];
        console.log("[VirtualSet] OOUI keys:", Array.from(new Set(keys)));
      } catch {}
    }
    try {
      if ("showNavbar" in ooui) ooui.showNavbar = true;
      ooui.showVoiceChat = true;
      ooui.showChat = true;
      if (this.isPresenter) {
        ooui.showScreenShare = true;
        if ("showShareScreen" in ooui) ooui.showShareScreen = true;
      } else if (this.roleResolved) {
        ooui.showScreenShare = false;
        if ("showShareScreen" in ooui) ooui.showShareScreen = false;
        if ("showAvatarPickerBtn" in ooui) ooui.showAvatarPickerBtn = false;
        if ("showAvatarPicker" in ooui) ooui.showAvatarPicker = false;
        if ("showEmotes" in ooui) ooui.showEmotes = false;
      }
    } catch (err) {
      console.warn("[VirtualSet] applyOncyberUI err:", err);
    }
  }

  // ==========================================================================
  // SCREEN SHARE NATIVO ONCYBER (AGORA) PROIETTATO FULLSCREEN A TUTTI
  // ==========================================================================
  private bindAgora() {
    let agora: any = null;
    try {
      const list = (Components as any)?.byType?.("agora");
      if (Array.isArray(list) && list.length > 0) agora = list[0];
    } catch {}

    if (!agora) {
      // Fallback: leggi `agora` dal componente @oncyber/Stream nella scena
      try {
        const all = (Components as any)?.filter?.((c: any) => c && c.agora) || [];
        if (all.length > 0) agora = all[0].agora;
      } catch {}
    }

    if (!agora || agora === this.boundAgora) return;
    this.boundAgora = agora;
    console.log("[VirtualSet] Agora collegato per Screen Share nativo!");
    if (!this.loggedAgoraDiag) {
      this.loggedAgoraDiag = true;
      try {
        const keys = [...Object.keys(agora), ...Object.getOwnPropertyNames(Object.getPrototypeOf(agora) || {})];
        console.log("[VirtualSet] Agora keys:", Array.from(new Set(keys)));
      } catch {}
    }

    try {
      agora.on?.("screenshareVideoReady", (e: any) => {
        if (e?.video) {
          const key = String(e.user || "remote");
          console.log("[VirtualSet] Screen share ricevuto da Agora:", key);
          this.agoraScreenVideos.set(key, e.video);
        }
      });
      agora.on?.("screenshareVideoEnded", (e: any) => {
        const key = String(e?.user || "remote");
        this.agoraScreenVideos.delete(key);
      });
    } catch {}
  }

  private syncAgoraStreamsFromScene() {
    // Recupera eventuali stream già attivi in @oncyber/Stream.streams (es. se uno spettatore entra a condivisione già avviata)
    try {
      const streamComps = (Components as any)?.filter?.((c: any) => c && c.streams && typeof c.streams === "object") || [];
      for (const sc of streamComps) {
        for (const [user, mesh] of Object.entries<any>(sc.streams)) {
          if (mesh?.video && !this.agoraScreenVideos.has(user)) {
            this.agoraScreenVideos.set(user, mesh.video);
          }
        }
      }
    } catch {}
  }

  private renderAgoraScreenShare() {
    if (!this.screenLayer || !this.screenCanvas) return;

    // Prende l'ultimo video di screen share attivo da Agora
    let activeVideo: HTMLVideoElement | null = null;
    for (const [key, vid] of Array.from(this.agoraScreenVideos.entries())) {
      const ms = vid.srcObject as MediaStream | null;
      const ended = ms ? ms.getVideoTracks().every((t) => t.readyState === "ended") : false;
      if (ended) {
        this.agoraScreenVideos.delete(key);
        continue;
      }
      if (vid.readyState >= 2 && vid.videoWidth > 0 && vid.videoHeight > 0) {
        activeVideo = vid;
      }
    }

    if (activeVideo) {
      if (this.screenLayer.classList.contains("vs-hidden")) {
        this.screenLayer.classList.remove("vs-hidden");
      }
      if (
        this.screenCanvas.width !== activeVideo.videoWidth ||
        this.screenCanvas.height !== activeVideo.videoHeight
      ) {
        this.screenCanvas.width = activeVideo.videoWidth;
        this.screenCanvas.height = activeVideo.videoHeight;
      }
      const ctx = this.screenCanvas.getContext("2d");
      ctx?.drawImage(activeVideo, 0, 0, this.screenCanvas.width, this.screenCanvas.height);
    } else if (!this.screenLayer.classList.contains("vs-hidden")) {
      this.screenLayer.classList.add("vs-hidden");
    }
  }

  private collectShareDiagnostics() {
    const a = AWE as any;
    const ooui = a?.OOUI;
    const oouiInfo: Record<string, any> = {};
    if (ooui) {
      try {
        const keys = Array.from(new Set([...Object.keys(ooui), ...Object.getOwnPropertyNames(Object.getPrototypeOf(ooui) || {})]));
        for (const k of keys) {
          if (k === "constructor") continue;
          try {
            const v = ooui[k];
            oouiInfo[k] = typeof v === "function" ? "fn()" : typeof v === "object" && v !== null ? "[obj]" : v;
          } catch { oouiInfo[k] = "?"; }
        }
      } catch {}
    }

    const getMethods = (obj: any) => {
      if (!obj || typeof obj !== "object") return [];
      const set = new Set<string>();
      let cur = obj;
      for (let i = 0; i < 3 && cur && cur !== Object.prototype; i++) {
        try {
          Object.getOwnPropertyNames(cur).forEach((k) => {
            if (k !== "constructor") set.add(k);
          });
        } catch {}
        cur = Object.getPrototypeOf(cur);
      }
      return Array.from(set);
    };

    const compsInfo: any[] = [];
    try {
      const all: any[] = (Components as any)?.filter?.(() => true) || [];
      for (const c of all) {
        const t = c?.type || c?.componentType || c?.constructor?.name || "comp";
        const keys = getMethods(c).filter((k) => /agora|stream|screen|share|voice|audio|mic|video/i.test(k));
        if (keys.length > 0 || /agora|stream|voice/i.test(String(t))) {
          compsInfo.push({ type: t, name: c?.name, keys: keys.slice(0, 30) });
        }
      }
    } catch {}

    const buttons = Array.from(document.querySelectorAll('button, [role="button"]'))
      .filter((el) => !el.closest(`#${ROOT_ID},#${REGIA_ID},#${SETTINGS_ID},#${FLOAT_ID}`))
      .map((el) => {
        const r = el.getBoundingClientRect();
        const cs = window.getComputedStyle(el);
        return {
          t: (el.textContent || "").trim().slice(0, 40),
          aria: el.getAttribute("aria-label") || "",
          title: el.getAttribute("title") || "",
          cls: typeof el.className === "string" ? el.className.slice(0, 50) : "",
          vis: `${cs.display}/${cs.visibility}/${cs.opacity}`,
          z: cs.zIndex,
          rect: `${Math.round(r.x)},${Math.round(r.y)},${Math.round(r.width)}x${Math.round(r.height)}`,
        };
      });

    const navbarInfo: Record<string, any> = {};
    if (ooui?.navbar && typeof ooui.navbar === "object") {
      for (const k of getMethods(ooui.navbar)) {
        try {
          const v = ooui.navbar[k];
          navbarInfo[k] = typeof v === "function" ? "fn()" : typeof v === "object" && v !== null ? "[obj]" : v;
        } catch { navbarInfo[k] = "?"; }
      }
    }

    const streamStates = this.getStreamComponents().map((c: any) => ({
      name: c?.name,
      enableVoice: c?.enableVoice,
      enableScreenshare: c?.enableScreenshare,
      hasAgora: Boolean(c?.agora),
      allKeys: getMethods(c).slice(0, 60),
    }));

    return {
      role: this.localRole,
      isPresenter: this.isPresenter,
      ooui: oouiInfo,
      navbar: navbarInfo,
      streams: streamStates,
      agoraKeys: this.boundAgora ? getMethods(this.boundAgora) : null,
      comps: compsInfo,
      buttons,
    };
  }

  private async triggerScreenShare() {
    // 1. Prova prima a cliccare l'eventuale pulsante nativo Screen Share di Oncyber presente nel DOM
    const screenRx = /screen|schermo|screenshare|screen-share|share-screen|condividi\s*schermo|stream|cast/i;
    const nativeBtn = Array.from(document.querySelectorAll('button, [role="button"]')).find((el) => {
      if (el.closest(`#${ROOT_ID},#${REGIA_ID},#${SETTINGS_ID},#${FLOAT_ID}`)) return false;
      const info = `${el.textContent || ""} ${el.getAttribute("aria-label") || ""} ${el.getAttribute("title") || ""} ${el.getAttribute("data-testid") || ""} ${typeof el.className === "string" ? el.className : ""}`;
      return screenRx.test(info);
    }) as HTMLElement | undefined;

    if (nativeBtn) {
      console.warn("[VirtualSet] Trigger pulsante nativo Screen Share:", nativeBtn);
      nativeBtn.click();
      return;
    }

    // 2. Invoca dinamicamente il metodo Screen Share su Agora / @oncyber/Stream / OOUI
    this.bindAgora();
    const targets: Array<{ name: string; obj: any }> = [];
    if (this.boundAgora) targets.push({ name: "agora", obj: this.boundAgora });
    try {
      const streamComps = (Components as any)?.filter?.((c: any) => c && (c.agora || c.streams || /stream|agora/i.test(String(c.type || c.name || "")))) || [];
      streamComps.forEach((c: any, idx: number) => targets.push({ name: `comp_${idx}`, obj: c }));
    } catch {}
    if ((AWE as any)?.OOUI) targets.push({ name: "OOUI", obj: (AWE as any).OOUI });

    const sharingNow = this.agoraScreenVideos.size > 0;
    const preferred = sharingNow
      ? ["stopScreenShare", "stopScreenshare", "disableScreenShare", "disableScreenshare", "unpublishScreen", "toggleScreenShare", "toggleScreenshare", "shareScreen"]
      : ["startScreenShare", "startScreenshare", "enableScreenShare", "enableScreenshare", "shareScreen", "toggleScreenShare", "toggleScreenshare", "publishScreen"];

    for (const { name, obj } of targets) {
      for (const m of preferred) {
        if (typeof obj?.[m] === "function") {
          console.warn(`[VirtualSet] Invocazione diretta Screen Share: ${name}.${m}()`);
          try {
            await obj[m]();
            return;
          } catch (err) {
            console.warn(`[VirtualSet] Errore Screen Share ${name}.${m}`, err);
          }
        }
      }
      // Fallback dinamico: cerca qualsiasi metodo con "screen" nel nome sull'oggetto o sul prototipo
      const allKeys = new Set<string>();
      let cur = obj;
      for (let i = 0; i < 3 && cur && cur !== Object.prototype; i++) {
        try { Object.getOwnPropertyNames(cur).forEach((k) => allKeys.add(k)); } catch {}
        cur = Object.getPrototypeOf(cur);
      }
      for (const k of allKeys) {
        if (/screen/i.test(k) && !/^on|add|remove|get|is|has/i.test(k) && typeof obj?.[k] === "function") {
          console.warn(`[VirtualSet] Invocazione dinamica Screen Share: ${name}.${k}()`);
          try {
            await obj[k]();
            return;
          } catch (err) {
            console.warn(`[VirtualSet] Errore dinamico ${name}.${k}`, err);
          }
        }
      }
    }

    // 3. Diagnostica completa: stampa in console e copia negli appunti così possiamo incollarla subito
    const diag = this.collectShareDiagnostics();
    const json = JSON.stringify(diag);
    console.error("[VirtualSet DIAG]", json);
    try { await navigator.clipboard?.writeText(json); } catch {}
    const btn = this.regiaEl?.querySelector("#b-share");
    if (btn) {
      btn.textContent = "Debug copiato! (Ctrl+V)";
      setTimeout(() => { btn.textContent = "Condividi Schermo"; }, 4000);
    }
  }

  // ==========================================================================
  // MULTIPLAYER NATIVO ONCYBER (GameClient.room.broadcast + onMessage)
  // ==========================================================================
  private bindRoom() {
    const room = (AWE as any)?.GameClient?.room;
    if (!room || room === this.boundRoom) return;
    this.boundRoom = room;
    console.log("[VirtualSet] GameClient.room collegata!");

    try {
      room.onMessage?.((msg: any) => {
        const p = msg?.payload;
        if (!p || typeof p.type !== "string" || !p.type.startsWith("vs_")) return;
        if (p.pid && p.pid === this.peerId) return;

        if (p.type === "vs_ping" || p.type === "vs_pong") {
          if (typeof p.pid === "string" && p.pid) {
            const sid =
              (typeof p.sid === "string" && p.sid) ||
              (typeof p.from?.sessionId === "string" && p.from.sessionId) ||
              undefined;
            this.presencePeers.set(p.pid, { ts: Date.now(), sid });
            this.updateParticipantCount();
          }
          if (p.type === "vs_ping" && p.reply) {
            const mySid = (AWE as any)?.Player?.sessionId;
            this.sendRoom({ type: "vs_pong", pid: this.peerId, sid: mySid });
          }
          return;
        }
        if (p.type === "vs_bye") {
          if (typeof p.pid === "string" && p.pid) {
            this.presencePeers.delete(p.pid);
            this.updateParticipantCount();
          }
          return;
        }

        const mySid = (AWE as any)?.Player?.sessionId;
        if (mySid && p.from?.sessionId === mySid) return;

        console.log("[VirtualSet] room msg:", p.type, p);
        if (p.type === "vs_voice" && (p.ch === "luxen" || p.ch === "wox")) {
          this.setVoice(p.ch, Boolean(p.sp), false);
        } else if (p.type === "vs_regia") {
          this.luxenMode = p.lm || "auto";
          this.woxMode = p.wm || "auto";
          this.applyAnims();
          this.updateRegiaBtns();
        } else if (p.type === "vs_settings" && p.settings) {
          const prevShowPart = this.settings.showParticipants;
          Object.assign(this.settings, p.settings);
          if (typeof p.settings.showParticipants !== "boolean") {
            this.settings.showParticipants = prevShowPart;
          }
          this.applySettings();
        } else if (p.type === "vs_shuffle") {
          this.shuffle(false);
        } else if (p.type === "vs_zoom") {
          const kind: FullscreenKind =
            p.kind === "attendono" || p.kind === "campomedio" || p.kind === "zoom" || p.kind === "intro" ? p.kind : "zoom";
          if (p.active && (kind === "attendono" || kind === "intro" || p.ch === "luxen" || p.ch === "wox")) {
            const ch: CharKey = p.ch === "wox" ? "wox" : "luxen";
            this.startZoom(ch, Number(p.clipIdx) || 0, Number(p.seq) || 0, false, Boolean(p.manual), kind, Number(p.startOffset) || 0);
          } else {
            this.stopZoom(false);
          }
        } else if (p.type === "vs_room_open") {
          this.receivedRoomOpenState = true;
          this.roomOpen = Boolean(p.open);
          if (this.isPresenter) {
            try { localStorage.setItem("vs_room_open", this.roomOpen ? "1" : "0"); } catch {}
          }
          this.updateRoomGate();
          this.updateRegiaBtns();
        } else if (p.type === "vs_mute_all") {
          this.muteAll = Boolean(p.muted);
          this.applyMuteAll();
          this.updateRegiaBtns();
        } else if (p.type === "vs_sync_req" && this.isPresenter) {
          this.broadcastSnapshot();
        } else if (p.type === "vs_state") {
          if (typeof p.roomOpen === "boolean") {
            this.receivedRoomOpenState = true;
            this.roomOpen = p.roomOpen;
            if (this.isPresenter) {
              try { localStorage.setItem("vs_room_open", this.roomOpen ? "1" : "0"); } catch {}
            }
            this.updateRoomGate();
          }
          if (typeof p.muteAll === "boolean") {
            this.muteAll = p.muteAll;
            this.applyMuteAll();
          }
          this.luxenMode = p.lm || "auto";
          this.woxMode = p.wm || "auto";
          if (this.localRole !== "luxen") this.luxenVoice = Boolean(p.lv);
          if (this.localRole !== "wox") this.woxVoice = Boolean(p.wv);
          if (p.settings) {
            const prevShowPart = this.settings.showParticipants;
            Object.assign(this.settings, p.settings);
            if (typeof p.settings.showParticipants !== "boolean") {
              this.settings.showParticipants = prevShowPart;
            }
            this.applySettings();
          }
          this.applyAnims();
          this.updateRegiaBtns();
          if (p.zoom?.active) {
            const kind: FullscreenKind =
              p.zoom.kind === "attendono" || p.zoom.kind === "campomedio" || p.zoom.kind === "zoom" || p.zoom.kind === "intro"
                ? p.zoom.kind
                : "zoom";
            if (kind === "attendono" || kind === "intro" || p.zoom.ch === "luxen" || p.zoom.ch === "wox") {
              const ch: CharKey = p.zoom.ch === "wox" ? "wox" : "luxen";
              if (!this.zoom.active || this.zoom.seq !== Number(p.zoom.seq)) {
                this.startZoom(ch, Number(p.zoom.clipIdx) || 0, Number(p.zoom.seq) || 0, false, Boolean(p.zoom.manual), kind, Number(p.zoom.startOffset) || 0);
              }
            }
          } else if (p.zoom && !p.zoom.active && this.zoom.active) {
            this.stopZoom(false);
          }
        }
      });

      room.onPlayerJoined?.(() => {
        this.hideAvatars();
        this.updateParticipantCount();
        setTimeout(() => { if (!this.disposed) this.updateParticipantCount(); }, 150);
        if (this.isPresenter) this.broadcastSnapshot();
      });

      room.onPlayerLeft?.((player: any) => {
        const leftSid =
          (typeof player?.sessionId === "string" && player.sessionId) ||
          (typeof player?.id === "string" && player.id) ||
          undefined;
        if (leftSid) {
          for (const [pid, info] of Array.from(this.presencePeers.entries())) {
            if (info.sid === leftSid) this.presencePeers.delete(pid);
          }
        }
        this.updateParticipantCount(leftSid);
        setTimeout(() => { if (!this.disposed) this.updateParticipantCount(); }, 150);
        const r = this.roleOf(player);
        if (r === "luxen") this.setVoice("luxen", false, false);
        if (r === "wox") this.setVoice("wox", false, false);
      });

      // Chiede subito lo stato corrente ai presentatori già in stanza e annuncia presenza (anche utenti non loggati)
      this.updateParticipantCount();
      room.broadcast?.({ type: "vs_sync_req" });
      const initSid = (AWE as any)?.Player?.sessionId;
      room.broadcast?.({ type: "vs_ping", pid: this.peerId, sid: initSid, reply: true });

      if (this.presenceTimer !== null) clearInterval(this.presenceTimer);
      this.presenceTimer = window.setInterval(() => {
        if (!this.disposed) {
          const curSid = (AWE as any)?.Player?.sessionId;
          this.sendRoom({ type: "vs_ping", pid: this.peerId, sid: curSid });
          this.updateParticipantCount();
        }
      }, 2000);

      const onUnload = () => this.sendRoom({ type: "vs_bye", pid: this.peerId });
      window.addEventListener("beforeunload", onUnload);
      window.addEventListener("pagehide", onUnload);
      this.cleanups.push(() => {
        window.removeEventListener("beforeunload", onUnload);
        window.removeEventListener("pagehide", onUnload);
      });
    } catch {}
  }

  private sendRoom(payload: Record<string, any>) {
    try {
      (AWE as any)?.GameClient?.room?.broadcast?.(payload);
    } catch {}
  }

  private broadcastSnapshot() {
    this.sendRoom({
      type: "vs_state",
      roomOpen: this.roomOpen,
      muteAll: this.muteAll,
      lm: this.luxenMode,
      wm: this.woxMode,
      lv: this.luxenVoice,
      wv: this.woxVoice,
      settings: this.settings,
      zoom: {
        active: this.zoom.active,
        kind: this.zoom.kind,
        ch: this.zoom.ch,
        clipIdx: this.zoom.clipIdx,
        startOffset: this.zoom.startOffset,
        seq: this.zoom.seq,
        manual: this.zoom.manual,
      },
    });
  }

  // ==========================================================================
  // STILI CSS + STAGE FULLSCREEN
  // ==========================================================================
  private injectCSS() {
    document.getElementById(STYLE_ID)?.remove();
    const s = document.createElement("style");
    s.id = STYLE_ID;
    s.textContent = `
      #${ROOT_ID}{--h:100%;--lx:0%;--wx:0%;position:fixed;inset:0;width:100vw;height:100vh;width:100dvw;height:100dvh;z-index:1;display:flex;flex-direction:column;background:#0b0e14;color:#eef2f7;font-family:system-ui,sans-serif;overflow:hidden;user-select:none}
      #${ROOT_ID} *,#${REGIA_ID} *,#${SETTINGS_ID} *{box-sizing:border-box}
      #${ROOT_ID} .vs-stage{position:relative;flex:1;min-height:0;width:100%;overflow:hidden;background:#000}
      #${ROOT_ID} .vs-bg{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;z-index:1;pointer-events:none}
      #${ROOT_ID} .vs-slot{position:absolute;bottom:0;width:50%;height:var(--h);display:flex;align-items:flex-end;z-index:2;pointer-events:none;overflow:hidden}
      #${ROOT_ID} .vs-l{left:var(--lx);width:calc(50% + .5px)}
      #${ROOT_ID} .vs-r{right:var(--wx);width:calc(50% + .5px)}
      #${ROOT_ID} .vs-cv{width:100%;height:100%;object-fit:cover;display:block}
      #${ROOT_ID} .vs-l .vs-cv{object-position:right center}
      #${ROOT_ID} .vs-r .vs-cv{object-position:left center}
      #${ROOT_ID} .vs-zoom .vs-cv{object-position:center center}
      #${ROOT_ID} .vs-vid{position:fixed;bottom:0;left:0;width:2px;height:2px;opacity:.001;pointer-events:none;z-index:-1}
      #${ROOT_ID} .vs-badge{position:absolute;top:12px;padding:5px 10px;border-radius:999px;font-size:11px;font-weight:700;background:rgba(10,14,22,.78);border:1px solid rgba(255,255,255,.16);z-index:5}
      #${ROOT_ID} .vs-l .vs-badge{left:12px} #${ROOT_ID} .vs-r .vs-badge{right:12px}
      #${ROOT_ID} .vs-l[data-state="speak"] .vs-badge{background:rgba(59,130,246,.88)}
      #${ROOT_ID} .vs-r[data-state="speak"] .vs-badge{background:rgba(249,115,22,.88)}
      #${ROOT_ID} .vs-zoom{position:absolute;inset:0;width:100%;height:100%;z-index:8;pointer-events:none;overflow:hidden;background:#000}
      #${ROOT_ID} .vs-zoom .vs-cv{object-fit:contain;object-position:center center}
      #vs-rotate-gate{display:none;position:fixed;inset:0;width:100dvw;height:100dvh;z-index:2147483647;background:rgba(8,11,18,.96);backdrop-filter:blur(12px);color:#fff;font-family:system-ui,sans-serif;flex-direction:column;align-items:center;justify-content:center;gap:16px;padding:28px;text-align:center;user-select:none}
      @keyframes vs-rot-phone{0%,15%{transform:rotate(0deg)}55%,85%{transform:rotate(-90deg)}100%{transform:rotate(0deg)}}
      #vs-rotate-gate .vs-rot-ico{font-size:56px;animation:vs-rot-phone 2.4s ease-in-out infinite;display:inline-block}
      #vs-rotate-gate .vs-rot-ttl{font-size:20px;font-weight:800;letter-spacing:.01em}
      #vs-rotate-gate .vs-rot-sub{font-size:14px;color:rgba(255,255,255,.78);max-width:300px;line-height:1.45}
      @media (max-width: 900px) and (orientation: portrait) and (pointer: coarse){
        #vs-rotate-gate{display:flex}
      }
      @media (max-height: 540px) and (orientation: landscape){
        #${ROOT_ID} .vs-cv{object-fit:contain}
        #${ROOT_ID} .vs-bg{object-fit:cover}
        #${STAGE_PART_ID}{top:8px;right:12px;height:26px;font-size:11px;padding:0 9px}
      }
      #${ROOT_ID} .vs-zoom .vs-badge{left:50%;transform:translateX(-50%);background:rgba(168,85,247,.88)}
      #${ROOT_ID}.vs-zoom-active .vs-slot{visibility:hidden!important}
      #${ROOT_ID} .vs-screen{position:absolute;inset:0;z-index:15;background:#000;display:flex;align-items:center;justify-content:center;pointer-events:none}
      #${ROOT_ID} .vs-screen canvas{width:100%;height:100%;object-fit:contain;display:block}
      #${STAGE_PART_ID}{position:fixed;top:14px;right:170px;display:inline-flex;align-items:center;gap:7px;height:32px;padding:0 12px;border-radius:999px;background:rgba(15,20,30,.92);border:1px solid rgba(74,222,128,.55);backdrop-filter:blur(8px);box-shadow:0 4px 16px rgba(0,0,0,.5);font-size:12px;font-weight:700;font-family:system-ui,sans-serif;color:#ffffff;z-index:2147483647;pointer-events:none;user-select:none;white-space:nowrap}
      #${STAGE_PART_ID} .vs-part-dot,#${REGIA_ID} .vs-part-dot{width:8px;height:8px;border-radius:50%;background:#22c55e;box-shadow:0 0 8px rgba(34,197,94,.85);flex-shrink:0}
      #${REGIA_ID} .vs-part-pill{display:flex;align-items:center;justify-content:center;gap:4px;padding:5px 6px;border-radius:6px;background:rgba(34,197,94,.12);border:1px solid rgba(74,222,128,.35);font-size:13px;font-weight:700;color:#dcfce7;text-align:center;line-height:1.15}
      #${REGIA_ID}{position:fixed;left:8px;top:50%;transform:translateY(-50%);width:104px;max-height:85vh;overflow-y:auto;display:flex;flex-direction:column;align-items:stretch;gap:4px;padding:6px;border-radius:10px;background:rgba(15,20,30,.92);border:1px solid rgba(255,255,255,.18);backdrop-filter:blur(10px);box-shadow:0 8px 28px rgba(0,0,0,.55);z-index:2147483647;pointer-events:auto;color:#eef2f7;font-family:system-ui,sans-serif;user-select:none}
      #${REGIA_ID} .vs-grp{display:flex;flex-direction:column;align-items:stretch;gap:4px}
      #${REGIA_ID} .vs-btn{display:inline-flex;align-items:center;justify-content:center;gap:4px;padding:6px 6px;border-radius:6px;border:1px solid rgba(255,255,255,.16);background:rgba(255,255,255,.07);color:#eef2f7;font-size:13px;font-weight:600;line-height:1.15;text-align:center;cursor:pointer;white-space:normal;word-break:break-word}
      #${REGIA_ID} .vs-btn:hover{background:rgba(255,255,255,.15)}
      #${REGIA_ID} .vs-btn.active{background:#3b82f6;border-color:#93c5fd}
      #${REGIA_ID} .vs-btn.vs-wox.active{background:#f97316;border-color:#fdba74}
      #${REGIA_ID} .vs-btn.vs-both.active{background:#a855f7;border-color:#d8b4fe}
      #${REGIA_ID} .vs-btn.vs-auto.active{background:#10b981;color:#052e16}
      #${REGIA_ID} .vs-btn.vs-mic.active{background:#16a34a}
      #${REGIA_ID} .vs-btn.vs-share{background:rgba(14,165,233,.22);border-color:rgba(56,189,248,.55)}
      #${REGIA_ID} .vs-btn.vs-share:hover{background:rgba(14,165,233,.38)}
      #${REGIA_ID} .vs-btn.vs-pop{background:rgba(14,165,233,.2);border-color:rgba(56,189,248,.5)}
      #${REGIA_ID} .vs-btn.vs-pop:hover{background:rgba(14,165,233,.35)}
      #${REGIA_ID} .vs-btn.vs-pop.active{background:#0284c7;border-color:#7dd3fc}
      #${REGIA_ID} .vs-btn.vs-room{justify-content:center;background:rgba(220,38,38,.28);border-color:rgba(248,113,113,.65);color:#fecaca;font-weight:700}
      #${REGIA_ID} .vs-btn.vs-room:hover{background:rgba(220,38,38,.45)}
      #${REGIA_ID} .vs-btn.vs-room.open{background:#16a34a;border-color:#86efac;color:#ffffff}
      #${REGIA_ID} .vs-btn.vs-room.open:hover{background:#15803d}
      #${CLOSED_GATE_ID}{position:fixed;inset:0;width:100vw;height:100vh;z-index:2147483646;display:flex;align-items:center;justify-content:center;padding:24px;background:#0b0e14 url("${ASSETS.background}") center/cover no-repeat;font-family:system-ui,-apple-system,sans-serif;user-select:none;pointer-events:auto}
      #${CLOSED_GATE_ID}::before{content:"";position:absolute;inset:0;background:rgba(6,10,18,.78);backdrop-filter:blur(12px)}
      #${CLOSED_GATE_ID} .vs-gate-card{position:relative;z-index:1;max-width:640px;width:100%;padding:36px 40px;border-radius:24px;background:rgba(15,20,30,.88);border:1px solid rgba(255,255,255,.2);box-shadow:0 24px 64px rgba(0,0,0,.7);text-align:center;color:#f8fafc}
      #${CLOSED_GATE_ID} .vs-gate-icon{font-size:44px;margin-bottom:14px;line-height:1}
      #${CLOSED_GATE_ID} .vs-gate-msg{font-size:clamp(20px,2.6vw,28px);font-weight:700;line-height:1.4;letter-spacing:.01em;color:#ffffff;margin:0}
      #${REGIA_ID} .vs-meter{display:inline-block;width:30px;height:7px;border-radius:99px;background:rgba(0,0,0,.5);overflow:hidden}
      #${REGIA_ID} .vs-meter>span{display:block;height:100%;width:0%;background:#4ade80}
      #${FLOAT_ID}{position:fixed;left:12px;top:50%;transform:translateY(-50%);z-index:2147483647;padding:7px 12px;border-radius:8px;border:1px solid rgba(255,255,255,.2);background:rgba(15,20,30,.85);color:#fff;font-size:12px;font-family:system-ui,sans-serif;cursor:pointer;user-select:none}
      #${SETTINGS_ID}{position:fixed;top:60px;right:16px;width:290px;max-height:calc(100vh - 100px);overflow:auto;padding:14px;border-radius:12px;background:rgba(15,20,30,.95);border:1px solid rgba(255,255,255,.15);z-index:2147483647;font-size:12px;color:#eef2f7;font-family:system-ui,sans-serif;user-select:none}
      #${SETTINGS_ID} label{display:flex;flex-direction:column;gap:4px;margin-bottom:8px}
      #${SETTINGS_ID} label.chk{flex-direction:row;align-items:center}
      #${ROOT_ID} .vs-hidden,#${REGIA_ID}.vs-hidden,#${SETTINGS_ID}.vs-hidden,#${FLOAT_ID}.vs-hidden,#${STAGE_PART_ID}.vs-hidden,#${CLOSED_GATE_ID}.vs-hidden{display:none!important}
      body.vs-active canvas:not(#vs-luxen-canvas):not(#vs-wox-canvas):not(#vs-screen-canvas):not(#vs-zoom-canvas){visibility:hidden!important;pointer-events:none!important}
      [${HIDE_ATTR}="1"]{visibility:hidden!important;pointer-events:none!important}
      [${LIFT_ATTR}="1"]{z-index:500!important}
      [${VOICE_ATTR}="ancestor"]{z-index:1999990!important;pointer-events:none!important}
      [${VOICE_ATTR}="1"]{z-index:2000000!important;pointer-events:auto!important;visibility:visible!important;opacity:1!important}
    `;
    document.head.appendChild(s);
    this.styleEl = s;
  }

  private mountStage() {
    document.getElementById(ROOT_ID)?.remove();
    document.getElementById(STAGE_PART_ID)?.remove();
    const r = document.createElement("div");
    r.id = ROOT_ID;
    r.innerHTML = `
      <main class="vs-stage">
        <img class="vs-bg" crossorigin="anonymous" src="${ASSETS.background}" alt="Virtual Set" />
        <div id="vs-slot-l" class="vs-slot vs-l" data-state="wait">
          <video id="vs-la" class="vs-vid" crossorigin="anonymous" muted playsinline preload="auto"></video>
          <video id="vs-lb" class="vs-vid" crossorigin="anonymous" muted playsinline preload="auto"></video>
          <canvas id="vs-luxen-canvas" class="vs-cv"></canvas>
          <div id="vs-bl" class="vs-badge vs-hidden">LUXEN · WAIT</div>
        </div>
        <div id="vs-slot-w" class="vs-slot vs-r" data-state="wait">
          <video id="vs-wa" class="vs-vid" crossorigin="anonymous" muted playsinline preload="auto"></video>
          <video id="vs-wb" class="vs-vid" crossorigin="anonymous" muted playsinline preload="auto"></video>
          <canvas id="vs-wox-canvas" class="vs-cv"></canvas>
          <div id="vs-bw" class="vs-badge vs-hidden">WOX · WAIT</div>
        </div>
        <div id="vs-zoom-layer" class="vs-zoom vs-hidden">
          <video id="vs-zoom-vid" class="vs-vid" crossorigin="anonymous" muted playsinline preload="auto"></video>
          <canvas id="vs-zoom-canvas" class="vs-cv"></canvas>
          <div id="vs-bz" class="vs-badge vs-hidden">ZOOM</div>
        </div>
        <div id="vs-screen-layer" class="vs-screen vs-hidden">
          <canvas id="vs-screen-canvas"></canvas>
        </div>
      </main>
      <div id="vs-rotate-gate" aria-live="polite">
        <div class="vs-rot-ico">📱</div>
        <div class="vs-rot-ttl">Ruota il telefono in orizzontale</div>
        <div class="vs-rot-sub">Per vedere al meglio lo studio virtuale, tieni il dispositivo in modalità orizzontale.</div>
      </div>
    `;
    document.body.appendChild(r);
    this.rootEl = r;

    const partEl = document.createElement("div");
    partEl.id = STAGE_PART_ID;
    partEl.style.cssText = "position:fixed;top:14px;right:170px;display:inline-flex;align-items:center;gap:7px;height:32px;padding:0 12px;border-radius:999px;background:rgba(15,20,30,.92);border:1px solid rgba(74,222,128,.55);box-shadow:0 4px 16px rgba(0,0,0,.5);font-size:12px;font-weight:700;font-family:system-ui,sans-serif;color:#ffffff;z-index:2147483647;pointer-events:none;user-select:none;white-space:nowrap";
    if (!this.settings.showParticipants) partEl.classList.add("vs-hidden");
    partEl.innerHTML = `<span class="vs-part-dot"></span><span id="vs-stage-part-txt">1 partecipante</span>`;
    document.body.appendChild(partEl);
    this.stagePartEl = partEl;

    document.getElementById(CLOSED_GATE_ID)?.remove();
    const gateEl = document.createElement("div");
    gateEl.id = CLOSED_GATE_ID;
    gateEl.innerHTML = `
      <div class="vs-gate-card">
        <div class="vs-gate-icon">🔒</div>
        <p class="vs-gate-msg">La stanza non è ancora aperta, un operatore la aprirà il prima possibile</p>
      </div>
    `;
    document.body.appendChild(gateEl);
    this.closedGateEl = gateEl;
    this.updateRoomGate();
    const onResizePart = () => this.positionStagePart();
    window.addEventListener("resize", onResizePart);
    this.cleanups.push(() => window.removeEventListener("resize", onResizePart));
    this.screenLayer = r.querySelector("#vs-screen-layer");
    this.screenCanvas = r.querySelector("#vs-screen-canvas");
    this.zoomLayer = r.querySelector("#vs-zoom-layer");
    this.zoomVideo = r.querySelector("#vs-zoom-vid");
    this.zoomCanvas = r.querySelector("#vs-zoom-canvas");
    this.zoomBadge = r.querySelector("#vs-bz");
    if (this.zoomVideo) {
      this.zoomVideo.crossOrigin = "anonymous";
      this.zoomVideo.muted = true;
      this.zoomVideo.playsInline = true;
      this.zoomVideo.addEventListener("ended", () => {
        if (!this.disposed && this.zoom.active) {
          this.onFullscreenClipEnded();
        }
      });
    }

    this.luxen = new CharacterPlayer(
      "Luxen",
      r.querySelector("#vs-slot-l")!,
      [r.querySelector("#vs-la")!, r.querySelector("#vs-lb")!],
      r.querySelector("#vs-luxen-canvas")!,
      r.querySelector("#vs-bl")!,
      ASSETS.luxen,
      this.chroma,
      this.trim,
      this.fpsReduce,
      (st) => this.onCharacterClipEnded("luxen", st)
    );
    this.wox = new CharacterPlayer(
      "Wox",
      r.querySelector("#vs-slot-w")!,
      [r.querySelector("#vs-wa")!, r.querySelector("#vs-wb")!],
      r.querySelector("#vs-wox-canvas")!,
      r.querySelector("#vs-bw")!,
      ASSETS.wox,
      this.chroma,
      this.trim,
      this.fpsReduce,
      (st) => this.onCharacterClipEnded("wox", st)
    );
    this.updateParticipantCount();
    this.positionStagePart();
    setTimeout(() => { if (!this.disposed) this.positionStagePart(); }, 300);
  }

  private positionStagePart() {
    const el = this.stagePartEl;
    if (!el) return;
    let anchorRect: DOMRect | null = null;
    try {
      const vw = window.innerWidth || 1280;
      const candidates = Array.from(document.querySelectorAll('button, a, [role="button"], div, span')) as HTMLElement[];
      let bestPriority = 99;
      let bestLeft = Infinity;

      for (const node of candidates) {
        if (node.closest(`#${ROOT_ID},#${REGIA_ID},#${SETTINGS_ID},#${FLOAT_ID},#${STAGE_PART_ID}`)) continue;
        const tag = node.tagName;
        const isAction = tag === "BUTTON" || tag === "A" || node.getAttribute("role") === "button";
        const txt = (node.textContent || "").trim();
        const aria = `${node.getAttribute("aria-label") || ""} ${node.getAttribute("title") || ""}`.trim();
        const isLoginOrUser = /\b(log\s*in|sign\s*in|accedi)\b/i.test(`${txt} ${aria}`) || /^@[a-z0-9_.-]{2,}$/i.test(txt);

        if (!isAction && !isLoginOrUser) continue;
        const cs = window.getComputedStyle(node);
        if (cs.display === "none" || cs.visibility === "hidden" || Number(cs.opacity) === 0) continue;
        const rect = node.getBoundingClientRect();
        if (rect.width < 18 || rect.width > 320 || rect.height < 16 || rect.height > 70 || rect.top < 0 || rect.top > 80 || rect.right < vw * 0.55) continue;

        const priority = isLoginOrUser ? 1 : 2;
        if (priority < bestPriority || (priority === bestPriority && rect.left < bestLeft)) {
          bestPriority = priority;
          bestLeft = rect.left;
          anchorRect = rect;
        }
      }
    } catch {}

    if (anchorRect && anchorRect.left > 140) {
      const elHeight = el.offsetHeight || 32;
      const topPx = Math.max(8, Math.round(anchorRect.top + (anchorRect.height - elHeight) / 2));
      const rightPx = Math.max(12, Math.round((window.innerWidth || 1280) - anchorRect.left + 10));
      el.style.top = `${topPx}px`;
      el.style.right = `${rightPx}px`;
      el.style.left = "auto";
      el.style.transform = "none";
    } else {
      el.style.top = "14px";
      el.style.right = "170px";
      el.style.left = "auto";
      el.style.transform = "none";
    }
  }

  private mountRegia() {
    if (this.regiaMounted || !this.rootEl || !this.isPresenter) return;
    this.regiaMounted = true;

    document.getElementById(FLOAT_ID)?.remove();
    document.getElementById(REGIA_ID)?.remove();
    document.getElementById(SETTINGS_ID)?.remove();

    const fl = document.createElement("button");
    fl.id = FLOAT_ID;
    fl.className = "vs-float vs-hidden";
    fl.textContent = "Mostra Regia (H)";
    fl.onclick = () => this.toggleHud(false);
    document.body.appendChild(fl);
    this.floatBtn = fl;

    const bar = document.createElement("footer");
    bar.id = REGIA_ID;
    bar.className = "vs-bar";
    bar.innerHTML = `
      <div class="vs-part-pill" title="Partecipanti connessi in tempo reale">
        <span class="vs-part-dot"></span>
        <span id="vs-regia-part-txt">1 partecipante</span>
      </div>
      <button id="b-room" class="vs-btn vs-room" title="Apri o chiudi l'accesso alla stanza per gli spettatori">🔒 Stanza: CHIUSA</button>
      <button id="b-mute-all" class="vs-btn vs-room" title="Muta/Smuta il microfono di tutti gli spettatori">🔊 Mute All: OFF</button>
      <button id="b-intro" class="vs-btn vs-share" style="justify-content:center;font-weight:700" title="Avvia o ferma la INTRO a tutto schermo">🎬 AVVIA INTRO</button>
      <div class="vs-grp">
        <button id="b-auto" class="vs-btn vs-auto active">A Auto-Voice</button>
        <button id="b-lux" class="vs-btn">1 Luxen</button>
        <button id="b-wox" class="vs-btn vs-wox">2 Wox</button>
        <button id="b-both" class="vs-btn vs-both">3 Entrambi</button>
        <button id="b-stand" class="vs-btn">0 Wait / Silenzio</button>
      </div>
      <div class="vs-grp">
        <button id="b-share" class="vs-btn vs-share" title="Condividi schermo (C)">C Condividi Schermo</button>
        <button id="b-zoom" class="vs-btn vs-both">Z Zoom</button>
        <button id="b-fps" class="vs-btn">FPS Reduce: OFF</button>
        <button id="b-mic" class="vs-btn vs-mic"><span id="mic-lbl">Auto-Mic: OFF</span><span class="vs-meter"><span id="mic-bar"></span></span></button>
        <button id="b-shuf" class="vs-btn">R Cambia Clip</button>
        <button id="b-set" class="vs-btn">Impostazioni</button>
        <button id="b-hide" class="vs-btn" title="Nascondi/mostra Regia per OBS (H)">H Clean (OBS)</button>
        <button id="b-fs" class="vs-btn">F Full</button>
      </div>
    `;
    document.body.appendChild(bar);
    this.regiaEl = bar;

    const set = document.createElement("aside");
    set.id = SETTINGS_ID;
    set.className = "vs-set vs-hidden";
    set.innerHTML = `
      <div style="display:flex;justify-content:space-between;margin-bottom:10px"><strong>Impostazioni</strong><button id="s-cls" style="background:none;border:none;color:#fff;cursor:pointer">✕</button></div>
      <label>Altezza <input id="s-h" type="range" min="40" max="100" value="100"></label>
      <label>Margine Luxen <input id="s-lx" type="range" min="-10" max="25" value="0"></label>
      <label>Margine Wox <input id="s-wx" type="range" min="-10" max="25" value="0"></label>
      <label class="chk"><input id="s-chr" type="checkbox"> Chroma Key</label>
      <label>Colore Key <input id="s-col" type="color" value="#00ff00"></label>
      <label>Tolleranza <input id="s-tol" type="range" min="10" max="180" value="75"></label>
      <label>Soglia Mic <input id="s-mth" type="range" min="2" max="60" value="12"></label>
      <label>Coda Voce (ms) <input id="s-mhd" type="range" min="100" max="800" step="20" value="260"></label>
      <label class="chk"><input id="s-fps-en" type="checkbox"> FPS Reduce (Anti Lip-Sync)</label>
      <label>FPS Target (<span id="s-fps-val">10</span> fps) <input id="s-fps" type="range" min="4" max="24" step="1" value="10"></label>
      <label class="chk"><input id="s-az" type="checkbox" checked> Auto-Zoom Random</label>
      <label class="chk"><input id="s-bdg" type="checkbox"> Mostra Etichette</label>
      <label class="chk"><input id="s-part" type="checkbox" checked> Mostra Partecipanti in Scena</label>
    `;
    document.body.appendChild(set);
    this.settingsEl = set;

    bar.querySelector("#b-room")!.addEventListener("click", () => this.setRoomOpen(!this.roomOpen));
    bar.querySelector("#b-mute-all")!.addEventListener("click", () => this.setMuteAll(!this.muteAll));
    bar.querySelector("#b-auto")!.addEventListener("click", () => this.setModes("auto", "auto"));
    bar.querySelector("#b-lux")!.addEventListener("click", () => this.setModes("manual_speak", "manual_stand"));
    bar.querySelector("#b-wox")!.addEventListener("click", () => this.setModes("manual_stand", "manual_speak"));
    bar.querySelector("#b-both")!.addEventListener("click", () => this.setModes("manual_speak", "manual_speak"));
    bar.querySelector("#b-stand")!.addEventListener("click", () => this.setModes("manual_stand", "manual_stand"));
    bar.querySelector("#b-intro")!.addEventListener("click", () => this.toggleIntro());
    bar.querySelector("#b-share")!.addEventListener("click", () => this.triggerScreenShare());
    bar.querySelector("#b-zoom")!.addEventListener("click", () => this.toggleManualZoom());
    bar.querySelector("#b-mic")!.addEventListener("click", () => (this.mic.active ? this.stopMic() : this.startMic()));
    bar.querySelector("#b-shuf")!.addEventListener("click", () => this.shuffle(true));
    bar.querySelector("#b-set")!.addEventListener("click", () => set.classList.toggle("vs-hidden"));
    set.querySelector("#s-cls")!.addEventListener("click", () => set.classList.add("vs-hidden"));
    bar.querySelector("#b-hide")!.addEventListener("click", () => this.toggleHud(true));
    bar.querySelector("#b-fs")!.addEventListener("click", () => this.toggleFullscreen());

    const syncSet = () => { this.applySettings(); this.sendRoom({ type: "vs_settings", settings: this.settings }); };
    bar.querySelector("#b-fps")!.addEventListener("click", () => {
      this.settings.fpsReduceEnabled = !this.settings.fpsReduceEnabled;
      syncSet();
    });
    set.querySelector("#s-h")!.addEventListener("input", (e) => { this.settings.charHeight = Number((e.target as HTMLInputElement).value); syncSet(); });
    set.querySelector("#s-lx")!.addEventListener("input", (e) => { this.settings.luxenX = Number((e.target as HTMLInputElement).value); syncSet(); });
    set.querySelector("#s-wx")!.addEventListener("input", (e) => { this.settings.woxX = Number((e.target as HTMLInputElement).value); syncSet(); });
    set.querySelector("#s-chr")!.addEventListener("change", (e) => { this.settings.chromaEnabled = (e.target as HTMLInputElement).checked; syncSet(); });
    set.querySelector("#s-col")!.addEventListener("input", (e) => { this.settings.chromaColor = (e.target as HTMLInputElement).value; syncSet(); });
    set.querySelector("#s-tol")!.addEventListener("input", (e) => { this.settings.chromaTolerance = Number((e.target as HTMLInputElement).value); syncSet(); });
    set.querySelector("#s-mth")!.addEventListener("input", (e) => { this.mic.threshold = Number((e.target as HTMLInputElement).value); });
    set.querySelector("#s-mhd")!.addEventListener("input", (e) => { this.mic.holdMs = Number((e.target as HTMLInputElement).value); });
    set.querySelector("#s-fps-en")!.addEventListener("change", (e) => { this.settings.fpsReduceEnabled = (e.target as HTMLInputElement).checked; syncSet(); });
    set.querySelector("#s-fps")!.addEventListener("input", (e) => { this.settings.fpsReduceTarget = Number((e.target as HTMLInputElement).value); syncSet(); });
    set.querySelector("#s-az")!.addEventListener("change", (e) => { this.settings.autoZoom = (e.target as HTMLInputElement).checked; syncSet(); });
    set.querySelector("#s-bdg")!.addEventListener("change", (e) => { this.settings.showBadges = (e.target as HTMLInputElement).checked; syncSet(); });
    set.querySelector("#s-part")!.addEventListener("change", (e) => { this.settings.showParticipants = (e.target as HTMLInputElement).checked; syncSet(); });

    this.applySettings();
    this.updateRegiaBtns();
    this.updateParticipantCount();
    this.startMic();

    const onBeforeUnload = () => {
      if (this.isPopoutOpen()) {
        try { this.popoutWin?.close(); } catch {}
      }
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    this.cleanups.push(() => window.removeEventListener("beforeunload", onBeforeUnload));
  }

  private isPopoutOpen(): boolean {
    return Boolean(this.popoutWin && !this.popoutWin.closed);
  }

  private syncPopoutBtn() {
    const btn = this.regiaEl?.querySelector("#b-pop");
    if (!btn) return;
    const open = this.isPopoutOpen();
    btn.classList.toggle("active", open);
    btn.textContent = open ? "P Ripristina Finestra" : "P Regia Esterna";
  }

  private async openPopout() {
    if (!this.regiaEl || !this.settingsEl || !this.isPresenter) return;
    if (this.isPopoutOpen()) {
      this.popoutWin?.focus();
      return;
    }

    let popWin: Window | null = null;
    const isTopLevel = window.self === window.top;
    if (!isTopLevel) {
      // Dentro l'iframe sandbox di Oncyber i popup sono bloccati: attiva direttamente Clean View (premi H per ripristinare)
      this.toggleHud(true);
      return;
    }

    const pip = (window as any).documentPictureInPicture;
    if (window.isSecureContext && pip && typeof pip.requestWindow === "function") {
      try {
        popWin = await pip.requestWindow({ width: 370, height: 680 });
      } catch {
        popWin = null;
      }
    }

    if (!popWin) {
      popWin = window.open(
        "",
        "vs_oncyber_regia_popout",
        "popup=yes,width=370,height=700,resizable=yes,scrollbars=yes"
      );
    }

    if (!popWin) {
      // L'iframe sandbox di Oncyber blocca i popup: attiva subito Clean View totale (ripristinabile con H)
      console.warn("[VirtualSet] Popup bloccato dall'iframe Oncyber: attivo Clean View (premi H per mostrare la regia).");
      this.toggleHud(true);
      return;
    }

    this.popoutWin = popWin;
    this.popoutClosing = false;

    const popDoc = popWin.document;
    popDoc.title = "Regia Virtual Set — Luxen & Wox";
    popDoc.head.innerHTML = "";
    popDoc.body.innerHTML = "";

    const st = popDoc.createElement("style");
    st.textContent = `
      ${this.styleEl?.textContent || ""}
      html,body{margin:0;padding:10px;background:#0b0e14;color:#eef2f7;font-family:system-ui,sans-serif;overflow-y:auto;overflow-x:hidden;user-select:none}
      .vs-popout-hdr{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:9px 11px;margin-bottom:10px;border-radius:10px;background:rgba(14,165,233,.14);border:1px solid rgba(56,189,248,.35)}
      .vs-popout-ttl{font-size:12px;font-weight:700;color:#bae6fd}
      .vs-popout-dock{padding:5px 9px;border-radius:7px;border:1px solid rgba(255,255,255,.2);background:rgba(255,255,255,.08);color:#eef2f7;font-size:11px;font-weight:600;cursor:pointer}
      .vs-popout-dock:hover{background:rgba(255,255,255,.16)}
      #${REGIA_ID}{position:static!important;left:auto!important;top:auto!important;transform:none!important;width:100%!important;max-height:none!important}
      #${REGIA_ID} .vs-grp{display:grid!important;grid-template-columns:1fr 1fr;gap:6px}
      #${REGIA_ID} #b-hide{display:none!important}
      #${SETTINGS_ID}{position:static!important;top:auto!important;right:auto!important;width:100%!important;max-height:none!important;margin-top:10px}
    `;
    popDoc.head.appendChild(st);

    const hdr = popDoc.createElement("div");
    hdr.className = "vs-popout-hdr";
    const ttl = popDoc.createElement("span");
    ttl.className = "vs-popout-ttl";
    ttl.textContent = "Regia Esterna (OBS Safe)";
    const dock = popDoc.createElement("button");
    dock.className = "vs-popout-dock";
    dock.textContent = "Ripristina";
    dock.addEventListener("click", () => this.closePopout(false));
    hdr.appendChild(ttl);
    hdr.appendChild(dock);
    popDoc.body.appendChild(hdr);

    // Sulla finestra principale non deve rimanere alcun controllo o pulsante flottante
    this.hudHidden = false;
    this.regiaEl.classList.remove("vs-hidden");
    this.floatBtn?.classList.add("vs-hidden");

    popDoc.body.appendChild(popDoc.adoptNode(this.regiaEl));
    popDoc.body.appendChild(popDoc.adoptNode(this.settingsEl));
    this.syncPopoutBtn();

    this.popoutKeyHandler = (e: KeyboardEvent) => {
      if (!this.started || !this.isPresenter || e.repeat) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (this.isTypingTarget(e, popDoc)) return;
      if (this.handlePresenterKey(e.key.toLowerCase())) {
        e.preventDefault();
      }
    };
    popWin.addEventListener("keydown", this.popoutKeyHandler);
    popWin.addEventListener("pagehide", () => this.closePopout(true));
    popWin.addEventListener("beforeunload", () => this.closePopout(true));
  }

  private closePopout(fromWindowEvent = false) {
    if (this.popoutClosing || !this.popoutWin) return;
    this.popoutClosing = true;
    const popWin = this.popoutWin;
    this.popoutWin = null;

    if (this.popoutKeyHandler) {
      try { popWin.removeEventListener("keydown", this.popoutKeyHandler); } catch {}
      this.popoutKeyHandler = null;
    }

    if (!this.disposed) {
      if (this.regiaEl && this.regiaEl.ownerDocument !== document) {
        document.body.appendChild(document.adoptNode(this.regiaEl));
      }
      if (this.settingsEl && this.settingsEl.ownerDocument !== document) {
        document.body.appendChild(document.adoptNode(this.settingsEl));
      }
      this.hudHidden = false;
      this.regiaEl?.classList.remove("vs-hidden");
      this.floatBtn?.classList.add("vs-hidden");
      this.syncPopoutBtn();
    }

    if (!fromWindowEvent && !popWin.closed) {
      try { popWin.close(); } catch {}
    }
    this.popoutClosing = false;
  }

  private togglePopout() {
    this.toggleHud();
  }

  private toggleFullscreen() {
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen?.().catch(() => {});
    } else {
      document.exitFullscreen?.().catch(() => {});
    }
  }

  private isTypingTarget(e: KeyboardEvent, doc: Document = document): boolean {
    const isEditableEl = (node: any): boolean => {
      if (!node || typeof node !== "object" || node.nodeType !== 1) return false;
      const tag = typeof node.tagName === "string" ? node.tagName.toUpperCase() : "";
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
      if (node.isContentEditable) return true;
      const ce = node.getAttribute?.("contenteditable");
      if (ce !== null && ce !== undefined && ce !== "false") return true;
      const role = node.getAttribute?.("role");
      if (role === "textbox" || role === "combobox" || role === "searchbox") return true;
      return false;
    };

    const editableSelector = 'input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"], [role="combobox"], [role="searchbox"]';
    const target = e.target as any;
    if (isEditableEl(target) || target?.closest?.(editableSelector)) return true;

    let active: any = doc.activeElement;
    while (active) {
      if (isEditableEl(active) || active.closest?.(editableSelector)) return true;
      active = active.shadowRoot?.activeElement || null;
    }

    if (typeof e.composedPath === "function") {
      for (const node of e.composedPath()) {
        if (isEditableEl(node)) return true;
      }
    }
    return false;
  }

  private handlePresenterKey(k: string): boolean {
    if (k === "a") this.setModes("auto", "auto");
    else if (k === "1" || k === "l") this.setModes("manual_speak", "manual_stand");
    else if (k === "2" || k === "w") this.setModes("manual_stand", "manual_speak");
    else if (k === "3" || k === "b") this.setModes("manual_speak", "manual_speak");
    else if (k === "0" || k === "s") this.setModes("manual_stand", "manual_stand");
    else if (k === "c") this.triggerScreenShare();
    else if (k === "r") this.shuffle(true);
    else if (k === "z") this.toggleManualZoom();
    else if (k === "m") this.mic.active ? this.stopMic() : this.startMic();
    else if (k === "p") this.togglePopout();
    else if (k === "h") this.toggleHud();
    else if (k === "f") this.toggleFullscreen();
    else return false;
    return true;
  }

  private toggleHud(hide?: boolean) {
    if (!this.regiaEl) return;
    this.hudHidden = typeof hide === "boolean" ? hide : !this.hudHidden;
    this.regiaEl.classList.toggle("vs-hidden", this.hudHidden);
    // In Clean View per OBS nasconde anche il pulsante flottante: si riapre premendo H
    this.floatBtn?.classList.add("vs-hidden");
    if (this.hudHidden) this.settingsEl?.classList.add("vs-hidden");
  }

  // ==========================================================================
  // RICONOSCIMENTO PRESENTATORI (@andrearotondo / Luxen_presentatore)
  // ==========================================================================
  private getMainPlayer(): any {
    const a = AWE as any;
    const sid = a?.Player?.sessionId;
    return a?.Player || (sid ? a?.GameClient?.room?.players?.[sid] : null) || a?.Players?.main || null;
  }

  private getLocalPlayerCandidates(): any[] {
    const a = AWE as any;
    const w = World as any;
    const sid = a?.Player?.sessionId;
    const list = [
      a?.Player,
      a?.Player?.avatar,
      sid ? a?.GameClient?.room?.players?.[sid] : null,
      sid ? a?.GameClient?.room?.state?.players?.get?.(sid) : null,
      sid ? a?.GameClient?.room?.state?.players?.[sid] : null,
      a?.Players?.main,
      a?.User,
      a?.Session,
      w?.player,
    ];
    return list.filter((x) => x && typeof x === "object");
  }

  private getParticipantCount(excludeSessionId?: string): number {
    const a = AWE as any;
    const room = this.boundRoom || a?.GameClient?.room;

    // 1. Conteggio dalla Room Colyseus (solo chiavi reali, senza avatar 3D o proprietà interne)
    let roomCount = 1;
    try {
      const roomIds = new Set<string>();
      const addRoomEntry = (p: any, k?: string) => {
        if (!p || typeof p !== "object") return;
        if (k && (k.startsWith("$") || k.startsWith("_"))) return;
        const sid =
          (typeof p.sessionId === "string" && p.sessionId) ||
          (k && typeof k === "string" ? k : "");
        if (!sid || (excludeSessionId && sid === excludeSessionId)) return;
        roomIds.add(sid);
      };

      const rp = room?.players;
      if (rp && typeof rp === "object" && !Array.isArray(rp)) {
        Object.entries(rp).forEach(([k, p]) => addRoomEntry(p, k));
      }

      if (roomIds.size === 0) {
        const sp = room?.state?.players;
        if (sp) {
          if (typeof sp.forEach === "function") {
            sp.forEach((p: any, k: any) => addRoomEntry(p, typeof k === "string" ? k : undefined));
          } else if (typeof sp === "object") {
            Object.entries(sp).forEach(([k, p]) => addRoomEntry(p, k));
          }
        }
      }

      if (roomIds.size > 0) roomCount = roomIds.size;
    } catch {}

    // 2. Canale Agora (solo Array nativo remoteUsers dell'SDK Agora)
    let agoraCount = 1;
    try {
      const remote = this.boundAgora?.client?.remoteUsers;
      if (Array.isArray(remote) && remote.length > 0) {
        agoraCount = 1 + remote.length;
      }
    } catch {}

    // 3. Heartbeat di presenza broadcast (conta tutti i client connessi, anche non loggati)
    const now = Date.now();
    for (const [pid, info] of Array.from(this.presencePeers.entries())) {
      if (now - info.ts > 5000 || (excludeSessionId && info.sid === excludeSessionId)) {
        this.presencePeers.delete(pid);
      }
    }
    const presenceCount = 1 + this.presencePeers.size;

    return Math.max(1, roomCount, agoraCount, presenceCount);
  }

  private updateParticipantCount(excludeSessionId?: string) {
    const count = this.getParticipantCount(excludeSessionId);
    const label = count === 1 ? "1 partecipante" : `${count} partecipanti`;
    if (count !== this.lastParticipantCount) {
      this.lastParticipantCount = count;
    }
    const regiaTxt = this.regiaEl?.querySelector("#vs-regia-part-txt");
    if (regiaTxt && regiaTxt.textContent !== label) {
      regiaTxt.textContent = label;
    }
    const stageTxt = this.stagePartEl?.querySelector("#vs-stage-part-txt");
    if (stageTxt && stageTxt.textContent !== label) {
      stageTxt.textContent = label;
    }
  }

  private getAllPlayers(): any[] {
    const out = new Set<any>();
    const main = this.getMainPlayer();
    if (main) out.add(main);
    const roomPlayers = (AWE as any)?.GameClient?.room?.players;
    if (roomPlayers && typeof roomPlayers === "object") {
      Object.values(roomPlayers).forEach((p: any) => { if (p) out.add(p); });
    }
    return Array.from(out);
  }

  private extractNameIds(p: any): string[] {
    if (!p || typeof p !== "object") return [];
    const raw = [
      p.handle, p.name, p.username, p.displayName,
      p.avatar?.text, p.data?.handle, p.data?.name, p.data?.username,
      p.profile?.handle, p.profile?.name, p.user?.handle, p.user?.name,
    ];
    return raw.map(norm).filter(Boolean);
  }

  private roleOf(p: any): Role {
    if (!p) return "spectator";
    const ids = [...this.extractNameIds(p), norm(p.userId)].filter(Boolean);
    for (const n of ids) {
      if (n === norm(WOX_USER)) return "wox";
      if (LUXEN_USERS.some((u) => n === norm(u))) return "luxen";
    }
    return "spectator";
  }

  private refreshRole() {
    const candidates = this.getLocalPlayerCandidates();
    let r: Role = "spectator";
    let hasReadableName = false;
    for (const p of candidates) {
      if (this.extractNameIds(p).length > 0) hasReadableName = true;
      const role = this.roleOf(p);
      if (role !== "spectator") {
        r = role;
        break;
      }
    }
    const prevPresenter = this.isPresenter;
    const prevResolved = this.roleResolved;
    this.localRole = r;
    this.isPresenter = r === "wox" || r === "luxen";
    if (this.isPresenter) {
      if (!this.receivedRoomOpenState) {
        try {
          if (localStorage.getItem("vs_room_open") === "1") {
            this.roomOpen = true;
            this.updateRoomGate();
            this.updateRegiaBtns();
          }
        } catch {}
      }
      this.autoEnableNativeVoiceMic();
    }
    if (this.isPresenter || hasReadableName || this.started) this.roleResolved = true;
    document.body.classList.toggle("vs-presenter", this.isPresenter);
    document.body.classList.toggle("vs-pending", !this.roleResolved);

    if (this.isPresenter && !this.regiaMounted) {
      this.mountRegia();
    }
    this.updateRoomGate();
    if (this.initialized && (prevPresenter !== this.isPresenter || prevResolved !== this.roleResolved)) {
      const foundIds = Array.from(new Set(candidates.flatMap((p) => this.extractNameIds(p))));
      console.log("[VirtualSet] ruolo:", this.localRole, "isPresenter:", this.isPresenter, "resolved:", this.roleResolved, "ids:", foundIds);
      this.syncStreamComponent();
      this.applyOncyberUI();
      this.preserveVoiceUI();
    }
  }

  // ==========================================================================
  // MICROFONO AUTO-VOICE DEI PRESENTATORI
  // ==========================================================================
  private async startMic() {
    if (this.mic.active || this.mic.starting || !this.isPresenter || !navigator.mediaDevices?.getUserMedia) return;
    this.mic.starting = true;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
      const AC = window.AudioContext || (window as any).webkitAudioContext;
      const ctx: AudioContext = new AC();
      if (ctx.state === "suspended") await ctx.resume().catch(() => {});
      const an = ctx.createAnalyser();
      an.fftSize = 512;
      ctx.createMediaStreamSource(stream).connect(an);
      this.mic.stream = stream;
      this.mic.ctx = ctx;
      this.mic.analyser = an;
      this.mic.data = new Uint8Array(an.fftSize);
      this.mic.active = true;
      this.mic.needsGesture = false;
      const lbl = this.regiaEl?.querySelector("#mic-lbl");
      if (lbl) lbl.textContent = "Auto-Mic: ON";
      this.regiaEl?.querySelector("#b-mic")?.classList.add("active");
    } catch {
      this.mic.needsGesture = true;
    } finally {
      this.mic.starting = false;
    }
  }

  private stopMic() {
    this.mic.stream?.getTracks().forEach((t) => t.stop());
    this.mic.ctx?.close().catch(() => {});
    this.mic.active = false;
    this.mic.analyser = null;
    if (this.mic.speaking) { this.mic.speaking = false; this.setVoice(this.localRole as CharKey, false, true); }
    const lbl = this.regiaEl?.querySelector("#mic-lbl");
    if (lbl) lbl.textContent = "Auto-Mic: OFF";
    this.regiaEl?.querySelector("#b-mic")?.classList.remove("active");
  }

  private updateMic() {
    if (!this.isPresenter || !this.mic.active || !this.mic.analyser || !this.mic.data) return;
    this.mic.analyser.getByteTimeDomainData(this.mic.data);
    let sq = 0;
    for (let i = 0; i < this.mic.data.length; i++) { const n = (this.mic.data[i] - 128) / 128; sq += n * n; }
    const lvl = Math.min(100, Math.round(Math.sqrt(sq / this.mic.data.length) * 260));
    const bar = this.regiaEl?.querySelector("#mic-bar") as HTMLElement | null;
    if (bar) bar.style.width = `${lvl}%`;
    const now = performance.now();
    if (lvl >= this.mic.threshold) {
      this.mic.lastTs = now;
      if (!this.mic.speaking) { this.mic.speaking = true; this.setVoice(this.localRole as CharKey, true, true); }
    } else if (this.mic.speaking && now - this.mic.lastTs > this.mic.holdMs) {
      this.mic.speaking = false;
      this.setVoice(this.localRole as CharKey, false, true);
    }
  }

  private setVoice(ch: CharKey, sp: boolean, send: boolean) {
    if (ch === "luxen") { if (this.luxenVoice === sp) return; this.luxenVoice = sp; }
    else { if (this.woxVoice === sp) return; this.woxVoice = sp; }
    this.applyAnims();
    if (send) this.sendRoom({ type: "vs_voice", ch, sp });
  }

  private setModes(lm: Mode, wm: Mode) {
    this.luxenMode = lm;
    this.woxMode = wm;
    this.applyAnims();
    this.updateRegiaBtns();
    this.sendRoom({ type: "vs_regia", lm, wm });
  }

  private getSpeakingFlags(): { lSpeaking: boolean; wSpeaking: boolean } {
    const lSpeaking = this.luxenMode === "manual_speak" || (this.luxenMode === "auto" && this.luxenVoice);
    const wSpeaking = this.woxMode === "manual_speak" || (this.woxMode === "auto" && this.woxVoice);
    return { lSpeaking, wSpeaking };
  }

  private getEffectiveStates(): { lSt: AnimState; wSt: AnimState } {
    const { lSpeaking, wSpeaking } = this.getSpeakingFlags();
    // Quando nessuno dei due parla, entrambi passano in animazione "wait"
    if (!lSpeaking && !wSpeaking) return { lSt: "wait", wSt: "wait" };
    return { lSt: lSpeaking ? "speak" : "stand", wSt: wSpeaking ? "speak" : "stand" };
  }

  private shuffle(send: boolean) {
    const { lSt, wSt } = this.getEffectiveStates();
    this.luxen?.switchToNextClip(lSt);
    this.wox?.switchToNextClip(wSt);
    if (send) this.sendRoom({ type: "vs_shuffle" });
  }

  private applyAnims() {
    const { lSt, wSt } = this.getEffectiveStates();
    this.luxen?.setState(lSt);
    this.wox?.setState(wSt);
  }

  // ==========================================================================
  // ZOOM FULLSCREEN DINAMICO (16:9 SINCRONIZZATO IN MULTIPLAYER)
  // ==========================================================================
  private isZoomLeader(): boolean {
    if (!this.isPresenter) return false;
    if (this.localRole === "wox") return true;
    // Se Luxen è presente e Wox non è nella stanza, Luxen dirige l'auto-zoom
    const hasWox = this.getAllPlayers().some((p) => this.roleOf(p) === "wox");
    return !hasWox;
  }

  private pickAttendonoClipIdx(): number {
    const list = ASSETS.attendono;
    if (list.length <= 1) return 0;
    const prev = this.zoom.lastAttendonoIdx;
    const pool: number[] = [];
    for (let i = 0; i < list.length; i++) if (i !== prev) pool.push(i);
    const idx = pool[Math.floor(Math.random() * pool.length)];
    this.zoom.lastAttendonoIdx = idx;
    return idx;
  }

  private pickZoomClipIdx(ch: CharKey, kind: "zoom" | "campomedio" = "zoom"): number {
    const list = ASSETS[ch][kind];
    if (list.length <= 1) return 0;
    const store = kind === "campomedio" ? this.zoom.lastCampoIdx : this.zoom.lastIdx;
    const prev = store[ch];
    const pool: number[] = [];
    for (let i = 0; i < list.length; i++) if (i !== prev) pool.push(i);
    const idx = pool[Math.floor(Math.random() * pool.length)];
    store[ch] = idx;
    return idx;
  }

  private pickPresenterShotKind(ch: CharKey): "zoom" | "campomedio" {
    const hasZoom = ASSETS[ch].zoom.length > 0;
    const hasCampo = ASSETS[ch].campomedio.length > 0;
    if (hasZoom && !hasCampo) return "zoom";
    if (!hasZoom && hasCampo) return "campomedio";
    // Alterna preferibilmente tra zoom e campo medio (70% cambia tipo, 30% casuale)
    const prev = this.zoom.lastShotKind[ch];
    const next: "zoom" | "campomedio" =
      Math.random() < 0.7 ? (prev === "zoom" ? "campomedio" : "zoom") : (Math.random() < 0.5 ? "zoom" : "campomedio");
    this.zoom.lastShotKind[ch] = next;
    return next;
  }

  private startPresenterShot(ch: CharKey, send: boolean, manual = false) {
    const kind = this.pickPresenterShotKind(ch);
    const clipIdx = this.pickZoomClipIdx(ch, kind);
    // Offset casuale da 0 a 4 secondi per variare il punto di ingresso dell'animazione
    const startOffset = Number((Math.random() * 4).toFixed(2));
    this.zoom.seq++;
    this.startZoom(ch, clipIdx, this.zoom.seq, send, manual, kind, startOffset);
  }

  private startAttendonoShot(send: boolean) {
    if (!ASSETS.attendono.length) return;
    const clipIdx = this.pickAttendonoClipIdx();
    this.zoom.seq++;
    this.startZoom("luxen", clipIdx, this.zoom.seq, send, false, "attendono");
  }

  private toggleIntro() {
    if (!this.isPresenter) return;
    if (this.zoom.active && this.zoom.kind === "intro") {
      this.stopZoom(true);
      return;
    }
    this.zoom.seq++;
    this.startZoom("luxen", 0, this.zoom.seq, true, true, "intro", 0);
  }

  private toggleManualZoom() {
    if (!this.isPresenter) return;
    if (this.zoom.active && this.zoom.kind !== "attendono") {
      this.stopZoom(true);
      return;
    }
    const { lSpeaking, wSpeaking } = this.getSpeakingFlags();
    const ch: CharKey =
      lSpeaking && !wSpeaking ? "luxen" :
      wSpeaking && !lSpeaking ? "wox" :
      Math.random() < 0.5 ? "luxen" : "wox";
    this.startPresenterShot(ch, true, true);
  }

  private startZoom(
    ch: CharKey,
    clipIdx: number,
    seq: number,
    send: boolean,
    manual = false,
    kind: FullscreenKind = "zoom",
    startOffset = 0
  ) {
    if (this.disposed || !this.zoomVideo || !this.zoomLayer || !this.zoomCanvas) return;
    const list =
      kind === "intro" ? ASSETS.intro : kind === "attendono" ? ASSETS.attendono : ASSETS[ch]?.[kind];
    if (!list || !list.length) return;
    const safeIdx = ((clipIdx % list.length) + list.length) % list.length;
    const clipUrl = list[safeIdx];
    const safeOffset = kind === "attendono" || kind === "intro" ? 0 : Math.max(0, Math.min(4, Number(startOffset) || 0));

    const tk = ++this.zoom.token;
    this.zoom.active = true;
    this.zoom.visible = false;
    this.zoom.kind = kind;
    this.zoom.ch = ch;
    this.zoom.clipIdx = safeIdx;
    this.zoom.startOffset = safeOffset;
    this.zoom.seq = Math.max(this.zoom.seq, seq);
    this.zoom.manual = manual;
    this.zoom.silentSinceTs = 0;
    this.regiaEl?.querySelector("#b-intro")?.classList.toggle("active", kind === "intro");
    this.regiaEl?.querySelector("#b-zoom")?.classList.toggle("active", kind === "zoom" || kind === "campomedio");

    if (send) {
      this.sendRoom({
        type: "vs_zoom",
        active: true,
        kind,
        ch,
        clipIdx: safeIdx,
        startOffset: safeOffset,
        seq: this.zoom.seq,
        manual,
      });
    }

    const v = this.zoomVideo;
    const reveal = () => {
      if (this.disposed || tk !== this.zoom.token) return;
      waitFrame(v, () => {
        if (this.disposed || tk !== this.zoom.token) return;
        this.zoom.lastDrawTs = performance.now();
        this.drawZoomFrame(v);
        this.zoom.visible = true;
        this.zoomLayer?.classList.remove("vs-hidden");
        this.rootEl?.classList.add("vs-zoom-active");
        if (this.zoomBadge) {
          this.zoomBadge.textContent =
            kind === "intro"
              ? "PUNTIGEEK · INTRO"
              : kind === "attendono"
              ? "STUDIO · ATTESA"
              : kind === "campomedio"
              ? `${ch.toUpperCase()} · CAMPO MEDIO`
              : `${ch.toUpperCase()} · ZOOM`;
        }
      });
    };

    const startPlay = () => {
      if (this.disposed || tk !== this.zoom.token) return;
      v.muted = kind !== "intro";
      const p = v.play();
      if (p?.then) {
        p.then(reveal).catch(() => {
          if (this.disposed || tk !== this.zoom.token) return;
          if (!v.muted) {
            // Fallback se il browser blocca autoplay con audio per uno spettatore
            v.muted = true;
            v.play().then(reveal).catch(reveal);
          } else {
            reveal();
          }
        });
      } else {
        reveal();
      }
    };

    const seekAndPlay = () => {
      if (this.disposed || tk !== this.zoom.token) return;
      // Per intro e attendono riproduci dall'inizio completo;
      // per zoom/campomedio parti da un offset casuale 0..4s lasciando almeno ~2s di clip
      const dur = isFinite(v.duration) && v.duration > 0 ? v.duration : 1;
      const s =
        kind === "attendono" || kind === "intro"
          ? 0
          : Math.min(this.trim.start + safeOffset, Math.max(this.trim.start, dur - Math.max(2.0, this.trim.end + 0.5)));
      if (v.seeking || Math.abs(v.currentTime - s) > 0.02) {
        v.addEventListener("seeked", startPlay, { once: true });
        if (!v.seeking) try { v.currentTime = s; } catch { startPlay(); }
      } else startPlay();
    };

    v.pause();
    v.crossOrigin = "anonymous";
    v.addEventListener("loadeddata", seekAndPlay, { once: true });
    v.addEventListener("error", () => { if (!this.disposed && tk === this.zoom.token) this.stopZoom(false); }, { once: true });
    v.src = clipUrl;
    v.load();
  }

  private stopZoom(send: boolean) {
    const wasActive = this.zoom.active || this.zoom.visible;
    this.zoom.token++;
    this.zoom.active = false;
    this.zoom.visible = false;
    this.zoom.manual = false;
    this.zoom.silentSinceTs = 0;
    this.zoom.nextAutoTs = 0;
    // Mantieni la vista generale (speak a 2) per almeno 4.5s prima di tornare a zoom/campo medio
    this.zoom.speakViewUntilTs = performance.now() + 4500;

    if (this.zoomVideo) {
      this.zoomVideo.pause();
      this.zoomVideo.muted = true;
    }
    this.zoomLayer?.classList.add("vs-hidden");
    this.rootEl?.classList.remove("vs-zoom-active");
    this.regiaEl?.querySelector("#b-zoom")?.classList.remove("active");
    this.regiaEl?.querySelector("#b-intro")?.classList.remove("active");

    if (send && wasActive) {
      this.zoom.seq++;
      this.sendRoom({ type: "vs_zoom", active: false, seq: this.zoom.seq });
    }
  }

  private onCharacterClipEnded(ch: CharKey, st: AnimState) {
    // Quando finisce una clip di speak (mentre siamo nella vista speak a 2),
    // sposta subito su un campo medio o zoom del presentatore che sta parlando per fluidità!
    if (st !== "speak") return;
    if (!this.isZoomLeader() || !this.settings.autoZoom) return;
    if (this.agoraScreenVideos.size > 0) return;
    if (this.zoom.active) return;
    if (performance.now() < this.zoom.speakViewUntilTs) return;

    const { lSpeaking, wSpeaking } = this.getSpeakingFlags();
    const isThisSpeaking = ch === "luxen" ? lSpeaking : wSpeaking;
    if (isThisSpeaking) {
      this.startPresenterShot(ch, true, false);
    } else if (lSpeaking || wSpeaking) {
      const other: CharKey = lSpeaking ? "luxen" : "wox";
      this.startPresenterShot(other, true, false);
    } else {
      this.startAttendonoShot(true);
    }
  }

  private onFullscreenClipEnded() {
    if (!this.isZoomLeader()) {
      this.stopZoom(false);
      return;
    }
    const { lSpeaking, wSpeaking } = this.getSpeakingFlags();
    const screenShareOn = this.agoraScreenVideos.size > 0;
    if (screenShareOn || !this.settings.autoZoom) {
      this.stopZoom(true);
      return;
    }
    if (this.zoom.kind === "attendono") {
      // Finito attendono: se nessuno parla proietta un altro attendono, altrimenti passa al presentatore
      if (lSpeaking || wSpeaking) {
        const ch: CharKey =
          lSpeaking && !wSpeaking ? "luxen" :
          wSpeaking && !lSpeaking ? "wox" :
          Math.random() < 0.5 ? "luxen" : "wox";
        this.startPresenterShot(ch, true, false);
      } else {
        this.startAttendonoShot(true);
      }
      return;
    }
    // Finito zoom / campo medio:
    // se qualcuno sta ancora parlando torna alla situazione speak (vista a 2), altrimenti passa ad attendono
    if (lSpeaking || wSpeaking) {
      this.stopZoom(true);
    } else {
      this.startAttendonoShot(true);
    }
  }

  private drawZoomFrame(v: HTMLVideoElement) {
    if (!this.zoomCanvas || !v.videoWidth || !v.videoHeight) return;
    const w = v.videoWidth;
    const h = v.videoHeight;
    if (this.zoomCanvas.width !== w || this.zoomCanvas.height !== h) {
      this.zoomCanvas.width = w;
      this.zoomCanvas.height = h;
    }
    const ctx = this.zoomCanvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return;
    ctx.drawImage(v, 0, 0, w, h);

    if (this.chroma.enabled) {
      try {
        const frame = ctx.getImageData(0, 0, w, h);
        const d = frame.data;
        const { r: kr, g: kg, b: kb, tolerance, smoothness } = this.chroma;
        const tolSq = tolerance * tolerance;
        const softSq = (tolerance + smoothness) * (tolerance + smoothness);
        for (let i = 0; i < d.length; i += 4) {
          const distSq = (d[i] - kr) ** 2 + (d[i + 1] - kg) ** 2 + (d[i + 2] - kb) ** 2;
          if (distSq <= tolSq) d[i + 3] = 0;
          else if (smoothness > 0 && distSq < softSq) {
            const a = (Math.sqrt(distSq) - tolerance) / smoothness;
            d[i + 3] = Math.round(d[i + 3] * Math.max(0, Math.min(1, a)));
          }
        }
        ctx.putImageData(frame, 0, 0);
      } catch {
        this.chroma.enabled = false;
      }
    }
  }

  private tickZoom(now: number) {
    // 1. Disegna il frame corrente del layer fullscreen (attendono / zoom / campomedio) e gestisce la fine clip
    if (this.zoom.active && this.zoom.visible && this.zoomVideo) {
      const v = this.zoomVideo;
      if (v.readyState >= 2 && v.videoWidth > 0) {
        const interval = this.fpsReduce.enabled ? 1000 / Math.max(1, this.fpsReduce.fps) : 0;
        const elapsed = now - this.zoom.lastDrawTs;
        if (!interval || elapsed >= interval) {
          this.zoom.lastDrawTs = interval && elapsed < interval * 2 ? now - (elapsed % interval) : now;
          this.drawZoomFrame(v);
        }
      }
      const endMargin = this.zoom.kind === "attendono" || this.zoom.kind === "intro" ? 0.05 : this.trim.end;
      if (v.ended || (!v.paused && isFinite(v.duration) && v.duration - v.currentTime <= endMargin)) {
        this.onFullscreenClipEnded();
        return;
      }
    }

    // 2. Regia automatica (eseguita solo dal leader presentatore e sincronizzata in room a tutti)
    if (!this.isZoomLeader()) return;

    const { lSpeaking, wSpeaking } = this.getSpeakingFlags();
    const screenShareOn = this.agoraScreenVideos.size > 0;

    if (screenShareOn) {
      if (this.zoom.active) this.stopZoom(true);
      return;
    }

    if (this.zoom.active) {
      if (this.zoom.kind === "attendono") {
        // Appena uno dei presentatori parla, passa subito a zoom o campo medio del presentatore
        if (lSpeaking || wSpeaking) {
          const ch: CharKey =
            lSpeaking && !wSpeaking ? "luxen" :
            wSpeaking && !lSpeaking ? "wox" :
            Math.random() < 0.5 ? "luxen" : "wox";
          this.startPresenterShot(ch, true, false);
        }
        return;
      }

      if (!this.zoom.manual) {
        const zoomedSpeaking = this.zoom.ch === "luxen" ? lSpeaking : wSpeaking;
        const otherSpeaking = this.zoom.ch === "luxen" ? wSpeaking : lSpeaking;
        if (!zoomedSpeaking && otherSpeaking) {
          // L'altro presentatore ha preso parola: passa subito a zoom o campo medio del nuovo presentatore
          const other: CharKey = this.zoom.ch === "luxen" ? "wox" : "luxen";
          this.startPresenterShot(other, true, false);
          return;
        }
        if (!lSpeaking && !wSpeaking) {
          if (!this.zoom.silentSinceTs) this.zoom.silentSinceTs = now;
          else if (now - this.zoom.silentSinceTs > 500) {
            this.startAttendonoShot(true);
            return;
          }
        } else {
          this.zoom.silentSinceTs = 0;
        }
      }
      return;
    }

    // Siamo nella vista a 2 presentatori (situazione speak)
    if (!this.settings.autoZoom) return;

    if (!lSpeaking && !wSpeaking) {
      if (!this.zoom.silentSinceTs) this.zoom.silentSinceTs = now;
      else if (now - this.zoom.silentSinceTs > 450) {
        this.startAttendonoShot(true);
      }
    } else {
      this.zoom.silentSinceTs = 0;
    }
  }

  private setRoomOpen(open: boolean) {
    if (!this.isPresenter) return;
    this.receivedRoomOpenState = true;
    this.roomOpen = Boolean(open);
    try { localStorage.setItem("vs_room_open", this.roomOpen ? "1" : "0"); } catch {}
    this.updateRoomGate();
    this.updateRegiaBtns();
    this.sendRoom({ type: "vs_room_open", open: this.roomOpen });
  }

  private updateRoomGate() {
    const blocked = !this.isPresenter && !this.roomOpen;
    this.closedGateEl?.classList.toggle("vs-hidden", !blocked);
    this.stagePartEl?.classList.toggle("vs-hidden", blocked || !this.settings.showParticipants);
  }

  private setMuteAll(muted: boolean) {
    if (!this.isPresenter) return;
    this.muteAll = Boolean(muted);
    this.updateRegiaBtns();
    this.sendRoom({ type: "vs_mute_all", muted: this.muteAll });
  }

  private applyMuteAll() {
    if (this.isPresenter || !this.muteAll) return;
    try {
      const agora = this.boundAgora;
      if (agora) {
        if (typeof agora.muteAudio === "function") agora.muteAudio();
        else if (typeof agora.disableAudio === "function") agora.disableAudio();
        else if (typeof agora.setAudioMuted === "function") agora.setAudioMuted(true);
        else if (typeof agora.setMuted === "function") agora.setMuted(true);
        const localTrack = agora.localAudioTrack || agora.audioTrack || agora.tracks?.audio;
        if (localTrack) {
          if (typeof localTrack.setMuted === "function") localTrack.setMuted(true);
          else if (typeof localTrack.setEnabled === "function") localTrack.setEnabled(false);
        }
      }
      // Fallback DOM: se il pulsante microfono nativo risulta attivo, cliccalo per mutarlo
      const btns = Array.from(document.querySelectorAll('button, [role="button"]')) as HTMLElement[];
      for (const btn of btns) {
        if (btn.closest(`#${ROOT_ID},#${REGIA_ID},#${SETTINGS_ID},#${FLOAT_ID}`)) continue;
        const label = `${btn.getAttribute("aria-label") || ""} ${btn.getAttribute("title") || ""} ${btn.textContent || ""}`.toLowerCase();
        if (!/(mic|microfon|voice|audio|mute|unmute)/.test(label)) continue;
        if (/screen|share|condividi/.test(label)) continue;
        const isActive =
          btn.getAttribute("aria-pressed") === "true" ||
          (/\bmute\b/.test(label) && !/unmute|muted/.test(label));
        if (isActive) {
          btn.click();
          break;
        }
      }
    } catch {}
  }

  private updateRegiaBtns() {
    if (!this.regiaEl) return;
    const roomBtn = this.regiaEl.querySelector("#b-room");
    if (roomBtn) {
      roomBtn.classList.toggle("open", this.roomOpen);
      roomBtn.textContent = this.roomOpen ? "🔓 Stanza: APERTA" : "🔒 Stanza: CHIUSA";
    }
    const muteAllBtn = this.regiaEl.querySelector("#b-mute-all");
    if (muteAllBtn) {
      muteAllBtn.classList.toggle("active", this.muteAll);
      muteAllBtn.textContent = this.muteAll ? "🔇 Mute All: ON" : "🔊 Mute All: OFF";
    }
    this.regiaEl.querySelector("#b-auto")?.classList.toggle("active", this.luxenMode === "auto" && this.woxMode === "auto");
    this.regiaEl.querySelector("#b-lux")?.classList.toggle("active", this.luxenMode === "manual_speak" && this.woxMode === "manual_stand");
    this.regiaEl.querySelector("#b-wox")?.classList.toggle("active", this.luxenMode === "manual_stand" && this.woxMode === "manual_speak");
    this.regiaEl.querySelector("#b-both")?.classList.toggle("active", this.luxenMode === "manual_speak" && this.woxMode === "manual_speak");
    this.regiaEl.querySelector("#b-stand")?.classList.toggle("active", this.luxenMode === "manual_stand" && this.woxMode === "manual_stand");
  }

  private applySettings() {
    if (this.rootEl) {
      this.rootEl.style.setProperty("--h", `${this.settings.charHeight}%`);
      this.rootEl.style.setProperty("--lx", `${this.settings.luxenX}%`);
      this.rootEl.style.setProperty("--wx", `${this.settings.woxX}%`);
    }
    const rgb = hexToRgb(this.settings.chromaColor);
    Object.assign(this.chroma, { enabled: this.settings.chromaEnabled, r: rgb.r, g: rgb.g, b: rgb.b, tolerance: this.settings.chromaTolerance, smoothness: this.settings.chromaSmoothness });
    this.fpsReduce.enabled = Boolean(this.settings.fpsReduceEnabled);
    this.fpsReduce.fps = Math.max(1, Math.min(60, Number(this.settings.fpsReduceTarget) || 10));
    this.luxen?.badgeEl.classList.toggle("vs-hidden", !this.settings.showBadges);
    this.wox?.badgeEl.classList.toggle("vs-hidden", !this.settings.showBadges);
    this.zoomBadge?.classList.toggle("vs-hidden", !this.settings.showBadges);
    this.stagePartEl?.classList.toggle("vs-hidden", (!this.isPresenter && !this.roomOpen) || !this.settings.showParticipants);
    const azChk = this.settingsEl?.querySelector("#s-az") as HTMLInputElement | null;
    if (azChk) azChk.checked = this.settings.autoZoom;
    const partChk = this.settingsEl?.querySelector("#s-part") as HTMLInputElement | null;
    if (partChk) partChk.checked = Boolean(this.settings.showParticipants);
    const fpsChk = this.settingsEl?.querySelector("#s-fps-en") as HTMLInputElement | null;
    if (fpsChk) fpsChk.checked = this.fpsReduce.enabled;
    const fpsInp = this.settingsEl?.querySelector("#s-fps") as HTMLInputElement | null;
    if (fpsInp) fpsInp.value = String(this.fpsReduce.fps);
    const fpsVal = this.settingsEl?.querySelector("#s-fps-val");
    if (fpsVal) fpsVal.textContent = String(this.fpsReduce.fps);
    const fpsBtn = this.regiaEl?.querySelector("#b-fps");
    if (fpsBtn) {
      fpsBtn.classList.toggle("active", this.fpsReduce.enabled);
      fpsBtn.textContent = this.fpsReduce.enabled ? `FPS Reduce: ${this.fpsReduce.fps}fps` : "FPS Reduce: OFF";
    }
  }

  // ==========================================================================
  // BLOCCO TOTALE PLAYER (AVATAR INVISIBILI + NO MOVIMENTO + NO AZIONI)
  // ==========================================================================
  private hideAvatars() {
    const hideObj = (o: any) => {
      if (!o || typeof o !== "object") return;
      try {
        if ("visible" in o) o.visible = false;
        if ("opacity" in o) o.opacity = 0;
        o.traverse?.((c: any) => { if (c && "visible" in c) c.visible = false; });
      } catch {}
    };
    this.getAllPlayers().forEach((p) => { hideObj(p.avatar); hideObj(p); });
    try { (Components as any)?.byType?.("avatar")?.forEach(hideObj); } catch {}
  }

  private disableControls() {
    const a = AWE as any;
    try {
      const ctrl = a?.Controls?.getControllerFor?.(a?.Player?.avatar);
      if (ctrl) ctrl.active = false;
    } catch {}
    try {
      if (a?.Camera?.controls) a.Camera.controls.active = false;
    } catch {}
    try {
      const ctrlComps = (Components as any)?.filter?.((c: any) => c && c.controls) || [];
      ctrlComps.forEach((c: any) => { c.active = false; if (c.controls) c.controls.active = false; });
    } catch {}
  }

  private lockPosition() {
    const pos = (AWE as any)?.Player?.avatar?.position;
    if (!pos || typeof pos.x !== "number") return;
    if (!this.lockedPos) this.lockedPos = { x: pos.x, y: pos.y, z: pos.z };
    else if (typeof pos.set === "function") pos.set(this.lockedPos.x, this.lockedPos.y, this.lockedPos.z);
    else { pos.x = this.lockedPos.x; pos.y = this.lockedPos.y; pos.z = this.lockedPos.z; }
  }

  private installLockdown() {
    const exitPL = () => { if (document.pointerLockElement) document.exitPointerLock?.(); };
    exitPL();
    document.addEventListener("pointerlockchange", exitPL);

    const isRegia = (el: EventTarget | null) =>
      this.isPresenter && el instanceof Element && Boolean(el.closest(`#${REGIA_ID},#${SETTINGS_ID},#${FLOAT_ID}`));
    const isVoice = (el: EventTarget | null) =>
      el instanceof Element && Boolean(el.closest(`[${VOICE_ATTR}="1"]`));

    const onKey = (e: KeyboardEvent) => {
      if (!this.started) return;
      // Se l'utente sta scrivendo in CHAT o in qualsiasi input/textarea/contenteditable, non bloccare né attivare shortcut
      if (this.isTypingTarget(e, document)) return;
      // Non intercettare combinazioni di sistema/browser (Ctrl+C, Ctrl+R, Cmd+..., Alt+...)
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      // Consenti sempre l'apertura della chat con Enter / T
      if (e.code === "Enter" || e.code === "KeyT") return;
      // Tasti nativi Voice Chat di @oncyber/Stream: KeyU (attiva voce), KeyV e KeyM (per spettatori)
      if (e.code === "KeyU" || (!this.isPresenter && (e.code === "KeyM" || e.code === "KeyV"))) return;

      const handled = this.isPresenter && e.type === "keydown" && !e.repeat
        ? this.handlePresenterKey(e.key.toLowerCase())
        : false;

      if (!handled && (isRegia(e.target) || isVoice(e.target))) return;

      e.preventDefault();
      e.stopImmediatePropagation();
    };

    const onPtr = (e: Event) => {
      if (!this.started || isRegia(e.target) || isVoice(e.target)) return;
      // Consenti sempre click sui pulsanti nativi dell'HUD di Oncyber (ENTRA / Voice / Share Screen)
      if (e.target instanceof Element && !e.target.closest(`#${ROOT_ID}`) && e.target.tagName !== "CANVAS") return;
      if (e.type === "wheel" || e.type === "contextmenu" || e.type === "touchmove") e.preventDefault();
      e.stopImmediatePropagation();
    };

    (["keydown", "keyup", "keypress"] as const).forEach((ev) => window.addEventListener(ev, onKey, { capture: true }));
    ["mousedown", "mouseup", "pointerdown", "pointerup", "click", "wheel", "contextmenu", "touchstart", "touchmove"].forEach((ev) => window.addEventListener(ev, onPtr, { capture: true }));
    this.cleanups.push(() => {
      document.removeEventListener("pointerlockchange", exitPL);
      (["keydown", "keyup", "keypress"] as const).forEach((ev) => window.removeEventListener(ev, onKey, { capture: true }));
      ["mousedown", "mouseup", "pointerdown", "pointerup", "click", "wheel", "contextmenu", "touchstart", "touchmove"].forEach((ev) => window.removeEventListener(ev, onPtr, { capture: true }));
    });
  }

  private preserveVoiceUI() {
    // #vs-oncyber-root è a z-index: 1 per tutti, quindi Voice Chat (microfono) e Chat restano sempre visibili e cliccabili.
    // Per gli spettatori confermati nascondiamo solo eventuali pulsanti DOM di Screen Share / Emotes / Avatar Picker,
    // senza mai rischiare di nascondere il pulsante del microfono o della chat.
    document.querySelectorAll(`[${HIDE_ATTR}]`).forEach((e) => e.removeAttribute(HIDE_ATTR));
    document.querySelectorAll(`[${VOICE_ATTR}]`).forEach((e) => e.removeAttribute(VOICE_ATTR));
    document.querySelectorAll(`[${LIFT_ATTR}]`).forEach((e) => e.removeAttribute(LIFT_ATTR));

    if (!this.started || this.isPresenter || !this.roleResolved) return;

    const spectatorHideSelectors = [
      'button[aria-label*="screen" i]',
      'button[aria-label*="share" i]',
      'button[aria-label*="schermo" i]',
      'button[aria-label*="condivid" i]',
      'button[title*="screen" i]',
      'button[title*="share" i]',
      '[data-testid*="screenshare" i]',
      '[data-testid*="screen-share" i]',
      'button[aria-label*="emote" i]',
      'button[aria-label*="avatar" i]',
    ];
    try {
      document.querySelectorAll(spectatorHideSelectors.join(",")).forEach((el) => {
        if (!el.closest(`#${ROOT_ID},#${REGIA_ID},#${SETTINGS_ID},#${FLOAT_ID}`)) {
          el.setAttribute(HIDE_ATTR, "1");
        }
      });
    } catch {}
  }
}
