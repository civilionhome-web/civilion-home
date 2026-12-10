import { useEffect, useRef, useState } from 'react';
import { supabase } from '../lib/supabase';

// EZVIZ cameras: the "ezviz" Edge Function hands out a short-lived key (staff: all cameras,
// clients: only their own site). Keys are kept for 30 minutes per project.
const ezvizKeys = {};
async function ezvizKey(projectId) {
  const k = ezvizKeys[projectId];
  if (k && Date.now() - k.at < 30 * 60 * 1000) return k;
  const { data, error } = await supabase.functions.invoke('ezviz', { body: { project_id: projectId } });
  if (error) {
    let msg = 'Could not open the camera.';
    try { msg = (await error.context.json()).error || msg; } catch { /* keep the plain message */ }
    throw new Error(msg);
  }
  ezvizKeys[projectId] = { ...data, at: Date.now() };
  return ezvizKeys[projectId];
}

function EzvizView({ camera }) {
  const holder = useRef(null);
  const [err, setErr] = useState('');
  const id = `ezv-${camera.id.replace(/-/g, '')}`;
  useEffect(() => {
    let player; let dead = false;
    setErr('');
    const offline = () => !dead && setErr('The camera is offline right now. Please try again in a few minutes.');
    (async () => {
      try {
        const [{ accessToken, domain }, mod] = await Promise.all([ezvizKey(camera.project_id), import('ezuikit-js')]);
        if (dead || !holder.current) return;
        const w = holder.current.clientWidth || 360;
        const h = holder.current.clientHeight || Math.round((w * 9) / 16);
        player = new mod.EZUIKitPlayer({
          id, url: camera.url, accessToken, template: 'simple', width: w, height: h,
          env: { domain }, handleError: offline,
        });
        try { player.on?.('error', offline); } catch { /* older players have no events */ }
      } catch (e) { if (!dead) setErr(e.message || 'Could not open the camera.'); }
    })();
    return () => { dead = true; try { player?.destroy?.(); } catch { /* already gone */ } };
  }, [camera.id, camera.url, camera.project_id, id]);
  return (
    <>
      <div id={id} ref={holder} className="ezviz-holder" />
      {err && <div className="overlay-msg" style={{ background: 'rgba(0,0,0,0.75)' }}>{err}</div>}
    </>
  );
}

// Plays a site camera. Four kinds:
//  hls   – a .m3u8 live stream (from MediaMTX, a camera cloud service, etc.)
//  embed – a page made for embedding (YouTube Live unlisted, camera cloud player)
//  image – a snapshot image link that the camera refreshes; reloaded every 10 s
//  ezviz – an EZVIZ camera, played with EZVIZ's web player (url = ezopen://... address)
export default function VideoPlayer({ camera, onFullscreenRef }) {
  const box = useRef(null);
  const video = useRef(null);
  const [err, setErr] = useState('');
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (onFullscreenRef) onFullscreenRef.current = () => box.current?.requestFullscreen?.();
  }, [onFullscreenRef]);

  useEffect(() => {
    setErr('');
    if (!camera || camera.stream_type !== 'hls') return;
    const el = video.current;
    let hls;
    let cancelled = false;
    if (el.canPlayType('application/vnd.apple.mpegurl')) {
      el.src = camera.url; // Safari / iPhone play HLS natively
      el.play().catch(() => {});
    } else {
      import('hls.js').then(({ default: Hls }) => {
        if (cancelled) return;
        if (!Hls.isSupported()) { setErr('This browser cannot play the live stream.'); return; }
        hls = new Hls({ liveDurationInfinity: true, lowLatencyMode: true });
        hls.loadSource(camera.url);
        hls.attachMedia(el);
        hls.on(Hls.Events.MANIFEST_PARSED, () => el.play().catch(() => {}));
        hls.on(Hls.Events.ERROR, (_e, data) => {
          if (data.fatal) setErr('The camera is offline right now. Please try again in a few minutes.');
        });
      });
    }
    return () => { cancelled = true; if (hls) hls.destroy(); el.removeAttribute('src'); el.load(); };
  }, [camera]);

  useEffect(() => {
    if (camera?.stream_type !== 'image') return;
    const t = setInterval(() => setTick((n) => n + 1), 10000);
    return () => clearInterval(t);
  }, [camera]);

  if (!camera) {
    return <div className="video-box" ref={box}><div className="overlay-msg">No camera has been set up for this site yet.</div></div>;
  }

  const sep = camera.url.includes('?') ? '&' : '?';
  return (
    <div className="video-box" ref={box}>
      {camera.stream_type === 'hls' && <video ref={video} muted playsInline controls autoPlay />}
      {camera.stream_type === 'embed' && (
        <iframe src={camera.url} title={`Live camera: ${camera.name}`} allow="autoplay; fullscreen; picture-in-picture" allowFullScreen />
      )}
      {camera.stream_type === 'ezviz' && <EzvizView camera={camera} />}
      {camera.stream_type === 'image' && (
        <img src={`${camera.url}${sep}t=${tick}`} alt={`Latest view: ${camera.name}`} onError={() => setErr('The camera is offline right now.')} />
      )}
      {err && <div className="overlay-msg" style={{ background: 'rgba(0,0,0,0.75)' }}>{err}</div>}
    </div>
  );
}
