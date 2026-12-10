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

// EZVIZ camera shared to the client's own EZVIZ account: the video plays in the EZVIZ app.
const EZVIZ_ANDROID = 'com.ezviz';
const EZVIZ_IOS = 'https://apps.apple.com/app/ezviz/id886947564';
const EZVIZ_PLAY = `https://play.google.com/store/apps/details?id=${EZVIZ_ANDROID}`;
function openEzvizApp() {
  const ua = navigator.userAgent || '';
  if (/android/i.test(ua)) {
    // opens the EZVIZ app if installed, otherwise its Play Store page
    window.location.href = `intent://#Intent;package=${EZVIZ_ANDROID};S.browser_fallback_url=${encodeURIComponent(EZVIZ_PLAY)};end`;
  } else if (/iphone|ipad|ipod/i.test(ua) || (/macintosh/i.test(ua) && navigator.maxTouchPoints > 1)) {
    window.location.href = EZVIZ_IOS; // the App Store shows "Open" when the app is installed
  } else {
    window.open(EZVIZ_PLAY, '_blank', 'noopener');
  }
}

function EzvizAppCard({ camera }) {
  const [help, setHelp] = useState(false);
  return (
    <div className="ezviz-app-card">
      <div className="ezviz-app-title">{camera.name}</div>
      <div className="ezviz-app-text">This site camera plays live in the free EZVIZ app.</div>
      <button type="button" className="btn coral" onClick={openEzvizApp}>Watch live in EZVIZ app</button>
      <button type="button" className="ezviz-app-help" onClick={() => setHelp(!help)}>{help ? 'Hide' : 'First time? How to set it up'}</button>
      {help && (
        <ol className="ezviz-app-steps">
          <li>Install the EZVIZ app (iPhone: <a href={EZVIZ_IOS} target="_blank" rel="noreferrer">App Store</a>, Android: <a href={EZVIZ_PLAY} target="_blank" rel="noreferrer">Play Store</a>).</li>
          <li>Sign up with your email or phone number. Choose <b>India</b> as the region, even if you live abroad.</li>
          <li>Send that email or phone number to your project manager in Chat. We share your site cameras to it.</li>
          <li>Accept the invitation in the EZVIZ app. Your site cameras then appear on its home screen.</li>
        </ol>
      )}
    </div>
  );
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

// Plays a site camera. Five kinds:
//  hls   – a .m3u8 live stream (from MediaMTX, a camera cloud service, etc.)
//  embed – a page made for embedding (YouTube Live unlisted, camera cloud player)
//  image – a snapshot image link that the camera refreshes; reloaded every 10 s
//  ezviz – an EZVIZ camera, played with EZVIZ's web player (url = ezopen://... address)
//  ezviz_app – an EZVIZ camera shared to the client's EZVIZ account; a button opens the EZVIZ app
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
    <div className={camera.stream_type === 'ezviz_app' ? 'video-box grow' : 'video-box'} ref={box}>
      {camera.stream_type === 'hls' && <video ref={video} muted playsInline controls autoPlay />}
      {camera.stream_type === 'embed' && (
        <iframe src={camera.url} title={`Live camera: ${camera.name}`} allow="autoplay; fullscreen; picture-in-picture" allowFullScreen />
      )}
      {camera.stream_type === 'ezviz' && <EzvizView camera={camera} />}
      {camera.stream_type === 'ezviz_app' && <EzvizAppCard camera={camera} />}
      {camera.stream_type === 'image' && (
        <img src={`${camera.url}${sep}t=${tick}`} alt={`Latest view: ${camera.name}`} onError={() => setErr('The camera is offline right now.')} />
      )}
      {err && <div className="overlay-msg" style={{ background: 'rgba(0,0,0,0.75)' }}>{err}</div>}
    </div>
  );
}
