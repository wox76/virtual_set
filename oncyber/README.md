# Virtual Set — Luxen & Wox per Oncyber Studio (`@oo/scripting`)

Questa cartella contiene la conversione completa del Virtual Set per funzionare **all'interno di un metaverso su Oncyber Studio**.

## Cosa fa

1. **Overlay a tutto schermo sopra l'ambiente 3D**
   - Si apre automaticamente fullscreen (`100vw × 100vh`) sopra al canvas 3D di Oncyber.
   - Mantiene tutte le funzionalità del Virtual Set originale: doppio decoder video offscreen su canvas persistente (zero glitch), crossfade morbido, taglio fotogrammi neri (Trim), rewind fluido in reverse per interventi brevi, Chroma Key e posizionamento.
2. **Blocco completo dei player (solo Chat Vocale attiva)**
   - **Niente movimento / camera**: disabilita i controller di movimento e telecamera di Oncyber, blocca il pointer lock e fissa la posizione del player sullo spawn (così tutti restano vicini e la chat vocale di prossimità continua a funzionare perfettamente).
   - **Avatar invisibili**: nasconde l'avatar del player locale e di tutti i player remoti (anche chi entra successivamente).
   - **Nessuna azione consentita**: intercetta e blocca tutti i tasti di movimento/emote/azioni e i click sul 3D, lasciando visibile e cliccabile **esclusivamente la Chat Vocale di Oncyber** (oltre alla regia per i soli presentatori).
3. **Rilevamento automatico di `@andrearotondo` e `Luxen_presentatore` (anche in contemporanea)**
   - Quando **`@andrearotondo`** parla → parte l'animazione `speak` di Wox per tutti i player connessi.
   - Quando **`Luxen_presentatore`** parla → parte l'animazione `speak` di Luxen per tutti i player connessi.
   - Quando **parlano entrambi insieme** → si animano in `speak` **entrambi contemporaneamente**.
   - Quando smettono di parlare → tornano fluidamente in `stand` (con reverse automatico se l'intervento è breve).
4. **Pannello di Regia riservato solo ai presentatori**
   - **`@andrearotondo`** e **`Luxen_presentatore`** vedono la barra di regia in basso (Auto-Voice, Parla Luxen, Parla Wox, Entrambi, Silenzio, Auto-Mic con VU-meter, Cambia Clip, Impostazioni sincronizzate, Clean View, Fullscreen).
   - **Tutti gli altri player (spettatori)** non hanno alcun pannello di regia né scorciatoie: vedono solo il Virtual Set pulito e il pulsante della chat vocale.

---

## File inclusi

- `VirtualSetBehavior.ts` — Script principale (`ScriptBehavior` per Oncyber Studio `@oo/scripting`).
- `VirtualSetServer.ts` — Handler opzionale lato server (`GameServer` / room Colyseus) per la sincronizzazione autorevole multiplayer.

---

## Installazione in Oncyber Studio

### Passo 1 — Carica gli asset su un URL pubblico HTTPS (con CORS)

Lo script gira nel browser dei visitatori su `oncyber.io`, quindi `background.jpg` e i 12 video `.mp4` della cartella `asset/` devono essere raggiungibili via HTTPS con header **CORS** abilitato (`Access-Control-Allow-Origin: *`).

Opzioni gratuite e veloci:
- **GitHub Pages** (basta pubblicare la cartella con `background.jpg` e `asset/*.mp4`: GitHub Pages invia automaticamente `Access-Control-Allow-Origin: *`).
- **Cloudflare R2** (con bucket pubblico + regola CORS `AllowedOrigins: ["*"]`).
- **Vercel / Netlify** (con header CORS sui file `.mp4` e `.jpg`).

Mantieni la stessa struttura di cartelle:
```text
https://TUO-DOMINIO/virtual_set/
├── background.jpg
└── asset/
    ├── luxen_speak01.mp4
    ├── luxen_speak02.mp4
    ├── luxen_speak03.mp4
    ├── luxen01_stand.mp4
    ├── luxen02_stand.mp4
    ├── luxen03_stand.mp4
    ├── wox01_speak.mp4
    ├── wox02_speak.mp4
    ├── wox03_speak.mp4
    ├── wox_stand01.mp4
    ├── wox_stand02.mp4
    └── wox_stand03.mp4
```

### Passo 2 — Aggiungi `VirtualSetBehavior.ts` in Oncyber Studio

1. Apri il tuo mondo in **Oncyber Studio**.
2. Apri la sezione **Scripts** e crea un nuovo file `VirtualSetBehavior.ts`.
3. Incolla il contenuto di `oncyber/VirtualSetBehavior.ts`.
4. Seleziona un oggetto qualsiasi della scena (es. un oggetto vuoto / Spawn) e aggiungi il behavior **`VirtualSetBehavior`**.
5. Nel pannello **Inspector** a destra, imposta:
   - **`assetsBaseUrl`**: l'URL pubblico HTTPS dove hai caricato i file (es. `https://tuo-utente.github.io/virtual_set/`).
   - **`woxPresenterName`**: `@andrearotondo` (già precompilato).
   - **`luxenPresenterName`**: `Luxen_presentatore` (già precompilato).
   - **`voiceButtonSelector`** *(opzionale)*: lascialo vuoto (il rilevamento automatico individua già i pulsanti voice/mic di Oncyber). Se Oncyber dovesse cambiare classi CSS del pulsante microfono, ispeziona il pulsante con `F12` e incolla qui il selettore CSS (es. `.my-voice-btn`).
   - **`previewAsRole`**: lascialo vuoto (`""`) prima di pubblicare! Durante i test in Studio Preview puoi impostarlo temporaneamente a `"wox"` oppure `"luxen"` per vedere il pannello di regia.

### Passo 3 — (Consigliato per Multiplayer) Collega `VirtualSetServer.ts`

Se il tuo spazio Oncyber utilizza uno script server multiplayer (`GameServer` / room):

1. Copia `VirtualSetServer.ts` nella cartella server del tuo progetto Oncyber.
2. Nella tua room multiplayer, inizializzalo così:

```ts
import VirtualSetServerHandler from "./VirtualSetServer";

// Dentro onCreate() della tua room:
this.virtualSet = new VirtualSetServerHandler(this, {
  woxPresenterName: "@andrearotondo",
  luxenPresenterName: "Luxen_presentatore",
});

// Dentro onJoin(client, options):
this.virtualSet.onPlayerJoin(client, options);

// Dentro onLeave(client):
this.virtualSet.onPlayerLeave(client);
```

> **Nota:** Anche senza server custom, `VirtualSetBehavior.ts` integra un fallback su `player.data._vs` e sulla rilevazione nativa `player.isSpeaking` se esposta dalla room di Oncyber; tuttavia collegare `VirtualSetServer.ts` garantisce sincronizzazione istantanea e autorevole per tutti gli spettatori.

---

## Scorciatoie Regia (attive SOLO per `@andrearotondo` e `Luxen_presentatore`)

| Tasto | Azione |
| --- | --- |
| `A` | Torna in modalità **Auto-Voice** (animazioni guidate dal parlato in chat vocale, anche simultaneo) |
| `1` o `L` | Forza **Parla Luxen** |
| `2` o `W` | Forza **Parla Wox** |
| `3` o `B` | Forza **Parlano Entrambi** |
| `0` o `S` | Forza **Silenzio (Stand)** |
| `M` | Attiva / disattiva **Auto-Mic** locale |
| `R` | Cambia clip casuale per tutti |
| `H` | Nasconde / mostra la barra di regia (**Clean View**) |
| `F` | Schermo intero browser |

> Per tutti gli altri utenti (spettatori) tutti i tasti sopra sono bloccati; resta attivo solo l'eventuale tasto configurato in `voiceShortcutKey` (default `v`) e il click diretto sul pulsante della chat vocale di Oncyber.
