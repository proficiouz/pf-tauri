"use client";
import { useCallback, useEffect, useRef, useState } from 'react';
import { recordingKey, recoverRecording, retainRecording, releaseRecording, markActiveRecording } from '@/lib/durable-recordings';
import { getVolume, setVolume } from '@/lib/volume';

export interface MediaPhase { startedAt: string; prepEndsAt: string; expiresAt: string; plays: number; serverTime: string; playLimit: number }
function seconds(iso: string, offset: number) { return Math.max(0, Math.ceil((Date.parse(iso) - Date.now() - offset)/1000)); }
function fmtClock(sec: number) { const t = Math.max(0, Math.round(sec)); return `${Math.floor(t/60)}:${String(t%60).padStart(2,'0')}`; }

/** Server grants each play; only volume is adjustable during timed playback. */
export function MultilevelListening({ prepare, play, load }: {
  prepare: () => Promise<MediaPhase>; play: () => Promise<MediaPhase>; load: () => Promise<Blob>;
}) {
  const [phase, setPhase] = useState<MediaPhase | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [left, setLeft] = useState(0);
  const [src, setSrc] = useState<string | null>(null);
  const audio = useRef<HTMLAudioElement>(null);
  const offset = useRef(0);
  const blobUrl = useRef<string | null>(null);
  const [playing, setPlaying] = useState(false);
  const [vol, setVol] = useState(() => getVolume() / 100);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  useEffect(() => () => { if (blobUrl.current) URL.revokeObjectURL(blobUrl.current); }, []);
  useEffect(() => {
    if (!phase) return;
    const tick = () => { const remaining = seconds(playing ? phase.expiresAt : phase.prepEndsAt, offset.current); setLeft(remaining); if (playing && remaining === 0) setPlaying(false); };
    tick(); const id = window.setInterval(tick, 250); return () => clearInterval(id);
  }, [phase, playing]);
  async function start() {
    setBusy(true); setError(null);
    try { const next = await prepare(); offset.current = Date.parse(next.serverTime)-Date.now(); setPhase(next); setPlaying(next.plays > 0 && seconds(next.expiresAt, offset.current) > 0); }
    catch (e) { setError(e instanceof Error ? e.message : 'Unable to prepare audio'); }
    finally { setBusy(false); }
  }
  async function playAudio() {
    setBusy(true); setError(null);
    try {
      const next = await play(); setPhase(next); offset.current = Date.parse(next.serverTime)-Date.now();
      if (!blobUrl.current) { blobUrl.current = URL.createObjectURL(await load()); setSrc(blobUrl.current); }
      const el = audio.current;
      if (!el) throw new Error('Audio element unavailable');
      el.src = blobUrl.current; el.currentTime = 0; el.volume = getVolume() / 100; setCurrentTime(0); await el.play(); setPlaying(true);
    } catch (e) { setError(e instanceof Error ? e.message : 'Audio failed to load or play. Contact your supervisor.'); }
    finally { setBusy(false); }
  }
  const volumeControl = <label className="exam-vol">🔊 Volume <input aria-label="Audio volume" aria-valuetext={`${Math.round(vol * 100)}%`} type="range" min="0" max="1" step="0.05" value={vol} onChange={(e) => { const v = Number(e.target.value); setVol(v); if (audio.current) audio.current.volume = v; setVolume(Math.round(v * 100)); }} /></label>;
  const playDisabled = busy || playing || left > 0 || (phase != null && phase.plays >= phase.playLimit);
  return <div className="exam-audio mlist-card">
    <div className="lst-head">
      <p className="lst-eyebrow">Listening</p>
      <span className="lst-status" role="status">
        <span className="lst-eq" data-active={playing} aria-hidden="true"><span /><span /><span /><span /></span>
        {playing ? 'Now playing' : phase ? (left > 0 ? 'Preview' : 'Ready') : ''}
      </span>
    </div>
    <audio ref={audio} src={src ?? undefined} preload="metadata" onEnded={() => setPlaying(false)} onError={() => { setPlaying(false); setError('Audio failed to play. Contact your supervisor.'); }} onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)} onLoadedMetadata={(e) => { setDuration(Number.isFinite(e.currentTarget.duration) ? e.currentTarget.duration : 0); e.currentTarget.volume = getVolume() / 100; }} className="lst-hidden-audio"><track kind="captions" /></audio>
    {!phase ? <>
      <button type="button" className="exam-btn-primary lst-play" disabled={busy} onClick={() => void start()}>Preview this part</button>
      <div className="exam-audio-row lst-controls">{volumeControl}</div>
    </> : <>
      <p className="mlist-meta" role="status">{playing ? 'Playing' : left > 0 ? 'Preview' : 'Ready'} · {left}s · {phase.plays}/{phase.playLimit} plays</p>
      <div className="exam-audio-row lst-controls">
        <button type="button" className="exam-btn-primary lst-play" disabled={playDisabled} aria-label="Play audio" onClick={() => void playAudio()}>Play audio</button>
        <div className="lst-progress-wrap">
          <progress className="lst-progress" value={duration > 0 ? Math.min(currentTime, duration) : 0} max={duration || 1} aria-label="Playback progress — read-only: timed listening cannot be paused or rewound" />
          <div className="lst-times" aria-hidden="true"><span>{fmtClock(currentTime)}</span><span>{fmtClock(duration)}</span></div>
        </div>
        {volumeControl}
      </div>
      <p className="exam-audio-note lst-lock">🔒 Timed listening: volume only — the recording plays once and cannot be paused or rewound.</p>
    </>}
    <div className="lst-statusline">
      {busy && <p role="status">Loading audio…</p>}
      {error && <div className="exam-audio-error lst-error" role="alert"><span>{error}</span>{phase && <button type="button" className="lst-retry" disabled={playDisabled} aria-label="Retry playing the audio" onClick={() => void playAudio()}>Retry</button>}</div>}
    </div>
  </div>;
}

/** Microphone preflight, server timing, durable takes and upload acknowledgement. */
export function MultilevelRecorder({ attemptId, questionId, timed, initialHasAudio, startPhase, upload, onUploaded }: {
  attemptId: string; questionId: string; timed: boolean; initialHasAudio: boolean;
  startPhase: () => Promise<MediaPhase>; upload: (blob: Blob) => Promise<unknown>; onUploaded?: () => void;
}) {
  const key = recordingKey(attemptId, questionId);
  const [status, setStatus] = useState('idle');
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<Blob | null>(null);
  const [recorded, setRecorded] = useState(initialHasAudio);
  const [phase, setPhase] = useState<MediaPhase | null>(null);
  const [left, setLeft] = useState(0);
  const [level, setLevel] = useState(0);
  const stream = useRef<MediaStream | null>(null);
  const recorder = useRef<MediaRecorder | null>(null);
  const offset = useRef(0);
  const uploadRef = useRef(upload); uploadRef.current = upload;
  const context = useRef<AudioContext | null>(null);
  const onUploadedRef = useRef(onUploaded); onUploadedRef.current = onUploaded;
  const retainedRef = useRef<Blob | null>(null);
  const uploading = useRef(false);
  const busy = useRef(false);
  const aliveRef = useRef(true);
  const stage = useCallback((next: string) => {
    busy.current = ['checking','starting','preparing','recording','finalizing','uploading'].includes(next);
    markActiveRecording(key, busy.current);
    setStatus(next);
  }, [key]);
  const closeMicrophone = useCallback(() => {
    stream.current?.getTracks().forEach((t) => t.stop());
    stream.current = null;
    const ctx = context.current; context.current = null;
    if (ctx && ctx.state !== 'closed') void ctx.close().catch(() => undefined);
  }, []);
  async function send(blob: Blob) {
    if (uploading.current) return;
    uploading.current = true; stage('uploading'); setError(null);
    try { await uploadRef.current(blob); await releaseRecording(key); retainedRef.current = null; setPending(null); setRecorded(true); stage('saved'); onUploadedRef.current?.(); window.dispatchEvent(new CustomEvent("multilevel:recording-uploaded", { detail: { attemptId, questionId } })); }
    catch (e) { stage('retry'); setError(e instanceof Error ? e.message : 'Upload failed. Your recording is retained; retry upload.'); }
    finally { uploading.current = false; }
  }
  const sendRef = useRef(send); sendRef.current = send;
  useEffect(() => {
    let alive = true;
    aliveRef.current = true;
    void recoverRecording(key).then((blob) => { if (alive && blob) { retainedRef.current = blob; setPending(blob); setStatus('retry'); } }).catch(() => { if (alive) setError('Local recording recovery is unavailable.'); });
    const retry = () => { if (retainedRef.current) void sendRef.current(retainedRef.current); };
    window.addEventListener('online', retry);
    return () => { alive = false; aliveRef.current = false; window.removeEventListener('online', retry); if (recorder.current?.state === 'recording') { stage('finalizing'); recorder.current.stop(); } else markActiveRecording(key, false); closeMicrophone(); };
  }, [key, stage, closeMicrophone]);
  useEffect(() => {
    if (!phase) return;
    const id = window.setInterval(() => {
      const remaining = seconds(status === 'preparing' ? phase.prepEndsAt : phase.expiresAt, offset.current); setLeft(remaining);
      if (seconds(phase.prepEndsAt, offset.current) <= 0 && status === 'preparing') beginRecording();
      if (seconds(phase.expiresAt, offset.current) <= 0 && recorder.current?.state === 'recording') { stage('finalizing'); recorder.current.stop(); }
    }, 200);
    return () => clearInterval(id);
    // beginRecording uses refs; phase/status identify the current stage.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, status]);
  async function preflight() {
    if (busy.current) return;
    stage('checking'); setError(null);
    try {
      closeMicrophone();
      if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') throw new Error('Microphone recording is unavailable on this device.');
      stream.current = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (!aliveRef.current) { closeMicrophone(); markActiveRecording(key, false); return; }
      if (!MediaRecorder.isTypeSupported('audio/webm') && !MediaRecorder.isTypeSupported('audio/mp4')) throw new Error('Recording format is unsupported');
      stage('ready');
      const ctx = new AudioContext(); context.current = ctx;
      const analyser = ctx.createAnalyser(); ctx.createMediaStreamSource(stream.current).connect(analyser);
      const buffer = new Uint8Array(analyser.fftSize);
      const meter = () => { if (context.current !== ctx || ctx.state === 'closed') return; analyser.getByteTimeDomainData(buffer); setLevel(Math.max(...buffer.map((v) => Math.abs(v-128))) / 128); requestAnimationFrame(meter); };
      meter();
    } catch (e) {
      closeMicrophone(); stage('idle');
      const name = e instanceof Error ? e.name : '';
      setError(name === 'NotAllowedError' ? 'Microphone permission denied. Allow microphone access and retry.' : name === 'NotFoundError' ? 'No microphone was found. Connect a microphone and retry.' : e instanceof Error ? e.message : 'Microphone unavailable');
    }
  }
  function beginRecording() {
    if (!stream.current || recorder.current?.state === 'recording') return;
    try {
    const mimeType = MediaRecorder.isTypeSupported('audio/webm') ? 'audio/webm' : 'audio/mp4';
    const mr = new MediaRecorder(stream.current, { mimeType }); recorder.current = mr;
    const chunks: Blob[] = [];
    mr.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
    mr.onerror = () => { stage('finalizing'); setError('Recording failed. Check your microphone.'); if (mr.state === 'recording') mr.stop(); };
    mr.onstop = () => {
      stage('finalizing'); closeMicrophone();
      const blob = new Blob(chunks, { type: mr.mimeType });
      if (!blob.size) { stage('idle'); setError('The microphone produced an empty recording. Check the device and contact your supervisor for a timed retry.'); return; }
      retainedRef.current = blob; setPending(blob);
      void retainRecording(key, blob).then(() => sendRef.current(blob)).catch(() => { stage('retry'); setError('Could not persist the take locally. Keep this page open and retry upload.'); });
    };
    mr.start(1000); stage('recording');
    } catch (e) { closeMicrophone(); stage('idle'); setError(e instanceof Error ? e.message : 'Recording could not start'); }
  }
  async function start() {
    if (busy.current) return;
    stage('starting'); setError(null);
    try { const next = await startPhase(); offset.current = Date.parse(next.serverTime)-Date.now(); setPhase(next);
      if (timed && seconds(next.expiresAt, offset.current) <= 0) throw new Error('This speaking response has expired.');
      if (timed) stage('preparing'); else beginRecording();
    } catch (e) { closeMicrophone(); stage('idle'); setError(e instanceof Error ? e.message : 'Could not start speaking task'); }
  }
  return <div className="my-3 space-y-2 rounded-lg border border-current/20 p-3">
    <p role="status">{recorded ? 'Recording uploaded' : status} {phase && `${left}s remaining`}</p>
    {!pending && !(timed && recorded) && <>
      <button type="button" disabled={['checking','starting','preparing','recording','finalizing','uploading'].includes(status)} onClick={() => void preflight()}>Test microphone</button>
      {status === 'ready' && <><meter aria-label="Microphone input level" min="0" max="1" value={level} /><p>Speak and check that the meter responds.</p><button type="button" onClick={() => void start()}>Start response</button></>}
      {status === 'recording' && !timed && <button type="button" onClick={() => recorder.current?.stop()}>Stop recording</button>}
    </>}
    {pending && <button type="button" disabled={status === 'uploading'} onClick={() => void send(pending)}>Retry upload of saved recording</button>}
    {error && <p role="alert">{error}</p>}
  </div>;
}
