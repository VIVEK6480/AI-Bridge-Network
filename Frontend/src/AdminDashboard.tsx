import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  LayoutDashboard, HandHeart, Building2, ScrollText, ShieldCheck, Search, Check, X, Download, ArrowUpDown,
  RefreshCw, Menu, Activity, LogOut, Clock3, Users, ChevronRight
} from 'lucide-react';

type Role = 'Donor' | 'NGO';
type Status = 'Pending' | 'Approved' | 'Rejected';
type Tab = 'Overview' | 'Donor Approvals' | 'NGO Approvals' | 'Audit log';
type Account = { id: string; name: string; email: string; role: Role; details: string; joinedAt: string; status: Status; active: boolean; phone?: string; address?: string; registrationNumber?: string; reason?: string };
type Log = { id: number; text: string; time: string; tone: 'ok' | 'bad' | 'info' };
type SortKey = 'name' | 'joinedAt' | 'status';
type Toast = { msg: string; kind: 'ok' | 'error' | 'info' };

const API_BASE = ((import.meta as any).env?.VITE_API_URL || (import.meta as any).env?.VITE_API_BASE_URL || 'http://localhost:4000').replace(/\/+$/, '');
const REASONS = ['Details could not be verified', 'Duplicate account', 'Incomplete registration', 'Other'];
const PAGE = 6;
const ROLE_COLOR: Record<Role, string> = { Donor: '#F26B1D', NGO: '#0F9D8A' };
const STATUS_COLOR: Record<Status, string> = { Pending: '#F59E0B', Approved: '#0F9D8A', Rejected: '#E11D48' };
const fmt = (iso: string) => new Date(iso).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
const ini = (n: string) => n.split(' ').slice(0, 2).map(w => w[0]).join('').toUpperCase();
const nowT = () => new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
const localIso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

const CSS = `
@import url('https://fonts.googleapis.com/css2?family=Barlow:wght@500;600;700;800&family=IBM+Plex+Sans:wght@400;500;600&display=swap');
.ad{--ink:#0E1726;--canvas:#EDF0F4;--line:#D9DFE7;--muted:#5B6779;--accent:#2F5BEA;font-family:'IBM Plex Sans',system-ui,sans-serif;background:var(--canvas);color:var(--ink)}
.ad .dh{font-family:'Barlow',sans-serif;letter-spacing:-.01em}
.ad .panel{background:#fff;border:1px solid var(--line);border-radius:10px;box-shadow:0 1px 0 rgba(14,23,38,.04)}
.ad .field{border:1px solid var(--line);background:#fff;border-radius:8px;padding:.6rem .85rem;font-size:.875rem;color:var(--ink);outline:none}
.ad .field:focus{border-color:var(--accent);box-shadow:0 0 0 3px rgba(47,91,234,.15)}
.ad .btn{background:var(--accent);color:#fff;font-weight:600;border-radius:8px;transition:transform .15s,box-shadow .15s,background .15s}
.ad .btn:hover{background:#2347C4;transform:translateY(-1px);box-shadow:0 8px 18px rgba(47,91,234,.28)}
.ad .btn:disabled{opacity:.5;transform:none;box-shadow:none;cursor:not-allowed}
.ad .ghost{border:1px solid var(--line);background:#fff;border-radius:8px;font-weight:600;font-size:.75rem;transition:background .15s,color .15s,border-color .15s}
.ad .ghost:hover:not(:disabled){background:#F6F8FB}.ad .ghost:disabled{opacity:.45}
.ad .danger:hover:not(:disabled){border-color:#FDA4AF;color:#E11D48;background:#FFF1F2}
.ad .grid-bg{background-image:linear-gradient(rgba(255,255,255,.05) 1px,transparent 1px),linear-gradient(90deg,rgba(255,255,255,.05) 1px,transparent 1px);background-size:28px 28px}
.ad .live{position:relative}.ad .live::after{content:'';position:absolute;inset:0;border-radius:9999px;background:#22C55E;animation:ping 1.8s cubic-bezier(0,0,.2,1) infinite}
@keyframes ping{75%,100%{transform:scale(2.6);opacity:0}}
@keyframes draw{from{stroke-dashoffset:var(--len)}to{stroke-dashoffset:0}}
@keyframes rise{from{transform:scaleY(0)}to{transform:scaleY(1)}}
@keyframes sweep{from{transform:translateX(-100%)}to{transform:translateX(100%)}}
@keyframes slide{from{opacity:0;transform:translate(-50%,12px)}to{opacity:1;transform:translate(-50%,0)}}
@keyframes flash{0%,100%{box-shadow:0 0 0 0 rgba(47,91,234,0)}50%{box-shadow:0 0 0 4px rgba(47,91,234,.25)}}
.ad .line-anim{stroke-dasharray:var(--len);animation:draw 1.4s ease-out both}
.ad .bar-anim{transform-origin:bottom;animation:rise .8s ease-out both}
.ad .scan{position:absolute;inset:0 auto 0 0;width:35%;background:linear-gradient(90deg,transparent,rgba(47,91,234,.26),transparent);animation:sweep 3s linear infinite}
.ad .toast{animation:slide .3s ease-out both}
.ad .flash{animation:flash 1.6s ease-in-out 3}
.ad tbody tr:hover{background:#F6F8FB}
@media(prefers-reduced-motion:reduce){.ad *{animation:none!important;transition:none!important}}
`;

function useCountUp(target: number, ms = 900) {
  const [v, setV] = useState(0);
  useEffect(() => {
    let raf = 0; const t0 = performance.now();
    const tick = (t: number) => { const p = Math.min(1, (t - t0) / ms); setV(Math.round(target * (1 - Math.pow(1 - p, 3)))); if (p < 1) raf = requestAnimationFrame(tick); };
    raf = requestAnimationFrame(tick); return () => cancelAnimationFrame(raf);
  }, [target, ms]);
  return v;
}

function Kpi({ label, value, hint, icon: Icon, color, series }: { label: string; value: number; hint: string; icon: React.ElementType; color: string; series: number[] }) {
  const n = useCountUp(value); const max = Math.max(1, ...series);
  const pts = series.map((s, i) => `${(i / (series.length - 1)) * 100},${28 - (s / max) * 24}`).join(' ');
  return <div className="panel p-5" style={{ borderTop: `3px solid ${color}` }}>
    <div className="flex items-start justify-between"><span className="text-xs font-medium text-[#5B6779]">{label}</span><Icon size={18} style={{ color }} /></div>
    <p className="dh mt-3 text-4xl font-bold tabular-nums">{String(n).padStart(2, '0')}</p>
    <div className="mt-2 flex items-end justify-between gap-3"><span className="text-[11px] text-[#5B6779]">{hint}</span>
      <svg viewBox="0 0 100 30" className="h-7 w-20 shrink-0" preserveAspectRatio="none"><polyline points={pts} fill="none" stroke={color} strokeWidth="2" vectorEffect="non-scaling-stroke" className="line-anim" style={{ ['--len' as any]: 300 }} /></svg></div>
  </div>;
}
const Badge = ({ status }: { status: Status }) => <span className="inline-flex rounded-md px-2 py-1 text-[11px] font-semibold" style={{ background: `${STATUS_COLOR[status]}1F`, color: STATUS_COLOR[status] }}>{status}</span>;
const RoleTag = ({ role }: { role: Role }) => <span className="ml-1.5 rounded-md px-1.5 py-0.5 text-[10px] font-semibold" style={{ background: `${ROLE_COLOR[role]}1F`, color: ROLE_COLOR[role] }}>{role}</span>;
const Avatar = ({ name, role, big }: { name: string; role: Role; big?: boolean }) => <div className={`grid shrink-0 place-items-center rounded-lg font-bold text-white ${big ? 'h-12 w-12 text-sm' : 'h-9 w-9 text-xs'}`} style={{ background: ROLE_COLOR[role] }}>{ini(name)}</div>;
const Empty = ({ text }: { text: string }) => <div className="rounded-lg border border-dashed border-[#D9DFE7] px-5 py-10 text-center text-sm text-[#5B6779]">{text}</div>;

export default function AdminDashboard() {
  const [tab, setTab] = useState<Tab>('Overview');
  const [mobileNav, setMobileNav] = useState(false);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [accountsLoading, setAccountsLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [apiError, setApiError] = useState('');
  const [logs, setLogs] = useState<Log[]>([{ id: 1, text: 'Admin session started', time: nowT(), tone: 'info' }]);
  const [statusF, setStatusF] = useState<'All' | Status>('Pending');
  const [q, setQ] = useState('');
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: 'joinedAt', dir: -1 });
  const [page, setPage] = useState(1);
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [drawer, setDrawer] = useState<string | null>(null);
  const [rejecting, setRejecting] = useState<string[] | null>(null);
  const [reason, setReason] = useState(REASONS[0]);
  const [toast, setToast] = useState<Toast | null>(null);
  const [now, setNow] = useState(new Date());
  const [lastSync, setLastSync] = useState<Date | null>(null);
  const [freshIds, setFreshIds] = useState<string[]>([]);
  const searchRef = useRef<HTMLInputElement>(null);
  const timer = useRef<number | undefined>(undefined);
  const known = useRef<Set<string> | null>(null);

  useEffect(() => { const t = setInterval(() => setNow(new Date()), 1000); return () => clearInterval(t); }, []);

  const addLog = useCallback((text: string, tone: Log['tone']) => setLogs(l => [{ id: Date.now() + Math.random(), text, time: nowT(), tone }, ...l].slice(0, 50)), []);
  const flash = useCallback((msg: string, kind: Toast['kind'] = 'ok') => { setToast({ msg, kind }); window.clearTimeout(timer.current); timer.current = window.setTimeout(() => setToast(null), 6000); }, []);

  const loadAccounts = useCallback(async (mode: 'first' | 'manual' | 'silent') => {
    if (mode === 'manual') setRefreshing(true);
    try {
      const response = await fetch(`${API_BASE}/api/admin/accounts`, { credentials: 'include', headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(30000) });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.message || `Could not load accounts (${response.status}).`);
      const loaded: Account[] = (Array.isArray(data.accounts) ? data.accounts : []).map((row: any) => {
        const role: Role = String(row.role).toLowerCase() === 'ngo' ? 'NGO' : 'Donor';
        const joined = row.created_at || row.createdAt;
        const joinedAt = joined && !Number.isNaN(new Date(joined).getTime()) ? localIso(new Date(joined)) : localIso(new Date());
        const detailParts = [row.address, row.phone, role === 'NGO' && row.ngo_registration_number ? `Reg: ${row.ngo_registration_number}` : ''].filter(Boolean);
        const raw = String(row.approval_status || row.status || 'pending').toLowerCase();
        const status: Status = raw === 'approved' ? 'Approved' : raw === 'rejected' ? 'Rejected' : 'Pending';
        return { id: String(row.id), name: row.display_name || row.name || row.email || 'Unnamed account', email: row.email || '', role,
          details: detailParts.join(' · ') || (role === 'NGO' ? 'NGO registration submitted' : 'Donor registration submitted'), joinedAt, status, active: row.is_active !== false,
          phone: row.phone || '', address: row.address || '', registrationNumber: row.ngo_registration_number || '' };
      });
      // live alert for new registrations
      if (known.current) {
        const fresh = loaded.filter(a => a.status === 'Pending' && !known.current!.has(a.id));
        if (fresh.length) {
          fresh.forEach(f => addLog(`New ${f.role.toLowerCase()} registration: ${f.name}`, 'info'));
          setFreshIds(ids => [...ids, ...fresh.map(f => f.id)]);
          flash(`${fresh.length} new registration${fresh.length > 1 ? 's' : ''} waiting for review.`, 'info');
        }
      }
      known.current = new Set(loaded.map(a => a.id));
      setAccounts(loaded); setLastSync(new Date());
      if (mode !== 'silent') setApiError('');
    } catch (error) {
      if (mode !== 'silent') setApiError(error instanceof Error ? error.message : 'Could not load accounts.');
    } finally { setAccountsLoading(false); setRefreshing(false); }
  }, [addLog, flash]);

  useEffect(() => {
    void loadAccounts('first');
    const t = setInterval(() => void loadAccounts('silent'), 30000); // live refresh
    return () => clearInterval(t);
  }, [loadAccounts]);

  const go = (t: Tab) => { setTab(t); setMobileNav(false); setQ(''); setStatusF('Pending'); setPage(1); setSel(new Set()); setDrawer(null); if (t.includes('Approvals')) setFreshIds(ids => ids.filter(id => accounts.find(a => a.id === id)?.role !== (t === 'Donor Approvals' ? 'Donor' : 'NGO'))); };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === '/' && document.activeElement?.tagName !== 'INPUT' && searchRef.current) { e.preventDefault(); searchRef.current.focus(); }
      if (e.key === 'Escape') { setDrawer(null); setRejecting(null); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const donors = accounts.filter(a => a.role === 'Donor');
  const ngos = accounts.filter(a => a.role === 'NGO');
  const pendingD = donors.filter(a => a.status === 'Pending');
  const pendingN = ngos.filter(a => a.status === 'Pending');
  const count = (s: Status, list = accounts) => list.filter(a => a.status === s).length;

  const apply = async (ids: string[], status: Status, why?: string) => {
    if (!ids.length || status === 'Pending') return;
    const picked = accounts.filter(a => ids.includes(a.id));
    const label = ids.length === 1 ? picked[0]?.name || 'Account' : `${ids.length} accounts`;
    const done: string[] = [];
    try {
      for (const id of ids) {
        const response = await fetch(`${API_BASE}/api/admin/accounts/${encodeURIComponent(id)}/approval`, { method: 'PATCH', credentials: 'include', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify({ status: status.toLowerCase() }), signal: AbortSignal.timeout(30000) });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.message || `Could not ${status.toLowerCase()} account (${response.status}).`);
        done.push(id);
      }
      setAccounts(cur => cur.map(a => ids.includes(a.id) ? { ...a, status, reason: status === 'Rejected' ? why : undefined } : a));
      addLog(`${label} ${status.toLowerCase()}${why ? ` (${why})` : ''}`, status === 'Approved' ? 'ok' : 'bad');
      flash(`${label} ${status.toLowerCase()}.`, status === 'Approved' ? 'ok' : 'info');
      setSel(new Set()); setRejecting(null);
    } catch (error) {
      if (done.length) setAccounts(cur => cur.map(a => done.includes(a.id) ? { ...a, status, reason: status === 'Rejected' ? why : undefined } : a));
      const message = error instanceof Error ? error.message : `Could not ${status.toLowerCase()} account.`;
      setApiError(message); flash(message, 'error'); setRejecting(null);
    }
  };

  const toggleActive = async (id: string) => {
    const account = accounts.find(x => x.id === id); if (!account) return;
    const nextActive = !account.active; setApiError('');
    try {
      const response = await fetch(`${API_BASE}/api/admin/accounts/${encodeURIComponent(id)}/active`, { method: 'PATCH', credentials: 'include', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify({ active: nextActive }), signal: AbortSignal.timeout(30000) });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.message || `Could not ${nextActive ? 'activate' : 'block'} account (${response.status}).`);
      setAccounts(cur => cur.map(i => i.id === id ? { ...i, active: nextActive } : i));
      const action = nextActive ? 'activated' : 'blocked';
      addLog(`${account.name} ${action}`, 'info'); flash(`${account.name} account ${action} successfully.`);
    } catch (error) { const message = error instanceof Error ? error.message : 'Could not update account status.'; setApiError(message); flash(message, 'error'); }
  };

  async function logout() {
    try { await fetch(`${API_BASE}/api/auth/logout`, { method: 'POST', credentials: 'include' }); } catch { /* ignore */ }
    window.location.href = '/';
  }

  // ----- approvals tab (donor or ngo) -----
  const sectionRole: Role | null = tab === 'Donor Approvals' ? 'Donor' : tab === 'NGO Approvals' ? 'NGO' : null;
  const rows = useMemo(() => {
    if (!sectionRole) return [];
    const t = q.trim().toLowerCase();
    return accounts.filter(a => a.role === sectionRole && (statusF === 'All' || a.status === statusF) && (!t || [a.name, a.email, a.details].some(v => v.toLowerCase().includes(t))))
      .sort((a, b) => (a[sort.key] > b[sort.key] ? 1 : -1) * sort.dir);
  }, [accounts, sectionRole, statusF, q, sort]);
  const pages = Math.max(1, Math.ceil(rows.length / PAGE));
  const cur = Math.min(page, pages);
  const pageRows = rows.slice((cur - 1) * PAGE, cur * PAGE);
  const allOn = pageRows.length > 0 && pageRows.every(r => sel.has(r.id));
  const sortBy = (key: SortKey) => setSort(s => ({ key, dir: s.key === key ? (s.dir === 1 ? -1 : 1) : 1 }));
  const open = accounts.find(a => a.id === drawer);

  const exportCsv = () => {
    const head = ['Name', 'Email', 'Role', 'Details', 'Joined', 'Status', 'Active'];
    const body = rows.map(a => [a.name, a.email, a.role, a.details, a.joinedAt, a.status, a.active].map(v => `"${String(v).replace(/"/g, '""')}"`).join(','));
    const url = URL.createObjectURL(new Blob([[head.join(','), ...body].join('\n')], { type: 'text/csv' }));
    const el = document.createElement('a'); el.href = url; el.download = `${(sectionRole || 'accounts').toLowerCase()}-accounts.csv`; el.click(); URL.revokeObjectURL(url);
    addLog(`Exported ${rows.length} ${sectionRole?.toLowerCase()} accounts to CSV`, 'info');
  };

  // ----- overview analytics (real data) -----
  const series = useMemo(() => Array.from({ length: 7 }, (_, i) => {
    const d = new Date(); d.setDate(d.getDate() - (6 - i));
    const iso = localIso(d);
    return { label: d.toLocaleDateString('en-IN', { weekday: 'short' }), donor: accounts.filter(a => a.joinedAt === iso && a.role === 'Donor').length, ngo: accounts.filter(a => a.joinedAt === iso && a.role === 'NGO').length };
  }), [accounts]);
  const sparkD = series.map(s => s.donor), sparkN = series.map(s => s.ngo), sparkAll = series.map(s => s.donor + s.ngo);
  const maxBar = Math.max(2, ...series.map(s => s.donor + s.ngo));
  const R = 52, C = 2 * Math.PI * R; let acc = 0;
  const totalAcc = accounts.length || 1;

  const NAV: { label: Tab; icon: React.ElementType; badge?: number; color?: string }[] = [
    { label: 'Overview', icon: LayoutDashboard },
    { label: 'Donor Approvals', icon: HandHeart, badge: pendingD.length, color: ROLE_COLOR.Donor },
    { label: 'NGO Approvals', icon: Building2, badge: pendingN.length, color: ROLE_COLOR.NGO },
    { label: 'Audit log', icon: ScrollText },
  ];
  const subtitle: Record<Tab, string> = { Overview: 'Registrations and approvals across the donation network.', 'Donor Approvals': 'Review, approve or reject donor registrations.', 'NGO Approvals': 'Verify, approve or reject NGO registrations.', 'Audit log': 'Every admin action from this session.' };

  const Queue = ({ role, list }: { role: Role; list: Account[] }) => <section className="panel p-5">
    <div className="mb-4 flex items-center justify-between gap-3"><div><h3 className="dh flex items-center gap-2 text-lg font-bold"><span className="h-3 w-3 rounded-sm" style={{ background: ROLE_COLOR[role] }} />{role} queue</h3><p className="text-xs text-[#5B6779]">{list.length} waiting for review</p></div>
      <button className="btn px-3 py-2 text-xs" disabled={!list.length} onClick={() => void apply(list.map(p => p.id), 'Approved')}>Approve all ({list.length})</button></div>
    <div className="space-y-2.5">{accountsLoading ? <Empty text="Loading registrations…" /> : list.length ? list.slice(0, 4).map(a => <div key={a.id} className={`flex flex-col gap-3 rounded-lg border border-[#E4E9F0] p-3 sm:flex-row sm:items-center ${freshIds.includes(a.id) ? 'flash' : ''}`}>
      <button onClick={() => setDrawer(a.id)} className="flex min-w-0 flex-1 items-center gap-3 text-left"><Avatar name={a.name} role={a.role} /><div className="min-w-0"><p className="truncate text-sm font-semibold">{a.name}</p><p className="truncate text-xs text-[#5B6779]">{a.details} · {fmt(a.joinedAt)}</p></div></button>
      <div className="flex gap-2"><button className="btn px-3 py-2 text-xs" onClick={() => void apply([a.id], 'Approved')}>Approve</button><button className="ghost danger px-3 py-2" onClick={() => { setReason(REASONS[0]); setRejecting([a.id]); }}>Reject</button></div></div>) : <Empty text={`No pending ${role.toLowerCase()} registrations.`} />}
      {list.length > 4 && <button onClick={() => go(role === 'Donor' ? 'Donor Approvals' : 'NGO Approvals')} className="w-full pt-1 text-xs font-semibold text-[#2F5BEA]">View all {list.length} <ChevronRight size={12} className="inline" /></button>}</div>
  </section>;

  return <div className="ad min-h-screen">
    <style>{CSS}</style>
    <div className="flex min-h-screen">
      {mobileNav && <button aria-label="Close menu" onClick={() => setMobileNav(false)} className="fixed inset-0 z-30 bg-black/50 md:hidden" />}
      <aside className={`fixed inset-y-0 left-0 z-40 flex w-[256px] flex-col bg-[#0E1726] text-slate-300 transition-transform md:sticky md:top-0 md:h-screen md:translate-x-0 ${mobileNav ? 'translate-x-0' : '-translate-x-full'}`}>
        <div className="flex h-[72px] items-center justify-between border-b border-white/10 px-5">
          <button onClick={() => go('Overview')} className="flex items-center gap-3 text-left"><span className="grid h-9 w-9 place-items-center rounded-lg bg-[#2F5BEA] text-white"><ShieldCheck size={19} /></span><span><b className="dh block text-[16px] leading-none text-white">AI-Bridge</b><small className="text-[11px] text-slate-400">Admin console</small></span></button>
          <button onClick={() => setMobileNav(false)} className="md:hidden" aria-label="Close"><X size={19} /></button>
        </div>
        <nav className="flex-1 space-y-1 px-3 py-5" aria-label="Main">{NAV.map(n => { const on = tab === n.label; return <button key={n.label} onClick={() => go(n.label)} aria-current={on ? 'page' : undefined} className={`flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left text-[13px] font-medium transition ${on ? 'bg-white/10 text-white shadow-[inset_3px_0_0_#2F5BEA]' : 'hover:bg-white/5 hover:text-white'}`}><n.icon size={17} /><span className="flex-1">{n.label}</span>{!!n.badge && <span className="rounded-full px-2 py-0.5 text-[10px] font-bold text-white" style={{ background: n.color }}>{n.badge}</span>}{on && <ChevronRight size={14} />}</button>; })}</nav>
        <div className="border-t border-white/10 p-4">
          <div className="mb-3 rounded-lg bg-white/5 p-3"><div className="flex items-center gap-2 text-xs text-white"><span className="live relative h-2 w-2 rounded-full bg-[#22C55E]" />System online</div><p className="mt-1 text-[11px] text-slate-400">{lastSync ? `Synced ${lastSync.toLocaleTimeString('en-IN')}` : 'Syncing…'}</p></div>
          <button onClick={logout} className="flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-sm transition hover:bg-red-500/10 hover:text-red-300"><LogOut size={17} /> Sign out</button>
        </div>
      </aside>

      <main className="min-w-0 flex-1">
        <header className="sticky top-0 z-20 flex h-[72px] items-center justify-between border-b border-[#D9DFE7] bg-white/90 px-4 backdrop-blur sm:px-7">
          <div className="flex min-w-0 items-center gap-3"><button onClick={() => setMobileNav(true)} className="rounded-lg p-2 hover:bg-slate-100 md:hidden" aria-label="Open menu"><Menu size={20} /></button><div className="min-w-0"><p className="text-[11px] text-[#5B6779]">Admin portal</p><h1 className="dh truncate text-xl font-bold">{tab}</h1></div></div>
          <div className="flex items-center gap-3">
            <span className="hidden text-right text-[11px] leading-4 text-[#5B6779] md:block"><b className="dh block text-sm tabular-nums text-[#0E1726]">{now.toLocaleTimeString('en-IN')}</b>{now.toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' })}</span>
            <button title="Refresh" onClick={() => void loadAccounts('manual')} disabled={refreshing} className="ghost p-2.5"><RefreshCw size={16} className={refreshing ? 'animate-spin' : ''} /></button>
            <div className="flex items-center gap-2"><div className="grid h-9 w-9 place-items-center rounded-lg bg-[#0E1726] text-xs font-bold text-white">PA</div><div className="hidden sm:block"><p className="text-xs font-semibold">Platform Admin</p><p className="flex items-center gap-1 text-[10px] font-semibold text-emerald-600"><ShieldCheck size={11} /> Administrator</p></div></div>
          </div>
        </header>

        <div className="mx-auto max-w-[1500px] p-4 sm:p-7">
          {apiError && <div role="alert" className="mb-5 flex items-start gap-3 rounded-lg border border-red-200 bg-red-50 p-3.5 text-sm text-red-700"><span className="flex-1">{apiError}</span><button onClick={() => setApiError('')} aria-label="Dismiss"><X size={16} /></button></div>}
          <p className="mb-5 text-sm text-[#5B6779]">{subtitle[tab]}</p>

          {tab === 'Overview' && <>
            <section className="grid-bg relative overflow-hidden rounded-xl bg-[#0E1726] p-6 text-white sm:p-9"><div className="scan" />
              <div className="relative flex flex-col justify-between gap-6 lg:flex-row lg:items-end">
                <div className="max-w-xl"><p className="inline-flex items-center gap-2 text-xs text-slate-300"><span className="live relative h-2 w-2 rounded-full bg-[#22C55E]" /> Live approval queue</p>
                  <h2 className="dh mt-3 text-3xl font-bold leading-tight sm:text-4xl">Namaste, Admin.</h2>
                  <p className="mt-2 text-sm leading-6 text-slate-300">{pendingD.length + pendingN.length ? `${pendingD.length} donor and ${pendingN.length} NGO registration${pendingD.length + pendingN.length === 1 ? ' is' : 's are'} waiting for your review.` : 'All registrations are reviewed. Nice work keeping the network trusted.'}</p>
                  <div className="mt-6 flex flex-wrap gap-3"><button onClick={() => go('Donor Approvals')} className="inline-flex items-center gap-2 rounded-lg bg-[#F26B1D] px-5 py-3 text-sm font-semibold hover:brightness-95"><HandHeart size={16} /> Donor approvals ({pendingD.length})</button><button onClick={() => go('NGO Approvals')} className="inline-flex items-center gap-2 rounded-lg bg-[#0F9D8A] px-5 py-3 text-sm font-semibold hover:brightness-95"><Building2 size={16} /> NGO approvals ({pendingN.length})</button></div></div>
                <div className="grid grid-cols-3 gap-3 sm:w-[360px]">{[['Approved', count('Approved')], ['Active', accounts.filter(a => a.active && a.status === 'Approved').length], ['Rejected', count('Rejected')]].map(([l, v]) => <div key={l as string} className="rounded-lg border border-white/10 bg-white/5 p-3"><p className="text-[11px] text-slate-400">{l}</p><p className="dh text-2xl font-bold tabular-nums">{v}</p></div>)}</div>
              </div></section>

            <div className="mt-5 grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
              <Kpi label="Pending donors" value={pendingD.length} hint="Waiting on you" icon={HandHeart} color={ROLE_COLOR.Donor} series={sparkD} />
              <Kpi label="Pending NGOs" value={pendingN.length} hint="Waiting on you" icon={Building2} color={ROLE_COLOR.NGO} series={sparkN} />
              <Kpi label="Approved accounts" value={count('Approved')} hint={`${donors.length} donors · ${ngos.length} NGOs total`} icon={Users} color="#2F5BEA" series={sparkAll} />
              <Kpi label="Total accounts" value={accounts.length} hint="All registrations" icon={Clock3} color="#7C3AED" series={sparkAll} />
            </div>

            <div className="mt-5 grid gap-5 xl:grid-cols-2"><Queue role="Donor" list={pendingD} /><Queue role="NGO" list={pendingN} /></div>

            <div className="mt-5 grid gap-5 xl:grid-cols-[1.5fr_1fr]">
              <section className="panel p-5">
                <div className="flex items-start justify-between"><div><h3 className="dh text-lg font-bold">Signups, last 7 days</h3><p className="text-xs text-[#5B6779]">Donors and NGOs per day</p></div><span className="inline-flex items-center gap-1.5 rounded-md bg-emerald-50 px-2.5 py-1 text-[11px] font-semibold text-emerald-700"><Activity size={13} /> Live</span></div>
                <div className="mt-5 flex h-44 items-end gap-3" role="img" aria-label="Signups per day">{series.map((d, i) => <div key={i} className="flex h-full flex-1 flex-col items-center justify-end gap-1.5"><span className="text-[11px] tabular-nums text-[#5B6779]">{d.donor + d.ngo}</span>
                  <div className="bar-anim flex w-full flex-col-reverse overflow-hidden rounded-t-md" style={{ height: `${Math.max(((d.donor + d.ngo) / maxBar) * 100, 3)}%`, animationDelay: `${i * 80}ms`, background: '#EDF0F4' }}><div style={{ flex: d.donor, background: ROLE_COLOR.Donor }} /><div style={{ flex: d.ngo, background: ROLE_COLOR.NGO }} /></div>
                  <span className="text-[11px] text-[#5B6779]">{d.label}</span></div>)}</div>
                <div className="mt-3 flex gap-4 text-xs"><span className="inline-flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm" style={{ background: ROLE_COLOR.Donor }} />Donors</span><span className="inline-flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm" style={{ background: ROLE_COLOR.NGO }} />NGOs</span></div>
              </section>
              <section className="panel p-5"><h3 className="dh text-lg font-bold">Account status</h3><p className="text-xs text-[#5B6779]">All donors and NGOs</p>
                <div className="mt-4 flex flex-wrap items-center justify-center gap-6">
                  <svg viewBox="0 0 140 140" className="h-32 w-32 -rotate-90" role="img" aria-label="Account status split"><circle cx="70" cy="70" r={R} fill="none" stroke="#EDF0F4" strokeWidth="18" />
                    {(['Approved', 'Pending', 'Rejected'] as Status[]).map(s => { const len = (count(s) / totalAcc) * C; const el = <circle key={s} cx="70" cy="70" r={R} fill="none" stroke={STATUS_COLOR[s]} strokeWidth="18" strokeDasharray={`${len} ${C - len}`} strokeDashoffset={-acc} className="line-anim" style={{ ['--len' as any]: len }} />; acc += len; return el; })}
                    <text x="70" y="70" transform="rotate(90 70 70)" textAnchor="middle" dominantBaseline="middle" fontSize="24" fontWeight="700" fill="#0E1726">{accounts.length}</text></svg>
                  <div className="space-y-2 text-xs">{(['Approved', 'Pending', 'Rejected'] as Status[]).map(s => <div key={s} className="flex items-center gap-2"><span className="h-2.5 w-2.5 rounded-sm" style={{ background: STATUS_COLOR[s] }} /><span className="w-16">{s}</span><b className="tabular-nums">{count(s)}</b></div>)}</div>
                </div></section>
              <section className="panel p-5 xl:col-span-2"><div className="mb-3 flex items-center justify-between"><h3 className="dh text-lg font-bold">Recent activity</h3><button onClick={() => go('Audit log')} className="text-xs font-semibold text-[#2F5BEA]">View all</button></div><LogList logs={logs.slice(0, 5)} /></section>
            </div>
          </>}

          {sectionRole && <section className="panel p-4 sm:p-6">
            <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
              <div><h2 className="dh flex items-center gap-2 text-xl font-bold"><span className="h-3 w-3 rounded-sm" style={{ background: ROLE_COLOR[sectionRole] }} />{sectionRole} approvals</h2><p className="text-xs text-[#5B6779]">{(sectionRole === 'Donor' ? donors : ngos).length} {sectionRole === 'Donor' ? 'donors' : 'NGOs'} · refreshes every 30 seconds</p></div>
              <div className="flex flex-col gap-2 sm:flex-row"><div className="relative"><Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" /><input ref={searchRef} value={q} onChange={e => { setQ(e.target.value); setPage(1); }} placeholder={`Search ${sectionRole === 'Donor' ? 'donors' : 'NGOs'}  ( / )`} className="field !pl-9 sm:w-64" aria-label="Search accounts" /></div>
                <button className="ghost inline-flex items-center justify-center gap-1.5 px-3 py-2.5" onClick={exportCsv}><Download size={14} />Export CSV</button></div>
            </div>
            <div className="mt-4 inline-flex flex-wrap gap-1 rounded-lg bg-[#EDF0F4] p-1" role="tablist">{(['Pending', 'Approved', 'Rejected', 'All'] as const).map(f => <button key={f} role="tab" aria-selected={statusF === f} onClick={() => { setStatusF(f); setPage(1); setSel(new Set()); }} className={`rounded-md px-3 py-1.5 text-xs font-semibold transition ${statusF === f ? 'bg-white shadow-sm' : 'text-[#5B6779]'}`}>{f}{f !== 'All' && <span className="ml-1.5 opacity-60">{count(f, sectionRole === 'Donor' ? donors : ngos)}</span>}</button>)}</div>

            {sel.size > 0 && <div className="mt-4 flex flex-wrap items-center gap-3 rounded-lg border border-[#C7D4FB] bg-[#EEF2FF] px-4 py-2.5 text-sm"><span className="font-semibold">{sel.size} selected</span><button className="btn px-3 py-2 text-xs" onClick={() => void apply([...sel], 'Approved')}>Approve selected</button><button className="ghost danger px-3 py-2" onClick={() => { setReason(REASONS[0]); setRejecting([...sel]); }}>Reject selected</button><button className="ml-auto text-xs text-[#5B6779]" onClick={() => setSel(new Set())}>Clear</button></div>}

            <div className="mt-4 overflow-x-auto rounded-lg border border-[#D9DFE7]"><table className="w-full min-w-[860px] border-collapse text-left">
              <thead className="bg-[#F6F8FB]"><tr className="border-b border-[#D9DFE7] text-[11px] font-semibold text-[#5B6779]">
                <th className="w-10 px-4 py-3"><input type="checkbox" aria-label="Select page" checked={allOn} onChange={() => setSel(allOn ? new Set() : new Set(pageRows.map(r => r.id)))} className="accent-[#2F5BEA]" /></th>
                {([['Account', 'name'], ['Details', null], ['Joined', 'joinedAt'], ['Status', 'status']] as const).map(([l, k]) => <th key={l} className="px-4 py-3" aria-sort={k && sort.key === k ? (sort.dir === 1 ? 'ascending' : 'descending') : 'none'}>{k ? <button onClick={() => sortBy(k)} className={`inline-flex items-center gap-1 ${sort.key === k ? 'text-[#2F5BEA]' : ''}`}>{l}<ArrowUpDown size={12} /></button> : l}</th>)}
                <th className="px-4 py-3">Active</th><th className="px-4 py-3 text-right">Actions</th></tr></thead>
              <tbody>{accountsLoading ? <tr><td colSpan={7} className="p-12 text-center text-sm text-[#5B6779]">Loading accounts…</td></tr> : pageRows.map(a => <tr key={a.id} className={`border-b border-[#EDF0F4] last:border-0 ${sel.has(a.id) ? 'bg-[#EEF2FF]' : ''} ${freshIds.includes(a.id) ? 'flash' : ''}`}>
                <td className="px-4 py-3"><input type="checkbox" aria-label={`Select ${a.name}`} checked={sel.has(a.id)} onChange={() => setSel(s => { const n = new Set(s); n.has(a.id) ? n.delete(a.id) : n.add(a.id); return n; })} className="accent-[#2F5BEA]" /></td>
                <td className="px-4 py-3"><button onClick={() => setDrawer(a.id)} className="flex items-center gap-3 text-left"><Avatar name={a.name} role={a.role} /><div><p className="whitespace-nowrap text-sm font-semibold">{a.name}</p><p className="text-xs text-[#5B6779]">{a.email}</p></div></button></td>
                <td className="max-w-[240px] truncate px-4 py-3 text-xs text-[#5B6779]">{a.details}</td>
                <td className="whitespace-nowrap px-4 py-3 text-xs text-[#5B6779]">{fmt(a.joinedAt)}</td>
                <td className="px-4 py-3"><Badge status={a.status} /></td>
                <td className="px-4 py-3"><button role="switch" aria-checked={a.active} aria-label={`${a.active ? 'Deactivate' : 'Activate'} ${a.name}`} onClick={() => void toggleActive(a.id)} className={`relative h-6 w-11 rounded-full transition ${a.active ? 'bg-[#2F5BEA]' : 'bg-slate-300'}`}><span className={`absolute top-1 h-4 w-4 rounded-full bg-white shadow transition-all ${a.active ? 'left-6' : 'left-1'}`} /></button></td>
                <td className="px-4 py-3"><div className="flex justify-end gap-2">{a.status === 'Pending' ? <><button className="btn px-3 py-2 text-xs" onClick={() => void apply([a.id], 'Approved')}>Approve</button><button className="ghost danger px-3 py-2" onClick={() => { setReason(REASONS[0]); setRejecting([a.id]); }}>Reject</button></> : <span className="text-xs text-[#5B6779]">Reviewed</span>}</div></td>
              </tr>)}</tbody></table>
              {!accountsLoading && !pageRows.length && <p className="p-12 text-center text-sm text-[#5B6779]">No {sectionRole === 'Donor' ? 'donors' : 'NGOs'} match these filters. Clear the search or pick another status.</p>}
            </div>
            <div className="mt-3 flex items-center justify-between text-xs text-[#5B6779]"><span>{rows.length} account{rows.length === 1 ? '' : 's'} · page {cur} of {pages}</span><div className="flex gap-2"><button className="ghost px-3 py-2" disabled={cur === 1} onClick={() => setPage(cur - 1)}>Previous</button><button className="ghost px-3 py-2" disabled={cur === pages} onClick={() => setPage(cur + 1)}>Next</button></div></div>
            <p className="mt-3 text-xs text-[#5B6779]">Approve and reject actions are saved to the database. Only pending registrations can be reviewed.</p>
          </section>}

          {tab === 'Audit log' && <section className="panel p-5"><LogList logs={logs} /></section>}
        </div>
      </main>
    </div>

    {open && <div className="fixed inset-0 z-40 flex justify-end bg-black/50" onClick={() => setDrawer(null)}>
      <aside role="dialog" aria-label="Account details" onClick={e => e.stopPropagation()} className="h-full w-full max-w-md overflow-y-auto bg-white p-6">
        <div className="mb-6 flex items-start justify-between"><div className="flex items-center gap-3"><Avatar name={open.name} role={open.role} big /><div><h2 className="dh text-lg font-bold">{open.name}<RoleTag role={open.role} /></h2><p className="text-xs text-[#5B6779]">{open.email}</p></div></div><button onClick={() => setDrawer(null)} aria-label="Close" className="text-[#5B6779]"><X size={20} /></button></div>
        <dl className="divide-y divide-[#E4E9F0] rounded-lg border border-[#E4E9F0] text-sm">
          {([['User ID', open.id], ['Role', open.role], ['Email', open.email], ['Phone', open.phone || 'Not provided'], ['Address', open.address || 'Not provided'], ...(open.role === 'NGO' ? [['NGO registration number', open.registrationNumber || 'Not provided'] as const] : []), ['Joined', fmt(open.joinedAt)], ['Account', open.active ? 'Active' : 'Deactivated'], ['Review note', open.reason || 'None']] as const).map(([k, v]) => <div key={k} className="flex flex-col gap-1 px-4 py-3 sm:flex-row sm:justify-between sm:gap-4"><dt className="text-[#5B6779]">{k}</dt><dd className="break-words font-medium sm:max-w-[65%] sm:text-right">{v}</dd></div>)}
          <div className="flex items-center justify-between px-4 py-3"><dt className="text-[#5B6779]">Status</dt><dd><Badge status={open.status} /></dd></div>
        </dl>
        {open.status === 'Pending' && <div className="mt-5 flex gap-2"><button className="btn flex-1 px-3 py-2.5 text-sm" onClick={() => void apply([open.id], 'Approved')}>Approve</button><button className="ghost danger flex-1 px-3 py-2.5" onClick={() => { setReason(REASONS[0]); setRejecting([open.id]); }}>Reject</button></div>}
      </aside></div>}

    {rejecting && <div className="fixed inset-0 z-50 grid place-items-center bg-black/60 p-4" onClick={() => setRejecting(null)}>
      <div role="dialog" aria-label="Reject accounts" onClick={e => e.stopPropagation()} className="w-full max-w-md rounded-xl bg-white p-6 shadow-2xl">
        <h2 className="dh text-xl font-bold">Reject {rejecting.length === 1 ? 'account' : `${rejecting.length} accounts`}?</h2><p className="mt-1 text-sm text-[#5B6779]">Pick a reason. It is saved with the audit log.</p>
        <select value={reason} onChange={e => setReason(e.target.value)} className="field mt-4 w-full">{REASONS.map(r => <option key={r}>{r}</option>)}</select>
        <div className="mt-5 flex justify-end gap-2"><button className="ghost px-4 py-2.5" onClick={() => setRejecting(null)}>Cancel</button><button className="rounded-lg bg-rose-600 px-4 py-2.5 text-xs font-bold text-white hover:bg-rose-500" onClick={() => void apply(rejecting, 'Rejected', reason)}>Reject</button></div>
      </div></div>}

    {toast && <div role="status" className={`toast fixed bottom-5 left-1/2 z-50 flex items-center gap-4 rounded-lg px-4 py-3 text-sm text-white shadow-2xl ${toast.kind === 'error' ? 'bg-rose-600' : toast.kind === 'info' ? 'bg-[#2F5BEA]' : 'bg-[#0E1726]'}`}><span>{toast.msg}</span><button onClick={() => setToast(null)} aria-label="Dismiss" className="opacity-80 hover:opacity-100"><X size={14} /></button></div>}
  </div>;
}

function LogList({ logs }: { logs: Log[] }) {
  const dot = { ok: '#0F9D8A', bad: '#E11D48', info: '#2F5BEA' };
  return <ul className="space-y-3">{logs.map(l => <li key={l.id} className="flex items-start gap-3 text-sm"><span className="mt-1.5 h-2 w-2 shrink-0 rounded-sm" style={{ background: dot[l.tone] }} /><span className="flex-1">{l.text}</span><span className="text-xs tabular-nums text-[#5B6779]">{l.time}</span></li>)}</ul>;
}