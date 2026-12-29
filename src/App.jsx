import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { createClient } from '@supabase/supabase-js';

// ── Template locali in src/data/<ciclo>/day-*.json (usati per l'import iniziale)
const DEFAULT_CYCLE = '2026-12-29_ipertrofia';

const seedModules = import.meta.glob('./data/*/day-*.json', {
  eager: true,
});

const SEED_PLANS = Object.entries(seedModules)
  .sort(([a], [b]) => a.localeCompare(b))
  .map(([path, mod], idx) => {
    const parts = path.split('/');
    const cycleSlug = parts[2] || DEFAULT_CYCLE;
    const fileName = parts[3] || `day-${idx + 1}.json`;
    const fallbackKey = fileName.replace('.json', '');
    const data = mod.default || mod;

    return {
      cycle_slug: cycleSlug,
      plan_key: data.id || fallbackKey,
      code: data.code || fallbackKey.replace('-', ' ').toUpperCase(),
      title: data.name || data.title || fallbackKey,
      description: data.description || '',
      exercises: Array.isArray(data.exercises) ? data.exercises : [],
      sort_order: idx + 1,
    };
  });

// ── Supabase client ──────────────────────────────────────────────────────────
const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
const supabaseKey = import.meta.env.VITE_SUPABASE_ANON_KEY;
const supabase = supabaseUrl && supabaseKey ? createClient(supabaseUrl, supabaseKey) : null;

// ── Utility ──────────────────────────────────────────────────────────────────
const draftKey = (userId, cycle, planKey) =>
  `ngu_draft_${userId}_${cycle}_${planKey}`;
const QUEUE_KEY = 'ngu_offline_queue_v2';

const getYouTubeId = (url = '') => {
  const m = url.match(/(?:v=|youtu\.be\/|embed\/)([A-Za-z0-9_-]{11})/);
  return m ? m[1] : null;
};

const getFallbackThumb = (videoUrl) => {
  const id = getYouTubeId(videoUrl);
  return id ? `https://img.youtube.com/vi/${id}/hqdefault.jpg` : '';
};

const formatTime = (sec) => {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
};

const formatCycleLabel = (cycle = '') => cycle.replace(/_/g, ' · ');

const createInitialSets = (exercise) => {
  const count = Number(exercise.target_sets) || 3;
  return Array.from({ length: count }, () => ({
    kg: '',
    reps: '',
    rir: '2',
    done: false,
  }));
};

const createEmptyDraft = (plan) => {
  const exercisesState = {};
  (plan?.exercises || []).forEach((ex, idx) => {
    exercisesState[idx] = {
      sets: createInitialSets(ex),
      note: '',
      tags: [],
    };
  });
  return {
    updatedAt: Date.now(),
    exercises: exercisesState,
  };
};

const NOTE_TAGS = ['Spalla destra', 'Epitroclea', 'Lombari', 'Carico ok', 'Aumenta next'];

// ── Componente principale ────────────────────────────────────────────────────
export default function App() {
  const [session, setSession] = useState(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [authMode, setAuthMode] = useState('login'); // 'login' | 'signup'
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [authError, setAuthError] = useState('');
  const [authInfo, setAuthInfo] = useState('');

  // Schede caricate da Supabase per l'utente corrente
  const [remotePlans, setRemotePlans] = useState([]);
  const [plansLoading, setPlansLoading] = useState(false);
  const [importingSeeds, setImportingSeeds] = useState(false);

  const [selectedCycle, setSelectedCycle] = useState('');
  const [selectedPlanKey, setSelectedPlanKey] = useState(null);
  const [draft, setDraft] = useState(null);
  const [saving, setSaving] = useState(false);
  const [toast, setToast] = useState('');
  const [lightbox, setLightbox] = useState(null);
  const [isOnline, setIsOnline] = useState(navigator.onLine);

  // Rest Timer
  const [timerLeft, setTimerLeft] = useState(0);
  const [timerTotal, setTimerTotal] = useState(0);
  const [timerRunning, setTimerRunning] = useState(false);
  const timerRef = useRef(null);

  const userId = session?.user?.id || null;

  // Raggruppa le schede Supabase per ciclo
  const { cycles, plansByCycle } = useMemo(() => {
    const grouped = {};
    remotePlans.forEach((row) => {
      const c = row.cycle_slug || DEFAULT_CYCLE;
      if (!grouped[c]) grouped[c] = [];
      grouped[c].push({
        id: row.plan_key,
        db_id: row.id,
        cycle: c,
        code: row.code,
        title: row.title,
        description: row.description || '',
        exercises: Array.isArray(row.exercises) ? row.exercises : [],
        sort_order: row.sort_order ?? 0,
      });
    });

    const sortedCycles = Object.keys(grouped).sort((a, b) => b.localeCompare(a));
    sortedCycles.forEach((c) => {
      grouped[c].sort((a, b) => (a.sort_order - b.sort_order) || a.id.localeCompare(b.id));
    });

    return { cycles: sortedCycles, plansByCycle: grouped };
  }, [remotePlans]);

  const cyclePlans = useMemo(
    () => plansByCycle[selectedCycle] || [],
    [plansByCycle, selectedCycle]
  );

  const selectedPlan = useMemo(
    () => cyclePlans.find((p) => p.id === selectedPlanKey) || null,
    [cyclePlans, selectedPlanKey]
  );

  // ── Toast helper ───────────────────────────────────────────────────────────
  const showToast = useCallback((msg) => {
    setToast(msg);
    setTimeout(() => setToast(''), 2800);
  }, []);

  // ── Caricamento schede dell'utente da Supabase ─────────────────────────────
  const fetchUserPlans = useCallback(async (uid) => {
    if (!supabase || !uid) return;
    setPlansLoading(true);
    try {
      const { data, error } = await supabase
        .from('workout_plans')
        .select('*')
        .eq('user_id', uid)
        .order('cycle_slug', { ascending: false })
        .order('sort_order', { ascending: true });

      if (error) throw error;
      const rows = data || [];
      setRemotePlans(rows);

      if (rows.length > 0) {
        const availableCycles = [...new Set(rows.map((r) => r.cycle_slug))].sort((a, b) =>
          b.localeCompare(a)
        );
        setSelectedCycle((prev) =>
          prev && availableCycles.includes(prev) ? prev : availableCycles[0]
        );
      } else {
        setSelectedCycle('');
      }
    } catch (err) {
      showToast('Errore caricamento schede: ' + (err?.message || 'rete'));
    } finally {
      setPlansLoading(false);
    }
  }, [showToast]);

  // ── Sincronizza coda offline SOLO per l'utente corrente ────────────────────
  const flushOfflineQueue = useCallback(async (uid) => {
    if (!supabase || !navigator.onLine || !uid) return;
    try {
      const raw = localStorage.getItem(QUEUE_KEY);
      if (!raw) return;
      const queue = JSON.parse(raw);
      if (!Array.isArray(queue) || queue.length === 0) return;

      const remaining = [];
      let syncedCount = 0;

      for (const item of queue) {
        if (item.user_id !== uid) {
          remaining.push(item);
          continue;
        }
        const { error } = await supabase.from('workouts').insert(item);
        if (error) {
          remaining.push(item);
        } else {
          syncedCount += 1;
        }
      }

      localStorage.setItem(QUEUE_KEY, JSON.stringify(remaining));
      if (syncedCount > 0) {
        showToast(`${syncedCount} allenamento/i offline sincronizzati`);
      }
    } catch {
      // ignora errori di parsing
    }
  }, [showToast]);

  // ── Auth listener ──────────────────────────────────────────────────────────
  useEffect(() => {
    if (!supabase) {
      setAuthLoading(false);
      return;
    }
    supabase.auth.getSession().then(({ data }) => {
      setSession(data?.session || null);
      setAuthLoading(false);
    });
    const { data: listener } = supabase.auth.onAuthStateChange((_event, newSession) => {
      setSession(newSession);
      if (!newSession) {
        setRemotePlans([]);
        setSelectedCycle('');
        setSelectedPlanKey(null);
        setDraft(null);
      }
    });
    return () => listener?.subscription?.unsubscribe();
  }, []);

  // ── Quando cambia utente loggato, carica schede e sincronizza coda ─────────
  useEffect(() => {
    if (!userId) return;
    fetchUserPlans(userId);
    flushOfflineQueue(userId);
  }, [userId, fetchUserPlans, flushOfflineQueue]);

  // ── Online / offline ───────────────────────────────────────────────────────
  useEffect(() => {
    const onOnline = () => {
      setIsOnline(true);
      if (userId) flushOfflineQueue(userId);
    };
    const onOffline = () => setIsOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, [userId, flushOfflineQueue]);

  // ── Caricamento bozza quando cambi scheda / ciclo / utente ─────────────────
  useEffect(() => {
    if (!selectedPlan || !userId) {
      setDraft(null);
      return;
    }
    try {
      const saved = localStorage.getItem(
        draftKey(userId, selectedPlan.cycle, selectedPlan.id)
      );
      if (saved) {
        setDraft(JSON.parse(saved));
        return;
      }
    } catch {
      // fallback a bozza vuota
    }
    setDraft(createEmptyDraft(selectedPlan));
  }, [selectedPlan, userId]);

  // ── Salvataggio automatico bozza locale ────────────────────────────────────
  useEffect(() => {
    if (!selectedPlan || !draft || !userId) return;
    try {
      localStorage.setItem(
        draftKey(userId, selectedPlan.cycle, selectedPlan.id),
        JSON.stringify(draft)
      );
    } catch {
      // storage pieno
    }
  }, [selectedPlan, draft, userId]);

  // ── Rest timer effect ──────────────────────────────────────────────────────
  useEffect(() => {
    if (!timerRunning) return;
    timerRef.current = setInterval(() => {
      setTimerLeft((prev) => {
        if (prev <= 1) {
          clearInterval(timerRef.current);
          setTimerRunning(false);
          if (navigator.vibrate) navigator.vibrate([150, 80, 150]);
          try {
            const ctx = new (window.AudioContext || window.webkitAudioContext)();
            const osc = ctx.createOscillator();
            osc.type = 'sine';
            osc.frequency.value = 880;
            osc.connect(ctx.destination);
            osc.start();
            osc.stop(ctx.currentTime + 0.18);
          } catch {
            // audio bloccato dal browser
          }
          showToast('Recupero terminato!');
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => clearInterval(timerRef.current);
  }, [timerRunning, showToast]);

  const startRest = (seconds) => {
    clearInterval(timerRef.current);
    setTimerTotal(seconds);
    setTimerLeft(seconds);
    setTimerRunning(true);
  };

  // ── Azioni Auth ────────────────────────────────────────────────────────────
  const handleAuthSubmit = async (e) => {
    e.preventDefault();
    setAuthError('');
    setAuthInfo('');
    if (!supabase) {
      setAuthError('Supabase non configurato (.env mancante).');
      return;
    }

    if (authMode === 'login') {
      const { error } = await supabase.auth.signInWithPassword({ email, password });
      if (error) setAuthError(error.message);
      return;
    }

    const { data, error } = await supabase.auth.signUp({
      email,
      password,
      options: {
        emailRedirectTo: window.location.origin,
      },
    });
    if (error) {
      setAuthError(error.message);
    } else if (!data?.session) {
      setAuthInfo('Account creato! Controlla la tua email per confermare l’iscrizione.');
    }
  };

  const handleLogout = async () => {
    if (supabase) await supabase.auth.signOut();
    setSelectedPlanKey(null);
    setSelectedCycle('');
  };

  // ── Importa i template locali in workout_plans per l'utente corrente ───────
  const handleImportSeedPlans = async () => {
    if (!supabase || !userId) return;
    if (SEED_PLANS.length === 0) {
      showToast('Nessun template trovato in src/data/');
      return;
    }
    setImportingSeeds(true);
    try {
      const rows = SEED_PLANS.map((p) => ({
        ...p,
        user_id: userId,
      }));
      const { error } = await supabase
        .from('workout_plans')
        .upsert(rows, { onConflict: 'user_id,cycle_slug,plan_key' });
      if (error) throw error;
      showToast('Schede base importate nel tuo account!');
      await fetchUserPlans(userId);
    } catch (err) {
      showToast('Errore import: ' + (err?.message || 'riprova'));
    } finally {
      setImportingSeeds(false);
    }
  };

  // ── Azioni su serie / note / tag ───────────────────────────────────────────
  const updateSet = (exIdx, setIdx, field, value) => {
    setDraft((prev) => {
      const next = structuredClone(prev);
      const row = next.exercises[exIdx].sets[setIdx];
      row[field] = value;
      next.updatedAt = Date.now();
      return next;
    });
  };

  const toggleSetDone = (exIdx, setIdx, restSeconds) => {
    const currentlyDone = draft.exercises[exIdx].sets[setIdx].done;
    updateSet(exIdx, setIdx, 'done', !currentlyDone);
    if (!currentlyDone && restSeconds) {
      startRest(restSeconds);
    }
  };

  const addSet = (exIdx) => {
    setDraft((prev) => {
      const next = structuredClone(prev);
      const sets = next.exercises[exIdx].sets;
      const last = sets[sets.length - 1] || { kg: '', reps: '', rir: '2' };
      sets.push({ kg: last.kg, reps: last.reps, rir: last.rir, done: false });
      next.updatedAt = Date.now();
      return next;
    });
  };

  const removeSet = (exIdx, setIdx) => {
    setDraft((prev) => {
      const next = structuredClone(prev);
      if (next.exercises[exIdx].sets.length > 1) {
        next.exercises[exIdx].sets.splice(setIdx, 1);
      }
      next.updatedAt = Date.now();
      return next;
    });
  };

  const updateNote = (exIdx, value) => {
    setDraft((prev) => {
      const next = structuredClone(prev);
      next.exercises[exIdx].note = value;
      next.updatedAt = Date.now();
      return next;
    });
  };

  const toggleTag = (exIdx, tag) => {
    setDraft((prev) => {
      const next = structuredClone(prev);
      const tags = next.exercises[exIdx].tags || [];
      next.exercises[exIdx].tags = tags.includes(tag)
        ? tags.filter((t) => t !== tag)
        : [...tags, tag];
      next.updatedAt = Date.now();
      return next;
    });
  };

  // ── Salvataggio sessione (online o coda offline) ───────────────────────────
  const handleSaveWorkout = async () => {
    if (!selectedPlan || !draft || !userId) return;
    setSaving(true);
    const payload = {
      user_id: userId,
      plan_id: selectedPlan.id,
      cycle: selectedPlan.cycle,
      title: selectedPlan.title,
      data: draft,
      created_at: new Date().toISOString(),
    };

    try {
      if (supabase && navigator.onLine) {
        const { error } = await supabase.from('workouts').insert(payload);
        if (error) throw error;
        showToast('Allenamento salvato!');
      } else {
        const existing = JSON.parse(localStorage.getItem(QUEUE_KEY) || '[]');
        existing.push(payload);
        localStorage.setItem(QUEUE_KEY, JSON.stringify(existing));
        showToast('Salvato offline — verrà sincronizzato appena torni online');
      }
      localStorage.removeItem(draftKey(userId, selectedPlan.cycle, selectedPlan.id));
      setDraft(createEmptyDraft(selectedPlan));
    } catch {
      const existing = JSON.parse(localStorage.getItem(QUEUE_KEY) || '[]');
      existing.push(payload);
      localStorage.setItem(QUEUE_KEY, JSON.stringify(existing));
      showToast('Errore rete: messo in coda offline');
    } finally {
      setSaving(false);
    }
  };

  // ── Rendering: Loading ─────────────────────────────────────────────────────
  if (authLoading) {
    return (
      <div style={styles.page}>
        <div style={styles.centerCard}>Caricamento…</div>
      </div>
    );
  }

  // ── Rendering: Login / Registrazione ───────────────────────────────────────
  if (!session) {
    return (
      <div style={styles.page}>
        <div style={styles.centerCard}>
          <h1 style={styles.brand}>Never give up</h1>
          <p style={styles.subtitle}>Gym Tracker · Area personale</p>

          <div style={styles.authToggle}>
            <button
              type="button"
              onClick={() => {
                setAuthMode('login');
                setAuthError('');
                setAuthInfo('');
              }}
              style={{
                ...styles.authTab,
                background: authMode === 'login' ? '#27272a' : 'transparent',
                color: authMode === 'login' ? '#f4f4f5' : '#a1a1aa',
              }}
            >
              Accedi
            </button>
            <button
              type="button"
              onClick={() => {
                setAuthMode('signup');
                setAuthError('');
                setAuthInfo('');
              }}
              style={{
                ...styles.authTab,
                background: authMode === 'signup' ? '#27272a' : 'transparent',
                color: authMode === 'signup' ? '#f4f4f5' : '#a1a1aa',
              }}
            >
              Registrati
            </button>
          </div>

          <form onSubmit={handleAuthSubmit} style={styles.form}>
            <input
              type="email"
              placeholder="Email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              style={styles.input}
              required
            />
            <input
              type="password"
              placeholder="Password (min. 6 caratteri)"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              style={styles.input}
              required
              minLength={6}
            />
            {authError && <div style={styles.error}>{authError}</div>}
            {authInfo && <div style={styles.info}>{authInfo}</div>}
            <button type="submit" style={styles.primaryBtn}>
              {authMode === 'login' ? 'Accedi' : 'Crea account'}
            </button>
          </form>
        </div>
      </div>
    );
  }

  // ── Rendering: Selezione ciclo + scheda ────────────────────────────────────
  if (!selectedPlan) {
    return (
      <div style={styles.page}>
        <header style={styles.header}>
          <div>
            <div style={styles.headerTitle}>Never give up</div>
            <div style={styles.headerSub}>
              {session.user?.email} · {isOnline ? 'Online' : 'Offline'}
            </div>
          </div>
          <button onClick={handleLogout} style={styles.ghostBtn}>
            Esci
          </button>
        </header>

        <main style={styles.container}>
          {plansLoading ? (
            <div style={styles.planDesc}>Caricamento delle tue schede…</div>
          ) : remotePlans.length === 0 ? (
            <div style={styles.emptyCard}>
              <h2 style={styles.sectionTitle}>Nessuna scheda nel tuo account</h2>
              <p style={styles.planDesc}>
                Puoi importare i template base nel tuo profilo personale e poi
                personalizzarli liberamente senza influenzare gli altri utenti.
              </p>
              <button
                onClick={handleImportSeedPlans}
                disabled={importingSeeds}
                style={{ ...styles.primaryBtn, width: '100%', marginTop: 14 }}
              >
                {importingSeeds
                  ? 'Importazione…'
                  : `Importa schede base (${SEED_PLANS.length})`}
              </button>
            </div>
          ) : (
            <>
              {cycles.length > 1 && (
                <div style={styles.cyclePickerWrap}>
                  <label htmlFor="cycle-select" style={styles.cycleLabel}>
                    Ciclo schede
                  </label>
                  <select
                    id="cycle-select"
                    value={selectedCycle}
                    onChange={(e) => {
                      setSelectedCycle(e.target.value);
                      setSelectedPlanKey(null);
                    }}
                    style={styles.cycleSelect}
                  >
                    {cycles.map((cycle) => (
                      <option key={cycle} value={cycle}>
                        {formatCycleLabel(cycle)}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <h2 style={styles.sectionTitle}>Scegli scheda</h2>
              <div style={styles.planList}>
                {cyclePlans.map((plan) => (
                  <button
                    key={`${plan.cycle}-${plan.id}`}
                    onClick={() => setSelectedPlanKey(plan.id)}
                    style={styles.planCard}
                  >
                    <div style={styles.planCode}>{plan.code}</div>
                    <div style={styles.planTitle}>{plan.title}</div>
                    {plan.description && (
                      <div style={styles.planDesc}>{plan.description}</div>
                    )}
                    <div style={styles.planMeta}>
                      {plan.exercises.length} esercizi · {formatCycleLabel(plan.cycle)}
                    </div>
                  </button>
                ))}
              </div>
            </>
          )}
        </main>
        {toast && <div style={styles.toast}>{toast}</div>}
      </div>
    );
  }

  // ── Rendering: Dettaglio scheda ────────────────────────────────────────────
  return (
    <div style={styles.page}>
      <header style={styles.header}>
        <button onClick={() => setSelectedPlanKey(null)} style={styles.ghostBtn}>
          ← Schede
        </button>
        <div style={{ textAlign: 'right' }}>
          <div style={styles.headerTitle}>{selectedPlan.code}</div>
          <div style={styles.headerSub}>
            {isOnline ? 'Online' : 'Offline'} · {formatCycleLabel(selectedPlan.cycle)}
          </div>
        </div>
      </header>

      <main style={{ ...styles.container, paddingBottom: 140 }}>
        <h2 style={styles.sectionTitle}>{selectedPlan.title}</h2>
        {selectedPlan.description && (
          <p style={styles.planDesc}>{selectedPlan.description}</p>
        )}

        {draft &&
          selectedPlan.exercises.map((ex, exIdx) => {
            const exState = draft.exercises[exIdx] || {
              sets: createInitialSets(ex),
              note: '',
              tags: [],
            };
            const fallbackThumb = getFallbackThumb(ex.video_url);
            const imgSrc = ex.image_url || fallbackThumb;

            return (
              <section key={exIdx} style={styles.exCard}>
                <div style={styles.exHeader}>
                  <div>
                    <div style={styles.exName}>{ex.name}</div>
                    <div style={styles.exTarget}>
                      {ex.target_sets} × {ex.target_reps} · Rec {ex.rest_seconds}"
                    </div>
                  </div>
                  {ex.video_url && (
                    <a
                      href={ex.video_url}
                      target="_blank"
                      rel="noreferrer"
                      style={styles.videoLink}
                    >
                      Video ↗
                    </a>
                  )}
                </div>

                {imgSrc && (
                  <img
                    src={imgSrc}
                    alt={ex.name}
                    style={styles.exImage}
                    onClick={() => setLightbox({ src: imgSrc, title: ex.name })}
                    onError={(e) => {
                      if (fallbackThumb && e.currentTarget.src !== fallbackThumb) {
                        e.currentTarget.src = fallbackThumb;
                      } else {
                        e.currentTarget.style.display = 'none';
                      }
                    }}
                  />
                )}

                {ex.notes && <div style={styles.exNotes}>{ex.notes}</div>}

                <div style={styles.setHeader}>
                  <span>#</span>
                  <span>Kg</span>
                  <span>Reps</span>
                  <span>RIR</span>
                  <span>✓</span>
                </div>

                {exState.sets.map((s, setIdx) => (
                  <div
                    key={setIdx}
                    style={{
                      ...styles.setRow,
                      opacity: s.done ? 0.65 : 1,
                    }}
                  >
                    <button
                      onClick={() => removeSet(exIdx, setIdx)}
                      title="Rimuovi serie"
                      style={styles.setNum}
                    >
                      {setIdx + 1}
                    </button>
                    <input
                      type="number"
                      inputMode="decimal"
                      placeholder="kg"
                      value={s.kg}
                      onChange={(e) => updateSet(exIdx, setIdx, 'kg', e.target.value)}
                      style={styles.cellInput}
                    />
                    <input
                      type="number"
                      inputMode="numeric"
                      placeholder="reps"
                      value={s.reps}
                      onChange={(e) => updateSet(exIdx, setIdx, 'reps', e.target.value)}
                      style={styles.cellInput}
                    />
                    <select
                      value={s.rir}
                      onChange={(e) => updateSet(exIdx, setIdx, 'rir', e.target.value)}
                      style={styles.cellInput}
                    >
                      <option value="0">0</option>
                      <option value="1">1</option>
                      <option value="2">2</option>
                      <option value="3">3</option>
                      <option value="4+">4+</option>
                    </select>
                    <button
                      onClick={() => toggleSetDone(exIdx, setIdx, ex.rest_seconds)}
                      style={{
                        ...styles.doneBtn,
                        background: s.done ? '#22c55e' : '#27272a',
                        color: s.done ? '#052e16' : '#e4e4e7',
                      }}
                    >
                      ✓
                    </button>
                  </div>
                ))}

                <div style={styles.exActions}>
                  <button onClick={() => addSet(exIdx)} style={styles.smallBtn}>
                    + Serie
                  </button>
                  <button onClick={() => startRest(ex.rest_seconds)} style={styles.smallBtn}>
                    ⏱ {ex.rest_seconds}"
                  </button>
                </div>

                <div style={styles.tagRow}>
                  {NOTE_TAGS.map((tag) => {
                    const active = exState.tags?.includes(tag);
                    return (
                      <button
                        key={tag}
                        onClick={() => toggleTag(exIdx, tag)}
                        style={{
                          ...styles.tagBtn,
                          background: active ? '#f59e0b' : '#27272a',
                          color: active ? '#18181b' : '#d4d4d8',
                        }}
                      >
                        {tag}
                      </button>
                    );
                  })}
                </div>

                <textarea
                  rows={2}
                  placeholder="Note esercizio…"
                  value={exState.note}
                  onChange={(e) => updateNote(exIdx, e.target.value)}
                  style={styles.textarea}
                />
              </section>
            );
          })}

        <button
          onClick={handleSaveWorkout}
          disabled={saving}
          style={{ ...styles.primaryBtn, width: '100%', marginTop: 12 }}
        >
          {saving ? 'Salvataggio…' : 'Concludi e salva allenamento'}
        </button>
      </main>

      {/* Timer flottante */}
      {(timerRunning || timerLeft > 0) && (
        <div style={styles.timerBar}>
          <div>
            <div style={{ fontSize: 12, color: '#a1a1aa' }}>Recupero</div>
            <div style={{ fontSize: 22, fontWeight: 700 }}>{formatTime(timerLeft)}</div>
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button onClick={() => setTimerLeft((t) => t + 15)} style={styles.smallBtn}>
              +15s
            </button>
            <button
              onClick={() => {
                clearInterval(timerRef.current);
                setTimerRunning(false);
                setTimerLeft(0);
              }}
              style={styles.smallBtn}
            >
              Stop
            </button>
          </div>
          {timerTotal > 0 && (
            <div
              style={{
                position: 'absolute',
                left: 0,
                bottom: 0,
                height: 3,
                width: `${(timerLeft / timerTotal) * 100}%`,
                background: '#22c55e',
                transition: 'width 0.3s linear',
              }}
            />
          )}
        </div>
      )}

      {/* Lightbox immagine */}
      {lightbox && (
        <div style={styles.lightbox} onClick={() => setLightbox(null)}>
          <img src={lightbox.src} alt={lightbox.title} style={styles.lightboxImg} />
          <div style={{ color: '#e4e4e7', marginTop: 10 }}>{lightbox.title}</div>
        </div>
      )}

      {toast && <div style={styles.toast}>{toast}</div>}
    </div>
  );
}

// ── Stili dark mode mobile-first ─────────────────────────────────────────────
const styles = {
  page: {
    minHeight: '100vh',
    background: '#09090b',
    color: '#f4f4f5',
    fontFamily: 'system-ui, -apple-system, sans-serif',
  },
  header: {
    position: 'sticky',
    top: 0,
    zIndex: 20,
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    padding: '12px 16px',
    background: 'rgba(9,9,11,0.92)',
    backdropFilter: 'blur(8px)',
    borderBottom: '1px solid #27272a',
  },
  headerTitle: { fontSize: 16, fontWeight: 700 },
  headerSub: { fontSize: 12, color: '#a1a1aa' },
  container: { maxWidth: 520, margin: '0 auto', padding: 16 },
  centerCard: {
    maxWidth: 360,
    margin: '14vh auto 0',
    padding: 24,
    background: '#18181b',
    borderRadius: 16,
    border: '1px solid #27272a',
  },
  emptyCard: {
    padding: 20,
    borderRadius: 14,
    border: '1px solid #27272a',
    background: '#18181b',
  },
  brand: { margin: 0, fontSize: 26, fontWeight: 800 },
  subtitle: { margin: '4px 0 16px', color: '#a1a1aa', fontSize: 13 },
  authToggle: {
    display: 'grid',
    gridTemplateColumns: '1fr 1fr',
    gap: 6,
    padding: 4,
    borderRadius: 10,
    background: '#09090b',
    border: '1px solid #27272a',
    marginBottom: 14,
  },
  authTab: {
    padding: '8px 10px',
    borderRadius: 8,
    border: 'none',
    fontSize: 13,
    fontWeight: 600,
    cursor: 'pointer',
  },
  form: { display: 'flex', flexDirection: 'column', gap: 12 },
  input: {
    padding: '12px 14px',
    borderRadius: 10,
    border: '1px solid #3f3f46',
    background: '#09090b',
    color: '#f4f4f5',
    fontSize: 16,
  },
  error: { color: '#f87171', fontSize: 13 },
  info: { color: '#4ade80', fontSize: 13 },
  primaryBtn: {
    padding: '14px 16px',
    borderRadius: 12,
    border: 'none',
    background: '#22c55e',
    color: '#052e16',
    fontWeight: 700,
    fontSize: 16,
    cursor: 'pointer',
  },
  ghostBtn: {
    padding: '8px 12px',
    borderRadius: 10,
    border: '1px solid #3f3f46',
    background: 'transparent',
    color: '#e4e4e7',
    fontSize: 14,
    cursor: 'pointer',
  },
  cyclePickerWrap: {
    marginBottom: 18,
    display: 'flex',
    flexDirection: 'column',
    gap: 6,
  },
  cycleLabel: { fontSize: 12, color: '#a1a1aa', fontWeight: 600 },
  cycleSelect: {
    padding: '10px 12px',
    borderRadius: 10,
    border: '1px solid #3f3f46',
    background: '#18181b',
    color: '#f4f4f5',
    fontSize: 15,
  },
  sectionTitle: { margin: '0 0 8px', fontSize: 20, fontWeight: 700 },
  planList: { display: 'flex', flexDirection: 'column', gap: 12, marginTop: 12 },
  planCard: {
    textAlign: 'left',
    padding: 16,
    borderRadius: 14,
    border: '1px solid #27272a',
    background: '#18181b',
    color: '#f4f4f5',
    cursor: 'pointer',
  },
  planCode: { fontSize: 12, fontWeight: 700, color: '#22c55e', letterSpacing: 1 },
  planTitle: { fontSize: 18, fontWeight: 700, marginTop: 4 },
  planDesc: { fontSize: 13, color: '#a1a1aa', marginTop: 6, lineHeight: 1.4 },
  planMeta: { fontSize: 12, color: '#71717a', marginTop: 10 },
  exCard: {
    marginTop: 14,
    padding: 14,
    borderRadius: 14,
    border: '1px solid #27272a',
    background: '#18181b',
  },
  exHeader: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    gap: 8,
  },
  exName: { fontSize: 16, fontWeight: 700 },
  exTarget: { fontSize: 13, color: '#a1a1aa', marginTop: 2 },
  videoLink: {
    fontSize: 12,
    color: '#60a5fa',
    textDecoration: 'none',
    whiteSpace: 'nowrap',
  },
  exImage: {
    width: '100%',
    height: 190,
    objectFit: 'cover',
    borderRadius: 10,
    marginTop: 10,
    background: '#09090b',
    cursor: 'zoom-in',
  },
  exNotes: {
    marginTop: 8,
    padding: '8px 10px',
    borderRadius: 8,
    background: '#27272a',
    fontSize: 12,
    color: '#d4d4d8',
    lineHeight: 1.4,
  },
  setHeader: {
    display: 'grid',
    gridTemplateColumns: '32px 1fr 1fr 68px 44px',
    gap: 6,
    marginTop: 12,
    marginBottom: 6,
    fontSize: 11,
    color: '#a1a1aa',
    textAlign: 'center',
  },
  setRow: {
    display: 'grid',
    gridTemplateColumns: '32px 1fr 1fr 68px 44px',
    gap: 6,
    marginBottom: 6,
    alignItems: 'center',
  },
  setNum: {
    height: 40,
    borderRadius: 8,
    border: '1px solid #3f3f46',
    background: '#09090b',
    color: '#a1a1aa',
    fontSize: 13,
    cursor: 'pointer',
  },
  cellInput: {
    height: 40,
    width: '100%',
    boxSizing: 'border-box',
    borderRadius: 8,
    border: '1px solid #3f3f46',
    background: '#09090b',
    color: '#f4f4f5',
    textAlign: 'center',
    fontSize: 15,
  },
  doneBtn: {
    height: 40,
    borderRadius: 8,
    border: 'none',
    fontWeight: 700,
    fontSize: 16,
    cursor: 'pointer',
  },
  exActions: { display: 'flex', gap: 8, marginTop: 8 },
  smallBtn: {
    padding: '8px 12px',
    borderRadius: 8,
    border: '1px solid #3f3f46',
    background: '#27272a',
    color: '#f4f4f5',
    fontSize: 13,
    cursor: 'pointer',
  },
  tagRow: { display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 10 },
  tagBtn: {
    padding: '5px 9px',
    borderRadius: 999,
    border: 'none',
    fontSize: 11,
    fontWeight: 600,
    cursor: 'pointer',
  },
  textarea: {
    width: '100%',
    boxSizing: 'border-box',
    marginTop: 10,
    padding: '8px 10px',
    borderRadius: 8,
    border: '1px solid #3f3f46',
    background: '#09090b',
    color: '#f4f4f5',
    fontSize: 13,
    resize: 'vertical',
  },
  timerBar: {
    position: 'fixed',
    left: 12,
    right: 12,
    bottom: 12,
    zIndex: 30,
    maxWidth: 496,
    margin: '0 auto',
    padding: '12px 16px',
    borderRadius: 14,
    background: '#18181b',
    border: '1px solid #3f3f46',
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    overflow: 'hidden',
  },
  lightbox: {
    position: 'fixed',
    inset: 0,
    zIndex: 50,
    background: 'rgba(0,0,0,0.92)',
    display: 'flex',
    flexDirection: 'column',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 16,
  },
  lightboxImg: { maxWidth: '100%', maxHeight: '80vh', borderRadius: 12 },
  toast: {
    position: 'fixed',
    top: 64,
    left: '50%',
    transform: 'translateX(-50%)',
    zIndex: 40,
    padding: '10px 16px',
    borderRadius: 999,
    background: '#22c55e',
    color: '#052e16',
    fontWeight: 700,
    fontSize: 13,
    boxShadow: '0 6px 20px rgba(0,0,0,0.4)',
  },
};
