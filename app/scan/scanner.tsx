'use client';

import jsQR from 'jsqr';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import type { Scan, ScanResult } from '../../src/gate.ts';
import { isCategory, ticketCategories, type Category } from '../../src/inventory.ts';
import { passNames } from '../../src/pass-names.ts';
import { welcomeText } from '../../src/welcome.ts';

type Summary = {
  today: string; timeZone: string; manualCode: boolean; matchDay: boolean; entries: number;
  // Set by an admin on the account. The phone chooses only when this is null.
  gate: Category[] | null;
  recent: { result: ScanResult; number: string | null; category: string | null; at: string }[];
};
type Attempt = { method: 'QR' | 'CODE'; value: string; requestId: string; gate: Category[] };
type Outcome = { kind: 'scan'; scan: Scan } | { kind: 'offline'; attempt: Attempt };

const titles: Record<ScanResult, string> = {
  ALLOWED: 'Entry allowed', ALREADY_USED: 'Already used', WRONG_GATE: 'Wrong gate', WRONG_DAY: 'Wrong match day', EXPIRED: 'Expired',
  INVALID: 'Invalid ticket', BLOCKED: 'Ticket blocked', MANUAL_DISABLED: 'Manual codes are off', TOO_MANY_CODES: 'Too many wrong codes',
  EVENT_DISABLED: 'Test event disabled',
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

// Two quick rising notes for allowed, two long low buzzes for refused.
// The buzz is a sawtooth, because phone speakers cannot play a plain low note loudly.
const sounds = {
  good: { wave: 'triangle', volume: 0.9, notes: [[1047, 0, 0.12], [1568, 0.13, 0.25]] },
  bad: { wave: 'sawtooth', volume: 0.6, notes: [[330, 0, 0.28], [262, 0.38, 0.45]] },
} as const;

let audio: AudioContext | undefined;
// Phones allow sound only after a tap, and stop it when the app was in the background.
function allowSound() {
  try { audio ??= new AudioContext(); if (audio.state !== 'running') audio.resume().catch(() => {}); } catch { /* No sound on this phone. */ }
  // iPhones also need the first speech to come from a tap, so say nothing once.
  if (!speechAllowed && 'speechSynthesis' in window) { speechAllowed = true; speechSynthesis.speak(new SpeechSynthesisUtterance('')); }
}

let speechAllowed = false, welcomeTimer = 0;
// Uses only voices stored on the phone, so a customer's name is not sent to a speech service.
function sayWelcome(name?: string | null) {
  if (!('speechSynthesis' in window)) return;
  const voices = speechSynthesis.getVoices().filter(({ localService }) => localService);
  const pick = (language: string) => voices.find(({ lang }) => lang.replace('_', '-').toLowerCase().startsWith(language));
  const malayalam = pick('ml'), text = welcomeText(name), otherScript = /[^\p{Script=Latin}\p{P}\s]/u.test(text);
  const voice = otherScript && malayalam ? malayalam : pick('en-in') ?? pick('en');
  if (!voice) return;
  const speech = new SpeechSynthesisUtterance(otherScript && voice !== malayalam ? 'Welcome' : text);
  speech.voice = voice;
  speech.lang = voice.lang;
  speechSynthesis.cancel();
  speechSynthesis.speak(speech);
}
function play(good: boolean) {
  if (!audio) return;
  if (audio.state !== 'running') audio.resume().catch(() => {});
  const { wave, volume, notes } = sounds[good ? 'good' : 'bad'];
  for (const [pitch, start, length] of notes) {
    const tone = audio.createOscillator(), level = audio.createGain(), at = audio.currentTime + start;
    tone.type = wave;
    tone.frequency.value = pitch;
    // Fade in and out quickly, so the notes do not click.
    level.gain.setValueAtTime(0, at);
    level.gain.linearRampToValueAtTime(volume, at + 0.01);
    level.gain.setValueAtTime(volume, at + length - 0.04);
    level.gain.linearRampToValueAtTime(0, at + length);
    tone.connect(level).connect(audio.destination);
    tone.start(at);
    tone.stop(at + length);
  }
}
function signal(good: boolean, welcome = false, name?: string | null) {
  window.clearTimeout(welcomeTimer);
  try { window.speechSynthesis?.cancel(); } catch { /* No speech on this phone. */ }
  try { navigator.vibrate?.(good ? 120 : [300, 100, 300]); } catch { /* Not supported on this phone. */ }
  try { play(good); } catch { /* The colour and text still show the result. */ }
  // After the two notes.
  if (good && welcome) welcomeTimer = window.setTimeout(() => { try { sayWelcome(name); } catch { /* The beep was already played. */ } }, 420);
}

export default function Scanner() {
  const video = useRef<HTMLVideoElement>(null);
  const paused = useRef(true);
  const last = useRef({ value: '', until: 0 });
  const sayNames = useRef(true);
  // The ticket types that enter at this gate. Scanning starts only after staff choose them.
  const gate = useRef<Category[]>([]);
  const [gateTypes, setGateTypes] = useState<Category[]>([]);
  const [choosing, setChoosing] = useState(false);
  const [namesOn, setNamesOn] = useState(true);
  const [signedIn, setSignedIn] = useState<boolean>();
  const [summary, setSummary] = useState<Summary>();
  const [cameraOn, setCameraOn] = useState(false);
  const [checking, setChecking] = useState(false);
  const [outcome, setOutcome] = useState<Outcome>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  // Each phone remembers its own choice.
  useEffect(() => {
    try { sayNames.current = localStorage.getItem('scan-say-names') !== 'off'; } catch { /* Keep it on. */ }
    setNamesOn(sayNames.current);
    try {
      const saved = (localStorage.getItem('scan-gate') ?? '').split(',').filter(isCategory);
      gate.current = saved;
      setGateTypes(saved);
    } catch { /* Staff choose it again. */ }
    window.speechSynthesis?.getVoices();
  }, []);
  function switchNames(on: boolean) {
    sayNames.current = on;
    setNamesOn(on);
    try { localStorage.setItem('scan-say-names', on ? 'on' : 'off'); } catch { /* It stays until the page closes. */ }
  }

  function saveGate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const chosen = new FormData(event.currentTarget).getAll('gate').filter(isCategory);
    if (!chosen.length) { setError('Choose at least one ticket type for this gate.'); return; }
    gate.current = chosen;
    setGateTypes(chosen);
    setChoosing(false);
    setError('');
    try { localStorage.setItem('scan-gate', chosen.join(',')); } catch { /* It stays until the page closes. */ }
  }

  const fail = useCallback((failure: unknown) => {
    if (failure instanceof SignedOut) { setSignedIn(false); setCameraOn(false); setOutcome(undefined); return; }
    setError(failure instanceof Error && failure.name === 'Error' ? failure.message : 'No connection. Check the internet and try again.');
  }, []);

  const load = useCallback(async () => {
    setSummary(await api<Summary>('/api/gate'));
    setSignedIn(true);
  }, []);
  useEffect(() => { load().catch(fail); }, [load, fail]);

  const send = useCallback(async (attempt: Attempt) => {
    paused.current = true;
    setError('');
    setOutcome(undefined);
    setChecking(true);
    try {
      const scan = await api<Scan>('/api/gate', 'POST', attempt);
      setOutcome({ kind: 'scan', scan });
      signal(scan.result === 'ALLOWED', sayNames.current, scan.name);
      load().catch(() => {});
    } catch (failure) {
      if (failure instanceof SignedOut) fail(failure);
      // Without a saved answer from the server, nobody is approved. A retry repeats the same request.
      else { setOutcome({ kind: 'offline', attempt }); signal(false); }
    } finally { setChecking(false); }
  }, [fail, load]);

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
        // Some phones show the ticket with inverted colours, so look for a white code on black too.
        const found = jsQR(context.getImageData(0, 0, canvas.width, canvas.height).data, canvas.width, canvas.height, { inversionAttempts: 'attemptBoth' });
        // The ticket just checked may still be in view, so ignore it briefly.
        if (found?.data && !(found.data === last.current.value && Date.now() < last.current.until)) {
          last.current = { value: found.data, until: Infinity };
          void sendLatest.current({ method: 'QR', value: found.data.slice(0, 500), requestId: crypto.randomUUID(), gate: gate.current });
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
      await load();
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
    void send({ method: 'CODE', value, requestId: crypto.randomUUID(), gate: gate.current });
  }

  const time = (at: string) => new Date(at).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', timeZone: summary?.timeZone });
  const scan = outcome?.kind === 'scan' ? outcome.scan : undefined;

  return (
    <main className="scan-shell" onClickCapture={allowSound}>
      <header>
        <h1>Gate scanner</h1>
        {signedIn && <button type="button" className="scan-plain" onClick={signOut}>Sign out</button>}
      </header>
      {error && <p role="alert" className="scan-error">{error}</p>}
      {signedIn === undefined ? (error ? <button type="button" onClick={() => { setError(''); load().catch(fail); }}>Try again</button> : <p>Checking your session…</p>) : !signedIn ? (
        <form className="scan-form" onSubmit={signIn}>
          <label>Email address<input name="email" type="email" autoComplete="username" required /></label>
          <label>Password<input name="password" type="password" autoComplete="current-password" required /></label>
          <button type="submit" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
        </form>
      ) : summary && (!summary.gate && (choosing || !gateTypes.length) ? (
        <form className="scan-form" onSubmit={saveGate}>
          <fieldset className="scan-gates">
            <legend>Which tickets enter at this gate?</legend>
            {ticketCategories.map((category) => (
              <label key={category}><input type="checkbox" name="gate" value={category} defaultChecked={gateTypes.includes(category)} /> {category}</label>
            ))}
          </fieldset>
          <p>Other tickets show &quot;Wrong gate&quot; and are not used up. Tick more than one if they share this gate.</p>
          <button type="submit">Save gate</button>
        </form>
      ) : (
        <>
          <p className="scan-gate"><span>This gate <strong>{(summary.gate ?? gateTypes).join(' + ')}</strong></span>
            {summary.gate ? <small>Set by admin</small> : <button type="button" className="scan-plain" onClick={() => { setCameraOn(false); setError(''); setChoosing(true); }}>Change</button>}</p>
          <p className="scan-day"><strong>{dayText(summary.today)}</strong> {summary.matchDay ? <>· {summary.entries} entered today</> : <b>· No match today</b>}</p>
          <div className="scan-camera">
            {cameraOn ? <><video ref={video} muted playsInline /><span className="scan-frame" aria-hidden="true" /></>
              : <button type="button" onClick={() => { setError(''); setCameraOn(true); }}>Start camera</button>}
          </div>
          <label className="scan-names"><input type="checkbox" checked={namesOn} onChange={(event) => switchNames(event.target.checked)} /> Say the customer&apos;s name</label>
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
      ))}
      {(checking || outcome) && (
        <section className="scan-result" data-state={checking ? 'checking' : scan?.result === 'ALLOWED' ? 'good' : scan?.result === 'WRONG_GATE' ? 'gate' : outcome?.kind === 'offline' ? 'offline' : 'bad'} role="alert">
          {checking ? <h2>Checking…</h2> : scan ? (
            <>
              <span className="scan-icon" aria-hidden="true">{scan.result === 'ALLOWED' ? '✓' : scan.result === 'WRONG_GATE' ? '➜' : '✕'}</span>
              <h2>{titles[scan.result]}</h2>
              {scan.result === 'WRONG_GATE' && <p>Do not let in here. Send to</p>}
              {scan.category && (scan.pass && scan.result !== 'WRONG_GATE' ? <p className="scan-category scan-pass">{passNames[scan.pass]}</p> : <p className="scan-category">{scan.category}{scan.result === 'WRONG_GATE' && ' gate'}</p>)}
              {scan.result === 'WRONG_GATE' && <p>The ticket is not used and still works there.</p>}
              {scan.type && <p>{scan.pass ? `${scan.category}, ${passNames[scan.pass]}` : scan.type === 'daily' ? 'Daily ticket' : 'Season pass'} · {scan.number} · <strong>{scan.label}</strong></p>}
              {scan.coupon && <p>Coupon <strong>{scan.coupon}</strong></p>}
              {scan.name && <p className="scan-person"><small>Booked by</small><strong>{scan.name}</strong><span>{scan.mobile}</span></p>}
              {scan.result === 'ALREADY_USED' && scan.admittedAt && <p>Entered {new Date(scan.admittedAt).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short', timeZone: summary?.timeZone })}</p>}
              {scan.result === 'ALREADY_USED' && scan.pass === 'VIP' && <p>A {passNames.VIP} is for one day only in the whole tournament.</p>}
              {scan.result === 'WRONG_DAY' && scan.nextDate && <p>Valid from {dayText(scan.nextDate)}</p>}
              {scan.result === 'TOO_MANY_CODES' && <p>Wait 15 minutes, or scan the QR code.</p>}
              {scan.result === 'EVENT_DISABLED' && <p>Contact admin. This ticket is from a test event and cannot be used.</p>}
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
