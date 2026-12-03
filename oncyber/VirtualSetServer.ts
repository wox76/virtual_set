/**
 * ============================================================================
 * VIRTUAL SET — SERVER MULTIPLAYER OPZIONALE PER ONCYBER STUDIO
 * ============================================================================
 * Gestisce la sincronizzazione autorevole nella room multiplayer di Oncyber:
 * - Verifica lato server che solo @andrearotondo e Luxen_presentatore possano
 *   inviare segnali vocali o comandi di regia.
 * - Supporta il parlato indipendente o SIMULTANEO di entrambi i presentatori.
 * - Invia immediatamente lo stato corrente a ogni nuovo spettatore che entra.
 * - Azzera automaticamente lo stato vocale se uno dei presentatori si disconnette.
 * ============================================================================
 */

type ControlMode = "auto" | "manual_speak" | "manual_stand";
type PresenterRole = "luxen" | "wox" | "spectator";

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

interface VirtualSetRoomState {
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

interface VirtualSetServerOptions {
  woxPresenterName?: string;
  luxenPresenterName?: string;
}

const MSG_STATE = "vs:state";
const MSG_VOICE = "vs:voice";
const MSG_REGIA = "vs:regia";
const MSG_SETTINGS = "vs:settings";
const MSG_SHUFFLE = "vs:shuffle";
const MSG_PRESENCE = "vs:presence";
const MSG_SYNC_REQ = "vs:sync_req";

function normalizeName(v: unknown): string {
  return typeof v === "string" ? v.trim().replace(/^@+/, "").toLowerCase() : "";
}

/**
 * Aggancia la logica Virtual Set a qualsiasi istanza di room Oncyber / Colyseus
 * (es. dentro `onCreate()` del tuo `GameServer` / `GameRoom`).
 */
export class VirtualSetServerHandler {
  private readonly room: any;
  private readonly woxName: string;
  private readonly luxenName: string;
  private readonly sessionRoles = new Map<string, PresenterRole>();

  private state: VirtualSetRoomState = {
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
    updatedAt: Date.now(),
  };

  constructor(room: any, options: VirtualSetServerOptions = {}) {
    this.room = room;
    this.woxName = normalizeName(options.woxPresenterName || "@andrearotondo");
    this.luxenName = normalizeName(options.luxenPresenterName || "Luxen_presentatore");
    this.registerHandlers();
  }

  private resolveClientRole(client: any, fallbackName?: string): PresenterRole {
    const sid = client?.sessionId;
    if (sid && this.sessionRoles.has(sid)) {
      const existing = this.sessionRoles.get(sid)!;
      if (existing !== "spectator") return existing;
    }

    const candidates = [
      client?.handle,
      client?.name,
      client?.username,
      client?.displayName,
      client?.userData?.handle,
      client?.userData?.name,
      client?.userData?.username,
      client?.auth?.handle,
      client?.auth?.name,
      client?.auth?.username,
      client?.data?.handle,
      client?.data?.name,
      this.room?.state?.players?.get?.(sid)?.handle,
      this.room?.state?.players?.get?.(sid)?.name,
      this.room?.state?.players?.[sid]?.handle,
      this.room?.state?.players?.[sid]?.name,
      fallbackName,
    ];

    for (const c of candidates) {
      const norm = normalizeName(c);
      if (!norm) continue;
      if (norm === this.woxName) return "wox";
      if (norm === this.luxenName) return "luxen";
    }
    return "spectator";
  }

  private isPresenter(client: any): boolean {
    const role = this.resolveClientRole(client);
    return role === "wox" || role === "luxen";
  }

  private recomputePresence(): void {
    let wox = false;
    let luxen = false;
    this.sessionRoles.forEach((role) => {
      if (role === "wox") wox = true;
      if (role === "luxen") luxen = true;
    });
    this.state.woxPresent = wox;
    this.state.luxenPresent = luxen;
    if (!wox) this.state.woxVoiceActive = false;
    if (!luxen) this.state.luxenVoiceActive = false;
  }

  private broadcastState(): void {
    this.state.updatedAt = Date.now();
    if (typeof this.room?.broadcast === "function") {
      this.room.broadcast(MSG_STATE, this.state);
    }
  }

  public onPlayerJoin(client: any, playerOptions?: any): void {
    const role = this.resolveClientRole(client, playerOptions?.name || playerOptions?.username);
    if (client?.sessionId) {
      this.sessionRoles.set(client.sessionId, role);
    }
    this.recomputePresence();

    // Invia immediatamente lo snapshot completo al nuovo client
    if (typeof client?.send === "function") {
      client.send(MSG_STATE, this.state);
    }
    if (role !== "spectator") {
      this.broadcastState();
    }
  }

  public onPlayerLeave(client: any): void {
    const sid = client?.sessionId;
    const prevRole = sid ? this.sessionRoles.get(sid) : "spectator";
    if (sid) {
      this.sessionRoles.delete(sid);
    }
    if (prevRole === "wox" || prevRole === "luxen") {
      this.recomputePresence();
      this.broadcastState();
    }
  }

  private registerHandlers(): void {
    if (!this.room || typeof this.room.onMessage !== "function") return;

    this.room.onMessage(MSG_SYNC_REQ, (client: any) => {
      if (typeof client?.send === "function") {
        client.send(MSG_STATE, this.state);
      }
    });

    this.room.onMessage(MSG_PRESENCE, (client: any, data: any) => {
      const role = this.resolveClientRole(client);
      if (role !== "wox" && role !== "luxen") return;
      if (client?.sessionId) {
        this.sessionRoles.set(client.sessionId, role);
      }
      if (role === "luxen") {
        this.state.luxenPresent = true;
        if (typeof data?.speaking === "boolean") this.state.luxenVoiceActive = data.speaking;
      } else {
        this.state.woxPresent = true;
        if (typeof data?.speaking === "boolean") this.state.woxVoiceActive = data.speaking;
      }
      this.broadcastState();
    });

    this.room.onMessage(MSG_VOICE, (client: any, data: any) => {
      const role = this.resolveClientRole(client);
      if (role !== "wox" && role !== "luxen") return;

      const character = data?.character === "luxen" || data?.character === "wox" ? data.character : role;
      const speaking = Boolean(data?.speaking);

      if (character === "luxen") {
        this.state.luxenPresent = true;
        this.state.luxenVoiceActive = speaking;
      } else {
        this.state.woxPresent = true;
        this.state.woxVoiceActive = speaking;
      }

      this.state.updatedAt = Date.now();
      this.room.broadcast(MSG_VOICE, {
        character,
        speaking,
        updatedAt: this.state.updatedAt,
      });
    });

    this.room.onMessage(MSG_REGIA, (client: any, data: any) => {
      if (!this.isPresenter(client)) return;
      if (data?.luxenMode) this.state.luxenMode = data.luxenMode;
      if (data?.woxMode) this.state.woxMode = data.woxMode;
      this.state.updatedAt = Date.now();
      this.room.broadcast(MSG_REGIA, {
        luxenMode: this.state.luxenMode,
        woxMode: this.state.woxMode,
        updatedAt: this.state.updatedAt,
      });
    });

    this.room.onMessage(MSG_SETTINGS, (client: any, data: any) => {
      if (!this.isPresenter(client) || !data?.sceneSettings) return;
      this.state.sceneSettings = {
        ...this.state.sceneSettings,
        ...data.sceneSettings,
      };
      this.state.updatedAt = Date.now();
      this.room.broadcast(MSG_SETTINGS, {
        sceneSettings: this.state.sceneSettings,
        updatedAt: this.state.updatedAt,
      });
    });

    this.room.onMessage(MSG_SHUFFLE, (client: any) => {
      if (!this.isPresenter(client)) return;
      this.state.luxenShuffleSeq += 1;
      this.state.woxShuffleSeq += 1;
      this.room.broadcast(MSG_SHUFFLE, {
        luxenShuffleSeq: this.state.luxenShuffleSeq,
        woxShuffleSeq: this.state.woxShuffleSeq,
      });
    });
  }
}

export default VirtualSetServerHandler;
