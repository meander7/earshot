const { useState, useEffect, useMemo, useRef } = React;

// ---------- storage ----------
const SHOWS_KEY = "earshot:shows-v1";
const EPS_KEY = "earshot:episodes-v1";
const RECENT_KEY = "earshot:recent-v1";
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
  accent: "#6FD3C1", accent2: "#F29E6D", heart: "#F27D8E", line: "#2D3F49",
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

// ---------- export / import ----------
const csvCell = (v) => { const s = v == null ? "" : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
function listenedCSV(eps) {
  const rows = [["Show", "Episode", "Released", "Listened", "Minutes", "Favorite", "Notes"].join(",")];
  eps.forEach((e) => rows.push([e.showTitle, e.title, (e.date || "").slice(0, 10), e.listenedAt, e.duration ? Math.round(e.duration / 60) : "", e.fav ? "yes" : "", e.notes].map(csvCell).join(",")));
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
  const left = ep.duration && s.position ? ep.duration - s.position : null;
  return (
    <div style={{ background: C.card, borderRadius: 14, padding: 10, marginBottom: 8, display: "flex", gap: 12, alignItems: "center" }}>
      <div onClick={onOpen}><Art item={ep} size={48} radius={8} /></div>
      <div onClick={onOpen} style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontSize: 12, color: C.dim, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{ep.showTitle}</div>
        <div style={{ fontSize: 15, fontWeight: 600, lineHeight: 1.25, display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical", overflow: "hidden" }}>{ep.title}</div>
        <div style={{ fontSize: 12, color: C.dim, marginTop: 2 }}>
          {sub || [ep.date && fmtDate(ep.date), left ? `${fmtDur(left)} left` : fmtDur(ep.duration)].filter(Boolean).join(" · ")}
          {s.listenedAt && <span style={{ color: C.accent }}> · ✓ listened</span>}
          {s.fav && <span style={{ color: C.heart }}> ♥</span>}
        </div>
        {left && <div style={{ height: 3, background: C.card2, borderRadius: 2, marginTop: 5, overflow: "hidden" }}><div style={{ width: `${(s.position / ep.duration) * 100}%`, height: "100%", background: C.accent }} /></div>}
      </div>
      {actions}
    </div>
  );
}

// ---------- views ----------
function UpNextView({ queue, fresh, episodes, playingId, paused, play, openEp, queueEp, dismiss, dismissAll, reorder }) {
  const [showFresh, setShowFresh] = useState(true);
  return (
    <>
      {fresh.length > 0 && (
        <div style={{ marginBottom: 18 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
            <button onClick={() => setShowFresh(!showFresh)} style={{ ...ghost, padding: 0, color: C.text, fontWeight: 700, fontSize: 16 }}>
              New from your shows <span style={{ color: C.accent2 }}>· {fresh.length}</span> {showFresh ? "▾" : "▸"}
            </button>
            {showFresh && <button onClick={dismissAll} style={{ ...ghost, fontSize: 13 }}>Clear all</button>}
          </div>
          {showFresh && fresh.map((ep) => (
            <EpisodeRow key={ep.id} ep={ep} stored={episodes[ep.id]} onOpen={() => openEp(ep)} actions={
              <div style={{ display: "flex", gap: 6 }}>
                <button onClick={() => queueEp(ep)} style={iconBtn(C.card2, C.accent)} aria-label="Add to Up Next">＋</button>
                <button onClick={() => dismiss(ep)} style={iconBtn(C.card2, C.dim)} aria-label="Dismiss">✕</button>
              </div>} />
          ))}
        </div>
      )}
      {fresh.length > 0 && queue.length > 0 && <div style={{ fontWeight: 700, fontSize: 16, marginBottom: 8 }}>Queue</div>}
      {!queue.length && !fresh.length && <Empty icon="🎧" text="Nothing queued" sub="Follow a show with + and add episodes to Up Next." />}
      {!queue.length && fresh.length > 0 && <div style={{ color: C.dim, fontSize: 14, padding: "8px 2px" }}>Your queue is empty. Tap ＋ on a new episode to line it up.</div>}
      {queue.map((ep, i) => {
        const isPlaying = playingId === ep.id && !paused;
        return (
          <EpisodeRow key={ep.id} ep={ep} stored={ep} onOpen={() => openEp(ep)} actions={
            <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
              <div style={{ display: "flex", flexDirection: "column" }}>
                <button disabled={i === 0} onClick={() => reorder(ep.id, -1)} style={{ ...ghost, padding: "1px 6px", fontSize: 11, opacity: i === 0 ? 0.3 : 1 }} aria-label="Move up">▲</button>
                <button disabled={i === queue.length - 1} onClick={() => reorder(ep.id, 1)} style={{ ...ghost, padding: "1px 6px", fontSize: 11, opacity: i === queue.length - 1 ? 0.3 : 1 }} aria-label="Move down">▼</button>
              </div>
              {ep.audioUrl && <button onClick={() => play(ep)} style={iconBtn(C.accent, "#0d1a17")} aria-label={isPlaying ? "Pause" : "Play"}>{isPlaying ? "❚❚" : "▶"}</button>}
            </div>} />
        );
      })}
    </>
  );
}

function ShowsView({ shows, newCount, openShow }) {
  const [filter, setFilter] = useState("following");
  const counts = { following: 0, trying: 0, dropped: 0 };
  shows.forEach((s) => counts[s.status]++);
  const list = shows.filter((s) => s.status === filter).sort((a, b) => (newCount[b.id] || 0) - (newCount[a.id] || 0) || a.title.localeCompare(b.title));
  if (!shows.length) return <Empty icon="📻" text="No shows yet" sub="Tap + to find a podcast, or import your subscriptions from the Year tab." />;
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

function ListenedView({ eps, openEp }) {
  const [favOnly, setFavOnly] = useState(false);
  if (!eps.length) return <Empty icon="✓" text="Nothing listened yet" sub="Episodes you finish (or mark listened) land here." />;
  const list = favOnly ? eps.filter((e) => e.fav) : eps;
  const groups = {};
  list.forEach((e) => { const k = (e.listenedAt || "").slice(0, 7) || "Undated"; (groups[k] = groups[k] || []).push(e); });
  return (
    <>
      <div style={{ display: "flex", justifyContent: "flex-end", marginBottom: 4 }}>
        <button onClick={() => setFavOnly(!favOnly)} style={{ ...ghost, color: favOnly ? C.heart : C.dim }}>♥ Favorites only</button>
      </div>
      {Object.keys(groups).sort((a, b) => b.localeCompare(a)).map((k) => {
        const mins = groups[k].reduce((a, e) => a + (e.duration || 0), 0);
        return (
          <div key={k} style={{ marginBottom: 16 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", margin: "4px 0 8px" }}>
              <div style={{ fontWeight: 700, fontSize: 17 }}>{k === "Undated" ? k : `${MONTHS_LONG[+k.slice(5) - 1]} ${k.slice(0, 4)}`}</div>
              <div style={{ fontSize: 13, color: C.dim }}>{groups[k].length} ep{groups[k].length === 1 ? "" : "s"}{mins ? ` · ${fmtDur(mins)}` : ""}</div>
            </div>
            {groups[k].map((e) => <EpisodeRow key={e.id} ep={e} stored={{ fav: e.fav }} onOpen={() => openEp(e)} sub={[fmtDate(e.listenedAt), fmtDur(e.duration)].filter(Boolean).join(" · ")} />)}
          </div>
        );
      })}
    </>
  );
}

function StatsView({ shows, episodes, settings, setSettings, onImportOPML, onRestore, importing }) {
  const year = new Date().getFullYear();
  const [y, setY] = useState(year);
  const fileRef = useRef(null);
  const listened = Object.values(episodes).filter((e) => e.listenedAt);
  const years = [...new Set([year, ...listened.map((e) => +e.listenedAt.slice(0, 4))])].sort((a, b) => b - a);
  const inYear = listened.filter((e) => e.listenedAt.startsWith(String(y)));
  const secs = inYear.reduce((a, e) => a + (e.duration || 0), 0);
  const hours = secs / 3600;
  const months = Array(12).fill(0); inYear.forEach((e) => (months[+e.listenedAt.slice(5, 7) - 1] += (e.duration || 0) / 3600));
  const maxM = Math.max(0.1, ...months);
  const byShow = {}; inYear.forEach((e) => { const k = e.showTitle || "Other"; byShow[k] = byShow[k] || { n: 0, s: 0, art: e }; byShow[k].n++; byShow[k].s += e.duration || 0; });
  const top = Object.entries(byShow).sort((a, b) => b[1].s - a[1].s || b[1].n - a[1].n).slice(0, 5);
  const favs = inYear.filter((e) => e.fav).length;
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
        {tile(inYear.length, "episodes")}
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

      <div style={{ background: C.card, borderRadius: 16, padding: 16, marginBottom: 12 }}>
        <div style={{ fontSize: 13, color: C.dim, marginBottom: 10 }}>Your data (stored only on this phone)</div>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
          <button style={btn(C.card2, C.text)} onClick={() => download(`earshot-listened-${today()}.csv`, listenedCSV(listened.sort((a, b) => b.listenedAt.localeCompare(a.listenedAt))), "text/csv")}>Export listened</button>
          <button style={btn(C.card2, C.text)} onClick={() => download(`earshot-subscriptions.opml`, toOPML(shows.filter((s) => s.status === "following")), "text/xml")}>Export shows</button>
          <button style={btn(C.card2, C.text)} onClick={() => download(`earshot-backup-${today()}.json`, JSON.stringify({ shows, episodes, settings }), "application/json")}>Backup</button>
          <button style={btn(C.card2, C.text)} disabled={importing} onClick={() => fileRef.current.click()}>{importing || "Import…"}</button>
        </div>
        <div style={{ fontSize: 12, color: C.dim, marginTop: 10, lineHeight: 1.4 }}>
          Import takes an OPML file (the subscriptions export from Pocket Casts, AntennaPod, Podcast Addict and most other podcast apps) or an Earshot backup.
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
          onLogManual({ id: uid("e"), showId: show?.id || null, showTitle: show?.title || m.show.trim(), artwork: show?.artwork || null, title: m.title.trim(), duration: (parseInt(m.minutes, 10) || 0) * 60 || null, listenedAt: m.date || today(), date: null, audioUrl: null, description: "" });
          onClose();
        }}>Log it</button>
        <button style={ghost} onClick={() => setManual(false)}>Back</button>
      </div>
    </Sheet>
  );

  return (
    <Sheet onClose={onClose} title="Find a podcast">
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
                  <button onClick={() => onAddShow(r, "following")} style={{ ...btn(), padding: "5px 10px", fontSize: 13 }}>Follow</button>
                  <button onClick={() => onAddShow(r, "trying")} style={{ ...btn(C.card2, C.dim), padding: "4px 10px", fontSize: 12 }}>Try later</button>
                </div>
              )}
            </div>
          );
        })}
      </div>
      <button style={{ ...ghost, marginTop: 10 }} onClick={() => setManual(true)}>Log a listen that isn't in the directory →</button>
    </Sheet>
  );
}

function ShowSheet({ show, saved, episodes, onClose, onSaveShow, onRemoveShow, onAddShow, play, playingId, paused, queueEp, markListened, openEp, seen }) {
  const [eps, setEps] = useState(null);
  const [err, setErr] = useState(null);
  const [hideDone, setHideDone] = useState(false);
  const [limit, setLimit] = useState(30);
  const [notes, setNotes] = useState(saved?.notes || "");
  const manualOnly = !/^\d+$/.test(show.id);

  useEffect(() => {
    if (manualOnly) { setEps([]); return; }
    fetchEpisodes(saved || show).then((r) => { setEps(r); if (saved) seen(show.id, r); }).catch((e) => setErr(e.message));
  }, [show.id]);

  const logged = Object.values(episodes).filter((e) => e.showId === show.id);
  const listenedCount = logged.filter((e) => e.listenedAt).length;
  const list = (eps || []).filter((e) => !(hideDone && episodes[e.id]?.listenedAt));
  // manual entries / episodes older than the directory's 200-episode window still show up
  const extra = manualOnly ? logged : [];

  return (
    <Sheet onClose={() => { if (saved && notes !== (saved.notes || "")) onSaveShow({ ...saved, notes }); onClose(); }} title="">
      <div style={{ display: "flex", gap: 14, alignItems: "flex-start", marginTop: -20 }}>
        <Art item={show} size={96} radius={14} />
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 20, fontWeight: 700, lineHeight: 1.2 }}>{show.title}</div>
          <div style={{ color: C.dim, fontSize: 14, marginTop: 4 }}>{show.author}</div>
          {listenedCount > 0 && <div style={{ color: C.accent, fontSize: 13, marginTop: 4 }}>{listenedCount} episode{listenedCount === 1 ? "" : "s"} listened</div>}
        </div>
      </div>

      <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 14 }}>
        {Object.keys(STATUS).map((k) => (
          <button key={k} onClick={() => saved ? onSaveShow({ ...saved, status: k, lastSeen: k === "following" && saved.status !== "following" ? nowIso() : saved.lastSeen }) : onAddShow(show, k)}
            style={chip(saved?.status === k)}>{STATUS[k]}</button>
        ))}
      </div>

      {saved && <>
        <span style={label}>Notes</span>
        <textarea style={{ ...input, minHeight: 56, resize: "vertical", fontSize: 15 }} value={notes} placeholder="Who recommended it, favorite eps, why you dropped it…" onChange={(e) => setNotes(e.target.value)} />
      </>}

      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", margin: "18px 0 8px" }}>
        <div style={{ fontWeight: 700, fontSize: 16 }}>Episodes</div>
        {eps && eps.length > 0 && <button onClick={() => setHideDone(!hideDone)} style={{ ...ghost, fontSize: 13, color: hideDone ? C.accent : C.dim }}>Hide listened</button>}
      </div>
      {!eps && !err && <div style={{ color: C.dim, padding: 12 }}>Loading episodes…</div>}
      {err && <div style={{ color: C.accent2, padding: 12 }}>{err}</div>}
      {[...extra, ...list.slice(0, limit)].map((ep) => {
        const st = episodes[ep.id] || {};
        const isPlaying = playingId === ep.id && !paused;
        return (
          <EpisodeRow key={ep.id} ep={{ ...ep, showTitle: "" }} stored={st} onOpen={() => openEp(ep)} actions={
            <div style={{ display: "flex", gap: 6 }}>
              {!st.listenedAt && <button onClick={() => queueEp(ep, !st.queued)} style={iconBtn(st.queued ? C.accent : C.card2, st.queued ? "#0d1a17" : C.accent)} aria-label={st.queued ? "Remove from Up Next" : "Add to Up Next"}>{st.queued ? "✓" : "＋"}</button>}
              {!st.listenedAt && <button onClick={() => markListened(ep)} style={iconBtn(C.card2, C.dim)} aria-label="Mark listened">✓✓</button>}
              {ep.audioUrl && <button onClick={() => play(ep)} style={iconBtn(C.card2, C.text)} aria-label={isPlaying ? "Pause" : "Play"}>{isPlaying ? "❚❚" : "▶"}</button>}
            </div>} />
        );
      })}
      {list.length > limit && <button onClick={() => setLimit(limit + 50)} style={{ ...btn(C.card, C.text), width: "100%", marginTop: 4 }}>Show more ({list.length - limit})</button>}

      {saved && <button style={{ ...ghost, color: C.accent2, marginTop: 16 }} onClick={() => { if (confirm(`Remove ${show.title}? Your listened history stays.`)) { onRemoveShow(show.id); onClose(); } }}>Remove show</button>}
    </Sheet>
  );
}

function EpisodeSheet({ ep, stored, onClose, onSave, onDelete, play, playingId, paused, queueEp, markListened }) {
  const st = stored || {};
  const [notes, setNotes] = useState(st.notes || "");
  const [more, setMore] = useState(false);
  const isPlaying = playingId === ep.id && !paused;
  const close = () => { if (stored && notes !== (st.notes || "")) onSave(ep.id, { notes }); onClose(); };
  return (
    <Sheet onClose={close} title="">
      <div style={{ display: "flex", gap: 14, marginTop: -20 }}>
        <Art item={ep} size={84} radius={12} />
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 13, color: C.dim }}>{ep.showTitle}</div>
          <div style={{ fontSize: 18, fontWeight: 700, lineHeight: 1.25, marginTop: 2 }}>{ep.title}</div>
          <div style={{ fontSize: 13, color: C.dim, marginTop: 4 }}>{[ep.date && fmtDate(ep.date), fmtDur(ep.duration), st.position ? `stopped at ${fmtClock(st.position)}` : ""].filter(Boolean).join(" · ")}</div>
        </div>
      </div>

      <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 16 }}>
        {ep.audioUrl && <button style={btn()} onClick={() => play(ep)}>{isPlaying ? "❚❚ Pause" : st.position ? "▶ Resume" : "▶ Play"}</button>}
        {!st.listenedAt && <button style={btn(C.card2, C.text)} onClick={() => queueEp(ep, !st.queued)}>{st.queued ? "✓ In Up Next" : "＋ Up Next"}</button>}
        {!st.listenedAt
          ? <button style={btn(C.card2, C.text)} onClick={() => markListened(ep)}>Mark listened</button>
          : <button style={btn(C.card2, C.dim)} onClick={() => onSave(ep.id, { listenedAt: null })}>Mark unlistened</button>}
        {stored && <button style={{ ...btn(C.card2, st.fav ? C.heart : C.dim), fontSize: 17 }} onClick={() => onSave(ep.id, { fav: !st.fav })} aria-label="Favorite">{st.fav ? "♥" : "♡"}</button>}
      </div>

      {st.listenedAt && <>
        <span style={label}>Listened on</span>
        <input type="date" style={{ ...input, width: 180 }} value={st.listenedAt} onChange={(e) => onSave(ep.id, { listenedAt: e.target.value || today() })} />
      </>}
      {stored && <>
        <span style={label}>Notes</span>
        <textarea style={{ ...input, minHeight: 80, resize: "vertical", fontSize: 15 }} value={notes} placeholder="Takeaways, a quote, something to look up…" onChange={(e) => setNotes(e.target.value)} />
      </>}

      {ep.description && (
        <>
          <span style={label}>About this episode</span>
          <div style={{ fontSize: 14, color: C.dim, lineHeight: 1.5, whiteSpace: "pre-wrap", maxHeight: more ? "none" : 110, overflow: "hidden" }}>{ep.description}</div>
          {ep.description.length > 280 && <button style={{ ...ghost, padding: "4px 0" }} onClick={() => setMore(!more)}>{more ? "Less" : "More"}</button>}
        </>
      )}
      {stored && <div style={{ marginTop: 14 }}><button style={{ ...ghost, color: C.accent2, padding: 0 }} onClick={() => { if (confirm("Forget this episode (removes it from Up Next and Listened)?")) { onDelete(ep.id); onClose(); } }}>Forget episode</button></div>}
    </Sheet>
  );
}

function MiniPlayer({ ep, pos, dur, paused, speed, toggle, skip, seek, cycleSpeed, open }) {
  const total = dur || ep.duration || 0;
  return (
    <div style={{ position: "fixed", left: 0, right: 0, bottom: "calc(62px + env(safe-area-inset-bottom))", zIndex: 19, display: "flex", justifyContent: "center", padding: "0 8px" }}>
      <div style={{ background: C.card2, borderRadius: 16, width: "100%", maxWidth: 544, boxShadow: "0 6px 24px rgba(0,0,0,.45)", overflow: "hidden" }}>
        <input type="range" min={0} max={total || 1} step={1} value={Math.min(pos, total || 1)} onChange={(e) => seek(+e.target.value)}
          style={{ width: "100%", margin: 0, display: "block", height: 14, accentColor: C.accent }} aria-label="Seek" />
        <div style={{ display: "flex", alignItems: "center", gap: 8, padding: "2px 10px 10px" }}>
          <div onClick={open}><Art item={ep} size={40} radius={8} /></div>
          <div onClick={open} style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: 13, fontWeight: 600, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{ep.title}</div>
            <div style={{ fontSize: 11, color: C.dim }}>{fmtClock(pos)} / {fmtClock(total)}</div>
          </div>
          <button onClick={cycleSpeed} style={{ ...ghost, padding: "4px 6px", fontSize: 12, color: speed !== 1 ? C.accent : C.dim, minWidth: 36 }}>{speed}×</button>
          <button onClick={() => skip(-15)} style={{ ...ghost, padding: "4px 6px", fontSize: 13, color: C.text }} aria-label="Back 15 seconds">↺15</button>
          <button onClick={toggle} style={iconBtn(C.accent, "#0d1a17")} aria-label={paused ? "Play" : "Pause"}>{paused ? "▶" : "❚❚"}</button>
          <button onClick={() => skip(30)} style={{ ...ghost, padding: "4px 6px", fontSize: 13, color: C.text }} aria-label="Forward 30 seconds">30↻</button>
        </div>
      </div>
    </div>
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
const SPEEDS = [1, 1.25, 1.5, 1.75, 2, 0.8];

function App() {
  const [shows, setShows] = useState(() => load(SHOWS_KEY, []));
  const [episodes, setEpisodes] = useState(() => load(EPS_KEY, {}));
  const [recent, setRecent] = useState(() => load(RECENT_KEY, {}));
  const [settings, setSettings] = useState(() => load(SETTINGS_KEY, { goals: {}, speed: 1 }));
  const [tab, setTab] = useState("upnext");
  const [adding, setAdding] = useState(false);
  const [openShow, setOpenShow] = useState(null);
  const [openEpisode, setOpenEpisode] = useState(null);
  const [toast, setToast] = useState(null);
  const [importing, setImporting] = useState(null);

  // player
  const audioRef = useRef(null);
  const [playingId, setPlayingId] = useState(null);
  const [paused, setPaused] = useState(true);
  const [pos, setPos] = useState(0);
  const [dur, setDur] = useState(0);
  const lastSaved = useRef(0);
  const epsRef = useRef(episodes); epsRef.current = episodes;
  const playingRef = useRef(null); playingRef.current = playingId;

  useEffect(() => save(SHOWS_KEY, shows), [shows]);
  useEffect(() => save(EPS_KEY, episodes), [episodes]);
  useEffect(() => save(RECENT_KEY, recent), [recent]);
  useEffect(() => save(SETTINGS_KEY, settings), [settings]);
  useEffect(() => { if (!toast) return; const t = setTimeout(() => setToast(null), 2500); return () => clearTimeout(t); }, [toast]);
  useEffect(() => { navigator.storage?.persist?.(); }, []);

  // ---- episode store ----
  const meta = (ep) => ({ id: ep.id, showId: ep.showId, showTitle: ep.showTitle, artwork: ep.artwork, title: ep.title, date: ep.date, duration: ep.duration, audioUrl: ep.audioUrl, description: (ep.description || "").slice(0, 2000) });
  const upsert = (ep, fields) => setEpisodes((all) => ({ ...all, [ep.id]: { ...meta(ep), ...(all[ep.id] || {}), ...fields } }));
  const patch = (id, fields) => setEpisodes((all) => all[id] ? { ...all, [id]: { ...all[id], ...fields } } : all);
  const forget = (id) => setEpisodes((all) => { const n = { ...all }; delete n[id]; return n; });

  const queueEp = (ep, on = true) => {
    upsert(ep, on ? { queued: true, queueOrder: Date.now(), dismissed: true } : { queued: false });
    setToast(on ? "Added to Up Next" : "Removed from Up Next");
  };
  const markListened = (ep) => {
    upsert(ep, { listenedAt: today(), queued: false, position: 0, dismissed: true });
    setToast("Marked listened ✓");
  };

  // ---- shows ----
  const addShow = (r, status) => {
    setShows((ss) => ss.some((s) => s.id === r.id) ? ss.map((s) => s.id === r.id ? { ...s, status } : s) : [...ss, { ...r, status, addedAt: today(), lastSeen: nowIso(), notes: "" }]);
    setToast(status === "following" ? `Following ${r.title}` : `Saved to ${STATUS[status]}`);
  };
  const saveShow = (s) => setShows((ss) => ss.map((x) => (x.id === s.id ? s : x)));
  const removeShow = (id) => { setShows((ss) => ss.filter((s) => s.id !== id)); setRecent((r) => { const n = { ...r }; delete n[id]; return n; }); };
  const markSeen = (showId, eps) => {
    setShows((ss) => ss.map((s) => (s.id === showId ? { ...s, lastSeen: nowIso() } : s)));
    setRecent((r) => ({ ...r, [showId]: eps.slice(0, 15) }));
  };

  // ---- check followed shows for new episodes (at most once an hour) ----
  useEffect(() => {
    if (Date.now() - (settings.lastCheck || 0) < 3600e3) return;
    let cancelled = false;
    (async () => {
      const follow = shows.filter((s) => s.status === "following" && /^\d+$/.test(s.id));
      for (const s of follow) {
        if (cancelled) return;
        try { const eps = await fetchEpisodes(s, 15); setRecent((r) => ({ ...r, [s.id]: eps })); } catch (e) {}
      }
      if (!cancelled) setSettings((st) => ({ ...st, lastCheck: Date.now() }));
    })();
    return () => { cancelled = true; };
  }, []);

  const { fresh, newCount } = useMemo(() => {
    const fresh = [], newCount = {};
    shows.filter((s) => s.status === "following").forEach((s) => {
      (recent[s.id] || []).forEach((ep) => {
        const st = episodes[ep.id];
        if (ep.date && ep.date > (s.lastSeen || "") && !(st && (st.listenedAt || st.queued || st.dismissed))) {
          fresh.push(ep); newCount[s.id] = (newCount[s.id] || 0) + 1;
        }
      });
    });
    fresh.sort((a, b) => b.date.localeCompare(a.date));
    return { fresh, newCount };
  }, [shows, recent, episodes]);

  const queue = useMemo(() => Object.values(episodes).filter((e) => e.queued).sort((a, b) => a.queueOrder - b.queueOrder), [episodes]);
  const listened = useMemo(() => Object.values(episodes).filter((e) => e.listenedAt).sort((a, b) => b.listenedAt.localeCompare(a.listenedAt)), [episodes]);

  const reorder = (id, dir) => {
    const i = queue.findIndex((e) => e.id === id), j = i + dir;
    if (j < 0 || j >= queue.length) return;
    const a = queue[i], b = queue[j];
    setEpisodes((all) => ({ ...all, [a.id]: { ...all[a.id], queueOrder: b.queueOrder }, [b.id]: { ...all[b.id], queueOrder: a.queueOrder } }));
  };

  // ---- player ----
  const play = (ep) => {
    const a = audioRef.current;
    if (playingRef.current === ep.id) { a.paused ? a.play().catch(() => {}) : a.pause(); return; }
    if (playingRef.current) patch(playingRef.current, { position: Math.floor(a.currentTime) });
    upsert(ep, {});
    const start = epsRef.current[ep.id]?.position || 0;
    setPlayingId(ep.id); setPos(start); setDur(ep.duration || 0);
    a.src = ep.audioUrl;
    a.playbackRate = settings.speed || 1;
    a.addEventListener("loadedmetadata", () => { if (start && (!a.duration || start < a.duration - 10)) a.currentTime = start; a.playbackRate = settings.speed || 1; }, { once: true });
    a.play().catch(() => setToast("Couldn't play that episode"));
    if ("mediaSession" in navigator) {
      navigator.mediaSession.metadata = new MediaMetadata({ title: ep.title, artist: ep.showTitle, artwork: ep.artwork ? [{ src: ep.artwork, sizes: "600x600" }] : [] });
    }
  };
  const playingEp = playingId ? episodes[playingId] : null;

  useEffect(() => {
    const a = audioRef.current;
    const onTime = () => {
      setPos(a.currentTime);
      if (Math.abs(a.currentTime - lastSaved.current) > 10 && playingRef.current) { lastSaved.current = a.currentTime; patch(playingRef.current, { position: Math.floor(a.currentTime) }); }
    };
    const onPlay = () => setPaused(false);
    const onPause = () => { setPaused(true); if (playingRef.current) patch(playingRef.current, { position: Math.floor(a.currentTime) }); };
    const onDur = () => { if (isFinite(a.duration)) setDur(a.duration); };
    const onEnded = () => {
      const id = playingRef.current; if (!id) return;
      const ep = epsRef.current[id];
      patch(id, { listenedAt: today(), queued: false, position: 0, duration: ep?.duration || Math.round(a.duration) || null });
      setToast("Finished — marked listened ✓");
      const next = Object.values(epsRef.current).filter((e) => e.queued && e.id !== id && e.audioUrl).sort((x, y) => x.queueOrder - y.queueOrder)[0];
      if (next) setTimeout(() => play(next), 600); else { setPlayingId(null); setPaused(true); }
    };
    a.addEventListener("timeupdate", onTime); a.addEventListener("play", onPlay); a.addEventListener("pause", onPause);
    a.addEventListener("durationchange", onDur); a.addEventListener("ended", onEnded);
    if ("mediaSession" in navigator) {
      const ms = navigator.mediaSession;
      ms.setActionHandler("play", () => a.play()); ms.setActionHandler("pause", () => a.pause());
      ms.setActionHandler("seekbackward", () => (a.currentTime = Math.max(0, a.currentTime - 15)));
      ms.setActionHandler("seekforward", () => (a.currentTime = a.currentTime + 30));
    }
    return () => {
      a.removeEventListener("timeupdate", onTime); a.removeEventListener("play", onPlay); a.removeEventListener("pause", onPause);
      a.removeEventListener("durationchange", onDur); a.removeEventListener("ended", onEnded);
    };
  }, [settings.speed]);

  const cycleSpeed = () => {
    const next = SPEEDS[(SPEEDS.indexOf(settings.speed || 1) + 1) % SPEEDS.length];
    setSettings({ ...settings, speed: next }); audioRef.current.playbackRate = next;
  };

  // ---- import ----
  const importOPML = async (feeds) => {
    const known = new Set(shows.map((s) => s.feedUrl).filter(Boolean));
    const todo = feeds.filter((f) => !known.has(f.feedUrl));
    const added = [];
    for (let i = 0; i < todo.length; i++) {
      const f = todo[i];
      setImporting(`Importing ${i + 1}/${todo.length}…`);
      let match = null;
      try {
        const res = await searchShows(f.title);
        match = res.find((r) => r.feedUrl === f.feedUrl) || res.find((r) => r.title.toLowerCase() === f.title.toLowerCase()) || null;
      } catch (e) {}
      const s = match || { id: uid("s"), title: f.title, author: "", artwork: null, feedUrl: f.feedUrl, genre: "" };
      if (!shows.some((x) => x.id === s.id) && !added.some((x) => x.id === s.id)) added.push({ ...s, status: "following", addedAt: today(), lastSeen: nowIso(), notes: "" });
    }
    setShows((ss) => [...ss, ...added]);
    setSettings((st) => ({ ...st, lastCheck: 0 }));
    setImporting(null);
    setToast(`Imported ${added.length} show${added.length === 1 ? "" : "s"}${feeds.length - todo.length ? ` (${feeds.length - todo.length} already here)` : ""}`);
  };

  const listenedHours = (listened.filter((e) => e.listenedAt.startsWith(String(new Date().getFullYear()))).reduce((a, e) => a + (e.duration || 0), 0) / 3600);

  return (
    <div style={{ minHeight: "100vh", background: C.bg, color: C.text, fontFamily: "system-ui, -apple-system, Roboto, sans-serif" }}>
      <audio ref={audioRef} preload="metadata" />
      <header style={{ padding: "calc(18px + env(safe-area-inset-top)) 20px 10px", maxWidth: 560, margin: "0 auto" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline" }}>
          <h1 style={{ margin: 0, fontWeight: 800, fontSize: 28, letterSpacing: -0.5 }}>{TITLES[tab]}</h1>
          <span style={{ color: C.dim, fontSize: 13 }}>{listenedHours >= 10 ? Math.round(listenedHours) : listenedHours.toFixed(1)} hrs in {new Date().getFullYear()}</span>
        </div>
      </header>

      <main style={{ padding: `6px 16px calc(${playingEp ? 190 : 110}px + env(safe-area-inset-bottom))`, maxWidth: 560, margin: "0 auto" }}>
        {tab === "upnext" && <UpNextView queue={queue} fresh={fresh} episodes={episodes} playingId={playingId} paused={paused} play={play} openEp={setOpenEpisode}
          queueEp={queueEp} reorder={reorder}
          dismiss={(ep) => upsert(ep, { dismissed: true })}
          dismissAll={() => setEpisodes((all) => { const n = { ...all }; fresh.forEach((ep) => (n[ep.id] = { ...meta(ep), ...(n[ep.id] || {}), dismissed: true })); return n; })} />}
        {tab === "shows" && <ShowsView shows={shows} newCount={newCount} openShow={setOpenShow} />}
        {tab === "listened" && <ListenedView eps={listened} openEp={setOpenEpisode} />}
        {tab === "stats" && <StatsView shows={shows} episodes={episodes} settings={settings} setSettings={setSettings} onImportOPML={importOPML} importing={importing}
          onRestore={(d) => { setShows(d.shows); setEpisodes(d.episodes); if (d.settings) setSettings(d.settings); setToast("Backup restored"); }} />}
      </main>

      {tab !== "stats" && (
        <button onClick={() => setAdding(true)} aria-label="Find a podcast"
          style={{ position: "fixed", right: 20, bottom: `calc(${playingEp ? 160 : 84}px + env(safe-area-inset-bottom))`, width: 56, height: 56, borderRadius: 28, background: C.accent, color: "#0d1a17", fontSize: 30, boxShadow: "0 6px 20px rgba(0,0,0,.4)", zIndex: 10 }}>+</button>
      )}

      {playingEp && <MiniPlayer ep={playingEp} pos={pos} dur={dur} paused={paused} speed={settings.speed || 1}
        toggle={() => play(playingEp)} skip={(s) => (audioRef.current.currentTime = Math.max(0, audioRef.current.currentTime + s))}
        seek={(t) => (audioRef.current.currentTime = t)} cycleSpeed={cycleSpeed} open={() => setOpenEpisode(playingEp)} />}

      <nav style={{ position: "fixed", left: 0, right: 0, bottom: 0, background: "rgba(17,26,31,.97)", backdropFilter: "blur(10px)", borderTop: `1px solid ${C.line}`, paddingBottom: "env(safe-area-inset-bottom)", zIndex: 20 }}>
        <div style={{ display: "flex", maxWidth: 560, margin: "0 auto" }}>
          {TABS.map((t) => {
            const n = t.id === "upnext" ? queue.length + fresh.length : t.id === "shows" ? Object.keys(newCount).length : 0;
            return (
              <button key={t.id} onClick={() => setTab(t.id)}
                style={{ flex: 1, background: "transparent", color: tab === t.id ? C.accent : C.dim, padding: "10px 0 12px", display: "flex", flexDirection: "column", alignItems: "center", gap: 2, position: "relative" }}>
                <span style={{ fontSize: 19, filter: tab === t.id ? "none" : "grayscale(1) opacity(.7)" }}>{t.icon}</span>
                <span style={{ fontSize: 11 }}>{t.label}{n ? ` · ${n}` : ""}</span>
              </button>
            );
          })}
        </div>
      </nav>

      {adding && <AddSheet onClose={() => setAdding(false)} shows={shows} onAddShow={addShow} openShow={(s) => setOpenShow(s)}
        onLogManual={(ep) => { upsert(ep, { listenedAt: ep.listenedAt, dismissed: true }); setToast("Logged ✓"); }} />}
      {openShow && <ShowSheet key={openShow.id} show={openShow} saved={shows.find((s) => s.id === openShow.id)} episodes={episodes}
        onClose={() => setOpenShow(null)} onSaveShow={saveShow} onRemoveShow={removeShow} onAddShow={addShow} seen={markSeen}
        play={play} playingId={playingId} paused={paused} queueEp={queueEp} markListened={markListened} openEp={setOpenEpisode} />}
      {openEpisode && <EpisodeSheet key={openEpisode.id} ep={episodes[openEpisode.id] || openEpisode} stored={episodes[openEpisode.id]}
        onClose={() => setOpenEpisode(null)} onSave={patch} onDelete={forget}
        play={play} playingId={playingId} paused={paused} queueEp={queueEp} markListened={markListened} />}

      {toast && (
        <div style={{ position: "fixed", left: "50%", transform: "translateX(-50%)", bottom: `calc(${playingEp ? 170 : 150}px + env(safe-area-inset-bottom))`, background: C.card2, color: C.text, padding: "10px 18px", borderRadius: 20, fontSize: 14, zIndex: 60, boxShadow: "0 4px 16px rgba(0,0,0,.4)", whiteSpace: "nowrap" }}>{toast}</div>
      )}
    </div>
  );
}

ReactDOM.createRoot(document.getElementById("root")).render(<App />);
