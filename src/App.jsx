import React, { useEffect, useMemo, useRef, useState } from 'react';
import seed from './data/seed.json';
import { isSupabaseConfigured, supabase } from './lib/supabase';
import { enqueueSession, getQueue, loadDraft, removeFromQueue, saveDraft } from './lib/storage';

const EMPTY_SET = { weight: '', reps: '', rir: '2', done: false };

const WORKOUT_PLANS = [
  {
    id: 'day-a',
    code: 'GIORNO A',
    title: seed.name || 'Giorno A — Petto & Bicipiti',
    description:
      seed.description ||
      'Focus ipertrofia controllata con attenzione a spalla destra e zona lombare.',
    badge: 'Attiva',
    exercises: seed.exercises || [],
  },
];

const FALLBACK_SVG =
  'data:image/svg+xml;utf8,' +
  encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="220" viewBox="0 0 640 220">
      <rect width="640" height="220" fill="#060b14"/>
      <rect x="12" y="12" width="616" height="196" rx="12" fill="#0e182b" stroke="#1e293b"/>
      <text x="320" y="116" fill="#64748b" font-family="system-ui,sans-serif" font-size="16" text-anchor="middle">
        Immagine esercizio non ancora caricata
      </text>
    </svg>`
  );

function getYouTubeThumb(url) {
  if (!url) return '';
  const match = url.match(/(?:v=|youtu\.be\/|embed\/)([A-Za-z0-9_-]{11})/);
  return match ? `https://img.youtube.com/vi/${match[1]}/hqdefault.jpg` : '';
}

function getExerciseImage(ex) {
  if (ex?.image_url && ex.image_url.trim()) return ex.image_url.trim();
  const yt = getYouTubeThumb(ex?.video_url);
  return yt || FALLBACK_SVG;
}

function formatClock(totalSec) {
  const s = Math.max(0, Number(totalSec) || 0);
  const mm = String(Math.floor(s / 60)).padStart(2, '0');
  const ss = String(s % 60).padStart(2, '0');
  return `${mm}:${ss}`;
}

function formatItalianDate() {
  try {
    return new Intl.DateTimeFormat('it-IT', {
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      year: 'numeric',
    })
      .format(new Date())
      .replace('.', '');
  } catch {
    return '';
  }
}

function playBeep() {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.value = 880;
    gain.gain.value = 0.16;
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    setTimeout(() => {
      osc.stop();
      ctx.close();
    }, 350);
  } catch {
    // Ignora blocchi audio
  }
}

function normalizeRows(rawRows, targetSets, defaultReps = '10') {
  if (Array.isArray(rawRows) && rawRows.length > 0) {
    return rawRows.map((r) => ({
      weight: r?.weight ?? '',
      reps: r?.reps ?? defaultReps,
      rir: r?.rir !== undefined && r?.rir !== '' ? String(r.rir) : '2',
      done: Boolean(r?.done),
    }));
  }
  const count = Math.max(1, Number(targetSets) || 1);
  return Array.from({ length: count }, () => ({
    weight: '',
    reps: defaultReps,
    rir: '2',
    done: false,
  }));
}

function getTagsFromNotes(notes = '') {
  const lower = notes.toLowerCase();
  const tags = [];
  if (lower.includes('spalla')) {
    tags.push({ label: 'Spalla destra', bg: '#3b2b0a', border: '#78530c', color: '#facc15' });
  }
  if (lower.includes('lombar')) {
    tags.push({ label: 'Lombari', bg: '#3a0d1d', border: '#7f1d3a', color: '#fda4af' });
  }
  return tags;
}

export default function App() {
  const todayLabel = useMemo(() => formatItalianDate(), []);

  // Scheda selezionata (null => elenco schede dopo il login)
  const [selectedPlanId, setSelectedPlanId] = useState(null);
  const selectedPlan = useMemo(
    () => WORKOUT_PLANS.find((p) => p.id === selectedPlanId) || null,
    [selectedPlanId]
  );
  const exercises = selectedPlan?.exercises || [];

  const [draft, setDraft] = useState(() => loadDraft());
  const [activeTab, setActiveTab] = useState('workout'); // 'workout' | 'history'
  const [collapsed, setCollapsed] = useState({});
  const [zoomImage, setZoomImage] = useState(null);

  // Timer recupero
  const [timerPreset, setTimerPreset] = useState(90);
  const [secondsLeft, setSecondsLeft] = useState(0);
  const [timerRunning, setTimerRunning] = useState(false);
  const [timerVisible, setTimerVisible] = useState(false);
  const intervalRef = useRef(null);

  // Rete / coda / storico locale
  const [isOnline, setIsOnline] = useState(() => navigator.onLine);
  const [queueCount, setQueueCount] = useState(() => getQueue().length);
  const [historyItems, setHistoryItems] = useState(() => getQueue());
  const [statusMsg, setStatusMsg] = useState('');

  // Auth Supabase
  const [authChecked, setAuthChecked] = useState(!isSupabaseConfigured);
  const [user, setUser] = useState(null);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [authLoading, setAuthLoading] = useState(false);
  const [authMsg, setAuthMsg] = useState('');

  useEffect(() => {
    saveDraft(draft);
  }, [draft]);

  useEffect(() => {
    const onOnline = () => setIsOnline(true);
    const onOffline = () => setIsOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  useEffect(() => {
    if (!isSupabaseConfigured || !supabase) {
      setAuthChecked(true);
      return;
    }
    supabase.auth.getSession().then(({ data }) => {
      setUser(data?.session?.user ?? null);
      setAuthChecked(true);
    });
    const { data: sub } = supabase.auth.onAuthStateChange((_event, session) => {
      const nextUser = session?.user ?? null;
      setUser(nextUser);
      setAuthChecked(true);
      if (!nextUser) setSelectedPlanId(null);
    });
    return () => sub?.subscription?.unsubscribe();
  }, []);

  useEffect(() => {
    if (!timerRunning) {
      clearInterval(intervalRef.current);
      return;
    }
    intervalRef.current = setInterval(() => {
      setSecondsLeft((prev) => {
        if (prev <= 1) {
          clearInterval(intervalRef.current);
          setTimerRunning(false);
          playBeep();
          if (navigator.vibrate) navigator.vibrate([200, 100, 200]);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => clearInterval(intervalRef.current);
  }, [timerRunning]);

  const { totalSetsPlanned, totalSetsCompleted, progressPct } = useMemo(() => {
    let planned = 0;
    let done = 0;
    exercises.forEach((ex, exIdx) => {
      const defReps = parseInt(ex.target_reps, 10) || '10';
      const rows = normalizeRows(draft[exIdx], ex.target_sets, defReps);
      planned += rows.length;
      done += rows.filter((s) => s.done).length;
    });
    const pct = planned > 0 ? Math.round((done / planned) * 100) : 0;
    return { totalSetsPlanned: planned, totalSetsCompleted: done, progressPct: pct };
  }, [draft, exercises]);

  function startRestTimer(sec) {
    const val = Math.max(10, Number(sec) || 90);
    setTimerPreset(val);
    setSecondsLeft(val);
    setTimerVisible(true);
    setTimerRunning(true);
  }

  function updateSet(exIdx, setIdx, field, value) {
    setDraft((prev) => {
      const ex = exercises[exIdx];
      const defReps = parseInt(ex.target_reps, 10) || '10';
      const rows = [...normalizeRows(prev[exIdx], ex.target_sets, defReps)];
      rows[setIdx] = { ...(rows[setIdx] || EMPTY_SET), [field]: value };
      return { ...prev, [exIdx]: rows };
    });
  }

  function addSet(exIdx) {
    setDraft((prev) => {
      const ex = exercises[exIdx];
      const defReps = parseInt(ex.target_reps, 10) || '10';
      const rows = [...normalizeRows(prev[exIdx], ex.target_sets, defReps)];
      const last = rows[rows.length - 1];
      rows.push({
        weight: last?.weight ?? '',
        reps: last?.reps ?? defReps,
        rir: last?.rir ?? '2',
        done: false,
      });
      return { ...prev, [exIdx]: rows };
    });
  }

  function removeSet(exIdx) {
    setDraft((prev) => {
      const ex = exercises[exIdx];
      const defReps = parseInt(ex.target_reps, 10) || '10';
      const rows = [...normalizeRows(prev[exIdx], ex.target_sets, defReps)];
      if (rows.length <= 1) return prev;
      rows.pop();
      return { ...prev, [exIdx]: rows };
    });
  }

  function toggleDone(exIdx, setIdx) {
    const ex = exercises[exIdx];
    const defReps = parseInt(ex.target_reps, 10) || '10';
    const rows = normalizeRows(draft[exIdx], ex.target_sets, defReps);
    const nextDone = !rows[setIdx]?.done;
    updateSet(exIdx, setIdx, 'done', nextDone);
    if (nextDone) {
      startRestTimer(ex.rest_seconds || 90);
    }
  }

  async function handleSignIn(e) {
    e.preventDefault();
    if (!supabase) return;
    setAuthLoading(true);
    setAuthMsg('');
    const { error } = await supabase.auth.signInWithPassword({ email, password });
    setAuthLoading(false);
    if (error) setAuthMsg(error.message);
  }

  async function handleSignUp() {
    if (!supabase) return;
    setAuthLoading(true);
    setAuthMsg('');
    const { error } = await supabase.auth.signUp({ email, password });
    setAuthLoading(false);
    setAuthMsg(error ? error.message : 'Registrazione inviata: controlla la tua email per confermare.');
  }

  async function handleSignOut() {
    if (!supabase) return;
    await supabase.auth.signOut();
    setSelectedPlanId(null);
  }

  async function syncQueue() {
    const currentQueue = getQueue();
    setQueueCount(currentQueue.length);
    setHistoryItems(currentQueue);
    if (!isSupabaseConfigured || !supabase || !navigator.onLine || !currentQueue.length) return;

    const { data: authData } = await supabase.auth.getUser();
    const activeUser = authData?.user;
    if (!activeUser) return;

    for (const item of currentQueue) {
      const { data: logRow, error: logErr } = await supabase
        .from('workout_logs')
        .insert({ user_id: activeUser.id, notes: item.payload.workoutName })
        .select('id')
        .single();
      if (logErr) continue;

      const rows = [];
      (item.payload.exercises || []).forEach((ex, exIdx) => {
        const sets = normalizeRows(item.payload.draft?.[exIdx], ex.target_sets);
        sets.forEach((s, sIdx) => {
          if (s?.done || s?.weight || s?.reps) {
            rows.push({
              workout_log_id: logRow.id,
              set_number: sIdx + 1,
              weight_kg: s.weight ? Number(s.weight) : null,
              reps: s.reps ? Number(s.reps) : null,
              rir: s.rir !== '' ? Number(s.rir) : null,
            });
          }
        });
      });

      if (rows.length) {
        const { error: setErr } = await supabase.from('set_logs').insert(rows);
        if (!setErr) removeFromQueue(item.id);
      }
    }

    const updated = getQueue();
    setQueueCount(updated.length);
    setHistoryItems(updated);
  }

  useEffect(() => {
    if (isOnline && user) syncQueue();
  }, [isOnline, user]);

  function saveSession() {
    if (!selectedPlan) return;
    const normalizedDraft = {};
    exercises.forEach((ex, idx) => {
      const defReps = parseInt(ex.target_reps, 10) || '10';
      normalizedDraft[idx] = normalizeRows(draft[idx], ex.target_sets, defReps);
    });
    enqueueSession({
      planId: selectedPlan.id,
      workoutName: selectedPlan.title,
      savedAt: new Date().toISOString(),
      exercises,
      draft: normalizedDraft,
    });
    const updated = getQueue();
    setQueueCount(updated.length);
    setHistoryItems(updated);
    setStatusMsg('Sessione salvata. Sincronizzazione con Supabase in corso...');
    syncQueue();
  }

  function resetDraft() {
    setDraft({});
    saveDraft({});
    setStatusMsg('Bozza azzerata per una nuova sessione.');
  }

  // 1. GATE DI ACCESSO: prima del login solo schermata di accesso
  if (!authChecked) {
    return (
      <div style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', background: '#060b14', color: '#94a3b8' }}>
        Caricamento...
      </div>
    );
  }

  if (isSupabaseConfigured && !user) {
    return (
      <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16, background: '#060b14' }}>
        <div
          style={{
            width: '100%',
            maxWidth: 380,
            background: '#0b1322',
            border: '1px solid #1e293b',
            borderRadius: 18,
            padding: 24,
            boxShadow: '0 20px 50px rgba(0,0,0,0.55)',
          }}
        >
          <div style={{ fontSize: 12, fontWeight: 700, color: '#10b981', letterSpacing: 0.6, textTransform: 'uppercase' }}>
            Never give up
          </div>
          <h1 style={{ margin: '6px 0 6px', fontSize: 22, color: '#f8fafc' }}>Accedi al Gym Tracker</h1>
          <p style={{ margin: '0 0 18px', fontSize: 13, color: '#94a3b8' }}>
            Inserisci le tue credenziali per scegliere la scheda di allenamento.
          </p>

          <form onSubmit={handleSignIn} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <input
              type="email"
              required
              placeholder="Email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              style={{
                background: '#060b14',
                border: '1px solid #2
