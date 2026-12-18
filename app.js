
(()=>{
"use strict";

/*
 * GREEN KARAOKE – Update 0.6.30 RC
 * Kamera + Mikrofon + Liedtext-Overlay + Aufnahme.
 * YouTube-Audio wird nicht direkt abgegriffen: Das Mikrofon nimmt den
 * Ton auf, der aus dem iPhone-Lautsprecher kommt.
 */

const $ = id => document.getElementById(id);
const status = (id, message) => {
  const element = $(id);
  if (element) element.textContent = message;
};
const click = (id, handler) => {
  const element = $(id);
  if (element) element.addEventListener("click", handler);
};
const value = id => $(id)?.value?.trim() || "";
const navigate = url => { window.location.href = url; };

let yt = null;
let ytReady = false;
let videoId = null;
let activeMusicSource = "none";
let audioContext = null;
let audioMixDestination = null;
let musicGainNode = null;
let microphoneGainNode = null;
let microphoneSourceNode = null;
let microphoneSourceTrackId = null;
const mediaElementSources = new WeakMap();
let cameraStream = null;
let micStream = null;
let recorder = null;
let recordingStream = null;
let recordingChunks = [];
let recordingFileName = "";
let recordingExportFile = null;
let recordingSequence = 0;
let recordingSessionId = null;
let recordingStartedAt = 0;
let recordingFinalizing = false;
let recordingUrl = null;
let lyrics = [];
let manualWordEdits = {};
let manualWordUndo = [];
let lyricsSyncMode = "empty";
let lyricsSourceDuration = 0;
let lyricsOffsetSeconds = 0;
const LYRICS_OFFSET_KEY = "green-karaoke-lyrics-offset-v1";
let plainLines = [];
let mediaUrl = null;
let animationFrame = null;
let stagePreviewFrame = null;
let cameraVideoFrameCallbackId = null;
let lastCanvasFrameAt = 0;
let activeLyricIndex = -1;
let lineTimes = [];
let learningSync = false;
let learnedTimes = [];
let autoSyncLookupInProgress = false;
let autoSyncLookupToken = 0;
let autoSyncedTrackKey = "";
let isStarting = false;
let selfieSegmenter = null;
let segmentationMask = null;
let segmentationBusy = false;
let lastSegmentationAt = 0;
let segmentationDisabledForSession = false;
let personCanvas = null;
let personContext = null;
let backgroundSceneStart = 0;
let backgroundSceneIndex = 0;
let backgroundEnabled = false;

const songQuery = () => value("songSearch");
const language = () => value("songLanguage");
const buildQuery = extra =>
  [songQuery(), language() === "all" ? "" : language(), extra]
    .filter(Boolean).join(" ");

function searchYouTube(extra) {
  if (!songQuery()) {
    status("linkStatus", "Bitte zuerst Songtitel oder Interpret eingeben.");
    return;
  }
  navigate("https://www.youtube.com/results?search_query=" +
    encodeURIComponent(buildQuery(extra)));
}

click("searchSong", () => searchYouTube("canzone"));
click("searchKaraoke", () => searchYouTube("karaoke version instrumental"));
click("searchInstrumental", () => searchYouTube("instrumental backing track"));
click("searchOther", () => {
  if (!songQuery()) {
    status("linkStatus", "Bitte zuerst Songtitel oder Interpret eingeben.");
    return;
  }
  navigate("https://www.google.com/search?q=" +
    encodeURIComponent(buildQuery("karaoke instrumental")));
});
click("searchLyrics", async () => {
  const query = value("lyricsSearch") || songQuery();
  if (!query) {
    status("karaokeStatus", "Inserisci prima titolo e interprete per cercare il testo.");
    $("lyricsSearch")?.focus();
    return;
  }
  // Lascia che autoLoadSyncedLyrics attenda il caricamento della durata YouTube.
  // Il controllo anticipato qui impediva la ricerca quando il player era ancora in preparazione.
  await autoLoadSyncedLyrics();
});

click("chooseLyrics", () => $("lyricsInput")?.click());
click("applyLyrics", () => {
  const raw = $("lyricsText")?.value?.trim() || "";
  if (!raw) {
    status("karaokeStatus", "Incolla prima il testo nel riquadro qui sopra oppure premi IMPORTA TESTO.");
    $("lyricsText")?.focus();
    return;
  }
  lyricsSourceDuration = 0;
  if ($("lyricsName")) $("lyricsName").textContent = "Testo incollato manualmente";
  renderLyrics();
});

// Importazione reale del file: il pulsante apre il selettore e il change
// legge il contenuto, lo inserisce nel campo visibile e aggiorna il karaoke.
$("lyricsInput")?.addEventListener("change", async event => {
  const file = event.target.files?.[0];
  if (!file) return;
  try {
    const content = await file.text();
    if (!content.trim()) throw new Error("Il file selezionato è vuoto.");
    $("lyricsText").value = content;
    $("lyricsName").textContent = file.name;
    lyricsSourceDuration = 0;
    renderLyrics();
    status("karaokeStatus", "Testo importato: " + file.name + ". Controllo formato e timestamp.");
  } catch (error) {
    status("karaokeStatus", "Importazione non riuscita: " + (error.message || "errore di lettura."));
  }
});

function extractYouTubeId(rawUrl) {
  try {
    const url = new URL(rawUrl);
    if (url.hostname === "youtu.be") {
      return url.pathname.split("/").filter(Boolean)[0] || null;
    }
    if (url.hostname.includes("youtube.com")) {
      if (url.pathname === "/watch") return url.searchParams.get("v");
      const match = url.pathname.match(/^\/(embed|shorts|live)\/([^/?]+)/);
      return match ? match[2] : null;
    }
  } catch (error) {
    return null;
  }
  return null;
}

function createYouTubePlayer(id) {
  if (!id || !window.YT?.Player) return;

  const host = $("youtubePlayer");
  if (!host) return;
  // Il player YouTube resta nella sezione Musica come sorgente audio e orologio
  // di riproduzione. Non viene mai spostato dentro il palco tropicale.
  host.replaceChildren();

  const frame = document.createElement("div");
  frame.id = "youtubeFrame";
  host.append(frame);

  ytReady = false;
  yt = new YT.Player("youtubeFrame", {
    videoId: id,
    playerVars: { playsinline: 1, rel: 0 },
    events: {
      onReady: () => {
        ytReady = true;
        status("karaokeStatus", "YouTube pronto. Puoi cercare subito il testo sincronizzato, anche prima di START.");
        if (value("lyricsSearch") || songQuery()) autoLoadSyncedLyrics();
      },
      onStateChange: event => {
        syncLyrics();
        // La ricerca non dipende dall'avvio della musica.
        if (event.data === 1 && !lyrics.length && (value("lyricsSearch") || songQuery())) autoLoadSyncedLyrics();
      },
      onError: event => {
        status("karaokeStatus", "YouTube-Fehler. Bitte eine andere Karaoke-Version wählen.");
        console.warn("YouTube Player error:", event.data);
      }
    }
  });
}

function loadYouTube(id) {
  activeMusicSource = "youtube";
  videoId = id;
  status("karaokeStatus", "YouTube-Player wird geladen …");

  if (window.YT?.Player) {
    createYouTubePlayer(id);
    return;
  }

  if (!document.querySelector('script[src="https://www.youtube.com/iframe_api"]')) {
    const script = document.createElement("script");
    script.src = "https://www.youtube.com/iframe_api";
    script.onerror = () => status("karaokeStatus", "YouTube-Player konnte nicht geladen werden.");
    document.head.append(script);
  }
}

window.onYouTubeIframeAPIReady = () => {
  if (videoId) createYouTubePlayer(videoId);
};

click("openTikTokSearch", () => {
  const query = value("songSearch") || songQuery() || value("lyricsSearch");
  const url = "https://www.tiktok.com/search?q=" + encodeURIComponent(query || "karaoke");
  // Safari iPhone può bloccare window.open anche da alcuni contesti PWA.
  // Navigazione nella stessa scheda: niente popup e inoltro diretto a TikTok.
  status("linkStatus", "Apro TikTok per cercare: " + (query || "karaoke"));
  window.location.assign(url);
});

click("recognizeLink", () => {
  const raw = value("musicLink");
  if (!raw) {
    status("linkStatus", "Bitte zuerst einen Musiklink einfügen.");
    return;
  }

  try {
    const url = new URL(raw);
    if (!["http:", "https:"].includes(url.protocol)) throw new Error("URL");

    const openButton = $("openMusicLink");
    if (openButton) {
      openButton.hidden = false;
      openButton.onclick = () => window.open(url.href, "_blank", "noopener");
    }

    const id = extractYouTubeId(raw);
    if (id) {
      status("linkStatus", "YouTube-Link erkannt.");
      loadYouTube(id);
    } else {
      status("linkStatus", "Link erkannt. Direkte Wiedergabe wird nicht unterstützt.");
    }
  } catch (error) {
    status("linkStatus", "Ungültiger Link. Bitte vollständigen Link einfügen.");
  }
});

function parseLrc(text) {
  const parsed = window.GreenLyricsEngine.parseEnhancedLrc(text);
  return parsed.lines;
}
function parseLyricsDocument(text) {
  return window.GreenLyricsEngine.parse(text);
}

function normalizeTrackText(text) {
  return String(text || "").toLowerCase().normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
}

function youtubeLyricsIdentity() {
  let data = {};
  try { data = yt?.getVideoData?.() || {}; } catch (error) {}
  const rawTitle = String(data.title || "");
  const title = rawTitle
    .replace(/\[[^\]]*(?:karaoke|instrumental|lyrics|backing track)[^\]]*\]/gi, " ")
    .replace(/\([^)]*(?:karaoke|instrumental|lyrics|backing track)[^)]*\)/gi, " ")
    .replace(/\b(?:official\s+)?(?:karaoke(?:\s+(?:version|track))?|instrumental(?:\s+(?:version|track))?|backing\s+track|sing[\s-]?along|lyrics\s+video|with\s+lyrics)\b/gi, " ")
    .replace(/\s+/g, " ").replace(/^[-–—|: ]+|[-–—|: ]+$/g, "").trim();
  const author = String(data.author || "").trim();
  return { title, author, search: [title, author].filter(Boolean).join(" ").trim() };
}
function trackSearchQuery() {
  const manual = value("lyricsSearch") || songQuery();
  if (manual) return manual;
  const localName = activeMusicSource === "audio" || activeMusicSource === "video"
    ? ($("audioName")?.textContent || "").replace(/\.[a-z0-9]+$/i, "").trim()
    : "";
  if (localName && !/^(keine audiodatei ausgewählt|nessuna audiodatei ausgewählt|no audio file selected)$/i.test(localName)) return localName;
  const identity = youtubeLyricsIdentity();
  return identity.title || identity.search;
}
function lyricsHasTimedContent(item) {
  const wordFile = item?.hasWordSync === true && typeof item.lyricsfile === "string" && item.lyricsfile.trim();
  const lrc = typeof item?.syncedLyrics === "string" && parseLrc(item.syncedLyrics).length >= 2;
  return !!wordFile || !!lrc;
}
function rankTimedLyrics(items, query, duration) {
  // Cerca usando sia titolo sia interprete. La durata è un criterio di conferma,
  // non un prerequisito: molti utenti cercano il testo prima di avviare la base.
  const variants = [...new Set([
    String(query || ""),
    String(query || "").split(/\s+[–—-]\s+/).slice(-1)[0]
  ].map(value => normalizeTrackText(value)).filter(Boolean))];
  if (!variants.length) return [];
  return (Array.isArray(items) ? items : []).filter(item => {
    const itemDuration = Number(item?.duration);
    return lyricsHasTimedContent(item) &&
      Number.isFinite(itemDuration) && itemDuration > 0 &&
      normalizeTrackText(item.trackName) && normalizeTrackText(item.artistName) &&
      true; // La durata del karaoke può differire dalla versione originale: pesa nel ranking, non escludere il testo.
  }).map(item => {
    const titleTokens = normalizeTrackText(item.trackName).split(/\s+/).filter(token => token.length > 1);
    const artistTokens = normalizeTrackText(item.artistName).split(/\s+/).filter(token => token.length > 1);
    const combinedTokens = [...new Set([...titleTokens, ...artistTokens])];
    const title = normalizeTrackText(item.trackName);
    const overlaps = variants.map(variant => {
      const tokens = variant.split(/\s+/).filter(token => token.length > 1);
      const matched = tokens.filter(token => combinedTokens.includes(token)).length;
      const titleMatched = tokens.filter(token => titleTokens.includes(token)).length;
      return {
        titleOverlap: titleMatched / Math.max(tokens.length, titleTokens.length),
        queryCoverage: matched / tokens.length
      };
    }).sort((a,b) => (b.queryCoverage + b.titleOverlap) - (a.queryCoverage + a.titleOverlap));
    const { titleOverlap, queryCoverage } = overlaps[0];
    const durationDifference = Number(duration) > 0 ? Math.abs(Number(item.duration) - Number(duration)) : 999;
    const wordSync = item.hasWordSync === true || item.karalyr?.has_word_timing === true;
    const score = titleOverlap * 2 + queryCoverage * 2 +
      (durationDifference < 0.5 ? 0.5 : durationDifference <= 8 ? 0.15 : 0) +
      (wordSync ? 0.25 : 0);
    return { item, score, titleOverlap, queryCoverage };
  }).filter(candidate => candidate.titleOverlap >= 0.35 && candidate.queryCoverage >= 0.5)
    .sort((a,b) => b.score - a.score);
}
async function autoLoadSyncedLyrics() {
  const requestVideoId = videoId;
  const identity = youtubeLyricsIdentity();
  const query = trackSearchQuery();
  if (!query || autoSyncLookupInProgress) return false;
  const key = (videoId || query).toLowerCase();
  if (autoSyncedTrackKey === key && lyrics.length) return true;
  autoSyncLookupInProgress = true;
  const lookupToken = ++autoSyncLookupToken;
  status("karaokeStatus", "Cerco il testo karaoke sincronizzato e verifico titolo, interprete e durata …");
  try {
    let targetDuration = currentMusicDuration();
    if (activeMusicSource === "youtube" && (!ytReady || !(targetDuration > 0))) {
      // Il click può arrivare prima dell'evento onReady di YouTube.
      // Attendi player e durata reale senza obbligare l'utente a premere un secondo pulsante.
      for (let attempt = 0; attempt < 80 && (!ytReady || !(targetDuration > 0)); attempt++) {
        await new Promise(resolve => window.setTimeout(resolve, 250));
        targetDuration = currentMusicDuration();
      }
    } else if ((activeMusicSource === "audio" || activeMusicSource === "video") && !(targetDuration > 0)) {
      const media = currentMusicElement();
      if (media) {
        for (let attempt = 0; attempt < 40 && !(targetDuration > 0); attempt++) {
          await new Promise(resolve => window.setTimeout(resolve, 250));
          targetDuration = currentMusicDuration();
        }
      }
    }
    // Se la durata non è ancora disponibile, la ricerca procede comunque per
    // titolo/interprete. La durata della traccia trovata viene usata per validare
    // la copertura del testo; se la base è già pronta, resta il controllo stretto.

    // Ogni servizio riceve soltanto il proprio header identificativo.
    // Inviare gli header di entrambi i provider provoca preflight CORS inutili
    // e può far fallire la ricerca su Safari anche se l'API è raggiungibile.
    const searchQuery = query.trim();
    const providers = [
      { name: "Karalyr", base: "https://karalyr.com/api/search?q=",
        headers: {"X-Karalyr-Client":"green-karaoke/0.6.31"} },
      { name: "LRCLIB", base: "https://lrclib.net/api/search?q=",
        headers: {"X-User-Agent":"GREEN-KARAOKE/0.6.31 (https://github.com/Shopfundgrubetest/green-karaoke-rc)"} }
    ];
    let chosen = null;
    let chosenProvider = "";
    let chosenParsed = null;
    let chosenCoverage = null;
    let bestPartial = null;
    let plainFallback = null;
    let lastProviderError = "";

    for (let index = 0; index < providers.length; index++) {
      const provider = providers[index];
      try {
        if (index > 0) await new Promise(resolve => window.setTimeout(resolve, 300));
        const response = await fetch(provider.base + encodeURIComponent(searchQuery), { headers: provider.headers });
        if (!response.ok) {
          if (response.status === 429) {
            const retry = response.headers?.get?.("Retry-After");
            throw new Error("Servizio " + provider.name + " temporaneamente limitato." + (retry ? " Riprova tra " + retry + " secondi." : " Riprova più tardi."));
          }
          if (response.status >= 500) throw new Error("Servizio " + provider.name + " temporaneamente non disponibile.");
          continue;
        }
        const results = await response.json();
        const ranked = rankTimedLyrics(results, (value("lyricsSearch") || songQuery()) ? query : (identity.title || query), targetDuration);
        for (const candidate of ranked) {
          const item = candidate.item;
          const wordTimed = item.hasWordSync === true || item.karalyr?.has_word_timing === true;
          const payload = wordTimed && typeof item.lyricsfile === "string" && item.lyricsfile.trim()
            ? item.lyricsfile : item.syncedLyrics;
          if (typeof payload !== "string" || !payload.trim()) continue;
          let parsedCandidate;
          try { parsedCandidate = parseLyricsDocument(payload); } catch (error) { continue; }
          const validationDuration = Number(item.duration) || targetDuration;
          const coverage = window.GreenLyricsEngine.assessCoverage(parsedCandidate.lines, validationDuration);
          if (coverage.status === "COMPLETO") {
            const quality = candidate.score + coverage.score;
            if (!chosen || quality > chosen._quality) {
              chosen = {...item, _quality:quality};
              chosenProvider = provider.name;
              chosenParsed = parsedCandidate;
              chosenCoverage = coverage;
            }
          } else if (!bestPartial || (candidate.score + coverage.score) > bestPartial.quality) {
            bestPartial = {provider:provider.name,item,parsed:parsedCandidate,coverage,quality:candidate.score + coverage.score,candidate};
          }
        }
        if (chosen && chosenProvider === provider.name) break;
        if (provider.name === "LRCLIB" && Array.isArray(results)) {
          const variants = [...new Set([identity.title || query, String(query).split(/\s+[–—-]\s+/).slice(-1)[0]])]
            .map(normalizeTrackText).filter(Boolean);
          plainFallback = results.find(item => {
            if (typeof item?.plainLyrics !== "string" || !item.plainLyrics.trim()) return false;
            const title = normalizeTrackText(item.trackName);
            return variants.some(variant => {
              const a=variant.split(/\s+/).filter(token=>token.length>1);
              const b=title.split(/\s+/).filter(token=>token.length>1);
              const matched=a.filter(token=>b.includes(token)).length;
              return matched>0 && matched/Math.max(a.length,b.length)>=0.5 && matched/a.length>=0.5;
            });
          }) || plainFallback;
        }
      } catch (providerError) {
        lastProviderError = providerError.message || "";
        if (/temporaneamente limitato|temporaneamente non disponibile/.test(lastProviderError)) continue;
      }
    }

    let acceptedPartial = false;
    if (!chosen && bestPartial) {
      const c = bestPartial.coverage;
      const duration = Number(bestPartial.item.duration) || targetDuration;
      const opening = duration > 0 ? c.first / duration : 1;
      const span = duration > 0 ? (c.last - c.first) / duration : 0;
      const credible = c.lineCount >= 8 && c.uniqueTimestamps >= 8 &&
        opening <= 0.18 && span >= 0.55 && c.maxGap <= Math.max(28, duration * 0.30) &&
        bestPartial.candidate.titleOverlap >= 0.55 && bestPartial.candidate.queryCoverage >= 0.65;
      if (credible) {
        chosen = {...bestPartial.item, _quality:bestPartial.quality};
        chosenProvider = bestPartial.provider;
        chosenParsed = bestPartial.parsed;
        chosenCoverage = c;
        acceptedPartial = true;
      }
    }
    if (!chosen && plainFallback) {
      if (lookupToken !== autoSyncLookupToken || requestVideoId !== videoId) return false;
      $("lyricsText").value = plainFallback.plainLyrics;
      autoSyncedTrackKey = key;
      renderLyrics();
      status("karaokeStatus","Ho trovato il testo, ma la fonte non fornisce timestamp. Testo mostrato senza sincronizzazione; importa un Enhanced LRC o Lyricsfile per la sincronizzazione.");
      return true;
    }
    if (!chosen) {
      throw new Error(lastProviderError || "Testo sincronizzato non trovato per questa base. Puoi importare un Enhanced LRC o Lyricsfile nel riquadro “Incolla qui il testo” oppure importa un file Enhanced LRC/Lyricsfile.");
    }

    if (lookupToken !== autoSyncLookupToken || requestVideoId !== videoId) return false;
    const durationDifference = targetDuration > 0
      ? Math.abs(Number(chosen.duration) - targetDuration) : 0;
    if (targetDuration > 0 && durationDifference > 45) {
      throw new Error("Il testo trovato appartiene a una versione con durata troppo diversa: non applico una sincronizzazione potenzialmente sbagliata (differenza superiore a 45 secondi).");
    }
    const wordTimed = chosen.hasWordSync === true || chosen.karalyr?.has_word_timing === true;
    const payload = wordTimed && typeof chosen.lyricsfile === "string" && chosen.lyricsfile.trim()
      ? chosen.lyricsfile
      : chosen.syncedLyrics;
    if (typeof payload !== "string" || !payload.trim()) {
      throw new Error("Il servizio ha trovato il brano ma non ha restituito tempi di sincronizzazione utilizzabili.");
    }
    const parsed = chosenParsed || parseLyricsDocument(payload);
    const effectiveDuration = Number(chosen.duration) || targetDuration;
    const verifiedCoverage = chosenCoverage || window.GreenLyricsEngine.assessCoverage(parsed.lines, effectiveDuration);
    if (verifiedCoverage.status !== "COMPLETO") {
      throw new Error("Testo non completo: " + verifiedCoverage.status + " (" + verifiedCoverage.reason + ").");
    }

    lyricsSourceDuration = Number(chosen.duration) || 0;
    $("lyricsText").value = payload;
    if ($("lyricsName")) $("lyricsName").textContent = "Testo verificato: " + chosen.artistName + " – " + chosen.trackName + " (" + chosenProvider + ")";
    autoSyncedTrackKey = key;
    renderLyrics();
    const hasWords = parsed.lines.some(line => line.words?.length);
    status("karaokeStatus", "Testo completo da " + chosenProvider + ": " + parsed.lines.length +
      " righe, " + verifiedCoverage.first.toFixed(1) + "–" + verifiedCoverage.last.toFixed(1) +
      " s su " + effectiveDuration.toFixed(1) + " s. " + (acceptedPartial
      ? "Testo parziale attendibile: le righe disponibili sono mostrate; alcuni segmenti potrebbero mancare."
      : hasWords
        ? "Sincronizzazione parola per parola." : "Sincronizzazione per frase."));
    return true;
  } catch (error) {
    if (lookupToken === autoSyncLookupToken && requestVideoId === videoId) {
      status("karaokeStatus", error.message || "Ricerca automatica del testo non riuscita.");
    }
    return false;
  } finally {
    if (lookupToken === autoSyncLookupToken) autoSyncLookupInProgress = false;
  }
}
function currentMusicElement() {
  if (activeMusicSource === "audio") return $("audioPlayer");
  if (activeMusicSource === "video") return $("videoPlayer");
  return null;
}

function currentMusicTime() {
  const element = currentMusicElement();
  if (element && !element.hidden) return Number.isFinite(element.currentTime) ? element.currentTime : 0;
  if (activeMusicSource === "youtube" && ytReady && yt?.getCurrentTime) {
    try { return Number(yt.getCurrentTime()) || 0; } catch (error) {}
  }
  return 0;
}

function currentMusicDuration() {
  const element = currentMusicElement();
  if (element && !element.hidden) return Number.isFinite(element.duration) && element.duration > 0 ? element.duration : 0;
  if (activeMusicSource === "youtube" && ytReady && yt?.getDuration) {
    try {
      const duration = yt.getDuration();
      if (Number.isFinite(duration) && duration > 0) return duration;
    } catch (error) {}
  }
  return 0;
}

function renderLyrics() {
  const box = $("lyricsDisplay");
  if (!box) return;
  const raw = value("lyricsText");
  try {
    const parsed = parseLyricsDocument(raw);
    lyrics = parsed.lines.map(line=>({...line,words:(line.words||[]).map(word=>({...word}))}));
    lyricsSyncMode = parsed.mode;
    loadManualWordEdits();
    plainLines = parsed.lines.length ? [] : raw.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
    lineTimes = [];
    box.replaceChildren();
    activeLyricIndex = -1;
    if (!raw) {
      box.textContent = "Inserisci o importa un testo.";
      status("karaokeStatus", "Testo non inserito.");
      return;
    }
    if (!lyrics.length && plainLines.length) {
      plainLines.forEach((line,index) => { const row=document.createElement("div");row.dataset.index=String(index);row.textContent=line;box.append(row); });
    } else {
      lyrics.forEach((line,index) => {
        const row=document.createElement("div");row.className="lyric-line";row.dataset.index=String(index);
        if (line.words?.length) line.words.forEach((word,wordIndex)=>{
          const span=document.createElement("span");span.className="lyric-word";span.dataset.wordIndex=String(wordIndex);span.textContent=word.text;row.append(span);
        });
        else row.textContent=line.text||"…";
        box.append(row);
      });
    }
    const timedWords=lyrics.reduce((n,line)=>n+(line.words?.length||0),0);
    status("karaokeStatus",timedWords
      ? "Sincronizzazione parola per parola caricata ("+timedWords+" parole temporizzate)."
      : lyrics.length
        ? "LRC caricato: sincronizzazione soltanto per riga. Non è word-sync."
        : "Testo semplice: nessuna sincronizzazione temporale disponibile.");
    syncLyrics();
    updateWordEditor();
    updateSyncControls();
  } catch(error) {
    lyrics=[];lyricsSyncMode="invalid";box.textContent="Formato testo non valido: "+error.message;
    status("karaokeStatus","Importazione non riuscita: "+error.message);
  }
}

click("showLyrics", () => { lyricsSourceDuration = 0; renderLyrics(); updateSyncControls(); autoLoadSyncedLyrics(); });


const wordEditKey=()=>"green-karaoke-word-edits:"+(songSyncKey()||"default");
function loadManualWordEdits(){manualWordEdits={};try{const saved=JSON.parse(localStorage.getItem(wordEditKey())||"{}");if(saved&&typeof saved==="object"&&!Array.isArray(saved))manualWordEdits=saved;}catch(error){manualWordEdits={};}Object.entries(manualWordEdits).forEach(([key,edit])=>{const [li,wi]=key.split(":").map(Number),word=lyrics[li]?.words?.[wi];if(!word||!edit||!Number.isFinite(edit.start))return;word.start=edit.start;word.end=Number.isFinite(edit.end)?edit.end:null;});}
function selectedWordRef(){const raw=$("wordEditSelect")?.value||"",[lineIndex,wordIndex]=raw.split(":").map(Number);return Number.isInteger(lineIndex)&&Number.isInteger(wordIndex)&&lyrics[lineIndex]?.words?.[wordIndex]?{word:lyrics[lineIndex].words[wordIndex],key:lineIndex+":"+wordIndex}:null;}
function updateWordEditor(){const select=$("wordEditSelect");if(!select)return;const previous=select.value;select.replaceChildren();lyrics.forEach((line,li)=>(line.words||[]).forEach((word,wi)=>{const o=document.createElement("option");o.value=li+":"+wi;o.textContent="Riga "+(li+1)+" · "+word.text.trim()+" · "+word.start.toFixed(2)+" s";select.append(o);}));if(previous&&[...select.options].some(o=>o.value===previous))select.value=previous;showSelectedWordTimes();const empty=!select.options.length;select.disabled=empty;["wordEditStart","wordEditEnd","wordEditApply","wordEditPreview","wordEditUndo","wordEditReset"].forEach(id=>{if($(id))$(id).disabled=empty||(id==="wordEditUndo"&&!manualWordUndo.length);});}
function showSelectedWordTimes(){const r=selectedWordRef();if(!r)return;$("wordEditStart").value=r.word.start.toFixed(3);$("wordEditEnd").value=Number.isFinite(r.word.end)?r.word.end.toFixed(3):"";}
$("wordEditSelect")?.addEventListener("change",showSelectedWordTimes);
click("wordEditApply",()=>{const r=selectedWordRef();if(!r)return;const start=Number($("wordEditStart").value),raw=$("wordEditEnd").value.trim(),end=raw===""?null:Number(raw);if(!Number.isFinite(start)||start<0||(end!==null&&(!Number.isFinite(end)||end<start))){status("wordEditStatus","Intervallo non valido: inizio ≥ 0 e fine vuota oppure ≥ inizio.");return;}manualWordUndo.push(JSON.stringify(manualWordEdits));manualWordEdits[r.key]={start,end};r.word.start=start;r.word.end=end;try{localStorage.setItem(wordEditKey(),JSON.stringify(manualWordEdits));}catch(error){status("wordEditStatus","Memoria locale non disponibile: modifica valida solo in questa sessione.");}updateWordEditor();syncLyrics();status("wordEditStatus","Correzione salvata separatamente dal testo importato.");});
click("wordEditUndo",()=>{if(!manualWordUndo.length)return;manualWordEdits=JSON.parse(manualWordUndo.pop()||"{}");try{localStorage.setItem(wordEditKey(),JSON.stringify(manualWordEdits));}catch(error){}renderLyrics();status("wordEditStatus","Ultima correzione annullata.");});
click("wordEditReset",()=>{manualWordEdits={};manualWordUndo=[];try{localStorage.removeItem(wordEditKey());}catch(error){}renderLyrics();status("wordEditStatus","Correzioni azzerate: ripristinati i timestamp importati.");});

function lyricRenderState(time=currentMusicTime()) {
  return window.GreenLyricsEngine.activeState({lines:lyrics,mode:lyricsSyncMode},Math.max(0,time-lyricsOffsetSeconds));
}
function applyLyricsOffset(value, persist=false) {
  const next=Number(value);
  if(!Number.isFinite(next)) return;
  lyricsOffsetSeconds=Math.max(-10,Math.min(10,next));
  const control=$("lyricsOffset");if(control)control.value=String(lyricsOffsetSeconds);
  const readout=$("lyricsOffsetValue");if(readout)readout.textContent=(lyricsOffsetSeconds>0?"+":"")+lyricsOffsetSeconds.toFixed(2)+" s";
  if(persist){try{const key=trackSearchQuery().toLowerCase()||"default";const saved=JSON.parse(localStorage.getItem(LYRICS_OFFSET_KEY)||"{}");const offsets=saved&&saved.offsets&&typeof saved.offsets==="object"?saved.offsets:{};offsets[key]=lyricsOffsetSeconds;localStorage.setItem(LYRICS_OFFSET_KEY,JSON.stringify({version:2,offsets}));}catch(error){}}
  syncLyrics();
}
function restoreLyricsOffsetForTrack(){try{const saved=JSON.parse(localStorage.getItem(LYRICS_OFFSET_KEY)||"null"),key=trackSearchQuery().toLowerCase()||"default";const offset=saved?.offsets&&Number.isFinite(saved.offsets[key])?saved.offsets[key]:(saved?.track===key&&Number.isFinite(saved.offset)?saved.offset:0);applyLyricsOffset(offset,false);}catch(error){applyLyricsOffset(0,false);}}
restoreLyricsOffsetForTrack();
$("lyricsOffset")?.addEventListener("input",event=>applyLyricsOffset(event.target.value,false));
click("saveLyricsOffset",()=>{applyLyricsOffset($("lyricsOffset")?.value,true);status("syncStatus","Correzione globale salvata per questo brano su questo dispositivo.");});
click("resetLyricsOffset",()=>{applyLyricsOffset(0,true);status("syncStatus","Offset ripristinato a zero.");});

function buildDiagnosticReport(){
 const tracks=recordingStream?.getTracks?.()||[],file=recordingExportFile,now=new Date().toISOString();
 return {generatedAt:now,appVersion:"0.6.21 RC",commit:"3f7db34a44a529f805bd5b30622d3fb9c382a172",userAgent:navigator.userAgent,platform:navigator.platform||"",language:navigator.language||"",screen:{width:screen.width,height:screen.height,pixelRatio:devicePixelRatio||1},cameraTracks:cameraStream?.getVideoTracks?.().map(t=>({label:t.label,readyState:t.readyState,enabled:t.enabled}))||[],musicSource:activeMusicSource,musicTime:currentMusicTime(),musicDuration:currentMusicDuration(),lyricsMode:lyricsSyncMode,lyricsLines:lyrics.length,wordCount:lyrics.reduce((n,l)=>n+(l.words?.length||0),0),offsetSeconds:lyricsOffsetSeconds,trackKey:trackSearchQuery(),audioContextState:audioContext?.state||"not-created",microphoneTracks:micStream?.getAudioTracks?.().map(t=>({label:t.label,enabled:t.enabled,readyState:t.readyState}))||[],mixerTracks:audioMixDestination?.stream?.getAudioTracks?.().map(t=>({enabled:t.enabled,readyState:t.readyState}))||[],recorderState:recorder?.state||"inactive",recorderMime:recorder?.mimeType||null,recordingTracks:tracks.map(t=>({kind:t.kind,enabled:t.enabled,readyState:t.readyState})),finalFile:file?{name:file.name,type:file.type,size:file.size}:null,recordingFinalizing,backgroundEnabled,sceneIndex:backgroundSceneIndex};
}
click("exportDiagnostics",()=>{try{const data=JSON.stringify(buildDiagnosticReport(),null,2),blob=new Blob([data],{type:"application/json"}),url=URL.createObjectURL(blob),a=document.createElement("a");a.href=url;a.download="green-karaoke-diagnostics-"+Date.now()+".json";a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);status("diagnosticExportStatus","Rapporto JSON generato. Controlla i download del browser.");}catch(error){status("diagnosticExportStatus","Esportazione diagnostica fallita: "+error.message);}});

function syncLyrics() {
  const box=$("lyricsDisplay");
  if(!box)return;
  const time=currentMusicTime();
  const state=lyricRenderState(time);
  const states=window.GreenLyricsEngine.activeStates({lines:lyrics,mode:lyricsSyncMode},Math.max(0,time-lyricsOffsetSeconds));
  const byLine=new Map(states.map(s=>[s.lineIndex,s]));
  const currentIndex=states.length?states[states.length-1].lineIndex:-1;
  const preview=nextLyricPreview(Math.max(0,time-lyricsOffsetSeconds),currentIndex,2.4);
  const rows=box.querySelectorAll("[data-index]");
  rows.forEach((row,i)=>{
    const rowState=byLine.get(i);
    row.classList.toggle("active",!!rowState);
    row.classList.toggle("upcoming",!!preview&&preview.index===i);
    row.querySelectorAll("[data-word-index]").forEach((span,j)=>{
      const active=!!rowState&&j===rowState.wordIndex;
      const done=!!rowState&&rowState.wordIndex>=0&&j<rowState.wordIndex;
      span.classList.toggle("word-active",active);
      span.classList.toggle("word-done",done);
    });
  });
  activeLyricIndex=state.lineIndex;
  updateStageLyrics(state,states);
  const diagnostic=$("wordSyncDiagnostic");
  if(diagnostic){const mic=micStream?.getAudioTracks().find(t=>t.readyState==="live");const mixed=audioMixDestination?.stream?.getAudioTracks?.()||[];const tracks=recordingStream?.getTracks?.()||[];const file=recordingExportFile;diagnostic.textContent="Sorgente: "+activeMusicSource+" · tempo: "+time.toFixed(2)+" s · riga: "+(state.lineIndex+1)+" · parola: "+(state.word?.text?.trim()||"—")+" · sync: "+state.mode+" · offset: "+lyricsOffsetSeconds.toFixed(2)+" s · AudioContext: "+(audioContext?.state||"non attivo")+" · mic: "+(mic?"attivo":"non attivo")+" · mixer: "+mixed.length+" tracce · recorder: "+(recorder?.state||"inattivo")+" · stream: "+tracks.length+" tracce · file: "+(file?file.size+" byte / "+file.type:"non finalizzato");}
}
function nextLyricPreview(time,afterIndex){
 const index=lyrics.findIndex((line,i)=>i>afterIndex&&Number.isFinite(line.time)&&line.time>time);
 return index>=0?{index,line:lyrics[index]}:null;
}
function updateStageLyrics(state=lyricRenderState(),states=window.GreenLyricsEngine.activeStates({lines:lyrics,mode:lyricsSyncMode},Math.max(0,currentMusicTime()-lyricsOffsetSeconds))){
 const stage=$("stageLyrics");if(!stage)return;stage.replaceChildren();
 const currentIndex=state?.lineIndex??-1;
 if(currentIndex>=0){
  const line=lyrics[currentIndex];
  if(line){
   const row=document.createElement("div");row.className="stage-lyric-line stage-lyric-current";
   if(line.words?.length)line.words.forEach((word,index)=>{const span=document.createElement("span");span.className="stage-lyric-word "+(index===state.wordIndex?"word-active":state.wordIndex>=0&&index<state.wordIndex?"word-done":"");span.textContent=word.text;row.append(span);});
   else row.textContent=line.text||"";
   stage.append(row);
  }
 }
 const time=Math.max(0,currentMusicTime()-lyricsOffsetSeconds);
 const preview=nextLyricPreview(time,currentIndex);
 if(preview){const next=document.createElement("div");next.className="stage-lyric-upcoming";next.textContent=preview.line.text||"";stage.append(next);}
 if(!stage.childElementCount){const hint=document.createElement("div");hint.className="stage-lyric-upcoming";hint.textContent=lyrics.length?"Testo caricato · in attesa del primo timestamp":"Cerca il testo sincronizzato del brano";stage.append(hint);}
}

// Il riquadro sul palco è anche un accesso diretto alla ricerca del testo.
$("stageLyrics")?.addEventListener("click", () => {
  if (lyrics.length) return;
  const query = trackSearchQuery();
  if (!query) {
    status("karaokeStatus", "Prima inserisci titolo e interprete nel campo “Titolo e interprete per il testo”, poi premi CERCA TESTO SINCRONIZZATO.");
    $("lyricsSearch")?.focus();
    $("lyricsSearch")?.scrollIntoView({behavior:"smooth",block:"center"});
    return;
  }
  autoLoadSyncedLyrics();
});

window.setInterval(syncLyrics, 50);

["songSearch", "lyricsSearch"].forEach(id => {
  $(id)?.addEventListener("change", () => {
    restoreLyricsOffsetForTrack();
    autoSyncedTrackKey = "";
    if (ytReady || currentMusicDuration() > 0) autoLoadSyncedLyrics();
  });
});


$("lyricsInput")?.addEventListener("change", async event => {
  const file = event.target.files?.[0];
  if (!file) return;
  try {
    $("lyricsName").textContent = file.name;
    lyricsSourceDuration = 0;
    $("lyricsText").value = await file.text();
    renderLyrics();
  } catch (error) {
    status("karaokeStatus", "Textdatei konnte nicht gelesen werden.");
  }
});

function clearMedia() {
  if (activeMusicSource === "audio" || activeMusicSource === "video") activeMusicSource = ytReady ? "youtube" : "none";
  if (mediaUrl) URL.revokeObjectURL(mediaUrl);
  mediaUrl = null;

  ["audioPlayer", "videoPlayer"].forEach(id => {
    const player = $(id);
    if (!player) return;
    player.pause();
    player.removeAttribute("src");
    player.load();
    player.hidden = true;
  });

  if ($("audioInput")) $("audioInput").value = "";
  if ($("videoInput")) $("videoInput").value = "";
  if ($("audioName")) $("audioName").textContent = "Keine Audiodatei ausgewählt";
  if ($("videoName")) $("videoName").textContent = "Keine Videodatei ausgewählt";
}

function loadLocalMedia(file, isVideo) {
  if (!file) return;
  clearMedia();
  activeMusicSource = isVideo ? "video" : "audio";
  mediaUrl = URL.createObjectURL(file);

  const player = $(isVideo ? "videoPlayer" : "audioPlayer");
  player.src = mediaUrl;
  player.hidden = false;
  player.load();
  player.addEventListener("loadedmetadata", () => autoLoadSyncedLyrics(), { once: true });

  status("fileStatus", "Datei bereit: " + file.name);
  status("mediaDetails",
    file.type + " · " + (file.size / 1048576).toFixed(2) + " MB · Lokal auf diesem Gerät");
}

click("chooseAudio", () => $("audioInput")?.click());
click("chooseVideo", () => $("videoInput")?.click());

$("audioInput")?.addEventListener("change", event => {
  const file = event.target.files?.[0];
  if (!file) return;
  $("audioName").textContent = file.name;
  loadLocalMedia(file, false);
});
$("videoInput")?.addEventListener("change", event => {
  const file = event.target.files?.[0];
  if (!file) return;
  $("videoName").textContent = file.name;
  loadLocalMedia(file, true);
});
click("clearMedia", clearMedia);

function ensureCanvas() {
  const preview = $("cameraPreview");
  if (!preview) throw new Error("Kamera-Vorschau fehlt.");

  let canvas = $("karaokeCanvas");
  if (!canvas) {
    canvas = document.createElement("canvas");
    canvas.id = "karaokeCanvas";
    canvas.className = "camera karaoke-canvas";
    canvas.width = 720;
    canvas.height = 1280;
    preview.insertAdjacentElement("afterend", canvas);
  }
  return canvas;
}

const tropicalScenes = [
  { sky1:"#ffb36c",sky2:"#ef6b53",sea:"#176b78",sand:"#b87549",sun:"#fff0b2",cloud:"#ffe0b8" },
  { sky1:"#f8a6a0",sky2:"#b85c78",sea:"#174e68",sand:"#94634f",sun:"#ffe4a2",cloud:"#ffd1c7" },
  { sky1:"#ffcf82",sky2:"#db7657",sea:"#236b70",sand:"#c18a59",sun:"#fff3c4",cloud:"#ffe6bd" },
  { sky1:"#a98bb8",sky2:"#e97866",sea:"#163e59",sand:"#76505a",sun:"#ffe2a4",cloud:"#eac5d0" },
  { sky1:"#7fc4c2",sky2:"#e58c73",sea:"#14566a",sand:"#d6a16d",sun:"#fff1c2",cloud:"#e4f2e7" }
];

function drawPalm(ctx,x,y,scale,sway) {
  ctx.save();ctx.translate(x,y);ctx.rotate(sway);ctx.scale(scale,scale);
  ctx.strokeStyle="#182e25";ctx.lineWidth=13;ctx.lineCap="round";
  ctx.beginPath();ctx.moveTo(0,180);ctx.quadraticCurveTo(-18,75,0,-65);ctx.stroke();
  for(let i=0;i<8;i++){const a=(-2.85+i*.39);ctx.beginPath();ctx.lineWidth=7;ctx.moveTo(0,-65);ctx.quadraticCurveTo(Math.cos(a)*115,Math.sin(a)*72-55,Math.cos(a)*220,Math.sin(a)*95-45);ctx.stroke();}
  ctx.restore();
}
function drawTropicalScene(ctx,w,h,now,scene) {
  const p=tropicalScenes[scene%tropicalScenes.length], phase=(now/1000);
  const sky=ctx.createLinearGradient(0,0,0,h*.66);sky.addColorStop(0,p.sky1);sky.addColorStop(1,p.sky2);
  ctx.fillStyle=sky;ctx.fillRect(0,0,w,h);
  const sunX=w*(.68+.035*Math.sin(phase*.08)),sunY=h*.39;
  const glow=ctx.createRadialGradient(sunX,sunY,5,sunX,sunY,w*.3);glow.addColorStop(0,"rgba(255,238,180,.48)");glow.addColorStop(1,"rgba(255,200,120,0)");
  ctx.fillStyle=glow;ctx.fillRect(0,0,w,h*.75);
  ctx.fillStyle=p.sun;ctx.beginPath();ctx.arc(sunX,sunY,w*.065,0,Math.PI*2);ctx.fill();
  for(let i=0;i<5;i++){const cx=((i*177+phase*5)% (w+180))-80,cy=h*(.17+(i%3)*.075);ctx.fillStyle="rgba(255,235,213,.19)";ctx.beginPath();ctx.ellipse(cx,cy,65,12,0,0,Math.PI*2);ctx.fill();}
  ctx.fillStyle="#283c42";ctx.beginPath();ctx.moveTo(0,h*.52);ctx.quadraticCurveTo(w*.18,h*.43,w*.35,h*.52);ctx.lineTo(w*.48,h*.55);ctx.lineTo(0,h*.58);ctx.fill();
  ctx.fillStyle=p.sea;ctx.fillRect(0,h*.53,w,h*.29);
  for(let i=0;i<13;i++){const y=h*(.55+i*.019),shift=(phase*24+i*37)%(w+100)-50;ctx.strokeStyle="rgba(255,218,166,"+(.12+i*.009)+")";ctx.lineWidth=2+(i%3);ctx.beginPath();ctx.moveTo(shift,y);ctx.quadraticCurveTo(shift+35,y-5,shift+85,y);ctx.stroke();}
  const reflection=ctx.createLinearGradient(sunX,h*.53,sunX,h*.83);reflection.addColorStop(0,"rgba(255,232,162,.8)");reflection.addColorStop(1,"rgba(255,174,94,0)");
  ctx.fillStyle=reflection;ctx.fillRect(sunX-w*.075,h*.53,w*.15,h*.3);
  ctx.fillStyle=p.sand;ctx.beginPath();ctx.moveTo(0,h*.82);ctx.quadraticCurveTo(w*.45,h*.76,w,h*.84);ctx.lineTo(w,h);ctx.lineTo(0,h);ctx.fill();
  ctx.strokeStyle="rgba(255,232,205,.62)";ctx.lineWidth=4;
  for(let i=0;i<3;i++){const y=h*(.83+i*.035);ctx.beginPath();ctx.moveTo(0,y+Math.sin(phase+i)*3);ctx.quadraticCurveTo(w*.5,y-9+Math.sin(phase*.8+i)*4,w,y+Math.cos(phase+i)*3);ctx.stroke();}
  drawPalm(ctx,-15,h*.39,1.0,.045*Math.sin(phase*.7));
  drawPalm(ctx,w+22,h*.52,.56,-.05*Math.sin(phase*.6+1));
}
function drawStagePreview(now=performance.now()) {
  if(cameraStream)return;
  const canvas=$("tropicalStageCanvas");
  if(canvas){
    const ctx=canvas.getContext("2d");
    if(backgroundEnabled)drawTropicalScene(ctx,canvas.width,canvas.height,now,backgroundSceneIndex);
    else{ctx.fillStyle="#07120e";ctx.fillRect(0,0,canvas.width,canvas.height);}
  }
  stagePreviewFrame=requestAnimationFrame(drawStagePreview);
}
function drawPortraitCover(ctx,source,w,h,mirror=true) {
  const sw=source.videoWidth||source.naturalWidth||source.width;
  const sh=source.videoHeight||source.naturalHeight||source.height;
  if(!sw||!sh)return;
  const targetRatio=w/h,sourceRatio=sw/sh;
  let sx=0,sy=0,cw=sw,ch=sh;
  if(sourceRatio>targetRatio){cw=sh*targetRatio;sx=(sw-cw)/2;}
  else{ch=sw/targetRatio;sy=(sh-ch)/2;}
  ctx.save();
  if(mirror){ctx.translate(w,0);ctx.scale(-1,1);}
  ctx.drawImage(source,sx,sy,cw,ch,0,0,w,h);
  ctx.restore();
}
function drawStageLyrics(ctx,w,h) {
 const time=Math.max(0,currentMusicTime()-lyricsOffsetSeconds);
 const states=window.GreenLyricsEngine.activeStates({lines:lyrics,mode:lyricsSyncMode},time);
 const current=states[states.length-1]||null,currentIndex=current?current.lineIndex:-1;
 const preview=nextLyricPreview(time,currentIndex);
 if(!current&&!preview)return;
 const fontSize=Math.max(22,Math.round(w*.038)),nextSize=Math.round(fontSize*.72);
 const lineHeight=Math.round(fontSize*1.32),pad=Math.round(fontSize*.5),maxWidth=w*.82;
 const currentLine=current?lyrics[current.lineIndex]:null;
 const wrap=(tokens,limit)=>{const rows=[];let row=[],width=0;tokens.forEach((token,index)=>{const tw=ctx.measureText(token.text).width;if(row.length&&width+tw>limit){rows.push(row);row=[];width=0;}row.push({token,width:tw,index});width+=tw;});if(row.length)rows.push(row);return rows;};
 let currentRows=[],nextRows=[];
 if(current){ctx.font="850 "+fontSize+"px system-ui, -apple-system, sans-serif";const tokens=currentLine.words?.length?currentLine.words:window.GreenLyricsEngine.tokenize(currentLine.text||"").map(text=>({text}));currentRows=wrap(tokens,maxWidth).slice(0,2);}
 if(preview){ctx.font="750 "+nextSize+"px system-ui, -apple-system, sans-serif";nextRows=wrap(window.GreenLyricsEngine.tokenize(preview.line.text||"").map(text=>({text})),maxWidth).slice(0,2);}
 const rows=currentRows.length+nextRows.length,boxHeight=rows*lineHeight+pad*2,top=h*.95-boxHeight;
 ctx.save();ctx.textBaseline="middle";ctx.textAlign="left";
 ctx.fillStyle="rgba(0,0,0,.72)";ctx.fillRect(w*.05,top,w*.9,boxHeight);
 let y=top+pad+lineHeight*.55;
 currentRows.forEach(row=>{const total=row.reduce((sum,item)=>sum+item.width,0);let x=(w-total)/2;row.forEach(({token,width,index})=>{ctx.fillStyle=currentLine.words?.length?(index===current.wordIndex?"#25e889":current.wordIndex>=0&&index<current.wordIndex?"#b7d8c8":"#ffffff"):"#ffffff";ctx.fillText(token.text,x,y);x+=width;});y+=lineHeight;});
 nextRows.forEach(row=>{const total=row.reduce((sum,item)=>sum+item.width,0);let x=(w-total)/2;row.forEach(({token,width})=>{ctx.fillStyle="#f5d98a";ctx.fillText(token.text,x,y);x+=width;});y+=lineHeight;});
 ctx.restore();
}

function renderCompositedFrame(now) {
  const canvas=$("karaokeCanvas"),bg=$("tropicalStageCanvas"),preview=$("cameraPreview");
  if(!canvas||!preview||!cameraStream)return;
  const ctx=canvas.getContext("2d"),w=canvas.width,h=canvas.height;
  ctx.clearRect(0,0,w,h);
  if(backgroundEnabled){
    // Le scene seguono il clock musicale: pausa e ripresa non avanzano lo sfondo.
    const elapsed = Math.max(0, currentMusicTime());
    const next = Math.floor(elapsed/10)%tropicalScenes.length;
    if(next!==backgroundSceneIndex){backgroundSceneIndex=next;status("backgroundStatus","Scena "+(next+1)+" di "+tropicalScenes.length+" – il tramonto tropicale cambia automaticamente.");}
    // Lo sfondo viene disegnato direttamente nel canvas acquisito da MediaRecorder.
    drawTropicalScene(ctx,w,h,now,backgroundSceneIndex);
    if(bg){const bgctx=bg.getContext("2d");drawTropicalScene(bgctx,bg.width,bg.height,now,backgroundSceneIndex);}
    if(segmentationMask&&personCanvas){
      personContext.clearRect(0,0,w,h);
      personContext.filter="brightness(1.16) contrast(1.04)";
      drawPortraitCover(personContext,preview,w,h,true);
      personContext.filter="none";
      personContext.globalCompositeOperation="destination-in";
      drawPortraitCover(personContext,segmentationMask,w,h,true);
      personContext.globalCompositeOperation="source-over";
      ctx.drawImage(personCanvas,0,0,w,h);
    } else {
      // Fallback immediato: il volto resta visibile anche prima della maschera.
      ctx.save();
      ctx.filter="brightness(1.16) contrast(1.04)";
      drawPortraitCover(ctx,preview,w,h,true);
      ctx.restore();
    }
  } else {
    if(bg){const bgctx=bg.getContext("2d");bgctx.clearRect(0,0,bg.width,bg.height);bgctx.fillStyle="#07120e";bgctx.fillRect(0,0,bg.width,bg.height);}
    ctx.save();
    ctx.filter="brightness(1.16) contrast(1.04)";
    drawPortraitCover(ctx,preview,w,h,true);
    ctx.restore();
  }
  // Il testo del palco è un elemento HTML separato: lo ridisegniamo nel canvas
  // registrato, usando la stessa riga attiva aggiornata da syncLyrics().
  drawStageLyrics(ctx,w,h);
}
function drawKaraokeFrame(now=performance.now()) {
  if(!cameraStream)return;
  const preview=$("cameraPreview");
  // Non dipendere da requestVideoFrameCallback: Safari può sospenderlo quando
  // il video sorgente è volutamente invisibile/off-screen. Il loop RAF mantiene
  // il canvas di registrazione aggiornato anche senza anteprima visibile.
  if(backgroundEnabled&&selfieSegmenter&&preview&&preview.readyState>=2&&!segmentationDisabledForSession&&!segmentationBusy&&now-lastSegmentationAt>=120){
    segmentationBusy=true;lastSegmentationAt=now;
    Promise.resolve(selfieSegmenter.send({image:preview}))
      .catch(error=>{
        segmentationDisabledForSession=true;segmentationMask=null;
        if(!drawKaraokeFrame.segmentationWarning){status("backgroundStatus","Ritaglio disattivato per errore del modello; fotocamera live mantenuta: "+(error.message||"errore"));drawKaraokeFrame.segmentationWarning=true;}
      })
      .finally(()=>{segmentationBusy=false;});
  }
  // Safari fail-safe: un modello che smette di rispondere non deve trattenere
  // la maschera vecchia né bloccare il compositing dei fotogrammi live.
  if(backgroundEnabled&&segmentationBusy&&lastSegmentationAt&&now-lastSegmentationAt>1600){
    segmentationDisabledForSession=true;segmentationBusy=false;segmentationMask=null;
    if(!drawKaraokeFrame.segmentationWarning){status("backgroundStatus","MediaPipe non risponde: ritaglio disattivato, video live continuo.");drawKaraokeFrame.segmentationWarning=true;}
  }
  if(now-lastCanvasFrameAt >= 1000/30){
    lastCanvasFrameAt=now;
    try {
      renderCompositedFrame(now);
    } catch(error) {
      // Un fotogramma non valido non deve interrompere il loop di acquisizione.
      try {
        const canvas=$("karaokeCanvas"),ctx=canvas?.getContext("2d");
        if(ctx&&preview&&cameraStream){
          ctx.clearRect(0,0,canvas.width,canvas.height);
          drawPortraitCover(ctx,preview,canvas.width,canvas.height,true);
          drawStageLyrics(ctx,canvas.width,canvas.height);
        }
      } catch(fallbackError) {
        console.warn("GREEN KARAOKE frame fallback:",fallbackError);
      }
      if(!drawKaraokeFrame.lastFrameWarning){
        status("cameraStatus","Ripristino automatico del fotogramma video attivo.");
        drawKaraokeFrame.lastFrameWarning=true;
      }
    }
  }
  // Cadenza indipendente dalla visibilità del video sorgente; il canvas viene
  // aggiornato a 30 fps e captureStream(30) riceve fotogrammi continui.
  animationFrame=requestAnimationFrame(drawKaraokeFrame);
}
drawKaraokeFrame.lastFrameWarning=false;
async function prepareTropicalBackground() {
  backgroundEnabled=$("tropicalBackground")?.checked!==false;
  if(!backgroundEnabled){status("backgroundStatus","Sfondo originale della fotocamera attivo.");return;}
  if(!window.SelfieSegmentation){
    await new Promise((resolve,reject)=>{const s=document.createElement("script");s.src="https://cdn.jsdelivr.net/npm/@mediapipe/selfie_segmentation/selfie_segmentation.js";s.onload=resolve;s.onerror=()=>reject(new Error("Libreria di ritaglio non caricata."));document.head.append(s);});
  }
  if(!selfieSegmenter){
    selfieSegmenter=new SelfieSegmentation({locateFile:file=>"https://cdn.jsdelivr.net/npm/@mediapipe/selfie_segmentation/"+file});
    // Il modello generalista segue meglio una persona in primo piano in formato verticale.
    selfieSegmenter.setOptions({modelSelection:0});
    selfieSegmenter.onResults(results=>{
      // Usa direttamente la maschera alpha nativa di MediaPipe.
      // Evita la conversione RGB->alpha che produceva trasparenze e bande sul soggetto.
      segmentationMask=results.segmentationMask||null;
      segmentationDisabledForSession=false;
    });
  }
  if(!personCanvas){personCanvas=document.createElement("canvas");personCanvas.width=720;personCanvas.height=1280;personContext=personCanvas.getContext("2d");}
  backgroundSceneStart=performance.now();backgroundSceneIndex=0;
  segmentationDisabledForSession=false;segmentationBusy=false;segmentationMask=null;
  status("backgroundStatus","Ritaglio persona pronto. Cinque scene tropicali animate si alternano ogni 18 secondi, anche durante la registrazione.");
}
$("tropicalBackground")?.addEventListener("change",async event=>{
  backgroundEnabled=event.target.checked;
  if(backgroundEnabled&&cameraStream){try{await prepareTropicalBackground();}catch(error){status("backgroundStatus","Sfondo animato con ritaglio non disponibile: "+error.message);}}
  else status("backgroundStatus",backgroundEnabled?"Sfondo tropicale attivo al prossimo avvio camera.":"Sfondo originale della fotocamera attivo.");
});

async function startCamera() {
  if (cameraStream) {
    status("cameraStatus", "Kamera ist bereits aktiv.");
    return true;
  }

  if (!navigator.mediaDevices?.getUserMedia) {
    status("cameraStatus", "Kamerazugriff benötigt HTTPS und Safari.");
    return false;
  }

  try {
    status("cameraStatus", "Kamera und Mikrofon werden angefragt …");
    // Acquisizione audio/video in un'unica sessione: su iPhone Safari
    // mantiene la traccia microfono associata alla sessione della fotocamera.
    cameraStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: true
      },
      video: {
        facingMode: { ideal: "user" },
        width: { ideal: 1280 },
        height: { ideal: 720 }
      }
    });
    micStream = cameraStream;
    const liveMic = micStream.getAudioTracks().find(track => track.readyState === "live");
    if (!liveMic) throw new Error("iPhone ha avviato la fotocamera ma non ha fornito l'audio del microfono.");
    liveMic.enabled = true;
    const preview = $("cameraPreview");
    preview.srcObject = cameraStream;
    preview.hidden = false;
    await preview.play();

    if(stagePreviewFrame){cancelAnimationFrame(stagePreviewFrame);stagePreviewFrame=null;}
    ensureCanvas();
    try {
      await prepareTropicalBackground();
    } catch (backgroundError) {
      backgroundEnabled=false;
      if ($("tropicalBackground")) $("tropicalBackground").checked=false;
      status("backgroundStatus","Sfondo tropicale non inizializzato: "+backgroundError.message+". La videocamera normale resta disponibile.");
    }
    if (animationFrame) cancelAnimationFrame(animationFrame);
    const framePreview=$("cameraPreview");
    if(cameraVideoFrameCallbackId!==null&&typeof framePreview?.cancelVideoFrameCallback==="function") framePreview.cancelVideoFrameCallback(cameraVideoFrameCallbackId);
    cameraVideoFrameCallbackId=null;
    drawKaraokeFrame.lastFrameWarning=false;
    drawKaraokeFrame();

    status("cameraStatus",
      "Frontkamera und Mikrofon bereit. Du kannst jetzt START drücken.");
    return true;
  } catch (error) {
    if (cameraStream) cameraStream.getTracks().forEach(track => track.stop());
    cameraStream = null;
    status("cameraStatus", "Zugriff nicht möglich: " + error.message);
    return false;
  }
}
click("startCamera", startCamera);

function songSyncKey() {
  return "green-karaoke-sync:" + (videoId || songQuery() || $("audioName")?.textContent || "default");
}

function loadSavedLineTimes() {
  try {
    const parsed = JSON.parse(localStorage.getItem(songSyncKey()) || "null");
    return Array.isArray(parsed) && parsed.every(Number.isFinite) ? parsed : [];
  } catch (error) {
    return [];
  }
}

function updateSyncControls() {
  const mark = $("syncMarkLine");
  const save = $("syncSave");
  const start = $("syncLearnStart");
  if (mark) mark.disabled = !learningSync;
  if (save) save.disabled = !learningSync || learnedTimes.length !== plainLines.length;
  if (start) start.disabled = !(plainLines.length || lyrics.length);
  if (mark) mark.textContent = learningSync
    ? "Segna riga " + Math.min(learnedTimes.length + 1, plainLines.length) + " di " + plainLines.length
    : "Segna prossima riga";
}

click("syncLearnStart", () => {
  // Per la versione karaoke specifica, consenti di sostituire i tempi LRC
  // della registrazione originale con tempi rilevati direttamente sul player scelto.
  if (lyrics.length) {
    plainLines = lyrics.map(line => line.text).filter(Boolean);
    lyrics = [];
    $("lyricsText").value = plainLines.join("\n");
    renderLyrics();
  }
  if (!plainLines.length) {
    status("syncStatus", "Inserisci o carica prima il testo del brano.");
    return;
  }
  learnedTimes = [];
  learningSync = true;
  lineTimes = [];
  activeLyricIndex = -1;
  if (!startMusic()) {
    learningSync = false;
    updateSyncControls();
    status("syncStatus", "Prima carica e riconosci un brano YouTube oppure scegli una traccia locale.");
    return;
  }
  updateSyncControls();
  status("syncStatus", "Sincronizzazione personalizzata avviata. Tocca «Segna prossima riga» esattamente quando senti iniziare ogni frase.");
});

click("syncMarkLine", () => {
  if (!learningSync) return;
  const now = currentMusicTime();
  if (learnedTimes.length && now <= learnedTimes[learnedTimes.length - 1]) {
    status("syncStatus", "Il tempo deve essere successivo alla riga precedente.");
    return;
  }
  learnedTimes.push(now);
  updateSyncControls();
  status("syncStatus", "Segnata riga " + learnedTimes.length + " di " + plainLines.length + ".");
  if (learnedTimes.length === plainLines.length) {
    status("syncStatus", "Tutte le righe segnate. Premi «Salva sincronizzazione».");
  }
});

click("syncSave", () => {
  if (!learningSync || learnedTimes.length !== plainLines.length) return;
  try {
    localStorage.setItem(songSyncKey(), JSON.stringify(learnedTimes));
    lineTimes = [...learnedTimes];
    learningSync = false;
    activeLyricIndex = -1;
    updateSyncControls();
    syncLyrics();
    status("syncStatus", "Sincronizzazione salvata su questo iPhone. Ora puoi riavviare il brano e cantare seguendo il testo.");
    status("karaokeStatus", "Sincronizzazione personalizzata pronta.");
  } catch (error) {
    status("syncStatus", "Non è stato possibile salvare la sincronizzazione su questo dispositivo.");
  }
});

function startMusic() {
  const element = currentMusicElement();
  if (element && !element.hidden && element.src) {
    const playPromise = element.play();
    if (playPromise?.catch) playPromise.catch(error => status("karaokeStatus", "Impossibile avviare il file musicale: " + error.message));
    return true;
  }
  if (activeMusicSource === "youtube" && ytReady && yt) {
    yt.playVideo();
    return true;
  }
  return false;
}

function pauseMusic() {
  const element = currentMusicElement();
  if (element) element.pause();
  if (activeMusicSource === "youtube" && ytReady && yt) yt.pauseVideo();
}

async function prepareLocalAudioMixer() {
  const element = currentMusicElement();
  if (!element) return null;
  const AudioContextClass = window.AudioContext || window.webkitAudioContext;
  if (!AudioContextClass || !AudioContextClass.prototype.createMediaStreamDestination) {
    throw new Error("Il mixer audio digitale non è disponibile in questo Safari.");
  }
  if (!audioContext || audioContext.state === "closed") {
    audioContext = new AudioContextClass({latencyHint:"interactive"});
    audioMixDestination = audioContext.createMediaStreamDestination();
    musicGainNode = audioContext.createGain();
    microphoneGainNode = audioContext.createGain();
    musicGainNode.gain.value = 0.85;
    microphoneGainNode.gain.value = 1;
    musicGainNode.connect(audioMixDestination);
    microphoneGainNode.connect(audioMixDestination);
    musicGainNode.connect(audioContext.destination);
  }
  if (audioContext.state === "suspended") await audioContext.resume();
  let mediaSource = mediaElementSources.get(element);
  if (!mediaSource) {
    mediaSource = audioContext.createMediaElementSource(element);
    mediaElementSources.set(element, mediaSource);
    mediaSource.connect(musicGainNode);
  }
  const micTrack = micStream?.getAudioTracks().find(track => track.readyState === "live" && track.enabled);
  if (!micTrack) throw new Error("Traccia microfono non disponibile per il mixer.");
  if (!microphoneSourceNode || microphoneSourceTrackId !== micTrack.id) {
    if (microphoneSourceNode) microphoneSourceNode.disconnect();
    microphoneSourceNode = audioContext.createMediaStreamSource(new MediaStream([micTrack]));
    microphoneSourceTrackId = micTrack.id;
    microphoneSourceNode.connect(microphoneGainNode);
  }
  const mixedTracks = audioMixDestination?.stream.getAudioTracks().filter(track => track.readyState === "live" && track.enabled) || [];
  if (!mixedTracks.length) throw new Error("Il mixer non ha prodotto una traccia audio registrabile.");
  return mixedTracks;
}

function stopRecorder() {
  const activeRecorder = recorder;
  if (!activeRecorder) {
    if ($("recordStart")) $("recordStart").disabled = false;
    if ($("recordStop")) $("recordStop").disabled = true;
    return false;
  }
  if (activeRecorder.state === "inactive" || recordingFinalizing) return false;
  if ($("recordStart")) $("recordStart").disabled = true;
  if ($("recordStop")) $("recordStop").disabled = true;
  if ($("stageRecordStop")) $("stageRecordStop").disabled = true;
  recordingFinalizing = true;
  try {
    // MediaRecorder.stop() invia autonomamente l'ultimo dataavailable prima di stop.
    // Non chiamare requestData() subito prima: su Safari iOS può creare una
    // doppia richiesta di flush e lasciare la finalizzazione senza un blob valido.
    activeRecorder.stop();
    status("recordStatus", "Chiusura del video in corso… preparo il file da salvare.");
    return true;
  } catch (error) {
    recordingFinalizing = false;
    status("recordStatus", "Safari non ha chiuso la registrazione: " + (error?.message || "errore") + ". Puoi riprovare.");
    if (activeRecorder.state === "inactive") {
      if ($("recordStart")) $("recordStart").disabled = false;
      if ($("recordStop")) $("recordStop").disabled = true;
      if ($("stageRecordStop")) $("stageRecordStop").disabled = true;
    } else if ($("recordStop")) {
      $("recordStop").disabled = false;
    }
    return false;
  }
}

async function ensureMicrophone() {
  if (micStream?.getAudioTracks().some(track => track.readyState === "live" && track.enabled)) return true;
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error("Mikrofonzugriff wird von diesem Browser nicht unterstützt. Bitte Safari über HTTPS verwenden.");
  }
  status("recordStatus", "Bitte den Mikrofonzugriff erlauben …");
  micStream = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: true },
    video: false
  });
  const track = micStream.getAudioTracks()[0];
  if (!track) throw new Error("Es wurde keine Mikrofonspur bereitgestellt.");
  track.enabled = true;
  status("recordStatus", "Mikrofon freigegeben: " + (track.label || "Audioeingang") + ".");
  return true;
}

function makeRecordingStream() {
  const canvas = $("karaokeCanvas");
  if (!canvas?.captureStream) throw new Error("Canvas-Aufnahme wird von diesem Browser nicht unterstützt.");
  if (!cameraStream) throw new Error("Bitte zuerst die Frontkamera starten.");
  const directMicTracks = micStream?.getAudioTracks().filter(track => track.readyState === "live" && track.enabled) || [];
  const audioTracks = activeMusicSource === "audio" || activeMusicSource === "video"
    ? (audioMixDestination?.stream.getAudioTracks().filter(track => track.readyState === "live" && track.enabled) || [])
    : directMicTracks;
  if (!audioTracks.length) throw new Error("La traccia audio finale del mixer/microfono manca.");

  const canvasStream = canvas.captureStream(30);
  const videoTracks = canvasStream.getVideoTracks();
  if (!videoTracks.length) throw new Error("Kameravideo fehlt.");
  return new MediaStream([...videoTracks, ...audioTracks]);
}

function startRecording() {
  if (!window.MediaRecorder) throw new Error("Videoaufnahme wird von diesem Browser nicht unterstützt.");
  if (recorder && recorder.state !== "inactive") throw new Error("Eine Aufnahme läuft bereits.");

  // Ogni avvio crea una sessione isolata con chunk, stream e nome propri.
  const sessionId = (globalThis.crypto && typeof crypto.randomUUID === "function")
    ? crypto.randomUUID()
    : (Date.now().toString(36) + "-" + (++recordingSequence).toString(36) + "-" + Math.random().toString(36).slice(2));
  const sessionChunks = [];
  recordingSessionId = sessionId;
  const sessionFileBase = "green-karaoke-" + new Date().toISOString().replace(/[:.]/g,"-") + "-" + sessionId;
  recordingChunks = sessionChunks;
  recordingFileName = sessionFileBase;
  recordingExportFile = null;
  recordingFinalizing = false;
  recordingStartedAt = performance.now();
  if (recordingUrl) URL.revokeObjectURL(recordingUrl);
  recordingUrl = null;
  const oldDownload = $("recordDownload");
  if (oldDownload) { oldDownload.removeAttribute("href"); oldDownload.hidden = true; }
  if ($("recordExport")) { $("recordExport").hidden = false; $("recordExport").disabled = true; }
  if ($("stageRecordExport")) { $("stageRecordExport").hidden = false; $("stageRecordExport").disabled = true; }

  const sessionStream = makeRecordingStream();
  recordingStream = sessionStream;
  const supportedTypes = ["video/mp4","video/webm;codecs=vp9,opus","video/webm;codecs=vp8,opus","video/webm"];
  const mimeType = supportedTypes.find(type => typeof MediaRecorder.isTypeSupported === "function" && MediaRecorder.isTypeSupported(type));
  const options = mimeType ? {mimeType,videoBitsPerSecond:1400000,audioBitsPerSecond:128000} : {videoBitsPerSecond:1400000,audioBitsPerSecond:128000};
  const sessionRecorder = new MediaRecorder(sessionStream,options);
  recorder = sessionRecorder;

  sessionRecorder.ondataavailable = event => {
    if (event.data && event.data.size > 0) sessionChunks.push(event.data);
  };
  sessionRecorder.onerror = event => status("recordStatus","Errore registrazione: "+(event.error?.message||"sconosciuto"));
  sessionRecorder.onstop = () => {
    try {
      const reportedType = sessionRecorder.mimeType || sessionChunks.find(chunk=>chunk.type)?.type || "";
      const blob = new Blob(sessionChunks,reportedType?{type:reportedType}:undefined);
      const type = blob.type || reportedType;
      if (!type || !/^video\/(mp4|webm|quicktime)(;|$)/i.test(type)) {
        status("recordStatus","Formato video non verificato: non assegno un'estensione o un MIME inventato. Registrazione da ripetere con un formato supportato.");
        return;
      }
      if (!blob.size) {
        status("recordStatus","La registrazione è vuota. Ripeti il video.");
        return;
      }
      if (recordingUrl) URL.revokeObjectURL(recordingUrl);
      const sessionUrl = URL.createObjectURL(blob);
      // Una take può diventare esportabile solo se appartiene ancora alla sessione corrente.
      if (recordingSessionId !== sessionId) {
        URL.revokeObjectURL(sessionUrl);
        return;
      }
      const extension = type.includes("mp4") ? "mp4" : type.includes("quicktime") ? "mov" : "webm";
      const sessionFileName = sessionFileBase+"."+extension;
      let sessionFile = null;
      try {
        if (typeof File === "function") sessionFile = new File([blob],sessionFileName,{type,lastModified:Date.now()});
      } catch (fileError) {
        status("recordStatus","Video pronto; condivisione file non disponibile, puoi usare il download.");
      }
      recordingUrl = sessionUrl;
      recordingExportFile = sessionFile;
      const recordedDuration=Math.max(0,(performance.now()-recordingStartedAt)/1000);
      const hasVideo=blob.type.startsWith("video/")&&sessionStream.getVideoTracks().length>0;
      const hasAudio=sessionStream.getAudioTracks().length>0;
      if(!hasVideo||!hasAudio){URL.revokeObjectURL(sessionUrl);recordingUrl=null;recordingExportFile=null;status("recordStatus","Finalizzazione rifiutata: manca una traccia video o audio nella sessione.");return;}
      const download = $("recordDownload");
      if (download) {
        download.href = sessionUrl;
        download.download = sessionFileName;
        download.hidden = false;
      }
      if ($("recordExport")) { $("recordExport").hidden = false; $("recordExport").disabled = false; }
      if ($("stageRecordExport")) { $("stageRecordExport").hidden = false; $("stageRecordExport").disabled = false; }
      status("recordStatus",sessionFile
        ? "File finalizzato · "+type+" · "+blob.size+" byte · "+recordedDuration.toFixed(1)+" s · audio/video presenti. Premi SALVA IN FOTO; il salvataggio va confermato in Foto."
        : "File finalizzato · "+type+" · "+blob.size+" byte · "+recordedDuration.toFixed(1)+" s. Usa il download; il salvataggio in Foto non è ancora verificato.");
    } catch (error) {
      recordingExportFile = null;
      status("recordStatus","Errore durante la finalizzazione del video: "+(error?.message||"sconosciuto"));
    } finally {
      // Chiudi sempre la traccia video della sessione, senza fermare il microfono condiviso.
      sessionStream.getVideoTracks().forEach(track => track.stop());
      if (recordingStream === sessionStream) recordingStream = null;
      recordingFinalizing = false;
      if (recorder === sessionRecorder) {
        recorder = null;
        if ($("recordStart")) $("recordStart").disabled = false;
        if ($("recordStop")) $("recordStop").disabled = true;
        if ($("stageRecordStart")) $("stageRecordStart").disabled = false;
        if ($("stageRecordStop")) $("stageRecordStop").disabled = true;
      }
    }
  };

  // Chunk periodici per evitare di accumulare l'intero filmato in memoria su Safari iOS.
  // L'evento stop consegna l'ultimo chunk; tutti i chunk vengono ricomposti in un unico file.
  sessionRecorder.start(1000);
  if ($("recordStart")) $("recordStart").disabled = true;
  if ($("recordStop")) $("recordStop").disabled = false;
  if ($("stageRecordStop")) $("stageRecordStop").disabled = false;
  if ($("stageRecordExport")) $("stageRecordExport").disabled = true;
  status("recordStatus","Registrazione in corso: video composto e audio attivo.");
  if($("stagePauseMusic"))$("stagePauseMusic").textContent="Ⅱ PAUSA";
}

async function focusLyricsForSinging() {
  if (!$("lyricsText")?.value.trim()) {
    status("karaokeStatus", "Prima cerca o importa il testo sincronizzato: il riquadro del palco lo mostrerà appena disponibile.");
  }
}

async function startKaraokeRecording() {
  if (isStarting) return;
  isStarting = true;

  try {
    if (!cameraStream) {
      status("recordStatus", "Bitte zuerst Frontkamera starten.");
      return;
    }

    if (!micStream?.getAudioTracks().some(track => track.readyState === "live" && track.enabled)) {
      throw new Error("Bitte zuerst Frontkamera starten und den Mikrofonzugriff erlauben.");
    }
    if (activeMusicSource === "audio" || activeMusicSource === "video") await prepareLocalAudioMixer();
    if (ytReady) focusLyricsForSinging();
    startRecording();
    if (!startMusic()) {
      stopRecorder();
      status("karaokeStatus", ytReady
        ? "YouTube non è ancora pronto. Attendi il caricamento del brano e riprova."
        : "Bitte zuerst eine Audiodatei auswählen.");
      return;
    }
    status("karaokeStatus", ytReady
      ? "Registrazione videoclip avviata: palco e microfono attivi. Mantieni udibile l'altoparlante iPhone."
      : "Karaoke und Videoaufnahme laufen zusammen.");
  } catch (error) {
    stopRecorder();
    status("recordStatus", "Aufnahme nicht möglich: " + error.message);
  } finally {
    isStarting = false;
  }
}

click("karaokeStart", startKaraokeRecording);
click("recordStart", startKaraokeRecording);
function pauseKaraoke(){
  pauseMusic();
  if(recorder&&recorder.state==="recording")recorder.pause();
  status("karaokeStatus","Pausa: musica e registrazione ferme sullo stesso punto.");
}
function resumeKaraoke(){
  if(recorder&&recorder.state==="recording"){
    status("karaokeStatus","Registrazione già in corso. Usa PAUSA / RIPRENDI per sospenderla.");
    return;
  }
  if(recorder&&recorder.state==="paused"){
    try{recorder.resume();}catch(error){status("recordStatus","Ripresa registrazione non riuscita: "+error.message);return;}
    if(!startMusic())status("karaokeStatus","Registrazione ripresa; sorgente musicale non pronta.");
    else status("karaokeStatus","Karaoke ripreso: musica, video e testo continuano insieme.");
    const button=$("stagePauseMusic");if(button)button.textContent="Ⅱ PAUSA";
    return;
  }
  startKaraokeRecording();
}
function stopKaraoke(){
  pauseMusic();
  stopRecorder();
  status("karaokeStatus","STOP: finalizzazione del video in corso.");
  if($("stagePauseMusic"))$("stagePauseMusic").textContent="Ⅱ PAUSA";
}
click("recordStop",stopKaraoke);
click("stageRecordStop",stopKaraoke);
click("karaokeStop",stopKaraoke);
click("karaokePause",pauseKaraoke);
click("stagePauseMusic",()=>{
  if(recorder&&recorder.state==="paused"){resumeKaraoke();return;}
  if(recorder&&recorder.state==="recording"){pauseKaraoke();$("stagePauseMusic").textContent="▶ RIPRENDI";return;}
  status("karaokeStatus","Prima premi START · REGISTRA.");
});
click("karaokeStart",resumeKaraoke);
click("stageStartMusic",resumeKaraoke);

async function exportRecordingToPhotos() {
  // Congela i riferimenti della take selezionata: una nuova registrazione non può
  // cambiare il file mentre il menu Condividi di iOS è aperto.
  const sessionId = recordingSessionId;
  const file = recordingExportFile;
  const url = recordingUrl;
  if (!sessionId || !url || (file && !file.name.includes(sessionId))) {
    status("recordStatus","Nessuna registrazione corrente valida da esportare. Termina prima una nuova registrazione.");
    return;
  }
  if (!url) {
    status("recordStatus","Nessuna registrazione nuova pronta. Termina prima la registrazione corrente.");
    return;
  }
  const fallbackName = (recordingFileName || "green-karaoke") + (url && recordingExportFile?.type?.includes("mp4") ? ".mp4" : ".webm");
  try {
    if (file && typeof navigator.share === "function" && typeof navigator.canShare === "function" && navigator.canShare({files:[file]})) {
      await navigator.share({files:[file],title:"GREEN KARAOKE"});
      status("recordStatus","Condivisione aperta. Nel menu iPhone scegli «Salva video» per inserirlo in Foto.");
      return;
    }
    const link = $("recordDownload");
    if (link) {
      link.href = url;
      link.download = file?.name || fallbackName;
      link.hidden = false;
      status("recordStatus","Condivisione diretta non disponibile. Apri il file e usa Condividi > Salva video.");
      link.click();
    } else {
      status("recordStatus","Esportazione non disponibile in questo browser. Il video resta pronto per un nuovo tentativo.");
    }
  } catch (error) {
    if (error?.name === "AbortError") status("recordStatus","Condivisione annullata. Il video resta pronto: puoi riprovare.");
    else status("recordStatus","Esportazione non riuscita: "+(error?.message||"errore iOS")+". Il video resta pronto.");
  }
}
click("stageRecordExport", exportRecordingToPhotos);
click("recordExport", exportRecordingToPhotos);

click("enterStageMode",()=>{
  if(!cameraStream){status("cameraStatus","Prima avvia la fotocamera e il microfono.");return;}
  const stageSection=$("karaokeStage")?.closest("section");
  if(stageSection)stageSection.classList.add("stage-active-section");
  document.body.classList.add("stage-fullscreen");
  $("exitStageMode").hidden=false;
  $("enterStageMode").hidden=true;
  const audio=$("audioPlayer"),video=$("videoPlayer");
  const musicReady=!!((audio&&!audio.hidden&&audio.src)||(video&&!video.hidden&&video.src)||(ytReady&&yt));
  $("stageStartMusic").hidden=!musicReady;
  status("karaokeStatus",musicReady?"Modalità palco attiva. Premi START per avviare il brano.":"Palco attivo con fotocamera. Carica un brano quando sei pronto, poi premi START.");
});
click("exitStageMode",()=>{
  document.body.classList.remove("stage-fullscreen");
  $("karaokeStage")?.closest("section")?.classList.remove("stage-active-section");
  $("exitStageMode").hidden=true;
  $("enterStageMode").hidden=false;
  $("stageStartMusic").hidden=true;
});


click("stopCamera", async () => {
  const activeRecorder = recorder;
  if (activeRecorder && activeRecorder.state !== "inactive") {
    stopRecorder();
    // Attendi la chiusura del file prima di fermare microfono e fotocamera:
    // altrimenti l'ultima take può essere troncata quando si arresta la camera.
    await new Promise(resolve => activeRecorder.addEventListener("stop", resolve, { once: true }));
  }
  pauseMusic();

  if (cameraStream) {
    cameraStream.getTracks().forEach(track => track.stop());
    cameraStream = null;
  }
  if (micStream) {
    micStream.getTracks().forEach(track => track.stop());
    micStream = null;
  }
  if (recordingStream) {
    recordingStream.getTracks().forEach(track => track.stop());
    recordingStream = null;
  }
  if (animationFrame) cancelAnimationFrame(animationFrame);
  if (stagePreviewFrame) cancelAnimationFrame(stagePreviewFrame);
  stagePreviewFrame=null;
  const framePreview=$("cameraPreview");
  if(cameraVideoFrameCallbackId!==null&&typeof framePreview?.cancelVideoFrameCallback==="function") framePreview.cancelVideoFrameCallback(cameraVideoFrameCallbackId);
  cameraVideoFrameCallbackId=null;
  segmentationMask=null;

  const preview = $("cameraPreview");
  if (preview) {
    preview.pause();
    preview.srcObject = null;
    preview.hidden = false;
  }

  $("karaokeCanvas")?.remove();
  status("cameraStatus", "Kamera gestoppt.");
});

window.addEventListener("beforeunload", () => {
  if (cameraStream) cameraStream.getTracks().forEach(track => track.stop());
  if (micStream) micStream.getTracks().forEach(track => track.stop());
  if (recordingStream) recordingStream.getTracks().forEach(track => track.stop());
  if (mediaUrl) URL.revokeObjectURL(mediaUrl);
  if (recordingUrl) URL.revokeObjectURL(recordingUrl);
  if (animationFrame) cancelAnimationFrame(animationFrame);
  if (stagePreviewFrame) cancelAnimationFrame(stagePreviewFrame);
});

backgroundEnabled=$("tropicalBackground")?.checked!==false;
if($("tropicalStageCanvas"))drawStagePreview();

if ("serviceWorker" in navigator && location.protocol.startsWith("http")) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("./sw.js").catch(error => {
      console.warn("Service Worker:", error);
    });
  });
}
})();
