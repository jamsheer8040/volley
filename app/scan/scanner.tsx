'use client';

import jsQR from 'jsqr';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import type { Scan, ScanResult } from '../../src/gate.ts';

type Summary = {
  today: string; timeZone: string; manualCode: boolean; matchDay: boolean; entries: number; testMode: boolean;
  recent: { result: ScanResult; number: string | null; category: string | null; at: string }[];
};
type Attempt = { method: 'QR' | 'CODE'; value: string; requestId: string };
type Outcome = { kind: 'scan'; scan: Scan } | { kind: 'offline'; attempt: Attempt };

const titles: Record<ScanResult, string> = {
  ALLOWED: 'Entry allowed', ALREADY_USED: 'Already used', WRONG_DAY: 'Wrong match day', EXPIRED: 'Expired',
  INVALID: 'Invalid ticket', BLOCKED: 'Ticket blocked', MANUAL_DISABLED: 'Manual codes are off', TOO_MANY_CODES: 'Too many wrong codes',
};
const dayText = (date: string) => new Date(date + 'T00:00:00Z').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });

class SignedOut extends Error {}

async function api<T>(url: string, method = 'GET', body?: object): Promise<T> {
  const response = await fetch(url, {
    method, cache: 'no-store', signal: AbortSignal.timeout(8000),
    ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
  });
  const result = response.status === 204 ? null : await response.json();
  if (response.status === 401 && url !== '/api/staff/session') throw new SignedOut();
  if (!response.ok) throw new Error(result?.error ?? 'The server could not complete the request.');
  return result as T;
}

let audio: AudioContext | undefined;
function signal(good: boolean) {
  try { navigator.vibrate?.(good ? 120 : [200, 100, 200]); } catch { /* Not supported on this phone. */ }
  if (!audio) return;
  const tone = audio.createOscillator(), volume = audio.createGain();
  tone.frequency.value = good ? 880 : 220;
  volume.gain.value = 0.2;
  tone.connect(volume).connect(audio.destination);
  tone.start();
  tone.stop(audio.currentTime + (good ? 0.15 : 0.5));
}

export default function Scanner() {
  const video = useRef<HTMLVideoElement>(null);
  const paused = useRef(true);
  const last = useRef({ value: '', until: 0 });
  const [signedIn, setSignedIn] = useState<boolean>();
  const [summary, setSummary] = useState<Summary>();
  const [testDate, setTestDate] = useState('');
  const [cameraOn, setCameraOn] = useState(false);
  const [checking, setChecking] = useState(false);
  const [outcome, setOutcome] = useState<Outcome>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const fail = useCallback((failure: unknown) => {
    if (failure instanceof SignedOut) { setSignedIn(false); setCameraOn(false); setOutcome(undefined); return; }
    setError(failure instanceof Error && failure.name === 'Error' ? failure.message : 'No connection. Check the internet and try again.');
  }, []);

  const load = useCallback(async (date: string) => {
    setSummary(await api<Summary>('/api/gate' + (date ? '?testDate=' + date : '')));
    setSignedIn(true);
  }, []);
  useEffect(() => { load(testDate).catch(fail); }, [load, fail, testDate]);

  const send = useCallback(async (attempt: Attempt) => {
    paused.current = true;
    setError('');
    setOutcome(undefined);
    setChecking(true);
    try {
      const scan = await api<Scan>('/api/gate', 'POST', { ...attempt, ...(testDate ? { testDate } : {}) });
      setOutcome({ kind: 'scan', scan });
      signal(scan.result === 'ALLOWED');
      load(testDate).catch(() => {});
    } catch (failure) {
      if (failure instanceof SignedOut) fail(failure);
      // Without a saved answer from the server, nobody is approved. A retry repeats the same request.
      else { setOutcome({ kind: 'offline', attempt }); signal(false); }
    } finally { setChecking(false); }
  }, [fail, load, testDate]);

  const sendLatest = useRef(send);
  useEffect(() => { sendLatest.current = send; }, [send]);

  useEffect(() => {
    if (!cameraOn) return;
    let stopped = false, stream: MediaStream | undefined, timer = 0;
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d', { willReadFrequently: true })!;
    const look = () => {
      if (stopped) return;
      const source = video.current;
      if (source && !paused.current && source.videoWidth) {
        const side = Math.min(source.videoWidth, source.videoHeight);
        canvas.width = canvas.height = Math.min(side, 640);
        context.drawImage(source, (source.videoWidth - side) / 2, (source.videoHeight - side) / 2, side, side, 0, 0, canvas.width, canvas.height);
        const found = jsQR(context.getImageData(0, 0, canvas.width, canvas.height).data, canvas.width, canvas.height, { inversionAttempts: 'dontInvert' });
        // The ticket just checked may still be in view, so ignore it briefly.
        if (found?.data && !(found.data === last.current.value && Date.now() < last.current.until)) {
          last.current = { value: found.data, until: Infinity };
          void sendLatest.current({ method: 'QR', value: found.data.slice(0, 500), requestId: crypto.randomUUID() });
        }
      }
      timer = window.setTimeout(look, 120);
    };
    (async () => {
      try {
        if (!navigator.mediaDevices) throw new Error('insecure');
        stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } } });
        if (stopped) { stream.getTracks().forEach((track) => track.stop()); return; }
        video.current!.srcObject = stream;
        await video.current!.play();
        paused.current = false;
        look();
      } catch (failure) {
        if (stopped) return;
        setCameraOn(false);
        const name = (failure as Error).name;
        setError(name === 'NotAllowedError' ? 'Camera access is blocked. Allow the camera for this site in your browser settings, then try again.'
          : name === 'NotFoundError' ? 'No camera was found on this device.'
          : !navigator.mediaDevices ? 'The camera needs a secure (https) address.' : 'The camera could not start. Close other apps using it and try again.');
      }
    })();
    return () => {
      stopped = true;
      paused.current = true;
      window.clearTimeout(timer);
      stream?.getTracks().forEach((track) => track.stop());
    };
  }, [cameraOn]);

  function next() {
    last.current.until = Date.now() + 4000;
    setOutcome(undefined);
    paused.current = false;
  }

  async function signIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError('');
    try {
      await api('/api/staff/session', 'POST', { email: form.get('email'), password: form.get('password') });
      await load(testDate);
    } catch (failure) { fail(failure); }
    setBusy(false);
  }

  async function signOut() {
    setCameraOn(false);
    try { await api('/api/staff/session', 'DELETE'); setSignedIn(false); setSummary(undefined); } catch (failure) { fail(failure); }
  }

  function enterCode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const value = String(new FormData(form).get('code')).replace(/\s/g, '').toUpperCase();
    form.reset();
    void send({ method: 'CODE', value, requestId: crypto.randomUUID() });
  }

  const time = (at: string) => new Date(at).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', timeZone: summary?.timeZone });
  const scan = outcome?.kind === 'scan' ? outcome.scan : undefined;

  return (
    <main className="scan-shell">
      <header>
        <h1>Gate scanner</h1>
        {signedIn && <button type="button" className="scan-plain" onClick={signOut}>Sign out</button>}
      </header>
      {error && <p role="alert" className="scan-error">{error}</p>}
      {signedIn === undefined ? (error ? <button type="button" onClick={() => { setError(''); load(testDate).catch(fail); }}>Try again</button> : <p>Checking your session…</p>) : !signedIn ? (
        <form className="scan-form" onSubmit={signIn}>
          <label>Email address<input name="email" type="email" autoComplete="username" required /></label>
          <label>Password<input name="password" type="password" autoComplete="current-password" required /></label>
          <button type="submit" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
        </form>
      ) : summary && (
        <>
          <p className="scan-day"><strong>{dayText(summary.today)}</strong> {summary.matchDay ? <>· {summary.entries} entered today</> : <b>· No match today</b>}</p>
          {summary.testMode && (
            <label className="scan-test">Test only: pretend today is
              <input type="date" value={testDate} onChange={(event) => setTestDate(event.target.value)} />
            </label>
          )}
          <div className="scan-camera">
            {cameraOn ? <><video ref={video} muted playsInline /><span className="scan-frame" aria-hidden="true" /></>
              : <button type="button" onClick={() => { audio ??= new AudioContext(); void audio.resume(); setError(''); setCameraOn(true); }}>Start camera</button>}
          </div>
          {summary.manualCode && (
            <form className="scan-code" onSubmit={enterCode}>
              <label>Manual code<input name="code" required minLength={6} maxLength={8} autoComplete="off" autoCapitalize="characters" spellCheck={false} /></label>
              <button type="submit" disabled={checking}>Check</button>
            </form>
          )}
          <h2>Your recent scans</h2>
          {summary.recent.length ? <ul className="scan-recent">
            {summary.recent.map((row, index) => (
              <li key={row.at + index} data-good={row.result === 'ALLOWED'}>
                <strong>{titles[row.result]}</strong><span>{[row.category, row.number].filter(Boolean).join(' · ')}</span><time>{time(row.at)}</time>
              </li>
            ))}
          </ul> : <p>No scans yet.</p>}
        </>
      )}
      {(checking || outcome) && (
        <section className="scan-result" data-state={checking ? 'checking' : scan?.result === 'ALLOWED' ? 'good' : outcome?.kind === 'offline' ? 'offline' : 'bad'} role="alert">
          {checking ? <h2>Checking…</h2> : scan ? (
            <>
              <span className="scan-icon" aria-hidden="true">{scan.result === 'ALLOWED' ? '✓' : '✕'}</span>
              <h2>{titles[scan.result]}</h2>
              {scan.category && <p className="scan-category">{scan.category}</p>}
              {scan.type && <p>{scan.type === 'daily' ? 'Daily ticket' : 'Season pass'} · {scan.number}</p>}
              {scan.name && <p className="scan-person"><small>Booked by</small><strong>{scan.name}</strong><span>{scan.mobile}</span></p>}
              {scan.result === 'ALREADY_USED' && scan.admittedAt && <p>Entered {new Date(scan.admittedAt).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short', timeZone: summary?.timeZone })}</p>}
              {scan.result === 'WRONG_DAY' && scan.nextDate && <p>Valid from {dayText(scan.nextDate)}</p>}
              {scan.result === 'TOO_MANY_CODES' && <p>Wait 15 minutes, or scan the QR code.</p>}
              {scan.result === 'MANUAL_DISABLED' && <p>Scan the QR code, or ask an admin to turn manual codes on.</p>}
              <button type="button" autoFocus onClick={next}>Next ticket</button>
            </>
          ) : outcome?.kind === 'offline' && (
            <>
              <span className="scan-icon" aria-hidden="true">!</span>
              <h2>Connection error</h2>
              <p>Not approved. The entry could not be confirmed.</p>
              <button type="button" onClick={() => void send(outcome.attempt)}>Try this ticket again</button>
              <button type="button" className="scan-plain" onClick={next}>Cancel</button>
            </>
          )}
        </section>
      )}
    </main>
  );
}
