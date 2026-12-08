"use client";

import { useEffect, useRef, useState } from "react";
import { GIFEncoder, quantize, applyPalette } from "gifenc";

const CLIP_MS = 1500;
const FRAMES = 24;
const LOOPS = 5;
// Prefer MP4 for iPhone/IG; fall back to WebM where MP4 recording is unsupported (e.g. Chrome).
const RECORDER_TYPES = ["video/mp4;codecs=avc1", "video/mp4", "video/webm;codecs=vp9", "video/webm"];
const ROOM_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

function recorderMimeType() {
  return typeof MediaRecorder === "undefined" ? null : RECORDER_TYPES.find((type) => MediaRecorder.isTypeSupported(type));
}

function roomCode() {
  return Array.from({ length: 4 }, () => ROOM_CHARS[Math.floor(Math.random() * ROOM_CHARS.length)]).join("");
}

function drawCover(ctx, source, sw, sh, dx, dy, dw, dh) {
  const scale = Math.max(dw / sw, dh / sh);
  const w = sw * scale;
  const h = sh * scale;
  ctx.save();
  ctx.beginPath();
  ctx.rect(dx, dy, dw, dh);
  ctx.clip();
  ctx.drawImage(source, dx + (dw - w) / 2, dy + (dh - h) / 2, w, h);
  ctx.restore();
}

function seekTo(video, time) {
  if (Math.abs(video.currentTime - time) < 0.01) return Promise.resolve();
  return new Promise((resolve) => {
    video.addEventListener("seeked", resolve, { once: true });
    video.currentTime = time;
  });
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function blobToDataURL(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

function dataURLToBlob(dataURL) {
  const [meta, data] = dataURL.split(",");
  const mime = meta.match(/:(.*?);/)?.[1] || "image/png";
  const bin = atob(data);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: mime });
}

async function captureClip(stream) {
  if (typeof MediaRecorder === "undefined") return null;
  const mimeType = recorderMimeType();
  try {
    const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
    const chunks = [];
    recorder.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    const stopped = new Promise((resolve) => { recorder.onstop = resolve; });
    recorder.start();
    await wait(CLIP_MS);
    recorder.stop();
    await stopped;
    return new Blob(chunks, { type: recorder.mimeType || mimeType || "video/mp4" });
  } catch {
    return null;
  }
}

async function captureSplitClip(local, remote) {
  const mimeType = recorderMimeType();
  if (!mimeType || !local?.videoWidth || !remote?.videoWidth || !HTMLCanvasElement.prototype.captureStream) return null;
  const width = local.videoWidth;
  const height = local.videoHeight;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  const paint = () => {
    const half = width / 2;
    drawCover(ctx, local, local.videoWidth, local.videoHeight, 0, 0, half, height);
    drawCover(ctx, remote, remote.videoWidth, remote.videoHeight, half, 0, width - half, height);
  };
  try {
    paint();
    const recorder = new MediaRecorder(canvas.captureStream(30), { mimeType });
    const chunks = [];
    recorder.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    const stopped = new Promise((resolve) => { recorder.onstop = resolve; });
    recorder.start();
    const deadline = performance.now() + CLIP_MS;
    await new Promise((resolve) => {
      const tick = () => {
        paint();
        if (performance.now() >= deadline) resolve();
        else setTimeout(tick, 1000 / 30);
      };
      tick();
    });
    recorder.stop();
    await stopped;
    return new Blob(chunks, { type: recorder.mimeType || mimeType });
  } catch {
    return null;
  }
}

async function composeSplit(stillA, stillB) {
  const [a, b] = await Promise.all([stillA, stillB].map(async (src) => {
    const img = new Image();
    img.src = src;
    await img.decode();
    return img;
  }));
  const canvas = document.createElement("canvas");
  canvas.width = a.naturalWidth;
  canvas.height = a.naturalHeight;
  const ctx = canvas.getContext("2d");
  const half = canvas.width / 2;
  drawCover(ctx, a, a.naturalWidth, a.naturalHeight, 0, 0, half, canvas.height);
  drawCover(ctx, b, b.naturalWidth, b.naturalHeight, half, 0, canvas.width - half, canvas.height);
  return canvas.toDataURL("image/png");
}

export default function Home() {
  const videoRef = useRef(null);
  const remoteRef = useRef(null);
  const canvasRef = useRef(null);
  const streamRef = useRef(null);
  const remoteStreamRef = useRef(null);
  const liveRefs = useRef([]);
  const photosRef = useRef([]);
  const peerRef = useRef(null);
  const connRef = useRef(null);
  const callRef = useRef(null);
  const modeRef = useRef("solo");
  const roleRef = useRef(null);
  const [mode, setMode] = useState("solo");
  const [role, setRole] = useState(null); // host | guest
  const [room, setRoom] = useState("");
  const [joinCode, setJoinCode] = useState("");
  const [status, setStatus] = useState("");
  const [connected, setConnected] = useState(false);
  const [photos, setPhotos] = useState([]);
  const [error, setError] = useState("");
  const [recording, setRecording] = useState(false);
  const [countdown, setCountdown] = useState(null);
  const [autoPlay, setAutoPlay] = useState(false);
  const [holding, setHolding] = useState(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [cameraReady, setCameraReady] = useState(false);
  const [requesting, setRequesting] = useState(false);
  const [hostPeerId, setHostPeerId] = useState("");
  const [flash, setFlash] = useState(false);

  photosRef.current = photos;
  modeRef.current = mode;
  roleRef.current = role;

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get("room")) { setMode("ldr"); setJoinCode(window.location.href); }
  }, []);

  async function ensureCamera() {
    if (streamRef.current) return streamRef.current;
    if (!window.isSecureContext) throw new Error("Akses kamera butuh HTTPS (atau localhost).");
    if (!navigator.mediaDevices?.getUserMedia) throw new Error("Browser ini tidak mendukung akses kamera.");
    const stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
    streamRef.current = stream;
    setCameraReady(true);
    return stream;
  }

  async function startCamera() {
    setRequesting(true);
    setError("");
    try {
      await ensureCamera();
    } catch (e) {
      setCameraReady(false);
      setError(e.name === "NotAllowedError" ? "Izin kamera ditolak. Izinkan kamera di pengaturan browser lalu coba lagi." : e.message || "Gagal membuka kamera.");
    } finally {
      setRequesting(false);
    }
  }

  function attachVideo(target, stream) {
    const el = target?.current ?? target;
    if (el && typeof el.play === "function" && stream && el.srcObject !== stream) {
      el.srcObject = stream;
      el.play().catch(() => {});
    }
  }

  function bindLocal(el) { videoRef.current = el; attachVideo(el, streamRef.current); }
  function bindRemote(el) { remoteRef.current = el; attachVideo(el, remoteStreamRef.current); }

  useEffect(() => { attachVideo(videoRef.current, streamRef.current); }, [photos.length, cameraReady, mode, role, connected, busy, countdown, recording]);
  useEffect(() => { attachVideo(remoteRef.current, remoteStreamRef.current); }, [photos.length, cameraReady, mode, role, connected, busy, countdown, recording]);

  useEffect(() => () => {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    remoteStreamRef.current?.getTracks().forEach((t) => t.stop());
    connRef.current?.close();
    callRef.current?.close();
    peerRef.current?.destroy();
    photosRef.current.forEach((p) => {
      if (p.videoUrl) URL.revokeObjectURL(p.videoUrl);
      if (p.videoBlob) URL.revokeObjectURL(URL.createObjectURL(p.videoBlob)); // noop safety
    });
  }, []);

  useEffect(() => () => {
    photos.forEach((p) => { /* cleaned on reset/unmount via ref */ });
  }, [photos]);

  function cleanupPhotos(ps) {
    ps.forEach((p) => { if (p.videoUrl) URL.revokeObjectURL(p.videoUrl); });
  }

  useEffect(() => {
    liveRefs.current.forEach((video) => {
      if (!video) return;
      if (autoPlay) { video.currentTime = 0; video.play().catch(() => {}); }
      else { video.pause(); video.currentTime = 0; }
    });
  }, [autoPlay, photos]);

  function send(msg) {
    const c = connRef.current;
    if (c?.open) c.send(msg);
  }

  function triggerFlash() {
    setFlash(true);
    setTimeout(() => setFlash(false), 150);
  }

  function handleMsg(msg) {
    if (!msg?.type) return;
    if (msg.type === "guest-ready") { setStatus("Pasangan terhubung. Siap jepret!"); }
    if (msg.type === "countdown") { setCountdown(msg.n); if (msg.n !== null) setBusy(true); if (msg.n) setStatus(`Siap... ${msg.n}`); }
    if (msg.type === "shoot") { guestShoot(msg.shotIndex); }
    if (msg.type === "capture") { hostReceiveCapture(msg); }
    if (msg.type === "strip") {
      const ps = (msg.photos || []).map((p) => ({ still: p.still, videoUrl: p.video ? URL.createObjectURL(dataURLToBlob(p.video)) : null }));
      cleanupPhotos(photosRef.current);
      setPhotos(ps);
      setRecording(false);
      setBusy(false);
      setCountdown(null);
      setStatus("Strip siap!");
    }
    if (msg.type === "reset") {
      cleanupPhotos(photosRef.current);
      setPhotos([]); setAutoPlay(false); setHolding(null); setNotice(""); setCountdown(null); setBusy(false); setStatus("Host mengulang sesi.");
    }
  }

  function wireConn(conn, isHost, localStream) {
    connRef.current = conn;
    conn.on("data", handleMsg);
    conn.on("open", () => {
      setConnected(true);
      setStatus(isHost ? "Pasangan terhubung. Siap jepret!" : "Terhubung ke host.");
      if (!isHost) conn.send({ type: "guest-ready" });
    });
    conn.on("close", () => { setConnected(false); setStatus("Koneksi terputus."); });
    conn.on("error", () => { setConnected(false); setStatus("Koneksi error."); });

    conn.peerConnection && (conn.peerConnection.onconnectionstatechange = () => {
      const s = conn.peerConnection?.connectionState;
      if (s === "disconnected" || s === "failed" || s === "closed") { setConnected(false); setStatus("Koneksi terputus."); }
    });
  }

  async function createRoom() {
    setError(""); setNotice(""); setRequesting(true);
    try {
      const stream = await ensureCamera();
      const { default: Peer } = await import("peerjs");
      const code = roomCode();
      const peer = new Peer();
      peerRef.current = peer;
      setRole("host"); setRoom(code); setStatus("Membuat room...");
      peer.on("open", (id) => { setHostPeerId(id); setStatus(`Kode room: ${code}. Menunggu pasangan...`); });
      peer.on("call", (call) => {
        callRef.current = call;
        call.answer(stream);
        call.on("stream", (rs) => { remoteStreamRef.current = rs; attachVideo(remoteRef, rs); });
      });
      peer.on("connection", (conn) => { wireConn(conn, true, stream); });
      peer.on("error", (e) => setError(e.message || "Peer error."));
    } catch (e) {
      setError(e.message || "Gagal membuat room.");
    } finally { setRequesting(false); }
  }

  async function joinRoom() {
    const raw = joinCode.trim();
    const params = new URLSearchParams(raw.includes("?") ? raw.split("?")[1] : window.location.search);
    const hostId = params.get("peer") || "";
    const code = (params.get("room") || raw).toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 8);
    if (!hostId) { setError("Minta host kirim link penuh (berisi peer)."); return; }
    setError(""); setNotice(""); setRequesting(true);
    try {
      const stream = await ensureCamera();
      const { default: Peer } = await import("peerjs");
      const peer = new Peer();
      peerRef.current = peer;
      setRole("guest"); setRoom(code); setStatus("Menghubungkan...");
      peer.on("open", () => {
        const call = peer.call(hostId, stream);
        callRef.current = call;
        call.on("stream", (rs) => { remoteStreamRef.current = rs; attachVideo(remoteRef, rs); });
        const conn = peer.connect(hostId, { reliable: true });
        wireConn(conn, false, stream);
      });
      peer.on("error", (e) => setError(e.message || "Gagal join room."));
    } catch (e) {
      setError(e.message || "Gagal join room.");
    } finally { setRequesting(false); }
  }

  function captureStill() {
    const video = videoRef.current;
    const canvas = canvasRef.current;
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    canvas.getContext("2d").drawImage(video, 0, 0);
    triggerFlash();
    return canvas.toDataURL("image/png");
  }

  async function localCapture() {
    const still = captureStill();
    const clip = await captureClip(streamRef.current);
    return { still, videoUrl: clip ? URL.createObjectURL(clip) : null, videoBlob: clip };
  }

  async function guestShoot(shotIndex) {
    setRecording(true); setStatus(`Jepret ${shotIndex + 1}/3...`);
    try {
      send({ type: "capture", shotIndex, still: captureStill() });
      setStatus("Foto terkirim. Menunggu host...");
    } catch { setNotice("Gagal mengambil foto."); }
    finally { setRecording(false); }
  }

  async function hostReceiveCapture(msg) {
    pendingGuestRef.current[msg.shotIndex] = { still: msg.still };
    tryCompose(msg.shotIndex);
  }

  const pendingHostRef = useRef({});
  const pendingGuestRef = useRef({});

  async function tryCompose(shotIndex) {
    const hostP = pendingHostRef.current[shotIndex];
    const guestP = pendingGuestRef.current[shotIndex];
    if (!hostP || !guestP) return;
    const still = await composeSplit(hostP.still, guestP.still);
    const videoUrl = hostP.videoUrl || guestP.videoUrl;
    const videoBlob = hostP.videoBlob || guestP.videoBlob;
    const next = [...photosRef.current];
    next[shotIndex] = { still, videoUrl, videoBlob };
    cleanupPhotos(photosRef.current.filter((_, i) => i === shotIndex));
    setPhotos(next);
    if (next.filter(Boolean).length === 3) {
      const payload = await Promise.all(next.map(async (p) => ({ still: p.still, video: p.videoBlob ? await blobToDataURL(p.videoBlob) : null })));
      send({ type: "strip", photos: payload });
      setBusy(false); setStatus("Strip siap!");
    } else {
      setStatus(`Foto ${next.filter(Boolean).length}/3 selesai.`);
    }
  }

  async function shootSolo() {
    const video = videoRef.current;
    const canvas = canvasRef.current;
    const stream = streamRef.current;
    if (!cameraReady || !video?.videoWidth || !canvas || !stream) return;
    const still = captureStill();
    const clip = await captureClip(stream);
    setPhotos([...photosRef.current, { still, videoUrl: clip ? URL.createObjectURL(clip) : null, videoBlob: clip }]);
  }

  async function shootLdr(shotIndex) {
    setStatus(`Jepret ${shotIndex + 1}/3...`);
    send({ type: "shoot", shotIndex });
    try {
      const still = captureStill();
      const clip = await captureSplitClip(videoRef.current, remoteRef.current);
      pendingHostRef.current[shotIndex] = clip
        ? { still, videoUrl: URL.createObjectURL(clip), videoBlob: clip }
        : await localCapture();
      tryCompose(shotIndex);
    } catch { setNotice("Gagal mengambil foto."); setBusy(false); }
  }

  async function startSession() {
    if (recording || busy || photos.length >= 3) return;
    if (mode === "ldr" ? role !== "host" || !connected : !cameraReady) return;
    setBusy(true); setNotice("");
    try {
      for (let shotIndex = photosRef.current.length; shotIndex < 3; shotIndex++) {
        for (let n = 3; n > 0; n--) {
          setCountdown(n);
          if (mode === "ldr") send({ type: "countdown", n });
          await wait(1000);
        }
        setCountdown(null);
        if (mode === "ldr") send({ type: "countdown", n: null });
        if (mode === "ldr") await shootLdr(shotIndex);
        else await shootSolo();
      }
    } finally {
      setCountdown(null);
      if (mode === "ldr") send({ type: "countdown", n: null });
      if (mode !== "ldr") setBusy(false);
    }
  }

  function reset() {
    cleanupPhotos(photos);
    setPhotos([]); setAutoPlay(false); setHolding(null); setNotice(""); setCountdown(null);
    pendingHostRef.current = {}; pendingGuestRef.current = {};
    if (mode === "ldr" && role === "host") send({ type: "reset" });
  }

  function startHold(index) {
    const video = liveRefs.current[index];
    if (autoPlay || holding === index || !video || !photos[index]?.videoUrl) return;
    setHolding(index); video.currentTime = 0; video.play().catch(() => {});
  }
  function endHold(index) {
    if (autoPlay) return;
    setHolding((c) => (c === index ? null : c));
    const video = liveRefs.current[index];
    if (video) { video.pause(); video.currentTime = 0; }
  }

  async function renderStrip(width) {
    const items = photosRef.current;
    const slotHeight = Math.round((width * 3) / 4);
    const canvas = document.createElement("canvas");
    canvas.width = width; canvas.height = slotHeight * 3;
    const ctx = canvas.getContext("2d");
    const imgs = await Promise.all(items.map(async (p) => { const img = new Image(); img.src = p.still; await img.decode(); return img; }));
    imgs.forEach((img, i) => ctx.drawImage(img, 0, i * slotHeight, width, slotHeight));
    return { canvas, ctx, slotHeight };
  }

  async function downloadPng() {
    if (photos.length !== 3) return;
    const { canvas } = await renderStrip(photos[0].still ? (await (async()=>{const i=new Image();i.src=photos[0].still;await i.decode();return i.naturalWidth;})()) : 1200);
    const link = document.createElement("a");
    link.href = canvas.toDataURL("image/png");
    link.download = `photobox-${new Date().toISOString().replace(/[:.]/g, "-")}.png`;
    link.click();
  }

  async function downloadGif() {
    if (photos.length !== 3 || photos.some((p) => !p.videoUrl) || busy) return;
    const videos = liveRefs.current;
    setBusy(true); setNotice("");
    try {
      videos.forEach((v) => v?.pause());
      await Promise.all(videos.map(async (v) => { if (v.readyState < 1) await new Promise((r) => v.addEventListener("loadedmetadata", r, { once: true })); }));
      const width = 320;
      const slotHeight = Math.round((width * 3) / 4);
      const canvas = document.createElement("canvas");
      canvas.width = width; canvas.height = slotHeight * 3;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      const gif = GIFEncoder();
      const delay = Math.round(CLIP_MS / FRAMES);
      for (let loop = 0; loop < LOOPS; loop++) {
        for (let step = 0; step < FRAMES; step++) {
          for (let i = 0; i < 3; i++) {
            const v = videos[i];
            const dur = Number.isFinite(v.duration) ? v.duration : CLIP_MS / 1000;
            const t = Math.min((step / FRAMES) * (CLIP_MS / 1000), Math.max(0, dur - 0.05));
            await seekTo(v, t);
            ctx.drawImage(v, 0, i * slotHeight, width, slotHeight);
          }
          const { data } = ctx.getImageData(0, 0, width, canvas.height);
          const palette = quantize(data, 256);
          gif.writeFrame(applyPalette(data, palette), width, canvas.height, { palette, delay });
        }
      }
      gif.finish();
      const url = URL.createObjectURL(new Blob([gif.bytes()], { type: "image/gif" }));
      const a = document.createElement("a"); a.href = url; a.download = `photobox-${new Date().toISOString().replace(/[:.]/g, "-")}.gif`; a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (e) { setNotice(e.message || "Gagal membuat GIF."); }
    finally { setBusy(false); if (autoPlay) videos.forEach((v) => v?.play().catch(() => {})); }
  }

  async function downloadVideo() {
    if (photos.length !== 3 || photos.some((p) => !p.videoUrl) || busy) return;
    const videos = liveRefs.current;
    setBusy(true); setNotice("");
    try {
      videos.forEach((v) => v?.pause());
      await Promise.all(videos.map(async (v) => { if (v.readyState < 1) await new Promise((r) => v.addEventListener("loadedmetadata", r, { once: true })); }));
      const width = 480;
      const slotHeight = Math.round((width * 3) / 4);
      const canvas = document.createElement("canvas");
      canvas.width = width; canvas.height = slotHeight * 3;
      const ctx = canvas.getContext("2d");
      const mimeType = recorderMimeType();
      if (!canvas.captureStream || !mimeType) throw new Error("Browser ini tidak mendukung unduhan video.");
      const recorder = new MediaRecorder(canvas.captureStream(30), { mimeType });
      const chunks = [];
      recorder.ondataavailable = (e) => e.data.size && chunks.push(e.data);
      const stopped = new Promise((r) => { recorder.onstop = r; });
      recorder.start();
      for (let loop = 0; loop < LOOPS; loop++) {
        await Promise.all(videos.map((v) => seekTo(v, 0)));
        await Promise.all(videos.map((v) => v.play().catch(() => {})));
        await new Promise((resolve) => {
          const start = performance.now();
          const tick = () => {
            for (let i = 0; i < 3; i++) ctx.drawImage(videos[i], 0, i * slotHeight, width, slotHeight);
            if (performance.now() - start >= CLIP_MS) { videos.forEach((v) => v.pause()); resolve(); }
            else requestAnimationFrame(tick);
          };
          tick();
        });
      }
      recorder.stop(); await stopped;
      const ext = mimeType.includes("mp4") ? "mp4" : "webm";
      const url = URL.createObjectURL(new Blob(chunks, { type: mimeType }));
      const a = document.createElement("a"); a.href = url; a.download = `photobox-${new Date().toISOString().replace(/[:.]/g, "-")}.${ext}`; a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (e) { setNotice(e.message || "Gagal membuat video."); }
    finally { setBusy(false); if (autoPlay) videos.forEach((v) => v?.play().catch(() => {})); }
  }

  const shareLink = role === "host" && room && hostPeerId ? `${typeof window !== "undefined" ? window.location.origin : ""}/photobox?room=${room}&peer=${hostPeerId}` : "";
  const taking = (busy || countdown !== null || recording) && photos.length < 3;

  return (
    <main className={`page${mode === "ldr" && role ? " ldr-page" : ""}`}>
      <h1>Photobox</h1>
      <p className="hint">{mode === "ldr" ? "Mode LDR: 2 orang, 1 strip, 3 foto otomatis." : "Izinkan kamera, lalu sekali jepret untuk 3 foto otomatis."}</p>

      <div className="mode-picker">
        <button type="button" className={`frame-option${mode === "solo" ? " selected" : ""}`} onClick={() => { if (recording || busy) return; setMode("solo"); setRole(null); setConnected(false); setStatus(""); }}>Solo</button>
        <button type="button" className={`frame-option${mode === "ldr" ? " selected" : ""}`} onClick={() => { if (recording || busy) return; setMode("ldr"); }}>LDR</button>
      </div>

      {mode === "ldr" && !role && (
        <div className="ldr-setup">
          <button type="button" className="primary" onClick={createRoom} disabled={requesting}>{requesting ? "Memuat..." : "Buat Room (Host)"}</button>
          <div className="join-row">
            <input className="code-input" value={joinCode} onChange={(e) => setJoinCode(e.target.value)} placeholder="Tempel link dari host" />
            <button type="button" onClick={joinRoom} disabled={requesting}>Join</button>
          </div>
          <p className="hint small">Host yang menekan tombol jepret. Guest buka link penuh dari host.</p>
        </div>
      )}

      {mode === "ldr" && role && (
        <div className="ldr-setup">
          <div className="room-info">
            <span className="room-badge">{role === "host" ? "HOST" : "GUEST"}</span>
            {room && <span>Room: <b>{room}</b></span>}
            <span className={`conn ${connected ? "on" : ""}`}>{connected ? "Terhubung" : "Menunggu..."}</span>
          </div>
          {shareLink && !connected && (
            <div className="share-row">
              <input className="code-input" value={shareLink} readOnly onFocus={(e) => e.target.select()} />
              <button type="button" onClick={() => navigator.clipboard?.writeText(shareLink)}>Salin</button>
            </div>
          )}
          {status && <p className="hint small">{status}</p>}
        </div>
      )}

      {mode === "ldr" ? (
        <div className="ldr-stage">
          <div className={`frame ldr-frame${taking ? " shooting" : ""}`}>
            <div className="frame-inner">
              {Array.from({ length: 3 }, (_, slot) => {
                if (photos[slot]) return taking ? null : (
                  <button key={`p-${slot}`} type="button" className="photo-slot" aria-label={`Foto ${slot + 1}`} onPointerDown={() => startHold(slot)} onPointerUp={() => endHold(slot)} onPointerLeave={() => endHold(slot)} onPointerCancel={() => endHold(slot)} onBlur={() => endHold(slot)}>
                    <img className="media" src={photos[slot].still} alt={`Foto ${slot + 1}`} />
                    {photos[slot].videoUrl && <><span className="live-badge">LIVE</span><video ref={(el) => { liveRefs.current[slot] = el; }} className={`live${autoPlay || holding === slot ? " visible" : ""}`} src={photos[slot].videoUrl} muted loop playsInline preload="auto" /></>}
                  </button>
                );
                if (slot === photos.length) return (
                  <div key="live-split" className="split-live">
                    <video ref={bindLocal} className="media split-video" autoPlay playsInline muted />
                    <video ref={bindRemote} className="media split-video" autoPlay playsInline muted />
                  </div>
                );
                return taking ? null : <div key={`e-${slot}`} className="slot" />;
              })}
            </div>
            {countdown && <span className="countdown">{countdown}</span>}
          </div>
        </div>
      ) : (
        <div className={`frame${taking ? " shooting" : ""}`}>
          <div className="frame-inner">
            {error ? <p className="error">{error}</p> : taking ? (
              <video key="preview" ref={bindLocal} className="media" autoPlay playsInline muted />
            ) : Array.from({ length: 3 }, (_, slot) => {
              if (photos[slot]) return (
                <button key={`photo-${slot}`} type="button" className="photo-slot" aria-label={`Foto ${slot + 1}, tahan untuk memutar`} onPointerDown={() => startHold(slot)} onPointerUp={() => endHold(slot)} onPointerLeave={() => endHold(slot)} onPointerCancel={() => endHold(slot)} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); startHold(slot); } }} onKeyUp={() => endHold(slot)} onBlur={() => endHold(slot)}>
                  <img className="media" src={photos[slot].still} alt={`Foto ${slot + 1}`} />
                  {photos[slot].videoUrl && <><span className="live-badge">LIVE</span><video ref={(el) => { liveRefs.current[slot] = el; }} className={`live${autoPlay || holding === slot ? " visible" : ""}`} src={photos[slot].videoUrl} muted loop playsInline preload="auto" /></>}
                </button>
              );
              if (slot === photos.length) return <video key="preview" ref={bindLocal} className="media" autoPlay playsInline muted />;
              return <div key={`empty-${slot}`} className="slot" />;
            })}
          </div>
          {countdown && <span className="countdown">{countdown}</span>}
        </div>
      )}

      <div className="actions">
        {error && mode === "solo" ? (
          <button type="button" className="primary" onClick={startCamera} disabled={requesting}>{requesting ? "Meminta izin…" : "Coba lagi"}</button>
        ) : mode === "solo" && !cameraReady ? (
          <button type="button" className="primary" onClick={startCamera} disabled={requesting}>{requesting ? <><span className="spinner" aria-hidden="true" />Meminta izin…</> : "Izinkan Kamera"}</button>
        ) : photos.length === 3 ? (
          <>
            <button type="button" onClick={reset}>Ulangi</button>
            <button type="button" onClick={() => setAutoPlay(!autoPlay)}>{autoPlay ? "Hentikan auto-play" : "Auto-play"}</button>
            <button type="button" onClick={downloadPng}>Download PNG</button>
            <button type="button" onClick={downloadGif} disabled={busy || photos.some((p) => !p.videoUrl)}>{busy ? "Membuat…" : "Download GIF"}</button>
            <button type="button" className="primary" onClick={downloadVideo} disabled={busy || photos.some((p) => !p.videoUrl)}>{busy ? "Membuat…" : "Download Video"}</button>
          </>
        ) : mode === "ldr" ? (
          role === "host" ? (
            <button type="button" className="primary" onClick={startSession} disabled={!connected || busy}>
              {busy ? <><span className="spinner" aria-hidden="true" />Memproses…</> : "Mulai Jepret (3x)"}
            </button>
          ) : <p className="hint small">{connected ? "Menunggu host jepret..." : "Menunggu koneksi..."}</p>
        ) : (
          <button type="button" className="primary" onClick={startSession} disabled={busy}>{busy ? <><span className="spinner" aria-hidden="true" />Memproses…</> : "Mulai Jepret (3x)"}</button>
        )}
      </div>
      {notice && <p className="notice">{notice}</p>}
      <canvas ref={canvasRef} hidden />
      {flash && <div className="flash" aria-hidden="true" />}
    </main>
  );
}
