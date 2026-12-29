import React, { useEffect, useMemo, useRef, useState } from 'react';
import seed from './data/seed.json';
import { isSupabaseConfigured, supabase } from './lib/supabase';
import { enqueueSession, getQueue, loadDraft, removeFromQueue, saveDraft } from './lib/storage';

function playBeep() {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.value = 880;
    gain.gain.value = 0.15;
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    setTimeout(() => {
      osc.stop();
      ctx.close();
    }, 350);
  } catch {
    // Ignora blocchi audio del browser
  }
}

export default function App() {
  const [draft, setDraft] = useState(() => loadDraft());
  const [secondsLeft, setSecondsLeft] = useState(0);
  const [isOnline, setIsOnline] = useState(() => navigator.onLine);
  const [queueCount, setQueueCount] = useState(() => getQueue().length);
  const [statusMsg, setStatusMsg] = useState('');
  const [user, setUser] = useState(null);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [authMsg, setAuthMsg] = useState('');
  const intervalRef = useRef(null);

  const exercises = seed.exercises || [];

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
    if (!isSupabaseConfigured || !supabase) return;
    supabase.auth.getUser().then(({ data }) => setUser(data?.user ?? null));
    const { data: sub } = supabase.auth.onAuthStateChange((_event, session) => {
      setUser(session?.user ?? null);
    });
    return () => sub?.subscription?.unsubscribe();
  }, []);

  useEffect(() => {
    if (secondsLeft <= 0) {
      clearInterval(intervalRef.current);
      return;
    }
    intervalRef.current = setInterval(() => {
      setSecondsLeft((prev) => {
        if (prev <= 1) {
          clearInterval(intervalRef.current);
          playBeep();
          if (navigator.vibrate) navigator.vibrate([200, 100, 200]);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => clearInterval(intervalRef.current);
  }, [secondsLeft]);

  const totalSetsCompleted = useMemo(() => {
    return Object.values(draft).reduce((acc, exSets) => {
      if (!Array.isArray(exSets)) return acc;
      return acc + exSets.filter((s) => s && s.done).length;
    }, 0);
  }, [draft]);

  function updateSet(exIdx, setIdx, field, value) {
    setDraft((prev) => {
      const ex = exercises[exIdx];
      const currentRows = Array.isArray(prev[exIdx])
        ? [...prev[exIdx]]
        : Array.from({ length: ex.target_sets }, () => ({ weight: '', reps: '', rir: '', done: false }));
      currentRows[setIdx] = { ...(currentRows[setIdx] || {}), [field]: value };
      return { ...prev, [exIdx]: currentRows };
    });
  }

  function toggleDone(exIdx, setIdx) {
    const ex = exercises[exIdx];
    const currentRows = Array.isArray(draft[exIdx])
      ? [...draft[exIdx]]
      : Array.from({ length: ex.target_sets }, () => ({ weight: '', reps: '', rir: '', done: false }));
    const nextDone = !currentRows[setIdx]?.done;
    updateSet(exIdx, setIdx, 'done', nextDone);
    if (nextDone && ex.rest_seconds) {
      setSecondsLeft(ex.rest_seconds);
    }
  }

  async function handleSignIn(e) {
    e.preventDefault();
    if (!supabase) return;
    setAuthMsg('');
    const { error } = await supabase.auth.signInWithPassword({ email, password });
    if (error) setAuthMsg(error.message);
  }

  async function handleSignUp() {
    if (!supabase) return;
    setAuthMsg('');
    const { error } = await supabase.auth.signUp({ email, password });
    setAuthMsg(error ? error.message : 'Registrazione inviata: controlla la mail se richiesta conferma.');
  }

  async function handleSignOut() {
    if (!supabase) return;
    await supabase.auth.signOut();
  }

  async function syncQueue() {
    if (!isSupabaseConfigured || !supabase || !navigator.onLine) return;
    const queue = getQueue();
    if (!queue.length) return;

    const { data: authData } = await supabase.auth.getUser();
    const activeUser = authData?.user;
    if (!activeUser) return;

    for (const item of queue) {
      const { data: logRow, error: logErr } = await supabase
        .from('workout_logs')
        .insert({ user_id: activeUser.id, notes: item.payload.workoutName })
        .select('id')
        .single();
      if (logErr) continue;

      const rows = [];
      item.payload.exercises.forEach((ex, exIdx) => {
        const sets = item.payload.draft[exIdx] || [];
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
    setQueueCount(getQueue().length);
  }

  useEffect(() => {
    if (isOnline && user) syncQueue();
  }, [isOnline, user]);

  function finishSession() {
    enqueueSession({
      workoutName: seed.name,
      exercises,
      draft,
    });
    setQueueCount(getQueue().length);
    setStatusMsg('Sessione salvata in coda locale. Se sei connesso e autenticato parte il sync su Supabase.');
    syncQueue();
  }

  return (
    <div style={{ maxWidth: 680, margin: '0 auto', padding: '16px 14px 110px' }}>
      <header style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, marginBottom: 16 }}>
        <div>
          <h1 style={{ margin: 0, fontSize: 20 }}>Never give up - Gym Tracker</h1>
          <div style={{ fontSize: 12, color: '#a1a1aa', marginTop: 4 }}>
            {seed.name} · {isOnline ? 'Online' : 'Offline'} · Serie: {totalSetsCompleted} · Coda: {queueCount}
          </div>
        </div>
        <button
          onClick={finishSession}
          style={{
            background: '#22c55e',
            color: '#052e16',
            border: 0,
            borderRadius: 10,
            padding: '10px 14px',
            fontWeight: 700,
            cursor: 'pointer',
          }}
        >
          Salva sessione
        </button>
      </header>

      {isSupabaseConfigured && (
        <section style={{ background: '#18181b', border: '1px solid #27272a', borderRadius: 12, padding: 12, marginBottom: 16 }}>
          {user ? (
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
              <span style={{ fontSize: 13 }}>Loggato come <strong>{user.email}</strong></span>
              <button onClick={handleSignOut} style={{ background: '#27272a', color: '#fff', border: 0, borderRadius: 8, padding: '6px 10px', cursor: 'pointer' }}>
                Esci
              </button>
            </div>
          ) : (
            <form onSubmit={handleSignIn} style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
              <input
                type="email"
                required
                placeholder="Email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                style={{ flex: '1 1 180px', background: '#09090b', border: '1px solid #3f3f46', borderRadius: 8, padding: '8px 10px', color: '#fff' }}
              />
              <input
                type="password"
                required
                placeholder="Password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                style={{ flex: '1 1 140px', background: '#09090b', border: '1px solid #3f3f46', borderRadius: 8, padding: '8px 10px', color: '#fff' }}
              />
              <button type="submit" style={{ background: '#3b82f6', color: '#fff', border: 0, borderRadius: 8, padding: '8px 12px', fontWeight: 600, cursor: 'pointer' }}>
                Accedi
              </button>
              <button type="button" onClick={handleSignUp} style={{ background: '#27272a', color: '#fff', border: 0, borderRadius: 8, padding: '8px 12px', cursor: 'pointer' }}>
                Registrati
              </button>
              {authMsg && <div style={{ width: '100%', fontSize: 12, color: '#fbbf24' }}>{authMsg}</div>}
            </form>
          )}
        </section>
      )}

      {!isSupabaseConfigured && (
        <div style={{ background: '#27272a', border: '1px solid #3f3f46', borderRadius: 10, padding: 12, fontSize: 13, marginBottom: 16 }}>
          Supabase non ancora configurato: imposta <code>VITE_SUPABASE_URL</code> e <code>VITE_SUPABASE_ANON_KEY</code> su Vercel per abilitare il cloud.
        </div>
      )}

      {statusMsg && (
        <div style={{ background: '#14532d', color: '#dcfce7', borderRadius: 10, padding: 10, fontSize: 13, marginBottom: 16 }}>
          {statusMsg}
        </div>
      )}

      <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        {exercises.map((ex, exIdx) => {
          const rows = Array.from({ length: ex.target_sets }, (_, i) => draft[exIdx]?.[i] || { weight: '', reps: '', rir: '', done: false });
          return (
            <section
              key={ex.name}
              style={{ background: '#18181b', border: '1px solid #27272a', borderRadius: 14, padding: 14 }}
            >
              <div style={{ fontWeight: 700, fontSize: 15 }}>{exIdx + 1}. {ex.name}</div>
              <div style={{ fontSize: 12, color: '#a1a1aa', marginTop: 4 }}>
                Target: {ex.target_sets} × {ex.target_reps} · Rec: {ex.rest_seconds}&quot;
              </div>
              {ex.notes && (
                <div style={{ fontSize: 12, color: '#d4d4d8', background: '#09090b', padding: 8, borderRadius: 8, marginTop: 8 }}>
                  {ex.notes}
                </div>
              )}
              {ex.video_url && (
                <div style={{ marginTop: 8 }}>
                  <a href={ex.video_url} target="_blank" rel="noreferrer" style={{ color: '#60a5fa', fontSize: 12 }}>
                    Video tutorial →
                  </a>
                </div>
              )}

              <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 12 }}>
                {rows.map((row, sIdx) => (
                  <div
                    key={sIdx}
                    style={{
                      display: 'grid',
                      gridTemplateColumns: '36px 1fr 1fr 64px 44px',
                      gap: 6,
                      alignItems: 'center',
                    }}
                  >
                    <span style={{ fontSize: 12, color: '#a1a1aa' }}>S{sIdx + 1}</span>
                    <input
                      type="number"
                      step="0.5"
                      placeholder="Kg"
                      value={row.weight}
                      onChange={(e) => updateSet(exIdx, sIdx, 'weight', e.target.value)}
                      style={{ background: '#09090b', border: '1px solid #3f3f46', borderRadius: 8, padding: '8px 6px', color: '#fff', width: '100%' }}
                    />
                    <input
                      type="number"
                      placeholder="Rip"
                      value={row.reps}
                      onChange={(e) => updateSet(exIdx, sIdx, 'reps', e.target.value)}
                      style={{ background: '#09090b', border: '1px solid #3f3f46', borderRadius: 8, padding: '8px 6px', color: '#fff', width: '100%' }}
                    />
                    <input
                      type="number"
                      placeholder="RIR"
                      value={row.rir}
                      onChange={(e) => updateSet(exIdx, sIdx, 'rir', e.target.value)}
                      style={{ background: '#09090b', border: '1px solid #3f3f46', borderRadius: 8, padding: '8px 6px', color: '#fff', width: '100%' }}
                    />
                    <button
                      onClick={() => toggleDone(exIdx, sIdx)}
                      aria-label={`Completa serie ${sIdx + 1}`}
                      style={{
                        background: row.done ? '#22c55e' : '#27272a',
                        color: row.done ? '#052e16' : '#e4e4e7',
                        border: 0,
                        borderRadius: 8,
                        height: 36,
                        fontWeight: 700,
                        cursor: 'pointer',
                      }}
                    >
                      ✓
                    </button>
                  </div>
                ))}
              </div>
            </section>
          );
        })}
      </div>

      {secondsLeft > 0 && (
        <div
          style={{
            position: 'fixed',
            left: 12,
            right: 12,
            bottom: 12,
            maxWidth: 656,
            margin: '0 auto',
            background: '#18181b',
            border: '1px solid #22c55e',
            borderRadius: 14,
            padding: '12px 16px',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            boxShadow: '0 10px 30px rgba(0,0,0,0.6)',
          }}
        >
          <div style={{ fontWeight: 700 }}>Recupero: {secondsLeft}s</div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button onClick={() => setSecondsLeft((s) => s + 15)} style={{ padding: '6px 10px', borderRadius: 8, border: '1px solid #3f3f46', background: '#27272a', color: '#fff' }}>
              +15s
            </button>
            <button onClick={() => setSecondsLeft(0)} style={{ padding: '6px 10px', borderRadius: 8, border: 0, background: '#ef4444', color: '#fff', fontWeight: 700 }}>
              Stop
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
