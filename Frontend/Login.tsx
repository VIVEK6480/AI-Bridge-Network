import React, { Suspense, lazy, useEffect, useMemo, useState } from 'react';

import ReactDOM from 'react-dom/client';

import {

  HandHeart, Building2, ShieldCheck, Eye, EyeOff, ArrowRight, ArrowLeft, Check, X, Mail, User, Phone,

  MapPin, FileText, Lock, Boxes, Activity, Sparkles, ScanLine, Truck

} from 'lucide-react';

// Lazy-loaded: each dashboard is downloaded only when that role logs in.
const DonorDashboard = lazy(() => import('./src/DonorDashboard'));
const AdminDashboard = lazy(() => import('./src/AdminDashboard'));
const NGODashboard = lazy(() => import('./src/NGODashboard'));



type PortalRole = 'donor' | 'ngo' | 'admin';

type AuthMode = 'login' | 'signup';

type Approval = 'pending' | 'approved' | 'rejected';

type Notice = { kind: 'success' | 'error' | 'info'; text: string };



// Keep this on "localhost" (same site as the page at localhost:5173) so the session cookie is sent.
const API_BASE = (((import.meta as any).env?.VITE_API_BASE_URL as string | undefined) || 'http://localhost:4000').replace(/\/+$/, '');



const PORTALS: Record<PortalRole, { title: string; subtitle: string; description: string; icon: React.ElementType; color: string; button: string; points: string[] }> = {

  donor: { title: 'Donor Portal', subtitle: 'Give more. Waste less.', icon: HandHeart, color: '#F26B1D', button: 'Continue as Donor',

    description: 'Turn unused essentials into meaningful support. Scan items with AI, schedule pickups and follow every donation.',

    points: ['AI item scanner', 'Pickup scheduling', 'Live donation tracking'] },

  ngo: { title: 'NGO Portal', subtitle: 'Connect needs with generosity.', icon: Building2, color: '#0F9D8A', button: 'Continue as NGO',

    description: 'Publish verified needs, receive pledged donations and track fulfillment in one workspace.',

    points: ['Request management', 'Matched donations', 'Fulfillment analytics'] },

  admin: { title: 'Admin Portal', subtitle: 'One platform. Total visibility.', icon: ShieldCheck, color: '#2F5BEA', button: 'Continue as Admin',

    description: 'Review registrations, oversee platform activity and manage the whole donation ecosystem.',

    points: ['Account approvals', 'Platform monitoring', 'Role-based control'] },

};



// Password pattern (same as the backend): 8-72 chars, upper, lower, number, special.

const PASSWORD_RULES: { label: string; test: (v: string) => boolean }[] = [

  { label: '8–72 characters', test: v => v.length >= 8 && v.length <= 72 },

  { label: 'One uppercase letter', test: v => /[A-Z]/.test(v) },

  { label: 'One lowercase letter', test: v => /[a-z]/.test(v) },

  { label: 'One number', test: v => /\d/.test(v) },

  { label: 'One special character', test: v => /[^A-Za-z0-9]/.test(v) },

];

const PASSWORD_POLICY = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[^A-Za-z0-9]).{8,72}$/;



/*
  NOTE: The Google Fonts @import was removed from this CSS string because it blocks rendering.
  Add these lines to the <head> of index.html instead:

  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=Barlow:wght@500;600;700;800&family=IBM+Plex+Sans:wght@400;500;600&display=swap" rel="stylesheet">

  FIT-TO-SCREEN SYSTEM

  1. html font-size scales smoothly with the viewport, so every rem-based size (text, padding, icons,
     cards) grows and shrinks together instead of squeezing.

  2. .shell is one centered container with equal gutters on both sides. Header, content and footer all
     use it, so everything lines up on the same left and right edges at any window size or zoom level.

  3. Layout switches (1 column <-> 2 columns) happen only at fixed breakpoints, never mid-squeeze.
*/

const CSS = `

html{font-size:clamp(14px,.4vw + 10px,19px)}

body{margin:0}

.ap{--ink:#0E1726;--canvas:#EDF0F4;--line:#D9DFE7;--muted:#5B6779;--gut:clamp(14px,3.2vw,76px);

font-family:'IBM Plex Sans',system-ui,sans-serif;background:var(--canvas);color:var(--ink);min-height:100vh;min-height:100dvh;display:flex;flex-direction:column}

.ap .dh{font-family:'Barlow',sans-serif;letter-spacing:-.015em}

.ap .shell{width:min(100% - 2 * var(--gut),1560px);margin-inline:auto}

.ap .hdr{position:sticky;top:0;z-index:20;background:rgba(255,255,255,.92);backdrop-filter:blur(12px);border-bottom:1px solid var(--line)}

.ap .hdr-in{display:flex;align-items:center;justify-content:space-between;gap:1rem;height:clamp(3.6rem,8dvh,4.8rem)}

.ap .hdr-right{display:flex;align-items:center;gap:1rem}

.ap .vr{width:1px;height:1.8rem;background:var(--line)}

.ap .main{flex:1;display:grid;align-items:center;padding-block:clamp(1rem,3.2dvh,3rem)}

.ap .foot{background:#fff;border-top:1px solid var(--line)}

.ap .foot-in{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:.5rem;padding-block:.9rem;font-size:.72rem;color:var(--muted)}

.ap .panel{background:#fff;border:1px solid var(--line);border-radius:.8rem}

.ap .field{width:100%;border:1px solid var(--line);background:#fff;border-radius:.5rem;padding:.7rem .85rem .7rem 2.5rem;font-size:.875rem;color:var(--ink);outline:none;transition:border-color .15s,box-shadow .15s}

.ap .field:focus{border-color:var(--acc);box-shadow:0 0 0 3px color-mix(in srgb,var(--acc) 18%,transparent)}

.ap .btn{background:var(--acc);color:#fff;font-weight:600;border-radius:.5rem;transition:transform .15s,box-shadow .15s,filter .15s}

.ap .btn:hover{transform:translateY(-1px);filter:brightness(.93);box-shadow:0 10px 22px color-mix(in srgb,var(--acc) 32%,transparent)}

.ap .btn:disabled{opacity:.6;transform:none;box-shadow:none;cursor:wait}

.ap .grid-bg{background-image:linear-gradient(rgba(255,255,255,.05) 1px,transparent 1px),linear-gradient(90deg,rgba(255,255,255,.05) 1px,transparent 1px);background-size:28px 28px}

.ap .live{position:relative}.ap .live::after{content:'';position:absolute;inset:0;border-radius:9999px;background:currentColor;animation:ping 1.8s cubic-bezier(0,0,.2,1) infinite}

@keyframes ping{75%,100%{transform:scale(2.6);opacity:0}}

@keyframes sweep{from{transform:translateX(-100%)}to{transform:translateX(100%)}}

@keyframes scanY{from{top:-10%}to{top:110%}}

@keyframes rise{from{opacity:0;transform:translateY(14px)}to{opacity:1;transform:none}}

@keyframes float{0%,100%{transform:translateY(0)}50%{transform:translateY(-6px)}}

.ap .scan{position:absolute;inset:0 auto 0 0;width:35%;background:linear-gradient(90deg,transparent,rgba(242,107,29,.22),transparent);animation:sweep 3s linear infinite}

.ap .scan-y{position:absolute;left:0;right:0;height:2px;background:linear-gradient(90deg,transparent,var(--acc),transparent);box-shadow:0 0 18px var(--acc);animation:scanY 3.4s linear infinite}

.ap .rise{animation:rise .55s cubic-bezier(.2,.7,.2,1) both}

.ap .float{animation:float 5s ease-in-out infinite}

.ap .card{transition:transform .25s,box-shadow .25s,border-color .25s}

.ap .card:hover{transform:translateY(-4px);box-shadow:0 18px 40px rgba(14,23,38,.12);border-color:var(--acc)}

.ap .meter i{display:block;height:100%;border-radius:9999px;transition:width .35s,background .35s}



/* landing */

.ap .hero{padding:clamp(1.4rem,4.5dvh,3.4rem) clamp(1.2rem,3.4vw,3.6rem);border-radius:1rem}

.ap .hero-grid{display:grid;gap:2rem;align-items:center;grid-template-columns:minmax(0,1fr)}

.ap .hero-h{font-size:clamp(2rem,1rem + 2.7vw,4rem);line-height:1.07;font-weight:700}

.ap .live-card{display:none}

.ap .cols3{display:grid;gap:clamp(.8rem,1.4vw,1.4rem);grid-template-columns:minmax(0,1fr)}

.ap .pcard{min-height:clamp(13rem,30dvh,19rem);padding:clamp(1.1rem,2vw,1.8rem)}

.ap .stack-gap{display:grid;gap:clamp(.9rem,2.4dvh,1.8rem)}

@media(min-width:760px){.ap .cols3{grid-template-columns:repeat(3,minmax(0,1fr))}}

@media(min-width:1000px){.ap .hero-grid{grid-template-columns:minmax(0,1.3fr) minmax(0,1fr)}.ap .live-card{display:block}}



/* auth card: always centered, equal margins both sides, stretches with the window */

.ap .auth{width:100%;max-width:min(78rem,100%);margin-inline:auto;overflow:hidden}

.ap .split{display:grid;grid-template-columns:minmax(0,1fr)}

.ap .side{display:none}

.ap .form-pad{padding:clamp(1.2rem,2.6vw,2.8rem)}

@media(min-width:900px){.ap .split{grid-template-columns:minmax(0,.9fr) minmax(0,1.1fr)}.ap .side{display:flex}.ap .mob-brand{display:none}}

@media(max-width:640px){.ap .hide-sm{display:none}}

@media(max-width:900px){.ap .hide-md{display:none}}

@media(prefers-reduced-motion:reduce){.ap *{animation:none!important;transition:none!important}}

`;



// Clock lives in its own component, so ticking every second re-renders only this tiny piece,
// not the whole page (forms, cards, hero).
function Clock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(t);
  }, []);
  return <>{now.toLocaleTimeString('en-IN')}</>;
}



type FieldProps = { label: string; value: string; onChange: (v: string) => void; placeholder: string; icon: React.ElementType; type?: string; autoComplete?: string; required?: boolean; minLength?: number; id: string };

function Field({ label, value, onChange, placeholder, icon: Icon, type = 'text', autoComplete, required = true, minLength, id }: FieldProps) {

  const [show, setShow] = useState(false);

  const isPw = type === 'password';

  return <label htmlFor={id} className="block">

    <span className="mb-1.5 block text-xs font-semibold">{label}</span>

    <span className="relative block">

      <Icon size={16} className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" />

      <input id={id} type={isPw && show ? 'text' : type} value={value} onChange={e => onChange(e.target.value)} placeholder={placeholder} autoComplete={autoComplete} required={required} minLength={minLength} className={`field ${isPw ? '!pr-11' : ''}`} />

      {isPw && <button type="button" onClick={() => setShow(s => !s)} aria-label={show ? 'Hide password' : 'Show password'} className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-1 text-slate-500 hover:text-[#0E1726]">{show ? <EyeOff size={17} /> : <Eye size={17} />}</button>}

    </span>

  </label>;

}



export default function AuthPortal() {

  const [role, setRole] = useState<PortalRole | null>(null);

  const [mode, setMode] = useState<AuthMode>('login');

  const [email, setEmail] = useState('');

  const [password, setPassword] = useState('');

  const [confirmPassword, setConfirmPassword] = useState('');

  const [fullName, setFullName] = useState('');

  const [phone, setPhone] = useState('');

  const [address, setAddress] = useState('');

  const [regNumber, setRegNumber] = useState('');

  const [notice, setNotice] = useState<Notice | null>(null);

  const [loading, setLoading] = useState(false);

  const [authenticatedRole, setAuthenticatedRole] = useState<PortalRole | null>(null);

  const [checkingSession, setCheckingSession] = useState(true);

  const [health, setHealth] = useState<'checking' | 'online' | 'offline'>('checking');



  // Restore the authenticated portal from the existing session cookie after a page refresh.
  useEffect(() => {
    let alive = true;

    const restoreSession = async () => {
      try {
        const response = await fetch(`${API_BASE}/api/auth/me`, {
          method: 'GET',
          credentials: 'include',
          signal: AbortSignal.timeout(3000), // was 10000
        });

        if (!response.ok) {
          if (alive) setAuthenticatedRole(null);
          return;
        }

        const result = await response.json().catch(() => ({}));
        const sessionRole = result?.user?.role ?? result?.role;

        if (alive && (sessionRole === 'donor' || sessionRole === 'ngo' || sessionRole === 'admin')) {
          setAuthenticatedRole(sessionRole);
        } else if (alive) {
          setAuthenticatedRole(null);
        }
      } catch {
        if (alive) setAuthenticatedRole(null);
      } finally {
        if (alive) setCheckingSession(false);
      }
    };

    void restoreSession();
    return () => { alive = false; };
  }, []);

  // live backend status

  useEffect(() => {

    let alive = true;

    const check = async () => {

      try { const r = await fetch(`${API_BASE}/api/health`, { signal: AbortSignal.timeout(2000) }); if (alive) setHealth(r.ok ? 'online' : 'offline'); } // was 5000

      catch { if (alive) setHealth('offline'); }

    };

    void check(); const t = setInterval(check, 20000);

    return () => { alive = false; clearInterval(t); };

  }, []);



  const portal = role ? PORTALS[role] : null;

  const acc = portal?.color || '#F26B1D';

  const ruleResults = useMemo(() => PASSWORD_RULES.map(r => r.test(password)), [password]);

  const passed = ruleResults.filter(Boolean).length;

  const strength = passed <= 2 ? { label: 'Weak', color: '#E11D48' } : passed <= 4 ? { label: 'Fair', color: '#F59E0B' } : { label: 'Strong', color: '#0F9D8A' };

  const matches = confirmPassword.length > 0 && password === confirmPassword;



  const resetForm = () => { setEmail(''); setPassword(''); setConfirmPassword(''); setFullName(''); setPhone(''); setAddress(''); setRegNumber(''); setNotice(null); setLoading(false); };

  const openPortal = (r: PortalRole) => { resetForm(); setRole(r); setMode('login'); };

  const goHome = () => { setRole(null); setMode('login'); resetForm(); };

  const switchMode = (m: AuthMode) => { setMode(m); setNotice(null); setPassword(''); setConfirmPassword(''); };



  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {

    event.preventDefault();

    if (!role || loading) return;

    setLoading(true); setNotice(null);

    try {

      const isSignup = mode === 'signup';

      if (isSignup && role === 'admin') throw new Error('Admin accounts cannot be created from this page. Please sign in with an existing admin account.');

      if (isSignup && role === 'ngo' && !regNumber.trim()) throw new Error('NGO registration number is required.');

      if (isSignup) {

        if (!PASSWORD_POLICY.test(password)) throw new Error('Password must be 8–72 characters and include an uppercase letter, lowercase letter, number, and special character.');

        if (password !== confirmPassword) throw new Error('Passwords do not match. Please enter the same password in both fields.');

      }

      const endpoint = isSignup ? `${API_BASE}/api/auth/signup` : `${API_BASE}/api/auth/login`;

      const payload = isSignup

        ? { email: email.trim().toLowerCase(), password, role, displayName: fullName.trim(), phone: phone.trim(), address: address.trim(), ...(role === 'ngo' ? { registrationNumber: regNumber.trim() } : {}) }

        : { email: email.trim().toLowerCase(), password, role };



      const response = await fetch(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'include', body: JSON.stringify(payload), signal: AbortSignal.timeout(30000) });

      const result: { message?: string; approvalRequired?: boolean; approvalStatus?: Approval; user?: { id: string; email: string; role: PortalRole; displayName: string; approvalStatus?: Approval } } = await response.json().catch(() => ({}));



      if (!response.ok) {

        if (response.status === 403 && (role === 'donor' || role === 'ngo')) {

          const status = result.approvalStatus ?? result.user?.approvalStatus;

          if (status === 'rejected') throw new Error(result.message || 'Your account was rejected by the administrator. Please contact support.');

          if (status === 'pending') throw new Error(result.message || 'Your account is awaiting admin approval. You can log in after approval.');

          throw new Error(result.message || 'Your account is not approved yet. Please wait for admin approval before logging in.');

        }

        throw new Error(result.message || `Authentication failed (${response.status}).`);

      }



      if (isSignup) {

        setMode('login'); setPassword(''); setConfirmPassword('');

        setNotice({ kind: 'success', text: (role === 'donor' || role === 'ngo') && result.approvalRequired

          ? `Account created successfully! Your ${role === 'ngo' ? 'NGO' : 'donor'} account is pending admin approval. You can log in after an admin approves your account.`

          : result.message || 'Account created successfully! Please sign in with your new credentials.' });

        return;

      }



      if (!result.user) throw new Error('The server accepted the request but did not return user details. Check the /api/auth/login response.');

      const approval = result.approvalStatus ?? result.user.approvalStatus;

      if ((role === 'donor' || role === 'ngo') && approval && approval !== 'approved') {

        throw new Error(approval === 'rejected' ? 'Your account was rejected by the administrator. Please contact support.' : 'Your account is awaiting admin approval. You can log in after approval.');

      }

      if (result.user.role !== role) throw new Error('This account does not match the selected portal. Please choose the correct portal and try again.');

      console.info('AI-Bridge authenticated user:', { id: result.user.id, email: result.user.email, role: result.user.role, displayName: result.user.displayName });

      setAuthenticatedRole(result.user.role);

    } catch (error) {

      const timedOut = error instanceof DOMException && (error.name === 'TimeoutError' || error.name === 'AbortError');

      setNotice({ kind: 'error', text: timedOut ? 'The server took too long to respond. Check that the backend is running and try again.' : error instanceof Error ? error.message : 'Unable to connect to the authentication server. Check that the backend is running.' });

    } finally { setLoading(false); }

  };



  if (checkingSession) return <div className="ap grid min-h-screen place-items-center"><div className="text-sm text-slate-600">Checking session…</div></div>;

  const dashboardFallback = <div className="ap grid min-h-screen place-items-center"><div className="text-sm text-slate-600">Loading dashboard…</div></div>;

  if (authenticatedRole === 'donor') return <Suspense fallback={dashboardFallback}><DonorDashboard /></Suspense>;

  if (authenticatedRole === 'admin') return <Suspense fallback={dashboardFallback}><AdminDashboard /></Suspense>;

  if (authenticatedRole === 'ngo') return <Suspense fallback={dashboardFallback}><NGODashboard /></Suspense>;



  const healthUi = health === 'online' ? { c: '#22C55E', t: 'All systems online' } : health === 'offline' ? { c: '#E11D48', t: 'Server unreachable' } : { c: '#F59E0B', t: 'Checking server…' };

  const todayLabel = new Date().toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' });



  return <div className="ap" style={{ ['--acc' as any]: acc }}>

    <style>{CSS}</style>



    <header className="hdr">

      <div className="shell hdr-in">

        <button onClick={goHome} className="flex min-w-0 items-center gap-3 text-left" aria-label="AI-Bridge home">

          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-[#0E1726] text-white"><Boxes size={20} /></span>

          <span className="min-w-0"><b className="dh block truncate text-lg leading-none">AI-Bridge <span className="text-[#F26B1D]">Network</span></b><small className="hide-sm block text-[10px] font-semibold uppercase tracking-[.16em] text-[#5B6779]">Smart donation ecosystem</small></span>

        </button>

        <div className="hdr-right">

          <span className="hide-sm inline-flex items-center gap-2 rounded-md border border-[#D9DFE7] bg-white px-3 py-1.5 text-xs text-[#5B6779]"><span className="live relative h-2 w-2 rounded-full" style={{ background: healthUi.c, color: healthUi.c }} />{healthUi.t}</span>

          <span className="vr hide-md" />

          <span className="hide-md text-right text-[11px] leading-4 text-[#5B6779]"><b className="dh block text-sm tabular-nums text-[#0E1726]"><Clock /></b>{todayLabel}</span>

          {role && <button onClick={goHome} className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-[#D9DFE7] bg-white px-3 py-2 text-xs font-semibold hover:bg-slate-50"><ArrowLeft size={14} /> <span>All portals</span></button>}

        </div>

      </div>

    </header>



    <main className="main">

      <div className="shell">

        {!role ? <div className="stack-gap">

          <section className="hero grid-bg rise relative overflow-hidden bg-[#0E1726] text-white">

            <div className="scan" />

            <div className="hero-grid relative">

              <div>

                <p className="inline-flex items-center gap-2 text-xs text-slate-300"><Sparkles size={14} className="text-[#F26B1D]" /> Technology with a purpose</p>

                <h1 className="dh hero-h mt-3">Make every donation<br /><span className="text-[#F26B1D]">count for more.</span></h1>

                <p className="mt-4 max-w-xl text-sm leading-7 text-slate-300">A connected platform bringing donors, NGOs and administrators together, so resources reach the people who need them faster and with full transparency.</p>

                <div className="mt-5 flex flex-wrap gap-x-6 gap-y-2 text-xs text-slate-300"><span className="inline-flex items-center gap-2"><ShieldCheck size={15} className="text-[#0F9D8A]" />Role-based portals</span><span className="inline-flex items-center gap-2"><ScanLine size={15} className="text-[#F26B1D]" />AI-assisted cataloguing</span><span className="inline-flex items-center gap-2"><Truck size={15} className="text-[#2F5BEA]" />Donation tracking</span></div>

              </div>

              <div className="live-card float relative rounded-xl border border-white/10 bg-white/5 p-5" style={{ ['--acc' as any]: '#F26B1D' }}>

                <div className="scan-y" />

                <div className="flex items-center justify-between text-xs text-slate-300"><span className="inline-flex items-center gap-2"><Activity size={14} className="text-[#22C55E]" />Live platform</span><span className="tabular-nums"><Clock /></span></div>

                <div className="mt-4 space-y-3">{[['Auth service', healthUi.t, healthUi.c], ['AI item scanner', 'Ready', '#22C55E'], ['Donation matching', 'Running', '#22C55E']].map(([n, s, c]) => <div key={n} className="flex items-center justify-between gap-3 rounded-lg bg-white/5 px-3 py-2.5 text-xs"><span>{n}</span><span className="inline-flex items-center gap-2 whitespace-nowrap" style={{ color: c }}><span className="live relative h-1.5 w-1.5 rounded-full" style={{ background: c, color: c }} />{s}</span></div>)}</div>

              </div>

            </div>

          </section>



          <section aria-labelledby="portal-heading">

            <div className="mb-3 flex items-end justify-between gap-3"><div><p className="text-xs font-semibold uppercase tracking-[.16em] text-[#5B6779]">Choose your workspace</p><h2 id="portal-heading" className="dh mt-1 text-2xl font-bold">Your role. Your portal.</h2></div><p className="hide-sm text-xs text-[#5B6779]">Select a portal to continue</p></div>

            <div className="cols3">

              {(['donor', 'ngo', 'admin'] as const).map((r, i) => { const p = PORTALS[r]; const Icon = p.icon; return <button key={r} onClick={() => openPortal(r)} style={{ ['--acc' as any]: p.color, animationDelay: `${i * 90}ms` }} className="card rise panel pcard group flex flex-col text-left">

                <div className="flex items-start justify-between"><span className="grid h-12 w-12 place-items-center rounded-lg text-white" style={{ background: p.color }}><Icon size={23} /></span><ArrowRight size={18} className="text-slate-400 transition group-hover:translate-x-1" /></div>

                <h3 className="dh mt-5 text-xl font-bold">{p.title}</h3><p className="text-sm font-semibold" style={{ color: p.color }}>{p.subtitle}</p>

                <p className="mt-2 text-sm leading-6 text-[#5B6779]">{p.description}</p>

                <span className="mt-auto inline-flex items-center gap-2 pt-4 text-sm font-semibold" style={{ color: p.color }}>{p.button} <ArrowRight size={15} /></span>

              </button>; })}

            </div>

          </section>



          <section className="cols3">{[['01', 'Contribute', 'Donors share resources that can help others.'], ['02', 'Coordinate', 'NGOs organize needs and incoming donations.'], ['03', 'Manage', 'Admins oversee the platform and its operations.']].map(([n, t, d]) => <div key={n} className="panel flex gap-4 p-4"><span className="dh text-2xl font-bold text-[#D9DFE7]">{n}</span><div><p className="text-sm font-semibold">{t}</p><p className="mt-1 text-xs leading-5 text-[#5B6779]">{d}</p></div></div>)}</section>

        </div> : portal && (() => { const Icon = portal.icon; return <section className="panel auth rise split">

          <div className="side grid-bg relative flex-col justify-between overflow-hidden bg-[#0E1726] text-white" style={{ padding: 'clamp(1.4rem,3vw,3rem)' }}>

            <div className="scan-y" />

            <div className="relative"><span className="grid h-14 w-14 place-items-center rounded-xl text-white" style={{ background: acc }}><Icon size={26} /></span>

              <p className="mt-7 text-xs font-semibold uppercase tracking-[.18em]" style={{ color: acc }}>{portal.title}</p>

              <h2 className="dh mt-3 text-4xl font-bold leading-tight">{portal.subtitle}</h2>

              <p className="mt-4 text-sm leading-7 text-slate-300">{portal.description}</p>

              <ul className="mt-6 space-y-2.5 text-sm">{portal.points.map(p => <li key={p} className="flex items-center gap-2.5"><span className="grid h-5 w-5 place-items-center rounded-full" style={{ background: acc }}><Check size={12} /></span>{p}</li>)}</ul></div>

            <div className="relative mt-8 rounded-xl border border-white/10 bg-white/5 p-4"><div className="flex items-center gap-3"><ShieldCheck size={20} style={{ color: acc }} /><div><p className="text-sm font-semibold">Secure access</p><p className="text-xs text-slate-400">Session cookies, role checks and admin approval.</p></div></div>

              <p className="mt-3 inline-flex items-center gap-2 text-xs" style={{ color: healthUi.c }}><span className="live relative h-1.5 w-1.5 rounded-full" style={{ background: healthUi.c, color: healthUi.c }} />{healthUi.t}</p></div>

          </div>



          <div className="form-pad">

            <div className="mob-brand mb-6 flex items-center gap-3"><span className="grid h-11 w-11 place-items-center rounded-lg text-white" style={{ background: acc }}><Icon size={21} /></span><div><p className="dh text-lg font-bold">{portal.title}</p><p className="text-xs text-[#5B6779]">{portal.subtitle}</p></div></div>

            <p className="text-xs font-semibold uppercase tracking-[.16em]" style={{ color: acc }}>Welcome to AI-Bridge</p>

            <h2 className="dh mt-2 text-3xl font-bold">{mode === 'login' ? 'Welcome back.' : 'Join the network.'}</h2>

            <p className="mt-1.5 text-sm text-[#5B6779]">{mode === 'login' ? 'Enter your account details to continue.' : 'Create your account to get started.'}</p>



            <div className="mt-5 grid grid-cols-2 gap-1.5 rounded-lg bg-[#EDF0F4] p-1">{(['login', 'signup'] as const).map(m => <button key={m} type="button" disabled={m === 'signup' && role === 'admin'} onClick={() => switchMode(m)} aria-pressed={mode === m} className={`rounded-md px-3 py-2.5 text-sm font-semibold transition disabled:cursor-not-allowed disabled:opacity-40 ${mode === m ? 'bg-white shadow-sm' : 'text-[#5B6779] hover:text-[#0E1726]'}`}>{m === 'login' ? 'Sign in' : 'Create account'}</button>)}</div>



            <button type="button" onClick={() => setNotice({ kind: 'info', text: 'Google authentication is not configured yet. Connect Google OAuth before enabling this option.' })} className="mt-4 flex w-full items-center justify-center gap-3 rounded-lg border border-[#D9DFE7] bg-white px-4 py-3 text-sm font-semibold transition hover:bg-slate-50">

              <svg viewBox="0 0 48 48" className="h-5 w-5" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.5 0 6.6 1.2 9 3.5l6.7-6.7C35.6 2.4 30.3 0 24 0 14.6 0 6.5 5.4 2.6 13.3l7.8 6.1C12.3 13.1 17.7 9.5 24 9.5Z" transform="translate(0 5)" /><path fill="#4285F4" d="M47.5 24.5c0-1.6-.1-3.2-.4-4.7H24v9h13.2c-.6 3-2.3 5.5-4.8 7.2l7.7 6C44.6 37.7 47.5 31.6 47.5 24.5Z" /><path fill="#FBBC05" d="M10.4 28.7c-.5-1.4-.8-3-.8-4.7s.3-3.3.8-4.7l-7.8-6.1C.9 16.7 0 20.2 0 24s.9 7.3 2.6 10.8l7.8-6.1Z" /><path fill="#34A853" d="M24 48c6.5 0 12-2.1 16.1-5.8l-7.7-6c-2.1 1.4-4.9 2.3-8.4 2.3-6.3 0-11.7-3.6-13.6-8.8l-7.8 6.1C6.5 43.6 14.6 48 24 48Z" /></svg>Continue with Google</button>

            <div className="my-4 flex items-center gap-4"><div className="h-px flex-1 bg-[#D9DFE7]" /><span className="text-[10px] font-semibold uppercase tracking-[.16em] text-[#8A96A8]">Or use email</span><div className="h-px flex-1 bg-[#D9DFE7]" /></div>



            <form onSubmit={handleSubmit} className="space-y-4">

              {mode === 'signup' && role !== 'admin' && <>

                <Field id="name" label={role === 'ngo' ? 'Organization name' : 'Full name'} value={fullName} onChange={setFullName} placeholder={role === 'ngo' ? 'Your organization name' : 'Enter your full name'} icon={User} autoComplete="name" />

                <Field id="phone" label="Phone number" value={phone} onChange={setPhone} placeholder="+91 98765 43210" type="tel" icon={Phone} autoComplete="tel" />

                {role === 'ngo' && <Field id="reg" label="NGO registration number" value={regNumber} onChange={setRegNumber} placeholder="Enter registration number" icon={FileText} />}

                <Field id="addr" label={role === 'ngo' ? 'Organization address' : 'Pickup address'} value={address} onChange={setAddress} placeholder="Street, city, postal code" icon={MapPin} autoComplete="street-address" />

              </>}

              <Field id="email" label="Email address" value={email} onChange={setEmail} placeholder="you@example.com" type="email" icon={Mail} autoComplete="email" />

              <Field id="pw" label="Password" value={password} onChange={setPassword} placeholder="Enter your password" type="password" icon={Lock} autoComplete={mode === 'login' ? 'current-password' : 'new-password'} minLength={mode === 'signup' ? 8 : undefined} />



              {mode === 'signup' && <>

                <Field id="pw2" label="Confirm password" value={confirmPassword} onChange={setConfirmPassword} placeholder="Re-enter your password" type="password" icon={Lock} autoComplete="new-password" minLength={8} />

                {confirmPassword.length > 0 && <p className={`-mt-2 flex items-center gap-1.5 text-xs font-semibold ${matches ? 'text-emerald-600' : 'text-red-600'}`}>{matches ? <Check size={13} /> : <X size={13} />}{matches ? 'Passwords match' : 'Passwords do not match yet'}</p>}

                <div className="rounded-lg border border-[#E4E9F0] bg-[#F6F8FB] p-3.5">

                  <div className="mb-2 flex items-center justify-between text-xs"><span className="font-semibold">Password strength</span><b style={{ color: password ? strength.color : '#8A96A8' }}>{password ? strength.label : '—'}</b></div>

                  <div className="meter h-1.5 overflow-hidden rounded-full bg-[#E4E9F0]"><i style={{ width: `${(passed / PASSWORD_RULES.length) * 100}%`, background: strength.color }} /></div>

                  <ul className="mt-3 grid gap-1.5 sm:grid-cols-2">{PASSWORD_RULES.map((r, i) => <li key={r.label} className={`flex items-center gap-2 text-xs ${ruleResults[i] ? 'text-emerald-700' : 'text-[#5B6779]'}`}><span className={`grid h-4 w-4 place-items-center rounded-full ${ruleResults[i] ? 'bg-emerald-500 text-white' : 'bg-[#D9DFE7] text-transparent'}`}><Check size={10} /></span>{r.label}</li>)}</ul>

                  <p className="mt-3 text-[11px] text-[#5B6779]">Example of a valid password: Vivek@2026</p>

                </div></>}



              {role !== 'admin' && mode === 'login' && <div className="flex justify-end"><button type="button" onClick={() => setNotice({ kind: 'info', text: 'Password recovery is not connected yet. Add your password-reset flow to enable this action.' })} className="text-xs font-semibold" style={{ color: acc }}>Forgot password?</button></div>}



              {notice && <div role="status" aria-live="polite" className={`rounded-lg border p-3 text-xs leading-5 ${notice.kind === 'success' ? 'border-emerald-200 bg-emerald-50 text-emerald-800' : notice.kind === 'error' ? 'border-red-200 bg-red-50 text-red-700' : 'border-sky-200 bg-sky-50 text-sky-800'}`}>{notice.text}</div>}



              <button type="submit" disabled={loading} className="btn flex w-full items-center justify-center gap-2 px-4 py-3.5 text-sm">

                {loading ? <><span className="h-4 w-4 animate-spin rounded-full border-2 border-white border-t-transparent" />Please wait…</> : <>{mode === 'login' ? 'Sign in to your portal' : 'Create your account'}<ArrowRight size={16} /></>}

              </button>

              <p className="text-center text-[11px] leading-5 text-[#8A96A8]">By continuing, you acknowledge that this portal is part of the AI-Bridge donation management project.</p>

            </form>

          </div>

        </section>; })()}

      </div>

    </main>



    <footer className="foot"><div className="shell foot-in"><span>AI-Bridge Network · Built for meaningful impact</span><span>Infosys Springboard 7.0 Internship Project © 2026</span></div></footer>

  </div>;

}



const rootElement = typeof document !== 'undefined' ? document.getElementById('root') : null;

if (rootElement && !rootElement.hasChildNodes()) {

  ReactDOM.createRoot(rootElement).render(<React.StrictMode><AuthPortal /></React.StrictMode>);

}