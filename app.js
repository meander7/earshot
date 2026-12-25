const { useState, useEffect, useMemo, useRef } = React;

// ---------- storage ----------
const SHOWS_KEY = "earshot:shows-v1";
const EPS_KEY = "earshot:episodes-v1";
const SETTINGS_KEY = "earshot:settings-v1";
const load = (k, fallback) => { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : fallback; } catch (e) { return fallback; } };
const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} };

// ---------- helpers ----------
const pad = (n) => String(n).padStart(2, "0");
const today = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const nowIso = () => new Date().toISOString();
const uid = (p = "m") => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTHS_LONG = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const fmtDate = (s) => { if (!s) return ""; const [y, m, d] = s.slice(0, 10).split("-"); return `${MONTHS[+m - 1]} ${+d}, ${y}`; };
const fmtDur = (sec) => { if (!sec) return ""; const m = Math.round(sec / 60); return m >= 60 ? `${Math.floor(m / 60)}h ${pad(m % 60)}m` : `${m}m`; };
const fmtClock = (sec) => { sec = Math.max(0, Math.floor(sec || 0)); const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60; return h ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`; };
const stripHtml = (s) => { if (!s) return ""; const d = document.createElement("div"); d.innerHTML = s; return (d.textContent || "").trim(); };

const C = {
  bg: "#111A1F", card: "#1B272E", card2: "#24343D", text: "#EDF3F1", dim: "#8FA3AA",
  accent: "#6FD3C1", accent2: "#F29E6D", heart: "#F27D8E", line: "#2D3F49", pc: "#E8453C",
};

const STATUS = { following: "Following", trying: "Want to try", dropped: "Dropped" };

// ---------- Apple podcast directory ----------
const ITUNES = "https://itunes.apple.com";
const mapShow = (r) => ({
  id: String(r.collectionId), title: r.collectionName, author: r.artistName,
  artwork: r.artworkUrl600 || r.artworkUrl100 || null, feedUrl: r.feedUrl || "",
  genre: r.primaryGenreName || "", episodeCount: r.trackCount || null,
});
async function searchShows(term) {
  const res = await fetch(`${ITUNES}/search?media=podcast&entity=podcast&limit=20&term=${encodeURIComponent(term)}`);
  if (!res.ok) throw new Error("Search failed");
  return ((await res.json()).results || []).filter((r) => r.collectionId).map(mapShow);
}
async function fetchEpisodes(show, limit = 200) {
  const res = await fetch(`${ITUNES}/lookup?id=${show.id}&media=podcast&entity=podcastEpisode&limit=${limit}`);
  if (!res.ok) throw new Error("Couldn't load episodes");
  return ((await res.json()).results || []).filter((r) => r.wrapperType === "podcastEpisode" || r.kind === "podcast-episode").map((r) => ({
    id: String(r.trackId), showId: show.id, showTitle: show.title, artwork: show.artwork || r.artworkUrl600 || null,
    title: r.trackName, date: r.releaseDate || null, duration: r.trackTimeMillis ? Math.round(r.trackTimeMillis / 1000) : null,
    audioUrl: r.episodeUrl || null, description: stripHtml(r.description || r.shortDescription || ""),
  })).sort((a, b) => (b.date || "").localeCompare(a.date || ""));
}


// ---------- listens ----------
// Each episode keeps every listen: listens = [{ date, approx?, src: "pc" | "replay" | "manual", ts }].
// listenedAt always mirrors the most recent listen, so "has it been listened to" checks stay simple.
const listensOf = (e) => e.listens || (e.listenedAt ? [{ date: e.listenedAt, approx: !!e.approx, src: "old" }] : []);
const withListens = (e, listens) => {
  const L = [...listens].sort((a, b) => a.date.localeCompare(b.date));
  const last = L[L.length - 1];
  return { ...e, listens: L, listenedAt: last ? last.date : null, approx: last ? !!last.approx : false };
};
const migrateEpisodes = (eps) => { const n = {}; Object.values(eps || {}).forEach((e) => { n[e.id] = e.listens ? e : withListens(e, listensOf(e)); }); return n; };
const flatListens = (episodes) => Object.values(episodes).flatMap((e) => listensOf(e).map((l, i, all) => ({ ...l, ep: e, nth: i + 1, total: all.length })));
const ordinal = (n) => n + (["th", "st", "nd", "rd"][(n % 100 > 10 && n % 100 < 14) ? 0 : n % 10] || "th");

// ---------- Pocket Casts (unofficial API — the one its web player uses) ----------
// Can break without notice. If Pocket Casts refuses requests from this site, a relay
// (see RELAY.md) forwards them: <relay>/api/... -> api.pocketcasts.com, <relay>/podcast/... -> podcast-api.pocketcasts.com
const PC_HOSTS = { api: "https://api.pocketcasts.com", podcast: "https://podcast-api.pocketcasts.com" };
const RELAY_HELP = "https://github.com/meander7/earshot/blob/main/RELAY.md";
const pcArt = (uuid) => (uuid ? `https://static.pocketcasts.com/discover/images/webp/480/${uuid}.webp` : null);
const pcEpisodeLink = (uuid) => `https://pca.st/episode/${uuid}`;
const pcShowLink = (show) => show.pcUuid ? `https://pca.st/podcast/${show.pcUuid}` : /^\d+$/.test(show.id) ? `https://pca.st/itunes/${show.id}` : null;
const norm = (s) => (s || "").toLowerCase().replace(/[^a-z0-9]/g, "");

async function pcCall(relay, host, path, body, token) {
  const base = relay ? `${relay.replace(/\/+$/, "")}/${host}` : PC_HOSTS[host];
  let res;
  try {
    res = await fetch(base + path, {
      method: body ? "POST" : "GET",
      headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch (e) {
    const err = new Error("Pocket Casts didn't let this site connect directly."); err.blocked = true; throw err;
  }
  if (res.status === 401 || res.status === 403) { const err = new Error("Pocket Casts rejected the sign-in."); err.auth = true; throw err; }
  if (!res.ok) throw new Error(`Pocket Casts answered with an error (${res.status}).`);
  return res.json();
}

async function pcLogin(relay, email, password) {
  const r = await pcCall(relay, "api", "/user/login", { email, password, scope: "webplayer" });
  const token = r.token || r.accessToken;
  if (!token) throw new Error("Sign-in didn't return a token.");
  return token;
}

async function pcFetchAll(relay, token) {
  const call = (path, body) => pcCall(relay, "api", path, body, token);
  const [subs, history, upNext, inProgress] = await Promise.all([
    call("/user/podcast/list", { v: 1 }),
    call("/user/history", {}),
    call("/up_next/list", { version: 2, model: "webplayer", serverModified: 0, showPlayStatus: true }).catch(() => ({ episodes: [] })),
    call("/user/in_progress", {}).catch(() => ({ episodes: [] })),
  ]);
  return { subs: subs.podcasts || [], history: history.episodes || [], upNext: upNext.episodes || [], inProgress: inProgress.episodes || [] };
}

async function pcShowEpisodes(relay, show) {
  const r = await pcCall(relay, "podcast", `/podcast/full/${show.pcUuid}`);
  return ((r.podcast && r.podcast.episodes) || []).map((e) => ({
    id: "pc:" + e.uuid, pcUuid: e.uuid, showId: show.id, showTitle: show.title, artwork: show.artwork,
    title: e.title, date: e.published || null, duration: e.duration || null, description: "",
  })).sort((a, b) => (b.date || "").localeCompare(a.date || ""));
}

// Pure merge of a Pocket Casts snapshot into local data. Never deletes anything local.
function mergeSync({ shows, episodes, first, lastSync, subs, history, upNext, inProgress }) {
  const shows2 = shows.map((s) => ({ ...s }));
  const byPc = {};
  shows2.forEach((s) => { if (s.pcUuid) byPc[s.pcUuid] = s; });
  const subbed = new Set();
  subs.forEach((p) => {
    subbed.add(p.uuid);
    let s = byPc[p.uuid] || shows2.find((x) => !x.pcUuid && norm(x.title) === norm(p.title));
    if (s) {
      s.pcUuid = p.uuid; s.status = "following"; s.pcSynced = true;
      if (!s.artwork) s.artwork = pcArt(p.uuid);
    } else {
      s = { id: "pc:" + p.uuid, pcUuid: p.uuid, pcSynced: true, title: p.title, author: p.author || "", artwork: pcArt(p.uuid), feedUrl: "", genre: "", status: "following", addedAt: today(), notes: "" };
      shows2.push(s);
    }
    byPc[p.uuid] = s;
  });
  // unsubscribed in Pocket Casts since the last sync
  shows2.forEach((s) => { if (s.pcSynced && !subbed.has(s.pcUuid) && s.status === "following") { s.status = "dropped"; s.pcSynced = false; } });

  const eps = { ...episodes };
  const key = (show, title) => norm(show) + "|" + norm(title);
  const byKey = {};
  Object.values(eps).forEach((e) => { byKey[key(e.showTitle, e.title)] = e.id; });
  const toMeta = (e) => {
    const pu = e.podcastUuid || e.podcast;
    const s = byPc[pu];
    return {
      id: "pc:" + e.uuid, pcUuid: e.uuid, showId: s ? s.id : pu ? "pc:" + pu : null,
      showTitle: e.podcastTitle || (s && s.title) || "", artwork: (s && s.artwork) || pcArt(pu),
      title: e.title, date: e.published || null, duration: e.duration || null, playedUpTo: e.playedUpTo || 0,
    };
  };

  // Resolve each history item to a local episode id first.
  const ids = history.map((e) => { const m = toMeta(e); return eps[m.id] ? m.id : byKey[key(m.showTitle, m.title)] || m.id; });

  // Relisten detection. Pocket Casts keeps one history entry per episode, most recently played first,
  // with no dates. Playing an old episode again moves it to the front, so after a replay the list looks like
  // [things played since the last sync] + [everything else, still in its old order]. Walk back from the end
  // while the old order holds; whatever is left at the front was played since the last sync.
  const prevRank = ids.map((id) => (eps[id] && eps[id].pcRank != null ? eps[id].pcRank : null));
  let boundary = history.length;
  for (let i = history.length - 1; i >= 0; i--) {
    if (prevRank[i] == null) break;
    if (i + 1 < history.length && prevRank[i] >= prevRank[i + 1]) break;
    boundary = i;
  }

  let added = 0, relistens = 0;
  const stamp = Date.now();
  const inHistory = new Set(ids);
  history.forEach((e, i) => {
    const m = toMeta(e);
    const id = ids[i];
    const cur = eps[id];
    let next = { ...m, ...(cur || {}), id, pcUuid: m.pcUuid, playedUpTo: m.playedUpTo, duration: (cur && cur.duration) || m.duration,
      showId: (cur && cur.showId) || m.showId, artwork: (cur && cur.artwork) || m.artwork };
    const played = e.playingStatus === 3 || e.isPlayed === true;
    const prior = cur ? listensOf(cur) : [];
    if (played && !prior.length && !(cur && cur.unlistened)) {
      // Pocket Casts doesn't say *when* you listened. After the first sync, new listens get the sync date
      // (accurate if you open the app most days). On the very first sync, use the release date as a rough guess.
      next = withListens(next, [{ date: first ? (m.date || today()).slice(0, 10) : today(), approx: first, src: "pc", ts: stamp }]);
      added++;
    } else if (played && prior.length && !first) {
      const movedUp = i < boundary && prevRank[i] != null;
      const sawReplayStart = cur.pcStatus === 2 && cur.pcStatusWhileListened;
      const loggedSinceSync = prior.some((l) => (l.ts || 0) > (lastSync || 0)); // you already tapped "Listened again"
      if ((movedUp || sawReplayStart) && !loggedSinceSync) {
        next = withListens(next, [...prior, { date: today(), src: "replay", ts: stamp }]);
        relistens++;
      }
    }
    next.pcStatus = e.playingStatus;
    next.pcStatusWhileListened = listensOf(next).length > 0;
    next.pcRank = i;
    if (e.starred) next.fav = true;
    eps[id] = next;
    byKey[key(m.showTitle, m.title)] = id;
  });
  // ranks only mean something relative to the latest history list
  Object.keys(eps).forEach((id) => { if (eps[id].pcRank != null && !inHistory.has(id)) eps[id] = { ...eps[id], pcRank: null }; });

  const list = (arr) => arr.map((e) => { const m = toMeta(e); return { ...m, ...(eps[m.id] || {}), playedUpTo: m.playedUpTo || (eps[m.id] || {}).playedUpTo || 0 }; });
  return { shows: shows2, episodes: eps, upNext: list(upNext), inProgress: list(inProgress), added, relistens };
}

// ---------- export / import ----------
const csvCell = (v) => { const s = v == null ? "" : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
function listenedCSV(listens) {
  const rows = [["Show", "Episode", "Released", "Listened", "Date is estimated", "Listen #", "Minutes", "Favorite", "Notes"].join(",")];
  listens.forEach(({ ep: e, date, approx, nth }) => rows.push([e.showTitle, e.title, (e.date || "").slice(0, 10), date, approx ? "yes" : "", nth, e.duration ? Math.round(e.duration / 60) : "", e.fav ? "yes" : "", e.notes].map(csvCell).join(",")));
  return rows.join("\n");
}
const xmlEsc = (s) => String(s || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
function toOPML(shows) {
  return `<?xml version="1.0" encoding="UTF-8"?>\n<opml version="2.0"><head><title>Earshot subscriptions</title></head><body>\n` +
    shows.filter((s) => s.feedUrl).map((s) => `  <outline type="rss" text="${xmlEsc(s.title)}" title="${xmlEsc(s.title)}" xmlUrl="${xmlEsc(s.feedUrl)}" />`).join("\n") +
    `\n</body></opml>`;
}
function parseOPML(text) {
  const doc = new DOMParser().parseFromString(text, "text/xml");
  return [...doc.querySelectorAll("outline[xmlUrl]")].map((o) => ({ title: o.getAttribute("title") || o.getAttribute("text") || "", feedUrl: o.getAttribute("xmlUrl") }));
}
function download(name, text, type) {
  const blob = new Blob([text], { type });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// ---------- small components ----------
function Art({ item, size = 56, radius = 10 }) {
  const [err, setErr] = useState(false);
  const style = { width: size, height: size, borderRadius: radius, flexShrink: 0, objectFit: "cover", background: C.card2 };
  if (item.artwork && !err) return <img src={item.artwork} alt="" style={style} onError={() => setErr(true)} loading="lazy" />;
  const name = item.showTitle || item.title || "?";
  const hue = [...name].reduce((a, c) => a + c.charCodeAt(0), 0) % 360;
  return (
    <div style={{ ...style, background: `linear-gradient(140deg, hsl(${hue},40%,40%), hsl(${(hue + 50) % 360},45%,22%))`, display: "flex", alignItems: "center", justifyContent: "center", color: "#fff", fontWeight: 700, fontSize: size / 2.6 }}>
      {name.replace(/^the\s+/i, "")[0]?.toUpperCase()}
    </div>
  );
}

const btn = (bg = C.accent, fg = "#0d1a17") => ({ background: bg, color: fg, padding: "10px 16px", borderRadius: 12, fontWeight: 600, fontSize: 15 });
const ghost = { background: "transparent", color: C.dim, padding: "8px 10px", borderRadius: 10, fontSize: 14 };
const input = { width: "100%", background: C.card2, color: C.text, padding: "12px 14px", borderRadius: 12, fontSize: 16, outline: "none" };
const label = { fontSize: 12, color: C.dim, textTransform: "uppercase", letterSpacing: 1, margin: "14px 0 6px", display: "block" };
const chip = (on) => ({ ...btn(on ? C.accent : C.card, on ? "#0d1a17" : C.dim), padding: "6px 12px", fontSize: 13 });
const iconBtn = (bg = C.card2, fg = C.text) => ({ background: bg, color: fg, width: 38, height: 38, borderRadius: 19, fontSize: 15, display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 });

function Sheet({ onClose, children, title }) {
  return (
    <div onClick={onClose} style={{ position: "fixed", inset: 0, background: "rgba(3,8,10,.7)", zIndex: 50, display: "flex", alignItems: "flex-end", justifyContent: "center" }}>
      <div onClick={(e) => e.stopPropagation()} style={{ background: C.bg, width: "100%", maxWidth: 560, maxHeight: "92vh", overflowY: "auto", borderRadius: "20px 20px 0 0", padding: "16px 18px calc(24px + env(safe-area-inset-bottom))", borderTop: `1px solid ${C.line}` }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 8 }}>
          <h2 style={{ margin: 0, fontWeight: 700, fontSize: 20 }}>{title}</h2>
          <button onClick={onClose} style={{ ...ghost, fontSize: 22 }} aria-label="Close">✕</button>
        </div>
        {children}
      </div>
    </div>
  );
}

function Empty({ icon, text, sub }) {
  return (
    <div style={{ textAlign: "center", padding: "60px 20px", color: C.dim }}>
      <div style={{ fontSize: 44, marginBottom: 10 }}>{icon}</div>
      <div style={{ fontSize: 17, color: C.text, fontWeight: 600 }}>{text}</div>
      {sub && <div style={{ fontSize: 14, marginTop: 6 }}>{sub}</div>}
    </div>
  );
}

function EpisodeRow({ ep, stored, onOpen, actions, sub }) {
  const s = stored || {};
  const done = s.playedUpTo || 0;
  const left = ep.duration && done && !s.listenedAt ? ep.duration - done : null;
  return (
    <div style={{ background: C.card, borderRadius: 14, padding: 10, marginBottom: 8, display: "flex", gap: 12, alignItems: "center" }}>
      <div onClick={onOpen}><Art item={ep} size={48} radius={8} /></div>
      <div onClick={onOpen} style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontSize: 12, color: C.dim, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{ep.showTitle}</div>
        <div style={{ fontSize: 15, fontWeight: 600, lineHeight: 1.25, display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical", overflow: "hidden" }}>{ep.title}</div>
        <div style={{ fontSize: 12, color: C.dim, marginTop: 2 }}>
          {sub || [ep.date && fmtDate(ep.date), left ? `${fmtDur(left)} left` : fmtDur(ep.duration)].filter(Boolean).join(" · ")}
          {s.listenedAt && <span style={{ color: C.accent }}> · ✓ {listensOf(s).length > 1 ? `listened ${listensOf(s).length}×` : "listened"}</span>}
          {s.fav && <span style={{ color: C.heart }}> ♥</span>}
        </div>
        {left && <div style={{ height: 3, background: C.card2, borderRadius: 2, marginTop: 5, overflow: "hidden" }}><div style={{ width: `${(done / ep.duration) * 100}%`, height: "100%", background: C.accent }} /></div>}
      </div>
      {actions}
    </div>
  );
}

// ---------- views ----------
// ---------- views ----------
const ago = (ts) => { if (!ts) return "never"; const m = Math.round((Date.now() - ts) / 60000); return m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} hr ago` : `${Math.round(m / 1440)} days ago`; };
const openBtn = (uuid) => (
  <a href={pcEpisodeLink(uuid)} target="_blank" rel="noopener" onClick={(e) => e.stopPropagation()} aria-label="Open in Pocket Casts"
    style={{ ...iconBtn(C.pc, "#fff"), textDecoration: "none", fontSize: 14 }}>▶</a>
);

function SyncLine({ pc, syncing, onSync, syncError, onOpenPc }) {
  if (!pc.token) return null;
  return (
    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 12, color: syncError ? C.accent2 : C.dim, marginBottom: 10 }}>
      <span onClick={syncError ? onOpenPc : undefined}>{syncing ? "Syncing with Pocket Casts…" : syncError ? `Sync failed — tap for details` : `Synced with Pocket Casts ${ago(pc.lastSync)}`}</span>
      <button onClick={onSync} disabled={syncing} style={{ ...ghost, padding: "2px 6px", fontSize: 13, color: C.accent, opacity: syncing ? 0.4 : 1 }}>↻ Sync</button>
    </div>
  );
}

function UpNextView({ pc, lists, episodes, openEp, onOpenPc, syncLine }) {
  if (!pc.token) return (
    <div style={{ textAlign: "center", padding: "50px 20px", color: C.dim }}>
      <div style={{ fontSize: 44, marginBottom: 10 }}>🎧</div>
      <div style={{ fontSize: 17, color: C.text, fontWeight: 600 }}>Connect Pocket Casts</div>
      <div style={{ fontSize: 14, margin: "6px 0 18px", lineHeight: 1.4 }}>Your Up Next, in-progress episodes and listening history will show up here automatically.</div>
      <button onClick={onOpenPc} style={btn(C.pc, "#fff")}>Connect</button>
      <div style={{ fontSize: 13, marginTop: 18 }}>Or skip it and log listens by hand with ＋.</div>
    </div>
  );
  const row = (ep, showProgress) => (
    <EpisodeRow key={ep.id} ep={ep} stored={{ ...ep, ...(episodes[ep.id] || {}), playedUpTo: showProgress ? ep.playedUpTo : 0 }} onOpen={() => openEp(ep)} actions={openBtn(ep.pcUuid)} />
  );
  const inProg = lists.inProgress || [], up = (lists.upNext || []).filter((e) => !inProg.some((p) => p.id === e.id));
  return (
    <>
      {syncLine}
      {inProg.length > 0 && <>
        <div style={{ fontWeight: 700, fontSize: 16, margin: "4px 0 8px" }}>In progress</div>
        {inProg.map((e) => row(e, true))}
      </>}
      {up.length > 0 && <>
        <div style={{ fontWeight: 700, fontSize: 16, margin: "14px 0 8px" }}>Up Next in Pocket Casts</div>
        {up.map((e) => row(e, false))}
      </>}
      {!inProg.length && !up.length && <Empty icon="🎧" text="Nothing queued in Pocket Casts" sub="Add episodes to Up Next in Pocket Casts and they'll appear here after a sync." />}
    </>
  );
}

function PcSheet({ pc, relay, onClose, onConnect, onDisconnect, onSync, onRelay, syncing, syncError }) {
  const [email, setEmail] = useState(pc.email || "");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const [blocked, setBlocked] = useState(false);
  const [r, setR] = useState(relay || "");
  const [showRelay, setShowRelay] = useState(!!relay);
  const shownErr = err || (syncError && syncError.message);
  const isBlocked = blocked || (syncError && syncError.blocked);

  const connect = async () => {
    setBusy(true); setErr(null); setBlocked(false);
    onRelay(r.trim());
    try { await onConnect(email.trim(), password, r.trim()); setPassword(""); onClose(); }
    catch (e) { setErr(e.auth ? "That email and password didn't work. (Signed in with Google or Apple? Set a password in Pocket Casts first: Profile → Account.)" : e.message); setBlocked(!!e.blocked); if (e.blocked) setShowRelay(true); }
    setBusy(false);
  };

  return (
    <Sheet onClose={onClose} title="Pocket Casts">
      {pc.token ? (
        <>
          <div style={{ fontSize: 15 }}>Connected as <b>{pc.email}</b></div>
          <div style={{ fontSize: 13, color: C.dim, marginTop: 4 }}>Last synced {ago(pc.lastSync)}. Syncs automatically when you open the app.</div>
          <div style={{ display: "flex", gap: 8, marginTop: 14 }}>
            <button style={btn(C.pc, "#fff")} disabled={syncing} onClick={onSync}>{syncing ? "Syncing…" : "Sync now"}</button>
            <button style={{ ...ghost, color: C.accent2 }} onClick={() => { if (confirm("Disconnect Pocket Casts? Everything already synced stays.")) onDisconnect(); }}>Disconnect</button>
          </div>
        </>
      ) : (
        <>
          <div style={{ fontSize: 14, color: C.dim, lineHeight: 1.45 }}>
            Your password is sent to Pocket Casts once to get a sign-in token. Only the token is kept, on this phone.
          </div>
          <span style={label}>Email</span>
          <input style={input} type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} />
          <span style={label}>Password</span>
          <input style={input} type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} onKeyDown={(e) => e.key === "Enter" && connect()} />
          <button style={{ ...btn(C.pc, "#fff"), marginTop: 16, opacity: email && password && !busy ? 1 : 0.5 }} disabled={!email || !password || busy} onClick={connect}>{busy ? "Connecting…" : "Connect"}</button>
        </>
      )}

      {shownErr && (
        <div style={{ background: "rgba(242,158,109,.12)", color: C.accent2, borderRadius: 12, padding: 12, marginTop: 14, fontSize: 14, lineHeight: 1.45 }}>
          {shownErr}
          {isBlocked && <> Set up the free relay (about 2 minutes) and paste its address below. <a href={RELAY_HELP} target="_blank" rel="noopener" style={{ color: C.accent }}>Step-by-step instructions</a></>}
        </div>
      )}

      <div style={{ marginTop: 18 }}>
        <button style={{ ...ghost, padding: 0 }} onClick={() => setShowRelay(!showRelay)}>{showRelay ? "▾" : "▸"} Relay (advanced)</button>
        {showRelay && <>
          <div style={{ fontSize: 13, color: C.dim, margin: "6px 0", lineHeight: 1.4 }}>Only needed if Pocket Casts blocks direct connections. <a href={RELAY_HELP} target="_blank" rel="noopener" style={{ color: C.accent }}>How to set one up</a></div>
          <input style={input} placeholder="https://earshot-relay.yourname.workers.dev" value={r} onChange={(e) => setR(e.target.value)} onBlur={() => onRelay(r.trim())} />
        </>}
      </div>
      <div style={{ fontSize: 12, color: C.dim, marginTop: 18, lineHeight: 1.45 }}>
        This uses Pocket Casts' unofficial web-player connection, so it can stop working if they change it. Your synced history is kept either way.
      </div>
    </Sheet>
  );
}

function ShowsView({ shows, newCount, openShow }) {
  const [filter, setFilter] = useState("following");
  const counts = { following: 0, trying: 0, dropped: 0 };
  shows.forEach((s) => counts[s.status]++);
  const list = shows.filter((s) => s.status === filter).sort((a, b) => (newCount[b.id] || 0) - (newCount[a.id] || 0) || a.title.localeCompare(b.title));
  if (!shows.length) return <Empty icon="📻" text="No shows yet" sub="Connect Pocket Casts on the Up Next tab and your subscriptions show up here. Tap + to save shows to try." />;
  return (
    <>
      <div style={{ display: "flex", gap: 6, marginBottom: 14, overflowX: "auto" }}>
        {Object.keys(STATUS).map((k) => <button key={k} onClick={() => setFilter(k)} style={chip(filter === k)}>{STATUS[k]}{counts[k] ? ` · ${counts[k]}` : ""}</button>)}
      </div>
      {!list.length && <div style={{ color: C.dim, padding: 20, textAlign: "center" }}>Nothing here.</div>}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(100px, 1fr))", gap: 14 }}>
        {list.map((s) => (
          <div key={s.id} onClick={() => openShow(s)} style={{ position: "relative", cursor: "pointer" }}>
            <div style={{ position: "relative", width: "100%", paddingTop: "100%" }}>
              <div style={{ position: "absolute", inset: 0 }}><ArtFill item={s} /></div>
            </div>
            {newCount[s.id] > 0 && <div style={{ position: "absolute", top: -6, right: -6, background: C.accent2, color: "#1a0e05", borderRadius: 12, minWidth: 24, height: 24, fontSize: 12, fontWeight: 700, display: "flex", alignItems: "center", justifyContent: "center", padding: "0 6px" }}>{newCount[s.id]}</div>}
            <div style={{ fontSize: 13, marginTop: 6, lineHeight: 1.2, display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical", overflow: "hidden" }}>{s.title}</div>
          </div>
        ))}
      </div>
    </>
  );
}
function ArtFill({ item }) {
  const [err, setErr] = useState(false);
  if (item.artwork && !err) return <img src={item.artwork} alt="" onError={() => setErr(true)} loading="lazy" style={{ width: "100%", height: "100%", objectFit: "cover", borderRadius: 12, background: C.card2 }} />;
  const hue = [...(item.title || "?")].reduce((a, c) => a + c.charCodeAt(0), 0) % 360;
  return (
    <div style={{ width: "100%", height: "100%", borderRadius: 12, background: `linear-gradient(140deg, hsl(${hue},40%,40%), hsl(${(hue + 50) % 360},45%,22%))`, display: "flex", alignItems: "center", justifyContent: "center", padding: 8, textAlign: "center", color: "#fff", fontWeight: 700, fontSize: 14 }}>
      {item.title}
    </div>
  );
}

function ListenedView({ listens, openEp }) {
  const [favOnly, setFavOnly] = useState(false);
  if (!listens.length) return <Empty icon="✓" text="Nothing listened yet" sub="Episodes you finish in Pocket Casts land here after a sync. You can also log listens with +." />;
  const list = favOnly ? listens.filter((l) => l.ep.fav) : listens;
  const groups = {};
  list.forEach((l) => { const k = (l.date || "").slice(0, 7) || "Undated"; (groups[k] = groups[k] || []).push(l); });
  return (
    <>
      <div style={{ display: "flex", justifyContent: "flex-end", marginBottom: 4 }}>
        <button onClick={() => setFavOnly(!favOnly)} style={{ ...ghost, color: favOnly ? C.heart : C.dim }}>♥ Favorites only</button>
      </div>
      {Object.keys(groups).sort((a, b) => b.localeCompare(a)).map((k) => {
        const secs = groups[k].reduce((a, l) => a + (l.ep.duration || 0), 0);
        return (
          <div key={k} style={{ marginBottom: 16 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", margin: "4px 0 8px" }}>
              <div style={{ fontWeight: 700, fontSize: 17 }}>{k === "Undated" ? k : `${MONTHS_LONG[+k.slice(5) - 1]} ${k.slice(0, 4)}`}</div>
              <div style={{ fontSize: 13, color: C.dim }}>{groups[k].length} listen{groups[k].length === 1 ? "" : "s"}{secs ? ` · ${fmtDur(secs)}` : ""}</div>
            </div>
            {groups[k].map((l) => (
              <EpisodeRow key={l.ep.id + l.nth} ep={l.ep} stored={{ fav: l.ep.fav }} onOpen={() => openEp(l.ep)}
                sub={<>{(l.approx ? "≈ " : "") + fmtDate(l.date)}{l.ep.duration ? ` · ${fmtDur(l.ep.duration)}` : ""}{l.nth > 1 && <span style={{ color: C.accent2 }}> · 🔁 {ordinal(l.nth)} listen</span>}</>} />
            ))}
          </div>
        );
      })}
    </>
  );
}

function StatsView({ shows, episodes, settings, setSettings, onImportOPML, onRestore, importing, pc, onOpenPc }) {
  const year = new Date().getFullYear();
  const [y, setY] = useState(year);
  const fileRef = useRef(null);
  const listens = flatListens(episodes).sort((a, b) => b.date.localeCompare(a.date));
  const years = [...new Set([year, ...listens.map((l) => +l.date.slice(0, 4))])].sort((a, b) => b - a);
  const inYear = listens.filter((l) => l.date.startsWith(String(y))).map((l) => ({ ...l.ep, nth: l.nth, listenDate: l.date }));
  const relistenCount = inYear.filter((e) => e.nth > 1).length;
  const secs = inYear.reduce((a, e) => a + (e.duration || 0), 0);
  const hours = secs / 3600;
  const months = Array(12).fill(0); inYear.forEach((e) => (months[+e.listenDate.slice(5, 7) - 1] += (e.duration || 0) / 3600));
  const maxM = Math.max(0.1, ...months);
  const byShow = {}; inYear.forEach((e) => { const k = e.showTitle || "Other"; byShow[k] = byShow[k] || { n: 0, s: 0, art: e }; byShow[k].n++; byShow[k].s += e.duration || 0; });
  const top = Object.entries(byShow).sort((a, b) => b[1].s - a[1].s || b[1].n - a[1].n).slice(0, 5);
  const favs = new Set(inYear.filter((e) => e.fav).map((e) => e.id)).size;
  const goal = settings.goals?.[y] || 0;

  const tile = (n, l) => (
    <div style={{ background: C.card, borderRadius: 14, padding: "12px 10px", textAlign: "center", flex: 1 }}>
      <div style={{ fontSize: 24, fontWeight: 700, color: C.accent }}>{n}</div>
      <div style={{ fontSize: 12, color: C.dim, marginTop: 2 }}>{l}</div>
    </div>
  );

  const handleFile = async (e) => {
    const f = e.target.files[0]; e.target.value = "";
    if (!f) return;
    const text = await f.text();
    try {
      if (/^\s*[{[]/.test(text)) {
        const data = JSON.parse(text);
        if (!Array.isArray(data.shows) || !data.episodes) throw new Error("Not an Earshot backup");
        if (confirm(`Replace everything with this backup (${data.shows.length} shows)?`)) onRestore(data);
      } else {
        const feeds = parseOPML(text);
        if (!feeds.length) return alert("No podcasts found in that file.");
        onImportOPML(feeds);
      }
    } catch (err) { alert("Couldn't import: " + err.message); }
  };

  return (
    <>
      <div style={{ display: "flex", gap: 6, overflowX: "auto", marginBottom: 14 }}>
        {years.map((yy) => <button key={yy} onClick={() => setY(yy)} style={chip(yy === y)}>{yy}</button>)}
      </div>

      <div style={{ background: C.card, borderRadius: 16, padding: 16, marginBottom: 12 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <div style={{ fontWeight: 700, fontSize: 16 }}>{y} listening goal</div>
          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <input type="number" inputMode="numeric" value={goal || ""} placeholder="Set"
              onChange={(e) => setSettings({ ...settings, goals: { ...(settings.goals || {}), [y]: parseInt(e.target.value, 10) || 0 } })}
              style={{ ...input, width: 70, padding: "6px 8px", textAlign: "center" }} />
            <span style={{ color: C.dim, fontSize: 13 }}>hrs</span>
          </div>
        </div>
        {goal > 0 && (
          <>
            <div style={{ height: 10, background: C.card2, borderRadius: 5, marginTop: 12, overflow: "hidden" }}>
              <div style={{ width: `${Math.min(100, (hours / goal) * 100)}%`, height: "100%", background: `linear-gradient(90deg, ${C.accent2}, ${C.accent})` }} />
            </div>
            <div style={{ fontSize: 13, color: C.dim, marginTop: 6 }}>{hours.toFixed(1)} of {goal} hours{hours >= goal ? " — goal met! 🎉" : ""}</div>
          </>
        )}
      </div>

      <div style={{ display: "flex", gap: 8, marginBottom: 12 }}>
        {tile(inYear.length, relistenCount ? `listens · ${relistenCount} 🔁` : "listens")}
        {tile(hours >= 10 ? Math.round(hours) : hours.toFixed(1), "hours")}
        {tile(favs, "favorites")}
      </div>

      <div style={{ background: C.card, borderRadius: 16, padding: 16, marginBottom: 12 }}>
        <div style={{ fontSize: 13, color: C.dim, marginBottom: 10 }}>Hours per month</div>
        <div style={{ display: "flex", alignItems: "flex-end", gap: 4, height: 110 }}>
          {months.map((n, i) => (
            <div key={i} style={{ flex: 1, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "flex-end", height: "100%" }}>
              {n > 0 && <div style={{ fontSize: 10, color: C.text, marginBottom: 2 }}>{n >= 10 ? Math.round(n) : n.toFixed(1)}</div>}
              <div style={{ width: "100%", height: `${(n / maxM) * 78}%`, minHeight: n ? 4 : 1, background: n ? C.accent : C.line, borderRadius: 3 }} />
              <div style={{ fontSize: 10, color: C.dim, marginTop: 4 }}>{MONTHS[i][0]}</div>
            </div>
          ))}
        </div>
      </div>

      {top.length > 0 && (
        <div style={{ background: C.card, borderRadius: 16, padding: 16, marginBottom: 12 }}>
          <div style={{ fontSize: 13, color: C.dim, marginBottom: 10 }}>Most listened</div>
          {top.map(([name, v], i) => (
            <div key={name} style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 8 }}>
              <div style={{ width: 16, color: C.dim, fontSize: 13 }}>{i + 1}</div>
              <Art item={v.art} size={36} radius={6} />
              <div style={{ flex: 1, minWidth: 0, fontSize: 14, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{name}</div>
              <div style={{ fontSize: 12, color: C.dim }}>{v.n} ep{v.n === 1 ? "" : "s"}{v.s ? ` · ${fmtDur(v.s)}` : ""}</div>
            </div>
          ))}
        </div>
      )}

      <div onClick={onOpenPc} style={{ background: C.card, borderRadius: 16, padding: 16, marginBottom: 12, display: "flex", alignItems: "center", gap: 12, cursor: "pointer" }}>
        <div style={{ width: 36, height: 36, borderRadius: 18, background: C.pc, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 16 }}>🎧</div>
        <div style={{ flex: 1 }}>
          <div style={{ fontWeight: 600 }}>Pocket Casts</div>
          <div style={{ fontSize: 13, color: C.dim }}>{pc.token ? `Connected · synced ${ago(pc.lastSync)}` : "Not connected"}</div>
        </div>
        <div style={{ color: C.dim }}>›</div>
      </div>

      <div style={{ background: C.card, borderRadius: 16, padding: 16, marginBottom: 12 }}>
        <div style={{ fontSize: 13, color: C.dim, marginBottom: 10 }}>Your data (stored only on this phone)</div>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
          <button style={btn(C.card2, C.text)} onClick={() => download(`earshot-listened-${today()}.csv`, listenedCSV(listens), "text/csv")}>Export listened</button>
          <button style={btn(C.card2, C.text)} onClick={() => download(`earshot-subscriptions.opml`, toOPML(shows.filter((s) => s.status === "following")), "text/xml")}>Export shows</button>
          <button style={btn(C.card2, C.text)} onClick={() => download(`earshot-backup-${today()}.json`, JSON.stringify({ shows, episodes, settings }), "application/json")}>Backup</button>
          <button style={btn(C.card2, C.text)} disabled={importing} onClick={() => fileRef.current.click()}>{importing || "Import…"}</button>
        </div>
        <div style={{ fontSize: 12, color: C.dim, marginTop: 10, lineHeight: 1.4 }}>
          Import takes an OPML subscriptions file from any podcast app, or an Earshot backup.
        </div>
        <input ref={fileRef} type="file" accept=".opml,.xml,.json,text/xml,application/json" onChange={handleFile} style={{ display: "none" }} />
      </div>
    </>
  );
}

// ---------- sheets ----------
function AddSheet({ onClose, shows, onAddShow, openShow, onLogManual }) {
  const [q, setQ] = useState("");
  const [results, setResults] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [manual, setManual] = useState(false);
  const [m, setM] = useState({ show: "", title: "", minutes: "", date: today() });

  useEffect(() => {
    if (q.trim().length < 2) return;
    const t = setTimeout(async () => {
      setLoading(true); setError(null);
      try { setResults(await searchShows(q)); } catch (e) { setError("Search didn't work — check your connection."); }
      setLoading(false);
    }, 400);
    return () => clearTimeout(t);
  }, [q]);

  const have = (r) => shows.find((s) => s.id === r.id);

  if (manual) return (
    <Sheet onClose={onClose} title="Log a listen">
      <div style={{ fontSize: 13, color: C.dim }}>For anything not in the directory — a Patreon feed, a talk, a radio show.</div>
      <span style={label}>Show</span><input style={input} value={m.show} onChange={(e) => setM({ ...m, show: e.target.value })} list="showlist" autoFocus />
      <datalist id="showlist">{shows.map((s) => <option key={s.id} value={s.title} />)}</datalist>
      <span style={label}>Episode</span><input style={input} value={m.title} onChange={(e) => setM({ ...m, title: e.target.value })} />
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
        <div><span style={label}>Minutes</span><input style={input} type="number" inputMode="numeric" value={m.minutes} onChange={(e) => setM({ ...m, minutes: e.target.value })} /></div>
        <div><span style={label}>Listened</span><input style={input} type="date" value={m.date} onChange={(e) => setM({ ...m, date: e.target.value })} /></div>
      </div>
      <div style={{ display: "flex", gap: 8, marginTop: 16 }}>
        <button disabled={!m.title.trim()} style={{ ...btn(), opacity: m.title.trim() ? 1 : 0.4 }} onClick={() => {
          const show = shows.find((s) => s.title.toLowerCase() === m.show.trim().toLowerCase());
          onLogManual({ id: uid("e"), showId: show?.id || null, showTitle: show?.title || m.show.trim(), artwork: show?.artwork || null, title: m.title.trim(), duration: (parseInt(m.minutes, 10) || 0) * 60 || null, listenDate: m.date || today(), date: null, audioUrl: null, description: "" });
          onClose();
        }}>Log it</button>
        <button style={ghost} onClick={() => setManual(false)}>Back</button>
      </div>
    </Sheet>
  );

  return (
    <Sheet onClose={onClose} title="Find a podcast">
      <div style={{ fontSize: 13, color: C.dim, marginBottom: 10 }}>Save shows to try later. To subscribe, open it in Pocket Casts.</div>
      <input style={input} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Show name or host" autoFocus />
      {loading && <div style={{ color: C.dim, padding: 16 }}>Searching…</div>}
      {error && <div style={{ color: C.accent2, padding: "12px 0" }}>{error}</div>}
      <div style={{ marginTop: 12 }}>
        {results.map((r) => {
          const h = have(r);
          return (
            <div key={r.id} style={{ display: "flex", gap: 12, alignItems: "center", padding: "8px 0", borderBottom: `1px solid ${C.line}` }}>
              <div onClick={() => openShow(h || r)}><Art item={r} size={50} /></div>
              <div onClick={() => openShow(h || r)} style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 15, fontWeight: 600, lineHeight: 1.2 }}>{r.title}</div>
                <div style={{ color: C.dim, fontSize: 13, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{r.author}{r.genre ? ` · ${r.genre}` : ""}</div>
              </div>
              {h ? <span style={{ color: C.accent, fontSize: 13, padding: "0 4px" }}>✓ {STATUS[h.status]}</span> : (
                <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                  <button onClick={() => onAddShow(r, "trying")} style={{ ...btn(), padding: "5px 10px", fontSize: 13 }}>Try later</button>
                  <a href={pcShowLink(r)} target="_blank" rel="noopener" style={{ ...btn(C.card2, C.pc), padding: "4px 10px", fontSize: 12, textDecoration: "none", textAlign: "center" }}>Pocket Casts ↗</a>
                </div>
              )}
            </div>
          );
        })}
      </div>
      <button style={{ ...ghost, marginTop: 10 }} onClick={() => setManual(true)}>Log a listen by hand →</button>
    </Sheet>
  );
}


function ShowSheet({ show, saved, episodes, relay, onClose, onSaveShow, onRemoveShow, onAddShow, markListened, openEp }) {
  const [eps, setEps] = useState(null);
  const [err, setErr] = useState(null);
  const [hideDone, setHideDone] = useState(false);
  const [limit, setLimit] = useState(30);
  const [notes, setNotes] = useState(saved?.notes || "");
  const src = saved || show;

  useEffect(() => {
    const load = src.pcUuid ? pcShowEpisodes(relay, src) : /^\d+$/.test(src.id) ? fetchEpisodes(src) : Promise.resolve([]);
    load.then(setEps).catch(() => { setEps([]); setErr("Couldn't load the episode list — showing what you've logged."); });
  }, [show.id]);

  const logged = Object.values(episodes).filter((e) => e.showId === show.id || (src.pcUuid && e.showId === "pc:" + src.pcUuid));
  const listenedCount = logged.filter((e) => e.listenedAt).length;
  const fetched = eps || [];
  const fetchedKeys = new Set(fetched.map((e) => norm(e.title)));
  const extra = logged.filter((e) => !fetchedKeys.has(norm(e.title))); // manual logs + older eps beyond the fetched window
  const stateOf = (ep) => episodes[ep.id] || logged.find((l) => norm(l.title) === norm(ep.title)) || {};
  const all = [...fetched, ...extra].filter((e) => !(hideDone && stateOf(e).listenedAt));
  const link = pcShowLink(src);

  return (
    <Sheet onClose={() => { if (saved && notes !== (saved.notes || "")) onSaveShow({ ...saved, notes }); onClose(); }} title="">
      <div style={{ display: "flex", gap: 14, alignItems: "flex-start", marginTop: -20 }}>
        <Art item={src} size={96} radius={14} />
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 20, fontWeight: 700, lineHeight: 1.2 }}>{src.title}</div>
          <div style={{ color: C.dim, fontSize: 14, marginTop: 4 }}>{src.author}</div>
          {listenedCount > 0 && <div style={{ color: C.accent, fontSize: 13, marginTop: 4 }}>{listenedCount} episode{listenedCount === 1 ? "" : "s"} listened</div>}
          {link && <a href={link} target="_blank" rel="noopener" style={{ display: "inline-block", marginTop: 8, color: C.pc, fontSize: 13, textDecoration: "none", fontWeight: 600 }}>Open in Pocket Casts ↗</a>}
        </div>
      </div>

      <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 14 }}>
        {Object.keys(STATUS).map((k) => (
          <button key={k} onClick={() => saved ? onSaveShow({ ...saved, status: k }) : onAddShow(show, k)} style={chip(saved?.status === k)}>{STATUS[k]}</button>
        ))}
      </div>
      {saved?.pcSynced && <div style={{ fontSize: 12, color: C.dim, marginTop: 6 }}>Subscribed in Pocket Casts — unsubscribe there and it moves to Dropped on the next sync.</div>}

      {saved && <>
        <span style={label}>Notes</span>
        <textarea style={{ ...input, minHeight: 56, resize: "vertical", fontSize: 15 }} value={notes} placeholder="Who recommended it, favorite eps, why you dropped it…" onChange={(e) => setNotes(e.target.value)} />
      </>}

      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", margin: "18px 0 8px" }}>
        <div style={{ fontWeight: 700, fontSize: 16 }}>Episodes</div>
        {all.length > 0 && <button onClick={() => setHideDone(!hideDone)} style={{ ...ghost, fontSize: 13, color: hideDone ? C.accent : C.dim }}>Hide listened</button>}
      </div>
      {!eps && <div style={{ color: C.dim, padding: 12 }}>Loading episodes…</div>}
      {err && <div style={{ color: C.dim, fontSize: 13, padding: "0 0 8px" }}>{err}</div>}
      {eps && !all.length && <div style={{ color: C.dim, padding: 12 }}>No episodes to show.</div>}
      {all.slice(0, limit).map((ep) => {
        const st = stateOf(ep);
        return (
          <EpisodeRow key={ep.id} ep={{ ...ep, showTitle: "" }} stored={st} onOpen={() => openEp({ ...ep, showTitle: src.title, ...st })} actions={
            <div style={{ display: "flex", gap: 6 }}>
              {!st.listenedAt && <button onClick={() => markListened({ ...ep, showTitle: src.title, artwork: src.artwork })} style={iconBtn(C.card2, C.accent)} aria-label="Mark listened">✓</button>}
              {ep.pcUuid && openBtn(ep.pcUuid)}
            </div>} />
        );
      })}
      {all.length > limit && <button onClick={() => setLimit(limit + 50)} style={{ ...btn(C.card, C.text), width: "100%", marginTop: 4 }}>Show more ({all.length - limit})</button>}

      {saved && <button style={{ ...ghost, color: C.accent2, marginTop: 16 }} onClick={() => { if (confirm(`Remove ${src.title}? Your listened history stays.`)) { onRemoveShow(show.id); onClose(); } }}>Remove show</button>}
    </Sheet>
  );
}

function EpisodeSheet({ ep, stored, onClose, onSave, onDelete, markListened, setListens }) {
  const st = stored || {};
  const [notes, setNotes] = useState(st.notes || "");
  const [more, setMore] = useState(false);
  const close = () => { if (notes !== (st.notes || "")) onSave(ep, { notes }); onClose(); };
  const progress = st.playedUpTo || ep.playedUpTo;
  return (
    <Sheet onClose={close} title="">
      <div style={{ display: "flex", gap: 14, marginTop: -20 }}>
        <Art item={ep} size={84} radius={12} />
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 13, color: C.dim }}>{ep.showTitle}</div>
          <div style={{ fontSize: 18, fontWeight: 700, lineHeight: 1.25, marginTop: 2 }}>{ep.title}</div>
          <div style={{ fontSize: 13, color: C.dim, marginTop: 4 }}>{[ep.date && fmtDate(ep.date), fmtDur(ep.duration), progress && !st.listenedAt ? `at ${fmtClock(progress)}` : ""].filter(Boolean).join(" · ")}</div>
        </div>
      </div>

      <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 16 }}>
        {ep.pcUuid && <a href={pcEpisodeLink(ep.pcUuid)} target="_blank" rel="noopener" style={{ ...btn(C.pc, "#fff"), textDecoration: "none" }}>▶ Open in Pocket Casts</a>}
        {!st.listenedAt
          ? <button style={btn(C.card2, C.text)} onClick={() => markListened(ep)}>Mark listened</button>
          : <button style={btn(C.card2, C.text)} onClick={() => markListened(ep)}>🔁 Listened again</button>}
        <button style={{ ...btn(C.card2, st.fav ? C.heart : C.dim), fontSize: 17 }} onClick={() => onSave(ep, { fav: !st.fav })} aria-label="Favorite">{st.fav ? "♥" : "♡"}</button>
      </div>

      {st.listenedAt && (() => {
        const L = listensOf(st);
        const change = (i, fields) => setListens(ep, L.map((l, j) => (j === i ? { ...l, ...fields } : l)));
        return <>
          <span style={label}>{L.length > 1 ? `Listened ${L.length} times` : "Listened on"}</span>
          {L.map((l, i) => (
            <div key={i} style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 6 }}>
              <input type="date" style={{ ...input, width: 170, padding: "8px 10px", fontSize: 15 }} value={l.date} onChange={(e) => e.target.value && change(i, { date: e.target.value, approx: false })} />
              <span style={{ fontSize: 12, color: C.dim, flex: 1 }}>{l.approx ? "estimated" : l.src === "replay" ? "relisten found by sync" : ""}</span>
              <button style={{ ...ghost, padding: "4px 8px" }} aria-label="Remove this listen" onClick={() => setListens(ep, L.filter((_, j) => j !== i))}>✕</button>
            </div>
          ))}
          {L.some((l) => l.approx) && <div style={{ fontSize: 12, color: C.dim, marginTop: 2 }}>Pocket Casts doesn't share when you listened, so your first sync guessed the release date. Fix it here if you remember.</div>}
        </>;
      })()}
      <span style={label}>Notes</span>
      <textarea style={{ ...input, minHeight: 80, resize: "vertical", fontSize: 15 }} value={notes} placeholder="Takeaways, a quote, something to look up…" onChange={(e) => setNotes(e.target.value)} />

      {ep.description && (
        <>
          <span style={label}>About this episode</span>
          <div style={{ fontSize: 14, color: C.dim, lineHeight: 1.5, whiteSpace: "pre-wrap", maxHeight: more ? "none" : 110, overflow: "hidden" }}>{ep.description}</div>
          {ep.description.length > 280 && <button style={{ ...ghost, padding: "4px 0" }} onClick={() => setMore(!more)}>{more ? "Less" : "More"}</button>}
        </>
      )}
      {stored && <div style={{ marginTop: 14 }}><button style={{ ...ghost, color: C.accent2, padding: 0 }} onClick={() => { if (confirm("Forget this episode? (A later sync may bring it back if it's in your Pocket Casts history.)")) { onDelete(ep.id); onClose(); } }}>Forget episode</button></div>}
    </Sheet>
  );
}

// ---------- app ----------
const TABS = [
  { id: "upnext", label: "Up Next", icon: "🎧" },
  { id: "shows", label: "Shows", icon: "📻" },
  { id: "listened", label: "Listened", icon: "✓" },
  { id: "stats", label: "Year", icon: "✦" },
];
const TITLES = { upnext: "Up Next", shows: "Shows", listened: "Listened", stats: "Your year" };
const LISTS_KEY = "earshot:pc-lists-v1";

function App() {
  const [shows, setShows] = useState(() => load(SHOWS_KEY, []));
  const [episodes, setEpisodes] = useState(() => migrateEpisodes(load(EPS_KEY, {})));
  const [settings, setSettings] = useState(() => load(SETTINGS_KEY, { goals: {}, pc: {}, relay: "" }));
  const [lists, setLists] = useState(() => load(LISTS_KEY, { upNext: [], inProgress: [] }));
  const [tab, setTab] = useState("upnext");
  const [adding, setAdding] = useState(false);
  const [openShow, setOpenShow] = useState(null);
  const [openEpisode, setOpenEpisode] = useState(null);
  const [pcOpen, setPcOpen] = useState(false);
  const [toast, setToast] = useState(null);
  const [importing, setImporting] = useState(null);
  const [syncing, setSyncing] = useState(false);
  const [syncError, setSyncError] = useState(null);
  const pc = settings.pc || {};

  const ref = useRef({}); ref.current = { shows, episodes, settings };

  useEffect(() => save(SHOWS_KEY, shows), [shows]);
  useEffect(() => save(EPS_KEY, episodes), [episodes]);
  useEffect(() => save(SETTINGS_KEY, settings), [settings]);
  useEffect(() => save(LISTS_KEY, lists), [lists]);
  useEffect(() => { if (!toast) return; const t = setTimeout(() => setToast(null), 2800); return () => clearTimeout(t); }, [toast]);
  useEffect(() => { navigator.storage?.persist?.(); }, []);

  // ---- episode store ----
  const meta = (ep) => ({ id: ep.id, pcUuid: ep.pcUuid || null, showId: ep.showId || null, showTitle: ep.showTitle || "", artwork: ep.artwork || null, title: ep.title, date: ep.date || null, duration: ep.duration || null, description: (ep.description || "").slice(0, 2000) });
  const upsert = (ep, fields) => setEpisodes((all) => ({ ...all, [ep.id]: { ...meta(ep), ...(all[ep.id] || {}), ...fields } }));
  const forget = (id) => setEpisodes((all) => { const n = { ...all }; delete n[id]; return n; });
  const setListens = (ep, listens) => setEpisodes((all) => {
    const cur = { ...meta(ep), ...(all[ep.id] || {}) };
    return { ...all, [ep.id]: { ...withListens(cur, listens), unlistened: listens.length === 0 } };
  });
  const addListen = (ep, date = today()) => setEpisodes((all) => {
    const cur = { ...meta(ep), ...(all[ep.id] || {}) };
    return { ...all, [ep.id]: { ...withListens(cur, [...listensOf(cur), { date, src: "manual", ts: Date.now() }]), unlistened: false } };
  });
  const markListened = (ep) => {
    const again = listensOf(ref.current.episodes[ep.id] || {}).length > 0;
    addListen(ep); setToast(again ? "Relisten logged 🔁" : "Marked listened ✓");
  };

  // ---- shows ----
  const addShow = (r, status) => {
    setShows((ss) => ss.some((s) => s.id === r.id) ? ss.map((s) => (s.id === r.id ? { ...s, status } : s)) : [...ss, { ...r, status, addedAt: today(), notes: "" }]);
    setToast(`Saved to ${STATUS[status]}`);
  };
  const saveShow = (s) => setShows((ss) => ss.map((x) => (x.id === s.id ? s : x)));
  const removeShow = (id) => setShows((ss) => ss.filter((s) => s.id !== id));

  // ---- Pocket Casts sync ----
  const sync = async (silent = false, tokenOverride, relayOverride) => {
    const st = ref.current.settings;
    const token = tokenOverride || st.pc?.token;
    if (!token) return;
    setSyncing(true); setSyncError(null);
    try {
      const snap = await pcFetchAll(relayOverride ?? st.relay, token);
      const cur = ref.current;
      const res = mergeSync({ shows: cur.shows, episodes: cur.episodes, first: !st.pc?.lastSync, lastSync: st.pc?.lastSync || 0, ...snap });
      setShows(res.shows); setEpisodes(res.episodes); setLists({ upNext: res.upNext, inProgress: res.inProgress });
      setSettings((s) => ({ ...s, pc: { ...s.pc, lastSync: Date.now() } }));
            const bits = [res.added && `${res.added} new listen${res.added === 1 ? "" : "s"}`, res.relistens && `${res.relistens} relisten${res.relistens === 1 ? "" : "s"} 🔁`].filter(Boolean);
      if (!silent || bits.length) setToast(bits.length ? `Synced · ${bits.join(", ")}` : "Synced · nothing new");
    } catch (e) {
      if (e.auth) { setSettings((s) => ({ ...s, pc: { ...s.pc, token: null } })); setToast("Pocket Casts signed you out — reconnect"); }
      setSyncError(e);
    }
    setSyncing(false);
  };
  const connect = async (email, password, relay) => {
    const token = await pcLogin(relay, email, password);
    setSettings((s) => ({ ...s, relay, pc: { email, token, lastSync: s.pc?.email === email ? s.pc.lastSync : null } }));
    await sync(false, token, relay);
  };
  useEffect(() => { if (pc.token && Date.now() - (pc.lastSync || 0) > 20 * 60e3) sync(true); }, []);
  useEffect(() => {
    const onVis = () => { const p = ref.current.settings.pc || {}; if (document.visibilityState === "visible" && p.token && Date.now() - (p.lastSync || 0) > 20 * 60e3) sync(true); };
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, []);

  const listens = useMemo(() => flatListens(episodes).sort((a, b) => b.date.localeCompare(a.date) || (b.ts || 0) - (a.ts || 0)), [episodes]);

  // ---- OPML import (for shows not in Pocket Casts, or other apps) ----
  const importOPML = async (feeds) => {
    const known = new Set(shows.map((s) => norm(s.title)));
    const todo = feeds.filter((f) => !known.has(norm(f.title)));
    const added = [];
    for (let i = 0; i < todo.length; i++) {
      const f = todo[i];
      setImporting(`Importing ${i + 1}/${todo.length}…`);
      let match = null;
      try { const res = await searchShows(f.title); match = res.find((r) => r.feedUrl === f.feedUrl) || res.find((r) => norm(r.title) === norm(f.title)) || null; } catch (e) {}
      const s = match || { id: uid("s"), title: f.title, author: "", artwork: null, feedUrl: f.feedUrl, genre: "" };
      if (!added.some((x) => x.id === s.id)) added.push({ ...s, status: "following", addedAt: today(), notes: "" });
    }
    setShows((ss) => [...ss, ...added]);
    setImporting(null);
    setToast(`Imported ${added.length} show${added.length === 1 ? "" : "s"}${feeds.length - todo.length ? ` (${feeds.length - todo.length} already here)` : ""}`);
  };

  const yr = String(new Date().getFullYear());
  const hrs = listens.filter((l) => l.date.startsWith(yr)).reduce((a, l) => a + (l.ep.duration || 0), 0) / 3600;
  const syncLine = <SyncLine pc={pc} syncing={syncing} onSync={() => sync(false)} syncError={syncError} onOpenPc={() => setPcOpen(true)} />;
  const upCount = (lists.inProgress || []).length + (lists.upNext || []).filter((e) => !(lists.inProgress || []).some((p) => p.id === e.id)).length;

  return (
    <div style={{ minHeight: "100vh", background: C.bg, color: C.text, fontFamily: "system-ui, -apple-system, Roboto, sans-serif" }}>
      <header style={{ padding: "calc(18px + env(safe-area-inset-top)) 20px 10px", maxWidth: 560, margin: "0 auto" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline" }}>
          <h1 style={{ margin: 0, fontWeight: 800, fontSize: 28, letterSpacing: -0.5 }}>{TITLES[tab]}</h1>
          <span style={{ color: C.dim, fontSize: 13 }}>{hrs >= 10 ? Math.round(hrs) : hrs.toFixed(1)} hrs in {yr}</span>
        </div>
      </header>

      <main style={{ padding: "6px 16px calc(110px + env(safe-area-inset-bottom))", maxWidth: 560, margin: "0 auto" }}>
        {tab === "upnext" && <UpNextView pc={pc} lists={lists} episodes={episodes} openEp={setOpenEpisode} onOpenPc={() => setPcOpen(true)} syncLine={syncLine} />}
        {tab === "shows" && <>{syncLine}<ShowsView shows={shows} newCount={{}} openShow={setOpenShow} /></>}
        {tab === "listened" && <>{syncLine}<ListenedView listens={listens} openEp={setOpenEpisode} /></>}
        {tab === "stats" && <StatsView shows={shows} episodes={episodes} settings={settings} setSettings={setSettings} onImportOPML={importOPML} importing={importing}
          pc={pc} onOpenPc={() => setPcOpen(true)}
          onRestore={(d) => { setShows(d.shows); setEpisodes(migrateEpisodes(d.episodes)); if (d.settings) setSettings({ ...d.settings, pc: settings.pc }); setToast("Backup restored"); }} />}
      </main>

      {tab !== "stats" && (
        <button onClick={() => setAdding(true)} aria-label="Add"
          style={{ position: "fixed", right: 20, bottom: "calc(84px + env(safe-area-inset-bottom))", width: 56, height: 56, borderRadius: 28, background: C.accent, color: "#0d1a17", fontSize: 30, boxShadow: "0 6px 20px rgba(0,0,0,.4)", zIndex: 10 }}>+</button>
      )}

      <nav style={{ position: "fixed", left: 0, right: 0, bottom: 0, background: "rgba(17,26,31,.97)", backdropFilter: "blur(10px)", borderTop: `1px solid ${C.line}`, paddingBottom: "env(safe-area-inset-bottom)", zIndex: 20 }}>
        <div style={{ display: "flex", maxWidth: 560, margin: "0 auto" }}>
          {TABS.map((t) => {
            const n = t.id === "upnext" ? upCount : 0;
            return (
              <button key={t.id} onClick={() => setTab(t.id)}
                style={{ flex: 1, background: "transparent", color: tab === t.id ? C.accent : C.dim, padding: "10px 0 12px", display: "flex", flexDirection: "column", alignItems: "center", gap: 2 }}>
                <span style={{ fontSize: 19, filter: tab === t.id ? "none" : "grayscale(1) opacity(.7)" }}>{t.icon}</span>
                <span style={{ fontSize: 11 }}>{t.label}{n ? ` · ${n}` : ""}</span>
              </button>
            );
          })}
        </div>
      </nav>

      {adding && <AddSheet onClose={() => setAdding(false)} shows={shows} onAddShow={addShow} openShow={(s) => setOpenShow(s)}
        onLogManual={(ep) => { addListen(ep, ep.listenDate); setToast("Logged ✓"); }} />}
      {openShow && <ShowSheet key={openShow.id} show={openShow} saved={shows.find((s) => s.id === openShow.id)} episodes={episodes} relay={settings.relay}
        onClose={() => setOpenShow(null)} onSaveShow={saveShow} onRemoveShow={removeShow} onAddShow={addShow} markListened={markListened} openEp={setOpenEpisode} />}
      {openEpisode && <EpisodeSheet key={openEpisode.id} ep={{ ...openEpisode, ...(episodes[openEpisode.id] || {}) }} stored={episodes[openEpisode.id]}
        onClose={() => setOpenEpisode(null)} onSave={upsert} onDelete={forget} markListened={markListened} setListens={setListens} />}
      {pcOpen && <PcSheet pc={pc} relay={settings.relay} onClose={() => setPcOpen(false)} onConnect={connect} syncing={syncing} syncError={syncError}
        onSync={() => sync(false)} onRelay={(r) => setSettings((s) => ({ ...s, relay: r }))}
        onDisconnect={() => { setSettings((s) => ({ ...s, pc: { email: s.pc?.email } })); setLists({ upNext: [], inProgress: [] }); setSyncError(null); }} />}

      {toast && (
        <div style={{ position: "fixed", left: "50%", transform: "translateX(-50%)", bottom: "calc(150px + env(safe-area-inset-bottom))", background: C.card2, color: C.text, padding: "10px 18px", borderRadius: 20, fontSize: 14, zIndex: 60, boxShadow: "0 4px 16px rgba(0,0,0,.4)", whiteSpace: "nowrap" }}>{toast}</div>
      )}
    </div>
  );
}

ReactDOM.createRoot(document.getElementById("root")).render(<App />);
