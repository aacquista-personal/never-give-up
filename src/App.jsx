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
                border: '1px solid #243247',
                borderRadius: 12,
                padding: '12px 14px',
                color: '#f8fafc',
              }}
            />
            <input
              type="password"
              required
              placeholder="Password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              style={{
                background: '#060b14',
                border: '1px solid #243247',
                borderRadius: 12,
                padding: '12px 14px',
                color: '#f8fafc',
              }}
            />
            <button
              type="submit"
              disabled={authLoading}
              style={{
                marginTop: 4,
                background: '#10b981',
                color: '#032018',
                border: 0,
                borderRadius: 12,
                padding: '12px 16px',
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              {authLoading ? 'Accesso...' : 'Accedi'}
            </button>
            <button
              type="button"
              disabled={authLoading}
              onClick={handleSignUp}
              style={{
                background: '#132036',
                color: '#cbd5e1',
                border: '1px solid #243247',
                borderRadius: 12,
                padding: '10px 14px',
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              Registrati
            </button>
          </form>

          {authMsg && (
            <div style={{ marginTop: 12, fontSize: 12, color: '#fbbf24', lineHeight: 1.4 }}>
              {authMsg}
            </div>
          )}
        </div>
      </div>
    );
  }

  // 2. ELENCO SCHEDE (dopo il login, prima di aprire il dettaglio)
  if (!selectedPlan && activeTab === 'workout') {
    return (
      <div style={{ minHeight: '100vh', background: '#060b14', color: '#f1f5f9', paddingBottom: 100 }}>
        <div style={{ maxWidth: 680, margin: '0 auto', padding: '20px 14px 0' }}>
          <header style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 }}>
            <div>
              <div style={{ fontSize: 11, fontWeight: 700, color: '#10b981', letterSpacing: 0.7, textTransform: 'uppercase' }}>
                Never give up
              </div>
              <h1 style={{ margin: '4px 0 0', fontSize: 22, fontWeight: 800, color: '#f8fafc' }}>
                Scegli scheda
              </h1>
              <div style={{ fontSize: 13, color: '#64748b', marginTop: 3 }}>
                {todayLabel} · {isOnline ? 'Online' : 'Offline'}
                {user?.email ? ` · ${user.email}` : ''}
              </div>
            </div>

            {user && (
              <button
                type="button"
                onClick={handleSignOut}
                style={{
                  background: '#0f1b2e',
                  border: '1px solid #24344d',
                  color: '#cbd5e1',
                  borderRadius: 12,
                  padding: '9px 13px',
                  fontSize: 13,
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                Esci
              </button>
            )}
          </header>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 14, marginTop: 20 }}>
            {WORKOUT_PLANS.map((plan) => (
              <button
                key={plan.id}
                type="button"
                onClick={() => {
                  setStatusMsg('');
                  setSelectedPlanId(plan.id);
                }}
                style={{
                  textAlign: 'left',
                  width: '100%',
                  background: '#0b1322',
                  border: '1px solid #1a263b',
                  borderRadius: 18,
                  padding: 18,
                  cursor: 'pointer',
                  color: '#f8fafc',
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                  <span
                    style={{
                      background: '#0d2238',
                      border: '1px solid #1d4ed8',
                      color: '#7dd3fc',
                      fontSize: 11,
                      fontWeight: 800,
                      padding: '4px 10px',
                      borderRadius: 999,
                      letterSpacing: 0.4,
                    }}
                  >
                    {plan.code}
                  </span>
                  <span style={{ color: '#10b981', fontSize: 12, fontWeight: 700 }}>
                    {plan.exercises.length} esercizi →
                  </span>
                </div>

                <div style={{ fontSize: 18, fontWeight: 800, marginTop: 12 }}>
                  {plan.title}
                </div>
                <div style={{ fontSize: 13, color: '#94a3b8', marginTop: 6, lineHeight: 1.45 }}>
                  {plan.description}
                </div>
              </button>
            ))}
          </div>
        </div>

        <nav
          style={{
            position: 'fixed',
            left: 0,
            right: 0,
            bottom: 0,
            background: '#060c17',
            borderTop: '1px solid #162236',
            padding: '8px 12px 12px',
            zIndex: 30,
          }}
        >
          <div style={{ maxWidth: 656, margin: '0 auto', display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
            <button
              type="button"
              onClick={() => setActiveTab('workout')}
              style={{
                padding: '11px 12px',
                borderRadius: 12,
                border: '1px solid #0284c7',
                background: '#0b2239',
                color: '#38bdf8',
                fontWeight: 700,
                fontSize: 14,
                cursor: 'pointer',
              }}
            >
              📋 Allenamento
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('history')}
              style={{
                padding: '11px 12px',
                borderRadius: 12,
                border: '1px solid transparent',
                background: 'transparent',
                color: '#94a3b8',
                fontWeight: 700,
                fontSize: 14,
                cursor: 'pointer',
              }}
            >
              📈 Storico
            </button>
          </div>
        </nav>
      </div>
    );
  }

  // 3. DETTAGLIO SCHEDA / STORICO
  return (
    <div style={{ minHeight: '100vh', background: '#060b14', color: '#f1f5f9', paddingBottom: 148 }}>
      <div style={{ maxWidth: 680, margin: '0 auto', padding: '18px 14px 0' }}>
        <header style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 }}>
          <div>
            {activeTab === 'workout' && selectedPlan && (
              <button
                type="button"
                onClick={() => setSelectedPlanId(null)}
                style={{
                  background: 'transparent',
                  border: 0,
                  padding: 0,
                  color: '#38bdf8',
                  fontSize: 13,
                  fontWeight: 700,
                  cursor: 'pointer',
                  marginBottom: 4,
                }}
              >
                ← Schede
              </button>
            )}
            <h1 style={{ margin: 0, fontSize: 22, fontWeight: 800, letterSpacing: -0.3, color: '#f8fafc' }}>
              {activeTab === 'workout' ? selectedPlan?.title : 'Storico sessioni'}
            </h1>
            <div style={{ fontSize: 13, color: '#64748b', marginTop: 3 }}>
              {todayLabel} · {isOnline ? 'Online' : 'Offline'}
              {queueCount > 0 ? ` · Coda: ${queueCount}` : ''}
            </div>
          </div>

          {activeTab === 'workout' && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
              <button
                type="button"
                onClick={resetDraft}
                title="Nuova sessione / Azzera bozza"
                style={{
                  width: 40,
                  height: 40,
                  borderRadius: 12,
                  background: '#0f1b2e',
                  border: '1px solid #1e2d44',
                  color: '#cbd5e1',
                  cursor: 'pointer',
                  fontSize: 16,
                }}
              >
                ↻
              </button>
              <button
                type="button"
                onClick={saveSession}
                style={{
                  height: 40,
                  padding: '0 18px',
                  borderRadius: 12,
                  background: '#10b981',
                  border: 0,
                  color: '#032018',
                  fontWeight: 800,
                  fontSize: 15,
                  cursor: 'pointer',
                }}
              >
                Salva
              </button>
            </div>
          )}
        </header>

        {activeTab === 'workout' && (
          <>
            <div style={{ marginTop: 16 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, marginBottom: 6 }}>
                <span style={{ color: '#94a3b8' }}>Avanzamento sessione</span>
                <span style={{ color: '#38bdf8', fontWeight: 700 }}>
                  {totalSetsCompleted} / {totalSetsPlanned} serie ({progressPct}%)
                </span>
              </div>
              <div style={{ height: 6, borderRadius: 999, background: '#132036', overflow: 'hidden' }}>
                <div
                  style={{
                    width: `${progressPct}%`,
                    height: '100%',
                    background: 'linear-gradient(90deg, #0ea5e9, #10b981)',
                    transition: 'width 200ms ease',
                  }}
                />
              </div>
            </div>

            <div
              style={{
                marginTop: 14,
                background: '#0b1322',
                border: '1px solid #1a263b',
                borderRadius: 14,
                padding: '12px 14px',
                display: 'flex',
                alignItems: 'center',
                gap: 10,
                fontSize: 13,
                color: '#cbd5e1',
              }}
            >
              <span style={{ width: 8, height: 8, borderRadius: 999, background: '#f59e0b', flexShrink: 0 }} />
              <span>Spunta una serie per avviare in automatico il recupero.</span>
            </div>
          </>
        )}

        {statusMsg && (
          <div
            style={{
              marginTop: 10,
              background: '#062e24',
              border: '1px solid #10b981',
              color: '#a7f3d0',
              borderRadius: 12,
              padding: '10px 12px',
              fontSize: 13,
            }}
          >
            {statusMsg}
          </div>
        )}

        {activeTab === 'workout' ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14, marginTop: 16 }}>
            {exercises.map((ex, exIdx) => {
              const defReps = parseInt(ex.target_reps, 10) || '10';
              const rows = normalizeRows(draft[exIdx], ex.target_sets, defReps);
              const doneCount = rows.filter((r) => r.done).length;
              const isCollapsed = Boolean(collapsed[exIdx]);
              const tags = getTagsFromNotes(ex.notes);
              const imgSrc = getExerciseImage(ex);

              return (
                <section
                  key={ex.name}
                  style={{
                    background: '#0b1322',
                    border: '1px solid #1a263b',
                    borderRadius: 18,
                    padding: 16,
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <span
                        style={{
                          background: '#132238',
                          color: '#94a3b8',
                          fontSize: 12,
                          fontWeight: 700,
                          padding: '3px 8px',
                          borderRadius: 7,
                        }}
                      >
                        #{exIdx + 1}
                      </span>
                      <span style={{ color: '#38bdf8', fontWeight: 700, fontSize: 14 }}>
                        {rows.length} × {ex.target_reps}
                      </span>
                      <span style={{ color: '#64748b', fontSize: 13 }}>• rec. {ex.rest_seconds}&quot;</span>
                    </div>
                    <span style={{ color: '#94a3b8', fontSize: 13, fontWeight: 600 }}>
                      {doneCount}/{rows.length}
                    </span>
                  </div>

                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10, marginTop: 8 }}>
                    <h2 style={{ margin: 0, fontSize: 17, fontWeight: 700, color: '#f8fafc', lineHeight: 1.3 }}>
                      {ex.name}
                    </h2>
                    <button
                      type="button"
                      onClick={() => setCollapsed((p) => ({ ...p, [exIdx]: !p[exIdx] }))}
                      style={{
                        background: 'transparent',
                        border: 0,
                        color: '#94a3b8',
                        cursor: 'pointer',
                        fontSize: 16,
                        padding: '2px 6px',
                      }}
                    >
                      {isCollapsed ? '⌄' : '⌃'}
                    </button>
                  </div>

                  {tags.length > 0 && (
                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 10 }}>
                      {tags.map((t) => (
                        <span
                          key={t.label}
                          style={{
                            background: t.bg,
                            border: `1px solid ${t.border}`,
                            color: t.color,
                            fontSize: 12,
                            fontWeight: 600,
                            padding: '4px 10px',
                            borderRadius: 999,
                          }}
                        >
                          {t.label}
                        </span>
                      ))}
                    </div>
                  )}

                  {!isCollapsed && (
                    <>
                      {/* Immagine SEMPRE visibile */}
                      <div style={{ marginTop: 12 }}>
                        <img
                          src={imgSrc}
                          alt={ex.name}
                          loading="lazy"
                          onClick={() => setZoomImage({ src: imgSrc, title: ex.name })}
                          onError={(e) => {
                            if (e.currentTarget.src !== FALLBACK_SVG) e.currentTarget.src = FALLBACK_SVG;
                          }}
                          style={{
                            width: '100%',
                            maxHeight: 220,
                            objectFit: 'cover',
                            borderRadius: 12,
                            border: '1px solid #1e2d44',
                            cursor: 'zoom-in',
                            display: 'block',
                          }}
                        />
                      </div>

                      {ex.notes && (
                        <div
                          style={{
                            marginTop: 12,
                            background: '#060c17',
                            border: '1px solid #162236',
                            borderRadius: 12,
                            padding: '11px 13px',
                            fontSize: 13,
                            color: '#cbd5e1',
                            lineHeight: 1.45,
                          }}
                        >
                          <strong style={{ color: '#f8fafc' }}>Note tecniche:</strong> {ex.notes}
                        </div>
                      )}

                      <div style={{ display: 'flex', gap: 8, marginTop: 12, flexWrap: 'wrap' }}>
                        {ex.video_url && (
                          <a
                            href={ex.video_url}
                            target="_blank"
                            rel="noreferrer"
                            style={{
                              flex: '1 1 200px',
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              gap: 8,
                              background: '#2a111a',
                              border: '1px solid #5c1d30',
                              color: '#fda4af',
                              borderRadius: 12,
                              padding: '11px 14px',
                              fontWeight: 700,
                              fontSize: 14,
                              textDecoration: 'none',
                            }}
                          >
                            <span>▶</span>
                            <span>Video guida</span>
                          </a>
                        )}
                        <button
                          type="button"
                          onClick={() => startRestTimer(ex.rest_seconds || 90)}
                          style={{
                            background: '#0d2238',
                            border: '1px solid #1d4ed8',
                            color: '#7dd3fc',
                            borderRadius: 12,
                            padding: '11px 14px',
                            fontWeight: 700,
                            fontSize: 14,
                            cursor: 'pointer',
                          }}
                        >
                          Recupero {ex.rest_seconds}&quot;
                        </button>
                      </div>

                      <div
                        style={{
                          display: 'grid',
                          gridTemplateColumns: '52px minmax(0, 1fr) minmax(0, 1fr) 86px 52px',
                          gap: 8,
                          marginTop: 16,
                          padding: '0 4px',
                          fontSize: 11,
                          fontWeight: 700,
                          color: '#64748b',
                          textTransform: 'uppercase',
                          letterSpacing: 0.4,
                        }}
                      >
                        <span style={{ textAlign: 'center' }}>Serie</span>
                        <span style={{ textAlign: 'center' }}>Carico kg</span>
                        <span style={{ textAlign: 'center' }}>Reps</span>
                        <span style={{ textAlign: 'center' }}>RIR</span>
                        <span style={{ textAlign: 'center' }}>OK</span>
                      </div>

                      <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 8 }}>
                        {rows.map((row, sIdx) => (
                          <div
                            key={sIdx}
                            style={{
                              display: 'grid',
                              gridTemplateColumns: '52px minmax(0, 1fr) minmax(0, 1fr) 86px 52px',
                              gap: 8,
                              alignItems: 'center',
                              background: row.done ? '#06261d' : '#08101d',
                              border: `1px solid ${row.done ? '#10b981' : '#142033'}`,
                              borderRadius: 12,
                              padding: '8px 8px',
                            }}
                          >
                            <span style={{ textAlign: 'center', color: '#94a3b8', fontWeight: 700, fontSize: 13 }}>
                              #{sIdx + 1}
                            </span>
                            <input
                              type="number"
                              step="0.5"
                              placeholder="kg"
                              value={row.weight}
                              onChange={(e) => updateSet(exIdx, sIdx, 'weight', e.target.value)}
                              style={{
                                minWidth: 0,
                                width: '100%',
                                background: '#111c30',
                                border: '1px solid #22324d',
                                borderRadius: 10,
                                padding: '10px 8px',
                                color: '#f8fafc',
                                textAlign: 'center',
                                fontWeight: 600,
                              }}
                            />
                            <input
                              type="number"
                              value={row.reps}
                              onChange={(e) => updateSet(exIdx, sIdx, 'reps', e.target.value)}
                              style={{
                                minWidth: 0,
                                width: '100%',
                                background: '#111c30',
                                border: '1px solid #22324d',
                                borderRadius: 10,
                                padding: '10px 8px',
                                color: '#f8fafc',
                                textAlign: 'center',
                                fontWeight: 700,
                              }}
                            />
                            <select
                              value={row.rir}
                              onChange={(e) => updateSet(exIdx, sIdx, 'rir', e.target.value)}
                              style={{
                                minWidth: 0,
                                width: '100%',
                                background: '#111c30',
                                border: '1px solid #22324d',
                                borderRadius: 10,
                                padding: '10px 6px',
                                color: '#f8fafc',
                                textAlign: 'center',
                                fontWeight: 600,
                              }}
                            >
                              <option value="0">0</option>
                              <option value="1">1</option>
                              <option value="2">2</option>
                              <option value="3">3</option>
                              <option value="4">4</option>
                            </select>
                            <button
                              type="button"
                              onClick={() => toggleDone(exIdx, sIdx)}
                              aria-label={`Completa serie ${sIdx + 1}`}
                              style={{
                                height: 38,
                                borderRadius: 10,
                                border: `1px solid ${row.done ? '#10b981' : '#263650'}`,
                                background: row.done ? '#10b981' : '#111c30',
                                color: row.done ? '#032018' : '#64748b',
                                fontWeight: 800,
                                cursor: 'pointer',
                              }}
                            >
                              ✓
                            </button>
                          </div>
                        ))}
                      </div>

                      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 10 }}>
                        <button
                          type="button"
                          onClick={() => removeSet(exIdx)}
                          disabled={rows.length <= 1}
                          style={{
                            background: '#0f1b2e',
                            border: '1px solid #24344d',
                            color: rows.length <= 1 ? '#475569' : '#cbd5e1',
                            borderRadius: 9,
                            padding: '6px 10px',
                            fontSize: 12,
                            fontWeight: 700,
                            cursor: rows.length <= 1 ? 'not-allowed' : 'pointer',
                          }}
                        >
                          - Serie
                        </button>
                        <button
                          type="button"
                          onClick={() => addSet(exIdx)}
                          style={{
                            background: '#0f1b2e',
                            border: '1px solid #10b981',
                            color: '#34d399',
                            borderRadius: 9,
                            padding: '6px 10px',
                            fontSize: 12,
                            fontWeight: 700,
                            cursor: 'pointer',
                          }}
                        >
                          + Serie
                        </button>
                      </div>
                    </>
                  )}
                </section>
              );
            })}
          </div>
        ) : (
          <div style={{ marginTop: 16, display: 'flex', flexDirection: 'column', gap: 12 }}>
            {user && (
              <div
                style={{
                  background: '#0b1322',
                  border: '1px solid #1a263b',
                  borderRadius: 14,
                  padding: 14,
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                }}
              >
                <span style={{ fontSize: 13, color: '#cbd5e1' }}>
                  Account: <strong>{user.email}</strong>
                </span>
                <button
                  type="button"
                  onClick={handleSignOut}
                  style={{
                    background: '#17253b',
                    color: '#f8fafc',
                    border: '1px solid #2c4161',
                    borderRadius: 9,
                    padding: '7px 12px',
                    cursor: 'pointer',
                  }}
                >
                  Esci
                </button>
              </div>
            )}

            {historyItems.length === 0 ? (
              <div
                style={{
                  background: '#0b1322',
                  border: '1px solid #1a263b',
                  borderRadius: 14,
                  padding: 18,
                  color: '#94a3b8',
                  fontSize: 14,
                }}
              >
                Nessuna sessione in coda locale. Le sessioni sincronizzate su Supabase sono archiviate sul cloud.
              </div>
            ) : (
              historyItems.map((item) => (
                <div
                  key={item.id}
                  style={{ background: '#0b1322', border: '1px solid #1a263b', borderRadius: 14, padding: 14 }}
                >
                  <div style={{ fontWeight: 700 }}>{item.payload?.workoutName || 'Sessione'}</div>
                  <div style={{ fontSize: 12, color: '#64748b', marginTop: 4 }}>
                    In attesa di sincronizzazione ·{' '}
                    {item.payload?.savedAt ? new Date(item.payload.savedAt).toLocaleString('it-IT') : ''}
                  </div>
                </div>
              ))
            )}
          </div>
        )}
      </div>

      {zoomImage && (
        <div
          onClick={() => setZoomImage(null)}
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(2, 6, 14, 0.88)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 16,
            zIndex: 60,
          }}
        >
          <div onClick={(e) => e.stopPropagation()} style={{ maxWidth: 760, width: '100%' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
              <strong style={{ fontSize: 14 }}>{zoomImage.title}</strong>
              <button
                type="button"
                onClick={() => setZoomImage(null)}
                style={{ background: '#17253b', color: '#fff', border: 0, borderRadius: 9, padding: '6px 12px', cursor: 'pointer' }}
              >
                Chiudi
              </button>
            </div>
            <img
              src={zoomImage.src}
              alt={zoomImage.title}
              style={{ width: '100%', maxHeight: '78vh', objectFit: 'contain', borderRadius: 14, background: '#060b14' }}
            />
          </div>
        </div>
      )}

      {timerVisible && activeTab === 'workout' && selectedPlan && (
        <div
          style={{
            position: 'fixed',
            left: 12,
            right: 12,
            bottom: 78,
            maxWidth: 656,
            margin: '0 auto',
            background: '#0c1627',
            border: '1px solid #1e3352',
            borderRadius: 18,
            padding: '12px 14px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
            boxShadow: '0 14px 36px rgba(0,0,0,0.65)',
            zIndex: 40,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <span style={{ fontSize: 22, fontWeight: 800, color: '#38bdf8', fontVariantNumeric: 'tabular-nums' }}>
              {formatClock(secondsLeft || timerPreset)}
            </span>
            {[60, 90, 120].map((sec) => (
              <button
                key={sec}
                type="button"
                onClick={() => {
                  setTimerPreset(sec);
                  setSecondsLeft(sec);
                  setTimerRunning(false);
                }}
                style={{
                  background: timerPreset === sec ? '#1d3557' : '#111d30',
                  border: '1px solid #263b5c',
                  color: '#e2e8f0',
                  borderRadius: 9,
                  padding: '6px 9px',
                  fontSize: 12,
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                {sec}&quot;
              </button>
            ))}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <button
              type="button"
              onClick={() => {
                if (secondsLeft <= 0) setSecondsLeft(timerPreset);
                setTimerRunning((r) => !r);
              }}
              style={{
                background: '#0ea5e9',
                color: '#041726',
                border: 0,
                borderRadius: 11,
                padding: '9px 16px',
                fontWeight: 800,
                fontSize: 14,
                cursor: 'pointer',
              }}
            >
              {timerRunning ? 'Pausa' : 'Avvia'}
            </button>
            <button
              type="button"
              onClick={() => {
                setTimerRunning(false);
                setSecondsLeft(0);
                setTimerVisible(false);
              }}
              aria-label="Chiudi timer"
              style={{
                width: 36,
                height: 36,
                borderRadius: 10,
                background: '#132036',
                border: '1px solid #24344d',
                color: '#cbd5e1',
                cursor: 'pointer',
                fontWeight: 700,
              }}
            >
              ✕
            </button>
          </div>
        </div>
      )}

      <nav
        style={{
          position: 'fixed',
          left: 0,
          right: 0,
          bottom: 0,
          background: '#060c17',
          borderTop: '1px solid #162236',
          padding: '8px 12px 12px',
          zIndex: 30,
        }}
      >
        <div style={{ maxWidth: 656, margin: '0 auto', display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
          <button
            type="button"
            onClick={() => setActiveTab('workout')}
            style={{
              padding: '11px 12px',
              borderRadius: 12,
              border: `1px solid ${activeTab === 'workout' ? '#0284c7' : 'transparent'}`,
              background: activeTab === 'workout' ? '#0b2239' : 'transparent',
              color: activeTab === 'workout' ? '#38bdf8' : '#94a3b8',
              fontWeight: 700,
              fontSize: 14,
              cursor: 'pointer',
            }}
          >
            📋 Allenamento
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('history')}
            style={{
              padding: '11px 12px',
              borderRadius: 12,
              border: `1px solid ${activeTab === 'history' ? '#0284c7' : 'transparent'}`,
              background: activeTab === 'history' ? '#0b2239' : 'transparent',
              color: activeTab === 'history' ? '#38bdf8' : '#94a3b8',
              fontWeight: 700,
              fontSize: 14,
              cursor: 'pointer',
            }}
          >
            📈 Storico
          </button>
        </div>
      </nav>
    </div>
  );
}
